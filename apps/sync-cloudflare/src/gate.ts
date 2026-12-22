// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { RATE_LIMITED_STATUS } from "@leve/contract";
import { allows, authenticateBearer, bearerToken, errorReply, SCOPES } from "@leve/sync/server";
import { clerkAgents } from "./access-token.ts";
import { parseBody, readBodyBytes, syncResponse } from "./account-db.ts";
import { CONSENT_PATH } from "./consent.ts";
import {
  addPhone,
  hashPhoneSecret,
  type KeyCheck,
  listPhones,
  PHONE_ADD_PATH,
  PHONE_LIST_PATH,
  PHONE_SIGN_OUT_PATH,
  type PhoneKeySettings,
  type PhoneRegistry,
  parsePhoneKey,
  phoneKeysFrom,
  refusal,
  signOutPhone,
} from "./phones.ts";
import { clerkSessions } from "./session-token.ts";

/** Names the account inside the Worker. Set by the gate, never taken from the client. */
export const ACCOUNT_HEADER = "x-leve-account";
/**
 * The signed-in client: for MCP requests, the agent (with its scopes); for a phone recording its
 * consent, its Clerk session. Set by the gate, never taken from the client.
 */
export const CLIENT_HEADER = "x-leve-client";
export const SCOPES_HEADER = "x-leve-scopes";
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A Workers rate limiting binding (`ratelimits` in wrangler.jsonc). */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/**
 * How long a client that asked too often waits before asking again, in seconds: the limiters'
 * whole period, so the window has passed by then.
 */
export const RETRY_AFTER_SECONDS = 60;

/** What the gate needs from the Worker's environment. */
export interface GateEnv extends PhoneKeySettings {
  ACCOUNTS: Pick<DurableObjectNamespace, "idFromName" | "get">;
  /** The accounts' marker objects, which hold the phones signed in to each (see phones.ts). */
  RESTORES: {
    idFromName(name: string): DurableObjectId;
    get(id: DurableObjectId): PhoneRegistry;
  };
  /** The Clerk instance's Frontend API URL. */
  CLERK_ISSUER?: string;
  /** The Clerk instance's PEM public key, or several one after another. */
  CLERK_JWT_KEY?: string;
  /** Comma-separated origins allowed to ask for tokens, for a web client. */
  CLERK_AUTHORIZED_PARTIES?: string;
  /** The operator's token for the admin endpoints, at least 32 characters. Without it they are closed. */
  ADMIN_TOKEN?: string;
  /**
   * This Worker's MCP endpoint as clients reach it, e.g. `https://leve-sync.example.workers.dev/mcp`.
   * Access tokens must name it as their audience. Without it MCP is off.
   */
  MCP_RESOURCE_URL?: string;
  /**
   * Requests per signed-in account: its phones' sync keyed on the account id, its MCP clients on
   * `mcp:` and the id, so a looping agent can't hold back sync, and what each phone asks about the
   * list of phones on `phones:`, the id and the phone. Without the binding, accounts
   * aren't limited.
   */
  ACCOUNT_RATE_LIMIT?: RateLimiter;
  /**
   * Phones' requests (sync, deletion, consent) without a readable token, keyed on the client's
   * address and counted before any signature check. Without the binding, they aren't limited.
   */
  IP_RATE_LIMIT?: RateLimiter;
  /**
   * Other requests that reach no account (refused tokens, MCP without a token, OAuth discovery,
   * unknown endpoints),
   * keyed on the client's address, with a much higher limit: many clients can share an address.
   * Requests with a phone's key count on `key:` and the address, and those with a Clerk session on
   * `session:`, the account and the session, before the account's marker object is asked about them.
   * Without the binding, they aren't limited.
   */
  PUBLIC_RATE_LIMIT?: RateLimiter;
  /**
   * Deleting an account (keyed on `delete:` and the account id) and recording consent (`consent:`
   * and the id). Each reaches Clerk (deletion also Apple), so they are limited on their own; sync
   * and MCP traffic never use up these allowances. Without the binding, they aren't limited.
   */
  DELETE_RATE_LIMIT?: RateLimiter;
  /**
   * The domain verification token OpenAI's plugin portal shows for this MCP server, served at
   * `/.well-known/openai-apps-challenge`. Without it that path answers 404.
   */
  OPENAI_APPS_CHALLENGE?: string;
}

