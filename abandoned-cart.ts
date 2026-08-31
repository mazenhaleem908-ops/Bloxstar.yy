import { clientIp, isEmail, json, preflight, readJson, safeError } from "../../lib/http.ts";
import { query } from "../../lib/db.ts";
import { overLimit, recordEvent } from "../../lib/security.ts";
import { esc, sendMail, shell } from "../../lib/email.ts";
import { parseLines, priceOrder, type CatalogRow } from "../../lib/pricing.ts";

export const config = { runtime: "nodejs" };

/**
 * POST /api/public/abandoned-cart  { email, items:[{id,q}] }
 * Prices are recomputed server-side; the client cannot dictate what the email shows.
 */
export default async function handler(req: Request): Promise<Response> {
  const pre = preflight(req);
  if (pre) return pre;
  const origin = req.headers.get("origin");
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405, origin);

  try {
    const body = await readJson(req);
    const email = String(body.email ?? body.to ?? "").trim().toLowerCase();
    if (!isEmail(email)) return json({ ok: false, error: "invalid_email" }, 400, origin);
    const ip = clientIp(req);

    if (await overLimit("cart_email", email, { windowMs: 12 * 60 * 60_000, max: 1 }))
      return json({ ok: false, error: "cooldown" }, 429, origin);
    if (await overLimit("cart_ip", ip, { windowMs: 60 * 60_000, max: 10 }))
      return json({ ok: false, error: "rate_limited" }, 429, origin);

    let lines;
    try {
      lines = parseLines(body.items);
    } catch {
      return json({ ok: false, error: "invalid_items" }, 400, origin);
    }

    const catalog = await query<CatalogRow>(
      `SELECT id, name, price::float8 AS price, stock, reserved FROM products WHERE id = ANY($1::int[])`,
      [lines.map((l) => l.id)],
    );
    // ignore stock for a reminder email
    const relaxed = catalog.map((c) => ({ ...c, stock: 10_000, reserved: 0 }));
    let priced;
    try {
      priced = priceOrder(lines, relaxed);
    } catch {
      return json({ ok: false, error: "invalid_items" }, 400, origin);
    }

    await query(`INSERT INTO abandoned_carts (email, items, subtotal, ip, notified_at) VALUES ($1,$2::jsonb,$3,$4,now())`, [
      email,
      JSON.stringify(priced.lines),
      priced.subtotal,
      ip,
    ]);
    await recordEvent("cart_email", email);
    await recordEvent("cart_ip", ip);

    const rows = priced.lines
      .map((l) => `<tr><td style="padding:6px 0">${esc(l.name)} × ${l.qty}</td><td align="right">$${l.line_total.toFixed(2)}</td></tr>`)
      .join("");
    const res = await sendMail({
      to: email,
      kind: "abandoned_cart",
      subject: "You left something in your BloxStar cart",
      html: shell(
        "Your cart is waiting",
        `<table width="100%">${rows}<tr><td style="padding-top:10px"><b>Subtotal</b></td><td align="right"><b>$${priced.subtotal.toFixed(2)}</b></td></tr></table>
         <p style="padding-top:14px"><a href="https://www.bloxistar.com/" style="background:#0d7fd6;color:#fff;padding:12px 20px;border-radius:12px;text-decoration:none">Return to BloxStar</a></p>`,
      ),
    });
    if (!res.ok) return json({ ok: false, error: res.error }, 502, origin);
    return json({ ok: true }, 200, origin);
  } catch (err) {
    return safeError(err, origin);
  }
}
