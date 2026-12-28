#!/usr/bin/env bash
# Releases Leve, the App Store app, for the App Store workflow (.github/workflows/app-store.yml).
#
#   release-store.sh vX.Y.Z build   Signs the app the workflow's build job made from the tag's
#                                   commit (scripts/build-app.sh), uploads it to App Store Connect,
#                                   and reports its runtime and build number (`built` and
#                                   `build_number` in GITHUB_OUTPUT), which the workflow's record
#                                   job records on GitHub. Needs macOS.
#   release-store.sh vX.Y.Z ota     Publishes the checked-out commit, a fix on top of the approved
#                                   release, as an update for that release's build.
#
# Needs EXPO_TOKEN and LEVE_PRODUCTION_EAS_PROJECT_ID. A build also needs LEVE_UNSIGNED_APP, the
# archive build-app.sh wrote in a job without credentials, and the App Store key: ASC_API_KEY_P8 (the
# key file's contents), ASC_API_KEY_ID and ASC_API_ISSUER_ID. An update needs GH_TOKEN and
# GITHUB_REPOSITORY to read the build records, and says it published (`updated=true` in
# GITHUB_OUTPUT), so the workflow's sentry job uploads the source maps it left in dist. The App Store
# key, GH_TOKEN and SENTRY_AUTH_TOKEN, which the workflow never passes here, are taken out of the
# environment first, so no other command run here gets them, and the key is written to a file
# outside the project only for the upload.
set -euo pipefail
cd "$(dirname "$0")/.."

asc_key="${ASC_API_KEY_P8:-}"
asc_key_id="${ASC_API_KEY_ID:-}"
asc_issuer_id="${ASC_API_ISSUER_ID:-}"
gh_token="${GH_TOKEN:-}"
unset ASC_API_KEY_P8 ASC_API_KEY_ID ASC_API_ISSUER_ID GH_TOKEN SENTRY_AUTH_TOKEN

tag="${1:?Pass the release tag.}"
mode="${2:?Pass build or ota.}"
if [[ ! "$tag" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo 'Expected a vMAJOR.MINOR.PATCH release tag.' >&2
  exit 1
fi
if [ "$mode" != build ] && [ "$mode" != ota ]; then
  echo 'Expected build or ota.' >&2
  exit 1
fi
if [ "$mode" = ota ] && [ "$tag" != "${LEVE_APPROVED_STORE_TAG:-}" ]; then
  echo 'OTA requires the currently approved App Store tag.' >&2
  exit 1
fi

tag_commit="$(git rev-parse --verify "refs/tags/$tag^{commit}")"
if [ -n "${LEVE_STORE_TAG_COMMIT:-}" ] && [ "$tag_commit" != "$LEVE_STORE_TAG_COMMIT" ]; then
  echo 'The release tag changed after verification.' >&2
  exit 1
fi
commit="$(git rev-parse HEAD)"
if ! git merge-base --is-ancestor "$tag_commit" "$commit" ||
  ! git merge-base --is-ancestor "$commit" origin/main ||
  { [ "$mode" = build ] && [ "$commit" != "$tag_commit" ]; }; then
  echo 'Release must use a main commit and the store build must match its release tag.' >&2
  exit 1
fi

: "${LEVE_PRODUCTION_EAS_PROJECT_ID:?Configure the production EAS project ID.}"
: "${EXPO_TOKEN:?Configure the production EAS token.}"
# An OTA update must be bundled with the same settings as the store build it reaches, sign-in
# included. They come from this commit's eas.json, so a fix can carry a rotated key. Read first,
# so a broken eas.json stops the release instead of shipping without them. Only app settings may
# come from there: this job holds the release credentials, which eas.json must not replace. The
# project the app asks for updates is one of them, since the build job has no access to this
# environment's variable, so both have to name the same one.
build_env="$(node -e '
  for (const [key, value] of Object.entries(require("./eas.json").build.production.env)) {
    if (!/^(LEVE_APP_VARIANT|LEVE_PRODUCTION_EAS_PROJECT_ID|EXPO_PUBLIC_[A-Z0-9_]+)$/.test(key) ||
        /[\r\n]/.test(String(value))) {
      console.error("eas.json sets " + key + " for production, which the release does not take from it.");
      process.exit(1);
    }
    if (key === "LEVE_APP_VARIANT" && value !== "production") {
      console.error("eas.json sets LEVE_APP_VARIANT for production to " + value + ".");
      process.exit(1);
    }
    if (key === "LEVE_PRODUCTION_EAS_PROJECT_ID" && value !== process.env[key]) {
      console.error("eas.json sets " + key + " to " + value + ", but the environment to " + process.env[key] + ".");
      process.exit(1);
    }
    console.log(key + "=" + value);
  }')"
while IFS= read -r line; do export "$line"; done <<<"$build_env"
export LEVE_STORE_VERSION="${tag#v}"
export EXPO_PUBLIC_COMMIT="${commit:0:7}"
export EXPO_PUBLIC_RELEASE_NUMBER="$(git rev-list --first-parent --count HEAD)"

# The lockfile pins eas-cli and everything it loads, since it runs with the release credentials.
eas() { pnpm exec eas "$@"; }

runtime="$(eas env:exec production \
  'EXPO_NO_DOTENV=1 pnpm exec expo-updates runtimeversion:resolve --platform ios --workflow managed' \
  --non-interactive |
  node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0, "utf8")).runtimeVersion ?? "")')"
