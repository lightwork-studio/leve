#!/usr/bin/env node
// Uploads what Sentry needs to show a crash in Leve's own code: the source maps of an update or of
// a native build, and a build's debug symbols. Run by the TestFlight and App Store workflows'
// sentry jobs, which hold the Sentry token and nothing else, once a release is out.
//
//   upload-to-sentry.cjs update <dir>             An update's bundles and maps (_expo/static/js).
//   upload-to-sentry.cjs build <debug-files.tar>  What scripts/build-app.sh wrote beside the app.
//
// Takes SENTRY_AUTH_TOKEN, an organization token that can only upload. Without one it warns and
// uploads nothing, as in forks. The organization, project and region come from the Sentry plugin's
// entry in app.json. An upload comes after the release is out, so a failed one warns instead of
// failing the job: the release stays, and only that release's stack traces stay unreadable.
//
// Both kinds of files come from jobs that ran code from outside the lockfile, so they are checked
// first: plain files of the expected names, no links, nothing outside the folder (a build's archive
// before it is unpacked and again after), and maps with a debug ID that name no file by path
// without its content (scripts/source-map.cjs). The Sentry CLI doesn't rewrite the maps, so it
// reads no other file, and the runner takes no workflow commands while it runs, since it can quote
// the files. Each upload gets a few minutes at most.
"use strict";
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { basename, dirname, join } = require("node:path");
const { checkSourceMap, nameDebugId } = require("./source-map.cjs");

const [mode, input] = process.argv.slice(2);
const token = process.env.SENTRY_AUTH_TOKEN ?? "";
delete process.env.SENTRY_AUTH_TOKEN;

function warn(message) {
  console.log(`::warning::${message}`);
}

if (!["update", "build"].includes(mode) || !input) {
  console.error("Expected: upload-to-sentry.cjs update <dir> | build <debug-files.tar>");
  process.exit(1);
}
if (!token) {
  warn(`SENTRY_AUTH_TOKEN is not set, so the ${mode}'s source maps weren't uploaded to Sentry.`);
  process.exit(0);
}

const plugin = require("../app.json").expo.plugins.find(
  (entry) => Array.isArray(entry) && entry[0] === "@sentry/react-native/expo",
)?.[1];
if (!plugin?.organization || !plugin.project || !plugin.url) {
  console.error("app.json has no organization, project and url for @sentry/react-native/expo.");
  process.exit(1);
}
const { PATH, HOME, TMPDIR } = process.env;
// The CLI reads settings from .sentryclirc in its home folder and from a .env file: it gets an
// empty home and no .env, so only what is set here applies.
const cliHome = fs.mkdtempSync(join(tmpdir(), "leve-sentry-home-"));
process.on("exit", () => fs.rmSync(cliHome, { recursive: true, force: true }));
const env = {
  PATH,
  HOME: cliHome,
  ...(TMPDIR && { TMPDIR }),
  SENTRY_LOAD_DOTENV: "0",
  SENTRY_AUTH_TOKEN: token,
  SENTRY_ORG: plugin.organization,
  SENTRY_PROJECT: plugin.project,
  SENTRY_URL: plugin.url,
};
const UPLOAD_TIMEOUT_MS = 5 * 60_000;
const run = (command, args, options = {}) =>
  execFileSync(command, args, {
    stdio: "inherit",
    env,
    timeout: UPLOAD_TIMEOUT_MS,
    killSignal: "SIGKILL",
    ...options,
  });
const sentryCli = join(
  dirname(require.resolve("@sentry/cli/package.json", { paths: [__dirname] })),
  "bin",
  "sentry-cli",
);

/** The names an update's export may hold: a folder per platform, Hermes bundles and their maps. */
const UPDATE_FILE = /^(ios|android)\/([\w.-]+\.hbc(\.map)?)?$/;

/** The names a build's archive may hold, as tar lists them: the bundle, its map and the dSYMs. */
const EXPECTED = /^(\.\/)?(|main\.jsbundle|main\.jsbundle\.map|dSYMs\/.*|dSYMs)$/;

