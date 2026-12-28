#!/usr/bin/env bash
# Builds Leve Preview or Leve for iPhones without signing it, for the build jobs of the TestFlight
# and App Store workflows.
#
#   build-app.sh <preview|production> <output.tar> <debug-files.tar>
#
# `preview` and `production` are build profiles in eas.json, whose settings are built into the app.
# Also needs EXPO_PUBLIC_COMMIT and EXPO_PUBLIC_RELEASE_NUMBER, which Settings shows, and for a
# production build LEVE_STORE_VERSION, the version from the release tag.
#
# The native build runs code from outside the lockfile (CocoaPods' pods and what they download), so
# it gets no credentials and refuses to run beside any. The workflow's publish job, which has them,
# signs the result with scripts/sign-app.cjs and never builds anything itself.
#
# The archive holds the app and its crash symbols for App Store Connect: <Name>.app and Symbols/.
# The second one holds what Sentry needs to read a crash in this build, which the publish job uploads
# (scripts/upload-to-sentry.cjs): the JavaScript bundle, its source map and the dSYMs.
set -euo pipefail

cd "$(dirname "$0")/.."

profile="${1:-}"
output="${2:-}"
debug_files="${3:-}"
if [ "$profile" != preview ] && [ "$profile" != production ]; then
  echo "Expected preview or production, not '$profile'." >&2
  exit 1
fi
: "${output:?Expected a file to write the unsigned app to}"
: "${debug_files:?Expected a file to write the source map and debug symbols to}"
for name in EXPO_TOKEN ASC_API_KEY_P8 ASC_API_KEY_ID ASC_API_ISSUER_ID GH_TOKEN GITHUB_TOKEN \
  SENTRY_AUTH_TOKEN; do
  if [ -n "${!name:-}" ]; then
    echo "$name is set: the native build must not run beside a credential." >&2
    exit 1
  fi
done
: "${EXPO_PUBLIC_COMMIT:?A build needs EXPO_PUBLIC_COMMIT}"
: "${EXPO_PUBLIC_RELEASE_NUMBER:?A build needs EXPO_PUBLIC_RELEASE_NUMBER}"
if [ "$profile" = production ]; then
  : "${LEVE_STORE_VERSION:?A production build needs LEVE_STORE_VERSION}"
fi

# The settings and the update channel the publish job expects come from the same build profile.
settings="$(node -e '
  const build = require("./eas.json").build[process.argv[1]];
  console.log("channel=" + build.channel);
  for (const [key, value] of Object.entries(build.env)) console.log(key + "=" + value);
' "$profile")"
while IFS= read -r line; do export "${line?}"; done <<<"$settings"
export EXPO_NO_DOTENV=1

# The runtime version goes into the app. Resolved before ios/ exists, like the publish job does.
runtime="$(pnpm exec expo-updates runtimeversion:resolve --platform ios --workflow managed |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).runtimeVersion??""))')"
if [ -z "$runtime" ]; then
  echo "Could not resolve the iOS runtime version." >&2
  exit 1
fi
echo "Building the $profile app, runtime version $runtime, channel $channel"

rm -rf ios
EXPO_IMAGE_UTILS_NO_SHARP=1 pnpm exec expo prebuild --platform ios --no-install
# The channel isn't part of the app config, since it would change the runtime version.
plutil -replace EXUpdatesRequestHeaders -json "{\"expo-channel-name\":\"$channel\"}" \
  ios/*/Supporting/Expo.plist

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/debug"
# Sentry's build phases only bundle (`disableAutoUpload` in app.json): the publish job uploads the
# source map, since this job has no token. React Native writes the map here, and the compose step
# keeps the debug ID the bundle carries.
export SOURCEMAP_FILE="$work/debug/main.jsbundle.map"
export COMPOSE_SOURCEMAP_PATH="$PWD/scripts/compose-source-maps.cjs"
(cd ios && LANG=en_US.UTF-8 pod install)
workspace="$(echo ios/*.xcworkspace)"
EXPO_UPDATES_FINGERPRINT_OVERRIDE="$runtime" EXPO_UPDATES_WORKFLOW_OVERRIDE=managed \
  xcodebuild -workspace "$workspace" -scheme "$(basename "$workspace" .xcworkspace)" \
  -configuration Release -destination 'generic/platform=iOS' -archivePath "$work/app.xcarchive" \
  -quiet CODE_SIGNING_ALLOWED=NO archive

mkdir "$work/out" "$work/out/Symbols"
cp -R "$work/app.xcarchive/Products/Applications/"*.app "$work/out/"
# App Store Connect names the functions in crash reports with these. Xcode's export adds the same.
for dwarf in "$work/app.xcarchive/dSYMs/"*.dSYM/Contents/Resources/DWARF/*; do
  xcrun symbols -noTextInSOD -noDaemon -arch all -symbolsPackageDir "$work/out/Symbols" "$dwarf" \
    >/dev/null
done
# A tar keeps the files' modes, which workflow artifacts don't.
COPYFILE_DISABLE=1 tar -cf "$output" -C "$work/out" .
echo "Wrote the unsigned app to $output"

# What Sentry needs is a nice-to-have: without it, crashes in this build are only harder to read, so
# a problem here warns and the build goes on.
debug_files() {
  node -e '
    const map = require(process.argv[1]);
    if (!map.debugId) throw new Error("The source map has no debug ID to match it to the bundle.");
  ' "$SOURCEMAP_FILE" &&
    cp "$work/out/"*.app/main.jsbundle "$work/debug/" &&
    cp -R "$work/app.xcarchive/dSYMs" "$work/debug/dSYMs" &&
    COPYFILE_DISABLE=1 tar -cf "$debug_files" -C "$work/debug" .
}
if debug_files; then
  echo "Wrote the source map and debug symbols to $debug_files"
else
  rm -f "$debug_files"
  echo "::warning::The source map and debug symbols for Sentry weren't written; this build's crashes won't show Leve's code."
fi
