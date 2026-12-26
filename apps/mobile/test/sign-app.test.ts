import { execFileSync, spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const script = require.resolve("../scripts/sign-app.cjs");
const { entitlementsFor } = require(script);
const plist = createRequire(require.resolve("eas-cli/package.json"))("@expo/plist").default;

const BUNDLE_ID = "app.leve.production";
const WIDGET = "PlugIns/ExpoWidgetsTarget.appex";
const WIDGET_ID = `${BUNDLE_ID}.ExpoWidgetsTarget`;
const group = { "com.apple.security.application-groups": [`group.${BUNDLE_ID}`] };
const requested = {
  "com.apple.developer.healthkit": true,
  "com.apple.developer.applesignin": ["Default"],
  ...group,
};
// What an App Store provisioning profile allows, which is more than Leve asks for.
const allowed = {
  "application-identifier": `TEAM123456.${BUNDLE_ID}`,
  "com.apple.developer.team-identifier": "TEAM123456",
  "keychain-access-groups": ["TEAM123456.*", "com.apple.token"],
  "beta-reports-active": true,
  "get-task-allow": false,
  ...requested,
  "com.apple.developer.healthkit.access": ["health-records"],
};
const allowedWidget = {
  ...allowed,
  "application-identifier": `TEAM123456.${WIDGET_ID}`,
  "com.apple.developer.healthkit": undefined,
};
// Made for this test. Its key was never kept.
const certificate = Buffer.from(
  "MIIBjTCCATOgAwIBAgIUbr1VFE8NIShDPTPZwzHQNt8IfS0wCgYIKoZIzj0EAwIwHDEaMBgGA1UEAwwRTGV2ZSBzaWduaW5nIHRlc3QwHhcNMjYxMjI2MTI0NzU3WhcNMzYxMjIzMTI0NzU3WjAcMRowGAYDVQQDDBFMZXZlIHNpZ25pbmcgdGVzdDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABEXLv1zMVpSig1dgUcfIkZjoyGg/AmHjoT/UjrPpmS8ja50WvkKZIZvtmOTElitV6SneNZPfZ+0k+QVXNytswOajUzBRMB0GA1UdDgQWBBR9AdZ3LFBtHX/oibvYuoqNZMIhjTAfBgNVHSMEGDAWgBR9AdZ3LFBtHX/oibvYuoqNZMIhjTAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0gAMEUCIQDw2ANVzoysOIicdNo+hYJRKSFaZSfLQ3YGRqX6u3D7QwIgUtRzBBIZWhN1ilXsEXhqipvEu2NsenYy/sT28Z7VJfk=",
  "base64",
);
const identity = new X509Certificate(certificate).fingerprint.replaceAll(":", "");

it("grants what the app config asks for and the profile allows, and nothing else", () => {
  expect(entitlementsFor(requested, allowed, BUNDLE_ID)).toEqual({
    "application-identifier": `TEAM123456.${BUNDLE_ID}`,
    "com.apple.developer.team-identifier": "TEAM123456",
    "beta-reports-active": true,
    "get-task-allow": false,
    ...requested,
  });
  const groups = "com.apple.security.application-groups";
  for (const [asked, profile, bundleId, message] of [
    [{ "com.apple.developer.siri": true }, allowed, BUNDLE_ID, "doesn't allow com.apple.developer"],
    // A wildcard in the profile isn't the group itself.
    [{ "keychain-access-groups": ["TEAM123456.a"] }, allowed, BUNDLE_ID, "doesn't allow keychain"],
    [{ [groups]: [`group.${BUNDLE_ID}`, "group.other"] }, allowed, BUNDLE_ID, "doesn't allow com"],
    [{ [groups]: true }, allowed, BUNDLE_ID, "doesn't allow com"],
    [{ [groups]: [] }, allowed, BUNDLE_ID, "doesn't allow com"],
    [requested, allowedWidget, BUNDLE_ID, `is for TEAM123456.${WIDGET_ID}, not ${BUNDLE_ID}`],
    // A debugger could attach to it.
    [requested, { ...allowed, "get-task-allow": true }, BUNDLE_ID, "isn't for App Store Connect"],
    [requested, { ...allowed, "beta-reports-active": false }, BUNDLE_ID, "isn't for App Store"],
  ] as const) {
    expect(() => entitlementsFor(asked, profile, bundleId), message).toThrow(message);
  }
});

// Stand in for macOS' tools: each records its call, codesign leaves a signature as the real one does.
const FAKE_TOOLS: Record<string, string> = {
  security: `
if (args[0] === "cms") process.stdout.write(fs.readFileSync(args[3], "utf8").replace("signed ", ""));
if (args[0] === "create-keychain") fs.writeFileSync(args[3], "");
if (args[0] === "list-keychains" && !args.includes("-s")) console.log('    "/login.keychain-db"');
if (args[0] === "find-identity") console.log('  1) ' + setup.identity + ' "iPhone Distribution"');
if (args[0] === setup.fails) process.exit(3);`,
  codesign: `
const target = args.at(-1);
if (args.includes("--verify")) process.exit(setup.fails === "--verify" ? 3 : 0);
if (args.includes("--entitlements")) call.entitlements = fs.readFileSync(args[args.indexOf("--entitlements") + 1], "utf8");
if (fs.statSync(target).isDirectory()) {
  fs.mkdirSync(target + "/_CodeSignature", { recursive: true });
  fs.writeFileSync(target + "/_CodeSignature/CodeResources", "");
}`,
  plutil: `
if (args[0] === "-convert") {
  // Reads a key given twice the other way round than eas-cli's parser.
  if (setup.applesBundleId && args[2].endsWith(".app/Info.plist")) {
    fs.writeFileSync(args[2], fs.readFileSync(args[2], "utf8").replaceAll(setup.bundleId, setup.applesBundleId));
  }
  process.exit(0);
}
if (args[0] !== "-replace" || args[2] !== "-string") process.exit(2);
const [key, value, file] = [args[1], args[3], args[4]];
const text = fs.readFileSync(file, "utf8");
fs.writeFileSync(file, text.replace(new RegExp("(<key>" + key + "</key>\\\\s*<string>)[^<]*"), "$1" + value));`,
};

let work: string;
let app: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "leve-sign-test-"));
  app = join(work, "build", "Leve.app");
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(app, path)), { recursive: true });
    writeFileSync(join(app, path), text);
  };
  write(
    "Info.plist",
    plist.build({
      CFBundleIdentifier: BUNDLE_ID,
      CFBundleShortVersionString: "1.2.3",
      CFBundleVersion: "1",
    }),
  );
  write(
    "Expo.plist",
    plist.build({ EXUpdatesRequestHeaders: { "expo-channel-name": "production" } }),
  );
  write(
    "PlugIns/ExpoWidgetsTarget.appex/Info.plist",
    plist.build({
      CFBundleIdentifier: WIDGET_ID,
      CFBundleShortVersionString: "1.2.3",
      CFBundleVersion: "1",
    }),
  );
  write("PlugIns/ExpoWidgetsTarget.appex/ExpoWidgetsTarget", "the widget");
  write("PlugIns/ExpoWidgetsTarget.appex/Frameworks/Shared.framework/Shared", "its framework");
  write("EXUpdates.bundle/fingerprint", "native-runtime");
  write("Leve", "the program");
  chmodSync(join(app, "Leve"), 0o755);
  write("Frameworks/Outer.framework/Outer", "a framework");
  write("Frameworks/Outer.framework/Frameworks/Inner.framework/Inner", "one inside it");
  write("Frameworks/libSwift.dylib", "a library");
  mkdirSync(join(work, "build", "Symbols"));
  writeFileSync(join(work, "build", "Symbols", "A.symbols"), "");
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

