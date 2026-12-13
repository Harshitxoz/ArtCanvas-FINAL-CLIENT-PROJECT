import crypto from "crypto";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { forgotPasswordSchema } from "@/lib/validations";
import { rateLimit } from "@/lib/rate-limit";
import { sendEmail } from "@/lib/email";
import { captureException, logEvent } from "@/lib/monitoring";
import { escapeHtml, parseJsonBody } from "@/lib/utils";

const GENERIC_MESSAGE =
  "If an account with that email address exists, we have sent a password reset link.";

export async function POST(req: Request) {
  const limited = rateLimit(req, "auth_forgot_password", 5, 15 * 60 * 1000);
  if (limited) return limited;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const parsed = forgotPasswordSchema.safeParse(parsedBody.data);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Please enter a valid email address." },
      { status: 400 }
    );
  }

  try {
    const email = parsed.data.email.toLowerCase();
    const db = await getDb();
    const user = await db.collection("users").findOne({ email });

    if (user) {
      const rawToken = crypto.randomBytes(32).toString("hex");
      const resetTokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
      const resetTokenExpiresAt = new Date(Date.now() + 60 * 60 * 1000);

      await db.collection("users").updateOne(
        { _id: user._id },
        {
          $set: {
            resetTokenHash,
            resetTokenExpiresAt,
            updatedAt: new Date(),
          },
        }
      );

      const baseUrl = (process.env.NEXT_PUBLIC_SITE_URL || new URL(req.url).origin).replace(/\/$/, "");
      const resetUrl = `${baseUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;
      const safeName = escapeHtml(String(user.name || "there"));
      const safeUrl = escapeHtml(resetUrl);

      const emailRes = await sendEmail({
        to: email,
        subject: "Reset your ArtCanvas password",
        html: `
          <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#17130f">
            <h1 style="font-size:22px;margin:0 0 12px">Password Reset Request</h1>
            <p style="line-height:1.6">Hi ${safeName},</p>
            <p style="line-height:1.6">We received a request to reset your ArtCanvas password. Click the button below to choose a new password. This link expires in 1 hour.</p>
            <p style="margin:24px 0">
              <a href="${safeUrl}" style="display:inline-block;background:#9a5d19;color:#ffffff;padding:12px 24px;border-radius:999px;text-decoration:none;font-weight:bold">Reset Password</a>
            </p>
            <p style="font-size:13px;color:#666;line-height:1.5">If you did not request a password reset, you can safely ignore this email.</p>
          </div>
        `,
        text: `Hi ${String(user.name || "there")},\n\nReset your ArtCanvas password using this link (valid for 1 hour):\n${resetUrl}\n\nIf you did not request this, ignore this email.`,
      });
      if (!emailRes.ok) {
        logEvent("error", "forgot_password_email_failed", {
          userId: String(user._id),
          provider: emailRes.provider,
          error: emailRes.error || "Email dispatch failed",
        });
      }
    }

    return NextResponse.json({ ok: true, message: GENERIC_MESSAGE });
  } catch (e) {
    captureException("auth_forgot_password_error", e);
    return NextResponse.json({ error: "Unable to process password reset request." }, { status: 500 });
  }
}
