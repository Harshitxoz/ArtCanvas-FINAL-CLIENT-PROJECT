import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { getSession, requireAdmin, verifyOrderAccessToken } from "@/lib/auth";
import { orderStatusSchema, orderShippingSchema, orderRefundSchema } from "@/lib/validations";
import { getRazorpay } from "@/lib/razorpay";
import { sendAndRecordOrderNotification, type ShippingNotificationData } from "@/lib/email";
import { parseJsonBody } from "@/lib/utils";
import type { OrderStatus, NotificationType } from "@/types";

const FULFILLMENT_STATUSES = new Set(["paid", "processing", "packed", "shipped", "delivered"]);

const resendNotificationSchema = z.object({
  action: z.literal("resend_notification"),
  notificationType: z
    .enum([
      "payment_confirmed",
      "order_status_update",
      "order_shipped",
      "order_delivered",
      "order_cancelled",
      "order_refunded",
    ])
    .optional(),
  status: z
    .enum(["pending", "paid", "processing", "packed", "shipped", "delivered", "cancelled", "refunded"])
    .optional(),
  customMessage: z.string().max(2000).optional(),
});

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

  const user = await getSession();
  const url = new URL(req.url);
  const token = url.searchParams.get("token") || req.headers.get("x-order-token") || "";
  const hasToken = token ? await verifyOrderAccessToken(token, id) : false;

  if (!user && !hasToken) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const db = await getDb();
    const o = await db.collection("orders").findOne({ _id: new ObjectId(id) });
    if (!o) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const isAdmin = user?.role === "admin";
    const isOwner = Boolean(user && o.userId && String(o.userId) === user.id);

    if (!isAdmin && !isOwner && !hasToken) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    // Never expose internal admin notes to non-admin callers
    if (!isAdmin) {
      const { adminShippingNotes: _ignored, notifications: _notifs, ...safeOrder } = o as Record<string, unknown>;
      void _ignored;
      void _notifs;
      return NextResponse.json({ ...safeOrder, _id: String(o._id) });
    }

    return NextResponse.json({ ...o, _id: String(o._id) });
  } catch {
    return NextResponse.json({ error: "Database unavailable" }, { status: 503 });
  }
}

