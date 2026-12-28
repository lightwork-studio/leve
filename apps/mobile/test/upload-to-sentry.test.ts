import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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

const upload = (args: string[], token = "test-sentry-token", from = script) =>
  spawnSync(process.execPath, [from, ...args], {
    encoding: "utf8",
    env: { NODE_ENV: "test", PATH: process.env.PATH, SENTRY_AUTH_TOKEN: token },
  });

const debugId = "4f8e2a1c-6b3d-4e5f-9a7b-1c2d3e4f5a6b";
const map = JSON.stringify({ version: 3, debugId });
/** A map like Hermes and Metro write: sources by project path, each with its content. */
const realMap = (id = debugId) =>
  JSON.stringify({
    version: 3,
    sources: ["/src/app.tsx", "/node_modules/react/index.js"],
    sourcesContent: ["export default 1;", "module.exports = {};"],
    names: [],
    mappings: "AAAA",
    debugId: id,
  });

interface Call {
  args: string[];
  cwd: string;
  token: string | undefined;
  env: string[];
  dotenv: string | undefined;
  home: string[] | null;
  maps: Record<string, { debugId?: string; debug_id?: string }>;
}

/**
 * The uploader beside a stand-in for the Sentry CLI, which notes each call instead of uploading:
 * its arguments, folder, environment and the maps it was given.
 */
function withFakeCli() {
  const app = join(cwd, "app");
  mkdirSync(join(app, "scripts"), { recursive: true });
  for (const name of ["upload-to-sentry.cjs", "source-map.cjs"]) {
    copyFileSync(
      fileURLToPath(new URL(`../scripts/${name}`, import.meta.url)),
      join(app, "scripts", name),
    );
  }
  copyFileSync(fileURLToPath(new URL("../app.json", import.meta.url)), join(app, "app.json"));
  const cli = join(app, "node_modules", "@sentry", "cli");
  mkdirSync(join(cli, "bin"), { recursive: true });
  writeFileSync(join(cli, "package.json"), JSON.stringify({ name: "@sentry/cli" }));
  writeFileSync(
    join(cli, "bin", "sentry-cli"),
    `const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const maps = {};
for (const arg of args) if (arg.endsWith(".map")) maps[arg] = JSON.parse(fs.readFileSync(arg, "utf8"));
const home = process.env.HOME && fs.existsSync(process.env.HOME) ? fs.readdirSync(process.env.HOME) : null;
const call = { args, cwd: process.cwd(), token: process.env.SENTRY_AUTH_TOKEN,
  env: Object.keys(process.env).filter((key) => key.startsWith("SENTRY_")).sort(), maps,
  dotenv: process.env.SENTRY_LOAD_DOTENV, home };
fs.appendFileSync(path.join(__dirname, "..", "calls.jsonl"), JSON.stringify(call) + "\\n");
`,
  );
  return {
    script: join(app, "scripts", "upload-to-sentry.cjs"),
    calls: (): Call[] => {
      const log = join(cli, "calls.jsonl");
      return existsSync(log)
        ? readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
        : [];
    },
  };
}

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

it("refuses a build's files that aren't just the bundle, its map and dSYMs, before any upload", () => {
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
});

// Windows makes links only with a privilege tests don't have.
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

