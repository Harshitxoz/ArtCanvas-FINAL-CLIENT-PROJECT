import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { createSession, getSession, hashPassword, verifyPassword } from "@/lib/auth";
import { changePasswordSchema, profileUpdateSchema } from "@/lib/validations";
import { rateLimit } from "@/lib/rate-limit";
import { parseJsonBody } from "@/lib/utils";

export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!ObjectId.isValid(session.id)) {
    return NextResponse.json({ error: "Invalid user session" }, { status: 400 });
  }

  try {
    const db = await getDb();
    const user = await db.collection("users").findOne(
      { _id: new ObjectId(session.id) },
      { projection: { passwordHash: 0, resetTokenHash: 0, resetTokenExpiresAt: 0 } }
    );
    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    return NextResponse.json({
      id: String(user._id),
      name: String(user.name || ""),
      email: String(user.email || ""),
      role: user.role === "admin" ? "admin" : "customer",
      phone: String(user.phone || ""),
      address: String(user.address || ""),
      city: String(user.city || ""),
      state: String(user.state || ""),
      postalCode: String(user.postalCode || ""),
    });
  } catch (e) {
    console.error("[AUTH_PROFILE_GET_ERROR]", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to load profile." }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  const limited = rateLimit(req, "auth_profile_patch", 20, 15 * 60 * 1000);
  if (limited) return limited;

  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!ObjectId.isValid(session.id)) {
    return NextResponse.json({ error: "Invalid user session" }, { status: 400 });
  }

  const parsedBody = await parseJsonBody<Record<string, unknown>>(req);
  if (!parsedBody.ok || !parsedBody.data || typeof parsedBody.data !== "object") {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const db = await getDb();
  const userId = new ObjectId(session.id);

  try {
    // Password change branch
    if ("currentPassword" in parsedBody.data || "newPassword" in parsedBody.data) {
      const parsedPw = changePasswordSchema.safeParse(parsedBody.data);
      if (!parsedPw.success) {
        return NextResponse.json(
          { error: parsedPw.error.issues[0]?.message || "Invalid password input." },
          { status: 400 }
        );
      }

      const user = await db.collection("users").findOne({ _id: userId });
      if (!user) {
        return NextResponse.json({ error: "User not found." }, { status: 404 });
      }

      const validCurrent = await verifyPassword(parsedPw.data.currentPassword, String(user.passwordHash || ""));
      if (!validCurrent) {
        return NextResponse.json({ error: "Current password is incorrect." }, { status: 400 });
      }

      const newHash = await hashPassword(parsedPw.data.newPassword);
      await db.collection("users").updateOne(
        { _id: userId },
        { $set: { passwordHash: newHash, updatedAt: new Date() } }
      );
      return NextResponse.json({ ok: true, message: "Password updated successfully." });
    }

    // Profile details update branch
    const parsedProfile = profileUpdateSchema.safeParse(parsedBody.data);
    if (!parsedProfile.success) {
      return NextResponse.json(
        { error: parsedProfile.error.issues[0]?.message || "Invalid profile data." },
        { status: 400 }
      );
    }

    const d = parsedProfile.data;
    const updatedUser = await db.collection("users").findOneAndUpdate(
      { _id: userId },
      {
        $set: {
          name: d.name,
          phone: d.phone,
          address: d.address,
          city: d.city,
          state: d.state,
          postalCode: d.postalCode,
          updatedAt: new Date(),
        },
      },
      { returnDocument: "after", projection: { passwordHash: 0, resetTokenHash: 0, resetTokenExpiresAt: 0 } }
    );

    if (!updatedUser) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }

    await createSession({
      id: String(updatedUser._id),
      name: String(updatedUser.name),
      email: String(updatedUser.email),
      role: updatedUser.role === "admin" ? "admin" : "customer",
    });

    return NextResponse.json({
      ok: true,
      user: {
        id: String(updatedUser._id),
        name: String(updatedUser.name),
        email: String(updatedUser.email),
        role: updatedUser.role === "admin" ? "admin" : "customer",
        phone: String(updatedUser.phone || ""),
        address: String(updatedUser.address || ""),
        city: String(updatedUser.city || ""),
        state: String(updatedUser.state || ""),
        postalCode: String(updatedUser.postalCode || ""),
      },
    });
  } catch (e) {
    console.error("[AUTH_PROFILE_PATCH_ERROR]", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to update profile." }, { status: 500 });
  }
}
