import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { getSession, requireAdmin } from "@/lib/auth";
import { invalidateCategoriesCache } from "@/lib/queries";
import { parseJsonBody } from "@/lib/utils";

const categorySchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(80),
  slug: z
    .string()
    .trim()
    .min(2, "Slug must be at least 2 characters")
    .max(100)
    .regex(/^[a-z0-9-]+$/, "Slug can only contain lowercase letters, numbers, and hyphens"),
  description: z.string().trim().max(500).default(""),
  image: z.string().trim().max(1000).default(""),
  active: z.boolean().default(true),
});

export async function GET() {
  try {
    const session = await getSession();
    const isAdmin = session?.role === "admin";
    const db = await getDb();
    const categories = await db
      .collection("categories")
      .find(isAdmin ? {} : { active: true })
      .sort({ name: 1 })
      .toArray();

    return NextResponse.json(categories.map((doc) => ({ ...doc, _id: String(doc._id) })));
  } catch (error) {
    console.error("[CATEGORIES_GET_ERROR]", error);
    return NextResponse.json({ error: "Database unavailable" }, { status: 503 });
  }
}

export async function POST(req: Request) {
  try {
    await requireAdmin();
    const parsedBody = await parseJsonBody(req);
    if (!parsedBody.ok) return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });

    const parsed = categorySchema.safeParse(parsedBody.data);

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid category data", details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const { name, slug, description, image, active } = parsed.data;
    const db = await getDb();

    const existing = await db.collection("categories").findOne({
      $or: [{ slug }, { name }],
    });

    if (existing) {
      return NextResponse.json(
        { error: "A category with this name or slug already exists" },
        { status: 409 }
      );
    }

    const now = new Date();
    const result = await db.collection("categories").insertOne({
      name,
      slug,
      description,
      image,
      active,
      createdAt: now,
      updatedAt: now,
    });

    invalidateCategoriesCache();
    revalidatePath("/");
    revalidatePath("/categories");
    revalidatePath("/shop");

    return NextResponse.json({ ok: true, id: String(result.insertedId) }, { status: 201 });
  } catch (error) {
    const isUnauthorized = error instanceof Error && error.message === "UNAUTHORIZED";
    return NextResponse.json(
      { error: isUnauthorized ? "Unauthorized" : "Could not create category" },
      { status: isUnauthorized ? 401 : 500 }
    );
  }
}
