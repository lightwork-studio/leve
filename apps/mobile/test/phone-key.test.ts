// @vitest-environment happy-dom
/// <reference lib="dom" />
import { act, createElement as h, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  accountDeletionState,
  forgetAccountDeletionStates,
} from "../src/account/account-deletion.ts";
import { forgetAccountKnown } from "../src/account/account-known.ts";
import { forgetDevicePreferences } from "../src/data/device-preference-store.ts";
import {
  chooseBuiltInServer,
  chooseOwnServer,
  forgetServerChoice,
} from "../src/sync/own-server-store.ts";
import { forgetCachedPhoneKey, keepPhoneKey, readPhoneKey } from "../src/sync/phone-key.ts";
import { PHONE_KEY_RETRY_MS, SyncHost } from "../src/sync/sync-host.tsx";
import { useSyncNote } from "../src/sync/sync-note.tsx";
import {
  accountBeingDeleted,
  setAccountBeingDeleted,
  setSyncPaused,
  signedOutOnPurpose,
} from "../src/sync/sync-preferences.ts";
import { SyncServerSection } from "../src/sync/sync-server-section.tsx";
import type { SyncSessionOptions, SyncStatus } from "../src/sync/sync-session.ts";
import { clerk } from "./support/clerk-expo.ts";
import { files } from "./support/expo-file-system.ts";
import { keychain } from "./support/expo-secure-store.ts";

/* A phone trades its Clerk session for a key of its own and syncs with that until it signs out. */

const SERVER = "https://sync.leve.example";
const offered = vi.hoisted(() => ({ own: true }));
vi.mock("../src/account/clerk-key.ts", () => ({ clerkPublishableKey: "pk_test_x" }));
vi.mock("../src/sync/sync-config.ts", () => ({
  syncServerUrl: "https://sync.leve.example",
  builtInServerConfigured: () => true,
  leveSyncAvailable: () => true,
  ownServerAvailable: () => offered.own,
  syncEnabled: () => true,
}));
const sessions = vi.hoisted(() => ({
  created: [] as {
    options: SyncSessionOptions;
    stopped: boolean;
    report(status: Partial<SyncStatus>): void;
  }[],
}));
vi.mock("../src/sync/sync-session.ts", () => ({
  unsyncedChanges: () => 0,
  SyncSession: class {
    entry: (typeof sessions.created)[number];
    constructor(options: SyncSessionOptions) {
      this.entry = {
        options,
        stopped: false,
        report: (status) =>
          options.onStatus({ prompt: null, lastSynced: null, failingSince: null, ...status }),
      };
      sessions.created.push(this.entry);
    }
    start() {}
    stop() {
      this.entry.stopped = true;
    }
    setForeground() {}
    nudge() {}
    retry() {}
    consentGiven() {}
  },
}));
const route = vi.hoisted(() => ({ path: "/settings" }));
vi.mock("expo-router", () => ({
  router: { push: () => {} },
  usePathname: () => route.path,
  useGlobalSearchParams: () => ({}),
}));
vi.mock("react-native", () => vi.importActual("react-native-web"));
const bound = vi.hoisted(() => ({ server: null as string | null, account: null as string | null }));
const store = {
  syncState: () => bound,
  activeWorkout: () => null,
  forgetAccount: () => Object.assign(bound, { server: null, account: null }),
};
vi.mock("../src/data/app-data.tsx", () => ({
  useAppData: () => ({ store, change: (fn: (s: typeof store) => unknown) => fn(store) }),
}));
vi.mock("../src/data/conflicts.ts", () => ({ conflicts: () => [] }));
vi.mock("../src/ui/haptics.ts", () => ({
  haptic: { tap: () => {}, select: () => {}, warning: () => {}, success: () => {} },
}));
const said = vi.hoisted(() => [] as string[]);
vi.mock("../src/ui/focus.ts", () => ({ announce: (text: string) => said.push(text) }));
vi.mock("react-native-reanimated", () => ({
  default: {
    createAnimatedComponent: (component: unknown) => component,
    View: ({ children }: { children?: ReactNode }) => children ?? null,
  },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: number) => ({ value }),
  withTiming: (value: number) => value,
  withSpring: (value: number) => value,
  withSequence: (...values: number[]) => values.at(-1),
  useReducedMotion: () => false,
  interpolateColor: () => "#000",
}));
vi.mock("react-native-svg", () => ({
  default: "svg",
  Path: "path",
  Circle: "circle",
  Line: "line",
  Polyline: "polyline",
  Rect: "rect",
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("../src/ui/enter.tsx", () => ({
  Enter: ({ children, ...props }: { children?: ReactNode; role?: string }) =>
    h("div", { role: props.role }, children),
}));
vi.mock("../src/ui/motion.ts", () => ({
  emphasised: undefined,
  pressScale: 1,
  spring: {},
  fade: undefined,
}));

const ADD = "/account/phones/add";
const LIST = "/account/phones/list";
const SIGN_OUT = "/account/phones/sign-out";
const DELETE = "/account/delete";

/** What reached the server, and how it answers each endpoint: "offline" for no answer at all. */
let requests: { path: string; bearer: string; body: Record<string, unknown> }[];
type Answer = Response | "offline" | Promise<Response>;
let answers: Record<string, (bearer: string) => Answer>;
let keysGiven: number;
const key = (n: number, account = "user_1") => `leve1.${account}.phone${n}.${"s".repeat(43)}`;
const giveKey = (bearer: string) => {
  keysGiven += 1;
  const account = bearer.replace("token-", "");
  return Response.json({ account, phone: `phone${keysGiven}`, key: key(keysGiven, account) });
};
const to = (path: string) => requests.filter((request) => request.path === path);

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  keychain.reset();
  forgetServerChoice();
  forgetCachedPhoneKey();
  files.clear();
  forgetDevicePreferences();
  clerk.reset();
  clerk.signedIn = true;
  clerk.email = "alice@example.net";
  clerk.existingSessionId = "sess_delete";
  let signIns = 0;
  clerk.appleFlow = async () => ({ createdSessionId: `sess_${++signIns}` });
  forgetAccountKnown();
  forgetAccountDeletionStates();
  setAccountBeingDeleted(null);
  Object.assign(bound, { server: SERVER, account: "user_1" });
  route.path = "/settings";
  offered.own = true;
  sessions.created.length = 0;
  requests = [];
  keysGiven = 0;
  answers = {
    [ADD]: giveKey,
    [SIGN_OUT]: () => Response.json({ signedOut: true }),
    [DELETE]: () => Response.json({ deleted: true }),
  };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const path = url.replace(SERVER, "");
    if (!answers[path]) return new Response(null, { status: 503 });
    const bearer = String(new Headers(init?.headers).get("authorization")).replace("Bearer ", "");
    requests.push({ path, bearer, body: JSON.parse(String(init?.body)) });
    const answer = await answers[path](bearer);
    if (answer === "offline") throw new TypeError("Network request failed");
    return answer;
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const Note = () => h("output", null, useSyncNote()?.message ?? "");
const settle = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 5)));
async function render() {
  await act(() => root.render(h("div", null, h(SyncHost), h(Note), h(SyncServerSection))));
  await settle();
}
/** Closes the app and opens it again: only what was saved is left. */
async function reopen() {
  await act(() => root.unmount());
  forgetCachedPhoneKey();
  forgetServerChoice();
  forgetDevicePreferences();
  forgetAccountKnown();
  forgetAccountDeletionStates();
  sessions.created.length = 0;
  root = createRoot(host);
  await render();
}
const screen = () => document.body.textContent ?? "";
async function tap(label: string, within: ParentNode = document) {
  const buttons = [...within.querySelectorAll<HTMLElement>("button, [role=button]")];
  const target =
    buttons.find((b) => b.textContent?.trim() === label) ??
    buttons.find((b) => b.textContent?.includes(label));
  if (!target) throw Error(`Missing ${label}`);
  await act(async () => target.click());
  await settle();
}
const dialog = () => {
  const open = document.querySelector<HTMLElement>("[role=dialog]");
  if (!open) throw Error("Missing the dialog");
  return open;
};
const running = () => sessions.created.filter(({ stopped }) => !stopped);
const token = () => running()[0]?.options.token(false);

