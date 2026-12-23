const { existsSync } = require("node:fs");
const { join } = require("node:path");

const sources = [
  // Expo checks for patches under the app root. pnpm applies these from the workspace root.
  { type: "dir", filePath: "../../patches", reasons: ["workspacePatches"] },
  // Updates leave the exercise images and demos out (updates.assetPatternsToBeBundled in app.json)
  // and show the ones built into the app, so they may only reach a build with the same files.
  { type: "dir", filePath: "media", reasons: ["mediaLeftOutOfUpdates"] },
];

module.exports = {
  extraSources: sources.filter(({ filePath }) => existsSync(join(__dirname, filePath))),
  // Its README isn't part of the app.
  ignorePaths: ["media/**/*.md"],
};
