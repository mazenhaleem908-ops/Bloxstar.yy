/**
 * Shared HTTP helpers for the Vercel Functions runtime.
 * CORS is a strict allow-list — never `*`.
 */
export const ALLOWED_ORIGINS = (
  process.env["ALLOWED_ORIGINS"] ?? "https://www.bloxistar.com,https://bloxistar.com"
)
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

export function corsHeaders(origin: string | null): Record<string, string> {
  const h: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    Vary: "Origin",
  };
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "GET,POST,PATCH,OPTIONS";
    h["Access-Control-Allow-Headers"] = "Content-Type, Authorization";
    h["Access-Control-Max-Age"] = "600";
  }
  return h;
}

export function json(body: unknown, status = 200, origin: string | null = null): Response {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders(origin) });
}

export function preflight(req: Request): Response | null {
  if (req.method !== "OPTIONS") return null;
  return new Response(null, { status: 204, headers: corsHeaders(req.headers.get("origin")) });
}

/** Body parser that fails closed on oversized / malformed payloads. */
export async function readJson(req: Request, maxBytes = 256 * 1024): Promise<any> {
  const raw = await req.text();
  if (raw.length > maxBytes) throw new Error("payload_too_large");
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : {};
  } catch {
    throw new Error("bad_json");
  }
}

export function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for") || "";
  const ip = fwd.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "0.0.0.0";
  return ip.slice(0, 64);
}

/** Never leak internal errors / SQL to the client. */
export function safeError(err: unknown, origin: string | null): Response {
  const msg = err instanceof Error ? err.message : "error";
  const known: Record<string, [string, number]> = {
    payload_too_large: ["payload_too_large", 413],
    bad_json: ["bad_request", 400],
  };
  if (known[msg]) return json({ ok: false, error: known[msg]![0] }, known[msg]![1], origin);
  console.error("[bloxstar] unhandled:", msg);
  return json({ ok: false, error: "server_error" }, 500, origin);
}

export function isEmail(v: unknown): v is string {
  return typeof v === "string" && v.length <= 254 && /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(v);
}