it("trades the Clerk session for a key, signs out of Clerk and syncs on with the key", async () => {
  await render();
  expect(requests).toEqual([
    {
      path: ADD,
      bearer: "token-user_1",
      body: { name: "Alice's iPhone", model: "iPhone 17 Pro" },
    },
  ]);
  expect(clerk.signedIn).toBe(false);
  // Neither moved to another phone in a backup nor readable before the first unlock.
  const kept = keychain.items.get("sync.phoneKey");
  expect(kept?.options?.keychainAccessible).toBe("AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY");
  expect(sessions.created).toHaveLength(1);
  expect(await token()).toBe(key(1));
  expect(screen()).toContain("Sync on");
  expect(screen()).toContain("alice@example.net");
  expect(screen()).not.toContain("Sign in again");

  // Weeks later, with nothing left at Clerk and before it even answers.
  clerk.loaded = false;
  await reopen();
  expect(await token()).toBe(key(1));
  expect(screen()).toContain("Sync on");
  expect(screen()).toContain("alice@example.net");
  expect(to(ADD)).toHaveLength(1);
});

it("asks for no key before the person agreed to keep workouts on the server", async () => {
  clerk.metadata = {};
  await render();
  expect(requests).toEqual([]);
  expect(clerk.signedIn).toBe(true);
  answers["/account/consent"] = () => Response.json({});
  route.path = "/";
  await render();
  await tap("Agree and sync");
  expect(requests.map(({ path }) => path)).toEqual(["/account/consent", ADD]);
  // Nobody can ask Clerk any more, and the question doesn't come back.
  await reopen();
  expect(await token()).toBe(key(1));
  expect(screen()).not.toContain("consent first");
});

