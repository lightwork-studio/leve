// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { DurableObject } from "cloudflare:workers";
import type { ServerAccountStore } from "@leve/storage/server";
import { CONSENT_HEADER } from "@leve/sync";
import { createMcpEndpoint } from "@leve/sync/mcp";
import {
  errorReply,
  HOSTED_LIMITS,
  type Principal,
  RateWindow,
  type Reply,
  SyncService,
} from "@leve/sync/server";
import {
  ACCOUNT_LIMITS,
  openAccountDatabase,
  readSyncBody,
  startNewLineage,
  syncResponse,
} from "./account-db.ts";
import {
  DeletionError,
  type DeletionStep,
  deleteAccount,
  deletionConfig,
} from "./account-deletion.ts";
import {
  CONSENT_PATH,
  CONSENT_VERSION,
  type ConsentRecord,
  copyConsentToClerk,
  currentConsent,
  readClerkConsent,
  readConsentRequest,
} from "./consent.ts";
import { durableObjectConnection, type SqlMeter } from "./do-sql.ts";
import {
  ACCOUNT_DELETE_PATH,
  CLIENT_HEADER,
  MCP_PATH,
  mcpResource,
  SCOPES_HEADER,
} from "./gate.ts";
import { type KeyCheck, PhoneList, type PhoneRegistry } from "./phones.ts";

