/**
 * Every refusal Gatekeeper gives, in one place. Never a bare 403: each one
 * says what happened and, where signing in fixes it, where to sign in.
 *
 * The body is JSON for the app and other API clients, and a short HTML page
 * (a link a person can click) when the caller's Accept prefers text/html, as
 * a browser following a stale download link does.
 */

export type DenyCode =
  | "sign_in_required"
  | "link_expired"
  | "link_invalid"
  | "staff_only"
  | "rate_limited"
  | "auth_unavailable"
  | "unavailable"
  | "not_configured";

const MESSAGES: Record<DenyCode, string> = {
  sign_in_required: "This file needs a signed-in CommandSlate account. Stable builds are at commandslate.ai/download, no account needed.",
  link_expired: "This download link has expired. Get a fresh one at commandslate.ai/download.",
  link_invalid: "This download link is not valid. Get a fresh one at commandslate.ai/download.",
  staff_only: "Early builds are for CommandSlate staff accounts. Stable builds are at commandslate.ai/download.",
  rate_limited: "This account has reached today's download limit. Try again after midnight UTC.",
  auth_unavailable: "We could not check your sign-in just now. Try again in a minute.",
  unavailable: "Downloads are briefly unavailable. Try again in a minute.",
  not_configured: "Downloads are not available on this server right now.",
};

export function deny(
  request: Request,
  status: 401 | 403 | 429 | 503,
  code: DenyCode,
  signInUrl: string,
  extraHeaders: Record<string, string> = {},
): Response {
  const message = MESSAGES[code];
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  if (status === 401) headers.set("WWW-Authenticate", 'Bearer realm="commandslate"');

  if (prefersHtml(request.headers.get("accept"))) {
    headers.set("Content-Type", "text/html; charset=utf-8");
    const body =
      `<!doctype html><meta charset="utf-8"><title>CommandSlate download</title>` +
      `<p>${escapeHtml(message)}</p><p><a href="${escapeHtml(signInUrl)}">${escapeHtml(signInUrl)}</a></p>\n`;
    return new Response(request.method === "HEAD" ? null : body, { status, headers });
  }
  headers.set("Content-Type", "application/json; charset=utf-8");
  const body = JSON.stringify({ error: { code, message, signInUrl } });
  return new Response(request.method === "HEAD" ? null : body, { status, headers });
}

function prefersHtml(accept: string | null): boolean {
  if (!accept) return false;
  const html = accept.indexOf("text/html");
  if (html === -1) return false;
  const json = accept.indexOf("application/json");
  return json === -1 || html < json;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