/** Where an admitted request goes, and which of the account's allowances it uses, if any. */
interface Admitted {
  account: string;
  extra?: Record<string, string>;
  /** The limiter and key it counts under, or null for the operator's requests. */
  limit: { binding: "ACCOUNT_RATE_LIMIT" | "DELETE_RATE_LIMIT"; key: string } | null;
  /** Answers here, with the request's JSON body, instead of in the account's object. */
  answer?: (body: unknown) => Promise<Response>;
}

/** Where the signed-in person deletes their own account (see account-object.ts). */
export const ACCOUNT_DELETE_PATH = "/account/delete";

/** Where MCP lives, and where its protected-resource metadata (RFC 9728) is published. */
export const MCP_PATH = "/mcp";
const METADATA_PATH = "/.well-known/oauth-protected-resource";
/** Where OpenAI checks that whoever submits the MCP server for ChatGPT controls this domain. */
export const OPENAI_CHALLENGE_PATH = "/.well-known/openai-apps-challenge";

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const unauthorized = () => reply(401, errorReply("unauthorized", "sign in again").body);

/** Constant-time comparison, so a secret can't be guessed byte by byte from response times. */
function sameSecret(given: string, expected: string): boolean {
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let difference = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) difference |= (a[i] ?? 0) ^ (b[i] as number);
  return difference === 0;
}

/**
 * Decides which account a request may touch and hands it to that account's Durable Object.
 *
 * - `/sync/*` and `/account/consent` need a phone's key or a Clerk session token; the account is
 *   the key's or the signed-in user, so a user can only ever reach (or agree for) their own.
 * - `/account/delete` and `/account/phones/add` need a Clerk session token: a key can neither delete
 *   the account nor make another key.
 * - `/account/phones/list` and `/account/phones/sign-out` need a phone's key.
 * - `/admin/*` needs the operator's token and names the account in `x-leve-account`.
 *
 * A request for an account counts against that account's rate limit. A phone's request (sync,
 * deletion, consent) without a readable token counts against the client's address (30 a minute),
 * before any signature is checked, and one with a key against the address too (600 a minute), before
 * the key is. One with a Clerk session counts against that session (600 a minute) before the
 * account is asked about it. Other requests that reach no account (a refused token, MCP
 * without a token, OAuth discovery, a wrong path) count against the address too, but under a much
 * higher limit: hosted MCP clients and phones behind carrier NAT share addresses, and their 401
 * must stay a 401 so they sign in again. Over any limit, the
 * answer is 429 with Retry-After.
 */
export async function handleRequest(request: Request, env: GateEnv): Promise<Response> {
  const address = request.headers.get("cf-connecting-ip") ?? "unknown";
  // A phone's request that can't be signed in (no token, or one that isn't a JWT at all) counts
  // against its address before any signature is checked, so a flood of them costs no
  // verification. MCP isn't counted here: a hosted client's first request has no token by design
  // (its answer is the sign-in challenge), and many share an address.
  const path = new URL(request.url).pathname;
  const authorization = request.headers.get("authorization");
  const unreadable =
    isPhonePath(path) && !parsePhoneKey(bearerToken(authorization)) && !readableJwt(authorization);
  if (unreadable && !(await allowed(env.IP_RATE_LIMIT, address))) return tooManyRequests();
  // Checking a key asks the account's marker object, so an address's keys are counted before that:
  // made-up ones can't wake objects, or hold up an account's phones, without end.
  if (
    isPhonePath(path) &&
    parsePhoneKey(bearerToken(authorization)) &&
    !(await allowed(env.PUBLIC_RATE_LIMIT, `key:${address}`))
  ) {
    return tooManyRequests();
  }
  const admitted = await admit(request, env);
  if (admitted instanceof Response) {
    if (!unreadable && !(await allowed(env.PUBLIC_RATE_LIMIT, address))) return tooManyRequests();
    return admitted;
  }
  if (!("signIn" in admitted)) {
    if (!(await withinLimit(env, admitted))) return tooManyRequests();
    return forward(request, env, admitted.account, admitted.extra);
  }
  // A phone's request. Nothing of its body is read for a phone that isn't signed in or is over its
  // limit: up to 1 MiB of it is held here, for as long as its sender likes.
  const first = await admitted.signIn();
  if (first instanceof Response) return first;
  if (!(await withinLimit(env, first))) return tooManyRequests();
  const read = await readBodyBytes(request);
  if ("refused" in read) return syncResponse(read.refused);
  // Asked again now that the whole body is here: the phone may have been signed out meanwhile.
  const phone = await admitted.signIn();
  if (phone instanceof Response) return phone;
  if (phone.answer) {
    const parsed = parseBody(read.bytes);
    return "refused" in parsed ? syncResponse(parsed.refused) : phone.answer(parsed.body);
  }
  return forward(new Request(request, { body: read.bytes }), env, phone.account, phone.extra);
}

