// @vitest-environment happy-dom
/// <reference lib="dom" />
import type { JsonObject } from "@leve/contract";
import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import {
  act,
  type ComponentProps,
  forwardRef,
  createElement as h,
  type ReactNode,
  useMemo,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { previewContract } from "../../../packages/contract/test/support/preview-contract.ts";
import SettingsScreen from "../app/settings.tsx";
import { forgetDevicePreferences } from "../src/data/device-preference-store.ts";
import { progressData, readSettings } from "../src/data/read.ts";
import { SettingsError, saveSettings, settingsContent } from "../src/data/settings-actions.ts";
import { readTrackRir, saveTrackRir } from "../src/data/track-rir.ts";
import { readHealthState } from "../src/health/health-state.ts";
import { palettes } from "../src/theme.ts";
import { File, files } from "./support/expo-file-system.ts";
import { keychain } from "./support/expo-secure-store.ts";
import { feedbackScheduler } from "./support/feedback.ts";
import { healthKit } from "./support/healthkit.ts";

let store: DeviceStore;
let version = 0;
let holdAppVersion = false;
const reset = vi.fn(async () => true);
const feedback = feedbackScheduler();
vi.mock("../src/health/phone-mark", () => import("../src/health/phone-mark.ios.ts"));
vi.mock("../src/ui/after-feedback.ts", () => ({
  afterFeedback: (run: () => void) => feedback.afterFeedback(run),
}));

vi.mock("react-native", async () => {
  const web = await vi.importActual<typeof import("react-native")>("react-native-web");
  // Marks each scroll view with whether it keeps a tap that lands while a keyboard is up.
  const ScrollView = forwardRef<unknown, { keyboardShouldPersistTaps?: string }>(
    function ScrollView(props, ref) {
      return h(web.ScrollView, {
        ...props,
        ref,
        dataSet: { keyboardTaps: props.keyboardShouldPersistTaps ?? "never" },
      } as ComponentProps<typeof web.ScrollView>);
    },
  );
  return { ...web, ScrollView };
});
// Mutable, so tests can stand in for local and deployed bundles.
const build = vi.hoisted(() => ({
  commit: "abc1234",
  label: "test",
  releaseNumber: undefined as string | undefined,
  sampleData: true,
  sampleDataOnRequest: false,
}));
vi.mock("../src/build-info.ts", () => ({ buildInfo: build }));
const sync = vi.hoisted(() => ({ on: false }));
vi.mock("../src/sync/sync-config.ts", () => ({
  syncEnabled: () => sync.on,
  syncServerUrl: "",
  builtInServerConfigured: () => false,
  leveSyncAvailable: () => false,
  ownServerAvailable: () => false,
}));
vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "0.1.0" } } }));
vi.mock("expo-router", () => ({
  router: { canGoBack: () => true, back: vi.fn() },
  useLocalSearchParams: () => ({}),
}));
vi.mock("../src/data/app-data.tsx", () => ({
  useAppData: () => ({
    store,
    version,
    reset,
    change: (write: (value: DeviceStore) => unknown) => {
      const result = write(store);
      if (!holdAppVersion) version++;
      return result;
    },
  }),
}));
vi.mock("../src/data/queries.ts", () => ({
  // biome-ignore lint/correctness/useExhaustiveDependencies: version marks stored data changes.
  useSettings: () => useMemo(() => readSettings(store), [store, version]),
}));
vi.mock("react-native-reanimated", () => {
  const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
  return {
    default: {
      createAnimatedComponent: (component: unknown) => component,
      View: passthrough,
      Text: ({ children }: { children?: ReactNode }) => h("span", null, children),
    },
    useAnimatedStyle: () => ({}),
    useSharedValue: (value: number) => ({ value }),
    withTiming: (value: number) => value,
    withSpring: (value: number) => value,
    withSequence: (...steps: number[]) => steps.at(-1),
    useReducedMotion: () => false,
    interpolateColor: () => "#000",
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("react-native-svg", () => ({
  default: "svg",
  Path: "path",
  Circle: "circle",
  Line: "line",
  Polyline: "polyline",
  Rect: "rect",
}));
vi.mock("../src/ui/motion.ts", () => ({
  emphasised: undefined,
  pressScale: 1,
  spring: {},
  fade: undefined,
}));
vi.mock("../src/ui/enter.tsx", () => ({
  Enter: ({ children, ...props }: { children?: ReactNode; role?: string }) =>
    h("div", { role: props.role }, children),
  StillOnOpen: ({ children }: { children?: ReactNode }) => children,
}));
// The iPhone's version, on a stand-in for HealthKit.
vi.mock("../src/health/native", () => import("../src/health/apple-health.ts"));
const pickCsv = vi.hoisted(() => vi.fn<() => Promise<string | null>>());
vi.mock("../src/data/pick-csv", () => ({ pickCsv }));
const shareCsv = vi.hoisted(() =>
  vi.fn<(name: string, csv: string) => Promise<"shared" | "dismissed" | "downloaded">>(),
);
vi.mock("../src/data/share-csv", () => ({ shareCsv }));
// Problem reports: off in a build without Sentry (tests, browsers), on where a test turns them on.
const reports = vi.hoisted(() => ({
  enabled: false,
  send: vi.fn<(report: { message: string; email?: string; screenshot?: Uint8Array }) => boolean>(),
}));
vi.mock("../src/diagnostics/sentry", () => ({
  get reportsEnabled() {
    return reports.enabled;
  },
  sendProblemReport: (report: { message: string; email?: string; screenshot?: Uint8Array }) =>
    reports.send(report),
  noteScreen: () => {},
}));
const { ScreenshotProblem } = await import("../src/data/screenshot-problem.ts");
const pickScreenshot = vi.hoisted(() => vi.fn<() => Promise<Uint8Array | null>>());
vi.mock("../src/data/pick-screenshot", () => ({ pickScreenshot }));
vi.mock("../src/ui/haptics.ts", () => ({
  haptic: { tap: () => {}, select: () => {}, warning: () => {}, success: () => {} },
}));

const SQL = await initSqlJs();
let host: HTMLDivElement;
let root: Root;
let n = 0;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  files.clear();
  forgetDevicePreferences();
  store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: `/settings-screen-${n++}.db`,
    appVersion: "test",
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  reset.mockClear();
});
afterEach(async () => {
  await act(feedback.release);
  holdAppVersion = false;
  build.releaseNumber = undefined;
  build.sampleData = true;
  build.sampleDataOnRequest = false;
  reports.enabled = false;
  reports.send.mockReset();
  pickScreenshot.mockReset();
  await act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  store.close();
});

const render = () => act(() => root.render(h(SettingsScreen)));
const byLabel = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);

