import { NextResponse } from "next/server";

interface Bucket {
  count: number;
  resetAt: number;
}

const globalStore = globalThis as unknown as {
  __artcanvasRateLimit?: Map<string, Bucket>;
};

const buckets = (globalStore.__artcanvasRateLimit ??= new Map<string, Bucket>());

const IP_RE = /^[a-fA-F0-9:.]{3,45}$/;

export function getClientIp(req: Request): string {
  const candidates = [
    req.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim(),
    req.headers.get("cf-connecting-ip")?.trim(),
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim(),
    req.headers.get("x-real-ip")?.trim(),
  ];
  for (const ip of candidates) {
    if (ip && IP_RE.test(ip)) return ip;
  }
  return "unknown";
}

/**
 * In-memory fixed-window rate limiter keyed by route prefix + client IP.
 * Note: limits are instance-local and reset when the application/serverless instance restarts.
 * Returns a 429 NextResponse with Retry-After header when exceeded, or null when allowed.
 */
export function rateLimit(
  req: Request,
  keyPrefix: string,
  limit: number,
  windowMs: number
): NextResponse | null {
  const now = Date.now();
  // Periodic pruning to avoid unbounded memory growth
  if (buckets.size > 5000) {
    for (const [k, b] of buckets.entries()) {
      if (b.resetAt <= now) buckets.delete(k);
    }
  }

  const ip = getClientIp(req);
  const key = `${keyPrefix}:${ip}`;
  const current = buckets.get(key);

  if (!current || current.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }

  current.count += 1;
  if (current.count > limit) {
    const retrySec = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
    return NextResponse.json(
      { error: "Too many requests. Please wait a moment and try again." },
      {
        status: 429,
        headers: {
          "Retry-After": String(retrySec),
          "X-RateLimit-Limit": String(limit),
        },
      }
    );
  }

  return null;
}
