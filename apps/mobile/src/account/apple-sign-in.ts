import { isClerkAPIResponseError, useAuth, type useClerk } from "@clerk/expo";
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

/**
 * The session Clerk holds, also when nobody counts as signed in: after a sign-out the network lost,
 * Clerk has no active session but still lists that one after a restart.
 */
export function heldClerkSession(clerk: ReturnType<typeof useClerk>): string | null {
  return clerk.session?.id ?? clerk.client?.lastActiveSessionId ?? null;
}

/** The sign-out that is running. Another one waits for it, so it can't end a sign-in made since. */
let ending: Promise<void> | null = null;

/**
 * Ends whatever session Clerk still holds, to sign out or before a new sign-in. Even when it says
 * nobody is signed in: it keeps a session whose sign-out was lost to the network, and takes no other
 * sign-in until that is gone. Does nothing when there is none.
 */
export function useEndSession(): () => Promise<void> {
  const { signOut } = useAuth();
  return useCallback(() => {
    ending ??= signOut()
      .catch((error: unknown) => {
        if (!alreadySignedOut(error)) throw error;
      })
      .finally(() => {
        ending = null;
      });
    return ending;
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
