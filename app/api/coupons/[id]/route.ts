import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { parseJsonBody } from "@/lib/utils";

const couponPatchSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(3)
      .max(30)
      .regex(/^[A-Za-z0-9_-]+$/),
    type: z.enum(["percentage", "fixed"]),
    discountType: z.enum(["percentage", "fixed"]),
    value: z.number().positive().max(10000000),
    discountValue: z.number().positive().max(10000000),
    minimumOrderValue: z.number().nonnegative().max(10000000),
    maximumDiscount: z.number().positive().max(10000000).nullable(),
    startsAt: z.string().trim().max(40).nullable().or(z.literal("")),
    expiresAt: z.string().trim().max(40).nullable().or(z.literal("")),
    usageLimit: z.number().int().positive().max(1000000).nullable(),
    perCustomerLimit: z.number().int().positive().max(100).nullable(),
    active: z.boolean(),
  })
  .partial();

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function PATCH(req: Request, { params }: RouteParams) {
  try {
    await requireAdmin();
    const { id } = await params;

    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid coupon ID" }, { status: 400 });
    }

    const parsedBody = await parseJsonBody(req);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    const parsed = couponPatchSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid coupon update data", details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const updateData: Record<string, unknown> = { updatedAt: new Date() };
    if (d.code !== undefined) updateData.code = d.code.toUpperCase();
    const resolvedType = d.discountType ?? d.type;
    if (resolvedType !== undefined) {
      updateData.type = resolvedType;
      updateData.discountType = resolvedType;
    }
    const resolvedValue = d.discountValue ?? d.value;
    if (resolvedValue !== undefined) {
      if (resolvedType === "percentage" && resolvedValue > 100) {
        return NextResponse.json({ error: "Percentage discount cannot exceed 100%" }, { status: 400 });
      }
      updateData.value = resolvedValue;
      updateData.discountValue = resolvedValue;
    }
    if (d.minimumOrderValue !== undefined) updateData.minimumOrderValue = d.minimumOrderValue;
    if (d.maximumDiscount !== undefined) updateData.maximumDiscount = d.maximumDiscount;
    if (d.usageLimit !== undefined) updateData.usageLimit = d.usageLimit;
    if (d.perCustomerLimit !== undefined) updateData.perCustomerLimit = d.perCustomerLimit;
    if (d.active !== undefined) updateData.active = d.active;

    if (d.startsAt !== undefined) {
      if (d.startsAt) {
        const dt = new Date(d.startsAt);
        if (Number.isNaN(dt.getTime())) return NextResponse.json({ error: "Invalid start date" }, { status: 400 });
        updateData.startsAt = dt;
      } else {
        updateData.startsAt = null;
      }
    }
    if (d.expiresAt !== undefined) {
      if (d.expiresAt) {
        const dt = new Date(d.expiresAt);
        if (Number.isNaN(dt.getTime())) return NextResponse.json({ error: "Invalid expiry date" }, { status: 400 });
        updateData.expiresAt = dt;
      } else {
        updateData.expiresAt = null;
      }
    }

    const db = await getDb();
    const result = await db.collection("coupons").updateOne(
      { _id: new ObjectId(id) },
      { $set: updateData }
    );

    if (result.matchedCount === 0) {
      return NextResponse.json({ error: "Coupon not found" }, { status: 404 });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    const isUnauthorized = error instanceof Error && error.message === "UNAUTHORIZED";
    return NextResponse.json(
      { error: isUnauthorized ? "Unauthorized" : "Could not update coupon" },
      { status: isUnauthorized ? 401 : 500 }
    );
  }
}

export async function DELETE(_req: Request, { params }: RouteParams) {
  try {
    await requireAdmin();
    const { id } = await params;

    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid coupon ID" }, { status: 400 });
    }

    const db = await getDb();
    const result = await db.collection("coupons").deleteOne({ _id: new ObjectId(id) });

    if (result.deletedCount === 0) {
      return NextResponse.json({ error: "Coupon not found" }, { status: 404 });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    const isUnauthorized = error instanceof Error && error.message === "UNAUTHORIZED";
    return NextResponse.json(
      { error: isUnauthorized ? "Unauthorized" : "Could not delete coupon" },
      { status: isUnauthorized ? 401 : 500 }
    );
  }
}
