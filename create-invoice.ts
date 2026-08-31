import { json, preflight } from "../../../lib/http.ts";

export const config = { runtime: "nodejs" };

/**
 * NOWPayments has been REMOVED from the BloxStar customer payment flow (MoonPay only).
 * Kept only so old cached clients get a clean, fail-closed refusal instead of a 404
 * that could be mistaken for a network glitch. No invoice is ever created.
 */
export default async function handler(req: Request): Promise<Response> {
  const pre = preflight(req);
  if (pre) return pre;
  return json(
    { ok: false, error: "provider_disabled", provider: "nowpayments", use: "moonpay" },
    410,
    req.headers.get("origin"),
  );
}
