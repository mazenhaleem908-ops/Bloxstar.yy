import { json, preflight } from "../lib/http.ts";
import { query } from "../lib/db.ts";

export const config = { runtime: "nodejs" };

export default async function handler(req: Request): Promise<Response> {
  const pre = preflight(req);
  if (pre) return pre;
  const origin = req.headers.get("origin");
  const out: Record<string, unknown> = { ok: true, service: "bloxstar-api", time: new Date().toISOString() };
  try {
    const rows = await query<{ n: string }>(`SELECT count(*)::text AS n FROM products`);
    out["database"] = "up";
    out["products"] = Number(rows[0]?.n ?? 0);
  } catch {
    out["ok"] = false;
    out["database"] = "down";
  }
  out["email"] = process.env["RESEND_API_KEY"] ? "configured" : "missing";
  return json(out, out["ok"] ? 200 : 503, origin);
}
