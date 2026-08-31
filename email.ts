import { query } from "./db.ts";

/**
 * RESEND ONLY. No SMTP, no Gmail, no fallback provider, never client-side.
 * RESEND_API_KEY is read from the server environment on every call.
 */
export const FROM = "BloxStar <business@bloxistar.com>";
export const REPLY_TO = "business@bloxistar.com";

export type Mail = { to: string; subject: string; html: string; text?: string; kind?: string };

export type MailResult = { ok: boolean; id?: string; error?: string };

export async function sendMail(m: Mail): Promise<MailResult> {
  const key = process.env["RESEND_API_KEY"];
  if (!key) {
    await log(m, "skipped", "resend_key_missing");
    return { ok: false, error: "email_not_configured" };
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: FROM,
        reply_to: REPLY_TO,
        to: [m.to],
        subject: m.subject,
        html: m.html,
        ...(m.text ? { text: m.text } : {}),
      }),
    });
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      await log(m, "failed", String(body?.message ?? res.status));
      return { ok: false, error: "send_failed" };
    }
    await log(m, "sent", null, body?.id);
    return { ok: true, id: body?.id };
  } catch (e) {
    await log(m, "failed", (e as Error).message);
    return { ok: false, error: "send_failed" };
  }
}

async function log(m: Mail, status: string, error: string | null, providerId?: string) {
  try {
    await query(
      `INSERT INTO email_log (recipient, subject, kind, provider, status, provider_id, error)
       VALUES ($1,$2,$3,'resend',$4,$5,$6)`,
      [m.to.slice(0, 254), m.subject.slice(0, 300), (m.kind ?? "generic").slice(0, 64), status, providerId ?? null, error],
    );
  } catch (e) {
    console.error("[bloxstar] email_log failed", (e as Error).message);
  }
}

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );
}

export function shell(title: string, bodyHtml: string): string {
  return `<!doctype html><html><body style="margin:0;background:#f4f7fc;font-family:Segoe UI,Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 12px">
<table width="100%" style="max-width:560px;background:#fff;border:1px solid #e6ecf5;border-radius:18px;padding:26px">
<tr><td style="font-size:20px;font-weight:700;color:#0b1a2d;padding-bottom:10px">⭐ BloxStar</td></tr>
<tr><td style="font-size:17px;font-weight:700;color:#0b1a2d;padding-bottom:8px">${esc(title)}</td></tr>
<tr><td style="font-size:14px;color:#334155;line-height:1.6">${bodyHtml}</td></tr>
<tr><td style="padding-top:20px;font-size:12px;color:#64748b">BloxStar · business@bloxistar.com · https://www.bloxistar.com</td></tr>
</table></td></tr></table></body></html>`;
}

export function otpEmail(code: string): { subject: string; html: string; text: string } {
  return {
    subject: "Your BloxStar verification code",
    html: shell(
      "Your verification code",
      `<p>Use this code to finish signing in. It expires in 10 minutes and can be used once.</p>
       <p style="font-size:30px;letter-spacing:8px;font-weight:700;color:#0d7fd6">${esc(code)}</p>
       <p>If you didn't request this, you can ignore this email.</p>`,
    ),
    text: `Your BloxStar verification code is ${code}. It expires in 10 minutes.`,
  };
}
