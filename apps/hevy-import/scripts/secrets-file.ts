// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/*
 * Writes the Worker's secrets for `wrangler deploy --secrets-file`, from the deploy job's
 * environment (GitHub environment secrets), so a deploy brings its own secrets and nobody sets
 * them by hand. A secret the job doesn't have is left out, and the Worker keeps the value it
 * already has: `--secrets-file` only adds and replaces.
 *
 *   node scripts/secrets-file.ts <path>
 *
 * Prints the names it wrote, never the values.
 */

/** The secrets a deploy passes on, when its environment has them. */
export const SECRET_NAMES = ["HEVY_WEB_KEY", "HEVY_CANARY_ROUTINE"] as const;

export function secretsFrom(env: Record<string, string | undefined>): Record<string, string> {
  const secrets: Record<string, string> = {};
  for (const name of SECRET_NAMES) {
    // Pasted secrets often end in a newline.
    const value = env[name]?.trim();
    if (value) secrets[name] = value;
  }
  return secrets;
}

export function writeSecretsFile(path: string, env: Record<string, string | undefined>): string[] {
  const secrets = secretsFrom(env);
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
  const names = writeSecretsFile(path, process.env);
  const missing = SECRET_NAMES.filter((name) => !names.includes(name));
  console.log(names.length ? `Passing on ${names.join(", ")}.` : "No secrets to pass on.");
  if (missing.length) {
    console.log(`::warning::Not set here, so the Worker keeps its own: ${missing.join(", ")}.`);
  }
}
