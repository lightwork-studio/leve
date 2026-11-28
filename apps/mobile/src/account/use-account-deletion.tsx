import { useAuth } from "@clerk/expo";
import { type ReactNode, type RefObject, useState } from "react";
import { Text } from "react-native";
import { useAppData } from "../data/app-data.tsx";
import { builtInServerConfigured, syncServerUrl } from "../sync/sync-config.ts";
import {
  accountBeingDeleted,
  accountDeletionNeedsConfirmation,
  requireAccountDeletionConfirmation,
  setAccountBeingDeleted,
  setSignedOutOnPurpose,
  setSyncPaused,
  writeLastSynced,
} from "../sync/sync-preferences.ts";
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
  requestAccountDeletion,
  setAccountDeletionState,
} from "./account-deletion.ts";

export const DELETED_NOTE =
  "Your Leve account is deleted. Your workouts stay on this phone, and nothing syncs until you sign in again.";

export interface AccountDeletion {
  /** Whether "Delete account" is offered: the build has a server of its own to delete it on. */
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
 */
export function useAccountDeletion({
  run,
  busy,
  working,
  resumeSync,
}: {
  run(work: () => Promise<void>, failed: (error: unknown) => string): Promise<void>;
  busy: boolean;
  working: RefObject<boolean>;
  resumeSync: boolean;
}): AccountDeletion {
  const styles = useStyles(sheet);
  const { isSignedIn, userId, getToken, signOut } = useAuth();
  const { store, change } = useAppData();
  const [confirming, setConfirming] = useState(false);
  /** The account deleted from here. Another account signing in afterwards can be deleted too. */
  const [deletedAccount, setDeletedAccount] = useState<string | null>(null);
  const deleted = deletedAccount !== null && (!isSignedIn || userId === deletedAccount);

  /**
   * This phone keeps its data as its own once the account's synced data is gone: everything it
   * shows stays, unsynced, as if it had never signed in. Only data of this account and server.
   */
  const forgetDeletedAccount = (account: string) => {
    const bound = store.syncState();
    if (bound.server === syncServerUrl && bound.account === account) {
      change((current) => current.forgetAccount());
      writeLastSynced(null);
    }
    setAccountBeingDeleted(null);
    // Nothing of it is left to sync, even if signing out fails below.
    setAccountDeletionState(account, "deleted");
  };

  const deleteAccount = () =>
    run(
      async () => {
        const account = userId;
        if (!account) throw new DeletionProblem(DELETION_FAILED);
        // The Apple sheet: a fresh code to revoke Sign in with Apple with. Dismissed: nothing happens.
        const apple = await appleConfirmation();
        if (apple === null) return;
        // Sync stops meanwhile. If no answer comes back, sync finds out later whether it worked.
        // An earlier attempt may still be unsettled: this one failing can't settle it.
        const earlier = accountBeingDeleted();
        const earlierNeedsConfirmation = accountDeletionNeedsConfirmation();
        // A retry after the data went keeps it gone, whatever this attempt does.
        const before = accountDeletionState(account);
        setAccountDeletionState(account, "deleting");
        setAccountBeingDeleted(account);
        try {
          const token = await getToken({ skipCache: true });
          if (!token) throw new DeletionProblem(DELETION_FAILED);
          await requestAccountDeletion({ server: syncServerUrl, token, apple });
        } catch (error) {
          const outcome = error instanceof DeletionProblem ? error.deleted : "nothing";
          if (outcome === "data") forgetDeletedAccount(account);
          else {
            setAccountDeletionState(account, before === "deleted" ? "deleted" : null);
            if (outcome === "nothing") {
              setAccountBeingDeleted(earlier);
              // Restoring it clears the mark that the server, not a lost sign-in, must settle it.
              if (earlierNeedsConfirmation) requireAccountDeletionConfirmation();
            }
          }
          throw error;
        }
        forgetDeletedAccount(account);
        setSignedOutOnPurpose(false);
        if (resumeSync) setSyncPaused(false);
        setDeletedAccount(account);
        haptic.success();
        announce(DELETED_NOTE);
        // The server ended the session with the account; this only tidies up the phone.
        await signOut().catch(() => {});
      },
      (error) => (error instanceof DeletionProblem ? error.message : DELETION_FAILED),
    );

  return {
    available: builtInServerConfigured() && !!isSignedIn && !deleted,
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
        <Text style={styles.warning}>
          Your workouts stay on this phone, as if you had never signed in. Apple asks you to confirm
          next.
        </Text>
      </Dialog>
    ) : null,
  };
}

const sheet = themedStyles((c) => ({
  warning: { ...type.body, fontSize: 15, lineHeight: 22, color: c.fg2, marginTop: space.sm },
}));