/** Refuses an archive with an entry that isn't a plain file or folder of an expected name. */
function checkArchive(archive) {
  // Named from its own folder: GNU tar takes a drive letter for a remote host.
  const tar = (...args) =>
    execFileSync("tar", [...args, basename(archive)], {
      encoding: "utf8",
      env: { PATH, HOME },
      cwd: dirname(archive),
    })
      .split(/\r?\n/)
      .filter(Boolean);
  const names = tar("-tf");
  const kinds = tar("-tvf").map((line) => line[0]);
  if (names.length === 0 || names.length !== kinds.length) {
    throw new Error("The debug files' archive can't be read.");
  }
  names.forEach((name, index) => {
    const path = name.replace(/\/$/, "");
    if (
      !EXPECTED.test(name) ||
      path.split("/").includes("..") ||
      name.startsWith("/") ||
      !["-", "d"].includes(kinds[index])
    ) {
      throw new Error("The debug files hold more than the bundle, its map and dSYMs.");
    }
  });
}

/** Every path under root, refusing links and anything else that isn't a plain file or a folder. */
function plainFiles(root, path = "") {
  return fs.readdirSync(join(root, path), { withFileTypes: true }).flatMap((entry) => {
    const name = path ? `${path}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return [`${name}/`, ...plainFiles(root, name)];
    if (entry.isFile()) return [name];
    throw new Error(`The debug files hold ${name}, which isn't a plain file.`);
  });
}

/**
 * Runs the uploads with the runner taking no workflow commands, and turns a failure into a warning
 * on one line of plain characters, since its message may quote the files.
 */
function guarded(what, upload) {
  const resume = randomUUID();
  let failed = false;
  console.log(`::stop-commands::${resume}`);
  try {
    upload();
  } catch (error) {
    failed = true;
    console.error(String(error?.message ?? error).replace(/[^\x20-\x7e]/g, "?"));
  } finally {
    console.log(`\n::${resume}::`);
  }
  if (failed) warn(`Uploading ${what} to Sentry failed.`);
}

/** Uploads a bundle and its map, matched by the debug ID both carry, as they are. */
function uploadMap(cwd, bundle, map) {
  nameDebugId(join(cwd, map));
  run(
    process.execPath,
    [sentryCli, "sourcemaps", "upload", "--debug-id-reference", "--no-rewrite", bundle, map],
    { cwd },
  );
}

if (mode === "update") {
  // An update's export: Hermes bundles, each with its map beside it, by platform.
  guarded("the update's source maps", () => {
    const files = plainFiles(input);
    const bundles = files.filter((name) => name.endsWith(".hbc"));
    const maps = files.filter((name) => name.endsWith(".map"));
    if (
      bundles.length === 0 ||
      !files.every((name) => UPDATE_FILE.test(name)) ||
      !maps.every((map) => files.includes(map.slice(0, -4)))
    ) {
      throw new Error("The update holds more than Hermes bundles and their maps.");
    }
    for (const bundle of bundles) {
      if (!files.includes(`${bundle}.map`)) throw new Error(`${bundle} has no source map.`);
      const debugId = checkSourceMap(join(input, `${bundle}.map`));
      console.log(`Uploading ${bundle}'s source map, debug ID ${debugId}.`);
      uploadMap(input, bundle, `${bundle}.map`);
    }
  });
  process.exit(0);
}

const work = fs.mkdtempSync(join(tmpdir(), "leve-sentry-"));
try {
  guarded("the build's source map and debug symbols", () => {
    checkArchive(input);
    execFileSync("tar", ["-xf", basename(input), "-C", work], {
      stdio: "inherit",
      env: { PATH, HOME },
      cwd: dirname(input),
    });
    const files = plainFiles(work);
    if (!files.every((name) => /^(main\.jsbundle|main\.jsbundle\.map|dSYMs\/.*)$/.test(name))) {
      throw new Error("The debug files hold more than the bundle, its map and dSYMs.");
    }
    const debugId = checkSourceMap(join(work, "main.jsbundle.map"));
    console.log(`Uploading the build's source map, debug ID ${debugId}, and its dSYMs to Sentry.`);
    uploadMap(work, "main.jsbundle", "main.jsbundle.map");
    if (fs.existsSync(join(work, "dSYMs"))) {
      run(process.execPath, [sentryCli, "debug-files", "upload", "dSYMs"], { cwd: work });
    }
  });
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