it("shows which release is running while the app version stays the same across updates", async () => {
  await render();
  expect(byLabel("Leve, version 0.1.0, build test, abc1234")).not.toBeNull();
  expect(host.textContent).not.toContain(" · release ");

  build.releaseNumber = "26";
  await render();
  expect(byLabel("Leve, version 0.1.0, release 26, build test, abc1234")?.textContent).toContain(
    "version 0.1.0 · release 26",
  );

  build.releaseNumber = "27";
  await render();
  expect(byLabel("Leve, version 0.1.0, release 27, build test, abc1234")?.textContent).toContain(
    "version 0.1.0 · release 27",
  );
});

it("lets a dialog's buttons answer the first tap while its field has the keyboard up", async () => {
  // A dialog opened from a row is the scroll view's child, and React Native hands it the touch
  // first: with "never" it would take that tap to put the keyboard away.
  await render();
  const scrolls = [...document.querySelectorAll<HTMLElement>("[data-keyboard-taps]")];
  expect(scrolls.length).toBeGreaterThan(0);
  expect(scrolls.map((scroll) => scroll.dataset.keyboardTaps)).not.toContain("never");
});

async function press(label: string) {
  const target = byLabel(label);
  if (!target) throw Error(`Missing ${label}`);
  await act(async () => {
    target.click();
    // Menus find their row's place on screen before they open.
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await render();
}

it("switches a unit by tapping its sample reading", async () => {
  await render();
  expect(host.textContent).toContain("82.4");
  await press("Weight in kg");
  expect(readSettings(store).weightUnit).toBe("lbs");
  expect(host.textContent).toContain("181.7");
  await press("Distance in km");
  expect(readSettings(store).distanceUnit).toBe("miles");
  // The other units are left as they were.
  expect(readSettings(store)).toMatchObject({ shortDistanceUnit: "m", measurementUnit: "cm" });
});

const restChoices = () =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"] [role="radio"]')]
    .map((option) => option.getAttribute("aria-label") ?? "")
    .filter((label) => /^(\d|Off)/.test(label));
const chooseRest = async (label: string) => {
  const option = [...document.querySelectorAll<HTMLElement>('[role="dialog"] [role="radio"]')].find(
    (radio) => radio.getAttribute("aria-label") === label,
  );
  if (!option) throw Error(`Missing ${label}`);
  await act(async () => option.click());
};

it("steps the default rest through the offered times and sets one in the rest dialog", async () => {
  await render();
  expect(readSettings(store).defaultRestSeconds).toBe(0);
  expect(host.textContent).not.toContain("Preview");
  await press("More default rest");
  await press("More default rest");
  expect(readSettings(store).defaultRestSeconds).toBe(45);
  expect(host.textContent).toContain("Preview · 0:45");
  await press("Less default rest");
  expect(readSettings(store).defaultRestSeconds).toBe(30);
  await press("Default rest, 0:30");
  // Off is one of the lengths, after the longest, not a switch of its own.
  expect(restChoices()).toEqual([
    "0:30",
    "0:45",
    "1:00",
    "1:30",
    "2:00",
    "2:30",
    "3:00",
    "4:00",
    "5:00",
    "Off",
  ]);
  // Leaving with ✕ keeps the rest as it was.
  await chooseRest("2:00");
  await press("Cancel");
  expect(byLabel("Rest time")).toBeNull();
  expect(readSettings(store).defaultRestSeconds).toBe(30);

  await press("Default rest, 0:30");
  await press("15 seconds more");
  await press("Set rest to 0:45");
  expect(readSettings(store).defaultRestSeconds).toBe(45);
  expect(byLabel("Rest time")).toBeNull();

  await press("Default rest, 0:45");
  await chooseRest("Off");
  await press("Set rest to Off");
  expect(readSettings(store).defaultRestSeconds).toBe(0);
  // Off can't go lower, and has no timer to preview.
  expect(byLabel("Less default rest")?.getAttribute("aria-disabled")).toBe("true");
  expect(host.textContent).not.toContain("Preview");
});

it("shows two rapid rest steps before the save and commits them together", async () => {
  await render();
  const more = byLabel("More default rest");
  if (!more) throw Error("Missing rest stepper");
  feedback.hold();
  await act(() => {
    more.click();
    more.click();
  });
  expect(host.textContent).toContain("Preview · 0:45");
  expect(readSettings(store).defaultRestSeconds).toBe(0);
  holdAppVersion = true;
  await act(feedback.release);
  expect(readSettings(store).defaultRestSeconds).toBe(45);
  expect(host.textContent).toContain("Preview · 0:45");
});

it("restores the stored value and explains a refused optimistic setting", async () => {
  await render();
  const more = byLabel("More default rest");
  if (!more) throw Error("Missing rest stepper");
  vi.spyOn(store, "put").mockImplementationOnce(() => {
    throw Error("Storage is full.");
  });
  feedback.hold();
  await act(() => more.click());
  expect(host.textContent).toContain("Preview · 0:30");
  await act(feedback.release);
  expect(readSettings(store).defaultRestSeconds).toBe(0);
  expect(host.textContent).not.toContain("Preview · 0:30");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Storage is full.");
});

it("changes the other settings from their rows", async () => {
  await render();
  await press("Week starts on, Monday");
  const sunday = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (option) => option.textContent === "Sunday",
  );
  await act(async () => sunday?.click());
  await render();
  expect(readSettings(store).firstWeekday).toBe(0);
  const before = readSettings(store).countWarmups;
  await press("Warm-ups in stats");
  expect(readSettings(store).countWarmups).toBe(!before);
  // Off by default, so the summary of a routine workout starts on Keep.
  expect(readSettings(store).autoUpdateRoutineValues).toBe(false);
  await press("Update routines");
  expect(readSettings(store).autoUpdateRoutineValues).toBe(true);
  await render();
  expect(
    document
      .querySelector('[role="switch"][aria-label="Update routines"]')
      ?.getAttribute("aria-checked"),
  ).toBe("true");
});

it("opens a sample set that follows Previous values and Show targets as they change", async () => {
  await render();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await press("See a sample set");
  const sheet = () => {
    const dialog = document.querySelector<HTMLElement>('[aria-label="Sample set"]');
    if (!dialog) throw Error("Missing the sample set sheet");
    return dialog;
  };
  const inSheet = (label: string) => {
    const control = sheet().querySelector<HTMLElement>(`[aria-label="${label}"]`);
    if (!control) throw Error(`Missing ${label} in the sheet`);
    return control;
  };
  // The first time shows the routine's start with its goals; once logged, last time leads.
  expect(sheet().textContent).toContain("Push day · 60 kg × 8–10");
  expect(sheet().textContent).toContain("from Upper day · Thu");
  expect(sheet().textContent).toContain("62.5 × 8");
  // The routine's line, then the rep goal under both rows.
  const repGoals = () => (sheet().textContent ?? "").split("8–10").length - 1;
  expect(repGoals()).toBe(3);

  await act(async () => inSheet("Show targets").click());
  await render();
  expect(repGoals()).toBe(1);
  // The same setting as the row behind the sheet.
  expect(byLabel("Show targets")?.getAttribute("aria-checked")).toBe("false");

  await act(async () => {
    inSheet("Previous values, Any workout").click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  const same = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (option) => option.textContent === "Same routine",
  );
  await act(async () => same?.click());
  await render();
  expect(readSettings(store).previousValues).toBe("same_routine");
  expect(sheet().textContent).toContain("from Push day · Mon");
  expect(sheet().textContent).toContain("60 × 10");
  expect(sheet().textContent).not.toContain("62.5");

  await act(async () => inSheet("Close").click());
  await render();
  expect(document.querySelector('[aria-label="Sample set"]')).toBeNull();
});

it("explains in the sample set sheet a change from it that wasn't saved", async () => {
  await render();
  await press("See a sample set");
  const sheet = document.querySelector<HTMLElement>('[aria-label="Sample set"]');
  const row = sheet?.querySelector<HTMLElement>('[aria-label="Previous values, Any workout"]');
  if (!sheet || !row) throw Error("Missing the sample set sheet");
  await act(async () => {
    row.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  vi.spyOn(store, "put").mockImplementationOnce(() => {
    throw Error("Storage is full.");
  });
  const same = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (option) => option.textContent === "Same routine",
  );
  await act(async () => same?.click());
  await act(feedback.release);
  await render();
  expect(readSettings(store).previousValues).toBe("any_workout");
  // The screen's banner is behind the sheet, so the sheet says it too.
  const alert = document
    .querySelector('[aria-label="Sample set"]')
    ?.querySelector<HTMLElement>('[role="alert"]');
  expect(alert?.textContent).toContain("Storage is full.");
  expect(document.querySelector('[aria-label="Sample set"]')?.textContent).toContain("62.5 × 8");
});

// Each row's group is the nearest section heading above it.
const sectionOf = (label: string) => {
  const row = byLabel(label);
  if (!row) throw Error(`Missing ${label}`);
  return sectionAbove(row);
};
const sectionAbove = (row: Node) => {
  const above = [...document.querySelectorAll<HTMLElement>('[role="heading"]')].filter(
    (heading) => heading.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  return above.at(-1)?.textContent;
};

it("groups settings by what they change, with starting over last", async () => {
  build.sampleData = false;
  await render();
  const headings = [...document.querySelectorAll<HTMLElement>('[role="heading"]')].map(
    (heading) => heading.textContent,
  );
  expect(headings).toEqual([
    "Settings",
    "Reads as",
    "Workout",
    "Rest timer",
    "Progress",
    "Display",
    "Your data",
    "Start over",
  ]);
  expect(sectionOf("Previous values, Any workout")).toBe("Workout");
  expect(sectionOf("Show targets")).toBe("Workout");
  expect(sectionOf("Ask for effort")).toBe("Workout");
  expect(sectionOf("Update routines")).toBe("Workout");
  expect(sectionOf("Week starts on, Monday")).toBe("Progress");
  expect(sectionOf("Warm-ups in stats")).toBe("Progress");
  expect(sectionOf("Appearance, System")).toBe("Display");
  expect(sectionOf("Export workouts")).toBe("Your data");
  expect(sectionOf("Import from Hevy")).toBe("Your data");
  expect(sectionOf("Delete everything on this device")).toBe("Start over");
  // The warning about deleting sits under the delete row, not under the imports.
  const footnote = [...document.querySelectorAll<HTMLElement>("div")].find(
    (node) =>
      node.textContent ===
      "Deleting everything removes your workouts and settings from this device. Leve then starts empty.",
  );
  if (!footnote) throw Error("Missing the delete footnote");
  expect(sectionAbove(footnote)).toBe("Start over");
});

it("keeps Track RIR in the synced settings, off until it is turned on", async () => {
  await render();
  const toggle = () => byLabel("Ask for effort");
  expect(toggle()?.getAttribute("aria-checked")).toBe("false");
  expect(toggle()?.textContent).toContain("An optional prompt after each working set");
  // Showing the switch off writes nothing.
  expect(store.get("settings", "settings")).toBeNull();
  await press("Ask for effort");
  expect(toggle()?.getAttribute("aria-checked")).toBe("true");
  expect(readTrackRir(store)).toBe(true);
  // Saved in the settings record, waiting to go to the server, and not on the device alone.
  expect(store.get("settings", "settings")).toMatchObject({
    status: "pending",
    content: { trackRepsInReserve: true },
  });
  expect(files.size).toBe(0);
  await press("Ask for effort");
  expect(toggle()?.getAttribute("aria-checked")).toBe("false");
  expect(store.get("settings", "settings")?.content?.trackRepsInReserve).toBe(false);
});

it("shows Track RIR as the synced settings record says", async () => {
  const settings = settingsContent(null, {}) as unknown as JsonObject;
  store.put("settings", "settings", { ...settings, trackRepsInReserve: true });
  await render();
  expect(byLabel("Ask for effort")?.getAttribute("aria-checked")).toBe("true");
  store.put("settings", "settings", { ...settings, trackRepsInReserve: false });
  version++;
  await render();
  expect(byLabel("Ask for effort")?.getAttribute("aria-checked")).toBe("false");
});

it("no longer reads Track RIR from where earlier builds kept it on this device", async () => {
  const path = "document/leve-device-preferences.json";
  const saved = JSON.stringify({ trackRir: true, futureSetting: "keep" });
  files.set(path, saved);
  await render();
  expect(byLabel("Ask for effort")?.getAttribute("aria-checked")).toBe("false");
  expect(readTrackRir(store)).toBe(false);
  expect(store.get("settings", "settings")).toBeNull();
  await press("Ask for effort");
  expect(readTrackRir(store)).toBe(true);
  // The old copy is left as it was, and nothing reads it.
  expect(files.get(path)).toBe(saved);
});

it("hides Track RIR while the connected server can't keep it", async () => {
  store.close();
  store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    contract: previewContract,
    path: `/settings-screen-${n++}.db`,
    appVersion: "test",
  });
  saveSettings(store, { trackRepsInReserve: true });
  store.bindAccount("server", "lifter");
  // A server whose release has no such setting.
  store.setNegotiated("1.2", []);
  version++;
  await render();
  expect(byLabel("Ask for effort")).toBeNull();
  expect(byLabel("Warm-ups in stats")).not.toBeNull();
  const before = store.get("settings", "settings");
  expect(() => saveTrackRir(store, false)).toThrow(SettingsError);
  expect(store.get("settings", "settings")).toEqual(before);
  // The setting keeps its value for the live workout.
  expect(readTrackRir(store)).toBe(true);

  // A newer release first downloads everything again; the switch waits for that.
  store.setNegotiated("2.0", ["track_reps_in_reserve"]);
  version++;
  await render();
  expect(store.syncState().refreshFrom).toBe("1.2");
  expect(byLabel("Ask for effort")).toBeNull();
  const { cursor, lineage } = store.syncState();
  store.applyPull([], cursor, { release: "2.0", lastPage: true, cursor, lineage });
  version++;
  await render();
  expect(byLabel("Ask for effort")?.getAttribute("aria-checked")).toBe("true");
  await press("Ask for effort");
  expect(readTrackRir(store)).toBe(false);
});

it("chooses and reloads an appearance without changing synced or other device settings", async () => {
  const path = "document/leve-device-preferences.json";
  files.set(path, JSON.stringify({ trackRir: true, futureSetting: "keep" }));
  const accountSettings = store.get("settings", "settings");
  await render();

  await press("Appearance, System");
  const choices = [...document.querySelectorAll<HTMLElement>('[role="radio"]')];
  expect(choices.map((option) => option.textContent)).toEqual(["System", "Light", "Dark"]);
  await act(() => choices[1]?.click());
  expect(byLabel("Appearance, Light")).not.toBeNull();
  expect(JSON.parse(files.get(path) ?? "{}")).toEqual({
    appearance: "light",
    trackRir: true,
    futureSetting: "keep",
  });
  forgetDevicePreferences();
  await render();
  expect(byLabel("Appearance, Light")).not.toBeNull();
  expect(store.get("settings", "settings")).toEqual(accountSettings);
  expect(store.prepareSubmissions("1.0")).toEqual([]);
});

it("keeps an appearance choice for the session without overwriting unreadable device preferences", async () => {
  const path = "document/leve-device-preferences.json";
  const saved = JSON.stringify({ trackRir: true, futureSetting: "keep" });
  files.set(path, saved);
  await render();
  await press("Appearance, System");
  const dark = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (option) => option.textContent === "Dark",
  );
  if (!dark) throw Error("Missing Dark appearance");
  const read = vi.spyOn(File.prototype, "textSync").mockImplementation(() => {
    throw Error("Unable to read existing preferences");
  });
  try {
    await act(() => dark.click());
    expect(byLabel("Appearance, Dark")).not.toBeNull();
    expect(files.get(path)).toBe(saved);
  } finally {
    read.mockRestore();
  }
  forgetDevicePreferences();
  await render();
  expect(byLabel("Appearance, System")).not.toBeNull();
});

it("starts again only once the action sheet is confirmed", async () => {
  files.set("document/leve-device-preferences.json", JSON.stringify({ appearance: "dark" }));
  await render();
  await press("Start again with fresh preview data");
  expect(reset).not.toHaveBeenCalled();
  await press("Keep my data");
  expect(reset).not.toHaveBeenCalled();
  expect(byLabel("Appearance, Dark")).not.toBeNull();
  await press("Start again with fresh preview data");
  const confirm = [
    ...document.querySelectorAll<HTMLElement>('[role="alertdialog"] [role="button"]'),
  ].find((button) => button.textContent === "Delete and start again");
  await act(async () => confirm?.click());
  expect(reset).toHaveBeenCalledTimes(1);
  // The appearance, kept on this device alone, starts again too.
  expect(byLabel("Appearance, System")).not.toBeNull();
});

it("starts Track RIR off again with fresh data, without writing settings nobody chose", async () => {
  saveTrackRir(store, true);
  await render();
  expect(byLabel("Ask for effort")?.getAttribute("aria-checked")).toBe("true");
  const old = store;
  // Starting again deletes the database and opens a fresh one.
  reset.mockImplementationOnce(async () => {
    const fresh = await openDeviceStore({
      engine: createSqlJsEngine(SQL),
      path: `/settings-screen-${n++}.db`,
      appVersion: "test",
    });
    old.close();
    store = fresh;
    return true;
  });
  await press("Start again with fresh preview data");
  const confirm = [
    ...document.querySelectorAll<HTMLElement>('[role="alertdialog"] [role="button"]'),
  ].find((button) => button.textContent === "Delete and start again");
  await act(async () => confirm?.click());
  await render();
  expect(store).not.toBe(old);
  expect(byLabel("Ask for effort")?.getAttribute("aria-checked")).toBe("false");
  expect(store.get("settings", "settings")).toBeNull();
});

it("says under Start over what starting again brings back, for the kind of build it is", async () => {
  await render();
  expect(document.body.textContent).toContain("brings the made-up data back.");
  expect(document.body.textContent).not.toContain("starts empty");
  await act(() => root.unmount());
  root = createRoot(host);
  build.sampleData = false;
  await render();
  expect(document.body.textContent).not.toContain("made-up");
  expect(document.body.textContent).toContain(
    "Deleting everything removes your workouts and settings from this device. Leve then starts empty.",
  );
});

it("offers to delete everything, without promising preview data, in a build that starts empty", async () => {
  build.sampleData = false;
  await render();
  expect(document.body.textContent).not.toContain("preview data");
  expect(document.body.textContent).not.toContain("made-up");
  await press("Delete everything on this device");
  expect(reset).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Leve then starts empty.");
  const confirm = [
    ...document.querySelectorAll<HTMLElement>('[role="alertdialog"] [role="button"]'),
  ].find((button) => button.textContent === "Delete and start again");
  await act(async () => confirm?.click());
  expect(reset).toHaveBeenCalledTimes(1);
});

it("offers TestFlight a start again with sample data, apart from deleting everything", async () => {
  build.sampleData = false;
  const confirm = (label: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="alertdialog"] [role="button"]')].find(
      (button) => button.textContent === label,
    );
  await render();
  expect(document.body.textContent).not.toContain("Start again with sample data");

  await act(() => root.unmount());
  root = createRoot(host);
  build.sampleDataOnRequest = true;
  await render();
  expect(document.body.textContent).toContain(
    "Leve then starts empty, or with made-up workouts when you start again with sample data.",
  );
  expect(sectionOf("Start again with sample data")).toBe("Start over");
  await press("Delete everything on this device");
  await act(async () => confirm("Delete and start again")?.click());
  expect(reset).toHaveBeenLastCalledWith(false);

  await press("Start again with sample data");
  expect(reset).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain("made-up sample workouts loaded in their place.");
  await press("Keep my data");
  expect(reset).toHaveBeenCalledTimes(1);
  await press("Start again with sample data");
  await act(async () => confirm("Delete and load sample data")?.click());
  expect(reset).toHaveBeenCalledTimes(2);
  expect(reset).toHaveBeenLastCalledWith(true);
});

