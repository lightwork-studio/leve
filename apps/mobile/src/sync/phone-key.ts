import * as SecureStore from "expo-secure-store";
import { syncServerUrl } from "./sync-config.ts";

/*
 * This phone's own key to the build's sync server. A Clerk session lasts days, so after signing in
 * the phone trades it once for a key (see use-leve-sign-in.ts), which signs its syncs in until it
 * is signed out, here or from another phone, or goes unused for a year. The key can't delete the
 * account or make another key: those need signing in with Apple.
 *
 * Kept like a pairing (own-server-store.ts): readable after the first unlock, so background sync
 * works, and never moved to another phone in a backup.
 */

const KEY = "sync.phoneKey";
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export interface PhoneKey {
  /** The server that gave the key. Another one never sees it. */
  server: string;
  account: string;
  /** This phone's id in the account's list of phones. */
  phone: string;
  key: string;
  /** The account's email address, to show: nobody else knows it once Clerk is signed out. */
  email?: string;
}

interface Stored {
  key: PhoneKey | null;
  /**
   * The Clerk session that no longer signs this phone in: it was traded for a key, or signed out
   * with one. Clerk can still list it, when ending it there failed.
   */
  spentSession: string | null;
}

let cached: Stored | null = null;
const listeners = new Set<() => void>();

function isPhoneKey(value: unknown): value is PhoneKey {
  const v = value as Partial<PhoneKey> | null;
  return (
    !!v &&
    typeof v.server === "string" &&
    typeof v.account === "string" &&
    typeof v.phone === "string" &&
    typeof v.key === "string" &&
    (v.email === undefined || typeof v.email === "string")
  );
}

function read(): Stored | null {
  if (cached) return cached;
  let stored: Stored = { key: null, spentSession: null };
  try {
    const text = SecureStore.getItem(KEY, OPTIONS);
    const value = text ? (JSON.parse(text) as Partial<Stored> | null) : null;
    stored = {
      key: isPhoneKey(value?.key) ? value.key : null,
      spentSession: typeof value?.spentSession === "string" ? value.spentSession : null,
    };
  } catch (error) {
    // As for a pairing: a damaged value counts as none, a locked keychain is asked again.
    if (!(error instanceof SyntaxError)) return null;
  }
  cached = stored;
  return stored;
}

function write(next: Stored): void {
  SecureStore.setItem(KEY, JSON.stringify(next), OPTIONS);
  cached = next;
  for (const listener of [...listeners]) listener();
}

/** This phone's key to the build's server. Undefined while the keychain can't be read. */
export function readPhoneKey(): PhoneKey | null | undefined {
  const stored = read();
  if (!stored) return undefined;
  return stored.key?.server === syncServerUrl ? stored.key : null;
}

/** Whether `session` is a Clerk session that no longer signs this phone in. */
export function clerkSessionSpent(session: string | null | undefined): boolean {
  return !!session && read()?.spentSession === session;
}

/** Keeps the key `session` was traded for. Throws when the keychain refuses it. */
export function keepPhoneKey(key: PhoneKey, session: string): void {
  write({ key, spentSession: session });
}

/**
 * Forgets the key. `session` is the one Clerk holds now, if any: it doesn't sign the phone in
 * instead. Throws when the keychain refuses it.
 */
export function forgetPhoneKey(session: string | null | undefined): void {
  write({ key: null, spentSession: session ?? read()?.spentSession ?? null });
}

export function subscribePhoneKey(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** For tests: as when the app starts. */
export function forgetCachedPhoneKey(): void {
  cached = null;
}

/** How long a request about the key waits for the server. */
const TIMEOUT_MS = 20_000;
/** Matches the server's keys (apps/sync-cloudflare/src/phones.ts), without reading their parts. */
const KEY_SHAPE = /^leve1\.[A-Za-z0-9_.-]{1,300}$/;

type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ status: number; json(): Promise<unknown> }>;

async function post(
  url: string,
  token: string,
  body: unknown,
  fetchFn: Fetch,
): Promise<{ status: number; body: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  } finally {
    clearTimeout(timer);
  }
}

const defaultFetch: Fetch = (url, init) => fetch(url, init);

