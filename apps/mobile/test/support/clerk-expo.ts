import { createElement, type ReactNode } from "react";

// Node stand-in for @clerk/expo, its Apple sign-in and expo-apple-authentication in tests: the real
// modules need the phone's native code and Clerk's servers. Tests drive `clerk` directly.

type Flow = () => Promise<{ createdSessionId: string | null; signUp?: { status: string } }>;

export const clerk = {
  loaded: true,
  signedIn: false,
  userId: "user_1",
  /** Signed in, but Clerk can't hand out a token (it can't be reached). */
  noToken: false,
  email: undefined as string | undefined,
  /** The signed-in user's metadata; by default they agreed to sync (see health-data-consent). */
  metadata: { healthDataConsent: { version: 1, givenAt: "2026-11-01T00:00:00.000Z" } } as Record<
    string,
    unknown
  >,
  /** Clerk can't be reached to update the user. */
  updateFails: false,
  /** What Clerk holds when it differs from the phone's copy (another phone answered meanwhile). */
  server: null as Record<string, unknown> | null,
  /** Clerk hasn't loaded the user yet. */
  userLoading: false,
  /** What tapping Sign in with Apple does; by default it signs in as someone. */
  appleFlow: (async () => ({ createdSessionId: "sess_1" })) as Flow,
  /** Let a test hold the destination save after Clerk publishes the new active session. */
  afterActivate: null as (() => Promise<void>) | null,
  calls: [] as string[],
  /** What the bare Apple sheet (expo-apple-authentication's signInAsync) answers. */
  appleSheet: (async () => ({
    authorizationCode: "apple-code",
    identityToken: `e30.${btoa(JSON.stringify({ aud: "app.leve.dev" }))}.sig`,
  })) as () => Promise<{ authorizationCode: string | null; identityToken?: string | null }>,
  signOutFails: false,
  providerProps: null as Record<string, unknown> | null,
  reset() {
    clerk.signOutFails = false;
    clerk.providerProps = null;
    clerk.loaded = true;
    clerk.signedIn = false;
    clerk.userId = "user_1";
    clerk.noToken = false;
    clerk.email = undefined;
    clerk.metadata = { healthDataConsent: { version: 1, givenAt: "2026-11-01T00:00:00.000Z" } };
    clerk.updateFails = false;
    clerk.server = null;
    clerk.userLoading = false;
    clerk.appleFlow = async () => ({ createdSessionId: "sess_1" });
    clerk.afterActivate = null;
    clerk.appleSheet = async () => ({
      authorizationCode: "apple-code",
      identityToken: `e30.${btoa(JSON.stringify({ aud: "app.leve.dev" }))}.sig`,
    });
    clerk.calls = [];
  },
};

export class ClerkAPIResponseError extends Error {
  constructor(public errors: { message: string; longMessage?: string }[]) {
    super(errors[0]?.message);
  }
}
export const isClerkAPIResponseError = (error: unknown): error is ClerkAPIResponseError =>
  error instanceof ClerkAPIResponseError;

export const ClerkProvider = ({ children, ...props }: { children: ReactNode }) => {
  clerk.providerProps = props;
  return children;
};
export const tokenCache = { name: "tokenCache" };
export const resourceCache = () => ({ name: "resourceCache" });

export function useAuth() {
  return {
    isLoaded: clerk.loaded,
    isSignedIn: clerk.loaded && clerk.signedIn,
    userId: clerk.loaded && clerk.signedIn ? clerk.userId : null,
    getToken: async (_options?: { skipCache?: boolean }) =>
      clerk.signedIn && !clerk.noToken ? `token-${clerk.userId}` : null,
    signOut: async () => {
      clerk.calls.push("signOut");
      if (clerk.signOutFails) throw new TypeError("Network request failed");
      clerk.signedIn = false;
    },
  };
}

export function useUser() {
  if (!clerk.signedIn || clerk.userLoading) return { user: clerk.signedIn ? undefined : null };
  return { user: clerkUser(clerk.metadata) };
}

/** A copy of the user holding `metadata`; Clerk itself holds `clerk.server` when that is set. */
function clerkUser(metadata: Record<string, unknown>): {
  unsafeMetadata: Record<string, unknown>;
  reload(): Promise<ReturnType<typeof clerkUser>>;
  update(params: { unsafeMetadata: Record<string, unknown> }): Promise<void>;
} {
  return {
    ...(clerk.email ? { primaryEmailAddress: { emailAddress: clerk.email } } : {}),
    unsafeMetadata: metadata,
    reload: async () => {
      clerk.calls.push("reload user");
      if (clerk.updateFails) throw new TypeError("Network request failed");
      return clerkUser(clerk.server ?? clerk.metadata);
    },
    update: async ({ unsafeMetadata }) => {
      clerk.calls.push("update user");
      if (clerk.updateFails) throw new TypeError("Network request failed");
      clerk.metadata = unsafeMetadata;
      clerk.server = null;
    },
  };
}

export function useSignInWithApple() {
  return {
    startAppleAuthenticationFlow: async () => {
      clerk.calls.push("apple");
      const { createdSessionId, signUp } = await clerk.appleFlow();
      return {
        createdSessionId,
        signUp,
        setActive: async ({ session }: { session: string }) => {
          clerk.calls.push(`setActive ${session}`);
          clerk.signedIn = true;
          await clerk.afterActivate?.();
        },
      };
    },
  };
}

export async function signInAsync(_options: { requestedScopes: unknown[] }) {
  clerk.calls.push("apple sheet");
  return clerk.appleSheet();
}

export const AppleAuthenticationButtonType = { SIGN_IN: 0 };
export const AppleAuthenticationButtonStyle = { WHITE: 0, BLACK: 2 };
export function AppleAuthenticationButton({
  onPress,
  buttonStyle,
}: {
  onPress: () => void;
  buttonStyle: number;
}) {
  return createElement(
    "button",
    { type: "button", onClick: onPress, "data-style": buttonStyle === 2 ? "black" : "white" },
    "Sign in with Apple",
  );
}
