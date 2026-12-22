import { createElement, type ReactNode, useSyncExternalStore } from "react";

// Node stand-in for @clerk/expo, its Apple sign-in and expo-apple-authentication in tests: the real
// modules need the phone's native code and Clerk's servers. Tests drive `clerk` directly.

type Flow = () => Promise<{ createdSessionId: string | null; signUp?: { status: string } }>;

/** As the real hooks do, components render again whenever Clerk's session changes. */
const listeners = new Set<() => void>();
let version = 0;
function changed() {
  version += 1;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const clerk = {
  /** Clerk says whether anyone is signed in. Not before it starts, nor from a sign-out until it is done. */
  loaded: true,
  /** A sign-out runs, or failed: Clerk doesn't say who is signed in, but takes a sign-in. */
  ending: false,
  signedIn: false,
  userId: "user_1",
  /** The active session, which a sign-in names. */
  sessionId: "sess_0",
  /** The session a sign-in to an existing account makes. */
  existingSessionId: "sess_1",
  /** Clerk hands out a token only once this settles: offline, it tries for minutes. */
  tokenHold: null as Promise<void> | null,
  /** Signed in, but Clerk can't hand out a token (it can't be reached). */
  noToken: false,
  email: undefined as string | undefined,
  /**
   * The signed-in user's own metadata, where earlier builds kept their consent; by default they
   * agreed to sync that way (see health-data-consent).
   */
  metadata: { healthDataConsent: { version: 1, givenAt: "2026-11-01T00:00:00.000Z" } } as Record<
    string,
    unknown
  >,
  /** The user's public metadata, which only the sync server writes (its copy of the consent). */
  publicMetadata: {} as Record<string, unknown>,
  /** What Clerk holds when it differs from the phone's copy (the server wrote it meanwhile). */
  server: null as { publicMetadata: Record<string, unknown> } | null,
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
  /** A Leve account uses the Apple ID that signs in, for a sign-in that never makes one. */
  appleAccount: true,
  /** What the Apple sheet answers when it signs in to Clerk (asked with a nonce). */
  signInSheet: (async () => ({ identityToken: "apple-identity" })) as () => Promise<{
    identityToken: string | null;
  }>,
  signOutFails: false,
  /** The server fails the sign-out, after which Clerk no longer says who is signed in. */
  signOutUnsure: false,
  /** Signing out is refused with this status, every time: the session is gone at Clerk. */
  signOutRefused: null as number | null,
  /**
   * The sign-out is lost to the network: Clerk says nobody is signed in, but keeps the session, and
   * takes no other sign-in until a sign-out gets through.
   */
  signOutLost: false,
  sessionKept: false,
  /** Signing out finishes only once this settles. */
  signOutHold: null as Promise<void> | null,
  providerProps: null as Record<string, unknown> | null,
  reset() {
    clerk.signOutFails = false;
    clerk.signOutUnsure = false;
    clerk.signOutRefused = null;
    clerk.signOutLost = false;
    clerk.sessionKept = false;
    clerk.signOutHold = null;
    clerk.providerProps = null;
    clerk.loaded = true;
    clerk.ending = false;
    clerk.signedIn = false;
    clerk.userId = "user_1";
    clerk.sessionId = "sess_0";
    clerk.existingSessionId = "sess_1";
    clerk.tokenHold = null;
    clerk.noToken = false;
    clerk.email = undefined;
    clerk.metadata = { healthDataConsent: { version: 1, givenAt: "2026-11-01T00:00:00.000Z" } };
    clerk.publicMetadata = {};
    clerk.server = null;
    clerk.userLoading = false;
    clerk.appleFlow = async () => ({ createdSessionId: "sess_1" });
    clerk.afterActivate = null;
    clerk.appleSheet = async () => ({
      authorizationCode: "apple-code",
      identityToken: `e30.${btoa(JSON.stringify({ aud: "app.leve.dev" }))}.sig`,
    });
    clerk.appleAccount = true;
    clerk.signInSheet = async () => ({ identityToken: "apple-identity" });
    clerk.calls = [];
  },
};

export class ClerkAPIResponseError extends Error {
  constructor(
    public errors: { message: string; longMessage?: string }[],
    public status = 422,
  ) {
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

/** What Apple's sign-in meets while Clerk keeps an old session: no network, or a refusal. */
function refuseWhileKept() {
  if (!clerk.sessionKept) return;
  if (clerk.signOutLost) throw new TypeError("Network request failed");
  throw new ClerkAPIResponseError([{ message: "You're already signed in." }]);
}

async function setActive({ session }: { session: string }) {
  clerk.calls.push(`setActive ${session}`);
  clerk.signedIn = true;
  clerk.sessionId = session;
  clerk.loaded = true;
  clerk.ending = false;
  changed();
  await clerk.afterActivate?.();
}

export function useAuth() {
  useSyncExternalStore(subscribe, () => version);
  return {
    isLoaded: clerk.loaded,
    isSignedIn: clerk.loaded && clerk.signedIn,
    userId: clerk.loaded && clerk.signedIn ? clerk.userId : null,
    sessionId: clerk.loaded && clerk.signedIn ? clerk.sessionId : null,
    getToken: async (_options?: { skipCache?: boolean }) => {
      await clerk.tokenHold;
      return clerk.signedIn && !clerk.noToken ? `token-${clerk.userId}` : null;
    },
    signOut: async () => {
      // With no session left to end, Clerk asks nothing and answers at once.
      if (!clerk.signedIn && !clerk.sessionKept) return;
      clerk.calls.push("signOut");
      if (clerk.signOutFails) throw new TypeError("Network request failed");
      // As the real one: until the request is answered, nobody knows who is signed in.
      clerk.loaded = false;
      clerk.ending = true;
      changed();
      await clerk.signOutHold;
      if (clerk.signOutUnsure) throw new Error("the server failed");
      if (clerk.signOutRefused !== null) {
        // 401 and 404: the session is gone there, and no longer in the way of a sign-in.
        if (clerk.signOutRefused < 500) clerk.sessionKept = false;
        throw new ClerkAPIResponseError([{ message: "Signed out" }], clerk.signOutRefused);
      }
      clerk.sessionKept = clerk.signOutLost;
      clerk.loaded = true;
      clerk.ending = false;
      clerk.signedIn = false;
      changed();
    },
  };
}

/** The Clerk instance: the active session and its user, read when asked. */
export function useClerk() {
  return {
    get user() {
      return clerk.loaded && clerk.signedIn ? { id: clerk.userId } : null;
    },
    get session() {
      return clerk.loaded && clerk.signedIn ? { id: clerk.sessionId } : null;
    },
    get client() {
      return { lastActiveSessionId: clerk.signedIn || clerk.sessionKept ? clerk.sessionId : null };
    },
  };
}

export function useUser() {
  if (!clerk.signedIn || clerk.userLoading) return { user: clerk.signedIn ? undefined : null };
  return { user: clerkUser() };
}

/**
 * The phone's copy of the user. Clerk itself holds `clerk.server` when that is set, which reloading
 * fetches.
 */
function clerkUser(): {
  unsafeMetadata: Record<string, unknown>;
  publicMetadata: Record<string, unknown>;
  reload(): Promise<ReturnType<typeof clerkUser>>;
} {
  return {
    ...(clerk.email ? { primaryEmailAddress: { emailAddress: clerk.email } } : {}),
    unsafeMetadata: clerk.metadata,
    publicMetadata: clerk.publicMetadata,
    reload: async () => {
      clerk.calls.push("reload user");
      if (clerk.server) {
        clerk.publicMetadata = clerk.server.publicMetadata;
        clerk.server = null;
      }
      return clerkUser();
    },
  };
}

export function useSignInWithApple() {
  return {
    startAppleAuthenticationFlow: async () => {
      clerk.calls.push("apple");
      refuseWhileKept();
      const { createdSessionId, signUp } = await clerk.appleFlow();
      return {
        createdSessionId,
        signUp,
        setActive,
      };
    },
  };
}

export async function signInAsync(options: { requestedScopes: unknown[]; nonce?: string }) {
  // A sign-in to Clerk sends Apple a nonce; the deletion's confirmation asks for a code alone.
  if (options.nonce) {
    clerk.calls.push("apple sign-in");
    return clerk.signInSheet();
  }
  clerk.calls.push("apple sheet");
  return clerk.appleSheet();
}

/** Clerk's sign-in resource (from @clerk/expo/legacy): Apple's token signs in to an account. */
export function useSignIn() {
  return {
    isLoaded: clerk.loaded || clerk.ending,
    signIn: {
      create: async ({ strategy, token }: { strategy: string; token: string }) => {
        clerk.calls.push(`clerk sign-in ${strategy}`);
        refuseWhileKept();
        if (token !== "apple-identity") throw new ClerkAPIResponseError([{ message: "bad token" }]);
        return clerk.appleAccount
          ? {
              status: "complete",
              createdSessionId: clerk.existingSessionId,
              firstFactorVerification: { status: "verified" },
            }
          : {
              status: "needs_identifier",
              createdSessionId: null,
              firstFactorVerification: { status: "transferable" },
            };
      },
    },
    setActive,
  };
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
