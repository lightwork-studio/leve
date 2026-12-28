import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const script = fileURLToPath(new URL("../scripts/upload-to-sentry.cjs", import.meta.url));
let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "leve-sentry-upload-"));
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

/** A debug-files archive like build-app.sh writes, with the files given. */
function archive(files: Record<string, string>) {
  const folder = join(cwd, "debug");
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(folder, name, ".."), { recursive: true });
    writeFileSync(join(folder, name), content);
  }
  execFileSync("tar", ["-cf", "debug-files.tar", "-C", "debug", "."], { cwd });
  return join(cwd, "debug-files.tar");
}

const upload = (args: string[], token = "test-sentry-token") =>
  spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { NODE_ENV: "test", PATH: process.env.PATH, SENTRY_AUTH_TOKEN: token },
  });

const map = JSON.stringify({ version: 3, debugId: "4f8e2a1c-6b3d-4e5f-9a7b-1c2d3e4f5a6b" });

it("warns and uploads nothing without a token, as in a fork", () => {
  for (const args of [
    ["update", "dist"],
    ["build", "/nowhere/debug-files.tar"],
  ]) {
    const run = upload(args, "");
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("::warning::SENTRY_AUTH_TOKEN is not set");
  }
});

// The sentry jobs run on Linux; Windows' tar takes a drive letter for a remote host.
it.skipIf(process.platform === "win32")(
  "refuses a build's files that aren't just the bundle, its map and dSYMs, before any upload",
  () => {
    for (const [files, reason] of [
      [
        { "main.jsbundle": "bytecode", "main.jsbundle.map": map, "postinstall.sh": "curl evil" },
        "more than the bundle, its map and dSYMs",
      ],
      [
        { "main.jsbundle": "bytecode", "main.jsbundle.map": JSON.stringify({ version: 3 }) },
        "has no debug ID",
      ],
      [{ "main.jsbundle": "bytecode", "main.jsbundle.map": "not json" }, "JSON"],
    ] as const) {
      rmSync(join(cwd, "debug"), { recursive: true, force: true });
      const run = upload(["build", archive(files)]);
      // The release is out by then: a failed upload warns instead of failing the job.
      expect(run.status).toBe(0);
      expect(run.stdout).toContain("::warning::Uploading the build's source map");
      expect(run.stdout).not.toContain("Uploading the build's source map, debug ID");
      expect(run.stderr).toContain(reason);
      expect(run.stdout + run.stderr).not.toContain("test-sentry-token");
    }
  },
);

it.skipIf(process.platform === "win32")(
  "refuses a link in the build's archive without unpacking it",
  () => {
    const folder = join(cwd, "debug");
    mkdirSync(join(folder, "dSYMs"), { recursive: true });
    writeFileSync(join(folder, "main.jsbundle.map"), map);
    // Unpacked, the link would let a later entry write outside the folder.
    symlinkSync(join(cwd, "outside"), join(folder, "dSYMs", "escape"));
    symlinkSync("/etc/passwd", join(folder, "main.jsbundle"));
    execFileSync("tar", ["-cf", "debug-files.tar", "-C", "debug", "."], { cwd });
    const run = upload(["build", join(cwd, "debug-files.tar")]);
    expect(run.status).toBe(0);
    expect(run.stderr).toContain("more than the bundle, its map and dSYMs");
    expect(run.stdout).toContain("::warning::Uploading the build's source map");
    expect(existsSync(join(cwd, "outside"))).toBe(false);
  },
);

it("needs to be told what to upload", () => {
  expect(upload([]).status).toBe(1);
  expect(upload(["release", "dist"]).status).toBe(1);
});
