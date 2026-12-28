#!/usr/bin/env bash
set -euo pipefail

# The inputs of the iOS simulator check.
#   requires-ios-check.sh <base>     says whether they differ between the exact PR base and the
#                                    merge checkout that CI is testing.
#   requires-ios-check.sh --inputs   names their exact content, so that a build of the same inputs
#                                    isn't repeated (find-ios-check.ts).
inputs=(
  .github/workflows/ci.yml .github/workflows/workout-activity.yml .github/scripts/requires-ios-check.sh
  .gitignore .node-version .npmrc .pnpmfile.cjs pnpm-lock.yaml pnpm-workspace.yaml patches
  ':(glob)packages/**/package.json' ':(glob)packages/**/expo-module.config.json'
  ':(glob)packages/**/*.podspec' ':(glob)packages/**/ios/**'
  apps/mobile/app.json 'apps/mobile/app.config.*' apps/mobile/eas.json apps/mobile/assets
  apps/mobile/package.json apps/mobile/metro.config.js apps/mobile/react-native.config.js
  apps/mobile/fingerprint.config.cjs 'apps/mobile/.env*'
  apps/mobile/plugins apps/mobile/modules apps/mobile/scripts/check-pods.sh
  apps/mobile/ios apps/mobile/test/ios
)

# The root package.json counts too, except for scripts that nothing in the build runs. Installing
# runs the ones below, and they can call any other, so with one of them every script counts.
root_package() {
  git show "$1:package.json" | node -e '
    const manifest = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const onInstall = /^(pnpm:.*|(pre|post)?(install|prepare|prepublish))$/;
    if (!Object.keys(manifest.scripts ?? {}).some((name) => onInstall.test(name)))
      delete manifest.scripts;
    console.log(JSON.stringify(manifest));
  '
}

if [ "$1" = --inputs ]; then
  # The list itself counts, so names from another list never match.
  { cat "$0"; git ls-files --stage -- "${inputs[@]}"; root_package HEAD; } | git hash-object --stdin
  exit 0
fi

if git diff --quiet --no-ext-diff "$1" HEAD -- "${inputs[@]}"; then
  base_package="$(root_package "$1")"
  head_package="$(root_package HEAD)"
  if [ "$base_package" = "$head_package" ]; then
    printf 'false\n'
  else
    printf 'true\n'
  fi
else
  status=$?
  if [ "$status" -ne 1 ]; then
    exit "$status"
  fi
  printf 'true\n'
fi