const withinLimit = async (env: GateEnv, { limit }: Admitted) =>
  !limit || (await allowed(env[limit.binding], limit.key));

/** A phone's request that names its account, but whose account hasn't been asked yet. */
interface PhoneRequest {
  /** Asks the account whether it takes the phone: before its body is read, and once it is here. */
  signIn(): Promise<Admitted | Response>;
}

/** What only an account's own phones ask for. */
const isPhonePath = (path: string) =>
  path.startsWith("/sync/") ||
  [
    ACCOUNT_DELETE_PATH,
    CONSENT_PATH,
    PHONE_ADD_PATH,
    PHONE_LIST_PATH,
    PHONE_SIGN_OUT_PATH,
  ].includes(path);

/** Whether the bearer token is shaped like a JWT whose header reads as a JSON object. */
function readableJwt(authorization: string | null): boolean {
  const parts = bearerToken(authorization).split(".");
  if (parts.length !== 3 || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) return false;
  try {
    const base64 = (parts[0] as string).replace(/-/g, "+").replace(/_/g, "/");
    const header: unknown = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")));
    return typeof header === "object" && header !== null && !Array.isArray(header);
  } catch {
    return false;
  }
}

/**
 * Asks a limiter whether `key` may make another request. A limiter that fails lets the request
 * through: it guards cost, and must not take sync down with it.
 */
async function allowed(limiter: RateLimiter | undefined, key: string): Promise<boolean> {
  if (!limiter) return true;
  try {
    return (await limiter.limit({ key })).success;
  } catch (error) {
    console.error("rate limiter failed", error);
    return true;
  }
}

/** 429 with the protocol's `unavailable` error, which every app build retries quietly. */
function tooManyRequests(): Response {
  const response = reply(
    RATE_LIMITED_STATUS,
    errorReply("unavailable", "too many requests; try again in a minute").body,
  );
  response.headers.set("retry-after", String(RETRY_AFTER_SECONDS));
  return response;
}

/** The account a request may reach, or the gate's own answer when it reaches none. */
async function admit(request: Request, env: GateEnv): Promise<Admitted | PhoneRequest | Response> {
  const url = new URL(request.url);
  if (url.pathname === METADATA_PATH || url.pathname === `${METADATA_PATH}${MCP_PATH}`) {
    return protectedResourceMetadata(request, env);
  }
  if (url.pathname === MCP_PATH) return handleMcp(request, env);
  if (url.pathname === OPENAI_CHALLENGE_PATH) return openaiChallenge(request, env);
  if (request.method !== "POST") return reply(400, errorReply("invalid_request", "use POST").body);
  const authorization = request.headers.get("authorization");

  if (isPhonePath(url.pathname)) return admitPhone(request, env, url.pathname, authorization);
  if (!url.pathname.startsWith("/admin/")) {
    return reply(400, errorReply("invalid_request", "unknown endpoint").body);
  }
  const operator = env.ADMIN_TOKEN ?? "";
  // Any characters, as before: the operator chose the token.
  const given = authorization?.match(/^Bearer (.+)$/i)?.[1] ?? "";
  if (operator.length < 32 || !sameSecret(given, operator)) return unauthorized();
  const account = request.headers.get(ACCOUNT_HEADER) ?? "";
  if (!ACCOUNT_ID.test(account)) {
    return reply(400, errorReply("invalid_request", `name the account in ${ACCOUNT_HEADER}`).body);
  }
  return { account, limit: null };
}

