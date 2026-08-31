import { beforeAll, describe, expect, it } from "vitest";
import { constantTimeEq, generateOtp, hashOtp, hashToken, newSessionToken } from "../lib/security.ts";

beforeAll(() => {
  process.env["SESSION_SECRET"] = "test-secret-value-for-unit-tests-0123456789";
});

describe("OTP generation", () => {
  it("is always 6 digits", () => {
    for (let i = 0; i < 500; i++) expect(generateOtp()).toMatch(/^\d{6}$/);
  });
  it("has spread (not a constant / weak source)", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 400; i++) seen.add(generateOtp());
    expect(seen.size).toBeGreaterThan(300);
  });
});

describe("OTP hashing", () => {
  it("never stores the code in clear and is email-bound", () => {
    const h = hashOtp("a@b.com", "123456");
    expect(h).not.toContain("123456");
    expect(h).toHaveLength(64);
    expect(hashOtp("c@d.com", "123456")).not.toBe(h);
  });
  it("compares in constant time and rejects mismatches", () => {
    const h = hashOtp("a@b.com", "123456");
    expect(constantTimeEq(h, hashOtp("a@b.com", "123456"))).toBe(true);
    expect(constantTimeEq(h, hashOtp("a@b.com", "123457"))).toBe(false);
    expect(constantTimeEq(h, "short")).toBe(false);
  });
});

describe("session tokens", () => {
  it("are long, random and only stored hashed", () => {
    const t = newSessionToken();
    expect(t.length).toBeGreaterThanOrEqual(40);
    const set = new Set(Array.from({ length: 200 }, () => newSessionToken()));
    expect(set.size).toBe(200);
    const h = hashToken(t);
    expect(h).toHaveLength(64);
    expect(h).not.toContain(t);
  });
  it("cannot be forged without SESSION_SECRET", () => {
    const t = newSessionToken();
    const real = hashToken(t);
    process.env["SESSION_SECRET"] = "a-different-secret-value-9876543210xyz";
    expect(hashToken(t)).not.toBe(real);
    process.env["SESSION_SECRET"] = "test-secret-value-for-unit-tests-0123456789";
  });
});
