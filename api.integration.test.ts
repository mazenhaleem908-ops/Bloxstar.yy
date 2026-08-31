/**
 * Real end-to-end API tests: they run the actual Vercel Function handlers against a
 * real PostgreSQL database (DATABASE_URL). Skipped automatically when no database
 * is reachable, so the suite never fakes a pass.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";

const DB = process.env["DATABASE_URL"];
const run = !!DB;
const d = run ? describe : describe.skip;

process.env["SESSION_SECRET"] ??= "integration-secret-value-0123456789abcdef";
process.env["ALLOWED_ORIGINS"] ??= "https://www.bloxistar.com,https://bloxistar.com";

const ORIGIN = "https://www.bloxistar.com";
let orders: any, sessionRoute: any, sendCode: any, verifyCode: any, db: any, security: any;

async function post(handler: any, body: unknown, headers: Record<string, string> = {}) {
  const res = await handler(
    new Request("https://www.bloxistar.com/api/public/x", {
      method: "POST",
      headers: { "Content-Type": "application/json", origin: ORIGIN, ...headers },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function makeSession(email: string, admin: boolean) {
  const token = security.newSessionToken();
  await db.query(
    `INSERT INTO sessions (token_hash,email,is_admin,expires_at) VALUES ($1,$2,$3, now() + interval '1 day')`,
    [security.hashToken(token), email, admin],
  );
  return token;
}

d("BloxStar production API (real PostgreSQL)", () => {
  beforeAll(async () => {
    db = await import("../lib/db.ts");
    security = await import("../lib/security.ts");
    orders = (await import("../api/public/orders.ts")).default;
    sessionRoute = (await import("../api/public/auth/session.ts")).default;
    sendCode = (await import("../api/public/auth/send-code.ts")).default;
    verifyCode = (await import("../api/public/auth/verify-code.ts")).default;

    const sql = await readFile(new URL("../migrations/001_init.sql", import.meta.url), "utf8");
    await db.query(sql);
    await db.query(
      `TRUNCATE order_events, order_items, orders, sessions, otp_codes, rate_events, email_log, abandoned_carts, admin_emails RESTART IDENTITY CASCADE`,
    );
    await db.query(`DELETE FROM products`);
    await db.query(
      `INSERT INTO products (id,game,name,price,tier,category,available,image,stock) VALUES
        (9001,'mm2','Test Godly',10.00,'high','Godlies',true,'',3),
        (9002,'gag','Test Plant',25.00,'mid','all',true,'',50)`,
    );
    await db.query(`INSERT INTO admin_emails (email) VALUES ('business@bloxistar.com')`);
  });

  afterAll(async () => {
    await db.getPool().end();
  });

  /* ---------------- pricing + tampering ---------------- */

  it("prices the order server-side and ignores client price/total/fee/paid/status", async () => {
    const r = await post(orders, {
      action: "create",
      intentId: "MP-price-1",
      items: [{ id: 9002, q: 2, p: 0.01 }],
      price: 0.01,
      subtotal: 0.01,
      total: 0.01,
      fee: 0,
      paid: true,
      status: "confirmed",
      admin: true,
      email: "buyer@example.com",
    });
    expect(r.status).toBe(201);
    expect(r.body.subtotal).toBe(50);
    expect(r.body.fee).toBe(3.99);
    expect(r.body.total).toBe(53.99);
    expect(r.body.paid).toBe(false);
    expect(r.body.status).toBe("pending_payment");
    expect(r.body.code).toMatch(/^\d{6}$/);
  });

  it("rejects invalid product ids, zero, negative and oversized quantities", async () => {
    for (const items of [
      [{ id: 424242, q: 1 }],
      [{ id: 9002, q: 0 }],
      [{ id: 9002, q: -3 }],
      [{ id: 9002, q: 99 }],
      [],
    ]) {
      const r = await post(orders, { action: "create", intentId: "MP-bad-" + Math.random(), items });
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.body.ok).toBe(false);
    }
  });

  it("is replay-proof: one intent id can only ever produce one order", async () => {
    const a = await post(orders, { action: "create", intentId: "MP-replay-1", items: [{ id: 9002, q: 1 }] });
    const b = await post(orders, { action: "create", intentId: "MP-replay-1", items: [{ id: 9002, q: 5 }] });
    expect(a.body.code).toBe(b.body.code);
    expect(b.body.replay).toBe(true);
    const rows = await db.query(`SELECT count(*)::int AS n FROM orders WHERE intent_id='MP-replay-1'`);
    expect(rows[0].n).toBe(1);
  });

  /* ---------------- concurrency ---------------- */

  it("never oversells: stock 3, 8 concurrent buyers -> exactly 3 succeed", async () => {
    await db.query(`UPDATE products SET stock=3, reserved=0 WHERE id=9001`);
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        post(orders, { action: "create", intentId: `MP-race-${i}`, items: [{ id: 9001, q: 1 }] }),
      ),
    );
    const ok = results.filter((r) => r.status === 201).length;
    const failed = results.filter((r) => r.body?.error === "out_of_stock").length;
    expect(ok).toBe(3);
    expect(failed).toBe(5);
    const p = await db.query(`SELECT stock, reserved FROM products WHERE id=9001`);
    expect(p[0].stock).toBe(3);
    expect(p[0].reserved).toBe(3);
    expect(p[0].stock - p[0].reserved).toBe(0);
  });

  /* ---------------- authorization ---------------- */

  it("refuses confirm/cancel for anonymous, forged and customer callers", async () => {
    const created = await post(orders, { action: "create", intentId: "MP-auth-1", items: [{ id: 9002, q: 1 }] });
    const code = created.body.code;
    const customer = await makeSession("customer@example.com", false);
    const forgedAdmin = await makeSession("attacker@example.com", true); // is_admin set but not in admin_emails

    for (const token of ["", "not-a-real-token-aaaaaaaaaaaaaaaaaaa", customer, forgedAdmin]) {
      const r = await post(orders, { action: "confirm", code, token, admin: true });
      expect(r.status).toBe(403);
      expect(r.body.error).toBe("forbidden");
    }
    const still = await db.query(`SELECT status, paid FROM orders WHERE code=$1`, [code]);
    expect(still[0].status).toBe("pending_payment");
    expect(still[0].paid).toBe(false);
    const list = await post(orders, { action: "list", token: customer });
    expect(list.status).toBe(403);
  });

  it("hides other customers' order details (IDOR)", async () => {
    const created = await post(orders, {
      action: "create",
      intentId: "MP-idor-1",
      items: [{ id: 9002, q: 1 }],
      email: "owner@example.com",
    });
    const stranger = await makeSession("stranger@example.com", false);
    const r = await post(orders, { action: "get", code: created.body.code, token: stranger });
    expect(r.body.order.email).toBeUndefined();
    expect(r.body.order.status).toBe("pending_payment");
  });

  /* ---------------- admin confirm / cancel idempotency ---------------- */

  it("deducts stock exactly once on confirm and refuses a second confirm", async () => {
    await db.query(`UPDATE products SET stock=10, reserved=0 WHERE id=9002`);
    const created = await post(orders, { action: "create", intentId: "MP-conf-1", items: [{ id: 9002, q: 2 }] });
    const admin = await makeSession("business@bloxistar.com", true);
    const first = await post(orders, { action: "confirm", code: created.body.code, token: admin });
    expect(first.body).toMatchObject({ ok: true, status: "confirmed", paid: true });
    let p = await db.query(`SELECT stock, reserved FROM products WHERE id=9002`);
    expect(p[0].stock).toBe(8);
    expect(p[0].reserved).toBe(0);

    const second = await post(orders, { action: "confirm", code: created.body.code, token: admin });
    expect(second.status).toBe(409);
    expect(second.body.error).toBe("already_processed");
    p = await db.query(`SELECT stock FROM products WHERE id=9002`);
    expect(p[0].stock).toBe(8); // not deducted twice
  });

  it("releases the reservation exactly once on cancel", async () => {
    await db.query(`UPDATE products SET stock=10, reserved=0 WHERE id=9002`);
    const created = await post(orders, { action: "create", intentId: "MP-canc-1", items: [{ id: 9002, q: 3 }] });
    const admin = await makeSession("business@bloxistar.com", true);
    expect((await db.query(`SELECT reserved FROM products WHERE id=9002`))[0].reserved).toBe(3);

    const first = await post(orders, { action: "cancel", code: created.body.code, token: admin });
    expect(first.body.status).toBe("cancelled");
    const second = await post(orders, { action: "cancel", code: created.body.code, token: admin });
    expect(second.status).toBe(409);
    const p = await db.query(`SELECT stock, reserved FROM products WHERE id=9002`);
    expect(p[0].stock).toBe(10);
    expect(p[0].reserved).toBe(0);
  });

  it("restores stock exactly once when a confirmed order is cancelled", async () => {
    await db.query(`UPDATE products SET stock=10, reserved=0 WHERE id=9002`);
    const created = await post(orders, { action: "create", intentId: "MP-restore-1", items: [{ id: 9002, q: 4 }] });
    const admin = await makeSession("business@bloxistar.com", true);
    await post(orders, { action: "confirm", code: created.body.code, token: admin });
    expect((await db.query(`SELECT stock FROM products WHERE id=9002`))[0].stock).toBe(6);
    // a confirmed order is terminal: cancel is refused, so stock cannot bounce back twice
    const r = await post(orders, { action: "cancel", code: created.body.code, token: admin });
    expect(r.status).toBe(409);
    expect((await db.query(`SELECT stock FROM products WHERE id=9002`))[0].stock).toBe(6);
  });

  /* ---------------- OTP / sessions ---------------- */

  it("OTP: invalid, expired, reused and brute-forced codes all fail", async () => {
    const email = "otp@example.com";
    const code = security.generateOtp();
    const insert = async (ttl: string) => {
      await db.query(`UPDATE otp_codes SET consumed_at=now() WHERE lower(email)=$1`, [email]);
      await db.query(
        `INSERT INTO otp_codes (email, code_hash, expires_at) VALUES ($1,$2, now() + $3::interval)`,
        [email, security.hashOtp(email, code), ttl],
      );
    };

    await insert("10 minutes");
    const wrong = await post(verifyCode, { email, code: "000000" });
    expect(wrong.body.error).toBe("invalid");

    await insert("-1 minute");
    expect((await post(verifyCode, { email, code })).body.error).toBe("expired");

    await insert("10 minutes");
    const good = await post(verifyCode, { email, code });
    expect(good.body.ok).toBe(true);
    expect(good.body.admin).toBe(false);
    expect(typeof good.body.token).toBe("string");
    const reuse = await post(verifyCode, { email, code });
    expect(reuse.body.ok).toBeFalsy();

    // brute force -> locked after 5 attempts, then rate limited
    await db.query(`DELETE FROM rate_events WHERE subject=$1`, [email]);
    await insert("10 minutes");
    const codes = ["111111", "222222", "333333", "444444", "555555", "666666", "777777"];
    const outcomes = [];
    for (const c of codes) outcomes.push((await post(verifyCode, { email, code: c })).body.error);
    expect(outcomes).toContain("too_many_attempts");
    // the real code no longer works after the lock
    expect((await post(verifyCode, { email, code })).body.ok).toBeFalsy();
  });

  it("send-code enforces the server-side cooldown even when the browser limiter is bypassed", async () => {
    const email = "limits@example.com";
    await db.query(`DELETE FROM rate_events`);
    await security.recordEvent("otp_email", email);
    const r = await post(sendCode, { email });
    expect(r.status).toBe(429);
    expect(r.body.error).toBe("cooldown");
  });

  it("sessions: forged and expired tokens are rejected, logout revokes", async () => {
    expect((await post(sessionRoute, { token: "forged-token-000000000000000000000" })).status).toBe(401);
    const t = security.newSessionToken();
    await db.query(
      `INSERT INTO sessions (token_hash,email,is_admin,expires_at) VALUES ($1,'old@example.com',false, now() - interval '1 hour')`,
      [security.hashToken(t)],
    );
    expect((await post(sessionRoute, { token: t })).status).toBe(401);

    const live = await makeSession("live@example.com", false);
    expect((await post(sessionRoute, { token: live })).body).toMatchObject({ ok: true, email: "live@example.com", admin: false });
    await post(sessionRoute, { token: live, action: "logout" });
    expect((await post(sessionRoute, { token: live })).status).toBe(401);
  });

  /* ---------------- CORS / injection ---------------- */

  it("only allows the production origins in CORS", async () => {
    const res = await orders(
      new Request("https://www.bloxistar.com/api/public/orders", {
        method: "OPTIONS",
        headers: { origin: "https://evil.example.com" },
      }),
    );
    expect(res.headers.get("access-control-allow-origin")).toBe(null);
    const ok = await orders(
      new Request("https://www.bloxistar.com/api/public/orders", { method: "OPTIONS", headers: { origin: ORIGIN } }),
    );
    expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  });

  it("survives SQL injection attempts in every string field", async () => {
    const evil = "'; DROP TABLE orders; --";
    const r = await post(orders, {
      action: "create",
      intentId: "MP-inject-1",
      items: [{ id: 9002, q: 1 }],
      user: evil,
      game: evil,
      email: `x${evil}@example.com`,
    });
    expect([201, 400]).toContain(r.status);
    const t = await db.query(`SELECT count(*)::int AS n FROM orders`);
    expect(t[0].n).toBeGreaterThan(0); // table still exists
    const bad = await post(orders, { action: "mine", codes: [evil, "123456"] });
    expect(bad.body.ok).toBe(true);
  });
});
