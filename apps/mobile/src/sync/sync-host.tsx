import { useAuth, useUser } from "@clerk/expo";
import {
  AppleAuthenticationButton,
  AppleAuthenticationButtonStyle,
  AppleAuthenticationButtonType,
} from "expo-apple-authentication";
import { router, useGlobalSearchParams, usePathname } from "expo-router";
import { channel } from "expo-updates";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking, Text, View } from "react-native";
import { setAccountDeletionState, useAccountDeletionState } from "../account/account-deletion.ts";
import { signInProblem, useEndSession } from "../account/apple-sign-in.ts";
import {
  ConsentNeedsUpdate,
  ConsentSlowDown,
  hasHealthDataConsent,
  PRIVACY_POLICY_URL,
  recordHealthDataConsent,
} from "../account/health-data-consent.ts";
import { buildInfo } from "../build-info.ts";
import { useAppData } from "../data/app-data.tsx";
import { conflicts, type ReviewTarget } from "../data/conflicts.ts";
import { subscribeDevicePreferences } from "../data/device-preference-store.ts";
import { startNotingWorkoutHere, workoutHere } from "../data/workout-here.ts";
import { bodyweightEdited } from "../health/health-state.ts";
import { forgetAccount } from "../health/health-sync.ts";
import { radius, space, type } from "../theme.ts";
import { isAboveModal } from "../ui/above-modal.ts";
import { Button } from "../ui/buttons.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { themedStyles, useAppearance, useStyles } from "../ui/themed.ts";
import { ConflictPrompt } from "./conflict-prompt.tsx";
import { type OwnServer, serverLabel } from "./own-server.ts";
import {
  canRestorePairedServer,
  chooseBuiltInServer,
  leveSignInRequired,
  restorePairedServer,
  switchBack,
} from "./own-server-store.ts";
import { clerkSessionSpent } from "./phone-key.ts";
import {
  builtInServerConfigured,
  ownServerAvailable,
  syncEnabled,
  syncServerUrl,
} from "./sync-config.ts";
import { useLeveAccountBusy, withLeveAccount } from "./sync-destination.ts";
import { publishSyncNote, type SyncNote } from "./sync-note.tsx";
import {
  accountBeingDeleted,
  consentRecordedFor,
  otherSignedInSince,
  readLastSynced,
  setAccountBeingDeleted,
  setConsentRecorded,
  setOtherSignedInSince,
  setSignedOutOnPurpose,
  setSigningInAgain,
  setSyncPaused,
  signedOutOnPurpose,
  signingInAgain,
  syncPaused,
  syncPauseIsTemporary,
  writeLastSynced,
} from "./sync-preferences.ts";
import { SyncSession, type SyncStatus, unsyncedChanges } from "./sync-session.ts";
import { useLeveSignIn, usePhoneKey, useSignInToLeve } from "./use-leve-sign-in.ts";
import { useServerChoice } from "./use-server-choice.ts";

/** The path expo-router reports while `target` is open. */
function reviewPath(target: ReviewTarget): string {
  return target.pathname === "/workout/[id]" ? `/workout/${target.params.id}` : "/history";
}

/** How long sync may fail before the app says that changes aren't syncing. */
export const STALE_AFTER_MS = 24 * 60 * 60_000;
/** How often the time of the last sync is saved, so the note survives a restart. */
const SAVE_SYNCED_MS = 5 * 60_000;
/** How long after a failed try this phone asks for its own key again, while the app is open. */
export const PHONE_KEY_RETRY_MS = 5 * 60_000;

const IDLE: SyncStatus = { prompt: null, lastSynced: null, failingSince: null };
/** How this build names itself to the sync server. */
const SYNC_APP = `leve ${buildInfo.commit}`;

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** How many workouts the phone holds, for the questions below. */
function workoutCount(store: ReturnType<typeof useAppData>["store"]): number {
  return Number(store.db.get("SELECT count(*) AS n FROM records WHERE kind = 'workout'")?.n ?? 0);
}

/** Paths of the workout's own screens, where nothing may cover the logging. */
const LOGGING_PATHS = new Set(["/workout/active", "/workout/finish"]);

/** Where a paired server is connected again. */
const SETTINGS = "/settings";

/**
 * Syncs this phone with the signed-in account while the app runs. It never stops silently:
 * anything that stops sync, for the whole app or for one record, is put to the person, and can't
 * be put off. On the build's own server it first asks for consent to keep workouts there. It asks
 * whether to combine this phone's data with an account that has data, whether
 * to delete unsynced changes when another account signs in, to sign in again, to update the app,
 * and about each conflict. Where an answer can't be given yet, the way out is pausing sync (or,
 * for another account's data, signing out), and while sync isn't running every screen says so.
 * Being offline or a server that is briefly down shows nothing; only a day without syncing does,
 * as a note. Nothing covers a workout being logged on this phone: its questions wait, said in a
 * note, until it ends.
 */
export function SyncHost() {
  return (
    <>
      <ChosenSync />
      {builtInServerConfigured() && syncEnabled() ? <LeftoverClerkSession /> : null}
    </>
  );
}

/**
 * Ends a Clerk session this phone has no more use for: the one it traded for its own key or signed
 * out of, and any other while it has a key, such as one from deleting the account that didn't end.
 * Tried once for each session, and again when the app next starts.
 */
function LeftoverClerkSession() {
  const { isSignedIn, sessionId } = useAuth();
  const endSession = useEndSession();
  // Deleting the account signs in only for that, and ends that session itself.
  const busy = useLeveAccountBusy();
  const tried = useRef<string | null>(null);
  const key = usePhoneKey();
  useEffect(() => {
    if (busy || !isSignedIn || !sessionId || tried.current === sessionId) return;
    if (!key && !clerkSessionSpent(sessionId)) return;
    tried.current = sessionId;
    void endSession().catch(() => {});
  });
  return null;
}

function ChosenSync() {
  const pairing = ownServerAvailable();
  const builtIn = builtInServerConfigured();
  const choice = useServerChoice(pairing || (builtIn && syncEnabled()));
  const signInRequired = leveSignInRequired();
  // If the keychain is locked, wait before choosing which account to sync.
  if (choice === undefined) return null;
  if (choice === "local" || (choice === null && signInRequired))
    return builtIn && syncEnabled() ? <ClerkDisconnected /> : <Disconnected local />;
  const own = pairing && typeof choice === "object" ? choice : null;
  // A new pairing is a new session, even with the same account id.
  if (own && syncEnabled()) {
    const key = `${own.server} ${own.device}`;
    return builtIn ? (
      <PairedSyncWithClerk key={key} own={own} />
    ) : (
      <Sync key={key} connection={ownConnection(own)} />
    );
  }
  if (builtIn && syncEnabled()) return <ClerkSync />;
  // No server to sync with: a paired one was left in a build without one of its own. Data that
  // belongs to an account says so, never silently.
  return pairing ? <Disconnected /> : null;
}

/**
 * This phone's data belongs to a server it isn't syncing with now (left in Settings, or the
 * build's own server chosen without signing in): a note on every screen, with the way back.
 */
