#!/usr/bin/env node
// Composes the Hermes source map of a native build, for scripts/build-app.sh, which points React
// Native's bundle phase at this script (COMPOSE_SOURCEMAP_PATH). It runs React Native's own
// compose-source-maps.js with the same arguments, then copies the debug ID the Metro config wrote
// into the packager's map (`getSentryExpoConfig` in metro.config.js) over to the composed one. That
// ID is in the bundle too, and it is how Sentry finds the map for a crash in this build.
//
//   compose-source-maps.cjs <packager.map> <hermes.map> -o <composed.map>
"use strict";
const { execFileSync } = require("node:child_process");
const { dirname, join } = require("node:path");

const [packagerMap, , flag, composedMap] = process.argv.slice(2);
if (flag !== "-o" || !packagerMap || !composedMap) {
  console.error("Expected: compose-source-maps.cjs <packager.map> <hermes.map> -o <composed.map>");
  process.exit(1);
}
const reactNative = dirname(require.resolve("react-native/package.json", { paths: [__dirname] }));
const node = process.execPath;
execFileSync(
  node,
  [join(reactNative, "scripts", "compose-source-maps.js"), ...process.argv.slice(2)],
  {
    stdio: "inherit",
  },
);
// Without the ID, Sentry only can't match the map: the app is fine, so that warns, in Xcode's way.
// Everything Sentry's is inside the try, so nothing of it can fail a Release build.
try {
  const sentry = dirname(
    require.resolve("@sentry/react-native/package.json", { paths: [__dirname] }),
  );
  execFileSync(node, [join(sentry, "scripts", "copy-debugid.js"), packagerMap, composedMap], {
    stdio: "inherit",
  });
} catch {
  console.log(
    "warning: The debug ID wasn't copied to the Hermes source map, so Sentry can't use it.",
  );
}
