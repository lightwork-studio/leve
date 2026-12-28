import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

type Call = {
  command: string;
  args: string[];
  release?: string;
  /** What the signer that `eas build` starts is told. */
  signer?: { plugin?: string; runtime?: string; unsignedApp?: string };
  submitKey?: string;
  /** The submission key file's contents while the command ran, if it existed. */
  submitKeyFile?: string;
  /** Names of the App Store Connect and GitHub credentials in the command's environment. */
  secretEnv: string[];
};

let cwd: string;
let mobile: string;
let profile: string;
let easConfig: string;
let log: string;
let output: string;
let stdout: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "leve-deploy-ios-"));
  const bin = join(cwd, "bin");
  mobile = join(cwd, "mobile");
  profile = join(mobile, "eas.json");
  log = join(cwd, "eas-calls.jsonl");
  output = join(cwd, "github-output");
  mkdirSync(bin);
  mkdirSync(join(mobile, "scripts"), { recursive: true });
  copyFileSync(
    new URL("../scripts/deploy-ios.sh", import.meta.url),
    join(mobile, "scripts", "deploy-ios.sh"),
  );
  easConfig = readFileSync(new URL("../eas.json", import.meta.url), "utf8");
  writeFileSync(profile, easConfig);
  // Stands in for the runtime lookup and EAS: answers from the test's settings and records each
  // command with what eas.json said while it ran.
  writeFileSync(
    join(bin, "pnpm"),
    `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (args[0] !== "exec" || args[1] !== "eas" || process.env.LEVE_APP_VARIANT !== "preview") process.exit(2);
const command = args[2];
const secretEnv = Object.keys(process.env).filter((name) =>
  name.startsWith("ASC_") || name === "GH_TOKEN" || name === "SENTRY_AUTH_TOKEN");
if (command === "env:exec" && secretEnv.length > 0) process.exit(4);
if (command === "env:exec" && args[3] === "preview" &&
    args[4] === "EXPO_NO_DOTENV=1 pnpm exec expo-updates runtimeversion:resolve --platform ios --workflow managed") {
  console.log('{"runtimeVersion":"test-runtime"}');
  process.exit(0);
}
const config = JSON.parse(readFileSync("eas.json", "utf8"));
appendFileSync(process.env.TEST_EAS_LOG, JSON.stringify({
  command,
  args: args.slice(3),
  release: process.env.EXPO_PUBLIC_RELEASE_NUMBER,
  signer: command === "build" ? {
    plugin: process.env.EAS_LOCAL_BUILD_PLUGIN_PATH,
    runtime: process.env.LEVE_EXPECTED_RUNTIME,
    unsignedApp: process.env.LEVE_UNSIGNED_APP,
  } : undefined,
  submitKey: config.submit.preview.ios.ascApiKeyPath,
  submitKeyFile: config.submit.preview.ios.ascApiKeyPath && existsSync(config.submit.preview.ios.ascApiKeyPath)
    ? readFileSync(config.submit.preview.ios.ascApiKeyPath, "utf8")
    : undefined,
  secretEnv,
}) + "\\n");
// What the untrusted app could make the signer or the upload print.
if (command !== "update") console.error("::set-output name=built::forged-in-" + command);
if (command === "build") {
  if (process.env.TEST_SIGNING_FAILS === "true") process.exit(5);
  writeFileSync(args[args.indexOf("--output") + 1], "the signed app");
} else if (command === "submit" && process.env.TEST_SUBMIT_FAILS === "true") {
  process.exit(1);
} else if (!["update", "submit"].includes(command)) {
  process.exit(1);
}
`,
    { mode: 0o755 },
  );
  // Stands in for GitHub: answers with the newest recorded build's runtime, or fails. The query is
  // checked in full, since one that finds nothing would only show as a build on every push.
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node
const [, , , path, option, filter] = process.argv;
if (process.env.GH_TOKEN !== "test-token" || process.env.TEST_GITHUB_FAILS === "true") process.exit(1);
if (path !== "repos/test/leve/deployments?environment=testflight&task=ios-build&per_page=1") process.exit(3);
if (option !== "--jq" || filter !== '.[0].payload.runtime // ""') process.exit(3);
console.log(process.env.TEST_NEWEST_BUILD);
`,
    { mode: 0o755 },
  );
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Leve Test");
  git("config", "user.email", "test@example.com");
  git("config", "commit.gpgsign", "false");
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

function git(...args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function deploy({
  newestBuild = "",
  githubFails = false,
  forceBuild = false,
  buildHere = false,
  releaseBase = "",
  submitFails = false,
  signingFails = false,
  decidedRuntime = "",
  sha = "",
  decided = false,
} = {}): Call[] {
  writeFileSync(log, "");
  writeFileSync(output, "");
  stdout = execFileSync("bash", [join(mobile, "scripts", "deploy-ios.sh")], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      PATH: `${join(cwd, "bin")}${delimiter}${process.env.PATH ?? ""}`,
      CI: "true",
      GITHUB_REF: sha && "refs/heads/main",
      GITHUB_SHA: sha,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: "",
      GITHUB_REPOSITORY: "test/leve",
      GH_TOKEN: "test-token",
      FORCE_BUILD: forceBuild ? "true" : "false",
      COMMIT: "",
      LEVE_RELEASE_BASE: releaseBase,
      LEVE_UNSIGNED_APP: buildHere ? "unsigned.tar" : "",
      LEVE_DECIDED: decided ? "true" : "false",
      LEVE_DECIDED_RUNTIME: decidedRuntime,
      ASC_API_KEY_P8: "test-key",
      ASC_API_KEY_ID: "test",
      ASC_API_ISSUER_ID: "test",
      SENTRY_AUTH_TOKEN: "test-sentry-token",
      TEST_EAS_LOG: log,
      TEST_NEWEST_BUILD: newestBuild,
      TEST_GITHUB_FAILS: githubFails ? "true" : "false",
      TEST_SUBMIT_FAILS: submitFails ? "true" : "false",
      TEST_SIGNING_FAILS: signingFails ? "true" : "false",
    },
  });
  return calls();
}

const calls = () =>
  readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Call);
const commands = () => calls().map((call) => call.command);

const flag = (call: Call | undefined, name: string) => call?.args[call.args.indexOf(name) + 1];

it("signs the app another job built, uploads it to TestFlight, then reports its runtime", {
  timeout: 30_000,
}, () => {
  git("commit", "-q", "--allow-empty", "-m", "First merge");

  // Without a built app, a new runtime only asks for one.
  expect(deploy({ releaseBase: "17" })).toEqual([]);
  expect(readFileSync(output, "utf8")).toBe("build=true\nruntime=test-runtime\nrelease=18\n");

  const [build, submit, ...rest] = deploy({ buildHere: true, decidedRuntime: "test-runtime" });
  expect(commands()).toEqual(["build", "submit"]);
  expect(rest).toEqual([]);
  expect(stdout).not.toContain("::warning::");
  // No EAS command gets the GitHub token or the App Store Connect key in its environment: submit
  // reads the key's file.
  for (const call of calls()) expect(call.secretEnv).toEqual([]);
  expect(build?.args).toEqual(
    expect.arrayContaining(["--local", "--profile", "preview", "--freeze-credentials"]),
  );
  // In place of a build, eas-cli starts the signer.
  expect(build?.signer?.plugin).toMatch(/\/scripts\/eas-local-build\.cjs$/);
  expect(build?.signer).toMatchObject({
    runtime: "test-runtime",
    unsignedApp: "unsigned.tar",
  });
  expect(build?.args).not.toContain("--auto-submit");
  // The key isn't in eas.json until the upload.
  expect(build?.submitKey).toBeUndefined();
  const ipa = flag(build, "--output");
  expect(ipa).toMatch(/LevePreview\.ipa$/);
  expect(flag(submit, "--path")).toBe(ipa);
  expect(submit?.submitKeyFile).toBe("test-key\n");
  expect(readFileSync(output, "utf8")).toBe("built=test-runtime\n");
  expect(readFileSync(profile, "utf8")).toBe(easConfig);
  expect(existsSync(ipa ?? "")).toBe(false);
  expect(existsSync(submit?.submitKey ?? "")).toBe(false);

  // Nothing the app makes the signer print is taken for a command to the runner.
  const [, token, printed] =
    stdout.match(/::stop-commands::([0-9a-f-]{36})\n([\s\S]*)\n::\1::\n/) ?? [];
  expect(token).toBeDefined();
  expect(printed).toContain("::set-output name=built::forged-in-build");
  expect(printed).toContain("::set-output name=built::forged-in-submit");
  expect(stdout.replace(printed ?? "", "")).not.toContain("::set-output");

  // A runtime that differs between Linux and macOS is worth a warning: every later push would
  // need a build.
  deploy({ buildHere: true, decidedRuntime: "linux-runtime" });
  expect(stdout).toContain("::warning::Linux resolved runtime linux-runtime");
});

it("is recorded by the TestFlight workflow where the script looks", () => {
  const workflow = readFileSync(
    new URL("../../../.github/workflows/testflight.yml", import.meta.url),
    "utf8",
  );
  const job = workflow.split(/^ {2}(?=[\w-]+:\r?$)/m).find((text) => text.startsWith("record:"));
  expect(job).toContain("-f environment=testflight -f task=ios-build");
  expect(job).toContain('-f "payload[runtime]=$RUNTIME"');
});

it("reports no build when TestFlight refuses it, so the next commit builds again", {
  timeout: 30_000,
}, () => {
  git("commit", "-q", "--allow-empty", "-m", "First merge");
  expect(() => deploy({ buildHere: true, submitFails: true })).toThrow();
  expect(commands()).toEqual(["build", "submit"]);
  expect(readFileSync(output, "utf8")).toBe("");
  expect(readFileSync(profile, "utf8")).toBe(easConfig);
});

it("uploads nothing when the signer refuses the app", { timeout: 30_000 }, () => {
  git("commit", "-q", "--allow-empty", "-m", "First merge");
  expect(() => deploy({ buildHere: true, signingFails: true })).toThrow();
  expect(commands()).toEqual(["build"]);
  expect(readFileSync(output, "utf8")).toBe("");
});

it("ships only main's newest commit, or a finished build that later runs waited for", {
  timeout: 30_000,
}, () => {
  git("commit", "-q", "--allow-empty", "-m", "First merge");
  const sha = git("rev-parse", "HEAD");
  git("remote", "add", "origin", cwd);
  expect(deploy({ sha, newestBuild: "test-runtime" })).toHaveLength(1);
  git("commit", "-q", "--allow-empty", "-m", "Second merge");
  expect(deploy({ sha, newestBuild: "test-runtime" })).toEqual([]);
  expect(deploy({ sha, buildHere: true })).toEqual([]);
  expect(stdout).toContain("is no longer the tip of refs/heads/main");
  deploy({ sha, buildHere: true, decided: true });
  expect(commands()).toEqual(["build", "submit"]);
});

it("updates the newest build when it has this runtime, numbering releases", {
  timeout: 30_000,
}, () => {
  git("commit", "-q", "--allow-empty", "-m", "First merge");
  git("commit", "-q", "--allow-empty", "-m", "Second merge");
  const second = git("rev-parse", "--short", "HEAD");
  const update = (release: string) => [expect.objectContaining({ command: "update", release })];
  const newestBuild = "test-runtime";

  const published = deploy({ newestBuild });
  expect(published).toEqual(update("2"));
  // Not even the Sentry token reaches eas; the workflow's sentry job uploads the source maps.
  expect(published[0]?.secretEnv).toEqual([]);
  expect(flag(published[0], "--message")).toBe(`Release 2 (${second}) Second merge`);
  expect(readFileSync(output, "utf8")).toBe("updated=true\n");
  expect(deploy({ newestBuild, releaseBase: "17" })).toEqual(update("19"));
  // The macOS job decides again: a build recorded while it waited gets an update instead. It
  // reports no build of its own, so nothing is recorded twice.
  const waited = deploy({ newestBuild, buildHere: true });
  expect(waited).toEqual(update("2"));
  expect(waited[0]?.secretEnv).toEqual([]);
  expect(readFileSync(output, "utf8")).toBe("updated=true\n");
});

it("asks for a build when the newest one has another runtime or a build is forced", {
  timeout: 30_000,
}, () => {
  git("commit", "-q", "--allow-empty", "-m", "First merge");
  for (const options of [
    { newestBuild: "other-runtime" },
    { newestBuild: "test-runtime", forceBuild: true },
  ]) {
    expect(deploy(options)).toEqual([]);
    expect(readFileSync(output, "utf8")).toBe("build=true\nruntime=test-runtime\nrelease=1\n");
  }
});

it("stops when GitHub can't say which build is newest", { timeout: 30_000 }, () => {
  git("commit", "-q", "--allow-empty", "-m", "First merge");
  // Neither an hour's build nor an update is right on a failed lookup: the job can be re-run.
  for (const buildHere of [false, true]) {
    expect(() => deploy({ githubFails: true, buildHere })).toThrow();
    expect(commands()).toEqual([]);
    expect(readFileSync(output, "utf8")).toBe("");
  }
});