function sign(
  setup: {
    identity?: string;
    fails?: string;
    buildNumber?: string;
    applesBundleId?: string;
    widgetCertificate?: string;
  } = {},
) {
  const bin = join(work, "bin");
  const calls = join(work, "calls.jsonl");
  rmSync(calls, { force: true });
  mkdirSync(bin, { recursive: true });
  for (const [name, body] of Object.entries(FAKE_TOOLS)) {
    writeFileSync(
      join(bin, name),
      `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const setup = ${JSON.stringify({ identity, bundleId: BUNDLE_ID, ...setup })};
const call = { command: ${JSON.stringify(name)}, args, env: Object.keys(process.env) };
process.on("exit", () => fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(call) + "\\n"));
${body}`,
      { mode: 0o755 },
    );
  }
  const archive = join(work, "app.tar");
  execFileSync("tar", ["-cf", archive, "-C", join(work, "build"), "."]);
  const temp = join(work, "tmp");
  mkdirSync(temp, { recursive: true });
  const ipa = join(work, "Leve.ipa");
  const credentials = (entitlements: object, dataBase64 = "cDEy") => {
    const profile = plist.build({
      Entitlements: entitlements,
      DeveloperCertificates: [certificate],
    });
    return {
      provisioningProfileBase64: Buffer.from(`signed ${profile}`).toString("base64"),
      distributionCertificate: { dataBase64, password: "p12-password" },
    };
  };
  const request = {
    archive,
    ipa,
    app: { bundleId: BUNDLE_ID, entitlements: requested, credentials: credentials(allowed) },
    extensions: [
      {
        bundleId: WIDGET_ID,
        entitlements: group,
        credentials: credentials(allowedWidget, setup.widgetCertificate),
      },
    ],
    buildNumber: setup.buildNumber ?? "42",
    expected: {
      version: "1.2.3",
      channel: "production",
      runtime: "native-runtime",
    },
  };
  const run = spawnSync(
    process.execPath,
    ["-e", `require(${JSON.stringify(script)}).signApp(${JSON.stringify(request)})`],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        TMPDIR: temp,
        EXPO_TOKEN: "expo-token",
      },
    },
  );
  const made = existsSync(calls)
    ? readFileSync(calls, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
  // Whatever happens, no key stays behind.
  expect(readdirSync(temp)).toEqual([]);
  return { ...run, ipa, calls: made };
}