it("goes on with the Clerk session while the server gives no key, and asks again", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  for (const refusal of [
    () => "offline" as const,
    () => Response.json({ error: { code: "unavailable" } }, { status: 503 }),
    // A server from before phones had keys, and something that isn't Leve's.
    () => Response.json({ error: { code: "invalid_request" } }, { status: 400 }),
    () => Response.json({ account: "user_1", phone: "p", key: "eyJ.not.ours" }),
  ]) {
    answers[ADD] = refusal;
    const before = to(ADD).length;
    await act(() => vi.advanceTimersByTimeAsync(PHONE_KEY_RETRY_MS));
    await render();
    expect(to(ADD).length).toBeGreaterThanOrEqual(before);
    expect(clerk.signedIn).toBe(true);
    expect(await token()).toBe("token-user_1");
    expect(screen()).toContain("Sync on");
    expect(readPhoneKey()).toBeNull();
  }
  answers[ADD] = giveKey;
  await act(() => vi.advanceTimersByTimeAsync(PHONE_KEY_RETRY_MS));
  expect(await token()).toBe(key(1));
  expect(sessions.created).toHaveLength(1);
  // It has one now: no more asking.
  const asked = to(ADD).length;
  await act(() => vi.advanceTimersByTimeAsync(3 * PHONE_KEY_RETRY_MS));
  expect(to(ADD)).toHaveLength(asked);
});

it("keeps the Clerk session when the keychain doesn't take the key", async () => {
  keychain.failWrites = true;
  await render();
  expect(to(ADD)).toHaveLength(1);
  expect(clerk.signedIn).toBe(true);
  expect(await token()).toBe("token-user_1");
});

it("waits, and asks nothing, while the keychain can't be read", async () => {
  route.path = "/";
  await render();
  // The choice of server is known already; the key isn't.
  forgetCachedPhoneKey();
  keychain.failReads = true;
  clerk.signedIn = true;
  clerk.sessionId = "sess_other";
  await render();
  expect(running()).toEqual([]);
  expect(screen()).not.toContain("Sign in again");
  expect(to(ADD)).toHaveLength(1);

  keychain.failReads = false;
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await settle();
  expect(await token()).toBe(key(1));
  expect(to(ADD)).toHaveLength(1);
});

it("doesn't sign in with a Clerk session that was traded already", async () => {
  // Ending it at Clerk fails, so Clerk goes on listing it.
  clerk.signOutFails = true;
  await render();
  expect(clerk.signedIn).toBe(true);
  expect(await token()).toBe(key(1));

  await tap("Change destination");
  await tap("On this iPhone", dialog());
  await tap("Turn sync off", dialog());
  expect(to(SIGN_OUT)).toEqual([{ path: SIGN_OUT, bearer: key(1), body: { phone: "phone1" } }]);
  expect(readPhoneKey()).toBeNull();
  await reopen();
  expect(screen()).toContain("Sync off");
  expect(screen()).not.toContain("Signing out of Leve");
  expect(screen()).not.toContain("Leve couldn't sign out.");
  expect(running()).toEqual([]);
  expect(to(ADD)).toHaveLength(1);
});

it("isn't signed out until the server says so", async () => {
  await render();
  answers[SIGN_OUT] = () => "offline";
  await tap("Change destination");
  await tap("On this iPhone", dialog());
  await tap("Turn sync off", dialog());
  // Sync is off at once. The key would still open the account, so it isn't called signed out.
  expect(running()).toEqual([]);
  expect(screen()).toContain("Leve couldn't sign out.");
  expect(readPhoneKey()?.key).toBe(key(1));

  answers[SIGN_OUT] = () => Response.json({}, { status: 503 });
  await tap("Retry Leve sign-out");
  expect(readPhoneKey()?.key).toBe(key(1));

  answers[SIGN_OUT] = () => Response.json({ signedOut: true });
  await tap("Retry Leve sign-out");
  expect(readPhoneKey()).toBeNull();
  expect(screen()).not.toContain("Leve couldn't sign out.");
  expect([...keychain.items.values()].some(({ value }) => value.includes(key(1)))).toBe(false);
});

it("counts as signed out when the server had signed the phone out, or deleted the account", async () => {
  for (const status of [401, 410]) {
    clerk.signedIn = true;
    clerk.sessionId = `sess_${status}`;
    await act(async () => {
      chooseBuiltInServer();
      setSyncPaused(false);
    });
    await reopen();
    expect(readPhoneKey()).not.toBeNull();
    answers[SIGN_OUT] = () => Response.json({ error: {} }, { status });
    await tap("Change destination");
    await tap("On this iPhone", dialog());
    await tap("Turn sync off", dialog());
    expect(readPhoneKey()).toBeNull();
  }
});

it("asks to sign in again once the phone was signed out elsewhere, and gets a new key", async () => {
  route.path = "/";
  await render();
  await act(async () => running()[0]?.report({ prompt: { kind: "sign_in" } }));
  expect(screen()).toContain("Sign in again");
  // Already signed out there: the server says so to the old key.
  answers[SIGN_OUT] = () => Response.json({ error: {} }, { status: 401 });
  await tap("Sign in with Apple", dialog());
  expect(to(ADD)).toHaveLength(2);
  expect(await token()).toBe(key(2));
  expect(clerk.signedIn).toBe(false);
  expect(screen()).not.toContain("Sign in again");
  expect(signedOutOnPurpose()).toBe(false);
});

