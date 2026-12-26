import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const mobile = new URL("../", import.meta.url);
const require = createRequire(import.meta.url);
const fromEas = createRequire(require.resolve("eas-cli/package.json"));

const credentials = (name: string) => ({
  provisioningProfileBase64: Buffer.from(name).toString("base64"),
  distributionCertificate: { dataBase64: "", password: "" },
});
const both = { Leve: credentials("app"), ExpoWidgetsTarget: credentials("widget") };
const jobWith = (buildCredentials: Record<string, unknown>) => ({
  job: {
    platform: "ios",
    secrets: { buildCredentials },
    version: { buildNumber: "42" },
    updates: { channel: "production" },
  },
  metadata: { buildProfile: "production" },
});

const widget = {
  targetName: "ExpoWidgetsTarget",
  bundleIdentifier: "app.leve.production.ExpoWidgetsTarget",
  entitlements: { groups: ["shared"] },
};
const config = {
  version: "1.2.3",
  ios: { bundleIdentifier: "app.leve.production", entitlements: { health: true } },
  extra: { eas: { build: { experimental: { ios: { appExtensions: [widget] } } } } },
};

// A copy of the script with an Expo CLI that prints the config above, and a signer that only
// records what it was asked to sign.
let work: string;
let script: string;
const started = () => existsSync(join(work, "started"));
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "leve-local-build-"));
  script = join(work, "scripts", "eas-local-build.cjs");
  cpSync(new URL("scripts/eas-local-build.cjs", mobile), script);
  const expo = join(work, "node_modules", "expo", "bin");
  mkdirSync(expo, { recursive: true });
  writeFileSync(
    join(expo, "cli.js"),
    `if (process.argv.slice(2).join(" ") !== "config --type introspect --json") process.exit(2);
console.log(${JSON.stringify(JSON.stringify(config))});`,
  );
  writeFileSync(
    join(work, "scripts", "sign-app.cjs"),
    `exports.signApp = (request) => {
  if (process.env.TEST_SIGN_FAILS) throw new Error("The build's version is 1\\n::set-output name=built::x");
  const secrets = ["EXPO_TOKEN", "EAS_LOCAL_BUILD_PLUGIN_INPUT"].filter((name) => process.env[name]);
  require("node:fs").writeFileSync(${JSON.stringify(join(work, "started"))}, JSON.stringify({ ...request, secrets }));
};`,
  );
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

const publishing = {
  EXPO_TOKEN: "expo-token",
  LEVE_UNSIGNED_APP: "app.tar",
  LEVE_EXPECTED_RUNTIME: "native-runtime",
  LEVE_BUILD_NUMBER_FILE: "",
  EAS_LOCAL_BUILD_ARTIFACT_PATH: "Leve.ipa",
};
const build = (input: unknown, env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: {
      ...process.env,
      ...publishing,
      EAS_LOCAL_BUILD_PLUGIN_INPUT: Buffer.from(JSON.stringify(input)).toString("base64"),
      ...env,
    },
  });

