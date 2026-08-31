import { clientIp, isEmail, json, preflight, readJson, safeError } from "../../../lib/http.ts";
import { esc, sendMail, shell } from "../../../lib/email.ts";
import { loadSession, overLimit, recordEvent } from "../../../lib/security.ts";

export const config = { runtime: "nodejs" };

const ALLOWED_KINDS = new Set([
  "welcome",
  "verification",
  "order",
  "order_confirmed",
  "order_cancelled",
  "support",
  "admin",
  "abandoned_cart",
  "generic",
]);

/**
 * POST /api/public/email/send
 * Transactional mail relay. Sender/reply-to are forced server-side; the caller
 * can never choose the provider, the from address or an arbitrary recipient volume.
 */
export default async function handler(req: Request): Promise<Response> {
  const pre = preflight(req);
  if (pre) return pre;
  const origin = req.headers.get("origin");
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405, origin);

  try {
    const body = await readJson(req);
    const to = String(body.to ?? body.email ?? "").trim().toLowerCase();
    if (!isEmail(to)) return json({ ok: false, error: "invalid_recipient" }, 400, origin);

    const kind = ALLOWED_KINDS.has(String(body.kind)) ? String(body.kind) : "generic";
    const subject = String(body.subject ?? "BloxStar").slice(0, 200);
    const ip = clientIp(req);

    // anti-abuse: per recipient and per IP
    if (await overLimit("mail_to", to, { windowMs: 60 * 60_000, max: 8 }))
      return json({ ok: false, error: "rate_limited" }, 429, origin);
    if (await overLimit("mail_ip", ip, { windowMs: 60 * 60_000, max: 25 }))
      return json({ ok: false, error: "rate_limited" }, 429, origin);

    // Support/admin mail must come from a signed-in session; marketing-style
    // arbitrary HTML is never accepted from the browser.
    const session = await loadSession(body.token);
    if ((kind === "admin" || kind === "support") && !session)
      return json({ ok: false, error: "unauthorized" }, 401, origin);

    const message = String(body.message ?? body.text ?? "").slice(0, 5000);
    const html = shell(subject, `<p>${esc(message).replace(/\n/g, "<br>")}</p>`);

    await recordEvent("mail_to", to);
    await recordEvent("mail_ip", ip);

    const res = await sendMail({ to, subject, html, text: message, kind });
    if (!res.ok) return json({ ok: false, error: res.error }, 502, origin);
    return json({ ok: true, id: res.id, provider: "resend" }, 200, origin);
  } catch (err) {
    return safeError(err, origin);
  }
}
