export function formatINR(value: number) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(value);
}

export function slugify(value: string) {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export function safeObjectId(value: string) {
  return /^[a-f\d]{24}$/i.test(value);
}

/**
 * Safely parse a JSON request body. Returns null when the body is malformed JSON.
 */
export async function parseJsonBody<T = unknown>(req: Request): Promise<{ ok: true; data: T } | { ok: false }> {
  try {
    const data = (await req.json()) as T;
    return { ok: true, data };
  } catch {
    return { ok: false };
  }
}

/**
 * Escape HTML special characters before interpolating user/order data into HTML emails.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Sanitize external URLs (only allow http/https). Returns "" for unsafe schemes (e.g. javascript:).
 */
export function safeHttpUrl(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : "";
  } catch {
    return "";
  }
}

/**
 * Injects Cloudinary automatic format/quality optimization (f_auto,q_auto) when serving res.cloudinary.com URLs.
 */
export function optimizeImageUrl(url: string, width?: number): string {
  if (!url || typeof url !== "string") return url;
  if (!url.includes("res.cloudinary.com") || !url.includes("/image/upload/")) return url;
  if (url.includes("/image/upload/f_auto")) return url;
  const transforms = width ? `f_auto,q_auto,w_${width},c_limit` : "f_auto,q_auto";
  return url.replace("/image/upload/", `/image/upload/${transforms}/`);
}