it("never offers made-up workouts in a build that syncs", async () => {
  // They would go up to the signed-in account.
  sync.on = true;
  build.sampleData = true;
  build.sampleDataOnRequest = true;
  try {
    await render();
    expect(document.body.textContent).not.toContain("made-up");
    expect(document.body.textContent).not.toContain("Start again with sample data");
    expect(document.body.textContent).toContain("Delete everything on this device");
    await press("Delete everything on this device");
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="alertdialog"] [role="button"]')]
        .find((button) => button.textContent === "Delete and start again")
        ?.click(),
    );
    expect(reset).toHaveBeenLastCalledWith(false);
  } finally {
    sync.on = false;
  }
});

it("draws the logo in the about line and still names it Leve", async () => {
  await render();
  const about = document.querySelector<HTMLElement>('[aria-label^="Leve, version 0.1.0, build "]');
  if (!about) throw Error("Missing the about line");
  // The logo is drawn, not typed. A browser may read the line's content rather than its label, so on
  // the web the logo is an image named Leve.
  const logo = about.querySelector<HTMLElement>('[data-testid="wordmark"]');
  expect(logo?.getAttribute("role")).toBe("img");
  expect(logo?.getAttribute("aria-label")).toBe("Leve");
  const [word, stop] = [...(logo?.querySelectorAll("path") ?? [])].map((path) =>
    path.getAttribute("fill"),
  );
  // Secondary ink and the commit vermilion, whichever appearance the test environment reports.
  const appearance = word === palettes.dark.fg2 ? palettes.dark : palettes.paper;
  expect(word).toBe(appearance.fg2);
  expect(stop).toBe(appearance.commit);
  // The name is not typed out a second time beside the logo.
  expect(about.textContent).toMatch(/^ · version 0\.1\.0 · build /);
});

