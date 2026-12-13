import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb, getMongoClient } from "@/lib/db";
import { verifyRazorpayWebhookSignature } from "@/lib/razorpay";
import { sendAndRecordOrderNotification } from "@/lib/email";
import { captureException, logEvent } from "@/lib/monitoring";

interface RazorpayWebhookPayload {
  event?: string;
  account_id?: string;
  payload?: {
    payment?: {
      entity?: {
        id?: string;
        order_id?: string;
        amount?: number;
        currency?: string;
        status?: string;
      };
    };
    order?: {
      entity?: {
        id?: string;
        receipt?: string;
        amount?: number;
        amount_paid?: number;
        currency?: string;
        status?: string;
      };
    };
  };
}

function isDuplicateKeyError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: number }).code === 11000
  );
}

export async function POST(req: Request) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
  if (!secret) {
    captureException("webhook_misconfigured", new Error("Missing RAZORPAY_WEBHOOK_SECRET"));
    return NextResponse.json({ error: "Webhook verification is not configured." }, { status: 503 });
  }

  const signature = req.headers.get("x-razorpay-signature")?.trim() || "";
  if (!signature) {
    logEvent("warn", "webhook_missing_signature");
    return NextResponse.json({ error: "Missing webhook signature." }, { status: 401 });
  }

  // Read original raw body BEFORE JSON parsing so signature validation hashes exact wire bytes
  const rawBody = await req.text();
  if (!rawBody) {
    return NextResponse.json({ error: "Empty webhook payload." }, { status: 400 });
  }

  if (!verifyRazorpayWebhookSignature(rawBody, signature, secret)) {
    logEvent("warn", "webhook_invalid_signature");
    return NextResponse.json({ error: "Invalid webhook signature." }, { status: 401 });
  }

  let parsed: RazorpayWebhookPayload;
  try {
    parsed = JSON.parse(rawBody) as RazorpayWebhookPayload;
  } catch {
    return NextResponse.json({ error: "Malformed webhook JSON." }, { status: 400 });
  }

  const eventType = String(parsed.event || "").trim();
  if (!eventType) {
    return NextResponse.json({ error: "Missing webhook event type." }, { status: 400 });
  }

  const headerEventId = req.headers.get("x-razorpay-event-id")?.trim();
  const eventId =
    headerEventId ||
    `sha256:${crypto.createHash("sha256").update(rawBody).digest("hex")}`;

  const paymentEntity = parsed.payload?.payment?.entity;
  const orderEntity = parsed.payload?.order?.entity;
  const razorpayOrderId = paymentEntity?.order_id || orderEntity?.id || "";
  const paymentId = paymentEntity?.id || "";

  // Acknowledge non-order events safely so Razorpay does not retry unhandled notifications
  if (!["payment.captured", "payment.failed", "order.paid"].includes(eventType)) {
    logEvent("info", "webhook_event_ignored", { eventId, eventType });
    return NextResponse.json({ ok: true, ignored: true });
  }

  if (!razorpayOrderId) {
    logEvent("warn", "webhook_missing_order_ref", { eventId, eventType });
    return NextResponse.json({ error: "Missing Razorpay order reference." }, { status: 400 });
  }

  try {
    const db = await getDb();
    const webhookEventsCol = db.collection("webhookEvents");
    const ordersCol = db.collection("orders");

    // Fast path idempotency check
    const existingEvent = await webhookEventsCol.findOne({ eventId });
    if (existingEvent) {
      logEvent("info", "webhook_duplicate_skipped", { eventId, eventType });
      return NextResponse.json({ ok: true, duplicate: true });
    }

    // Bind exclusively to a stored ArtCanvas order matching razorpayOrderId
    const order = await ordersCol.findOne({ razorpayOrderId });
    if (!order) {
      logEvent("warn", "webhook_unknown_order", { eventId, eventType, razorpayOrderId });
      return NextResponse.json({ error: "Order binding not found." }, { status: 404 });
    }

    const expectedAmountPaise =
      typeof order.expectedAmountPaise === "number"
        ? order.expectedAmountPaise
        : Math.round(Number(order.total) * 100);

    const payloadAmount =
      eventType === "order.paid"
        ? (orderEntity?.amount_paid ?? orderEntity?.amount ?? paymentEntity?.amount)
        : (paymentEntity?.amount ?? orderEntity?.amount);
    const payloadCurrency = String(paymentEntity?.currency || orderEntity?.currency || "").toUpperCase();
    const isCompletionEvent = eventType === "payment.captured" || eventType === "order.paid";

    if ((isCompletionEvent && payloadCurrency !== "INR") || (payloadCurrency && payloadCurrency !== "INR")) {
      logEvent("warn", "webhook_currency_mismatch", {
        eventId,
        eventType,
        orderId: String(order._id),
        payloadCurrency,
      });
      return NextResponse.json({ error: "Currency mismatch." }, { status: 400 });
    }

    if (
      (isCompletionEvent && (typeof payloadAmount !== "number" || !Number.isFinite(payloadAmount))) ||
      (typeof payloadAmount === "number" && payloadAmount !== expectedAmountPaise)
    ) {
      logEvent("warn", "webhook_amount_mismatch", {
        eventId,
        eventType,
        orderId: String(order._id),
        amountPresent: typeof payloadAmount === "number",
      });
      return NextResponse.json({ error: "Amount mismatch." }, { status: 400 });
    }

    // Out-of-order protection: never downgrade an already paid order on late payment.failed
    if (eventType === "payment.failed") {
      if (order.paymentStatus === "paid") {
        try {
          await webhookEventsCol.insertOne({
            eventId,
            eventType,
            orderId: String(order._id),
            razorpayOrderId,
            outcome: "ignored_already_paid",
            processedAt: new Date(),
          });
        } catch (dupErr) {
          if (isDuplicateKeyError(dupErr)) {
            return NextResponse.json({ ok: true, duplicate: true });
          }
          throw dupErr;
        }
        logEvent("info", "webhook_failed_after_paid_ignored", {
          eventId,
          orderId: String(order._id),
        });
        return NextResponse.json({ ok: true, ignoredOutOfOrder: true });
      }

      const client = await getMongoClient();
      const session = client.startSession();
      try {
        await session.withTransaction(async () => {
          await webhookEventsCol.insertOne(
            {
              eventId,
              eventType,
              orderId: String(order._id),
              razorpayOrderId,
              paymentId: paymentId || undefined,
              outcome: "marked_failed",
              processedAt: new Date(),
            },
            { session }
          );

          await ordersCol.updateOne(
            { _id: order._id, paymentStatus: "pending" },
            {
              $set: {
                paymentStatus: "failed",
                webhookLastEvent: eventType,
                updatedAt: new Date(),
              },
            },
            { session }
          );
        });
      } catch (txErr) {
        if (isDuplicateKeyError(txErr)) {
          return NextResponse.json({ ok: true, duplicate: true });
        }
        throw txErr;
      } finally {
        await session.endSession();
      }

      logEvent("info", "webhook_payment_failed_recorded", {
        eventId,
        orderId: String(order._id),
      });
      return NextResponse.json({ ok: true, status: "failed" });
    }

    // Success branch: payment.captured or order.paid (fail closed on status)
    if (eventType === "payment.captured" && paymentEntity?.status !== "captured") {
      return NextResponse.json({ error: "Payment status is not captured." }, { status: 400 });
    }
    if (eventType === "order.paid" && orderEntity?.status !== "paid") {
      return NextResponse.json({ error: "Order status is not paid." }, { status: 400 });
    }

    const client = await getMongoClient();
    const session = client.startSession();
    let shouldNotifyPaid = false;

    try {
      await session.withTransaction(async () => {
        await webhookEventsCol.insertOne(
          {
            eventId,
            eventType,
            orderId: String(order._id),
            razorpayOrderId,
            paymentId: paymentId || undefined,
            outcome: "verified_paid",
            processedAt: new Date(),
          },
          { session }
        );

        const claimed = await ordersCol.findOneAndUpdate(
          { _id: order._id, paymentStatus: { $in: ["pending", "failed"] } },
          {
            $set: {
              paymentStatus: "paid",
              status: "paid",
              ...(paymentId ? { paymentId } : {}),
              webhookVerified: true,
              webhookLastEvent: eventType,
              updatedAt: new Date(),
            },
          },
          { session, returnDocument: "after" }
        );

        // Only decrement stock if THIS webhook transitioned order from unpaid -> paid (prevents double-decrement after /api/payment/verify)
        if (claimed) {
          shouldNotifyPaid = true;
          const productsCol = db.collection("products");
          const couponsCol = db.collection("coupons");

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
        }
      });
    } catch (txErr) {
      if (isDuplicateKeyError(txErr)) {
        return NextResponse.json({ ok: true, duplicate: true });
      }
      if (txErr instanceof Error && txErr.message === "OUT_OF_STOCK") {
        captureException("webhook_stock_conflict", txErr, {
          eventId,
          orderId: String(order._id),
        });
        return NextResponse.json({ error: "Stock conflict while processing webhook." }, { status: 409 });
      }
      throw txErr;
    } finally {
      await session.endSession();
    }

    if (shouldNotifyPaid) {
      sendAndRecordOrderNotification({
        orderId: String(order._id),
        type: "payment_confirmed",
        targetStatus: "paid",
      }).catch((emailErr) => {
        captureException("webhook_notification_error", emailErr, { orderId: String(order._id) });
      });
    }

    logEvent("info", "webhook_processed", {
      eventId,
      eventType,
      orderId: String(order._id),
      transitionedToPaid: shouldNotifyPaid,
    });
    return NextResponse.json({ ok: true, alreadyPaid: !shouldNotifyPaid });
  } catch (err) {
    captureException("webhook_processing_error", err, { eventId, eventType });
    return NextResponse.json({ error: "Webhook processing failed." }, { status: 500 });
  }
}
