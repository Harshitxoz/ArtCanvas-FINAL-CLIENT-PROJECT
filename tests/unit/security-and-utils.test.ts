import crypto from "crypto";
import type { Db } from "mongodb";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { verifyRazorpaySignature } from "@/lib/razorpay";
import { createOrderAccessToken, verifyOrderAccessToken } from "@/lib/auth";
import { evaluateCoupon } from "@/lib/coupons";
import { detectSafeImageMime, isSameOriginRequest } from "@/lib/security";
import { rateLimit } from "@/lib/rate-limit";
import { escapeHtml, optimizeImageUrl, parseJsonBody, safeHttpUrl } from "@/lib/utils";
import { couponInputSchema, productSchema, registerSchema } from "@/lib/validations";

beforeAll(() => {
  process.env.AUTH_SECRET = "vitest-super-secret-signing-key-32-chars-minimum";
});

function fakeCouponDb(couponDoc: Record<string, unknown> | null, customerUsedCount = 0): Db {
  return {
    collection: (name: string) => ({
      findOne: async () => (name === "coupons" ? couponDoc : null),
      countDocuments: async () => customerUsedCount,
    }),
  } as unknown as Db;
}

describe("Razorpay & Order Token Cryptography (SEC-01 / SEC-02 / SEC-05)", () => {
  it("verifies valid Razorpay HMAC-SHA256 signature and rejects tampering", () => {
    const orderId = "order_RzpTest123";
    const paymentId = "pay_RzpTest456";
    const secret = "rzp_test_secret_value";
    const validSig = crypto
      .createHmac("sha256", secret)
      .update(`${orderId}|${paymentId}`)
      .digest("hex");

    expect(verifyRazorpaySignature(orderId, paymentId, validSig, secret)).toBe(true);
    expect(verifyRazorpaySignature("order_Other999", paymentId, validSig, secret)).toBe(false);
    expect(verifyRazorpaySignature(orderId, paymentId, "0".repeat(validSig.length), secret)).toBe(false);
    expect(verifyRazorpaySignature(orderId, paymentId, "bad", secret)).toBe(false);
  });

  it("binds signed order access tokens strictly to their Mongo order ID", async () => {
    const token = await createOrderAccessToken("order_id_aaa", "Buyer@Example.com");
    expect(await verifyOrderAccessToken(token, "order_id_aaa")).toBe(true);
    expect(await verifyOrderAccessToken(token, "order_id_bbb")).toBe(false);
    expect(await verifyOrderAccessToken(`${token}x`, "order_id_aaa")).toBe(false);
  });
});

describe("Unified Coupon Evaluation Engine (BUG-08)", () => {
  it("supports percentage coupons with maximumDiscount caps and minimumOrderValue", async () => {
    const coupon = {
      code: "ART20",
      type: "percentage",
      value: 20,
      minimumOrderValue: 2000,
      maximumDiscount: 500,
      active: true,
    };

    const tooLow = await evaluateCoupon(fakeCouponDb(coupon), "ART20", 1500);
    expect(tooLow.ok).toBe(false);

    const capped = await evaluateCoupon(fakeCouponDb(coupon), "art20", 10000);
    expect(capped.ok).toBe(true);
    if (capped.ok) {
      expect(capped.discount).toBe(500);
      expect(capped.total).toBe(9500);
    }
  });

  it("supports legacy discountType/discountValue fields, start/expiry windows, and usage limits", async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const past = new Date(Date.now() - 86_400_000).toISOString();

    const notStarted = await evaluateCoupon(
      fakeCouponDb({ code: "FUTURE", discountType: "fixed", discountValue: 300, startsAt: future, active: true }),
      "FUTURE",
      2000
    );
    expect(notStarted.ok).toBe(false);

    const expired = await evaluateCoupon(
      fakeCouponDb({ code: "EXPIRED", type: "fixed", value: 300, expiresAt: past, active: true }),
      "EXPIRED",
      2000
    );
    expect(expired.ok).toBe(false);

    const exhausted = await evaluateCoupon(
      fakeCouponDb({ code: "USEDUP", type: "fixed", value: 300, usageLimit: 5, usedCount: 5, active: true }),
      "USEDUP",
      2000
    );
    expect(exhausted.ok).toBe(false);

    const customerLimit = await evaluateCoupon(
      fakeCouponDb({ code: "ONCE", type: "fixed", value: 300, perCustomerLimit: 1, active: true }, 1),
      "ONCE",
      2000,
      "repeat@example.com"
    );
    expect(customerLimit.ok).toBe(false);

    const validFixed = await evaluateCoupon(
      fakeCouponDb({ code: "FLAT300", discountType: "fixed", discountValue: 300, active: true }),
      "FLAT300",
      2000
    );
    expect(validFixed.ok).toBe(true);
    if (validFixed.ok) {
      expect(validFixed.discount).toBe(300);
    }
  });
});

