/**
 * What Leve lets reach Sentry. Crash reports carry the app's version, the device and the stack
 * trace, never workouts, notes, names or addresses: Sentry gets no user data from Leve, and these
 * rules are the line that keeps it so. They run on the phone before anything is sent, on every
 * event and breadcrumb, and Sentry scrubs again on its side (infra's Sentry stack).
 *
 * Kept free of the SDK so the rules can be tested on their own.
 */

/** Leve's Sentry projects live in Sentry's EU region (Frankfurt); a key for elsewhere is refused. */
const EU_DSN = /^https:\/\/[0-9a-f]{32}@o\d+\.ingest\.de\.sentry\.io\/\d+$/;

/** The DSN a build carries, or null when it has none or one that isn't Leve's kind. */
export function sentryDsn(raw: string | undefined): string | null {
  const dsn = raw?.trim() ?? "";
  return EU_DSN.test(dsn) ? dsn : null;
}

/** Sentry's environment for a build, from its update channel: TestFlight, App Store or a dev build. */
export function sentryEnvironment(channel: string | null | undefined) {
  if (channel === "preview") return "testflight";
  if (channel === "production") return "production";
  return "development";
}

/**
 * Breadcrumbs kept, by category: where in the app it was (a route pattern, never its workout or
 * exercise) and when it went to the background. Console lines, taps, network requests and the
 * native layer's own breadcrumbs can name a workout, quote a note or carry a sync address with its
 * token, so they never go.
 */
const KEPT_BREADCRUMBS = new Set(["navigation", "app.lifecycle", "app.state"]);

/** Any address in text, such as a sync server's or a pairing link with its one-time code. */
const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>()]+/gi;
/** A bearer token written out, as an error from a server can quote its request. */
const BEARER = /\bbearer\s+[A-Za-z0-9._~+/=-]+/gi;

/**
 * Text with every address cut to its scheme and host, and bearer tokens taken out. A sync
 * server's address stays recognisable; its path, query and fragment, where a code or token can
 * be, don't.
 */
export function scrubText(text: string) {
  return text
    .replace(ADDRESS, (address) => {
      const match = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)/i.exec(address);
      const host = (match?.[2] ?? "").replace(/^[^@]*@/, "");
      return `${match?.[1] ?? ""}${host}${address.length > (match?.[0].length ?? 0) ? "/…" : ""}`;
    })
    .replace(BEARER, "Bearer [Filtered]");
}

export interface Crumb {
  category?: string;
  message?: string;
  data?: { [key: string]: unknown };
}

/** A breadcrumb as it may leave the phone, or null when it must not. */
export function keepBreadcrumb<B extends Crumb>(crumb: B): B | null {
  if (!crumb.category || !KEPT_BREADCRUMBS.has(crumb.category)) return null;
  // Route params (a workout's or exercise's id, a pairing code) live in data: none of it goes.
  const { data: _data, ...rest } = crumb;
  return {
    ...rest,
    ...(typeof crumb.message === "string" ? { message: scrubText(crumb.message) } : {}),
  } as B;
}

export interface ScrubbableEvent {
  message?: string;
  logentry?: { message?: string; params?: unknown[] };
  exception?: { values?: { value?: string }[] };
  breadcrumbs?: Crumb[];
  user?: object;
  request?: object;
  extra?: object;
}

/**
 * An error event as it may leave the phone (`beforeSend`, which Sentry runs for errors only): no
 * user, no request, no extra data, the breadcrumbs this file keeps, and messages without addresses
 * or tokens.
 */
export function scrubEvent<E extends ScrubbableEvent>(event: E): E {
  const { user: _user, request: _request, extra: _extra, ...rest } = event;
  const scrubbed: ScrubbableEvent = { ...rest };
  type Breadcrumbs = NonNullable<E["breadcrumbs"]>;
  if (typeof event.message === "string") scrubbed.message = scrubText(event.message);
  if (event.logentry) {
    scrubbed.logentry = {
      ...(typeof event.logentry.message === "string"
        ? { message: scrubText(event.logentry.message) }
        : {}),
    };
  }
  if (event.exception?.values) {
    scrubbed.exception = {
      ...event.exception,
      values: event.exception.values.map((value) =>
        typeof value.value === "string" ? { ...value, value: scrubText(value.value) } : value,
      ),
    };
  }
  if (event.breadcrumbs) {
    scrubbed.breadcrumbs = (event.breadcrumbs as Breadcrumbs).flatMap(
      (crumb: Breadcrumbs[number]) => keepBreadcrumb(crumb) ?? [],
    );
  }
  return scrubbed as E;
}

type Context = { [key: string]: unknown };

export interface AnonymousEvent {
  type?: string;
  user?: object;
  contexts?: { [key: string]: Context | undefined };
}

/** Of a problem report, only these fields go: the report itself, the build and the device. */
const FEEDBACK_FIELDS = [
  "event_id",
  "type",
  "timestamp",
  "platform",
  "level",
  "sdk",
  "release",
  "dist",
  "environment",
] as const;

const pick = (from: Context | undefined, keys: string[]) =>
  Object.fromEntries(keys.flatMap((key) => (from?.[key] !== undefined ? [[key, from[key]]] : [])));

/**
 * The last word on every event, problem reports included, which skip `beforeSend`. It runs after
 * the SDK's integrations, one of which copies the native layer's user (its installation ID), tags,
 * extra data and breadcrumbs into each event. Reports are anonymous: nothing that stays the same for
 * a phone leaves it, so the user goes from every event, and with it the device and app hashes the
 * native layer adds. A problem report keeps only what the person wrote, the build and the phone's
 * model and system.
 */
export function anonymizeEvent<E extends AnonymousEvent>(event: E): E {
  if (event.type === "feedback") {
    const fields = event as E & Context;
    const contexts = event.contexts ?? {};
    return {
      ...pick(fields, [...FEEDBACK_FIELDS]),
      contexts: {
        ...(contexts.feedback ? { feedback: contexts.feedback } : {}),
        device: pick(contexts.device, ["family", "model"]),
        os: pick(contexts.os, ["name", "version"]),
      },
    } as unknown as E;
  }
  const { user: _user, ...rest } = event;
  const contexts = { ...event.contexts };
  if (contexts.app) {
    const { device_app_hash: _hash, ...app } = contexts.app;
    contexts.app = app;
  }
  if (contexts.device) {
    const { id: _id, ...device } = contexts.device;
    contexts.device = device;
  }
  return { ...rest, ...(event.contexts ? { contexts } : {}) } as E;
}