it.skipIf(process.platform === "win32")(
  "signs what is inside the app before the app, each program with its own rights",
  () => {
    const run = sign();
    expect(run.status, run.stderr).toBe(0);
    const entries = execFileSync("unzip", ["-Z1", run.ipa], { encoding: "utf8" }).split("\n");
    expect(entries).toEqual(
      expect.arrayContaining([
        "Payload/Leve.app/embedded.mobileprovision",
        "Payload/Leve.app/_CodeSignature/CodeResources",
        "Payload/Leve.app/PlugIns/ExpoWidgetsTarget.appex/embedded.mobileprovision",
        "Payload/Leve.app/PlugIns/ExpoWidgetsTarget.appex/_CodeSignature/CodeResources",
        "Symbols/A.symbols",
      ]),
    );
    const mode = execFileSync("unzip", ["-Z", run.ipa, "Payload/Leve.app/Leve"], {
      encoding: "utf8",
    });
    expect(mode).toMatch(/^-rwxr-xr-x/);

    // App Store Connect wants the same build number in both.
    const widget = "Leve.app/PlugIns/ExpoWidgetsTarget.appex";
    for (const program of ["Leve.app", widget]) {
      const info = execFileSync("unzip", ["-p", run.ipa, `Payload/${program}/Info.plist`], {
        encoding: "utf8",
      });
      expect(plist.parse(info).CFBundleVersion, program).toBe("42");
    }

    const signatures = run.calls.filter(
      ({ command, args }) => command === "codesign" && args.includes("--sign"),
    );
    const order = signatures.map(({ args }) => args.at(-1).split("/Payload/")[1]);
    expect(order).toHaveLength(6);
    expect(order.slice(-2)).toEqual([widget, "Leve.app"]);
    expect(order).toContain("Leve.app/Frameworks/libSwift.dylib");
    expect(order).toContain(`${widget}/Frameworks/Shared.framework`);
    const outer = "Leve.app/Frameworks/Outer.framework";
    expect(order.indexOf(`${outer}/Frameworks/Inner.framework`)).toBeLessThan(order.indexOf(outer));
    for (const { args } of signatures) expect(args[args.indexOf("--sign") + 1]).toBe(identity);
    // Only the app itself may read Health data.
    const granted = signatures.map(({ entitlements }) => entitlements && plist.parse(entitlements));
    expect(granted).toEqual([
      ...Array(4).fill(undefined),
      entitlementsFor(group, allowedWidget, WIDGET_ID),
      entitlementsFor(requested, allowed, BUNDLE_ID),
    ]);
    // The certificate both share is imported once: a second time would fail.
    const imports = (calls: typeof run.calls) => calls.filter(({ args }) => args[0] === "import");
    expect(imports(run.calls)).toHaveLength(1);
    expect(imports(sign({ widgetCertificate: "b3RoZXI=" }).calls)).toHaveLength(2);
    // The finished app is checked, also for a certificate that chains to Apple.
    const checks = run.calls.filter(({ args }) => args[0] === "--verify");
    expect(checks.map(({ args }) => args.slice(1, -1))).toEqual([
      ["--deep", "--strict", "-R=anchor apple generic"],
    ]);
    expect(checks[0].args.at(-1)).toMatch(/\/Payload\/Leve\.app$/);
    // No tool gets the job's credentials, and the runner's keychains are searched as before.
    for (const { command, env } of run.calls) expect(env, command).not.toContain("EXPO_TOKEN");
    const searches = run.calls.filter(
      ({ args }) => args[0] === "list-keychains" && args.includes("-s"),
    );
    expect(searches.at(-1).args.slice(-2)).toEqual(["-s", "/login.keychain-db"]);
  },
);

