import { useClerk } from "@clerk/expo";
import { fetch as expoFetch } from "expo/fetch";
import Constants from "expo-constants";
import { type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Platform, Text, View } from "react-native";
import Svg, { Line, Path, Rect } from "react-native-svg";
import { DeletionProblem, useAccountDeletionState } from "../account/account-deletion.ts";
import { useAccountKnown } from "../account/account-known.ts";
import { AccountSection } from "../account/account-section";
import {
  signInProblem,
  useAppleSignInToExistingAccount,
  useEndSession,
} from "../account/apple-sign-in.ts";
import { AppleSignInButton } from "../account/apple-sign-in-button.tsx";
import {
  DELETED_LOCAL_NOTE,
  DELETED_NOTE,
  useAccountDeletion,
} from "../account/use-account-deletion.tsx";
import { useAppData } from "../data/app-data.tsx";
import { subscribeDevicePreferences } from "../data/device-preference-store.ts";
import { radius, space, type } from "../theme.ts";
import { ActionRow, SettingRow } from "../ui/choice-row.tsx";
import { CommitButton } from "../ui/commit-button.tsx";
import { Dialog, DialogField } from "../ui/dialog.tsx";
import { announce } from "../ui/focus.ts";
import { Group, Row } from "../ui/group.tsx";
import { haptic } from "../ui/haptics.ts";
import { CheckIcon } from "../ui/icons.tsx";
import { themedStyles, useColors, useStyles } from "../ui/themed.ts";
import { McpSection } from "./mcp-section.tsx";
import {
  PAIRING_PROBLEMS,
  PairingError,
  type PairingLink,
  pair,
  parsePairingLink,
  serverLabel,
} from "./own-server.ts";
import {
  chooseBuiltInServer,
  chooseOwnServer,
  leveSignInRequired,
  readServerChoice,
} from "./own-server-store.ts";
import { readPhoneKey } from "./phone-key.ts";
import { PhonesSection } from "./phones-section.tsx";
import { leveSyncAvailable, ownServerAvailable, syncServerUrl } from "./sync-config.ts";
import { turnSyncOff, useLeveAccountBusy, withLeveAccount } from "./sync-destination.ts";
import { useSyncNote } from "./sync-note.tsx";
import { setSignedOutOnPurpose, setSyncPaused, syncPaused } from "./sync-preferences.ts";
import { unsyncedChanges } from "./sync-session.ts";
import { useLeveSignIn, useSignInToLeve } from "./use-leve-sign-in.ts";
import { useServerChoice } from "./use-server-choice.ts";

/** What Leve calls the device it runs on. */
const PHONE = Platform.OS === "android" ? "phone" : "iPhone";

const SAVE_FAILED = "This phone couldn't save the change. Try again.";
const SIGN_OUT_FAILED = "Signing out didn't work. Check the connection and try again.";
const DELETE_LOCAL_NOTE =
  "Deleting asks you to sign in with Apple, only for that. Sync stays off and nothing on this phone is uploaded.";

type Destination = "local" | "leve" | "server";
type Step = "choose" | "leve" | "local" | "link" | "pair" | "signOut";

interface LeveAccount {
  loaded: boolean;
  signedIn: boolean;
  userId: string | null;
  email?: string | undefined;
  /** Signed in with the phone's own key: deleting the account signs in with Apple first. */
  byKey: boolean;
  signIn(): Promise<boolean>;
  /**
   * Signs in with Apple to the existing account to delete it, never making one. Resolves to the
   * account signed in to, or null when the sheet was dismissed.
   */
  signInToDelete(): Promise<string | null>;
  signOut(): Promise<void>;
}

/** All sync destinations share one section. Builds without managed sync still support account setup. */
export function SyncServerSection({ link = null }: { link?: PairingLink | null }) {
  const ownAvailable = ownServerAvailable();
  if (leveSyncAvailable()) return <ManagedSection link={link} ownAvailable={ownAvailable} />;
  return (
    <>
      {ownAvailable ? <Section link={link} ownAvailable /> : null}
      <AccountSection />
    </>
  );
}

