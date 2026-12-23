import { MAX_WAIT_MS, type QuotaLimit } from "@leve/contract";
import type { DeviceStore } from "@leve/storage";
import {
  CONSENT_HEADER,
  DEFAULT_TIMEOUT_MS,
  httpTransport,
  type RequestHeaders,
  retryAfterMs,
  SyncClient,
  type SyncOutcome,
  type Transport,
  TransportError,
  type TransportResponse,
} from "@leve/sync";

import { fetch as expoFetch } from "expo/fetch";
import { hasSampleData } from "../data/seed.ts";
import { forgetAccount } from "../health/health-sync.ts";

/** What the person has to decide or do before syncing can go on. */
export type SyncPrompt =
  /** This phone has sample data or the account already holds data. */
  | { kind: "combine"; sampleData?: true }
  /**
   * This phone's data belongs to another account and some of it hasn't synced, or it belongs to
   * another server (whether or not all of it synced: the person may want to bring it along), or to
   * an account this phone asked to delete without hearing whether that happened (`deletion`: then
   * this phone may hold the only copy). The app counts the changes when it asks, as they can grow
   * meanwhile.
   */
  | { kind: "switch"; reason: "account" | "server" | "deletion" }
  /** The server no longer accepts the sign-in. */
  | { kind: "sign_in" }
  /** The server no longer syncs with this version of the app. */
  | { kind: "update" }
  /**
   * The account was deleted (here or on another phone). The phone keeps its data as data that
   * never synced, and only signing out is left.
   */
  | { kind: "deleted" }
  /**
   * The server holds no consent from the account's owner to keep their workouts there. Nothing
   * syncs until they agree (see health-data-consent).
   */
  | { kind: "consent" };

export interface SyncStatus {
  prompt: SyncPrompt | null;
  /** When the last sync finished, in milliseconds. */
  lastSynced: number | null;
  /** When syncing started failing, if it has failed since the last sync. */
  failingSince: number | null;
  /**
   * The sync server is older than this app accepts: nothing syncs until it is updated. The session
   * keeps checking, and the app says so on every screen.
   */
  serverOutdated?: boolean;
  /**
   * Replacing this phone's data for another account waits for the workout being logged here to
   * end. Nothing syncs meanwhile, so the app says a question is waiting.
   */
  heldForWorkout?: boolean;
  /**
   * The account reached a limit of its sync server: changes stay on this phone, deletions still
   * go up and downloads go on. The session tries again after each edit and each download.
   */
  quotaExceeded?: QuotaLimit | null;
}

export interface SyncSessionOptions {
  store: DeviceStore;
  /** The sync server's URL. The device's sync state is bound to it. */
  server: string;
  /** The signed-in account. */
  account: string;
  /** Names this build to the server. */
  app: string;
  /** A session token for the account, or null without one. `fresh` skips a cached token. */
  token(fresh: boolean): Promise<string | null>;
  /** Sync changed the device store, so screens should read it again. */
  onStoreChanged(): void;
  onStatus(status: SyncStatus): void;
  /**
   * Delete this phone's data and open an empty store, which a new session then syncs. This session
   * stops before it is called.
   */
  startOver(): void;
  lastSynced?: number | null;
  /**
   * Whether this phone asked to delete `account` on this server and doesn't know if that happened.
   * Its data here is then never dropped as a copy the server still has.
   */
  deletionUnsettled?: (account: string) => boolean;
  /**
   * Whether a workout is being logged on this phone, which replacing its data must never take
   * away. Defaults to any workout in progress; the app counts only one logged here, since another
   * phone's workout synced here would otherwise hold the switch back for as long as it runs.
   */
  loggingHere?: () => boolean;
  /** Builds the transport; tests reach an in-process server. */
  connect?: (server: string, headers: RequestHeaders) => Transport;
  now?: () => number;
  log?: (message: string) => void;
  /** How long to wait in each case; tests shorten them. */
  timing?: Partial<SyncTiming>;
}

