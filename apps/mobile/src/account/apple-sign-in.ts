import { isClerkAPIResponseError } from "@clerk/expo";
import { useSignInWithApple } from "@clerk/expo/apple";
import { useSignIn } from "@clerk/expo/legacy";
import { signInAsync } from "expo-apple-authentication";
import { randomUUID } from "expo-crypto";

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
export function alreadySignedOut(error: unknown): boolean {
  return isClerkAPIResponseError(error) && (error.status === 401 || error.status === 404);
}

/**
 * Signs in with Apple through Clerk. Resolves to whether someone signed in; false when the sheet was
 * dismissed. Throws when it didn't work (see signInProblem).
 */
export function useAppleSignIn(): () => Promise<boolean> {
  const { startAppleAuthenticationFlow } = useSignInWithApple();
  return async () => {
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
  const { isLoaded, signIn, setActive } = useSignIn();
  return async () => {
    if (!isLoaded || !signIn || !setActive) throw new Error("the sign-in service hasn't loaded");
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