const HEVY_HEADER =
  '"title","start_time","end_time","description","exercise_title","superset_id","exercise_notes","set_index","set_type","weight_kg","reps","distance_km","duration_seconds","rpe"';

it("imports a Hevy export from Your data, showing the import until it is saved", async () => {
  pickCsv.mockResolvedValueOnce(
    [
      HEVY_HEADER,
      '"Push","15 Nov 2026, 18:00","15 Nov 2026, 19:00","","Bench Press (Barbell)",,"",0,"normal",80,5,,,',
      '"Pull","16 Nov 2026, 18:00","16 Nov 2026, 19:00","","Pull Up",,"",0,"normal",,8,,,',
    ].join("\n"),
  );
  await render();
  feedback.hold();
  await press("Import from Hevy");
  expect(byLabel("Importing from Hevy…")).not.toBeNull();
  expect(store.list("workout")).toEqual([]);
  await act(feedback.release);
  await render();
  expect(store.list("workout").map((workout) => workout.content?.title)).toEqual(
    expect.arrayContaining(["Push", "Pull"]),
  );
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Added 2 workouts.");
  expect(byLabel("Import from Hevy")).not.toBeNull();
});

it("explains a file it can't import and writes nothing", async () => {
  pickCsv.mockResolvedValueOnce("date,exercise,weight\n2026-11-15,Squat,100");
  await render();
  await press("Import from Hevy");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Not importedChoose a workout CSV exported from Hevy.",
  );
  expect(store.list("workout")).toEqual([]);

  // Cancelling the picker changes nothing and says nothing.
  pickCsv.mockResolvedValueOnce(null);
  await press("Import from Hevy");
  expect(store.list("workout")).toEqual([]);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

/** A finished workout with one logged set, as logging leaves it. */
function addFinishedWorkout(title: string) {
  const at = "2026-11-20T18:00:00.000Z";
  store.putMany([
    {
      kind: "workout",
      id: "w-1",
      content: { title, startedAt: at, endedAt: "2026-11-20T19:00:00.000Z", routineId: null },
    },
    {
      kind: "workout_exercise",
      id: "w-1-e1",
      content: {
        workoutId: "w-1",
        exerciseId: "builtin:pull-up",
        exerciseName: "Pull-up",
        exerciseType: "bodyweight_reps",
        position: 1,
        supersetId: null,
        restSeconds: 0,
        doubleDumbbellVolume: false,
      },
    },
    {
      kind: "workout_set",
      id: "w-1-e1-s1",
      content: {
        workoutExerciseId: "w-1-e1",
        position: 1,
        type: "normal",
        weightKg: null,
        reps: 8,
        distanceMeters: null,
        durationSeconds: null,
        count: null,
        rpe: null,
        completedAt: "2026-11-20T19:00:00.000Z",
      },
    },
  ]);
}

it("exports finished workouts from Your data, showing the export until the file is ready", async () => {
  addFinishedWorkout("Pull day");
  const dump = () => store.db.all("SELECT * FROM records ORDER BY kind, id");
  const before = dump();
  shareCsv.mockResolvedValueOnce("shared");
  await render();
  feedback.hold();
  await press("Export workouts");
  expect(byLabel("Exporting workouts…")).not.toBeNull();
  expect(shareCsv).not.toHaveBeenCalled();
  await act(feedback.release);
  await render();
  expect(shareCsv).toHaveBeenCalledTimes(1);
  const [name, csv] = shareCsv.mock.calls[0] ?? [];
  expect(name).toMatch(/^leve-workouts-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(csv).toContain('"Pull day"');
  expect(csv).toContain('"Pull-up"');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    `Shared 1 workout as ${name}.`,
  );
  expect(byLabel("Export workouts")).not.toBeNull();
  expect(dump()).toEqual(before);
});

it("says when there is nothing to export, and when an export fails or is closed", async () => {
  shareCsv.mockClear();
  await render();
  await press("Export workouts");
  expect(shareCsv).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Nothing to exportThere are no finished workouts on this device yet.",
  );

  addFinishedWorkout("Pull day");
  shareCsv.mockRejectedValueOnce(new Error("The share sheet couldn't open."));
  await press("Export workouts");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Not exportedThe share sheet couldn't open.",
  );

  // Closing the share sheet says nothing more.
  shareCsv.mockResolvedValueOnce("dismissed");
  await press("Export workouts");
  expect(host.querySelector('[role="alert"]')).toBeNull();

  shareCsv.mockResolvedValueOnce("downloaded");
  await press("Export workouts");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Downloaded 1 workout as");
});