function useElsewhereNote(
  bound: { server: string | null; account: string | null } | null,
): SyncNote | null {
  const [failedServer, setFailedServer] = useState<string | null>(null);
  if (!bound || bound.server === null || bound.account === null) return null;
  const server = bound.server;
  const label = serverLabel(server);
  const restore = switchBackToData(bound, null);
  const problem =
    restore && failedServer === server ? " Switching back didn't work. Try again." : "";
  return {
    label: "Not syncing",
    tone: "problem",
    tag: "Not syncing",
    short: `data on ${label}`,
    message: `This phone's data belongs to ${label}. Changes stay on this phone until it syncs there again.${problem}`,
    action: restore
      ? {
          label: "Switch back",
          hint: `Returns to ${label}`,
          onPress: () => {
            try {
              restore();
              setFailedServer(null);
            } catch {
              setFailedServer(server);
            }
          },
        }
      : {
          label: "Settings",
          hint: "Opens Settings to connect a server",
          onPress: () => router.push(SETTINGS),
          opensSettings: true,
        },
  };
}

/** A saved local choice also signs out of Leve on launch, even before Settings opens. */
function ClerkDisconnected() {
  const { isLoaded, isSignedIn, userId, signOut } = useLeveSignIn();
  const busy = useLeveAccountBusy();
  // Clerk can publish its new session after signOut resolves. Only try once for each session
  // unless the person retries explicitly.
  const attempted = useRef<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const signOutHere = useCallback(
    (account: string) =>
      withLeveAccount(async () => {
        attempted.current = account;
        setFailed(null);
        const previouslySignedOut = signedOutOnPurpose();
        setSignedOutOnPurpose(true);
        try {
          await signOut();
        } catch {
          setSignedOutOnPurpose(previouslySignedOut);
          setFailed(account);
        }
      }),
    [signOut],
  );
  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn || !userId) {
      attempted.current = null;
      setFailed(null);
      return;
    }
    // A sign-in can activate a session before Settings finishes saving the Leve destination.
    if (!busy && attempted.current !== userId) void signOutHere(userId);
  }, [busy, isLoaded, isSignedIn, userId, signOutHere]);
  return (
    <Disconnected
      local
      // Clerk may no longer say who is signed in once a sign-out failed.
      {...(failed !== null && (failed === userId || !isLoaded)
        ? { retrySignOut: () => void signOutHere(failed) }
        : {})}
    />
  );
}

function Disconnected({
  local = false,
  retrySignOut,
}: {
  local?: boolean;
  retrySignOut?: () => void;
}) {
  const { store } = useAppData();
  const boundNote = useElsewhereNote(store.syncState());
  const note: SyncNote | null = retrySignOut
    ? {
        label: boundNote?.label ?? "Sync off",
        tone: "problem",
        tag: "Sign-out failed",
        short: "sign-out failed",
        reason: "local-sign-out-failed",
        message:
          "Leve couldn't sign out. Sync is off and your workouts stay on this phone. Check the connection and try again.",
        action: {
          label: "Retry Leve sign-out",
          hint: "Tries signing out of Leve again",
          onPress: retrySignOut,
        },
      }
    : (boundNote ??
      (local
        ? {
            label: "Sync off",
            tone: "quiet",
            tag: "Sync off",
            message: "New workouts and changes stay on this phone.",
            action: {
              label: "Settings",
              hint: "Opens Settings to choose where to sync",
              onPress: () => router.push(SETTINGS),
              opensSettings: true,
            },
          }
        : null));
  useEffect(() => publishSyncNote(note));
  useEffect(() => () => publishSyncNote(null), []);
  return null;
}

/** Who the phone syncs as, and with which server. */
interface Connection {
  /** The build's own server with a Clerk sign-in, or a server the person paired. */
  kind: "built_in" | "own";
  server: string;
  accountName?: string | undefined;
  isLoaded: boolean;
  isSignedIn: boolean;
  userId: string | null;
  getToken(fresh: boolean): Promise<string | null>;
  /** `accountGone`: the server said the account is deleted, so there is nothing to ask it. */
  signOut(options?: { accountGone?: boolean }): Promise<void>;
  /** The build's own server: gets this phone a key of its own (see use-leve-sign-in.ts). */
  trade?: (() => Promise<void>) | null;
  /**
   * The build's own server: whether the signed-in person agreed to keep their workouts on it
   * (undefined while Clerk hasn't loaded the account), and a way to agree. Nothing syncs before.
   * A paired server is the person's own choice of server, run by whoever they trust with it.
   */
  consent?: { given: boolean | undefined; give(): Promise<void> };
}

/**
 * Whether switching back to the choice before reaches the server and account this phone's data
 * belongs to. Anything else would only move the question to another server.
 */
function switchBackToData(
  bound: { server: string | null; account: string | null },
  builtInAccount: string | null,
): (() => void) | null {
  if (!ownServerAvailable()) return null;
  if (canRestorePairedServer(bound)) return () => restorePairedServer(bound);
  if (builtInAccount !== null && bound.server === syncServerUrl && bound.account === builtInAccount)
    return chooseBuiltInServer;
  return null;
}

/** A paired server: always signed in, with the device token it gave this phone. */
function ownConnection(own: OwnServer): Connection {
  return {
    kind: "own",
    server: own.server,
    accountName: own.accountName ?? own.account,
    isLoaded: true,
    isSignedIn: true,
    userId: own.account,
    getToken: async () => own.token,
    signOut: async () => switchBack(),
  };
}

function PairedSyncWithClerk({ own }: { own: OwnServer }) {
  const { isSignedIn, userId } = useLeveSignIn();
  const signInRequired = leveSignInRequired();
  return (
    <Sync
      connection={ownConnection(own)}
      builtInAccount={isSignedIn && !signInRequired ? (userId ?? null) : null}
    />
  );
}

function ClerkSync() {
  const { isLoaded, isSignedIn, userId, email, byKey, getToken, signOut, trade } = useLeveSignIn();
  const { user } = useUser();
  return (
    <Sync
      connection={{
        kind: "built_in",
        server: syncServerUrl,
        accountName: email ?? userId ?? undefined,
        isLoaded,
        isSignedIn,
        userId,
        getToken,
        signOut,
        trade,
        consent: {
          // A phone gets its key only once the person agreed. The server still has the final say.
          given: byKey
            ? true
            : user
              ? hasHealthDataConsent(user) || consentRecordedFor(userId)
              : undefined,
          give: async () => {
            const token = await getToken(false);
            if (!token || !userId) throw new Error("no session token");
            // The server records it, by its own clock, and keeps a copy with the account.
            await recordHealthDataConsent({ server: syncServerUrl, token, app: SYNC_APP });
            setConsentRecorded(userId);
            // Fetches that copy, so Settings knows too. The answer counts here already.
            await user?.reload().catch(() => {});
          },
        },
      }}
    />
  );
}

