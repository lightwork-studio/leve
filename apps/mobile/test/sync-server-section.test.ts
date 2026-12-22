// @vitest-environment happy-dom
/// <reference lib="dom" />
import { act, createElement as h, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  accountDeletionState,
  forgetAccountDeletionStates,
  setAccountDeletionState,
} from "../src/account/account-deletion.ts";
import { forgetAccountKnown } from "../src/account/account-known.ts";
import { AccountProvider } from "../src/account/account-provider.tsx";
import { forgetDevicePreferences } from "../src/data/device-preference-store.ts";
import { forgetMcpAccess } from "../src/sync/mcp-section.tsx";
import {
  chooseBuiltInServer,
  chooseOwnServer,
  forgetServerChoice,
  ownServer,
  previousServer,
  readServerChoice,
} from "../src/sync/own-server-store.ts";
import { turnSyncOff, withLeveAccount } from "../src/sync/sync-destination.ts";
import { SyncHost } from "../src/sync/sync-host.tsx";
import {
  accountBeingDeleted,
  setAccountBeingDeleted,
  setSyncPaused,
  signedOutOnPurpose,
  syncPaused,
} from "../src/sync/sync-preferences.ts";
import { SyncServerSection } from "../src/sync/sync-server-section.tsx";
import { clerk } from "./support/clerk-expo.ts";
import { files } from "./support/expo-file-system.ts";
import { keychain } from "./support/expo-secure-store.ts";

/* The one destination shown and chosen in Settings. */

const CODE = "R0zFbfeNwBJAytY_ILQ3qw";
const offered = vi.hoisted(() => ({ own: true, builtIn: true }));
const bound = vi.hoisted(() => ({
  server: null as string | null,
  account: null as string | null,
  waiting: 0,
  workout: false,
  /** Times the phone's data was made its own again, after its account was deleted. */
  forgotten: 0,
}));
vi.mock("../src/account/clerk-key.ts", () => ({ clerkPublishableKey: "pk_test_x" }));
vi.mock("../src/sync/sync-config.ts", () => ({
  syncServerUrl: "https://sync.leve.example",
  builtInServerConfigured: () => offered.builtIn,
  leveSyncAvailable: () => offered.builtIn,
  ownServerAvailable: () => offered.own,
  syncEnabled: () => true,
}));
vi.mock("react-native", () => vi.importActual("react-native-web"));
vi.mock("expo-constants", () => ({ default: { deviceName: "Alice's iPhone" } }));
vi.mock("expo-router", () => ({ router: {}, usePathname: () => "/settings" }));
vi.mock("../src/data/app-data.tsx", () => ({
  useAppData: () => ({ store, change: (fn: (s: typeof store) => unknown) => fn(store) }),
}));
const store = {
  syncState: () => bound,
  activeWorkout: () => (bound.workout ? { id: "workout-here" } : null),
  forgetAccount: () => {
    bound.forgotten += 1;
    Object.assign(bound, { server: null, account: null });
  },
};
vi.mock("../src/data/conflicts.ts", () => ({ conflicts: () => [] }));
/** Sync sessions started: the only way this phone's workouts go to a server. */
const syncing = vi.hoisted(() => ({ sessions: [] as string[] }));
vi.mock("../src/sync/sync-session.ts", () => ({
  unsyncedChanges: () => bound.waiting,
  SyncSession: class {
    constructor(options: { server: string; account: string }) {
      syncing.sessions.push(`${options.server} ${options.account}`);
    }
    start() {}
    stop() {}
    setForeground() {}
  },
}));
vi.mock("../src/ui/haptics.ts", () => ({
  haptic: { tap: () => {}, select: () => {}, warning: () => {}, success: () => {} },
}));
vi.mock("../src/ui/focus.ts", () => ({ announce: () => {} }));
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

let host: HTMLDivElement;
let root: Root;
let requests: { url: string; body: unknown }[];
let answer: () => Response;
/** The server's MCP discovery document, or null for a server that doesn't offer MCP. */
let discovery: Record<string, unknown> | null;
let discoveryAsked: number;
const MCP = "https://sync.leve.example/.well-known/oauth-protected-resource/mcp";
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  keychain.reset();
  forgetServerChoice();
  files.clear();
  forgetDevicePreferences();
  clerk.reset();
  forgetAccountKnown();
  forgetAccountDeletionStates();
  setAccountBeingDeleted(null);
  Object.assign(bound, { server: null, account: null, waiting: 0, workout: false, forgotten: 0 });
  syncing.sessions = [];
  offered.own = true;
  offered.builtIn = true;
  requests = [];
  forgetMcpAccess();
  discoveryAsked = 0;
  discovery = { resource: "https://sync.leve.example/mcp", scopes_supported: ["leve:read"] };
  answer = () =>
    new Response(
      JSON.stringify({
        account: "acc-1",
        accountName: "Alice",
        device: "d",
        token: "Zm9vYmFyYmF6cXV4cXV1eHF1dXhxdXV4cXV1eHF1dXg",
      }),
    );
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === MCP) {
      discoveryAsked += 1;
      return discovery
        ? new Response(JSON.stringify(discovery))
        : new Response(JSON.stringify({ error: { code: "unavailable" } }), { status: 503 });
    }
    requests.push({ url, body: JSON.parse(String(init?.body)) });
    return answer();
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (link?: { server: string; code: string }) =>
  act(() => root.render(h("div", null, h(SyncHost), h(SyncServerSection, link ? { link } : {}))));
