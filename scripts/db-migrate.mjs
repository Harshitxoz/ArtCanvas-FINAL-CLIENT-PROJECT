import fs from "fs";
import path from "path";
import { MongoClient } from "mongodb";

function loadEnvLocal() {
  const envPath = path.join(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

async function ensureIndexSafe(collection, keys, options = {}) {
  let existing = [];
  try {
    existing = await collection.indexes();
  } catch (err) {
    if (err?.code === 26 || /ns does not exist/i.test(String(err?.message || ""))) {
      existing = [];
    } else {
      throw err;
    }
  }
  const keyJson = JSON.stringify(keys);
  const match = existing.find((idx) => JSON.stringify(idx.key) === keyJson);
  if (match) {
    if (options.unique && !match.unique) {
      await collection.dropIndex(match.name);
      await collection.createIndex(keys, options);
      return `replaced_with_unique:${match.name}`;
    }
    return `exists:${match.name}`;
  }
  const name = await collection.createIndex(keys, options);
  return `created:${name}`;
}

async function main() {
  loadEnvLocal();
  const args = new Set(process.argv.slice(2));
  const apply = args.has("--apply");
  const backupArg = process.argv.find((a) => a.startsWith("--backup-dir="));
  const backupDir = backupArg
    ? backupArg.slice("--backup-dir=".length)
    : path.join(process.cwd(), ".tmp-db-backups");

  const uri = process.env.MONGODB_URI;
  const dbName = process.env.MONGODB_DB || "artcanvas";
  if (!uri) {
    console.error("Missing MONGODB_URI environment variable.");
    process.exit(1);
  }

  const client = new MongoClient(uri);
  try {
    await client.connect();
    const db = client.db(dbName);

    const [
      users,
      categories,
      coupons,
      products,
      orders,
      reviews,
      inquiries,
      customOrders,
      settings,
      webhookEvents,
    ] = await Promise.all([
      db.collection("users").find({}).toArray(),
      db.collection("categories").find({}).toArray(),
      db.collection("coupons").find({}).toArray(),
      db.collection("products").find({}).toArray(),
      db.collection("orders").find({}).toArray(),
      db.collection("reviews").find({}).toArray(),
      db.collection("inquiries").find({}).toArray(),
      db.collection("customOrders").find({}).toArray(),
      db.collection("settings").find({}).toArray(),
      db.collection("webhookEvents").find({}).toArray(),
    ]);

    // 1. Check duplicates (case-insensitive for users.email & coupons.code)
    const emailCounts = new Map();
    const usersNeedingLowercase = [];
    for (const u of users) {
      const rawEmail = String(u.email || "");
      const norm = rawEmail.toLowerCase().trim();
      emailCounts.set(norm, (emailCounts.get(norm) || 0) + 1);
      if (rawEmail !== norm) {
        usersNeedingLowercase.push({ id: String(u._id) });
      }
    }
    const duplicateUserEmails = Array.from(emailCounts.entries())
      .filter(([, count]) => count > 1)
      .map(([norm, count]) => ({ keyHash: `len:${norm.length}`, count }));

    const catSlugCounts = new Map();
    for (const c of categories) {
      const slug = slugify(c.slug || c.name);
      catSlugCounts.set(slug, (catSlugCounts.get(slug) || 0) + 1);
    }
    const duplicateCategorySlugs = Array.from(catSlugCounts.entries())
      .filter(([, count]) => count > 1)
      .map(([slug, count]) => ({ slug, count }));

    const couponCodeCounts = new Map();
    for (const cp of coupons) {
      const code = String(cp.code || "").trim().toUpperCase();
      couponCodeCounts.set(code, (couponCodeCounts.get(code) || 0) + 1);
    }
    const duplicateCouponCodes = Array.from(couponCodeCounts.entries())
      .filter(([, count]) => count > 1)
      .map(([code, count]) => ({ code, count }));

    // 2. Product category normalization & Cloudinary publicId inspection
    const knownCategorySlugs = new Set(categories.map((c) => String(c.slug || slugify(c.name))));
    const categoryFixCandidates = [];
    const productsMissingPublicId = [];
    const orphanProductCategories = [];

    for (const p of products) {
      const currentCategory = String(p.category || "");
      const normalized = slugify(currentCategory);
      if (currentCategory && currentCategory !== normalized && knownCategorySlugs.has(normalized)) {
        categoryFixCandidates.push({
          id: String(p._id),
          slug: p.slug,
          from: currentCategory,
          to: normalized,
        });
      } else if (currentCategory && !knownCategorySlugs.has(currentCategory)) {
        orphanProductCategories.push({
          id: String(p._id),
          slug: p.slug,
          category: currentCategory,
        });
      }

      const assets = Array.isArray(p.imageAssets) ? p.imageAssets : [];
      const missingAssets = assets.filter((a) => !a || !a.publicId || typeof a.publicId !== "string");
      const rawImagesCount = Array.isArray(p.images) ? p.images.length : 0;
      if ((rawImagesCount > 0 && assets.length === 0) || missingAssets.length > 0) {
        const cloudinaryUrls = (Array.isArray(p.images) ? p.images : []).filter(
          (u) => typeof u === "string" && u.includes("res.cloudinary.com")
        );
        productsMissingPublicId.push({
          id: String(p._id),
          slug: p.slug,
          rawImagesCount,
          assetCount: assets.length,
          missingPublicIdCount: missingAssets.length,
          cloudinaryUrlCount: cloudinaryUrls.length,
        });
      }
    }

    // 3. Order payment-reference integrity inspection
    let ordersMissingRazorpayId = 0;
    let legacyUnpaidFulfilled = 0;
    for (const o of orders) {
      if (!o.razorpayOrderId) ordersMissingRazorpayId++;
      if (
        ["packed", "shipped", "delivered"].includes(String(o.status || "")) &&
        String(o.paymentStatus || "pending") !== "paid"
      ) {
        legacyUnpaidFulfilled++;
      }
    }

    const report = {
      mode: apply ? "apply" : "dry-run",
      database: dbName,
      timestamp: new Date().toISOString(),
      counts: {
        users: users.length,
        categories: categories.length,
        coupons: coupons.length,
        products: products.length,
        orders: orders.length,
        reviews: reviews.length,
        inquiries: inquiries.length,
        customOrders: customOrders.length,
        settings: settings.length,
        webhookEvents: webhookEvents.length,
      },
      duplicates: {
        usersEmailCount: duplicateUserEmails.length,
        categorySlugCount: duplicateCategorySlugs.length,
        couponCodeCount: duplicateCouponCodes.length,
        categorySlugs: duplicateCategorySlugs,
        couponCodes: duplicateCouponCodes,
      },
      findings: {
        usersNeedingLowercaseEmail: usersNeedingLowercase.length,
        categoryFixCandidates,
        orphanProductCategories,
        productsMissingPublicId,
        ordersMissingRazorpayId,
        legacyUnpaidFulfilled,
      },
      backupPath: null,
      changesApplied: null,
      indexes: null,
    };

    const hasDuplicates =
      duplicateUserEmails.length > 0 ||
      duplicateCategorySlugs.length > 0 ||
      duplicateCouponCodes.length > 0;

    if (!apply) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }

    // Back up all affected collections BEFORE any mutation
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupFile = path.join(backupDir, `artcanvas-db-backup-${stamp}.json`);
    fs.writeFileSync(
      backupFile,
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          dbName,
          collections: {
            users,
            categories,
            coupons,
            products,
            orders,
            reviews,
            inquiries,
            customOrders,
            settings,
            webhookEvents,
          },
        },
        null,
        2
      ),
      "utf8"
    );
    report.backupPath = backupFile;

    if (hasDuplicates) {
      report.aborted = true;
      report.reason =
        "Duplicate unique-key candidates found. Resolve ambiguous records manually before creating unique indexes.";
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = 2;
      return;
    }

    // Apply clean data normalizations
    let normalizedUserEmails = 0;
    for (const u of usersNeedingLowercase) {
      const doc = users.find((x) => String(x._id) === u.id);
      if (doc && typeof doc.email === "string") {
        await db.collection("users").updateOne(
          { _id: doc._id },
          { $set: { email: doc.email.toLowerCase().trim(), updatedAt: new Date() } }
        );
        normalizedUserEmails++;
      }
    }

    let normalizedProductCategories = 0;
    for (const fix of categoryFixCandidates) {
      const doc = products.find((x) => String(x._id) === fix.id);
      if (doc) {
        await db.collection("products").updateOne(
          { _id: doc._id },
          { $set: { category: fix.to, updatedAt: new Date() } }
        );
        normalizedProductCategories++;
      }
    }

    report.changesApplied = {
      normalizedUserEmails,
      normalizedProductCategories,
      ordersModified: 0, // Historical orders preserved untouched
    };

    // Create required unique & query indexes
    report.indexes = {
      usersEmailUnique: await ensureIndexSafe(
        db.collection("users"),
        { email: 1 },
        { unique: true, name: "uniq_users_email" }
      ),
      categoriesSlugUnique: await ensureIndexSafe(
        db.collection("categories"),
        { slug: 1 },
        { unique: true, name: "uniq_categories_slug" }
      ),
      categoriesActiveSort: await ensureIndexSafe(
        db.collection("categories"),
        { active: 1, sortOrder: 1 },
        { name: "idx_categories_active_sort" }
      ),
      couponsCodeUnique: await ensureIndexSafe(
        db.collection("coupons"),
        { code: 1 },
        { unique: true, name: "uniq_coupons_code" }
      ),
      productsSlugUnique: await ensureIndexSafe(
        db.collection("products"),
        { slug: 1 },
        { unique: true, name: "uniq_products_slug" }
      ),
      productsStorefront: await ensureIndexSafe(
        db.collection("products"),
        { status: 1, active: 1, featured: -1, createdAt: -1 },
        { name: "idx_products_storefront" }
      ),
      productsCategory: await ensureIndexSafe(
        db.collection("products"),
        { status: 1, active: 1, category: 1 },
        { name: "idx_products_category" }
      ),
      productsArtType: await ensureIndexSafe(
        db.collection("products"),
        { status: 1, active: 1, artType: 1 },
        { name: "idx_products_art_type" }
      ),
      ordersCreatedAt: await ensureIndexSafe(
        db.collection("orders"),
        { createdAt: -1 },
        { name: "idx_orders_created" }
      ),
      ordersStatusCreatedAt: await ensureIndexSafe(
        db.collection("orders"),
        { status: 1, createdAt: -1 },
        { name: "idx_orders_status_created" }
      ),
      ordersUserIdCreatedAt: await ensureIndexSafe(
        db.collection("orders"),
        { userId: 1, createdAt: -1 },
        { name: "idx_orders_user_created" }
      ),
      ordersRazorpayOrderId: await ensureIndexSafe(
        db.collection("orders"),
        { razorpayOrderId: 1 },
        { sparse: true, name: "idx_orders_razorpay_id" }
      ),
      reviewsProductApproved: await ensureIndexSafe(
        db.collection("reviews"),
        { productId: 1, approved: 1, createdAt: -1 },
        { name: "idx_reviews_product_approved" }
      ),
      inquiriesCreatedAt: await ensureIndexSafe(
        db.collection("inquiries"),
        { createdAt: -1 },
        { name: "idx_inquiries_created" }
      ),
      customOrdersCreatedAt: await ensureIndexSafe(
        db.collection("customOrders"),
        { createdAt: -1 },
        { name: "idx_custom_orders_created" }
      ),
      customOrdersStatus: await ensureIndexSafe(
        db.collection("customOrders"),
        { status: 1, createdAt: -1 },
        { name: "idx_custom_orders_status" }
      ),
      webhookEventsUnique: await ensureIndexSafe(
        db.collection("webhookEvents"),
        { eventId: 1 },
        { unique: true, name: "uniq_webhook_events_id" }
      ),
    };

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
