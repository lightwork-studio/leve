import * as SecureStore from "expo-secure-store";

/*
 * Ties what this phone remembers about Apple Health to the phone itself. Preferences come along in
 * a backup, and another phone set up from one has another health store and hasn't asked for access.
 * This keychain item is of no use there. Restoring a backup to the same phone can bring it back.
 */

const KEY = "leve-apple-health-phone";
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

/** Null without one, and while the keychain can't be read. */
export function readPhoneMark(): string | null {
  try {
    return SecureStore.getItem(KEY, OPTIONS);
  } catch {
    return null;
  }
}

/** Throws when the keychain refuses it. */
export function keepPhoneMark(mark: string): void {
  SecureStore.setItem(KEY, mark, OPTIONS);
}

export function dropPhoneMark(): void {
  // Awaited by nobody: the preferences are cleared as well, and either is enough.
  void SecureStore.deleteItemAsync(KEY, OPTIONS).catch(() => {});
}