it("lets the person sign out, sign in or delete while Clerk can't be reached for a token", async () => {
  // Clerk tries for minutes, and the key can only be asked for with a token.
  let reach = () => {};
  clerk.tokenHold = new Promise((resolve) => {
    reach = resolve;
  });
  await render();
  expect(to(ADD)).toEqual([]);
  await tap("Change destination");
  await tap("On this iPhone", dialog());
  await tap("Turn sync off", dialog());
  expect(clerk.signedIn).toBe(false);
  expect(screen()).not.toContain("Signing out of Leve");
  await tap("Delete my Leve account");
  await tap("Delete account", dialog());
  expect(clerk.calls).toContain("apple sheet");
  // The trade that waited all along finds nobody signed in.
  await act(async () => reach());
  await settle();
  expect(screen()).toContain("Your Leve account is deleted.");
  expect(to(ADD)).toEqual([]);
});

it("stays signed out when the network lost the sign-out and the phone had no key yet", async () => {
  answers[ADD] = () => "offline";
  route.path = "/";
  Object.assign(bound, { server: SERVER, account: "user_other" });
  await render();
  await act(async () => running()[0]?.report({ prompt: { kind: "switch", reason: "account" } }));
  clerk.signOutLost = true;
  await tap("Keep them and sign out", dialog());
  expect(clerk.signedIn).toBe(false);
  expect(signedOutOnPurpose()).toBe(true);

  // After a restart, Clerk lists the session again.
  clerk.signedIn = true;
  clerk.signOutLost = false;
  answers[ADD] = giveKey;
  await reopen();
  expect(running()).toEqual([]);
  expect(readPhoneKey()).toBeNull();
  expect(clerk.signedIn).toBe(false);
});

it("ends a sign-in for deleting the account that was left over", async () => {
  await render();
  answers[DELETE] = () => "offline";
  clerk.signOutFails = true;
  await tap("Delete account");
  await tap("Delete account", dialog());
  expect(clerk.signedIn).toBe(true);
  clerk.signOutFails = false;
  await reopen();
  expect(clerk.signedIn).toBe(false);
  expect(await token()).toBe(key(1));
});

it("stays signed out of a leftover session whose end the network had lost before", async () => {
  route.path = "/settings";
  await render();
  // Signing in to delete comes to nothing, and ending that sign-in is lost.
  answers[DELETE] = () => "offline";
  clerk.signOutLost = true;
  await tap("Delete account");
  await tap("Delete account", dialog());
  expect(clerk.sessionKept).toBe(true);
  route.path = "/";
  await render();
  await act(async () => running()[0]?.report({ prompt: { kind: "switch", reason: "account" } }));
  await tap("Keep them and sign out", dialog());
  expect(readPhoneKey()).toBeNull();

  clerk.signedIn = true;
  clerk.signOutLost = false;
  await reopen();
  expect(running()).toEqual([]);
  expect(readPhoneKey()).toBeNull();
  expect(clerk.signedIn).toBe(false);
});

it("is signed out once the server said so, however long Clerk takes", async () => {
  await render();
  clerk.signedIn = true;
  clerk.sessionId = "sess_left";
  let answer = () => {};
  clerk.signOutHold = new Promise((resolve) => {
    answer = resolve;
  });
  await tap("Change destination");
  await tap("On this iPhone", dialog());
  await tap("Turn sync off", dialog());
  expect(readPhoneKey()).toBeNull();
  expect(screen()).not.toContain("Signing out of Leve");
  await act(async () => answer());
  await settle();
  expect(clerk.signedIn).toBe(false);
});

it("says to try again, not to sign in, when the server refuses the sign-in for deleting", async () => {
  await render();
  answers[DELETE] = () => Response.json({}, { status: 401 });
  await tap("Delete account");
  await tap("Delete account", dialog());
  expect(screen()).toContain("Leve couldn't confirm your sign-in. Try again.");
  expect(await token()).toBe(key(1));
});

it("gets its key also while sync is paused", async () => {
  setSyncPaused(true);
  await render();
  expect(running()).toEqual([]);
  expect(readPhoneKey()?.key).toBe(key(1));
  await tap("Resume sync");
  expect(await token()).toBe(key(1));
});

/** Holds the server's answer to `path` until the returned function is called. */
function hold(path: string) {
  let give = (_answer: Response) => {};
  answers[path] = () =>
    new Promise<Response>((resolve) => {
      give = resolve;
    });
  return async (answer: Response) => {
    await act(async () => give(answer));
    await settle();
  };
}

it.each(["works", "fails"])(
  "signs a key out again that arrives while the person signs out (Clerk's %s)",
  async (ending) => {
    clerk.signOutFails = ending === "fails";
    const give = hold(ADD);
    await render();
    expect(to(ADD)).toHaveLength(1);
    await tap("Change destination");
    await tap("On this iPhone", dialog());
    await tap("Turn sync off", dialog());
    expect(running()).toEqual([]);
    await give(giveKey("token-user_1"));
    expect(to(SIGN_OUT)).toEqual([{ path: SIGN_OUT, bearer: key(1), body: { phone: "phone1" } }]);
    expect(readPhoneKey()).toBeNull();
    expect(screen()).not.toContain("Leve couldn't sign out.");
  },
);

it("keeps no key for a Clerk session that ended before the server answered", async () => {
  const give = hold(ADD);
  await render();
  clerk.signedIn = false;
  await give(giveKey("token-user_1"));
  expect(readPhoneKey()).toBeNull();
  expect(to(SIGN_OUT)).toEqual([{ path: SIGN_OUT, bearer: key(1), body: { phone: "phone1" } }]);
});

