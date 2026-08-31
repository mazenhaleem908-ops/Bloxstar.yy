/**
 * SERVER-SIDE PRICING — the single source of truth.
 * Nothing the browser sends about price / subtotal / total / fee is ever used.
 */
export const CARD_FEE = { pct: 0.045, min: 3.99 } as const;

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** MoonPay card fee: 4.5% with a $3.99 minimum. */
export function cardFee(subtotal: number): number {
  const s = Number(subtotal) || 0;
  if (s <= 0) return 0;
  return round2(Math.max(s * CARD_FEE.pct, CARD_FEE.min));
}

export type CatalogRow = { id: number; name: string; price: number; stock: number; reserved: number };
export type LineInput = { id: number; q: number };

export const MAX_LINES = 50;
export const MAX_QTY_PER_LINE = 10;

/** Strict validation of client line items (ids + quantities only). */
export function parseLines(raw: unknown): LineInput[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_LINES) throw new Error("invalid_items");
  const byId = new Map<number, number>();
  for (const r of raw) {
    if (!r || typeof r !== "object") throw new Error("invalid_items");
    const id = Number((r as any).id);
    const q = Number((r as any).q ?? (r as any).qty ?? 1);
    if (!Number.isInteger(id) || id <= 0) throw new Error("invalid_product");
    if (!Number.isInteger(q) || q <= 0 || q > MAX_QTY_PER_LINE) throw new Error("invalid_quantity");
    byId.set(id, (byId.get(id) ?? 0) + q);
  }
  for (const [, q] of byId) if (q > MAX_QTY_PER_LINE) throw new Error("invalid_quantity");
  return [...byId.entries()].map(([id, q]) => ({ id, q })).sort((a, b) => a.id - b.id);
}

export type Priced = {
  lines: { id: number; name: string; qty: number; unit: number; line_total: number }[];
  subtotal: number;
  fee: number;
  total: number;
};

/** Prices an order from database rows only. Throws on unknown / out-of-stock items. */
export function priceOrder(lines: LineInput[], catalog: CatalogRow[]): Priced {
  const map = new Map(catalog.map((c) => [c.id, c]));
  const out: Priced["lines"] = [];
  let subtotal = 0;
  for (const l of lines) {
    const p = map.get(l.id);
    if (!p) throw new Error("invalid_product");
    const available = Math.max(0, Number(p.stock) - Number(p.reserved));
    if (available < l.q) throw new Error("out_of_stock");
    const unit = round2(Number(p.price));
    const lineTotal = round2(unit * l.q);
    subtotal = round2(subtotal + lineTotal);
    out.push({ id: p.id, name: p.name, qty: l.q, unit, line_total: lineTotal });
  }
  const fee = cardFee(subtotal);
  return { lines: out, subtotal, fee, total: round2(subtotal + fee) };
}
