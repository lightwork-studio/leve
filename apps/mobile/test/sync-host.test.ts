// @vitest-environment happy-dom
/// <reference lib="dom" />
import { act, createElement as h, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accountDeletionState,
  forgetAccountDeletionStates,
  setAccountDeletionState,
} from "../src/account/account-deletion.ts";
import type { Conflict } from "../src/data/conflicts.ts";
import {
  forgetDevicePreferences,
  writeDevicePreference,
} from "../src/data/device-preference-store.ts";
import { forgetHealth, readHealthState, turnOnHealth } from "../src/health/health-state.ts";
import {
  chooseBuiltInServer,
  chooseOwnServer,
  forgetServerChoice,
  ownServer,
} from "../src/sync/own-server-store.ts";
import { forgetCachedPhoneKey } from "../src/sync/phone-key.ts";
import { turnSyncOff } from "../src/sync/sync-destination.ts";
import { SyncHost } from "../src/sync/sync-host.tsx";
import {
  SyncLine,
  SyncLineLayout,
  SyncLineOverSheet,
  SyncTag,
  useSyncNote,
} from "../src/sync/sync-note.tsx";
import {
  accountBeingDeleted,
  setAccountBeingDeleted,
  setSignedOutOnPurpose,
  setSyncPaused,
  signedOutOnPurpose,
  signingInAgain,
  syncPaused,
  writeLastSynced,
} from "../src/sync/sync-preferences.ts";
import type { SyncSessionOptions, SyncStatus } from "../src/sync/sync-session.ts";
import { paper } from "../src/theme.ts";
import { ABOVE_MODAL } from "../src/ui/above-modal.ts";
import { clerk } from "./support/clerk-expo.ts";
import { File, files } from "./support/expo-file-system.ts";
import { keychain } from "./support/expo-secure-store.ts";

/* The prompts sync shows, driven by a stand-in session whose status the tests set. */

const sessions = vi.hoisted(() => ({
  created: [] as {
    options: SyncSessionOptions;
    calls: string[];
    report(status: Partial<SyncStatus>): void;
  }[],
}));
vi.mock("../src/health/phone-mark", () => import("../src/health/phone-mark.ios.ts"));
vi.mock("../src/sync/sync-session.ts", () => ({
  unsyncedChanges: () => data.unsyncedCount,
  SyncSession: class {
    calls: string[] = [];
    constructor(public options: SyncSessionOptions) {
      sessions.created.push({
        options,
        calls: this.calls,
        report: (status) =>
          options.onStatus({ prompt: null, lastSynced: null, failingSince: null, ...status }),
      });
    }
    start() {}
    stop() {
      this.calls.push("stop");
    }
    setForeground() {}
    nudge() {
      this.calls.push("nudge");
    }
    combine() {
      this.calls.push("combine");
    }
    replaceLocalData() {
      this.calls.push("replace");
    }
    moveLocalData() {
      this.calls.push("move");
    }
    retry() {
      this.calls.push("retry");
    }
    consentGiven() {
      this.calls.push("consent given");
    }
  },
}));
const pending = vi.hoisted(() => ({
  conflicts: [] as Conflict[],
  settled: [] as [string, string][],
  refuse: null as string | null,
}));
vi.mock("../src/data/conflicts.ts", () => ({
  conflicts: () => pending.conflicts,
  settleConflict: (_store: unknown, shown: Conflict, side: string) => {
    if (pending.refuse) throw Error(pending.refuse);
    pending.settled.push([shown.key, side]);
    pending.conflicts = pending.conflicts.filter((item) => item.key !== shown.key);
  },
}));
const route = vi.hoisted(() => ({ path: "/", params: {}, pushed: [] as unknown[] }));
vi.mock("expo-router", () => ({
  router: {
    push: (target: unknown) => {
      route.pushed.push(target);
    },
  },
  usePathname: () => route.path,
  useGlobalSearchParams: () => route.params,
}));
/** Whether the build has a sync server of its own. */
const config = vi.hoisted(() => ({ builtIn: true }));
vi.mock("../src/sync/sync-config.ts", () => ({
  syncEnabled: () => true,
  syncServerUrl: "https://sync.test",
  builtInServerConfigured: () => config.builtIn,
  ownServerAvailable: () => true,
}));
const data = vi.hoisted(() => ({
  account: null as string | null,
  /** The server the phone's data belongs to. */
  server: null as string | null,
  workout: false,
  unsynced: false,
  workouts: 3,
  version: 1,
  exported: 0,
  resets: [] as boolean[],
  unsyncedCount: 0,
  unavailableRecords: false,
  forgotten: 0,
  store: {
    forgetAccount: () => {
      data.forgotten += 1;
      data.account = null;
      data.server = null;
    },
    activeWorkout: () => (data.workout ? { id: "w" } : null),
    syncState: () => ({ account: data.account, server: data.server }),
    hasUnsyncedWork: () => data.unsynced,
    hasUnavailableRecords: () => data.unavailableRecords,
    db: { get: () => ({ n: data.workouts }), all: () => [{ id: "deleted-weight" }] },
  },
}));
vi.mock("../src/data/app-data.tsx", () => ({
  useAppData: () => ({
    // The same store on every render, as the app's is until it starts over.
    store: data.store,
    version: data.version,
    change: (fn: (store: unknown) => unknown) => fn(data.store),
    reset: async (sampleData: boolean) => {
      data.resets.push(sampleData);
      return true;
    },
    exportData: async () => {
      data.exported += 1;
    },
  }),
}));
const appState = vi.hoisted(() => ({ listeners: new Set<(state: string) => void>() }));
/** The update channel built into the app: none, like a development build, unless a test sets it. */
const updates = vi.hoisted(() => ({ channel: null as string | null }));
vi.mock("expo-updates", () => ({
  get channel() {
    return updates.channel;
  },
}));
/** Links the app opened. */
const opened = vi.hoisted(() => [] as string[]);
vi.mock("react-native", async () => {
  const web = await vi.importActual<Record<string, unknown>>("react-native-web");
  return {
    ...web,
    Linking: {
      openURL: async (url: string) => {
        opened.push(url);
      },
    },
    AppState: {
      currentState: "active",
      addEventListener: (_event: string, listener: (state: string) => void) => {
        appState.listeners.add(listener);
        return { remove: () => appState.listeners.delete(listener) };
      },
    },
  };
});
vi.mock("../src/ui/haptics.ts", () => ({
  haptic: { tap: () => {}, select: () => {}, warning: () => {}, success: () => {} },
}));
vi.mock("react-native-reanimated", () => ({
  default: {
    createAnimatedComponent: (component: unknown) => component,
    View: ({ children }: { children?: ReactNode }) => children ?? null,
  },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: number) => ({ value }),
  withTiming: (value: number) => value,
  withSpring: (value: number) => value,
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
vi.mock("react-native-safe-area-context", async () => {
  const { createContext, useContext } = await import("react");
  const SafeAreaInsetsContext = createContext({ top: 47, bottom: 34, left: 0, right: 0 });
  return { SafeAreaInsetsContext, useSafeAreaInsets: () => useContext(SafeAreaInsetsContext) };
});
vi.mock("../src/ui/motion.ts", () => ({
  emphasised: undefined,
  pressScale: 1,
  spring: {},
  fade: undefined,
}));
vi.mock("../src/ui/enter.tsx", () => ({
  Enter: ({ children, ...props }: { children?: ReactNode; role?: string }) =>
    h("div", { role: props.role }, children),
}));

/** A server that gives no phone a key of its own, so these sync with their Clerk session. */
const noPhoneKey = () => new Response(null, { status: 503 });
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async () => noPhoneKey());
  vi.spyOn(console, "warn").mockImplementation(() => {});
  forgetCachedPhoneKey();
  files.clear();
  forgetDevicePreferences();
  clerk.reset();
  clerk.signedIn = true;
  config.builtIn = true;
  Object.assign(data, {
    account: null,
    server: null,
    workout: false,
    unsynced: false,
    workouts: 3,
    version: 1,
    exported: 0,
    resets: [],
    unsyncedCount: 0,
    unavailableRecords: false,
    forgotten: 0,
  });
  forgetAccountDeletionStates();
  setAccountBeingDeleted(null);
  Object.assign(pending, { conflicts: [], settled: [], refuse: null });
  Object.assign(route, { path: "/exercises", params: {}, pushed: [] });
  sessions.created.length = 0;
  updates.channel = null;
  opened.length = 0;
  keychain.reset();
  forgetServerChoice();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
});

/** SyncHost, on a pushed screen, where the note is a line at the top (see SyncLineLayout). */
const render = () =>
  act(() => root.render(h("div", null, h(SyncHost), h(SyncLine), h(NoteDetails))));
/** The whole note, as its details say it: the line on screen shows only its label and why. */
function NoteDetails() {
  const note = useSyncNote();
  return note ? h("output", { "data-tone": note.tone }, note.message) : null;
}

/** Everything on screen, modals included. */
const screen = () => document.body.textContent ?? "";

it("stops sync and signs out after switching to local mode", async () => {
  data.account = "user_1";
  data.server = "https://sync.test";
  await render();
  const active = session();
  await act(async () => turnSyncOff());
  expect(active.calls).toContain("stop");
  expect(screen()).toContain("Changes stay on this phone");
  expect(clerk.signedIn).toBe(false);

  // The saved local destination stays off even if the pause bit changes.
  await act(async () => setSyncPaused(false));
  forgetDevicePreferences();
  forgetServerChoice();
  await render();
  expect(sessions.created).toHaveLength(1);
  expect(screen()).not.toContain("Your sign-in has run out");
});

