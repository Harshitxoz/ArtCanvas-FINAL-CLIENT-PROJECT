import fs from "fs";
import path from "path";
import { MongoClient } from "mongodb";

function loadEnvLocal() {
  for (const name of [".env", ".env.local"]) {
    const p = path.join(process.cwd(), name);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const eq = t.indexOf("=");
      if (eq === -1) continue;
      const k = t.slice(0, eq).trim();
      let v = t.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (!process.env[k]) process.env[k] = v;
    }
  }
}

function findLatestBackup(backupDir) {
  if (!fs.existsSync(backupDir)) return null;
  const files = fs
    .readdirSync(backupDir)
    .filter((f) => f.startsWith("artcanvas-db-backup-") && f.endsWith(".json"))
    .sort();
  return files.length ? path.join(backupDir, files[files.length - 1]) : null;
}

function verifyBackupData(parsed) {
  const required = [
    "users",
    "categories",
    "coupons",
    "products",
    "orders",
    "reviews",
    "inquiries",
    "customOrders",
    "settings",
    "webhookEvents",
  ];
  const cols = parsed?.collections || {};
  const missingCollections = required.filter((k) => !Array.isArray(cols[k]));
  const counts = Object.fromEntries(required.map((k) => [k, Array.isArray(cols[k]) ? cols[k].length : -1]));

  const emailSet = new Set();
  let duplicateEmails = 0;
  let usersMissingHash = 0;
  for (const u of cols.users || []) {
    const e = String(u.email || "").trim().toLowerCase();
    if (!e || emailSet.has(e)) duplicateEmails++;
    emailSet.add(e);
    if (!u.passwordHash) usersMissingHash++;
  }

  const catSlugs = new Set();
  let duplicateCatSlugs = 0;
  for (const c of cols.categories || []) {
    const s = String(c.slug || "").trim();
    if (!s || catSlugs.has(s)) duplicateCatSlugs++;
    catSlugs.add(s);
  }

  const prodSlugs = new Set();
  let duplicateProdSlugs = 0;
  let negativeStock = 0;
  let orphanCategories = 0;
  for (const p of cols.products || []) {
    const s = String(p.slug || "").trim();
    if (!s || prodSlugs.has(s)) duplicateProdSlugs++;
    prodSlugs.add(s);
    if (p.category && !catSlugs.has(String(p.category))) orphanCategories++;
    for (const sz of p.sizes || []) {
      if (Number(sz.stock) < 0) negativeStock++;
    }
  }

  const couponCodes = new Set();
  let duplicateCoupons = 0;
  for (const cp of cols.coupons || []) {
    const code = String(cp.code || "").trim().toUpperCase();
    if (!code || couponCodes.has(code)) duplicateCoupons++;
    couponCodes.add(code);
  }

  let invalidOrderTotals = 0;
  for (const o of cols.orders || []) {
    if (typeof o.total !== "number" || o.total < 0) invalidOrderTotals++;
  }

  const webhookEventIds = new Set();
  let duplicateWebhookEvents = 0;
  for (const evt of cols.webhookEvents || []) {
    const eid = String(evt.eventId || "").trim();
    if (!eid || webhookEventIds.has(eid)) duplicateWebhookEvents++;
    webhookEventIds.add(eid);
  }

  const clean =
    missingCollections.length === 0 &&
    duplicateEmails === 0 &&
    usersMissingHash === 0 &&
    duplicateCatSlugs === 0 &&
    duplicateProdSlugs === 0 &&
    negativeStock === 0 &&
    orphanCategories === 0 &&
    duplicateCoupons === 0 &&
    invalidOrderTotals === 0 &&
    duplicateWebhookEvents === 0;

  return {
    clean,
    exportedAt: parsed?.exportedAt || null,
    missingCollections,
    counts,
    checks: {
      duplicateEmails,
      usersMissingHash,
      duplicateCatSlugs,
      duplicateProdSlugs,
      negativeStock,
      orphanCategories,
      duplicateCoupons,
      invalidOrderTotals,
      duplicateWebhookEvents,
    },
  };
}

