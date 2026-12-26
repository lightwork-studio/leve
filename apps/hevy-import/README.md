# Hevy import on Cloudflare

A small Worker that reads routines people share from Hevy (`https://hevy.com/routine/<short id>`)
for the app to import. `GET /routine/<short id>` answers Leve's copy of the routine (see
`packages/hevy`): title, exercises, target sets, supersets and rest, without the sharer's Hevy
account details, notes or media. It stores nothing.

Anyone may ask, signed in or not, whichever sync server they use or none: a shared routine is
already public on hevy.com. What it guards is the Hevy API key and Hevy itself:

- It only ever asks Hevy's one endpoint, for a checked short id, refusing redirects, with a 10 s
  timeout and a 512 KB cap on Hevy's answer.
- Each address may import 10 routines a minute (the `IMPORT_LIMIT` rate limit in
  `wrangler.jsonc`), counted before anything else, so a flood of bad ids is limited too. Without the
  binding it refuses every import.
- It sends no CORS headers, so web pages can't borrow it as a Hevy proxy. The app on iOS calls it
  directly.

## Workers and deploys

Like the sync Worker, there are two:

- **Development** (`leve-hevy-import`), used by Leve Dev and TestFlight preview builds. The Release
  workflow deploys it from every `main` commit whose `check` passed, with the `sync-development`
  environment's Cloudflare credentials.
- **Production** (`leve-hevy-import-prod`), used by App Store builds. The App Store workflow deploys
  it from the release tag's revision with the `sync-production` environment's credentials.

Production answers only at `https://hevy.leve.timweb.app`, a custom domain declared in
`wrangler.jsonc`, next to the production sync Worker's `sync.leve.timweb.app` in the account that
holds the `timweb.app` zone. Its deploy token manages that domain, as the sync deploy already
needs it to. The App Store workflow doesn't hold the store release for this deploy, so after the
first release that carries the domain, check that `https://hevy.leve.timweb.app/routine/x` answers
JSON. The development Worker keeps its `workers.dev` address, since its account doesn't hold the
zone; that URL is set in `eas.json` for Leve Preview and in the EAS `development` environment for Leve
Dev.

The app learns its Worker from `EXPO_PUBLIC_HEVY_IMPORT_URL` (see the
[mobile README](../mobile/README.md#importing-hevy-routine-links)).

## Secrets

The deploys set the Worker's secrets: each passes the GitHub environment's `HEVY_WEB_KEY` (the Hevy
API key) and `HEVY_CANARY_ROUTINE` (the short id of a shared routine you keep, for the check
below) to `wrangler deploy --secrets-file`, so they go up with the version itself
(`scripts/secrets-file.ts`). Put them in the `sync-development` and `sync-production`
environments as **secrets**, not variables: Actions logs are public, and only secrets are masked.
Keep the canary routine's id out of the repository: its Hevy page shows its owner's account.

A secret the environment lacks is left out, and the Worker keeps the value it has: the deploy only
adds and replaces. **Rotating the key:** when it stops working (imports fail with
`hevy import: Hevy refused the key` and the canary fails), update the GitHub secret and re-run the
deploy job, or let the next deploy carry it.

**Turning it off** at once, without a deploy: from `apps/hevy-import`, after `pnpm install` at
the repository root, `pnpm exec wrangler secret delete HEVY_WEB_KEY`
(add `--env=production` for the production Worker). Imports then answer 503 and the app says it
can't read from Hevy right now; sync is never involved. Remove the GitHub secret as well, or the
next deploy puts the key back.

## The scheduled check

Every 6 hours a cron trigger reads `HEVY_CANARY_ROUTINE` the way an import does and logs
`hevy canary ok (<n> exercises)` or `hevy canary failed: …`. Nothing alerts on it yet: look for the
failure in the Worker's logs. Without both secrets it logs that it skipped.
