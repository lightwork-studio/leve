import { useAuth, useClerk, useUser } from "@clerk/expo";
import Constants from "expo-constants";
import { modelName } from "expo-device";
import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";
import { accountDeletionState } from "../account/account-deletion.ts";
import { useAppleSignIn, useEndSession } from "../account/apple-sign-in.ts";
import {
  clerkSessionSpent,
  forgetPhoneKey,
  keepPhoneKey,
  readPhoneKey,
  requestPhoneKey,
  signOutPhoneKey,
  subscribePhoneKey,
} from "./phone-key.ts";

/** The Leve account this phone is signed in to: with its own key, or with a Clerk session. */
export interface LeveSignIn {
  /** Whether it is known if anyone is signed in. */
  isLoaded: boolean;
  isSignedIn: boolean;
  userId: string | null;
  email: string | undefined;
  /** Signed in with the phone's own key: Clerk isn't needed until the account is deleted. */
  byKey: boolean;
  /** Signs a request to the server in. Null when Clerk can't be reached for a token. */
  getToken(fresh: boolean): Promise<string | null>;
  /**
   * Signs this phone out, which takes a connection: a key that is only forgotten here would still
   * open the account. Throws when that didn't work, and nothing changes then. `accountGone`: the
   * server said the account is deleted, so there is nothing to ask it.
   */
  signOut(options?: { accountGone?: boolean }): Promise<void>;
  /**
   * Trades the Clerk session for the phone's own key and keeps it. Null when there is nothing to
   * trade. Throws when it didn't work; the Clerk session goes on signing the phone in then.
   */
  trade: (() => Promise<void>) | null;
}

/** The trade that is running. A sign-in or sign-out waits for it: it can leave a key behind. */
let trading: Promise<void> | null = null;
export const phoneKeySettled = async (): Promise<void> => {
  await trading?.catch(() => {});
};

/** Renders again when the key changes, or when a locked keychain may have opened. */
export function usePhoneKey() {
  const [, setVersion] = useState(0);
  useEffect(() => {
    const changed = () => setVersion((n) => n + 1);
    const unsubscribe = subscribePhoneKey(changed);
    const watch = AppState.addEventListener("change", (state) => {
      if (state === "active") changed();
    });
    return () => {
      unsubscribe();
      watch.remove();
    };
  }, []);
  return readPhoneKey();
}

export function useLeveSignIn(): LeveSignIn {
  const auth = useAuth();
  const { user } = useUser();
  const clerk = useClerk();
  const endSession = useEndSession();
  const key = usePhoneKey();
  const clerkToken = auth.getToken;

  const signOut = useCallback(
    async ({ accountGone = false } = {}) => {
      await phoneKeySettled();
      const own = readPhoneKey();
      if (own === undefined) throw new Error("the keychain is unavailable");
      if (own === null) return endSession();
      if (!accountGone) await signOutPhoneKey(own);
      forgetPhoneKey(clerk.session?.id);
      // The phone is signed out already. Whatever Clerk still holds no longer counts, and the next
      // sign-in ends it first.
      await endSession().catch(() => {});
    },
    [clerk, endSession],
  );

  const getToken = useCallback(
    async (fresh: boolean) =>
      readPhoneKey()?.key ?? (await clerkToken(fresh ? { skipCache: true } : undefined)),
    [clerkToken],
  );

  if (key) {
    return {
      isLoaded: true,
      isSignedIn: true,
      userId: key.account,
      email: key.email,
      byKey: true,
      getToken,
      signOut,
      trade: null,
    };
  }

  const isSignedIn = key === null && !!auth.isSignedIn && !clerkSessionSpent(auth.sessionId);
  const userId = isSignedIn ? (auth.userId ?? null) : null;
  const session = auth.sessionId;
  const email = isSignedIn ? user?.primaryEmailAddress?.emailAddress : undefined;
  const trade = async () => {
    if (!userId || !session) return;
    const token = await clerkToken({ skipCache: true });
    if (!token) throw new Error("no session token");
    const given = await requestPhoneKey({
      token,
      name: Constants.deviceName ?? "iPhone",
      model: modelName,
    });
    // Another account meanwhile: this key is nobody's.
    if (given.account !== userId || clerk.session?.id !== session) {
      await signOutPhoneKey(given);
      return;
    }
    // The account is being deleted, with this phone and its key.
    if (accountDeletionState(userId) !== null) return;
    keepPhoneKey({ ...given, ...(email ? { email } : {}) }, session);
  };
  return {
    // Until the keychain can be read, nobody knows.
    isLoaded: key === null && auth.isLoaded,
    isSignedIn,
    userId,
    email,
    byKey: false,
    getToken,
    signOut,
    trade: isSignedIn
      ? () => {
          trading ??= trade().finally(() => {
            trading = null;
          });
          return trading;
        }
      : null,
  };
}

/**
 * Signs in with Apple to sync with Leve, as useAppleSignIn does. A key that is still here goes
 * first: the server refused it, and the new sign-in gets its own.
 */
export function useSignInToLeve(): ReturnType<typeof useAppleSignIn> {
  const appleSignIn = useAppleSignIn();
  const clerk = useClerk();
  return async (wanted) => {
    await phoneKeySettled();
    const refused = readPhoneKey();
    if (refused) {
      forgetPhoneKey(clerk.session?.id);
      void signOutPhoneKey(refused).catch(() => {});
    }
    return appleSignIn(wanted);
  };
}