const markerOf = (env: GateEnv, account: string) =>
  env.RESTORES.get(env.RESTORES.idFromName(account));

const syncUnavailable = () =>
  reply(503, errorReply("unavailable", "sync is temporarily unavailable").body);

function clerkConfigured(
  env: GateEnv,
): env is GateEnv & { CLERK_ISSUER: string; CLERK_JWT_KEY: string } {
  if (env.CLERK_ISSUER && env.CLERK_JWT_KEY) return true;
  console.error("sign-in is not configured: set CLERK_ISSUER and CLERK_JWT_KEY");
  return false;
}

/** Asks an account's marker object. One that can't be asked is no way in, and no reason to sign in. */
async function asked<T>(ask: () => Promise<T>): Promise<T | Response> {
  try {
    return await ask();
  } catch (error) {
    console.error("the account's phones can't be read", error);
    return syncUnavailable();
  }
}

const answered = ({ status, body }: { status: number; body: unknown }) => {
  const response = reply(status, body);
  response.headers.set("cache-control", "no-store");
  return response;
};

/**
 * Admits a phone's request with what its endpoint asks for: a key, a Clerk session, or either. A key
 * is for syncing and for the list of phones: it can't delete the account or make another key.
 */
async function admitPhone(
  request: Request,
  env: GateEnv,
  path: string,
  authorization: string | null,
): Promise<PhoneRequest | Response> {
  const token = bearerToken(authorization);
  const byKey = parsePhoneKey(token) !== null;
  const needsSession = path === ACCOUNT_DELETE_PATH || path === PHONE_ADD_PATH;
  const needsKey = path === PHONE_LIST_PATH || path === PHONE_SIGN_OUT_PATH;
  if (byKey ? needsSession : needsKey) return unauthorized();
  // Taking Clerk's settings away stops all sync, also with keys.
  if (!clerkConfigured(env)) return syncUnavailable();
  const admitted = await (byKey
    ? admitKey(env, path, token)
    : admitSession(env, path, authorization));
  if (admitted instanceof Response) return admitted;
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") {
    return reply(400, errorReply("invalid_request", "send application/json").body);
  }
  return admitted;
}

/**
 * Which allowance a phone's request counts under, and what the account's object is told. Consent is
 * recorded with the Clerk session it came from, which Clerk keeps the details of. `caller` names the
 * phone or session asking.
 */
function phoneRequest(path: string, account: string, session: string, caller: string): Admitted {
  // Deleting the account and recording consent reach Clerk (and Apple) with the Worker's keys:
  // they have their own small allowance, which a busy phone or agent can't use up.
  if (path === ACCOUNT_DELETE_PATH) {
    return { account, limit: { binding: "DELETE_RATE_LIMIT", key: `delete:${account}` } };
  }
  if (path === CONSENT_PATH) {
    return {
      account,
      extra: { [CLIENT_HEADER]: encodeURIComponent(session) },
      limit: { binding: "DELETE_RATE_LIMIT", key: `consent:${account}` },
    };
  }
  // The list of phones counts per caller: a stolen phone that syncs without end can't use up what
  // the owner needs to sign it out.
  const key = path.startsWith("/sync/") ? account : `phones:${account}:${caller}`;
  return { account, limit: { binding: "ACCOUNT_RATE_LIMIT", key } };
}

/** Admits a request signed in with a phone's own key. */
async function admitKey(
  env: GateEnv,
  path: string,
  token: string,
): Promise<PhoneRequest | Response> {
  const key = parsePhoneKey(token);
  if (!key) return unauthorized();
  // Paused, or a switch that can't be read: phones wait and keep their keys.
  const notBefore = phoneKeysFrom(env);
  if (notBefore === null) return syncUnavailable();
  const { account, phone, secret } = key;
  const own: KeyCheck = { id: phone, keyHash: await hashPhoneSecret(secret), notBefore };
  return {
    signIn: () =>
      asked(async () => {
        const registry = markerOf(env, account);
        const used = await registry.usePhone(own);
        if (typeof used === "string") return answered(refusal(used));
        const admitted = phoneRequest(path, account, used.session, phone);
        // Both check the key again themselves, in the same step as what they do.
        if (path === PHONE_LIST_PATH) {
          return {
            ...admitted,
            answer: () => asked(async () => answered(await listPhones(registry, own))),
          };
        }
        if (path === PHONE_SIGN_OUT_PATH) {
          return {
            ...admitted,
            answer: (body) => asked(async () => answered(await signOutPhone(registry, own, body))),
          };
        }
        return admitted;
      }),
  };
}

