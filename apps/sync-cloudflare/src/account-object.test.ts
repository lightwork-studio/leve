// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APPLE_AUTH, CLERK_API } from "./account-deletion.ts";
import { AccountObject, RestoreMarker } from "./account-object.ts";
import { CONSENT_PATH } from "./consent.ts";
import { ACCOUNT_DELETE_PATH, ACCOUNT_HEADER, CLIENT_HEADER } from "./gate.ts";
import { fakeKeyValues, fakeObjectStorage } from "./object-storage-fake.ts";

// The account object on Node (cloudflare:workers is a stand-in, see vitest.config.ts) with its
// storage on Node's SQLite, its marker object in memory, and Clerk and Apple faked at fetch.

const ACCOUNT = "user_alice";
const APPLE_USER = "001234.abcdef.0001";

const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
  "sign",
  "verify",
])) as CryptoKeyPair;
const pkcs8 = new Uint8Array(
  (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer,
);
const SECRETS = {
  CLERK_SECRET_KEY: "sk_test_secret",
  APPLE_TEAM_ID: "TEAM123456",
  APPLE_KEY_ID: "KEY1234567",
  APPLE_PRIVATE_KEY: `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8))}\n-----END PRIVATE KEY-----`,
  APPLE_CLIENT_ID: "app.leve.dev",
};

const base64Url = (value: unknown) =>
  btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Clerk's user and the Apple grant, as the fake services see them. */
let clerkUser: boolean;
let appleGrant: boolean;
let appleAccepts: boolean;
let calls: string[];
/** The Clerk user's metadata: what the server copies there, and what the user's own apps wrote. */
let clerkMetadata: { public: Record<string, unknown>; unsafe: Record<string, unknown> };
/** Clerk answers with a server error. */
let clerkDown: boolean;

/** How Clerk updates metadata: a deep merge, where a key set to null is removed. */
function clerkMerge(
  current: Record<string, unknown>,
  change: Record<string, unknown>,
): Record<string, unknown> {
  const merged = { ...current };
  for (const [key, value] of Object.entries(change)) {
    if (value === null) delete merged[key];
    else if (typeof value === "object" && !Array.isArray(value)) {
      const before = merged[key];
      merged[key] = clerkMerge(
        typeof before === "object" && before !== null ? (before as Record<string, unknown>) : {},
        value as Record<string, unknown>,
      );
    } else merged[key] = value;
  }
  return merged;
}

beforeEach(() => {
  clerkUser = true;
  appleGrant = true;
  appleAccepts = true;
  calls = [];
  clerkMetadata = { public: {}, unsafe: {} };
  clerkDown = false;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (url.startsWith(`${CLERK_API}/`) && clerkDown) return Response.json({}, { status: 502 });
    if (url === `${CLERK_API}/users/${ACCOUNT}/metadata` && method === "PATCH") {
      if (!clerkUser) return Response.json({}, { status: 404 });
      const { public_metadata } = JSON.parse(String(init.body)) as {
        public_metadata: Record<string, unknown>;
      };
      clerkMetadata.public = clerkMerge(clerkMetadata.public, public_metadata);
      return Response.json({});
    }
    if (url === `${CLERK_API}/users/${ACCOUNT}`) {
      if (!clerkUser) return Response.json({}, { status: 404 });
      if (method === "DELETE") clerkUser = false;
      return Response.json({
        external_accounts: [{ provider: "oauth_apple", provider_user_id: APPLE_USER }],
        public_metadata: clerkMetadata.public,
        unsafe_metadata: clerkMetadata.unsafe,
      });
    }
    if (url === `${APPLE_AUTH}/token`) {
      if (!appleAccepts) return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({
        refresh_token: "refresh",
        id_token: `${base64Url({ alg: "RS256" })}.${base64Url({ sub: APPLE_USER })}.sig`,
      });
    }
    if (url === `${APPLE_AUTH}/revoke`) {
      appleGrant = false;
      return new Response(null, { status: 200 });
    }
    throw new Error(`unexpected ${method} ${url}`);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** One account's object and its marker, which a restart replaces with a new object on the same storage. */
function account(env: Record<string, string> = SECRETS) {
  const fake = fakeObjectStorage();
  const markerStorage = new Map<string, unknown>();
  const faults = Object.assign(fake.faults, { marker: false });
  const marker = new RestoreMarker(
    {
      storage: fakeKeyValues(markerStorage, () => {
        if (faults.marker) throw new Error("the marker object was reset");
      }),
    } as never,
    {} as never,
  );
  const fullEnv = {
    ...env,
    RESTORES: { idFromName: (name: string) => name, get: () => marker },
  };
  const start = () =>
    new AccountObject({ storage: fake.storage, abort: () => {} } as never, fullEnv as never);
  return { ...fake, faults, marker, markerStorage, start };
}

async function post(
  object: AccountObject,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  const response = await object.fetch(
    new Request(`https://sync.test${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", [ACCOUNT_HEADER]: ACCOUNT, ...headers },
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** The phone records the owner's agreement, as the gate forwards it. */
const agree = (object: AccountObject, body: unknown = { version: 1, app: "leve-preview abc123" }) =>
  post(object, CONSENT_PATH, body, { [CLIENT_HEADER]: "sess_phone" });

/** Syncs one workout into the account, so there is data to delete. */
async function withData(object: AccountObject) {
  expect((await agree(object)).status).toBe(200);
  calls = [];
  const hello = await post(object, "/sync/hello", { releases: ["1.0"], app: "test" });
  const lineage = hello.body.lineage as string;
  const push = await post(object, "/sync/push", {
    release: "1.0",
    lineage,
    submissions: [
      {
        submissionId: "s1",
        op: "put",
        kind: "workout",
        id: "w1",
        baseRevision: null,
        content: {
          title: "Push",
          startedAt: "2026-11-10T08:00:00.000Z",
          endedAt: "2026-11-10T09:00:00.000Z",
          routineId: null,
          initialPlan: null,
        },
      },
    ],
  });
  expect(push.body).toMatchObject({ results: [{ status: "accepted" }] });
  return lineage;
}

const deleted = { status: 410, body: { error: { code: "account_deleted" } } };

describe("deleting an account from the phone", () => {
  it("deletes the synced data, revokes Apple and deletes the Clerk user; the account never comes back", async () => {
    const one = account();
    const object = one.start();
    const lineage = await withData(object);
    expect(one.tables()).toContain("records");

    await one.marker.addPhone({
      id: "phone",
      session: "sess_phone",
      name: "iPhone",
      model: null,
      keyHash: "h",
    });
    await one.marker.addPhone({
      id: "gone",
      session: "sess_gone",
      name: "Old iPhone",
      model: null,
      keyHash: "g",
    });
    await one.marker.signOutPhone({ id: "phone", keyHash: "h", notBefore: 0 }, "gone");
    expect([...one.markerStorage.keys()].sort()).toEqual(["consent", "ended:sess_gone", "phones"]);

    const reply = await post(object, ACCOUNT_DELETE_PATH, { appleAuthorizationCode: "code" });
    expect(reply).toEqual({ status: 200, body: { deleted: true } });
    expect(one.tables()).toEqual([]);
    expect(appleGrant).toBe(false);
    expect(clerkUser).toBe(false);
    // Only the time of the deletion is kept, outside the deleted storage.
    expect([...one.markerStorage.keys()]).toEqual(["deleted"]);

    // Another phone still holding a session: told the account is gone, and nothing is recreated.
    expect(await post(object, "/sync/hello", { releases: ["1.0"], app: "test" })).toMatchObject(
      deleted,
    );
    expect(
      await post(object, "/sync/push", { release: "1.0", lineage, submissions: [] }),
    ).toMatchObject(deleted);
    expect(one.tables()).toEqual([]);

    // The same after the object restarts.
    const restarted = one.start();
    expect(await post(restarted, "/sync/hello", { releases: ["1.0"], app: "test" })).toMatchObject(
      deleted,
    );
    expect(one.tables()).toEqual([]);
  });

  it("finishes a deletion that stopped halfway on the next request, whoever sends it", async () => {
    const one = account();
    const object = one.start();
    await withData(object);
    one.faults.deleteAll = true;

    const reply = await post(object, ACCOUNT_DELETE_PATH, { appleAuthorizationCode: "code" });
    expect(reply.status).toBe(503);
    // The marker was set first; the data is still there, and so is the sign-in.
    expect(one.markerStorage.has("deleted")).toBe(true);
    expect(one.tables()).toContain("records");
    expect(clerkUser).toBe(true);

    // The object restarts; the first request from another phone finds the account deleted, and
    // nothing of it is left.
    const restarted = one.start();
    expect(await post(restarted, "/sync/hello", { releases: ["1.0"], app: "test" })).toMatchObject(
      deleted,
    );
    expect(one.tables()).toEqual([]);

    // Trying again from the phone deletes the sign-in too.
    const retry = await post(restarted, ACCOUNT_DELETE_PATH, { appleAuthorizationCode: "code2" });
    expect(retry.status).toBe(200);
    expect(clerkUser).toBe(false);
    expect(appleGrant).toBe(false);
  });

  it("deletes nothing when Apple refuses the code, and deletes everything on a retry", async () => {
    const one = account();
    const object = one.start();
    await withData(object);
    appleAccepts = false;

    const reply = await post(object, ACCOUNT_DELETE_PATH, { appleAuthorizationCode: "used" });
    expect(reply).toMatchObject({ status: 400, body: { step: "apple" } });
    expect(one.tables()).toContain("records");
    expect(one.markerStorage.has("deleted")).toBe(false);
    expect(clerkUser).toBe(true);
    expect(await post(object, "/sync/hello", { releases: ["1.0"], app: "test" })).toMatchObject({
      status: 200,
    });

    appleAccepts = true;
    const retry = await post(object, ACCOUNT_DELETE_PATH, { appleAuthorizationCode: "fresh" });
    expect(retry.status).toBe(200);
    expect(one.tables()).toEqual([]);
    expect(clerkUser).toBe(false);
  });

  it("doesn't claim a deletion when recording it failed", async () => {
    const one = account();
    const object = one.start();
    await withData(object);
    one.faults.marker = true;

    const reply = await post(object, ACCOUNT_DELETE_PATH, { appleAuthorizationCode: "code" });
    expect(reply.status).toBe(503);
    expect(reply.body.step).toBeUndefined();
    expect(one.tables()).toContain("records");
    expect(clerkUser).toBe(true);
    // Other phones keep syncing: nothing was deleted.
    expect(await post(object, "/sync/hello", { releases: ["1.0"], app: "test" })).toMatchObject({
      status: 200,
    });
  });

  it("answers MCP and the operator's endpoints that the account is gone", async () => {
    const one = account();
    const object = one.start();
    await withData(object);
    await post(object, ACCOUNT_DELETE_PATH, { appleAuthorizationCode: "code" });
    for (const path of ["/mcp", "/admin/export", "/admin/stats", "/admin/restore"]) {
      expect(await post(object, path, { bookmark: "b" }), path).toMatchObject(deleted);
    }
    expect(one.tables()).toEqual([]);
  });

  it("answers the same after a lost answer, once the sign-in is already gone", async () => {
    const one = account();
    const object = one.start();
    await withData(object);
    expect((await post(object, ACCOUNT_DELETE_PATH, { appleAuthorizationCode: "c" })).status).toBe(
      200,
    );
    const again = await post(object, ACCOUNT_DELETE_PATH, { appleAuthorizationCode: "c2" });
    expect(again).toEqual({ status: 200, body: { deleted: true } });
  });

  it("deletes nothing while the Worker isn't set up for it", async () => {
    const { APPLE_PRIVATE_KEY: _, ...partial } = SECRETS;
    const one = account(partial);
    const object = one.start();
    await withData(object);

    const reply = await post(object, ACCOUNT_DELETE_PATH, { appleAuthorizationCode: "code" });
    expect(reply).toMatchObject({ status: 503, body: { step: "configuration" } });
    expect(one.tables()).toContain("records");
    expect(one.markerStorage.has("deleted")).toBe(false);
    expect(calls).toEqual([]);
    expect(await post(object, "/sync/hello", { releases: ["1.0"], app: "test" })).toMatchObject({
      status: 200,
    });
  });

  it("refuses a malformed code before deleting anything", async () => {
    const one = account();
    const object = one.start();
    await withData(object);
    const reply = await post(object, ACCOUNT_DELETE_PATH, { appleAuthorizationCode: 42 });
    expect(reply.status).toBe(400);
    expect(reply.body.step).toBeUndefined();
    expect(one.tables()).toContain("records");
  });
});

describe("consent to keep the account's data here", () => {
  /** The app says it can ask for consent; earlier builds don't (see below). */
  const asks = { "leve-consent": "ask" };
  const hello = (object: AccountObject) =>
    post(object, "/sync/hello", { releases: ["1.0"], app: "test" }, asks);
  const refused = { status: 403, body: { error: { code: "consent_required" } } };
  const clerkReads = () => calls.filter((call) => call === `GET ${CLERK_API}/users/${ACCOUNT}`);

  afterEach(() => {
    vi.useRealTimers();
  });

  it("syncs nothing until the owner agrees, then records it by the server's clock", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-28T10:00:00.000Z"));
    const one = account();
    const object = one.start();
    expect(await hello(object)).toMatchObject(refused);
    expect(
      await post(object, "/sync/push", { release: "1.0", lineage: "x", submissions: [] }, asks),
    ).toMatchObject(refused);
    expect(await post(object, "/sync/pull", { release: "1.0", cursor: 0 }, asks)).toMatchObject(
      refused,
    );
    // Nothing was created for the account.
    expect(one.tables()).toEqual([]);

    const record = {
      version: 1,
      recordedAt: "2026-11-28T10:00:00.000Z",
      app: "leve-preview abc123",
      session: "sess_phone",
    };
    expect(await agree(object)).toEqual({ status: 200, body: { consent: record } });
    expect(one.markerStorage.get("consent")).toEqual(record);
    // The copy the owner's other phones read; only the server can write it.
    expect(clerkMetadata.public).toEqual({ healthDataConsent: record });
    expect((await hello(object)).status).toBe(200);

    // Agreeing again, later or from another phone, keeps when it was first recorded.
    vi.setSystemTime(new Date("2026-11-29T10:00:00.000Z"));
    expect(await agree(object, { version: 1, app: "other" })).toEqual({
      status: 200,
      body: { consent: record },
    });

    // The record is the server's own: a restarted object syncs without asking Clerk.
    calls = [];
    clerkDown = true;
    expect((await hello(one.start())).status).toBe(200);
    expect(calls).toEqual([]);
  });

  it("tells earlier builds, which can't ask, to update instead", async () => {
    const one = account();
    const object = one.start();
    const update = { status: 426, body: { error: { code: "update_required", update: "client" } } };
    expect(await post(object, "/sync/hello", { releases: ["1.0"], app: "old" })).toMatchObject(
      update,
    );
    expect(
      await post(object, "/sync/push", { release: "1.0", lineage: "x", submissions: [] }),
    ).toMatchObject(update);
    expect(one.tables()).toEqual([]);
    // One that agreed just now (keeping it at Clerk itself) syncs at once, even right after the
    // app found nothing there.
    expect(await hello(object)).toMatchObject(refused);
    clerkMetadata.unsafe = {
      healthDataConsent: { version: 1, givenAt: "2026-11-28T10:00:00.000Z" },
    };
    expect((await post(object, "/sync/hello", { releases: ["1.0"], app: "old" })).status).toBe(200);
    // Once consent is on record, they sync as before.
    await agree(object);
    expect((await post(object, "/sync/hello", { releases: ["1.0"], app: "old" })).status).toBe(200);
  });

  it("asks when Clerk refuses the Worker's key, rather than wait for the operator", async () => {
    const one = account();
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(`GET ${url}`);
      return Response.json({}, { status: 401 });
    });
    expect(await hello(one.start())).toMatchObject(refused);
  });

  it("takes on an agreement an earlier app kept in the user's own metadata", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-28T10:00:00.000Z"));
    clerkMetadata.unsafe = {
      healthDataConsent: { version: 1, givenAt: "2026-11-20T08:00:00.000Z" },
    };
    const one = account();
    const object = one.start();
    expect((await hello(object)).status).toBe(200);
    // Recorded when the server first saw it; the phone's time is kept apart.
    const record = {
      version: 1,
      recordedAt: "2026-11-28T10:00:00.000Z",
      app: null,
      session: null,
      reportedGivenAt: "2026-11-20T08:00:00.000Z",
    };
    expect(one.markerStorage.get("consent")).toEqual(record);
    // Clerk drops the null fields; reading the copy back gives the same record.
    expect(clerkMetadata.public).toEqual({
      healthDataConsent: {
        version: 1,
        recordedAt: "2026-11-28T10:00:00.000Z",
        reportedGivenAt: "2026-11-20T08:00:00.000Z",
      },
    });
    expect(clerkReads()).toHaveLength(1);
    await hello(object);
    expect(clerkReads()).toHaveLength(1);
    one.markerStorage.clear();
    expect((await hello(one.start())).status).toBe(200);
    expect(one.markerStorage.get("consent")).toEqual(record);

    // A later agreement from the app replaces what the copy held, the phone's time included.
    one.markerStorage.clear();
    vi.setSystemTime(new Date("2026-11-29T10:00:00.000Z"));
    await agree(one.start());
    expect(clerkMetadata.public).toEqual({
      healthDataConsent: {
        version: 1,
        recordedAt: "2026-11-29T10:00:00.000Z",
        app: "leve-preview abc123",
        session: "sess_phone",
      },
    });
  });

  it("counts only agreements to the wording it asks for", async () => {
    const one = account();
    for (const version of [0, 2]) {
      // Kept by the user themselves, or a server copy naming wording that was never shown.
      clerkMetadata.unsafe = {
        healthDataConsent: { version, givenAt: "2026-11-20T08:00:00.000Z" },
      };
      clerkMetadata.public = {
        healthDataConsent: { version, recordedAt: "2026-11-20T08:00:00.000Z" },
      };
      expect(await hello(one.start()), String(version)).toMatchObject(refused);
      expect(one.markerStorage.has("consent")).toBe(false);
      // Nor does such a record in the marker.
      one.markerStorage.set("consent", {
        version,
        recordedAt: "2026-11-20T08:00:00.000Z",
        app: null,
        session: null,
      });
      clerkMetadata.public = {};
      clerkMetadata.unsafe = {};
      expect(await hello(one.start()), String(version)).toMatchObject(refused);
      one.markerStorage.delete("consent");
    }
  });

  it("keeps no consent for a deleted account, even one recorded as the deletion runs", async () => {
    const one = account();
    await one.marker.markDeleted();
    await one.marker.recordConsent({
      version: 1,
      recordedAt: "2026-11-28T10:00:00.000Z",
      app: null,
      session: "sess_phone",
    });
    expect([...one.markerStorage.keys()]).toEqual(["deleted"]);
  });

  it("asks Clerk at most once a minute while it shows no agreement, and waits while it is down", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-28T10:00:00.000Z"));
    const one = account();
    const object = one.start();
    expect(await hello(object)).toMatchObject(refused);
    expect(await hello(object)).toMatchObject(refused);
    expect(clerkReads()).toHaveLength(1);

    // An earlier app agreed meanwhile: seen once the minute is up.
    clerkMetadata.unsafe = {
      healthDataConsent: { version: 1, givenAt: "2026-11-28T10:00:30.000Z" },
    };
    vi.setSystemTime(new Date("2026-11-28T10:01:01.000Z"));
    expect((await hello(object)).status).toBe(200);
    expect(clerkReads()).toHaveLength(2);

    // Clerk down: not a refusal, so the phone tries again later instead of asking.
    clerkDown = true;
    const other = account();
    expect(await hello(other.start())).toMatchObject({
      status: 503,
      body: { error: { code: "unavailable" } },
    });
  });

  it("records consent without the Clerk secret, and then relies only on its own record", async () => {
    const { CLERK_SECRET_KEY: _, ...partial } = SECRETS;
    clerkMetadata.unsafe = {
      healthDataConsent: { version: 1, givenAt: "2026-11-20T08:00:00.000Z" },
    };
    const one = account(partial);
    const object = one.start();
    expect(await hello(object)).toMatchObject(refused);
    expect((await agree(object)).status).toBe(200);
    expect((await hello(object)).status).toBe(200);
    expect(calls).toEqual([]);
  });

  it("keeps the agreement when the copy at Clerk can't be made", async () => {
    clerkDown = true;
    const one = account();
    const object = one.start();
    expect((await agree(object)).status).toBe(200);
    expect((await hello(object)).status).toBe(200);
    expect(clerkMetadata.public).toEqual({});
  });

  it("refuses malformed agreements and wording it no longer asks for", async () => {
    const one = account();
    const object = one.start();
    expect(await agree(object, { version: 0 })).toMatchObject({
      status: 426,
      body: { error: { code: "update_required", update: "client" } },
    });
    // Wording this server doesn't know was never shown by it.
    expect(await agree(object, { version: 2 })).toMatchObject({
      status: 426,
      body: { error: { code: "update_required", update: "server" } },
    });
    for (const body of [
      { version: "1" },
      { version: 1.5 },
      { version: 1, app: "x".repeat(201) },
      { version: 1, app: "line\nbreak" },
      [],
      null,
    ]) {
      expect((await agree(object, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(one.markerStorage.has("consent")).toBe(false);
    expect(await hello(object)).toMatchObject(refused);
  });

  it("refuses agents' writes until the owner agreed, and without the write scope", async () => {
    const one = account(SECRETS);
    const object = one.start();
    const mcp = async (
      name: string,
      args: Record<string, unknown>,
      scopes = "leve:read leve:write",
    ) => {
      const response = await object.fetch(
        new Request("https://sync.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            [ACCOUNT_HEADER]: ACCOUNT,
            [CLIENT_HEADER]: "coach",
            "x-leve-scopes": scopes,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        }),
      );
      // A read-only client is refused before the tool runs.
      if (response.status === 403) return { status: "forbidden" };
      // One answer, as a server-sent event.
      const data = (await response.text())
        .split("\n")
        .find((line) => line.startsWith("data: "))
        ?.slice("data: ".length);
      const body = JSON.parse(data ?? "null") as {
        result?: { structuredContent?: Record<string, unknown> };
      } | null;
      return body?.result?.structuredContent;
    };
    const create = {
      requestId: "r1",
      lineage: "00000000-0000-4000-8000-000000000000",
      kind: "workout",
      content: {
        title: "From the agent",
        startedAt: "2026-11-10T08:00:00.000Z",
        endedAt: null,
        routineId: null,
        initialPlan: null,
      },
    };
    expect(await mcp("create_record", create)).toMatchObject({ status: "consent_required" });
    expect(one.tables()).not.toContain("records");

    await agree(object);
    const lineage = (await hello(object)).body.lineage as string;
    const titles = async () =>
      JSON.stringify(await mcp("list_workouts", {}, "leve:read")).includes("From the agent");
    // Writes are always offered, but a client the owner granted only reading can't use them.
    expect(await mcp("create_record", { ...create, lineage }, "leve:read")).not.toMatchObject({
      status: "accepted",
    });
    expect(await titles()).toBe(false);
    expect(await mcp("create_record", { ...create, lineage })).toMatchObject({
      status: "accepted",
    });
    expect(await titles()).toBe(true);
  });
});

describe("an account's phones", () => {
  const phone = (n: number) => ({
    id: `phone_${n}`,
    session: `sess_${n}`,
    name: "iPhone",
    model: null,
    keyHash: `hash_${n}`,
  });
  const key = (n: number) => ({ id: `phone_${n}`, keyHash: `hash_${n}`, notBefore: 0 });

  it("forget everything with the account, however many were signed out", async () => {
    const one = account();
    for (let i = 0; i < 200; i++) await one.marker.addPhone(phone(i));
    expect(one.markerStorage.size).toBeGreaterThan(128);
    await one.marker.markDeleted();
    expect([...one.markerStorage.keys()]).toEqual(["deleted"]);
    expect(await one.marker.usePhone(key(199))).toBe("deleted");
    expect(await one.marker.addPhone(phone(500))).toBe("deleted");
  });

  it("are forgotten together with recording the deletion, or not at all", async () => {
    const one = account();
    for (let i = 0; i < 200; i++) await one.marker.addPhone(phone(i));
    // As the object commits: what is written without awaiting anything in between goes together.
    // The deletion is noted before the first of its writes is done.
    const { storage } = (one.marker as unknown as { ctx: { storage: object } }).ctx;
    const started: string[] = [];
    let finished = 0;
    for (const name of ["put", "delete"] as const) {
      const write = Reflect.get(storage, name) as (...args: unknown[]) => Promise<unknown>;
      Object.assign(storage, {
        [name]: async (...args: unknown[]) => {
          started.push(`${name} after ${finished}`);
          const result = await write(...args);
          finished += 1;
          return result;
        },
      });
    }
    await one.marker.markDeleted();
    expect(started).toEqual(["delete after 0", "delete after 0", "put after 0"]);
  });

  it("stay signed out after the account's database goes back in time", async () => {
    const one = account();
    await one.marker.addPhone(phone(1));
    await one.marker.addPhone(phone(2));
    await withData(one.start());
    await one.marker.signOutPhone(key(2), "phone_1");
    // A restore: the marker notes it, and the restarted object answers with an older database.
    await one.marker.mark();
    expect((await post(one.start(), "/sync/hello", { releases: ["1.0"], app: "t" })).status).toBe(
      200,
    );
    expect(await one.marker.usePhone(key(1))).toBe("refused");
    expect(await one.marker.sessionEnded("sess_1")).toBe(true);
    expect(await one.marker.usePhone(key(2))).toEqual({ session: "sess_2" });
  });

  it("are signed out by the operator, alone or with the account's data", async () => {
    const one = account();
    const object = one.start();
    await one.marker.addPhone(phone(1));
    // Before the account has any data, too.
    expect(await post(object, "/admin/sign-out", {})).toEqual({
      status: 200,
      body: { signedOut: 1 },
    });
    expect(await one.marker.usePhone(key(1))).toBe("refused");

    await withData(object);
    await one.marker.addPhone(phone(2));
    expect((await post(object, "/admin/delete", {})).status).toBe(200);
    expect(await one.marker.usePhone(key(2))).toBe("refused");
    expect(await one.marker.sessionEnded("sess_2")).toBe(true);

    // Without any data there is no account to delete, but its phones still go.
    const empty = account();
    await empty.marker.addPhone(phone(3));
    expect((await post(empty.start(), "/admin/delete", {})).status).toBe(404);
    expect(await empty.marker.usePhone(key(3))).toBe("refused");
  });
});
