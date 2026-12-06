import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { parseJsonBody } from "@/lib/utils";

const unifiedCouponSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(3, "Code must be at least 3 characters")
      .max(30)
      .regex(/^[A-Za-z0-9_-]+$/, "Code must contain only letters, numbers, hyphens, and underscores"),
    type: z.enum(["percentage", "fixed"]).optional(),
    discountType: z.enum(["percentage", "fixed"]).optional(),
    value: z.number().positive("Discount value must be positive").max(10000000).optional(),
    discountValue: z.number().positive("Discount value must be positive").max(10000000).optional(),
    minimumOrderValue: z.number().nonnegative().max(10000000).optional().default(0),
    maximumDiscount: z.number().positive().max(10000000).nullable().optional().default(null),
    startsAt: z.string().trim().max(40).nullable().optional().or(z.literal("")),
    expiresAt: z.string().trim().max(40).nullable().optional().or(z.literal("")),
    usageLimit: z.number().int().positive().max(1000000).nullable().optional(),
    perCustomerLimit: z.number().int().positive().max(100).nullable().optional(),
    active: z.boolean().default(true),
  })
  .superRefine((val, ctx) => {
    const resolvedType = val.discountType || val.type;
    const resolvedVal = val.discountValue ?? val.value;
    if (!resolvedType) {
      ctx.addIssue({ code: "custom", path: ["type"], message: "Discount type is required." });
    }
    if (resolvedVal === undefined) {
      ctx.addIssue({ code: "custom", path: ["value"], message: "Discount value is required." });
    }
    if (resolvedType === "percentage" && typeof resolvedVal === "number" && resolvedVal > 100) {
      ctx.addIssue({ code: "custom", path: ["value"], message: "Percentage discount cannot exceed 100%." });
    }
    if (val.startsAt && Number.isNaN(new Date(val.startsAt).getTime())) {
      ctx.addIssue({ code: "custom", path: ["startsAt"], message: "Start date is invalid." });
    }
    if (val.expiresAt && Number.isNaN(new Date(val.expiresAt).getTime())) {
      ctx.addIssue({ code: "custom", path: ["expiresAt"], message: "Expiry date is invalid." });
    }
    if (val.startsAt && val.expiresAt && new Date(val.expiresAt) <= new Date(val.startsAt)) {
      ctx.addIssue({ code: "custom", path: ["expiresAt"], message: "Expiry date must be after start date." });
    }
  });

export async function GET() {
  try {
    await requireAdmin();
    const db = await getDb();
    const coupons = await db.collection("coupons").find({}).sort({ createdAt: -1 }).toArray();
    return NextResponse.json(coupons.map((doc) => ({ ...doc, _id: String(doc._id) })));
  } catch (error) {
    const isUnauthorized = error instanceof Error && error.message === "UNAUTHORIZED";
    return NextResponse.json(
      { error: isUnauthorized ? "Unauthorized" : "Database unavailable" },
      { status: isUnauthorized ? 401 : 503 }
    );
  }
}

export async function POST(req: Request) {
  try {
    await requireAdmin();
    const parsedBody = await parseJsonBody(req);
    if (!parsedBody.ok) return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });

    const parsed = unifiedCouponSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid coupon data", details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const code = d.code.toUpperCase();
    const discountType = (d.discountType || d.type)!;
    const discountValue = (d.discountValue ?? d.value)!;

    const db = await getDb();
    const existing = await db.collection("coupons").findOne({ code });
    if (existing) {
      return NextResponse.json({ error: "A coupon with this code already exists" }, { status: 409 });
    }

    const now = new Date();
    const result = await db.collection("coupons").insertOne({
      code,
      type: discountType,
      discountType,
      value: discountValue,
      discountValue,
      minimumOrderValue: d.minimumOrderValue ?? 0,
      maximumDiscount: d.maximumDiscount ?? null,
      startsAt: d.startsAt ? new Date(d.startsAt) : null,
      expiresAt: d.expiresAt ? new Date(d.expiresAt) : null,
      usageLimit: d.usageLimit ?? null,
      perCustomerLimit: d.perCustomerLimit ?? null,
      active: d.active,
      usedCount: 0,
      createdAt: now,
      updatedAt: now,
    });

    return NextResponse.json({ ok: true, id: String(result.insertedId) }, { status: 201 });
  } catch (error) {
    const isUnauthorized = error instanceof Error && error.message === "UNAUTHORIZED";
    return NextResponse.json(
      { error: isUnauthorized ? "Unauthorized" : "Could not create coupon" },
      { status: isUnauthorized ? 401 : 500 }
    );
  }
}
