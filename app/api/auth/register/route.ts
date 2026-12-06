import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { createSession, hashPassword } from "@/lib/auth";
import { registerSchema } from "@/lib/validations";
import { rateLimit } from "@/lib/rate-limit";
import { parseJsonBody } from "@/lib/utils";

export async function POST(req: Request) {
  const limited = rateLimit(req, "auth_register", 8, 15 * 60 * 1000);
  if (limited) return limited;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  try {
    const parsed = registerSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message || "Invalid registration data.";
      return NextResponse.json({ error: msg }, { status: 400 });
    }

    const { name, password } = parsed.data;
    const email = parsed.data.email.trim().toLowerCase();
    const db = await getDb();
    const exists = await db.collection("users").findOne({ email });
    if (exists) {
      return NextResponse.json({ error: "Email already registered." }, { status: 409 });
    }

    const now = new Date();
    const result = await db.collection("users").insertOne({
      name: name.trim(),
      email,
      passwordHash: await hashPassword(password),
      role: "customer",
      emailVerified: false,
      createdAt: now,
      updatedAt: now,
    });

    const user = { id: String(result.insertedId), name: name.trim(), email, role: "customer" as const };
    await createSession(user);
    return NextResponse.json({ ok: true, user });
  } catch (e: unknown) {
    // Handle unique index race condition cleanly if duplicate key error (11000)
    if (e && typeof e === "object" && "code" in e && (e as { code?: number }).code === 11000) {
      return NextResponse.json({ error: "Email already registered." }, { status: 409 });
    }
    console.error("[AUTH_REGISTER_ERROR]", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Registration failed. Please try again." }, { status: 500 });
  }
}
