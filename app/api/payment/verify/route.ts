import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb, getMongoClient } from "@/lib/db";
import { getRazorpay, verifyRazorpaySignature } from "@/lib/razorpay";
import { sendAndRecordOrderNotification } from "@/lib/email";
import { paymentVerifySchema } from "@/lib/validations";
import { parseJsonBody } from "@/lib/utils";
import { captureException } from "@/lib/monitoring";
import { rateLimit } from "@/lib/rate-limit";

export async function POST(req: Request) {
  const limited = rateLimit(req, "payment_verify", 20, 5 * 60 * 1000);
  if (limited) return limited;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const parsed = paymentVerifySchema.safeParse(parsedBody.data);
  if (!parsed.success) {
    return NextResponse.json({ error: "Missing or invalid payment fields." }, { status: 400 });
  }

  const { orderId, razorpayOrderId, paymentId, signature } = parsed.data;
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "Payment gateway not configured." }, { status: 503 });
  }

  if (!ObjectId.isValid(orderId)) {
    return NextResponse.json({ error: "Invalid order id." }, { status: 400 });
  }

  try {
    const db = await getDb();
    const orderObjectId = new ObjectId(orderId);
    const order = await db.collection("orders").findOne({ _id: orderObjectId });
    if (!order) {
      return NextResponse.json({ error: "Order not found." }, { status: 404 });
    }

    // Prevent cross-order signature reuse: order must have a stored razorpayOrderId matching payload
    if (!order.razorpayOrderId || order.razorpayOrderId !== razorpayOrderId) {
      return NextResponse.json(
        { error: "Payment order does not match this ArtCanvas order." },
        { status: 400 }
      );
    }

    // Verify Razorpay HMAC-SHA256 signature against the stored razorpayOrderId
    if (!verifyRazorpaySignature(order.razorpayOrderId, paymentId, signature, secret)) {
      return NextResponse.json({ error: "Invalid payment signature." }, { status: 400 });
    }

    // Idempotent duplicate verification handling
    if (order.paymentStatus === "paid") {
      if (order.paymentId === paymentId) {
        return NextResponse.json({ ok: true, alreadyPaid: true });
      }
      return NextResponse.json({ error: "Order is already paid with another transaction." }, { status: 409 });
    }

    // Server-side verification via official Razorpay SDK: amount, currency, order_id, and captured status
    const expectedAmountPaise = Math.round(Number(order.total) * 100);
    let rzpPayment: {
      id?: string;
      order_id?: string;
      amount?: number | string;
      currency?: string;
      status?: string;
    };

    try {
      const razorpay = getRazorpay();
      rzpPayment = await razorpay.payments.fetch(paymentId);
    } catch (sdkErr) {
      console.error("[RAZORPAY_FETCH_PAYMENT_ERROR]", sdkErr instanceof Error ? sdkErr.message : sdkErr);
      return NextResponse.json(
        { error: "Unable to verify payment status with payment gateway." },
        { status: 502 }
      );
    }

    if (rzpPayment.order_id !== order.razorpayOrderId) {
      return NextResponse.json({ error: "Gateway payment does not match order." }, { status: 400 });
    }
    if (String(rzpPayment.currency || "").toUpperCase() !== "INR") {
      return NextResponse.json({ error: "Invalid payment currency." }, { status: 400 });
    }
    if (Number(rzpPayment.amount) !== expectedAmountPaise) {
      return NextResponse.json({ error: "Paid amount does not match order total." }, { status: 400 });
    }
    if (rzpPayment.status !== "captured") {
      return NextResponse.json(
        { error: "Payment has not been captured by the gateway." },
        { status: 409 }
      );
    }

    // Atomic transaction: mark order paid + decrement stock safely without overselling
    const client = await getMongoClient();
    const session = client.startSession();
    let alreadyPaidResult = false;

    try {
      await session.withTransaction(async () => {
        const ordersCol = db.collection("orders");
        const productsCol = db.collection("products");
        const couponsCol = db.collection("coupons");

        const claimed = await ordersCol.findOneAndUpdate(
          { _id: orderObjectId, paymentStatus: "pending" },
          {
            $set: {
              paymentStatus: "paid",
              status: "paid",
              paymentId,
              updatedAt: new Date(),
            },
          },
          { session, returnDocument: "after" }
        );

        if (!claimed) {
          const current = await ordersCol.findOne({ _id: orderObjectId }, { session });
          if (current?.paymentStatus === "paid") {
            alreadyPaidResult = true;
            return;
          }
          throw new Error("ORDER_STATE_CONFLICT");
        }

        for (const item of order.items || []) {
          const qty = Number(item.quantity);
          if (!ObjectId.isValid(String(item.productId)) || !Number.isInteger(qty) || qty <= 0) {
            throw new Error("OUT_OF_STOCK");
          }
          const stockRes = await productsCol.updateOne(
            {
              _id: new ObjectId(String(item.productId)),
              sizes: { $elemMatch: { label: item.size, stock: { $gte: qty } } },
            },
            {
              $inc: { "sizes.$.stock": -qty },
              $set: { updatedAt: new Date() },
            },
            { session }
          );
          if (stockRes.modifiedCount !== 1) {
            throw new Error("OUT_OF_STOCK");
          }
        }

        if (order.couponCode) {
          await couponsCol.updateOne(
            { code: order.couponCode, active: true },
            { $inc: { usedCount: 1 } },
            { session }
          );
        }
      });
    } catch (txErr) {
      if (txErr instanceof Error && txErr.message === "OUT_OF_STOCK") {
        return NextResponse.json(
          { error: "One or more artworks in your order just sold out." },
          { status: 409 }
        );
      }
      if (txErr instanceof Error && txErr.message === "ORDER_STATE_CONFLICT") {
        return NextResponse.json({ error: "Order payment state conflict." }, { status: 409 });
      }
      throw txErr;
    } finally {
      await session.endSession();
    }

    if (alreadyPaidResult) {
      return NextResponse.json({ ok: true, alreadyPaid: true });
    }

    // Trigger transactional order confirmation email asynchronously with MongoDB idempotency
    sendAndRecordOrderNotification({
      orderId,
      type: "payment_confirmed",
      targetStatus: "paid",
    }).catch((emailErr) => {
      console.error("[EMAIL_DISPATCH_WARNING]", emailErr);
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    captureException("payment_verify_error", err, { orderId });
    return NextResponse.json({ error: "Could not verify payment." }, { status: 500 });
  }
}
