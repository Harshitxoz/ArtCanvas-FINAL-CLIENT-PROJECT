import crypto from "crypto";
import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

const mockDb = {
  collection: vi.fn(),
};
const mockStartSession = vi.fn();

vi.mock("@/lib/db", () => ({
  getDb: vi.fn(async () => mockDb),
  getMongoClient: vi.fn(async () => ({ startSession: mockStartSession })),
}));

const mockGetSession = vi.fn();
const mockRequireAdmin = vi.fn();
const mockVerifyOrderAccessToken = vi.fn();
const mockCreateOrderAccessToken = vi.fn(async (id: string, _email: string) => {
  void _email;
  return `signed-token-for-${id}`;
});

vi.mock("@/lib/auth", () => ({
  getSession: () => mockGetSession(),
  requireAdmin: () => mockRequireAdmin(),
  verifyOrderAccessToken: (t: string, id: string) => mockVerifyOrderAccessToken(t, id),
  createOrderAccessToken: (id: string, email: string) => mockCreateOrderAccessToken(id, email),
}));

const mockRazorpayCreateOrder = vi.fn();
const mockRazorpayFetchPayment = vi.fn();

vi.mock("@/lib/razorpay", async () => {
  const actual = await vi.importActual<typeof import("@/lib/razorpay")>("@/lib/razorpay");
  return {
    ...actual,
    getRazorpay: () => ({
      orders: { create: mockRazorpayCreateOrder },
      payments: { fetch: mockRazorpayFetchPayment },
    }),
  };
});

const mockGetSettings = vi.fn();
vi.mock("@/lib/settings", async () => {
  const actual = await vi.importActual<typeof import("@/lib/settings")>("@/lib/settings");
  return {
    ...actual,
    getSettings: () => mockGetSettings(),
  };
});

const mockSendEmail = vi.fn(
  async (_payload: { html?: string; to?: string | string[] }): Promise<{
    ok: boolean;
    provider: string;
    error?: string;
  }> => {
    void _payload;
    return { ok: true, provider: "mock" };
  }
);
const mockSendOrderNotification = vi.fn(async (_payload: unknown) => {
  void _payload;
  return { ok: true };
});
vi.mock("@/lib/email", () => ({
  sendEmail: (arg: { html?: string; to?: string | string[] }) => mockSendEmail(arg),
  sendAndRecordOrderNotification: (arg: unknown) => mockSendOrderNotification(arg),
}));

vi.mock("@/lib/cloudinary", () => ({
  uploadImage: vi.fn(async () => ({
    url: "https://res.cloudinary.com/demo/image/upload/v1/ok.png",
    publicId: "ok",
  })),
}));

import { POST as createOrderPOST } from "@/app/api/orders/route";
import { POST as forgotPasswordPOST } from "@/app/api/auth/forgot-password/route";
import { POST as createPaymentOrderPOST } from "@/app/api/payment/create-order/route";
import { POST as verifyPaymentPOST } from "@/app/api/payment/verify/route";
import { GET as orderGET, PATCH as orderPATCH, POST as orderPOST } from "@/app/api/orders/[id]/route";
import { PATCH as settingsPATCH } from "@/app/api/settings/route";
import { POST as seedPOST } from "@/app/api/seed/route";
import { GET as productsGET } from "@/app/api/products/route";
import { POST as contactPOST } from "@/app/api/contact/route";
import { POST as uploadPOST } from "@/app/api/upload/route";

