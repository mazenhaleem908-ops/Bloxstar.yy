import { describe, expect, it } from "vitest";
import { cardFee, parseLines, priceOrder, round2 } from "../lib/pricing.ts";

const catalog = [
  { id: 1, name: "Dalmatian", price: 19.41, stock: 3, reserved: 0 },
  { id: 2, name: "Cow", price: 11.91, stock: 10, reserved: 8 },
];

describe("card fee (4.5%, $3.99 minimum)", () => {
  it("uses the minimum for small carts", () => {
    expect(cardFee(10)).toBe(3.99);
    expect(cardFee(88)).toBe(3.99);
  });
  it("uses 4.5% above the crossover", () => {
    expect(cardFee(100)).toBe(4.5);
    expect(cardFee(1000)).toBe(45);
  });
  it("is zero for an empty cart", () => expect(cardFee(0)).toBe(0));
});

describe("line validation", () => {
  it("rejects empty, zero, negative and fractional quantities", () => {
    expect(() => parseLines([])).toThrow("invalid_items");
    expect(() => parseLines([{ id: 1, q: 0 }])).toThrow("invalid_quantity");
    expect(() => parseLines([{ id: 1, q: -5 }])).toThrow("invalid_quantity");
    expect(() => parseLines([{ id: 1, q: 1.5 }])).toThrow("invalid_quantity");
    expect(() => parseLines([{ id: 1, q: 999 }])).toThrow("invalid_quantity");
  });
  it("rejects bad product ids", () => {
    expect(() => parseLines([{ id: 0, q: 1 }])).toThrow("invalid_product");
    expect(() => parseLines([{ id: "1; DROP TABLE orders", q: 1 }])).toThrow("invalid_product");
  });
  it("merges duplicate ids and caps the merged quantity", () => {
    expect(parseLines([{ id: 5, q: 2 }, { id: 5, q: 3 }])).toEqual([{ id: 5, q: 5 }]);
    expect(() => parseLines([{ id: 5, q: 6 }, { id: 5, q: 6 }])).toThrow("invalid_quantity");
  });
  it("ignores client price fields entirely", () => {
    expect(parseLines([{ id: 1, q: 1, p: 0.01, total: 0 } as any])).toEqual([{ id: 1, q: 1 }]);
  });
});

describe("server-side order pricing", () => {
  it("prices from the catalogue, never from the client", () => {
    const p = priceOrder([{ id: 1, q: 2 }], catalog);
    expect(p.subtotal).toBe(38.82);
    expect(p.fee).toBe(3.99);
    expect(p.total).toBe(42.81);
  });
  it("refuses unknown products", () => {
    expect(() => priceOrder([{ id: 999, q: 1 }], catalog)).toThrow("invalid_product");
  });
  it("respects stock minus reservations", () => {
    expect(() => priceOrder([{ id: 1, q: 4 }], catalog)).toThrow("out_of_stock");
    expect(() => priceOrder([{ id: 2, q: 3 }], catalog)).toThrow("out_of_stock");
    expect(priceOrder([{ id: 2, q: 2 }], catalog).subtotal).toBe(23.82);
  });
  it("rounds money to cents", () => expect(round2(0.1 + 0.2)).toBe(0.3));
});