it.each(["before", "during"])(
  "asks for no key while deleting has the Clerk session (due %s it)",
  async (due) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    let reach = () => {};
    if (due === "during") answers[ADD] = () => Response.json({}, { status: 503 });
    else {
      // The phone is waiting for Clerk's token to ask with.
      clerk.tokenHold = new Promise((resolve) => {
        reach = resolve;
      });
    }
    await render();
    const asked = to(ADD).length;
    answers[ADD] = giveKey;
    let confirm = () => {};
    const sheet = clerk.appleSheet;
    clerk.appleSheet = async () => {
      await new Promise<void>((resolve) => {
        confirm = resolve;
      });
      return sheet();
    };
    await tap("Delete account");
    await tap("Delete account", dialog());
    reach();
    await act(() => vi.advanceTimersByTimeAsync(PHONE_KEY_RETRY_MS));
    await settle();
    expect(to(ADD)).toHaveLength(asked);
    await act(async () => confirm());
    await settle();
    expect(to(DELETE).map(({ bearer }) => bearer)).toEqual(["token-user_1"]);
    expect(screen()).toContain("Your Leve account is deleted.");
    expect(to(ADD)).toHaveLength(asked);
    expect(readPhoneKey()).toBeNull();
  },
);

it("never sends a key to a server that didn't give it", async () => {
  await render();
  const kept = keychain.items.get("sync.phoneKey");
  if (!kept) throw Error("Missing the key");
  kept.value = kept.value.replace(SERVER, "https://sync.before.example");
  await reopen();
  expect(running()).toEqual([]);
  await tap("Sign in with Apple", dialog());
  expect(await token()).toBe(key(2));
  expect(requests.filter(({ bearer }) => bearer.startsWith("leve1."))).toEqual([]);
});

it("keeps the key while the phone syncs with a paired server, and signs out of it there", async () => {
  await render();
  await act(async () =>
    chooseOwnServer({ server: "https://home.example", account: "a", device: "d", token: "t" }),
  );
  await settle();
  expect(await token()).toBe("t");
  expect(screen()).toContain("Idle");
  answers[SIGN_OUT] = () => "offline";
  await tap("Sign out of Leve");
  await tap("Sign out of Leve", dialog());
  expect(screen()).toContain("Signing out didn't work.");
  expect(readPhoneKey()?.key).toBe(key(1));
  answers[SIGN_OUT] = () => Response.json({ signedOut: true });
  await tap("Sign out of Leve", dialog());
  expect(readPhoneKey()).toBeNull();
  expect(screen()).not.toContain("Idle");
});

it("signs in with Apple to delete the account, and never sends the key for it", async () => {
  await render();
  clerk.calls = [];
  await tap("Delete account");
  expect(dialog().textContent).toContain("Apple asks you to sign in, then to confirm.");
  await tap("Delete account", dialog());
  expect(clerk.calls).toEqual([
    "apple sign-in",
    "clerk sign-in oauth_token_apple",
    "setActive sess_delete",
    "apple sheet",
    "signOut",
  ]);
  expect(to(DELETE).map(({ bearer }) => bearer)).toEqual(["token-user_1"]);
  expect(readPhoneKey()).toBeNull();
  expect(clerk.signedIn).toBe(false);
  expect(bound.account).toBeNull();
  expect(running()).toEqual([]);
  expect(screen()).toContain("Your Leve account is deleted.");
  expect(to(ADD)).toHaveLength(1);
});

it("deletes nothing, and syncs on, when Apple signs in to another account or the person stops", async () => {
  await render();
  const asked = async () => {
    await tap("Delete account");
    await tap("Delete account", dialog());
    expect(to(DELETE)).toEqual([]);
    expect(clerk.signedIn).toBe(false);
    expect(readPhoneKey()?.key).toBe(key(1));
    expect(accountDeletionState("user_1")).toBeNull();
    expect(await token()).toBe(key(1));
  };
  clerk.userId = "user_2";
  await asked();
  expect(screen()).toContain("Try again with the Apple ID you use for Leve.");
  clerk.userId = "user_1";
  clerk.appleSheet = async () => {
    throw Object.assign(new Error("dismissed"), { code: "ERR_REQUEST_CANCELED" });
  };
  await asked();
  clerk.appleAccount = false;
  await asked();
  expect(screen()).toContain("No Leve account uses this Apple ID");
  // None of these sign-ins got the phone another key.
  expect(to(ADD)).toHaveLength(1);
});

it("keeps another account's data its own when the signed-in account is deleted", async () => {
  // This phone asked to delete user_1, whose workouts it holds, and never heard back.
  setAccountBeingDeleted("user_1");
  clerk.userId = "user_2";
  await render();
  expect(readPhoneKey()?.account).toBe("user_2");
  await tap("Delete account");
  await tap("Delete account", dialog());
  expect(to(DELETE).map(({ bearer }) => bearer)).toEqual(["token-user_2"]);
  expect(accountDeletionState("user_2")).toBe("deleted");
  expect(readPhoneKey()).toBeNull();
  await reopen();
  expect(running()).toEqual([]);
  expect(bound.account).toBe("user_1");
  expect(accountBeingDeleted()).toBe("user_1");
});

