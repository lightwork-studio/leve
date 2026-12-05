import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readConfig } from "../src/config.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "leve-config-"));
  dirs.push(dir);
  return dir;
};

describe("the server's settings", () => {
  it("runs with accounts unless benchmark mode is asked for by name", () => {
    const cwd = temp();
    expect(readConfig({}, cwd).benchmarkTokenFile).toBeNull();
    // An old benchmark unit with only the token file starts with accounts, and says so.
    const old = readConfig({ LEVE_TOKEN_FILE: "/etc/leve/token" }, cwd);
    expect(old.benchmarkTokenFile).toBeNull();
    expect(old.warnings.join(" ")).toContain("LEVE_TOKEN_FILE is ignored");
    for (const value of ["", "Benchmark", "on", "none"]) {
      expect(() => readConfig({ LEVE_AUTH: value, LEVE_TOKEN_FILE: "/t" }, cwd)).toThrow(
        "unknown LEVE_AUTH",
      );
    }
    expect(() => readConfig({ LEVE_AUTH: "benchmark" }, cwd)).toThrow("needs LEVE_TOKEN_FILE");
    expect(
      readConfig({ LEVE_AUTH: "benchmark", LEVE_TOKEN_FILE: "/t" }, cwd).benchmarkTokenFile,
    ).toBe("/t");
  });

  it("refuses benchmark mode on a directory that holds accounts", () => {
    const cwd = temp();
    mkdirSync(join(cwd, "data"));
    writeFileSync(join(cwd, "data", "accounts.db"), "");
    expect(() => readConfig({ LEVE_AUTH: "benchmark", LEVE_TOKEN_FILE: "/t" }, cwd)).toThrow(
      "holds accounts",
    );
  });

  it("puts the admin socket at an absolute path the CLI finds too", () => {
    const cwd = temp();
    expect(readConfig({}, cwd).socket).toBe(join(cwd, "data", "admin.sock"));
    expect(readConfig({ RUNTIME_DIRECTORY: "/run/leve" }, cwd).socket).toBe("/run/leve/admin.sock");
    expect(readConfig({ LEVE_ADMIN_SOCKET: "38917" }, cwd).socket).toBe(join(cwd, "38917"));
    expect(readConfig({ LEVE_DATA: "/var/lib/leve" }, "/").directory).toBe("/var/lib/leve");
  });

  it("checks the public URL, the pairing switch and the port", () => {
    const cwd = temp();
    expect(readConfig({ LEVE_PUBLIC_URL: "https://sync.example.com/leve" }, cwd).publicUrl).toBe(
      "https://sync.example.com/leve",
    );
    expect(() => readConfig({ LEVE_PUBLIC_URL: "sync.example.com" }, cwd)).toThrow(
      "LEVE_PUBLIC_URL",
    );
    expect(readConfig({ LEVE_PAIRING: "off" }, cwd).pairingOff).toBe(true);
    expect(() => readConfig({ LEVE_PAIRING: "no" }, cwd)).toThrow("LEVE_PAIRING");
    expect(() => readConfig({ PORT: "http" }, cwd)).toThrow("PORT");
  });
});

it("sets no account limits unless asked, and checks the ones asked for", () => {
  expect(readConfig({}, "/").limits).toEqual({});
  expect(
    readConfig({ LEVE_MAX_ACCOUNT_MB: "250", LEVE_MAX_ACCOUNT_RECORDS: "500000" }, "/").limits,
  ).toEqual({ maxContentBytes: 250_000_000, maxRecords: 500_000 });
  expect(readConfig({ LEVE_MAX_ACCOUNT_RECORDS: " " }, "/").limits).toEqual({});
  for (const value of ["0", "-1", "1.5", "lots", "1e6"]) {
    expect(() => readConfig({ LEVE_MAX_ACCOUNT_MB: value }, "/")).toThrow("LEVE_MAX_ACCOUNT_MB");
    expect(() => readConfig({ LEVE_MAX_ACCOUNT_RECORDS: value }, "/")).toThrow(
      "LEVE_MAX_ACCOUNT_RECORDS",
    );
  }
});

it("falls back to the default port for a blank PORT, never to a random one", () => {
  expect(readConfig({ PORT: "  " }, "/").port).toBe(8787);
  expect(() => readConfig({ PORT: "-1" }, "/")).toThrow("PORT");
});
