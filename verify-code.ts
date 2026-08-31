import { clientIp, json, preflight, readJson, safeError, isEmail } from "../../../lib/http.ts";
import { query } from "../../../lib/db.ts";
import {
  OTP_MAX_ATTEMPTS,
  OTP_RULES,
  SESSION_TTL_MS,
  audit,
  constantTimeEq,
  hashOtp,
  hashToken,
  isAdminEmail,
  newSessionToken,
  overLimit,
  recordEvent,
} from "../../../lib/security.ts";

export const config = { runtime: "nodejs" };

type Row = { id: string; code_hash: string; attempts: number; expired: boolean };

export default async function handler(req: Request): Promise<Response> {
  const pre = preflight(req);
  if (pre) return pre;
  const origin = req.headers.get("origin");
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405, origin);

  try {
    const body = await readJson(req);
    const email = String(body.email ?? "").trim().toLowerCase();
    const code = String(body.code ?? "").trim();
    if (!isEmail(email)) return json({ ok: false, error: "invalid_email" }, 400, origin);
    if (!/^\d{6}$/.test(code)) return json({ ok: false, error: "invalid" }, 400, origin);
    const ip = clientIp(req);

    // brute-force protection by email and by IP
    if (await overLimit("otp_verify_email", email, { windowMs: 15 * 60_000, max: 10 }))
      return json({ ok: false, error: "rate_limited" }, 429, origin);
    if (await overLimit("otp_verify_ip", ip, OTP_RULES.ipHour))
      return json({ ok: false, error: "rate_limited" }, 429, origin);
    await recordEvent("otp_verify_email", email);
    await recordEvent("otp_verify_ip", ip);

    const rows = await query<Row>(
      `SELECT id::text, code_hash, attempts, (expires_at <= now()) AS expired
         FROM otp_codes WHERE lower(email)=$1 AND consumed_at IS NULL
         ORDER BY created_at DESC LIMIT 1`,
      [email],
    );
    const row = rows[0];
    if (!row) return json({ ok: false, error: "invalid" }, 400, origin);
    if (row.expired) {
      await query(`UPDATE otp_codes SET consumed_at = now() WHERE id = $1`, [row.id]);
      return json({ ok: false, error: "expired" }, 400, origin);
    }
    if (row.attempts >= OTP_MAX_ATTEMPTS) {
      await query(`UPDATE otp_codes SET consumed_at = now() WHERE id = $1`, [row.id]);
      await audit("otp_locked", { email, ip });
      return json({ ok: false, error: "too_many_attempts" }, 429, origin);
    }
    if (!constantTimeEq(row.code_hash, hashOtp(email, code))) {
      await query(`UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1`, [row.id]);
      await audit("otp_failed", { email, ip });
      return json({ ok: false, error: "invalid" }, 400, origin);
    }

    // one-time use
    await query(`UPDATE otp_codes SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL`, [row.id]);

    const admin = await isAdminEmail(email);
    const token = newSessionToken();
    await query(
      `INSERT INTO sessions (token_hash, email, is_admin, ip, expires_at)
       VALUES ($1,$2,$3,$4, now() + ($5::bigint || ' milliseconds')::interval)`,
      [hashToken(token), email, admin, ip, String(SESSION_TTL_MS)],
    );
    await audit("login", { email, ip, admin });
    return json({ ok: true, token, email, admin }, 200, origin);
  } catch (err) {
    return safeError(err, origin);
  }
}
