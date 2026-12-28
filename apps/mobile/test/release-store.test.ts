import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, it } from "vitest";

it("pins store builds and OTA fixes to the release tag", { timeout: 30_000 }, () => {
  const cwd = mkdtempSync(join(tmpdir(), "leve-store-release-"));
  try {
    const script = join(cwd, "scripts", "release-store.sh");
    const bin = join(cwd, "bin");
    mkdirSync(join(cwd, "scripts"));
    mkdirSync(bin);
    cpSync(new URL("../scripts/release-store.sh", import.meta.url), script);
    const config = readFileSync(new URL("../eas.json", import.meta.url), "utf8");
    writeFileSync(join(cwd, "eas.json"), config);
    writeFileSync(
      join(bin, "pnpm"),
      `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[2] === "env:exec" && args[3] === "production" && args[4].includes("runtimeversion:resolve")) {
  console.log('{"runtimeVersion":"native-runtime"}');
} else if (["build", "submit", "update"].includes(args[2])) {
  const fs = require("node:fs");
  const ios = JSON.parse(fs.readFileSync("eas.json", "utf8")).submit.production?.ios;
  if (args[2] === "build") {
    fs.writeFileSync(args[args.indexOf("--output") + 1], "the signed app");
    fs.writeFileSync(process.env.LEVE_BUILD_NUMBER_FILE, "10");
  }
  // What the untrusted app could make the signer or the upload print.
  if (args[2] !== "update") console.error("::set-output name=built::forged-in-" + args[2]);
  fs.appendFileSync(process.env.TEST_CALLS, JSON.stringify({
    args,
    secretEnv: Object.keys(process.env).filter((name) =>
      name.startsWith("ASC_") || name === "GH_TOKEN" || name === "SENTRY_AUTH_TOKEN"),
    plugin: process.env.EAS_LOCAL_BUILD_PLUGIN_PATH,
    runtime: process.env.LEVE_EXPECTED_RUNTIME,
    variant: process.env.LEVE_APP_VARIANT,
    version: process.env.LEVE_STORE_VERSION,
    sampleData: process.env.EXPO_PUBLIC_SAMPLE_DATA,
    label: process.env.EXPO_PUBLIC_BUILD_LABEL,
    clerkKey: process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY,
    submitApp: ios?.ascAppId,
    submitKeyFile: ios && fs.readFileSync(ios.ascApiKeyPath, "utf8"),
  }) + "\\n");
} else process.exit(2);
`,
      { mode: 0o755 },
    );
    // Stands in for GitHub's build records.
    writeFileSync(
      join(bin, "gh"),
      `#!/usr/bin/env node
if (process.env.GH_TOKEN !== "test-token") process.exit(1);
if (process.argv[3] !== "repos/test/leve/deployments?environment=app-store&task=ios-build&per_page=100") process.exit(3);
console.log(process.env.TEST_RECORDS);
`,
      { mode: 0o755 },
    );
    const callsFile = join(cwd, "calls.jsonl");
    const output = join(cwd, "github-output");
    const calls = () =>
      readFileSync(callsFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Leve test");
    git("config", "user.email", "test@example.invalid");
    git("config", "commit.gpgsign", "false");
    git("commit", "-q", "--allow-empty", "-m", "Store release");
    git("tag", "v1.2.3");
    git("update-ref", "refs/remotes/origin/main", "HEAD");

    const tagCommit = git("rev-parse", "v1.2.3").trim();
    const release = (
      mode: string,
      {
        records = [] as unknown[],
        verifiedTag = tagCommit,
        approvedTag = "v1.2.3",
        projectId = "53805cbf-398e-4148-afb1-2748f465f94c",
      } = {},
    ) => {
      writeFileSync(callsFile, "");
      writeFileSync(output, "");
      return spawnSync("bash", [script, "v1.2.3", mode], {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
          LEVE_PRODUCTION_EAS_PROJECT_ID: projectId,
          LEVE_PRODUCTION_ASC_APP_ID: "123",
          LEVE_PRODUCTION_APPLE_TEAM_ID: "test",
          LEVE_STORE_TAG_COMMIT: verifiedTag,
          LEVE_APPROVED_STORE_TAG: approvedTag,
          LEVE_APPROVED_STORE_BUILD_NUMBER: "10",
          EXPO_TOKEN: "test",
          ASC_API_KEY_P8: "test-key",
          ASC_API_KEY_ID: "test",
          ASC_API_ISSUER_ID: "test",
          LEVE_UNSIGNED_APP: "/tmp/unsigned/app.tar",
          GH_TOKEN: "test-token",
          SENTRY_AUTH_TOKEN: "test-sentry-token",
          GITHUB_REPOSITORY: "test/leve",
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: "",
          TEST_CALLS: callsFile,
          TEST_RECORDS: JSON.stringify(records),
        },
      });
    };

    const build = release("build");
    expect(build.status, build.stderr).toBe(0);
    // Nothing the app makes them print is taken for a command to the runner.
    const [, token, printed] =
      build.stdout.match(/::stop-commands::([0-9a-f-]{36})\n([\s\S]*)\n::\1::\n/) ?? [];
    expect(token).toBeDefined();
    for (const command of ["build", "submit"]) expect(printed).toContain(`forged-in-${command}`);
    expect(build.stdout.replace(printed ?? "", "") + build.stderr).not.toContain("::set-output");
    const [signed, submitted, ...rest] = calls();
    expect(rest).toEqual([]);
    expect(signed).toMatchObject({
      variant: "production",
      sampleData: "off",
      version: "1.2.3",
      // Built by another job and signed here, never on EAS's servers.
      plugin: expect.stringMatching(/\/scripts\/eas-local-build\.cjs$/),
      runtime: "native-runtime",
      secretEnv: [],
      args: expect.arrayContaining([
        "build",
        "--local",
        "--profile",
        "production",
        "--freeze-credentials",
      ]),
    });
    expect(signed.submitKeyFile).toBeUndefined();
    expect(submitted).toMatchObject({
      submitApp: "123",
      submitKeyFile: "test-key\n",
      secretEnv: [],
    });
    expect(submitted.args).toContain(signed.args[signed.args.indexOf("--output") + 1]);
    expect(readFileSync(output, "utf8")).toBe("built=native-runtime\nbuild_number=10\n");
    expect(readFileSync(join(cwd, "eas.json"), "utf8")).toBe(config);

    git("commit", "-q", "--allow-empty", "-m", "Hotfix");
    const hotfix = git("rev-parse", "HEAD").trim();
    const recorded = (changes = {}, sha = tagCommit) => [
      { sha, payload: { runtime: "native-runtime", tag: "v1.2.3", build: "10", ...changes } },
    ];
    expect(release("ota").stderr).toContain("must use a main commit");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    expect(release("build").status).toBe(1);
    expect(release("ota", { records: recorded(), approvedTag: "v1.2.2" }).stderr).toContain(
      "OTA requires the currently approved App Store tag",
    );
    expect(release("ota", { records: recorded(), verifiedTag: hotfix }).stderr).toContain(
      "release tag changed after verification",
    );
    for (const records of [
      [],
      recorded({}, hotfix),
      recorded({ build: "11" }),
      recorded({ tag: "v1.2.2" }),
      recorded({ runtime: "other-runtime" }),
    ]) {
      expect(release("ota", { records }).stderr).toContain("No recorded build");
      expect(calls()).toEqual([]);
    }

    const ota = release("ota", { records: recorded() });
    expect(ota.status, ota.stderr).toBe(0);
    // The update reaches store builds, so it carries their settings, sign-in included.
    const production = JSON.parse(config).build.production.env;
    expect(production.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY).toMatch(/^pk_live_/);
    const [update, ...others] = calls();
    expect(others).toEqual([]);
    expect(update).toMatchObject({
      secretEnv: [],
      variant: "production",
      sampleData: "off",
      label: "App Store",
      clerkKey: production.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY,
      version: "1.2.3",
      args: expect.arrayContaining(["update", "--channel", "production", "--environment"]),
    });
    // It says so, for the workflow's sentry job; not even the Sentry token reached eas.
    expect(readFileSync(output, "utf8")).toBe("updated=true\n");

    // eas.json supplies app settings only, never the release job's credentials or shell setup.
    for (const [key, value] of [
      ["EXPO_TOKEN", "from-eas-json"],
      ["BASH_ENV", "/tmp/payload.sh"],
      ["LEVE_APP_VARIANT", "preview"],
      ["EXPO_PUBLIC_SAMPLE_DATA", "off\nEXPO_TOKEN=from-eas-json"],
    ] as const) {
      const injected = JSON.parse(config);
      injected.build.production.env[key] = value;
      writeFileSync(join(cwd, "eas.json"), JSON.stringify(injected));
      const refused = release("ota", { records: recorded() });
      expect(refused.status, key).toBe(1);
      expect(refused.stderr).toContain(`eas.json sets ${key} for production`);
      expect(calls()).toEqual([]);
    }
    writeFileSync(join(cwd, "eas.json"), config);
    // The app would ask another project for its updates.
    const elsewhere = release("ota", {
      records: recorded(),
      projectId: "11111111-1111-4111-8111-111111111111",
    });
    expect(elsewhere.stderr).toContain("eas.json sets LEVE_PRODUCTION_EAS_PROJECT_ID to 53805cbf");
    expect(calls()).toEqual([]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