async function testStagingRestore(parsed, stagingDbName, uriOverride) {
  const prodDb = process.env.MONGODB_DB || "artcanvas";
  if (!stagingDbName || stagingDbName === prodDb || stagingDbName === "artcanvas") {
    throw new Error("SAFETY ABORT: Target restore database must never be the production database.");
  }
  const uri = uriOverride || process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI or --uri is required for staging restore test.");

  const client = new MongoClient(uri);
  try {
    await client.connect();
    const db = client.db(stagingDbName);
    const restoredCounts = {};

    for (const [colName, docs] of Object.entries(parsed.collections || {})) {
      if (!Array.isArray(docs)) continue;
      await db.collection(colName).deleteMany({});
      if (docs.length > 0) {
        await db.collection(colName).insertMany(docs);
      }
      restoredCounts[colName] = await db.collection(colName).countDocuments({});
    }

    await db.collection("users").createIndex({ email: 1 }, { unique: true });
    await db.collection("categories").createIndex({ slug: 1 }, { unique: true });
    await db.collection("coupons").createIndex({ code: 1 }, { unique: true });
    await db.collection("products").createIndex({ slug: 1 }, { unique: true });
    await db.collection("webhookEvents").createIndex({ eventId: 1 }, { unique: true });

    // Post-restore relational & auth integrity verification
    const restoredCategories = await db.collection("categories").find({}, { projection: { slug: 1 } }).toArray();
    const catSet = new Set(restoredCategories.map((c) => String(c.slug)));
    const orphanProducts = await db.collection("products").countDocuments({ category: { $nin: Array.from(catSet) } });
    const usersMissingPassword = await db.collection("users").countDocuments({ passwordHash: { $exists: false } });
    const invalidOrders = await db.collection("orders").countDocuments({ total: { $lt: 0 } });
    const uniqueIndexCheck = {
      users: (await db.collection("users").indexes()).some((i) => i.unique && i.key?.email === 1),
      categories: (await db.collection("categories").indexes()).some((i) => i.unique && i.key?.slug === 1),
      coupons: (await db.collection("coupons").indexes()).some((i) => i.unique && i.key?.code === 1),
      products: (await db.collection("products").indexes()).some((i) => i.unique && i.key?.slug === 1),
      webhookEvents: (await db.collection("webhookEvents").indexes()).some((i) => i.unique && i.key?.eventId === 1),
    };

    // Cleanup temporary staging database after verification if permitted
    await db.dropDatabase().catch(() => {});

    return {
      ok: orphanProducts === 0 && usersMissingPassword === 0 && invalidOrders === 0 && Object.values(uniqueIndexCheck).every(Boolean),
      stagingDbName,
      restoredCounts,
      postRestoreVerification: {
        orphanProducts,
        usersMissingPassword,
        invalidOrders,
        uniqueIndexCheck,
      },
    };
  } catch (err) {
    return {
      ok: false,
      stagingDbName,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await client.close();
  }
}

async function main() {
  loadEnvLocal();
  const backupArg = process.argv.find((a) => a.startsWith("--backup="))?.slice("--backup=".length);
  const backupDirArg =
    process.argv.find((a) => a.startsWith("--backup-dir="))?.slice("--backup-dir=".length) ||
    path.join(process.cwd(), ".tmp-db-backups");
  const restoreDb = process.argv
    .find((a) => a.startsWith("--restore-staging-db="))
    ?.slice("--restore-staging-db=".length);
  const uriArg = process.argv.find((a) => a.startsWith("--uri="))?.slice("--uri=".length);

  const backupPath = backupArg || findLatestBackup(backupDirArg);
  if (!backupPath || !fs.existsSync(backupPath)) {
    console.error("No backup JSON found. Run scripts/db-migrate.mjs --apply first or pass --backup=<path>.");
    process.exit(1);
  }

  const parsed = JSON.parse(fs.readFileSync(backupPath, "utf8"));
  const integrity = verifyBackupData(parsed);

  let restoreResult = null;
  if (restoreDb) {
    restoreResult = await testStagingRestore(parsed, restoreDb, uriArg);
  }

  console.log(
    JSON.stringify(
      {
        backupPath,
        integrity,
        restoreTest: restoreResult,
      },
      null,
      2
    )
  );

  if (!integrity.clean || (restoreResult && !restoreResult.ok)) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("Backup verification failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
