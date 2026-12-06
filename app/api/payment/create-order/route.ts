import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/db";
import { getSession, verifyOrderAccessToken } from "@/lib/auth";
import { getRazorpay } from "@/lib/razorpay";
import { paymentCreateOrderSchema } from "@/lib/validations";
import { parseJsonBody } from "@/lib/utils";
import { rateLimit } from "@/lib/rate-limit";
import { captureException } from "@/lib/monitoring";

/**
 * Creates (or returns) a Razorpay order strictly bound to an existing unpaid ArtCanvas order.
 * Never trusts client-supplied amounts.
 */
export async function POST(req: Request) {
  const limited = rateLimit(req, "payment_create_order", 20, 5 * 60 * 1000);
  if (limited) return limited;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const parsed = paymentCreateOrderSchema.safeParse(parsedBody.data);
  if (!parsed.success) {
    return NextResponse.json({ error: "Order ID is required." }, { status: 400 });
  }

  const { orderId, orderToken } = parsed.data;
  if (!ObjectId.isValid(orderId)) {
    return NextResponse.json({ error: "Invalid order ID." }, { status: 400 });
  }

  try {
    const db = await getDb();
    const orderDoc = await db.collection("orders").findOne({ _id: new ObjectId(orderId) });
    if (!orderDoc) {
      return NextResponse.json({ error: "Order not found." }, { status: 404 });
    }

    // Authorize either authenticated owner/admin or valid signed guest orderToken
    const session = await getSession();
    const isAdmin = session?.role === "admin";
    const isOwner = Boolean(session && orderDoc.userId && String(orderDoc.userId) === session.id);
    const hasToken = orderToken ? await verifyOrderAccessToken(orderToken, orderId) : false;

    if (!isAdmin && !isOwner && !hasToken) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (orderDoc.paymentStatus === "paid") {
      return NextResponse.json({ error: "Order has already been paid." }, { status: 409 });
    }

    const amountPaise = Math.round(Number(orderDoc.total) * 100);
    if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
      return NextResponse.json({ error: "Invalid order total." }, { status: 400 });
    }

    // Return existing bound Razorpay order if already created for the same amount
    if (orderDoc.razorpayOrderId && orderDoc.expectedAmountPaise === amountPaise) {
      return NextResponse.json({
        id: orderDoc.razorpayOrderId,
        amount: amountPaise,
        currency: "INR",
        receipt: orderId,
      });
    }

    const razorpay = getRazorpay();
    const rzpOrder = await razorpay.orders.create({
      amount: amountPaise,
      currency: "INR",
      receipt: orderId,
    });

    await db.collection("orders").updateOne(
      { _id: new ObjectId(orderId) },
      {
        $set: {
          razorpayOrderId: rzpOrder.id,
          expectedAmountPaise: amountPaise,
          currency: "INR",
          updatedAt: new Date(),
        },
      }
    );

    return NextResponse.json(rzpOrder);
  } catch (error) {
    captureException("razorpay_create_order_error", error, { orderId });
    return NextResponse.json(
      { error: "Payment gateway is not configured or unavailable." },
      { status: 503 }
    );
  }
}