: "${runtime:?Could not resolve the production runtime.}"

if [ "$mode" = ota ]; then
  : "${LEVE_APPROVED_STORE_BUILD_NUMBER:?Configure the currently approved App Store build number.}"
  # The workflow's record job records each build App Store Connect got, as a deployment to app-store
  # of the task ios-build.
  usable="$(GH_TOKEN="$gh_token" gh api \
    "repos/$GITHUB_REPOSITORY/deployments?environment=app-store&task=ios-build&per_page=100" |
    RUNTIME="$runtime" TAG="$tag" BUILD="$LEVE_APPROVED_STORE_BUILD_NUMBER" COMMIT="$tag_commit" node -e '
      const { RUNTIME, TAG, BUILD, COMMIT } = process.env;
      console.log(JSON.parse(require("node:fs").readFileSync(0, "utf8")).some(({ sha, payload }) =>
        sha === COMMIT && payload?.tag === TAG && payload.build === BUILD && payload.runtime === RUNTIME));
    ')"
  if [ "$usable" != true ]; then
    echo "No recorded build for the approved tag and build number has this fix's runtime ($runtime)." >&2
    exit 1
  fi
  eas update --channel production --platform ios --environment production --message "$tag" --non-interactive
  if [ -n "${GITHUB_OUTPUT:-}" ]; then printf 'updated=true\n' >> "$GITHUB_OUTPUT"; fi
  exit 0
fi

: "${asc_key:?Configure the production App Store Connect API key.}"
: "${asc_key_id:?Configure the production App Store Connect key ID.}"
: "${asc_issuer_id:?Configure the production App Store Connect issuer ID.}"
: "${LEVE_PRODUCTION_ASC_APP_ID:?Configure the production App Store Connect app ID.}"
: "${LEVE_PRODUCTION_APPLE_TEAM_ID:?Configure the production Apple team ID.}"
: "${LEVE_UNSIGNED_APP:?A build needs LEVE_UNSIGNED_APP, the app to sign.}"
: "${GITHUB_OUTPUT:?A build is recorded through GITHUB_OUTPUT, which the workflow sets.}"

backup="$(mktemp)"
work="$(mktemp -d)"
ipa="$work/Leve.ipa"
cp eas.json "$backup"
trap 'cp "$backup" eas.json; rm -rf "$backup" "$work"' EXIT
# `eas build --local` gets the next build number and the signing credentials from EAS. In place of a
# build it starts this script, which signs the app and refuses one with another version or runtime.
# The signing credentials are managed outside eas-cli. Frozen, a release whose stored profile is
# missing or invalid stops here instead of replacing it. Fix the profile where it is managed and
# re-run; don't remove the flag.
export EAS_LOCAL_BUILD_PLUGIN_PATH="$PWD/scripts/eas-local-build.cjs"
export LEVE_EXPECTED_RUNTIME="$runtime"
export LEVE_BUILD_NUMBER_FILE="$work/build-number"
# The app is untrusted, and the runner obeys commands such as ::set-output in anything a step prints.
# The signer and the upload can both quote the app, so the runner takes none from here on, until it
# reads this token again when the script ends. One stream keeps them in order.
resume="$(node -p 'crypto.randomUUID()')"
trap 'cp "$backup" eas.json; rm -rf "$backup" "$work"; printf "\n::%s::\n" "$resume"' EXIT
echo "::stop-commands::$resume"
eas build --platform ios --profile production --local --non-interactive --freeze-credentials \
  --output "$ipa" 2>&1
# From EAS, by way of the signer. The app could name another build.
build_number="$(cat "$LEVE_BUILD_NUMBER_FILE")"
key="$work/asc-api-key.p8"
(umask 077 && printf '%s\n' "$asc_key" > "$key")
KEY_PATH="$key" KEY_ID="$asc_key_id" ISSUER_ID="$asc_issuer_id" node <<'NODE'
const fs = require("node:fs");
const config = JSON.parse(fs.readFileSync("eas.json", "utf8"));
config.submit.production = { ios: {
  ascAppId: process.env.LEVE_PRODUCTION_ASC_APP_ID,
  appleTeamId: process.env.LEVE_PRODUCTION_APPLE_TEAM_ID,
  ascApiKeyPath: process.env.KEY_PATH,
  ascApiKeyId: process.env.KEY_ID,
  ascApiKeyIssuerId: process.env.ISSUER_ID,
} };
fs.writeFileSync("eas.json", JSON.stringify(config, null, 2) + "\n");
NODE
eas submit --platform ios --profile production --path "$ipa" --non-interactive 2>&1
# Reported only once App Store Connect has it, so the record job records it and fixes can find it.
printf 'built=%s\nbuild_number=%s\n' "$runtime" "$build_number" >> "$GITHUB_OUTPUT"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  printf '%s uploaded to App Store Connect as build %s. Submit exactly that build for review.\n' \
    "$tag" "$build_number" >> "$GITHUB_STEP_SUMMARY"
fi
