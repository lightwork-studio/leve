// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { errorResponseSchema, validate } from "@leve/contract";
import { describe, expect, it } from "vitest";
import { RestoreMarker } from "./account-object.ts";
import { CONSENT_PATH } from "./consent.ts";
import {
  ACCOUNT_DELETE_PATH,
  ACCOUNT_HEADER,
  CLIENT_HEADER,
  type GateEnv,
  handleRequest,
  type RateLimiter,
  RETRY_AFTER_SECONDS,
  SCOPES_HEADER,
} from "./gate.ts";
import { fakeKeyValues } from "./object-storage-fake.ts";
import { verifySessionToken } from "./session-token.ts";

const ISSUER = "https://leve-test.clerk.accounts.dev";
const ADMIN_TOKEN = "operator-token-that-is-long-enough-0123456789";

async function keyPair() {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const spki = new Uint8Array(
    (await crypto.subtle.exportKey("spki", pair.publicKey)) as ArrayBuffer,
  );
  const base64 = btoa(String.fromCharCode(...spki));
  const pem = `-----BEGIN PUBLIC KEY-----\n${base64.match(/.{1,64}/g)?.join("\n")}\n-----END PUBLIC KEY-----`;
  return { privateKey: pair.privateKey, pem };
}

const trusted = await keyPair();
const stranger = await keyPair();
/** The key Clerk rotates to: the Worker holds both while the JWKS lists both. */
const incoming = await keyPair();
const rotating = `${trusted.pem}\n${incoming.pem}`;

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const encode = (value: unknown) => base64Url(new TextEncoder().encode(JSON.stringify(value)));

const now = () => Math.floor(Date.now() / 1000);

async function sign(
  claims: Record<string, unknown>,
  { key = trusted.privateKey, header = { alg: "RS256", typ: "JWT" } } = {},
) {
  const body = `${encode(header)}.${encode({
    iss: ISSUER,
    sub: "user_alice",
    sid: "sess_1",
    sts: "active",
    v: 2,
    iat: now(),
    nbf: now() - 5,
    exp: now() + 60,
    ...claims,
  })}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(body),
  );
  return `${body}.${base64Url(new Uint8Array(signature))}`;
}

/** An account namespace that records which object each request reached and what it carried. */
function fakeAccounts() {
  const reached: {
    account: string;
    header: string | null;
    auth: string | null;
    body: string;
    client?: string;
  }[] = [];
  const accounts: GateEnv["ACCOUNTS"] = {
    idFromName: (name: string) => ({ name }) as unknown as DurableObjectId,
    get: (id: DurableObjectId) =>
      ({
        fetch: async (request: Request) => {
          reached.push({
            account: (id as unknown as { name: string }).name,
            header: request.headers.get(ACCOUNT_HEADER),
            auth: request.headers.get("authorization"),
            body: await request.text(),
            ...(request.headers.has(CLIENT_HEADER)
              ? { client: request.headers.get(CLIENT_HEADER) as string }
              : {}),
          });
          return new Response("{}", { headers: { "content-type": "application/json" } });
        },
      }) as unknown as DurableObjectStub,
  };
  return { accounts, reached };
}

/** The accounts' marker objects, as real ones on storage in memory. */
function fakeMarkers() {
  const markers = new Map<string, RestoreMarker>();
  const RESTORES: GateEnv["RESTORES"] = {
    idFromName: (name: string) => ({ name }) as unknown as DurableObjectId,
    get: (id) => {
      const { name } = id as unknown as { name: string };
      let marker = markers.get(name);
      if (!marker) {
        marker = new RestoreMarker({ storage: fakeKeyValues() } as never, {} as never);
        markers.set(name, marker);
      }
      return marker;
    },
  };
  return { RESTORES, markers };
}

function setup(overrides: Partial<GateEnv> = {}) {
  const { accounts, reached } = fakeAccounts();
  const { RESTORES, markers } = fakeMarkers();
  const env: GateEnv = {
    ACCOUNTS: accounts,
    RESTORES,
    CLERK_ISSUER: ISSUER,
    CLERK_JWT_KEY: trusted.pem,
    ADMIN_TOKEN,
    ...overrides,
  };
  const send = (
    path: string,
    token: string | null,
    headers: Record<string, string> = {},
    method = "POST",
    body: unknown = { releases: ["1.0"] },
  ) =>
    handleRequest(
      new Request(`https://sync.test${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          ...headers,
        },
        ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
      }),
      env,
    );
  return { send, reached, env, markers };
}