function Sync({
  connection,
  builtInAccount = null,
}: {
  connection: Connection;
  builtInAccount?: string | null;
}) {
  const { isLoaded, isSignedIn, userId, getToken, signOut, server } = connection;
  const own = connection.kind === "own";
  /** The account whose consent was given on this phone just now, before Clerk reports it back. */
  const [consentedHere, setConsentedHere] = useState<string | null>(null);
  const consent = connection.consent;
  const consented =
    consent === undefined ||
    consent.given === true ||
    (userId !== null && consentedHere === userId);
  /** Signed in to the build's own server without having agreed to keep workouts there. */
  const needsConsent = isSignedIn && userId !== null && !consented && consent?.given === false;
  const [settingsConsentFor, setSettingsConsentFor] = useState<string | null>(null);
  const [consentAttempt, setConsentAttempt] = useState(0);
  const { store, version, change, reset, exportData } = useAppData();
  const [status, setStatus] = useState<SyncStatus>(IDLE);
  /**
   * The server holds no consent for the account, whatever Clerk's copy says (say the record is
   * older than the wording, or one an earlier build kept that the server couldn't take on): it asks, and nothing syncs until the person agrees.
   */
  const askConsent = needsConsent || status.prompt?.kind === "consent";
  /** A conflict being reviewed on its own screen, and whether that screen has opened yet. */
  const [reviewing, setReviewing] = useState<{
    key: string;
    path: string;
    arrived: boolean;
  } | null>(null);
  /** Settings, opened from "Connect again": on its way, or there. Leaving it asks again. */
  const [reconnecting, setReconnecting] = useState<"going" | "there" | null>(null);
  /** The sign-in running from its question, if any (see `renewSignIn`). */
  const renewing = useRef<Promise<void> | null>(null);
  const [renewalRuns, setRenewalRuns] = useState(false);
  /** Whether each question that asked for it is still open. */
  const renewalAskers = useRef<(() => boolean)[]>([]);
  useEffect(() => {
    // A paired server always counts as signed in, which says nothing about Leve's sign-in.
    if (!own && isSignedIn && !renewalRuns) setSigningInAgain(false);
  }, [own, isSignedIn, renewalRuns]);
  /** Clerk has said whether anyone is signed in. It forgets again while it signs someone out. */
  const clerkLoaded = useRef(false);
  if (isLoaded) clerkLoaded.current = true;
  const pathname = usePathname();
  useEffect(() => {
    if (pathname !== SETTINGS) setSettingsConsentFor(null);
    setReviewing((current) => {
      if (!current) return current;
      if (pathname === current.path)
        return current.arrived ? current : { ...current, arrived: true };
      // Left the review screen: the popup asks again if it's still unsettled.
      return current.arrived ? null : current;
    });
    // Likewise for Settings, opened to connect a paired server again.
    // (Anywhere else it lands, Settings included and then left, the question comes back.)
    setReconnecting((current) => (current !== null && pathname === SETTINGS ? "there" : null));
  }, [pathname]);
  /** When the last sync was saved: every wait for changes ends in one, every 25 s or so. */
  const lastWritten = useRef(0);
  const session = useRef<SyncSession | null>(null);
  // Re-render when a note of this phone's changes: sync paused, signed out on purpose.
  const [, setPreferences] = useState(0);
  useEffect(() => subscribeDevicePreferences(() => setPreferences((n) => n + 1)), []);
  const paused = syncPaused();
  // A workout runs on every phone of the account once it syncs. Only one logged here (or open on
  // its live screen here, or on a screen above that) holds questions back; another phone's never does.
  const aboveLive = isAboveModal({ params: useGlobalSearchParams() });
  const logging = LOGGING_PATHS.has(pathname) || aboveLive || workoutHere(store) !== null;
  // The session outlives renders: it reaches these through refs, and restarts only for another
  // account or store, or when sync is paused or resumed.
  const { trade } = connection;
  const latest = useRef({ getToken, change, reset, userId, logging, trade });
  latest.current = { getToken, change, reset, userId, logging, trade };

  // An account deleted from this phone (or being deleted) never syncs again, even while Clerk still
  // lists its session.
  const deletion = useAccountDeletionState(own ? null : userId);

  // A deletion this phone asked for but never heard back about (no answer, or the app closed):
  // once the account's sign-in is gone, so is the account, and the phone keeps its data. A sign-in
  // that still works finds out from the server instead (see onStatus below).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` changes with whose data it is
  useEffect(() => {
    const asked = own ? null : accountBeingDeleted();
    if (asked === null || !isLoaded) return;
    if (isSignedIn && userId === asked) {
      setOtherSignedInSince(null);
      return;
    }
    // Signed out on purpose, or to sign in again, says nothing about the deletion: wait for the
    // next sign-in.
    if (!isSignedIn && (signedOutOnPurpose() || signingInAgain())) return;
    const data = store.syncState();
    const here = data.server === server && data.account === asked;
    // Another account signing in says nothing about it either, nor does that sign-in ending later.
    // While the phone's data is still the asked account's, sync asks what becomes of it; after
    // that, nothing is left to settle.
    if (here && (isSignedIn || otherSignedInSince(asked))) {
      // Again once it is noted already: that may not have been saved.
      setOtherSignedInSince(asked);
      return;
    }
    if (here) {
      latest.current.change(forgetAccount);
      writeLastSynced(null);
    }
    setAccountBeingDeleted(null);
    setOtherSignedInSince(null);
  }, [own, isLoaded, isSignedIn, userId, store, server, version]);

  useEffect(() => {
    // Paused: nothing syncs until the person resumes (every screen says so, see below).
    // Nothing goes to the build's own server before the person agreed to it (see ConsentPrompt).
    if (!isLoaded || !isSignedIn || !userId || paused || deletion !== null || !consented) return;
    const started = Date.now();
    const running = new SyncSession({
      store,
      server,
      account: userId,
      app: SYNC_APP,
      // Only the account this session syncs: a request still on its way when someone else signs in
      // fails as offline rather than reach the new account.
      token: async (fresh) => {
        if (latest.current.userId !== userId) throw new Error("another account signed in");
        const token = await latest.current.getToken(fresh);
        // Signed in but no token: Clerk couldn't be reached. Offline, not a sign-in problem.
        if (!token) throw new Error("no session token");
        return token;
      },
      onStoreChanged: () => {
        latest.current.change(() => undefined);
        // An agent may have recorded or changed a weight.
        bodyweightEdited();
      },
      onStatus: (next) => {
        setStatus(next);
        // A deletion this phone never heard back about: the account was deleted after all (the
        // session has forgotten it), or it synced again, so nothing was.
        if (
          !own &&
          accountBeingDeleted() === userId &&
          (next.prompt?.kind === "deleted" || (next.lastSynced ?? 0) >= started)
        ) {
          setAccountBeingDeleted(null);
        }
        if (next.lastSynced !== null && next.lastSynced - lastWritten.current > SAVE_SYNCED_MS) {
          lastWritten.current = next.lastSynced;
          writeLastSynced(next.lastSynced);
        }
      },
      startOver: () => {
        writeLastSynced(null);
        void latest.current.reset(false);
      },
      lastSynced: readLastSynced(),
      deletionUnsettled: (account) => !own && accountBeingDeleted() === account,
      loggingHere: () => latest.current.logging,
      log: (message) => console.warn(message),
    });
    session.current = running;
    running.setForeground(AppState.currentState === "active");
    running.start();
    const watch = AppState.addEventListener("change", (state) =>
      running.setForeground(state === "active"),
    );
    return () => {
      watch.remove();
      running.stop();
      session.current = null;
      setStatus(IDLE);
    };
  }, [isLoaded, isSignedIn, userId, store, server, paused, deletion, own, consented]);

  // Signed in with Clerk, which lasts days: this phone gets a key of its own, and syncs as before
  // until it has one. Failing needs no word: whatever is wrong with the sign-in, sync says.
  // Also while sync is paused: resuming weeks later shouldn't ask to sign in again.
  const tradable = !!trade && isLoaded && isSignedIn && deletion === null && consented;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another account is another trade
  useEffect(() => {
    if (!tradable) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const attempt = async () => {
      try {
        await latest.current.trade?.();
      } catch (error) {
        console.warn("this phone has no key of its own yet", error);
      }
      if (!stopped) timer = setTimeout(() => void attempt(), PHONE_KEY_RETRY_MS);
    };
    void attempt();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [tradable, userId]);

  // Every change to the data passes here; the session sends it shortly, if there is any to send.
  useEffect(() => {
    if (version > 0) session.current?.nudge();
    startNotingWorkoutHere(store);
  }, [version, store]);

  // This phone's data belongs to an account, so its changes are meant to sync.
  const bound = store.syncState();
  const accountData = bound.account !== null;
  const disconnected = useElsewhereNote(
    !own && isLoaded && !isSignedIn && bound.server !== server ? bound : null,
  );
  const prompt = status.prompt;
  const signOutHere = async () => {
    setSignedOutOnPurpose(true);
    try {
      await signOut();
    } catch (error) {
      setSignedOutOnPurpose(false);
      throw error;
    }
  };
  const pause = () => setSyncPaused(true);
  /** Signed out here to sign in again, which hasn't happened yet: its question stays. */
  const signInLeft =
    !own && !isSignedIn && clerkLoaded.current && signingInAgain() && !signedOutOnPurpose();

  /**
   * Runs a sign-in from its question, one at a time: asked again meanwhile, say from the dialog
   * closed and reopened, it waits for the same one. `signInAnew` signs the refused session out and,
   * if a question that asked for it is still open by then (`isOpen`), signs in: Apple's sheet
   * doesn't come up over whatever the person went back to.
   */
  const renewSignIn = (
    signInAnew: (wanted: () => boolean) => Promise<boolean>,
    isOpen: () => boolean,
  ): Promise<void> => {
    renewalAskers.current.push(isOpen);
    renewing.current ??= (async () => {
      setRenewalRuns(true);
      try {
        // The server refused this sign-in: a new one signs it out first.
        setSigningInAgain(true);
        if (await signInAnew(() => renewalAskers.current.some((open) => open()))) {
          setSignedOutOnPurpose(false);
          setSigningInAgain(false);
          session.current?.retry();
        }
      } finally {
        renewing.current = null;
        renewalAskers.current = [];
        setRenewalRuns(false);
      }
    })();
    return renewing.current;
  };

  /** `signIn`: set by `ask` when its question is to sign in, or connect a paired server, again. */
  const askedFor = { signIn: false };
  /** The question sync needs answered now, if any. */
  const ask = (): ReactNode => {
    // Settings, where a deletion that didn't finish is finished, stays uncovered.
    if (prompt?.kind === "deleted")
      return pathname === SETTINGS ? null : (
        <DeletedPrompt
          onSignOut={() => {
            // Stops this account's sync even if signing out fails (offline): nothing is left of it.
            if (userId) setAccountDeletionState(userId, "deleted");
            setSignedOutOnPurpose(false);
            void signOut({ accountGone: true }).catch(() => {});
          }}
          onSettings={() => router.push(SETTINGS)}
        />
      );
    // Asked before anything else: until it's answered, nothing syncs to ask about. In Settings it
    // opens only on request (see the note below), leaving the account controls reachable.
    if (isSignedIn && userId && askConsent && deletion === null) {
      return (
        <ConsentPrompt
          key={`${userId}:${consentAttempt}`}
          // This phone synced with the account before Leve asked, so its data is on the server.
          synced={bound.server === server && bound.account === userId}
          onAgree={async () => {
            await consent?.give();
            setConsentedHere(userId);
            // A session the server stopped to ask goes on; otherwise one starts now.
            session.current?.consentGiven();
          }}
          onSignOut={signOutHere}
          onSettings={() => {
            setSettingsConsentFor(null);
            if (pathname !== SETTINGS) router.push(SETTINGS);
          }}
          onPause={pause}
        />
      );
    }
    if (prompt?.kind === "update") return <UpdatePrompt onPause={pause} />;
    if (prompt?.kind === "combine")
      return (
        <CombinePrompt
          workouts={workoutCount(store)}
          sampleData={prompt.sampleData === true}
          onCombine={() => session.current?.combine()}
          onReplace={() => session.current?.replaceLocalData()}
          // A paired server has no sign-out that keeps the data here (leaving it goes back to the
          // choice before, which may sync it): pausing sync does.
          {...(own ? {} : { onSignOut: signOutHere })}
          onPause={pause}
          exportData={exportData}
        />
      );
    if (prompt?.kind === "switch") {
      // Keeping the data means going back, when the choice before is where it belongs; on the
      // build's own server, otherwise, signing this account out. With neither, pausing sync.
      const restore = switchBackToData(store.syncState(), builtInAccount);
      const keep = restore ? { onSwitchBack: restore } : own ? {} : { onSignOut: signOutHere };
      const data = store.syncState();
      if (prompt.reason !== "account")
        return (
          <MovePrompt
            otherServer={prompt.reason === "server"}
            // This phone may hold the only copy, also when it moves to another server.
            maybeDeleted={
              data.server === syncServerUrl &&
              data.account !== null &&
              data.account === accountBeingDeleted()
            }
            server={server}
            account={connection.accountName}
            unsynced={unsyncedChanges(store)}
            canMove={!store.hasUnavailableRecords()}
            onMove={() => session.current?.moveLocalData()}
            onStartOver={() => session.current?.replaceLocalData()}
            {...keep}
            onPause={pause}
            exportData={exportData}
          />
        );
      return (
        <SwitchPrompt
          // Counted now, not when sync asked: work done meanwhile is lost too.
          unsynced={unsyncedChanges(store)}
          onSwitch={() => session.current?.replaceLocalData()}
          {...keep}
          onPause={pause}
          exportData={exportData}
        />
      );
    }
    // A paired server refused this phone: only a new pairing connects it again. Settings, where
    // that happens, stays uncovered.
    if (own && prompt?.kind === "sign_in") {
      if (pathname === SETTINGS || reconnecting) return null;
      askedFor.signIn = true;
      return (
        <RefusedPrompt
          server={server}
          onSettings={() => {
            setReconnecting("going");
            router.push(SETTINGS);
          }}
          onPause={pause}
        />
      );
    }
    // The sign-in ran out (or the server refused it): asked every time, never set aside.
    if (
      !own &&
      (prompt?.kind === "sign_in" || signInLeft || (isLoaded && !isSignedIn && accountData))
    ) {
      askedFor.signIn = true;
      return <SignInPrompt onSignIn={renewSignIn} onPause={pause} />;
    }
    // Conflicts are settled here and now: one at a time, before the app goes on. Not while the
    // phone's data belongs to another account or server: that question comes first.
    const switching =
      isSignedIn && bound.account !== null && (bound.server !== server || bound.account !== userId);
    const pending = switching ? [] : conflicts(store);
    if (pending.length === 0) return null;
    // While the person is on the screen a conflict sent them to, nothing covers it. Leaving it
    // with the conflict unsettled brings the popup back.
    if (reviewing && pending.some((item) => item.key === reviewing.key)) return null;
    return (
      <ConflictPrompt
        items={pending}
        onReview={(item) => {
          if (!item.review) return;
          const path = reviewPath(item.review.target);
          // Already there (History is a tab): it counts as arrived, so leaving asks again.
          setReviewing({ key: item.key, path, arrived: pathname === path });
          // Already there: no second copy of the screen.
          if (pathname !== path) router.push(item.review.target);
        }}
        onPause={pause}
      />
    );
  };

  /** What sync shows now: a question, or a note on every screen, or nothing. */
  const decide = (): { question: ReactNode; note: SyncNote | null } => {
    const none = { question: null, note: null };
    // Stopped by the person: every screen says so, with the way back. Nothing is asked meanwhile.
    if (paused && syncPauseIsTemporary())
      return {
        question: null,
        note: {
          label: "Sync paused for now",
          tone: "problem",
          tag: "Paused",
          short: "pause not saved",
          message:
            "Leve couldn't save the pause. Sync can restart when you reopen the app. Keep it open and try saving the pause again.",
          action: {
            label: "Save pause",
            hint: "Tries to keep sync paused after reopening",
            onPress: pause,
          },
        },
      };
    if (paused && (isSignedIn || accountData || signInLeft))
      return {
        question: null,
        note: {
          label: "Sync paused",
          tone: "quiet",
          tag: "Paused",
          message: "New workouts and changes stay on this phone until you resume.",
          action: {
            label: "Resume",
            hint: "Syncs this phone with your account again",
            onPress: () => setSyncPaused(false),
          },
        },
      };
    // The bound server matters even if the person deliberately signed out of Leve before pairing.
    if (disconnected) return { question: null, note: disconnected };
    if (isLoaded && !isSignedIn && accountData && signedOutOnPurpose())
      return {
        question: null,
        note: {
          label: "Signed out",
          tone: "quiet",
          tag: "Signed out",
          short: "not syncing",
          message: "New workouts and changes stay on this phone until you sign in.",
          action: {
            label: "Sign in",
            hint: "Opens Settings to sign in",
            onPress: () => router.push("/settings"),
            opensSettings: true,
          },
        },
      };
    const question = ask();
    // The question is to sign in (or, on a paired server, to connect) again: nothing syncs until
    // then, so it is named while it waits, not left as a question that comes up later. Signing in
    // is a tap away on the note, so it needn't wait for the workout; nothing opens by itself.
    // The live or finish screen can be open with no workout left on it.
    const workingOut = store.activeWorkout() !== null;
    const after = workingOut ? "when this workout ends" : "when you leave this screen";
    const afterShort = workingOut ? "after this workout" : "after this screen";
    if (logging && askedFor.signIn) {
      const signInMessage = `Your sign-in has run out, so changes aren't syncing. This workout and your changes are saved on this phone and sync once you sign in again. You can do it now or ${after}.`;
      return {
        question: null,
        note: own
          ? {
              label: "Not syncing",
              tone: "problem",
              tag: "Not syncing",
              short: `connect again ${afterShort}`,
              message: `${serverLabel(server)} no longer accepts this phone, so changes aren't syncing. This workout and your changes are saved on this phone and sync once you connect again in Settings, ${after}.`,
            }
          : {
              label: "Sign-in needed",
              tone: "problem",
              tag: "Sign-in needed",
              short: "not syncing",
              message: signInMessage,
              action: {
                label: "Sign in",
                hint: "Opens signing in with Apple",
                dialog: (onClose) => (
                  <SignInPrompt message={signInMessage} onSignIn={renewSignIn} onClose={onClose} />
                ),
              },
            },
      };
    }
    // Nothing covers a workout being logged here: the question waits until it ends, and says so.
    // So does replacing this phone's data for another account, which waits for the same workout.
    if (logging && (question || status.heldForWorkout))
      return {
        question: null,
        note: {
          label: "Sync waits",
          tone: "quiet",
          tag: "Sync waits",
          short: question ? "1 question after this workout" : "until this workout ends",
          ...(askConsent ? { reason: "consent" as const } : {}),
          // The live or finish screen can be open with no workout left on it.
          message: question
            ? store.activeWorkout()
              ? "Sync has a question for you. It comes up once this workout ends."
              : "Sync has a question for you. It comes up once you leave this screen."
            : "Sync is waiting for this workout to end.",
        },
      };
    // Keep a way to open the question if iOS couldn't present it during a screen transition.
    // In Settings it only opens on request, leaving account and destination controls accessible.
    if (isSignedIn && askConsent && deletion === null && prompt?.kind !== "deleted")
      return {
        question: pathname !== SETTINGS || settingsConsentFor === userId ? question : null,
        note: {
          label: "Not syncing",
          tone: "quiet",
          tag: "Consent needed",
          short: "consent needed",
          reason: "consent",
          message: "Nothing syncs until you agree to keep your workouts on Leve's server.",
          action: {
            label: "Review",
            hint: "Opens the sync consent question",
            opensPrompt: true,
            onPress: () => {
              if (pathname === SETTINGS) setSettingsConsentFor(userId);
              setConsentAttempt((attempt) => attempt + 1);
            },
          },
        },
      };
    if (question) return { question, note: null };
    // Settings stays usable for pairing, with the reason the phone needs to connect again.
    if (own && prompt?.kind === "sign_in")
      return {
        question: null,
        note: {
          label: "Not syncing",
          tone: "problem",
          tag: "Not syncing",
          short: "connect again",
          message: `${serverLabel(server)} no longer accepts this phone. Connect again in Settings using a new pairing link.`,
          action: { label: "Pause", hint: "Stops syncing until you resume it", onPress: pause },
        },
      };
    // The server is too old for this app: nothing the phone can do but wait or pause, so it says
    // so straight away, not only after a day.
    if (status.serverOutdated)
      return {
        question: null,
        note: {
          label: "Not syncing",
          tone: "problem",
          tag: "Not syncing",
          short: "server needs update",
          message:
            "Your sync server needs an update before this phone can sync. Changes stay on this phone, and Leve checks again every hour.",
          action: { label: "Pause", hint: "Stops syncing until you resume it", onPress: pause },
        },
      };
    // The account is full: only deleting makes room, so say so straight away.
    if (status.quotaExceeded) {
      const what = status.quotaExceeded === "records" ? "record" : "storage";
      return {
        question: null,
        note: {
          label: "Not syncing",
          tone: "problem",
          tag: "Account full",
          short: `${what} limit reached`,
          message: `Your account has reached its ${what} limit on the sync server, so new workouts and changes stay on this phone. Deleting workouts you no longer need makes room, and Leve keeps trying.`,
          action: { label: "Pause", hint: "Stops syncing until you resume it", onPress: pause },
        },
      };
    }
    const since = status.lastSynced ?? status.failingSince;
    if (
      isSignedIn &&
      since !== null &&
      Date.now() - since > STALE_AFTER_MS &&
      store.hasUnsyncedWork()
    ) {
      const day = new Date(since).toLocaleDateString(undefined, { day: "numeric", month: "short" });
      return {
        question: null,
        note: {
          label: "Not syncing",
          tone: "problem",
          tag: "Not synced",
          short: `since ${day}`,
          message: `Changes haven't synced since ${day}. They're safe on this phone, and Leve keeps trying.`,
        },
      };
    }
    return none;
  };
  const { question, note } = decide();
  // The week bar shows the note as a tag on the tabs, every other screen as a line at its top (see
  // SyncLineLayout), and the live workout and finishing it show the line over their sheet.
  useEffect(() => publishSyncNote(note));
  useEffect(() => () => publishSyncNote(null), []);
  return question;
}

function Body({ text }: { text: string }) {
  const styles = useStyles(sheet);
  return <Text style={styles.body}>{text}</Text>;
}

/** An export before data is deleted, with what happened. */
function useExport(exportData: () => Promise<void>) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "failed">("idle");
  const run = async () => {
    if (state === "busy") return;
    setState("busy");
    try {
      await exportData();
      setState("done");
    } catch {
      setState("failed");
    }
  };
  const note =
    state === "done"
      ? "A copy is saved."
      : state === "failed"
        ? "The copy wasn't saved. Try again."
        : null;
  return { busy: state === "busy", note, run };
}

