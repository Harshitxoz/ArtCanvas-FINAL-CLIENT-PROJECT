import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { sendEmail } from "@/lib/email";
import { captureException, logEvent } from "@/lib/monitoring";
import { rateLimit } from "@/lib/rate-limit";
import { escapeHtml, parseJsonBody } from "@/lib/utils";

const contactSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(100),
  email: z.string().trim().email("Invalid email address").max(160),
  phone: z.string().trim().max(20).optional().or(z.literal("")),
  subject: z.string().trim().min(2).max(150),
  message: z.string().trim().min(10, "Message must be at least 10 characters").max(3000),
});

export async function POST(req: Request) {
  const limited = rateLimit(req, "contact", 5, 10 * 60 * 1000);
  if (limited) return limited;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  try {
    const result = contactSchema.safeParse(parsedBody.data);

    if (!result.success) {
      return NextResponse.json(
        { error: "Invalid submission", details: result.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const { name, email, phone, subject, message } = result.data;
    const db = await getDb();
    const now = new Date();

    const doc = {
      name,
      email: email.toLowerCase(),
      phone: phone || null,
      subject,
      message,
      status: "new",
      createdAt: now,
      updatedAt: now,
    };

    const insertResult = await db.collection("inquiries").insertOne(doc);

    // Notify store admin via universal email sender (Resend or SMTP) with escaped HTML
    try {
      const adminEmail = process.env.ADMIN_EMAIL || process.env.STORE_EMAIL;
      if (adminEmail) {
        const safeName = escapeHtml(name);
        const safeEmail = escapeHtml(email);
        const safePhone = escapeHtml(phone);
        const safeSubject = escapeHtml(subject);
        const safeMessage = escapeHtml(message);

        const emailRes = await sendEmail({
          to: adminEmail,
          replyTo: email,
          subject: `[New Inquiry] ${subject} — ${name}`,
          html: `
            <div style="font-family: sans-serif; line-height: 1.6; color: #222;">
              <h2>New Studio Inquiry</h2>
              <p><strong>From:</strong> ${safeName} &lt;${safeEmail}&gt;</p>
              ${phone ? `<p><strong>Phone:</strong> ${safePhone}</p>` : ""}
              <p><strong>Subject:</strong> ${safeSubject}</p>
              <hr style="border: none; border-top: 1px solid #eee; margin: 20px 0;" />
              <p style="white-space: pre-wrap;">${safeMessage}</p>
            </div>
          `,
          text: `New Studio Inquiry\nFrom: ${name} <${email}>\n${phone ? `Phone: ${phone}\n` : ""}Subject: ${subject}\n\n${message}`,
        });
        if (!emailRes.ok) {
          logEvent("error", "contact_email_notification_failed", {
            inquiryId: String(insertResult.insertedId),
            provider: emailRes.provider,
            error: emailRes.error || "Email dispatch failed",
          });
        }
      }
    } catch (emailErr) {
      captureException("contact_email_notification_error", emailErr, {
        inquiryId: String(insertResult.insertedId),
      });
    }

    return NextResponse.json(
      { ok: true, id: String(insertResult.insertedId) },
      { status: 201 }
    );
  } catch (error) {
    captureException("contact_inquiry_error", error);
    return NextResponse.json(
      { error: "Failed to submit inquiry. Please try again later." },
      { status: 500 }
    );
  }
}
