import packageJson from "../package.json";

const REDACTED_KEYS =
  /^(?!keyPrefix$).*?(secret|password|pass|token|auth|api[-_]?key|key_id|cookie|signature|email|phone|address|razorpay_signature)/i;

function scrubStringSecrets(str: string): string {
  return str
    .replace(/(mongodb(?:\+srv)?:\/\/)([^@\s]+)@/gi, "$1[REDACTED]@")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1[REDACTED]");
}

function sanitizeValue(key: string, val: unknown): unknown {
  if (REDACTED_KEYS.test(key)) return "[REDACTED]";
  if (typeof val === "string") return scrubStringSecrets(val);
  if (val instanceof Error) {
    return { name: val.name, message: scrubStringSecrets(val.message) };
  }
  if (Array.isArray(val)) {
    return val.slice(0, 20).map((item) => sanitizeValue(key, item));
  }
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = sanitizeValue(k, v);
    }
    return out;
  }
  return val;
}

export function sanitizeLogContext(ctx?: Record<string, unknown>): Record<string, unknown> {
  if (!ctx) return {};
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(ctx)) {
    clean[k] = sanitizeValue(k, v);
  }
  return clean;
}

/**
 * Emits redacted structured JSON logs suitable for Vercel / hosting-provider log streams.
 */
export function logEvent(
  level: "info" | "warn" | "error",
  event: string,
  context?: Record<string, unknown>
) {
  const payload = {
    ts: new Date().toISOString(),
    level,
    event,
    service: "artcanvas",
    version: packageJson.version,
    ...sanitizeLogContext(context),
  };
  const line = JSON.stringify(payload);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

/**
 * Logs redacted application errors to standard hosting-provider logs without secrets or PII.
 */
export function captureException(
  category: string,
  error: unknown,
  context?: Record<string, unknown>
) {
  const errObj = error instanceof Error ? error : new Error(String(error));
  const safeCtx = sanitizeLogContext(context);

  logEvent("error", category, {
    ...safeCtx,
    errorName: errObj.name,
    errorMessage: scrubStringSecrets(errObj.message),
  });
}
