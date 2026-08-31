import { clientIp, isEmail, json, preflight, readJson, safeError } from "../../lib/http.ts";
import { query, tx } from "../../lib/db.ts";
import { audit, loadSession, requireAdmin } from "../../lib/security.ts";
import { parseLines, priceOrder, type CatalogRow } from "../../lib/pricing.ts";
import { esc, sendMail, shell } from "../../lib/email.ts";

export const config = { runtime: "nodejs" };

/**
 * POST /api/public/orders   { action: create | mine | list | confirm | cancel | get }
 * GET  /api/public/orders?code=&token=
 * PATCH/api/public/orders   { code, action: confirm|cancel, token }
 *
 * SECURITY CONTRACT
 * - price / subtotal / total / fee / paid / status / stock / admin coming from the
 *   browser are ignored completely; everything is computed from `products`.
 * - one intent_id => at most one order (replay protection).
 * - stock is reserved at creation inside a transaction with SELECT ... FOR UPDATE,
 *   deducted exactly once on admin confirm, restored exactly once on cancel.
 * - only a server-verified admin session may confirm / cancel / list.
 * - returning from MoonPay never marks an order paid.
 */
export default async function handler(req: Request): Promise<Response> {
  const pre = preflight(req);
  if (pre) return pre;
  const origin = req.headers.get("origin");

  try {
    if (req.method === "GET") {
      const url = new URL(req.url);
      const token = url.searchParams.get("token") ?? "";
      const code = url.searchParams.get("code") ?? "";
      if (code) return await getOne(code, token, origin);
      return await listAdmin(token, origin);
    }

    if (req.method !== "POST" && req.method !== "PATCH")
      return json({ ok: false, error: "method_not_allowed" }, 405, origin);

    const body = await readJson(req);
    const action = String(body.action ?? (req.method === "PATCH" ? "" : "")).toLowerCase();
    const ip = clientIp(req);

    switch (action) {
      case "create":
        return await create(body, ip, origin);
      case "mine":
        return await mine(body, origin);
      case "list":
        return await listAdmin(String(body.token ?? ""), origin);
      case "get":
        return await getOne(String(body.code ?? ""), String(body.token ?? ""), origin);
      case "confirm":
      case "cancel":
        return await adminTransition(action, body, ip, origin);
      default:
        return json({ ok: false, error: "unknown_action" }, 400, origin);
    }
  } catch (err) {
    return safeError(err, origin);
  }
}

/* ------------------------------------------------------------------ create */

