import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { captureException } from "@/lib/monitoring";
import packageJson from "../../../package.json";

export const dynamic = "force-dynamic";

export async function GET() {
  const startedAt = Date.now();
  let dbConnected = false;

  try {
    const db = await getDb();
    await Promise.race([
      db.command({ ping: 1 }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("Database ping timeout")), 3000)),
    ]);
    dbConnected = true;
  } catch (err) {
    captureException("healthcheck_db_error", err);
  }

  const body = {
    status: dbConnected ? "ok" : "degraded",
    runtime: {
      node: process.version,
      env: process.env.NODE_ENV || "development",
      uptimeSec: Math.round(process.uptime()),
    },
    database: {
      status: dbConnected ? "connected" : "unavailable",
      latencyMs: Date.now() - startedAt,
    },
    version: packageJson.version,
    timestamp: new Date().toISOString(),
  };

  return NextResponse.json(body, { status: dbConnected ? 200 : 503 });
}