export interface SyncTiming {
  /** After failures to reach the server in a row: soon at first, then less often. */
  offline: readonly number[];
  /** After an answer this build can't use: a bug, so not every few seconds. */
  error: number;
  /** The server is older than this app; it gets updated eventually. */
  serverUpdate: number;
  /** Edits close together (logging sets) go up in one sync. */
  nudge: number;
  /** How long one wait on the server for changes lasts. */
  wait: number;
  /** How often to look again while a workout in progress holds back replacing this phone's data. */
  busy: number;
  /** How often to try uploads again while the account is full, besides after each edit. */
  quota: number;
  /**
   * While the app is in use with a refused sign-in: when to try it again, after each refusal in a
   * row (the last step repeats). Coming to the front tries it straight away.
   */
  signIn: readonly number[];
}

export const SYNC_TIMING: SyncTiming = {
  offline: [5_000, 15_000, 60_000, 5 * 60_000],
  error: 15 * 60_000,
  serverUpdate: 60 * 60_000,
  nudge: 1_500,
  wait: MAX_WAIT_MS,
  busy: 60_000,
  quota: 15 * 60_000,
  signIn: [60_000, 5 * 60_000],
};

/**
 * Whether the phone holds any data at all. Deletions alone aren't data: those of Apple Health's
 * readings outlive the account they were made in.
 */
export function hasLocalData(store: DeviceStore): boolean {
  return !!store.db.get(
    "SELECT 1 FROM records WHERE local_state IS NOT 'deleted' OR server_state IS NOT NULL LIMIT 1",
  );
}

/** How many records have local changes the server hasn't accepted yet. */
export function unsyncedChanges(store: DeviceStore): number {
  const { pending, conflict, partial, invalid } = store.summary();
  const count = pending + conflict + partial + invalid;
  return count > 0 ? count : store.hasUnsyncedWork() ? 1 : 0;
}

/**
 * Keeps one phone in sync with one account while the app runs: it syncs when it starts, shortly
 * after local edits and when the app comes back to the front, and otherwise waits on the server for
 * changes made elsewhere. Failures that fix themselves (no connection, a server that is briefly
 * down) are retried quietly. Anything the person must decide stops it with a prompt.
 *
 * Before the phone's data joins an account it checks whose it is: data that never synced and an
 * account that already has data ask first (combine); data that belongs to another account is
 * replaced right away when all of it synced, and otherwise only once the person agrees. It also
 * asks when that account may have been deleted.
 */
export class SyncSession {
  readonly #options: SyncSessionOptions;
  readonly #client: SyncClient;
  readonly #now: () => number;
  readonly #timing: SyncTiming;
  readonly #abort = new AbortController();
  #stopped = false;
  #foreground = true;
  /** A sync (rather than a wait for changes) is due. */
  #due = true;
  #wake: (() => void) | null = null;
  #stopWaiting: (() => void) | null = null;
  #interrupted = false;
  #nudge: ReturnType<typeof setTimeout> | null = null;
  #failures = 0;
  #freshToken = false;
  #retriedSignIn = false;
  /** Trying a refused sign-in again in the background, with its question still showing. */
  #checkingSignIn = false;
  /** While the app is in use: when to try a refused sign-in again on its own. */
  #signInCheckAt = 0;
  /** Refusals of the sign-in in a row since it last worked, for the next check's delay. */
  #signInRefusals = 0;
  #join = false;
  #acceptSampleData = false;
  /** A server that asked to slow down hears nothing from this phone before then. */
  #notBefore = 0;
  /** While the account is full: when to try uploading again without an edit. */
  #quotaRetryAt = 0;
  /**
   * The next sync tries everything, new records too, though the account was full: on the timer,
   * after a download, coming to the front, or after uploads that may have made room. Otherwise an
   * edit while the account is full sends only deletions and edits.
   */
  #tryEverything = true;
  /** The last sync tried everything (the account wasn't assumed full). */
  #triedEverything = true;
  #status: SyncStatus;

