/**
 * Seeds the 341-product BloxStar catalogue and the admin emails.
 * Idempotent: re-running updates names/prices/images but never lowers stock
 * below what is currently reserved, and never touches orders.
 *
 * Usage: DATABASE_URL=... ADMIN_EMAILS=business@bloxistar.com \
 *        node --experimental-strip-types scripts/seed.ts
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getPool, query } from "../lib/db.ts";

const here = dirname(fileURLToPath(import.meta.url));
type Product = { id: number; g: string; n: string; p: number; t: string | null; c: string | null; a: boolean; i: string };

const products: Product[] = JSON.parse(await readFile(join(here, "..", "data", "products.json"), "utf8"));
const DEFAULT_STOCK = Number(process.env["DEFAULT_STOCK"] ?? 12);

for (const p of products) {
  await query(
    `INSERT INTO products (id, game, name, price, tier, category, available, image, stock)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (id) DO UPDATE SET
       game=EXCLUDED.game, name=EXCLUDED.name, price=EXCLUDED.price, tier=EXCLUDED.tier,
       category=EXCLUDED.category, available=EXCLUDED.available, image=EXCLUDED.image,
       stock=GREATEST(products.stock, products.reserved), updated_at=now()`,
    [p.id, p.g, p.n, p.p, p.t, p.c, p.a !== false, p.i, DEFAULT_STOCK],
  );
}

const admins = (process.env["ADMIN_EMAILS"] ??
    "business@bloxistar.com,mazenhaleem908@gmail.com,kareemahmedhalim@gmail.com,sagedhalim9@gmail.com")
  .split(",")
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);
for (const email of admins)
  await query(`INSERT INTO admin_emails (email) VALUES ($1) ON CONFLICT (email) DO NOTHING`, [email]);

const counts = await query<{ n: string }>(`SELECT count(*)::text AS n FROM products`);
const adminCount = await query<{ a: string }>(`SELECT count(*)::text AS a FROM admin_emails`);
console.log(`seeded ${products.length} catalogue rows -> ${counts[0]?.n} products in database, ${adminCount[0]?.a} admin email(s)`);
await getPool().end();