it("uploads a build's bundle and map as they are, and its dSYMs, with the token alone", () => {
  const fake = withFakeCli();
  const tar = archive({
    "main.jsbundle": "bytecode",
    "main.jsbundle.map": realMap(),
    "dSYMs/Leve.app.dSYM/Contents/Info.plist": "<plist/>",
  });
  const run = upload(["build", tar], "test-sentry-token", fake.script);
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
  expect(run.stdout).not.toContain("::warning::");
  expect(run.stdout).toContain(`debug ID ${debugId}`);
  const [maps, dsyms, ...rest] = fake.calls();
  expect(rest).toEqual([]);
  // --no-rewrite: the CLI reads no file the map names.
  expect(maps?.args).toEqual([
    "sourcemaps",
    "upload",
    "--debug-id-reference",
    "--no-rewrite",
    "main.jsbundle",
    "main.jsbundle.map",
  ]);
  expect(maps?.maps["main.jsbundle.map"]).toMatchObject({ debugId, debug_id: debugId });
  expect(dsyms?.args).toEqual(["debug-files", "upload", "dSYMs"]);
  for (const call of [maps, dsyms]) {
    expect(call?.token).toBe("test-sentry-token");
    expect(call?.env).toEqual([
      "SENTRY_AUTH_TOKEN",
      "SENTRY_LOAD_DOTENV",
      "SENTRY_ORG",
      "SENTRY_PROJECT",
      "SENTRY_URL",
    ]);
    // No .env file and an empty home, so no .sentryclirc changes where the token goes.
    expect(call?.dotenv).toBe("0");
    expect(call?.home).toEqual([]);
  }
  // The workflow commands the CLI could quote are off while it runs.
  const stop = /::stop-commands::([0-9a-f-]{36})/.exec(run.stdout);
  expect(stop).not.toBeNull();
  expect(run.stdout.indexOf(`::${stop?.[1]}::`)).toBeGreaterThan(
    run.stdout.indexOf(stop?.[0] ?? ""),
  );
});

it("uploads an update's Hermes bundles with their maps, after the same checks", () => {
  const fake = withFakeCli();
  const update = join(cwd, "update");
  mkdirSync(join(update, "ios"), { recursive: true });
  writeFileSync(join(update, "ios", "index-abc.hbc"), "bytecode");
  writeFileSync(join(update, "ios", "index-abc.hbc.map"), realMap());
  const run = upload(["update", update], "test-sentry-token", fake.script);
  expect(run.stderr).toBe("");
  expect(run.stdout).not.toContain("::warning::");
  expect(run.stdout).toMatch(/::stop-commands::/);
  const calls = fake.calls();
  expect(calls.map(({ args }) => args)).toEqual([
    [
      "sourcemaps",
      "upload",
      "--debug-id-reference",
      "--no-rewrite",
      "ios/index-abc.hbc",
      "ios/index-abc.hbc.map",
    ],
  ]);
  expect(calls[0]?.maps["ios/index-abc.hbc.map"]).toMatchObject({ debug_id: debugId });
});

it("refuses an update with anything but Hermes bundles and their maps, and uploads nothing", () => {
  const fake = withFakeCli();
  for (const [files, reason] of [
    [
      { "ios/index-abc.hbc": "bytecode", "ios/index-abc.hbc.map": realMap(), "ios/run.sh": "x" },
      "more than Hermes",
    ],
    [{ "ios/index-abc.hbc": "bytecode" }, "has no source map"],
    [
      { "ios/index-abc.hbc": "bytecode", "ios/index-abc.hbc.map": map.replace(debugId, "") },
      "no debug ID",
    ],
    [
      {
        "ios/index-abc.hbc": "bytecode",
        "ios/index-abc.hbc.map": JSON.stringify({
          version: 3,
          debugId,
          sources: ["/proc/self/environ"],
        }),
      },
      "by path without its content",
    ],
  ] as const) {
    const update = join(cwd, "update");
    rmSync(update, { recursive: true, force: true });
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(join(update, name, ".."), { recursive: true });
      writeFileSync(join(update, name), content);
    }
    const run = upload(["update", update], "test-sentry-token", fake.script);
    expect(run.status).toBe(0);
    expect(run.stderr).toContain(reason);
    expect(run.stdout).toContain("::warning::Uploading the update's source maps to Sentry failed.");
  }
  expect(fake.calls()).toEqual([]);
});

it("needs to be told what to upload", () => {
  expect(upload([]).status).toBe(1);
  expect(upload(["release", "dist"]).status).toBe(1);
});
