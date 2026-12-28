# Leve app

The Expo app includes workout logging, routines, workout notes, history, and progress charts.
Settings can import workouts from a Hevy CSV export.

## Development setup

The web preview starts with sample data. iOS builds that support sync start empty.

```sh
pnpm dev:app       # Expo dev server (Expo Go, simulators, or the web on localhost)
pnpm preview:web   # export the web build and serve it on 127.0.0.1:41788
```

Expo generates the local `ios/` and `android/` projects from the app configuration and native
dependencies. Keep native changes in the config, modules, or patches so a clean checkout can build
them. The generated projects and bundle exports are ignored by Git.

`LEVE_WEB_PORT` and `LEVE_WEB_DIR` change the port and the build the web preview serves. It only
listens on loopback (`LEVE_WEB_HOST` accepts loopback addresses only). To open it on a phone, put it behind a private HTTPS proxy you control
rather than exposing it on a network. `EXPO_PUBLIC_COMMIT` and `EXPO_PUBLIC_BUILD_LABEL`, set at
export time, are shown in the app so you can tell which build is running. Builds without sync or
pairing can start with sample data, and `EXPO_PUBLIC_SAMPLE_DATA=off` starts them empty. If a
phone still has sample records from an older build, it asks before uploading them.

## App identities

| App          | iOS bundle ID         | Delivery                                      |
| ------------ | --------------------- | --------------------------------------------- |
| Leve Dev     | `app.leve.dev`        | Local development                             |
| Leve Preview | `app.leve.preview`    | TestFlight and the `preview` update channel   |
| Leve         | `app.leve.production` | App Store and the `production` update channel |

The apps have separate device storage. Local development uses Leve Dev with OTA updates off.
To share a native development build, set `LEVE_DEV_EAS_PROJECT_ID` to a separate Expo project
in both your shell and that project's EAS `development` environment. Set `LEVE_EXPO_OWNER`
in both places if the project uses a different Expo owner. Run `eas build --profile development`
from this directory. If you distribute a fork, configure its own bundle ID and scheme and follow
the [branding terms](../../TRADEMARKS.md).

Use `pnpm preview:web` to try a branch locally with sample workouts. When enabled by maintainers,
the **Branch web preview** workflow builds the requested PR commit with sample workouts and
links to its exact deployment in the run summary. Before enabling the workflow, set up a
dedicated Pages project with `main` as its production branch in a separate Cloudflare account.
A Pages token reaches every Pages project in its account, including the bindings their functions
get, so in the production account a leaked preview token could reach the site and the sync
data. Keep the deployment token in the `branch-web-preview` GitHub environment, restrict the
environment to `main`, and require approval from a reviewer who has checked the selected PR.
The environment holds `CLOUDFLARE_ACCOUNT_ID` and `LEVE_WEB_PREVIEW_PROJECT` as variables and
the token as `LEVE_WEB_PREVIEW_CLOUDFLARE_API_TOKEN`. The repository variables
`LEVE_RELEASE_REPOSITORY` (this repository) and `LEVE_WEB_PREVIEW_ENABLED` (`true`) turn it on.

## Importing Hevy routine links