function cleanShipping(data: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const k of ["shippingCarrier", "trackingNumber", "trackingUrl", "estimatedDelivery", "adminShippingNotes", "customerMessage"]) {
    if (data[k] !== undefined) out[k] = data[k];
  }
  return out;
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await params;
    if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

    const parsedBody = await parseJsonBody<Record<string, unknown>>(req);
    if (!parsedBody.ok) return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    const body = parsedBody.data;

    if (body && body.action === "resend_notification") {
      const resendParsed = resendNotificationSchema.safeParse(body);
      if (!resendParsed.success) {
        return NextResponse.json({ error: "Invalid notification resend payload" }, { status: 400 });
      }
      const type: NotificationType = resendParsed.data.notificationType || "order_status_update";
      const targetStatus: OrderStatus = resendParsed.data.status || "processing";
      const result = await sendAndRecordOrderNotification({
        orderId: id,
        type,
        targetStatus,
        forceResend: true,
        customMessage: resendParsed.data.customMessage,
      });
      return NextResponse.json(result);
    }

    const parsed = orderStatusSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid status data", details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const db = await getDb();
    const existingOrder = await db.collection("orders").findOne({ _id: new ObjectId(id) });
    if (!existingOrder) return NextResponse.json({ error: "Order not found" }, { status: 404 });

    const newStatus = parsed.data.status;

    // BUG-15: Prevent unpaid orders from being marked paid, processing, packed, shipped, or delivered
    if (existingOrder.paymentStatus !== "paid" && FULFILLMENT_STATUSES.has(newStatus)) {
      return NextResponse.json(
        { error: "Cannot fulfill or ship an unpaid order. Payment must be verified first." },
        { status: 409 }
      );
    }

    const shippingUpdates: Record<string, unknown> = {};
    if (parsed.data.shippingCarrier !== undefined) shippingUpdates.shippingCarrier = parsed.data.shippingCarrier;
    if (parsed.data.trackingNumber !== undefined) shippingUpdates.trackingNumber = parsed.data.trackingNumber;
    if (parsed.data.trackingUrl !== undefined) shippingUpdates.trackingUrl = parsed.data.trackingUrl;
    if (parsed.data.estimatedDelivery !== undefined) shippingUpdates.estimatedDelivery = parsed.data.estimatedDelivery;
    if (parsed.data.customerMessage !== undefined) shippingUpdates.customerMessage = parsed.data.customerMessage;

    const result = await db.collection("orders").updateOne(
      { _id: new ObjectId(id) },
      {
        $set: {
          status: newStatus,
          ...shippingUpdates,
          updatedAt: new Date(),
        },
      }
    );

    if (!result.matchedCount) return NextResponse.json({ error: "Order not found" }, { status: 404 });

    let notificationResult = null;
    const shouldNotify = parsed.data.notifyCustomer !== false;
    const isStatusChanged = existingOrder.status !== newStatus;
    const isNewTrackingAdded =
      newStatus === "shipped" &&
      Boolean(parsed.data.trackingNumber) &&
      parsed.data.trackingNumber !== (existingOrder.trackingNumber || "");

    if (shouldNotify && (isStatusChanged || isNewTrackingAdded)) {
      let notifType: NotificationType = "order_status_update";
      if (newStatus === "shipped") notifType = "order_shipped";
      else if (newStatus === "delivered") notifType = "order_delivered";
      else if (newStatus === "cancelled") notifType = "order_cancelled";
      else if (newStatus === "refunded") notifType = "order_refunded";

      const shippingPayload: ShippingNotificationData = {
        shippingCarrier: (parsed.data.shippingCarrier || existingOrder.shippingCarrier) as string | undefined,
        trackingNumber: (parsed.data.trackingNumber || existingOrder.trackingNumber) as string | undefined,
        trackingUrl: (parsed.data.trackingUrl || existingOrder.trackingUrl) as string | undefined,
        estimatedDelivery: (parsed.data.estimatedDelivery || existingOrder.estimatedDelivery) as string | undefined,
        customerMessage: parsed.data.customerMessage,
      };

      notificationResult = await sendAndRecordOrderNotification({
        orderId: id,
        type: notifType,
        targetStatus: newStatus,
        shippingData: shippingPayload,
        customMessage: parsed.data.customerMessage,
      });
    }

    return NextResponse.json({ ok: true, status: newStatus, notification: notificationResult });
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    if (message === "UNAUTHORIZED") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    return NextResponse.json({ error: "Could not update order status" }, { status: 500 });
  }
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await params;
    if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

    const parsedBody = await parseJsonBody(req);
    if (!parsedBody.ok) return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });

    const parsed = orderShippingSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid shipping data", details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const db = await getDb();
    const existingOrder = await db.collection("orders").findOne({ _id: new ObjectId(id) });
    if (!existingOrder) return NextResponse.json({ error: "Order not found" }, { status: 404 });

    const cleaned = cleanShipping(parsed.data);
    const hasShippingFields = Boolean(
      cleaned.shippingCarrier || cleaned.trackingNumber || cleaned.trackingUrl || cleaned.estimatedDelivery
    );

    // BUG-15: Allow internal adminShippingNotes on any order, but block shipping/dispatch updates on unpaid orders
    if (existingOrder.paymentStatus !== "paid" && hasShippingFields) {
      return NextResponse.json(
        { error: "Cannot ship or add courier tracking to an unpaid order." },
        { status: 409 }
      );
    }

    const update: Record<string, unknown> = { ...cleaned, updatedAt: new Date() };

    let targetStatus = existingOrder.status;
    if (
      existingOrder.paymentStatus === "paid" &&
      cleaned.trackingNumber &&
      ["paid", "processing", "packed"].includes(existingOrder.status)
    ) {
      update.status = "shipped";
      targetStatus = "shipped";
    }

    const result = await db.collection("orders").updateOne({ _id: new ObjectId(id) }, { $set: update });
    if (!result.matchedCount) return NextResponse.json({ error: "Order not found" }, { status: 404 });

    let notificationResult = null;
    const hasStatusChangedToShipped = update.status === "shipped" && existingOrder.status !== "shipped";
    const hasTrackingChanged = Boolean(
      cleaned.trackingNumber && cleaned.trackingNumber !== (existingOrder.trackingNumber || "")
    );

    if (
      existingOrder.paymentStatus === "paid" &&
      parsed.data.notifyCustomer !== false &&
      cleaned.trackingNumber &&
      (hasStatusChangedToShipped || hasTrackingChanged)
    ) {
      const shippingPayload: ShippingNotificationData = {
        shippingCarrier: String(cleaned.shippingCarrier || ""),
        trackingNumber: String(cleaned.trackingNumber || ""),
        trackingUrl: String(cleaned.trackingUrl || ""),
        estimatedDelivery: String(cleaned.estimatedDelivery || ""),
        customerMessage: String(cleaned.customerMessage || ""),
      };

      notificationResult = await sendAndRecordOrderNotification({
        orderId: id,
        type: "order_shipped",
        targetStatus,
        shippingData: shippingPayload,
      });
    }

    return NextResponse.json({ ok: true, status: targetStatus, notification: notificationResult });
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    if (message === "UNAUTHORIZED") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    return NextResponse.json({ error: "Could not update shipping" }, { status: 500 });
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await params;
    if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

    const parsedBody = await parseJsonBody(req);
    if (!parsedBody.ok) return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });

    const parsed = orderRefundSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid refund data", details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const db = await getDb();
    const order = await db.collection("orders").findOne({ _id: new ObjectId(id) });
    if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });
    if (order.paymentStatus !== "paid" || !order.paymentId) {
      return NextResponse.json({ error: "This order has no verified paid payment to refund." }, { status: 409 });
    }
    if (order.refund && order.refund.id) {
      return NextResponse.json({ error: "This order has already been refunded." }, { status: 409 });
    }

    const refundAmount = parsed.data.amount;
    if (refundAmount <= 0 || refundAmount > Number(order.total)) {
      return NextResponse.json(
        { error: "Refund amount must be greater than 0 and not exceed the order total." },
        { status: 400 }
      );
    }

    const razorpay = getRazorpay();
    const razorpayRefund = await razorpay.payments.refund(order.paymentId, {
      amount: Math.round(refundAmount * 100),
      notes: { orderId: String(order._id) },
    });
    const refundId = String(razorpayRefund?.id || `${order.paymentId}_refund`);
    const now = new Date();

    const refundData = {
      id: refundId,
      amount: refundAmount,
      createdAt: now.toISOString(),
      note: parsed.data.note || "",
    };

    await db.collection("orders").updateOne(
      { _id: new ObjectId(id) },
      {
        $set: {
          refund: refundData,
          status: "refunded",
          updatedAt: now,
        },
      }
    );

    sendAndRecordOrderNotification({
      orderId: id,
      type: "order_refunded",
      targetStatus: "refunded",
      refundData,
    }).catch((err) => {
      console.error("[REFUND_NOTIFICATION_WARNING]", err);
    });

    return NextResponse.json({ ok: true, refundId });
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    if (message === "UNAUTHORIZED") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (message === "Razorpay is not configured.") {
      return NextResponse.json({ error: "Payment gateway is not configured." }, { status: 503 });
    }
    return NextResponse.json(
      { error: "Could not process refund. Please verify the payment details and try again." },
      { status: 500 }
    );
  }
}
