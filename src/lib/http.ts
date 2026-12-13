import type { Context } from "hono";
import type { ZodType } from "zod";

/**
 * Every error this API returns has the same JSON body:
 *
 *   { "error": { "code": "validation_failed", "message": "...", "details": [...] } }
 *
 * `code` is the stable, machine-readable half — clients branch on it. `message`
 * is for a human reading a log and may be reworded at any time.
 */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

/** Thrown anywhere in a handler; turned into an ApiErrorBody by `app.onError`. */
export class ApiError extends Error {
  constructor(
    readonly status: 400 | 401 | 402 | 403 | 404 | 409 | 410 | 413 | 415 | 429 | 500 | 502 | 503,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }

  toBody(): ApiErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details === undefined ? {} : { details: this.details }),
      },
    };
  }
}

/**
 * Read and JSON-parse a request body, refusing anything over `maxBytes`.
 *
 * The Content-Length header is checked FIRST so an oversized upload is rejected
 * before it is buffered, but it is only a hint — a chunked request has none, and
 * a lying one is possible — so the decoded text is re-checked against the same
 * cap afterwards. Both paths return 413.
 */
export async function readJsonBody(
  c: Context,
  maxBytes: number,
): Promise<unknown> {
  const contentType = c.req.header("content-type") ?? "";
  if (contentType && !contentType.toLowerCase().includes("application/json")) {
    throw new ApiError(
      415,
      "unsupported_media_type",
      "Content-Type must be application/json.",
    );
  }

  const declared = Number(c.req.header("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ApiError(
      413,
      "payload_too_large",
      `Request body exceeds the ${maxBytes} byte limit.`,
    );
  }

  const text = await c.req.text();
  // byteLength, not .length: a body of multi-byte characters is bigger than it
  // looks, and the cap is about bytes stored, not characters typed.
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new ApiError(
      413,
      "payload_too_large",
      `Request body exceeds the ${maxBytes} byte limit.`,
    );
  }
  if (text.trim() === "") {
    throw new ApiError(400, "invalid_json", "Request body is empty.");
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", "Request body is not valid JSON.");
  }
}

/**
 * Run a zod schema over already-parsed input, converting a failure into a 400
 * whose `details` lists each offending path. Schemas in this repo are strict
 * objects, so an unknown key is a validation failure rather than a field that
 * gets silently dropped — that is what keeps un-vetted strings out of the
 * tables.
 */
export function parseOrThrow<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new ApiError(
    400,
    "validation_failed",
    "Request failed validation.",
    result.error.issues.map((i) => ({
      path: i.path.join("."),
      message: i.message,
    })),
  );
}

/**
 * Answer `body` with an ETag, or a bare 304 when the client's If-None-Match
 * already names it, so a client polling a served catalogue only downloads it
 * when it changed. `cacheControl` says who may cache it ("private" for
 * anything behind sign-in).
 */
export async function etagged(c: Context, cacheControl: string, body: Record<string, unknown>): Promise<Response> {
  const text = JSON.stringify(body);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const etag = `"${[...new Uint8Array(digest).slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("")}"`;
  c.header("ETag", etag);
  c.header("Cache-Control", cacheControl);
  const sent = c.req.header("if-none-match");
  if (sent && sent.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) {
    return c.body(null, 304);
  }
  return c.body(text, 200, { "Content-Type": "application/json" });
}
