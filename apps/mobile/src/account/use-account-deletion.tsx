import { useAuth, useClerk } from "@clerk/expo";
import { type ReactNode, type RefObject, useState } from "react";
import { Text } from "react-native";
import { useAppData } from "../data/app-data.tsx";
import { forgetAccount } from "../health/health-sync.ts";
import { forgetPhoneKey, type PhoneKey, readPhoneKey } from "../sync/phone-key.ts";
import { builtInServerConfigured, syncServerUrl } from "../sync/sync-config.ts";
import { withLeveAccount } from "../sync/sync-destination.ts";
import {
  accountBeingDeleted,
  accountBeingDeletedUnsaved,
  setAccountBeingDeleted,
  setSignedOutOnPurpose,
  setSyncPaused,
  writeLastSynced,
} from "../sync/sync-preferences.ts";
import { useLeveSignIn, withoutTrades } from "../sync/use-leve-sign-in.ts";
import { space, type } from "../theme.ts";
import { Dialog } from "../ui/dialog.tsx";
import { announce } from "../ui/focus.ts";
import { haptic } from "../ui/haptics.ts";
import { themedStyles, useStyles } from "../ui/themed.ts";
import {
  accountDeletionState,
  appleConfirmation,
  DELETION_FAILED,
  DeletionProblem,
  OTHER_APPLE_ID,
  requestAccountDeletion,
  SIGN_IN_AGAIN,
  setAccountDeletionState,
} from "./account-deletion.ts";
import { heldClerkSession, signInProblem, useEndSession } from "./apple-sign-in.ts";

export const DELETED_NOTE =
  "Your Leve account is deleted. Your workouts stay on this phone, and nothing syncs until you sign in again.";
/** Deleted while sync is off, or while the phone syncs somewhere else: that goes on. */
export const DELETED_LOCAL_NOTE = "Your Leve account is deleted. Your workouts stay on this phone.";
const STILL_SIGNING_OUT = "Leve is still signing out. Try again in a moment.";
const NOT_SIGNED_OUT_HERE =
  "Your Leve account is deleted, but this phone couldn't forget its sign-in. Turn sync off to finish.";
/** No answer while deleting with sync off: nothing finds out while sync is off, so the person can check. */
const NO_ANSWER_HERE =
  "Leve couldn't tell whether your account was deleted. Try again: if no Leve account uses your Apple ID any more, it's deleted.";
const NOT_SAVED =
  "This phone couldn't save that you're deleting your account, so Leve didn't ask the server to. Free up some space and try again.";
/** A 401 with sync off, or for a phone with its own key: every try signs in afresh. */
const SIGN_IN_FAILED_HERE = "Leve couldn't confirm your sign-in. Try again.";

export interface AccountDeletion {
  /**
   * Whether deleting is offered: the build has a server of its own to delete it on, and someone is
   * signed in, or deleting signs in first (`signIn`).
   */
  available: boolean;
  /** The signed-in account (or the one signed in last) was deleted from here. */
  deleted: boolean;
  /** Opens the warning that comes before deleting. */
  ask(): void;
  /** The warning, while it is open. */
  dialog: ReactNode;
}

/**
 * Deleting the signed-in Leve account from Settings: a clear warning, then the Apple sheet. `run`
 * is the caller's way of doing one thing at a time: it sets `busy` and `working` meanwhile and
 * reports what went wrong. With `resumeSync`, the account is where the phone syncs, and a pause
 * set for it ends with it; otherwise the pause belongs to another destination and stays.
 *
 * With `signIn`, nobody is signed in (sync is off): deleting signs in with Apple first, only for
 * the deletion, and signs out again however it ends. `signIn` resolves to the account it signed in
 * to, or null when the person dismissed it. It runs while deleting holds the sign-in (see
 * withLeveAccount), and the caller makes sure the sign-in can't start syncing.
 *
 * A phone that syncs with its own key signs in with Apple first too (`confirmSignIn`, which
 * resolves like `signIn`): a key can't delete the account. It keeps syncing if that comes to
 * nothing, and the sign-in ends either way.
 */