function ManagedSection({
  link,
  ownAvailable,
}: {
  link: PairingLink | null;
  ownAvailable: boolean;
}) {
  const { isLoaded, isSignedIn, userId, email, byKey, signOut } = useLeveSignIn();
  const known = useAccountKnown();
  const clerk = useClerk();
  const signIn = useSignInToLeve();
  const signInToExisting = useAppleSignInToExistingAccount();
  const endSession = useEndSession();
  return (
    <Section
      link={ownAvailable ? link : null}
      ownAvailable={ownAvailable}
      leve={{
        loaded: isLoaded || known,
        signedIn: isSignedIn,
        userId,
        email,
        byKey,
        signIn,
        signInToDelete: async () => {
          if (!(await signInToExisting())) return null;
          // Read once the session is active: the rendered userId is still the one before.
          const account = clerk.user?.id;
          if (!account) {
            await endSession().catch(() => {});
            throw new Error("signed in without an account");
          }
          return account;
        },
        signOut,
      }}
    />
  );
}

function Section({
  link,
  ownAvailable,
  leve,
}: {
  link: PairingLink | null;
  ownAvailable: boolean;
  leve?: LeveAccount;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const { store } = useAppData();
  const bound = store.syncState();
  const choice = useServerChoice();
  const freshSignIn = leveSignInRequired();
  const localChoice = choice === "local" || (choice === null && freshSignIn);
  const reuseLeveSession = leve?.signedIn && !freshSignIn;
  const paused = useSyncExternalStore(subscribeDevicePreferences, syncPaused, syncPaused);
  const own = ownAvailable && typeof choice === "object" ? choice : null;
  const boundToLeve = bound.server === syncServerUrl && bound.account !== null;
  const leveSelected = leve && !localChoice && (leve.signedIn || choice === "leve" || boundToLeve);
  const destination: Destination = own ? "server" : leveSelected ? "leve" : "local";
  const signInNeeded = destination === "leve" && !leve?.signedIn;
  const deletion = useAccountDeletionState(destination === "leve" ? (leve?.userId ?? null) : null);
  const phoneKey = leve?.byKey ? readPhoneKey() : null;
  // Also while a paired server syncs, when `deletion` looks at no account.
  const keyDeletion = useAccountDeletionState(phoneKey?.account ?? null);
  const deletionStatus =
    deletion === "deleted"
      ? "Account deleted"
      : deletion === "deleting"
        ? "Deleting account…"
        : null;
  const syncNote = useSyncNote();
  const consentNeeded = syncNote?.reason === "consent";
  const checking = choice === undefined || (!own && !localChoice && leve?.loaded === false);
  const status =
    destination === "local"
      ? "Sync off"
      : (deletionStatus ??
        (paused
          ? "Paused · changes wait here"
          : signInNeeded
            ? "Sign-in needed"
            : destination === "leve" && consentNeeded
              ? "Consent needed"
              : "Sync on"));
  const host = own ? serverLabel(own.server) : null;
  const [step, setStep] = useState<Step | null>(link ? "pair" : null);
  const [entry, setEntry] = useState<PairingLink | string>(link ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const lastLink = useRef(link);
  const pairing = typeof entry === "string" ? parsePairingLink(entry) : entry;
  /** Deleting the account from local mode: its sign-in isn't one the app is signing out. */
  const [deletingAccount, setDeletingAccount] = useState(false);
  /** The app signs out of Leve by itself. Clerk doesn't say who is signed in meanwhile. */
  const signingOut = useLeveAccountBusy() && !busy;
  const localAccount = localChoice && (leve?.signedIn || signingOut);
  const retryLocalSignOut =
    localChoice && syncNote?.reason === "local-sign-out-failed" ? syncNote.action : null;

  useEffect(() => {
    if (!link || link === lastLink.current || busy) return;
    lastLink.current = link;
    setProblem(null);
    setEntry(link);
    setStep("pair");
  }, [link, busy]);

  const open = (next: Step) => {
    if (working.current) return;
    setProblem(null);
    if (next === "link") setEntry("");
    setStep(next);
  };
  const editLink = () => {
    if (working.current) return;
    setProblem(null);
    setStep("link");
  };
  const close = () => {
    if (working.current) return;
    setStep(null);
    setProblem(null);
    setEntry("");
  };
  const report = (message: string) => {
    haptic.warning();
    announce(message);
    setProblem(message);
    setAttempt((n) => n + 1);
  };
  const saved = () => {
    haptic.success();
    setProblem(null);
    setStep(null);
    setEntry("");
  };
  const run = async (work: () => Promise<void>, failure: (error: unknown) => string) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      report(failure(error));
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  const changePause = (value: boolean) => {
    setSyncPaused(value);
    haptic.select();
    announce(value ? "Sync paused" : "Sync resumed");
  };

  const connectLeve = async () => {
    if (!leve?.loaded) return;
    let saving = false;
    let signingOut = false;
    await run(
      () =>
        withLeveAccount(async () => {
          if (choice === null && destination === "local") {
            // A legacy default follows Apple sign-in. Persist the current local choice first so
            // activating the Apple session cannot start sync before the new choice is saved.
            saving = true;
            turnSyncOff();
            saving = false;
          }
          // A Leve session retained after a failed local-mode sign-out must be ended
          // even if the phone went through a paired destination in the meantime.
          const needsApple = !leve.signedIn || leveSignInRequired();
          if (leve.signedIn && needsApple) {
            signingOut = true;
            await leve.signOut();
            signingOut = false;
          }
          if (needsApple && !(await leve.signIn())) return;
          // Keep the old destination until Apple sign-in has completed.
          saving = true;
          chooseBuiltInServer(store.syncState());
          setSignedOutOnPurpose(false);
          setSyncPaused(false);
          saved();
        }),
      (error) => (saving ? SAVE_FAILED : signingOut ? SIGN_OUT_FAILED : signInProblem(error)),
    );
  };
  const connectOwn = async () => {
    if (!pairing) return;
    let paired = false;
    await run(
      async () => {
        const server = await pair(pairing, Constants.deviceName ?? PHONE, expoFetch);
        paired = true;
        chooseOwnServer(server, store.syncState());
        setSyncPaused(false);
        announce(`Connected to ${serverLabel(server.server)}`);
        saved();
      },
      (error) =>
        error instanceof PairingError
          ? PAIRING_PROBLEMS[error.problem]
          : paired
            ? "This phone couldn't save the connection. Ask for a new pairing link and try again."
            : "Something went wrong while connecting. Try again.",
    );
  };

  /**
   * Signing in only to delete the account, with sync off. The choice is saved as off and paused
   * first (a legacy default, or an older build after a rollback, would follow the sign-in), so
   * nothing starts syncing for the session.
   */
  const signInToDelete = async () => {
    if (!leve) return null;
    try {
      turnSyncOff();
    } catch {
      throw new DeletionProblem(SAVE_FAILED);
    }
    if (readServerChoice() !== "local" || !syncPaused()) throw new DeletionProblem(SAVE_FAILED);
    try {
      return await leve.signInToDelete();
    } catch (error) {
      throw new DeletionProblem(signInProblem(error));
    }
  };

  const chooseLeve = () => (destination === "leve" && !signInNeeded ? close() : open("leve"));
  const deviceOnly = () => (destination === "local" ? close() : open("local"));
  const title =
    destination === "local" ? `On this ${PHONE}` : destination === "leve" ? "Leve" : host;
  const detail = own
    ? own.accountName
      ? `Account ${own.accountName}`
      : "Your own server"
    : destination === "leve"
      ? signInNeeded
        ? "Sign in with Apple"
        : (leve?.email ?? "Signed in with Apple")
      : "Workouts stay on this phone";
  const note = retryLocalSignOut
    ? SIGN_OUT_FAILED
    : destination !== "local" && paused
      ? "New workouts and changes stay on this phone until you resume sync."
      : null;

  const waiting =
    (step === "local" || step === "signOut") &&
    boundToLeve &&
    leve?.signedIn &&
    bound.account === leve.userId
      ? unsyncedChanges(store)
      : 0;
  const pendingLeveChanges =
    waiting === 1
      ? "1 change hasn't synced. It stays on this phone and waits for this Leve account."
      : waiting > 1
        ? `${waiting} changes haven't synced. They stay on this phone and wait for this Leve account.`
        : null;
  let dialog: { label: string; title: string; content: React.ReactNode } | null = null;
  if (step === "choose") {
    const current = <CheckIcon color={c.fg} size={16} />;
    dialog = {
      label: "Sync destination",
      title: "Where should workouts sync?",
      content: (
        <View style={styles.options}>
          {leve?.loaded ? (
            <Row
              title="Leve"
              detail={
                destination === "leve"
                  ? signInNeeded
                    ? "Current destination · sign in with Apple"
                    : "Current destination"
                  : reuseLeveSession
                    ? "Signed in with Apple"
                    : "Sign in with Apple"
              }
              end={destination === "leve" ? current : null}
              chevron={destination !== "leve" || signInNeeded}
              onPress={chooseLeve}
            />
          ) : null}
          {ownAvailable ? (
            <Row
              title={host ?? "Your own server"}
              detail={
                own
                  ? "Current destination · pair again or use another server"
                  : "Use a one-time pairing link"
              }
              end={own ? current : null}
              chevron
              divider={!!leve?.loaded}
              onPress={() => open("link")}
            />
          ) : null}
          <Row
            title={`On this ${PHONE}`}
            detail="Keep workouts on this phone"
            chevron
            divider
            onPress={deviceOnly}
          />
        </View>
      ),
    };
  } else if (step === "leve") {
    dialog = {
      label: "Sync with Leve",
      title: reuseLeveSession ? "Use your Leve account" : "Back up with Apple",
      content: (
        <>
          <Text style={styles.body}>
            {reuseLeveSession && leve?.email
              ? `This phone will sync with ${leve.email}.`
              : "Sign in with Apple to sync workouts with your Leve account."}
            {own ? " You can review what to bring to Leve before anything moves." : ""}
          </Text>
          <View style={styles.actions}>
            {reuseLeveSession ? (
              <CommitButton
                label={busy ? "Switching…" : "Switch to Leve"}
                busy={busy}
                onPress={() => void connectLeve()}
              />
            ) : (
              <AppleSignInButton busy={busy} onPress={() => void connectLeve()} />
            )}
          </View>
        </>
      ),
    };
  } else if (step === "link") {
    dialog = {
      label: "Your own server",
      title: "Paste the pairing link",
      content: (
        <>
          <DialogField
            accessibilityLabel="Pairing link"
            value={typeof entry === "string" ? entry : ""}
            onChangeText={(value) => {
              setEntry(value);
              setProblem(null);
            }}
            placeholder="Pairing link"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            hint="From whoever runs the server. It works once."
            {...(problem ? { error: problem } : {})}
            attempt={attempt}
          />
          <View style={styles.actions}>
            <CommitButton
              label="Review server"
              onPress={() => {
                if (!pairing) report("Paste the whole pairing link, starting with https://");
                else open("pair");
              }}
            />
          </View>
        </>
      ),
    };
  } else if (step === "pair" && pairing) {
    const name = serverLabel(pairing.server);
    dialog = {
      label: "Check the server",
      title: "Connect to this server?",
      content: (
        <>
          <Text style={styles.host}>{name}</Text>
          <Text style={styles.body}>
            {destination === "leve" ? "Leve will stop syncing. Your Apple sign-in is kept. " : ""}
            This phone will sync its workouts with {name}. Connect only to a server you trust.
          </Text>
          {choice === undefined ? (
            <Text style={styles.problem}>Unlock this {PHONE} before connecting.</Text>
          ) : null}
          <View style={styles.actions}>
            <CommitButton
              label={busy ? "Connecting…" : `Connect to ${name}`}
              busy={busy}
              disabled={choice === undefined}
              onPress={() => void connectOwn()}
            />
            {typeof entry === "string" && !busy ? (
              <ActionRow label="Edit pairing link" onPress={editLink} />
            ) : null}
          </View>
        </>
      ),
    };
  } else if (step === "local") {
    dialog = {
      label: "Turn sync off",
      title: `Keep workouts on this ${PHONE}?`,
      content: (
        <>
          <Text style={styles.body}>
            This phone will stop syncing with {host ?? "Leve"}. Your workouts stay on this phone.
            {leve?.signedIn ? " You'll sign out of Leve on this phone." : ""}
          </Text>
          {pendingLeveChanges ? <Text style={styles.body}>{pendingLeveChanges}</Text> : null}
          <View style={styles.actions}>
            <CommitButton
              label="Turn sync off"
              busy={busy}
              onPress={() =>
                void run(
                  async () => {
                    turnSyncOff();
                    saved();
                  },
                  () => SAVE_FAILED,
                )
              }
            />
            <ActionRow
              label={paused ? "Keep it paused" : "Pause instead"}
              onPress={() => {
                changePause(true);
                close();
              }}
            />
          </View>
        </>
      ),
    };
  } else if (
    step === "signOut" &&
    destination === "server" &&
    // Clerk stops saying who is signed in while it signs out, and when that fails.
    (leve?.signedIn || (leve && (busy || problem)))
  ) {
    dialog = {
      label: "Sign out of Leve",
      title: "Sign out of Leve?",
      content: (
        <>
          <Text style={styles.body}>
            {pendingLeveChanges ??
              "Your workouts stay on this phone. Switching to Leve again will ask you to sign in."}
          </Text>
          <View style={styles.actions}>
            <CommitButton
              label={busy ? "Signing out…" : "Sign out of Leve"}
              busy={busy}
              onPress={() =>
                void run(
                  () =>
                    withLeveAccount(async () => {
                      await leve.signOut();
                      saved();
                    }),
                  () => SIGN_OUT_FAILED,
                )
              }
            />
          </View>
        </>
      ),
    };
  }

  return (
    <>
      <Group label="Sync" {...(note ? { footnote: note } : {})}>
        {checking ? (
          <SettingRow label="Checking sync settings…">{null}</SettingRow>
        ) : (
          <>
            <View style={styles.destination}>
              <View style={styles.destinationHead}>
                <View style={styles.glyph} aria-hidden>
                  <DestinationIcon destination={destination} color={c.fg} />
                </View>
                <View style={styles.name}>
                  <Text style={[styles.title, own && styles.serverName]}>{title}</Text>
                  <Text style={styles.detail}>{detail}</Text>
                </View>
              </View>
              <View style={styles.status}>
                <View style={[styles.dot, status === "Sync on" && styles.on]} />
                <Text style={styles.statusText}>{status}</Text>
              </View>
            </View>
            {destination === "local" ? (
              <>
                {retryLocalSignOut?.onPress ? (
                  <ActionRow
                    label={retryLocalSignOut.label}
                    divider
                    onPress={retryLocalSignOut.onPress}
                  />
                ) : localAccount && !deletingAccount ? (
                  <SettingRow label="Signing out of Leve…" divider>
                    {null}
                  </SettingRow>
                ) : leve?.loaded && !localAccount ? (
                  <Row
                    title="Sync with Leve"
                    detail="Sign in with Apple"
                    chevron
                    divider
                    onPress={chooseLeve}
                  />
                ) : null}
                {ownAvailable ? (
                  <Row
                    title="Use your own server"
                    detail="Pair with a one-time link"
                    chevron
                    divider
                    onPress={() => open("link")}
                  />
                ) : null}
              </>
            ) : (
              <>
                {signInNeeded ? (
                  <Row title="Sign in with Apple" chevron divider onPress={chooseLeve} />
                ) : null}
                {deletion === null ? (
                  <ActionRow
                    label={paused ? "Resume sync" : "Pause sync"}
                    divider
                    onPress={() => changePause(!paused)}
                  />
                ) : null}
                <Row title="Change destination" chevron divider onPress={() => open("choose")} />
              </>
            )}
          </>
        )}
      </Group>
      {/* Local mode signs out of Leve by itself; a failed sign-out is retried from the status. */}
      {!checking && leve && (destination !== "local" || leve.loaded) ? (
        <LeveAccountGroup
          leve={leve}
          idle={destination !== "leve"}
          signingOut={signingOut}
          {...(destination === "local" ? { signInToDelete, onDeleting: setDeletingAccount } : {})}
          working={working}
          onSignOut={() => open("signOut")}
        />
      ) : null}
      {!checking && destination !== "local" && phoneKey && keyDeletion === null ? (
        <PhonesSection key={phoneKey.key} phoneKey={phoneKey} />
      ) : null}
      {/* Assistants read the Leve account's synced data: only while that is where the phone syncs. */}
      {!checking && destination === "leve" && leve?.signedIn && deletion === null ? (
        <McpSection server={syncServerUrl} />
      ) : null}
      {dialog ? (
        <Dialog
          eyebrow={dialog.label}
          label={dialog.title}
          bottom={step !== "link"}
          onClose={close}
        >
          <Text accessibilityRole="header" style={styles.heading}>
            {dialog.title}
          </Text>
          {dialog.content}
          {problem && step !== "link" ? <Text style={styles.problem}>{problem}</Text> : null}
        </Dialog>
      ) : null}
    </>
  );
}

/**
 * The Leve account someone is signed in to, whatever the phone syncs with: deleting it, and
 * signing out of it while the phone syncs somewhere else (`idle`). Signing out while it is the
 * destination goes through choosing another one. `working` is the section's: one thing at a time.
 * With sync off (`signInToDelete`) nobody is signed in, and deleting signs in only for that.
 */
function LeveAccountGroup({
  leve,
  idle,
  signingOut,
  signInToDelete,
  onDeleting,
  working,
  onSignOut,
}: {
  leve: LeveAccount;
  idle: boolean;
  signingOut: boolean;
  signInToDelete?: () => Promise<string | null>;
  onDeleting?: (deleting: boolean) => void;
  working: RefObject<boolean>;
  onSignOut(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (work: () => Promise<void>, failed: (error: unknown) => string) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      const message = failed(error);
      haptic.warning();
      announce(message);
      setProblem(message);
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  // A pause belongs to the destination: it ends with the account only while that is Leve.
  const deletion = useAccountDeletion({
    run,
    busy,
    working,
    // Sync off is a choice of its own: its pause stays.
    resumeSync: !idle && !signInToDelete,
    ...(signInToDelete ? { signIn: signInToDelete } : {}),
    confirmSignIn: leve.signInToDelete,
  });

  useEffect(() => onDeleting?.(busy), [onDeleting, busy]);

  if (signInToDelete) {
    if (deletion.deleted) {
      return (
        <Group label="Leve account" footnote={problem ?? DELETED_LOCAL_NOTE}>
          <SettingRow label="Account deleted">{null}</SettingRow>
        </Group>
      );
    }
    // Signed in outside a deletion: the app signs that out (or offers retrying it) first. Why a
    // deletion just failed stays in view meanwhile.
    if ((leve.signedIn || signingOut) && !busy) {
      return problem ? (
        <Group label="Leve account" footnote={problem}>
          <SettingRow label="Account not deleted">{null}</SettingRow>
        </Group>
      ) : null;
    }
    if (!deletion.available) return null;
    return (
      <Group label="Leve account" footnote={problem ?? DELETE_LOCAL_NOTE}>
        <ActionRow
          label={busy ? "Deleting…" : "Delete my Leve account"}
          danger
          accessibilityHint="Signs in with Apple only to delete your account and its synced data. Nothing on this phone is uploaded"
          onPress={deletion.ask}
        />
        {deletion.dialog}
      </Group>
    );
  }
  if (!leve.signedIn && !deletion.deleted) return null;
  // Signed in still after deleting means signing out didn't work (offline): the session is gone on
  // the server anyway, and signing out is all that's left. While the phone syncs somewhere else,
  // that goes through the section's own question below.
  if (deletion.deleted && !(idle && leve.signedIn)) {
    return (
      <Group label="Leve account" footnote={problem ?? (idle ? DELETED_LOCAL_NOTE : DELETED_NOTE)}>
        <SettingRow label="Account deleted">{null}</SettingRow>
        {leve.signedIn ? (
          <ActionRow
            label={busy ? "Signing out…" : "Sign out of Leve"}
            divider
            onPress={() =>
              void run(
                () => leve.signOut(),
                () => SIGN_OUT_FAILED,
              )
            }
          />
        ) : null}
      </Group>
    );
  }
  if (!idle && !deletion.available) return null;
  const footnote =
    problem ??
    (deletion.deleted
      ? DELETED_LOCAL_NOTE
      : idle
        ? leveSignInRequired()
          ? "Switching back to Leve asks you to sign in with Apple again."
          : "Your sign-in is kept so you can switch back to Leve."
        : undefined);
  return (
    <Group
      label="Leve account"
      {...(idle ? { aside: "Idle" } : {})}
      {...(footnote ? { footnote } : {})}
    >
      {idle ? (
        <>
          <SettingRow label="Signed in with Apple" {...(leve.email ? { hint: leve.email } : {})}>
            {null}
          </SettingRow>
          <ActionRow label="Sign out of Leve" divider onPress={onSignOut} />
        </>
      ) : null}
      {deletion.available ? (
        <ActionRow
          label="Delete account"
          danger
          divider={idle}
          accessibilityHint="Deletes your account and its synced data. Workouts on this phone stay"
          onPress={deletion.ask}
        />
      ) : null}
      {deletion.dialog}
    </Group>
  );
}

function DestinationIcon({ destination, color }: { destination: Destination; color: string }) {
  return (
    <Svg
      width={22}
      height={22}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {destination === "local" ? (
        <>
          <Rect x="6.5" y="2.5" width="11" height="19" rx="2.6" />
          <Line x1="10.5" y1="18.5" x2="13.5" y2="18.5" />
        </>
      ) : destination === "leve" ? (
        <Path d="M7 18.5h10.2a4 4 0 0 0 .5-7.97A5.5 5.5 0 0 0 7.1 9.6 4.5 4.5 0 0 0 7 18.5Z" />
      ) : (
        <>
          <Rect x="3.5" y="4" width="17" height="6.5" rx="1.8" />
          <Rect x="3.5" y="13.5" width="17" height="6.5" rx="1.8" />
          <Path d="M7 7.25h.01M7 16.75h.01M11 7.25h6M11 16.75h6" />
        </>
      )}
    </Svg>
  );
}

const sheet = themedStyles((c) => ({
  destination: { padding: space.lg },
  destinationHead: { flexDirection: "row", alignItems: "center", gap: space.md },
  glyph: {
    width: 44,
    height: 44,
    borderRadius: radius.chip,
    backgroundColor: c.s2,
    borderWidth: 1,
    borderColor: c.line2,
    alignItems: "center",
    justifyContent: "center",
  },
  name: { flex: 1, minWidth: 0 },
  title: { ...type.heading, color: c.fg },
  serverName: { ...type.value, fontSize: 17, lineHeight: 22, color: c.fg },
  detail: { ...type.caption, color: c.fg2, marginTop: space.xs },
  status: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    marginTop: space.md,
    paddingTop: space.md,
    borderTopWidth: 1,
    borderTopColor: c.line,
  },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: c.fg3 },
  on: { backgroundColor: c.fg },
  statusText: { ...type.label, color: c.fg2, flexShrink: 1 },
  heading: { ...type.heading, color: c.fg, marginTop: space.sm },
  body: { ...type.body, color: c.fg2, marginTop: space.sm },
  host: {
    ...type.value,
    fontSize: 18,
    lineHeight: 24,
    color: c.fg,
    backgroundColor: c.s2,
    padding: space.md,
    borderRadius: radius.input,
    marginTop: space.md,
  },
  actions: { marginTop: space.lg },
  options: {
    marginTop: space.md,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: c.line2,
    overflow: "hidden",
  },
  problem: { ...type.caption, color: c.alert, marginTop: space.sm },
}));
