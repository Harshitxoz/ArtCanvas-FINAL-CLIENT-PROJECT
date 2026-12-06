import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { uploadBuffer, type UploadResult } from "@/lib/cloudinary";
import { MAX_UPLOAD_MB } from "@/lib/constants";
import { detectSafeImageMime } from "@/lib/security";
import { rateLimit } from "@/lib/rate-limit";

export async function POST(req: Request) {
  const limited = rateLimit(req, "upload", 30, 10 * 60 * 1000);
  if (limited) return limited;

  try {
    await requireAdmin();
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "No file provided." }, { status: 400 });
    }
    if (file.size === 0) {
      return NextResponse.json({ error: "Empty file provided." }, { status: 400 });
    }
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
      return NextResponse.json({ error: `Maximum file size is ${MAX_UPLOAD_MB}MB.` }, { status: 413 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const detectedMime = detectSafeImageMime(buffer);
    if (!detectedMime) {
      return NextResponse.json(
        { error: "Only valid JPEG, PNG, WebP, or AVIF image files are allowed." },
        { status: 400 }
      );
    }

    const result: UploadResult = await uploadBuffer(buffer);
    return NextResponse.json(result);
  } catch (e) {
    const unauthorized = e instanceof Error && e.message === "UNAUTHORIZED";
    if (!unauthorized) console.error("[UPLOAD_ERROR]", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: unauthorized ? "Unauthorized" : "Upload failed." },
      { status: unauthorized ? 401 : 500 }
    );
  }
}