describe("Apple Health", () => {
  beforeEach(() => {
    healthKit.reset();
    keychain.reset();
  });
  const healthSwitch = () => byLabel("Apple Health");
  const dialog = () => document.querySelector('[role="dialog"]')?.textContent ?? "";
  const weights = () => progressData(store).measurements.map(({ kg }) => kg);

  it("says what it found and what happens to it before adding anything", async () => {
    healthKit.add(80, "2024-03-01T12:00:00Z");
    healthKit.add(81, "2026-11-01T12:00:00Z");
    await render();
    await press("Apple Health");
    expect(healthKit.asked).toHaveLength(1);
    expect(dialog()).toContain("2 weights");
    expect(dialog()).toContain("2024");
    expect(dialog()).toContain("sync server");
    expect(dialog()).toContain("assistant");
    expect(weights()).toEqual([]);

    await press("Cancel");
    expect(healthSwitch()?.getAttribute("aria-checked")).toBe("false");
    expect(readHealthState()).toBeNull();

    await press("Apple Health");
    await press("Turn on");
    expect(weights()).toEqual([80, 81]);
    expect(healthSwitch()?.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain("Added 2 weights");

    // Turning it off keeps them.
    await press("Apple Health");
    expect(healthSwitch()?.getAttribute("aria-checked")).toBe("false");
    expect(weights()).toEqual([80, 81]);
  });

  it("says where to allow access when there is nothing to read or Leve can't save", async () => {
    healthKit.add(80, "2024-03-01T12:00:00Z");
    healthKit.mayRead = false;
    healthKit.maySave = false;
    await render();
    await press("Apple Health");
    expect(dialog()).toContain("Sharing › Apps");
    await press("Turn on");
    expect(host.textContent).toContain("Can't save weights");
  });

  it("stays off and says so when Apple Health can't be read", async () => {
    healthKit.failNext = true;
    await render();
    await press("Apple Health");
    expect(dialog()).toBe("");
    expect(host.textContent).toContain("Couldn't turn this on");
    expect(readHealthState()).toBeNull();

    // It fails once more, after the person turned it on: it is on, and says so.
    await press("Apple Health");
    healthKit.failNext = true;
    await press("Turn on");
    expect(healthSwitch()?.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain("Couldn't finish syncing");
  });
});

describe("Report a problem", () => {
  // The row that opens it is a button with the same name.
  const sheet = () => document.querySelector<HTMLElement>('div[aria-label="Report a problem"]');
  const field = (label: string) =>
    sheet()?.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`);
  async function type(label: string, text: string) {
    const input = field(label);
    if (!input) throw Error(`Missing ${label}`);
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(proto.prototype, "value")?.set?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  async function tap(label: string) {
    const target = [...(sheet()?.querySelectorAll<HTMLElement>("[aria-label]") ?? [])].find(
      (node) => node.getAttribute("aria-label") === label,
    );
    if (!target) throw Error(`Missing ${label}`);
    await act(async () => {
      target.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("isn't offered in a build that sends no reports", async () => {
    await render();
    expect(byLabel("Report a problem")).toBeNull();
    expect(host.textContent).not.toContain("Help");
  });

  it("sends what was written and the email, and says so once it is on its way", async () => {
    reports.enabled = true;
    reports.send.mockReturnValue(true);
    await render();
    expect(sectionOf("Report a problem")).toBe("Help");
    await press("Report a problem");
    expect(sheet()?.textContent).toContain(
      "the app version and your phone's model and iOS version",
    );
    expect(sheet()?.textContent).toContain("Not your workouts.");
    await type("What happened", "  The timer stopped after I locked the phone.  ");
    await type("Email", " lifter@example.com ");
    await tap("Send report");
    expect(reports.send).toHaveBeenCalledWith({
      message: "The timer stopped after I locked the phone.",
      email: "lifter@example.com",
    });
    expect(sheet()).toBeNull();
    expect(host.textContent).toContain("Report sent");
  });

  it("asks for a description, and for a real address when one is given, before sending", async () => {
    reports.enabled = true;
    reports.send.mockReturnValue(true);
    await render();
    await press("Report a problem");
    await tap("Send report");
    expect(reports.send).not.toHaveBeenCalled();
    expect(sheet()?.textContent).toContain("Say what went wrong.");
    await type("What happened", "Export shows no workouts.");
    await type("Email", "not an address");
    await tap("Send report");
    expect(reports.send).not.toHaveBeenCalled();
    expect(sheet()?.textContent).toContain("Enter an email address, or leave it empty.");
    await type("Email", "");
    await tap("Send report");
    expect(reports.send).toHaveBeenCalledWith({ message: "Export shows no workouts." });
  });

  it("sends the screenshot picked, and none once it is removed or the picker is cancelled", async () => {
    reports.enabled = true;
    reports.send.mockReturnValue(true);
    const picture = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    pickScreenshot.mockResolvedValueOnce(null).mockResolvedValue(picture);
    await render();
    await press("Report a problem");
    await type("What happened", "The chart is blank.");
    await tap("Add a screenshot");
    expect(sheet()?.textContent).not.toContain("Screenshot added");
    await tap("Add a screenshot");
    await tap("Screenshot added");
    expect(sheet()?.textContent).not.toContain("Screenshot added");
    await tap("Send report");
    expect(reports.send).toHaveBeenLastCalledWith({ message: "The chart is blank." });

    await press("Report a problem");
    await type("What happened", "The chart is blank.");
    await tap("Add a screenshot");
    expect(sheet()?.textContent).toContain("Screenshot added");
    await tap("Send report");
    expect(reports.send).toHaveBeenLastCalledWith({
      message: "The chart is blank.",
      screenshot: picture,
    });
  });

  it("sends a report once, however fast Send is tapped twice", async () => {
    reports.enabled = true;
    reports.send.mockReturnValue(true);
    await render();
    await press("Report a problem");
    await type("What happened", "The timer stopped.");
    const send = sheet()?.querySelector<HTMLElement>('[aria-label="Send report"]');
    if (!send) throw Error("Missing Send report");
    await act(async () => {
      send.click();
      send.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(reports.send).toHaveBeenCalledTimes(1);
  });

  it("shows why a picture couldn't be added at the screenshot, not at the description", async () => {
    reports.enabled = true;
    pickScreenshot.mockRejectedValueOnce(
      new ScreenshotProblem("That picture is too large. Choose a screenshot."),
    );
    await render();
    await press("Report a problem");
    await tap("Add a screenshot");
    const alerts = [...(sheet()?.querySelectorAll('[role="alert"]') ?? [])];
    expect(alerts.map((node) => node.textContent)).toEqual([
      "That picture is too large. Choose a screenshot.",
    ]);
    const row = sheet()?.querySelector('[aria-label="Add a screenshot"]');
    // After the screenshot's row, and the description says nothing.
    expect(row?.compareDocumentPosition(alerts[0] as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(sheet()?.textContent).not.toContain("Say what went wrong.");
  });

  it("never shows the picker's own error, which can quote a path", async () => {
    reports.enabled = true;
    pickScreenshot.mockRejectedValueOnce(
      new Error("ENOENT: /var/mobile/Containers/Data/Application/4F8E2A1C/tmp/IMG_0001.HEIC"),
    );
    await render();
    await press("Report a problem");
    await tap("Add a screenshot");
    const alerts = [...(sheet()?.querySelectorAll('[role="alert"]') ?? [])];
    expect(alerts.map((node) => node.textContent)).toEqual([
      "That picture couldn't be added. Try another one.",
    ]);
    expect(sheet()?.textContent).not.toContain("/var/mobile");
  });

  it("keeps the report open with its text when it couldn't be handed over", async () => {
    reports.enabled = true;
    reports.send.mockReturnValue(false);
    await render();
    await press("Report a problem");
    await type("What happened", "Sync says paused.");
    await tap("Send report");
    expect(sheet()?.textContent).toContain("The report couldn't be sent. Try again in a moment.");
    expect(field("What happened")?.value).toBe("Sync says paused.");
    expect(host.textContent).not.toContain("Report sent");
  });
});
