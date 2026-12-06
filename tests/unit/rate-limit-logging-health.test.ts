import { beforeEach, describe, expect, it, vi } from "vitest";
import { rateLimit } from "@/lib/rate-limit";
import { validateEmailConfig, sendEmail } from "@/lib/email";
import { sanitizeLogContext } from "@/lib/monitoring";

const mockGetDb = vi.fn();
vi.mock("@/lib/db", () => ({
  getDb: () => mockGetDb(),
}));

import { GET as healthGET } from "@/app/api/health/route";

describe("Simple Operations: In-Memory Rate Limit, Safe Logging, Email & Health Checks", () => {
  beforeEach(() => {
    delete process.env.RESEND_API_KEY;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    mockGetDb.mockReset();
  });

  it("enforces in-memory per-IP rate limiting with Retry-After and X-RateLimit-Limit headers", () => {
    const req = new Request("https://artcanvas.example/api/auth/login", {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.88" },
    });

    expect(rateLimit(req, "simple_op_rl", 2, 60_000)).toBeNull();
    expect(rateLimit(req, "simple_op_rl", 2, 60_000)).toBeNull();
    const blocked = rateLimit(req, "simple_op_rl", 2, 60_000);
    expect(blocked?.status).toBe(429);
    expect(Number(blocked?.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect(blocked?.headers.get("X-RateLimit-Limit")).toBe("2");
  });

  it("redacts secrets, PII, and MongoDB credentials from structured Vercel log contexts", () => {
    const clean = sanitizeLogContext({
      keyPrefix: "auth_login",
      orderId: "ord_123",
      password: "SuperSecretPassword1",
      razorpay_signature: "abcd",
      errText: "mongodb+srv://user:secretpass@cluster.mongodb.net/artcanvas failed",
      customer: { email: "buyer@example.com", city: "Bengaluru" },
    });
    expect(clean.keyPrefix).toBe("auth_login");
    expect(clean.orderId).toBe("ord_123");
    expect(clean.password).toBe("[REDACTED]");
    expect(clean.razorpay_signature).toBe("[REDACTED]");
    expect(clean.errText).toBe("mongodb+srv://[REDACTED]@cluster.mongodb.net/artcanvas failed");
    expect((clean.customer as Record<string, unknown>).email).toBe("[REDACTED]");
  });

  it("validates email domain readiness and never reports unconfigured mock email as delivered", async () => {
    process.env.EMAIL_FROM = "ArtCanvas Studio <onboarding@resend.dev>";
    process.env.RESEND_API_KEY = "re_test_key";
    expect(validateEmailConfig().productionReady).toBe(false);
    expect(validateEmailConfig().isSandboxFromDomain).toBe(true);

    process.env.EMAIL_FROM = "ArtCanvas Studio <orders@artcanvas.in>";
    expect(validateEmailConfig().productionReady).toBe(true);
    expect(validateEmailConfig().isSandboxFromDomain).toBe(false);

    delete process.env.RESEND_API_KEY;
    const unconfigured = await sendEmail({
      to: "test@example.com",
      subject: "Test",
      html: "<p>Test</p>",
      text: "Test",
    });
    expect(unconfigured.ok).toBe(false);
    expect(unconfigured.provider).toBe("mock");
  });

  it("GET /api/health returns 200 when DB connects and 503 when DB fails without exposing URIs or secrets", async () => {
    mockGetDb.mockResolvedValue({ command: async () => ({ ok: 1 }) });
    const okRes = await healthGET();
    expect(okRes.status).toBe(200);
    const okJson = await okRes.json();
    expect(okJson.status).toBe("ok");
    expect(okJson.database.status).toBe("connected");
    expect(JSON.stringify(okJson)).not.toContain("mongodb+srv");

    mockGetDb.mockRejectedValue(new Error("mongodb+srv://secret:pass@cluster.mongodb.net failed"));
    const failRes = await healthGET();
    expect(failRes.status).toBe(503);
    const failJson = await failRes.json();
    expect(failJson.status).toBe("degraded");
    expect(JSON.stringify(failJson)).not.toContain("secret:pass");
  });
});
