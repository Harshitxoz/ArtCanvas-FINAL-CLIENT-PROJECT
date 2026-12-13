import crypto from "node:crypto";
import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockDb = {
  collection: vi.fn(),
};
const mockStartSession = vi.fn();

vi.mock("@/lib/db", () => ({
  getDb: vi.fn(async () => mockDb),
  getMongoClient: vi.fn(async () => ({ startSession: mockStartSession })),
}));

const mockSendNotification = vi.fn(async (_arg: unknown) => {
  void _arg;
  return { ok: true };
});
vi.mock("@/lib/email", () => ({
  sendAndRecordOrderNotification: (arg: unknown) => mockSendNotification(arg),
}));

import { verifyRazorpayWebhookSignature } from "@/lib/razorpay";
import { POST as webhookPOST } from "@/app/api/payment/webhook/route";

const WEBHOOK_SECRET = "whsec_artcanvas_test_secret_123456";

function signRawBody(rawBody: string, secret = WEBHOOK_SECRET) {
  return crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
}

function makeWebhookReq(
  rawBody: string,
  options?: { signature?: string | null; eventId?: string }
) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (options?.signature !== null) {
    headers["x-razorpay-signature"] = options?.signature ?? signRawBody(rawBody);
  }
  if (options?.eventId) {
    headers["x-razorpay-event-id"] = options.eventId;
  }
  return new Request("http://localhost:3000/api/payment/webhook", {
    method: "POST",
    headers,
    body: rawBody,
  });
}