it.skipIf(process.platform === "win32")(
  "refuses an app that isn't the one expected, before it touches the signing key",
  () => {
    const edit = (path: string, from: string, to: string) => () => {
      const text = readFileSync(join(app, path), "utf8");
      expect(text).toContain(from);
      writeFileSync(join(app, path), text.replace(from, to));
    };
    const add = (path: string) => () => {
      mkdirSync(dirname(join(work, "build", path)), { recursive: true });
      writeFileSync(join(work, "build", path), "");
    };
    const link = (path: string, target: string) => () =>
      symlinkSync(target, join(work, "build", path));
    for (const [change, message, undo] of [
      [edit("Info.plist", BUNDLE_ID, "app.leve.preview"), "bundle ID is app.leve.preview"],
      [edit("Info.plist", "1.2.3", "9.9.9"), "version is 9.9.9, not 1.2.3"],
      [edit("Expo.plist", "production", "preflight"), "update channel is preflight"],
      [edit("EXUpdates.bundle/fingerprint", "native", "other"), "runtime version is other-runtime"],
      [edit(`${WIDGET}/Info.plist`, "1.2.3", "9.9.9"), `version of ${WIDGET_ID} is 9.9.9`],
      // It would ship without a profile of its own, or with rights nobody looked at.
      [edit(`${WIDGET}/Info.plist`, WIDGET_ID, `${BUNDLE_ID}.Share`), "holds another program"],
      [
        () => cpSync(join(app, WIDGET), join(app, "PlugIns", "Copy.appex"), { recursive: true }),
        "holds another program",
        "Leve.app/PlugIns/Copy.appex",
      ],
      [
        () => cpSync(join(app, WIDGET), join(app, "Extensions", "W.appex"), { recursive: true }),
        "holds another program",
        "Leve.app/Extensions",
      ],
      [add("Leve.app/Helper.app/Info.plist"), "holds another program", "Leve.app/Helper.app"],
      [add("Leve.app/.app/Info.plist"), "holds another program", "Leve.app/.app"],
      [add("Other.app/Info.plist"), "one app and its Symbols", "Other.app"],
      [add("run-me.sh"), "one app and its Symbols", "run-me.sh"],
      // Packed, it would carry a file of the job that holds the credentials.
      [link("Leve.app/key", "/etc/passwd"), "a link or special file", "Leve.app/key"],
      [link("Symbols/all", "/"), "a link or special file", "Symbols/all"],
      [
        () => linkSync(join(app, "Leve"), join(app, "Copy")),
        "a link or special file",
        "Leve.app/Copy",
      ],
    ] as [() => void, string, string?][]) {
      const before = [
        "Info.plist",
        "Expo.plist",
        "EXUpdates.bundle/fingerprint",
        `${WIDGET}/Info.plist`,
      ].map((path) => [join(app, path), readFileSync(join(app, path))] as const);
      change();
      const refused = sign();
      expect(refused.status, message).toBe(1);
      expect(refused.stderr).toContain(message);
      expect(refused.calls, message).toEqual([]);
      expect(existsSync(refused.ipa), message).toBe(false);
      for (const [path, content] of before) writeFileSync(path, content);
      if (undo) rmSync(join(work, "build", undo), { recursive: true });
    }
    expect(sign({ buildNumber: "" }).stderr).toContain("Not a build number");
    // What counts is what Apple's own parser reads.
    const ambiguous = sign({ applesBundleId: "app.leve.other" });
    expect(ambiguous.stderr).toContain("bundle ID is app.leve.other");
    expect(ambiguous.calls.map(({ command }) => command)).not.toContain("security");
    // People would get an app whose Live Activity is gone.
    renameSync(join(app, WIDGET), join(work, "widget"));
    expect(sign().stderr).toContain(`The build lacks ${WIDGET_ID}`);
    renameSync(join(work, "widget"), join(app, WIDGET));
    // Crash reports would name no functions, which nobody would notice until the first crash.
    rmSync(join(work, "build", "Symbols", "A.symbols"));
    expect(sign().stderr).toContain("The build has no crash symbols");
  },
);

it.skipIf(process.platform === "win32")(
  "never signs with another certificate, nor prints a password when a tool fails",
  () => {
    const other = sign({ identity: "A".repeat(40) });
    expect(other.status).toBe(1);
    expect(other.stderr).toContain("names another signing certificate");
    expect(other.calls.map(({ command }) => command)).not.toContain("codesign");
    expect(other.calls.at(-1).args[0]).toBe("delete-keychain");

    // An app that Apple would refuse is never handed on to the upload.
    const unverified = sign({ fails: "--verify" });
    expect(unverified.status).toBe(1);
    expect(unverified.stderr).toContain("codesign --verify failed (3)");
    expect(existsSync(unverified.ipa)).toBe(false);

    // The logs of a public repository are public.
    const failed = sign({ fails: "import" });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("security import failed (3)");
    expect(failed.stdout + failed.stderr).not.toContain("p12-password");
    expect(existsSync(failed.ipa)).toBe(false);
  },
);
