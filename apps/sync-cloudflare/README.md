# Sync on Cloudflare

The sync service running on Cloudflare Workers, with one SQLite-backed Durable Object per
account.

## Sign-in

- **Sync** (`/sync/*`) needs a phone's own key (see [Phones](#phones)) or a Clerk session token as
  `Authorization: Bearer …`. The Worker checks a session token without a network call against the
  instance's public key, and the account is the signed-in
  Clerk user: a request can't name any other account. Only session tokens of an active session
  count: JWT templates and access tokens signed by the same instance, a session with steps left to
  finish, and a web origin not listed in `CLERK_AUTHORIZED_PARTIES` are refused.
- **Consent** (`POST /account/consent`) needs a key or a Clerk session token like sync, and records the
  signed-in user's own agreement to keep their data here (see [Consent](#consent)).
- **Account deletion** (`POST /account/delete`) needs a Clerk session token, never a key, and
  deletes only the signed-in user's own account (see [Account deletion](#account-deletion)).
- **Admin** (`/admin/*`) needs the operator token (`ADMIN_TOKEN`, at least 32 characters) and names
  the account in the `x-leve-account` header. Without it the admin endpoints are closed.
- **MCP** (`/mcp`) uses stateless Streamable HTTP. It takes a Clerk OAuth access token with the MCP
  endpoint URL as its audience and the `leve:read` scope, or `leve:write`, which also lets the
  client change records once the owner agreed to keep their data on the server (see
  [MCP writes](#mcp-writes)). Tools reach only the Clerk user's own synced workouts, progress,
  routines, notes, measurements and settings.

A missing setting, or a key that can't be read, makes sync answer 503 rather than let anyone in.
A valid key from the wrong instance, an issuer with a trailing `/`, or a token version other than 2
(`v`) refuses every client with 401 instead: if all sign-ins fail, check these first.

Wrangler commands in this README run from `apps/sync-cloudflare`, after `pnpm install` at the
repository root.

**Turning it off:** `pnpm exec wrangler secret delete CLERK_JWT_KEY` stops all sync (503), also with
phones' keys, and `secret delete ADMIN_TOKEN` closes the admin endpoints. `pnpm exec wrangler rollback` returns to
an earlier version; never deploy a build from before Clerk sign-in, which let the client name its
account. Each version keeps the secrets it was deployed with, so rolling back past a
`secret delete` brings the deleted secret back. So does the next CI deploy (see
[Workers](#workers)): to keep sync off, also remove the `CLERK_ISSUER` variable from the Worker's
GitHub environment, which stops deploys from deriving `CLERK_JWT_KEY` again, and to keep the
admin endpoints closed, remove its `ADMIN_TOKEN` secret. A deploy passes on every RS256 key the
instance publishes, and the Worker accepts tokens signed with any of them: when Clerk moves the
instance to a new key, its JWKS lists both for a while. The first deploy after Clerk stops
publishing a key drops it. A JWKS with no RS256 signing key, or more than three, stops the deploy. Add `--env=production` to any of these
commands to act on the production Worker.

### Enable MCP in development

1. In the Clerk development instance, [register the full HTTPS MCP URL][clerk-mcp], including
   `/mcp`. Enable JWT access tokens and Include Audience. Allow public clients to connect using
   Client ID Metadata Documents, or register an OAuth client with its own redirect URI and PKCE.
2. Create the `leve:read` and `leve:write` custom OAuth scopes with Advertise ticked (the deploy
   checks the issuer's discovery document for both) and grant them to the OAuth clients you want
   to test. For clients that omit a scope request, configure `leve:read` as a default for dynamic
   clients. Keep Clerk's consent screen enabled and describe what each scope allows: reading the
   synced data, including workout notes and body measurements, and for `leve:write` also
   creating, changing and deleting it.
3. Set the `sync-development` environment's `MCP_RESOURCE_URL` variable to the same HTTPS URL
   and deploy, or run `pnpm exec wrangler secret put MCP_RESOURCE_URL` on a Worker you deploy by
   hand. Connect a Streamable HTTP MCP client to that URL and sign in with a test account that has
   synced data.

The Worker publishes OAuth discovery at `/.well-known/oauth-protected-resource/mcp`. Issued JWTs
are accepted until expiry. Delete `MCP_RESOURCE_URL` to turn off MCP immediately while phone sync
continues, and remove it from the Worker's GitHub environment so the next deploy doesn't restore
it. Reauthorizing the client may be needed when its audience or scopes change.
For weekly progress, pass the lifter's IANA time zone to `get_progress` to match the phone's local
week boundaries. The tool uses UTC when no time zone is supplied.

### MCP writes

The Worker offers write tools to every MCP client. A client can use them only with the `leve:write`
custom OAuth scope, granted on Clerk's consent screen, and only once the account's owner agreed in
the app to keep their data on the server (until then writes answer `consent_required`). Write
access includes reads. Keep `leve:read` as the default for clients that don't request a scope.

Sync a test account from the app first. An MCP client can then call `get_record` to get its account
history identifier, the record's revision, and any descendant revisions. Supply a unique request
ID for each write and reuse it with the same arguments on retry. An update sends the fields to
change. A stale update returns the current copy for review if it would change any fields. A retry
that matches the current fields is acknowledged without advancing the revision. For agent names,
optionally set `MCP_CLIENT_NAMES` to a JSON object mapping OAuth client IDs to their registered
names. Unlisted clients are attributed by their verified OAuth client ID.

Writes have no switch of their own. A person stops a client by removing its connection (its token
works until it expires); deleting `MCP_RESOURCE_URL` (above) turns off MCP for everyone at once.
`wrangler rollback` to a version from before writes were always offered returns to read-only,
unless that version had `MCP_WRITES_ENABLED` set to `true`. Don't untick Advertise on `leve:write`
to stop writes: a deploy with MCP on then fails, and holds back the App Store publish.

### Verify the domain for ChatGPT

OpenAI's plugin portal asks whoever submits the MCP server to prove they control its domain. Copy
the token the portal shows, then run
`pnpm exec wrangler secret put OPENAI_APPS_CHALLENGE --env=production` and paste it. The Worker
serves it as plain text at `/.well-known/openai-apps-challenge`, and answers 404 there while the
secret is unset.

[clerk-mcp]: https://clerk.com/docs/guides/ai/mcp/build-mcp-server

## Phones

Clerk says once who someone is. The phone can then trade that session for a key of its own, which
signs its syncs in from then on, so sync doesn't depend on how long Clerk keeps a session.

- **Getting a key:** `POST /account/phones/add` with a Clerk session token and
  `{ "name": "…", "model": "…" }` (`model` is optional) answers `{ account, phone, key }`. The key is
  shown only here. Asking again with the same session replaces that phone's key, so a lost answer
  can be retried. An account holds up to 50 phones; the next one signs out the one unused longest.
- **Using it:** `Authorization: Bearer <key>` on `/sync/*` and `/account/consent`. The key names its
  account, so the gate asks that account's marker object about it (see [Limits](#limits) for how that
  is bounded).
- **The list:** `POST /account/phones/list` with a key and `{}` answers
  `{ phones: [{ id, name, model, addedAt, lastUsedAt, current }] }`. `lastUsedAt` is written at most
  once a day.
- **Signing out:** `POST /account/phones/sign-out` with a key and `{ "phone": "<id>" }` removes that
  phone or the one asking. Any phone of the account may remove any other: someone holding a stolen
  phone can sign the others out, but the owner signs in with Clerk again and removes it, and a key can't
  make another key. The key stops working at once (a request already waiting for changes is still
  answered), and so does the Clerk session it was traded for. A request whose body is still arriving
  when its phone is signed out is refused.
- **Ending by itself:** a key unused for 365 days (a day more at most), by the server's clock, stops
  working. Deleting the account removes all phones. Any key naming a deleted account hears
  `account_deleted`, as nothing is kept to tell a real one by.
- **By the operator:** `POST /admin/sign-out` signs out every phone of one account that has a key.
  Banning or removing someone in Clerk doesn't end their keys, so use both. `/admin/delete` signs them
  out too.

A key can't delete the account, make another key or reach MCP. Phones that sync with a Clerk session,
as app builds from before keys do, aren't in the list and end with that session.

The list is in the account's marker object, outside its database, so a point-in-time restore doesn't
sign a removed phone back in. It keeps each phone's name, model, when it was added and last used, the
Clerk session it signed in with and a SHA-256 hash of the key's 256 random bits, never the key. For
removed phones it keeps only the Clerk session id and when, until the account is deleted. A phone
past its year goes the next time it tries to sync or another phone is added.

**Turning it off:** `pnpm exec wrangler secret put PHONE_KEYS` with the value `off` pauses keys: phones
wait (503) and nobody is signed out; `secret delete PHONE_KEYS` resumes them. After a leak,
`secret put PHONE_KEYS_NOT_BEFORE` with a UTC time such as `2027-01-31T12:00:00Z`: keys made before it
are refused, and those phones sign in again. Leave it set. Add `--env=production` for the production
Worker, and don't set either as a plain variable in the dashboard, which the next deploy drops. A value
the Worker can't read pauses keys. Rolling back to a version without keys refuses them all (401), so
phones ask to sign in again, and lets a removed phone sync if its Clerk session is still alive; use
the switches instead.

## Limits

What one account or client can cost is bounded, and every limit tells the phone why.

- **Requests:** Workers rate limiting (`ratelimits` in `wrangler.jsonc`, the same settings on both
  Workers):
  - 120 a minute per signed-in account for its phones' sync, and another 120 for its MCP clients
    (keyed on the Clerk user id, and on `mcp:` with the id), so a busy agent can't hold back sync.
  - 120 a minute per phone for adding, listing and signing out phones (`phones:` with the account and
    the phone or its Clerk session), so a stolen phone that syncs without end can still be removed.
  - 5 a minute per account for deleting it and 5 for recording consent (`DELETE_RATE_LIMIT`, keyed
    on `delete:` or `consent:` with the id): each reaches Clerk (deletion also Apple) with the
    Worker's keys. Sync and MCP traffic never use these up.
  - 30 a minute per client address (`CF-Connecting-IP`) for phones' requests (sync, deletion,
    consent) without a readable token, counted before any signature is checked (`IP_RATE_LIMIT`).
  - 600 a minute per client address for other requests that reach no account: refused tokens (an
    expired one, say), MCP requests without a token (a new client's first request, answered with
    the sign-in challenge), OAuth discovery, unknown endpoints (`PUBLIC_RATE_LIMIT`). Hosted MCP
    clients and phones behind carrier NAT share addresses, so their 401 must stay a 401 for them
    to sign in again.
  - Another 600 a minute per client address for requests with a phone's key, good or not (`key:` with
    the address), and 600 per Clerk session (`session:` with the account and the session). Both are
    counted before the account's marker object is asked, and apart from the account's allowance, so
    neither made-up keys nor a removed phone use that up. Phones behind one address share the first.

  Over any of them, the Worker answers 429 with `Retry-After: 60` and the protocol's `unavailable`
  error, which every app build retries; current builds wait as long as `Retry-After` says.
  Operator requests aren't counted. A limiter that fails lets requests through. Each Worker counts
  in its own namespaces, so development traffic never uses up production's: `leve-sync` uses 1101
  (accounts), 1102 (addresses without a token), 1105 (deletion and consent) and 1107 (other
  addresses, phones' keys and Clerk sessions); `leve-sync-prod` 1103, 1104, 1106 and 1108. Namespace ids must be unique within a
  Cloudflare account, so pick others if something else there already uses these. Limits are
  counted per Cloudflare location and are approximate.
- **Account quotas,** enforced inside the account's object, so concurrent requests can't both
  slip past: 100 MB (10^8 bytes) of record content and 200,000 live records (`ACCOUNT_LIMITS` in
  `src/account-db.ts`). Past one, uploads that would grow the account get `quota_exceeded` (507);
  downloads, deletions and edits that don't grow it still work, so the person can export or make
  room. Deletion markers aren't limited: every deletion, also of an id the account never had,
  keeps its marker, so another phone's import or a restore can't bring the record back. The app
  keeps the refused changes and says the account is full. While it is, an edit on the phone sends
  only deletions and edits of records the account has; everything, new records too, is tried again
  every 15 minutes while the app is open, after a download, and after a deletion or a shrinking
  edit goes through. The note goes once nothing is left to upload.
- **Account deletion** (below) can always delete a full account: deleting it doesn't write
  records.
- **MCP writes:** 30 write tool calls a minute per account (`HOSTED_LIMITS` in `@leve/sync`), each
  refused one answered with a tool error naming the limit.

Clerk sessions aren't limited here: Clerk's own session settings apply. An account's phones with a
key are (see [Phones](#phones)).

**Changing them:** edit the limits above and deploy. To turn a rate limiter off, remove its entry
from both environments' `ratelimits` and deploy: without the binding, the Worker doesn't limit.
`npx wrangler@4.158.0 rollback` returns to a version from before the limits.

## Consent

Workouts and body measurements are health data under Article 9 GDPR, so this server keeps them
only for an account whose owner explicitly agreed. The server, not the phone, is the authority:

- **Recording.** When the person agrees in the app, the phone sends `POST /account/consent` with
  `{ "version": 1, "app": "<build>" }`. The account's marker object records the wording version,
  the time by the server's clock, the build and the Clerk session it came from. Agreeing again
  keeps the first record. The marker lives outside the account's database, so a point-in-time
  restore doesn't undo it, and deleting the account removes it. The Worker also copies the record
  to the Clerk user's `public_metadata.healthDataConsent` through the Backend API, which only the
  server can write and every phone signed in to the account can read, so they don't ask again.
  If that copy fails, the record still counts and the copy is made again when the person next
  agrees.
- **Enforcement.** Without a current record, `/sync/hello`, `/sync/push` and `/sync/pull` create
  nothing. A client that sends `leve-consent: ask` (the app from this version on) gets
  `consent_required` (403) and asks the consent question. Earlier builds don't know that code, so
  they get `update_required` (426, `update: "client"`) instead, which they show as the update
  question with pausing sync as the way out. MCP write tools answer `consent_required` too:
  approving an agent's access consents to handing it the data, not to storing new data here. MCP
  reads need only the approved access, so data an account synced before Leve asked for consent
  stays readable by agents it approved until the account is deleted.
- **Earlier agreements.** Before the server recorded consent, the app kept the answer in the Clerk
  user's own `unsafe_metadata`. For an account without a record, the Worker reads the Clerk user,
  at most once a minute per account object for the app, and on every request from an earlier build
  (which sends no `leve-consent` header and may just have agreed). It takes on a copy in
  `public_metadata` as it is, and an agreement in `unsafe_metadata` as a new record dated by the server, keeping the phone's time
  apart as `reportedGivenAt`. Any client signed in as the user can write `unsafe_metadata`, so such
  a record is weaker evidence than one from the endpoint. Remove this path once no build that
  writes it is in use. While Clerk can't be reached, sync answers `unavailable` (503), not
  `consent_required`; when Clerk refuses the Worker's key, the Worker treats the account as having
  no record and the app asks.
- **Wording.** Only agreements to `CONSENT_VERSION` (`src/consent.ts`, with the app's) count.
  Raising it makes every account agree again, and replaces each record when they do. The endpoint
  answers `update_required` to a phone that shows other wording: `update: "client"` for older
  wording, `update: "server"` for wording this server doesn't know.

It uses `CLERK_SECRET_KEY` (see below) and needs no Clerk dashboard setting. Without the key,
consent is still recorded and enforced in the marker, but earlier agreements aren't taken on and
the copy at Clerk isn't made: each phone asks once more, then remembers the answer.

**Turning it off:** there is no switch; consent is the condition for keeping health data here.
Rolling the Worker back to a version without consent (`pnpm exec wrangler rollback`) stops the
checks, and the records in the markers stay unused until it is rolled forward. While rolled back,
`POST /account/consent` answers 400, so a phone that hasn't recorded consent can't get past the
question (pausing sync is its way out). Phones whose consent is in Clerk's copy or remembered on the
phone keep syncing.

## Account deletion

People delete their account in the app (Settings, Account). The phone first asks the Apple sheet
for a fresh authorization code, then sends it to `POST /account/delete` with its session token and
its bundle id (the identity token's audience). The account's object works through these steps:

1. Reads the Clerk user. If Clerk no longer has it and the marker says an earlier attempt
   already deleted the data, only step 3 runs again. Without the marker, nothing is deleted: the
   secret key is probably for another Clerk instance.
2. Trades the Apple code for a token at Apple, as the app that sent it, and checks that the code
   belongs to the Apple ID the Clerk user signs in with. Clerk can't do this: its native Apple
   sign-in never sees an authorization code. A failure here deletes nothing, and so does a code
   for a user Clerk shows without an Apple account.
3. Records in the account's marker object that the account is deleted, with the time, then
   deletes all of the account's storage (`deleteAll`): every record, deletion marker, receipt and
   the lineage. The marker lives outside the storage it outlasts.
4. Revokes the Apple token from step 2.
5. Deletes the Clerk user through Clerk's Backend API. That ends the user's sessions, and Clerk
   issues no new session or MCP access tokens for it.

Every step can run again. A deletion that stops between recording the marker and `deleteAll` is
finished by the next request for the account, from any phone. A retry from the phone, with a new
Apple code, finishes steps 4 and 5. From step 3 on, every sync, MCP and admin request for the
account is answered `account_deleted` (410), and the account is never created again under the same
Clerk id. Failures name the step in `step`. Before step 3, nothing was deleted: `configuration`
(a secret is missing, or Apple or Clerk refuses the Worker's keys), `apple` (Apple refused the
code, or it is another app's or another Apple ID's: sign in with Apple again) and `unavailable`
(Apple or Clerk couldn't be reached: retry). After it, `sign_in`: the data is deleted, but
revoking or deleting the user didn't finish, so retry.

It needs these on each Worker. CI deploys pass them from the Worker's GitHub environment (see
[Workers](#workers)); on a Worker you deploy by hand, set them yourself. Until all of them are set,
deletion answers 503 and deletes nothing:

```sh
pnpm exec wrangler secret put CLERK_SECRET_KEY   # Clerk API keys → Secret keys (sk_…), same instance as CLERK_ISSUER
pnpm exec wrangler secret put APPLE_TEAM_ID      # Apple developer team id
pnpm exec wrangler secret put APPLE_KEY_ID       # id of a key with Sign in with Apple enabled
pnpm exec wrangler secret put APPLE_PRIVATE_KEY  # that key's .p8 file, as is
pnpm exec wrangler secret put APPLE_CLIENT_ID    # bundle ids, comma-separated: app.leve.dev,app.leve.preview here; app.leve.production with --env=production
```

`CLERK_SECRET_KEY` can manage every user of its Clerk instance. Keep it out of every other Worker
and app. The
marker object keeps only the time of each deletion, under an id derived from the Clerk user id.
Durable Objects offer point-in-time recovery for the past 30 days, and Cloudflare doesn't say
whether that covers storage removed with `deleteAll`. So count deleted data as recoverable by the
operator for up to 30 days; Leve never restores a deleted account. Workers logs keep the
failing step for their retention period, but no account data.

**Turning it off:** delete `CLERK_SECRET_KEY` (`secret delete`), and remove it from the Worker's
GitHub environment so the next deploy doesn't bring it back. Deletion then answers 503 and
deletes nothing. Sync goes on for accounts whose consent is on record (see [Consent](#consent)).

## Workers

| Worker           | Clerk instance | Used by                          | Deployed by CI                                          |
| ---------------- | -------------- | -------------------------------- | ------------------------------------------------------- |
| `leve-sync`      | development    | Leve Dev and TestFlight previews | each `main` commit whose `check` passed (Release)       |
| `leve-sync-prod` | production     | App Store builds                 | each new release tag's store build (App Store workflow) |

Production answers only at `https://sync.leve.timweb.app`, a custom domain declared in
`wrangler.jsonc`. Its Worker lives in the Cloudflare account that holds the `timweb.app` zone, and
its deploy token must also be able to manage Workers custom domains on that zone, as one from the
"Edit Cloudflare Workers" template can. Its `MCP_RESOURCE_URL` is
`https://sync.leve.timweb.app/mcp`, registered on Clerk's production instance like the development
one above.

Both run the same code from `wrangler.jsonc`, each with its own secrets and accounts. The
development Worker is the place to try a server change with the preview app before a release tag
carries it to production.

A CI deploy brings the Worker's settings and secrets with each version, so nobody sets them by
hand: `scripts/secrets-file.ts` writes them from the job's GitHub environment for
`wrangler deploy --secrets-file`. It takes the variables `CLERK_ISSUER`, `MCP_RESOURCE_URL`,
`APPLE_TEAM_ID` and `APPLE_CLIENT_ID` and the secrets `CLERK_SECRET_KEY`, `ADMIN_TOKEN`,
`APPLE_KEY_ID` and `APPLE_PRIVATE_KEY`, and reads `CLERK_JWT_KEY` from the issuer's JWKS. If that
read fails, the deploy stops rather than sign everyone out. When the deploy turns MCP on
(`MCP_RESOURCE_URL`), it also stops unless the issuer's OAuth discovery document advertises
`leve:read` and `leve:write`: Clerk has no API to create the scopes, and without them MCP clients
could sign in but never get the access the Worker offers. A production deploy that stops this way
also holds back the App Store publish. A value the environment doesn't hold
is left as the Worker has it. With `CLERK_SECRET_KEY` set, Clerk's Backend API must return the same
keys, so trusting it doesn't rest on the issuer domain's DNS and TLS alone; without it, it does.
Each deploy job skips with a warning while its GitHub environment (`sync-development`,
`sync-production`) has neither the `CLOUDFLARE_API_TOKEN` secret nor the `CLOUDFLARE_ACCOUNT_ID`
variable, and fails if it has only one of them. The production deploy in `lightwork-studio/leve`
fails in both cases.

The App Store publish waits for the production deploy, so a release never reaches users before its
server. In `lightwork-studio/leve` the deploy fails when `sync-production` has no credentials. In a
fork it skips with a warning, and the app isn't published either. Only a store build deploys it,
and only when every other `vX.Y.Z` release on `main` is already part of the tagged commit. Otherwise
the run fails and the app isn't published, so CI never moves production back to an older release.
OTA fixes don't change the server; a server fix ships with a new release tag.

A rollback of the development Worker lasts until the next `main` commit deploys over it. A
rollback of the production Worker lasts until a newer release deploys, or until the newest
release's App Store run is re-run; re-running it also builds the app again, and uploads it
unless the `app-store` approval is rejected. To keep either one off, delete its `CLERK_JWT_KEY`
and remove `CLERK_ISSUER` from its GitHub environment, so the next deploy can't derive the key again.

### Setting up CI deploys

1. **Use a separate Cloudflare account for production.** A Workers API token can change every
   Worker in its account, so a development token in the same account could also deploy over,
   roll back or delete `leve-sync-prod`. With two accounts, each environment's token reaches only
   its own Worker.
2. **Protect both GitHub environments before adding secrets.** A workflow run creates a missing
   environment without any protection, so check them even if they already exist. Restrict both to
   the `main` branch. Give `sync-production` the same protection as `app-store`: a separate
   required reviewer and no administrator bypass. Keep every one of the Worker's values, and the
   Cloudflare secrets, out of repository-level secrets and variables: every environment would
   inherit them, and an environment that lacks one would quietly take the other instance's.
   `CLOUDFLARE_ACCOUNT_ID` is an environment variable, not a secret; `CLOUDFLARE_API_TOKEN` is a
   secret.
3. **Put the Worker's values in its environment before its credentials.** The deploy passes them
   (see above); a Worker without them answers 503.

## Layout

- `src/gate.ts` decides which account a request may reach and hands it to that account's object;
  `src/session-token.ts` checks Clerk session tokens.
- `src/account-object.ts` holds one account: it runs the sync service, deletes the account when
  its owner asks, and has admin endpoints for stats, export, point-in-time restore and deletion.
  A small marker object per account remembers a restore in progress, so the restored account
  starts a new lineage before it answers anything, that the account was deleted, and its phones.
- `src/phones.ts` holds the phones signed in to an account and their keys.
- `src/account-deletion.ts` revokes the Sign in with Apple grant and deletes the Clerk user.
- `src/account-db.ts` creates the account database and turns service replies into responses.
- `src/do-sql.ts` adapts the object's SQLite database to the storage packages. Objects refuse
  `BEGIN`, so transactions use `transactionSync`.
- `load/` drives the real phone storage and sync client against a deployed Worker and logs what
  each request cost.

## Deploy by hand

CI normally deploys. To deploy or set up a Worker yourself, from `apps/sync-cloudflare`:

```sh
export CLOUDFLARE_ACCOUNT_ID=… CLOUDFLARE_API_TOKEN=…   # token from the "Edit Cloudflare Workers" template
pnpm run deploy:dev                                # or deploy:prod
pnpm exec wrangler secret put CLERK_ISSUER   # Frontend API URL, e.g. https://x.clerk.accounts.dev (no trailing /)
pnpm exec wrangler secret put CLERK_JWT_KEY  # API keys → JWT public key → PEM; one after another if the JWKS lists several
pnpm exec wrangler secret put ADMIN_TOKEN    # any long random value, for the operator
```

For production, use the production Cloudflare account's credentials, add `--env=production` to
each `secret put`, and use the production Clerk instance's issuer and key. Deploy only a `main`
commit whose `check` passed, and never one older than what production already runs. CI only knows
release tags: after deploying an untagged commit to production by hand, tag a release at or after
it before the next one, or CI could deploy older code over it.

## Load tests

```sh
cd apps/sync-cloudflare
# Accounts are test users of a Clerk development instance, created on first use.
export SPIKE_URL=https://leve-sync.<subdomain>.workers.dev
export CLERK_SECRET_KEY_FILE=path/to/sk_test ADMIN_TOKEN_FILE=path/to/admin-token
node load/run.ts upload heavy1 52   # a phone with 52 weeks of history uploads it
node load/run.ts download heavy1    # a new phone downloads everything
node load/run.ts log heavy1         # phone A logs one workout; phone B syncs
node load/run.ts fanout fan 40      # 40 new accounts sync at once
node load/run.ts stats heavy1       # also: export, bookmark, restore <bookmark>, delete
```

Each test user agrees to keep data here through `POST /account/consent` before its first sync, as
the app does. Phones and the request log (`samples.ndjson`) are kept in `~/.cache/leve-cf-spike`. The Worker
answers an account's 121st request in a minute with 429 (see [Limits](#limits)), so a large run on
one account (a big `upload`, or many phones of one account) hits that limit and its client reports
the server as unavailable; spread heavy runs over several accounts, as `fanout` does. On the free
plan the whole Cloudflare account may write 100,000 rows a day, about a year of history; past
that, requests fail until midnight UTC instead of costing money.