/** Admits a request signed in with a Clerk session token. */
async function admitSession(
  env: GateEnv & { CLERK_ISSUER: string; CLERK_JWT_KEY: string },
  path: string,
  authorization: string | null,
): Promise<PhoneRequest | Response> {
  const sessions = clerkSessions({
    issuer: env.CLERK_ISSUER,
    publicKeyPem: env.CLERK_JWT_KEY,
    authorizedParties: (env.CLERK_AUTHORIZED_PARTIES ?? "")
      .split(",")
      .map((party) => party.trim())
      .filter(Boolean),
  });
  // A broken key would otherwise send every client back to sign in, again and again.
  const outcome = await authenticateBearer(sessions, authorization, (error) =>
    console.error("CLERK_JWT_KEY can't be used", error),
  );
  if ("unavailable" in outcome) return syncUnavailable();
  // Only the lifter's own devices sync; agents get their own, scoped endpoints.
  if ("refused" in outcome || outcome.principal.client.kind !== "device") return unauthorized();
  const { account, client } = outcome.principal;
  const session = client.id;
  // On its own allowance: a phone that was signed out may keep its Clerk session, and must neither
  // ask the marker without end nor use up what the account's other phones need.
  if (!(await allowed(env.PUBLIC_RATE_LIMIT, `session:${account}:${session}`))) {
    return tooManyRequests();
  }
  return {
    signIn: () =>
      asked(async () => {
        const registry = markerOf(env, account);
        // A phone that was signed out can't come back with the session it traded for its key.
        if (await registry.sessionEnded(session)) return unauthorized();
        const admitted = phoneRequest(path, account, session, session);
        if (path !== PHONE_ADD_PATH) return admitted;
        return {
          ...admitted,
          answer: (body) =>
            asked(async () =>
              phoneKeysFrom(env) === null
                ? syncUnavailable()
                : answered(await addPhone(registry, account, session, body)),
            ),
        };
      }),
  };
}

/**
 * Hands the request to the account's object. The object learns its account (and, for MCP, the
 * client and its scopes) from headers set here, so they are always the ones checked above: any
 * `x-leve-*` header the client sent is dropped first.
 */
async function forward(
  request: Request,
  env: GateEnv,
  account: string,
  extra: Record<string, string> = {},
): Promise<Response> {
  const forwarded = new Request(request);
  for (const name of [...forwarded.headers.keys()]) {
    if (name.toLowerCase().startsWith("x-leve-")) forwarded.headers.delete(name);
  }
  forwarded.headers.set(ACCOUNT_HEADER, account);
  for (const [name, value] of Object.entries(extra)) forwarded.headers.set(name, value);
  forwarded.headers.delete("authorization");

  const started = Date.now();
  const stub = env.ACCOUNTS.get(env.ACCOUNTS.idFromName(account));
  const response = await stub.fetch(forwarded);
  const timed = new Response(response.body, response);
  timed.headers.set("x-worker-ms", String(Date.now() - started));
  timed.headers.set("x-colo", String((request.cf as { colo?: string } | undefined)?.colo ?? ""));
  return timed;
}

/** The MCP resource, when MCP is configured: its canonical URL and where its metadata is. */
export function mcpResource(env: GateEnv): { resource: string; metadata: string } | null {
  if (!env.CLERK_ISSUER || !env.CLERK_JWT_KEY || !env.MCP_RESOURCE_URL) return null;
  let url: URL;
  try {
    url = new URL(env.MCP_RESOURCE_URL);
  } catch {
    console.error("MCP_RESOURCE_URL isn't a URL");
    return null;
  }
  if (url.protocol !== "https:" || url.href !== `${url.origin}${MCP_PATH}`) {
    console.error(`MCP_RESOURCE_URL must be an https URL ending in ${MCP_PATH}`);
    return null;
  }
  return {
    resource: env.MCP_RESOURCE_URL,
    metadata: `${url.origin}${METADATA_PATH}${MCP_PATH}`,
  };
}