  constructor(options: SyncSessionOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#timing = { ...SYNC_TIMING, ...options.timing };
    this.#status = { prompt: null, lastSynced: options.lastSynced ?? null, failingSince: null };
    const headers = async (): Promise<Record<string, string>> => {
      // A request of a stopped session (still running when another account signed in) must not
      // go out with the new account's token.
      if (this.#stopped) throw new TransportError("this sync session has ended");
      const fresh = this.#freshToken;
      this.#freshToken = false;
      let token: string | null;
      try {
        token = await options.token(fresh);
      } catch (error) {
        // Most often no connection to the sign-in service: nothing was sent.
        throw new TransportError(`no session token: ${(error as Error)?.message ?? error}`);
      }
      if (this.#stopped) throw new TransportError("this sync session has ended");
      // This build asks for consent when the server holds none (see the "consent" prompt).
      return token
        ? { authorization: `Bearer ${token}`, [CONSENT_HEADER]: "ask" }
        : { [CONSENT_HEADER]: "ask" };
    };
    const connect =
      options.connect ?? ((server, h) => httpTransport(server, h, DEFAULT_TIMEOUT_MS, expoFetch));
    this.#client = new SyncClient({
      store: options.store,
      transport: this.#interruptible(connect(options.server, headers)),
      signal: this.#abort.signal,
      server: options.server,
      account: options.account,
      app: options.app,
    });
  }

  get status(): SyncStatus {
    return this.#status;
  }

  start(): void {
    void this.#run();
  }