async function create(body: any, ip: string, origin: string | null): Promise<Response> {
  const intentId = String(body.intentId ?? body.intent_id ?? "").trim();
  if (!/^[A-Za-z0-9._:-]{8,80}$/.test(intentId)) return json({ ok: false, error: "invalid_intent" }, 400, origin);

  let lines;
  try {
    lines = parseLines(body.items);
  } catch (e) {
    return json({ ok: false, error: (e as Error).message }, 400, origin);
  }

  const email = isEmail(body.email) ? String(body.email).toLowerCase() : null;
  const robloxUser = String(body.user ?? "").slice(0, 60);
  const account = body.account == null ? null : String(body.account).slice(0, 120);
  const game = String(body.game ?? "").slice(0, 24) || null;

  // replay protection: an intent that already produced an order returns that order
  const existing = await query<{ code: string; status: string; total: string }>(
    `SELECT code, status, total::text FROM orders WHERE intent_id = $1`,
    [intentId],
  );
  if (existing[0])
    return json(
      { ok: true, code: existing[0].code, status: existing[0].status, replay: true, total: Number(existing[0].total) },
      200,
      origin,
    );

  try {
    const result = await tx(async (c) => {
      // lock the exact product rows, in a deterministic order (parseLines sorts by id)
      const ids = lines.map((l) => l.id);
      const { rows: catalog } = await c.query<CatalogRow>(
        `SELECT id, name, price::float8 AS price, stock, reserved
           FROM products WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`,
        [ids],
      );
      if (catalog.length !== ids.length) throw new Error("invalid_product");

      const priced = priceOrder(lines, catalog); // throws out_of_stock / invalid_product

      // server-generated 6-digit order code, unique
      let code = "";
      for (let i = 0; i < 12; i++) {
        const candidate = String(100000 + Math.floor(Math.random() * 900000));
        const { rows } = await c.query(`SELECT 1 FROM orders WHERE code = $1`, [candidate]);
        if (!rows.length) {
          code = candidate;
          break;
        }
      }
      if (!code) throw new Error("code_generation_failed");

      await c.query(
        `INSERT INTO orders (code,intent_id,status,paid,stock_deducted,reserved_active,game,roblox_user,email,account,
                             subtotal,fee,total,payment_method,data,ip)
         VALUES ($1,$2,'pending_payment',false,false,true,$3,$4,$5,$6,$7,$8,$9,'Visa / Card (MoonPay)',$10::jsonb,$11)`,
        [
          code,
          intentId,
          game,
          robloxUser,
          email,
          account,
          priced.subtotal,
          priced.fee,
          priced.total,
          JSON.stringify({
            items: priced.lines.map((l) => ({ id: l.id, n: l.name, q: l.qty, p: l.unit })),
            subtotal: priced.subtotal,
            fee: priced.fee,
            total: priced.total,
            pay: "Visa / Card (MoonPay)",
            user: robloxUser,
            email,
            intentId,
          }),
          ip,
        ],
      );

      for (const l of priced.lines) {
        await c.query(
          `INSERT INTO order_items (order_code, product_id, name, qty, unit_price, line_total)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [code, l.id, l.name, l.qty, l.unit, l.line_total],
        );
        // reserve, never oversell (guard repeats the check under the row lock)
        const upd = await c.query(
          `UPDATE products SET reserved = reserved + $2, updated_at = now()
            WHERE id = $1 AND stock - reserved >= $2`,
          [l.id, l.qty],
        );
        if (upd.rowCount !== 1) throw new Error("out_of_stock");
      }

      await c.query(`INSERT INTO order_events (order_code, kind, detail) VALUES ($1,'created',$2::jsonb)`, [
        code,
        JSON.stringify({ intentId, ip, subtotal: priced.subtotal, fee: priced.fee, total: priced.total }),
      ]);

      return { code, priced };
    });

    // notifications (never block the order)
    void notifyCreated(result.code, email, result.priced.total);
    return json(
      {
        ok: true,
        code: result.code,
        status: "pending_payment",
        paid: false,
        subtotal: result.priced.subtotal,
        fee: result.priced.fee,
        total: result.priced.total,
        items: result.priced.lines,
      },
      201,
      origin,
    );
  } catch (e) {
    const msg = (e as Error).message;
    if (msg === "out_of_stock" || msg === "invalid_product" || msg === "invalid_quantity")
      return json({ ok: false, error: msg }, 409, origin);
    if (msg.includes("duplicate key") && msg.includes("intent")) {
      const rows = await query<{ code: string; status: string }>(
        `SELECT code, status FROM orders WHERE intent_id = $1`,
        [intentId],
      );
      if (rows[0]) return json({ ok: true, code: rows[0].code, status: rows[0].status, replay: true }, 200, origin);
    }
    throw e;
  }
}

async function notifyCreated(code: string, email: string | null, total: number) {
  const admins = await query<{ email: string }>(`SELECT email FROM admin_emails`);
  const summary = `Order #${code} · $${total.toFixed(2)} · Visa / Card (MoonPay) · pending payment verification`;
  if (email)
    await sendMail({
      to: email,
      kind: "order",
      subject: `BloxStar order #${code} received`,
      html: shell(
        "We got your order",
        `<p>Your order code is <b>${esc(code)}</b>.</p><p>${esc(summary)}</p>
         <p>Our team verifies your card payment manually, then confirms and delivers the items. You'll get another email as soon as it's confirmed.</p>`,
      ),
    });
  for (const a of admins)
    await sendMail({
      to: a.email,
      kind: "admin",
      subject: `New pending order #${code}`,
      html: shell("New order pending payment verification", `<p>${esc(summary)}</p>`),
    });
}

/* --------------------------------------------------------------- customer */

async function mine(body: any, origin: string | null): Promise<Response> {
  const raw = Array.isArray(body.codes) ? body.codes : [];
  const codes = raw
    .map((c: unknown) => String(c))
    .filter((c: string) => /^\d{6}$/.test(c))
    .slice(0, 50);
  if (!codes.length) return json({ ok: true, orders: [] }, 200, origin);
  const rows = await query(
    `SELECT code, status, paid, total::float8 AS total, created_at AS date, data->'items' AS items
       FROM orders WHERE code = ANY($1::char(6)[])`,
    [codes],
  );
  return json({ ok: true, orders: rows }, 200, origin);
}

async function getOne(code: string, token: string, origin: string | null): Promise<Response> {
  if (!/^\d{6}$/.test(code)) return json({ ok: false, error: "invalid_code" }, 400, origin);
  const rows = await query<any>(
    `SELECT code,status,paid,total::float8 AS total,fee::float8 AS fee,subtotal::float8 AS subtotal,
            email,created_at,data FROM orders WHERE code = $1`,
    [code],
  );
  const o = rows[0];
  if (!o) return json({ ok: false, error: "not_found" }, 404, origin);
  const admin = await requireAdmin(token);
  if (!admin) {
    // IDOR protection: a non-admin only ever gets the non-sensitive status view
    const session = await loadSession(token);
    if (!session || !o.email || session.email.toLowerCase() !== String(o.email).toLowerCase())
      return json({ ok: true, order: { code: o.code, status: o.status, paid: o.paid } }, 200, origin);
  }
  return json({ ok: true, order: o }, 200, origin);
}

/* ------------------------------------------------------------------ admin */

async function listAdmin(token: string, origin: string | null): Promise<Response> {
  const admin = await requireAdmin(token);
  if (!admin) return json({ ok: false, error: "forbidden" }, 403, origin);
  const rows = await query(
    `SELECT code,status,paid,total::float8 AS total,fee::float8 AS fee,email,created_at,data
       FROM orders ORDER BY created_at DESC LIMIT 500`,
  );
  return json({ ok: true, orders: rows }, 200, origin);
}

async function adminTransition(
  action: "confirm" | "cancel",
  body: any,
  ip: string,
  origin: string | null,
): Promise<Response> {
  const code = String(body.code ?? "");
  if (!/^\d{6}$/.test(code)) return json({ ok: false, error: "invalid_code" }, 400, origin);
  const bearer = String(body.token ?? "");
  const admin = await requireAdmin(bearer);
  if (!admin) {
    await audit(`${action}_denied`, { ip }, code);
    return json({ ok: false, error: "forbidden" }, 403, origin);
  }

  const out = await tx(async (c) => {
    const { rows } = await c.query<any>(
      `SELECT code,status,paid,stock_deducted,stock_restored,reserved_active,email,total::float8 AS total
         FROM orders WHERE code = $1 FOR UPDATE`,
      [code],
    );
    const o = rows[0];
    if (!o) return { http: 404, payload: { ok: false, error: "not_found" } };
    if (o.status !== "pending_payment") return { http: 409, payload: { ok: false, error: "already_processed" } };

    const { rows: items } = await c.query<{ product_id: number; qty: number }>(
      `SELECT product_id, qty FROM order_items WHERE order_code = $1 ORDER BY product_id`,
      [code],
    );
    // lock the products before touching counters
    await c.query(`SELECT id FROM products WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`, [
      items.map((i) => i.product_id),
    ]);

    if (action === "confirm") {
      if (!o.stock_deducted) {
        for (const it of items) {
          const upd = await c.query(
            `UPDATE products SET stock = stock - $2, reserved = GREATEST(reserved - $2, 0), updated_at = now()
              WHERE id = $1 AND stock >= $2`,
            [it.product_id, it.qty],
          );
          if (upd.rowCount !== 1) throw new Error("out_of_stock");
        }
      }
      await c.query(
        `UPDATE orders SET status='confirmed', paid=true, stock_deducted=true, reserved_active=false,
                confirmed_by=$2, confirmed_at=now() WHERE code=$1 AND status='pending_payment'`,
        [code, admin.email],
      );
    } else {
      if (o.reserved_active && !o.stock_deducted) {
        for (const it of items)
          await c.query(
            `UPDATE products SET reserved = GREATEST(reserved - $2, 0), updated_at = now() WHERE id = $1`,
            [it.product_id, it.qty],
          );
      }
      if (o.stock_deducted && !o.stock_restored) {
        for (const it of items)
          await c.query(`UPDATE products SET stock = stock + $2, updated_at = now() WHERE id = $1`, [
            it.product_id,
            it.qty,
          ]);
      }
      await c.query(
        `UPDATE orders SET status='cancelled', paid=false, reserved_active=false,
                stock_restored = (stock_deducted OR stock_restored), cancelled_at=now()
          WHERE code=$1 AND status='pending_payment'`,
        [code],
      );
    }

    await c.query(`INSERT INTO order_events (order_code, kind, detail) VALUES ($1,$2,$3::jsonb)`, [
      code,
      action,
      JSON.stringify({ by: admin.email, ip }),
    ]);
    return {
      http: 200,
      payload: { ok: true, code, status: action === "confirm" ? "confirmed" : "cancelled", paid: action === "confirm" },
      email: o.email as string | null,
      total: Number(o.total),
    };
  });

  if (out.http === 200 && out.email) {
    const confirmed = action === "confirm";
    void sendMail({
      to: out.email,
      kind: confirmed ? "order_confirmed" : "order_cancelled",
      subject: confirmed ? `BloxStar order #${code} confirmed` : `BloxStar order #${code} cancelled`,
      html: shell(
        confirmed ? "Your payment is verified" : "Your order was cancelled",
        confirmed
          ? `<p>Order <b>${esc(code)}</b> ($${out.total.toFixed(2)}) is confirmed and being delivered now.</p>`
          : `<p>Order <b>${esc(code)}</b> was cancelled and any reserved items were released. Contact us if this looks wrong.</p>`,
      ),
    });
  }
  return json(out.payload, out.http, origin);
}
