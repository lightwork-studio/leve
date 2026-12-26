import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const planner = fileURLToPath(
  new URL("../../../.github/scripts/requires-ios-check.sh", import.meta.url),
);

it("requires the native check for committed iOS inputs and fails when the PR base is missing", () => {
  const cwd = mkdtempSync(join(tmpdir(), "leve-native-scope-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const commit = (file: string, body: string) => {
      const path = join(cwd, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
      git("add", "--", file);
      git("commit", "-qm", file);
      return git("rev-parse", "HEAD");
    };
    const requiresIos = (base: string) =>
      execFileSync("bash", [planner, base], { cwd, encoding: "utf8", stdio: "pipe" }).trim();

    git("init", "-q", "-b", "main");
    git("config", "user.name", "Leve Test");
    git("config", "user.email", "test@example.com");
    git("config", "commit.gpgsign", "false");
    commit("package.json", "{}");
    const main = commit("README.md", "initial");
    const docs = commit("docs/example.md", "a docs-only change");
    expect(requiresIos(main)).toBe("false");

    // The Live Activity's TypeScript reaches the phone in the app's JS bundle, which a Debug
    // simulator build doesn't compile, and the widget extension bundles only expo-widgets' own code.
    const activity = commit("apps/mobile/src/activity/frame.ts", "an activity change in JS");
    expect(requiresIos(docs)).toBe("false");
    const native = commit("apps/mobile/modules/activity-background/ios/Module.swift", "native");
    expect(requiresIos(activity)).toBe("true");
    const patch = commit("patches/example.patch", "a change to a build input");
    expect(requiresIos(native)).toBe("true");

    const expo = commit("apps/mobile/app.config.ts", "a change to Expo configuration");
    expect(requiresIos(patch)).toBe("true");
    const linking = commit("apps/mobile/react-native.config.js", "a change to native autolinking");
    expect(requiresIos(expo)).toBe("true");
    // The Xcode build computes the update runtime version with these options and fails on invalid
    // ones. It ignores a file that can't load, which ios-fingerprint.test.ts catches.
    commit("apps/mobile/fingerprint.config.cjs", "a change to the runtime fingerprint");
    expect(requiresIos(linking)).toBe("true");
    expect(() => requiresIos("missing-base")).toThrow();

    // The name of the inputs changes with them, and only with them.
    const inputs = () => requiresIos("--inputs");
    const named = inputs();
    expect(named).toMatch(/^[0-9a-f]{40}$/);
    commit("apps/mobile/src/activity/frame.ts", "another activity change in JS");
    expect(inputs()).toBe(named);
    commit("apps/mobile/modules/activity-background/ios/Module.swift", "other native code");
    const changed = inputs();
    expect(changed).not.toBe(named);
    commit("apps/mobile/modules/activity-background/ios/Module.swift", "native");
    expect(inputs()).toBe(named);

    for (const file of [
      ".github/workflows/ci.yml",
      ".github/workflows/workout-activity.yml",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "apps/mobile/app.json",
      "apps/mobile/package.json",
      "apps/mobile/plugins/example.ts",
      "apps/mobile/scripts/check-pods.sh",
      "apps/mobile/test/ios/Example.swift",
    ]) {
      const before = { base: git("rev-parse", "HEAD"), inputs: inputs() };
      commit(file, "changed");
      expect(requiresIos(before.base), file).toBe("true");
      expect(inputs(), file).not.toBe(before.inputs);
    }

    // A package that gains native code is built with the app.
    const podspec = git("rev-parse", "HEAD");
    commit("packages/core/ios/Core.podspec", "a native package");
    expect(requiresIos(podspec)).toBe("true");
    expect(inputs()).not.toBe(named);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("counts the root package.json, except for scripts that installing doesn't run", () => {
  const cwd = mkdtempSync(join(tmpdir(), "leve-native-scope-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const plan = (argument: string) =>
      execFileSync("bash", [planner, argument], { cwd, encoding: "utf8", stdio: "pipe" }).trim();
    const commit = (manifest: object) => {
      writeFileSync(join(cwd, "package.json"), JSON.stringify(manifest, null, 2));
      git("add", "package.json");
      git("commit", "-qm", "package.json");
      return { sha: git("rev-parse", "HEAD"), inputs: plan("--inputs") };
    };
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Leve Test");
    git("config", "user.email", "test@example.com");
    git("config", "commit.gpgsign", "false");

    const first = commit({ name: "leve", scripts: { test: "vitest" } });
    const script = commit({ name: "leve", scripts: { test: "vitest run", lint: "biome" } });
    expect(plan(first.sha)).toBe("false");
    expect(script.inputs).toBe(first.inputs);

    const dependency = commit({ name: "leve", scripts: {}, devDependencies: { wrangler: "4" } });
    expect(plan(script.sha)).toBe("true");
    expect(dependency.inputs).not.toBe(script.inputs);

    for (const name of ["preinstall", "postinstall", "prepare", "pnpm:devPreinstall"]) {
      const before = commit({ name: "leve", scripts: { patch: "one" } });
      const installs = commit({ name: "leve", scripts: { patch: "one", [name]: "pnpm patch" } });
      expect(plan(before.sha)).toBe("true");
      expect(installs.inputs).not.toBe(before.inputs);
      // An install script can call any other script.
      commit({ name: "leve", scripts: { patch: "two", [name]: "pnpm patch" } });
      expect(plan(installs.sha)).toBe("true");
      // Taking it out counts as well.
      commit({ name: "leve", scripts: { patch: "two" } });
      expect(plan(installs.sha)).toBe("true");
    }

    writeFileSync(join(cwd, "package.json"), "{");
    git("commit", "-qam", "broken");
    expect(() => plan(first.sha)).toThrow();
    expect(() => plan("--inputs")).toThrow();
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("keeps app code out of the widget extension's build, so the iOS check can skip src/activity", () => {
  // The extension's build bundles the files named as a widget's `initialLayout`. Name one, and
  // list it in requires-ios-check.sh.
  const app = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8")) as {
    expo: { plugins: unknown[] };
  };
  const widgets = app.expo.plugins.find(
    (plugin): plugin is [string, { widgets: unknown[] }] =>
      Array.isArray(plugin) && plugin[0] === "expo-widgets",
  );
  expect(widgets?.[1].widgets).toEqual([]);
});