describe("signing in to sync", () => {
  it("reaches the signed-in user's own account and passes the body on", async () => {
    const { send, reached } = setup();
    const response = await send("/sync/hello", await sign({}));
    expect(response.status).toBe(200);
    expect(reached).toEqual([
      { account: "user_alice", header: "user_alice", auth: null, body: '{"releases":["1.0"]}' },
    ]);
  });

  it("ignores an account the client names: a user can't reach anyone else's", async () => {
    const { send, reached } = setup();
    const response = await send("/sync/pull", await sign({}), { [ACCOUNT_HEADER]: "user_bob" });
    expect(response.status).toBe(200);
    expect(reached.map((r) => [r.account, r.header])).toEqual([["user_alice", "user_alice"]]);
  });

  it("refuses tokens that aren't this instance's valid session tokens", async () => {
    const forged = await sign({}, { key: stranger.privateKey });
    const valid = await sign({});
    const [header, , signature] = valid.split(".");
    const cases: Record<string, string | null> = {
      "no token": null,
      "not a token": "abc",
      "another key": forged,
      "changed claims": `${header}.${encode({ iss: ISSUER, sub: "user_bob", exp: now() + 60 })}.${signature}`,
      "unsigned (alg none)": `${encode({ alg: "none" })}.${encode({ iss: ISSUER, sub: "user_bob", exp: now() + 60 })}.`,
      "header names another algorithm": await sign({}, { header: { alg: "HS256", typ: "JWT" } }),
      "other issuer": await sign({ iss: "https://someone-else.clerk.accounts.dev" }),
      expired: await sign({ iat: now() - 120, nbf: now() - 120, exp: now() - 60 }),
      "not yet valid": await sign({ nbf: now() + 60, exp: now() + 120 }),
      "no expiry": await sign({ exp: undefined }),
      "unfinished session": await sign({ sts: "pending" }),
      "JWT template (no session)": await sign({ sid: undefined, sts: undefined, v: undefined }),
      "other token version": await sign({ v: 3 }),
      "access token": await sign({}, { header: { alg: "RS256", typ: "at+jwt" } }),
      "unknown critical header": await sign(
        {},
        { header: { alg: "RS256", typ: "JWT", crit: ["x"] } as never },
      ),
      "unknown web origin": await sign({ azp: "https://evil.test" }),
      "odd account id": await sign({ sub: "../user_bob" }),
      "operator token": ADMIN_TOKEN,
    };
    for (const [name, token] of Object.entries(cases)) {
      const { send, reached } = setup();
      const response = await send("/sync/hello", token);
      expect([name, response.status]).toEqual([name, 401]);
      expect(await response.json()).toMatchObject({ error: { code: "unauthorized" } });
      expect([name, reached]).toEqual([name, []]);
    }
  });

  it("deletes only the signed-in user's own account, and only with a session token", async () => {
    const { send, reached } = setup();
    const response = await send(ACCOUNT_DELETE_PATH, await sign({}), {
      [ACCOUNT_HEADER]: "user_bob",
    });
    expect(response.status).toBe(200);
    expect(reached.map((r) => [r.account, r.header, r.auth])).toEqual([
      ["user_alice", "user_alice", null],
    ]);
    const refused: Record<string, string | null> = {
      "no token": null,
      "operator token": ADMIN_TOKEN,
      "access token": await sign({}, { header: { alg: "RS256", typ: "at+jwt" } }),
      expired: await sign({ iat: now() - 120, nbf: now() - 120, exp: now() - 60 }),
    };
    for (const [name, token] of Object.entries(refused)) {
      const attempt = setup();
      const answer = await attempt.send(ACCOUNT_DELETE_PATH, token, {
        [ACCOUNT_HEADER]: "user_bob",
      });
      expect([name, answer.status]).toEqual([name, 401]);
      expect([name, attempt.reached]).toEqual([name, []]);
    }
  });

  it("records consent only for the signed-in user, naming the session it came from", async () => {
    const { send, reached } = setup();
    const response = await send(CONSENT_PATH, await sign({ sid: "sess_phone" }), {
      [ACCOUNT_HEADER]: "user_bob",
      [CLIENT_HEADER]: "sess_forged",
    });
    expect(response.status).toBe(200);
    expect(reached.map((r) => [r.account, r.header, r.auth, r.client])).toEqual([
      ["user_alice", "user_alice", null, "sess_phone"],
    ]);
    // Sync requests carry no client: only the gate names one, and only where it is used.
    await send("/sync/hello", await sign({}), { [CLIENT_HEADER]: "sess_forged" });
    expect(reached[1]?.client).toBeUndefined();
    const refused: Record<string, string | null> = {
      "no token": null,
      "operator token": ADMIN_TOKEN,
      "access token": await sign({}, { header: { alg: "RS256", typ: "at+jwt" } }),
      expired: await sign({ iat: now() - 120, nbf: now() - 120, exp: now() - 60 }),
    };
    for (const [name, token] of Object.entries(refused)) {
      const attempt = setup();
      const answer = await attempt.send(CONSENT_PATH, token);
      expect([name, answer.status]).toEqual([name, 401]);
      expect([name, attempt.reached]).toEqual([name, []]);
    }
  });

  it("allows a web origin that is configured", async () => {
    const { send, reached } = setup({ CLERK_AUTHORIZED_PARTIES: "https://a.test, https://b.test" });
    expect((await send("/sync/hello", await sign({ azp: "https://b.test" }))).status).toBe(200);
    expect((await send("/sync/hello", await sign({ azp: "https://c.test" }))).status).toBe(401);
    expect(reached).toHaveLength(1);
  });

  it("tolerates a few seconds of clock difference", async () => {
    const t = 1_800_000_000;
    const config = { issuer: ISSUER, publicKeyPem: trusted.pem };
    const issued = await sign({ iat: t, nbf: t, exp: t + 60 });
    // Issued by a clock 3 seconds ahead: accepted. Expired 3 seconds ago: still accepted.
    expect(await verifySessionToken(issued, config, (t - 3) * 1000)).toEqual({
      account: "user_alice",
      session: "sess_1",
    });
    expect(await verifySessionToken(issued, config, (t + 63) * 1000)).toEqual({
      account: "user_alice",
      session: "sess_1",
    });
    expect(await verifySessionToken(issued, config, (t - 10) * 1000)).toBeNull();
    expect(await verifySessionToken(issued, config, (t + 70) * 1000)).toBeNull();
  });

  it("accepts the scheme name in any case", async () => {
    const { send } = setup();
    const token = await sign({});
    const response = await handleRequest(
      new Request("https://sync.test/sync/hello", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `bearer ${token}` },
        body: "{}",
      }),
      {
        ACCOUNTS: fakeAccounts().accounts,
        RESTORES: fakeMarkers().RESTORES,
        CLERK_ISSUER: ISSUER,
        CLERK_JWT_KEY: trusted.pem,
      },
    );
    expect(response.status).toBe(200);
    expect((await send("/sync/hello", token)).status).toBe(200);
  });

  it("can't reach the admin endpoints through a sync path", async () => {
    const { send, reached } = setup();
    for (const path of ["/sync/../admin/delete", "/sync/%2e%2e/admin/delete"]) {
      const response = await send(path, await sign({}), { "x-leve-account": "user_bob" });
      expect([path, response.status]).toEqual([path, 401]);
    }
    expect(reached).toEqual([]);
  });

  it("accepts either key while Clerk rotates, and still refuses any other", async () => {
    const { send, reached } = setup({ CLERK_JWT_KEY: rotating });
    expect((await send("/sync/hello", await sign({}))).status).toBe(200);
    expect((await send("/sync/hello", await sign({}, { key: incoming.privateKey }))).status).toBe(
      200,
    );
    expect((await send("/sync/hello", await sign({}, { key: stranger.privateKey }))).status).toBe(
      401,
    );
    // Claims signed for by the incoming key are still checked.
    const other = await sign(
      { iss: "https://someone-else.clerk.accounts.dev" },
      { key: incoming.privateKey },
    );
    expect((await send("/sync/hello", other)).status).toBe(401);
    expect(reached.map((r) => r.account)).toEqual(["user_alice", "user_alice"]);

    // Once the rotation is over and the outgoing key gone, its tokens are refused.
    const after = setup({ CLERK_JWT_KEY: incoming.pem });
    expect((await after.send("/sync/hello", await sign({}))).status).toBe(401);
    expect(
      (await after.send("/sync/hello", await sign({}, { key: incoming.privateKey }))).status,
    ).toBe(200);
  });

  it("is unavailable, not open, when sign-in isn't configured or its key is broken", async () => {
    const broken = "-----BEGIN PUBLIC KEY-----\nbm90IGEga2V5\n-----END PUBLIC KEY-----";
    for (const overrides of [
      { CLERK_JWT_KEY: undefined },
      { CLERK_ISSUER: undefined },
      { CLERK_JWT_KEY: broken },
      // One broken key among good ones makes the whole setting unusable, not half open.
      { CLERK_JWT_KEY: `${trusted.pem}\n${broken}` },
      // So does a second key cut short when pasted, or stray text between keys.
      { CLERK_JWT_KEY: `${trusted.pem}\n${incoming.pem.slice(0, 200)}` },
      { CLERK_JWT_KEY: `${trusted.pem}\nand then\n${incoming.pem}` },
    ]) {
      const { send, reached } = setup(overrides);
      expect((await send("/sync/hello", await sign({}))).status).toBe(503);
      expect(reached).toEqual([]);
    }
  });

  it("still requires JSON after signing in", async () => {
    const { send } = setup();
    const response = await send("/sync/push", await sign({}), { "content-type": "text/plain" });
    expect(response.status).toBe(400);
  });
});