export function useAccountDeletion({
  run,
  busy,
  working,
  resumeSync,
  signIn,
  confirmSignIn,
}: {
  run(work: () => Promise<void>, failed: (error: unknown) => string): Promise<void>;
  busy: boolean;
  working: RefObject<boolean>;
  resumeSync: boolean;
  signIn?: () => Promise<string | null>;
  confirmSignIn?: () => Promise<string | null>;
}): AccountDeletion {
  const styles = useStyles(sheet);
  const { isSignedIn, userId, byKey } = useLeveSignIn();
  // The server deletes an account only for a Clerk session, never for a phone's key.
  const { getToken } = useAuth();
  const clerk = useClerk();
  const endSession = useEndSession();
  const { store, change } = useAppData();
  const [confirming, setConfirming] = useState(false);
  /** The account deleted from here. Another account signing in afterwards can be deleted too. */
  const [deletedAccount, setDeletedAccount] = useState<string | null>(null);
  const deleted = deletedAccount !== null && (!isSignedIn || userId === deletedAccount);

  /**
   * This phone keeps its data as its own once the account's synced data is gone: everything it
   * shows stays, unsynced, as if it had never signed in. Only data of this account and server.
   * An earlier deletion of another account that is still unsettled (`earlier`) stays so.
   */
  const forgetDeletedAccount = (account: string, earlier: string | null) => {
    const bound = store.syncState();
    if (bound.server === syncServerUrl && bound.account === account) {
      change(forgetAccount);
      writeLastSynced(null);
    }
    setAccountBeingDeleted(earlier === account ? null : earlier);
    // Nothing of it is left to sync, even if signing out fails below.
    setAccountDeletionState(account, "deleted");
  };

  /** Deletes `account`, signed in now. Resolves to whether it went ahead (Apple confirmed). */
  const deleteSignedIn = async (account: string): Promise<boolean> => {
    // The Apple sheet: a fresh code to revoke Sign in with Apple with. Dismissed: nothing happens.
    const apple = await appleConfirmation();
    if (apple === null) return false;
    // Sync stops meanwhile. If no answer comes back, sync finds out later whether it worked.
    // An earlier attempt may still be unsettled: this one failing can't settle it.
    const earlier = accountBeingDeleted();
    // Only one deletion is remembered, and it only matters for the account the phone's data
    // belongs to: another account's unsettled deletion whose data is still here stays remembered.
    const data = store.syncState();
    const keepEarlier =
      earlier !== null &&
      earlier !== account &&
      data.server === syncServerUrl &&
      data.account === earlier;
    // A retry after the data went keeps it gone, whatever this attempt does.
    const before = accountDeletionState(account);
    setAccountBeingDeleted(keepEarlier ? earlier : account);
    if (accountBeingDeletedUnsaved()) {
      // Without an answer the phone couldn't tell later that its copy may be the only one.
      setAccountBeingDeleted(earlier);
      throw new DeletionProblem(NOT_SAVED);
    }
    setAccountDeletionState(account, "deleting");
    try {
      const token = await getToken({ skipCache: true });
      if (!token) throw new DeletionProblem(DELETION_FAILED);
      await requestAccountDeletion({ server: syncServerUrl, token, apple });
    } catch (error) {
      const outcome = error instanceof DeletionProblem ? error.deleted : "nothing";
      if (outcome === "data") forgetDeletedAccount(account, earlier);
      else {
        setAccountDeletionState(account, before === "deleted" ? "deleted" : null);
        if (outcome === "nothing") setAccountBeingDeleted(earlier);
      }
      throw error;
    }
    forgetDeletedAccount(account, earlier);
    // Signed in only for this: sync stays off as it was.
    if (!signIn) setSignedOutOnPurpose(false);
    if (resumeSync) setSyncPaused(false);
    setDeletedAccount(account);
    haptic.success();
    announce(signIn ? DELETED_LOCAL_NOTE : DELETED_NOTE);
    return true;
  };

  /** Deletes the account this phone syncs with by key, signing in with Apple only for that. */
  const deleteWithKey = async (key: PhoneKey, confirm: () => Promise<string | null>) => {
    let held = false;
    await withLeveAccount(async () => {
      held = true;
      let account: string | null;
      try {
        account = await confirm();
      } catch (error) {
        throw new DeletionProblem(signInProblem(error));
      }
      if (account === null) return;
      try {
        // Another Apple ID's account isn't the one the person sees here.
        if (account !== key.account) throw new DeletionProblem(OTHER_APPLE_ID);
        if (!(await deleteSignedIn(account))) return;
        try {
          forgetPhoneKey(heldClerkSession(clerk));
        } catch {
          throw new DeletionProblem(NOT_SIGNED_OUT_HERE);
        }
      } finally {
        await endSession().catch(() => {});
      }
    });
    if (!held) throw new DeletionProblem(STILL_SIGNING_OUT);
  };

  const deleteAccount = () =>
    run(
      () => withoutTrades(deleteNow),
      (error) => {
        if (!(error instanceof DeletionProblem)) return DELETION_FAILED;
        if (signIn && error.deleted === "unknown") return NO_ANSWER_HERE;
        if ((signIn || byKey) && error.message === SIGN_IN_AGAIN) return SIGN_IN_FAILED_HERE;
        return error.message;
      },
    );

  const deleteNow = async () => {
    const phoneKey = signIn ? null : readPhoneKey();
    if (phoneKey && confirmSignIn) {
      await deleteWithKey(phoneKey, confirmSignIn);
      return;
    }
    if (!signIn) {
      const account = userId;
      if (!account) throw new DeletionProblem(DELETION_FAILED);
      if (!(await deleteSignedIn(account))) return;
      // The server ended the session with the account; this only tidies up the phone.
      await endSession().catch(() => {});
      return;
    }
    // The hold keeps the app from acting on this sign-in (signing it out, say) until deleting
    // is done. Nothing else uses the session meanwhile, and it ends with the deletion.
    let held = false;
    await withLeveAccount(async () => {
      held = true;
      let signedIn = false;
      try {
        const account = await signIn();
        if (account === null) return;
        signedIn = true;
        await deleteSignedIn(account);
      } finally {
        // Dismissed, failed or done: the sign-in was only for this, and sync stays off. If
        // signing out fails, the app tries again once the hold ends and says so if it can't, or
        // when it next starts if Clerk no longer says who is signed in.
        if (signedIn) {
          setSignedOutOnPurpose(true);
          await endSession().catch(() => {});
        }
      }
    });
    // The app is still signing out an earlier session: nothing happened.
    if (!held) throw new DeletionProblem(STILL_SIGNING_OUT);
  };

  return {
    available: builtInServerConfigured() && (!!signIn || !!isSignedIn) && !deleted,
    deleted,
    ask: () => {
      if (!working.current) setConfirming(true);
    },
    dialog: confirming ? (
      <Dialog
        eyebrow="Delete account"
        // The Apple sheet opens over it; it closes once deleting is done or didn't work.
        onClose={() => {
          if (!working.current) setConfirming(false);
        }}
        confirm={{
          label: busy ? "Deleting…" : "Delete account",
          onPress: () => {
            void deleteAccount().finally(() => setConfirming(false));
          },
        }}
      >
        <Text style={styles.warning}>
          This deletes your Leve account and everything synced to it: workouts, routines, notes,
          measurements and settings. AI assistants you connected lose access, and other phones
          signed in to it stop syncing. It can't be undone.
        </Text>
        {signIn ? (
          <Text style={styles.warning}>
            Sync stays off. You sign in with Apple only to delete the account, nothing on this phone
            is uploaded, and you're signed out again afterwards. Your workouts stay on this phone.
            Apple asks you to sign in, then to confirm.
          </Text>
        ) : (
          <Text style={styles.warning}>
            Your workouts stay on this phone, as if you had never signed in. Apple asks you to
            {byKey ? " sign in, then to confirm." : " confirm next."}
          </Text>
        )}
      </Dialog>
    ) : null,
  };
}

const sheet = themedStyles((c) => ({
  warning: { ...type.body, fontSize: 15, lineHeight: 22, color: c.fg2, marginTop: space.sm },
}));