/**
 * Trades a Clerk session token for this phone's key. Throws when the server gives none. Asking
 * again with the same session replaces the key, so a lost answer leaves nothing behind.
 */
export async function requestPhoneKey({
  token,
  name,
  model,
  fetch: fetchFn = defaultFetch,
}: {
  token: string;
  name: string;
  model: string | null;
  fetch?: Fetch;
}): Promise<PhoneKey> {
  const url = `${syncServerUrl}/account/phones/add`;
  const answer = await post(url, token, { name, model }, fetchFn);
  const given = (answer.body ?? {}) as Partial<Record<"account" | "phone" | "key", unknown>>;
  if (
    answer.status !== 200 ||
    typeof given.account !== "string" ||
    typeof given.phone !== "string" ||
    typeof given.key !== "string" ||
    !KEY_SHAPE.test(given.key)
  ) {
    throw new Error(`the server gave this phone no key (${answer.status})`);
  }
  return { server: syncServerUrl, account: given.account, phone: given.phone, key: given.key };
}

/**
 * Signs this phone out on the server, so its key opens nothing any more. Resolves once that is
 * certain, also when the server had signed it out before or the account is deleted. Throws without
 * an answer, or with one that leaves it open.
 */
export async function signOutPhoneKey(
  { server, phone, key }: PhoneKey,
  fetchFn: Fetch = defaultFetch,
): Promise<void> {
  const { status } = await post(`${server}/account/phones/sign-out`, key, { phone }, fetchFn);
  if (status !== 200 && status !== 401 && status !== 410) {
    throw new Error(`the server didn't sign this phone out (${status})`);
  }
}

/** A phone signed in to the account, as the server lists it. */
export interface AccountPhone {
  id: string;
  name: string;
  model: string | null;
  addedAt: string;
  /** When its key was last used, for syncing or for this list. Written at most once a day. */
  lastUsedAt: string;
  /** The phone that asks. */
  current: boolean;
}

/** Why a key opens nothing any more: its phone was signed out, or the account was deleted. */
export type KeyEnded = "signedOut" | "accountDeleted";

const keyEnded = (status: number): KeyEnded | null =>
  status === 401 ? "signedOut" : status === 410 ? "accountDeleted" : null;

const isDate = (value: unknown) => typeof value === "string" && !Number.isNaN(Date.parse(value));

function isAccountPhone(value: unknown): value is AccountPhone {
  const v = value as Partial<AccountPhone> | null;
  return (
    !!v &&
    typeof v.id === "string" &&
    typeof v.name === "string" &&
    (v.model === null || typeof v.model === "string") &&
    isDate(v.addedAt) &&
    isDate(v.lastUsedAt) &&
    typeof v.current === "boolean"
  );
}

/**
 * The phones signed in to the key's account, this one first, or why the key can't ask any more.
 * Throws without a usable answer.
 */
export async function listPhones(
  { server, key }: PhoneKey,
  fetchFn: Fetch = defaultFetch,
): Promise<AccountPhone[] | KeyEnded> {
  const { status, body } = await post(`${server}/account/phones/list`, key, {}, fetchFn);
  const ended = keyEnded(status);
  if (ended) return ended;
  const phones = (body as { phones?: unknown } | null)?.phones;
  if (status !== 200 || !Array.isArray(phones) || !phones.every(isAccountPhone)) {
    throw new Error(`the server didn't list the phones (${status})`);
  }
  return phones.sort((a, b) => Number(b.current) - Number(a.current));
}

/**
 * Signs another phone of the account out. Resolves to null once it is, or to why the key can't ask
 * any more: unlike for this phone's own sign-out, a refusal leaves the other one signed in. Throws
 * without a usable answer.
 */
export async function signOutOtherPhone(
  { server, key }: PhoneKey,
  phone: string,
  fetchFn: Fetch = defaultFetch,
): Promise<KeyEnded | null> {
  const answer = await post(`${server}/account/phones/sign-out`, key, { phone }, fetchFn);
  const ended = keyEnded(answer.status);
  if (ended) return ended;
  if (
    answer.status !== 200 ||
    (answer.body as { signedOut?: unknown } | null)?.signedOut !== true
  ) {
    throw new Error(`the server didn't sign the phone out (${answer.status})`);
  }
  return null;
}
