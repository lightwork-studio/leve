import { useAuth, useUser } from "@clerk/expo";
import { useEffect, useRef, useState } from "react";
import { Platform, Text } from "react-native";
import { useAppData } from "../data/app-data.tsx";
import { subscribeDevicePreferences } from "../data/device-preference-store.ts";
import { ownServer, subscribeServerChoice } from "../sync/own-server-store.ts";
import { ownServerAvailable, syncEnabled } from "../sync/sync-config.ts";
import {
  consentRecordedFor,
  setSignedOutOnPurpose,
  setSyncPaused,
  syncPaused,
} from "../sync/sync-preferences.ts";
import { unsyncedChanges } from "../sync/sync-session.ts";
import { space, type } from "../theme.ts";
import { ActionRow, SettingRow } from "../ui/choice-row.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { announce } from "../ui/focus.ts";
import { Group } from "../ui/group.tsx";
import { haptic } from "../ui/haptics.ts";
import { themedStyles, useStyles } from "../ui/themed.ts";
import { useAccountKnown } from "./account-known.ts";
import { signInProblem, useAppleSignIn, useEndSession } from "./apple-sign-in.ts";
import { AppleSignInButton } from "./apple-sign-in-button.tsx";
import { clerkPublishableKey } from "./clerk-key.ts";
import { hasHealthDataConsent } from "./health-data-consent.ts";
import { DELETED_NOTE, useAccountDeletion } from "./use-account-deletion.tsx";

export { signInProblem };

const SIGNED_OUT_NOTE =
  "For now, signing in only sets up your account, and your workouts stay on this phone. Once syncing arrives, they back up to it and follow you to a new phone. Everything works without an account.";
const SIGNED_IN_NOTE =
  "Your workouts are still only on this phone. Once syncing arrives, they back up to this account. Signing out keeps everything here.";
/** In builds that sync. */
const SYNC_SIGNED_OUT_NOTE =
  "Sign in to back up your workouts and have them on every phone you sign in on. Everything works without an account.";
const SYNC_SIGNED_IN_NOTE =
  "Your workouts sync with this account. Signing out keeps everything on this phone.";
/** Signed in, but the person hasn't agreed to keep their workouts on the server (see SyncHost). */
const SYNC_CONSENT_NOTE = "Nothing syncs until you agree to keep your workouts on Leve's server.";
const SYNC_PAUSED_NOTE =
  "Sync is paused. New workouts and changes stay on this phone until you resume it.";
const SIGN_OUT_FAILED = "Signing out didn't work. Check the connection and try again.";

/** The account in Settings: Sign in with Apple, or who is signed in and a way to sign out. */
export function AccountSection() {
  const [, setChoice] = useState(0);
  useEffect(() => subscribeServerChoice(() => setChoice((n) => n + 1)), []);
  // Sign in with Apple is native to iOS; other platforms get their sign-in later.
  if (!clerkPublishableKey || Platform.OS !== "ios") return null;
  // It signs in to the build's own server; a paired server signs the phone in with its pairing.
  if (ownServerAvailable() && ownServer()) return null;
  return <Account />;
}