describe("Security Helpers (SEC-07, SEC-08, SEC-09, SEC-10)", () => {
  it("validates image magic bytes and rejects spoofed SVG uploads", () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
    const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

    expect(detectSafeImageMime(pngBytes)).toBe("image/png");
    expect(detectSafeImageMime(jpgBytes)).toBe("image/jpeg");
    expect(detectSafeImageMime(svgBytes)).toBeNull();
  });

  it("enforces same-origin on mutating API requests while allowing safe reads", () => {
    const getReq = new Request("https://artcanvas.example/api/products", { method: "GET" });
    expect(isSameOriginRequest(getReq)).toBe(true);

    const sameOriginPost = new Request("https://artcanvas.example/api/orders", {
      method: "POST",
      headers: { host: "artcanvas.example", origin: "https://artcanvas.example" },
    });
    expect(isSameOriginRequest(sameOriginPost)).toBe(true);

    const crossOriginPost = new Request("https://artcanvas.example/api/orders", {
      method: "POST",
      headers: { host: "artcanvas.example", origin: "https://evil-attacker.example" },
    });
    expect(isSameOriginRequest(crossOriginPost)).toBe(false);

    const crossSiteFetchPost = new Request("https://artcanvas.example/api/orders", {
      method: "POST",
      headers: { host: "artcanvas.example", "sec-fetch-site": "cross-site" },
    });
    expect(isSameOriginRequest(crossSiteFetchPost)).toBe(false);
  });

  it("enforces fixed-window rate limits per IP and key prefix", () => {
    const ip = "203.0.113.77";
    const mkReq = () =>
      new Request("https://artcanvas.example/api/auth/login", {
        method: "POST",
        headers: { "x-forwarded-for": ip },
      });

    expect(rateLimit(mkReq(), "unit_test_rl", 2, 60_000)).toBeNull();
    expect(rateLimit(mkReq(), "unit_test_rl", 2, 60_000)).toBeNull();
    const blocked = rateLimit(mkReq(), "unit_test_rl", 2, 60_000);
    expect(blocked).not.toBeNull();
    expect(blocked?.status).toBe(429);
  });

  it("escapes HTML, sanitizes unsafe URLs, optimizes Cloudinary URLs, and handles invalid JSON", async () => {
    expect(escapeHtml('<script>alert("xss")</script>')).toBe(
      "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"
    );
    expect(safeHttpUrl("javascript:alert(1)")).toBe("");
    expect(safeHttpUrl("https://artcanvas.example/order/1")).toBe("https://artcanvas.example/order/1");

    expect(
      optimizeImageUrl("https://res.cloudinary.com/demo/image/upload/v1234/art/sample.jpg", 700)
    ).toBe("https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,w_700,c_limit/v1234/art/sample.jpg");

    expect(
      optimizeImageUrl("https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v1234/art/sample.jpg", 700)
    ).toBe("https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v1234/art/sample.jpg");

    const badJsonReq = new Request("https://artcanvas.example/api/orders", {
      method: "POST",
      body: "{not-valid-json",
    });
    const parsed = await parseJsonBody(badJsonReq);
    expect(parsed.ok).toBe(false);
    vi.fn();
  });
});

describe("Zod Validation Schemas (BUG-04, BUG-08, SEC-09)", () => {
  it("enforces strong password rules on registration", () => {
    expect(
      registerSchema.safeParse({ name: "Aria", email: "aria@example.com", password: "password" }).success
    ).toBe(false);
    expect(
      registerSchema.safeParse({ name: "Aria", email: "aria@example.com", password: "12345678" }).success
    ).toBe(false);
    expect(
      registerSchema.safeParse({ name: "Aria", email: "aria@example.com", password: "ArtCanvas1" }).success
    ).toBe(true);
  });

  it("preserves imageAssets publicId and validates coupon caps", () => {
    const product = productSchema.parse({
      title: "Golden Horizon",
      slug: "golden-horizon",
      artType: "hand-painted",
      category: "landscape",
      description: "Original textured canvas painting.",
      images: [{ url: "https://res.cloudinary.com/demo/image/upload/sample.jpg", publicId: "artcanvas/p1" }],
      sizes: [{ label: "24x36", width: 24, height: 36, price: 4500, stock: 3 }],
    });
    expect(product.images[0]).toEqual({
      url: "https://res.cloudinary.com/demo/image/upload/sample.jpg",
      publicId: "artcanvas/p1",
    });

    expect(
      couponInputSchema.safeParse({ code: "BADPCT", discountType: "percentage", discountValue: 150 }).success
    ).toBe(false);
  });
});