describe("the operator's admin endpoints", () => {
  it("need the operator token and reach the named account", async () => {
    const { send, reached } = setup();
    const response = await send("/admin/stats", ADMIN_TOKEN, { [ACCOUNT_HEADER]: "user_bob" });
    expect(response.status).toBe(200);
    expect(reached.map((r) => [r.account, r.header, r.auth])).toEqual([
      ["user_bob", "user_bob", null],
    ]);
  });

  it("refuse a user's session token, a wrong token, and a missing account", async () => {
    const { send, reached } = setup();
    const asUser = await send("/admin/delete", await sign({}), { [ACCOUNT_HEADER]: "user_alice" });
    expect(asUser.status).toBe(401);
    const wrong = await send("/admin/stats", `${ADMIN_TOKEN}x`, { [ACCOUNT_HEADER]: "user_bob" });
    expect(wrong.status).toBe(401);
    expect((await send("/admin/stats", ADMIN_TOKEN)).status).toBe(400);
    expect(reached).toEqual([]);
  });

  it("take an operator token of any characters, as they always have", async () => {
    const spaced = "operator pass phrase with spaces and ümlauts 0123456789";
    const { send, reached } = setup({ ADMIN_TOKEN: spaced });
    expect((await send("/admin/stats", spaced, { [ACCOUNT_HEADER]: "user_alice" })).status).toBe(
      200,
    );
    expect(
      (await send("/admin/stats", "operator", { [ACCOUNT_HEADER]: "user_alice" })).status,
    ).toBe(401);
    expect(reached).toHaveLength(1);
  });

  it("are closed when no operator token, or a short one, is set", async () => {
    for (const token of [undefined, "short"]) {
      const { send, reached } = setup({ ADMIN_TOKEN: token });
      const response = await send("/admin/stats", token ?? "", { [ACCOUNT_HEADER]: "user_bob" });
      expect(response.status).toBe(401);
      expect(reached).toEqual([]);
    }
  });
});

describe("OpenAI's domain verification", () => {
  const challenge = "/.well-known/openai-apps-challenge";

  it("serves exactly the configured token as plain text, without signing in", async () => {
    const { send, reached } = setup({ OPENAI_APPS_CHALLENGE: " oai-challenge-0123abcd\n" });
    const response = await send(challenge, null, {}, "GET");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await response.text()).toBe("oai-challenge-0123abcd");
    expect((await send(challenge, null)).status).toBe(405);
    expect(reached).toEqual([]);
  });

  it("is not found when no token, or a blank one, is configured", async () => {
    for (const OPENAI_APPS_CHALLENGE of [undefined, "", "  \n"]) {
      const { send } = setup({ OPENAI_APPS_CHALLENGE });
      const response = await send(challenge, null, {}, "GET");
      expect(response.status, JSON.stringify(OPENAI_APPS_CHALLENGE)).toBe(404);
      expect(await response.text()).not.toContain("oai");
    }
  });
});

it("answers only POST to known paths", async () => {
  const { send, reached } = setup();
  expect((await send("/sync/hello", await sign({}), {}, "GET")).status).toBe(400);
  expect((await send("/other", await sign({}))).status).toBe(400);
  expect(reached).toEqual([]);
});

// ——— MCP ———

const RESOURCE = "https://sync.test/mcp";
const METADATA = "https://sync.test/.well-known/oauth-protected-resource/mcp";

/** An OAuth access token as Clerk issues it to an MCP client (RFC 9068). */
function signAccess(
  claims: Record<string, unknown> = {},
  {
    key = trusted.privateKey,
    header = { alg: "RS256", typ: "at+jwt" } as Record<string, unknown>,
  } = {},
) {
  return sign(
    {
      sid: undefined,
      sts: undefined,
      v: undefined,
      aud: [RESOURCE],
      client_id: "https://client.test/meta.json",
      scp: ["leve:read"],
      jti: "oat_1",
      ...claims,
    },
    { key, header: header as { alg: string; typ: string } },
  );
}