it("keeps syncing with the key when deleting didn't work", async () => {
  await render();
  answers[DELETE] = () => Response.json({ step: "unavailable" }, { status: 503 });
  await tap("Delete account");
  await tap("Delete account", dialog());
  expect(screen()).toContain("Leve couldn't delete your account.");
  expect(clerk.signedIn).toBe(false);
  expect(await token()).toBe(key(1));
});

it("forgets the key of an account that was deleted elsewhere without asking the server", async () => {
  route.path = "/";
  clerk.signOutFails = true;
  await render();
  answers[SIGN_OUT] = () => "offline";
  await act(async () => running()[0]?.report({ prompt: { kind: "deleted" } }));
  await tap("Sign out", dialog());
  expect(to(SIGN_OUT)).toEqual([]);
  expect(readPhoneKey()).toBeNull();
  expect(running()).toEqual([]);
  // The Clerk session that is left there doesn't sign the phone in again.
  await reopen();
  expect(clerk.signedIn).toBe(true);
  expect(running()).toEqual([]);
  expect(to(ADD)).toHaveLength(1);
});

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const listed = (phone: string, more: Record<string, unknown> = {}) => ({
  id: phone,
  name: "iPhone",
  model: "iPhone 15",
  addedAt: daysAgo(90),
  lastUsedAt: daysAgo(0),
  current: false,
  ...more,
});
const THIS_PHONE = listed("phone1", { model: "iPhone 17 Pro", current: true });
const OLD_PHONE = listed("phone8", { name: "Alice's old iPhone", lastUsedAt: daysAgo(1) });
const NOT_CONFIRMED =
  "Leve couldn't confirm that Alice's old iPhone is signed out. Check the connection and try again.";
const listing =
  (...phones: unknown[]) =>
  () =>
    Response.json({ phones });
const comeBack = async () => {
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await settle();
};
const buttons = () =>
  [...document.querySelectorAll("button, [role=button]")].map((b) => b.textContent ?? "");

it("lists the account's phones, this one first and not to be signed out there", async () => {
  answers[LIST] = listing(OLD_PHONE, listed("phone9"), THIS_PHONE);
  await render();
  expect(to(LIST).at(-1)).toEqual({ path: LIST, bearer: key(1), body: {} });
  const text = screen();
  expect(text).toContain("iPhone 17 ProThis iPhone");
  expect(text).toContain("Alice's old iPhoneiPhone 15 · Last active yesterday");
  // iOS calls it just "iPhone": the model tells it apart.
  expect(text).toContain("iPhone 15Last active today");
  expect(text.indexOf("This iPhone")).toBeLessThan(text.indexOf("Alice's old iPhone"));
  expect(buttons().some((label) => label.includes("Alice's old iPhone"))).toBe(true);
  expect(buttons().some((label) => label.includes("iPhone 17 Pro"))).toBe(false);
});

it("lists no phones for a phone without a key of its own, or with sync off", async () => {
  answers[ADD] = () => "offline";
  answers[LIST] = listing(THIS_PHONE);
  await render();
  expect(screen()).not.toContain("Phones");
  expect(to(LIST)).toEqual([]);

  answers[ADD] = giveKey;
  await reopen();
  expect(screen()).toContain("Phones");
  // The key is still here then, for signing out later.
  answers[SIGN_OUT] = () => "offline";
  await tap("Change destination");
  await tap("On this iPhone", dialog());
  await tap("Turn sync off", dialog());
  expect(readPhoneKey()).not.toBeNull();
  expect(screen()).not.toContain("Phones");
});

it("signs another phone out once the server says so, and stays signed in itself", async () => {
  answers[LIST] = listing(THIS_PHONE, OLD_PHONE);
  await render();
  await tap("Alice's old iPhone");
  expect(to(SIGN_OUT)).toEqual([]);

  for (const answer of ["offline" as const, Response.json({}, { status: 503 })]) {
    answers[SIGN_OUT] = () => answer;
    said.length = 0;
    await tap("Sign out", dialog());
    expect(dialog().textContent).toContain(NOT_CONFIRMED);
    expect(said).toEqual([NOT_CONFIRMED]);
    expect(buttons().some((label) => label.includes("Alice's old iPhone"))).toBe(true);
  }

  // The answer to a list asked for before it was signed out comes in after.
  let late = (_: Response) => {};
  answers[LIST] = () => new Promise<Response>((resolve) => (late = resolve));
  await comeBack();
  answers[SIGN_OUT] = () => Response.json({ signedOut: true });
  said.length = 0;
  await tap("Sign out", dialog());
  expect(to(SIGN_OUT).at(-1)).toEqual({
    path: SIGN_OUT,
    bearer: key(1),
    body: { phone: "phone8" },
  });
  expect(document.querySelector("[role=dialog]")).toBeNull();
  await act(async () => late(listing(THIS_PHONE, OLD_PHONE)()));
  await settle();
  expect(said).toEqual(["Alice's old iPhone is signed out"]);
  expect(screen()).not.toContain("Alice's old iPhone");
  expect(screen()).toContain("This iPhone");
  expect(await token()).toBe(key(1));
});