function Account() {
  const styles = useStyles(sheet);
  const { isSignedIn, userId } = useAuth();
  const known = useAccountKnown();
  const endSession = useEndSession();
  const { user } = useUser();
  const { store } = useAppData();
  const appleSignIn = useAppleSignIn();
  const syncing = syncEnabled();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Changes that would wait for this account, asked about before signing out. */
  const [unsynced, setUnsynced] = useState<number | null>(null);
  const working = useRef(false);
  // Pausing from the sync question or the banner shows here too.
  const [, setPreferences] = useState(0);
  useEffect(() => subscribeDevicePreferences(() => setPreferences((n) => n + 1)), []);
  const paused = syncing && syncPaused();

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
      setProblem(message);
      announce(message);
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const signIn = () =>
    run(async () => {
      // A dismissed sheet has nothing to report.
      if (!(await appleSignIn())) return;
      setSignedOutOnPurpose(false);
      haptic.success();
    }, signInProblem);

  const signOutNow = () =>
    run(
      async () => {
        // Signed out on purpose: don't ask to sign in again (every screen says it isn't syncing).
        // Set first, so the question can't flash up between signing out and this.
        setSignedOutOnPurpose(true);
        try {
          await endSession();
        } catch (error) {
          setSignedOutOnPurpose(false);
          throw error;
        }
      },
      () => SIGN_OUT_FAILED,
    );

  // In this section the account is the phone's only sync destination.
  const deletion = useAccountDeletion({ run, busy, working, resumeSync: true });
  const { deleted } = deletion;

  if (!known) {
    // Only for a moment: offline, Clerk starts from what it saved last time.
    return (
      <Group label="Account">
        <SettingRow label="Checking your account…">{null}</SettingRow>
      </Group>
    );
  }

  if (isSignedIn) {
    const email = user?.primaryEmailAddress?.emailAddress;
    return (
      <Group
        label="Account"
        footnote={
          // Deleted, but signing out didn't work (offline): the session is gone on the server.
          problem ??
          (deleted
            ? DELETED_NOTE
            : paused
              ? SYNC_PAUSED_NOTE
              : syncing
                ? // Unknown while Clerk loads the account: nothing to claim either way.
                  user && !hasHealthDataConsent(user) && !consentRecordedFor(userId ?? null)
                  ? SYNC_CONSENT_NOTE
                  : SYNC_SIGNED_IN_NOTE
                : SIGNED_IN_NOTE)
        }
      >
        <SettingRow label="Signed in with Apple" {...(email ? { hint: email } : {})}>
          {null}
        </SettingRow>
        {syncing ? (
          <ActionRow
            label={paused ? "Resume sync" : "Pause sync"}
            divider
            accessibilityHint={
              paused
                ? "Syncs this phone with your account again"
                : "Stops syncing until you resume. Changes stay on this phone"
            }
            onPress={() => setSyncPaused(!paused)}
          />
        ) : null}
        <ActionRow
          label={busy ? "Signing out…" : "Sign out"}
          divider
          accessibilityHint="Your workouts stay on this phone"
          onPress={() => {
            const waiting = syncing ? unsyncedChanges(store) : 0;
            if (waiting > 0) setUnsynced(waiting);
            else void signOutNow();
          }}
        />
        {deletion.available ? (
          <ActionRow
            label="Delete account"
            danger
            divider
            accessibilityHint="Deletes your account and its synced data. Workouts on this phone stay"
            onPress={deletion.ask}
          />
        ) : null}
        {deletion.dialog}
        {unsynced !== null ? (
          <Dialog
            eyebrow="Sign out"
            onClose={() => setUnsynced(null)}
            confirm={{
              label: "Sign out",
              onPress: () => {
                setUnsynced(null);
                void signOutNow();
              },
            }}
          >
            <Text style={styles.warning}>
              {`${unsynced === 1 ? "1 change hasn't" : `${unsynced} changes haven't`} synced yet. ${unsynced === 1 ? "It stays" : "They stay"} on this phone and ${unsynced === 1 ? "syncs" : "sync"} when you sign in again with this account. Signing in with a different account asks what to do with ${unsynced === 1 ? "it" : "them"} first.`}
            </Text>
          </Dialog>
        ) : null}
      </Group>
    );
  }

  return (
    <Group
      label="Account"
      footnote={
        problem ?? (deleted ? DELETED_NOTE : syncing ? SYNC_SIGNED_OUT_NOTE : SIGNED_OUT_NOTE)
      }
    >
      <AppleSignInButton busy={busy} onPress={signIn} />
    </Group>
  );
}

const sheet = themedStyles((c) => ({
  warning: { ...type.body, fontSize: 15, lineHeight: 22, color: c.fg2, marginTop: space.sm },
}));
