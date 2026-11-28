// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { CLERK_API } from "./account-deletion.ts";

/*
 * Consent to keep an account's workouts on this server. Workouts, notes and body measurements can
 * say something about a person's health, so they are health data under Article 9 GDPR: the server
 * stores and serves them only for an account whose owner explicitly agreed. The server is the
 * authority: it records the agreement with its own clock (Article 7 (1)), keeps the record in the
 * account's marker object (outside the account's database, so a restore doesn't undo it), and
 * refuses sync for an account without a current one. A copy goes to the Clerk user's public
 * metadata, which only the server can write and every phone signed in to the account can read, so
 * other phones don't ask again.
 */

/** Where the phone records the agreement. Signed in like `/sync/*`. */
export const CONSENT_PATH = "/account/consent";

/**
 * The wording the server asks for. A change to what is stored or who stores it that the person
 * couldn't have expected raises this (and the app's), and everyone is asked again.
 */
export const CONSENT_VERSION = 1;

/** Where the copy is kept in the Clerk user's metadata. */
export const CONSENT_KEY = "healthDataConsent";

/** What the server keeps of an agreement. */
export interface ConsentRecord {
  /** The wording agreed to. */
  version: number;
  /** When the server recorded it, by the server's clock. */
  recordedAt: string;
  /** The app and build that asked, as the phone names itself; null when unknown. */
  app: string | null;
  /** The Clerk session the agreement came from; Clerk keeps when and where it signed in. */
  session: string | null;
  /**
   * Only for an agreement an earlier app kept in the user's own metadata before the server
   * recorded consent: the time that app reported, by the phone's clock.
   */
  reportedGivenAt?: string;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const APP = /^[\x20-\x7e]{1,200}$/;

const SESSION = /^[\x21-\x7e]{1,200}$/;

/**
 * `value` as a record of an agreement to the current wording, or null when it isn't one. Only the
 * wording this server asks for counts: an older one is asked again, and a version the server
 * doesn't know was never shown. Fields Clerk's copy left out read as null.
 */
export function currentConsent(value: unknown): ConsentRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const { version, recordedAt, app, session, reportedGivenAt } = value as Record<string, unknown>;
  if (version !== CONSENT_VERSION || typeof recordedAt !== "string" || !ISO.test(recordedAt)) {
    return null;
  }
  return {
    version,
    recordedAt,
    app: typeof app === "string" && APP.test(app) ? app : null,
    session: typeof session === "string" && SESSION.test(session) ? session : null,
    ...(typeof reportedGivenAt === "string" && ISO.test(reportedGivenAt)
      ? { reportedGivenAt }
      : {}),
  };
}

/** What the phone sends to agree: the wording it showed and which build it is. */
export function readConsentRequest(
  body: unknown,
): { version: number; app: string | null } | { refused: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { refused: "body" };
  const { version, app } = body as { version?: unknown; app?: unknown };
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) {
    return { refused: "version" };
  }
  if (app !== undefined && (typeof app !== "string" || !APP.test(app))) return { refused: "app" };
  return { version, app: app ?? null };
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** What the Clerk user holds about consent. */
export interface ClerkConsent {
  /** A copy this server (or the other Worker of the same instance) recorded. */
  recorded: ConsentRecord | null;
  /**
   * An agreement an earlier app kept in the user's own metadata (version and the phone's time),
   * before the server recorded consent.
   */
  reported: { version: number; givenAt: string } | null;
}

/**
 * Reads what the Clerk user holds about consent. Null when Clerk doesn't know the user. Throws when
 * Clerk can't be reached or refuses, so the request is answered `unavailable` and retried.
 */
export async function readClerkConsent(
  secretKey: string,
  account: string,
  fetchFn: Fetch = (input, init) => fetch(input, init),
): Promise<ClerkConsent | null> {
  const response = await fetchFn(`${CLERK_API}/users/${encodeURIComponent(account)}`, {
    headers: { authorization: `Bearer ${secretKey}` },
  });
  if (response.status === 404) return null;
  if (response.status === 401 || response.status === 403) {
    // The Worker's key is the operator's to fix. Meanwhile the app asks, and the answer counts.
    console.error(`Clerk refused CLERK_SECRET_KEY (HTTP ${response.status})`);
    return null;
  }
  if (!response.ok) throw new Error(`Clerk refused to read the user (HTTP ${response.status})`);
  const user = (await response.json()) as {
    public_metadata?: Record<string, unknown> | null;
    unsafe_metadata?: Record<string, unknown> | null;
  };
  const recorded = user.public_metadata?.[CONSENT_KEY];
  const reported = user.unsafe_metadata?.[CONSENT_KEY] as
    | { version?: unknown; givenAt?: unknown }
    | null
    | undefined;
  return {
    recorded: currentConsent(recorded),
    reported:
      reported?.version === CONSENT_VERSION &&
      typeof reported.givenAt === "string" &&
      ISO.test(reported.givenAt)
        ? { version: reported.version, givenAt: reported.givenAt }
        : null,
  };
}

/**
 * Keeps a copy of the record in the Clerk user's public metadata. Clerk merges it deeply into what
 * is there and drops keys set to null, so every field is sent, null included: nothing of an earlier
 * copy is left in it. Throws when Clerk can't be reached or refuses.
 */
export async function copyConsentToClerk(
  secretKey: string,
  account: string,
  record: ConsentRecord,
  fetchFn: Fetch = (input, init) => fetch(input, init),
): Promise<void> {
  const response = await fetchFn(`${CLERK_API}/users/${encodeURIComponent(account)}/metadata`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      public_metadata: {
        [CONSENT_KEY]: {
          version: record.version,
          recordedAt: record.recordedAt,
          app: record.app,
          session: record.session,
          reportedGivenAt: record.reportedGivenAt ?? null,
        },
      },
    }),
  });
  if (!response.ok) throw new Error(`Clerk refused to keep the consent (HTTP ${response.status})`);
}
