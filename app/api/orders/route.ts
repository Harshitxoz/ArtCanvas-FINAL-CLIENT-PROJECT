import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/db";
import { createOrderAccessToken, getSession } from "@/lib/auth";
import { orderSchema } from "@/lib/validations";
import { getSettings } from "@/lib/settings";
import { getRazorpay } from "@/lib/razorpay";
import { evaluateCoupon } from "@/lib/coupons";
import { parseJsonBody } from "@/lib/utils";
import { captureException } from "@/lib/monitoring";
import { rateLimit } from "@/lib/rate-limit";
import type { CartItem } from "@/types";

interface ProductDocument {
  _id: ObjectId;
  title: string;
  slug: string;
  artType?: "hand-painted" | "printed-canvas";
  images: string[];
  sizes: { label: string; price: number; stock: number }[];
  frameAvailable?: boolean;
  framedPrice?: number;
  unframedPrice?: number;
  status?: string;
  active?: boolean;
}

const ERROR_MESSAGES: Record<string, { message: string; status: number }> = {
  OUT_OF_STOCK: { message: "One or more selected sizes are out of stock.", status: 409 },
  PRODUCT_NOT_FOUND: { message: "A selected artwork is no longer available.", status: 409 },
  FRAME_UNAVAILABLE: { message: "Framing is not available for a selected artwork.", status: 409 },
  MONGODB_UNAVAILABLE: { message: "Database is not configured. Please contact support.", status: 503 },
};

export async function POST(req: Request) {
  const limited = rateLimit(req, "order_create", 15, 5 * 60 * 1000);
  if (limited) return limited;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  try {
    const parsed = orderSchema.safeParse(parsedBody.data);

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid order data.", details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const session = await getSession();
    const db = await getDb();

    // 1. Fetch published/active products from database
    const productObjectIds = parsed.data.items
      .map((item) => item.productId)
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));

    if (productObjectIds.length === 0) {
      return NextResponse.json({ error: "A selected artwork is no longer available." }, { status: 409 });
    }

    const rawProducts = await db
      .collection("products")
      .find({
        _id: { $in: productObjectIds },
        $and: [
          { $or: [{ status: "published" }, { status: { $exists: false } }] },
          { $or: [{ active: true }, { active: { $exists: false } }] },
        ],
      })
      .toArray();

    const productMap = new Map<string, ProductDocument>(
      rawProducts.map((p) => [String(p._id), p as unknown as ProductDocument])
    );

    // 2. Validate items, stock, and calculate accurate pricing (aggregate quantities per SKU+size)
    const qtyByProductSize = new Map<string, number>();
    for (const item of parsed.data.items) {
      const k = `${item.productId}::${item.size}`;
      qtyByProductSize.set(k, (qtyByProductSize.get(k) || 0) + item.quantity);
    }

    const orderItems: CartItem[] = parsed.data.items.map((item) => {
      const product = productMap.get(item.productId);
      if (!product) {
        throw new Error("PRODUCT_NOT_FOUND");
      }

      const matchingSize = product.sizes.find((s) => s.label === item.size);
      const totalRequestedForSize = qtyByProductSize.get(`${item.productId}::${item.size}`) || item.quantity;
      if (!matchingSize || (matchingSize.stock || 0) < totalRequestedForSize) {
        throw new Error("OUT_OF_STOCK");
      }

      const isFramed = item.frame === "framed";
      if (isFramed && product.frameAvailable !== true) {
        throw new Error("FRAME_UNAVAILABLE");
      }

      const framingDelta = isFramed
        ? Math.max(0, Number(product.framedPrice || 0) - Number(product.unframedPrice || 0))
        : 0;

      const unitPrice = Number(matchingSize.price) + framingDelta;

      return {
        productId: item.productId,
        title: product.title,
        slug: product.slug,
        image: typeof product.images?.[0] === "string" ? product.images[0] : "",
        size: matchingSize.label,
        frame: isFramed ? "framed" : "unframed",
        artType: product.artType || "hand-painted",
        price: unitPrice,
        quantity: item.quantity,
      };
    });

    const subtotal = orderItems.reduce((acc, item) => acc + item.price * item.quantity, 0);
    const normalizedCustomer = {
      ...parsed.data.customer,
      email: parsed.data.customer.email.trim().toLowerCase(),
    };

    // 3. Validate coupon code if applied
    let discount = 0;
    let appliedCouponCode = "";

    if (parsed.data.couponCode && parsed.data.couponCode.trim()) {
      const couponEval = await evaluateCoupon(
        db,
        parsed.data.couponCode,
        subtotal,
        normalizedCustomer.email
      );
      if (!couponEval.ok) {
        return NextResponse.json({ error: couponEval.message }, { status: 409 });
      }
      discount = couponEval.discount;
      appliedCouponCode = couponEval.code;
    }

    // 4. Calculate shipping based on store settings (preserve 0 values!)
    const settings = await getSettings();
    const discountedSubtotal = Math.max(0, subtotal - discount);
    const freeThreshold =
      typeof settings.freeShippingThreshold === "number" && Number.isFinite(settings.freeShippingThreshold)
        ? settings.freeShippingThreshold
        : 999;
    const shippingFee =
      typeof settings.shippingFee === "number" && Number.isFinite(settings.shippingFee)
        ? settings.shippingFee
        : 99;
    const shipping = discountedSubtotal >= freeThreshold || discountedSubtotal === 0 ? 0 : shippingFee;
    const total = discountedSubtotal + shipping;
    const expectedAmountPaise = Math.round(total * 100);

    if (expectedAmountPaise <= 0) {
      return NextResponse.json(
        { error: "Order payable amount must be greater than ₹0." },
        { status: 400 }
      );
    }

    const now = new Date();

    // 5. Create pending order document
    const insertResult = await db.collection("orders").insertOne({
      userId: session ? new ObjectId(session.id) : undefined,
      items: orderItems,
      customer: normalizedCustomer,
      subtotal,
      discount,
      couponCode: appliedCouponCode || undefined,
      shipping,
      total,
      currency: "INR",
      expectedAmountPaise,
      status: "pending",
      paymentStatus: "pending",
      createdAt: now,
      updatedAt: now,
    });

    const orderId = String(insertResult.insertedId);

    // 6. Generate Razorpay order and bind razorpayOrderId directly to the MongoDB order
    let payment;
    try {
      const razorpay = getRazorpay();
      payment = await razorpay.orders.create({
        amount: expectedAmountPaise,
        currency: "INR",
        receipt: orderId,
      });

      await db.collection("orders").updateOne(
        { _id: insertResult.insertedId },
        { $set: { razorpayOrderId: payment.id, updatedAt: new Date() } }
      );
    } catch (paymentError) {
      captureException("razorpay_order_create_error", paymentError, { orderId });
      await db.collection("orders").deleteOne({ _id: insertResult.insertedId }).catch(() => {});
      return NextResponse.json(
        { error: "Payment gateway is temporarily unavailable. Please try again." },
        { status: 503 }
      );
    }

    const orderToken = await createOrderAccessToken(orderId, normalizedCustomer.email);

    return NextResponse.json({
      orderId,
      orderToken,
      payment,
      keyId: process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID,
    });
  } catch (error) {
    captureException("order_create_error", error);

    const errorMessage = error instanceof Error ? error.message : "ORDER_FAILED";
    const mapped = ERROR_MESSAGES[errorMessage];

    if (mapped) {
      return NextResponse.json({ error: mapped.message }, { status: mapped.status });
    }

    return NextResponse.json({ error: "Could not create order. Please try again." }, { status: 500 });
  }
}