function mcpSetup(overrides: Partial<GateEnv> = {}) {
  const reached: { account: string; headers: Record<string, string>; body: string }[] = [];
  const env: GateEnv = {
    ACCOUNTS: {
      idFromName: (name: string) => ({ name }) as unknown as DurableObjectId,
      get: (id: DurableObjectId) =>
        ({
          fetch: async (request: Request) => {
            reached.push({
              account: (id as unknown as { name: string }).name,
              headers: Object.fromEntries(request.headers),
              body: await request.text(),
            });
            return new Response("{}", { headers: { "content-type": "application/json" } });
          },
        }) as unknown as DurableObjectStub,
    },
    RESTORES: fakeMarkers().RESTORES,
    CLERK_ISSUER: ISSUER,
    CLERK_JWT_KEY: trusted.pem,
    ADMIN_TOKEN,
    MCP_RESOURCE_URL: RESOURCE,
    ...overrides,
  };
  const send = (
    token: string | null,
    {
      path = "/mcp",
      headers = {},
      method = "POST",
    }: { path?: string; headers?: Record<string, string>; method?: string } = {},
  ) =>
    handleRequest(
      new Request(`https://sync.test${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          ...headers,
        },
        ...(method === "POST" ? { body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' } : {}),
      }),
      env,
    );
  return { send, reached, env };
}

describe("signing in to MCP", () => {
  it("reaches the token's user's account as an agent with its scopes, whatever the client names", async () => {
    const { send, reached } = mcpSetup();
    const response = await send(await signAccess({ sub: "user_alice" }), {
      headers: {
        [ACCOUNT_HEADER]: "user_bob",
        [CLIENT_HEADER]: "phone",
        [SCOPES_HEADER]: "leve:write",
        "X-Leve-Account": "user_carol",
      },
    });
    expect(response.status).toBe(200);
    expect(reached).toHaveLength(1);
    const [forwarded] = reached;
    expect(forwarded?.account).toBe("user_alice");
    expect(forwarded?.headers[ACCOUNT_HEADER]).toBe("user_alice");
    expect(decodeURIComponent(forwarded?.headers[CLIENT_HEADER] ?? "")).toBe(
      "https://client.test/meta.json",
    );
    expect(forwarded?.headers[SCOPES_HEADER]).toBe("leve:read");
    expect(forwarded?.headers.authorization).toBeUndefined();
    expect(forwarded?.body).toContain("tools/list");
  });

  it("accepts an access token from either key while Clerk rotates, but no session token", async () => {
    const { send, reached } = mcpSetup({ CLERK_JWT_KEY: rotating });
    expect((await send(await signAccess({}, { key: incoming.privateKey }))).status).toBe(200);
    expect((await send(await signAccess())).status).toBe(200);
    expect((await send(await signAccess({}, { key: stranger.privateKey }))).status).toBe(401);
    expect((await send(await sign({}, { key: incoming.privateKey }))).status).toBe(401);
    expect(reached).toHaveLength(2);
  });

  it("reads scopes from a space-separated scope claim too", async () => {
    const { send, reached } = mcpSetup();
    const token = await signAccess({ scp: undefined, scope: "profile leve:write" });
    expect((await send(token)).status).toBe(200);
    expect(reached[0]?.headers[SCOPES_HEADER]).toBe("leve:write");
  });

  it("forwards only exact Leve scopes and refuses other browser origins", async () => {
    const { send, reached } = mcpSetup();
    const token = await signAccess({ scp: ["leve:read", "profile leve:write"] });
    expect((await send(token, { headers: { origin: "https://other.test" } })).status).toBe(403);
    expect(reached).toEqual([]);
    expect((await send(token, { headers: { origin: new URL(RESOURCE).origin } })).status).toBe(200);
    expect(reached[0]?.headers[SCOPES_HEADER]).toBe("leve:read");
  });

  it("challenges a client without a token to sign in, naming the metadata and scope", async () => {
    const { send, reached } = mcpSetup();
    const response = await send(null);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      `Bearer scope="leve:read", resource_metadata="${METADATA}"`,
    );
    expect(reached).toEqual([]);
  });

  it("refuses tokens that aren't access tokens this instance issued for this server", async () => {
    const { send, reached } = mcpSetup();
    const valid = await signAccess();
    const [header, payload, signature] = valid.split(".");
    const refused = [
      // A phone's session token is not an MCP token.
      await sign({}),
      await sign({}, { header: { alg: "RS256", typ: "JWT" } }),
      // Issued for another resource, or for none.
      await signAccess({ aud: ["https://other.test/mcp"] }),
      await signAccess({ aud: "https://sync.test/mcp/" }),
      await signAccess({ aud: undefined }),
      await signAccess({ aud: [] }),
      // Wrong issuer, signer, time, type or algorithm.
      await signAccess({ iss: `${ISSUER}/` }),
      await signAccess({}, { key: stranger.privateKey }),
      await signAccess({ exp: now() - 60 }),
      await signAccess({ nbf: now() + 600 }),
      await signAccess({}, { header: { alg: "RS256", typ: "JWT" } }),
      await signAccess({}, { header: { alg: "RS256" } }),
      await signAccess({}, { header: { alg: "RS256", typ: { toString: null } } }),
      await signAccess({}, { header: { alg: "RS256", typ: "at+jwt", crit: ["x"] } }),
      `${encode({ alg: "none", typ: "at+jwt" })}.${payload}.`,
      `${encode({ alg: "HS256", typ: "at+jwt" })}.${payload}.${signature}`,
      `${header}.${payload}.${signature?.slice(0, -4)}AAAA`,
      // No client, an account id storage would refuse, malformed scopes.
      await signAccess({ client_id: undefined }),
      await signAccess({ client_id: "" }),
      await signAccess({ sub: "../user_bob" }),
      await signAccess({ scp: "leve:read" }),
      await signAccess({ scp: undefined, scope: ["leve:read"] }),
      "not-a-token",
    ];
    for (const token of refused) {
      const response = await send(token);
      expect(response.status, token).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe(
        `Bearer error="invalid_token", scope="leve:read", resource_metadata="${METADATA}"`,
      );
    }
    expect(reached).toEqual([]);
  });

  it("refuses a token without a Leve scope with a step-up challenge", async () => {
    const { send, reached } = mcpSetup();
    for (const scp of [[], ["profile", "email"], ["leve:reader"]]) {
      const response = await send(await signAccess({ scp }));
      expect(response.status).toBe(403);
      expect(response.headers.get("www-authenticate")).toBe(
        `Bearer error="insufficient_scope", scope="leve:read", resource_metadata="${METADATA}"`,
      );
    }
    expect(reached).toEqual([]);
    // Writing includes reading.
    expect((await send(await signAccess({ scp: ["leve:write"] }))).status).toBe(200);
  });

  it("keeps sync for phones: an MCP access token can't sync", async () => {
    const { send, reached } = mcpSetup();
    const response = await send(await signAccess(), { path: "/sync/hello" });
    expect(response.status).toBe(401);
    expect(reached).toEqual([]);
  });

  it("publishes where to sign in and which scopes exist", async () => {
    const { send } = mcpSetup();
    for (const path of [
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource",
    ]) {
      const response = await send(null, { path, method: "GET" });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        resource: RESOURCE,
        authorization_servers: [ISSUER],
        scopes_supported: ["leve:read", "leve:write"],
        bearer_methods_supported: ["header"],
        resource_name: "Leve",
      });
    }
  });

  it("is off, and sync unaffected, without a resource URL or with a bad one", async () => {
    for (const MCP_RESOURCE_URL of [
      undefined,
      "",
      "http://sync.test/mcp",
      "https://sync.test/",
      "https://sync.test/mcp#x",
      "not a url",
    ]) {
      const { send, reached } = mcpSetup({ MCP_RESOURCE_URL });
      expect((await send(await signAccess())).status, String(MCP_RESOURCE_URL)).toBe(503);
      const metadata = await send(null, {
        path: "/.well-known/oauth-protected-resource/mcp",
        method: "GET",
      });
      expect(metadata.status).toBe(503);
      expect(reached).toEqual([]);
      expect((await send(await sign({}), { path: "/sync/hello" })).status).toBe(200);
    }
  });

  it("is unavailable, not open, when the key is broken or sign-in isn't configured", async () => {
    const broken = "-----BEGIN PUBLIC KEY-----\nbm90IGEga2V5\n-----END PUBLIC KEY-----";
    for (const overrides of [
      { CLERK_JWT_KEY: broken },
      { CLERK_JWT_KEY: undefined },
      { CLERK_ISSUER: undefined },
    ]) {
      const { send, reached } = mcpSetup(overrides);
      expect((await send(await signAccess())).status).toBe(503);
      expect(reached).toEqual([]);
    }
  });
});

// ——— Rate limits ———

/** A rate limiting binding that allows `allowance` requests per key, recording each key asked. */
function fakeLimiter(allowance: number): { limiter: RateLimiter; keys: string[] } {
  const counts = new Map<string, number>();
  const keys: string[] = [];
  return {
    keys,
    limiter: {
      limit: async ({ key }) => {
        keys.push(key);
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        return { success: count <= allowance };
      },
    },
  };
}

async function expectTooMany(response: Response) {
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe(String(RETRY_AFTER_SECONDS));
  const body = await response.json();
  // Every app build knows this answer: a server that is briefly unavailable.
  expect(validate(errorResponseSchema, body)).toEqual([]);
  expect(body).toMatchObject({ error: { code: "unavailable" } });
}

describe("rate limits", () => {
  it("answers 429 with Retry-After once an account used its allowance, whichever session asks", async () => {
    const accounts = fakeLimiter(2);
    const addresses = fakeLimiter(30);
    const { send, reached } = setup({
      ACCOUNT_RATE_LIMIT: accounts.limiter,
      IP_RATE_LIMIT: addresses.limiter,
    });
    const phone = await sign({ sid: "sess_phone" });
    const tablet = await sign({ sid: "sess_tablet" });
    expect((await send("/sync/hello", phone)).status).toBe(200);
    expect((await send("/sync/pull", tablet)).status).toBe(200);
    // A third request from either session is one too many for the account.
    await expectTooMany(await send("/sync/push", phone));
    await expectTooMany(await send("/sync/push", await sign({ sid: "sess_new" })));
    expect(reached).toHaveLength(2);
    // Keyed on the account, never the token, and signed-in requests leave the address alone.
    expect(new Set(accounts.keys)).toEqual(new Set(["user_alice"]));
    expect(addresses.keys).toEqual([]);
    // Another account has its own allowance.
    expect((await send("/sync/hello", await sign({ sub: "user_bob" }))).status).toBe(200);
    expect(reached.at(-1)?.account).toBe("user_bob");
  });

  it("counts an account's MCP requests apart from its phones' sync", async () => {
    const accounts = fakeLimiter(1);
    const { send, reached } = mcpSetup({ ACCOUNT_RATE_LIMIT: accounts.limiter });
    expect((await send(await signAccess({ sub: "user_alice" }))).status).toBe(200);
    await expectTooMany(await send(await signAccess({ sub: "user_alice", jti: "oat_2" })));
    // A looping agent has used up its allowance; the phone still syncs.
    const phone = await sign({ sub: "user_alice" });
    expect((await send(phone, { path: "/sync/hello" })).status).toBe(200);
    await expectTooMany(await send(phone, { path: "/sync/pull" }));
    expect(reached.map((r) => r.account)).toEqual(["user_alice", "user_alice"]);
    expect(accounts.keys).toEqual(["mcp:user_alice", "mcp:user_alice", "user_alice", "user_alice"]);
  });

  it("limits requests without a readable token by address, and other refusals far more loosely", async () => {
    const accounts = fakeLimiter(120);
    const addresses = fakeLimiter(2);
    const publics = fakeLimiter(3);
    const { send, reached } = setup({
      ACCOUNT_RATE_LIMIT: accounts.limiter,
      IP_RATE_LIMIT: addresses.limiter,
      PUBLIC_RATE_LIMIT: publics.limiter,
    });
    const from = (ip: string) => ({ "cf-connecting-ip": ip });
    // Without a readable token: 30 a minute (here 2) per address, before any signature check.
    expect((await send("/sync/hello", null, from("203.0.113.7"))).status).toBe(401);
    expect((await send("/sync/hello", "not-a-jwt", from("203.0.113.7"))).status).toBe(401);
    await expectTooMany(await send("/sync/hello", null, from("203.0.113.7")));
    // A refused readable token (expired) and an unknown endpoint use the looser allowance.
    const stale = await sign({ exp: now() - 600, iat: now() - 660, nbf: now() - 665 });
    expect((await send("/sync/hello", stale, from("203.0.113.7"))).status).toBe(401);
    expect((await send("/unknown", await sign({}), from("203.0.113.7"))).status).toBe(400);
    expect((await send("/sync/hello", stale, from("203.0.113.7"))).status).toBe(401);
    await expectTooMany(await send("/sync/hello", stale, from("203.0.113.7")));
    // Another address still gets its answer, and a signed-in phone at the first one still syncs.
    expect((await send("/sync/hello", stale, from("198.51.100.4"))).status).toBe(401);
    expect((await send("/sync/hello", await sign({}), from("203.0.113.7"))).status).toBe(200);
    expect(reached.map((r) => r.account)).toEqual(["user_alice"]);
    expect(addresses.keys).toEqual(["203.0.113.7", "203.0.113.7", "203.0.113.7"]);
    expect(publics.keys.filter((key) => !key.startsWith("session:"))).toEqual([
      "203.0.113.7",
      "203.0.113.7",
      "203.0.113.7",
      "203.0.113.7",
      "198.51.100.4",
    ]);
    // The one signed-in request counts for its own session, not for the address.
    expect(publics.keys.filter((key) => key.startsWith("session:"))).toEqual([
      "session:user_alice:sess_1",
    ]);
  });

  it("turns away requests without a readable token before checking any signature", async () => {
    const addresses = fakeLimiter(0);
    const accounts = fakeLimiter(120);
    const { send, reached, env } = setup({
      IP_RATE_LIMIT: addresses.limiter,
      ACCOUNT_RATE_LIMIT: accounts.limiter,
    });
    // Counts every look at the instance's key, which verifying a token needs.
    let keyReads = 0;
    Object.defineProperty(env, "CLERK_JWT_KEY", {
      get: () => {
        keyReads += 1;
        return trusted.pem;
      },
    });
    const from = { "cf-connecting-ip": "203.0.113.50" };
    for (const token of [null, "not-a-jwt", "a.b", "e30.e30.%%%", "bm90.anNvbg.c2ln"]) {
      await expectTooMany(await send("/sync/push", token, from));
    }
    expect(keyReads).toBe(0);
    // A real token still goes by its account, whatever its address has used up.
    expect((await send("/sync/hello", await sign({}), from)).status).toBe(200);
    expect(keyReads).toBeGreaterThan(0);
    expect(accounts.keys).toEqual(["user_alice"]);
    expect(reached.map((r) => r.account)).toEqual(["user_alice"]);
  });

  it("limits deleting an account on its own, which sync and MCP never use up", async () => {
    const accounts = fakeLimiter(0);
    const deletions = fakeLimiter(5);
    const addresses = fakeLimiter(1);
    const { send, reached } = setup({
      ACCOUNT_RATE_LIMIT: accounts.limiter,
      DELETE_RATE_LIMIT: deletions.limiter,
      IP_RATE_LIMIT: addresses.limiter,
    });
    const from = { "cf-connecting-ip": "203.0.113.60" };
    // Phones and agents have used up the account's allowance: sync waits, deletion doesn't.
    await expectTooMany(await send("/sync/hello", await sign({}), from));
    // A client that loops deletion with a valid token gets five a minute through, then 429.
    const answers: number[] = [];
    for (let i = 0; i < 8; i++) {
      answers.push((await send(ACCOUNT_DELETE_PATH, await sign({}), from)).status);
    }
    expect(answers).toEqual([200, 200, 200, 200, 200, 429, 429, 429]);
    expect(reached).toHaveLength(5);
    expect(new Set(deletions.keys)).toEqual(new Set(["delete:user_alice"]));
    expect(accounts.keys).toEqual(["user_alice"]);
    // Another account deletes under its own allowance.
    expect((await send(ACCOUNT_DELETE_PATH, await sign({ sub: "user_bob" }), from)).status).toBe(
      200,
    );
    // Without a readable token, deletion counts against the address first.
    expect((await send(ACCOUNT_DELETE_PATH, null, from)).status).toBe(401);
    await expectTooMany(await send(ACCOUNT_DELETE_PATH, "not-a-jwt", from));
    expect(addresses.keys).toEqual(["203.0.113.60", "203.0.113.60"]);
  });

  it("keeps an MCP client's sign-in challenge a 401 when its address used up the tokenless allowance", async () => {
    const addresses = fakeLimiter(0);
    const publics = fakeLimiter(600);
    const { send } = mcpSetup({
      IP_RATE_LIMIT: addresses.limiter,
      PUBLIC_RATE_LIMIT: publics.limiter,
    });
    const headers = { "cf-connecting-ip": "203.0.113.9" };
    // Many connectors behind one address, which phones' tokenless requests used up. A new
    // connector's first request has no token; its answer is the sign-in challenge.
    const probe = await send(null, { headers });
    expect(probe.status).toBe(401);
    expect(probe.headers.get("www-authenticate")).toContain(METADATA);
    expect(addresses.keys).toEqual([]);
    // Discovery and an expired access token still get their answers, so the client signs in again.
    const metadata = await send(null, {
      path: "/.well-known/oauth-protected-resource/mcp",
      method: "GET",
      headers,
    });
    expect(metadata.status).toBe(200);
    const expired = await signAccess({ exp: now() - 600, iat: now() - 660, nbf: now() - 665 });
    const refused = await send(expired, { headers });
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toContain('error="invalid_token"');
    expect(refused.headers.get("www-authenticate")).toContain(METADATA);
    expect(publics.keys).toEqual(["203.0.113.9", "203.0.113.9", "203.0.113.9"]);
    // The higher limit still bounds them.
    const busy = mcpSetup({ PUBLIC_RATE_LIMIT: fakeLimiter(1).limiter });
    expect((await busy.send(null, { headers })).status).toBe(401);
    await expectTooMany(await busy.send(null, { headers }));
  });

  it("limits recording consent on its own, which sync never uses up", async () => {
    const accounts = fakeLimiter(0);
    const actions = fakeLimiter(5);
    const addresses = fakeLimiter(1);
    const { send, reached } = setup({
      ACCOUNT_RATE_LIMIT: accounts.limiter,
      DELETE_RATE_LIMIT: actions.limiter,
      IP_RATE_LIMIT: addresses.limiter,
    });
    const from = { "cf-connecting-ip": "203.0.113.70" };
    await expectTooMany(await send("/sync/hello", await sign({}), from));
    const answers: number[] = [];
    for (let i = 0; i < 7; i++) {
      answers.push((await send(CONSENT_PATH, await sign({}), from)).status);
    }
    expect(answers).toEqual([200, 200, 200, 200, 200, 429, 429]);
    expect(reached).toHaveLength(5);
    expect(new Set(actions.keys)).toEqual(new Set(["consent:user_alice"]));
    // The session the consent came from reaches the account, as before.
    expect(reached[0]?.header).toBe("user_alice");
    // Without a readable token, consent counts against the address first.
    expect((await send(CONSENT_PATH, null, from)).status).toBe(401);
    await expectTooMany(await send(CONSENT_PATH, "not-a-jwt", from));
    expect(addresses.keys).toEqual(["203.0.113.70", "203.0.113.70"]);
  });

  it("lets the operator through, and every request when a limiter fails", async () => {
    const accounts = fakeLimiter(0);
    const { send, reached } = setup({ ACCOUNT_RATE_LIMIT: accounts.limiter });
    const response = await send("/admin/stats", ADMIN_TOKEN, { [ACCOUNT_HEADER]: "user_alice" });
    expect(response.status).toBe(200);
    expect(accounts.keys).toEqual([]);

    const broken: RateLimiter = {
      limit: async () => {
        throw new Error("binding unavailable");
      },
    };
    const failing = setup({ ACCOUNT_RATE_LIMIT: broken, IP_RATE_LIMIT: broken });
    expect((await failing.send("/sync/hello", await sign({}))).status).toBe(200);
    expect((await failing.send("/sync/hello", null)).status).toBe(401);
    expect(reached.map((r) => r.account)).toEqual(["user_alice"]);
  });

  it("limits nothing without the bindings, as before", async () => {
    const { send, reached } = setup();
    for (let i = 0; i < 5; i++)
      expect((await send("/sync/hello", await sign({}))).status).toBe(200);
    expect(reached).toHaveLength(5);
  });
});

// ——— Phones' own keys ———

describe("a phone's own key", () => {
  const ADD = "/account/phones/add";
  const LIST = "/account/phones/list";
  const SIGN_OUT = "/account/phones/sign-out";
  type Env = ReturnType<typeof setup>;
  type Added = { account: string; phone: string; key: string };

  const json = async (response: Response) => (await response.json()) as Record<string, unknown>;
  const statuses = async (responses: Promise<Response>[]) =>
    (await Promise.all(responses)).map(({ status }) => status);
  /** Signs a phone in with Clerk and trades that for a key. */
  async function addPhone(env: Env, claims: Record<string, unknown> = {}, name = "Alice's iPhone") {
    const response = await env.send(ADD, await sign(claims), {}, "POST", {
      name,
      model: "iPhone 17 Pro",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return (await response.json()) as Added;
  }
  /** `key` with its secret swapped for another of the same shape. */
  const otherSecret = (key: string) => `${key.slice(0, -43)}${"A".repeat(43)}`;

  it("signs syncs in to the account that got it, whatever the client names", async () => {
    const env = setup();
    const { account, key } = await addPhone(env, { sub: "user_alice" });
    expect(account).toBe("user_alice");
    expect(env.reached).toEqual([]);
    for (const path of ["/sync/hello", "/sync/push", "/sync/pull"]) {
      const response = await env.send(path, key, { [ACCOUNT_HEADER]: "user_bob" });
      expect([path, response.status]).toEqual([path, 200]);
    }
    // The key itself goes no further than the gate.
    expect(env.reached.map((r) => [r.account, r.header, r.auth])).toEqual(
      Array(3).fill(["user_alice", "user_alice", null]),
    );
  });

  it("reaches no other account: neither with a changed account nor with another phone's id", async () => {
    const env = setup();
    const alice = await addPhone(env, { sub: "user_alice", sid: "sess_a" });
    const bob = await addPhone(env, { sub: "user_bob", sid: "sess_b" });
    const [version, , , secret] = alice.key.split(".");
    for (const key of [
      `${version}.user_bob.${alice.phone}.${secret}`,
      `${version}.user_bob.${bob.phone}.${secret}`,
      `${version}.user_carol.${alice.phone}.${secret}`,
      `${version}.user_alice.${bob.phone}.${secret}`,
      otherSecret(alice.key),
      `${alice.key}A`,
      alice.key.slice(0, -1),
    ]) {
      for (const path of ["/sync/pull", CONSENT_PATH, LIST, SIGN_OUT]) {
        expect((await env.send(path, key)).status, `${path} ${key}`).toBe(401);
      }
    }
    expect(env.reached).toEqual([]);
  });

  it("can't delete the account, make another key, or reach MCP or the operator's endpoints", async () => {
    const env = setup({ MCP_RESOURCE_URL: "https://sync.test/mcp" });
    const { key } = await addPhone(env);
    for (const path of [ACCOUNT_DELETE_PATH, ADD, "/mcp", "/admin/export"]) {
      const response = await env.send(path, key, { [ACCOUNT_HEADER]: "user_alice" }, "POST", {
        name: "x",
      });
      expect([path, response.status]).toEqual([path, 401]);
    }
    expect(env.reached).toEqual([]);
  });

  it("is only given for a valid Clerk session", async () => {
    const env = setup();
    for (const token of [
      null,
      "not-a-jwt",
      ADMIN_TOKEN,
      await sign({}, { key: stranger.privateKey }),
      await sign({ iat: now() - 120, nbf: now() - 120, exp: now() - 60 }),
      await sign({ sts: "pending" }),
      await signAccess(),
    ]) {
      expect((await env.send(ADD, token, {}, "POST", { name: "x" })).status).toBe(401);
    }
    expect(env.markers.size).toBe(0);
  });

  it("lists the account's phones to a key, marking the one asking, and to no Clerk session", async () => {
    const env = setup();
    const one = await addPhone(env, { sid: "sess_1" }, "Alice's\u0007 iPhone");
    const two = await addPhone(env, { sid: "sess_2" }, "");
    await addPhone(env, { sub: "user_bob", sid: "sess_3" });
    const response = await env.send(LIST, two.key);
    expect(response.status).toBe(200);
    const { phones } = (await json(response)) as { phones: Record<string, unknown>[] };
    expect(phones).toHaveLength(2);
    expect(phones.find(({ id }) => id === one.phone)).toMatchObject({
      name: "Alice's iPhone",
      model: "iPhone 17 Pro",
      current: false,
    });
    expect(phones.find(({ id }) => id === two.phone)).toMatchObject({
      name: "Phone",
      current: true,
    });
    expect(JSON.stringify(phones)).not.toMatch(/sess_|hash/i);
    expect(await statuses([env.send(LIST, await sign({})), env.send(LIST, null)])).toEqual([
      401, 401,
    ]);
  });

  it("signs out another phone at once: neither its key nor its old Clerk session works again", async () => {
    const env = setup();
    const lost = await addPhone(env, { sid: "sess_lost" });
    const kept = await addPhone(env, { sid: "sess_kept" });
    const response = await env.send(SIGN_OUT, kept.key, {}, "POST", { phone: lost.phone });
    expect([response.status, await json(response)]).toEqual([200, { signedOut: true }]);

    const session = await sign({ sid: "sess_lost" });
    expect(
      await statuses([
        env.send("/sync/pull", lost.key),
        env.send(LIST, lost.key),
        env.send("/sync/pull", session),
        env.send(CONSENT_PATH, session),
        env.send(ACCOUNT_DELETE_PATH, session),
        env.send(ADD, session, {}, "POST", { name: "x" }),
      ]),
    ).toEqual([401, 401, 401, 401, 401, 401]);
    expect(env.reached).toEqual([]);
    // The other phone, and a Clerk session that never had a key, go on.
    expect((await env.send("/sync/pull", kept.key)).status).toBe(200);
    expect((await env.send("/sync/pull", await sign({ sid: "sess_older_app" }))).status).toBe(200);
    // Repeating it, after a lost answer, is fine.
    expect((await env.send(SIGN_OUT, kept.key, {}, "POST", { phone: lost.phone })).status).toBe(
      200,
    );
  });

  it("signs itself out, and only phones of its own account", async () => {
    const env = setup();
    const alice = await addPhone(env, { sub: "user_alice", sid: "sess_a" });
    const bob = await addPhone(env, { sub: "user_bob", sid: "sess_b" });
    await env.send(SIGN_OUT, alice.key, {}, "POST", { phone: bob.phone });
    expect((await env.send("/sync/pull", bob.key)).status).toBe(200);
    for (const body of [{}, null, { phone: 1 }, { phone: "../x" }]) {
      expect((await env.send(SIGN_OUT, alice.key, {}, "POST", body)).status).toBe(400);
    }
    expect((await env.send(SIGN_OUT, alice.key, {}, "POST", { phone: alice.phone })).status).toBe(
      200,
    );
    expect((await env.send("/sync/pull", alice.key)).status).toBe(401);
  });

  it("records consent with the Clerk session the phone signed in with", async () => {
    const env = setup();
    const { key } = await addPhone(env, { sid: "sess_phone" });
    const response = await env.send(CONSENT_PATH, key, { [CLIENT_HEADER]: "sess_forged" });
    expect(response.status).toBe(200);
    expect(env.reached.map((r) => [r.account, r.client])).toEqual([["user_alice", "sess_phone"]]);
  });

  it("hears that the account was deleted, from every endpoint a key can use", async () => {
    const env = setup();
    const { key } = await addPhone(env);
    await env.markers.get("user_alice")?.markDeleted();
    for (const path of ["/sync/pull", CONSENT_PATH, LIST, SIGN_OUT]) {
      const response = await env.send(path, key);
      expect([path, response.status]).toEqual([path, 410]);
      expect(await json(response)).toMatchObject({ error: { code: "account_deleted" } });
    }
    const again = await env.send(ADD, await sign({ sid: "sess_new" }), {}, "POST", { name: "x" });
    expect(again.status).toBe(410);
    expect(env.reached).toEqual([]);
  });

  it("waits, and signs nobody out, while the operator pauses keys or a setting is unreadable", async () => {
    const env = setup();
    const { key } = await addPhone(env);
    for (const overrides of [
      { PHONE_KEYS: "off" },
      { PHONE_KEYS_NOT_BEFORE: "soon" },
      // Taking Clerk's settings away still stops all sync.
      { CLERK_JWT_KEY: "" },
      { CLERK_ISSUER: "" },
    ]) {
      const before = { ...env.env };
      Object.assign(env.env, overrides);
      expect((await env.send("/sync/pull", key)).status, JSON.stringify(overrides)).toBe(503);
      expect((await env.send(ADD, await sign({}), {}, "POST", { name: "x" })).status).toBe(503);
      Object.assign(env.env, { PHONE_KEYS: "", PHONE_KEYS_NOT_BEFORE: "" }, before);
    }
    expect(env.reached).toEqual([]);
    expect((await env.send("/sync/pull", key)).status).toBe(200);
  });

  it("is refused once the operator refuses keys made until now", async () => {
    const env = setup();
    const { key } = await addPhone(env);
    env.env.PHONE_KEYS_NOT_BEFORE = new Date(Date.now() + 60_000).toISOString();
    expect((await env.send("/sync/pull", key)).status).toBe(401);
    env.env.PHONE_KEYS_NOT_BEFORE = new Date(Date.now() - 60_000).toISOString();
    expect((await env.send("/sync/pull", key)).status).toBe(200);
  });

  it("is unavailable, not open and not refused, while the marker can't be asked", async () => {
    const env = setup();
    const { key } = await addPhone(env);
    const { RESTORES } = env.env;
    env.env.RESTORES = {
      ...RESTORES,
      get: () => {
        throw new Error("the marker object was reset");
      },
    };
    const session = await sign({});
    expect(
      await statuses([
        env.send("/sync/pull", key),
        env.send("/sync/pull", session),
        env.send(LIST, key),
        env.send(ADD, session, {}, "POST", { name: "x" }),
      ]),
    ).toEqual([503, 503, 503, 503]);
    expect(env.reached).toEqual([]);
  });

  /** Counts the calls to the accounts' marker objects. */
  function countMarkerCalls(env: Env) {
    const calls: string[] = [];
    const { RESTORES } = env.env;
    env.env.RESTORES = {
      ...RESTORES,
      get: (id) => {
        calls.push((id as unknown as { name: string }).name);
        return RESTORES.get(id);
      },
    };
    return calls;
  }

  it("asks no marker object once an address or a Clerk session is over its limit", async () => {
    const accounts = fakeLimiter(2);
    const publics = fakeLimiter(5);
    const env = setup();
    const { key } = await addPhone(env);
    Object.assign(env.env, {
      ACCOUNT_RATE_LIMIT: accounts.limiter,
      IP_RATE_LIMIT: fakeLimiter(0).limiter,
      PUBLIC_RATE_LIMIT: publics.limiter,
    });
    const calls = countMarkerCalls(env);
    const thief = { "cf-connecting-ip": "203.0.113.80" };
    // Made-up keys, for one account or many.
    for (let i = 0; i < 20; i++) {
      const forged = otherSecret(key).replace("user_alice", i % 2 ? "user_alice" : `user_${i}`);
      const { status } = await env.send("/sync/pull", forged, thief);
      expect([i, status]).toEqual([i, i < 5 ? 401 : 429]);
    }
    expect(calls).toHaveLength(5);
    // They use up nothing of the account's, whose phone syncs from its own address.
    expect(accounts.keys).toEqual([]);
    const home = { "cf-connecting-ip": "198.51.100.9" };
    expect((await env.send("/sync/pull", key, home)).status).toBe(200);
    expect((await env.send("/sync/pull", key, home)).status).toBe(200);
    await expectTooMany(await env.send("/sync/pull", key, home));
    expect(new Set(accounts.keys)).toEqual(new Set(["user_alice"]));
    // Nor does one Clerk session ask it without end.
    calls.length = 0;
    for (let i = 0; i < 20; i++) await env.send("/sync/pull", await sign({}), home);
    expect(calls).toHaveLength(5);
  });

  it("can still be signed out while it syncs without end", async () => {
    const accounts = fakeLimiter(3);
    const env = setup();
    const stolen = await addPhone(env, { sid: "sess_stolen" });
    env.env.ACCOUNT_RATE_LIMIT = accounts.limiter;
    for (let i = 0; i < 5; i++) await env.send("/sync/pull", stolen.key);
    for (let i = 0; i < 5; i++) await env.send(LIST, stolen.key);
    await expectTooMany(await env.send("/sync/pull", stolen.key));
    await expectTooMany(await env.send(LIST, stolen.key));
    // The owner signs in on another phone and removes it.
    const owner = await addPhone(env, { sid: "sess_owner" });
    expect((await env.send(LIST, owner.key)).status).toBe(200);
    expect((await env.send(SIGN_OUT, owner.key, {}, "POST", { phone: stolen.phone })).status).toBe(
      200,
    );
  });

  it("uses up none of the account's allowances once signed out, with its Clerk session either", async () => {
    const env = setup();
    const removed = await addPhone(env, { sid: "sess_removed" });
    const owner = await addPhone(env, { sid: "sess_owner" });
    await env.send(SIGN_OUT, owner.key, {}, "POST", { phone: removed.phone });
    env.env.ACCOUNT_RATE_LIMIT = fakeLimiter(3).limiter;
    env.env.DELETE_RATE_LIMIT = fakeLimiter(3).limiter;
    const session = await sign({ sid: "sess_removed" });
    for (let i = 0; i < 5; i++) {
      for (const path of ["/sync/pull", CONSENT_PATH, ACCOUNT_DELETE_PATH]) {
        expect((await env.send(path, session)).status).toBe(401);
      }
      expect((await env.send("/sync/pull", removed.key)).status).toBe(401);
    }
    expect((await env.send("/sync/pull", owner.key)).status).toBe(200);
    expect((await env.send(CONSENT_PATH, owner.key)).status).toBe(200);
    const fresh = await sign({ sid: "sess_fresh" });
    expect((await env.send(ACCOUNT_DELETE_PATH, fresh)).status).toBe(200);
  });

  it("stops reading a body past the size limit, whether or not it says how long it is", async () => {
    const env = setup();
    const { key } = await addPhone(env);
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(new Uint8Array(256 * 1024));
      },
    });
    const response = await handleRequest(
      new Request("https://sync.test/sync/push", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: endless,
        duplex: "half",
      } as RequestInit),
      env.env,
    );
    expect(response.status).toBe(400);
    expect(sent).toBeLessThan(10);
    expect(env.reached).toEqual([]);
  });

  /** A push of 2 MiB that counts how often more of it is asked for. */
  function hugePush(env: Env, token: string) {
    const pulls = { count: 0 };
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls.count += 1;
          controller.enqueue(new Uint8Array(256 * 1024));
          if (pulls.count === 8) controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const response = handleRequest(
      new Request("https://sync.test/sync/push", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body,
        duplex: "half",
      } as RequestInit),
      env.env,
    );
    return { response, pulls };
  }

  it("reads nothing of a body from a phone that isn't signed in or is over its limit", async () => {
    const env = setup();
    const owner = await addPhone(env, { sid: "sess_owner" });
    const removed = await addPhone(env, { sid: "sess_removed" });
    await env.send(SIGN_OUT, owner.key, {}, "POST", { phone: removed.phone });
    const refused = async (token: string, status: number) => {
      const { response, pulls } = hugePush(env, token);
      expect([(await response).status, pulls.count]).toEqual([status, 0]);
    };
    await refused(otherSecret(owner.key), 401);
    await refused(removed.key, 401);
    await refused(await sign({ sid: "sess_removed" }), 401);
    env.env.ACCOUNT_RATE_LIMIT = fakeLimiter(0).limiter;
    await refused(owner.key, 429);
    await refused(await sign({ sid: "sess_owner" }), 429);
  });

  it("counts requests whose body is refused as too large", async () => {
    for (const binding of ["ACCOUNT_RATE_LIMIT", "PUBLIC_RATE_LIMIT"] as const) {
      const env = setup();
      const { key } = await addPhone(env);
      for (const token of [key, await sign({})]) {
        env.env[binding] = fakeLimiter(2).limiter;
        const answers = [];
        for (let i = 0; i < 4; i++) answers.push((await hugePush(env, token).response).status);
        expect(answers).toEqual([400, 400, 429, 429]);
      }
    }
  });

  it("does nothing more for a phone signed out while its request was still arriving", async () => {
    const env = setup();
    const stolen = await addPhone(env, { sid: "sess_stolen" });
    const owner = await addPhone(env, { sid: "sess_owner" });
    /** Sends everything but the body, which comes once `finish` is called. */
    const hold = (path: string, token: string, body: unknown) => {
      let finish = () => {};
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          finish = () => {
            controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));
            controller.close();
          };
        },
      });
      const response = handleRequest(
        new Request(`https://sync.test${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: stream,
          duplex: "half",
        } as RequestInit),
        env.env,
      );
      return { response, finish };
    };
    const session = await sign({ sid: "sess_stolen" });
    const held = [
      hold(LIST, stolen.key, {}),
      hold(SIGN_OUT, stolen.key, { phone: owner.phone }),
      hold("/sync/push", stolen.key, {}),
      hold(CONSENT_PATH, stolen.key, {}),
      hold("/sync/push", session, {}),
      hold(ADD, session, { name: "x" }),
      hold(ACCOUNT_DELETE_PATH, session, {}),
    ];
    // Long enough for each to be let in as far as it gets without its body.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await env.send(SIGN_OUT, owner.key, {}, "POST", { phone: stolen.phone })).status).toBe(
      200,
    );
    for (const { finish } of held) finish();
    expect(await statuses(held.map(({ response }) => response))).toEqual(Array(7).fill(401));
    expect(env.reached).toEqual([]);
    expect((await env.send("/sync/pull", owner.key)).status).toBe(200);
  });

  it("is stored nowhere, only its hash", async () => {
    const env = setup();
    const entries = new Map<string, unknown>();
    const marker = new RestoreMarker({ storage: fakeKeyValues(entries) } as never, {} as never);
    env.markers.set("user_alice", marker);
    const { key } = await addPhone(env);
    expect((await env.send("/sync/pull", key)).status).toBe(200);
    expect(entries.size).toBeGreaterThan(0);
    expect(JSON.stringify([...entries])).not.toContain(key.slice(-43));
  });
});
