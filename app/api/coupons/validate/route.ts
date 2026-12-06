import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { evaluateCoupon } from "@/lib/coupons";
import { rateLimit } from "@/lib/rate-limit";
import { parseJsonBody } from "@/lib/utils";
import { getSession } from "@/lib/auth";

export async function POST(req: Request) {
  const limited = rateLimit(req, "coupon_validate", 30, 5 * 60 * 1000);
  if (limited) return limited;

  const parsedBody = await parseJsonBody<{ code?: unknown; subtotal?: unknown; email?: unknown }>(req);
  if (!parsedBody.ok) {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  try {
    const { code, subtotal, email } = parsedBody.data || {};
    const clean = String(code || "");
    const amount = Number(subtotal) || 0;
    const session = await getSession();
    const customerEmail = typeof email === "string" && email.trim() ? email.trim() : session?.email;

    const db = await getDb();
    const res = await evaluateCoupon(db, clean, amount, customerEmail);
    if (!res.ok) {
      return NextResponse.json({ error: res.message }, { status: res.httpStatus });
    }

    return NextResponse.json({
      ok: true,
      code: res.code,
      discount: res.discount,
      total: res.total,
    });
  } catch {
    return NextResponse.json({ error: "Could not validate coupon" }, { status: 500 });
  }
}