const mcpUnavailable = () =>
  reply(503, errorReply("unavailable", "MCP is not available on this server").body);

/** The token OpenAI asks for, exactly as configured, or 404 when none is. It's public by design. */
function openaiChallenge(request: Request, env: GateEnv): Response {
  if (request.method !== "GET") return reply(405, errorReply("invalid_request", "use GET").body);
  const token = env.OPENAI_APPS_CHALLENGE?.trim() ?? "";
  if (!token) return reply(404, errorReply("invalid_request", "unknown endpoint").body);
  return new Response(token, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}

/** RFC 9728: tells MCP clients which authorization server to sign in with, and which scopes exist. */
function protectedResourceMetadata(request: Request, env: GateEnv): Response {
  if (request.method !== "GET") return reply(405, errorReply("invalid_request", "use GET").body);
  const mcp = mcpResource(env);
  if (!mcp) return mcpUnavailable();
  return new Response(
    JSON.stringify({
      resource: mcp.resource,
      authorization_servers: [env.CLERK_ISSUER],
      scopes_supported: [SCOPES.read, SCOPES.write],
      bearer_methods_supported: ["header"],
      resource_name: "Leve",
    }),
    {
      headers: {
        "content-type": "application/json",
        // Public, and browser-based MCP clients read it before signing in.
        "access-control-allow-origin": "*",
        "cache-control": "max-age=300",
      },
    },
  );
}

/**
 * `/mcp` needs an OAuth access token Clerk issued for this server. The account is the token's
 * user, so an MCP client only ever reaches the account of the person who signed it in, and only
 * with the scopes they granted. Phones' session tokens aren't accepted here, nor access tokens
 * at `/sync/*`.
 */
async function handleMcp(request: Request, env: GateEnv): Promise<Admitted | Response> {
  const mcp = mcpResource(env);
  if (!mcp) return mcpUnavailable();
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== new URL(mcp.resource).origin) {
    return reply(403, { error: "invalid_origin" });
  }
  const authorization = request.headers.get("authorization");
  const agents = clerkAgents({
    issuer: env.CLERK_ISSUER as string,
    publicKeyPem: env.CLERK_JWT_KEY as string,
    resource: mcp.resource,
  });
  const outcome = await authenticateBearer(agents, authorization, (error) =>
    console.error("CLERK_JWT_KEY can't be used", error),
  );
  if ("unavailable" in outcome) return mcpUnavailable();
  const challenge = (params: Record<string, string>) =>
    `Bearer ${Object.entries({ ...params, resource_metadata: mcp.metadata })
      .map(([key, value]) => `${key}="${value}"`)
      .join(", ")}`;
  if ("refused" in outcome || outcome.principal.client.kind !== "agent") {
    // RFC 6750: no error code when the request had no token at all.
    const presented = authorization !== null && authorization.trim() !== "";
    const response = reply(401, errorReply("unauthorized", "sign in again").body);
    response.headers.set(
      "www-authenticate",
      challenge(
        presented ? { error: "invalid_token", scope: SCOPES.read } : { scope: SCOPES.read },
      ),
    );
    return response;
  }
  const { principal } = outcome;
  if (!allows(principal, SCOPES.read)) {
    const response = reply(403, { error: "insufficient_scope" });
    response.headers.set(
      "www-authenticate",
      challenge({ error: "insufficient_scope", scope: SCOPES.read }),
    );
    return response;
  }
  return {
    account: principal.account,
    limit: { binding: "ACCOUNT_RATE_LIMIT", key: `mcp:${principal.account}` },
    extra: {
      // Encoded: a client id is a URL for metadata-document clients, and headers must stay ASCII.
      [CLIENT_HEADER]: encodeURIComponent(principal.client.id),
      [SCOPES_HEADER]: Object.values(SCOPES)
        .filter((scope) => principal.scopes?.includes(scope))
        .join(" "),
    },
  };
}
