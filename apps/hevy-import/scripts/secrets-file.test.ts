// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { secretsFrom, writeSecretsFile } from "./secrets-file.ts";

const script = fileURLToPath(new URL("./secrets-file.ts", import.meta.url));
const dirs: string[] = [];
const tempFile = () => {
  const dir = mkdtempSync(join(tmpdir(), "hevy-secrets-"));
  dirs.push(dir);
  return join(dir, "secrets.json");
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the deploy's secrets file", () => {
  it("passes on the Worker's secrets, trimmed, and nothing else from the environment", () => {
    expect(
      secretsFrom({
        HEVY_WEB_KEY: "key-value\n",
        HEVY_CANARY_ROUTINE: " Ab3dE5fG7h9 ",
        CLOUDFLARE_API_TOKEN: "never-this",
      }),
    ).toEqual({ HEVY_WEB_KEY: "key-value", HEVY_CANARY_ROUTINE: "Ab3dE5fG7h9" });
  });

  it("leaves out a secret the job doesn't have, so the Worker keeps its own", () => {
    expect(secretsFrom({ HEVY_WEB_KEY: "key-value", HEVY_CANARY_ROUTINE: "  " })).toEqual({
      HEVY_WEB_KEY: "key-value",
    });
    expect(secretsFrom({})).toEqual({});
  });

  it("writes JSON only its owner can read, keeping values with $ or quotes as they are", () => {
    const path = tempFile();
    const names = writeSecretsFile(path, { HEVY_WEB_KEY: 'a$b"c\\d', HEVY_CANARY_ROUTINE: "id" });
    expect(names).toEqual(["HEVY_WEB_KEY", "HEVY_CANARY_ROUTINE"]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      HEVY_WEB_KEY: 'a$b"c\\d',
      HEVY_CANARY_ROUTINE: "id",
    });
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("names what it passed on and warns about what's missing, never printing a value", () => {
    const path = tempFile();
    const output = execFileSync(process.execPath, [script, path], {
      env: { PATH: process.env.PATH ?? "", HEVY_WEB_KEY: "super-secret-key" },
      encoding: "utf8",
    });
    expect(output).toContain("Passing on HEVY_WEB_KEY.");
    expect(output).toContain(
      "::warning::Not set here, so the Worker keeps its own: HEVY_CANARY_ROUTINE.",
    );
    expect(output).not.toContain("super-secret-key");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ HEVY_WEB_KEY: "super-secret-key" });
  });
});
