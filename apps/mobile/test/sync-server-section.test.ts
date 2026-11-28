// @vitest-environment happy-dom
/// <reference lib="dom" />
import { act, createElement as h, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  accountDeletionState,
  forgetAccountDeletionStates,
} from "../src/account/account-deletion.ts";
import { forgetDevicePreferences } from "../src/data/device-preference-store.ts";
import {
  chooseBuiltInServer,
  chooseOwnServer,
  forgetServerChoice,
  ownServer,
  previousServer,
  readServerChoice,
} from "../src/sync/own-server-store.ts";
import { setAccountBeingDeleted, setSyncPaused, syncPaused } from "../src/sync/sync-preferences.ts";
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
  /** Times the phone's data was made its own again, after its account was deleted. */
  forgotten: 0,
}));
vi.mock("../src/sync/sync-config.ts", () => ({
  syncServerUrl: "https://sync.leve.example",
  builtInServerConfigured: () => offered.builtIn,
  leveSyncAvailable: () => offered.builtIn,
  ownServerAvailable: () => offered.own,
}));
vi.mock("react-native", () => vi.importActual("react-native-web"));
vi.mock("expo-constants", () => ({ default: { deviceName: "Alice's iPhone" } }));
vi.mock("../src/data/app-data.tsx", () => {
  const store = {
    syncState: () => bound,
    forgetAccount: () => {
      bound.forgotten += 1;
      Object.assign(bound, { server: null, account: null });
    },
  };
  return { useAppData: () => ({ store, change: (fn: (s: typeof store) => unknown) => fn(store) }) };
});
vi.mock("../src/sync/sync-session.ts", () => ({ unsyncedChanges: () => bound.waiting }));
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
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  keychain.reset();
  forgetServerChoice();
  files.clear();
  forgetDevicePreferences();
  clerk.reset();
  Object.assign(bound, { server: null, account: null, waiting: 0, forgotten: 0 });
  forgetAccountDeletionStates();
  setAccountBeingDeleted(null);
  offered.own = true;
  offered.builtIn = true;
  requests = [];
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
  act(() => root.render(h(SyncServerSection, link ? { link } : {})));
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

it("keeps Leve signed in but off across a restart until the user chooses it again", async () => {
  clerk.signedIn = true;
  clerk.email = "alice@example.net";
  await render();
  await tap("Change destination");
  await tap("On this iPhone");
  await tap("Pause instead");
  expect(readServerChoice()).toBeNull();
  expect(syncPaused()).toBe(true);
  await tap("Change destination");
  await tap("On this iPhone");
  await tap("Turn sync off");
  forgetServerChoice();
  forgetDevicePreferences();
  await render();
  expect(readServerChoice()).toBe("local");
  expect(syncPaused()).toBe(true);
  expect(screen()).toContain("On this iPhone");
  expect(screen()).toContain("Idle");
  expect(screen()).not.toContain("Resume sync");
  await tap("Sync with Leve");
  await tap("Switch to Leve");
  expect(readServerChoice()).toBe("leve");
  expect(syncPaused()).toBe(false);
  expect(clerk.calls).toEqual([]);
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

it("keeps a first-time Apple sign-in idle when saving the new destination fails", async () => {
  clerk.appleFlow = async () => {
    keychain.failWrites = true;
    return { createdSessionId: "sess_1" };
  };
  await render();
  await tap("Sync with Leve");
  await tap("Sign in with Apple");
  await render();
  expect(clerk.signedIn).toBe(true);
  expect(readServerChoice()).toBe("local");
  expect(syncPaused()).toBe(true);
  expect(screen()).toContain("This phone couldn't save the change");
  expect(screen()).toContain("Idle");
  expect(screen()).toContain("Sync off");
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
