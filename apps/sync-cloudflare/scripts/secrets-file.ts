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
 *
 *   node scripts/secrets-file.ts <path>
 *
 * Prints the names it wrote, never the values.
 */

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
 * The PEM public key the Worker verifies Clerk's tokens with, from the issuer's JWKS. Clerk signs
 * with one RS256 key per instance; any other shape is refused rather than guessed at.
 */
export function publicKeyPem(jwks: unknown): string {
  const keys = (jwks as { keys?: JsonWebKey[] } | null)?.keys;
  const signing = Array.isArray(keys)
    ? keys.filter((key) => key.kty === "RSA" && (key.use === undefined || key.use === "sig"))
    : [];
  if (signing.length !== 1) {
    throw new Error(`expected one RSA signing key in the issuer's JWKS, found ${signing.length}`);
  }
  return createPublicKey({ key: signing[0] as JsonWebKey, format: "jwk" })
    .export({ type: "spki", format: "pem" })
    .toString()
    .trim();
}

/** Reads the issuer's JWKS. The issuer is an HTTPS Clerk Frontend API URL. */
export async function clerkJwtKey(issuer: string, fetcher: typeof fetch = fetch): Promise<string> {
  const url = new URL("/.well-known/jwks.json", issuer);
  if (url.protocol !== "https:") throw new Error("CLERK_ISSUER must be an https URL");
  const response = await fetcher(url, {
    headers: { accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`the issuer's JWKS answered ${response.status}`);
  return publicKeyPem(await response.json());
}

export async function writeSecretsFile(
  path: string,
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch,
): Promise<string[]> {
  const secrets = secretsFrom(env);
  if (secrets.CLERK_ISSUER) {
    secrets.CLERK_JWT_KEY = await clerkJwtKey(secrets.CLERK_ISSUER, fetcher);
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
