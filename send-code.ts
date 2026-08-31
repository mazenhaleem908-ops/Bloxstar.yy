import { clientIp, json, preflight, readJson, safeError, isEmail } from "../../../lib/http.ts";
import { query } from "../../../lib/db.ts";
import { generateOtp, hashOtp, OTP_RULES, OTP_TTL_MS, overLimit, recordEvent, audit } from "../../../lib/security.ts";
import { otpEmail, sendMail } from "../../../lib/email.ts";

export const config = { runtime: "nodejs" };

export default async function handler(req: Request): Promise<Response> {
  const pre = preflight(req);
  if (pre) return pre;
  const origin = req.headers.get("origin");
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405, origin);

  try {
    const body = await readJson(req);
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!isEmail(email)) return json({ ok: false, error: "invalid_email" }, 400, origin);
    const ip = clientIp(req);

    // Server-side rate limiting: the browser limiter is UX only and is bypassable.
    if (await overLimit("otp_email", email, OTP_RULES.emailCooldown))
      return json({ ok: false, error: "cooldown" }, 429, origin);
    if (await overLimit("otp_email", email, OTP_RULES.emailHour))
      return json({ ok: false, error: "rate_limited_email_hour" }, 429, origin);
    if (await overLimit("otp_email", email, OTP_RULES.emailDay))
      return json({ ok: false, error: "rate_limited_email_day" }, 429, origin);
    if (await overLimit("otp_ip", ip, OTP_RULES.ipHour))
      return json({ ok: false, error: "rate_limited_ip_hour" }, 429, origin);
    if (await overLimit("otp_ip", ip, OTP_RULES.ipDay))
      return json({ ok: false, error: "rate_limited_ip_day" }, 429, origin);

    const code = generateOtp();
    // invalidate any still-live code for this address (one live code per email)
    await query(`UPDATE otp_codes SET consumed_at = now() WHERE lower(email)=$1 AND consumed_at IS NULL`, [email]);
    await query(
      `INSERT INTO otp_codes (email, code_hash, expires_at, ip) VALUES ($1,$2, now() + ($3::bigint || ' milliseconds')::interval, $4)`,
      [email, hashOtp(email, code), String(OTP_TTL_MS), ip],
    );
    await recordEvent("otp_email", email);
    await recordEvent("otp_ip", ip);

    const mail = otpEmail(code);
    const res = await sendMail({ to: email, kind: "otp", ...mail });
    await audit("otp_sent", { email, ip, delivered: res.ok });
    if (!res.ok) return json({ ok: false, error: res.error ?? "send_failed" }, 502, origin);
    return json({ ok: true }, 200, origin);
  } catch (err) {
    return safeError(err, origin);
  }
}