it("signs out an older local-mode session on launch before opening Settings", async () => {
  route.path = "/";
  turnSyncOff();
  expect(clerk.signedIn).toBe(true);
  await renderWithTag();
  expect(clerk.calls).toEqual(["signOut"]);
  expect(clerk.signedIn).toBe(false);
  expect(sessions.created).toHaveLength(0);
  expect(header()).toBe("Sync off");
});
const session = () => {
  const current = sessions.created.at(-1);
  if (!current) throw new Error("no session");
  return current;
};
async function report(status: Partial<SyncStatus>) {
  await act(async () => session().report(status));
}
async function tap(label: string) {
  const target = [
    ...document.querySelectorAll<HTMLElement>("button, [role=button], [role=radio]"),
  ].find(
    (element) =>
      element.textContent?.includes(label) || element.getAttribute("aria-label") === label,
  );
  if (!target) throw Error(`Missing ${label}`);
  await act(async () => {
    target.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

it("runs a session for the signed-in account and shows nothing while all is well", async () => {
  await render();
  expect(session().options).toMatchObject({ account: "user_1", server: "https://sync.test" });
  expect(await session().options.token(false)).toBe("token-user_1");
  // Signed in but no token to be had: offline, not a sign-in problem.
  clerk.noToken = true;
  await expect(session().options.token(false)).rejects.toThrow();
  clerk.noToken = false;
  await report({ lastSynced: Date.now() });
  expect(screen()).toBe("");

  clerk.signedIn = false;
  await render();
  expect(session().calls).toContain("stop");
});

it("asks to combine, and answers with the person's choice", async () => {
  await render();
  await report({ prompt: { kind: "combine" } });
  expect(screen()).toContain("This phone has 3 workouts that aren't in your account yet.");
  await tap("Add to my account");
  expect(session().calls).toContain("combine");

  await tap("Replace with my account's data");
  expect(screen()).toContain("This deletes everything on this phone, including 3 workouts");
  await tap("Save a copy first");
  expect(data.exported).toBe(1);
  expect(screen()).toContain("A copy is saved.");
  await tap("Delete and replace");
  expect(session().calls).toContain("replace");
});

it("can't put off combining: signing out keeps the data here, sending and deleting nothing", async () => {
  clerk.signedIn = true;
  await render();
  await report({ prompt: { kind: "combine" } });
  expect(screen()).not.toContain("Not now");
  expect(document.querySelector("[aria-label=Cancel]")).toBeNull();
  await tap("Keep them here and sign out");
  expect(clerk.calls).toContain("signOut");
  expect(session().calls).not.toContain("combine");
  expect(session().calls).not.toContain("replace");
  // The phone never synced: it is simply on its own again, with nothing to say.
  await render();
  expect(screen()).toBe("");
  expect(data.resets).toEqual([]);
});

it("warns before another account's unsynced changes are deleted", async () => {
  await render();
  data.unsyncedCount = 4;
  await report({ prompt: { kind: "switch", reason: "account" } });
  expect(screen()).toContain(
    "4 changes on this phone belong to the account that was signed in before and haven't synced.",
  );
  // Counted when shown: work done since sync asked counts too.
  data.unsyncedCount = 30;
  await render();
  expect(screen()).toContain("30 changes on this phone belong");
  await tap("Keep them and sign out");
  expect(clerk.calls).toContain("signOut");
  expect(session().calls).not.toContain("replace");
});

it("can't put off the account question, and says so when signing out fails", async () => {
  clerk.signedIn = true;
  clerk.signOutFails = true;
  data.unsyncedCount = 2;
  await render();
  await report({ prompt: { kind: "switch", reason: "account" } });
  expect(screen()).not.toContain("Not now");
  await tap("Keep them and sign out");
  expect(screen()).toContain("Signing out didn't work.");
  // A failed sign-out isn't taken for one made on purpose.
  expect(signedOutOnPurpose()).toBe(false);
  // Still asking: nothing was decided.
  expect(screen()).toContain("Delete and switch");
  expect(session().calls).not.toContain("replace");
  // Offline, signing out may keep failing: pausing sync is the way out, deleting nothing.
  await tap("Pause sync");
  expect(syncPaused()).toBe(true);
  expect(screen()).toContain("Sync paused");
  expect(session().calls).not.toContain("replace");
});

it("says on every screen that changes kept for another account aren't syncing", async () => {
  clerk.signedIn = true;
  data.account = "user_0";
  data.unsyncedCount = 2;
  await render();
  await report({ prompt: { kind: "switch", reason: "account" } });
  await tap("Keep them and sign out");
  await render();
  expect(screen()).toContain("Signed out");
  expect(screen()).toContain("New workouts and changes stay on this phone until you sign in.");
  await tap("Sign in");
  expect(route.pushed).toEqual(["/settings"]);
});

it("holds questions back only for a workout logged on this phone, and says one is waiting", async () => {
  clerk.signedIn = true;
  // This phone has noted that no workout of its own runs.
  writeDevicePreference("sync.workoutHere", "");
  // A workout started on another phone synced here: it doesn't hold anything back.
  data.workout = true;
  await render();
  await report({ prompt: { kind: "update" } });
  expect(screen()).toContain("This version of Leve can't sync anymore.");
  expect(session().options.loggingHere?.()).toBe(false);

  // Logged on this phone: nothing covers it, and a note says a question waits.
  await act(async () => writeDevicePreference("sync.workoutHere", "w"));
  expect(screen()).not.toContain("This version of Leve can't sync anymore.");
  expect(screen()).toContain("Sync has a question for you. It comes up once this workout ends.");
  expect(session().options.loggingHere?.()).toBe(true);

  // Open on its live screen here counts too, even before anything is logged on it.
  await act(async () => writeDevicePreference("sync.workoutHere", ""));
  route.path = "/workout/active";
  await render();
  expect(screen()).toContain("It comes up once this workout ends.");

  // Ended: the question comes up straight away.
  data.workout = false;
  route.path = "/";
  await render();
  expect(screen()).toContain("This version of Leve can't sync anymore.");
});

it("can't put off an update: pausing sync is the way out, and every screen says so", async () => {
  clerk.signedIn = true;
  await render();
  await report({ prompt: { kind: "update" } });
  expect(screen()).not.toContain("Not now");
  expect(document.querySelector("[aria-label='Not now']")).toBeNull();
  await tap("Pause sync");
  expect(syncPaused()).toBe(true);
  // The session stops, nothing is asked, and the note stays.
  expect(session().calls).toContain("stop");
  const sessionsWhilePaused = sessions.created.length;
  expect(screen()).toContain("Sync paused");
  expect(screen()).toContain("New workouts and changes stay on this phone until you resume.");
  await act(async () => {
    for (const listener of appState.listeners) listener("active");
  });
  await render();
  expect(sessions.created).toHaveLength(sessionsWhilePaused);
  expect(screen()).toContain("Sync paused");

  await tap("Resume");
  expect(syncPaused()).toBe(false);
  expect(sessions.created).toHaveLength(sessionsWhilePaused + 1);
  expect(screen()).not.toContain("Sync paused");
});

it("leads each build to where its update comes from", async () => {
  // The App Store build (production channel) syncs too: its update is on Leve's App Store page.
  updates.channel = "production";
  await render();
  await report({ prompt: { kind: "update" } });
  expect(screen()).toContain("This version of Leve can't sync anymore.");
  expect(screen()).not.toContain("Open TestFlight");
  await tap("Open App Store");
  expect(opened).toEqual(["itms-apps://apps.apple.com/app/id6838507749"]);

  // TestFlight builds (preview channel) update from TestFlight.
  updates.channel = "preview";
  await render();
  expect(screen()).not.toContain("Open App Store");
  await tap("Open TestFlight");
  expect(opened.at(-1)).toBe("itms-beta://");

  // Development builds are rebuilt: no store to open, only pausing.
  updates.channel = null;
  await render();
  expect(screen()).toContain("This version of Leve can't sync anymore.");
  expect(screen()).not.toContain("Open App Store");
  expect(screen()).not.toContain("Open TestFlight");
  expect(screen()).toContain("Pause sync");
});

it("asks to sign in again whenever the sign-in ran out, with pausing as the way out", async () => {
  data.account = "user_1";
  clerk.signedIn = false;
  // What an earlier version's "Remind me later" or "Ignore" saved no longer holds the question back.
  writeDevicePreference("sync.signInReminder", new Date(Date.now() + 60 * 60_000).toISOString());
  await render();
  expect(screen()).toContain("Until you sign in again, new workouts and changes stay only on this");
  writeDevicePreference("sync.signInReminder", "off");
  await render();
  expect(screen()).toContain("Until you sign in again, new workouts and changes stay only on this");
  expect(screen()).not.toContain("Remind me later");
  expect(screen()).not.toContain("Ignore");

  await tap("Pause sync");
  await render();
  expect(screen()).toContain("Sync paused");
  await tap("Resume");
  await render();
  expect(screen()).toContain("Your sign-in has run out.");
});

it("says it is signed out during a workout logged here, and asks to sign in once it ends", async () => {
  data.account = "user_1";
  data.workout = true;
  writeDevicePreference("sync.workoutHere", "w");
  route.path = "/workout/active";
  await render();
  // The server refused the sign-in mid-workout: named as a problem, not a question for later.
  await report({ prompt: { kind: "sign_in" } });
  expect(screen()).not.toContain("Your sign-in has run out. Until you sign in again");
  expect(screen()).not.toContain("Sync waits");
  expect(screen()).toContain("Sign-in needed · not syncing");
  expect(screen()).toContain(
    "Your sign-in has run out, so changes aren't syncing. This workout and your changes are saved on this phone and sync once you sign in again. You can do it now or when this workout ends.",
  );
  expect(document.querySelector("output")?.dataset.tone).toBe("problem");

  // Clerk ended the session altogether (no session runs): the same note.
  clerk.signedIn = false;
  await render();
  expect(screen()).toContain("Sign-in needed · not syncing");
  expect(document.querySelector("output")?.dataset.tone).toBe("problem");

  // The tabs' week bar tags it too.
  route.path = "/";
  await renderWithTag();
  expect(header()).toBe("Sign-in needed");
  expect(tone()).toBe("problem");

  // Finished, still on the finish screen: the question comes up on leaving it.
  data.workout = false;
  writeDevicePreference("sync.workoutHere", "");
  route.path = "/workout/finish";
  await render();
  expect(screen()).toContain("Sign-in needed · not syncing");
  expect(screen()).toContain("You can do it now or when you leave this screen.");

  // Ended: the sign-in question comes up straight away.
  data.workout = false;
  writeDevicePreference("sync.workoutHere", "");
  route.path = "/";
  await render();
  expect(screen()).toContain("Your sign-in has run out. Until you sign in again");
  expect(screen()).not.toContain("Sign-in needed · not syncing");
});

describe("signing in during a workout", () => {
  let above: HTMLDivElement;
  let modal: Root;
  /** The live workout's native modal: the line there is drawn apart from SyncHost. */
  const drawLive = () => act(async () => modal.render(h(SyncLineOverSheet, { top: 47 })));
  const line = () => above.textContent;
  const dialog = "Sign in again";
  /** Taps the line above the live workout: the note itself, or its Sign in button. */
  const tapLine = (part: "note" | "button") =>
    act(async () => {
      const [note, button] = above.querySelectorAll<HTMLElement>("[role=button]");
      const target = part === "note" ? note : button;
      if (!target) throw Error(`Missing the line's ${part}`);
      target.click();
    });
  /** Taps Sign in with Apple, and dismisses the sheet once the app has seen the sign-out. */
  const dismissApple = async () => {
    let dismiss = () => {};
    clerk.appleFlow = () =>
      new Promise((resolve) => {
        dismiss = () => resolve({ createdSessionId: null });
      });
    await tap("Sign in with Apple");
    await render();
    await act(async () => {
      dismiss();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await render();
  };
  beforeEach(async () => {
    above = document.createElement("div");
    document.body.append(above);
    modal = createRoot(above);
    data.account = "user_1";
    data.workout = true;
    writeDevicePreference("sync.workoutHere", "w");
    route.path = "/workout/active";
    await render();
    await drawLive();
    await report({ prompt: { kind: "sign_in" } });
  });
  afterEach(async () => {
    await act(async () => modal.unmount());
    above.remove();
  });

  it("signs in from the line above the live workout, and only when asked", async () => {
    expect(line()).toBe("Sign-in needed · not syncingSign in");
    expect(document.querySelector("[role=dialog]")).toBeNull();

    await tapLine("button");
    expect(document.querySelectorAll("[role=dialog]")).toHaveLength(1);
    expect(screen()).toContain(dialog);
    expect(screen()).not.toContain("Pause sync");
    // Closing it goes back to the workout, with the line still there.
    await tap("Close");
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(line()).toBe("Sign-in needed · not syncingSign in");

    await tapLine("note");
    // The server takes the new sign-in: a session reports no question any more.
    await tap("Sign in with Apple");
    expect(clerk.calls).toEqual(["signOut", "apple", "setActive sess_1"]);
    expect(session().calls).toContain("retry");
    await report({ prompt: null });
    expect(line()).toBe("");
    expect(document.querySelector("[role=dialog]")).toBeNull();
    // The workout was never left.
    expect(route.pushed).toEqual([]);
  });

  it("draws the dialog from the line that was tapped, not from below the live workout", async () => {
    await tapLine("button");
    expect(document.querySelectorAll("[role=dialog]")).toHaveLength(1);
    await act(async () => modal.render(null));
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });

  it("keeps the dialog and the line when signing in fails or is dismissed", async () => {
    await tapLine("button");
    clerk.appleFlow = async () => {
      throw new TypeError("Network request failed");
    };
    await tap("Sign in with Apple");
    expect(screen()).toContain("Sign-in didn't work. Check the connection and try again.");
    // The refused sign-in is gone by now, as Clerk reports.
    await render();
    await drawLive();
    expect(screen()).toContain(dialog);
    expect(line()).toContain("Sign-in needed · not syncing");

    clerk.appleFlow = async () => ({ createdSessionId: null });
    await tap("Sign in with Apple");
    expect(screen()).toContain(dialog);
    expect(screen()).not.toContain("Sign-in didn't work.");

    // Signed out once: later tries find no session to end.
    clerk.appleFlow = async () => ({ createdSessionId: "sess_2" });
    await tap("Sign in with Apple");
    expect(clerk.calls).toEqual(["signOut", "apple", "apple", "apple", "setActive sess_2"]);
    await render();
    expect(line()).toBe("");
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });

  it("keeps the dialog open while Clerk signs the refused session out, and shows what failed", async () => {
    let release = () => {};
    clerk.signOutHold = new Promise((resolve) => {
      release = resolve;
    });
    clerk.appleFlow = async () => {
      throw new TypeError("Network request failed");
    };
    await tapLine("button");
    await tap("Sign in with Apple");
    expect(clerk.loaded).toBe(false);
    await render();
    await drawLive();
    expect(line()).toContain("Sign-in needed · not syncing");
    expect(document.querySelectorAll("[role=dialog]")).toHaveLength(1);

    // Closed and opened again meanwhile: it waits for the sign-in under way, not a second one.
    await tap("Close");
    await tapLine("button");
    await tap("Sign in with Apple");
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    await render();
    await drawLive();
    expect(clerk.calls).toEqual(["signOut", "apple"]);
    expect(screen()).toContain("Sign-in didn't work. Check the connection and try again.");
  });

  it("still says a sign-in is needed when a phone that never synced dismisses it", async () => {
    data.account = null;
    await render();
    await tapLine("button");
    await dismissApple();
    await drawLive();
    expect(clerk.signedIn).toBe(false);
    expect(line()).toContain("Sign-in needed · not syncing");
    expect(screen()).toContain(dialog);

    // Signed in some other way, say in Settings: nothing is left to ask.
    clerk.signedIn = true;
    await render();
    expect(line()).toBe("");
    clerk.signedIn = false;
    await render();
    expect(line()).toBe("");
  });

  it("doesn't take signing out to sign in again as proof that a deletion went through", async () => {
    data.server = "https://sync.test";
    setAccountBeingDeleted("user_1");
    await tapLine("button");
    await dismissApple();
    expect(clerk.signedIn).toBe(false);
    expect(data.forgotten).toBe(0);
    expect(accountBeingDeleted()).toBe("user_1");
  });

  it("never brings Apple's sheet up over the workout after the dialog was closed", async () => {
    let release = () => {};
    clerk.signOutHold = new Promise((resolve) => {
      release = resolve;
    });
    await tapLine("button");
    await tap("Sign in with Apple");
    await render();
    await drawLive();
    await tap("Close");
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    await render();
    await drawLive();
    expect(clerk.calls).toEqual(["signOut"]);
    expect(line()).toContain("Sign-in needed · not syncing");

    // Asked again, it signs in.
    await tapLine("button");
    await tap("Sign in with Apple");
    expect(clerk.calls).toEqual(["signOut", "apple", "setActive sess_1"]);
  });

  it("signs in after a sign-out that was lost to the network", async () => {
    clerk.signOutLost = true;
    await tapLine("button");
    await tap("Sign in with Apple");
    await render();
    await drawLive();
    expect(clerk.signedIn).toBe(false);
    expect(screen()).toContain("Check the connection and try again.");
    clerk.signOutLost = false;
    await tap("Sign in with Apple");
    expect(clerk.signedIn).toBe(true);
  });

  it.each([401, 404])("signs in when Clerk had ended the session already (%i)", async (status) => {
    clerk.signOutRefused = status;
    await tapLine("button");
    await tap("Sign in with Apple");
    expect(clerk.calls).toEqual(["signOut", "apple", "setActive sess_1"]);
  });

  it("doesn't go on to Apple when signing out failed for another reason", async () => {
    clerk.signOutRefused = 500;
    await tapLine("button");
    await tap("Sign in with Apple");
    expect(clerk.calls).toEqual(["signOut"]);
  });

  it("forgets a sign-in left undone on a deliberate sign-out, not on pairing a server", async () => {
    data.account = null;
    await render();
    await tapLine("button");
    await dismissApple();
    expect(signingInAgain()).toBe(true);
    chooseOwnServer({
      server: "https://sync.home.example",
      account: "acc-home",
      device: "dev-1",
      token: "device-token",
    });
    await render();
    expect(signingInAgain()).toBe(true);
    chooseBuiltInServer();
    await render();
    expect(line()).toContain("Sign-in needed · not syncing");

    await act(async () => setSignedOutOnPurpose(true));
    expect(signingInAgain()).toBe(false);
    expect(line()).toBe("");
    // Whatever an older build left behind, the deliberate sign-out wins.
    await act(async () => writeDevicePreference("sync.signingInAgain", true));
    expect(line()).toBe("");
  });

  it("saves a sign-in left undone on the next try when the phone couldn't save it at first", async () => {
    await tapLine("button");
    const write = vi.spyOn(File.prototype, "writeSync").mockImplementation(() => {
      throw new Error("disk full");
    });
    await dismissApple();
    write.mockRestore();
    await dismissApple();
    // Read from the file, as after a restart.
    forgetDevicePreferences();
    expect(signingInAgain()).toBe(true);
  });

  it("opens Apple's sheet only for the question that was tapped", async () => {
    let release = () => {};
    clerk.signOutHold = new Promise((resolve) => {
      release = resolve;
    });
    await tapLine("button");
    await tap("Sign in with Apple");
    // The workout ends meanwhile: the app's own question takes over, and nobody tapped it yet.
    data.workout = false;
    writeDevicePreference("sync.workoutHere", "");
    route.path = "/";
    await render();
    expect(screen()).toContain("Pause sync");
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    await render();
    expect(clerk.calls).toEqual(["signOut"]);
    await tap("Sign in with Apple");
    expect(clerk.calls).toEqual(["signOut", "apple", "setActive sess_1"]);
  });

  it("still asks, and still waits to hear about a deletion, after a restart or a pause", async () => {
    data.account = null;
    setAccountBeingDeleted("user_1");
    await render();
    await tapLine("button");
    await dismissApple();
    // The app closes and opens again: Clerk starts out signed out.
    await act(() => root.unmount());
    root = createRoot(host);
    forgetDevicePreferences();
    clerk.loaded = false;
    await render();
    expect(line()).toBe("");
    clerk.loaded = true;
    await render();
    expect(line()).toContain("Sign-in needed · not syncing");

    // Pausing says so, with the way back, and concludes nothing about the deletion either.
    await act(async () => setSyncPaused(true));
    expect(line()).toBe("Sync pausedResume");
    expect(accountBeingDeleted()).toBe("user_1");
    await act(async () => setSyncPaused(false));
    expect(line()).toContain("Sign-in needed · not syncing");
    expect(accountBeingDeleted()).toBe("user_1");

    // Signing out on purpose later isn't a sign-in left undone.
    clerk.signedIn = true;
    await render();
    clerk.signedIn = false;
    await act(async () => setSignedOutOnPurpose(true));
    await render();
    expect(line()).toBe("");
  });

  it("asks nothing once someone is signed in, even if Apple never answers", async () => {
    clerk.appleFlow = () => new Promise(() => {});
    await tapLine("button");
    await tap("Sign in with Apple");
    await render();
    expect(line()).toContain("Sign-in needed · not syncing");
    clerk.signedIn = true;
    await render();
    expect(line()).toBe("");
  });

  it("signs the refused session out again when that failed and left Clerk unsure", async () => {
    let answer = () => {};
    clerk.signOutUnsure = true;
    clerk.signOutHold = new Promise((resolve) => {
      answer = resolve;
    });
    await tapLine("button");
    await tap("Sign in with Apple");
    await render();
    await act(async () => {
      answer();
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    await render();
    await drawLive();
    expect(screen()).toContain("Sign-in didn't work. Check the connection and try again.");
    expect(line()).toContain("Sign-in needed · not syncing");
    clerk.signOutUnsure = false;
    await tap("Sign in with Apple");
    expect(clerk.calls).toEqual(["signOut", "signOut", "apple", "setActive sess_1"]);
  });

  it("opens it from the week bar's tag while the workout is minimised", async () => {
    route.path = "/";
    await act(async () => modal.render(null));
    await renderWithTag();
    await report({ prompt: { kind: "sign_in" } });
    expect(header()).toBe("Sign-in needed");
    await tap("Sign-in needed");
    expect(document.querySelectorAll("[role=dialog]")).toHaveLength(1);
    expect(screen()).toContain("Sign in with Apple");
  });

  it("closes details left open when the note turns into the sign-in one", async () => {
    await report({ prompt: { kind: "update" } });
    await tapLine("note");
    expect(document.querySelectorAll("[role=dialog]")).toHaveLength(1);
    await report({ prompt: { kind: "sign_in" } });
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(line()).toBe("Sign-in needed · not syncingSign in");
  });
});

it("still says only that a question waits for other questions during a workout", async () => {
  data.account = "user_1";
  data.workout = true;
  writeDevicePreference("sync.workoutHere", "w");
  await render();
  await report({ prompt: { kind: "update" } });
  expect(screen()).toContain("Sync waits · 1 question after this workout");
  expect(screen()).not.toContain("Sign-in needed");
});

it("doesn't ask a phone that never synced to sign in", async () => {
  clerk.signedIn = false;
  await render();
  expect(screen()).toBe("");
});

it("signs in again from the prompt when the server refused the sign-in", async () => {
  data.account = "user_1";
  await render();
  await report({ prompt: { kind: "sign_in" } });
  expect(screen()).toContain("Your sign-in has run out.");
  await tap("Sign in with Apple");
  expect(clerk.calls).toEqual(["signOut", "apple", "setActive sess_1"]);
});

it("says in the prompt why signing in again failed, after the refused session was signed out", async () => {
  data.account = "user_1";
  await render();
  await report({ prompt: { kind: "sign_in" } });
  let release = () => {};
  clerk.signOutHold = new Promise((resolve) => {
    release = resolve;
  });
  clerk.appleFlow = async () => {
    throw new TypeError("Network request failed");
  };
  await tap("Sign in with Apple");
  await render();
  expect(screen()).toContain("Your sign-in has run out.");
  await act(async () => {
    release();
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  await render();
  expect(screen()).toContain("Sign-in didn't work. Check the connection and try again.");
});

it("says the account was deleted, and signing out stops its sync for good, even offline", async () => {
  data.account = "user_1";
  data.server = "https://sync.test";
  await render();
  // The session has already kept the phone's data as its own.
  data.account = null;
  data.server = null;
  await report({ prompt: { kind: "deleted" } });
  expect(screen()).toContain("synced workouts were deleted, so this phone no longer syncs.");
  expect(screen()).toContain("Its workouts stay on this phone");
  expect(screen()).not.toContain("Pause sync");

  // Settings, where a deletion that didn't finish is finished, isn't covered.
  route.path = "/settings";
  await render();
  expect(screen()).not.toContain("synced workouts were deleted");
  route.path = "/exercises";
  await render();

  clerk.signOutFails = true;
  const created = sessions.created.length;
  await tap("Sign out");
  await render();
  expect(clerk.calls).toContain("signOut");
  expect(accountDeletionState("user_1")).toBe("deleted");
  expect(session().calls).toContain("stop");
  expect(sessions.created).toHaveLength(created);
  expect(screen()).toBe("");
});

it("leads to Settings to finish the deletion while the sign-in still works", async () => {
  data.account = "user_1";
  data.server = "https://sync.test";
  setAccountBeingDeleted("user_1");
  await render();
  await report({ prompt: { kind: "deleted" } });
  await render();
  expect(screen()).toContain("If you're still signed in, delete the account again in Settings");
  expect(accountBeingDeleted()).toBeNull();
  await tap("Finish in Settings");
  expect(route.pushed).toContain("/settings");
});

it("waits for the next sign-in when the person signs out before a deletion is settled", async () => {
  data.account = "user_1";
  data.server = "https://sync.test";
  setAccountBeingDeleted("user_1");
  setSignedOutOnPurpose(true);
  clerk.signedIn = false;
  await render();
  await render();
  expect(data.forgotten).toBe(0);
  expect(accountBeingDeleted()).toBe("user_1");
});

it("doesn't sync an account while it is being deleted from this phone", async () => {
  setAccountDeletionState("user_1", "deleting");
  await render();
  expect(sessions.created).toHaveLength(0);
  await act(async () => setAccountDeletionState("user_1", null));
  expect(sessions.created).toHaveLength(1);
});

it("keeps the data of a deletion it never heard back about once the sign-in is gone", async () => {
  data.account = "user_1";
  data.server = "https://sync.test";
  setAccountBeingDeleted("user_1");
  clerk.signedIn = false;
  turnOnHealth();
  await render();
  await render();
  expect(data.forgotten).toBe(1);
  // Apple Health still has to hear of what the account alone knew was deleted.
  expect(readHealthState()?.deleted).toEqual(["deleted-weight"]);
  forgetHealth();
  expect(accountBeingDeleted()).toBeNull();
  // Nothing belongs to an account any more: no question to sign in again.
  expect(screen()).not.toContain("Your sign-in has run out.");
});

describe("another account signing in after a deletion nobody heard back about", () => {
  beforeEach(async () => {
    data.account = "user_1";
    data.server = "https://sync.test";
    setAccountBeingDeleted("user_1");
    clerk.userId = "user_2";
  });
  /** user_2 is signed in, agreed to sync and isn't paused. */
  async function signedInAsTheOther() {
    await render();
    await render();
  }
  const asks = () => report({ prompt: { kind: "switch", reason: "deletion" } });

  it("proves nothing: the data stays the first account's, and sync is told to ask", async () => {
    await signedInAsTheOther();
    expect(data.forgotten).toBe(0);
    expect(data.account).toBe("user_1");
    expect(accountBeingDeleted()).toBe("user_1");
    expect(session().options.account).toBe("user_2");
    expect(session().options.deletionUnsettled?.("user_1")).toBe(true);
    expect(session().options.deletionUnsettled?.("user_0")).toBe(false);
  });

  it("adds the data to the new account only when the person says so, and is settled then", async () => {
    await signedInAsTheOther();
    await asks();
    expect(screen()).toContain("Leve never heard whether that worked");
    expect(screen()).not.toContain("another server");
    expect(session().calls).not.toContain("move");
    await tap("Add them to this account");
    expect(session().calls).toContain("move");
    data.account = "user_2";
    data.version += 1;
    await render();
    expect(accountBeingDeleted()).toBeNull();
    expect(data.forgotten).toBe(0);
  });

  it("asks once more before deleting what may be the only copy, even when all of it synced", async () => {
    await signedInAsTheOther();
    data.unsyncedCount = 0;
    await asks();
    await tap("Delete them and start over");
    expect(session().calls).not.toContain("replace");
    expect(screen()).toContain("nothing brings it back");
    await tap("Delete and start over");
    expect(session().calls).toContain("replace");
  });

  it("keeps the data and the open deletion for the first account when signed out instead", async () => {
    await signedInAsTheOther();
    await asks();
    await tap("Keep them and sign out");
    await render();
    expect(clerk.signedIn).toBe(false);
    expect(data.forgotten).toBe(0);
    expect(data.account).toBe("user_1");
    expect(accountBeingDeleted()).toBe("user_1");
    // Back in the first account, sync finds out.
    clerk.userId = "user_1";
    clerk.sessionId = "sess_1";
    clerk.signedIn = true;
    await render();
    expect(session().options.account).toBe("user_1");
    await report({ lastSynced: Date.now() + 1 });
    expect(accountBeingDeleted()).toBeNull();
  });

  /** Opens the app again: only what was saved is left. */
  async function reopen() {
    await act(() => root.unmount());
    root = createRoot(host);
    forgetDevicePreferences();
    await render();
    await render();
  }

  it.each(["while the question shows", "before consent", "while paused"])(
    "takes the other account's sign-in ending %s as no proof either, also after a restart",
    async (when) => {
      if (when === "before consent") clerk.metadata = {};
      if (when === "while paused") setSyncPaused(true);
      await signedInAsTheOther();
      if (when === "while the question shows") await asks();
      await render();
      clerk.signedIn = false;
      await render();
      await reopen();
      expect(data.forgotten).toBe(0);
      expect(data.account).toBe("user_1");
      expect(accountBeingDeleted()).toBe("user_1");
      await act(async () => setSyncPaused(false));
      await render();
      // Not silent: the data is an account's, and nobody is signed in to sync it.
      expect(screen()).toContain("Your sign-in has run out");
    },
  );

  it("saves that another account was signed in on a later try when it couldn't at first", async () => {
    const write = vi.spyOn(File.prototype, "writeSync").mockImplementation(() => {
      throw new Error("disk full");
    });
    await signedInAsTheOther();
    write.mockRestore();
    clerk.signedIn = false;
    await render();
    await reopen();
    expect(data.forgotten).toBe(0);
    expect(accountBeingDeleted()).toBe("user_1");
  });

  it("counts the first account's own sign-in again once it is back", async () => {
    await signedInAsTheOther();
    clerk.userId = "user_1";
    await render();
    clerk.signedIn = false;
    await render();
    await render();
    expect(data.forgotten).toBe(1);
    expect(accountBeingDeleted()).toBeNull();
  });

  it("says so, and asks once more before deleting, on another server too", async () => {
    await signedInAsTheOther();
    chooseOwnServer({
      server: "https://sync.home.example",
      account: "acc-home",
      device: "dev-1",
      token: "device-token",
    });
    await render();
    await report({ prompt: { kind: "switch", reason: "server" } });
    expect(screen()).toContain("belong to your Leve account. You asked to delete that account");
    expect(screen()).not.toContain("keeps its copy");
    await tap("Delete them and start over");
    expect(session().calls).not.toContain("replace");
    await tap("Delete and start over");
    expect(session().calls).toContain("replace");
  });

  it("offers no adding while the phone holds records this version can't read", async () => {
    await signedInAsTheOther();
    data.unavailableRecords = true;
    await asks();
    expect(screen()).not.toContain("Add them to this account");
    expect(screen()).toContain("Update Leve before adding them.");
    expect(screen()).toContain("signing out keeps everything on this phone");
  });
});

it("carries on syncing when a deletion it never heard back about didn't happen", async () => {
  data.account = "user_1";
  data.server = "https://sync.test";
  setAccountBeingDeleted("user_1");
  await render();
  expect(accountBeingDeleted()).toBe("user_1");
  await report({ lastSynced: Date.now() + 1 });
  expect(accountBeingDeleted()).toBeNull();
  expect(data.forgotten).toBe(0);
});

it("says on every screen when the sync server needs an update, with pausing as the way out", async () => {
  clerk.signedIn = true;
  await render();
  await report({ serverOutdated: true });
  expect(screen()).toContain("Your sync server needs an update before this phone can sync.");
  await tap("Pause");
  expect(syncPaused()).toBe(true);
  expect(screen()).toContain("Sync paused");
});

it("says on every screen when the account is full, naming the limit, until it syncs again", async () => {
  clerk.signedIn = true;
  await render();
  await report({ quotaExceeded: "storage" });
  expect(screen()).toContain("Not syncing · storage limit reached");
  expect(screen()).toContain(
    "Your account has reached its storage limit on the sync server, so new workouts and changes stay on this phone.",
  );
  await report({ quotaExceeded: "records" });
  expect(screen()).toContain("record limit reached");
  await report({ quotaExceeded: null, lastSynced: Date.now() });
  expect(screen()).toBe("");
});

it("notes a day without syncing only when changes are waiting", async () => {
  await render();
  const twoDaysAgo = Date.now() - 2 * 24 * 60 * 60_000;
  await report({ lastSynced: twoDaysAgo });
  expect(screen()).toBe("");
  data.unsynced = true;
  await report({ lastSynced: twoDaysAgo });
  expect(screen()).toContain("Changes haven't synced since");
  await report({ lastSynced: Date.now() });
  expect(screen()).toBe("");
});

describe("consent to keep workouts on the build's own server", () => {
  /** The sync server's consent endpoint: what reached it, and how it answers. */
  const consentServer = {
    requests: [] as { url: string; authorization: string; body: unknown }[],
    answer: 200 as number | "offline",
    /** Whether the server's copy at Clerk is made (it isn't without CLERK_SECRET_KEY). */
    copies: true,
  };
  const recorded = {
    version: 1,
    recordedAt: "2026-11-28T10:00:00.000Z",
    app: "leve local",
    session: "sess_1",
  };
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  beforeEach(() => {
    clerk.metadata = { theme: "kept" };
    opened.length = 0;
    consentServer.requests = [];
    consentServer.answer = 200;
    consentServer.copies = true;
    vi.stubGlobal(
      "fetch",
      async (url: string, init: { headers: Record<string, string>; body: string }) => {
        if (url.endsWith("/account/phones/add")) return noPhoneKey();
        consentServer.requests.push({
          url,
          authorization: init.headers.authorization ?? "",
          body: JSON.parse(init.body),
        });
        if (consentServer.answer === "offline") throw new TypeError("Network request failed");
        // The server records it and keeps its copy at Clerk, which the phone fetches next.
        if (consentServer.answer === 200 && consentServer.copies) {
          clerk.server = { publicMetadata: { healthDataConsent: recorded } };
        }
        const update = consentServer.answer === 426 ? "client" : undefined;
        return {
          status: consentServer.answer,
          json: async () => ({ error: { code: "update_required", message: "update", update } }),
        };
      },
    );
  });
  const question = "Leve needs your explicit consent first";

  it("syncs nothing until the person agrees, and has the server record the answer", async () => {
    await render();
    expect(sessions.created).toHaveLength(0);
    expect(screen()).toContain(question);
    // What is kept, where, and how to take it back.
    expect(screen()).toContain(
      "Leve keeps your workouts, routines, notes, body measurements and settings on its sync server, run on Cloudflare",
    );
    expect(screen()).toContain("You can withdraw it at any time by deleting your account");
    expect(screen()).toContain("nothing from this phone goes to the server");
    const policy = [...document.querySelectorAll<HTMLElement>("[role=link], a")].find((element) =>
      element.textContent?.includes("Read the privacy policy"),
    );
    if (!policy) throw Error("Missing the privacy policy link");
    await act(async () => policy.click());
    expect(opened).toEqual(["https://leve.timweb.app/privacy"]);

    expect(consentServer.requests).toEqual([]);
    await tap("Agree and sync");
    // The server records it, by its own clock: the phone sends the wording and its build, no time.
    expect(consentServer.requests).toEqual([
      {
        url: "https://sync.test/account/consent",
        authorization: "Bearer token-user_1",
        body: { version: 1, app: "leve local" },
      },
    ]);
    // The phone writes nothing to the account itself, and fetches the server's copy.
    expect(clerk.metadata).toEqual({ theme: "kept" });
    expect(clerk.calls).toContain("reload user");
    expect(clerk.publicMetadata).toEqual({ healthDataConsent: recorded });
    expect(session().options).toMatchObject({ account: "user_1", server: "https://sync.test" });
    expect(screen()).not.toContain(question);
  });

  it("signs out and syncs nothing when the person doesn't agree", async () => {
    await render();
    await tap("Don't sync and sign out");
    expect(clerk.calls).toContain("signOut");
    expect(clerk.signedIn).toBe(false);
    expect(signedOutOnPurpose()).toBe(true);
    await render();
    expect(sessions.created).toHaveLength(0);
    expect(screen()).not.toContain(question);
  });

  it("keeps asking when the server didn't record the answer, with pausing as the way out", async () => {
    for (const answer of ["offline", 503] as const) {
      consentServer.answer = answer;
      setSyncPaused(false);
      await render();
      await tap("Agree and sync");
      expect(screen()).toContain("Your answer wasn't saved");
      expect(sessions.created).toHaveLength(0);
      await tap("Pause sync");
      expect(syncPaused()).toBe(true);
      expect(sessions.created).toHaveLength(0);
      expect(screen()).not.toContain(question);
    }
  });

  it("lets people scroll to all the actions below the consent text", async () => {
    await render();
    const dialog = document.querySelector("[role=dialog]");
    const scroller = [...(dialog?.querySelectorAll("div") ?? [])].find(
      (view) => getComputedStyle(view).overflowY === "auto",
    );
    expect(scroller?.textContent).toContain(question);
    expect(scroller?.textContent).toContain("Agree and sync");
    expect(scroller?.textContent).toContain("Don't sync and sign out");
    expect(scroller?.textContent).toContain("Delete account in Settings");
  });

  it("doesn't ask again on this phone after a restart when the copy at Clerk is missing", async () => {
    consentServer.copies = false;
    await render();
    await tap("Agree and sync");
    expect(sessions.created).toHaveLength(1);
    // The app starts again: nothing at Clerk says so, but the phone remembers the server's answer.
    await act(() => root.unmount());
    root = createRoot(host);
    await render();
    expect(clerk.publicMetadata).toEqual({});
    expect(screen()).not.toContain(question);
    expect(sessions.created).toHaveLength(2);
    // Only for that account.
    clerk.userId = "user_2";
    await render();
    expect(screen()).toContain(question);
  });

  it("says to try again in a minute when the server asks to slow down, and records nothing", async () => {
    consentServer.answer = 429;
    await render();
    await tap("Agree and sync");
    expect(screen()).toContain("Try again in a minute.");
    expect(sessions.created).toHaveLength(0);
    expect(screen()).toContain(question);
  });

  it("says to update when the server asks about newer terms than this build shows", async () => {
    consentServer.answer = 426;
    await render();
    await tap("Agree and sync");
    expect(screen()).toContain("Update Leve to agree, or pause sync until you can");
    expect(sessions.created).toHaveLength(0);
  });

  it("goes by the server's copy at Clerk, and by an answer an earlier Leve kept itself", async () => {
    clerk.publicMetadata = { healthDataConsent: recorded };
    await render();
    expect(screen()).not.toContain(question);
    expect(sessions.created).toHaveLength(1);

    // Earlier builds kept the answer in the user's own metadata; the server takes it on.
    clerk.publicMetadata = {};
    clerk.userId = "user_2";
    clerk.metadata = { healthDataConsent: { version: 1, givenAt: "2026-11-20T08:00:00.000Z" } };
    await render();
    expect(screen()).not.toContain(question);
    expect(sessions.created).toHaveLength(2);
    expect(consentServer.requests).toEqual([]);
  });

  it("asks when the server holds no consent, whatever Clerk shows, and syncs once it recorded it", async () => {
    clerk.metadata = { healthDataConsent: { version: 1, givenAt: "2026-11-20T08:00:00.000Z" } };
    await render();
    expect(screen()).not.toContain(question);
    await act(async () => session().report({ prompt: { kind: "consent" } }));
    expect(screen()).toContain(question);
    // Settings stays uncovered, and says sync waits.
    route.path = "/settings";
    await render();
    expect(screen()).not.toContain(question);
    expect(screen()).toContain("Nothing syncs until you agree");
    route.path = "/exercises";
    await render();

    await tap("Agree and sync");
    expect(consentServer.requests).toHaveLength(1);
    // The same session goes on.
    expect(sessions.created).toHaveLength(1);
    expect(session().calls).toContain("consent given");
    await act(async () => session().report({ prompt: null }));
    expect(screen()).not.toContain(question);
  });

  it("asks another account that signs in on this phone for its own consent", async () => {
    await render();
    await tap("Agree and sync");
    expect(sessions.created).toHaveLength(1);
    clerk.userId = "user_2";
    clerk.metadata = {};
    clerk.publicMetadata = {};
    await render();
    expect(sessions.created).toHaveLength(1);
    expect(screen()).toContain(question);
  });

  it("says that data synced before Leve asked stays until the account is deleted", async () => {
    data.account = "user_1";
    data.server = "https://sync.test";
    await render();
    expect(sessions.created).toHaveLength(0);
    expect(screen()).toContain("Workouts synced before Leve asked stay on the server");
    expect(screen()).not.toContain("nothing from this phone goes to the server");
    await tap("Delete account in Settings");
    expect(route.pushed).toEqual(["/settings"]);
  });

  it("leaves Settings uncovered to delete the account instead, and says sync waits", async () => {
    // The account may have synced from another phone before Leve asked.
    await render();
    await tap("Delete account in Settings");
    expect(route.pushed).toEqual(["/settings"]);
    route.path = "/settings";
    await render();
    expect(screen()).not.toContain(question);
    expect(screen()).toContain("Nothing syncs until you agree");
    expect(sessions.created).toHaveLength(0);
    // Leaving Settings asks again.
    route.path = "/exercises";
    await render();
    expect(screen()).toContain(question);
  });

  it("opens the consent question from the Settings header and starts sync after agreement", async () => {
    route.path = "/settings";
    await render();
    expect(screen()).toContain("consent needed");
    expect(screen()).not.toContain(question);
    expect(sessions.created).toHaveLength(0);

    await tap("Review");
    expect(screen()).toContain(question);
    await tap("Delete account in Settings");
    expect(route.pushed).toEqual([]);
    expect(screen()).not.toContain(question);
    expect(sessions.created).toHaveLength(0);

    await tap("Review");
    await tap("Agree and sync");
    expect(sessions.created).toHaveLength(1);
    expect(screen()).not.toContain("consent needed");
  });

  it("answers the server's consent question from Settings, and the same session goes on", async () => {
    clerk.publicMetadata = { healthDataConsent: recorded };
    await render();
    expect(sessions.created).toHaveLength(1);
    // The server holds no current record after all: it stops the session to ask.
    route.path = "/settings";
    await act(async () => session().report({ prompt: { kind: "consent" } }));
    expect(screen()).not.toContain(question);
    expect(screen()).toContain("Nothing syncs until you agree");

    await tap("Review");
    expect(screen()).toContain(question);
    await tap("Agree and sync");
    expect(consentServer.requests).toHaveLength(1);
    expect(sessions.created).toHaveLength(1);
    expect(session().calls).toContain("consent given");
  });

  it("can present the consent question again from the Train header", async () => {
    route.path = "/";
    consentServer.answer = "offline";
    await renderWithTag();
    expect(header()).toBe("Consent needed");
    await tap("Agree and sync");
    expect(screen()).toContain("Your answer wasn't saved");
    expect(sessions.created).toHaveLength(0);

    // If the native dialog was missed during navigation, its tag can try a fresh presentation.
    await tap("Consent needed");
    expect(screen()).toContain(question);
    expect(screen()).not.toContain("Your answer wasn't saved");
    consentServer.answer = 200;
    await tap("Agree and sync");
    expect(sessions.created).toHaveLength(1);
    expect(header()).toBe("");
  });

  it("asks again for consent to older wording", async () => {
    clerk.metadata = { healthDataConsent: { version: 0, givenAt: "2026-01-01T00:00:00.000Z" } };
    await render();
    expect(sessions.created).toHaveLength(0);
    expect(screen()).toContain(question);
  });

  it("neither syncs nor asks while Clerk is still loading the account", async () => {
    clerk.userLoading = true;
    await render();
    expect(sessions.created).toHaveLength(0);
    expect(screen()).not.toContain(question);
  });

  it("waits for a workout being logged here before asking", async () => {
    data.workout = true;
    route.path = "/workout/active";
    await render();
    expect(sessions.created).toHaveLength(0);
    expect(screen()).not.toContain(question);
    expect(screen()).toContain("Sync has a question for you");

    // The workout has finished saving, but its native sheet is still on screen.
    data.workout = false;
    route.path = "/workout/finish";
    await render();
    expect(screen()).not.toContain(question);
    expect(screen()).toContain("It comes up once you leave this screen.");
    expect(sessions.created).toHaveLength(0);

    route.path = "/";
    await render();
    expect(screen()).toContain(question);
  });

  it("doesn't ask for a server the person paired", async () => {
    chooseOwnServer({
      server: "https://sync.home.example",
      account: "acc-home",
      device: "dev-1",
      token: "device-token",
    });
    await render();
    expect(session().options).toMatchObject({ server: "https://sync.home.example" });
    expect(screen()).not.toContain(question);
  });
});

describe("a server the person paired", () => {
  const home = {
    server: "https://sync.home.example",
    account: "acc-home",
    device: "dev-1",
    token: "device-token",
  };

  it("syncs with it on the phone's own token, without a Clerk sign-in", async () => {
    clerk.signedIn = false;
    chooseOwnServer(home);
    await render();
    expect(session().options).toMatchObject({ server: home.server, account: "acc-home" });
    expect(await session().options.token(true)).toBe("device-token");
    // The token is kept in the keychain, for this phone only, readable once it has been unlocked.
    expect([...keychain.items.values()][0]?.options).toEqual({
      keychainAccessible: "AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY",
    });
  });

  it("says when the server no longer accepts the phone, and offers no Apple sign-in", async () => {
    chooseOwnServer(home);
    await render();
    await report({ prompt: { kind: "sign_in" } });
    pending.conflicts = [folderConflict("folder", "Training")];
    expect(screen()).toContain("sync.home.example no longer accepts this phone");
    expect(screen()).not.toContain("Sign in again");
    await tap("Open Settings");
    expect(route.pushed).toEqual(["/settings"]);
    expect(screen()).not.toContain("Open Settings");
    expect(screen()).not.toContain("Training");
    route.path = "/settings";
    await act(async () => {
      for (const listener of appState.listeners) listener("active");
    });
    expect(screen()).toContain("Connect again in Settings using a new pairing link.");
    await report({ prompt: { kind: "combine" } });
    expect(screen()).toContain("Your account already has data");
    expect(screen()).toContain("Pausing sync keeps them on this phone only.");
  });

  it("says it isn't syncing during a workout when the server no longer accepts the phone", async () => {
    chooseOwnServer(home);
    data.workout = true;
    writeDevicePreference("sync.workoutHere", "w");
    await render();
    await report({ prompt: { kind: "sign_in" } });
    expect(screen()).not.toContain("Sync waits");
    expect(screen()).toContain("Not syncing · connect again after this workout");
    expect(screen()).toContain(
      "sync.home.example no longer accepts this phone, so changes aren't syncing.",
    );
    expect(document.querySelector("output")?.dataset.tone).toBe("problem");
  });

  it("can't put off connecting again: leaving Settings unconnected asks again, or sync pauses", async () => {
    chooseOwnServer(home);
    route.path = "/";
    await render();
    await report({ prompt: { kind: "sign_in" } });
    expect(screen()).not.toContain("Not now");
    await tap("Open Settings");
    route.path = "/history";
    await render();
    expect(screen()).toContain("Open Settings");
    await tap("Open Settings");
    route.path = "/settings";
    await render();
    expect(screen()).toContain("Connect again in Settings using a new pairing link.");
    expect(screen()).not.toContain("Open Settings");
    route.path = "/";
    await render();
    expect(screen()).toContain("no longer accepts this phone");
    await tap("Pause sync");
    await render();
    expect(syncPaused()).toBe(true);
    expect(screen()).toContain("stay on this phone until you resume");
  });

  it("keeps never-synced data on the phone by pausing, not by leaving for another server", async () => {
    const other = { ...home, server: "https://other.example", device: "d2" };
    chooseOwnServer(other);
    chooseOwnServer(home);
    await render();
    await report({ prompt: { kind: "combine" } });
    expect(screen()).toContain("Pausing sync keeps them on this phone only.");
    expect(screen()).not.toContain("disconnect");
    expect(screen()).not.toContain("sign out");
    await tap("Pause sync");
    await render();
    expect(syncPaused()).toBe(true);
    expect(ownServer()).toEqual(home);
    expect(session().calls).not.toContain("combine");
    expect(session().calls).not.toContain("replace");
    forgetDevicePreferences();
    expect(syncPaused()).toBe(true);
  });

  it("warns when a paired Combine pause only lasts until restart and lets it be saved again", async () => {
    const preferences = "document/leve-device-preferences.json";
    files.set(preferences, "invalid");
    chooseOwnServer(home);
    await render();
    await report({ prompt: { kind: "combine" } });
    await tap("Pause sync");
    expect(session().calls).toContain("stop");
    expect(screen()).toContain("Sync can restart when you reopen the app.");
    files.set(preferences, "{}");
    await tap("Save pause");
    expect(screen()).not.toContain("Sync can restart when you reopen the app.");
    forgetDevicePreferences();
    expect(syncPaused()).toBe(true);
  });

  it.each([false, true])(
    "offers a way back when leaving for Leve while signed out (previous sign-out: %s)",
    async (signedOut) => {
      chooseOwnServer(home);
      chooseBuiltInServer();
      clerk.signedIn = false;
      setSignedOutOnPurpose(signedOut);
      data.server = home.server;
      data.account = home.account;
      await render();
      expect(screen()).not.toContain("Your sign-in has run out");
      expect(screen()).toContain("This phone's data belongs to sync.home.example");
      await tap("Switch back");
      expect(ownServer()).toEqual(home);
    },
  );

  it("says so when a paired server was left in a build without a server of its own", async () => {
    config.builtIn = false;
    chooseOwnServer(home);
    chooseBuiltInServer();
    data.server = home.server;
    data.account = home.account;
    await render();
    expect(screen()).toContain("Not syncing");
    expect(screen()).toContain("This phone's data belongs to sync.home.example");
    keychain.failWrites = true;
    await tap("Switch back");
    expect(ownServer()).toBeNull();
    expect(screen()).toContain("Switching back didn't work. Try again.");
    keychain.failWrites = false;
    await tap("Switch back");
    await render();
    expect(ownServer()).toEqual(home);
    expect(session().options).toMatchObject({ server: home.server });
  });

  it("offers pausing sync, not Not now, when another server's data has nowhere to go back to", async () => {
    chooseOwnServer(home);
    await render();
    // The data belongs to a server this phone no longer has a pairing for.
    data.server = "https://gone.example";
    data.account = "someone";
    data.unsyncedCount = 1;
    await report({ prompt: { kind: "switch", reason: "server" } });
    expect(screen()).toContain("Bring them to this server");
    expect(screen()).not.toContain("Not now");
    expect(screen()).not.toContain("switch back");
    await tap("Pause sync");
    await render();
    expect(syncPaused()).toBe(true);
  });

  it("keeps unsynced changes by switching back to the server they belong to", async () => {
    chooseOwnServer(home);
    await render();
    // The data belongs to the build's own server, where switching back goes.
    data.server = "https://sync.test";
    data.account = "user_1";
    data.unsyncedCount = 2;
    await report({ prompt: { kind: "switch", reason: "server" } });
    expect(screen()).toContain("2 changes that haven't reached the previous server");
    expect(screen()).not.toContain("Keep them and sign out");
    await tap("Keep them and switch back");
    // Back on the build's own server, signed in with Clerk.
    expect(ownServer()).toBeNull();
    expect(session().options).toMatchObject({ server: "https://sync.test", account: "user_1" });
  });

  it("offers going back to the paired server after leaving it for the build's own", async () => {
    chooseOwnServer(home);
    chooseBuiltInServer();
    await render();
    data.server = home.server;
    data.account = home.account;
    data.unsyncedCount = 1;
    await report({ prompt: { kind: "switch", reason: "server" } });
    await tap("Keep them and switch back");
    expect(ownServer()).toEqual(home);
    expect(session().options).toMatchObject({ server: home.server });
  });

  it("keeps both pairings when sync is turned off during a pending server move", async () => {
    const next = { ...home, server: "https://other.example", device: "d2" };
    chooseOwnServer(home);
    chooseOwnServer(next);
    data.server = home.server;
    data.account = home.account;
    turnSyncOff();
    forgetServerChoice();
    forgetDevicePreferences();
    await render();

    const stored = JSON.parse(keychain.items.get("sync.ownServer")?.value ?? "{}");
    expect(stored).toMatchObject({ current: next, previous: home, mode: "local" });
    expect(syncPaused()).toBe(true);
    expect(sessions.created).toHaveLength(0);
    expect(screen()).toContain("This phone's data belongs to sync.home.example");
    await tap("Switch back");
    expect(ownServer()).toEqual(home);
    expect(sessions.created).toHaveLength(0);
    await tap("Resume");
    expect(session().options).toMatchObject({ server: home.server, account: home.account });
  });

  it("restarts syncing when another server is paired", async () => {
    chooseOwnServer(home);
    await render();
    const first = session();
    await act(async () =>
      chooseOwnServer({
        ...home,
        server: "https://other.example",
        device: "d2",
        token: "other-token",
      }),
    );
    expect(first.calls).toContain("stop");
    expect(session().options.server).toBe("https://other.example");
    // The old session, should it still ask, gets the old server's token, never the new one's.
    expect(await first.options.token(false)).toBe("device-token");
    expect(await session().options.token(false)).not.toBe(await first.options.token(false));
  });

  it("offers switching back only to where the phone's data belongs", async () => {
    // Paired once, then back on the build's own server; the data is a Clerk account's.
    chooseOwnServer(home);
    chooseBuiltInServer();
    data.server = "https://sync.test";
    data.account = "user_0";
    await render();
    data.unsyncedCount = 1;
    await report({ prompt: { kind: "switch", reason: "account" } });
    expect(screen()).toContain("Keep them and sign out");
    expect(screen()).not.toContain("switch back");
  });

  it("offers no way back when none of the saved connections matches the account", async () => {
    chooseOwnServer({ ...home, server: "https://third.example", device: "d3" });
    chooseOwnServer(home);
    data.server = "https://sync.test";
    data.account = "user_0";
    await render();
    data.unsyncedCount = 1;
    await report({ prompt: { kind: "switch", reason: "server" } });
    expect(screen()).toContain("Bring them to this server");
    expect(screen()).not.toContain("switch back");
  });

  it("can return to the account that owns the data even if the previous choice was another pairing", async () => {
    chooseOwnServer({ ...home, server: "https://third.example", device: "d3" });
    chooseOwnServer(home);
    data.server = "https://sync.test";
    data.account = "user_1";
    await render();
    await report({ prompt: { kind: "switch", reason: "server" } });
    await tap("Keep them and switch back");
    expect(session().options).toMatchObject({ server: "https://sync.test", account: "user_1" });
  });

  it("syncs nowhere while the keychain can't be read", async () => {
    chooseOwnServer(home);
    forgetServerChoice();
    keychain.failReads = true;
    await render();
    expect(sessions.created).toEqual([]);
    keychain.failReads = false;
  });
  it("never falls back to Leve if the keychain unlocks between reads", async () => {
    chooseOwnServer(home);
    forgetServerChoice();
    keychain.failNextRead = true;

    await render();
    expect(sessions.created).toEqual([]);
    await act(async () => {
      for (const listener of appState.listeners) listener("active");
    });
    expect(sessions.created.map((entry) => entry.options.server)).toEqual([home.server]);
  });

  it("shows conflicts for the paired account after a server switch is settled", async () => {
    chooseOwnServer(home);
    data.account = "user_1";
    data.server = "https://sync.test";
    pending.conflicts = [folderConflict("folder", "Training")];
    await render();
    expect(screen()).not.toContain("Training");

    data.account = home.account;
    data.server = home.server;
    await report({ lastSynced: Date.now() });
    expect(screen()).toContain("Training");
  });

  it("doesn't switch back to a Leve session kept by a failed local-mode sign-out", async () => {
    clerk.signOutFails = true;
    turnSyncOff();
    await render();
    expect(clerk.signedIn).toBe(true);
    // Pairing in Settings resumes sync.
    chooseOwnServer(home);
    setSyncPaused(false);
    // The data still belongs to that Leve account, with changes waiting.
    data.server = "https://sync.test";
    data.account = "user_1";
    data.unsyncedCount = 2;
    await render();
    await report({ prompt: { kind: "switch", reason: "server" } });
    expect(screen()).toContain("2 changes that haven't reached the previous server");
    expect(screen()).not.toContain("switch back");
  });

  it("doesn't sync with a kept Leve session when no server is chosen and Leve needs a sign-in", async () => {
    // Stored by an earlier build of this change: no server, and a fresh Apple sign-in required.
    forgetServerChoice();
    keychain.items.set("sync.ownServer", {
      value: JSON.stringify({ current: null, previous: home, leveSignInRequired: true }),
      options: undefined,
    });
    await render();
    expect(sessions.created).toHaveLength(0);
    expect(clerk.calls).toEqual(["signOut"]);
  });

  it("doesn't offer to switch back into a different Clerk account", async () => {
    data.server = "https://sync.test";
    data.account = "user_0";
    data.unsyncedCount = 1;
    chooseOwnServer(home);
    await render();
    await report({ prompt: { kind: "switch", reason: "server" } });
    expect(screen()).not.toContain("switch back");
  });

  it("offers to bring the phone's data along to another server, even with all of it synced", async () => {
    chooseOwnServer(home);
    data.server = "https://sync.test";
    data.account = "user_1";
    await render();
    data.unsyncedCount = 0;
    await report({ prompt: { kind: "switch", reason: "server" } });
    expect(screen()).toContain(
      "Bringing your data adds it to account “acc-home” on sync.home.example.",
    );
    expect(screen()).toContain("That server keeps its copy.");
    await tap("Bring them to this server");
    expect(session().calls).toContain("move");
    expect(session().calls).not.toContain("replace");
  });

  it("starts from the new server's data only when asked", async () => {
    chooseOwnServer(home);
    data.server = "https://sync.test";
    data.account = "user_1";
    await render();
    data.unsyncedCount = 3;
    await report({ prompt: { kind: "switch", reason: "server" } });
    await tap("Delete 3 changes and start over");
    expect(screen()).toContain("Delete unsynced changes?");
    expect(session().calls).not.toContain("replace");
    await tap("Delete and start over");
    expect(session().calls).toContain("replace");
    expect(session().calls).not.toContain("move");
  });
  it("asks for an update instead of offering to move unreadable records", async () => {
    chooseOwnServer(home);
    data.server = "https://sync.test";
    data.account = "user_1";
    data.unavailableRecords = true;
    try {
      await render();
      await report({ prompt: { kind: "switch", reason: "server" } });
      expect(screen()).toContain("Update Leve before moving");
      expect(screen()).not.toContain("Bring them to this server");
      expect(screen()).toContain("Save a copy first");
    } finally {
      data.unavailableRecords = false;
    }
  });
});

const folderConflict = (key: string, title: string): Conflict => ({
  key,
  title,
  subtitle: "Folder",
  records: [],
  phone: {
    lines: [{ label: "Name", value: `${title} B` }],
    choosable: true,
    confirm: "Keep this version",
  },
  account: {
    lines: [{ label: "Name", value: `${title} A` }],
    choosable: true,
    confirm: "Keep this version",
  },
});

it("goes through conflicts one at a time, with nothing chosen in advance", async () => {
  pending.conflicts = [
    folderConflict("routine_folder:f1", "Push"),
    folderConflict("routine_folder:f2", "Pull"),
  ];
  await render();
  expect(screen()).toContain("Changed in two places");
  expect(screen()).toContain("1 of 2");
  expect(screen()).toContain("Push B");
  expect(screen()).toContain("Push A");
  // Nothing chosen yet: the confirm can't be pressed, and there is no way to put it off.
  await tap("Choose a version");
  expect(pending.settled).toEqual([]);
  expect(document.querySelector("[aria-label=Cancel]")).toBeNull();
  expect(screen()).not.toContain("Not now");

  await tap("In your account: Name Push A");
  await tap("Keep this version");
  expect(pending.settled).toEqual([["routine_folder:f1", "account"]]);
  await render();
  expect(screen()).toContain("2 of 2");
  expect(screen()).toContain("Pull B");
  // The next one starts with nothing chosen again.
  await tap("Choose a version");
  expect(pending.settled).toHaveLength(1);
  await tap("On this phone: Name Pull B");
  await tap("Keep this version");
  expect(pending.settled).toEqual([
    ["routine_folder:f1", "account"],
    ["routine_folder:f2", "phone"],
  ]);
  await render();
  expect(screen()).toBe("");
});

it("waits for this phone's workout to end, and says why a choice was refused", async () => {
  pending.conflicts = [folderConflict("routine_folder:f1", "Push")];
  data.workout = true;
  writeDevicePreference("sync.workoutHere", "w");
  await render();
  expect(screen()).not.toContain("Changed in two places");
  expect(screen()).toContain("It comes up once this workout ends.");
  data.workout = false;
  await render();
  pending.refuse = "This changed in the meantime. Have a look at the latest versions.";
  await tap("On this phone: Name Push B");
  await tap("Keep this version");
  expect(screen()).toContain("This changed in the meantime.");
  expect(pending.settled).toEqual([]);
  // Nothing stays picked: the person looks again before choosing.
  expect(screen()).toContain("Choose a version");
});

it("can't keep a phone version that can't be kept", async () => {
  pending.conflicts = [
    {
      ...folderConflict("routine_folder:f1", "Push"),
      phone: {
        lines: [{ label: "Name", value: "Couldn't be saved" }],
        choosable: false,
        confirm: "",
        why: "This phone's change couldn't be saved in your account.",
      },
      account: {
        lines: [{ label: "Name", value: "Push" }],
        choosable: true,
        confirm: "Undo my change",
      },
    },
  ];
  await render();
  expect(screen()).toContain("couldn't be saved in your account");
  await tap("On this phone: Name Couldn't be saved");
  await tap("Choose a version");
  expect(pending.settled).toEqual([]);
  await tap("In your account: Name Push");
  await tap("Undo my change");
  expect(pending.settled).toEqual([["routine_folder:f1", "account"]]);
});

it("offers trying a refused change again, saying so, with pausing still on offer", async () => {
  clerk.signedIn = true;
  pending.conflicts = [
    {
      ...folderConflict("routine_folder:f1", "Push"),
      phone: {
        lines: [{ label: "Name", value: "Push B (couldn't be saved)" }],
        choosable: true,
        confirm: "Try again",
        retry: "Your account didn't take this change. Trying again sends it unchanged.",
      },
      account: {
        lines: [{ label: "Name", value: "Push" }],
        choosable: true,
        confirm: "Undo my change",
      },
    },
  ];
  await render();
  expect(screen()).toContain("Trying again sends it unchanged.");
  expect(screen()).toContain("Pause sync");
  await tap("On this phone: Name Push B (couldn't be saved)");
  await tap("Try again");
  expect(pending.settled).toEqual([["routine_folder:f1", "phone"]]);
});

it("offers pausing sync for a conflict whose phone version can't be kept yet", async () => {
  clerk.signedIn = true;
  pending.conflicts = [
    {
      ...folderConflict("routine_folder:f1", "Push"),
      phone: {
        lines: [{ label: "Name", value: "Push B" }],
        choosable: false,
        confirm: "Keep this version",
        why: "Your sync server needs an update before it can take this version.",
      },
    },
  ];
  await render();
  expect(screen()).toContain("Your sync server needs an update");
  await tap("Pause sync");
  expect(pending.settled).toEqual([]);
  expect(screen()).not.toContain("Changed in two places");
  expect(screen()).toContain("Sync paused");
  // A conflict both sides of which can be kept offers no pause.
  await tap("Resume");
  pending.conflicts = [folderConflict("routine_folder:f2", "Pull")];
  await render();
  expect(screen()).toContain("Pull B");
  expect(screen()).not.toContain("Pause sync");
});

it("leads a conflict reviewed on its screen there, stays away meanwhile, and asks again on leaving", async () => {
  pending.conflicts = [
    {
      ...folderConflict("workout:w1", "Pull Day"),
      subtitle: null,
      review: {
        target: { pathname: "/workout/[id]", params: { id: "w1" } },
        message: "Deleted in your account, but this phone has changes in it.",
      },
    },
  ];
  await render();
  expect(screen()).toContain("Deleted in your account, but this phone has changes in it.");
  // No choosing here: reviewing, or pausing sync if the review can't settle it yet.
  expect(screen()).not.toContain("Choose a version");
  expect(screen()).toContain("Pause sync");
  await tap("Review it");
  expect(route.pushed).toEqual([{ pathname: "/workout/[id]", params: { id: "w1" } }]);
  expect(screen()).toBe("");
  route.path = "/workout/w1";
  await render();
  expect(screen()).toBe("");
  // Left the review with the conflict still there: the popup asks again.
  route.path = "/history";
  await render();
  await render();
  expect(screen()).toContain("Review it");
});

it("keeps a question off the screens above the live workout, even one from another phone", async () => {
  pending.conflicts = [folderConflict("workout:w1", "Leg Day")];
  // An exercise opened from the live workout, which runs on another phone: none is logged here.
  route.path = "/exercise/bench";
  route.params = { id: "bench", ...ABOVE_MODAL };
  await render();
  expect(screen()).toContain("Sync waits");
  expect(screen()).not.toContain("Leg Day");
  // The same page opened from the tabs is asked on.
  route.params = { id: "bench" };
  await render();
  expect(screen()).toContain("Leg Day");
});

it("asks again after leaving a review screen it was already on", async () => {
  route.path = "/history";
  pending.conflicts = [
    {
      ...folderConflict("workout:w1", "Leg Day"),
      subtitle: null,
      review: {
        target: { pathname: "/(tabs)/history" },
        message: "Deleted on this phone, but changed in your account since.",
      },
    },
  ];
  await render();
  await tap("Review it");
  expect(screen()).toBe("");
  route.path = "/";
  await render();
  await render();
  expect(screen()).toContain("Review it");
});

it("asks once more, with a copy offered, before deleting work kept nowhere else", async () => {
  pending.conflicts = [
    {
      ...folderConflict("workout:w1|workout:w1", "Offline Day"),
      phone: {
        lines: [{ label: "Holds", value: "1 exercise · 3 sets" }],
        choosable: false,
        confirm: "Keep the workout",
        why: "This phone's change couldn't be saved in your account.",
      },
      account: {
        lines: [{ label: "Workout", value: "Not in your account" }],
        choosable: true,
        confirm: "Delete it",
        warning:
          "Your account has no copy of this phone's version, so deleting it can't be undone.",
      },
    },
  ];
  await render();
  await tap("In your account: Workout Not in your account");
  await tap("Delete it");
  expect(pending.settled).toEqual([]);
  expect(screen()).toContain("so deleting it can't be undone");
  // A double tap doesn't count as the second confirm.
  await tap("Delete it for good");
  expect(pending.settled).toEqual([]);
  await tap("Save a copy first");
  expect(data.exported).toBe(1);
  expect(screen()).toContain("A copy is saved.");
  await act(() => new Promise((resolve) => setTimeout(resolve, 650)));
  await tap("Delete it for good");
  expect(pending.settled).toEqual([["workout:w1|workout:w1", "account"]]);
});

it("shows the same note on screens drawn above the app, such as the live workout", async () => {
  clerk.signedIn = true;
  const above = document.createElement("div");
  document.body.append(above);
  const modal = createRoot(above);
  await act(async () => modal.render(h(SyncLine)));
  expect(above.textContent).toBe("");
  data.workout = true;
  writeDevicePreference("sync.workoutHere", "w");
  await render();
  await report({ prompt: { kind: "update" } });
  expect(above.textContent).toBe("Sync waits · 1 question after this workout");
  const line = above.querySelector("[role=button]")?.parentElement;
  if (!line) throw Error("Missing sync line");
  const styles = getComputedStyle(line);
  expect(styles.backgroundColor).toMatch(/^rgba?\(\d+, \d+, \d+(?:, 1(?:\.0+)?)?\)$/);
  expect(styles.borderBottomWidth).toBe("1px");
  data.workout = false;
  await render();
  expect(above.textContent).toBe("");
  await act(async () => modal.unmount());
  above.remove();
});

it("draws the line over the live workout's scrim as one solid band with the status bar", async () => {
  const above = document.createElement("div");
  document.body.append(above);
  const modal = createRoot(above);
  const band = () => above.querySelector<HTMLElement>("[data-testid=sync-line-band]");
  await act(async () => modal.render(h(SyncLineOverSheet, { top: 47 })));
  // Nothing while all is well: the scrim shows, as without a note.
  expect(band()).toBeNull();
  await render();
  await act(async () => setSyncPaused(true));
  const shown = band();
  if (!shown) throw Error("Missing sync line band");
  expect(shown.textContent).toBe("Sync pausedResume");
  const styles = getComputedStyle(shown);
  // Opaque, and up over the status bar the screen pads for. The caption's row takes the bottom
  // 14 pt of that padding, so its targets are 44 pt tall where it looks 30 pt under the status bar.
  expect(styles.backgroundColor).toMatch(/^rgba?\(\d+, \d+, \d+(?:, 1(?:\.0+)?)?\)$/);
  expect(styles.marginTop).toBe("-47px");
  expect(styles.paddingTop).toBe("33px");
  // The scrim's own colour, opaque, so it matches the scrim around the sheet's corners.
  expect(styles.backgroundColor).toMatch(css(paper.veil.ground));
  // A quiet caption, centred, with no hairline: the sheet's own edge sets it apart.
  const line = shown.querySelector("[role=button]")?.parentElement;
  if (!line) throw Error("Missing sync line");
  expect(getComputedStyle(line).justifyContent).toBe("center");
  expect(getComputedStyle(line).borderBottomWidth).not.toBe("1px");
  expect(getComputedStyle(line).minHeight).toBe("44px");
  expect(getComputedStyle(line).paddingTop).toBe("14px");
  await act(async () => setSyncPaused(false));
  expect(band()).toBeNull();
  // A question waiting for the workout says so, and opens the details on tap.
  data.workout = true;
  writeDevicePreference("sync.workoutHere", "w");
  await render();
  await report({ prompt: { kind: "update" } });
  expect(band()?.textContent).toBe("Sync waits · 1 question after this workout");
  // In ink that reads on the scrim's colour, not the ground's.
  const [label, reason] = [...(band()?.querySelectorAll("span") ?? [])];
  expect(label && getComputedStyle(label).color).toMatch(css(paper.veil.ink));
  expect(reason && getComputedStyle(reason).color).toMatch(css(paper.veil.ink2));
  const caption = band()?.querySelector<HTMLElement>("[role=button]");
  if (!caption) throw Error("Missing sync caption");
  const closes = () => document.querySelectorAll("[aria-label=Close]").length;
  expect(closes()).toBe(0);
  await act(async () => caption.click());
  expect(closes()).toBeGreaterThan(0);
  await act(async () => document.querySelector<HTMLElement>("[aria-label=Close]")?.click());
  expect(closes()).toBe(0);
  data.workout = false;
  await render();
  await act(async () => modal.unmount());
  above.remove();
});

/** Matches `hex` (#RRGGBB) as a computed, opaque CSS colour. */
function css(hex: string) {
  const rgb = hex.match(/[0-9A-F]{2}/gi)?.map((part) => Number.parseInt(part, 16));
  return new RegExp(`^rgba?\\(${rgb?.join(", ")}(?:, 1(?:\\.0+)?)?\\)$`);
}

/** The tag the week bar shows on the tabs, drawn on its own beside SyncHost. */
async function renderWithTag() {
  await act(() =>
    root.render(h("div", null, h("header", null, h(SyncTag)), h(SyncHost), h(NoteDetails))),
  );
}
const tone = () => document.querySelector("output")?.getAttribute("data-tone");
const header = () => document.querySelector("header")?.textContent ?? "";

it("says it in the week bar on the tabs, with the details a tap away", async () => {
  route.path = "/";
  writeLastSynced(Date.parse("2026-11-26T18:02:00"));
  await renderWithTag();
  await act(async () => setSyncPaused(true));
  expect(header()).toBe("Paused");
  expect(tone()).toBe("quiet");
  await tap("Sync paused. New workouts and changes stay on this phone until you resume.");
  expect(screen()).toMatch(/Last synced (26 Nov|Nov 26), /);
  await tap("Sync settings");
  expect(route.pushed).toEqual(["/settings"]);
  expect(screen()).not.toContain("Last synced");
  await tap("Sync paused. New workouts and changes stay on this phone until you resume.");
  await tap("Resume");
  expect(syncPaused()).toBe(false);
  expect(header()).toBe("");
  expect(screen()).not.toContain("Last synced");
});

it("shows a line with the reason and the action on screens without the week bar", async () => {
  await render();
  await act(async () => setSyncPaused(true));
  expect(screen()).toContain("Sync paused");
  await tap("Resume");
  expect(syncPaused()).toBe(false);
  expect(screen()).toBe("");

  // A problem says why, in red, with the whole message in its details.
  data.unsynced = true;
  await report({ lastSynced: Date.now() - 2 * 24 * 60 * 60_000 });
  expect(screen()).toMatch(/^Not syncing · since (\d+ \w+|\w+ \d+)/);
  expect(tone()).toBe("problem");
  await tap("Not syncing");
  expect(screen()).toContain("They're safe on this phone, and Leve keeps trying.");
  expect(screen()).toContain("Sync settings");
});

/** A screen that says where it starts, as screens pad for the status bar. */
function Screen() {
  const insets = useSafeAreaInsets();
  return h("main", null, `starts at ${insets.top}`);
}

it("puts the line over the top of screens that don't show the note themselves, and moves them down", async () => {
  // As the stack calls it, with the screen as its child.
  const layout = SyncLineLayout as (props: {
    route: { name: string };
    children?: ReactElement;
  }) => ReactElement;
  const screens = (name: string) => h(layout, { route: { name } }, h(Screen));
  const main = () => document.querySelector("main")?.textContent;
  const offset = () => {
    const frame = document.querySelector<HTMLElement>("[data-testid=sync-line-screen]");
    return frame ? getComputedStyle(frame).paddingTop : null;
  };
  await act(() => root.render(h("div", null, h(SyncHost), screens("settings"))));
  expect(screen()).toBe("starts at 47");
  expect(offset()).not.toBe("45px");
  await act(async () => setSyncPaused(true));
  expect(screen()).toBe("Sync pausedResumestarts at 47");
  const line = document.querySelector("[aria-label=Resume]")?.parentElement;
  if (!line?.parentElement?.parentElement) throw Error("Missing sync line dock");
  expect(getComputedStyle(line).borderBottomWidth).toBe("1px");
  expect(getComputedStyle(line.parentElement.parentElement).paddingLeft || "0px").toBe("0px");
  // Down by the line's height; the screen still pads for the status bar, and so do the sheets and
  // dialogs it opens, which read the same insets.
  expect(offset()).toBe("45px");
  // The screen is the same one, not a new one.
  const shown = document.querySelector("main");
  await act(async () => setSyncPaused(false));
  expect(document.querySelector("main")).toBe(shown);
  expect(main()).toBe("starts at 47");
  expect(offset()).not.toBe("45px");

  // The tabs say it in the week bar, and the live workout and its summary over their sheet.
  await act(async () => setSyncPaused(true));
  for (const name of ["(tabs)", "workout/active", "workout/finish"]) {
    await act(() => root.render(h("div", null, h(SyncHost), screens(name))));
    expect(screen()).toBe("starts at 47");
  }
});

it("closes the details when the note goes, and doesn't bring them back with the next", async () => {
  route.path = "/";
  await renderWithTag();
  await act(async () => setSyncPaused(true));
  await tap("Sync paused. New workouts and changes stay on this phone until you resume.");
  expect(screen()).toContain("Sync settings");
  await act(async () => setSyncPaused(false));
  expect(screen()).not.toContain("Sync settings");
  await act(async () => setSyncPaused(true));
  expect(header()).toBe("Paused");
  expect(screen()).not.toContain("Sync settings");
});

it("doesn't offer Settings twice when the note's own action opens it", async () => {
  data.account = "user_1";
  data.server = "https://sync.test";
  setSignedOutOnPurpose(true);
  clerk.signedIn = false;
  await render();
  expect(screen()).toContain("Signed out");
  await tap("Signed out");
  expect(screen()).toContain("until you sign in");
  expect(screen()).not.toContain("Sync settings");
  await tap("Sign in");
  expect(route.pushed).toEqual(["/settings"]);
});

it("drops an action that only opens Settings on Settings and while a workout is logged", async () => {
  data.account = "user_1";
  data.server = "https://sync.test";
  setSignedOutOnPurpose(true);
  clerk.signedIn = false;
  const signIn = () => document.querySelector("[aria-label='Sign in']");
  // Settings itself, and the live workout and its summary: there Settings would open as a page
  // sheet over the workout's own.
  for (const path of ["/settings", "/workout/active", "/workout/finish"]) {
    route.path = path;
    await render();
    expect(screen()).toContain("Signed out");
    expect(signIn()).toBeNull();
    await tap("Signed out");
    expect(screen()).toContain("until you sign in");
    expect(signIn()).toBeNull();
    expect(screen()).not.toContain("Sync settings");
    await tap("Close");
  }
  expect(route.pushed).toEqual([]);
  // Anywhere else the line keeps it.
  route.path = "/exercises";
  await render();
  await tap("Sign in");
  expect(route.pushed).toEqual(["/settings"]);
});

it("offers no way to Settings on a screen opened from the live workout", async () => {
  // As the stack calls the layout, with the route: the live workout marks the screens it opens.
  const layout = SyncLineLayout as (props: {
    route: { name: string; params?: object };
    children?: ReactElement;
  }) => ReactElement;
  const exercise = (fromWorkout: boolean) =>
    act(() =>
      root.render(
        h(
          "div",
          null,
          h(SyncHost),
          h(
            layout,
            {
              route: {
                name: "exercise/[id]",
                params: { id: "bench", ...(fromWorkout ? ABOVE_MODAL : {}) },
              },
            },
            h(Screen),
          ),
        ),
      ),
    );
  route.path = "/exercise/bench";
  await exercise(true);
  await act(async () => setSyncPaused(true));
  await tap("Sync paused");
  expect(screen()).toContain("Resume");
  expect(screen()).not.toContain("Sync settings");
  await tap("Close");
  // Opened from the tabs, the same screen still leads to Settings.
  await exercise(false);
  await tap("Sync paused");
  await tap("Sync settings");
  expect(route.pushed).toEqual(["/settings"]);
  await act(async () => setSyncPaused(false));

  // A note whose only action opens Settings loses it there too.
  route.pushed = [];
  data.account = "user_1";
  data.server = "https://sync.test";
  setSignedOutOnPurpose(true);
  clerk.signedIn = false;
  await exercise(true);
  expect(screen()).toContain("Signed out");
  expect(document.querySelector("[aria-label='Sign in']")).toBeNull();
  await tap("Signed out");
  expect(screen()).not.toContain("Sync settings");
  await tap("Close");
  expect(route.pushed).toEqual([]);
  await exercise(false);
  await tap("Sign in");
  expect(route.pushed).toEqual(["/settings"]);
});

it("offers no way to Settings from details opened on Settings", async () => {
  route.path = "/settings";
  await render();
  await act(async () => setSyncPaused(true));
  await tap("Sync paused");
  expect(screen()).toContain("Resume");
  expect(screen()).not.toContain("Sync settings");
});
