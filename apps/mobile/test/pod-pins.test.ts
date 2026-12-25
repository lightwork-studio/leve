import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Pin, podPinProblems } from "./ios/pod-pins.mts";

const require = createRequire(import.meta.url);
const plugin = require("../plugins/pinned-pods.js") as {
  PINNED_PODS: Record<string, Pin & { appStore?: boolean }>;
  pinnedPods: (variant?: string) => Record<string, Pin>;
  pinPods: (podfile: string, pins?: Record<string, Pin>) => string;
};
const resolveConfig = require("../app.config.js");
const app = fileURLToPath(new URL("..", import.meta.url));
const { expo: base } = JSON.parse(readFileSync(join(app, "app.json"), "utf8"));
const VARIANTS = ["development", "preview", "production"];

/** The iOS Podfile `expo prebuild` starts from: the template the installed expo package ships. */
function templatePodfile(): string {
  const expo = dirname(require.resolve("expo/package.json"));
  const tar = gunzipSync(readFileSync(join(expo, "template.tgz")));
  for (let at = 0; at + 512 <= tar.length; ) {
    const field = (start: number, length: number) =>
      tar
        .subarray(at + start, at + start + length)
        .toString("utf8")
        .replace(/\0.*$/s, "");
    const prefix = field(345, 155);
    const name = `${prefix}${prefix ? "/" : ""}${field(0, 100)}`;
    const size = Number.parseInt(field(124, 12).trim() || "0", 8);
    if (name.endsWith("ios/Podfile")) {
      return tar.subarray(at + 512, at + 512 + size).toString("utf8");
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error("expo/template.tgz has no ios/Podfile");
}

/**
 * The Podfile this plugin gets during prebuild: Expo's template, to which expo-widgets has added
 * the Live Activity's target. expo-widgets edits the file first, since dangerous mods run first.
 */
async function appPodfile(): Promise<string> {
  const ios = mkdtempSync(join(tmpdir(), "leve-podfile-"));
  try {
    writeFileSync(join(ios, "Podfile"), templatePodfile());
    const widgets = dirname(require.resolve("expo-widgets/package.json"));
    const { default: withPodsLinking } = require(
      join(widgets, "plugin/build/ios/withPodsLinking.js"),
    );
    const target = { targetName: "ExpoWidgetsTarget" };
    const { mods } = withPodsLinking({ name: "Leve", slug: "leve" }, target);
    await mods.ios.dangerous({ modRequest: { platformProjectRoot: ios }, modResults: {} });
    return readFileSync(join(ios, "Podfile"), "utf8");
  } finally {
    rmSync(ios, { recursive: true, force: true });
  }
}

// A block the plugin added, with its own lines' ends.
const block = (id: string) =>
  new RegExp(`[ \\t]*# >>> plugins/pinned-pods\\.js: ${id}\\n[\\s\\S]*?# <<< [^\\n]*: ${id}\\n`);
const pinLine = (name: string, pin: Pin) =>
  `  pod '${name}', :git => '${pin.git}', :commit => '${pin.commit}'`;

describe("the pinned-pods config plugin", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("pins each pod to its release's commit inside the app target, before the Live Activity's", async () => {
    const before = await appPodfile();
    expect(before).toContain('target "ExpoWidgetsTarget" do');
    const pins = plugin.pinnedPods("preview");
    const podfile = plugin.pinPods(before, pins);
    const target = podfile.slice(
      podfile.indexOf("target 'HelloWorld' do"),
      podfile.indexOf('target "ExpoWidgetsTarget" do'),
    );
    expect(target).toContain(
      [
        "  use_expo_modules!",
        "  # >>> plugins/pinned-pods.js: pins",
        ...Object.entries(pins).map(([name, pin]) => pinLine(name, pin)),
        "  # <<< plugins/pinned-pods.js: pins",
      ].join("\n"),
    );
    // The checks come after use_react_native!, which decides how React Native's dependencies
    // come, and before the app's post_install hook, which expo-widgets has added to.
    const checks = target.indexOf("# >>> plugins/pinned-pods.js: checks");
    expect(checks).toBeGreaterThan(target.indexOf("use_react_native!("));
    expect(target.indexOf("post_install do |installer|")).toBeGreaterThan(checks);
    expect(target).toContain(
      "  if ReactNativeDependenciesUtils.build_react_native_deps_from_source()\n    raise",
    );
    expect(target).toContain("!hermes.root_spec.source.key?(:http)");
    // CocoaPods takes a single pre_install hook.
    expect(podfile.match(/pre_install do/g)).toHaveLength(1);
    // Everything else stays as it was. The pins follow a line and the checks precede one.
    expect(
      podfile
        .replace(/\n[ \t]*# >>> [^\n]*: pins\n[\s\S]*?# <<< [^\n]*: pins(?=\n)/, "")
        .replace(block("checks"), ""),
    ).toBe(before);
  });

  it("replaces what an earlier prebuild added, so a changed pin takes effect", () => {
    const first = plugin.pinPods(templatePodfile());
    expect(plugin.pinPods(first)).toBe(first);
    const pins = {
      ...plugin.pinnedPods("preview"),
      ReachabilitySwift: {
        version: "5.2.3",
        git: "https://github.com/ashleymills/Reachability.swift.git",
        commit: "0123456789abcdef0123456789abcdef01234567",
      },
    };
    const again = plugin.pinPods(first, pins);
    expect(again).toBe(plugin.pinPods(templatePodfile(), pins));
    expect(again).not.toContain("21d1dc412cfecbe6e34f1f4c4eb88d3f912654a6");
  });

  it("stops the build when the Podfile has no place for the pins or the checks", () => {
    expect(() =>
      plugin.pinPods("target 'App' do\n  post_install do |installer|\n  end\nend\n"),
    ).toThrow(/no .*use_expo_modules!.* line to put pins at/);
    expect(() => plugin.pinPods("target 'App' do\n  use_expo_modules!\nend\n")).toThrow(
      /no .*post_install.* line to put checks at/,
    );
  });

  it("refuses a pin that isn't a full commit, or that would break out of the Podfile", () => {
    const podfile =
      "target 'App' do\n  use_expo_modules!\n  post_install do |installer|\n  end\nend\n";
    const pin = plugin.PINNED_PODS.ReachabilitySwift as Pin;
    expect(() =>
      plugin.pinPods(podfile, { ReachabilitySwift: { ...pin, commit: "v5.2.4" } }),
    ).toThrow(/full commit SHA/);
    expect(() =>
      plugin.pinPods(podfile, {
        ReachabilitySwift: { ...pin, git: "https://x.test/a.git'; `id`" },
      }),
    ).toThrow(/full commit SHA/);
    expect(() => plugin.pinPods(podfile, { "X', :path => '/tmp": pin })).toThrow(/full commit SHA/);
  });

  it("runs for every app variant", () => {
    vi.stubEnv("LEVE_PRODUCTION_EAS_PROJECT_ID", "00000000-0000-4000-8000-000000000000");
    vi.stubEnv("LEVE_STORE_VERSION", "1.0.0");
    vi.stubEnv("EXPO_PUBLIC_POSTHOG_KEY", "");
    for (const variant of VARIANTS) {
      vi.stubEnv("LEVE_APP_VARIANT", variant);
      expect(resolveConfig({ config: base }).plugins, variant).toContain(
        "./plugins/pinned-pods.js",
      );
    }
  });

  it("pins PostHog only where its React Native plugin is linked, never in App Store builds", () => {
    const linked = (variant: string) => {
      const autolinking = createRequire(require.resolve("expo/package.json")).resolve(
        "expo-modules-autolinking/bin/expo-modules-autolinking.js",
      );
      const out = execFileSync(
        process.execPath,
        [autolinking, "react-native-config", "--platform", "ios", "--json"],
        { cwd: app, env: { ...process.env, LEVE_APP_VARIANT: variant }, maxBuffer: 1 << 24 },
      );
      return Object.keys(JSON.parse(out.toString()).dependencies);
    };
    for (const variant of VARIANTS) {
      expect(Object.hasOwn(plugin.pinnedPods(variant), "PostHog"), variant).toBe(
        linked(variant).includes("@posthog/react-native-plugin"),
      );
      expect(Object.hasOwn(plugin.pinnedPods(variant), "ReachabilitySwift"), variant).toBe(true);
    }
    vi.stubEnv("LEVE_APP_VARIANT", "production");
    expect(plugin.pinPods(templatePodfile())).not.toContain("PostHog");
    vi.stubEnv("LEVE_APP_VARIANT", "preview");
    expect(plugin.pinPods(templatePodfile())).toContain("pod 'PostHog'");
  }, 60_000);
});

const reachability = `  ReachabilitySwift:
    :commit: 21d1dc412cfecbe6e34f1f4c4eb88d3f912654a6
    :git: https://github.com/ashleymills/Reachability.swift.git
`;
const postHog = `  PostHog:
    :commit: a4deb7222130189d7cab89682fd3475ee0ed6e2d
    :git: https://github.com/PostHog/posthog-ios.git
`;
const pinnedDependencies = `  - PostHog (from \`https://github.com/PostHog/posthog-ios.git\`, commit \`a4deb7222130189d7cab89682fd3475ee0ed6e2d\`)
  - ReachabilitySwift (from \`https://github.com/ashleymills/Reachability.swift.git\`, commit \`21d1dc412cfecbe6e34f1f4c4eb88d3f912654a6\`)
`;

// Shaped like the Podfile.lock a development build's `pod install` writes for Leve, cut down to a
// few pods.
const lockfile = ({
  dependencies = pinnedDependencies,
  specRepos = "",
  sources = postHog + reachability,
  checkout = postHog + reachability,
} = {}) => `PODS:
  - EXUpdates (58.0.22):
    - EASClient
    - ExpoModulesCore
    - ReachabilitySwift
  - hermes-engine (260318099.0.5):
    - hermes-engine/Pre-built (= 260318099.0.5)
  - hermes-engine/Pre-built (260318099.0.5)
  - PostHog (3.98.2)
  - posthog-react-native-plugin (2.13.3):
    - PostHog (~> 3.98.1)
    - React-Core
  - ReachabilitySwift (5.2.4)
  - "React-Core/Default (0.88.1)":
    - React-cxxreact

DEPENDENCIES:
  - "EXUpdates (from \`../../../node_modules/.pnpm/expo-updates@58.0.22/node_modules/expo-updates/ios\`)"
  - hermes-engine (from \`../../../node_modules/react-native/sdks/hermes-engine/hermes-engine.podspec\`)
${dependencies}  - "posthog-react-native-plugin (from \`../../../node_modules/@posthog/react-native-plugin\`)"
  - React-Core (from \`../../../node_modules/react-native/\`)
${specRepos}
EXTERNAL SOURCES:
  EXUpdates:
    :path: "../../../node_modules/.pnpm/expo-updates@58.0.22/node_modules/expo-updates/ios"
  hermes-engine:
    :podspec: "../../../node_modules/react-native/sdks/hermes-engine/hermes-engine.podspec"
    :tag: hermes-v250829098.0.5
${sources}  posthog-react-native-plugin:
    :path: "../../../node_modules/@posthog/react-native-plugin"
  React-Core:
    :path: "../../../node_modules/react-native/"

CHECKOUT OPTIONS:
${checkout}
SPEC CHECKSUMS:
  PostHog: 2b1e7a5c3d9f0e8a6b4c2d1e0f9a8b7c6d5e4f3a
  ReachabilitySwift: 32793e867593cfc1177f5d16491e3a197d2fccda

PODFILE CHECKSUM: 4f1f6a2b9c7d8e0f1a2b3c4d5e6f7a8b9c0d1e2f

COCOAPODS: 1.16.2
`;

describe("the Podfile.lock check", () => {
  const pins = plugin.pinnedPods("development");

  it("passes when every pod comes from node_modules or a pinned commit", () => {
    expect(podPinProblems(lockfile(), pins)).toEqual([]);
  });

  it("finds the pods trunk picks the release of, as before the pins", () => {
    // Without the plugin only the native modules name them, without an exact version.
    const before = lockfile({
      dependencies: "",
      specRepos: "\nSPEC REPOS:\n  trunk:\n    - PostHog\n    - ReachabilitySwift\n",
      sources: "",
      checkout: "",
    });
    expect(podPinProblems(before, pins)).toEqual([
      "PostHog 3.98.2 comes from the spec repo trunk. Pin its release by commit in plugins/pinned-pods.js.",
      "ReachabilitySwift 5.2.4 comes from the spec repo trunk. Pin its release by commit in plugins/pinned-pods.js.",
      "plugins/pinned-pods.js pins ReachabilitySwift, but it comes from somewhere else.",
      "plugins/pinned-pods.js pins PostHog, but it comes from somewhere else.",
    ]);
  });

  it("finds a new pod from trunk, even one asked for at an exact version", () => {
    const text = lockfile({
      dependencies: `${pinnedDependencies}  - SocketRocket (= 0.7.1)\n`,
      specRepos: "\nSPEC REPOS:\n  trunk:\n    - SocketRocket\n",
    }).replace(
      "  - ReachabilitySwift (5.2.4)\n",
      "  - ReachabilitySwift (5.2.4)\n  - SocketRocket (0.7.1)\n",
    );
    expect(podPinProblems(text, pins)).toEqual([
      expect.stringMatching(/^SocketRocket 0\.7\.1 comes from the spec repo trunk/),
    ]);
  });

  it("finds pods from a git tag or branch, and pods downloaded from a URL", () => {
    const sources = `  Moved:
    :git: https://github.com/example/moved.git
    :tag: 1.0.0
  Tracking:
    :branch: main
    :git: https://github.com/example/tracking.git
  Remote:
    :podspec: https://example.com/Remote.podspec
  Zipped:
    :http: https://example.com/zipped.zip
`;
    // CocoaPods records the commit a branch had, which must not count as a pin.
    const checkout = `  Moved:
    :git: https://github.com/example/moved.git
    :tag: 1.0.0
  Tracking:
    :commit: 0123456789abcdef0123456789abcdef01234567
    :git: https://github.com/example/tracking.git
`;
    const text = lockfile({
      sources: postHog + reachability + sources,
      checkout: postHog + reachability + checkout,
    });
    expect(podPinProblems(text, pins)).toEqual([
      "Moved comes from git without a commit.",
      "Tracking comes from git without a commit.",
      "Remote is downloaded from a URL, which pins nothing.",
      "Zipped is downloaded from a URL, which pins nothing.",
    ]);
  });

  it("finds a pin at another commit, or whose commit is another release", () => {
    const moved = {
      ...pins,
      PostHog: { ...(pins.PostHog as Pin), commit: "f".repeat(40) },
    };
    expect(podPinProblems(lockfile(), moved)).toEqual([
      "plugins/pinned-pods.js pins PostHog, but it comes from somewhere else.",
    ]);
    const text = lockfile().replace("  - PostHog (3.98.2)", "  - PostHog (3.99.0)");
    expect(podPinProblems(text, pins)).toEqual([
      "plugins/pinned-pods.js says PostHog 3.98.2, but its commit is 3.99.0.",
    ]);
  });

  it("finds a pin nothing needs any more, since the pin alone installs the pod", () => {
    // As in an App Store build, where react-native.config.js leaves PostHog's plugin out.
    const text = lockfile().replace(
      "  - posthog-react-native-plugin (2.13.3):\n    - PostHog (~> 3.98.1)\n",
      "  - posthog-react-native-plugin (2.13.3):\n",
    );
    expect(podPinProblems(text, pins)).toEqual([
      "plugins/pinned-pods.js pins PostHog, but no pod depends on it any more.",
    ]);
  });

  it("finds a pod the lockfile gives no source for", () => {
    const text = lockfile().replace(
      "  - ReachabilitySwift (5.2.4)\n",
      "  - ReachabilitySwift (5.2.4)\n  - Stray (1.0)\n",
    );
    expect(podPinProblems(text, pins)).toEqual(["Stray has no source in the Podfile.lock."]);
  });

  it("fails on a file that isn't a Podfile.lock rather than passing it", () => {
    expect(podPinProblems("", pins)).toEqual(["The Podfile.lock lists no pods."]);
  });
});