  stop(): void {
    this.#stopped = true;
    this.#abort.abort();
    if (this.#nudge) clearTimeout(this.#nudge);
    this.#stopWaiting?.();
    this.#wake?.();
  }

  /** Local data changed: sync soon, unless there is nothing to send. */
  nudge(): void {
    if (this.#stopped) return;
    if (!this.#options.store.hasUnsyncedWork()) {
      // The person deleted what a full account had no room for: nothing waits for room now.
      if (this.#status.quotaExceeded) this.#setStatus({ quotaExceeded: null });
      return;
    }
    if (this.#nudge) clearTimeout(this.#nudge);
    this.#nudge = setTimeout(() => {
      this.#nudge = null;
      this.#due = true;
      // While retrying after a failure, the retry's own timer decides when.
      if (this.#failures === 0) this.#interrupt();
    }, this.#timing.nudge);
  }

  /** The app came to the front (sync now) or went to the back (send what's left, then rest). */
  setForeground(active: boolean): void {
    this.#foreground = active;
    if (active) {
      // A sign-in the server refused may work again (say after a server fix): try once more,
      // keeping the question up unless it works.
      if (this.#status.prompt?.kind === "sign_in") {
        this.#checkSignIn();
        this.#wake?.();
        return;
      }
      this.#failures = 0;
      this.#due = true;
      this.#tryEverything = true;
      this.#interrupt();
    } else {
      this.#stopWaiting?.();
      if (this.#options.store.hasUnsyncedWork()) {
        this.#due = true;
        this.#wake?.();
      }
    }
  }

  /** The answer to "combine": the phone's data joins the account. */
  combine(): void {
    if (this.#status.prompt?.kind !== "combine") return;
    if (this.#status.prompt.sampleData) this.#acceptSampleData = true;
    this.#join = true;
    this.#resume();
  }

  /**
   * The answer to "combine" or "switch": delete this phone's data and take the account's. Ends this
   * session.
   */
  replaceLocalData(): void {
    const prompt = this.#status.prompt?.kind;
    if (this.#stopped || (prompt !== "combine" && prompt !== "switch")) return;
    this.stop();
    this.#options.startOver();
  }

  /**
   * The answer to "switch" when the phone used another server, or an account that may be deleted:
   * bring this phone's data to this server and account instead of deleting it. The old server or
   * account keeps its copy, if it has one.
   */
  moveLocalData(): void {
    const prompt = this.#status.prompt;
    if (this.#stopped || prompt?.kind !== "switch" || prompt.reason === "account") return;
    this.#options.store.moveTo(this.#options.server, this.#options.account);
    this.#options.onStoreChanged();
    this.#resume();
  }

  /** The server recorded the owner's consent: sync now. */
  consentGiven(): void {
    if (this.#status.prompt?.kind !== "consent") return;
    this.#resume();
  }

  /** Try again after a sign-in prompt, for example once the person signed in again. */
  retry(): void {
    if (this.#status.prompt?.kind !== "sign_in") return;
    this.#retriedSignIn = false;
    this.#freshToken = true;
    this.#resume();
  }

  /** Tries a refused sign-in again with a fresh token, keeping the question up unless it works. */
  #checkSignIn(): void {
    this.#checkingSignIn = true;
    this.#retriedSignIn = true;
    this.#freshToken = true;
    this.#due = true;
  }

  #resume(): void {
    this.#failures = 0;
    this.#due = true;
    this.#setStatus({ prompt: null });
    this.#wake?.();
  }

  #ask(prompt: SyncPrompt): void {
    // A new question ends any sign-in check: the loop waits for its answer.
    this.#checkingSignIn = false;
    this.#setStatus({ prompt });
  }

  #setStatus(change: Partial<SyncStatus>): void {
    this.#status = { ...this.#status, ...change };
    if (!this.#stopped) this.#options.onStatus(this.#status);
  }

  /** Stops a wait for changes and wakes the loop, so a sync starts now. */
  #interrupt(): void {
    this.#stopWaiting?.();
    this.#wake?.();
  }

  /**
   * Lets a wait for changes be given up early (to send an edit, or when the app leaves the front).
   * The answer to a wait that was given up is dropped unread, so it can't be half applied; the next
   * download fetches the same changes.
   */
  #interruptible(inner: Transport): Transport {
    return async (path, body) => {
      if (this.#stopped) throw new TransportError("this sync session has ended");
      if (!(body as { waitMs?: number } | null)?.waitMs) {
        const response = await inner(path, body, { signal: this.#abort.signal });
        // A reply that raced with turning sync off still belongs to the stopped session.
        if (this.#stopped) throw new TransportError("this sync session has ended");
        return response;
      }
      // An edit made while connecting for this wait: send it instead of waiting. Nor wait once the
      // app has gone to the back.
      if (this.#due || this.#stopped || !this.#foreground) {
        this.#interrupted = true;
        throw new TransportError("stopped waiting");
      }
      // Closes the request too, so it doesn't hold a connection to the server for nothing.
      const abort = new AbortController();
      const request = inner(path, body, { signal: abort.signal });
      // A wait given up for an edit can still have been answered 429: its pause holds anyway.
      request.then(
        (answer) => {
          if (answer.status === 429) this.#holdFor(retryAfterMs(answer.retryAfter));
        },
        () => {},
      );
      const response = await new Promise<TransportResponse>((resolve, reject) => {
        const stop = () => {
          this.#interrupted = true;
          abort.abort();
          reject(new TransportError("stopped waiting"));
        };
        this.#stopWaiting = stop;
        request.then(resolve, reject).finally(() => {
          if (this.#stopWaiting === stop) this.#stopWaiting = null;
        });
      });
      if (this.#stopped) throw new TransportError("this sync session has ended");
      return response;
    };
  }

  #sleep(ms: number | null): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = ms === null ? null : setTimeout(done, ms);
      const wake = () => done();
      function done() {
        if (timer) clearTimeout(timer);
        resolve();
      }
      this.#wake = wake;
    }).then(() => {
      this.#wake = null;
    });
  }

  async #run(): Promise<void> {
    while (!this.#stopped) {
      // Waits while a question is open, except to check a refused sign-in again.
      const prompt = this.#status.prompt;
      const checking = prompt?.kind === "sign_in" && this.#checkingSignIn;
      if ((prompt && !checking) || (!this.#due && !this.#foreground)) {
        // While the app is in use, a refused sign-in is tried again now and then, not only when
        // the app next comes to the front: during a workout that can be hours away, and a refusal
        // that has passed would hold every edit back meanwhile. Edits don't put the check off.
        if (prompt?.kind === "sign_in" && this.#foreground) {
          const wait = this.#signInCheckAt - this.#now();
          if (wait > 0) await this.#sleep(wait);
          else this.#checkSignIn();
          continue;
        }
        await this.#sleep(null);
        continue;
      }
      // Nothing goes out before the time a server that asked to slow down gave, whatever woke
      // the loop (an edit, the app coming to the front).
      const hold = this.#notBefore - this.#now();
      if (hold > 0) {
        await this.#sleep(hold);
        continue;
      }
      // A full account may have room again (a raised limit, space freed elsewhere): look again
      // now and then, not only after an edit here.
      if (!this.#due && this.#status.quotaExceeded && this.#now() >= this.#quotaRetryAt) {
        this.#due = true;
        this.#tryEverything = true;
      }
      let delay: number | null;
      try {
        if (this.#due) {
          this.#due = false;
          delay = await this.#step();
        } else {
          // Nothing to send: wait on the server for changes made elsewhere.
          this.#interrupted = false;
          const outcome = await this.#client.waitForChanges(this.#timing.wait);
          if (this.#interrupted && outcome.state === "offline") {
            // Given up for an edit; a server that asked to slow down still gets its pause.
            this.#holdFor(outcome.retryAfterMs);
            continue;
          }
          delay = this.#handle(outcome, false, true);
        }
      } catch (error) {
        // Not an answer from the server: the store refused something. Say so and back off.
        this.#options.log?.(`sync failed: ${(error as Error)?.message ?? String(error)}`);
        this.#checkingSignIn = false;
        delay = this.#retryAfter(this.#timing.error);
      }
      if (this.#stopped) return;
      if (delay !== null) {
        await this.#sleep(delay);
        this.#due = true;
      }
    }
  }

  /** One sync, after checking whose data this phone holds. A delay asks to try again after it. */
  async #step(): Promise<number | null> {
    const { store } = this.#options;
    const state = store.syncState();
    if (state.account === null) {
      if (!this.#join && hasLocalData(store)) {
        const probe = await this.#client.probe();
        // Stopped meanwhile (another account signed in): don't tie this phone to this one.
        if (this.#stopped) return null;
        if (probe.state !== "ready") return this.#handle(probe);
        // The server answered: a fresh-token retry that got here has done its job.
        this.#retriedSignIn = false;
        this.#checkingSignIn = false;
        const sampleData = hasSampleData(store);
        if (sampleData || probe.revision > 0) {
          this.#ask(sampleData ? { kind: "combine", sampleData: true } : { kind: "combine" });
          return null;
        }
      }
    } else if (state.account !== this.#options.account || state.server !== this.#options.server) {
      // Never take a workout being logged here away; look again once it ends.
      const logging = this.#options.loggingHere ?? (() => store.activeWorkout() !== null);
      if (logging()) {
        if (!this.#status.heldForWorkout) this.#setStatus({ heldForWorkout: true });
        return this.#timing.busy;
      }
      if (this.#status.heldForWorkout) this.#setStatus({ heldForWorkout: false });
      const otherServer = state.server !== this.#options.server;
      // Another server: ask, even with everything synced, since the person may want to bring the
      // phone's data along rather than start from what the new server holds. Likewise after a
      // deletion without an answer: the account's copy may be gone.
      const unsettled = !otherServer && !!this.#options.deletionUnsettled?.(state.account);
      if (unsyncedChanges(store) > 0 || ((otherServer || unsettled) && hasLocalData(store))) {
        this.#ask({
          kind: "switch",
          reason: otherServer ? "server" : unsettled ? "deletion" : "account",
        });
        return null;
      }
      // Everything here is on the other account's server already: nothing is lost.
      this.stop();
      this.#options.startOver();
      return null;
    }
    if (!this.#acceptSampleData && hasSampleData(store)) {
      this.#ask({ kind: "combine", sampleData: true });
      return null;
    }
    if (this.#stopped) return null;
    const restoring = store.syncState().restoring;
    const assumed = this.#tryEverything ? null : (this.#status.quotaExceeded ?? null);
    this.#client.assumeFull(assumed);
    this.#triedEverything = assumed === null;
    this.#tryEverything = false;
    const outcome = await this.#client.sync();
    if (this.#stopped) return null;
    return this.#handle(outcome, restoring && !store.syncState().restoring);
  }

  /** `waited`: the outcome of a wait for changes, which only downloads. */
  #handle(outcome: SyncOutcome, completedRestore = false, waited = false): number | null {
    if (this.#stopped) return null;
    if (
      completedRestore ||
      ((outcome.state === "synced" || outcome.state === "quota_exceeded") && outcome.pulled > 0)
    ) {
      this.#options.onStoreChanged();
    }
    this.#checkingSignIn = false;
    // The fresh-token retry counts only once the server has answered it.
    if (outcome.state !== "signed_out") this.#retriedSignIn = false;
    if (outcome.state === "synced" || outcome.state === "quota_exceeded") this.#signInRefusals = 0;
    switch (outcome.state) {
      case "synced":
        this.#failures = 0;
        this.#join = false;
        if (waited && this.#status.quotaExceeded) {
          // Only a download: uploads are still refused. A change made elsewhere may have made
          // room, so try them again.
          if (outcome.pulled > 0) {
            this.#due = true;
            this.#tryEverything = true;
          }
          return null;
        }
        this.#setStatus({
          lastSynced: this.#now(),
          failingSince: null,
          serverOutdated: false,
          quotaExceeded: null,
          ...(this.#status.prompt?.kind === "sign_in" ? { prompt: null } : {}),
        });
        return null;
      case "quota_exceeded":
        this.#failures = 0;
        this.#join = false;
        // Nothing is left to upload (the person deleted what the account had no room for, say):
        // the account being full no longer holds anything back.
        if (!this.#options.store.hasUnsyncedWork()) {
          this.#setStatus({
            lastSynced: this.#now(),
            failingSince: null,
            serverOutdated: false,
            quotaExceeded: null,
            ...(this.#status.prompt?.kind === "sign_in" ? { prompt: null } : {}),
          });
          return null;
        }
        // Not a failure to back off from: each edit (a deletion above all) sends what can make
        // room, and waiting for changes goes on meanwhile. Uploads that made room (deletions,
        // smaller edits) may let the rest in: try everything again right away. Only a sync that
        // tried everything moves the next full retry on, so edits can't keep postponing it.
        this.#options.log?.(`sync paused: the account reached its ${outcome.limit} limit`);
        if (this.#triedEverything) this.#quotaRetryAt = this.#now() + this.#timing.quota;
        this.#setStatus({
          quotaExceeded: outcome.limit,
          serverOutdated: false,
          ...(this.#status.failingSince === null ? { failingSince: this.#now() } : {}),
          ...(this.#status.prompt?.kind === "sign_in" ? { prompt: null } : {}),
        });
        if (outcome.freed === 0) return null;
        this.#tryEverything = true;
        return this.#timing.nudge;
      case "offline": {
        // A server that was asked too often says how long to wait: exactly that, and it isn't a
        // failure to back off further from (a large download meets it page after page).
        if (outcome.retryAfterMs !== undefined) {
          this.#holdFor(outcome.retryAfterMs);
          if (this.#status.failingSince === null) this.#setStatus({ failingSince: this.#now() });
          return outcome.retryAfterMs;
        }
        const steps = this.#timing.offline;
        return this.#retryAfter(steps[Math.min(this.#failures, steps.length - 1)] as number);
      }
      case "signed_out": {
        // A token can lapse between being handed out and checked: try once with a new one.
        if (!this.#retriedSignIn) {
          this.#retriedSignIn = true;
          this.#freshToken = true;
          return 0;
        }
        // Then ask, and try again on its own a little later (see #run), less often each time.
        const steps = this.#timing.signIn;
        this.#signInCheckAt =
          this.#now() + (steps[Math.min(this.#signInRefusals, steps.length - 1)] as number);
        this.#signInRefusals += 1;
        this.#ask({ kind: "sign_in" });
        return null;
      }
      case "account_deleted":
        // Nothing of it is left on the server: keep this phone's data as its own, unsynced.
        forgetAccount(this.#options.store);
        this.#options.onStoreChanged();
        // A full account is gone too: nothing waits for room in it any more.
        if (this.#status.quotaExceeded) this.#setStatus({ quotaExceeded: null });
        this.#ask({ kind: "deleted" });
        return null;
      case "consent_required":
        // Everything stays queued; the app asks, and the answer resumes (see consentGiven).
        this.#ask({ kind: "consent" });
        return null;
      case "update_required":
        if (outcome.update === "client") {
          this.#ask({ kind: "update" });
          return null;
        }
        this.#options.log?.("sync paused: the server needs an update");
        if (!this.#status.serverOutdated) this.#setStatus({ serverOutdated: true });
        return this.#retryAfter(this.#timing.serverUpdate);
      case "error":
        this.#options.log?.(`sync failed: ${outcome.error}`);
        return this.#retryAfter(this.#timing.error);
    }
  }

  /** Nothing goes out for `ms` from now (a server's Retry-After), or longer if already held. */
  #holdFor(ms: number | undefined): void {
    if (ms === undefined) return;
    this.#notBefore = Math.max(this.#notBefore, this.#now() + ms);
  }

  #retryAfter(ms: number): number {
    this.#failures += 1;
    if (this.#status.failingSince === null) this.#setStatus({ failingSince: this.#now() });
    return ms;
  }
}
