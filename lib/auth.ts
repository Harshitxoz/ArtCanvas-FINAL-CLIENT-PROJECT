import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import { cookies } from "next/headers";
import type { User, UserRole } from "@/types";

const DEV_FALLBACK_SECRET = "local-development-secret-change-me-please";

export function getAuthSecretBytes(): Uint8Array {
  const rawSecret = process.env.AUTH_SECRET;
  const isBuildPhase = process.env.NEXT_PHASE === "phase-production-build";
  if (process.env.NODE_ENV === "production" && !isBuildPhase && (!rawSecret || rawSecret.length < 32)) {
    throw new Error("AUTH_SECRET must be set to a strong value (32+ characters) in production.");
  }
  return new TextEncoder().encode(rawSecret || DEV_FALLBACK_SECRET);
}

const COOKIE_NAME = "artcanvas_session";

export async function hashPassword(password: string) {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, hash: string) {
  return bcrypt.compare(password, hash);
}

export async function createSession(user: User) {
  const token = await new SignJWT({ sub: user.id, email: user.email, name: user.name, role: user.role })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(getAuthSecretBytes());

  const store = await cookies();
  store.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 7
  });
}

export async function clearSession() {
  const store = await cookies();
  store.set(COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    expires: new Date(0),
    path: "/"
  });
}

export async function getSession(): Promise<User | null> {
  try {
    const store = await cookies();
    const token = store.get(COOKIE_NAME)?.value;
    if (!token) return null;
    const { payload } = await jwtVerify(token, getAuthSecretBytes());
    if (!payload.sub || !payload.email || !payload.role) return null;
    return {
      id: String(payload.sub),
      email: String(payload.email),
      name: String(payload.name || ""),
      role: payload.role as UserRole
    };
  } catch {
    return null;
  }
}

export async function requireAdmin() {
  const user = await getSession();
  if (!user || user.role !== "admin") {
    throw new Error("UNAUTHORIZED");
  }
  return user;
}

/**
 * Generates a signed, scoped token granting read/payment access to a single order
 * (used for guest checkout order-confirmation and transactional email links).
 */
export async function createOrderAccessToken(orderId: string, email: string): Promise<string> {
  return new SignJWT({
    purpose: "order_access",
    orderId: String(orderId),
    email: email.trim().toLowerCase()
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("30d")
    .sign(getAuthSecretBytes());
}

/**
 * Verifies a signed guest order access token against the requested orderId.
 */
export async function verifyOrderAccessToken(token: string, expectedOrderId: string): Promise<boolean> {
  try {
    if (!token || !expectedOrderId) return false;
    const { payload } = await jwtVerify(token, getAuthSecretBytes());
    return payload.purpose === "order_access" && String(payload.orderId) === String(expectedOrderId);
  } catch {
    return false;
  }
}
