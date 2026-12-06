import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { createSession, verifyPassword } from "@/lib/auth";
import { loginSchema } from "@/lib/validations";
import { rateLimit } from "@/lib/rate-limit";
import { parseJsonBody } from "@/lib/utils";

export async function POST(req: Request) {
  const limited = rateLimit(req, "auth_login", 10, 15 * 60 * 1000);
  if (limited) return limited;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  try {
    const parsed = loginSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid credentials." }, { status: 400 });
    }

    const { email, password } = parsed.data;
    const db = await getDb();
    const user = await db.collection("users").findOne({ email: email.toLowerCase().trim() });
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
    }

    const session = {
      id: String(user._id),
      name: String(user.name),
      email: String(user.email),
      role: user.role,
    };
    await createSession(session);
    return NextResponse.json({ ok: true, user: session });
  } catch (e) {
    console.error("[AUTH_LOGIN_ERROR]", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Login failed. Please try again." }, { status: 500 });
  }
}
