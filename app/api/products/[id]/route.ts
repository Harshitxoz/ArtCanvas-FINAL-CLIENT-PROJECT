import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/db";
import { getSession, requireAdmin } from "@/lib/auth";
import { productSchema } from "@/lib/validations";
import { isVisibleToStorefront } from "@/lib/product";
import { parseJsonBody } from "@/lib/utils";
import type { ImageAsset, Product } from "@/types";
import { deleteResource } from "@/lib/cloudinary";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });
  try {
    const session = await getSession();
    const isAdmin = session?.role === "admin";
    const db = await getDb();
    const d = await db.collection("products").findOne({ _id: new ObjectId(id) });
    if (!d) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (!isAdmin && !isVisibleToStorefront(d as unknown as Pick<Product, "status" | "active">)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    return NextResponse.json({ ...d, _id: String(d._id) });
  } catch {
    return NextResponse.json({ error: "Database unavailable" }, { status: 503 });
  }
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await params;
    if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

    const parsedBody = await parseJsonBody<Record<string, unknown>>(req);
    if (!parsedBody.ok) return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    const body = parsedBody.data;

    const db = await getDb();
    const _id = new ObjectId(id);

    if (body && body.imageAction) {
      return handleImageAction(db, _id, body);
    }

    const parsed = productSchema.partial().safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid product data", details: parsed.error.flatten() }, { status: 400 });
    }

    const existing = await db.collection("products").findOne({ _id });
    if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

    if (parsed.data.slug && parsed.data.slug !== existing.slug) {
      const clash = await db.collection("products").findOne({ slug: parsed.data.slug });
      if (clash) return NextResponse.json({ error: "An artwork with this slug already exists." }, { status: 409 });
    }

    const patch = { ...parsed.data } as Record<string, unknown>;
    if (Array.isArray(parsed.data.images)) {
      patch.images = parsed.data.images.map((img) => img.url);
      patch.imageAssets = parsed.data.images;
    }
    if (typeof patch.status === "string") {
      if (patch.status === "published") {
        if (patch.active === undefined) patch.active = existing.active ?? true;
      } else {
        patch.active = false;
      }
    }

    await db.collection("products").updateOne({ _id }, { $set: { ...patch, updatedAt: new Date() } });
    revalidatePath("/");
    revalidatePath("/shop");
    revalidatePath(`/products/${existing.slug}`);
    if (parsed.data.slug) revalidatePath(`/products/${parsed.data.slug}`);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof Error && e.message === "UNAUTHORIZED") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("[PATCH /api/products/:id] FAILED:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Could not update product" }, { status: 500 });
  }
}

