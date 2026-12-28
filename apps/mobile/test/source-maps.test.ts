// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const scripts = fileURLToPath(new URL("../scripts/", import.meta.url));
const debugId = "4f8e2a1c-6b3d-4e5f-9a7b-1c2d3e4f5a6b";
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "leve-source-maps-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Writes a .map file as Hermes and Metro do, with the fields given. */
function mapFile(fields: Record<string, unknown>, name = "main.jsbundle.map") {
  const path = join(dir, name);
  writeFileSync(
    path,
    JSON.stringify({
      version: 3,
      sources: ["/src/app.tsx"],
      sourcesContent: ["export default 1;"],
      names: [],
      mappings: "AAAA",
      ...fields,
    }),
  );
  return path;
}

const check = (path: string) =>
  spawnSync(process.execPath, [join(scripts, "source-map.cjs"), path], { encoding: "utf8" });

it("reads a real .map file's debug ID, as build-app.sh checks it", () => {
  // A .map file isn't JavaScript: build-app.sh once `require`d it, which never passed.
  const run = check(mapFile({ debugId }));
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
  expect(run.stdout.trim()).toBe(debugId);
  expect(check(mapFile({ debug_id: debugId })).stdout.trim()).toBe(debugId);
  const script = readFileSync(join(scripts, "build-app.sh"), "utf8");
  expect(script).toContain('node scripts/source-map.cjs "$SOURCEMAP_FILE"');
  expect(script).not.toMatch(/require\([^)]*SOURCEMAP|require\(process\.argv/);
});

it("refuses a map without a debug ID, one that isn't JSON, and one naming files it doesn't hold", () => {
  for (const [path, reason] of [
    [mapFile({}, "a.map"), "no debug ID"],
    [mapFile({ debugId: "not-an-id" }, "b.map"), "no debug ID"],
    [mapFile({ debugId, sources: ["/etc/passwd"], sourcesContent: [] }, "c.map"), "without its"],
    [
      mapFile({ debugId, sources: ["C:\\Users\\x\\.npmrc"], sourcesContent: [null] }, "d.map"),
      "without",
    ],
    [
      mapFile({ debugId, sources: ["file:///root/.ssh/id"], sourcesContent: undefined }, "e.map"),
      "without",
    ],
  ] as const) {
    const run = check(path);
    expect(run.status, path).toBe(1);
    expect(run.stderr).toContain(reason);
  }
  writeFileSync(join(dir, "bad.map"), "module.exports = 1");
  expect(check(join(dir, "bad.map")).status).toBe(1);
});

/**
 * The compose wrapper beside stand-ins for React Native's compose script, which writes a composed
 * map without the debug ID, and, when given, Sentry's copy-debugid.js.
 */
function composeLayout({ sentry }: { sentry: boolean }) {
  const app = join(dir, "app");
  mkdirSync(join(app, "scripts"), { recursive: true });
  copyFileSync(
    join(scripts, "compose-source-maps.cjs"),
    join(app, "scripts", "compose-source-maps.cjs"),
  );
  const rn = join(app, "node_modules", "react-native");
  mkdirSync(join(rn, "scripts"), { recursive: true });
  writeFileSync(join(rn, "package.json"), JSON.stringify({ name: "react-native" }));
  writeFileSync(
    join(rn, "scripts", "compose-source-maps.js"),
    `require("node:fs").writeFileSync(process.argv[process.argv.indexOf("-o") + 1], '{"version":3}');`,
  );
  if (sentry) {
    const copy = join(app, "node_modules", "@sentry", "react-native");
    mkdirSync(join(copy, "scripts"), { recursive: true });
    writeFileSync(join(copy, "package.json"), JSON.stringify({ name: "@sentry/react-native" }));
    copyFileSync(
      fileURLToPath(
        new URL("../node_modules/@sentry/react-native/scripts/copy-debugid.js", import.meta.url),
      ),
      join(copy, "scripts", "copy-debugid.js"),
    );
  }
  const packager = mapFile({ debugId }, "packager.map");
  const composed = join(dir, "composed.map");
  const run = spawnSync(
    process.execPath,
    [
      join(app, "scripts", "compose-source-maps.cjs"),
      packager,
      join(dir, "hermes.map"),
      "-o",
      composed,
    ],
    // pnpm points NODE_PATH at its store, where Sentry's package would always be found.
    { encoding: "utf8", env: { NODE_ENV: "test", PATH: process.env.PATH ?? "" } },
  );
  return { run, composed: () => JSON.parse(readFileSync(composed, "utf8")) };
}

it("composes the Hermes map and copies the debug ID over with Sentry's script", () => {
  const { run, composed } = composeLayout({ sentry: true });
  expect(run.status).toBe(0);
  expect(composed()).toMatchObject({ debugId, debug_id: debugId });
});

it("never fails a Release build over Sentry, even when its package can't be found", () => {
  const { run, composed } = composeLayout({ sentry: false });
  expect(run.status).toBe(0);
  expect(run.stdout).toContain("warning: The debug ID wasn't copied");
  expect(composed()).toEqual({ version: 3 });
});
