// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { cleanDeviceName, errorReply, type Reply } from "@leve/sync/server";

/*
 * The phones signed in to an account, each with a key of its own. Clerk says once who someone is;
 * the phone then trades that session for a key, which signs its syncs in until the phone is signed
 * out, goes unused for a year or the account is deleted. The server keeps only the key's hash, so a
 * copy of this list can't be used to sign in.
 *
 * A key is for the phone's own syncing and for this list. It never deletes the account, reaches
 * MCP or makes another key: those need Clerk.
 *
 * The list lives in the account's marker object (see RestoreMarker), outside the account's
 * database: restoring that to an earlier time must not sign a removed phone back in.
 */

/** Where a phone trades its Clerk session for a key. */
export const PHONE_ADD_PATH = "/account/phones/add";
/** Where a phone reads the account's phones, and signs one of them (or itself) out. */
export const PHONE_LIST_PATH = "/account/phones/list";
export const PHONE_SIGN_OUT_PATH = "/account/phones/sign-out";

const DAY_MS = 24 * 60 * 60_000;
/** A key unused for this long, and at most a day more, stops working. Any use starts it again. */
export const PHONE_UNUSED_MS = 365 * DAY_MS;
/** How often a phone's last use is written, so syncing isn't a write per request. */
const LAST_USED_EVERY_MS = DAY_MS;
/** Past this many phones, a new one takes the place of the one unused longest. */
export const MAX_PHONES = 50;

/** A key as the phone sends it: whose phone it names, and the secret that proves it. */
export interface PhoneKey {
  account: string;
  phone: string;
  secret: string;
}

const PREFIX = "leve1";
/** Four parts, so never mistaken for a JWT. 128 bits of phone id and 256 of secret, base64url. */
const PHONE_KEY = /^leve1\.([A-Za-z0-9_-]{1,64})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;
const PHONE_ID = /^[A-Za-z0-9_-]{22}$/;

export function parsePhoneKey(token: string): PhoneKey | null {
  const [, account, phone, secret] = token.match(PHONE_KEY) ?? [];
  return account && phone && secret ? { account, phone, secret } : null;
}

export const formatPhoneKey = ({ account, phone, secret }: PhoneKey) =>
  `${PREFIX}.${account}.${phone}.${secret}`;

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const random = (bytes: number) => base64Url(crypto.getRandomValues(new Uint8Array(bytes)));
export const newPhoneId = () => random(16);
export const newPhoneSecret = () => random(32);

/** A fast hash is enough: the secret is 256 random bits, not something to guess from a list. */
export async function hashPhoneSecret(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return base64Url(new Uint8Array(digest));
}

/** A phone as the account's marker keeps it. */
interface StoredPhone {
  id: string;
  name: string;
  /** The hardware, such as "iPhone 17 Pro"; null when the phone didn't say. */
  model: string | null;
  keyHash: string;
  /** When its key was made, in milliseconds. */
  keyMadeAt: number;
  /** The Clerk session it signed in with. */
  session: string;
  addedAt: number;
  lastUsedAt: number;
}

/** A phone as people see it in Settings. */
export interface ListedPhone {
  id: string;
  name: string;
  model: string | null;
  addedAt: string;
  /** To the day: see LAST_USED_EVERY_MS. */
  lastUsedAt: string;
}

/** The parts of a Durable Object's storage the list uses. Writing several keys at once is atomic. */
export interface PhoneStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(entries: Record<string, unknown>): Promise<void>;
  list(options: { prefix: string }): Promise<Map<string, unknown>>;
}

const PHONES = "phones";
/** One key per Clerk session whose phone was signed out, with when. */
const ENDED = "ended:";

type Phones = Record<string, StoredPhone>;

/**
 * An account's phones, on its marker object's storage. Each call reads everything it decides on,
 * then writes once, and awaits nothing but storage: the object lets no other call in between.
 */
export class PhoneList {
  readonly #storage: PhoneStorage;
  readonly #now: () => number;

  constructor(storage: PhoneStorage, now: () => number = Date.now) {
    this.#storage = storage;
    this.#now = now;
  }