it("signs the app and its widget extension, each with its own credentials", {
  timeout: 30_000,
}, () => {
  const job = jobWith(both);
  const numberFile = join(work, "build-number");
  const allowed = build(job, { LEVE_BUILD_NUMBER_FILE: numberFile });
  expect(allowed.status, allowed.stderr).toBe(0);
  expect(readFileSync(numberFile, "utf8")).toBe("42");
  // What the app must be comes from this commit and this job, never from the app itself.
  expect(JSON.parse(readFileSync(join(work, "started"), "utf8"))).toEqual({
    archive: "app.tar",
    ipa: "Leve.ipa",
    app: {
      bundleId: "app.leve.production",
      entitlements: { health: true },
      credentials: both.Leve,
    },
    extensions: [
      {
        bundleId: "app.leve.production.ExpoWidgetsTarget",
        entitlements: { groups: ["shared"] },
        credentials: both.ExpoWidgetsTarget,
      },
    ],
    buildNumber: "42",
    expected: { version: "1.2.3", channel: "production", runtime: "native-runtime" },
    secrets: [],
  });
  rmSync(join(work, "started"));

  for (const [input, message] of [
    [jobWith({ Leve: both.Leve }), "EAS has no credentials for ExpoWidgetsTarget"],
    [jobWith({ ExpoWidgetsTarget: both.ExpoWidgetsTarget }), "for no app, not for one app"],
    [jobWith({ ...both, Share: credentials("share") }), "for Leve, Share, not for one app"],
    [jobWith({}), "EAS has no credentials for ExpoWidgetsTarget"],
    [{ ...job, job: { ...job.job, platform: "android" } }, "for android, not ios"],
  ] as const) {
    const refused = build(input);
    expect(refused.status, message).toBe(1);
    expect(refused.stderr).toContain(message);
    expect(started(), message).toBe(false);
  }
  const unnamed = build(job, { LEVE_UNSIGNED_APP: "" });
  expect(unnamed.status).toBe(1);
  expect(unnamed.stderr).toContain("names no app to sign");
  // eas-cli must see the failure, or the release would go on to upload.
  const failed = build(job, { TEST_SIGN_FAILS: "1" });
  expect(failed.status).toBe(1);
  // The app can't start a line of its own with it.
  expect(failed.stderr).toContain("The build's version is 1?::set-output name=built::x");
});

// Fails if eas-cli starts the build another way or hands the job over differently.
it.skipIf(process.platform === "win32")("signs the job the installed eas-cli hands over", () => {
  const local = fromEas.resolve("./build/build/local.js");
  const { job, metadata } = jobWith(both);
  const options = { verbose: true, artifactPath: "/tmp/named-by-output.ipa" };
  const call = `require(${JSON.stringify(local)}).runLocalBuildAsync(${JSON.stringify(job)}, ${JSON.stringify(metadata)}, ${JSON.stringify(options)}, {}).catch(() => process.exit(1))`;
  const run = (env: Record<string, string> = {}) =>
    spawnSync(process.execPath, ["-e", call], {
      encoding: "utf8",
      env: { ...process.env, ...publishing, EAS_LOCAL_BUILD_PLUGIN_PATH: script, ...env },
    });
  const refused = run({ TEST_SIGN_FAILS: "1" });
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain("Refusing to sign: The build's version is 1");

  const allowed = run();
  expect(allowed.status, allowed.stderr).toBe(0);
  const { ipa } = JSON.parse(readFileSync(join(work, "started"), "utf8"));
  expect(ipa).toBe("/tmp/named-by-output.ipa");
});

// The signature grants what this command says, so a change here changes what the apps may do.
it("reads each program's bundle ID and entitlements from the app config after its plugins ran", {
  timeout: 90_000,
}, () => {
  for (const [variant, bundleId] of [
    ["preview", "app.leve.preview"],
    ["production", "app.leve.production"],
  ] as const) {
    const actual = JSON.parse(
      execFileSync(
        process.execPath,
        [require.resolve("expo/bin/cli"), "config", "--type", "introspect", "--json"],
        {
          cwd: fileURLToPath(mobile),
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          env: {
            ...process.env,
            NODE_ENV: "production",
            EXPO_NO_DOTENV: "1",
            LEVE_APP_VARIANT: variant,
            LEVE_STORE_VERSION: "1.2.3",
            LEVE_PRODUCTION_EAS_PROJECT_ID: "53805cbf-398e-4148-afb1-2748f465f94c",
          },
        },
      ),
    );
    const groups = { "com.apple.security.application-groups": [`group.${bundleId}`] };
    expect(actual.ios.bundleIdentifier).toBe(bundleId);
    expect(actual.ios.entitlements).toEqual({
      "com.apple.developer.healthkit": true,
      "com.apple.developer.applesignin": ["Default"],
      ...groups,
    });
    expect(actual.extra.eas.build.experimental.ios.appExtensions).toEqual([
      {
        targetName: "ExpoWidgetsTarget",
        bundleIdentifier: `${bundleId}.ExpoWidgetsTarget`,
        entitlements: groups,
      },
    ]);
  }
});
