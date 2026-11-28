#!/usr/bin/env bash
# Ships the iOS preview to TestFlight testers.
#
# A JavaScript-only change is published as an over-the-air update to the installed build. When the
# native layer has changed (its fingerprint, which is also the app's runtime version, has no build
# yet), a new build is made instead and uploaded to TestFlight.
#
# Builds run on a GitHub macOS runner (`eas build --local`), not on EAS's build servers, so they
# use no EAS build credits. Elsewhere, in CI, the script only says that a build is needed
# (`build=true` in GITHUB_OUTPUT) and the Release workflow runs it again on macOS with
# LEVE_BUILD_HERE=true. That run decides afresh, so a build that landed meanwhile gets an update.
#
# Needs EXPO_TOKEN. A build also needs ASC_API_KEY_P8 (the App Store Connect API key's contents),
# ASC_API_KEY_ID and ASC_API_ISSUER_ID. They are taken out of the environment first, so no command
# run here gets them, and the key is written to a file outside the project only for the upload.
# That keeps it from being captured by accident, not from a hostile dependency: the build runs on
# the same runner as the same user, with EXPO_TOKEN and the signing certificate it needs anyway.
# Set FORCE_BUILD=true to build even when a compatible build exists. Builds run only in CI, whose
# fresh checkout holds nothing but committed files: the build takes the working tree.
set -euo pipefail

cd "$(dirname "$0")/.."

asc_key="${ASC_API_KEY_P8:-}"
asc_key_id="${ASC_API_KEY_ID:-}"
asc_issuer_id="${ASC_API_ISSUER_ID:-}"
unset ASC_API_KEY_P8 ASC_API_KEY_ID ASC_API_ISSUER_ID

EAS_CLI="eas-cli@27.11.0"
eas() { npx --yes "$EAS_CLI" "$@"; }

commit="${COMMIT:-$(git rev-parse --short HEAD)}"
subject="$(git log -1 --format=%s)"
# An update must be bundled with the same build settings as the binaries it reaches.
# Read first, so a broken eas.json stops the deploy instead of shipping without those settings.
build_env="$(node -e '
  for (const [key, value] of Object.entries(require("./eas.json").build.preview.env))
    console.log(key + "=" + value)')"
while IFS= read -r line; do export "$line"; done <<<"$build_env"

# Checks finish in any order, and old runs can be re-run: only the branch's newest commit ships,
# so an older bundle never replaces a newer one on testers' phones.
if [ -n "${GITHUB_REF:-}" ] && [ -n "${GITHUB_SHA:-}" ]; then
  tip="$(git ls-remote origin "$GITHUB_REF" | cut -f1)"
  if [ "$tip" != "$GITHUB_SHA" ]; then
    echo "$GITHUB_SHA is no longer the tip of $GITHUB_REF ($tip); skipping."
    exit 0
  fi
fi

if [ "$(git rev-parse --is-shallow-repository)" = "true" ]; then
  echo "Release numbering needs full Git history. Run git fetch --unshallow." >&2
  exit 1
fi
release_base="${LEVE_RELEASE_BASE:-0}"
if [[ ! "$release_base" =~ ^(0|[1-9][0-9]{0,8})$ ]]; then
  echo "LEVE_RELEASE_BASE must be a non-negative decimal number with at most nine digits." >&2
  exit 1
fi
commit_count="$(git rev-list --first-parent --count HEAD)"
release="$((release_base + commit_count))"
message="Release $release ($commit) $subject"

runtime="$(eas env:exec preview \
  'EXPO_NO_DOTENV=1 pnpm exec expo-updates runtimeversion:resolve --platform ios --workflow managed' \
  --non-interactive |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).runtimeVersion))')"
if [ -z "$runtime" ]; then
  echo "Could not resolve the iOS runtime version." >&2
  exit 1
fi
echo "Release $release, commit $commit, iOS runtime version $runtime"

# Counts the builds on stdin that are queued, running or done; simulator builds never count.
count_builds() {
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
    const ok=new Set(["NEW","IN_QUEUE","IN_PROGRESS","FINISHED"]);
    console.log(JSON.parse(s||"[]").filter(b=>ok.has(b.status)&&!b.isForIosSimulator).length)})'
}

