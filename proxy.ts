import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { jwtVerify } from "jose";
import { isSameOriginRequest } from "@/lib/security";

const DEV_FALLBACK_SECRET = "local-development-secret-change-me-please";

function getProxySecret(): Uint8Array | null {
  const raw = process.env.AUTH_SECRET;
  if (process.env.NODE_ENV === "production") {
    if (!raw || raw.length < 32) return null;
    return new TextEncoder().encode(raw);
  }
  return new TextEncoder().encode(raw || DEV_FALLBACK_SECRET);
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // CSRF / Origin check for browser API requests (Razorpay webhook authenticates via HMAC signature)
  if (
    pathname.startsWith("/api/") &&
    pathname !== "/api/payment/webhook" &&
    !isSameOriginRequest(request)
  ) {
    return NextResponse.json({ error: "Cross-site request blocked." }, { status: 403 });
  }

  if (!pathname.startsWith("/admin")) {
    return NextResponse.next();
  }

  const secret = getProxySecret();
  if (!secret) {
    return NextResponse.redirect(
      new URL(`/login?redirect=${encodeURIComponent(pathname)}`, request.url)
    );
  }

  const token = request.cookies.get("artcanvas_session")?.value;
  if (!token) {
    return NextResponse.redirect(
      new URL(`/login?redirect=${encodeURIComponent(pathname)}`, request.url)
    );
  }

  try {
    const { payload } = await jwtVerify(token, secret);
    if (payload.role !== "admin") {
      return NextResponse.redirect(new URL("/account", request.url));
    }
    return NextResponse.next();
  } catch {
    return NextResponse.redirect(
      new URL(`/login?redirect=${encodeURIComponent(pathname)}`, request.url)
    );
  }
}

export const config = {
  matcher: ["/admin/:path*", "/api/:path*"],
};