it("signs nobody out when the person closes the question", async () => {
  answers[LIST] = listing(THIS_PHONE, OLD_PHONE);
  await render();
  await tap("Alice's old iPhone");
  const cancel = dialog().querySelector<HTMLElement>("[aria-label=Cancel]");
  await act(async () => cancel?.click());
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(to(SIGN_OUT)).toEqual([]);
});

it("offers to load the list again when it couldn't be, and keeps the one it has", async () => {
  for (const answer of [
    () => "offline" as const,
    () => Response.json({}, { status: 503 }),
    () => Response.json({ phones: "none" }),
    listing({ ...OLD_PHONE, lastUsedAt: null }),
    listing({ ...OLD_PHONE, addedAt: "soon" }),
  ]) {
    answers[LIST] = answer;
    await reopen();
    expect(screen()).toContain("Your phones couldn't be loaded");
  }
  answers[LIST] = listing(THIS_PHONE, OLD_PHONE);
  await tap("Try again");
  expect(screen()).toContain("Alice's old iPhone");

  answers[LIST] = () => "offline";
  await comeBack();
  expect(screen()).toContain("Alice's old iPhone");
  // A phone signed in since shows up on coming back.
  answers[LIST] = listing(THIS_PHONE, OLD_PHONE, listed("phone9", { name: "Bob" }));
  await comeBack();
  expect(screen()).toContain("Bob");
});

it("says why this phone can't sign another out when its own key was refused", async () => {
  for (const [status, inDialog, inList] of [
    [401, "it can't sign out Alice's old iPhone", "This iPhone was signed out"],
    [410, "no iPhone is signed in to it any more", "This Leve account was deleted"],
  ] as const) {
    answers[LIST] = listing(THIS_PHONE, OLD_PHONE);
    await reopen();
    await tap("Alice's old iPhone");
    // An answer to a list asked for before counts for nothing after the refusal.
    let late = (_: Response) => {};
    answers[LIST] = () => new Promise<Response>((resolve) => (late = resolve));
    await comeBack();
    answers[SIGN_OUT] = () => Response.json({ error: {} }, { status });
    said.length = 0;
    await tap("Sign out", dialog());
    await act(async () => late(listing(THIS_PHONE, OLD_PHONE)()));
    await settle();
    expect(dialog().textContent).toContain(inDialog);
    expect(said).toEqual([expect.stringContaining(inDialog)]);
    expect(buttons()).not.toContain("Sign out");
    await act(async () => dialog().querySelector<HTMLElement>("[aria-label=Cancel]")?.click());
    expect(screen()).toContain(inList);
    expect(screen()).not.toContain("Alice's old iPhone");

    // The list alone being refused says it too, and still does without a connection.
    answers[LIST] = () => Response.json({ error: {} }, { status });
    await reopen();
    expect(screen()).toContain(inList);
    answers[LIST] = () => "offline";
    await comeBack();
    expect(screen()).toContain(inList);
    expect(screen()).not.toContain("couldn't be loaded");
  }
});

const BOB = listed("phone9", { name: "Bob's iPhone" });

it("takes a phone off the list when only the answer to signing it out was lost", async () => {
  answers[LIST] = listing(THIS_PHONE, OLD_PHONE, BOB);
  await render();
  await tap("Alice's old iPhone");
  // What tells two alike phones apart.
  expect(dialog().textContent).toContain("iPhone 15 · Last active yesterday · Added ");
  answers[SIGN_OUT] = () => {
    answers[LIST] = listing(THIS_PHONE, BOB);
    return "offline";
  };
  said.length = 0;
  await tap("Sign out", dialog());
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(screen()).not.toContain("Alice's old iPhone");
  expect(said).toEqual([NOT_CONFIRMED, "Alice's old iPhone is signed out"]);
  // Nothing of it is left on the next phone's question.
  await tap("Bob's iPhone");
  expect(dialog().textContent).not.toContain("couldn't confirm");
});

it("keeps one phone's sign-out apart from the question about another", async () => {
  for (const late of [
    Response.json({ signedOut: true }),
    Response.json({ error: {} }, { status: 503 }),
  ]) {
    answers[LIST] = listing(THIS_PHONE, OLD_PHONE, BOB);
    await reopen();
    await tap("Alice's old iPhone");
    let answer = (_: Response) => {};
    answers[SIGN_OUT] = () => new Promise<Response>((resolve) => (answer = resolve));
    const sent = to(SIGN_OUT).length;
    await tap("Sign out", dialog());
    const waiting = dialog().querySelector('[aria-label="Signing out Alice\'s old iPhone"]');
    expect(waiting).not.toBeNull();
    await act(async () => (waiting as HTMLElement).click());
    expect(to(SIGN_OUT)).toHaveLength(sent + 1);
    await act(async () => dialog().querySelector<HTMLElement>("[aria-label=Cancel]")?.click());
    expect(dialog().textContent).toContain("Signing out…");
    // Coming back shows it is gone before its own answer is in.
    answers[LIST] = listing(THIS_PHONE, BOB);
    await comeBack();
    expect(said.at(-1)).toBe("Alice's old iPhone is signed out");
    said.length = 0;
    await tap("Bob's iPhone");
    expect(dialog().textContent).toContain("Sign out Bob's iPhone?");
    expect(dialog().textContent).not.toContain("Signing out…");
    await act(async () => answer(late));
    await settle();
    expect(dialog().textContent).toContain("Sign out Bob's iPhone?");
    expect(dialog().textContent).not.toContain("couldn't confirm");
    expect(screen()).not.toContain("Alice's old iPhone");
    expect(said).toEqual([]);
    expect(to(SIGN_OUT)).toHaveLength(sent + 1);
  }
});

