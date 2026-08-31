import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { query } from "./db.ts";

const SECRET = () => {
  const s = process.env["SESSION_SECRET"];
  if (!s || s.length < 24) throw new Error("SESSION_SECRET is not configured (min 24 chars)");
  return s;
};

/* ---------------- OTP ---------------- */

export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;

/** Cryptographically secure 6-digit code. */
export function generateOtp(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** OTPs are never stored in clear: keyed HMAC-SHA256 (pepper = SESSION_SECRET). */
export function hashOtp(email: string, code: string): string {
  return createHmac("sha256", SECRET()).update(`${email.toLowerCase()}:${code}`).digest("hex");
}

export function constantTimeEq(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/* ---------------- Sessions ---------------- */

export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Only the hash of the bearer token is stored, so a DB dump cannot be replayed. */
export function hashToken(token: string): string {
  return createHmac("sha256", SECRET()).update(`session:${token}`).digest("hex");
}

export type Session = { email: string; is_admin: boolean; expires_at: string };

export async function loadSession(token: unknown): Promise<Session | null> {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) return null;
  const rows = await query<Session>(
    `SELECT email, is_admin, expires_at FROM sessions
      WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now() LIMIT 1`,
    [hashToken(token)],
  );
  return rows[0] ?? null;
}

/** Server-side admin decision. The browser can never claim admin. */
export async function requireAdmin(token: unknown): Promise<Session | null> {
  const s = await loadSession(token);
  if (!s) return null;
  const rows = await query<{ ok: boolean }>(
    `SELECT true AS ok FROM admin_emails WHERE lower(email) = lower($1) LIMIT 1`,
    [s.email],
  );
  if (!rows.length || !s.is_admin) return null;
  return s;
}

export async function isAdminEmail(email: string): Promise<boolean> {
  const rows = await query(`SELECT 1 FROM admin_emails WHERE lower(email)=lower($1) LIMIT 1`, [email]);
  return rows.length > 0;
}

/* ---------------- Rate limiting (server-side, DB backed) ---------------- */

export type RateRule = { windowMs: number; max: number };

export const OTP_RULES = {
  emailCooldown: { windowMs: 60_000, max: 1 } as RateRule,
  emailHour: { windowMs: 60 * 60_000, max: 5 } as RateRule,
  emailDay: { windowMs: 24 * 60 * 60_000, max: 12 } as RateRule,
  ipHour: { windowMs: 60 * 60_000, max: 15 } as RateRule,
  ipDay: { windowMs: 24 * 60 * 60_000, max: 40 } as RateRule,
};

/** Counts events in a window; returns true when the caller is over the limit. */
export async function overLimit(kind: string, subject: string, rule: RateRule): Promise<boolean> {
  const rows = await query<{ n: string }>(
    `SELECT count(*)::text AS n FROM rate_events
      WHERE kind = $1 AND subject = $2 AND created_at > now() - ($3::bigint || ' milliseconds')::interval`,
    [kind, subject.toLowerCase().slice(0, 190), String(rule.windowMs)],
  );
  return Number(rows[0]?.n ?? 0) >= rule.max;
}

export async function recordEvent(kind: string, subject: string, client?: PoolClient): Promise<void> {
  const sql = `INSERT INTO rate_events (kind, subject) VALUES ($1, $2)`;
  const params = [kind, subject.toLowerCase().slice(0, 190)];
  if (client) await client.query(sql, params);
  else await query(sql, params);
}

/** Audit trail; never throws into the request path. */
export async function audit(
  kind: string,
  detail: Record<string, unknown>,
  orderCode: string | null = null,
): Promise<void> {
  try {
    await query(`INSERT INTO order_events (order_code, kind, detail) VALUES ($1, $2, $3::jsonb)`, [
      orderCode,
      kind.slice(0, 64),
      JSON.stringify(detail),
    ]);
  } catch (e) {
    console.error("[bloxstar] audit failed", (e as Error).message);
  }
}
