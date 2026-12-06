import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { SettingsDocument, defaults, getSettings, invalidateSettingsCache } from "@/lib/settings";
import { parseJsonBody } from "@/lib/utils";

const settingsPatchSchema = z
  .object({
    storeName: z.string().trim().min(1).max(80),
    tagline: z.string().trim().max(160),
    email: z.string().trim().email().or(z.literal("")),
    phone: z.string().trim().max(30),
    whatsapp: z.string().trim().max(30),
    currency: z.string().trim().min(3).max(5),
    freeShippingThreshold: z.number().nonnegative().max(10000000),
    shippingFee: z.number().nonnegative().max(1000000),
    instagram: z.string().trim().max(300),
    address: z.string().trim().max(400),
    announcement: z.string().trim().max(160),
    headline: z.string().trim().min(3).max(120),
    subheadline: z.string().trim().max(240),
    heroImageUrl: z
      .string()
      .trim()
      .max(1000)
      .refine((v) => !v || /^https?:\/\//i.test(v) || v.startsWith("/"), {
        message: "Hero image must be a valid URL or relative path.",
      }),
  })
  .partial();

export async function GET() {
  try {
    return NextResponse.json(await getSettings());
  } catch {
    return NextResponse.json(defaults);
  }
}

export async function PATCH(req: Request) {
  try {
    await requireAdmin();
    const parsedBody = await parseJsonBody(req);
    if (!parsedBody.ok) return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });

    const parsed = settingsPatchSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid settings payload", details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    // Merge against current stored settings so partial updates never reset omitted fields to defaults
    const current = await getSettings();
    const nextSettings: Partial<SettingsDocument> = {
      ...current,
      ...parsed.data,
      updatedAt: new Date(),
    };
    delete nextSettings._id;

    await (await getDb())
      .collection<SettingsDocument>("settings")
      .updateOne({ _id: "store" }, { $set: nextSettings }, { upsert: true });

    invalidateSettingsCache();
    revalidatePath("/");
    revalidatePath("/cart");
    revalidatePath("/checkout");

    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json(
      {
        error:
          e instanceof Error && e.message === "UNAUTHORIZED"
            ? "Unauthorized"
            : "Could not save settings",
      },
      { status: e instanceof Error && e.message === "UNAUTHORIZED" ? 401 : 500 }
    );
  }
}
