#!/usr/bin/env node
// Checks a Hermes source map before it goes to Sentry, for scripts/build-app.sh and
// scripts/upload-to-sentry.cjs. Sentry matches a map to a crash by the debug ID that the bundle
// carries too, so a map without one is no use. Sentry's CLI also reads a source from disk when a
// map names it by path without its content, so a map that does is refused: a build's map comes from
// a job that ran code from outside the lockfile, and must not make the upload read other files.
//
//   source-map.cjs <file.map>   Prints the map's debug ID, or fails saying why.
"use strict";
const { readFileSync, writeFileSync } = require("node:fs");

const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** The debug ID of the source map at path, after checking it can go to Sentry as it is. */
function checkSourceMap(path) {
  // A map is JSON. `require` would run it as JavaScript.
  const map = JSON.parse(readFileSync(path, "utf8"));
  if (typeof map !== "object" || map === null) throw new Error("The source map isn't an object.");
  const debugId = map.debugId ?? map.debug_id ?? "";
  if (!UUID.test(debugId)) {
    throw new Error("The source map has no debug ID to match it to the bundle.");
  }
  const sources = Array.isArray(map.sources) ? map.sources : [];
  const contents = Array.isArray(map.sourcesContent) ? map.sourcesContent : [];
  sources.forEach((source, index) => {
    if (typeof contents[index] !== "string" && /^(\/|[a-z]:[\\/]|file:)/i.test(String(source))) {
      throw new Error("The source map names a file by path without its content.");
    }
  });
  return debugId;
}

/**
 * Writes the debug ID under both of its names, as Sentry's own tools do (copy-debugid.js): Metro
 * writes `debugId`, and older Sentry CLIs read only `debug_id`.
 */
function nameDebugId(path) {
  const map = JSON.parse(readFileSync(path, "utf8"));
  const debugId = map.debugId ?? map.debug_id;
  writeFileSync(path, JSON.stringify({ ...map, debugId, debug_id: debugId }));
}

module.exports = { checkSourceMap, nameDebugId };

if (require.main === module) {
  try {
    console.log(checkSourceMap(process.argv[2]));
  } catch (error) {
    console.error(String(error?.message ?? error).replace(/[^\x20-\x7e]/g, "?"));
    process.exit(1);
  }
}
