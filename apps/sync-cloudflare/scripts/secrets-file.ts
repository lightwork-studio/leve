// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createPublicKey, type JsonWebKey } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/*
 * Writes the sync Worker's settings and secrets for `wrangler deploy --secrets-file`, from the
 * deploy job's environment (its GitHub environment's variables and secrets), so a deploy brings
 * them with the version and nobody sets them by hand. A value the job doesn't have is left out,
 * and the Worker keeps the one it already has: `--secrets-file` only adds and replaces.
 *
 * CLERK_JWT_KEY isn't stored anywhere: it is the Clerk instance's public signing key, read from
 * the issuer's JWKS at deploy time, so a key Clerk rotates reaches the Worker with the next deploy.
 * When the instance publishes several RS256 keys, as while Clerk moves it to a new key, the Worker
 * gets them all and a token signed with any of them is good; a key Clerk stops publishing goes
 * with the next deploy. When
 * CLERK_SECRET_KEY is set too, Clerk's Backend API must return the same keys, so trusting them
 * doesn't rest on the issuer domain's DNS alone and the two settings can't name different
 * instances.
 *
 * When the deploy turns MCP on (MCP_RESOURCE_URL), the issuer's OAuth discovery document must
 * advertise `leve:read` and `leve:write` first. Clerk has no API to create custom scopes, so an
 * instance set up without them would let MCP clients sign in but never get the access the Worker
 * offers; the deploy fails instead, and with it the release.
 *
 *   node scripts/secrets-file.ts <path>
 *
 * Prints the names it wrote, never the values.
 */

/** Leve's custom scopes, as `SCOPES` in @leve/sync names them. */
export const LEVE_SCOPES = { read: "leve:read", write: "leve:write" } as const;

/** The values a deploy passes on, when its environment has them. */
export const SECRET_NAMES = [
  "CLERK_ISSUER",
  "CLERK_SECRET_KEY",
  "ADMIN_TOKEN",
  "MCP_RESOURCE_URL",
  "APPLE_TEAM_ID",
  "APPLE_KEY_ID",
  "APPLE_PRIVATE_KEY",
  "APPLE_CLIENT_ID",
] as const;

export function secretsFrom(env: Record<string, string | undefined>): Record<string, string> {
  const secrets: Record<string, string> = {};
  for (const name of SECRET_NAMES) {
    // Pasted values often end in a newline.
    const value = env[name]?.trim();
    if (value) secrets[name] = value;
  }
  return secrets;
}

/**
 * The most signing keys a JWKS may list. Clerk publishes one per instance, or two while it moves
 * the instance to a new key; one more leaves room for a move that starts before the last ends.
 */
export const MAX_SIGNING_KEYS = 3;

/**
 * The PEM public keys the Worker verifies Clerk's tokens with, from the issuer's JWKS, one block
 * after another in a stable order. Clerk signs with RS256; a JWKS with no such key, or more than
 * a key change explains, is refused rather than guessed at.
 */
export function publicKeyPem(jwks: unknown): string {
  const keys = (jwks as { keys?: JsonWebKey[] } | null)?.keys;
  const signing = Array.isArray(keys)
    ? keys.filter(
        (key) =>
          key.kty === "RSA" &&
          (key.use === undefined || key.use === "sig") &&
          // The Worker verifies RS256 only.
          (key.alg === undefined || key.alg === "RS256"),
      )
    : [];
  if (signing.length === 0 || signing.length > MAX_SIGNING_KEYS) {
    throw new Error(
      `expected 1 to ${MAX_SIGNING_KEYS} RSA signing keys in the issuer's JWKS, found ${signing.length}`,
    );
  }
  const pems = signing.map((key) =>
    createPublicKey({ key: key as JsonWebKey, format: "jwk" })
      .export({ type: "spki", format: "pem" })
      .toString()
      .trim(),
  );
  // Sorted and without repeats, so the issuer and the Backend API compare equal in any order.
  return [...new Set(pems)].sort().join("\n");
}

