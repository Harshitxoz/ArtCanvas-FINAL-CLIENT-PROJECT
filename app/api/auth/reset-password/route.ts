import crypto from "crypto";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { hashPassword } from "@/lib/auth";
import { resetPasswordSchema } from "@/lib/validations";
import { rateLimit } from "@/lib/rate-limit";
import { parseJsonBody } from "@/lib/utils";

export async function POST(req: Request) {
  const limited = rateLimit(req, "auth_reset_password", 10, 15 * 60 * 1000);
  if (limited) return limited;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const parsed = resetPasswordSchema.safeParse(parsedBody.data);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid reset request." },
      { status: 400 }
    );
  }

  try {
    const resetTokenHash = crypto
      .createHash("sha256")
      .update(parsed.data.token)
      .digest("hex");

    const db = await getDb();
    const user = await db.collection("users").findOne({
      resetTokenHash,
      resetTokenExpiresAt: { $gt: new Date() },
    });

    if (!user) {
      return NextResponse.json(
        { error: "This reset link is invalid or has expired." },
        { status: 400 }
      );
    }

    const passwordHash = await hashPassword(parsed.data.password);
    await db.collection("users").updateOne(
      { _id: user._id },
      {
        $set: { passwordHash, updatedAt: new Date() },
        $unset: { resetTokenHash: "", resetTokenExpiresAt: "" },
      }
    );

    return NextResponse.json({ ok: true, message: "Password updated successfully. You can now sign in." });
  } catch (e) {
    console.error("[AUTH_RESET_PASSWORD_ERROR]", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Unable to reset password." }, { status: 500 });
  }
}
