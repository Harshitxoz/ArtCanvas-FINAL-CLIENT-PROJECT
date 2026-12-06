import type { Db } from "mongodb";

export interface CouponEvalResult {
  ok: true;
  code: string;
  discount: number;
  total: number;
}

export interface CouponEvalError {
  ok: false;
  codeName: "COUPON_INVALID" | "COUPON_NOT_STARTED" | "COUPON_EXPIRED" | "COUPON_MIN_ORDER" | "COUPON_LIMIT" | "COUPON_CUSTOMER_LIMIT";
  message: string;
  httpStatus: number;
}

/**
 * Evaluates a coupon document against subtotal and optional customer email.
 * Supports both legacy (`type`, `value`) and normalized (`discountType`, `discountValue`) fields.
 */
export async function evaluateCoupon(
  db: Db,
  rawCode: string,
  subtotal: number,
  customerEmail?: string
): Promise<CouponEvalResult | CouponEvalError> {
  const code = rawCode.trim().toUpperCase();
  if (code.length < 3 || subtotal <= 0) {
    return {
      ok: false,
      codeName: "COUPON_INVALID",
      message: "Enter a valid coupon and cart subtotal.",
      httpStatus: 400,
    };
  }

  const couponDoc = await db.collection("coupons").findOne({ code, active: true });
  if (!couponDoc) {
    return {
      ok: false,
      codeName: "COUPON_INVALID",
      message: "Coupon not found or inactive.",
      httpStatus: 404,
    };
  }

  const now = new Date();
  if (couponDoc.startsAt && new Date(couponDoc.startsAt) > now) {
    return {
      ok: false,
      codeName: "COUPON_NOT_STARTED",
      message: "This coupon is not active yet.",
      httpStatus: 400,
    };
  }

  if (couponDoc.expiresAt && new Date(couponDoc.expiresAt) <= now) {
    return {
      ok: false,
      codeName: "COUPON_EXPIRED",
      message: "This coupon has expired.",
      httpStatus: 400,
    };
  }

  const minOrder = Number(couponDoc.minimumOrderValue || 0);
  if (minOrder > 0 && subtotal < minOrder) {
    return {
      ok: false,
      codeName: "COUPON_MIN_ORDER",
      message: `Minimum order value of ₹${minOrder} required for this coupon.`,
      httpStatus: 400,
    };
  }

  if (couponDoc.usageLimit && Number(couponDoc.usedCount || 0) >= Number(couponDoc.usageLimit)) {
    return {
      ok: false,
      codeName: "COUPON_LIMIT",
      message: "This coupon has reached its maximum usage limit.",
      httpStatus: 400,
    };
  }

  const perCustomerLimit = Number(couponDoc.perCustomerLimit || 0);
  if (perCustomerLimit > 0 && customerEmail) {
    const cleanEmail = customerEmail.trim().toLowerCase();
    const usedByCustomer = await db.collection("orders").countDocuments({
      couponCode: code,
      paymentStatus: "paid",
      "customer.email": cleanEmail,
    });
    if (usedByCustomer >= perCustomerLimit) {
      return {
        ok: false,
        codeName: "COUPON_CUSTOMER_LIMIT",
        message: "You have already reached the usage limit for this coupon.",
        httpStatus: 400,
      };
    }
  }

  const discountType = (couponDoc.discountType || couponDoc.type) as "percentage" | "fixed";
  const discountValue = Number(couponDoc.discountValue ?? couponDoc.value ?? 0);

  let discount =
    discountType === "percentage"
      ? Math.round((subtotal * discountValue) / 100)
      : Math.round(discountValue);

  const maxDiscount = couponDoc.maximumDiscount ? Number(couponDoc.maximumDiscount) : 0;
  if (maxDiscount > 0) {
    discount = Math.min(discount, maxDiscount);
  }
  discount = Math.max(0, Math.min(subtotal, discount));

  return {
    ok: true,
    code,
    discount,
    total: Math.max(0, subtotal - discount),
  };
}