const screen = () => document.body.textContent ?? "";
async function tap(label: string) {
  const buttons = [...document.querySelectorAll<HTMLElement>("button, [role=button]")];
  // An exact label first: "Connect" is also the start of other buttons.
  const target =
    buttons.find(
      (b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
    ) ?? buttons.find((b) => b.textContent?.includes(label));
  if (!target) throw Error(`Missing ${label}`);
  await act(async () => {
    target.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
async function type(text: string) {
  const input = document.querySelector<HTMLInputElement>("input");
  if (!input) throw new Error("no field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("starts with local workouts and offers both sync destinations", async () => {
  await render();
  expect(screen()).toContain("On this iPhone");
  expect(screen()).toContain("Sync off");
  expect(screen()).toContain("Use your own server");
  expect(screen()).toContain("Sync with Leve");
  expect(screen()).not.toContain("Pause sync");
  expect(screen()).not.toContain("Delete account");
});

it("pairs with a pasted link, naming the server before it connects", async () => {
  await render();
  await tap("Use your own server");
  await tap("Review server");
  expect(screen()).toContain("Paste the whole pairing link");
  expect(requests).toEqual([]);

  await type(`https://sync.home.example/connect#code=${CODE}`);
  await tap("Review server");
  expect(screen()).toContain("This phone will sync its workouts with sync.home.example");
  expect(requests).toEqual([]);
  await tap("Connect to sync.home.example");
  expect(requests).toEqual([
    {
      url: "https://sync.home.example/auth/pair",
      body: { code: CODE, device: "Alice's iPhone" },
    },
  ]);
  expect(ownServer()).toMatchObject({ server: "https://sync.home.example", account: "acc-1" });
  expect(screen()).toContain("Account Alice");
  expect(screen()).not.toContain("Connect to a sync server");
});

it("asks before connecting from a link that opened the app, and says why it failed", async () => {
  answer = () => new Response(JSON.stringify({ error: { code: "unauthorized" } }), { status: 401 });
  await render({ server: "https://sync.home.example", code: CODE });
  // Nothing is sent until the person confirms the server it names.
  expect(screen()).toContain("This phone will sync its workouts with sync.home.example");
  expect(requests).toEqual([]);
  await tap("Connect to sync.home.example");
  expect(screen()).toContain("This link has been used or has run out");
  expect(ownServer()).toBeNull();
});

it("switches back to Leve with a retained Apple sign-in, remembering the paired server", async () => {
  const home = { server: "https://sync.home.example", account: "a", device: "d", token: "t" };
  chooseOwnServer(home);
  clerk.signedIn = true;
  clerk.email = "alice@example.net";
  await render();
  expect(screen()).toContain("sync.home.example");
  expect(screen()).toContain("Idle");
  await tap("Change destination");
  await tap("Leve");
  expect(ownServer()).toEqual(home);
  await tap("Switch to Leve");
  expect(ownServer()).toBeNull();
  expect(previousServer()).toEqual(home);
  expect(screen()).toContain("alice@example.net");
  expect(screen()).not.toContain("Idle");
  expect(clerk.calls).toEqual([]);
});

it("pauses and resumes sync with a paired server, which has no account section", async () => {
  forgetDevicePreferences();
  await render();
  expect(screen()).not.toContain("Pause sync");
  chooseOwnServer({ server: "https://sync.home.example", account: "a", device: "d", token: "t" });
  await render();
  await tap("Pause sync");
  expect(syncPaused()).toBe(true);
  expect(screen()).toContain("Paused · changes wait here");
  await tap("Resume sync");
  expect(syncPaused()).toBe(false);
});

it("offers local mode in a self-hosted-only build and hides destinations that are unavailable", async () => {
  offered.builtIn = false;
  chooseOwnServer({ server: "https://sync.home.example", account: "a", device: "d", token: "t" });
  await render();
  await tap("Change destination");
  expect(screen()).not.toContain("Sign in with Apple");
  await tap("On this iPhone");
  await tap("Turn sync off");
  expect(ownServer()).toBeNull();
  expect(readServerChoice()).toBe("local");
  expect(screen()).toContain("Workouts stay on this phone");

  offered.own = false;
  await render();
  expect(screen()).toBe("");
});

it("keeps the previous destination when turning sync off cannot be saved", async () => {
  chooseOwnServer({ server: "https://sync.home.example", account: "a", device: "d", token: "t" });
  await render();
  await tap("Change destination");
  await tap("On this iPhone");
  keychain.failWrites = true;
  await tap("Turn sync off");
  expect(screen()).toContain("This phone couldn't save the change");
  expect(ownServer()).toMatchObject({ server: "https://sync.home.example" });
  expect(syncPaused()).toBe(false);
});

it("automatically signs out in local mode and asks for Apple sign-in when switching back", async () => {
  clerk.signedIn = true;
  clerk.email = "alice@example.net";
  Object.assign(bound, { server: "https://sync.leve.example", account: clerk.userId, waiting: 1 });
  await render();
  await tap("Change destination");
  await tap("On this iPhone");
  await tap("Pause instead");
  expect(readServerChoice()).toBeNull();
  expect(syncPaused()).toBe(true);
  expect(clerk.calls).toEqual([]);
  await tap("Change destination");
  await tap("On this iPhone");
  expect(screen()).toContain(
    "1 change hasn't synced. It stays on this phone and waits for this Leve account.",
  );
  await tap("Turn sync off");
  forgetServerChoice();
  forgetDevicePreferences();
  await render();
  expect(readServerChoice()).toBe("local");
  expect(syncPaused()).toBe(true);
  expect(screen()).toContain("On this iPhone");
  expect(screen()).not.toContain("Idle");
  expect(screen()).not.toContain("alice@example.net");
  expect(screen()).not.toContain("Resume sync");
  expect(clerk.calls).toEqual(["signOut"]);
  expect(clerk.signedIn).toBe(false);
  expect(signedOutOnPurpose()).toBe(true);
  await tap("Sync with Leve");
  expect(screen()).toContain("Back up with Apple");
  await tap("Sign in with Apple");
  expect(readServerChoice()).toBe("leve");
  expect(syncPaused()).toBe(false);
  expect(signedOutOnPurpose()).toBe(false);
  expect(clerk.calls).toEqual(["signOut", "apple", "setActive sess_1"]);
});

it("keeps local sync off when automatic sign-out fails and lets the person retry", async () => {
  clerk.signedIn = true;
  clerk.signOutFails = true;
  await render();
  await tap("Change destination");
  await tap("On this iPhone");
  await tap("Turn sync off");
  expect(readServerChoice()).toBe("local");
  expect(syncPaused()).toBe(true);
  expect(screen()).toContain("Signing out didn't work");
  expect(screen()).not.toContain("Idle");
  expect(clerk.calls).toEqual(["signOut"]);

  clerk.signOutFails = false;
  await tap("Retry Leve sign-out");
  await render();
  expect(readServerChoice()).toBe("local");
  expect(screen()).toContain("Sync with Leve");
  expect(screen()).not.toContain("Retry Leve sign-out");
  expect(clerk.calls).toEqual(["signOut", "signOut"]);
});

it("requires Apple sign-in after a failed local sign-out even through a paired server", async () => {
  clerk.signedIn = true;
  clerk.signOutFails = true;
  await render();
  await tap("Change destination");
  await tap("On this iPhone");
  await tap("Turn sync off");
  expect(screen()).toContain("Retry Leve sign-out");

  await tap("Use your own server");
  await type(`https://sync.home.example/connect#code=${CODE}`);
  await tap("Review server");
  await tap("Connect to sync.home.example");
  expect(ownServer()?.server).toBe("https://sync.home.example");
  forgetServerChoice();
  await render();

  await tap("Change destination");
  await tap("Leve");
  expect(screen()).toContain("Back up with Apple");
  await tap("Sign in with Apple");
  expect(screen()).toContain("Signing out didn't work");
  expect(ownServer()?.server).toBe("https://sync.home.example");
  expect(clerk.calls).toEqual(["signOut", "signOut"]);

  clerk.signOutFails = false;
  await tap("Sign in with Apple");
  expect(readServerChoice()).toBe("leve");
  expect(clerk.calls).toEqual(["signOut", "signOut", "signOut", "apple", "setActive sess_1"]);
});

it("signs in to Leve again after turning sync off lost the sign-out to the network", async () => {
  clerk.signedIn = true;
  clerk.signOutLost = true;
  await render();
  await tap("Change destination");
  await tap("On this iPhone");
  await tap("Turn sync off");
  await render();
  expect(clerk.calls).toEqual(["signOut"]);
  expect(screen()).not.toContain("Retry Leve sign-out");

  clerk.signOutLost = false;
  await tap("Sync with Leve");
  await tap("Sign in with Apple");
  expect(clerk.calls).toEqual(["signOut", "signOut", "apple", "setActive sess_1"]);
  expect(readServerChoice()).toBe("leve");
});

/** A paired phone that still holds a Leve session it failed to sign out, asked to go back to Leve. */
async function openLeveWithSessionToEnd() {
  clerk.signedIn = true;
  clerk.signOutFails = true;
  await render();
  await tap("Change destination");
  await tap("On this iPhone");
  await tap("Turn sync off");
  await tap("Use your own server");
  await type(`https://sync.home.example/connect#code=${CODE}`);
  await tap("Review server");
  await tap("Connect to sync.home.example");
  clerk.signOutFails = false;
  await render();
  await tap("Change destination");
  await tap("Leve");
  clerk.calls.length = 0;
}

it("signs in to Leve when the session to end is already gone at Clerk", async () => {
  await openLeveWithSessionToEnd();
  clerk.signOutRefused = 401;
  await tap("Sign in with Apple");
  expect(screen()).not.toContain("Signing out didn't work");
  expect(clerk.calls.slice(-2)).toEqual(["apple", "setActive sess_1"]);
  expect(readServerChoice()).toBe("leve");
});

it("lets the person try again after the server failed to end the session", async () => {
  await openLeveWithSessionToEnd();
  clerk.signOutUnsure = true;
  await tap("Sign in with Apple");
  await render();
  expect(screen()).toContain("Signing out didn't work");
  expect(ownServer()?.server).toBe("https://sync.home.example");

  clerk.signOutUnsure = false;
  await tap("Sign in with Apple");
  expect(clerk.calls).toEqual(["signOut", "signOut", "apple", "setActive sess_1"]);
  expect(readServerChoice()).toBe("leve");
});

/** Taps a button of the dialog, not the row behind it with the same label. */
const tapInDialog = (label: string) =>
  act(async () => {
    const target = [
      ...document.querySelectorAll<HTMLElement>(
        "[role=dialog] button, [role=dialog] [role=button]",
      ),
    ].find((element) => element.textContent?.trim() === label);
    if (!target) throw Error(`Missing ${label} in the dialog`);
    target.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

it("keeps offering to sign in to Leve after the dialog is closed on a failed sign-out", async () => {
  chooseBuiltInServer();
  clerk.sessionKept = true;
  clerk.signOutUnsure = true;
  await render();
  await tap("Sign in with Apple");
  await tapInDialog("Sign in with Apple");
  expect(clerk.calls).toEqual(["signOut"]);
  expect(document.querySelector("[role=dialog]")?.textContent).toContain("Sign-in didn't work.");
  await tap("Close");
  expect(screen()).not.toContain("Checking sync settings…");
  expect(screen()).toContain("Sign in with Apple");
  expect(screen()).toContain("Change destination");
});

/** The app as it starts, with Settings opened later. */
const app = (...screens: ReactNode[]) =>
  act(() => root.render(h(AccountProvider, null, h(SyncHost, { key: "sync" }), ...screens)));

it("offers to sign in to Leve when a sign-out failed before Settings was opened", async () => {
  chooseBuiltInServer();
  clerk.signedIn = true;
  await app();
  // As after a sign-out from the app's own question that the server failed.
  Object.assign(clerk, { loaded: false, ending: true });
  await app(h(SyncServerSection, { key: "settings" }));
  expect(screen()).not.toContain("Checking sync settings…");
  await tap("Sign in with Apple");
  await tapInDialog("Sign in with Apple");
  expect(clerk.calls).toEqual(["signOut", "apple", "setActive sess_1"]);
  expect(screen()).toContain("Sync on");
});

it("offers Leve with sync off when its session was gone before Settings was opened", async () => {
  turnSyncOff();
  clerk.signedIn = true;
  clerk.signOutRefused = 401;
  await app();
  await app();
  expect(clerk.calls).toEqual(["signOut"]);
  await app(h(SyncServerSection, { key: "settings" }));
  expect(screen()).toContain("Sync with Leve");
  expect(screen()).toContain("Delete my Leve account");
  expect(screen()).not.toContain("Signing out of Leve…");
});

it("offers retrying when the server fails the sign-out of turning sync off", async () => {
  clerk.signedIn = true;
  clerk.signOutUnsure = true;
  await render();
  await tap("Change destination");
  await tap("On this iPhone");
  await tap("Turn sync off");
  await render();
  expect(readServerChoice()).toBe("local");
  expect(screen()).toContain("Signing out didn't work");

  clerk.signOutUnsure = false;
  await tap("Retry Leve sign-out");
  await render();
  expect(clerk.calls).toEqual(["signOut", "signOut"]);
  expect(screen()).not.toContain("Retry Leve sign-out");
  expect(screen()).toContain("Sync with Leve");
});

it("says why signing out of an idle Leve account failed, and tries again", async () => {
  chooseOwnServer({ server: "https://sync.home.example", account: "a", device: "d", token: "t" });
  clerk.signedIn = true;
  clerk.signOutUnsure = true;
  const dialog = () => document.querySelector("[role=dialog]");
  await render();
  await tap("Sign out of Leve");
  const confirm = () => tapInDialog("Sign out of Leve");
  await confirm();
  expect(dialog()?.textContent).toContain("Signing out didn't work");

  clerk.signOutUnsure = false;
  await confirm();
  expect(dialog()).toBeNull();
  expect(clerk.calls).toEqual(["signOut", "signOut"]);
  await tap("Change destination");
  expect(dialog()?.textContent).toContain("Leve");
});

it("shows consent is needed in Settings while a local workout defers the question", async () => {
  clerk.signedIn = true;
  clerk.metadata = {};
  bound.workout = true;
  await render();
  expect(screen()).toContain("Consent needed");
  expect(screen()).not.toContain("Sync on");
  expect(screen()).not.toContain("Agree and sync");
});

it("shows a deleted account as off while Clerk still has the session", async () => {
  clerk.signedIn = true;
  await render();
  expect(screen()).toContain("Sync on");
  await act(async () => setAccountDeletionState(clerk.userId, "deleted"));
  expect(screen()).toContain("Account deleted");
  expect(screen()).not.toContain("Sync on");
  expect(screen()).not.toContain("Pause sync");
});

it("keeps the destination visible after a legacy Leve sign-in runs out", async () => {
  Object.assign(bound, { server: "https://sync.leve.example", account: clerk.userId });
  await render();
  expect(screen()).toContain("Sign-in needed");
  expect(screen()).not.toContain("On this iPhone");
  await tap("Change destination");
  await tap("On this iPhone");
  await tap("Turn sync off");
  expect(readServerChoice()).toBe("local");
});

it("warns that pending work waits for the retained Leve account before idle sign-out", async () => {
  clerk.signedIn = true;
  Object.assign(bound, { server: "https://sync.leve.example", account: clerk.userId, waiting: 2 });
  chooseOwnServer({ server: "https://sync.home.example", account: "a", device: "d", token: "t" });
  await render();
  await tap("Sign out of Leve");
  expect(screen()).toContain("2 changes haven't synced");
  expect(screen()).toContain("wait for this Leve account");
  expect(clerk.calls).toEqual([]);
  bound.account = "another-leve-user";
  await render();
  expect(screen()).not.toContain("changes haven't synced");
});

it("keeps a paired server selected when Apple sign-in is cancelled", async () => {
  const home = { server: "https://sync.home.example", account: "a", device: "d", token: "t" };
  chooseOwnServer(home);
  clerk.appleFlow = async () => ({ createdSessionId: null });
  await render();
  await tap("Change destination");
  await tap("Leve");
  await tap("Sign in with Apple");
  expect(clerk.calls).toEqual(["apple"]);
  expect(ownServer()).toEqual(home);
  expect(screen()).toContain("Back up with Apple");
});

it("does not sign out the Apple session while Settings finishes connecting Leve", async () => {
  let finishActivation: () => void = () => {};
  const activation = new Promise<void>((resolve) => {
    finishActivation = resolve;
  });
  clerk.afterActivate = () => activation;
  await render();
  await tap("Sync with Leve");
  await tap("Sign in with Apple");
  await render();
  expect(clerk.signedIn).toBe(true);
  expect(readServerChoice()).toBe("local");
  expect(syncPaused()).toBe(true);
  expect(clerk.calls).toEqual(["apple", "setActive sess_1"]);

  await act(async () => finishActivation());
  expect(readServerChoice()).toBe("leve");
  expect(syncPaused()).toBe(false);
  expect(clerk.calls).toEqual(["apple", "setActive sess_1"]);
});

it("keeps sync off and signs out when saving the new destination fails", async () => {
  clerk.appleFlow = async () => {
    keychain.failWrites = true;
    return { createdSessionId: "sess_1" };
  };
  await render();
  await tap("Sync with Leve");
  await tap("Sign in with Apple");
  await render();
  expect(clerk.signedIn).toBe(false);
  expect(readServerChoice()).toBe("local");
  expect(syncPaused()).toBe(true);
  expect(screen()).toContain("This phone couldn't save the change");
  expect(screen()).not.toContain("Idle");
  expect(screen()).toContain("Sync off");
  expect(clerk.calls).toEqual(["apple", "setActive sess_1", "signOut"]);
});

it("asks for a new link when the pairing worked but the phone couldn't keep it", async () => {
  await render({ server: "https://sync.home.example", code: CODE });
  keychain.failWrites = true;
  await tap("Connect to sync.home.example");
  expect(screen()).toContain("Ask for a new pairing link");
  expect(ownServer()).toBeNull();
});

/** The warning's own Delete account button, not the row that opened it. */
async function confirmDeletion() {
  const dialog = document.querySelector<HTMLElement>("[role=dialog]");
  const button = [...(dialog?.querySelectorAll<HTMLElement>("[role=button]") ?? [])].find(
    (element) => element.textContent?.includes("Delete account"),
  );
  if (!button) throw Error("Missing the deletion warning");
  await act(async () => {
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await render();
}

it("deletes the Leve account the phone syncs with, keeping the phone's data", async () => {
  clerk.signedIn = true;
  clerk.email = "alice@example.net";
  chooseBuiltInServer();
  Object.assign(bound, { server: "https://sync.leve.example", account: clerk.userId });
  setSyncPaused(true);
  answer = () => Response.json({ deleted: true });
  await render();
  expect(screen()).toContain("alice@example.net");
  await tap("Delete account");
  // Nothing happens before the person confirms.
  expect(requests).toEqual([]);
  expect(clerk.calls).toEqual([]);
  expect(screen()).toContain("It can't be undone.");

  await confirmDeletion();
  expect(clerk.calls).toEqual(["apple sheet", "signOut"]);
  expect(requests).toEqual([
    {
      url: "https://sync.leve.example/account/delete",
      body: { appleAuthorizationCode: "apple-code", appleClientId: "app.leve.dev" },
    },
  ]);
  expect(bound.forgotten).toBe(1);
  expect(accountDeletionState("user_1")).toBe("deleted");
  // The pause was Leve's: signing in again syncs.
  expect(syncPaused()).toBe(false);
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(screen()).toContain("Your Leve account is deleted.");
  expect(screen()).toContain("nothing syncs until you sign in again");
  expect(screen()).not.toContain("Delete account");
});

it("deletes the retained Leve account while a paired server syncs, leaving that server alone", async () => {
  const home = { server: "https://sync.home.example", account: "a", device: "d", token: "t" };
  chooseOwnServer(home);
  clerk.signedIn = true;
  Object.assign(bound, { server: "https://sync.home.example", account: "a" });
  setSyncPaused(true);
  answer = () => Response.json({ deleted: true });
  await render();
  expect(screen()).toContain("Idle");
  await tap("Delete account");
  await confirmDeletion();
  expect(clerk.calls).toEqual(["apple sheet", "signOut"]);
  expect(requests.map((request) => request.url)).toEqual([
    "https://sync.leve.example/account/delete",
  ]);
  // The paired server's data, connection and pause are its own.
  expect(bound.forgotten).toBe(0);
  expect(ownServer()).toEqual(home);
  expect(syncPaused()).toBe(true);
  expect(screen()).toContain("Your Leve account is deleted. Your workouts stay on this phone.");
  expect(screen()).not.toContain("nothing syncs");
  expect(screen()).not.toContain("Sign out of Leve");
  expect(screen()).not.toContain("Delete account");
});

it("says why deleting the Leve account didn't work and keeps offering it", async () => {
  clerk.signedIn = true;
  chooseBuiltInServer();
  answer = () => Response.json({ step: "unavailable" }, { status: 503 });
  await render();
  await tap("Delete account");
  await confirmDeletion();
  expect(clerk.calls).toEqual(["apple sheet"]);
  expect(accountDeletionState("user_1")).toBeNull();
  expect(screen()).toContain("Leve couldn't delete your account.");
  expect(screen()).toContain("Delete account");
  expect(screen()).not.toContain("Your Leve account is deleted.");
});

it("offers signing out of a deleted Leve account when signing out failed offline", async () => {
  clerk.signedIn = true;
  clerk.signOutFails = true;
  chooseBuiltInServer();
  answer = () => Response.json({ deleted: true });
  await render();
  await tap("Delete account");
  await confirmDeletion();
  expect(accountDeletionState("user_1")).toBe("deleted");
  expect(clerk.signedIn).toBe(true);
  expect(screen()).toContain("Account deleted");
  expect(screen()).not.toContain("Delete account");

  clerk.signOutFails = false;
  await tap("Sign out of Leve");
  await render();
  expect(clerk.calls).toEqual(["apple sheet", "signOut", "signOut"]);
  expect(clerk.signedIn).toBe(false);
  expect(screen()).toContain("Account deleted");
  expect(screen()).not.toContain("Sign out of Leve");
});

it("keeps a Leve account's data deleted when a retry to finish the deletion fails", async () => {
  clerk.signedIn = true;
  chooseBuiltInServer();
  Object.assign(bound, { server: "https://sync.leve.example", account: clerk.userId });
  // The server deleted the synced data, but not the sign-in.
  answer = () => Response.json({ step: "sign_in" }, { status: 503 });
  await render();
  await tap("Delete account");
  await confirmDeletion();
  expect(bound.forgotten).toBe(1);
  expect(accountDeletionState("user_1")).toBe("deleted");
  expect(screen()).toContain("Try again to finish it.");

  // Retrying gets nowhere: the data is still gone, so sync must not start again.
  answer = () => Response.json({}, { status: 401 });
  await tap("Delete account");
  await confirmDeletion();
  expect(screen()).toContain("Sign in again, then delete your account.");
  expect(accountDeletionState("user_1")).toBe("deleted");
});

/*
 * Deleting the Leve account from "On this iPhone": a sign-in only for that. The phone's workouts
 * must never go to the server meanwhile, whatever happens: no sync session starts, and the only
 * request is the deletion, which carries nothing but Apple's code.
 */

/** The Apple sheet and Clerk sign-in to the existing account, which never makes one. */
const SIGN_IN = ["apple sign-in", "clerk sign-in oauth_token_apple", "setActive sess_1"];

const DELETION_REQUEST = {
  url: "https://sync.leve.example/account/delete",
  body: { appleAuthorizationCode: "apple-code", appleClientId: "app.leve.dev" },
};

/**
 * Keeps Apple's confirmation sheet open, with the deletion's session already active, until the
 * returned function confirms it.
 */
function holdAppleConfirmation(): () => Promise<void> {
  let confirm: () => void = () => {};
  clerk.appleSheet = () =>
    new Promise((resolve) => {
      confirm = () =>
        resolve({
          authorizationCode: "apple-code",
          identityToken: `e30.${btoa(JSON.stringify({ aud: "app.leve.dev" }))}.sig`,
        });
    });
  return () =>
    act(async () => {
      confirm();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

/** Sync is off, with workouts kept for the Leve account the phone synced with before. */
function syncOffWithLeveData() {
  turnSyncOff();
  Object.assign(bound, { server: "https://sync.leve.example", account: clerk.userId, waiting: 3 });
}

it("deletes the Leve account from On this iPhone, signing in only for that and uploading nothing", async () => {
  syncOffWithLeveData();
  answer = () => Response.json({ deleted: true });
  await render();
  expect(screen()).toContain("On this iPhone");
  expect(screen()).toContain("Sync off");
  await tap("Delete my Leve account");
  // Nothing happens before the person confirms.
  expect(clerk.calls).toEqual([]);
  expect(requests).toEqual([]);
  expect(screen()).toContain("It can't be undone.");
  expect(screen()).toContain("nothing on this phone is uploaded");

  // While the session is active and Apple asks to confirm, sync stays off and nothing signs out.
  const confirm = holdAppleConfirmation();
  await confirmDeletion();
  await render();
  expect(clerk.signedIn).toBe(true);
  expect(clerk.calls).toEqual([...SIGN_IN, "apple sheet"]);
  expect(readServerChoice()).toBe("local");
  expect(screen()).toContain("Sync off");
  expect(screen()).not.toContain("Sync on");
  expect(screen()).not.toContain("Signing out of Leve…");
  expect(syncing.sessions).toEqual([]);
  expect(requests).toEqual([]);

  await confirm();
  await render();
  expect(clerk.calls).toEqual([...SIGN_IN, "apple sheet", "signOut"]);
  expect(requests).toEqual([DELETION_REQUEST]);
  expect(syncing.sessions).toEqual([]);
  expect(clerk.signedIn).toBe(false);
  // The workouts stay, now as this phone's own; sync stays off, paused for older builds too.
  expect(bound.forgotten).toBe(1);
  expect(readServerChoice()).toBe("local");
  expect(syncPaused()).toBe(true);
  expect(signedOutOnPurpose()).toBe(true);
  expect(accountDeletionState("user_1")).toBe("deleted");
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(screen()).toContain("Account deleted");
  expect(screen()).toContain("Your Leve account is deleted. Your workouts stay on this phone.");
  expect(screen()).not.toContain("Delete my Leve account");
});

it("signs in to delete after an earlier sign-out was lost to the network", async () => {
  syncOffWithLeveData();
  clerk.sessionKept = true;
  answer = () => Response.json({ deleted: true });
  await render();
  await tap("Delete my Leve account");
  await confirmDeletion();
  await render();
  expect(clerk.calls).toEqual(["signOut", ...SIGN_IN, "apple sheet", "signOut"]);
  expect(requests).toEqual([DELETION_REQUEST]);
  expect(accountDeletionState("user_1")).toBe("deleted");
  expect(screen()).toContain("Account deleted");
  expect(screen()).not.toContain("Delete my Leve account");
});

it("keeps the deletion on screen while an old session is ended first, and says how it went", async () => {
  syncOffWithLeveData();
  clerk.sessionKept = true;
  clerk.appleAccount = false;
  let release = () => {};
  clerk.signOutHold = new Promise((resolve) => {
    release = resolve;
  });
  await render();
  await tap("Delete my Leve account");
  await confirmDeletion();
  expect(document.querySelector("[role=dialog]")?.textContent).toContain("Deleting…");
  expect(screen()).not.toContain("Signing out of Leve…");
  await act(async () => {
    release();
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  expect(screen()).toContain("No Leve account uses this Apple ID");
  expect(screen()).toContain("Delete my Leve account");
});

it("keeps offering to delete, and says why, when the server fails to end an old session", async () => {
  syncOffWithLeveData();
  clerk.sessionKept = true;
  clerk.signOutUnsure = true;
  await render();
  await tap("Delete my Leve account");
  await confirmDeletion();
  await settle();
  // Once for the deletion, then once more by the app, which offers retrying after that.
  expect(clerk.calls).toEqual(["signOut", "signOut"]);
  expect(requests).toEqual([]);
  expect(screen()).toContain("Sign-in didn't work.");
  expect(screen()).toContain("Delete my Leve account");
  expect(screen()).toContain("Retry Leve sign-out");
});

it("saves sync as off before signing in to delete from the legacy default, so nothing syncs", async () => {
  // Never chose a destination: the legacy default would sync with whoever signs in.
  expect(readServerChoice()).toBeNull();
  answer = () => Response.json({ deleted: true });
  const choiceAtSignIn: unknown[] = [];
  clerk.signInSheet = async () => {
    choiceAtSignIn.push(readServerChoice(), syncPaused());
    return { identityToken: "apple-identity" };
  };
  await render();
  expect(screen()).toContain("On this iPhone");
  await tap("Delete my Leve account");
  const confirm = holdAppleConfirmation();
  await confirmDeletion();
  await render();
  expect(choiceAtSignIn).toEqual(["local", true]);
  expect(clerk.signedIn).toBe(true);
  expect(syncing.sessions).toEqual([]);
  await confirm();
  expect(clerk.calls).toEqual([...SIGN_IN, "apple sheet", "signOut"]);
  expect(requests).toEqual([DELETION_REQUEST]);
  expect(syncing.sessions).toEqual([]);
  expect(readServerChoice()).toBe("local");
});

it("doesn't sign in to delete when sync can't be saved as off", async () => {
  keychain.failWrites = true;
  await render();
  await tap("Delete my Leve account");
  await confirmDeletion();
  expect(clerk.calls).toEqual([]);
  expect(requests).toEqual([]);
  expect(screen()).toContain("This phone couldn't save the change");
  expect(screen()).toContain("Delete my Leve account");
});

it("signs out again when the person doesn't confirm with Apple, deleting and uploading nothing", async () => {
  syncOffWithLeveData();
  clerk.appleSheet = async () => {
    throw Object.assign(new Error("canceled"), { code: "ERR_REQUEST_CANCELED" });
  };
  await render();
  await tap("Delete my Leve account");
  await confirmDeletion();
  expect(clerk.calls).toEqual([...SIGN_IN, "apple sheet", "signOut"]);
  expect(clerk.signedIn).toBe(false);
  expect(requests).toEqual([]);
  expect(syncing.sessions).toEqual([]);
  expect(bound.forgotten).toBe(0);
  expect(accountDeletionState("user_1")).toBeNull();
  expect(screen()).toContain("Delete my Leve account");
});

it("does nothing when the person dismisses the Apple sign-in", async () => {
  clerk.signInSheet = async () => {
    throw Object.assign(new Error("canceled"), { code: "ERR_REQUEST_CANCELED" });
  };
  await render();
  await tap("Delete my Leve account");
  await confirmDeletion();
  expect(clerk.calls).toEqual(["apple sign-in"]);
  expect(requests).toEqual([]);
  expect(screen()).toContain("Delete my Leve account");
});

it("tries signing out once more, then offers it, when that failed after an abandoned deletion", async () => {
  syncOffWithLeveData();
  clerk.appleSheet = async () => {
    // From here on the server fails every sign-out.
    clerk.signOutUnsure = true;
    throw Object.assign(new Error("canceled"), { code: "ERR_REQUEST_CANCELED" });
  };
  await render();
  await tap("Delete my Leve account");
  await confirmDeletion();
  await settle();
  expect(clerk.calls).toEqual([...SIGN_IN, "apple sheet", "signOut", "signOut"]);
  expect(screen()).toContain("Signing out didn't work");

  clerk.signOutUnsure = false;
  await tap("Retry Leve sign-out");
  await settle();
  expect(clerk.signedIn).toBe(false);
  expect(screen()).not.toContain("Retry Leve sign-out");
  expect(screen()).toContain("Sync with Leve");
});

it("signs out again and says why when deleting from On this iPhone fails", async () => {
  syncOffWithLeveData();
  answer = () => Response.json({ step: "unavailable" }, { status: 503 });
  await render();
  await tap("Delete my Leve account");
  await confirmDeletion();
  expect(clerk.calls).toEqual([...SIGN_IN, "apple sheet", "signOut"]);
  expect(clerk.signedIn).toBe(false);
  expect(requests).toEqual([DELETION_REQUEST]);
  expect(syncing.sessions).toEqual([]);
  expect(bound).toMatchObject({ account: "user_1", waiting: 3, forgotten: 0 });
  expect(screen()).toContain("Leve couldn't delete your account.");
  expect(screen()).toContain("Delete my Leve account");
});

it("keeps sync off and retries signing out when that fails after deleting from On this iPhone", async () => {
  syncOffWithLeveData();
  answer = () => Response.json({ deleted: true });
  clerk.signOutFails = true;
  await render();
  await tap("Delete my Leve account");
  await confirmDeletion();
  await render();
  // Deleting signed out once, and the app tried again once the deletion let go of the sign-in.
  expect(clerk.calls).toEqual([...SIGN_IN, "apple sheet", "signOut", "signOut"]);
  expect(clerk.signedIn).toBe(true);
  expect(syncing.sessions).toEqual([]);
  expect(requests).toEqual([DELETION_REQUEST]);
  expect(screen()).toContain("Account deleted");
  expect(screen()).toContain("Retry Leve sign-out");
  expect(screen()).not.toContain("Sync on");

  clerk.signOutFails = false;
  await tap("Retry Leve sign-out");
  await render();
  expect(clerk.signedIn).toBe(false);
  expect(syncing.sessions).toEqual([]);
  expect(screen()).toContain("Account deleted");
});

it("never makes an account to delete when no Leve account uses the Apple ID", async () => {
  // A deletion of user_1 earlier on this phone never got an answer: it stays unsettled.
  syncOffWithLeveData();
  setAccountBeingDeleted("user_1");
  clerk.appleAccount = false;
  await render();
  await tap("Delete my Leve account");
  await confirmDeletion();
  expect(clerk.calls).toEqual(["apple sign-in", "clerk sign-in oauth_token_apple"]);
  expect(clerk.signedIn).toBe(false);
  expect(requests).toEqual([]);
  expect(syncing.sessions).toEqual([]);
  expect(accountBeingDeleted()).toBe("user_1");
  expect(bound).toMatchObject({ account: "user_1", forgotten: 0 });
  expect(screen()).toContain("No Leve account uses this Apple ID, so there's nothing to delete.");
  expect(screen()).not.toContain("Your Leve account is deleted.");
});

it("deletes only the account signed in to, keeping another account's data and unsettled deletion", async () => {
  // The phone's data belongs to user_1, whose deletion from here never got an answer; the Apple ID
  // signs in to user_2.
  syncOffWithLeveData();
  setAccountBeingDeleted("user_1");
  clerk.userId = "user_2";
  answer = () => Response.json({ deleted: true });
  await render();
  await tap("Delete my Leve account");
  await confirmDeletion();
  expect(clerk.calls).toEqual([...SIGN_IN, "apple sheet", "signOut"]);
  expect(requests).toEqual([DELETION_REQUEST]);
  expect(syncing.sessions).toEqual([]);
  expect(accountDeletionState("user_2")).toBe("deleted");
  expect(accountDeletionState("user_1")).toBeNull();
  // user_1's data and its unsettled deletion stay for the next sign-in to that account to settle.
  expect(bound).toMatchObject({ account: "user_1", waiting: 3, forgotten: 0 });
  expect(accountBeingDeleted()).toBe("user_1");
  expect(screen()).toContain("Your Leve account is deleted. Your workouts stay on this phone.");
});

it("says it can't tell when deleting from On this iPhone gets no answer, and remembers the request", async () => {
  syncOffWithLeveData();
  answer = () => {
    throw new TypeError("Network request failed");
  };
  await render();
  await tap("Delete my Leve account");
  await confirmDeletion();
  expect(clerk.calls).toEqual([...SIGN_IN, "apple sheet", "signOut"]);
  expect(clerk.signedIn).toBe(false);
  expect(syncing.sessions).toEqual([]);
  expect(readServerChoice()).toBe("local");
  // The data stays bound to the account, and the request is remembered for sync to settle.
  expect(bound).toMatchObject({ account: "user_1", waiting: 3, forgotten: 0 });
  expect(accountBeingDeleted()).toBe("user_1");
  expect(accountDeletionState("user_1")).toBeNull();
  expect(screen()).toContain("Leve couldn't tell whether your account was deleted.");
  expect(screen()).toContain("Delete my Leve account");
});

it("keeps remembering the unsettled deletion of the account the data belongs to when another gets no answer", async () => {
  // The phone's data belongs to user_1, whose deletion from here never got an answer; the Apple ID
  // signs in to user_2, and the server fails partway through deleting it.
  syncOffWithLeveData();
  setAccountBeingDeleted("user_1");
  clerk.userId = "user_2";
  answer = () => Response.json({}, { status: 500 });
  await render();
  await tap("Delete my Leve account");
  await confirmDeletion();
  expect(requests).toEqual([DELETION_REQUEST]);
  expect(clerk.signedIn).toBe(false);
  expect(syncing.sessions).toEqual([]);
  expect(accountBeingDeleted()).toBe("user_1");
  expect(bound).toMatchObject({ account: "user_1", waiting: 3, forgotten: 0 });
  expect(screen()).toContain("Leve couldn't tell whether your account was deleted.");
});

it("asks to try again, not to sign in, when the server refuses the deletion's sign-in", async () => {
  syncOffWithLeveData();
  answer = () => Response.json({}, { status: 401 });
  await render();
  await tap("Delete my Leve account");
  await confirmDeletion();
  expect(clerk.signedIn).toBe(false);
  expect(syncing.sessions).toEqual([]);
  expect(accountBeingDeleted()).toBeNull();
  expect(bound).toMatchObject({ account: "user_1", waiting: 3, forgotten: 0 });
  expect(screen()).toContain("Leve couldn't confirm your sign-in. Try again.");
  expect(screen()).not.toContain("Sign in again, then delete your account.");
});

it("doesn't sign in to delete while the app still holds the Leve sign-in", async () => {
  syncOffWithLeveData();
  await render();
  await tap("Delete my Leve account");
  let release: () => void = () => {};
  const held = withLeveAccount(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  await confirmDeletion();
  expect(clerk.calls).toEqual([]);
  expect(requests).toEqual([]);
  expect(syncing.sessions).toEqual([]);
  expect(screen()).toContain("Leve is still signing out. Try again in a moment.");
  await act(async () => {
    release();
    await held;
  });
});

it("pauses sync before signing in to delete, even when local mode had been resumed", async () => {
  turnSyncOff();
  setSyncPaused(false);
  const pausedAtSignIn: boolean[] = [];
  clerk.signInSheet = async () => {
    pausedAtSignIn.push(syncPaused());
    return { identityToken: "apple-identity" };
  };
  answer = () => Response.json({ deleted: true });
  await render();
  await tap("Delete my Leve account");
  await confirmDeletion();
  expect(pausedAtSignIn).toEqual([true]);
  expect(syncing.sessions).toEqual([]);
});

it("keeps showing the Signing out row while the app signs out a session it found in local mode", async () => {
  turnSyncOff();
  clerk.signedIn = true;
  let finish: () => void = () => {};
  clerk.signOutHold = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await render();
  expect(clerk.calls).toEqual(["signOut"]);
  expect(screen()).toContain("Signing out of Leve…");
  expect(screen()).not.toContain("Delete my Leve account");
  await act(async () => finish());
  await render();
  expect(clerk.signedIn).toBe(false);
  expect(screen()).not.toContain("Signing out of Leve…");
  expect(screen()).toContain("Delete my Leve account");
});

it("keeps saying why deleting failed when signing out afterwards fails too", async () => {
  syncOffWithLeveData();
  answer = () => Response.json({ step: "unavailable" }, { status: 503 });
  clerk.signOutFails = true;
  await render();
  await tap("Delete my Leve account");
  await confirmDeletion();
  await render();
  expect(clerk.signedIn).toBe(true);
  expect(syncing.sessions).toEqual([]);
  expect(screen()).toContain("Leve couldn't delete your account.");
  expect(screen()).toContain("Retry Leve sign-out");
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

it("shows the MCP connector URL while the phone syncs with a signed-in Leve account", async () => {
  const { Share } = await import("react-native");
  const share = vi
    .spyOn(Share, "share")
    .mockResolvedValue({ action: "sharedAction", activityType: undefined });
  clerk.signedIn = true;
  await render();
  await settle();
  expect(screen()).toContain("AI assistants");
  expect(screen()).toContain("https://sync.leve.example/mcp");
  expect(screen()).toContain("They can't change anything.");
  await tap("Copy or share URL");
  expect(share).toHaveBeenCalledWith({ message: "https://sync.leve.example/mcp" });

  // A server that lets approved assistants write says so.
  forgetMcpAccess();
  discovery = {
    resource: "https://sync.leve.example/mcp",
    scopes_supported: ["leve:read", "leve:write"],
  };
  await act(() => root.unmount());
  root = createRoot(host);
  await render();
  await settle();
  expect(screen()).toContain("and change them if you allow it.");
  share.mockRestore();
});

it("hides the MCP section, without asking the server, unless Leve is the signed-in destination", async () => {
  // Sync off.
  await render();
  await settle();
  // A legacy Leve binding whose sign-in ran out.
  Object.assign(bound, { server: "https://sync.leve.example", account: clerk.userId });
  await render();
  await settle();
  expect(screen()).toContain("Sign-in needed");
  // A paired server, with the Leve sign-in kept for switching back.
  clerk.signedIn = true;
  chooseOwnServer({ server: "https://sync.home.example", account: "a", device: "d", token: "t" });
  await render();
  await settle();
  expect(screen()).toContain("Idle");
  expect(screen()).not.toContain("AI assistants");
  expect(discoveryAsked).toBe(0);
});

it("hides the MCP section when the server doesn't offer MCP or names another server", async () => {
  clerk.signedIn = true;
  discovery = null;
  await render();
  await settle();
  expect(discoveryAsked).toBe(1);
  expect(screen()).toContain("Sync on");
  expect(screen()).not.toContain("AI assistants");

  forgetMcpAccess();
  discovery = { resource: "https://mcp.elsewhere.example/mcp", scopes_supported: ["leve:read"] };
  await act(() => root.unmount());
  root = createRoot(host);
  await render();
  await settle();
  expect(discoveryAsked).toBe(2);
  expect(screen()).not.toContain("AI assistants");
  expect(screen()).not.toContain("elsewhere");
});

it("removes the MCP section once the Leve account is deleted", async () => {
  clerk.signedIn = true;
  await render();
  await settle();
  expect(screen()).toContain("AI assistants");
  await act(async () => setAccountDeletionState(clerk.userId, "deleted"));
  expect(screen()).toContain("Account deleted");
  expect(screen()).not.toContain("AI assistants");
});

it("asks again on the next visit when the server didn't offer MCP the last time", async () => {
  clerk.signedIn = true;
  discovery = null;
  await render();
  await settle();
  expect(screen()).not.toContain("AI assistants");
  // MCP comes back (or the outage ends): the next time Settings opens, it shows.
  discovery = { resource: "https://sync.leve.example/mcp", scopes_supported: ["leve:read"] };
  await act(() => root.unmount());
  root = createRoot(host);
  await render();
  await settle();
  expect(discoveryAsked).toBe(2);
  expect(screen()).toContain("AI assistants");
  // An offer is kept for the launch.
  await act(() => root.unmount());
  root = createRoot(host);
  await render();
  await settle();
  expect(discoveryAsked).toBe(2);
  expect(screen()).toContain("AI assistants");
});