async function handleImageAction(
  db: Awaited<ReturnType<typeof getDb>>,
  _id: ObjectId,
  body: Record<string, unknown>
): Promise<NextResponse> {
  try {
    const imageAction = typeof body.imageAction === "string" ? body.imageAction : undefined;

    let imageIndex: number | undefined;
    const rawIndex = body.imageIndex;
    if (typeof rawIndex === "number") {
      imageIndex = rawIndex;
    } else if (typeof rawIndex === "string" && rawIndex.trim() !== "") {
      const n = Number(rawIndex);
      imageIndex = Number.isNaN(n) ? undefined : n;
    }

    const newOrder = body.newOrder as string[] | undefined;

    const existing = await db.collection("products").findOne({ _id });
    if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const currentImages: ImageAsset[] = (existing.images || []).map((url: string) => ({ url }));
    if (Array.isArray(existing.imageAssets) && existing.imageAssets.length > 0) {
      for (let i = 0; i < existing.imageAssets.length; i++) {
        const asset = existing.imageAssets[i];
        if (typeof asset === "object" && asset !== null && "url" in asset) {
          currentImages[i] = {
            url: (asset as ImageAsset).url,
            publicId: (asset as ImageAsset).publicId,
          };
        }
      }
    }

    const hasValidIndex =
      typeof imageIndex === "number" &&
      Number.isInteger(imageIndex) &&
      imageIndex >= 0 &&
      imageIndex < currentImages.length;

    if ((imageAction === "remove" || imageAction === "setPrimary") && !hasValidIndex) {
      return NextResponse.json({ error: "Invalid image index." }, { status: 400 });
    }

    if (imageAction === "remove") {
      if (currentImages.length <= 1) {
        return NextResponse.json(
          { error: "Cannot remove the only artwork image. Add another image first." },
          { status: 400 }
        );
      }
      const removed = currentImages.splice(imageIndex as number, 1);
      if (removed[0]?.publicId) {
        try {
          await deleteResource(removed[0].publicId);
        } catch (e) {
          console.warn("[IMAGE_ACTION] Cloudinary delete skipped:", e instanceof Error ? e.message : String(e));
        }
      }
    } else if (imageAction === "setPrimary") {
      if (imageIndex === 0) {
        return NextResponse.json({ ok: true, message: "Image is already primary." });
      }
      const [primary] = currentImages.splice(imageIndex as number, 1);
      currentImages.unshift(primary);
    } else if (imageAction === "reorder" && Array.isArray(newOrder)) {
      const currentUrls = currentImages.map((img) => img.url);
      const newUrls = newOrder
        .map((url: string | { url?: string }) => (typeof url === "string" ? url : (url as { url?: string }).url))
        .filter((u: string | undefined): u is string => Boolean(u));
      if (newUrls.length !== currentUrls.length || !newUrls.every((url) => currentUrls.includes(url))) {
        return NextResponse.json({ error: "Invalid reorder data." }, { status: 400 });
      }
      const reordered: ImageAsset[] = [];
      for (const url of newUrls) {
        const found = currentImages.find((img) => img.url === url);
        if (found) reordered.push(found);
      }
      currentImages.length = 0;
      currentImages.push(...reordered);
    } else {
      return NextResponse.json({ error: "Invalid image action." }, { status: 400 });
    }

    const urls = currentImages.map((img) => img.url);
    const imageAssets: ImageAsset[] = currentImages.map((img) => ({
      url: img.url,
      publicId: img.publicId,
    }));

    const updateResult = await db.collection("products").updateOne(
      { _id },
      { $set: { images: urls, imageAssets, updatedAt: new Date() } }
    );
    if (updateResult.matchedCount === 0) {
      return NextResponse.json({ error: "Product not found during update." }, { status: 404 });
    }

    revalidatePath("/");
    revalidatePath("/shop");
    revalidatePath(`/products/${existing.slug}`);
    return NextResponse.json({ ok: true, message: "Image updated successfully." });
  } catch (e) {
    console.error("[IMAGE_ACTION] FAILED:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Could not update product" }, { status: 500 });
  }
}

export async function DELETE(_: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await params;
    if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

    const db = await getDb();
    const orderCount = await db.collection("orders").countDocuments({ "items.productId": id });

    if (orderCount > 0) {
      return NextResponse.json(
        {
          error: "has_orders",
          message: `This artwork is referenced by ${orderCount} order(s). Archive it instead to preserve order history.`,
          orderCount,
        },
        { status: 409 }
      );
    }

    const product = await db.collection("products").findOne({ _id: new ObjectId(id) });
    if (!product) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const publicIdsToDelete: string[] = [];
    if (Array.isArray(product.imageAssets)) {
      for (const asset of product.imageAssets) {
        if (typeof asset === "object" && asset !== null && "publicId" in asset && asset.publicId) {
          publicIdsToDelete.push(asset.publicId as string);
        }
      }
    }

    await db.collection("products").deleteOne({ _id: new ObjectId(id) });

    let cloudinaryDeleteError: string | null = null;
    for (const publicId of publicIdsToDelete) {
      try {
        await deleteResource(publicId);
      } catch (e) {
        console.error(`[CLOUDINARY_DELETE_ERROR] Failed to delete ${publicId}:`, e);
        cloudinaryDeleteError = cloudinaryDeleteError ? `${cloudinaryDeleteError}; ${publicId}` : publicId;
      }
    }

    revalidatePath("/");
    revalidatePath("/shop");
    revalidatePath(`/products/${product.slug}`);

    return NextResponse.json({
      ok: true,
      deleted: true,
      message: cloudinaryDeleteError
        ? `Artwork permanently deleted. Note: ${cloudinaryDeleteError} could not be deleted from Cloudinary.`
        : "Artwork permanently deleted.",
      deletedImages: publicIdsToDelete.length,
      failedImageDeletions: cloudinaryDeleteError
        ? publicIdsToDelete.filter((pid) => cloudinaryDeleteError!.includes(pid))
        : [],
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error && e.message === "UNAUTHORIZED" ? "Unauthorized" : "Could not delete product" },
      { status: e instanceof Error && e.message === "UNAUTHORIZED" ? 401 : 500 }
    );
  }
}