describe("API Route Security & Regression Tests (Mocked DB & Gateway)", () => {
  beforeEach(() => {
    process.env.RAZORPAY_KEY_SECRET = "rzp_test_secret_unit";
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = "rzp_test_key_unit";
    process.env.ADMIN_EMAIL = "owner@artcanvas.example";
    mockGetSession.mockReset();
    mockRequireAdmin.mockReset();
    mockVerifyOrderAccessToken.mockReset();
    mockRazorpayCreateOrder.mockReset();
    mockRazorpayFetchPayment.mockReset();
    mockGetSettings.mockReset();
    mockSendEmail.mockClear();
    mockDb.collection.mockReset();
    mockStartSession.mockReset();
  });

  it("POST /api/orders honors zero shippingFee & freeShippingThreshold (BUG-09) and binds Razorpay order (SEC-01)", async () => {
    const prodId = new ObjectId();
    const orderId = new ObjectId();

    mockGetSettings.mockResolvedValue({
      shippingFee: 0,
      freeShippingThreshold: 0,
      storeName: "ArtCanvas",
    });

    const productsCol = {
      find: () => ({
        toArray: async () => [
          {
            _id: prodId,
            title: "Amber Dusk",
            slug: "amber-dusk",
            status: "published",
            active: true,
            artType: "hand-painted",
            images: ["/images/hero.png"],
            sizes: [{ label: "24x36", width: 24, height: 36, price: 3200, stock: 5 }],
          },
        ],
      }),
    };
    const ordersCol = {
      insertOne: vi.fn(async () => ({ insertedId: orderId })),
      updateOne: vi.fn(async () => ({ modifiedCount: 1 })),
      deleteOne: vi.fn(async () => ({ deletedCount: 1 })),
    };

    mockDb.collection.mockImplementation((name: string) => {
      if (name === "products") return productsCol;
      if (name === "orders") return ordersCol;
      return { findOne: async () => null };
    });

    mockRazorpayCreateOrder.mockResolvedValue({ id: "order_RzpBound001", amount: 320000, currency: "INR" });

    const req = new Request("http://localhost:3000/api/orders", {
      method: "POST",
      body: JSON.stringify({
        items: [{ productId: String(prodId), size: "24x36", quantity: 1 }],
        customer: {
          name: "Meera Nair",
          email: "meera@example.com",
          phone: "9876543210",
          address: "42 MG Road",
          city: "Bengaluru",
          state: "Karnataka",
          postalCode: "560001",
        },
      }),
    });

    const res = await createOrderPOST(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.orderId).toBe(String(orderId));
    expect(data.orderToken).toBe(`signed-token-for-${String(orderId)}`);
    expect(data.payment.id).toBe("order_RzpBound001");
    expect(ordersCol.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        shipping: 0,
        total: 3200,
        expectedAmountPaise: 320000,
        currency: "INR",
      })
    );
    expect(ordersCol.updateOne).toHaveBeenCalledWith(
      { _id: orderId },
      expect.objectContaining({
        $set: expect.objectContaining({ razorpayOrderId: "order_RzpBound001" }),
      })
    );
  });

  it("POST /api/orders returns HTTP 400 on malformed JSON (BUG-10)", async () => {
    const req = new Request("http://localhost:3000/api/orders", {
      method: "POST",
      body: "{bad-json",
    });
    const res = await createOrderPOST(req);
    expect(res.status).toBe(400);
  });

  it("POST /api/payment/create-order rejects unauthenticated caller without token (SEC-01/SEC-02)", async () => {
    const orderId = new ObjectId();
    mockGetSession.mockResolvedValue(null);
    mockVerifyOrderAccessToken.mockResolvedValue(false);
    mockDb.collection.mockImplementation((name: string) => {
      if (name === "orders") {
        return {
          findOne: async () => ({
            _id: orderId,
            total: 3200,
            paymentStatus: "pending",
            razorpayOrderId: "order_RzpBound001",
          }),
        };
      }
      return {};
    });

    const req = new Request("http://localhost:3000/api/payment/create-order", {
      method: "POST",
      body: JSON.stringify({ orderId: String(orderId) }),
    });

    const res = await createPaymentOrderPOST(req);
    expect(res.status).toBe(401);
  });

  it("POST /api/payment/verify rejects tampering/uncaptured and performs atomic tx on valid capture (SEC-01/SEC-05)", async () => {
    const orderId = new ObjectId();
    const prodId = new ObjectId();
    const orderDoc = {
      _id: orderId,
      razorpayOrderId: "order_RzpLegit",
      total: 4000,
      paymentStatus: "pending",
      items: [{ productId: String(prodId), size: "24x36", quantity: 2 }],
    };

    const txOrdersFindAndUpdate = vi.fn(async () => ({ ...orderDoc, paymentStatus: "paid", status: "paid" }));
    const txProductsUpdate = vi.fn(async () => ({ modifiedCount: 1 }));
    mockDb.collection.mockImplementation((name: string) => {
      if (name === "orders") return { findOne: async () => orderDoc, findOneAndUpdate: txOrdersFindAndUpdate };
      if (name === "products") return { updateOne: txProductsUpdate };
      return { updateOne: vi.fn() };
    });

    mockStartSession.mockReturnValue({
      withTransaction: async (fn: () => Promise<void>) => {
        await fn();
      },
      endSession: async () => {},
    });

    const secret = "rzp_test_secret_unit";

    // 1. Cross-order razorpayOrderId mismatch
    const crossSig = crypto
      .createHmac("sha256", secret)
      .update(`order_RzpAttacker|pay_123`)
      .digest("hex");
    const crossRes = await verifyPaymentPOST(
      new Request("http://localhost:3000/api/payment/verify", {
        method: "POST",
        body: JSON.stringify({
          orderId: String(orderId),
          razorpayOrderId: "order_RzpAttacker",
          paymentId: "pay_123",
          signature: crossSig,
        }),
      })
    );
    expect(crossRes.status).toBe(400);

    // 2. Valid signature, but gateway amount is Rs 1 (100 paise) instead of Rs 4000 (400000 paise)
    const validSig = crypto
      .createHmac("sha256", secret)
      .update(`order_RzpLegit|pay_TamperedAmt`)
      .digest("hex");
    mockRazorpayFetchPayment.mockResolvedValue({
      id: "pay_TamperedAmt",
      order_id: "order_RzpLegit",
      amount: 100,
      currency: "INR",
      status: "captured",
    });
    const amtRes = await verifyPaymentPOST(
      new Request("http://localhost:3000/api/payment/verify", {
        method: "POST",
        body: JSON.stringify({
          orderId: String(orderId),
          razorpayOrderId: "order_RzpLegit",
          paymentId: "pay_TamperedAmt",
          signature: validSig,
        }),
      })
    );
    expect(amtRes.status).toBe(400);

    // 3. Valid signature & amount, but payment is only 'authorized' (not 'captured')
    mockRazorpayFetchPayment.mockResolvedValue({
      id: "pay_NotCaptured",
      order_id: "order_RzpLegit",
      amount: 400000,
      currency: "INR",
      status: "authorized",
    });
    const authSig = crypto
      .createHmac("sha256", secret)
      .update(`order_RzpLegit|pay_NotCaptured`)
      .digest("hex");
    const capRes = await verifyPaymentPOST(
      new Request("http://localhost:3000/api/payment/verify", {
        method: "POST",
        body: JSON.stringify({
          orderId: String(orderId),
          razorpayOrderId: "order_RzpLegit",
          paymentId: "pay_NotCaptured",
          signature: authSig,
        }),
      })
    );
    expect(capRes.status).toBe(409);

    // 4. Happy path: valid signature + captured + exact paise -> atomic tx decrements stock & marks paid
    const happySig = crypto
      .createHmac("sha256", secret)
      .update(`order_RzpLegit|pay_CapturedOk`)
      .digest("hex");
    mockRazorpayFetchPayment.mockResolvedValue({
      id: "pay_CapturedOk",
      order_id: "order_RzpLegit",
      amount: 400000,
      currency: "INR",
      status: "captured",
    });

    const okRes = await verifyPaymentPOST(
      new Request("http://localhost:3000/api/payment/verify", {
        method: "POST",
        body: JSON.stringify({
          orderId: String(orderId),
          razorpayOrderId: "order_RzpLegit",
          paymentId: "pay_CapturedOk",
          signature: happySig,
        }),
      })
    );
    expect(okRes.status).toBe(200);
    expect(txOrdersFindAndUpdate).toHaveBeenCalledWith(
      { _id: orderId, paymentStatus: "pending" },
      expect.objectContaining({
        $set: expect.objectContaining({ paymentStatus: "paid", status: "paid", paymentId: "pay_CapturedOk" }),
      }),
      expect.objectContaining({ returnDocument: "after" })
    );
    expect(txProductsUpdate).toHaveBeenCalledWith(
      {
        _id: prodId,
        sizes: { $elemMatch: { label: "24x36", stock: { $gte: 2 } } },
      },
      expect.objectContaining({ $inc: { "sizes.$.stock": -2 } }),
      expect.anything()
    );
  });

  it("GET & PATCH /api/orders/[id] enforce ownership/redaction (SEC-02) and block fulfilling unpaid orders (BUG-15)", async () => {
    const orderId = new ObjectId();
    const ownerId = new ObjectId();
    const otherUserId = new ObjectId();

    const unpaidOrder = {
      _id: orderId,
      userId: ownerId,
      status: "pending",
      paymentStatus: "pending",
      adminShippingNotes: "Internal fragile sticker note",
      notifications: [{ id: "n1" }],
      customer: { name: "Buyer", email: "buyer@example.com" },
    };

    mockDb.collection.mockImplementation((name: string) => {
      if (name === "orders") return { findOne: async () => unpaidOrder };
      return {};
    });

    // Different logged-in user gets 403 Forbidden
    mockGetSession.mockResolvedValue({ id: String(otherUserId), role: "customer", email: "other@example.com", name: "Other" });
    const otherRes = await orderGET(new Request(`http://localhost:3000/api/orders/${orderId}`), {
      params: Promise.resolve({ id: String(orderId) }),
    });
    expect(otherRes.status).toBe(403);

    // Owner gets 200 without internal adminShippingNotes
    mockGetSession.mockResolvedValue({ id: String(ownerId), role: "customer", email: "buyer@example.com", name: "Buyer" });
    const ownerRes = await orderGET(new Request(`http://localhost:3000/api/orders/${orderId}`), {
      params: Promise.resolve({ id: String(orderId) }),
    });
    expect(ownerRes.status).toBe(200);
    const ownerData = await ownerRes.json();
    expect(ownerData.adminShippingNotes).toBeUndefined();

    // Admin trying to mark unpaid order as shipped is blocked with 409 (BUG-15)
    mockRequireAdmin.mockResolvedValue({ id: "admin", role: "admin" });
    const patchRes = await orderPATCH(
      new Request(`http://localhost:3000/api/orders/${orderId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "shipped" }),
      }),
      { params: Promise.resolve({ id: String(orderId) }), }
    );
    expect(patchRes.status).toBe(409);

    // Admin trying to refund unpaid order gets 409
    const refundRes = await orderPOST(
      new Request(`http://localhost:3000/api/orders/${orderId}`, {
        method: "POST",
        body: JSON.stringify({ amount: 500, note: "Test" }),
      }),
      { params: Promise.resolve({ id: String(orderId) }) }
    );
    expect(refundRes.status).toBe(409);
  });

  it("POST /api/seed is disabled in production (SEC-06) and GET /api/products filters drafts for public (SEC-04)", async () => {
    const prevEnv = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    try {
      const seedRes = await seedPOST(new Request("http://localhost:3000/api/seed", { method: "POST" }));
      expect(seedRes.status).toBe(403);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
    }

    mockGetSession.mockResolvedValue(null);
    const findMock = vi.fn(() => ({
      sort: () => ({ limit: () => ({ toArray: async () => [] }) }),
    }));
    mockDb.collection.mockReturnValue({ find: findMock });

    const prodRes = await productsGET();
    expect(prodRes.status).toBe(200);
    expect(findMock).toHaveBeenCalledWith({
      $and: [
        { $or: [{ status: "published" }, { status: { $exists: false } }] },
        { $or: [{ active: true }, { active: { $exists: false } }] },
      ],
    });
  });

  it("PATCH /api/settings merges partial payload with current settings (BUG-05)", async () => {
    mockRequireAdmin.mockResolvedValue({ id: "admin", role: "admin" });
    mockGetSettings.mockResolvedValue({
      storeName: "Custom Gallery Name",
      tagline: "Handcrafted",
      email: "studio@artcanvas.example",
      phone: "9999999999",
      whatsapp: "9999999999",
      currency: "INR",
      freeShippingThreshold: 1999,
      shippingFee: 199,
      instagram: "",
      address: "Mumbai",
      announcement: "Sale",
      headline: "Original Art",
      subheadline: "Fresh",
      heroImageUrl: "/images/hero.png",
    });

    const updateOne = vi.fn(async () => ({ modifiedCount: 1 }));
    mockDb.collection.mockReturnValue({ updateOne });

    const res = await settingsPATCH(
      new Request("http://localhost:3000/api/settings", {
        method: "PATCH",
        body: JSON.stringify({ shippingFee: 0 }),
      })
    );
    expect(res.status).toBe(200);
    expect(updateOne).toHaveBeenCalledWith(
      { _id: "store" },
      { $set: expect.objectContaining({ shippingFee: 0, storeName: "Custom Gallery Name" }) },
      { upsert: true }
    );
  });

  it("POST /api/contact escapes XSS in emailed HTML (SEC-09 / BUG-12)", async () => {
    mockGetSettings.mockResolvedValue({ email: "owner@artcanvas.example" });
    mockDb.collection.mockReturnValue({ insertOne: vi.fn(async () => ({ insertedId: new ObjectId() })) });

    const res = await contactPOST(
      new Request("http://localhost:3000/api/contact", {
        method: "POST",
        headers: { "x-forwarded-for": "198.51.100.22" },
        body: JSON.stringify({
          name: '<img src=x onerror="alert(1)">',
          email: "visitor@example.com",
          subject: "Custom inquiry <script>",
          message: "Hello <script>bad()</script> studio",
        }),
      })
    );
    expect(res.status).toBe(201);
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    const emailArg = mockSendEmail.mock.calls[0]?.[0];
    expect(emailArg?.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(emailArg?.html).not.toContain("<script>");
  });

  it("POST /api/upload rejects spoofed SVG masked as PNG (SEC-10)", async () => {
    mockRequireAdmin.mockResolvedValue({ id: "admin", role: "admin" });
    const form = new FormData();
    const fakePng = new File(['<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'], "evil.png", {
      type: "image/png",
    });
    form.append("file", fakePng);

    const res = await uploadPOST(
      new Request("http://localhost:3000/api/upload", {
        method: "POST",
        body: form,
      })
    );
    expect(res.status).toBe(400);
  });

  it("POST /api/orders and POST /api/payment/verify enforce rate limits with 429 and Retry-After", async () => {
    const orderIp = "203.0.113.71";
    let order429: Response | null = null;
    for (let i = 0; i < 16; i++) {
      const r = await createOrderPOST(
        new Request("http://localhost:3000/api/orders", {
          method: "POST",
          headers: { "x-forwarded-for": orderIp, "Content-Type": "application/json" },
          body: "{bad_json",
        })
      );
      if (r.status === 429) {
        order429 = r;
        break;
      }
    }
    expect(order429?.status).toBe(429);
    expect(order429?.headers.get("retry-after")).toBeTruthy();

    const verifyIp = "203.0.113.72";
    let verify429: Response | null = null;
    for (let i = 0; i < 21; i++) {
      const r = await verifyPaymentPOST(
        new Request("http://localhost:3000/api/payment/verify", {
          method: "POST",
          headers: { "x-forwarded-for": verifyIp, "Content-Type": "application/json" },
          body: "{bad_json",
        })
      );
      if (r.status === 429) {
        verify429 = r;
        break;
      }
    }
    expect(verify429?.status).toBe(429);
    expect(verify429?.headers.get("retry-after")).toBeTruthy();
  });

  it("forgot-password and contact routes log provider errors cleanly via monitoring without exposing customer email", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockSendEmail.mockResolvedValueOnce({
      ok: false,
      provider: "resend",
      error: "Domain verification required",
    });

    mockDb.collection.mockImplementation((name: string) => {
      if (name === "users") {
        return {
          findOne: async () => ({ _id: new ObjectId(), name: "Alice", email: "alice-secret@example.com" }),
          updateOne: vi.fn(async () => ({ modifiedCount: 1 })),
        };
      }
      return { insertOne: vi.fn(async () => ({ insertedId: new ObjectId() })) };
    });

    const fpRes = await forgotPasswordPOST(
      new Request("http://localhost:3000/api/auth/forgot-password", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.73", "Content-Type": "application/json" },
        body: JSON.stringify({ email: "alice-secret@example.com" }),
      })
    );
    expect(fpRes.status).toBe(200);
    expect(errSpy).toHaveBeenCalled();
    const fpLogLine = String(errSpy.mock.calls.at(-1)?.[0] || "");
    expect(fpLogLine).toContain("forgot_password_email_failed");
    expect(fpLogLine).not.toContain("alice-secret@example.com");

    mockSendEmail.mockResolvedValueOnce({
      ok: false,
      provider: "resend",
      error: "Sandbox restriction",
    });
    mockGetSettings.mockResolvedValue({ email: "owner@artcanvas.example" });
    const ctRes = await contactPOST(
      new Request("http://localhost:3000/api/contact", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.74", "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Bob Buyer",
          email: "bob-private@example.com",
          subject: "Order query",
          message: "Checking inquiry logging without PII exposure.",
        }),
      })
    );
    expect(ctRes.status).toBe(201);
    const ctLogLine = String(errSpy.mock.calls.at(-1)?.[0] || "");
    expect(ctLogLine).toContain("contact_email_notification_failed");
    expect(ctLogLine).not.toContain("bob-private@example.com");
    errSpy.mockRestore();
  });
});