# A build that is queued or running counts too: an update published now reaches it once installed.
# Builds made on EAS's servers carry the runtime version and channel. Builds made on a runner are
# recorded after they reach TestFlight (`eas upload` below) with only their fingerprint, which is
# the runtime version.
runner_builds() {
  eas build:list --platform ios --fingerprint-hash "$runtime" --limit 50 --json --non-interactive |
    count_builds
}
usable_builds=0
if [ "${FORCE_BUILD:-false}" != "true" ]; then
  server_builds="$(eas build:list --platform ios --channel preview --runtime-version "$runtime" \
    --limit 50 --json --non-interactive | count_builds)"
  runner_count="$(runner_builds)"
  usable_builds="$((server_builds + runner_count))"
fi

report() {
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"
  fi
}

if [ "$usable_builds" -gt 0 ]; then
  echo "A build for this runtime exists; publishing an update."
  EXPO_PUBLIC_COMMIT="$commit" EXPO_PUBLIC_RELEASE_NUMBER="$release" \
    eas update --channel preview --platform ios --environment preview \
    --message "$message" --non-interactive
  report "Release $release OTA published."
  exit 0
fi

if [ "${CI:-}" != "true" ]; then
  echo "A new build is needed; builds run from CI only." >&2
  exit 1
fi
if [ "${LEVE_BUILD_HERE:-false}" != "true" ]; then
  : "${GITHUB_OUTPUT:?A new build is needed; set LEVE_BUILD_HERE=true on macOS to make it}"
  echo "No build for this runtime yet; the build runs on macOS next."
  printf 'build=true\nruntime=%s\n' "$runtime" >> "$GITHUB_OUTPUT"
  report "Release $release needs a new build, made on macOS."
  exit 0
fi
: "${asc_key:?A new build needs ASC_API_KEY_P8}"
: "${asc_key_id:?A new build needs ASC_API_KEY_ID}"
: "${asc_issuer_id:?A new build needs ASC_API_ISSUER_ID}"
# deploy-ios resolved the runtime on Linux. If macOS resolves another, every later push needs this
# job to publish its update: still correct, but slow.
if [ -n "${LEVE_DECIDED_RUNTIME:-}" ] && [ "$LEVE_DECIDED_RUNTIME" != "$runtime" ]; then
  echo "::warning::deploy-ios resolved runtime $LEVE_DECIDED_RUNTIME, macOS resolves $runtime."
fi

echo "No build for this runtime yet; building here and uploading to TestFlight."
# The release and commit, then the submission key, are added to eas.json for this run only.
backup="$(mktemp)"
work="$(mktemp -d)"
ipa="$work/LevePreview.ipa"
cp eas.json "$backup"
trap 'cp "$backup" eas.json; rm -rf "$backup" "$work"' EXIT
COMMIT="$commit" RELEASE_NUMBER="$release" node -e '
  const fs = require("fs");
  const config = JSON.parse(fs.readFileSync("eas.json", "utf8"));
  config.build.preview.env = {
    ...config.build.preview.env,
    EXPO_PUBLIC_COMMIT: process.env.COMMIT,
    EXPO_PUBLIC_RELEASE_NUMBER: process.env.RELEASE_NUMBER,
  };
  fs.writeFileSync("eas.json", JSON.stringify(config, null, 2) + "\n");
'
eas build --platform ios --profile preview --local --non-interactive --output "$ipa"
key="$work/asc-api-key.p8"
(umask 077 && printf '%s\n' "$asc_key" > "$key")
KEY_PATH="$key" KEY_ID="$asc_key_id" ISSUER_ID="$asc_issuer_id" node -e '
  const fs = require("fs");
  const config = JSON.parse(fs.readFileSync("eas.json", "utf8"));
  config.submit.preview.ios = {
    ...config.submit.preview.ios,
    ascApiKeyPath: process.env.KEY_PATH,
    ascApiKeyId: process.env.KEY_ID,
    ascApiKeyIssuerId: process.env.ISSUER_ID,
  };
  fs.writeFileSync("eas.json", JSON.stringify(config, null, 2) + "\n");
'
eas submit --platform ios --profile preview --path "$ipa" --non-interactive
# Recorded only once TestFlight has it, under the fingerprint built into the app, which is the
# runtime version it asks updates for. Later commits with this runtime then ship as updates.
eas upload --platform ios --build-path "$ipa" --non-interactive
# Look it up as later commits will. If the app's runtime isn't the one resolved here, or EAS doesn't
# list the record, fail now rather than rebuild on every push or publish updates no build takes.
recorded="$(runner_builds)"
if [ "$recorded" -eq 0 ]; then
  echo "TestFlight has the build, but EAS lists no build for runtime $runtime." >&2
  exit 1
fi
report "Release $release built and uploaded to TestFlight."
