#!/usr/bin/env bash
set -euo pipefail

# The inputs of the iOS simulator check.
#   requires-ios-check.sh <base>     says whether they differ between the exact PR base and the
#                                    merge checkout that CI is testing.
#   requires-ios-check.sh --inputs   names their exact content, so that a build of the same inputs
#                                    isn't repeated (find-ios-check.ts).
inputs=(
  .github/workflows/ci.yml .github/workflows/workout-activity.yml .github/scripts/requires-ios-check.sh
  .gitignore .node-version .npmrc package.json pnpm-lock.yaml pnpm-workspace.yaml patches
  ':(glob)packages/**/package.json'
  apps/mobile/app.json 'apps/mobile/app.config.*' apps/mobile/eas.json apps/mobile/assets
  apps/mobile/package.json apps/mobile/metro.config.js apps/mobile/react-native.config.js
  apps/mobile/plugins apps/mobile/modules
  apps/mobile/ios apps/mobile/test/ios
)

if [ "$1" = --inputs ]; then
  # `pnpm install` can run scripts from any workspace package or from .pnpmfile.cjs, and those could
  # change how the build ends. The list itself counts too, so names from another list never match.
  { cat "$0"; git ls-files --stage -- "${inputs[@]}" ':(glob)apps/**/package.json' .pnpmfile.cjs; } |
    git hash-object --stdin
  exit 0
fi

if git diff --quiet --no-ext-diff "$1" HEAD -- "${inputs[@]}"; then
  printf 'false\n'
else
  status=$?
  if [ "$status" -ne 1 ]; then
    exit "$status"
  fi
  printf 'true\n'
fi
