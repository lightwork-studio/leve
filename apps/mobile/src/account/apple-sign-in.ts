import { isClerkAPIResponseError, useAuth } from "@clerk/expo";
import { useSignInWithApple } from "@clerk/expo/apple";
import { useSignIn } from "@clerk/expo/legacy";
import { signInAsync } from "expo-apple-authentication";
import { randomUUID } from "expo-crypto";
import { useCallback } from "react";

/** Clerk wanted more than Apple gave it, so no account was made. */
const INCOMPLETE =
  "Leve couldn't finish setting up the account. Nothing was changed; try again later.";
const NO_ACCOUNT = "No Leve account uses this Apple ID, so there's nothing to delete.";

/** A problem whose message is already meant for people. */
export class AccountProblem extends Error {}

/** What to tell someone when signing in didn't work. */
export function signInProblem(error: unknown): string {
  if (error instanceof AccountProblem) return error.message;
  if (isClerkAPIResponseError(error)) {
    const first = error.errors[0];
    return first?.longMessage ?? first?.message ?? "Sign-in didn't work. Try again.";
  }
  return "Sign-in didn't work. Check the connection and try again.";
}

/**
 * Whether signing out failed only because the session is gone at Clerk already (ended there, say,
 * while this phone still listed it).
 */
function alreadySignedOut(error: unknown): boolean {
  return isClerkAPIResponseError(error) && (error.status === 401 || error.status === 404);
}

let answered = false;

/**
 * Whether Clerk has said since the app started if anyone is signed in. Its own `isLoaded` turns
 * false again from a sign-out until that is done, and stays so when the server fails it. Someone
 * may sign in by then, so what is on screen stays, as for nobody signed in.
 */
export function useAccountKnown(): boolean {
  const { isLoaded } = useAuth();
  if (isLoaded) answered = true;
  return answered;
}

/** For tests: as when the app starts. */
export function forgetAccountKnown(): void {
  answered = false;
}

/**
 * Ends whatever session Clerk still holds, to sign out or before a new sign-in. Even when it says
 * nobody is signed in: it keeps a session whose sign-out was lost to the network, and takes no other
 * sign-in until that is gone. Does nothing when there is none.
 */
export function useEndSession(): () => Promise<void> {
  const { signOut } = useAuth();
  return useCallback(async () => {
    try {
      await signOut();
    } catch (error) {
      if (!alreadySignedOut(error)) throw error;
    }
  }, [signOut]);
}

/**
 * Signs in with Apple through Clerk, ending any session there was first. `wanted` is asked once that
 * is done, which can take a while: Apple's sheet only comes up if the sign-in is still wanted.
 * Resolves to whether someone signed in; false when the sheet was dismissed. Throws when it didn't
 * work (see signInProblem).
 */
export function useAppleSignIn(): (wanted?: () => boolean) => Promise<boolean> {
  const endSession = useEndSession();
  const { startAppleAuthenticationFlow } = useSignInWithApple();
  return async (wanted = () => true) => {
    await endSession();
    if (!wanted()) return false;
    const { createdSessionId, setActive, signUp } = await startAppleAuthenticationFlow();
    if (!createdSessionId || !setActive) {
      if (signUp?.status === "missing_requirements") throw new AccountProblem(INCOMPLETE);
      return false;
    }
    await setActive({ session: createdSessionId });
    return true;
  };
}

/**
 * Signs in with Apple to the Leve account that already uses the Apple ID, and never makes one, as
 * useAppleSignIn does for an Apple ID without an account. Resolves to whether someone signed in;
 * false when the sheet was dismissed. Throws an AccountProblem when no account uses the Apple ID,
 * and otherwise when it didn't work (see signInProblem).
 */
export function useAppleSignInToExistingAccount(): () => Promise<boolean> {
  const endSession = useEndSession();
  const { isLoaded, signIn, setActive } = useSignIn();
  return async () => {
    if (!isLoaded || !signIn || !setActive) throw new Error("the sign-in service hasn't loaded");
    await endSession();
    let identityToken: string | null;
    try {
      ({ identityToken } = await signInAsync({ requestedScopes: [], nonce: randomUUID() }));
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "ERR_REQUEST_CANCELED") return false;
      throw error;
    }
    if (!identityToken) throw new Error("Apple gave no identity token");
    // A sign-in only: an Apple ID without an account comes back transferable, and nothing is made.
    const attempt = await signIn.create({ strategy: "oauth_token_apple", token: identityToken });
    if (attempt.firstFactorVerification.status === "transferable")
      throw new AccountProblem(NO_ACCOUNT);
    if (attempt.status !== "complete" || !attempt.createdSessionId)
      throw new Error(`the sign-in stopped at ${attempt.status}`);
    await setActive({ session: attempt.createdSessionId });
    return true;
  };
}
