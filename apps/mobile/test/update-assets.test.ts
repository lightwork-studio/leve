import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const resolve = require("../app.config.js");
const mobile = fileURLToPath(new URL("..", import.meta.url));
const workspace = join(mobile, "..", "..");
const { expo: preview } = JSON.parse(readFileSync(join(mobile, "app.json"), "utf8"));

// The matcher Expo's export picks an update's files with.
const fromCli = createRequire(
  createRequire(require.resolve("expo/package.json")).resolve("@expo/cli/package.json"),
);
const picomatch = fromCli("picomatch");

const slashes = (path: string) => path.replaceAll("\\", "/");
const assets = (folder: string) =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true, encoding: "utf8" })
        .filter((file) => /\.(webp|png|jpe?g|gif|mp4|ttf|otf|wasm)$/.test(file))
        .filter((file) => !slashes(file).includes("node_modules/"))
        .map((file) => slashes(join(folder, file)))
    : [];

afterEach(() => vi.unstubAllEnvs());

it.each(["preview", "production"])("leaves only media/ out of %s updates", (variant) => {
  vi.stubEnv("LEVE_APP_VARIANT", variant);
  vi.stubEnv("LEVE_PRODUCTION_EAS_PROJECT_ID", "22222222-2222-4222-8222-222222222222");
  vi.stubEnv("LEVE_STORE_VERSION", "1.2.3");
  const patterns: string[] = resolve({ config: preview }).updates.assetPatternsToBeBundled;
  const inUpdate = picomatch(patterns.map((pattern) => posix.join(slashes(mobile), pattern)));

  // Expo caps an update at 1,000 files, which these alone exceed.
  const media = assets(join(mobile, "media"));
  expect(media.length).toBeGreaterThan(1000);
  expect(media.filter(inUpdate)).toEqual([]);

  // A build isn't made for a new file elsewhere, so an update has to bring it along.
  const router = realpathSync(dirname(require.resolve("expo-router/package.json")));
  const elsewhere = [
    ...assets(join(mobile, "assets")),
    ...assets(router),
    ...["icon.png", "app/(tabs)/icon.png", "assets/media/icon.png", "media-kit/icon.png"].map(
      (file) => slashes(join(mobile, file)),
    ),
    ...["packages/core/media/icon.png", "design/icon.png", "node_modules/example/icon.png"].map(
      (file) => slashes(join(workspace, file)),
    ),
  ];
  expect(elsewhere.length).toBeGreaterThan(20);
  expect(elsewhere.filter((file) => !inUpdate(file))).toEqual([]);
});

it("keeps only folders in media/ whose files are all in the app", () => {
  // An update brings no file from media/, and the runtime version counts files the app doesn't use
  // yet. So one that the code only starts to use later would be missing. For these two folders
  // exercise-images.test.ts checks that the app uses every file: do the same for a new one.
  const folders = readdirSync(join(mobile, "media")).filter((name) => !name.startsWith("."));
  expect(folders.sort()).toEqual(["exercise-videos", "exercises"]);
});
