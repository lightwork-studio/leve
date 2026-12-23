import {
  hasUnsavedDevicePreference,
  readDevicePreference,
  writeDevicePreference,
} from "../data/device-preference-store.ts";

// Sync's own notes on this phone, kept beside the other device preferences and never synced.

/**
 * Written only by a deliberate sign-out. Earlier versions kept "sync.signInReminder" instead, which
 * "Ignore" and "Remind me later" on the sign-in question wrote too. It is no longer read, so
 * whatever it holds, a lapsed sign-in asks again (once, for someone who had signed out on purpose).
 */
const SIGNED_OUT = "sync.signedOut";
const PAUSED = "sync.paused";
const LAST_SYNCED = "sync.lastSynced";

/**
 * Whether the person signed out on purpose (from Settings, or to keep data that isn't the signed-in
 * account's). Then the app doesn't ask them to sign in again: it says, on every screen, that this
 * phone's data isn't syncing. A sign-in that ran out by itself always asks.
 */
export function signedOutOnPurpose(): boolean {
  return readDevicePreference(SIGNED_OUT) === true;
}

export function setSignedOutOnPurpose(value: boolean): void {
  writeDevicePreference(SIGNED_OUT, value);
  if (value) setSigningInAgain(false);
}

const SIGNING_IN_AGAIN = "sync.signingInAgain";

/**
 * Whether a sign-in the server refused was signed out here to start a new one, and nobody has signed
 * in since: it is under way, failed or was dismissed, perhaps before the app last closed. The app
 * still asks for it then, even on a phone that never synced, and that sign-out says nothing about
 * an account deletion that wasn't answered.
 */
export function signingInAgain(): boolean {
  return readDevicePreference(SIGNING_IN_AGAIN) === true;
}

export function setSigningInAgain(value: boolean): void {
  // An earlier write that couldn't be saved is tried again.
  if (signingInAgain() !== value || hasUnsavedDevicePreference(SIGNING_IN_AGAIN))
    writeDevicePreference(SIGNING_IN_AGAIN, value);
}

/**
 * Whether the person paused sync: the way out of a question that can't be answered yet, such as an
 * update this phone can't install right now. Nothing syncs and nothing is asked until they resume,
 * and every screen says so.
 */
export function syncPaused(): boolean {
  return readDevicePreference(PAUSED) === true;
}

export function syncPauseIsTemporary(): boolean {
  return hasUnsavedDevicePreference(PAUSED);
}

export function setSyncPaused(value: boolean): void {
  writeDevicePreference(PAUSED, value);
}

const DELETING = "sync.deletingAccount";

/**
 * The account this phone asked its server to delete, while it can't yet tell whether that
 * happened (no answer came back, or the app closed first). Once it knows, the phone forgets the
 * account and keeps its data, or carries on syncing if nothing was deleted.
 */
export function accountBeingDeleted(): string | null {
  const value = readDevicePreference(DELETING);
  return typeof value === "string" && value !== "" ? value : null;
}

export function setAccountBeingDeleted(account: string | null): void {
  writeDevicePreference(DELETING, account ?? "");
}

/** Whether the phone couldn't save that note: it would be forgotten once the app closes. */
export function accountBeingDeletedUnsaved(): boolean {
  return hasUnsavedDevicePreference(DELETING);
}

const OTHER_SIGNED_IN = "sync.deletingAccountOtherSignedIn";

/**
 * Whether another account signed in after this phone asked to delete `account` without an answer.
 * From then on a sign-in that ends is that other one's, and no proof that the deletion happened.
 */
export function otherSignedInSince(account: string): boolean {
  return readDevicePreference(OTHER_SIGNED_IN) === account;
}

export function setOtherSignedInSince(account: string | null): void {
  if (
    (readDevicePreference(OTHER_SIGNED_IN) ?? "") !== (account ?? "") ||
    hasUnsavedDevicePreference(OTHER_SIGNED_IN)
  )
    writeDevicePreference(OTHER_SIGNED_IN, account ?? "");
}

export function readLastSynced(): number | null {
  const value = readDevicePreference(LAST_SYNCED);
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? time : null;
}

export function writeLastSynced(time: number | null): void {
  writeDevicePreference(LAST_SYNCED, time === null ? "" : new Date(time).toISOString());
}

const CONSENT_RECORDED = "sync.consentRecorded";

/**
 * Whether the build's own server recorded the consent of `account` from this phone. Clerk's copy
 * of that record tells every phone, but it can be missing (the server couldn't make it), and the
 * question shouldn't come back on this phone at every start. The server still has the final say.
 */
export function consentRecordedFor(account: string | null): boolean {
  return account !== null && readDevicePreference(CONSENT_RECORDED) === account;
}

export function setConsentRecorded(account: string): void {
  writeDevicePreference(CONSENT_RECORDED, account);
}