Settings offers **Import Hevy routine link** when the build has an import Worker
(`EXPO_PUBLIC_HEVY_IMPORT_URL`, see [apps/hevy-import](../hevy-import/README.md)), whether or not
it syncs. Leve Preview uses the development Worker and the App Store build the production Worker at
`https://hevy.leve.timweb.app`, both set in `eas.json` (see [Sync](#sync) for why). For Leve Dev, set
the development Worker's URL in the EAS `development` environment. Browsers don't offer it: the
Worker sends no CORS headers.

## Apple Health

Settings offers **Apple Health** on iPhones, off until turned on. It reads and saves bodyweight, when
Leve opens, after an edit and when sync brings changes while Leve is open, never in the background.
Weights an agent records over MCP are saved as well. `src/health/health-sync.ts` holds the rules,
which [the data standard](../../docs/data-compatibility.md#accounts-local-mode-backups-and-import)
describes, and `apple-health.ts` the calls to HealthKit. Another platform's health store needs its own
`HealthWeights`. Expo Go and browsers don't offer it.

The app's App ID needs the HealthKit capability, and its provisioning profile must be issued after
that was turned on, or the build fails to sign. Check on an iPhone: the simulator has a Health app to
add weights in, but no scale or other apps that write to it.

## Diagnostics

TestFlight and App Store builds send crash reports to Sentry, in its EU region
(`src/diagnostics`, and "Crash and problem reports" in the privacy policy). Each build profile in
`eas.json` that ships sets the project's DSN, `EXPO_PUBLIC_SENTRY_DSN`, which the infra
repository's Sentry stack puts out. While it is empty, or in Leve Dev, which has none, nothing
starts and Settings offers no problem report. Only a DSN for Sentry's EU region is taken.

A report holds the stack trace, the app's version and the phone's model and iOS version, never
workouts, notes, addresses or a user or device ID. `src/diagnostics/scrub.ts`
decides what may go, and tests check each rule through a real Sentry client: it drops the user,
the request, the time zone and language and the native layer's device hashes, keeps only
breadcrumbs of the route pattern shown and the app's lifecycle, cuts every address in a message to
its server and hides the name of any server that isn't one of Leve's own, so sync URLs, self-hosted
servers, pairing codes and bearer tokens stay on the phone. It also takes out email addresses,
`code=` and similar secrets, the ID of the app's folders on the phone and the text of Leve's own
errors, which can quote what was typed; scrubs every string left in an event's contexts; and keeps
of a problem report only what was written, the build and the phone's model and system. There is
no session tracking (native session pings carry the installation ID), replay, tracing, profiling,
screenshot or view hierarchy. Native crashes and app hangs are reported but skip these rules: every
phone reports the same user for them, and Sentry drops their device details and the app's folder ID
on arrival (the infra repository's Sentry stack).
Settings › Report a problem sends what the person writes, with an optional email address and a
picture from their photos, as Sentry user feedback; the SDK keeps it until the phone is online. The
picture is the picker's re-encoded JPEG copy, which carries no EXIF data or location.

Source maps let Sentry show where in Leve's code a crash happened. A native build writes its map,
bundle and dSYMs into a second archive (`scripts/build-app.sh`), and the job that publishes an
update keeps the maps it exported. Once the release is out, the workflow's `sentry` job uploads them
(`scripts/upload-to-sentry.cjs`). It runs in the `sentry` environment, which holds the upload token
and nothing else, for main and with no reviewers, so maps never wait for an approval. It checks
what the other jobs kept before uploading it (`scripts/source-map.cjs`), and the Sentry CLI uploads
the maps as they are, reading no other file. No other job gets the token: not eas, the build job or
a pull request. Xcode and Gradle never upload (`disableAutoUpload` in app.json), and a missing map,
token or upload only warns: the release goes on.

The number pad's touch trace (`src/diagnostics/pad-trace.ts` and `modules/leve-touch-trace`, which
follows each finger on the live workout's pad to the key it pressed) is kept for a later hunt for
lost keys, but no build turns it on: nothing sets its sink or starts the recorder (a test checks
this). Sentry gets crash reports, not usage events.

## Sync

A build syncs when it has both a sign-in (`EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`, set per profile in
`eas.json`) and a sync server (`EXPO_PUBLIC_SYNC_URL`). Leve Dev and Leve Preview sign in with
Clerk's development instance and sync with the development Worker (`leve-sync`, see
[the Worker's README](../sync-cloudflare/README.md)). For Leve Dev, set its URL as
`EXPO_PUBLIC_SYNC_URL` in the EAS `development` environment, and in your shell or `.env` for a local
build. The App Store build signs in with Clerk's production instance and syncs with the production
Worker (`leve-sync-prod`) at `https://sync.leve.timweb.app`. Browsers never sync.

`eas.json` holds every setting of Leve Preview and the App Store build, including both servers. The
job that builds the app has no Expo token, so it can't read an EAS environment, and updates are
bundled with the same settings. Keep them out of the EAS `preview` and `production` environments:
values there would override them in updates but not in builds.

Clerk keeps a session for days only, so it isn't what the phone syncs with for long. Once the person
has signed in and agreed to keep their workouts on the server, the phone trades the session for a
key of its own (`src/sync/phone-key.ts`, see [Phones](../sync-cloudflare/README.md#phones)), keeps
it in the keychain for this phone only, and signs out of Clerk. Until it has a key, because the
server can't be reached, say, it syncs with the Clerk session and asks again every few minutes.
A Clerk session that is left over, such as the one from deleting the account, is ended.
Signing out takes a connection, since the server has to stop accepting the key; pausing sync and
turning it off don't. `useLeveSignIn` says who is signed in, whichever way: don't ask Clerk.
With a key, Settings lists the account's phones and can sign out any other one
(`src/sync/phones-section.tsx`).

Every build can also sync with a server the person runs
([apps/sync-node](../sync-node/README.md)), whatever server the build has. Under Settings, Sync
server, they paste the pairing link its operator gives them, or open it on the phone; the app
names the server and asks before connecting. The phone then signs in with a device token of its
own, kept in the keychain for this phone only, and Sign in with Apple steps aside. The server
that held the phone's data before is remembered, and switching asks whether to bring the phone's
data along, start from the new server's, or switch back.

Sign in with Apple needs the capability on each bundle ID and each bundle ID registered as a native
app on the Clerk instance; Leve Dev (`app.leve.dev`) needs both before it can sign in.

**AI assistants (MCP).** While the phone syncs with Leve and is signed in, Settings shows an AI
assistants group with the server's MCP connector URL and a share sheet to copy it. The app reads
the URL from the server's `/.well-known/oauth-protected-resource/mcp`, so the group appears only
on a server with MCP turned on (see [the Worker's README](../sync-cloudflare/README.md)) and only
for an endpoint on the sync server's own HTTPS origin. Servers people run themselves don't offer
MCP yet, so the group stays hidden while the phone syncs with one, or with nothing.

**Deleting the account.** Settings, Leve account, Delete account (signed in, on a build with its own
server, whichever destination the phone syncs with) explains what goes and asks once. A phone with
its own key then signs in with Apple for this alone, to the same account, as the server takes no key
for it. Then the Apple sheet asks for a fresh authorization code, which the server needs to revoke Sign in with Apple. The server deletes the account's synced data,
the Sign in with Apple grant and the Clerk user. The phone keeps every workout it shows as data
that never synced, then signs out. If no answer arrives, the next sync tells: the phone forgets
the account once the server says it was deleted or its sign-in ends (other than by signing out), and otherwise carries on. Another account signing in
tells nothing, nor does that sign-in ending, so Leve asks what to do with the data (see below). Other phones signed in to the account show
**Account deleted** if they still reach the server, or otherwise ask to sign in again.

With sync off (On this iPhone), Settings offers **Delete my Leve account** instead. It saves sync
as off and paused first, then signs in with Apple only to the account that already uses the Apple
ID (it never makes one), deletes it as above and signs out again, however that ends. No sync
session runs for that sign-in, so nothing on the phone is uploaded. If no answer comes back, the
phone says it can't tell, and trying again shows whether an account still uses the Apple ID. The
phone keeps the request and settles it once Leve sync is back on and signed in.

Syncing runs while the app is open: when it starts, shortly after each change, when it comes back
to the front, and otherwise waiting on the server for changes from other devices. Being offline and
brief server failures show nothing. A day without syncing shows a note while changes wait.

**Sync never stops silently.** This is a binding rule (see [Sync never stops
silently](../../docs/data-compatibility.md#sync-never-stops-silently)): anything that stops sync,
for the whole app or for one record, is brought to the person to resolve. Every question below can't
be put off. Where it can't be answered yet, the way out is pausing sync (or, for data that isn't the
signed-in account's or server's, going back to where it belongs or signing out). If the phone's
data belongs to an account and you pause sync, sign out, or disconnect from the server, every
screen shows a way back, including the live workout. Pause and resume are also in Settings
while signed in or connected to a paired server. If Leve can't save a pause, it warns that syncing
can restart when you reopen the app and offers to save the pause again. If the sync server needs an
update, every screen shows a notice with a Pause action. Questions never cover a workout being
logged on this phone. They wait, with a note on every screen, and come up as soon as it ends.
A workout running on another phone, which shows here as in progress too, doesn't hold them back.

- **Combine:** this phone has data that never synced, and the account already has data. Add it to
  the account, or replace it with the account's data (after an offer to save a copy). Signing out
  (on a paired server, pausing sync) instead keeps it on the phone, unsynced.
- **Another account:** the phone's data belongs to another account on the same server. If all of
  it synced, the app switches without asking. Otherwise it says how many changes would be lost,
  offers a copy, and deletes them only on confirmation, or switches back or signs the new account
  out to keep them (pausing sync where neither is possible).
- **Another account, after a deletion without an answer:** the phone asked to delete the account its
  data belongs to and never heard back, so it may hold the only copy. Add the data to this account,
  delete it and start over (asked twice, after an offer to save a copy), or sign this account out to
  keep it. Nothing is sent or deleted before that.
- **Another server:** the phone's data belongs to another server, synced or not. Bring it to this
  server (the old one keeps its copy), start from this server's data (deleting unsynced changes
  only on confirmation, after an offer to save a copy), or keep it by switching back to where it
  belongs, signing out, or pausing sync. Moving adds the phone's data to the new account and asks
  you to review conflicts. After a deletion of the Leve account without an answer, the phone may hold
  the only copy: Leve says so, and starting from the server's data is asked twice. If the phone holds records this build can't read, update Leve before
  moving them.
- **Sign in again:** the sign-in ran out, or the server refused it. Sign in, or pause sync until
  you can. On a paired server, this is **Connect again**: the server no longer accepts the phone,
  and a new pairing link from its operator connects it again. Settings shows why a new link is
  needed and leaves the pairing controls available. You can also pause sync until you have a link.
- **Account deleted:** the account's synced data was deleted, here or on another phone. The
  phone has already kept its workouts as its own, unsynced data. The question only stays while the
  sign-in still works, which means deleting the sign-in didn't finish. So it leads to Settings to
  delete the account again (Settings stays uncovered), with signing out as the other way.
- **Update Leve:** the server no longer syncs with this version. Update (TestFlight builds open
  TestFlight), or pause sync until you can.
- **Changed in two places:** the same workout, routine, entry or setting changed on this phone and
  in the account before they synced. The app shows what differs on each side, one conflict at a
  time, and asks which to keep. Nothing is chosen in advance. A workout or exercise deleted on one
  side while the other changed what's in it leads to the workout's own review (History or the
  workout), and the popup asks again until that is done. When this phone's version can't be kept
  yet (the server needs an update, or only a newer Leve can show the account's version), the popup
  says why and offers the account's version or pausing sync. A change the server refused can be
  undone, tried again (it comes back if refused again) or kept on the phone by pausing sync. Only a
  conflict the running sync is still answering waits, and only until that answer arrives.

## TestFlight

The TestFlight preview runs `main` ahead of release and syncs with the development Worker. It can
carry storage and protocol versions that haven't shipped yet, which the
[data preservation promise](../../docs/data-compatibility.md#data-preservation-promise) doesn't
cover, so use test data there.

When deployment is enabled, every push to `main` runs the checks and then `scripts/deploy-ios.sh`.

- If the newest build has the same runtime version, the change is published as an over-the-air
  update to the `preview` channel. The installed app downloads it on launch and runs it on the
  next launch.
- If the native layer changed (new native module, app config change) or a file in `media/` did, the
  newest build doesn't match, so the **TestFlight** workflow makes one on GitHub macOS runners, which
  uses no EAS build credits (see [Building and signing](#building-and-signing)), and uploads it with
  `eas submit`. Its **record** job then records the runtime version as a GitHub deployment
  (environment `testflight`, task `ios-build`), where later pushes look for it. Runs wait for each
  other, so a build ships even if `main` moved while it was made.

The runtime version fingerprints the native layer, dependency patches in the workspace's `patches/`
directory and the exercise images and demos in `media/`. Updates leave `media/` out, because Expo
takes at most 1,000 files per update, and show the files built into the app instead. That is why
adding or changing one takes a new build, for TestFlight and the App Store alike. The patterns in
`updates.assetPatternsToBeBundled` (`app.json`) name what updates do carry: everything else. On
Windows Expo matches none of them and publishes an update without any files, so publish from CI,
Linux or macOS.

To force a new build, run the Release workflow manually on `main` with "build" set.

The release number adds a fixed offset to the count of commits on `main`'s first-parent history.
Each merge adds one, and retrying the same commit keeps its number. Compare the **release** at the
bottom of Settings with the release in the EAS update or build message. A match means that release
is running on your phone. The app version can stay at `0.1.0` across multiple releases.

The TestFlight environment needs `EXPO_TOKEN`, `ASC_API_KEY_P8` (the App Store Connect API key
file's contents), `ASC_API_KEY_ID` and `ASC_API_ISSUER_ID`. The Release workflow has to pass each one
to the TestFlight workflow by name: one it doesn't pass is empty there.

If the **build** or **publish** job fails, nothing is recorded, so the next push builds again; running
the workflow manually with "build" set retries at once. If only **record** fails, TestFlight already
has the build: re-run that job before the next build is recorded, since the newest record counts as
the newest build. After that, run the workflow with "build" set instead.

## Building and signing

TestFlight and App Store builds are made in two jobs, so the code a native build runs never meets a
release credential:

- **build** runs `scripts/build-app.sh`: it generates `ios/`, installs the pods and compiles the app
  without signing it. The pods and what they download come from outside the lockfile, so the job gets
  no GitHub environment, no secret and only a token that can read this public repository.
- **publish** holds the credentials. It runs `eas build --local`, which gets the next build number and
  the signing certificate and profiles from EAS, but `scripts/eas-local-build.cjs` takes the place of
  the build and signs the finished app (`scripts/sign-app.cjs`). It then uploads the app. The App
  Store Connect key is taken out of the environment first and written to a file only for the upload.

The signer runs nothing from the app. It refuses one with another bundle ID, version, update channel
or runtime version, with links in it, or with any other program than the extensions in the app config
(the Live Activity's). What each program may do comes from the app config, as far as its provisioning
profile allows it. A hijacked pod could still put its own code into the app, but not take a key.

When you add an entitlement, or an extension, its provisioning profile on EAS must allow it before the
change is merged, or signing fails and nothing ships.

## App Store

Pushing a version tag such as `v1.0.0` starts a release request. The **App Store** workflow on
`main` verifies that the tag points to the final commit of a merged pull request on `main` and
builds the app (see [Building and signing](#building-and-signing)). Once the production sync Worker
is deployed and the maintainer approves the `app-store` environment, it signs that build, uploads it
to App Store Connect and records it as a GitHub deployment (environment `app-store`, task
`ios-build`). If only the **record** job fails, re-run it: without the record, no OTA fix for the
release can ship. If GitHub found no macOS runner for a job in time, re-run the failed jobs yourself:
that happens by itself only for TestFlight. Submitting the build for review stays in App Store
Connect. Release tags must stay protected against moves and deletions (the `Protect release tags`
ruleset).

Keep Apple and Expo production credentials in the `app-store` GitHub environment. Restrict that
environment to the `main` branch, require a separate reviewer, and disable administrator bypass.
After confirming the live version and build in App Store Connect, set `LEVE_APPROVED_STORE_TAG` and
`LEVE_APPROVED_STORE_BUILD_NUMBER` in the GitHub environment. For an OTA fix, dispatch the workflow
from `main` with that tag and the final commit of the merged fix. The release script checks that the
fix has the approved build's native runtime, as recorded. Use a new store build for native changes
and changes that require App Review, and once `main` has new or changed files in `media/` since the
tag, even if the fix itself has none: updates can't carry them.

Apple requires a privacy manifest that gives a reason for each required-reason API the app
uses. When CocoaPods installs, React Native combines the manifests that the native libraries ship
into the app's `PrivacyInfo.xcprivacy`. The patched `expo-widgets` ships its own manifest, because
the app and the Live Activity extension keep widget state in the App Group's `UserDefaults`. When
native code starts using another required-reason API, declare it in the manifest of the library
that uses it.

Keep release-specific values such as `LEVE_STORE_VERSION`, `LEVE_APP_VARIANT` and
`EXPO_PUBLIC_RELEASE_NUMBER` in the release script or build profile so that EAS environment
variables cannot override them during OTA publishing.
