#!/usr/bin/env node
// Uploads what Sentry needs to show a crash in Leve's own code: the source maps of an update or of a
// native build, and a build's debug symbols. Run by the TestFlight and App Store workflows' sentry
// jobs, which hold the Sentry token and nothing else, once a release is out.
//
//   upload-to-sentry.cjs update <dir>             The export an `eas update` left (dist).
//   upload-to-sentry.cjs build <debug-files.tar>  What scripts/build-app.sh wrote beside the app.
//
// Takes SENTRY_AUTH_TOKEN, an organization token that can only upload. Without one it warns and
// uploads nothing, as in forks. The organization, project and region come from the Sentry plugin's
// entry in app.json. An upload comes after the release is out, so a failed one warns instead of
// failing the job: the release stays, and only that release's stack traces stay unreadable.
//
// A build's files come from a job that ran code from outside the lockfile, so the archive is checked
// before it is unpacked (plain files and folders of the expected names, no links, nothing outside
// it) and again after, and the runner takes no workflow commands while the Sentry CLI, which can
// quote them, runs. Each upload gets a few minutes at most.
"use strict";
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");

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
const env = {
  PATH,
  HOME,
  ...(TMPDIR && { TMPDIR }),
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

if (mode === "update") {
  // Sentry's uploader pairs each Hermes bundle in the export with its map.
  const uploader = join(
    dirname(require.resolve("@sentry/react-native/package.json", { paths: [__dirname] })),
    "scripts",
    "expo-upload-sourcemaps.js",
  );
  try {
    run(process.execPath, [uploader, input]);
  } catch {
    warn("Uploading the update's source maps to Sentry failed.");
  }
  process.exit(0);
}

/** The names a build's archive may hold, as tar lists them: the bundle, its map and the dSYMs. */
const EXPECTED = /^(\.\/)?(|main\.jsbundle|main\.jsbundle\.map|dSYMs\/.*|dSYMs)$/;

/** Refuses an archive with an entry that isn't a plain file or folder of an expected name. */
function checkArchive(archive) {
  const tar = (...args) =>
    execFileSync("tar", [...args, archive], { encoding: "utf8", env: { PATH, HOME } })
      .split("\n")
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

const work = fs.mkdtempSync(join(tmpdir(), "leve-sentry-"));
const resume = randomUUID();
let failed = false;
try {
  checkArchive(input);
  execFileSync("tar", ["-xf", input, "-C", work], { stdio: "inherit", env: { PATH, HOME } });
  const files = plainFiles(work);
  if (!files.every((name) => /^(main\.jsbundle|main\.jsbundle\.map|dSYMs\/.*)$/.test(name))) {
    throw new Error("The debug files hold more than the bundle, its map and dSYMs.");
  }
  const map = JSON.parse(fs.readFileSync(join(work, "main.jsbundle.map"), "utf8"));
  if (!/^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(map.debugId ?? "")) {
    throw new Error("The build's source map has no debug ID.");
  }
  console.log(
    `Uploading the build's source map, debug ID ${map.debugId}, and its dSYMs to Sentry.`,
  );
  console.log(`::stop-commands::${resume}`);
  const cli = (...args) => run(process.execPath, [sentryCli, ...args], { cwd: work });
  cli("sourcemaps", "upload", "--debug-id-reference", "main.jsbundle", "main.jsbundle.map");
  if (fs.existsSync(join(work, "dSYMs"))) cli("debug-files", "upload", "dSYMs");
} catch (error) {
  failed = true;
  // The message may quote the build's files, so it stays on one line of plain characters.
  console.error(String(error?.message ?? error).replace(/[^\x20-\x7e]/g, "?"));
} finally {
  console.log(`\n::${resume}::`);
  fs.rmSync(work, { recursive: true, force: true });
}
if (failed) warn("Uploading the build's source map and debug symbols to Sentry failed.");
