#!/usr/bin/env node
// What `eas build --local` runs to build the app (EAS_LOCAL_BUILD_PLUGIN_PATH in
// scripts/deploy-ios.sh and scripts/release-store.sh), in place of an eas-cli-local-build-plugin it
// would download. Here it builds nothing: another job, without credentials, already did
// (scripts/build-app.sh). eas-cli hands over the next build number and the signing credentials it
// gets from EAS, and this signs that app and the extensions in it.
//
// Takes LEVE_UNSIGNED_APP, the archive build-app.sh wrote, and LEVE_EXPECTED_RUNTIME, the runtime
// version the app must have been built with. Writes the build number to LEVE_BUILD_NUMBER_FILE, if
// set, once the app is signed, so nobody has to read it back out of the app.
"use strict";
const { execFileSync } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { signApp } = require("./sign-app.cjs");

function refuse(reason) {
  // The reason may quote the app, so it stays on one line and can't fake another line of the log.
  console.error(`Refusing to sign: ${reason.replace(/[^\x20-\x7e]/g, "?")}`);
  process.exit(1);
}

const input = process.env.EAS_LOCAL_BUILD_PLUGIN_INPUT;
if (!input) refuse("eas-cli handed over no job.");
// Nothing started below needs the credentials in it, or the Expo token.
delete process.env.EAS_LOCAL_BUILD_PLUGIN_INPUT;
delete process.env.EXPO_TOKEN;
const { job } = JSON.parse(Buffer.from(input, "base64").toString("utf8"));
if (job?.platform !== "ios") refuse(`the job is for ${job?.platform}, not ios.`);

const { LEVE_UNSIGNED_APP, LEVE_EXPECTED_RUNTIME, EAS_LOCAL_BUILD_ARTIFACT_PATH } = process.env;
const { LEVE_BUILD_NUMBER_FILE } = process.env;
if (!LEVE_UNSIGNED_APP) refuse("LEVE_UNSIGNED_APP names no app to sign.");
if (!EAS_LOCAL_BUILD_ARTIFACT_PATH) refuse("eas build needs --output.");

// The app config after its plugins ran, as the build job's native project got it.
const config = JSON.parse(
  execFileSync(
    process.execPath,
    [require.resolve("expo/bin/cli"), "config", "--type", "introspect", "--json"],
    {
      cwd: join(__dirname, ".."),
      encoding: "utf8",
      env: { ...process.env, EXPO_NO_DOTENV: "1" },
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 64 * 1024 * 1024,
    },
  ),
);

// EAS keeps credentials by Xcode target: one for each extension the config lists, one for the app.
const extensions = config.extra?.eas?.build?.experimental?.ios?.appExtensions ?? [];
const targets = { ...job.secrets?.buildCredentials };
const programs = extensions.map(({ targetName, bundleIdentifier, entitlements }) => {
  const credentials = targets[targetName];
  if (!credentials) refuse(`EAS has no credentials for ${targetName}.`);
  delete targets[targetName];
  return { bundleId: bundleIdentifier, entitlements: entitlements ?? {}, credentials };
});
const [credentials, ...others] = Object.values(targets);
if (!credentials || others.length > 0) {
  refuse(
    `EAS has credentials for ${Object.keys(targets).join(", ") || "no app"}, not for one app.`,
  );
}

try {
  signApp({
    archive: LEVE_UNSIGNED_APP,
    ipa: EAS_LOCAL_BUILD_ARTIFACT_PATH,
    app: {
      bundleId: config.ios?.bundleIdentifier,
      entitlements: config.ios?.entitlements ?? {},
      credentials,
    },
    extensions: programs,
    buildNumber: job.version?.buildNumber,
    expected: {
      version: config.version,
      channel: job.updates?.channel,
      runtime: LEVE_EXPECTED_RUNTIME,
    },
  });
  if (LEVE_BUILD_NUMBER_FILE) writeFileSync(LEVE_BUILD_NUMBER_FILE, job.version.buildNumber);
} catch (error) {
  refuse(error.message);
}
