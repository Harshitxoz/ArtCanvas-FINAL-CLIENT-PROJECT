import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db";
import { getSession, requireAdmin } from "@/lib/auth";
import { productSchema } from "@/lib/validations";
import { parseJsonBody } from "@/lib/utils";

export async function GET() {
  try {
    const session = await getSession();
    const isAdmin = session?.role === "admin";
    const db = await getDb();

    const query = isAdmin
      ? {}
      : {
          $and: [
            { $or: [{ status: "published" }, { status: { $exists: false } }] },
            { $or: [{ active: true }, { active: { $exists: false } }] },
          ],
        };

    const products = await db
      .collection("products")
      .find(query)
      .sort({ createdAt: -1 })
      .limit(500)
      .toArray();
    return NextResponse.json(products.map((d) => ({ ...d, _id: String(d._id) })));
  } catch {
    return NextResponse.json({ error: "Database unavailable." }, { status: 503 });
  }
}

export async function POST(req: Request) {
  try {
    await requireAdmin();
    const parsedBody = await parseJsonBody(req);
    if (!parsedBody.ok) return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });

    const parsed = productSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid product data.", details: parsed.error.flatten() }, { status: 400 });
    }
    const db = await getDb();
    const existing = await db.collection("products").findOne({ slug: parsed.data.slug });
    if (existing) return NextResponse.json({ error: "An artwork with this slug already exists." }, { status: 409 });

    const now = new Date();
    const active = parsed.data.status === "published" ? (parsed.data.active ?? true) : false;
    const imageUrls = parsed.data.images.map((img) => img.url);
    const imageAssets = parsed.data.images;
    const result = await db.collection("products").insertOne({
      ...parsed.data,
      images: imageUrls,
      imageAssets,
      active,
      createdAt: now,
      updatedAt: now,
    });

    revalidatePath("/");
    revalidatePath("/shop");
    revalidatePath("/hand-painted");
    revalidatePath("/printed-canvas");
    revalidatePath("/art-finder");

    return NextResponse.json({ id: String(result.insertedId) }, { status: 201 });
  } catch (e) {
    const unauthorized = e instanceof Error && e.message === "UNAUTHORIZED";
    if (!unauthorized) console.error("[PRODUCT_CREATE_ERROR]", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: unauthorized ? "Unauthorized" : "Could not create product." },
      { status: unauthorized ? 401 : 500 }
    );
  }
}
