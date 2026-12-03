import { useSyncExternalStore } from "react";
import { chooseLocalSync } from "./own-server-store.ts";
import { setSyncPaused, syncPaused, syncPauseIsTemporary } from "./sync-preferences.ts";

// Settings can select Leve while the app-wide host is clearing a local-mode sign-in.
// Changing the active session and saving its destination are one operation.
let accountBusy = false;
const accountListeners = new Set<() => void>();

function subscribeAccountActivity(listener: () => void) {
  accountListeners.add(listener);
  return () => {
    accountListeners.delete(listener);
  };
}

const readAccountBusy = () => accountBusy;
export function useLeveAccountBusy() {
  return useSyncExternalStore(subscribeAccountActivity, readAccountBusy, readAccountBusy);
}

export async function withLeveAccount(work: () => Promise<void>): Promise<void> {
  if (accountBusy) return;
  accountBusy = true;
  for (const listener of accountListeners) listener();
  try {
    await work();
  } finally {
    accountBusy = false;
    for (const listener of accountListeners) listener();
  }
}

/** Older builds also stay offline after a rollback: they understand the persisted pause. */
export function turnSyncOff(): void {
  const paused = syncPaused();
  if (!paused || syncPauseIsTemporary()) {
    setSyncPaused(true);
    if (syncPauseIsTemporary()) {
      setSyncPaused(paused);
      throw new Error("could not save the sync pause");
    }
  }
  try {
    chooseLocalSync();
  } catch (error) {
    if (!paused) setSyncPaused(false);
    throw error;
  }
}
