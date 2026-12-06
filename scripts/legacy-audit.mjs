import fs from "fs";
import path from "path";
import { MongoClient } from "mongodb";

function loadEnv() {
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

loadEnv();

async function main() {
  const uri = process.env.MONGODB_URI;
  const dbName = process.env.MONGODB_DB || "artcanvas";
  if (!uri) {
    console.error("Missing MONGODB_URI");
    process.exit(1);
  }

  const client = new MongoClient(uri);
  try {
    await client.connect();
    const db = client.db(dbName);

    const inconsistentOrders = await db
      .collection("orders")
      .find(
        {
          paymentStatus: { $ne: "paid" },
          status: { $in: ["packed", "shipped", "delivered"] },
        },
        {
          projection: {
            _id: 1,
            status: 1,
            paymentStatus: 1,
            total: 1,
            razorpayOrderId: 1,
            paymentId: 1,
            createdAt: 1,
            updatedAt: 1,
          },
        }
      )
      .sort({ createdAt: -1 })
      .toArray();

    const products = await db
      .collection("products")
      .find(
        { slug: "hidden-gaze-wild-cat" },
        { projection: { _id: 1, slug: 1, category: 1, images: 1, imageAssets: 1, updatedAt: 1 } }
      )
      .toArray();

    const report = {
      auditedAt: new Date().toISOString(),
      database: dbName,
      piiRedacted: true,
      legacyOrdersInconsistentCount: inconsistentOrders.length,
      legacyOrders: inconsistentOrders.map((o) => ({
        orderIdSuffix: `#AC-${String(o._id).slice(-8).toUpperCase()}`,
        objectId: String(o._id),
        status: o.status,
        paymentStatus: o.paymentStatus || "pending",
        totalINR: o.total,
        hasRazorpayOrderId: Boolean(o.razorpayOrderId),
        hasPaymentId: Boolean(o.paymentId),
        createdAt: o.createdAt instanceof Date ? o.createdAt.toISOString() : String(o.createdAt || ""),
      })),
      cloudinaryAssetAudit: products.map((p) => {
        const assets = Array.isArray(p.imageAssets) ? p.imageAssets : [];
        return {
          objectId: String(p._id),
          slug: p.slug,
          category: p.category,
          imageCount: Array.isArray(p.images) ? p.images.length : 0,
          imageAssets: assets.map((a, idx) => ({
            index: idx,
            isCloudinary: typeof a?.url === "string" && a.url.includes("res.cloudinary.com"),
            hasPublicId: Boolean(a?.publicId),
            urlHost: typeof a?.url === "string" ? (() => { try { return new URL(a.url).hostname; } catch { return "relative"; } })() : "invalid",
          })),
        };
      }),
    };

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error("Legacy audit failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
