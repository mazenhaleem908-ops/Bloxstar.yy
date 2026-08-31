import { json, preflight } from "../../lib/http.ts";

export const config = { runtime: "nodejs" };

/**
 * Transak has been REMOVED from the BloxStar customer payment flow (MoonPay only).
 * The route stays for contract compatibility with older cached page versions and
 * always refuses: it never creates a widget URL and never touches an order.
 */
export default async function handler(req: Request): Promise<Response> {
  const pre = preflight(req);
  if (pre) return pre;
  return json(
    { ok: false, error: "provider_disabled", provider: "transak", use: "moonpay" },
    410,
    req.headers.get("origin"),
  );
}
