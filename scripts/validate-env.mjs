import fs from "fs";
import path from "path";

function loadEnvFiles() {
  for (const file of [".env", ".env.local"]) {
    const full = path.join(process.cwd(), file);
    if (!fs.existsSync(full)) continue;
    for (const line of fs.readFileSync(full, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  }
}

const REQUIRED_PROD = [
  "AUTH_SECRET",
  "MONGODB_URI",
  "NEXT_PUBLIC_SITE_URL",
  "ADMIN_EMAIL",
  "RAZORPAY_KEY_ID",
  "NEXT_PUBLIC_RAZORPAY_KEY_ID",
  "RAZORPAY_KEY_SECRET",
  "RAZORPAY_WEBHOOK_SECRET",
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
];

function validate(mode) {
  const isProd = mode === "production";
  const errors = [];
  const warnings = [];
  const checks = {};

  for (const key of REQUIRED_PROD) {
    const val = process.env[key]?.trim() || "";
    checks[key] = { present: Boolean(val), length: val.length };
    if (!val) {
      errors.push(`${key} is missing`);
    }
  }

  // Ensure no private secret is accidentally duplicated inside NEXT_PUBLIC_*
  const secretKeys = [
    "AUTH_SECRET",
    "MONGODB_URI",
    "RAZORPAY_KEY_SECRET",
    "RAZORPAY_WEBHOOK_SECRET",
    "RESEND_API_KEY",
    "CLOUDINARY_API_SECRET",
    "SMTP_PASS",
  ];
  const secretValues = new Set(
    secretKeys.map((k) => process.env[k]?.trim()).filter((v) => v && v.length >= 8)
  );
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith("NEXT_PUBLIC_") && v && secretValues.has(v.trim())) {
      errors.push(`${k} matches a server-only secret value`);
    }
  }

  // AUTH_SECRET strength
  const authSecret = process.env.AUTH_SECRET?.trim() || "";
  if (authSecret && (authSecret.length < 32 || /replace-with|changeme|local-development/i.test(authSecret))) {
    errors.push("AUTH_SECRET must be a strong cryptographically random string (>= 32 chars)");
  }

  // NEXT_PUBLIC_SITE_URL HTTPS enforcement in production
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL?.trim() || "";
  if (siteUrl) {
    try {
      const parsed = new URL(siteUrl);
      if (isProd && parsed.protocol !== "https:") {
        errors.push("NEXT_PUBLIC_SITE_URL must use https:// in production");
      }
      if (isProd && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")) {
        errors.push("NEXT_PUBLIC_SITE_URL cannot point to localhost in production");
      }
    } catch {
      errors.push("NEXT_PUBLIC_SITE_URL is not a valid URL");
    }
  }

  // Razorpay mode consistency & isolation
  const rzpKey = process.env.RAZORPAY_KEY_ID?.trim() || "";
  const rzpPubKey = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID?.trim() || "";
  if (rzpKey && rzpPubKey && rzpKey !== rzpPubKey) {
    errors.push("RAZORPAY_KEY_ID and NEXT_PUBLIC_RAZORPAY_KEY_ID do not match");
  }
  if (rzpKey) {
    if (isProd && !rzpKey.startsWith("rzp_live_")) {
      errors.push("RAZORPAY_KEY_ID must use rzp_live_ credentials in production");
    }
    if (!isProd && rzpKey.startsWith("rzp_live_")) {
      errors.push("Staging environment must NOT use rzp_live_ production keys");
    }
  }

  // Email domain check
  const emailFrom = process.env.EMAIL_FROM?.trim() || "";
  if (isProd && /@resend\.dev\b/i.test(emailFrom)) {
    errors.push("EMAIL_FROM cannot use @resend.dev sandbox domain in production");
  }

  // Node version check (>=20.19.0 for mongodb@7.6.0 / Next 16)
  const [major, minor] = process.versions.node.split(".").map(Number);
  const nodeCompatible = major > 20 || (major === 20 && minor >= 19);
  if (!nodeCompatible) {
    warnings.push(
      `Node.js ${process.version} is below recommended >=20.19.0 / 22 LTS for mongodb@7.6.0`
    );
  }

  return {
    mode,
    nodeVersion: process.version,
    ok: errors.length === 0,
    errors,
    warnings,
    checks,
  };
}

const args = process.argv.slice(2);
if (!args.includes("--no-dotenv")) {
  loadEnvFiles();
}
const modeArg = args.find((a) => a.startsWith("--mode="))?.slice("--mode=".length);
const mode = modeArg || (process.env.NODE_ENV === "production" ? "production" : "staging");

const result = validate(mode);
console.log(JSON.stringify(result, null, 2));
if (!result.ok) {
  process.exit(1);
}
