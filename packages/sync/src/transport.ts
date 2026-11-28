import { MAX_WAIT_MS } from "@leve/contract";

/** Sends one JSON request and returns the HTTP status and parsed JSON body. */
export interface TransportResponse {
  status: number;
  body: unknown;
  writtenRevisions?: string;
  /** The `Retry-After` header, as sent: seconds, or an HTTP date. */
  retryAfter?: string;
}
/** `signal` gives a request up: it then rejects with a TransportError. */
export type Transport = (
  path: string,
  body: unknown,
  options?: { signal?: AbortSignal },
) => Promise<TransportResponse>;
/**
 * Headers sent with every request: fixed, or worked out for each request, for a sign-in token that
 * only lives a minute.
 */
export type RequestHeaders =
  | Record<string, string>
  | (() => Record<string, string> | Promise<Record<string, string>>);
export const WRITTEN_REVISIONS_HEADER = "leve-written-revisions";
/**
 * Sent as `ask` by a client that can ask the account's owner for consent. A server that keeps data
 * only with consent answers `consent_required` to such a client, and `update_required` to others.
 */
export const CONSENT_HEADER = "leve-consent";

/** The longest wait a server's Retry-After can ask for; a longer one is cut to this. */
export const MAX_RETRY_AFTER_MS = 60 * 60_000;

/**
 * How long a `Retry-After` header asks to wait, in milliseconds (at least a second, at most
 * MAX_RETRY_AFTER_MS), or undefined when it is missing or unreadable.
 */
export function retryAfterMs(value: string | undefined, now = Date.now()): number | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  let ms: number;
  if (/^\d+$/.test(text)) ms = Number(text) * 1000;
  else if (/[A-Za-z]/.test(text)) {
    const at = Date.parse(text);
    if (Number.isNaN(at)) return undefined;
    ms = at - now;
  } else return undefined;
  return Math.min(Math.max(ms, 1000), MAX_RETRY_AFTER_MS);
}

export class TransportError extends Error {
  override name = "TransportError";
}

/** Longer than the longest wait a pull may ask for, so only a stuck connection times out. */
export const DEFAULT_TIMEOUT_MS = MAX_WAIT_MS + 20_000;
/** Extra time per byte sent, so a large upload on a slow link (8 KB/s) isn't cut off. */
const MS_PER_BYTE = 1 / 8;

/**
 * A transport over fetch, for the app and for HTTP tests. Paths are joined onto `baseUrl`, so a
 * server behind a path prefix (`https://host/leve`) works.
 */
export function httpTransport(
  baseUrl: string,
  headers: RequestHeaders = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchFn: (url: URL, init: RequestInit) => Promise<Response> = fetch,
): Transport {
  const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return async (path, body, options = {}) => {
    let sent: Record<string, string>;
    try {
      sent = typeof headers === "function" ? await headers() : headers;
    } catch (error) {
      // Getting a token usually fails for want of a connection; nothing was sent.
      throw new TransportError(`couldn't prepare the request: ${(error as Error).message}`);
    }
    const text = JSON.stringify(body);
    // A plain controller and timer: AbortSignal.timeout isn't available on every platform.
    const controller = new AbortController();
    const giveUp = () => controller.abort();
    if (options.signal?.aborted) throw new TransportError("request given up");
    options.signal?.addEventListener("abort", giveUp);
    const timer = setTimeout(
      () => controller.abort(),
      timeoutMs + Math.ceil(text.length * MS_PER_BYTE),
    );
    let response: Response;
    let parsed: unknown;
    try {
      try {
        response = await fetchFn(new URL(path.replace(/^\/+/, ""), base), {
          method: "POST",
          // Never resent elsewhere: a redirect would carry the sign-in and the person's workouts
          // to a server nobody chose.
          redirect: "error",
          headers: { "content-type": "application/json", ...sent },
          body: text,
          signal: controller.signal,
        });
      } catch (error) {
        throw new TransportError(
          options.signal?.aborted
            ? "request given up"
            : controller.signal.aborted
              ? "request timed out"
              : (error as Error).message,
        );
      }
      try {
        parsed = await response.json();
      } catch {
        throw new TransportError(
          controller.signal.aborted
            ? "request timed out"
            : `unreadable response (${response.status})`,
        );
      }
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", giveUp);
    }
    const writtenRevisions = response.headers.get(WRITTEN_REVISIONS_HEADER);
    const retryAfter = response.headers.get("retry-after");
    return {
      status: response.status,
      body: parsed,
      ...(writtenRevisions ? { writtenRevisions } : {}),
      ...(retryAfter ? { retryAfter } : {}),
    };
  };
}
