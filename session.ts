import { json, preflight, readJson, safeError } from "../../../lib/http.ts";
import { query } from "../../../lib/db.ts";
import { hashToken, loadSession } from "../../../lib/security.ts";

export const config = { runtime: "nodejs" };

/**
 * POST /api/public/auth/session
 *   { token }            -> { ok, email, admin, expiresAt }   (validate a session)
 *   { token, action:'logout' } -> { ok }                      (revoke it)
 * Admin status is decided by the server only.
 */
export default async function handler(req: Request): Promise<Response> {
  const pre = preflight(req);
  if (pre) return pre;
  const origin = req.headers.get("origin");
  if (req.method !== "POST" && req.method !== "GET")
    return json({ ok: false, error: "method_not_allowed" }, 405, origin);

  try {
    const body = req.method === "POST" ? await readJson(req) : {};
    const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const token = String(body.token ?? bearer ?? "");
    const action = String(body.action ?? "verify");

    if (action === "logout") {
      if (token) await query(`UPDATE sessions SET revoked_at = now() WHERE token_hash = $1`, [hashToken(token)]);
      return json({ ok: true }, 200, origin);
    }

    const s = await loadSession(token);
    if (!s) return json({ ok: false, error: "unauthorized" }, 401, origin);
    return json({ ok: true, email: s.email, admin: s.is_admin === true, expiresAt: s.expires_at }, 200, origin);
  } catch (err) {
    return safeError(err, origin);
  }
}