it("doesn't take another server's answer for a sign-out", async () => {
  answers[LIST] = listing(THIS_PHONE, OLD_PHONE);
  await render();
  await tap("Alice's old iPhone");
  answers[SIGN_OUT] = () => new Response("<html>Log in to the Wi-Fi</html>");
  await tap("Sign out", dialog());
  expect(dialog().textContent).toContain(NOT_CONFIRMED);
});

it("says the newest about a phone's sign-out last, also after a lost answer", async () => {
  answers[LIST] = listing(THIS_PHONE, OLD_PHONE);
  await render();
  await tap("Alice's old iPhone");
  let late = (_: Response) => {};
  answers[LIST] = () => new Promise<Response>((resolve) => (late = resolve));
  answers[SIGN_OUT] = () => "offline";
  said.length = 0;
  await tap("Sign out", dialog());
  answers[SIGN_OUT] = () => Response.json({ signedOut: true });
  await tap("Sign out", dialog());
  await act(async () => late(listing(THIS_PHONE, OLD_PHONE)()));
  await settle();
  expect(said).toEqual([NOT_CONFIRMED, "Alice's old iPhone is signed out"]);
  expect(screen()).not.toContain("Alice's old iPhone");

  // No answer to the sign-out, and then the list says this phone's own key is over.
  answers[LIST] = listing(THIS_PHONE, OLD_PHONE);
  await reopen();
  await tap("Alice's old iPhone");
  answers[SIGN_OUT] = () => "offline";
  answers[LIST] = () => Response.json({ error: {} }, { status: 410 });
  said.length = 0;
  await tap("Sign out", dialog());
  expect(said).toEqual([NOT_CONFIRMED, expect.stringContaining("account was deleted")]);
});

it("lists Leve's phones beside a paired server, until the account is being deleted", async () => {
  answers[LIST] = listing(THIS_PHONE, OLD_PHONE);
  await render();
  await act(async () =>
    chooseOwnServer({ server: "https://home.example", account: "a", device: "d", token: "t" }),
  );
  await reopen();
  expect(to(LIST).at(-1)?.bearer).toBe(key(1));
  expect(screen()).toContain("Alice's old iPhone");

  // The account's data is gone, but not yet its sign-in, so the key is still here.
  answers[DELETE] = () => Response.json({ step: "sign_in" }, { status: 502 });
  await tap("Delete account");
  await tap("Delete account", dialog());
  expect(accountDeletionState("user_1")).toBe("deleted");
  expect(readPhoneKey()).not.toBeNull();
  expect(screen()).not.toContain("Alice's old iPhone");
});

it("never shows one account's phones for another", async () => {
  answers[LIST] = listing(THIS_PHONE, OLD_PHONE);
  await render();
  expect(screen()).toContain("Alice's old iPhone");
  answers[LIST] = () => "offline";
  await act(async () =>
    keepPhoneKey(
      { server: SERVER, account: "user_2", phone: "phone5", key: key(5, "user_2") },
      "sess_5",
    ),
  );
  await settle();
  expect(to(LIST).at(-1)?.bearer).toBe(key(5, "user_2"));
  expect(screen()).not.toContain("Alice's old iPhone");
});

it("explains the list behind its info button", async () => {
  answers[LIST] = listing(THIS_PHONE);
  await render();
  expect(screen()).not.toContain("AI assistants you connected aren't listed.");
  const about = document.querySelector<HTMLElement>('[aria-label="About phones"]');
  await act(async () => about?.click());
  expect(screen()).toContain("AI assistants you connected aren't listed.");
});

it("keeps to why its own key was refused when that comes in during a sign-out", async () => {
  const start = async () => {
    answers[LIST] = listing(THIS_PHONE, OLD_PHONE);
    await reopen();
    await tap("Alice's old iPhone");
    let answer = (_: Response) => {};
    answers[SIGN_OUT] = () => new Promise<Response>((resolve) => (answer = resolve));
    await tap("Sign out", dialog());
    answers[LIST] = () => Response.json({ error: {} }, { status: 401 });
    said.length = 0;
    await comeBack();
    expect(said).toEqual([expect.stringContaining("it can't sign out Alice's old iPhone")]);
    return async (response: Response) => {
      await act(async () => answer(response));
      await settle();
    };
  };
  const failing = await start();
  await failing(Response.json({ error: {} }, { status: 503 }));
  expect(said).toHaveLength(1);
  expect(dialog().textContent).toContain("it can't sign out Alice's old iPhone");

  // The server took the sign-out before it refused this phone.
  const working = await start();
  await working(Response.json({ signedOut: true }));
  expect(said.at(-1)).toBe("Alice's old iPhone is signed out");
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(screen()).toContain("This iPhone was signed out");

  // Nobody has to wait for the answer.
  await start();
  await act(async () => dialog().querySelector<HTMLElement>("[aria-label=Cancel]")?.click());
  expect(document.querySelector("[role=dialog]")).toBeNull();
});