  async #phones(): Promise<Phones> {
    return { ...(await this.#storage.get<Phones>(PHONES)) };
  }

  /** Stores the list without `gone`, whose Clerk sessions can't sign a phone in any more. */
  async #without(phones: Phones, gone: StoredPhone[]): Promise<void> {
    const entries: Record<string, unknown> = {};
    for (const phone of gone) {
      delete phones[phone.id];
      entries[ENDED + phone.session] = this.#now();
    }
    await this.#storage.put({ ...entries, [PHONES]: phones });
  }

  #unused(phone: StoredPhone): boolean {
    // The use itself may be up to a day later than the one written.
    return this.#now() - phone.lastUsedAt >= PHONE_UNUSED_MS + LAST_USED_EVERY_MS;
  }

  /**
   * Gives the phone behind a Clerk session a key. Asking again with the same session (the answer
   * got lost, say) replaces that phone's key and never adds a second phone. Null when the session's
   * phone was signed out: only a new sign-in brings it back.
   */
  async add(phone: {
    id: string;
    session: string;
    name: string;
    model: string | null;
    keyHash: string;
  }): Promise<{ phone: string } | null> {
    if (await this.sessionEnded(phone.session)) return null;
    const phones = await this.#phones();
    const now = this.#now();
    const known = Object.values(phones).find(({ session }) => session === phone.session);
    const id = known?.id ?? phone.id;
    delete phones[id];
    // The longest unused first: those past their year go, and as many more as there is no room for.
    const rest = Object.values(phones).sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    const over = Math.max(0, rest.length + 1 - MAX_PHONES);
    const gone = rest.filter((other, index) => index < over || this.#unused(other));
    phones[id] = {
      id,
      name: phone.name,
      model: phone.model,
      keyHash: phone.keyHash,
      session: phone.session,
      keyMadeAt: now,
      addedAt: known?.addedAt ?? now,
      lastUsedAt: now,
    };
    await this.#without(phones, gone);
    return { phone: id };
  }

  /**
   * The Clerk session the phone signed in with, when the key is the phone's current one and still
   * good; null otherwise. Keys made before `notBefore` (in milliseconds) aren't. Notes the use.
   */
  async use({ id, keyHash, notBefore }: KeyCheck): Promise<{ session: string } | null> {
    const phones = await this.#phones();
    const phone = Object.hasOwn(phones, id) ? phones[id] : undefined;
    if (!phone || phone.keyHash !== keyHash || phone.keyMadeAt < notBefore) return null;
    if (this.#unused(phone)) {
      await this.#without(phones, [phone]);
      return null;
    }
    if (this.#now() - phone.lastUsedAt >= LAST_USED_EVERY_MS) {
      phones[id] = { ...phone, lastUsedAt: this.#now() };
      await this.#storage.put({ [PHONES]: phones });
    }
    return { session: phone.session };
  }

  /** The phones whose keys still work, the last used first. */
  async list(notBefore: number): Promise<ListedPhone[]> {
    return Object.values(await this.#phones())
      .filter((phone) => !this.#unused(phone) && phone.keyMadeAt >= notBefore)
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt || b.addedAt - a.addedAt)
      .map(({ id, name, model, addedAt, lastUsedAt }) => ({
        id,
        name,
        model,
        addedAt: new Date(addedAt).toISOString(),
        lastUsedAt: new Date(lastUsedAt).toISOString(),
      }));
  }

  /** Signs a phone out for good. One that isn't on the list already is. */
  async signOut(id: string): Promise<void> {
    const phones = await this.#phones();
    const phone = Object.hasOwn(phones, id) ? phones[id] : undefined;
    if (phone) await this.#without(phones, [phone]);
  }

  /** Signs every phone out, for the operator. */
  async signOutAll(): Promise<number> {
    const phones = await this.#phones();
    const gone = Object.values(phones);
    if (gone.length > 0) await this.#without(phones, gone);
    return gone.length;
  }

  /** Whether the Clerk session belonged to a phone that was signed out. */
  async sessionEnded(session: string): Promise<boolean> {
    return (await this.#storage.get(ENDED + session)) !== undefined;
  }

  /** Everything the list keeps, by key: what goes when the account is deleted. */
  async storedKeys(): Promise<string[]> {
    return [PHONES, ...(await this.#storage.list({ prefix: ENDED })).keys()];
  }
}

/** A key as an account's marker checks it. `notBefore`: see phoneKeysFrom. */
export interface KeyCheck {
  id: string;
  keyHash: string;
  notBefore: number;
}

/** What the gate asks an account's marker object about its phones. `deleted`: the account is. */
export interface PhoneRegistry {
  usePhone(key: KeyCheck): Promise<{ session: string } | "refused" | "deleted">;
  addPhone(phone: {
    id: string;
    session: string;
    name: string;
    model: string | null;
    keyHash: string;
  }): Promise<{ phone: string } | "refused" | "deleted">;
  // These check the asking phone's key again, in the same step: it may have been signed out since.
  listPhones(own: KeyCheck): Promise<ListedPhone[] | "refused" | "deleted">;
  signOutPhone(own: KeyCheck, id: string): Promise<"done" | "refused" | "deleted">;
  sessionEnded(session: string): Promise<boolean>;
}

/** The operator's switches for keys, read from the Worker's settings. */
export interface PhoneKeySettings {
  /** `off` pauses keys: no phone is signed out, and none syncs with one or gets one. */
  PHONE_KEYS?: string;
  /** An ISO time: keys made before it are refused, after a leak, say. */
  PHONE_KEYS_NOT_BEFORE?: string;
}

/**
 * The time keys must be made at or after, in milliseconds; null while keys are paused, or when a
 * switch holds something this server can't read, which must not leave it open.
 */
export function phoneKeysFrom(env: PhoneKeySettings): number | null {
  const state = env.PHONE_KEYS?.trim() ?? "";
  if (state !== "") {
    if (state !== "off") console.error('PHONE_KEYS must be "off" or unset');
    return null;
  }
  const from = env.PHONE_KEYS_NOT_BEFORE?.trim() ?? "";
  if (from === "") return 0;
  const time = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/.test(from)
    ? Date.parse(from)
    : Number.NaN;
  if (Number.isNaN(time)) {
    console.error("PHONE_KEYS_NOT_BEFORE must be a UTC time such as 2027-01-31T12:00:00Z");
    return null;
  }
  return time;
}

/** What the phone calls itself when it asks for a key. */
function readPhone(
  body: unknown,
): { name: string; model: string | null } | { refused: Reply<never> } {
  const { name, model } = (typeof body === "object" && body !== null ? body : {}) as {
    name?: unknown;
    model?: unknown;
  };
  if (typeof name !== "string" || name.length > 1000) {
    return { refused: errorReply("invalid_request", "name") };
  }
  if (model !== undefined && model !== null && (typeof model !== "string" || model.length > 1000)) {
    return { refused: errorReply("invalid_request", "model") };
  }
  return { name: cleanDeviceName(name), model: model ? cleanDeviceName(model, "") || null : null };
}

const ok = (body: unknown) => ({ status: 200, body });

/** The answer to a key, or a session asking for one, that the account doesn't take. */
export const refusal = (why: "refused" | "deleted"): Reply<never> =>
  why === "deleted"
    ? errorReply("account_deleted", "This account was deleted")
    : errorReply("unauthorized", "sign in again");

type Answer = Promise<{ status: number; body: unknown }>;

/** Gives the phone behind a verified Clerk session its key. The only answer that holds one. */
export async function addPhone(
  registry: PhoneRegistry,
  account: string,
  session: string,
  body: unknown,
): Answer {
  const read = readPhone(body);
  if ("refused" in read) return read.refused;
  const secret = newPhoneSecret();
  const added = await registry.addPhone({
    ...read,
    id: newPhoneId(),
    session,
    keyHash: await hashPhoneSecret(secret),
  });
  if (typeof added === "string") return refusal(added);
  const { phone } = added;
  return ok({ account, phone, key: formatPhoneKey({ account, phone, secret }) });
}

/** Lists the account's phones, saying which one asks. */
export async function listPhones(registry: PhoneRegistry, own: KeyCheck): Answer {
  const phones = await registry.listPhones(own);
  if (typeof phones === "string") return refusal(phones);
  return ok({ phones: phones.map((phone) => ({ ...phone, current: phone.id === own.id })) });
}

/** Signs out the phone the body names, which may be the one asking. Repeating it is fine. */
export async function signOutPhone(registry: PhoneRegistry, own: KeyCheck, body: unknown): Answer {
  const phone = (body as { phone?: unknown } | null)?.phone;
  if (typeof phone !== "string" || !PHONE_ID.test(phone)) {
    return errorReply("invalid_request", "phone");
  }
  const done = await registry.signOutPhone(own, phone);
  return done === "done" ? ok({ signedOut: true }) : refusal(done);
}
