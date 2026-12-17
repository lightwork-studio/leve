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
    join(bin, "npx"),
    `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (process.env.LEVE_APP_VARIANT !== "preview") process.exit(2);
const command = args[2];
const secretEnv = Object.keys(process.env).filter((name) => name.startsWith("ASC_") || name === "GH_TOKEN");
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
  release: command === "update"
    ? process.env.EXPO_PUBLIC_RELEASE_NUMBER
    : config.build.preview.env.EXPO_PUBLIC_RELEASE_NUMBER,
  submitKey: config.submit.preview.ios.ascApiKeyPath,
  submitKeyFile: config.submit.preview.ios.ascApiKeyPath && existsSync(config.submit.preview.ios.ascApiKeyPath)
    ? readFileSync(config.submit.preview.ios.ascApiKeyPath, "utf8")
    : undefined,
  secretEnv,
}) + "\\n");
if (command === "build") {
  writeFileSync(args[args.indexOf("--output") + 1], process.env.TEST_APP_RUNTIME);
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
  // Reads the runtime from the "app" the fake build wrote: its contents are just that.
  writeFileSync(
    join(bin, "unzip"),
    `#!/usr/bin/env node
const [, , print, ipa, entry] = process.argv;
if (print !== "-p" || entry !== "Payload/*.app/EXUpdates.bundle/fingerprint") process.exit(11);
process.stdout.write(require("node:fs").readFileSync(ipa, "utf8"));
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
  appRuntime = "test-runtime",
  decidedRuntime = "",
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
      GITHUB_REF: "",
      GITHUB_SHA: "",
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: "",
      GITHUB_REPOSITORY: "test/leve",
      GH_TOKEN: "test-token",
      FORCE_BUILD: forceBuild ? "true" : "false",
      COMMIT: "",
      LEVE_RELEASE_BASE: releaseBase,
      LEVE_BUILD_HERE: buildHere ? "true" : "false",
      LEVE_DECIDED_RUNTIME: decidedRuntime,
      ASC_API_KEY_P8: "test-key",
      ASC_API_KEY_ID: "test",
      ASC_API_ISSUER_ID: "test",
      TEST_EAS_LOG: log,
      TEST_NEWEST_BUILD: newestBuild,
      TEST_GITHUB_FAILS: githubFails ? "true" : "false",
      TEST_SUBMIT_FAILS: submitFails ? "true" : "false",
      TEST_APP_RUNTIME: appRuntime,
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

it("builds on the macOS runner, uploads to TestFlight, then reports the build's runtime", {
  timeout: 30_000,
}, () => {
  git("commit", "-q", "--allow-empty", "-m", "First merge");

  // Outside the macOS job, a new runtime only asks for a build.
  expect(deploy()).toEqual([]);
  expect(readFileSync(output, "utf8")).toBe("build=true\nruntime=test-runtime\n");

  const [build, submit, ...rest] = deploy({ buildHere: true, decidedRuntime: "test-runtime" });
  expect(commands()).toEqual(["build", "submit"]);
  expect(rest).toEqual([]);
  expect(stdout).not.toContain("::warning::");
  // No EAS command gets the GitHub token or the App Store Connect key in its environment: submit
  // reads the key's file.
  for (const call of calls()) expect(call.secretEnv).toEqual([]);
  expect(build?.args).toEqual(expect.arrayContaining(["--local", "--profile", "preview"]));
  expect(build?.args).not.toContain("--auto-submit");
  expect(build?.release).toBe("1");
  // The build runs dependency code: the key isn't in eas.json yet either.
  expect(build?.submitKey).toBeUndefined();
  const ipa = flag(build, "--output");
  expect(ipa).toMatch(/LevePreview\.ipa$/);
  expect(flag(submit, "--path")).toBe(ipa);
  expect(submit?.submitKeyFile).toBe("test-key\n");
  expect(readFileSync(output, "utf8")).toBe("built=test-runtime\n");
  expect(readFileSync(profile, "utf8")).toBe(easConfig);
  expect(existsSync(ipa ?? "")).toBe(false);
  expect(existsSync(submit?.submitKey ?? "")).toBe(false);

  // A runtime that differs between Linux and macOS is worth a warning: every later push would
  // need this job.
  deploy({ buildHere: true, decidedRuntime: "linux-runtime" });
  expect(stdout).toContain("::warning::deploy-ios resolved runtime linux-runtime");
});

it("is recorded by the Release workflow where the script looks", () => {
  const workflow = readFileSync(
    new URL("../../../.github/workflows/release.yml", import.meta.url),
    "utf8",
  );
  const job = workflow.split(/^ {2}(?=[\w-]+:\r?$)/m).find((text) => text.startsWith("record-ios"));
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

it("fails when the app's own runtime isn't the one resolved here", { timeout: 30_000 }, () => {
  git("commit", "-q", "--allow-empty", "-m", "First merge");
  // Recording it would make later commits rebuild every time, or publish updates no build takes.
  expect(() => deploy({ buildHere: true, appRuntime: "other-runtime" })).toThrow(
    /its runtime is other-runtime, not test-runtime/,
  );
  expect(() => deploy({ buildHere: true, appRuntime: "" })).toThrow(/its runtime is unreadable/);
  expect(commands()).toEqual(["build", "submit"]);
  expect(readFileSync(output, "utf8")).toBe("");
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
  expect(flag(published[0], "--message")).toBe(`Release 2 (${second}) Second merge`);
  expect(readFileSync(output, "utf8")).toBe("");
  expect(deploy({ newestBuild, releaseBase: "17" })).toEqual(update("19"));
  // The macOS job decides again: a build recorded while it waited gets an update instead. It
  // reports no build of its own, so nothing is recorded twice.
  const waited = deploy({ newestBuild, buildHere: true });
  expect(waited).toEqual(update("2"));
  expect(waited[0]?.secretEnv).toEqual([]);
  expect(readFileSync(output, "utf8")).toBe("");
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
    expect(readFileSync(output, "utf8")).toBe("build=true\nruntime=test-runtime\n");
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