describe("Razorpay Webhook Signature, Idempotency & Edge Cases (REL-01)", () => {
  beforeEach(() => {
    process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
    mockDb.collection.mockReset();
    mockStartSession.mockReset();
    mockSendNotification.mockClear();
  });

  it("1-4. Validates original raw-body signature and rejects missing, invalid, or modified payload signatures", async () => {
    const rawBody = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_1", order_id: "order_rzp_1", amount: 500000, currency: "INR", status: "captured" } } },
    });

    expect(verifyRazorpayWebhookSignature(rawBody, signRawBody(rawBody), WEBHOOK_SECRET)).toBe(true);

    // Missing signature -> 401
    const missingSigRes = await webhookPOST(makeWebhookReq(rawBody, { signature: null }));
    expect(missingSigRes.status).toBe(401);

    // Invalid signature -> 401
    const badSigRes = await webhookPOST(makeWebhookReq(rawBody, { signature: "0".repeat(64) }));
    expect(badSigRes.status).toBe(401);

    // Modified payload signed with original signature -> 401
    const originalSig = signRawBody(rawBody);
    const tamperedBody = rawBody.replace("500000", "100");
    const modRes = await webhookPOST(makeWebhookReq(tamperedBody, { signature: originalSig }));
    expect(modRes.status).toBe(401);
  });

  it("5. Skips duplicate webhook event IDs safely with HTTP 200", async () => {
    const rawBody = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_dup", order_id: "order_rzp_dup", amount: 250000, currency: "INR", status: "captured" } } },
    });

    mockDb.collection.mockImplementation((name: string) => {
      if (name === "webhookEvents") {
        return { findOne: async () => ({ eventId: "evt_dup_001", outcome: "verified_paid" }) };
      }
      return {};
    });

    const res = await webhookPOST(makeWebhookReq(rawBody, { eventId: "evt_dup_001" }));
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.duplicate).toBe(true);
    expect(mockStartSession).not.toHaveBeenCalled();
  });

  it("6. Handles payment.captured inside atomic transaction, decrementing stock once and triggering notification", async () => {
    const orderId = new ObjectId();
    const prodId = new ObjectId();
    const rawBody = JSON.stringify({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_cap_ok",
            order_id: "order_rzp_cap",
            amount: 450000,
            currency: "INR",
            status: "captured",
          },
        },
      },
    });

    const webhookInsert = vi.fn(async () => ({ insertedId: new ObjectId() }));
    const orderFindAndUpdate = vi.fn(async () => ({ _id: orderId, paymentStatus: "paid", status: "paid" }));
    const productUpdate = vi.fn(async () => ({ modifiedCount: 1 }));

    mockDb.collection.mockImplementation((name: string) => {
      if (name === "webhookEvents") return { findOne: async () => null, insertOne: webhookInsert };
      if (name === "orders") {
        return {
          findOne: async () => ({
            _id: orderId,
            razorpayOrderId: "order_rzp_cap",
            total: 4500,
            expectedAmountPaise: 450000,
            paymentStatus: "pending",
            items: [{ productId: String(prodId), size: "24x36", quantity: 1 }],
          }),
          findOneAndUpdate: orderFindAndUpdate,
        };
      }
      if (name === "products") return { updateOne: productUpdate };
      return { updateOne: vi.fn() };
    });

    mockStartSession.mockReturnValue({
      withTransaction: async (fn: () => Promise<void>) => await fn(),
      endSession: async () => {},
    });

    const res = await webhookPOST(makeWebhookReq(rawBody, { eventId: "evt_cap_001" }));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.ok).toBe(true);
    expect(data.alreadyPaid).toBe(false);
    expect(webhookInsert).toHaveBeenCalledTimes(1);
    expect(orderFindAndUpdate).toHaveBeenCalledTimes(1);
    expect(productUpdate).toHaveBeenCalledWith(
      { _id: prodId, sizes: { $elemMatch: { label: "24x36", stock: { $gte: 1 } } } },
      expect.objectContaining({ $inc: { "sizes.$.stock": -1 } }),
      expect.anything()
    );
    expect(mockSendNotification).toHaveBeenCalledTimes(1);
  });

  it("7. Handles payment.failed on pending orders without decrementing stock", async () => {
    const orderId = new ObjectId();
    const rawBody = JSON.stringify({
      event: "payment.failed",
      payload: {
        payment: {
          entity: {
            id: "pay_fail_1",
            order_id: "order_rzp_fail",
            amount: 200000,
            currency: "INR",
            status: "failed",
          },
        },
      },
    });

    const ordersUpdate = vi.fn(async () => ({ modifiedCount: 1 }));
    mockDb.collection.mockImplementation((name: string) => {
      if (name === "webhookEvents") return { findOne: async () => null, insertOne: vi.fn() };
      if (name === "orders") {
        return {
          findOne: async () => ({
            _id: orderId,
            razorpayOrderId: "order_rzp_fail",
            total: 2000,
            expectedAmountPaise: 200000,
            paymentStatus: "pending",
          }),
          updateOne: ordersUpdate,
        };
      }
      return {};
    });
    mockStartSession.mockReturnValue({
      withTransaction: async (fn: () => Promise<void>) => await fn(),
      endSession: async () => {},
    });

    const res = await webhookPOST(makeWebhookReq(rawBody, { eventId: "evt_fail_001" }));
    expect(res.status).toBe(200);
    expect(ordersUpdate).toHaveBeenCalledWith(
      { _id: orderId, paymentStatus: "pending" },
      expect.objectContaining({ $set: expect.objectContaining({ paymentStatus: "failed" }) }),
      expect.anything()
    );
  });

  it("8-10. Rejects amount mismatch, currency mismatch, and cross-order events", async () => {
    const orderId = new ObjectId();
    mockDb.collection.mockImplementation((name: string) => {
      if (name === "webhookEvents") return { findOne: async () => null };
      if (name === "orders") {
        return {
          findOne: async (query: Record<string, unknown>) =>
            query.razorpayOrderId === "order_rzp_real"
              ? { _id: orderId, razorpayOrderId: "order_rzp_real", total: 5000, expectedAmountPaise: 500000, paymentStatus: "pending" }
              : null,
        };
      }
      return {};
    });

    // Amount mismatch -> 400
    const amtBody = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_a", order_id: "order_rzp_real", amount: 100, currency: "INR", status: "captured" } } },
    });
    expect((await webhookPOST(makeWebhookReq(amtBody, { eventId: "evt_amt" }))).status).toBe(400);

    // Currency mismatch -> 400
    const curBody = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_c", order_id: "order_rzp_real", amount: 500000, currency: "USD", status: "captured" } } },
    });
    expect((await webhookPOST(makeWebhookReq(curBody, { eventId: "evt_cur" }))).status).toBe(400);

    // Cross-order / unknown Razorpay order -> 404
    const crossBody = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_x", order_id: "order_rzp_foreign", amount: 500000, currency: "INR", status: "captured" } } },
    });
    expect((await webhookPOST(makeWebhookReq(crossBody, { eventId: "evt_cross" }))).status).toBe(404);
  });

  it("11-12. Prevents duplicate stock decrement on previously verified payment and protects against out-of-order failed events", async () => {
    const orderId = new ObjectId();
    const productUpdate = vi.fn();
    const webhookInsert = vi.fn();

    mockDb.collection.mockImplementation((name: string) => {
      if (name === "webhookEvents") return { findOne: async () => null, insertOne: webhookInsert };
      if (name === "orders") {
        return {
          findOne: async () => ({
            _id: orderId,
            razorpayOrderId: "order_rzp_paid",
            total: 3000,
            expectedAmountPaise: 300000,
            paymentStatus: "paid",
            status: "paid",
            items: [{ productId: String(new ObjectId()), size: "24x36", quantity: 1 }],
          }),
          // Because paymentStatus is already 'paid', conditional claim returns null
          findOneAndUpdate: vi.fn(async () => null),
        };
      }
      if (name === "products") return { updateOne: productUpdate };
      return {};
    });

    mockStartSession.mockReturnValue({
      withTransaction: async (fn: () => Promise<void>) => await fn(),
      endSession: async () => {},
    });

    // Previously processed order receives order.paid -> returns 200 without decrementing stock again
    const paidBody = JSON.stringify({
      event: "order.paid",
      payload: { order: { entity: { id: "order_rzp_paid", amount: 300000, currency: "INR", status: "paid" } } },
    });
    const paidRes = await webhookPOST(makeWebhookReq(paidBody, { eventId: "evt_order_paid" }));
    expect(paidRes.status).toBe(200);
    expect((await paidRes.json()).alreadyPaid).toBe(true);
    expect(productUpdate).not.toHaveBeenCalled();

    // Out-of-order late payment.failed after order is already paid -> ignored, not downgraded
    const failLateBody = JSON.stringify({
      event: "payment.failed",
      payload: { payment: { entity: { id: "pay_late", order_id: "order_rzp_paid", amount: 300000, currency: "INR", status: "failed" } } },
    });
    const failLateRes = await webhookPOST(makeWebhookReq(failLateBody, { eventId: "evt_late_fail" }));
    expect(failLateRes.status).toBe(200);
    expect((await failLateRes.json()).ignoredOutOfOrder).toBe(true);
  });

  it("13. Returns HTTP 500 on database transaction failure so Razorpay safely retries", async () => {
    const orderId = new ObjectId();
    mockDb.collection.mockImplementation((name: string) => {
      if (name === "webhookEvents") return { findOne: async () => null };
      if (name === "orders") {
        return {
          findOne: async () => ({
            _id: orderId,
            razorpayOrderId: "order_rzp_err",
            total: 2500,
            expectedAmountPaise: 250000,
            paymentStatus: "pending",
          }),
        };
      }
      return {};
    });

    mockStartSession.mockReturnValue({
      withTransaction: async () => {
        throw new Error("Transient MongoDB network error");
      },
      endSession: async () => {},
    });

    const body = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_err", order_id: "order_rzp_err", amount: 250000, currency: "INR", status: "captured" } } },
    });
    const res = await webhookPOST(makeWebhookReq(body, { eventId: "evt_tx_err" }));
    expect(res.status).toBe(500);
  });

  it("14. Fails closed when completion events omit amount or lack captured/paid status", async () => {
    const orderId = new ObjectId();
    mockDb.collection.mockImplementation((name: string) => {
      if (name === "webhookEvents") return { findOne: async () => null };
      if (name === "orders") {
        return {
          findOne: async () => ({
            _id: orderId,
            razorpayOrderId: "order_rzp_strict",
            total: 2500,
            expectedAmountPaise: 250000,
            paymentStatus: "pending",
          }),
        };
      }
      return {};
    });

    // Missing payment amount -> 400
    const noAmt = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_no_amt", order_id: "order_rzp_strict", currency: "INR", status: "captured" } } },
    });
    expect((await webhookPOST(makeWebhookReq(noAmt, { eventId: "evt_no_amt" }))).status).toBe(400);

    // order.paid with non-paid order status -> 400
    const notPaid = JSON.stringify({
      event: "order.paid",
      payload: { order: { entity: { id: "order_rzp_strict", amount: 250000, currency: "INR", status: "attempted" } } },
    });
    expect((await webhookPOST(makeWebhookReq(notPaid, { eventId: "evt_not_paid" }))).status).toBe(400);
  });
});