async function readJson(
  fetcher: typeof fetch,
  url: string,
  what: string,
  headers: Record<string, string> = {},
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(url, {
      headers: { accept: "application/json", ...headers },
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    // Only the network cause or a timeout: Node's own messages can quote a header value, and the
    // Backend API request carries the secret key in one.
    const cause =
      error instanceof Error && error.name === "TimeoutError"
        ? ": timed out"
        : error instanceof Error && error.cause instanceof Error
          ? `: ${error.cause.message}`
          : "";
    throw new Error(`couldn't read ${what}${cause}`);
  }
  if (!response.ok) throw new Error(`${what} answered ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new Error(`${what} isn't JSON`);
  }
}

/** Leve's scopes an OAuth discovery document doesn't advertise. */
export function missingScopes(discovery: unknown): string[] {
  const advertised = (discovery as { scopes_supported?: unknown } | null)?.scopes_supported;
  const list = Array.isArray(advertised) ? advertised : [];
  return Object.values(LEVE_SCOPES).filter((scope) => !list.includes(scope));
}

/**
 * An https Clerk Frontend API origin, exactly as tokens name it: no trailing `/` or path, which
 * would make the Worker refuse every token.
 */
function assertIssuer(issuer: string): void {
  let origin: string;
  try {
    origin = new URL(issuer).origin;
  } catch {
    origin = "";
  }
  if (origin !== issuer || !issuer.startsWith("https://")) {
    throw new Error("CLERK_ISSUER must be an https origin, with no trailing / or path");
  }
}

const createScope =
  "create it in Clerk (OAuth applications → Scopes) with Advertise ticked, then deploy again";

/** Checks that the issuer advertises Leve's scopes for MCP, and throws naming the first missing. */
export async function checkMcpScopes(issuer: string, fetcher: typeof fetch = fetch): Promise<void> {
  assertIssuer(issuer);
  const missing = missingScopes(
    await readJson(
      fetcher,
      `${issuer}/.well-known/oauth-authorization-server`,
      "the issuer's OAuth discovery document",
    ),
  );
  if (missing.length) {
    throw new Error(`MCP is on, but the issuer doesn't advertise ${missing[0]}: ${createScope}`);
  }
}

/**
 * The PEM public keys for an issuer. With the instance's secret key, Clerk's Backend API must agree
 * on the keys.
 */
export async function clerkJwtKey(
  issuer: string,
  fetcher: typeof fetch = fetch,
  secretKey?: string,
): Promise<string> {
  assertIssuer(issuer);
  const pem = publicKeyPem(
    await readJson(fetcher, `${issuer}/.well-known/jwks.json`, "the issuer's JWKS"),
  );
  if (secretKey) {
    const backend = publicKeyPem(
      await readJson(fetcher, "https://api.clerk.com/v1/jwks", "Clerk's Backend API JWKS", {
        authorization: `Bearer ${secretKey}`,
      }),
    );
    if (backend !== pem) {
      throw new Error("the issuer's JWKS and Clerk's Backend API disagree on the signing keys");
    }
  }
  return pem;
}

export async function writeSecretsFile(
  path: string,
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch,
): Promise<string[]> {
  const secrets = secretsFrom(env);
  if (secrets.CLERK_ISSUER && secrets.MCP_RESOURCE_URL) {
    await checkMcpScopes(secrets.CLERK_ISSUER, fetcher);
  }
  if (secrets.CLERK_ISSUER) {
    secrets.CLERK_JWT_KEY = await clerkJwtKey(
      secrets.CLERK_ISSUER,
      fetcher,
      secrets.CLERK_SECRET_KEY,
    );
  }
  // Readable by this user only; JSON so no value is expanded or reinterpreted.
  writeFileSync(path, `${JSON.stringify(secrets)}\n`, { mode: 0o600 });
  return Object.keys(secrets);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = process.argv[2];
  if (!path) {
    console.error("usage: node scripts/secrets-file.ts <path>");
    process.exit(2);
  }
  try {
    const names = await writeSecretsFile(path, process.env);
    const missing = SECRET_NAMES.filter((name) => !names.includes(name));
    console.log(names.length ? `Passing on ${names.join(", ")}.` : "Nothing to pass on.");
    if (missing.length) {
      console.log(`::warning::Not set here, so the Worker keeps its own: ${missing.join(", ")}.`);
    }
  } catch (error) {
    // Deploying without the current signing key would sign everyone out, so stop instead.
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
