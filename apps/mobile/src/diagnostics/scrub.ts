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
 * exercise) and the app's lifecycle, if the SDK records it. Console lines, taps, network requests
 * and the native layer's own breadcrumbs can name a workout, quote a note or carry a sync address
 * with its token, so they never go.
 */
const KEPT_BREADCRUMBS = new Set(["navigation", "app.lifecycle", "app.state"]);

/**
 * The servers Leve runs itself (eas.json), whose names may stay in a report. Any other server is
 * someone's own sync server, which can name them or their home network, so its name never goes.
 */
export const LEVE_HOSTS: ReadonlySet<string> = new Set([
  "sync.leve.timweb.app",
  "hevy.leve.timweb.app",
  "leve-sync.weber-tim.workers.dev",
  "leve-hevy-import.weber-tim.workers.dev",
]);
/** What a server's name becomes when it isn't one of Leve's own. */
export const HIDDEN_HOST = "[host]";

/** Any address with a scheme, such as a sync server's or a pairing link with its one-time code. */
const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>()]+/gi;
/** Top-level domains a server's name may end in when it's written without a scheme. */
const TLDS =
  "com|net|org|de|eu|app|dev|io|me|info|biz|cloud|online|site|xyz|tech|ai|co|uk|ch|at|nl|fr|it|" +
  "es|se|no|dk|fi|pl|cz|be|us|ca|au|nz|jp|local|lan|home|internal|arpa|test|box";
/** File types a name with a line number after it is, rather than a server with a port. */
const CODE_FILES = "js|jsx|ts|tsx|mjs|cjs|json|map|bundle|jsbundle|hbc|swift|kt|java|mm|m|h|c|cpp";
/** A label of a server's name. */
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
/**
 * A server's name or IPv4 address without a scheme, with its port and path, such as
 * `homebox.ts.net:8787/x`: a name ending in a common top-level domain, or in any one when a port
 * follows (`nas.fritz.box:8787`). Not one inside a path or a longer word, such as `Leve.app` in
 * `/Bundle/Leve.app/main.jsbundle`, nor a file with its line number (`index.js:12`).
 */
const BARE_HOST = new RegExp(
  `(?<![\\w./-])((?:${LABEL}\\.)+(?:${TLDS})` +
    `|(?:${LABEL}\\.)+(?!(?:${CODE_FILES}):)[a-z]{2,63}(?=:\\d{1,5}(?![\\w.-]))` +
    `|\\d{1,3}(?:\\.\\d{1,3}){3})(?::\\d{1,5})?(\\/[^\\s"'<>()]*)?(?![\\w-])`,
  "gi",
);
/** An IPv6 address in brackets, as in an address, with its port. */
const IPV6 = /\[[0-9a-f]*:[0-9a-f:.]*\](?::\d{1,5})?/gi;
/** An email address, all of it. */
const EMAIL = /[a-z0-9._%+-]+@(?:[a-z0-9-]+\.)+[a-z]{2,63}\b/gi;
/**
 * The folder iOS gives each installation of the app, by a random ID that stays the same until the
 * app is reinstalled: `/var/containers/Bundle/Application/<ID>/Leve.app`.
 */
const CONTAINER = /\/(Bundle\/Application|Data\/Application|Shared\/AppGroup)\/[0-9a-f-]{36}/gi;
/** A secret written as a setting: `code=123456`, `token=…`. */
const SECRET_SETTING = /\b(token|code|key|secret|password)=[^\s&"'<>()]+/gi;
/** A bearer token written out, as an error from a server can quote its request. */
const BEARER = /\bbearer\s+[A-Za-z0-9._~+/=-]+/gi;

/** Schemes that reach a server. In others, such as Leve's own links, the host names a screen. */
const SERVER_SCHEMES = /^(https?|wss?|ftp):\/\/$/i;

/** A server's name as it may go: Leve's own, or the placeholder. */
function shownHost(host: string, scheme = "") {
  const name = host
    .replace(/^[^@]*@/, "")
    .replace(/:\d*$/, "")
    .toLowerCase();
  if (name === "" || LEVE_HOSTS.has(name)) return name;
  // `leve://connect` names a screen of the app, not a server.
  if (scheme && !SERVER_SCHEMES.test(scheme) && /^[a-z][a-z0-9-]*$/.test(name)) return name;
  return HIDDEN_HOST;
}

/**
 * Text with every address cut to its scheme and server, and secrets taken out. Leve's own servers
 * stay recognisable; any other server's name becomes a placeholder, with or without a scheme. A
 * path, query or fragment, where a code or token can be, never goes, and neither do email
 * addresses, bearer tokens, `code=` and the like, or the ID of the app's folders on the phone.
 */
export function scrubText(text: string) {
  return (
    text
      // As JSON quotes an address: `https:\/\/host\/path`.
      .replaceAll("\\/", "/")
      .replace(ADDRESS, (address) => {
        const match = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)/i.exec(address);
        const rest = address.length > (match?.[0].length ?? 0) ? "/…" : "";
        const scheme = match?.[1] ?? "";
        return `${scheme}${shownHost(match?.[2] ?? "", scheme)}${rest}`;
      })
      .replace(CONTAINER, "/$1/[id]")
      .replace(EMAIL, "[email]")
      .replace(IPV6, HIDDEN_HOST)
      .replace(BARE_HOST, (_address, host: string, path: string | undefined) => {
        return `${shownHost(host)}${path && path !== "/" ? "/…" : ""}`;
      })
      .replace(SECRET_SETTING, "$1=[Filtered]")
      .replace(BEARER, "Bearer [Filtered]")
  );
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
  exception?: { values?: { type?: string; value?: string }[] };
  breadcrumbs?: Crumb[];
  user?: object;
  request?: object;
  extra?: object;
}

/**
 * Leve's own errors, by name. Their messages are written for the person using the app and can quote
 * what they typed, such as an exercise's or routine's name or a Hevy file's row, so a report keeps
 * only which one it was.
 */
export const OWN_ERRORS: ReadonlySet<string> = new Set([
  "WorkoutActionError",
  "HevyImportError",
  "HevyRoutineImportError",
  "SettingsError",
  "ValidationError",
]);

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
      values: event.exception.values.map((value) => {
        if (typeof value.value !== "string") return value;
        if (value.type && OWN_ERRORS.has(value.type)) return { ...value, value: value.type };
        return { ...value, value: scrubText(value.value) };
      }),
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

/** Every string in a context, scrubbed like a message: some quote paths or addresses. */
function scrubContext(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return scrubText(value);
  if (depth > 4 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => scrubContext(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, scrubContext(item, depth + 1)]),
  );
}

/**
 * The last word on every event from the app's JavaScript, problem reports included, which skip
 * `beforeSend`. It runs after the SDK's integrations, one of which copies the native layer's user
 * (its installation ID), tags, extra data and breadcrumbs into each event. The user goes from every
 * event, and with it the device and app hashes the native layer adds and the time zone and
 * language, and every string left in the contexts is scrubbed like a message (an update's
 * emergency launch reason can quote the app's folder). A problem report keeps only what the person
 * wrote, the build and the phone's model and system.
 *
 * Some details still leave the phone: an error's device context holds the boot time, and native
 * crashes, which skip this, hold the boot time, time zone and language too. Sentry drops those when
 * a report arrives, before storing it (infra's Sentry stack).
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
  // The time zone and language narrow a person down; Sentry drops them on its side too.
  delete contexts.culture;
  const scrubbed = scrubContext(contexts) as typeof contexts;
  return { ...rest, ...(event.contexts ? { contexts: scrubbed } : {}) } as E;
}
