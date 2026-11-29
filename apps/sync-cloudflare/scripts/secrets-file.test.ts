// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SCOPES } from "@leve/sync/server";
import { afterEach, describe, expect, it } from "vitest";
import {
  clerkJwtKey,
  missingScopes,
  publicKeyPem,
  REQUIRED_SCOPES,
  secretsFrom,
  writeSecretsFile,
} from "./secrets-file.ts";

const script = fileURLToPath(new URL("./secrets-file.ts", import.meta.url));
const dirs: string[] = [];
const tempFile = () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-secrets-"));
  dirs.push(dir);
  return join(dir, "secrets.json");
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "ins_test", use: "sig", alg: "RS256" };
const pem = publicKey.export({ type: "spki", format: "pem" }).toString().trim();
/** One body for every issuer URL: its discovery document and its JWKS. */
const issuerBody = {
  keys: [jwk],
  scopes_supported: ["openid", "email", "leve:read", "leve:write"],
};

/** A fetch that answers with the given status and body, and records what it was asked. */
function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher = (async (url: URL | string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { calls, fetcher };
}

describe("the sync Worker's deploy secrets", () => {
  it("passes on the Worker's settings and secrets, trimmed, and nothing else from the environment", () => {
    expect(
      secretsFrom({
        CLERK_ISSUER: "https://clerk.example.com\n",
        ADMIN_TOKEN: " token ",
        APPLE_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
        CLOUDFLARE_API_TOKEN: "never-this",
        CLERK_JWT_KEY: "never-a-stale-copy",
        MCP_WRITES_ENABLED: "true",
      }),
    ).toEqual({
      CLERK_ISSUER: "https://clerk.example.com",
      ADMIN_TOKEN: "token",
      APPLE_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
    });
  });

  it("turns the issuer's one RSA signing key into the PEM the Worker imports", () => {
    expect(publicKeyPem(issuerBody)).toBe(pem);
    expect(pem.startsWith("-----BEGIN PUBLIC KEY-----")).toBe(true);
  });

  it("refuses a JWKS it would have to guess from", () => {
    const { publicKey: ec } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    expect(() => publicKeyPem({ keys: [] })).toThrow(/found 0/);
    expect(() => publicKeyPem({ keys: [jwk, { ...jwk, kid: "ins_next" }] })).toThrow(/found 2/);
    expect(() => publicKeyPem({ keys: [ec.export({ format: "jwk" })] })).toThrow(/found 0/);
    expect(() => publicKeyPem(null)).toThrow(/found 0/);
  });

  it("reads the JWKS from the issuer over https only, without following redirects", async () => {
    const ok = fakeFetch(200, issuerBody);
    expect(await clerkJwtKey("https://clerk.example.com", ok.fetcher)).toBe(pem);
    expect(ok.calls.map((call) => call.url)).toEqual([
      "https://clerk.example.com/.well-known/oauth-authorization-server",
      "https://clerk.example.com/.well-known/jwks.json",
    ]);
    for (const call of ok.calls) expect(call.init?.redirect).toBe("error");
    await expect(clerkJwtKey("http://clerk.example.com", ok.fetcher)).rejects.toThrow(/https/);
    await expect(
      clerkJwtKey("https://clerk.example.com", fakeFetch(503, {}).fetcher),
    ).rejects.toThrow(/answered 503/);
  });

  it("refuses an issuer the Worker would never match, before fetching anything", async () => {
    const unused = fakeFetch(200, issuerBody);
    for (const issuer of [
      "https://clerk.example.com/",
      "https://clerk.example.com/tenant",
      "https://clerk.example.com?x=1",
      "https://user@clerk.example.com",
      "clerk.example.com",
    ]) {
      await expect(clerkJwtKey(issuer, unused.fetcher)).rejects.toThrow(/https origin/);
    }
    expect(unused.calls).toHaveLength(0);
  });

  it("only takes an RS256 signing key", () => {
    expect(publicKeyPem({ keys: [{ ...jwk, use: undefined, alg: undefined }] })).toBe(pem);
    expect(() => publicKeyPem({ keys: [{ ...jwk, use: "enc" }] })).toThrow(/found 0/);
    expect(() => publicKeyPem({ keys: [{ ...jwk, alg: "PS256" }] })).toThrow(/found 0/);
  });

  it("checks the issuer's key against Clerk's Backend API when the secret key is set", async () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey;
    const byUrl = (backend: unknown) => {
      const calls: { url: string; init?: RequestInit }[] = [];
      const fetcher = (async (url: URL | string, init?: RequestInit) => {
        calls.push({ url: String(url), init });
        const body = String(url).startsWith("https://api.clerk.com/") ? backend : issuerBody;
        return new Response(JSON.stringify(body), { status: 200 });
      }) as typeof fetch;
      return { calls, fetcher };
    };
    const agree = byUrl(issuerBody);
    expect(await clerkJwtKey("https://clerk.example.com", agree.fetcher, "sk_test_x")).toBe(pem);
    expect(agree.calls[2]?.url).toBe("https://api.clerk.com/v1/jwks");
    expect(new Headers(agree.calls[2]?.init?.headers).get("authorization")).toBe(
      "Bearer sk_test_x",
    );
    expect(agree.calls[2]?.init?.redirect).toBe("error");
    // The secret key goes to Clerk's Backend API only.
    for (const call of agree.calls.slice(0, 2)) {
      expect(new Headers(call.init?.headers).get("authorization")).toBeNull();
    }
    const disagree = byUrl({ keys: [{ ...other.export({ format: "jwk" }), use: "sig" }] });
    await expect(
      clerkJwtKey("https://clerk.example.com", disagree.fetcher, "sk_test_x"),
    ).rejects.toThrow(/disagree/);
  });

  it("requires Leve's custom scopes in the issuer's discovery document, before reading its key", async () => {
    expect(REQUIRED_SCOPES).toEqual([SCOPES.read, SCOPES.write]);
    for (const [scopes, missing] of [
      [["openid", "leve:read"], "leve:write"],
      [["leve:readx", "leve:write"], "leve:read"],
      [undefined, "leve:read, leve:write"],
    ] as const) {
      const issuer = fakeFetch(200, { keys: [jwk], scopes_supported: scopes });
      await expect(clerkJwtKey("https://clerk.example.com", issuer.fetcher)).rejects.toThrow(
        `the issuer doesn't advertise ${missing}`,
      );
      expect(issuer.calls).toHaveLength(1);
    }
    expect(missingScopes(null)).toEqual(["leve:read", "leve:write"]);
    expect(missingScopes({ scopes_supported: "leve:read leve:write" })).toEqual([
      "leve:read",
      "leve:write",
    ]);
    await expect(
      clerkJwtKey("https://clerk.example.com", fakeFetch(404, {}).fetcher),
    ).rejects.toThrow(/discovery document answered 404/);
  });

  it("names the network cause when the issuer can't be read", async () => {
    const failing = (async () => {
      throw new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND") });
    }) as typeof fetch;
    await expect(clerkJwtKey("https://clerk.example.com", failing)).rejects.toThrow(
      /couldn't read the issuer's OAuth discovery document: getaddrinfo ENOTFOUND/,
    );
  });

  it("adds the current JWT key when the issuer is set, in a file only this user can read", async () => {
    const path = tempFile();
    const names = await writeSecretsFile(
      path,
      { CLERK_ISSUER: "https://clerk.example.com", ADMIN_TOKEN: "token" },
      fakeFetch(200, issuerBody).fetcher,
    );
    expect(names).toEqual(["CLERK_ISSUER", "ADMIN_TOKEN", "CLERK_JWT_KEY"]);
    expect(JSON.parse(readFileSync(path, "utf8")).CLERK_JWT_KEY).toBe(pem);
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("cross-checks the key with the Backend API when the deploy has the secret key", async () => {
    const calls: string[] = [];
    const fetcher = (async (url: URL | string) => {
      calls.push(String(url));
      return new Response(JSON.stringify(issuerBody), { status: 200 });
    }) as typeof fetch;
    await writeSecretsFile(
      tempFile(),
      { CLERK_ISSUER: "https://clerk.example.com", CLERK_SECRET_KEY: "sk_test_x" },
      fetcher,
    );
    expect(calls).toEqual([
      "https://clerk.example.com/.well-known/oauth-authorization-server",
      "https://clerk.example.com/.well-known/jwks.json",
      "https://api.clerk.com/v1/jwks",
    ]);
  });

  it("never puts the secret key in an error", async () => {
    const failing = (async (_url: URL | string, init?: RequestInit) => {
      // Node's own header validation quotes the value; the script must not pass that on.
      throw new TypeError(
        `invalid header value ${new Headers(init?.headers).get("authorization")}`,
      );
    }) as typeof fetch;
    const ok = (async (url: URL | string, init?: RequestInit) =>
      String(url).startsWith("https://api.clerk.com/")
        ? failing(url, init)
        : new Response(JSON.stringify(issuerBody), { status: 200 })) as typeof fetch;
    const error = await clerkJwtKey("https://clerk.example.com", ok, "sk_live_secret").catch(
      (caught: unknown) => caught as Error,
    );
    expect(String(error)).toContain("couldn't read Clerk's Backend API JWKS");
    expect(String(error)).not.toContain("sk_live_secret");
  });

  it("leaves the JWT key to the Worker when the issuer isn't set", async () => {
    const path = tempFile();
    const unused = fakeFetch(500, {});
    expect(await writeSecretsFile(path, { ADMIN_TOKEN: "token" }, unused.fetcher)).toEqual([
      "ADMIN_TOKEN",
    ]);
    expect(unused.calls).toHaveLength(0);
  });

  it("prints the names it passes on and warns about the rest, never a value", () => {
    const path = tempFile();
    const output = execFileSync(process.execPath, [script, path], {
      env: { PATH: process.env.PATH, ADMIN_TOKEN: "secret-admin-value" },
      encoding: "utf8",
    });
    expect(output).toContain("Passing on ADMIN_TOKEN.");
    expect(output).toContain("::warning::Not set here, so the Worker keeps its own: CLERK_ISSUER");
    expect(output).not.toContain("secret-admin-value");
  });
});