/**
 * Data on this phone that never synced, and an account that already has data. It can't be put
 * off: the way out without deciding is signing out, which keeps the data here, not syncing.
 */
function CombinePrompt({
  workouts,
  sampleData,
  onCombine,
  onReplace,
  onSignOut,
  onPause,
  exportData,
}: {
  workouts: number;
  sampleData: boolean;
  onCombine: () => void;
  onReplace: () => void;
  /** Keeps the data here by signing out of the build's own server. */
  onSignOut?: () => Promise<void>;
  /**
   * Keeps it here without signing out: offered on a paired server, and once signing out failed
   * (say, offline), so the question never traps anyone.
   */
  onPause: () => void;
  exportData: () => Promise<void>;
}) {
  const styles = useStyles(sheet);
  const [replacing, setReplacing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const saved = useExport(exportData);
  const what = workouts > 0 ? plural(workouts, "workout") : "data";
  // "1 workout" and "data" both read as one thing.
  const one = workouts <= 1;
  if (replacing) {
    return (
      <Dialog
        eyebrow="Replace this phone's data"
        onClose={() => setReplacing(false)}
        closeLabel="Back"
        confirm={{
          label: "Delete and replace",
          // Not while the copy is being written: it reads the files this deletes.
          onPress: () => {
            if (!saved.busy) onReplace();
          },
        }}
        footer={
          <View style={styles.actions}>
            <Button
              rank="text"
              label={saved.busy ? "Saving a copy…" : "Save a copy first"}
              busy={saved.busy}
              onPress={saved.run}
            />
          </View>
        }
      >
        <Body
          text={`This deletes everything on this phone${workouts > 0 ? `, including ${what}` : ""}, then downloads your account. It can't be undone.`}
        />
        {saved.note ? <Body text={saved.note} /> : null}
      </Dialog>
    );
  }
  return (
    <Dialog
      eyebrow={sampleData ? "This phone has sample data" : "Your account already has data"}
      confirm={{ label: "Add to my account", onPress: onCombine }}
      footer={
        <View style={styles.actions}>
          <Button
            rank="text"
            label="Replace with my account's data"
            onPress={() => setReplacing(true)}
          />
          {onSignOut ? (
            <Button
              rank="text"
              label={`Keep ${one ? "it" : "them"} here and sign out`}
              onPress={() => {
                setProblem(null);
                onSignOut().catch(() =>
                  setProblem(
                    "Signing out didn't work. Check the connection and try again, or pause sync until you can.",
                  ),
                );
              }}
            />
          ) : null}
          {problem || !onSignOut ? (
            <Button rank="text" label="Pause sync" onPress={onPause} />
          ) : null}
        </View>
      }
    >
      <Body
        text={
          sampleData
            ? `This phone has sample records from an earlier build. Adding this phone's data uploads the sample records along with anything you logged. Nothing syncs until you choose. ${onSignOut ? "Signing out" : "Pausing sync"} keeps everything on this phone only.`
            : `This phone has ${what} that ${one ? "isn't" : "aren't"} in your account yet. Add ${one ? "it" : "them"} to your account, or replace ${one ? "it" : "them"} with what's in your account. Nothing syncs until you choose. ${onSignOut ? "Signing out" : "Pausing sync"} keeps ${one ? "it" : "them"} on this phone only.`
        }
      />
      {problem ? <Body text={problem} /> : null}
    </Dialog>
  );
}

/**
 * The way to keep this phone's data without deciding now: going back to where it belongs, or
 * signing out. With neither (a paired server, with nothing to go back to), or once it failed (say,
 * offline), pausing sync, so the question never traps anyone.
 */
function KeepButtons({
  onSwitchBack,
  onSignOut,
  onPause,
  problem,
  setProblem,
}: {
  onSwitchBack?: (() => void) | undefined;
  onSignOut?: (() => Promise<void>) | undefined;
  onPause: () => void;
  problem: string | null;
  setProblem: (problem: string | null) => void;
}) {
  return (
    <>
      {onSwitchBack ? (
        <Button
          rank="text"
          label="Keep them and switch back"
          onPress={() => {
            setProblem(null);
            try {
              onSwitchBack();
            } catch {
              setProblem("Switching back didn't work. Try again, or pause sync until you can.");
            }
          }}
        />
      ) : onSignOut ? (
        <Button
          rank="text"
          label="Keep them and sign out"
          onPress={() => {
            setProblem(null);
            onSignOut().catch(() =>
              setProblem(
                "Signing out didn't work. Check the connection and try again, or pause sync until you can.",
              ),
            );
          }}
        />
      ) : null}
      {problem || (!onSwitchBack && !onSignOut) ? (
        <Button rank="text" label="Pause sync" onPress={onPause} />
      ) : null}
    </>
  );
}

/**
 * This phone's data belongs to another account on this server, with changes that never synced.
 * It can't be put off: going back to that account, or signing out, keeps them here for it.
 */
function SwitchPrompt({
  unsynced,
  onSwitch,
  onSignOut,
  onSwitchBack,
  onPause,
  exportData,
}: {
  unsynced: number;
  onSwitch: () => void;
  /** Keeps the changes by signing this account out (the build's own server)... */
  onSignOut?: () => Promise<void>;
  /** ... or by going back to the server or pairing the phone used before. */
  onSwitchBack?: () => void;
  onPause: () => void;
  exportData: () => Promise<void>;
}) {
  const styles = useStyles(sheet);
  const saved = useExport(exportData);
  const [problem, setProblem] = useState<string | null>(null);
  const one = unsynced === 1;
  const it = one ? "it" : "them";
  return (
    <Dialog
      eyebrow="Signed in with another account"
      confirm={{
        label: "Delete and switch",
        onPress: () => {
          if (!saved.busy) onSwitch();
        },
      }}
      footer={
        <View style={styles.actions}>
          <Button
            rank="text"
            label={saved.busy ? "Saving a copy…" : "Save a copy first"}
            busy={saved.busy}
            onPress={saved.run}
          />
          <KeepButtons
            onSwitchBack={onSwitchBack}
            onSignOut={onSignOut}
            onPause={onPause}
            problem={problem}
            setProblem={setProblem}
          />
        </View>
      }
    >
      <Body
        text={`${plural(unsynced, "change")} on this phone ${one ? "belongs" : "belong"} to the account that was signed in before and ${one ? "hasn't" : "haven't"} synced. Switching to this account deletes ${it} from this phone. ${onSwitchBack ? `To keep ${it}, switch back to the account ${one ? "it" : "they"} belong${one ? "s" : ""} to.` : onSignOut ? `To keep ${it}, sign out and sign in again with the other account.` : `To keep ${it}, pause sync: ${it} stay${one ? "s" : ""} on this phone, unsynced, until you decide.`}`}
      />
      {saved.note ? <Body text={saved.note} /> : null}
      {problem ? <Body text={problem} /> : null}
    </Dialog>
  );
}

/**
 * The phone's data belongs to another server than the one it now syncs with. Bringing it along is
 * the first choice: the old server keeps its copy either way, and nothing here is deleted unless
 * the person says so. It can't be put off: going back, signing out or pausing sync keeps the data
 * here without deciding.
 *
 * It also asks this for another account on the same server, when this phone asked to delete the one
 * the data belongs to without hearing whether that happened. With such a deletion (`maybeDeleted`),
 * on this server or the one before, this phone may hold the only copy, so deleting it always asks
 * once more.
 */
function MovePrompt({
  otherServer,
  maybeDeleted,
  server,
  account,
  unsynced,
  canMove,
  onMove,
  onStartOver,
  onSwitchBack,
  onSignOut,
  onPause,
  exportData,
}: {
  otherServer: boolean;
  maybeDeleted: boolean;
  server: string;
  account: string | undefined;
  unsynced: number;
  canMove: boolean;
  onMove: () => void;
  onStartOver: () => void;
  onSwitchBack?: () => void;
  onSignOut?: () => Promise<void>;
  onPause: () => void;
  exportData: () => Promise<void>;
}) {
  const styles = useStyles(sheet);
  const saved = useExport(exportData);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const here = serverLabel(server);
  const destination = account
    ? `account “${account}” on ${here}`
    : `your signed-in account on ${here}`;
  const one = unsynced === 1;
  if (confirmDelete && (maybeDeleted || unsynced > 0)) {
    return (
      <Dialog
        eyebrow={maybeDeleted ? "Delete this phone's workouts?" : "Delete unsynced changes?"}
        onClose={() => setConfirmDelete(false)}
        confirm={{ label: "Delete and start over", onPress: onStartOver }}
      >
        <Body
          text={
            maybeDeleted
              ? "This deletes everything Leve holds on this phone and starts from what this account holds. If the account it belongs to was deleted, nothing brings it back."
              : `This deletes ${plural(unsynced, "unsynced change")} from this phone and starts from what ${here} holds.`
          }
        />
      </Dialog>
    );
  }
  return (
    <Dialog
      eyebrow={otherServer ? "This phone used another server" : "Signed in with another account"}
      {...(canMove
        ? {
            confirm: {
              label: otherServer ? "Bring them to this server" : "Add them to this account",
              onPress: () => {
                if (saved.busy) return;
                try {
                  onMove();
                } catch {
                  setProblem("This phone couldn't start moving them. Try again.");
                }
              },
            },
          }
        : {})}
      footer={
        <View style={styles.actions}>
          <Button
            rank="text"
            label={saved.busy ? "Saving a copy…" : "Save a copy first"}
            busy={saved.busy}
            onPress={saved.run}
          />
          <Button
            rank="text"
            label={
              maybeDeleted
                ? "Delete them and start over"
                : unsynced > 0
                  ? `Delete ${plural(unsynced, "change")} and start over`
                  : `Start from ${here}'s data`
            }
            onPress={() => {
              if (saved.busy) return;
              if (maybeDeleted || unsynced > 0) setConfirmDelete(true);
              else onStartOver();
            }}
          />
          <KeepButtons
            onSwitchBack={onSwitchBack}
            onSignOut={onSignOut}
            onPause={onPause}
            problem={problem}
            setProblem={setProblem}
          />
        </View>
      }
    >
      <Body
        text={
          maybeDeleted
            ? `This phone's workouts belong to ${otherServer ? "your Leve account" : "the account that was signed in before"}. You asked to delete that account, and Leve never heard whether that worked. If it did, this phone holds the only copy.`
            : unsynced > 0
              ? `This phone has ${plural(unsynced, "change")} that ${one ? "hasn't" : "haven't"} reached the previous server. Starting from what ${here} holds deletes those changes from this phone.`
              : "This phone's workouts are on the sync server it used before. That server keeps its copy."
        }
      />
      <Body
        text={
          canMove
            ? `${otherServer ? "Bringing your data adds it" : "Adding them brings all of this phone's data"} to ${destination}. You can review conflicting records after syncing.`
            : `Update Leve before ${otherServer ? "moving" : "adding them"}. This phone holds records this version can't read. Until then, ${onSwitchBack ? "switching back" : onSignOut ? "signing out" : "pausing sync"} keeps everything on this phone.`
        }
      />
      {saved.note ? <Body text={saved.note} /> : null}
      {problem ? <Body text={problem} /> : null}
    </Dialog>
  );
}

/**
 * A paired server refused this phone's token: its operator signed the phone out, or the account
 * is gone. The data stays; a new pairing link from the operator connects it again. It can't be
 * put off: the way out without connecting again is pausing sync.
 */
function RefusedPrompt({
  server,
  onSettings,
  onPause,
}: {
  server: string;
  onSettings: () => void;
  onPause: () => void;
}) {
  return (
    <Dialog
      eyebrow="Connect again"
      confirm={{ label: "Open Settings", onPress: onSettings }}
      footer={<Button rank="text" label="Pause sync" onPress={onPause} />}
    >
      <Body
        text={`${serverLabel(server)} no longer accepts this phone. Until you connect again with a new pairing link from whoever runs it, new workouts and changes stay only on this phone. If you can't connect now, pause sync until you can.`}
      />
    </Dialog>
  );
}

/**
 * The account's data was deleted, here or on another phone. The phone has already kept its own
 * data, unsynced. The question stays only while the sign-in still works: once the deletion is done,
 * the sign-in ends and the question with it. So finishing the deletion in Settings comes first.
 */
function DeletedPrompt({
  onSignOut,
  onSettings,
}: {
  onSignOut: () => void;
  onSettings: () => void;
}) {
  return (
    <Dialog
      eyebrow="Account deleted"
      confirm={{ label: "Finish in Settings", onPress: onSettings }}
      footer={<Button rank="text" label="Sign out" onPress={onSignOut} />}
    >
      <Body text="This Leve account's synced workouts were deleted, so this phone no longer syncs. Its workouts stay on this phone. If you're still signed in, delete the account again in Settings to finish." />
    </Dialog>
  );
}

/**
 * The sign-in ran out, or the server refused it. It can't be put off: the way out without signing
 * in is pausing sync, which every screen then shows. Opened from the note during a workout, it
 * closes instead (`onClose`): the note stays, and the question comes up once the workout ends.
 */
function SignInPrompt({
  message = "Your sign-in has run out. Until you sign in again, new workouts and changes stay only on this phone and don't sync. If you can't sign in now, pause sync until you can.",
  onSignIn,
  ...way
}: {
  message?: string;
  /** Runs the sign-in, which signs the refused session out first (see `renewSignIn`). */
  onSignIn: (
    signInAnew: (wanted: () => boolean) => Promise<boolean>,
    isOpen: () => boolean,
  ) => Promise<void>;
} & ({ onPause: () => void } | { onClose: () => void })) {
  const styles = useStyles(sheet);
  const appearance = useAppearance();
  const appleSignIn = useSignInToLeve();
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signIn = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await onSignIn(appleSignIn, () => open.current);
    } catch (error) {
      setProblem(signInProblem(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      eyebrow="Sign in again"
      {...("onClose" in way
        ? { onClose: way.onClose, closeLabel: "Close" }
        : {
            footer: (
              <View style={styles.actions}>
                <Button rank="text" label="Pause sync" onPress={way.onPause} />
              </View>
            ),
          })}
    >
      <Body text={message} />
      {problem ? <Body text={problem} /> : null}
      <View style={[styles.apple, busy && styles.waiting]} pointerEvents={busy ? "none" : "auto"}>
        <AppleAuthenticationButton
          buttonType={AppleAuthenticationButtonType.SIGN_IN}
          buttonStyle={
            appearance === "paper"
              ? AppleAuthenticationButtonStyle.BLACK
              : AppleAuthenticationButtonStyle.WHITE
          }
          cornerRadius={radius.button}
          style={styles.appleButton}
          onPress={signIn}
        />
      </View>
    </Dialog>
  );
}

/**
 * Before the first sync with the build's own server: explicit consent to keep workouts there, as
 * health data (Article 9 GDPR). It can't be put off: not agreeing signs out, and nothing from this
 * phone goes to the server. Pausing sync is offered when signing out doesn't work. Deleting the
 * account instead is always offered: an account that synced before Leve asked (on this phone,
 * `synced`, or on another) keeps that data on the server until it is deleted.
 */
function ConsentPrompt({
  synced,
  onAgree,
  onSignOut,
  onSettings,
  onPause,
}: {
  synced: boolean;
  onAgree: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onSettings: () => void;
  onPause: () => void;
}) {
  const styles = useStyles(sheet);
  const [busy, setBusy] = useState<"agree" | "sign_out" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (action: "agree" | "sign_out", work: () => Promise<void>, failed: string) => {
    if (busy) return;
    setBusy(action);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      setProblem(
        error instanceof ConsentNeedsUpdate
          ? "Leve's server asks about newer terms than this version of Leve shows. Update Leve to agree, or pause sync until you can."
          : error instanceof ConsentSlowDown
            ? "Leve couldn't save your answer just now. Try again in a minute."
            : failed,
      );
    } finally {
      setBusy(null);
    }
  };
  return (
    <Dialog
      eyebrow="Sync your workouts"
      scroll
      confirm={{
        label: busy === "agree" ? "Saving…" : "Agree and sync",
        onPress: () =>
          void run(
            "agree",
            onAgree,
            "Your answer wasn't saved. Check the connection and try again.",
          ),
      }}
      footer={
        <View style={styles.actions}>
          <Button
            rank="text"
            label={busy === "sign_out" ? "Signing out…" : "Don't sync and sign out"}
            onPress={() =>
              void run(
                "sign_out",
                onSignOut,
                "Signing out didn't work. Check the connection and try again, or pause sync until you can.",
              )
            }
          />
          <Button rank="text" label="Delete account in Settings" onPress={onSettings} />
          {problem ? <Button rank="text" label="Pause sync" onPress={onPause} /> : null}
        </View>
      }
    >
      <Body text="To sync, Leve keeps your workouts, routines, notes, body measurements and settings on its sync server, run on Cloudflare. They can say something about your health, so Leve needs your explicit consent first." />
      <Body
        text={
          synced
            ? "You can withdraw it at any time by deleting your account in Settings, which deletes your synced data. Workouts synced before Leve asked stay on the server until you delete your account. If you don't agree, you're signed out and nothing new leaves this phone."
            : "You can withdraw it at any time by deleting your account in Settings, which deletes your synced data. If you don't agree, you're signed out and nothing from this phone goes to the server."
        }
      />
      <Text
        accessibilityRole="link"
        style={[styles.body, styles.link]}
        onPress={() => void Linking.openURL(PRIVACY_POLICY_URL).catch(() => {})}
      >
        Read the privacy policy
      </Text>
      {problem ? <Body text={problem} /> : null}
    </Dialog>
  );
}

/**
 * Where a build gets a newer version of Leve: TestFlight builds (the preview channel) from
 * TestFlight, App Store builds (the production channel) from Leve's App Store page. Development
 * builds are rebuilt.
 */
function updateFrom(updateChannel: string | null): { label: string; url: string } | null {
  if (updateChannel === "preview") return { label: "Open TestFlight", url: "itms-beta://" };
  if (updateChannel === "production")
    return { label: "Open App Store", url: "itms-apps://apps.apple.com/app/id6838507749" };
  return null;
}

/**
 * Can't be put off: the way out without updating is pausing sync, which every screen then shows.
 * It never stands between someone and the workout they are logging (see Sync).
 */
function UpdatePrompt({ onPause }: { onPause: () => void }) {
  const update = updateFrom(channel);
  return (
    <Dialog
      eyebrow="Update Leve"
      footer={<Button rank="text" label="Pause sync" onPress={onPause} />}
      {...(update
        ? {
            confirm: {
              label: update.label,
              onPress: () => void Linking.openURL(update.url).catch(() => {}),
            },
          }
        : {})}
    >
      <Body text="This version of Leve can't sync anymore. Update it to keep syncing. If you can't update now, pause sync: everything you log stays on this phone until you update and resume." />
    </Dialog>
  );
}

const sheet = themedStyles((c) => ({
  body: { ...type.body, fontSize: 15, lineHeight: 22, color: c.fg2, marginTop: space.sm },
  actions: { alignItems: "center", gap: 2 },
  link: { color: c.fg, textDecorationLine: "underline" },
  apple: { marginTop: space.md, marginRight: 4 },
  appleButton: { height: 44, width: "100%" },
  waiting: { opacity: 0.5 },
}));
