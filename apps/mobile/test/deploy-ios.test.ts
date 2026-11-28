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
  /** Names of App Store Connect variables in the command's environment. */
  ascEnv: string[];
};

let cwd: string;
let mobile: string;
let profile: string;
let easConfig: string;
let log: string;
let output: string;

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
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (process.env.LEVE_APP_VARIANT !== "preview") process.exit(2);
const command = args[2];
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
  ascEnv: Object.keys(process.env).filter((name) => name.startsWith("ASC_")),
}) + "\\n");
if (command === "build:list") {
  console.log(args.includes("--fingerprint-hash")
    ? process.env.TEST_RUNNER_BUILDS
    : process.env.TEST_SERVER_BUILDS);
} else if (command === "submit" && process.env.TEST_SUBMIT_FAILS === "true") {
  process.exit(1);
} else if (!["update", "build", "submit", "upload"].includes(command)) {
  process.exit(1);
}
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
  serverBuilds = "[]",
  runnerBuilds = "[]",
  buildHere = false,
  releaseBase = "",
  submitFails = false,
} = {}): Call[] {
  writeFileSync(log, "");
  writeFileSync(output, "");
  execFileSync("bash", [join(mobile, "scripts", "deploy-ios.sh")], {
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
      FORCE_BUILD: "false",
      COMMIT: "",
      LEVE_RELEASE_BASE: releaseBase,
      LEVE_BUILD_HERE: buildHere ? "true" : "false",
      ASC_API_KEY_P8: "test-key",
      ASC_API_KEY_ID: "test",
      ASC_API_ISSUER_ID: "test",
      TEST_EAS_LOG: log,
      TEST_SERVER_BUILDS: serverBuilds,
      TEST_RUNNER_BUILDS: runnerBuilds,
      TEST_SUBMIT_FAILS: submitFails ? "true" : "false",
    },
  });
  return readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Call)
    .filter((call) => call.command !== "build:list");
}

const flag = (call: Call | undefined, name: string) => call?.args[call.args.indexOf(name) + 1];

it("builds on the macOS runner, uploads to TestFlight, then records the build", {
  timeout: 30_000,
}, () => {
  git("commit", "-q", "--allow-empty", "-m", "First merge");

  // Outside the macOS job, a new runtime only asks for a build.
  expect(deploy()).toEqual([]);
  expect(readFileSync(output, "utf8")).toBe("build=true\n");

  const calls = deploy({ buildHere: true });
  expect(calls.map((call) => call.command)).toEqual(["build", "submit", "upload"]);
  const [build, submit, upload] = calls;
  expect(build?.args).toEqual(expect.arrayContaining(["--local", "--profile", "preview"]));
  expect(build?.args).not.toContain("--auto-submit");
  expect(build?.release).toBe("1");
  // The build runs dependency code: no App Store Connect key in its environment or in eas.json.
  expect(build?.ascEnv).toEqual([]);
  expect(build?.submitKey).toBeUndefined();
  const ipa = flag(build, "--output");
  expect(ipa).toMatch(/LevePreview\.ipa$/);
  expect(flag(submit, "--path")).toBe(ipa);
  expect(submit?.submitKeyFile).toBe("test-key\n");
  expect(flag(upload, "--build-path")).toBe(ipa);
  // The fingerprint is the runtime version later commits look builds up by.
  expect(flag(upload, "--fingerprint")).toBe("test-runtime");
  expect(readFileSync(output, "utf8")).toBe("");
  expect(readFileSync(profile, "utf8")).toBe(easConfig);
  expect(existsSync(ipa ?? "")).toBe(false);
  expect(existsSync(submit?.submitKey ?? "")).toBe(false);
});

it("records nothing when TestFlight refuses the build, so the next commit builds again", {
  timeout: 30_000,
}, () => {
  git("commit", "-q", "--allow-empty", "-m", "First merge");
  expect(() => deploy({ buildHere: true, submitFails: true })).toThrow();
  const calls = readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as Call).command);
  expect(calls).toContain("submit");
  expect(calls).not.toContain("upload");
  expect(readFileSync(profile, "utf8")).toBe(easConfig);
});

it("updates a build made on a runner or on EAS's servers, numbering releases", {
  timeout: 30_000,
}, () => {
  git("commit", "-q", "--allow-empty", "-m", "First merge");
  git("commit", "-q", "--allow-empty", "-m", "Second merge");
  const second = git("rev-parse", "--short", "HEAD");
  const update = (release: string) => [expect.objectContaining({ command: "update", release })];

  const fromRunner = deploy({ runnerBuilds: '[{"status":"FINISHED"}]' });
  expect(fromRunner).toEqual(update("2"));
  expect(flag(fromRunner[0], "--message")).toBe(`Release 2 (${second}) Second merge`);
  expect(readFileSync(output, "utf8")).toBe("");

  expect(deploy({ serverBuilds: '[{"status":"IN_PROGRESS"}]' })).toEqual(update("2"));
  expect(deploy({ runnerBuilds: '[{"status":"FINISHED"}]', releaseBase: "17" })).toEqual(
    update("19"),
  );
  // The macOS job decides again: a build recorded while it waited gets an update instead.
  expect(deploy({ runnerBuilds: '[{"status":"FINISHED"}]', buildHere: true })).toEqual(update("2"));
  // A failed or cancelled build doesn't count, nor does a simulator build with the fingerprint.
  expect(deploy({ serverBuilds: '[{"status":"ERRORED"}]' })).toEqual([]);
  expect(readFileSync(output, "utf8")).toBe("build=true\n");
  expect(deploy({ runnerBuilds: '[{"status":"FINISHED","isForIosSimulator":true}]' })).toEqual([]);
  expect(readFileSync(output, "utf8")).toBe("build=true\n");
});