const ROUTES = { "/sync/hello": "hello", "/sync/push": "push", "/sync/pull": "pull" } as const;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function configuredClientName(clientId: string, names: string | undefined): string | undefined {
  if (!names) return undefined;
  try {
    const entries: unknown = JSON.parse(names);
    if (!entries || typeof entries !== "object" || !Object.hasOwn(entries, clientId))
      return undefined;
    const value = (entries as Record<string, unknown>)[clientId];
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** How long a Clerk lookup that found no consent stands before the next request looks again. */
const CONSENT_LOOKUP_MS = 60_000;

/**
 * Remembers, outside the account's own database, what that database can't keep itself: that the
 * account is being restored to an earlier point in time (a restore rolls back everything in it, so
 * the note that a new lineage is due can't live there), that the account was deleted (deleting
 * it removes the whole database), its owner's consent to keep their data here (see consent.ts) and
 * the phones signed in to it (see phones.ts), which a restore mustn't undo. One marker object per
 * account.
 */
export class RestoreMarker extends DurableObject<Env> implements PhoneRegistry {
  readonly #phones = new PhoneList(this.ctx.storage);

  async mark(): Promise<void> {
    await this.ctx.storage.put("pending", true);
  }
  async pending(): Promise<boolean> {
    return (await this.ctx.storage.get<boolean>("pending")) === true;
  }
  async clear(): Promise<void> {
    await this.ctx.storage.delete("pending");
  }
  /**
   * For good: the account's id never holds data again. Only the time of the deletion is kept; the
   * consent and the phones go with the account.
   */
  async markDeleted(): Promise<void> {
    const deleted = await this.ctx.storage.get<string>("deleted");
    const keys = ["consent", ...(await this.#phones.storedKeys())];
    // Written with nothing awaited in between, so all of it happens or none: a marker that forgot
    // which phones were signed out but not that the account is gone would let them back in.
    const writes: Promise<unknown>[] = [];
    // A storage call takes at most 128 keys.
    for (let i = 0; i < keys.length; i += 128) {
      writes.push(this.ctx.storage.delete(keys.slice(i, i + 128)));
    }
    if (deleted === undefined) {
      writes.push(this.ctx.storage.put("deleted", new Date().toISOString()));
    }
    await Promise.all(writes);
  }
  /**
   * Keeps the owner's agreement, unless one to the current wording is already on record: that one
   * stays, with when it was first recorded. Answers what is on record. Keeps nothing for a deleted
   * account. Only storage is awaited here, so no other call to this object runs in between.
   */
  async recordConsent(record: ConsentRecord): Promise<ConsentRecord> {
    const [deleted, stored] = await Promise.all([
      this.ctx.storage.get<string>("deleted"),
      this.ctx.storage.get<unknown>("consent"),
    ]);
    if (deleted !== undefined) return record;
    const kept = currentConsent(stored);
    if (kept) return kept;
    await this.ctx.storage.put("consent", record);
    return record;
  }
  async #isDeleted(): Promise<boolean> {
    return (await this.ctx.storage.get<string>("deleted")) !== undefined;
  }
  // The account's phones, for the gate. A deleted account says so, so its phones can too.
  async usePhone(key: KeyCheck) {
    if (await this.#isDeleted()) return "deleted" as const;
    return (await this.#phones.use(key)) ?? ("refused" as const);
  }
  async addPhone(phone: Parameters<PhoneList["add"]>[0]) {
    if (await this.#isDeleted()) return "deleted" as const;
    return (await this.#phones.add(phone)) ?? ("refused" as const);
  }
  async listPhones(own: KeyCheck) {
    const asking = await this.usePhone(own);
    return typeof asking === "string" ? asking : this.#phones.list(own.notBefore);
  }
  async signOutPhone(own: KeyCheck, id: string) {
    const asking = await this.usePhone(own);
    if (typeof asking === "string") return asking;
    await this.#phones.signOut(id);
    return "done" as const;
  }
  signOutAllPhones() {
    return this.#phones.signOutAll();
  }
  sessionEnded(session: string) {
    return this.#phones.sessionEnded(session);
  }
  async status(): Promise<{ pending: boolean; deleted: boolean; consent: ConsentRecord | null }> {
    const [pending, deleted, consent] = await Promise.all([
      this.ctx.storage.get<boolean>("pending"),
      this.ctx.storage.get<string>("deleted"),
      this.ctx.storage.get<unknown>("consent"),
    ]);
    return {
      pending: pending === true,
      deleted: deleted !== undefined,
      consent: deleted === undefined ? currentConsent(consent) : null,
    };
  }
}

const deletedResponse = () =>
  json(410, errorReply("account_deleted", "This account was deleted").body);
/**
 * The answer to sync for an account without consent. Only a client that says it can ask for consent
 * hears `consent_required`. Earlier builds don't know that code and would only retry: they are told
 * to update, which they ask the person, with pausing sync as the way out.
 */
const consentResponse = (request: Request) =>
  request.headers.get(CONSENT_HEADER) === "ask"
    ? json(
        403,
        errorReply("consent_required", "Agree in Leve to keep your workouts on this server first")
          .body,
      )
    : json(
        426,
        errorReply("update_required", "Update Leve to agree to keep your workouts here", {
          update: "client",
        }).body,
      );

/**
 * One account: its SQLite database and the sync service in front of it. Cloudflare routes every
 * request for the account to this single object, so writes never race across machines.
 */
export class AccountObject extends DurableObject<Env> {
  readonly #meter: SqlMeter = { rowsRead: 0, rowsWritten: 0 };
  readonly #db = durableObjectConnection(this.ctx.storage, this.#meter);
  #store: ServerAccountStore | null = openAccountDatabase(this.#db, false);
  readonly #service = new SyncService({
    limits: ACCOUNT_LIMITS,
    existingAccount: async () => {
      if (this.#closed || this.#deleted) throw new Error("the account is closed");
      return this.#store;
    },
    storage: {
      account: async () => {
        // A request that was waiting while the account was deleted must not bring it back.
        if (this.#closed || this.#deleted) throw new Error("the account is closed");
        this.#store ??= openAccountDatabase(this.#db, true);
        return this.#store as ServerAccountStore;
      },
      deleteAccount: (account) => this.#erase(account),
    },
  });
  readonly #mcp = createMcpEndpoint({
    service: this.#service,
    version: "1",
    // Writes need the `leve:write` scope the person granted the client, and their storage consent.
    writesEnabled: true,
    resourceMetadataUrl: mcpResource(this.env)?.metadata,
    // In memory: every request for the account reaches this one object.
    writeLimit: new RateWindow(HOSTED_LIMITS.mcpWritesPerMinute),
    storageConsent: (account) => this.#consented(account),
  });
  #requests = 0;
  /** Checked once per session, before anything else: a restore or a deletion may have happened. */
  #markerChecked: Promise<void> | null = null;
  /**
   * Set once the operator deleted the account or it is restoring; the object answers nothing until
   * it restarts.
   */
  #closed = false;
  /** The person deleted the account: from now on it answers `account_deleted`. */
  #deleted = false;
  /** The owner's agreement to keep the account here, once known (see #consented). */
  #consent: ConsentRecord | null = null;
  /** When Clerk last showed no agreement, in milliseconds. */
  #consentLookedUp = Number.NEGATIVE_INFINITY;

  override async fetch(request: Request): Promise<Response> {
    const before = { ...this.#meter };
    const warm = this.#requests++ > 0;
    let response: Response;
    try {
      response = await this.#handle(request);
    } catch (error) {
      console.error("sync failed", error);
      response = json(503, errorReply("unavailable", "sync is temporarily unavailable").body);
    }
    // Measurements for the spike: what this request cost and whether the object was already awake.
    // (Time inside the object can't be measured here: the clock only moves across I/O.)
    response.headers.set("x-rows-read", String(this.#meter.rowsRead - before.rowsRead));
    response.headers.set("x-rows-written", String(this.#meter.rowsWritten - before.rowsWritten));
    response.headers.set("x-object-warm", warm ? "1" : "0");
    return response;
  }

  #marker(account: string) {
    return this.env.RESTORES.get(this.env.RESTORES.idFromName(account));
  }

  /**
   * Before the account answers anything: after a restore, starts the new lineage; after a deletion,
   * makes sure nothing of the account is left, in case the deletion stopped halfway.
   */
  #checkMarker(account: string): Promise<void> {
    this.#markerChecked ??= (async () => {
      const marker = this.#marker(account);
      const { pending, deleted, consent } = await marker.status();
      this.#consent = consent;
      if (deleted) {
        this.#deleted = true;
        this.#store = null;
        await this.ctx.storage.deleteAll();
        return;
      }
      if (!pending) return;
      if (this.#store) startNewLineage(this.#store);
      await marker.clear();
    })().catch((error) => {
      this.#markerChecked = null;
      throw error;
    });
    return this.#markerChecked;
  }

  /**
   * Deletes the account's data for good. The marker comes first: it lives outside the storage this
   * removes, so a deletion that stops halfway is finished by the next request (see #checkMarker),
   * and the account can never be created again under its id.
   */
  async #erase(account: string): Promise<void> {
    await this.#marker(account).markDeleted();
    this.#deleted = true;
    this.#consent = null;
    this.#store = null;
    await this.ctx.storage.deleteAll();
  }

  /**
   * Whether the account's owner agreed to keep their data here. The marker holds the server's
   * record. Without one, Clerk is asked (for the app, at most once a minute): it may hold a copy the server
   * recorded, or an agreement an earlier app kept in the user's own metadata before the server
   * recorded consent. Such an agreement is recorded now, by the server's clock, keeping the time
   * the phone reported apart. Throws when Clerk can't be reached, which answers `unavailable`.
   */
  async #consented(account: string, lookNow = false): Promise<boolean> {
    if (this.#consent) return true;
    const secretKey = this.env.CLERK_SECRET_KEY?.trim();
    if (!secretKey) return false;
    if (!lookNow && Date.now() - this.#consentLookedUp < CONSENT_LOOKUP_MS) return false;
    const clerk = await readClerkConsent(secretKey, account);
    const reported = clerk?.reported;
    const record: ConsentRecord | null =
      clerk?.recorded ??
      (reported
        ? {
            version: reported.version,
            recordedAt: new Date().toISOString(),
            app: null,
            session: null,
            reportedGivenAt: reported.givenAt,
          }
        : null);
    if (!record) {
      this.#consentLookedUp = Date.now();
      return false;
    }
    this.#consent = await this.#marker(account).recordConsent(record);
    if (!clerk?.recorded) {
      // Phones read the copy; without it they only ask again, which changes nothing here.
      await copyConsentToClerk(secretKey, account, this.#consent).catch((error) =>
        console.error("the consent wasn't copied to Clerk", error),
      );
    }
    return true;
  }

  /**
   * The signed-in person agrees to keep their data here, as the phone asked them. Recorded in the
   * marker by the server's clock, with the wording, the app and the sign-in session it came from,
   * then copied to Clerk for their other phones. Agreeing again keeps the first record.
   */
  async #giveConsent(request: Request, account: string): Promise<Response> {
    const read = await readSyncBody(request);
    if ("refused" in read) return syncResponse(read.refused);
    const asked = readConsentRequest(read.body);
    if ("refused" in asked) return json(400, errorReply("invalid_request", asked.refused).body);
    if (asked.version !== CONSENT_VERSION) {
      // The phone showed wording the server no longer asks for, or doesn't know yet.
      const update = asked.version < CONSENT_VERSION ? "client" : "server";
      return json(
        426,
        errorReply("update_required", `the ${update} needs an update to record this`, { update })
          .body,
      );
    }
    const session = decodeURIComponent(request.headers.get(CLIENT_HEADER) ?? "");
    this.#consent = await this.#marker(account).recordConsent({
      version: asked.version,
      recordedAt: new Date().toISOString(),
      app: asked.app,
      session: session || null,
    });
    const secretKey = this.env.CLERK_SECRET_KEY?.trim();
    if (secretKey) {
      // The record above is what counts: a copy that failed is made again when they next agree.
      await copyConsentToClerk(secretKey, account, this.#consent).catch((error) =>
        console.error("the consent wasn't copied to Clerk", error),
      );
    } else {
      console.error("CLERK_SECRET_KEY isn't set: other phones won't see the consent");
    }
    return json(200, { consent: this.#consent });
  }

  /**
   * The signed-in person deletes their account: once Apple confirms it is the account's Apple ID,
   * its data, then its Sign in with Apple grant and its Clerk user (see account-deletion.ts). Every
   * step can be repeated, so trying again after a failure finishes the deletion. Nothing is
   * deleted while the Worker can't do all of it.
   */
  async #deleteAccount(request: Request, account: string): Promise<Response> {
    // Failures name the step that failed, so the phone knows whether the data is already gone.
    const failed = (status: number, reply: Reply<never>, step: DeletionStep) =>
      json(status, { ...(reply.body as object), step });
    const config = deletionConfig(this.env);
    if (!config) {
      console.error("account deletion is not configured: set CLERK_SECRET_KEY and APPLE_*");
      return failed(
        503,
        errorReply("unavailable", "account deletion is not available"),
        "configuration",
      );
    }
    const read = await readSyncBody(request);
    if ("refused" in read) return syncResponse(read.refused);
    const body = read.body as { appleAuthorizationCode?: unknown; appleClientId?: unknown } | null;
    const code = body?.appleAuthorizationCode;
    const clientId = body?.appleClientId;
    if (code !== undefined && (typeof code !== "string" || code === "" || code.length > 4096)) {
      return json(400, errorReply("invalid_request", "appleAuthorizationCode").body);
    }
    if (
      clientId !== undefined &&
      (typeof clientId !== "string" || !/^[\w.-]{1,255}$/.test(clientId))
    ) {
      return json(400, errorReply("invalid_request", "appleClientId").body);
    }
    try {
      await deleteAccount(
        config,
        account,
        code === undefined ? null : { code, clientId: clientId ?? null },
        // The marker says an earlier attempt already deleted the data (see #checkMarker).
        this.#deleted,
        async () => {
          // Through the write service, which also ends downloads waiting on the account.
          const erased = await this.#service.deleteAccount(account);
          if (erased.status !== 200) throw new Error("the account's data wasn't deleted");
        },
      );
    } catch (error) {
      if (!(error instanceof DeletionError)) throw error;
      console.error(`deleting the account stopped at ${error.step}:`, error.message);
      return error.step === "apple"
        ? failed(400, errorReply("invalid_request", "sign in with Apple again"), "apple")
        : failed(503, errorReply("unavailable", "deleting the account didn't finish"), error.step);
    }
    return json(200, { deleted: true });
  }

  async #handle(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const account = request.headers.get("x-leve-account") ?? "";
    if (this.#closed) {
      return json(503, errorReply("unavailable", "this account is not available").body);
    }
    await this.#checkMarker(account);
    if (path === ACCOUNT_DELETE_PATH) return this.#deleteAccount(request, account);
    if (this.#deleted) return deletedResponse();
    if (path === CONSENT_PATH) return this.#giveConsent(request, account);
    if (path === MCP_PATH) {
      // The gate checked the access token and set these; the object trusts only the gate.
      const id = decodeURIComponent(request.headers.get(CLIENT_HEADER) ?? "");
      const principal: Principal = {
        account,
        client: {
          kind: "agent",
          id,
          name: configuredClientName(id, this.env.MCP_CLIENT_NAMES),
        },
        scopes: (request.headers.get(SCOPES_HEADER) ?? "").split(" ").filter(Boolean),
      };
      return this.#mcp(request, principal);
    }
    const route = ROUTES[path as keyof typeof ROUTES];
    if (route) {
      // Nothing is stored or served for an account whose owner hasn't agreed to it.
      // Earlier builds keep their answer at Clerk themselves and sync right after: look again now,
      // rather than send them to the update question for a minute.
      const earlier = request.headers.get(CONSENT_HEADER) !== "ask";
      if (!(await this.#consented(account, earlier))) return consentResponse(request);
      const read = await readSyncBody(request);
      if ("refused" in read) return syncResponse(read.refused);
      const reply: Reply<unknown> = await this.#service[route](account, read.body);
      return syncResponse(reply);
    }
    // Works without any synced data too: phones sign in before they first sync.
    if (path === "/admin/sign-out") {
      return json(200, { signedOut: await this.#marker(account).signOutAllPhones() });
    }
    // The phones of a deleted account go first: their keys would otherwise sync it back into being.
    if (path === "/admin/delete") await this.#marker(account).signOutAllPhones();
    // Admin requests never create an account.
    const store = this.#store;
    if (!store) return json(404, errorReply("invalid_request", "no such account").body);
    switch (path) {
      case "/admin/stats":
        return json(200, this.#stats(store));
      case "/admin/export":
        return this.#export(store);
      case "/admin/bookmark":
        return json(200, { bookmark: await this.ctx.storage.getCurrentBookmark() });
      case "/admin/restore": {
        // Point-in-time recovery. The marker is set first, so the restored object starts a new
        // lineage before it answers anything; then the object restarts on the bookmark's state.
        const { bookmark } = (await request.json()) as { bookmark: string };
        const marker = this.#marker(account);
        await marker.mark();
        let undo: string;
        try {
          undo = await this.ctx.storage.onNextSessionRestoreBookmark(bookmark);
        } catch (error) {
          // Nothing was scheduled, so the account keeps its lineage.
          await marker.clear().catch(() => {});
          throw error;
        }
        // Restart after answering: aborting inside the request turns the answer into an error page.
        this.#closed = true;
        setTimeout(() => this.ctx.abort("restoring"), 100);
        return json(200, { undo });
      }
      case "/admin/delete":
        // Removes every row and the object's storage. Aborting here would throw away the not yet
        // confirmed delete, so the object just stops answering instead.
        await this.ctx.storage.deleteAll();
        this.#store = null;
        this.#closed = true;
        return json(200, { deleted: true });
      default:
        return json(400, errorReply("invalid_request", "unknown endpoint").body);
    }
  }

  #stats(store: ServerAccountStore) {
    const count = (sql: string) => Number(store.db.get(sql)?.n ?? 0);
    return {
      revision: store.headRevision(),
      lineage: store.lineage(),
      restoredFrom: store.restoredFrom(),
      records: count("SELECT count(*) AS n FROM records"),
      liveRecords: count("SELECT count(*) AS n FROM records WHERE state = 'live'"),
      receipts: count("SELECT count(*) AS n FROM receipts"),
      contentBytes: count("SELECT coalesce(sum(length(content)), 0) AS n FROM records"),
      databaseBytes: this.ctx.storage.sql.databaseSize,
    };
  }

  /** Every live record as one JSON line each, for the account's data export. */
  #export(store: ServerAccountStore): Response {
    const rows = store.db.all(
      "SELECT kind, id, revision, content FROM records WHERE state = 'live' ORDER BY revision",
    );
    const body = rows
      .map((row) =>
        JSON.stringify({
          kind: row.kind,
          id: row.id,
          revision: row.revision,
          content: JSON.parse(String(row.content)),
        }),
      )
      .join("\n");
    return new Response(body, { headers: { "content-type": "application/x-ndjson" } });
  }
}
