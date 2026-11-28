/**
 * Consent to keep workouts on the build's own sync server. Workouts, notes and body measurements
 * can say something about a person's health, so they are health data under Article 9 GDPR: they go
 * to the server only once the person explicitly agreed (see the privacy policy). The server is the
 * authority: it records the answer with its own clock and refuses to sync an account without it
 * (answering `consent_required`). It keeps a copy with the account at Clerk, which only the server
 * can write, so every phone signed in to the account knows it. Deleting the account withdraws it.
 */

/** Where the answer is kept in the Clerk user's metadata. */
const KEY = "healthDataConsent";
/**
 * The wording agreed to. A change to what is stored or who stores it that the person couldn't
 * have expected raises this (and the server's), and everyone is asked again.
 */
export const CONSENT_VERSION = 1;

/** The privacy policy the question links to. */
export const PRIVACY_POLICY_URL = "https://leve-dfa.pages.dev/privacy";

/** The parts of Clerk's user that hold the answer. */
export interface ConsentHolder {
  /** The server's copy of its record; only the server writes it. */
  publicMetadata?: Record<string, unknown> | undefined;
  /**
   * Where earlier builds kept the answer themselves. The server takes such an answer on when this
   * phone next syncs, so it still counts here.
   */
  unsafeMetadata?: Record<string, unknown> | undefined;
}

const agreed = (metadata: Record<string, unknown> | undefined) => {
  const answer = metadata?.[KEY];
  if (typeof answer !== "object" || answer === null) return false;
  const { version } = answer as { version?: unknown };
  return typeof version === "number" && version >= CONSENT_VERSION;
};

/**
 * Whether the account's owner agreed to the current wording, as far as Clerk's copy of the account
 * shows. The server has the final say: it answers `consent_required` when it holds no agreement.
 */
export function hasHealthDataConsent(user: ConsentHolder | null | undefined): boolean {
  return agreed(user?.publicMetadata) || agreed(user?.unsafeMetadata);
}

type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ status: number; json(): Promise<unknown> }>;

/** The server asks for newer wording than this build shows: only an update lets the person agree. */
export class ConsentNeedsUpdate extends Error {
  override name = "ConsentNeedsUpdate";
}

/**
 * The server asked to slow down before it reached the account (its rate limit): nothing was
 * recorded, and trying again in a minute works.
 */
export class ConsentSlowDown extends Error {
  override name = "ConsentSlowDown";
}

/** How the server is told which build asked: printable ASCII, at most 200 characters. */
const appName = (app: string) => app.replace(/[^\x20-\x7e]/g, "?").slice(0, 200) || "leve";

/**
 * Has the server record the person's agreement, which it does with its own clock, the wording and
 * the build that asked. An agreement already on record (given on another phone meanwhile) stays as
 * it is. Throws when the server can't be reached or didn't record it.
 */
export async function recordHealthDataConsent({
  server,
  token,
  app,
  fetch: fetchFn = (url, init) => fetch(url, init),
}: {
  server: string;
  token: string;
  app: string;
  fetch?: Fetch;
}): Promise<void> {
  const response = await fetchFn(`${server}/account/consent`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ version: CONSENT_VERSION, app: appName(app) }),
  });
  if (response.status === 200) return;
  if (response.status === 429) throw new ConsentSlowDown("asked to try again in a minute");
  if (response.status === 426) {
    const body = (await response.json().catch(() => null)) as {
      error?: { update?: unknown };
    } | null;
    if (body?.error?.update === "client") throw new ConsentNeedsUpdate("update Leve to agree");
  }
  throw new Error(`the server didn't record it (${response.status})`);
}
