/// <reference lib="dom" />
import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import { router } from "expo-router";
import {
  act,
  createContext,
  createElement,
  Fragment,
  type ReactElement,
  useContext,
  useState,
} from "react";
import { Platform, Text, View } from "react-native";
import { withTiming } from "react-native-reanimated";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Yoga, { Edge, FlexDirection } from "yoga-layout";
import { previewContract } from "../../../packages/contract/test/support/preview-contract.ts";
import { World } from "../../../packages/sync/test/support/harness.ts";
import ActiveWorkoutScreen from "../app/workout/active.tsx";
import { workoutFrame } from "../src/activity/frame.ts";
import { takeActivityLoggedSet } from "../src/data/activity-logged-set.ts";
import { forgetDevicePreferences } from "../src/data/device-preference-store.ts";
import { addExerciseNote, MAX_PINNED_PER_EXERCISE } from "../src/data/exercise-notes.ts";
import { EXERCISES } from "../src/data/exercises.ts";
import {
  applyAppChange,
  liveData,
  liveWorkoutRecords,
  progressData,
  readSettings,
  workoutTreesAt,
} from "../src/data/read.ts";
import { readWorkoutRest, restTimer } from "../src/data/rest-timer.ts";
import { saveSettings } from "../src/data/settings-actions.ts";
import { saveTrackRir } from "../src/data/track-rir.ts";
import {
  addExercise,
  addSet,
  beginWorkout,
  discardWorkout,
  finishWorkout,
  logSet,
  removeWorkoutExercise,
  updateSet,
} from "../src/data/workout-actions.ts";
import { type PadTraceProperties, setPadTraceSink } from "../src/diagnostics/pad-trace.ts";
import { currentEntryIndex } from "../src/model/live.ts";
import type { WorkoutTree } from "../src/model/past-workouts.ts";
import type { WorkoutRecord } from "../src/model/progress.ts";
import type { WorkoutSet } from "../src/model/types.ts";
import { radius } from "../src/theme.ts";
import { moveFocus } from "../src/ui/focus.ts";
import { haptic } from "../src/ui/haptics.ts";
import { KeptNotes, NoteDraftsHost, ScreenLayout } from "../src/ui/kept-notes.tsx";
import { KeyboardRoom } from "../src/ui/keyboard-room.tsx";
import {
  RestSlab,
  SetStrip,
  type StripField,
  stripLayout,
  valueSize,
} from "../src/ui/live/dock.tsx";
import { RecordPop } from "../src/ui/live/record-pop.tsx";
import { isSwipe, SWIPE_OPEN, swipeOffset } from "../src/ui/live/swipe-row.tsx";
import { dockTarget } from "../src/ui/live/targets.ts";
import { UndoToast } from "../src/ui/live/undo-toast.tsx";
import { buildWorkoutPlayer } from "../src/ui/live/use-workout-player.ts";
import { ToastHost } from "../src/ui/notice.tsx";

// The live workout's set editor in the dock, removing with Undo, and reps in reserve. Native views
// and animations are inert in Node; the screen's controls and its writes are real.
vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  View: "View",
  Image: "Image",
  Text: "Text",
  TextInput: "Input",
  ScrollView: "Scroll",
  Pressable: "Press",
  Modal: "Modal",
  KeyboardAvoidingView: "KeyboardAvoidingView",
  Platform: { OS: "ios" },
  BackHandler: {
    addEventListener: (_event: string, callback: () => boolean) => {
      backButton.push(callback);
      return { remove: () => backButton.splice(backButton.indexOf(callback), 1) };
    },
  },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  Keyboard: {
    dismiss: () => dismissKeyboard(),
    isVisible: () => false,
    addListener: (event: string, callback: () => void) => {
      keyboardEvents.set(event, callback);
      return { remove: () => keyboardEvents.delete(event) };
    },
  },
  AccessibilityInfo: {
    // Records where a screen reader's focus is sent, by the control's name.
    sendAccessibilityEvent: (target: { label?: string }) => focused.push(target.label),
    isScreenReaderEnabled: () => Promise.resolve(screenReader),
    announceForAccessibilityWithOptions: (message: string) => announced.push(message),
  },
  // A view's drag handlers are its props, so a test can move a finger over it.
  PanResponder: { create: (config: object) => ({ panHandlers: config }) },
  StyleSheet: { create: (s: object) => s, absoluteFill: {} },
  // A phone's window, for the exercise picker's layout.
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Path: "Path", Line: "Line" }));
vi.mock("react-native-reanimated", () => ({
  default: { View: "View", Text: "Text" },
  useSharedValue: (value: number) => useState(() => ({ value }))[0],
  useAnimatedStyle: () => ({}),
  useReducedMotion: () => true,
  withTiming: vi.fn((n: number) => n),
  withSpring: (n: number) => n,
  Easing: { linear: (n: number) => n },
  ReduceMotion: { Never: "never" },
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("expo-router", () => ({
  router: { push: () => {}, back: () => {}, canGoBack: () => true },
  useNavigation: () => navigation,
  useIsFocused: () => useContext(OnTop),
  usePathname: () => pathname,
}));
vi.mock("../src/ui/enter.tsx", () => ({
  Enter: "View",
  StillOnOpen: "View",
  useExit: () => undefined,
  useArrivedLater: () => false,
}));
vi.mock("../src/ui/motion.ts", () => ({
  layout: {},
  layoutDuration: 220,
  sinkOut: {},
  spring: {},
  easeOut: {},
}));
vi.mock("../src/ui/haptics.ts", () => ({
  haptic: { tap: () => {}, warning: () => {}, select: () => {}, success: () => {} },
}));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/icons.tsx", () => ({
  CheckIcon: "Icon",
  ChevronIcon: "Icon",
  CloseIcon: "Icon",
  MoreIcon: "Icon",
  PlusIcon: "Icon",
  DeleteIcon: "Icon",
  EditIcon: "Icon",
  ForwardIcon: "Icon",
  MinusIcon: "Icon",
  TimerIcon: "Icon",
  NoteIcon: "Icon",
  PinIcon: "Icon",
  CommentIcon: "Icon",
  TrashIcon: "Icon",
  ArrowIcon: "Icon",
  SwapIcon: "Icon",
}));
vi.mock("../src/ui/muscle-map.tsx", () => ({ WorkoutMuscleSummary: "WorkoutMuscleSummary" }));
vi.mock("../src/ui/progress.tsx", () => ({ Fill: "Fill" }));
vi.mock("../src/ui/navigation.ts", () => ({ goHome: () => {} }));
vi.mock("../src/ui/exercise-picker.tsx", () => ({ ExercisePicker: "Picker" }));
vi.mock("../src/ui/use-settled.ts", () => ({ useSettled: () => true }));
vi.mock("../src/ui/use-ticker.ts", () => ({ useTicker: () => 0, clock: () => "0:00" }));
vi.mock("../src/ui/count-up.tsx", () => ({ useRolling: (n: number) => n }));

let store: DeviceStore;
/** Raised when another device's change comes in. */
let version = 0;
/** Whether the screen reads the finished workouts, for last time's values. */
let withHistory = false;
/** Where focus was sent, latest last, and whether a screen reader runs. */
let focused: (string | undefined)[] = [];
let screenReader = false;
/** What was read out to a screen reader, oldest first. */
let announced: string[] = [];
/** Every toast shown, oldest first. */
let toasts: string[] = [];
vi.mock("../src/ui/notice.tsx", async (original) => ({
  ...(await original<typeof import("../src/ui/notice.tsx")>()),
  showToast: (text: string) => toasts.push(text),
}));
const keyboardEvents = new Map<string, () => void>();
/** What listens for Android's back button, latest last, and the screen's place in the stack. */
const backButton: (() => boolean)[] = [];
const navigation = {
  focused: true,
  isFocused: () => navigation.focused,
  addListener: (event: string, listener: () => void) => {
    if (event === "blur") blurred.add(listener);
    return () => blurred.delete(listener);
  },
};
/** What runs when the screen stops being the one shown, and where the app is. */
const blurred = new Set<() => void>();
let pathname = "/workout/active";
/** What closing the keyboard does: on a phone, the field holding it loses focus. */
let dismissKeyboard = () => {};
vi.mock("../src/data/queries.ts", () => ({
  useLive: () => liveData(store),
  // Records judged as the app does, against the finished workouts in the store.
  useLiveRecords: (tree: WorkoutTree | undefined) =>
    tree ? liveWorkoutRecords(store, progressData(store), tree) : null,
  usePastWorkouts: () => (withHistory ? workoutTreesAt(store) : []),
  useSettings: () => readSettings(store),
}));
vi.mock("../src/data/app-data.tsx", () => ({
  useAppData: () => ({
    store,
    version,
    change: (write: (store: DeviceStore) => void) => write(store),
  }),
}));

const SQL = await initSqlJs();
let screen: ReactTestRenderer | undefined;
/** Whether a part of the tree is on the screen being shown, not on one under it. */
const OnTop = createContext(true);
let n = 0;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  withHistory = false;
  pathname = "/workout/active";
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: `/live-set-${n++}.db`,
    appVersion: "test",
  });
});
afterEach(async () => {
  await act(() => screen?.unmount());
  screen = undefined;
  forgetDevicePreferences();
  restTimer.skip(store, store.activeWorkout()?.id ?? "");
  store.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  focused = [];
  toasts = [];
  dismissKeyboard = () => {};
  announced = [];
  screenReader = false;
});

/** A workout with Bench Press and `count` empty sets, resting `rest` seconds after each. */
function benchWorkout(count = 3, rest = 120) {
  const workout = beginWorkout(store);
  const entry = addExercise(store, workout, EXERCISES.bench, rest);
  while (store.list("workout_set", { parentId: entry }).length < count) addSet(store, entry);
  // Values to log, as if typed.
  for (const row of store.list("workout_set", { parentId: entry }))
    updateSet(store, row.id, { weightKg: 60, reps: 8 });
  const sets = () =>
    store
      .list("workout_set", { parentId: entry })
      .map((row) => ({ id: row.id, ...(row.content as unknown as WorkoutSet) }));
  return { workout, entry, sets };
}

/** A native view as tests see it: named after its control, so focus moves can be read. */
const nativeView = (element: ReactElement) => ({
  label: (element.props as { accessibilityLabel?: string }).accessibilityLabel,
  scrollTo: () => {},
  focus: () => {},
});

/** The workout with the parts of the app around it that look after notes being typed. */
const App = () =>
  createElement(
    Fragment,
    null,
    createElement(NoteDraftsHost),
    createElement(
      OnTop.Provider,
      { value: pathname === "/workout/active" },
      createElement(ActiveWorkoutScreen),
    ),
    createElement(KeptNotes),
  );
/** Shows another screen over the workout, by a button or by a link that asks it nothing. */
const go = (path: string) =>
  act(() => {
    pathname = path;
    for (const listener of [...blurred]) listener();
    screen?.update(createElement(App));
  });
type Ui = Awaited<ReturnType<typeof mount>>;

async function mount(nodeMock: (element: ReactElement) => object = nativeView) {
  await act(() => {
    screen = create(createElement(App), {
      createNodeMock: nodeMock,
    });
  });
  if (!screen) throw Error("The workout didn't open");
  const root = screen.root;
  /** Controls are mocked as plain "Tap" elements. */
  const isTap = (node: ReactTestInstance) => (node.type as unknown) === "Tap";
  const all = (label: string) =>
    root.findAll((node) => isTap(node) && node.props.accessibilityLabel === label);
  const control = (label: string): ReactTestInstance => {
    const found = root.findAll(
      (node) => typeof node.type === "string" && node.props.accessibilityLabel === label,
    );
    if (found.length !== 1) throw Error(`${found.length} controls named ${label}`);
    return found[0] as ReactTestInstance;
  };
  const has = (label: string) =>
    root.findAll((node) => typeof node.type === "string" && node.props.accessibilityLabel === label)
      .length > 0;
  const press = (label: string) => act(() => control(label).props.onPress());
  /**
   * Taps that reach the screen together, before it renders again, as a quick burst does on a phone
   * whose JS thread is still busy with the render after the previous tap.
   */
  const pressTogether = (...labels: string[]) =>
    act(() => {
      const handlers = labels.map((label) => control(label).props.onPress);
      for (const handler of handlers) handler();
    });
  /** The control whose text reads `text`. */
  const byText = (text: string) =>
    root.find(
      (node) =>
        isTap(node) &&
        node.findAll((child) => child.type === Text && child.props.children === text).length > 0,
    );
  const pressText = (text: string) => act(() => byText(text).props.onPress());
  /** Undoes a logged set: its check clears at once and the undo is written a frame later. */
  const undo = async (label: string) => {
    await press(label);
    // Without frames (as here), the write waits for afterFeedback's fallback.
    if (vi.isFakeTimers()) await act(() => vi.advanceTimersByTime(100));
    else await act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)));
  };
  const rerender = () => act(() => screen?.update(createElement(App)));
  return { root, all, control, has, press, pressTogether, byText, pressText, undo, rerender };
}

/** What the list's cell shows. */
const cell = (ui: Awaited<ReturnType<typeof mount>>, label: string) =>
  ui.control(label).findAllByType(Text)[0]?.props.children;

describe("rest above the keypad", () => {
  it("resizes the same countdown when opening and closing a field", async () => {
    benchWorkout();
    const ui = await mount();
    await ui.press("Log set 1");
    const panel = () => ui.root.findByType(RestSlab);
    const fullPanel = panel();
    const timing = vi.mocked(withTiming);
    timing.mockClear();

    await ui.press("kg for set 2");
    expect(panel()).toBe(fullPanel);
    expect(timing.mock.calls.map(([target]) => target)).toEqual([30]);
    timing.mockClear();

    await ui.press("reps for set 2");
    expect(panel()).toBe(fullPanel);
    expect(timing).not.toHaveBeenCalled();

    await ui.press("Done typing");
    expect(panel()).toBe(fullPanel);
    expect(timing.mock.calls.map(([target]) => target)).toEqual([50]);
  });

  it("adjusts the running rest without changing the field, then returns to the editable full timer", async () => {
    benchWorkout();
    const ui = await mount();
    await ui.press("Log set 1");
    expect(ui.root.findByType(RestSlab).props.onTime).toBeTypeOf("function");
    await ui.press("kg for set 2");
    await ui.press("7");
    const bar = () => ui.root.findByType(RestSlab);
    expect(bar().props.onTime).toBeUndefined();
    expect(
      bar().findAll((n) => String(n.props.accessibilityLabel).includes("Change the rest time")),
    ).toHaveLength(0);
    const endsAt = bar().props.rest.endsAt;
    await ui.press("15 seconds more");
    expect(bar().props.rest.endsAt).toBe(endsAt + 15000);
    await ui.press("15 seconds less");
    expect(bar().props.rest.endsAt).toBe(endsAt);
    await ui.press("0");
    expect(cell(ui, "kg for set 2")).toBe("70");
    await ui.press("Done typing");
    expect(bar().props.onTime).toBeTypeOf("function");
    await ui.press("reps for set 2");
    await ui.press("Skip rest");
    expect(ui.root.findAllByType(RestSlab)).toHaveLength(0);
    expect(ui.has("Done typing")).toBe(true);
  });

  it("keeps the dock's one rest timer while a note is edited in place", async () => {
    const { workout } = benchWorkout();
    const noteId = addExerciseNote(store, {
      exerciseId: EXERCISES.bench.id,
      workoutId: workout,
      text: "Slow",
      pinned: false,
    });
    const ui = await mount();
    await ui.press("Log set 1");
    const timers = () => ui.root.findAllByType(RestSlab);
    expect(timers()).toHaveLength(1);
    // Today's note is edited where it is, with no sheet of its own over the workout.
    await ui.press("Slow");
    expect(ui.root.findAll((n) => String(n.type) === "Modal")).toHaveLength(0);
    await act(() => ui.control("Edit note").props.onChangeText("Pause"));
    // The keyboard brings no second timer: the dock's full one stays as it was.
    await act(() => keyboardEvents.get("keyboardDidShow")?.());
    expect(timers()).toHaveLength(1);
    expect(timers()[0]?.props.onTime).toBeTypeOf("function");
    await act(() => keyboardEvents.get("keyboardDidHide")?.());
    expect(timers()).toHaveLength(1);
    expect(ui.control("Edit note").props.value).toBe("Pause");
    await ui.press("Done");
    expect(ui.has("Edit note")).toBe(false);
    expect(store.get("exercise_note", noteId)?.content).toMatchObject({
      text: "Pause",
      pinned: false,
    });
  });

  it("shows completion briefly and keeps an unfinished entry open across expiry", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    benchWorkout(2, 5);
    const ui = await mount();
    await ui.press("Log set 1");
    await ui.press("kg for set 2");
    await ui.press("7");
    await act(() => vi.advanceTimersByTime(5000));
    const completion = () =>
      ui.root.findAll((n) => n.type === Text && n.props.children === "Rest done");
    expect(completion()).toHaveLength(1);
    await act(() => vi.advanceTimersByTime(2000));
    expect(completion()).toHaveLength(0);
    await ui.press("5");
    expect(cell(ui, "kg for set 2")).toBe("75");
  });
});

describe("the workout row", () => {
  it("shows a check on contact and withdraws it when the touch is cancelled or the log fails", async () => {
    const { sets } = benchWorkout();
    const ui = await mount();
    const button = () => ui.control("Log set 1");
    const mark = () => button().findAll((node) => (node.type as unknown) === "Icon");
    await act(() => button().props.onPressIn());
    expect(mark()).toHaveLength(1);
    expect(sets()[0]?.completedAt).toBeNull();
    await act(() => button().props.onPressOut());
    expect(mark()).toHaveLength(0);
    await act(() => button().props.onPressIn());
    vi.spyOn(store, "put").mockImplementationOnce(() => {
      throw Error("Save refused");
    });
    await ui.press("Log set 1");
    expect(mark()).toHaveLength(0);
    expect(sets()[0]?.completedAt).toBeNull();
    expect(alerts(ui)).toContain("Save refused");
  });

  it("clears the check of an undone set at once, then writes the undo once, a frame later", async () => {
    const { sets } = benchWorkout();
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ui = await mount();
    const button = () => ui.control(sets()[0]?.completedAt ? "Undo logged set 1" : "Log set 1");
    const mark = () => button().findAll((node) => (node.type as unknown) === "Icon");
    expect(mark()).toHaveLength(1);
    // Each written undo answers with a tick.
    const ticks = vi.spyOn(haptic, "select");
    const undo = button().props.onPress;
    await act(() => {
      undo();
      // A second tap before the write does nothing more.
      undo();
    });
    // Painted before the write, which redraws the whole workout.
    expect(mark()).toHaveLength(0);
    expect(sets()[0]?.completedAt).not.toBeNull();
    await act(() => vi.advanceTimersByTime(100));
    expect(sets()[0]?.completedAt).toBeNull();
    expect(ticks).toHaveBeenCalledTimes(1);
    expect(mark()).toHaveLength(0);
    expect(ui.has("Log set 1")).toBe(true);
  });

  it("writes a waiting undo before the next tap, so taps apply in order", async () => {
    const { sets } = benchWorkout();
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ui = await mount();
    // Undo set 1, then at once type its reps: the pad opens on the set as undone, and stays.
    await ui.press("Undo logged set 1");
    await ui.press("reps for set 1");
    expect(sets()[0]?.completedAt).toBeNull();
    await act(() => vi.advanceTimersByTime(100));
    expect(ui.has("Done typing")).toBe(true);
    expect(sets()[0]?.completedAt).toBeNull();
    // Undo it again after logging, then at once log set 2: both land, in that order.
    await ui.press("Done typing");
    await ui.press("Log set 1");
    await ui.press("Undo logged set 1");
    await ui.press("Log set 2");
    // Written by the next tap, before its own change.
    expect(sets()[0]?.completedAt).toBeNull();
    expect(sets()[1]?.completedAt).toEqual(expect.any(String));
  });

  it("writes a waiting undo as soon as any touch lands on the screen, or the screen goes", async () => {
    const { sets } = benchWorkout();
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    logSet(store, sets()[1]?.id ?? "", { weightKg: 60, reps: 8 });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ui = await mount();
    const ground = ui.root.find(
      (node) =>
        typeof node.type === "string" &&
        typeof node.props.onStartShouldSetResponderCapture === "function",
    );
    // It wraps the whole sheet: the list, the dock and the pad it opens.
    expect(ground.findAll((n) => n.props.accessibilityLabel === "Undo logged set 1")).not.toEqual(
      [],
    );
    expect(
      ground.findAll((n) => n.props.accessibilityLabel === "Log set 3 of Bench Press"),
    ).not.toEqual([]);
    await ui.press("Undo logged set 1");
    expect(sets()[0]?.completedAt).not.toBeNull();
    // A touch on a pad key, the dock or anything else: it doesn't take the touch, only writes.
    let taken = true;
    await act(() => {
      taken = ground.props.onStartShouldSetResponderCapture();
    });
    expect(taken).toBe(false);
    expect(sets()[0]?.completedAt).toBeNull();
    // Leaving the screen writes one still waiting: its check already showed it undone.
    await ui.press("Undo logged set 2");
    await act(() => screen?.unmount());
    screen = undefined;
    expect(sets()[1]?.completedAt).toBeNull();
  });

  it("brings the check back and says why when the undo can't be written", async () => {
    const { sets } = benchWorkout();
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ui = await mount();
    const mark = () =>
      ui.control("Undo logged set 1").findAll((node) => (node.type as unknown) === "Icon");
    vi.spyOn(store, "put").mockImplementationOnce(() => {
      throw new Error("The phone's storage is full.");
    });
    await ui.press("Undo logged set 1");
    expect(mark()).toHaveLength(0);
    await act(() => vi.advanceTimersByTime(100));
    expect(sets()[0]?.completedAt).not.toBeNull();
    expect(mark()).toHaveLength(1);
    expect(
      ui.root.findAll(
        (node) =>
          typeof node.props.children === "string" &&
          node.props.children.includes("storage is full"),
      ).length,
    ).toBeGreaterThan(0);
  });

  it("keeps the check when the tap only closes a slid-open row", async () => {
    const { sets } = benchWorkout();
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ui = await mount();
    // Set 2's row slides open: the next tap only closes it.
    const rows = ui.root.findAll(
      (node) => typeof node.props.onOpen === "function" && "enabled" in node.props,
    );
    await act(() => rows[1]?.props.onOpen(true));
    await ui.press("Undo logged set 1");
    await act(() => vi.advanceTimersByTime(100));
    expect(sets()[0]?.completedAt).not.toBeNull();
    const mark = ui
      .control("Undo logged set 1")
      .findAll((node) => (node.type as unknown) === "Icon");
    expect(mark).toHaveLength(1);
  });

  it("keeps the check on the web from release until the click logs it", async () => {
    const { sets } = benchWorkout();
    const platform = Platform.OS;
    Platform.OS = "web";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const ui = await mount();
      const button = () => ui.control(sets()[0]?.completedAt ? "Undo logged set 1" : "Log set 1");
      const mark = () => button().findAll((node) => (node.type as unknown) === "Icon");
      // The click follows the release: the check never leaves before the set is logged.
      await act(() => button().props.onPressIn());
      await act(() => button().props.onPressOut());
      expect(mark()).toHaveLength(1);
      await ui.press("Log set 1");
      expect(sets()[0]?.completedAt).not.toBeNull();
      expect(mark()).toHaveLength(1);
      await act(() => vi.advanceTimersByTime(1000));
      expect(mark()).toHaveLength(1);
      // A touch that never becomes a click withdraws the check soon after release.
      await ui.undo("Undo logged set 1");
      await act(() => button().props.onPressIn());
      await act(() => button().props.onPressOut());
      expect(mark()).toHaveLength(1);
      await act(() => vi.advanceTimersByTime(1000));
      expect(mark()).toHaveLength(0);
      expect(sets()[0]?.completedAt).toBeNull();
    } finally {
      Platform.OS = platform;
    }
  });

  it("redraws only the rows a logged set changes, and they still act on the workout as it is", async () => {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 0);
    const ohp = addExercise(store, workout, EXERCISES.ohp, 0);
    // Two sets each (an exercise comes with its first).
    addSet(store, bench);
    addSet(store, ohp);
    for (const id of [bench, ohp])
      for (const set of store.list("workout_set", { parentId: id }))
        updateSet(store, set.id, { weightKg: 40, reps: 8 });
    const ohpSets = () => store.list("workout_set", { parentId: ohp });
    const ui = await mount();
    // Each exercise's rows, in order: their checks, and the props each was last drawn with.
    const checks = () =>
      ui.root.findAll(
        (node) =>
          typeof node.type === "string" &&
          node.props.accessibilityRole === "checkbox" &&
          /^(Log|Undo logged) set \d+$/.test(node.props.accessibilityLabel ?? ""),
      );
    const before = checks().map((check) => check.props);
    expect(before).toHaveLength(4);
    await act(() => before[0]?.onPress());
    const after = checks().map((check) => check.props);
    // Bench set 1 is logged and set 2 becomes the current set; the press's rows stay as drawn.
    expect(after[0]?.accessibilityLabel).toBe("Undo logged set 1");
    expect(after[1]).not.toBe(before[1]);
    expect(after[2]).toBe(before[2]);
    expect(after[3]).toBe(before[3]);
    // A row that wasn't redrawn acts on the screen as it is now. Bench set 2 slides open, which
    // the press's rows don't show; a tap on the press's check, as last drawn, only closes it.
    const swipes = ui.root.findAll(
      (node) => typeof node.props.onOpen === "function" && "enabled" in node.props,
    );
    await act(() => swipes[1]?.props.onOpen(true));
    expect(checks()[3]?.props).toBe(after[3]);
    await act(() => after[3]?.onPress());
    expect(ohpSets()[1]?.content?.completedAt).toBeNull();
    expect(swipes[1]?.props.open).toBe(false);
    // The next tap logs it.
    await act(() => after[3]?.onPress());
    expect(ohpSets()[1]?.content?.completedAt).toEqual(expect.any(String));
    expect(checks()[3]?.props.accessibilityLabel).toBe("Undo logged set 2");
  });

  it("counts logged sets only, half for secondary muscles, warm-ups as Settings says", async () => {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 0);
    const ohp = addExercise(store, workout, EXERCISES.ohp, 0);
    saveSettings(store, { countWarmups: false });
    for (let i = 0; i < 4; i++) addSet(store, bench);
    addSet(store, ohp);
    const benchSets = store.list("workout_set", { parentId: bench });
    const ohpSets = store.list("workout_set", { parentId: ohp });
    // Bench: a logged warm-up, three logged sets and one left unlogged. Press: two logged sets.
    updateSet(store, benchSets[0]?.id ?? "", { type: "warmup" });
    for (const set of benchSets.slice(0, 4)) logSet(store, set.id, { weightKg: 60, reps: 8 });
    for (const set of ohpSets) logSet(store, set.id, { weightKg: 40, reps: 8 });
    const ui = await mount();
    const row = () => ui.root.findByType("WorkoutMuscleSummary" as never).props;
    // Bench works the chest, then shoulders and triceps; the press the shoulders, then chest and
    // triceps. Chest 3 + 2 × ½, shoulders 3 × ½ + 2, triceps 3 × ½ + 2 × ½.
    expect(row().sets).toBe(5);
    expect(row().amounts).toEqual({ chest: 4, shoulders: 3.5, triceps: 2.5 });
    saveSettings(store, { countWarmups: true });
    await ui.rerender();
    // Warm-ups counted: the warm-up adds a set to the bench's muscles.
    expect(row().sets).toBe(6);
    expect(row().amounts).toEqual({ chest: 5, shoulders: 4, triceps: 3 });
  });
});

describe("the set's editor in the dock", () => {
  it("opens from the set number, applies a type and returns to logging", async () => {
    const { sets } = benchWorkout();
    const ui = await mount();
    await ui.press("Edit set 1");
    expect(ui.has("Done with this set")).toBe(true);
    expect(ui.has("Log set 1 of Bench Press")).toBe(false);
    const types = ui.root.findAll((node) => node.props.accessibilityRole === "radio");
    expect(types.map((node) => node.findByType(Text).props.children)).toEqual([
      "Working",
      "Warm-up",
      "Drop",
      "Failure",
    ]);
    await ui.pressText("Warm-up");
    expect(sets()[0]?.type).toBe("warmup");
    expect(ui.has("Done with this set")).toBe(false);
    // Back to logging, now on the warm-up.
    expect(ui.has("Log warm-up of Bench Press")).toBe(true);
    await ui.press("Edit set 1");
    await ui.press("Done with this set");
    expect(sets()[1]?.type).toBe("normal");
    expect(ui.has("Done with this set")).toBe(false);
  });

  it("shows the set's effort on its tile, and changes it from there", async () => {
    const { sets } = benchWorkout(2);
    saveTrackRir(store, true);
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8, repsInReserve: 2 });
    const ui = await mount();
    const tileValue = () =>
      ui
        .control("Edit RIR")
        .findAllByType(Text)
        .map((text) => text.props.children);
    await ui.press("Edit set 1");
    expect(tileValue()).toEqual(["RIR", "2"]);
    expect(ui.control("Edit RIR").props.accessibilityValue).toEqual({ text: "2" });
    // Shown on the tile, so not repeated in the heading.
    expect(
      ui.root.findAll(
        (node) => node.type === Text && String(node.props.children).includes("RIR 2"),
      ),
    ).toHaveLength(0);
    await ui.press("Edit RIR");
    await ui.press("4 reps in reserve");
    expect(sets()[0]?.repsInReserve).toBe(4);
    await ui.press("Edit set 2");
    expect(tileValue()).toEqual(["RIR", "–"]);
    expect(ui.control("Edit RIR").props.accessibilityValue).toEqual({ text: "Empty" });
  });

  it("removes a set at once, and Undo brings back the same set in the same place", async () => {
    const { sets } = benchWorkout();
    logSet(store, sets()[1]?.id ?? "", { weightKg: 60, reps: 8, repsInReserve: 2 });
    const before = sets();
    const record = store.get("workout_set", before[1]?.id ?? "");
    const ui = await mount();
    await ui.press("Edit set 2");
    await ui.pressText("Remove set");
    // Gone from the list and the totals straight away...
    expect(liveData(store)?.tree.entries[0]?.sets.map((s) => s.id)).toEqual([
      before[0]?.id,
      before[2]?.id,
    ]);
    expect(liveData(store)?.summary.sets).toBe(0);
    expect(ui.has("Edit set 3")).toBe(false);
    // ...but nothing is written until Undo has gone.
    expect(store.get("workout_set", before[1]?.id ?? "")).toEqual(record);
    await ui.press("Undo: Set 2 removed");
    expect(sets()).toEqual(before);
    expect(store.get("workout_set", before[1]?.id ?? "")).toEqual(record);
    expect(liveData(store)?.tree.entries[0]?.sets.map((s) => s.id)).toEqual(
      before.map((s) => s.id),
    );
    expect(ui.has("Undo: Set 2 removed")).toBe(false);
  });

  it("deletes the set once something else is done, or after a few seconds", async () => {
    const { sets } = benchWorkout();
    const [first, second] = sets();
    const ui = await mount();
    await ui.press("Edit set 1");
    await ui.pressText("Remove set");
    expect(sets()).toHaveLength(3);
    // The next action ends the Undo.
    await ui.pressText("Add set");
    expect(sets().map((s) => s.id)).not.toContain(first?.id);
    expect(ui.has("Undo: Set 1 removed")).toBe(false);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await ui.press("Edit set 1");
    await ui.pressText("Remove set");
    expect(sets().map((s) => s.id)).toContain(second?.id);
    await act(() => vi.advanceTimersByTime(7900));
    expect(sets().map((s) => s.id)).toContain(second?.id);
    await act(() => vi.advanceTimersByTime(200));
    expect(sets().map((s) => s.id)).not.toContain(second?.id);
    expect(ui.has("Undo: Set 1 removed")).toBe(false);
  });

  it("never lets sync see a removal that was undone", { timeout: 60000 }, async () => {
    const original = store;
    const world = new World();
    try {
      const server = world.server();
      const account = { server: "s", account: "alice", transport: server.transport("alice") };
      const phone = await world.phone("phone", account);
      const other = await world.phone("other", account);
      store = phone.store;
      const { sets } = benchWorkout(2);
      const [first] = sets();
      await phone.sync();
      await other.sync();
      const ui = await mount();
      await ui.press("Edit set 1");
      await ui.pressText("Remove set");
      // Sync runs while Undo is showing: the set is still there for every device.
      await phone.sync();
      await other.sync();
      expect(other.store.get("workout_set", first?.id ?? "")?.deleted).toBe(false);
      await ui.press("Undo: Set 1 removed");
      await phone.sync();
      await other.sync();
      expect(phone.store.get("workout_set", first?.id ?? "")?.status).toBe("synced");
      expect(other.store.get("workout_set", first?.id ?? "")?.content).toEqual(
        phone.store.get("workout_set", first?.id ?? "")?.content,
      );
      // Removed for good, it is deleted everywhere.
      await ui.press("Edit set 1");
      await ui.pressText("Remove set");
      await ui.pressText("Add set");
      await phone.sync();
      await other.sync();
      const gone = other.store.get("workout_set", first?.id ?? "");
      expect(gone === null || gone.deleted).toBe(true);
      await act(() => screen?.unmount());
      screen = undefined;
    } finally {
      store = original;
      await world.dispose();
    }
  });
});

describe("a set that changes while its removal waits for Undo", () => {
  const CHANGED = "This set changed. Reopen the set before removing it.";

  it("keeps a set whose stored values changed after its row was drawn, before it was removed", async () => {
    const { sets } = benchWorkout();
    const id = sets()[1]?.id ?? "";
    const ui = await mount();
    await ui.press("Edit set 2");
    // A write lands (from the Live Activity, say) before the screen draws again: the lifter still
    // sees 60 kg when they remove the set.
    updateSet(store, id, { weightKg: 100 });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await ui.pressText("Remove set");
    expect(ui.has("Undo: Set 2 removed")).toBe(true);
    await act(() => vi.advanceTimersByTime(8100));
    expect(ui.has("Undo: Set 2 removed")).toBe(false);
    expect(alerts(ui)).toContain(CHANGED);
    expect(store.get("workout_set", id)?.deleted).toBe(false);
    expect(sets().find((set) => set.id === id)).toMatchObject({ weightKg: 100, reps: 8 });
    expect(ui.has("Edit set 2")).toBe(true);
  });

  it("keeps a set changed on this device during the Undo, with its new values", async () => {
    const { sets } = benchWorkout();
    const id = sets()[1]?.id ?? "";
    const ui = await mount();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await ui.press("Edit set 2");
    await ui.pressText("Remove set");
    // Logged from outside this screen (the Live Activity) while Undo shows.
    logSet(store, id, { weightKg: 62.5, reps: 6 });
    await act(() => vi.advanceTimersByTime(8100));
    expect(ui.has("Undo: Set 2 removed")).toBe(false);
    expect(alerts(ui)).toContain(CHANGED);
    expect(store.get("workout_set", id)?.deleted).toBe(false);
    expect(sets().find((set) => set.id === id)).toMatchObject({ weightKg: 62.5, reps: 6 });
    expect(sets().find((set) => set.id === id)?.completedAt).toBeTruthy();
  });

  it("keeps a set another phone changed during the Undo", { timeout: 60000 }, async () => {
    const original = store;
    const world = new World();
    try {
      const server = world.server();
      const account = { server: "s", account: "alice", transport: server.transport("alice") };
      const phone = await world.phone("phone", account);
      const other = await world.phone("other", account);
      store = phone.store;
      const { sets } = benchWorkout(2);
      const id = sets()[0]?.id ?? "";
      await phone.sync();
      await other.sync();
      const ui = await mount();
      await ui.press("Edit set 1");
      await ui.pressText("Remove set");
      // The other phone changes the set; this one downloads it while Undo still shows.
      updateSet(other.store, id, { reps: 12 });
      await other.sync();
      await phone.sync();
      expect(phone.store.get("workout_set", id)?.content?.reps).toBe(12);
      expect(ui.has("Undo: Set 1 removed")).toBe(true);
      // Anything else done ends the Undo (here opening the other set, now shown as set 1); the
      // deletion is refused.
      await ui.press("Edit set 1");
      expect(ui.has("Undo: Set 1 removed")).toBe(false);
      expect(alerts(ui)).toContain(CHANGED);
      await phone.sync();
      await other.sync();
      for (const device of [phone.store, other.store])
        expect(device.get("workout_set", id)).toMatchObject({
          deleted: false,
          content: expect.objectContaining({ reps: 12, weightKg: 60 }),
        });
      await act(() => screen?.unmount());
      screen = undefined;
    } finally {
      store = original;
      await world.dispose();
    }
  });

  it("says in a toast that the set was kept when the workout is minimised", async () => {
    const { sets } = benchWorkout();
    const [first, second] = sets();
    const ui = await mount();
    await ui.press("Edit set 2");
    await ui.pressText("Remove set");
    updateSet(store, second?.id ?? "", { reps: 10 });
    await ui.press("Minimise workout");
    expect(toasts).toEqual(["A removed set changed, so it was kept."]);
    expect(sets().find((set) => set.id === second?.id)).toMatchObject({ reps: 10 });
    // A removal nothing changed is deleted on the way out, with nothing to say.
    toasts = [];
    await ui.rerender();
    await ui.press("Edit set 1");
    await ui.pressText("Remove set");
    await ui.press("Minimise workout");
    expect(toasts).toEqual([]);
    expect(sets().map((set) => set.id)).not.toContain(first?.id);
  });

  it("says in a toast that the set was kept when the screen closes", async () => {
    const { sets } = benchWorkout();
    const id = sets()[0]?.id ?? "";
    const ui = await mount();
    await ui.press("Edit set 1");
    await ui.pressText("Remove set");
    updateSet(store, id, { weightKg: 70 });
    await act(() => screen?.unmount());
    screen = undefined;
    expect(toasts).toEqual(["A removed set changed, so it was kept."]);
    expect(store.get("workout_set", id)?.content?.weightKg).toBe(70);
  });

  it.each([
    ["Finish in the header", "/workout/finish"],
    ["the dock's Finish workout", "/workout/finish"],
    ["the workout's notes", "/workout/notes/[id]"],
  ] as const)("stays to say why when %s ends an Undo that is refused", async (via, route) => {
    const { workout, sets } = benchWorkout(2);
    const [first, second] = sets();
    for (const set of [first, second]) logSet(store, set?.id ?? "", { weightKg: 60, reps: 8 });
    const push = vi.spyOn(router, "push");
    if (via === "the workout's notes") {
      // The notes tile leaves the workout only to review a note's sync issue.
      const problems = store.problems.bind(store);
      vi.spyOn(store, "problems").mockImplementation(() => [
        ...problems(),
        {
          kind: "workout_note",
          id: "rejected",
          content: {
            workoutId: workout,
            pinned: false,
            text: "Seat 3",
            createdAt: "",
            agent: null,
          },
        } as never,
      ]);
    }
    const ui = await mount();
    const leave = () =>
      via === "Finish in the header"
        ? ui.pressText("Finish")
        : ui.press(
            via === "the workout's notes"
              ? "Workout notes, 0, review sync issue"
              : "Finish workout",
          );
    const pushed = () =>
      push.mock.calls.map(([to]) =>
        typeof to === "string" ? to : (to as { pathname: string }).pathname,
      );
    await ui.press("Edit set 2");
    await ui.pressText("Remove set");
    updateSet(store, second?.id ?? "", { reps: 10 });
    await leave();
    expect(pushed()).toEqual([]);
    expect(ui.has("Undo: Set 2 removed")).toBe(false);
    expect(alerts(ui)).toContain(CHANGED);
    expect(sets().find((set) => set.id === second?.id)).toMatchObject({ reps: 10 });
    // Seen, the next tap goes.
    await leave();
    expect(pushed()).toEqual([route]);
    expect(toasts).toEqual([]);
  });

  it("doesn't say the set changed when it couldn't be deleted for another reason", async () => {
    const { sets } = benchWorkout();
    const id = sets()[0]?.id ?? "";
    const ui = await mount();
    await ui.press("Edit set 1");
    await ui.pressText("Remove set");
    vi.spyOn(store, "delete").mockImplementation(() => {
      throw Error("The disk is full");
    });
    await ui.press("Minimise workout");
    expect(toasts).toEqual(["A removed set couldn't be deleted, so it was kept."]);
    expect(store.get("workout_set", id)?.deleted).toBe(false);
  });

  it("ends the Undo before the Discard sheet opens, so discarding works", async () => {
    const { workout, sets } = benchWorkout();
    const id = sets()[1]?.id ?? "";
    const ui = await mount();
    await ui.press("Edit set 2");
    await ui.pressText("Remove set");
    expect(ui.has("Undo: Set 2 removed")).toBe(true);
    await ui.pressText("Discard workout");
    // The removal is final now: Undo has gone and the set is deleted.
    expect(ui.has("Undo: Set 2 removed")).toBe(false);
    expect(store.get("workout_set", id)?.deleted ?? true).toBe(true);
    // The sheet shows the workout as it now is, and discards it.
    const sheet = ui.root.findAll((node) => (node.type as unknown) === "Modal");
    expect(sheet).toHaveLength(1);
    const confirm = sheet[0]?.find(
      (node) =>
        (node.type as unknown) === "Tap" &&
        node.findAll((child) => child.type === Text && child.props.children === "Discard workout")
          .length > 0,
    );
    await act(() => confirm?.props.onPress());
    expect(alerts(ui)).toEqual([]);
    expect(store.activeWorkout()).toBeNull();
    expect(store.get("workout", workout)?.deleted ?? true).toBe(true);
  });
});

/** Every problem the screen shows. */
const alertTexts = (ui: Awaited<ReturnType<typeof mount>>) =>
  ui.root.findAll((node) => node.type === Text && node.props.accessibilityRole === "alert");
const alerts = (ui: Awaited<ReturnType<typeof mount>>) =>
  alertTexts(ui).map((node) => node.props.children);
/** The problems shown in the dock, outside the scrolled list. */
const dockAlerts = (ui: Awaited<ReturnType<typeof mount>>) =>
  alertTexts(ui)
    .filter((node) => {
      for (let up = node.parent; up; up = up.parent)
        if ((up.type as unknown) === "Scroll") return false;
      return true;
    })
    .map((node) => node.props.children);

describe("correcting a logged set", () => {
  it("shows and logs the pending correction when the next row is checked directly", async () => {
    const { sets } = benchWorkout(2);
    updateSet(store, sets()[1]?.id ?? "", { reps: null });
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    const ui = await mount();
    await ui.press("reps for set 1");
    await ui.press("1");
    await ui.press("0");
    expect(cell(ui, "reps for set 2")).toBe("10");
    await ui.press("Log set 2");
    expect(sets().map((set) => set.reps)).toEqual([10, 10]);
    expect(sets()[1]?.completedAt).toEqual(expect.any(String));
  });

  it("carries a pending correction through every empty set after it", async () => {
    const { sets } = benchWorkout(3);
    updateSet(store, sets()[1]?.id ?? "", { reps: null });
    updateSet(store, sets()[2]?.id ?? "", { reps: null });
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    const ui = await mount();
    await ui.press("reps for set 1");
    await ui.press("1");
    await ui.press("0");
    expect(cell(ui, "reps for set 2")).toBe("10");
    expect(cell(ui, "reps for set 3")).toBe("10");
  });

  it("clears a logged weight left empty on Done, and the set stays logged", async () => {
    const { sets } = benchWorkout(2);
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    const ui = await mount();
    await ui.press("kg for set 1");
    await ui.press("Delete");
    expect(cell(ui, "kg for set 1")).toBe("");
    await ui.press("Done typing");
    expect(sets()[0]).toMatchObject({ weightKg: null, reps: 8, completedAt: expect.any(String) });
    expect(cell(ui, "kg for set 1")).toBe("–");
    expect(alerts(ui)).toEqual([]);
  });

  it("clears logged reps left empty on Done and asks for them, with the set still logged", async () => {
    const { sets } = benchWorkout(2);
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    const ui = await mount();
    await ui.press("reps for set 1");
    await ui.press("Delete");
    await ui.press("Done typing");
    expect(sets()[0]).toMatchObject({ weightKg: 60, reps: null, completedAt: expect.any(String) });
    expect(cell(ui, "reps for set 1")).toBe("Add reps");
    expect(ui.has("Done typing")).toBe(false);
  });

  it("clears a logged value left empty when Next moves on", async () => {
    const { sets } = benchWorkout(2);
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    const ui = await mount();
    await ui.press("kg for set 1");
    await ui.press("Delete");
    await ui.press("Next: reps");
    expect(sets()[0]).toMatchObject({ weightKg: null, reps: 8, completedAt: expect.any(String) });
    expect(cell(ui, "kg for set 1")).toBe("–");
  });

  it("keeps a logged value when Done comes before any key", async () => {
    const { sets } = benchWorkout(2);
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    const ui = await mount();
    await ui.press("kg for set 1");
    await ui.press("Done typing");
    expect(sets()[0]).toMatchObject({ weightKg: 60, reps: 8 });
  });

  it("falls back to the suggestion when an unlogged set's field is left empty", async () => {
    const { sets } = benchWorkout(2);
    const ui = await mount();
    await ui.press("kg for set 1");
    await ui.press("Delete");
    await ui.press("Done typing");
    expect(cell(ui, "kg for set 1")).toBe("60");
    expect(sets()[0]).toMatchObject({ weightKg: 60, completedAt: null });
    await ui.press("Log set 1");
    expect(sets()[0]).toMatchObject({ weightKg: 60, reps: 8, completedAt: expect.any(String) });
  });

  it("steps on from what is typed, not from what was logged", async () => {
    const { sets } = benchWorkout(2);
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    const ui = await mount();
    await ui.press("kg for set 1");
    await ui.press("Step up 2.5");
    await ui.press("Step up 2.5");
    expect(cell(ui, "kg for set 1")).toBe("65");
    await ui.press("Done typing");
    expect(sets()[0]?.weightKg).toBe(65);

    await ui.press("kg for set 1");
    await ui.press("7");
    await ui.press("0");
    await ui.press("Step up 2.5");
    expect(cell(ui, "kg for set 1")).toBe("72.5");
    await ui.press("Done typing");
    expect(sets()[0]).toMatchObject({ weightKg: 72.5, reps: 8 });
  });

  it("says on the pad why a correction can't be saved, and stays to fix it", async () => {
    const { sets } = benchWorkout(2);
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    const back = vi.spyOn(router, "back");
    const ui = await mount();
    await ui.press("kg for set 1");
    for (const key of ["3", "0", "0", "0"]) await ui.press(key);
    await ui.press("Done typing");
    expect(alerts(ui)).toEqual(["That weight is out of range."]);
    expect(dockAlerts(ui)).toEqual(["That weight is out of range."]);
    // Minimising keeps the pad open on the correction instead of dropping it.
    await ui.press("Minimise workout");
    expect(back).not.toHaveBeenCalled();
    expect(ui.has("Done typing")).toBe(true);
    expect(cell(ui, "kg for set 1")).toBe("3000");
    expect(dockAlerts(ui)).toEqual(["That weight is out of range."]);
    // Fixed, it saves and minimises.
    await ui.press("Delete");
    await ui.press("Minimise workout");
    expect(sets()[0]?.weightKg).toBe(300);
    expect(back).toHaveBeenCalledTimes(1);
  });

  describe("with notes still being typed", () => {
    const texts = (kind = "exercise_note") =>
      store.list(kind).map((row) => (row.content as { text: string }).text);
    const open = async (rest = 120) => {
      const { workout, entry, sets } = benchWorkout(3, rest);
      const write = (text: string, pinned = false) =>
        addExerciseNote(store, {
          exerciseId: EXERCISES.bench.id,
          workoutId: workout,
          text,
          pinned,
        });
      const noteId = write("Slow");
      const ui = await mount();
      const type = (label: string, text: string) =>
        act(() => ui.control(label).props.onChangeText(text));
      /** The card about what couldn't be saved: its label, its message and the text. */
      const card = () =>
        ui.root
          .findByType(KeptNotes)
          .findAllByType(Text)
          .map((node) => node.props.children)
          .filter((text) => text !== "OK");
      /** Another device's change to the note, as sync brings it in. */
      const elsewhere = (text: string) =>
        act(() => {
          const content = store.get("exercise_note", noteId)?.content;
          store.put("exercise_note", noteId, { ...content, text });
          version++;
        });
      return { ui, workout, entry, sets, write, type, card, elsewhere };
    };
    /** Every way out of the workout: what is pressed, and the screen it ends on. */
    const waysOut: [string, (ui: Ui) => unknown, string][] = [
      ["Minimise", (ui) => ui.press("Minimise workout"), "/"],
      ["Finish in the header", (ui) => ui.pressText("Finish"), "/workout/finish"],
      ["Android's back button", () => act(() => void backButton.at(-1)?.()), "/"],
      ["the Live Activity's link to the summary", () => {}, "/workout/finish"],
    ];
    beforeEach(() => {
      Platform.OS = "android";
      return () => {
        Platform.OS = "ios";
      };
    });

    it.each(waysOut)("saves a new note and an edit through %s", async (_, press, path) => {
      const { ui, type, card } = await open();
      await ui.press("Slow");
      await type("Edit note", "Slower");
      await type("Note for Bench Press", "Elbows in");
      const { onChangeText, onBlur } = ui.control("Note for Bench Press").props;
      await press(ui);
      await go(path);
      expect(texts().sort()).toEqual(["Elbows in", "Slower"]);
      // A blur and a last correction that arrive afterwards don't save it again.
      await act(() => onChangeText("Elbows in"));
      await act(() => onBlur({ nativeEvent: {} }));
      await go("/");
      expect(texts()).toHaveLength(2);
      expect(card()).toEqual([]);
    });

    it.each(waysOut)("keeps an unsent reply through %s, and says so", async (_, press, path) => {
      const { ui, type, card } = await open();
      await ui.press("Slow");
      await ui.press("Reply to this note");
      await type("Reply to Slow", "Felt right");
      await press(ui);
      await go(path);
      expect(store.list("exercise_note_comment")).toEqual([]);
      expect(card()).toEqual([
        "Reply not sent · Bench Press",
        "Your reply waits under its note until you send it or Leve closes.",
        "Felt right",
      ]);
      await ui.press("OK");
      expect(card()).toEqual([]);
      // The workout opened again shows the reply under its note, ready to send once.
      await act(() => screen?.unmount());
      const again = await mount();
      expect(again.control("Reply to Slow").props.value).toBe("Felt right");
      await again.pressTogether("Send reply", "Send reply");
      expect(texts("exercise_note_comment")).toEqual(["Felt right"]);
      expect(again.has("Send reply")).toBe(false);
    });

    it.each(waysOut)(
      "never replaces another device's version through %s",
      async (_, press, path) => {
        const { ui, type, card, elsewhere } = await open();
        await ui.press("Slow");
        await type("Edit note", "Slower");
        await elsewhere("Two seconds down");
        await press(ui);
        await go(path);
        await go("/history");
        expect(texts()).toEqual(["Two seconds down"]);
        expect(card()).toEqual([
          "Note not saved · Bench Press",
          expect.stringContaining("Open it and press Done to use your text."),
          "Slower",
        ]);
        await act(() => screen?.unmount());
        const again = await mount();
        await again.press("Two seconds down");
        expect(again.control("Edit note").props.value).toBe("Slower");
        await again.press("Done");
        expect(texts()).toEqual(["Slower"]);
      },
    );

    it("leaves with a note that can't be saved, says why, and has it when it comes back", async () => {
      const { ui, write, type, card } = await open();
      const back = vi.spyOn(router, "back");
      back.mockClear();
      await type("Note for Bench Press", "One too many");
      await ui.press("Pin to Bench Press");
      await act(() => {
        for (let i = 0; i < MAX_PINNED_PER_EXERCISE; i++) write(`Pinned ${i}`, true);
      });
      await ui.press("Minimise workout");
      expect(back).toHaveBeenCalledTimes(1);
      await go("/");
      expect(card()).toEqual([
        "Note not saved · Bench Press",
        `This exercise already has ${MAX_PINNED_PER_EXERCISE} pinned notes. Your text waits in its field until Leve closes.`,
        "One too many",
      ]);
      expect(ui.control("Note for Bench Press").props.value).toBe("One too many");
    });

    it("saves a note when the Notes panel is closed with its keyboard up", async () => {
      const { ui, type } = await open();
      await ui.press("Workout notes, 0");
      await type("Workout note", "Slept badly");
      await ui.press("Workout notes, 0");
      expect(ui.has("Workout note")).toBe(false);
      expect(texts("workout_note")).toEqual(["Slept badly"]);
    });

    it("writes nothing to a workout discarded with a note half typed", async () => {
      const { ui, type, card } = await open();
      await ui.press("Workout notes, 0");
      await type("Workout note", "Slept badly");
      await type("Note for Bench Press", "Elbows in");
      await act(() => {
        const discard = ui.root.findByProps({ label: "Discard workout" });
        discard.props.onAsk();
        discard.props.onConfirm();
      });
      await go("/");
      expect(store.list("workout")).toEqual([]);
      expect(store.list("workout_note")).toEqual([]);
      expect(texts()).toEqual(["Slow"]);
      expect(card()).toEqual([]);
    });

    it("says nothing about a correction left on the number pad of a discarded workout", async () => {
      const { ui } = await open();
      await ui.press("Log set 1");
      await ui.press("kg for set 1");
      for (const key of ["9", "9", "9", "9"]) await ui.press(key);
      await act(() => {
        const discard = ui.root.findByProps({ label: "Discard workout" });
        discard.props.onAsk();
        discard.props.onConfirm();
      });
      await go("/");
      expect(store.list("workout")).toEqual([]);
      expect(toasts).toEqual([]);
    });

    it("has an edit to choose on when the workout comes back with it still open", async () => {
      const { ui, type, elsewhere } = await open();
      await ui.press("Slow");
      await type("Edit note", "Slower");
      await elsewhere("Two seconds down");
      await go("/history");
      await ui.press("OK");
      await go("/workout/active");
      expect(ui.control("Edit note").props.value).toBe("Slower");
      await ui.press("Done");
      expect(texts()).toEqual(["Slower"]);
    });

    it("gives back the text of a note whose exercise was removed", async () => {
      const { workout, entry, type, card } = await open();
      await type("Note for Bench Press", "Elbows in");
      await act(() => removeWorkoutExercise(store, workout, entry));
      await go("/workout/active");
      await go("/");
      expect(texts()).toEqual(["Slow"]);
      expect(card()).toEqual([
        "Note not saved · Bench Press",
        "The exercise was removed from the workout. Copy your text if you still need it.",
        "Elbows in",
      ]);
    });

    it("saves a correction on the number pad when a link opens the summary over it", async () => {
      const { ui, sets } = await open();
      await ui.press("Log set 1");
      await ui.press("kg for set 1");
      for (const key of ["7", "5"]) await ui.press(key);
      await go("/workout/finish");
      expect(sets()[0]?.weightKg).toBe(75);
      expect(ui.has("Done typing")).toBe(false);
      expect(toasts).toEqual([]);
    });

    it("says a correction a link left behind isn't saved, and keeps it on the pad", async () => {
      const { ui, sets } = await open();
      await ui.press("Log set 1");
      await ui.press("kg for set 1");
      for (const key of ["9", "9", "9", "9"]) await ui.press(key);
      await go("/workout/finish");
      expect(sets()[0]?.weightKg).toBe(60);
      expect(toasts).toEqual(["Your correction isn’t saved. Go back to the workout to fix it."]);
      expect(ui.has("Done typing")).toBe(true);
    });
  });

  describe("with Android's back button", () => {
    beforeEach(() => {
      Platform.OS = "android";
      return () => {
        Platform.OS = "ios";
        navigation.focused = true;
      };
    });
    const pressBack = async () => {
      let handled: boolean | undefined;
      await act(() => {
        handled = backButton.at(-1)?.();
      });
      return handled;
    };

    it("closes the number pad and saves the correction first, then minimises", async () => {
      const { sets } = benchWorkout();
      logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
      const back = vi.spyOn(router, "back");
      back.mockClear();
      const ui = await mount();
      await ui.press("kg for set 1");
      for (const key of ["7", "0"]) await ui.press(key);
      expect(await pressBack()).toBe(true);
      expect(ui.has("Done typing")).toBe(false);
      expect(sets()[0]?.weightKg).toBe(70);
      expect(back).not.toHaveBeenCalled();
      expect(await pressBack()).toBe(true);
      expect(back).toHaveBeenCalledTimes(1);
    });

    it("stays on a correction that can't be saved", async () => {
      const { sets } = benchWorkout();
      logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
      const back = vi.spyOn(router, "back");
      back.mockClear();
      const ui = await mount();
      await ui.press("kg for set 1");
      for (const key of ["3", "0", "0", "0"]) await ui.press(key);
      expect(await pressBack()).toBe(true);
      expect(ui.has("Done typing")).toBe(true);
      expect(dockAlerts(ui)).toEqual(["That weight is out of range."]);
      expect(back).not.toHaveBeenCalled();
    });

    it("closes what the dock shows over a set before it minimises", async () => {
      const { sets } = benchWorkout();
      saveTrackRir(store, true);
      logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8, repsInReserve: 2 });
      const back = vi.spyOn(router, "back");
      back.mockClear();
      const ui = await mount();
      await ui.press("Edit set 1");
      await ui.press("Edit RIR");
      expect(ui.has("4 reps in reserve")).toBe(true);
      await pressBack();
      expect(ui.has("4 reps in reserve")).toBe(false);
      await ui.press("Edit set 1");
      expect(ui.has("Edit RIR")).toBe(true);
      await pressBack();
      expect(ui.has("Edit RIR")).toBe(false);
      expect(back).not.toHaveBeenCalled();
      await pressBack();
      expect(back).toHaveBeenCalledTimes(1);
    });

    it("closes the effort pad as Cancel does, recording nothing", async () => {
      const { sets } = benchWorkout();
      saveTrackRir(store, true);
      const back = vi.spyOn(router, "back");
      back.mockClear();
      const ui = await mount();
      await ui.press("Log set 1 of Bench Press");
      await ui.press("5 or more: opens the number pad");
      await ui.press("7");
      expect(await pressBack()).toBe(true);
      expect(ui.has("Done")).toBe(false);
      expect(sets()[0]?.repsInReserve ?? null).toBeNull();
      expect(back).not.toHaveBeenCalled();
    });

    it("minimises at once when the exercise its pad or editor was for is gone", async () => {
      for (const open of ["kg for set 1", "Edit set 1"]) {
        const { workout, entry } = benchWorkout();
        const back = vi.spyOn(router, "back");
        back.mockClear();
        const ui = await mount();
        await ui.press(open);
        removeWorkoutExercise(store, workout, entry);
        await ui.rerender();
        await pressBack();
        expect(back, open).toHaveBeenCalledTimes(1);
        await act(() => screen?.unmount());
        discardWorkout(store, workout);
      }
    });

    it("leaves a screen whose workout is gone", async () => {
      const { workout } = benchWorkout();
      const back = vi.spyOn(router, "back");
      back.mockClear();
      const ui = await mount();
      discardWorkout(store, workout);
      await ui.rerender();
      expect(ui.byText("Back to Train")).toBeTruthy();
      expect(await pressBack()).toBe(true);
      expect(back).toHaveBeenCalledTimes(1);
    });

    it("leaves the button to a screen opened above the workout", async () => {
      benchWorkout();
      await mount();
      navigation.focused = false;
      expect(await pressBack()).toBe(false);
    });
  });
});

describe("a quick burst of keys", () => {
  it("keeps every key typed before the screen catches up, and logs them", async () => {
    const { sets } = benchWorkout(2);
    const ui = await mount();
    await ui.press("kg for set 1");
    await ui.pressTogether("1", "0", "2", "Decimal point", "5");
    expect(cell(ui, "kg for set 1")).toBe("102.5");
    await ui.pressTogether("Next: reps", "1", "2", "Log set 1");
    expect(sets()[0]).toMatchObject({ weightKg: 102.5, reps: 12, completedAt: expect.any(String) });
  });

  it("presses every key of the pad as the finger lands, so overlapping taps all count", async () => {
    benchWorkout(2);
    const ui = await mount();
    await ui.press("kg for set 1");
    const pad = ui.root.find((node) => node.props["aria-label"] === "Number pad");
    const keys = pad.findAll((node) => (node.type as unknown) === "Tap");
    // Ten digits, the decimal point, both steps, Delete and Next.
    expect(keys.map((key) => key.props.accessibilityLabel)).toHaveLength(15);
    for (const key of keys) expect(key.props.pressOnTouch).toBe(true);
  });

  it("saves every key of a correction to a logged set", async () => {
    const { sets } = benchWorkout(2);
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    const ui = await mount();
    await ui.press("reps for set 1");
    await ui.pressTogether("1", "2", "Done typing");
    expect(sets()[0]).toMatchObject({ weightKg: 60, reps: 12, completedAt: expect.any(String) });
    expect(ui.has("Done typing")).toBe(false);
  });

  it("takes every step of quick − and + taps", async () => {
    const { sets } = benchWorkout(2);
    const ui = await mount();
    await ui.press("kg for set 1");
    await ui.pressTogether("Step up 2.5", "Step up 2.5", "Step up 2.5");
    expect(cell(ui, "kg for set 1")).toBe("67.5");
    await ui.press("Log set 1");
    expect(sets()[0]?.weightKg).toBe(67.5);
  });

  it("logs a set once when Log is tapped twice in a burst, with what was typed", async () => {
    const { sets } = benchWorkout(2);
    const logged = vi.spyOn(restTimer, "start");
    const ui = await mount();
    await ui.press("kg for set 1");
    for (const key of ["1", "0", "0"]) await ui.press(key);
    await ui.pressTogether("Log set 1", "Log set 1");
    expect(sets()[0]).toMatchObject({ weightKg: 100, reps: 8, completedAt: expect.any(String) });
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it("logs a set once when the dock's Log is tapped twice in a burst", async () => {
    const { sets } = benchWorkout(2);
    const logged = vi.spyOn(restTimer, "start");
    const ui = await mount();
    await ui.press("kg for set 1");
    for (const key of ["9", "0"]) await ui.press(key);
    await ui.press("Done typing");
    await ui.pressTogether("Log set 1 of Bench Press", "Log set 1 of Bench Press");
    expect(sets()[0]).toMatchObject({ weightKg: 90, reps: 8, completedAt: expect.any(String) });
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it("carries a set logged earlier in a burst into the next set's values", async () => {
    const { sets } = benchWorkout(2);
    updateSet(store, sets()[1]?.id ?? "", { weightKg: null, reps: null });
    const ui = await mount();
    await ui.press("kg for set 1");
    for (const key of ["1", "0", "0"]) await ui.press(key);
    await ui.press("Next: reps");
    await ui.press("5");
    await ui.pressTogether("Log set 1", "Log set 2");
    expect(sets().map((set) => [set.weightKg, set.reps, set.completedAt !== null])).toEqual([
      [100, 5, true],
      [100, 5, true],
    ]);
  });

  it("carries a correction saved earlier in a burst into the next set's values", async () => {
    const { sets } = benchWorkout(2);
    updateSet(store, sets()[1]?.id ?? "", { weightKg: null, reps: null });
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    const ui = await mount();
    await ui.press("kg for set 1");
    for (const key of ["1", "0", "0"]) await ui.press(key);
    await ui.pressTogether("Done typing", "Log set 2");
    expect(sets()[1]).toMatchObject({ weightKg: 100, reps: 8, completedAt: expect.any(String) });
  });

  it("steps the field Next moved to when − or + follows it in a burst", async () => {
    const { sets } = benchWorkout(2);
    logSet(store, sets()[1]?.id ?? "", { weightKg: 60, reps: 8 });
    const ui = await mount();
    await ui.press("kg for set 1");
    // The pad still shows the weight's step: the screen hasn't caught up with Next.
    await ui.pressTogether("Next: reps", "Step up 2.5");
    expect(cell(ui, "kg for set 1")).toBe("60");
    expect(cell(ui, "reps for set 1")).toBe("9");
    // Correcting a logged set.
    await ui.press("kg for set 2");
    await ui.pressTogether("Next: reps", "Step up 2.5", "Done typing");
    expect(sets()[1]).toMatchObject({ weightKg: 60, reps: 9 });
  });

  it("traces which key each touch pressed and what it typed, in a build with diagnostics", async () => {
    benchWorkout(2);
    const sent: PadTraceProperties[] = [];
    let now = 0;
    setPadTraceSink({
      start: () => {},
      stop: () => Promise.resolve(null),
      send: (properties) => sent.push(properties),
      now: () => now,
    });
    try {
      const ui = await mount();
      await ui.press("kg for set 1");
      const pad = () => ui.root.find((node) => node.props["aria-label"] === "Number pad");
      // On an iPhone a key presses as the finger lands, then the same event reaches the pad.
      let finger = 0;
      const land = (label: string | null) => {
        finger += 1;
        const touch = { identifier: finger, timestamp: finger * 100, pageX: finger, pageY: 0 };
        const event = { nativeEvent: { changedTouches: [touch], targetTouches: [touch] } };
        now = touch.timestamp + 40;
        return act(() => {
          if (label) ui.control(label).props.onPress(event);
          pad().props.onTouchStart(event);
        });
      };
      await land("1");
      await land("Decimal point");
      // A second decimal point types nothing.
      await land("Decimal point");
      await land(null);
      await land("5");
      expect(cell(ui, "kg for set 1")).toBe("1.5");
      await ui.press("Done typing");
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]).toMatchObject({
        pad: "set",
        metric: "weight",
        native: false,
        touches_js: 5,
        on_key: 4,
        in_gap: 1,
        typed: 3,
        refused: 1,
        lag_max_ms: 40,
      });
      expect(sent[0]?.touches.map((touch) => touch.key ?? touch.reached)).toEqual([
        "1",
        ".",
        ".",
        "gap",
        "5",
      ]);
    } finally {
      setPadTraceSink(null);
    }
  });

  it("keeps Delete and − in a burst", async () => {
    const { sets } = benchWorkout(2);
    const ui = await mount();
    await ui.press("kg for set 1");
    await ui.pressTogether("1", "0", "5", "Delete", "Delete", "7");
    expect(cell(ui, "kg for set 1")).toBe("17");
    await ui.press("Log set 1");
    expect(sets()[0]?.weightKg).toBe(17);
    await ui.press("kg for set 2");
    await ui.pressTogether("Step down 2.5", "Step down 2.5");
    expect(cell(ui, "kg for set 2")).toBe("55");
    await ui.press("Log set 2");
    expect(sets()[1]?.weightKg).toBe(55);
  });

  it("takes every − and + on the effort pad", async () => {
    const { sets } = benchWorkout();
    saveTrackRir(store, true);
    const ui = await mount();
    await ui.press("Log set 1 of Bench Press");
    await ui.press("5 or more: opens the number pad");
    await ui.pressTogether("Step up 1", "Step up 1", "Step up 1", "Step down 1", "Done");
    expect(sets()[0]?.repsInReserve).toBe(7);
  });

  it("keeps every key on the effort pad", async () => {
    const { sets } = benchWorkout();
    saveTrackRir(store, true);
    const ui = await mount();
    await ui.press("Log set 1 of Bench Press");
    await ui.press("5 or more: opens the number pad");
    await ui.pressTogether("1", "0", "Done");
    expect(sets()[0]?.repsInReserve).toBe(10);
  });
});

describe("the dock's own pad", () => {
  it("shows what stops a set being logged while the pad is open", async () => {
    const { sets } = benchWorkout(2);
    const ui = await mount();
    await ui.press("Type weight");
    for (const key of ["3", "0", "0", "0"]) await ui.press(key);
    await ui.press("Log set 1 of Bench Press");
    expect(sets()[0]?.completedAt).toBeNull();
    expect(dockAlerts(ui)).toEqual(["That weight is out of range."]);
    // Typing again answers it.
    await ui.press("Delete");
    expect(alerts(ui)).toEqual([]);
  });
});

describe("a note still being written when a set's field opens", () => {
  /** Types a new note for Bench Press, its field keeping the keyboard as a phone's does. */
  const writeNote = async (ui: Awaited<ReturnType<typeof mount>>, text: string) => {
    const field = () => ui.control("Note for Bench Press");
    await act(() => field().props.onChangeText(text));
    closed = false;
    dismissKeyboard = () => {
      closed = true;
    };
    return field;
  };
  let closed = false;
  /**
   * Taps a control. A keyboard it closed takes the focus from the note's field afterwards, as on a
   * phone, where the blur arrives once the tap's handler has run.
   */
  const tap = async (ui: Awaited<ReturnType<typeof mount>>, label: string) => {
    await ui.press(label);
    if (!closed) return;
    closed = false;
    dismissKeyboard = () => {};
    await act(() => ui.control("Note for Bench Press").props.onBlur({ nativeEvent: {} }));
  };
  const notes = () =>
    store.list("exercise_note").map((row) => (row.content as { text: string }).text);

  it("closes the note's keyboard and saves the note, so the pad types into the reps", async () => {
    const { sets } = benchWorkout(2);
    const ui = await mount();
    const field = await writeNote(ui, "Elbows in");
    await tap(ui, "reps for set 1");
    expect(notes()).toEqual(["Elbows in"]);
    expect(field().props.value).toBe("");
    await ui.press("1");
    await ui.press("2");
    expect(cell(ui, "reps for set 1")).toBe("12");
    expect(field().props.value).toBe("");
    await ui.press("Log set 1");
    expect(sets()[0]?.reps).toBe(12);
  });

  it("closes it for the dock's field and the effort pad too", async () => {
    const { sets } = benchWorkout(2);
    saveTrackRir(store, true);
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    const ui = await mount();
    await writeNote(ui, "Grip wider");
    await tap(ui, "Type weight");
    expect(notes()).toEqual(["Grip wider"]);
    await writeNote(ui, "Slow down");
    await ui.press("reps in reserve for set 1");
    await tap(ui, "5 or more: opens the number pad");
    expect(notes().sort()).toEqual(["Grip wider", "Slow down"]);
    await ui.press("3");
    await ui.press("Done");
    expect(sets()[0]?.repsInReserve).toBe(3);
  });
});

describe("a note saved with its keyboard still open", () => {
  const notes = () =>
    store.list("exercise_note").map((row) => (row.content as { text: string }).text);

  /** Writes a note and presses Save, returning what the field still sends afterwards. */
  const writeAndSave = async (ui: Awaited<ReturnType<typeof mount>>, text: string) => {
    const field = () => ui.control("Note for Bench Press");
    await act(() => field().props.onChangeText(text));
    const late = {
      change: field().props.onChangeText,
      blur: field().props.onBlur,
    };
    await ui.press("Save note for bench press");
    return late;
  };

  it("empties the field even when the keyboard's correction arrives after Save", async () => {
    benchWorkout(2);
    const ui = await mount();
    const field = () => ui.control("Note for Bench Press");
    await writeAndSave(ui, "Elbows in");
    // A second note, with the first one already listed above the field.
    const late = await writeAndSave(ui, "Switched to unilateral, I feel it in my lats");
    expect(notes().sort()).toEqual(["Elbows in", "Switched to unilateral, I feel it in my lats"]);
    expect(field().props.value).toBe("");
    // What the phone's old field still sends once Save has emptied it: the word iOS was
    // correcting, then the blur from losing the keyboard.
    await act(() => late.change("Switched to unilateral, I feel it in my Lats"));
    expect(field().props.value).toBe("");
    expect(ui.has("Save note for bench press")).toBe(false);
    await act(() => late.blur({ nativeEvent: {} }));
    expect(notes().sort()).toEqual(["Elbows in", "Switched to unilateral, I feel it in my lats"]);
    // The new field writes the next note.
    await writeAndSave(ui, "Pause at the top");
    expect(notes()).toHaveLength(3);
    expect(notes()).toContain("Pause at the top");
  });
});

describe("dragging a value in the dock", () => {
  it("steps the weight as the finger moves, back as it returns, and a tap still types", async () => {
    const { sets } = benchWorkout(2);
    const ui = await mount();
    // The field that holds the weight's − value +, which the drag belongs to.
    const field = ui.control("Type weight").parent;
    if (!field) throw Error("No weight field");
    const claims = (dx: number, dy: number) =>
      field.props.onMoveShouldSetPanResponderCapture({}, { dx, dy });
    const move = (dx: number) => act(() => field.props.onPanResponderMove({}, { dx, dy: 2 }));
    // A tremble and a vertical pull stay with the tap and the sheet.
    expect(claims(-5, 0)).toBe(false);
    expect(claims(-6, 30)).toBe(false);
    expect(claims(-9, 1)).toBe(true);
    await act(() => field.props.onPanResponderGrant({}, { dx: -9, dy: 1 }));
    // Left 25 pt past where it was taken, in one move: up three 2.5 kg steps from 60 kg.
    await move(-34);
    expect(cell(ui, "Type weight")).toBe("67.5");
    // Back right: down again, a step at a time.
    await move(-21);
    expect(cell(ui, "Type weight")).toBe("62.5");
    await act(() => field.props.onPanResponderRelease({}, { dx: -21, dy: 2 }));
    // A tap still types the value, from where the drag left it.
    await ui.press("Type weight");
    expect(ui.has("Delete")).toBe(true);
    await ui.press("Log set 1 of Bench Press");
    expect(sets()[0]?.weightKg).toBe(62.5);
  });

  it("closes a row slid open first, then steps on from where the value stopped", async () => {
    benchWorkout(2);
    const ui = await mount();
    // Slide set 2's row open, as a sideways swipe on it does.
    let row = ui.control("kg for set 2").parent;
    while (row && typeof row.props.onPanResponderRelease !== "function") row = row.parent;
    const swipe = row;
    if (!swipe) throw Error("No swipe row");
    // Remove, behind the row, takes touches only while the row is open.
    const open = () => {
      const behind = swipe.parent?.children[0];
      return typeof behind === "object" && behind.props.pointerEvents === "auto";
    };
    await act(() => swipe.props.onPanResponderRelease({}, { dx: -200, dy: 0 }));
    expect(open()).toBe(true);
    const field = () => {
      const found = ui.control("Type weight").parent;
      if (!found) throw Error("No weight field");
      return found;
    };
    await act(() => field().props.onPanResponderGrant({}, { dx: -9, dy: 1 }));
    // Three steps' worth in one move: the first closes the row, as a tap on − or + would, and
    // the value stays at 60 kg, where the drag then carries on from.
    await act(() => field().props.onPanResponderMove({}, { dx: -34, dy: 2 }));
    expect(open()).toBe(false);
    expect(cell(ui, "Type weight")).toBe("60");
    // The weight's ruler (the strip's first) stays with the value: 24 steps of 2.5 kg.
    const ruler = () =>
      field().findAll((n) => typeof n.type === "function" && n.type.name === "Ruler")[0]?.props
        .steps;
    expect(ruler()).toBe(24);
    // One more step left is one step up, not the three the closed row swallowed as well.
    await act(() => field().props.onPanResponderMove({}, { dx: -44, dy: 2 }));
    expect(cell(ui, "Type weight")).toBe("62.5");
    expect(ruler()).toBe(25);
    await act(() => field().props.onPanResponderMove({}, { dx: -34, dy: 2 }));
    expect(cell(ui, "Type weight")).toBe("60");
    await act(() => field().props.onPanResponderRelease({}, { dx: -34, dy: 2 }));
  });
});

describe("removing from the row", () => {
  it("offers Remove set to screen readers on every part of a row, and moves to Undo", async () => {
    const { sets } = benchWorkout();
    const before = sets();
    const ui = await mount();
    for (const label of ["Edit set 2", "kg for set 2", "reps for set 2", "Log set 2"])
      expect(ui.control(label).props.accessibilityActions).toEqual([
        { name: "remove", label: "Remove set" },
      ]);
    await act(() =>
      ui.control("reps for set 2").props.onAccessibilityAction({
        nativeEvent: { actionName: "remove" },
      }),
    );
    expect(liveData(store)?.tree.entries[0]?.sets).toHaveLength(2);
    expect(ui.has("Undo: Set 2 removed")).toBe(true);
    await ui.press("Undo: Set 2 removed");
    expect(sets()).toEqual(before);
  });

  it("swipes only sideways, past 10 pt, and never past open", () => {
    expect(isSwipe(8, 0)).toBe(false);
    expect(isSwipe(-12, 2)).toBe(true);
    // Mostly vertical drags scroll the list.
    expect(isSwipe(-14, 12)).toBe(false);
    expect(isSwipe(0, 40)).toBe(false);
    expect(swipeOffset(0, -60)).toBe(-60);
    expect(swipeOffset(0, 40)).toBe(8);
    expect(swipeOffset(0, -SWIPE_OPEN - 40)).toBe(-SWIPE_OPEN - 10);
    expect(swipeOffset(-SWIPE_OPEN, 30)).toBe(-70);
  });
});

describe("focus around Undo", () => {
  const removeSet2 = async (ui: Awaited<ReturnType<typeof mount>>) => {
    await ui.press("Edit set 2");
    await ui.pressText("Remove set");
  };

  it("goes to Undo, then to the set Undo brings back", async () => {
    benchWorkout();
    const ui = await mount();
    await removeSet2(ui);
    expect(focused.at(-1)).toBe("Undo: Set 2 removed");
    await ui.press("Undo: Set 2 removed");
    expect(focused.at(-1)).toBe("Edit set 2");
  });

  it("goes to the exercise when Undo goes by itself", async () => {
    benchWorkout();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ui = await mount();
    await removeSet2(ui);
    await act(() => vi.advanceTimersByTime(8100));
    expect(ui.has("Undo: Set 2 removed")).toBe(false);
    expect(focused.at(-1)).toBe("Bench Press");
  });

  it("stays where it was sent since when Undo goes by itself", async () => {
    const { workout } = benchWorkout();
    addExercise(store, workout, EXERCISES.ohp, 0);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ui = await mount();
    await removeSet2(ui);
    // Something else on the screen sends focus to another exercise meanwhile.
    await act(() => {
      moveFocus({ label: "Overhead Press" } as never);
    });
    expect(focused.at(-1)).toBe("Overhead Press");
    expect(ui.has("Undo: Set 2 removed")).toBe(true);
    await act(() => vi.advanceTimersByTime(8100));
    expect(ui.has("Undo: Set 2 removed")).toBe(false);
    expect(focused.at(-1)).toBe("Overhead Press");
  });

  it("stays far longer while a screen reader runs", async () => {
    const { sets } = benchWorkout();
    screenReader = true;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ui = await mount();
    await removeSet2(ui);
    await act(() => vi.advanceTimersByTime(60000));
    expect(ui.has("Undo: Set 2 removed")).toBe(true);
    expect(sets()).toHaveLength(3);
    await act(() => vi.advanceTimersByTime(20100));
    expect(ui.has("Undo: Set 2 removed")).toBe(false);
    expect(sets()).toHaveLength(2);
  });

  it("waits while Undo has keyboard focus", async () => {
    benchWorkout();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ui = await mount();
    await removeSet2(ui);
    await act(() => ui.control("Undo: Set 2 removed").props.onFocus());
    await act(() => vi.advanceTimersByTime(30000));
    expect(ui.has("Undo: Set 2 removed")).toBe(true);
    await act(() => ui.control("Undo: Set 2 removed").props.onBlur());
    await act(() => vi.advanceTimersByTime(8100));
    expect(ui.has("Undo: Set 2 removed")).toBe(false);
  });
});

describe("reps in reserve", () => {
  const prompt = (ui: Awaited<ReturnType<typeof mount>>, set: number) =>
    ui.has(`Skip, no reps in reserve for set ${set}`);
  /** What a set's RIR cell shows. */
  const rirCell = (ui: Awaited<ReturnType<typeof mount>>, set: number) =>
    ui.control(`reps in reserve for set ${set}`).findAllByType(Text)[0]?.props.children;

  it("asks after a logged set, on the rest timer, and records a pick", async () => {
    const { sets } = benchWorkout();
    saveTrackRir(store, true);
    const ui = await mount();
    await ui.press("Log set 1 of Bench Press");
    expect(prompt(ui, 1)).toBe(true);
    // The picks are the top band of the rest panel.
    const panel = ui.root.findByType(RestSlab);
    expect(panel).toBeDefined();
    await ui.press("2 reps in reserve");
    expect(sets()[0]?.repsInReserve).toBe(2);
    expect(prompt(ui, 1)).toBe(false);
  });

  it("keeps the drain fill over the whole rest panel while it shrinks", async () => {
    benchWorkout();
    saveTrackRir(store, true);
    const ui = await mount();
    await ui.press("Log set 1 of Bench Press");
    const style = (node: { props: { style?: unknown } }) =>
      Object.assign({}, ...[node.props.style].flat(3).filter(Boolean));
    /** How tall the rows stacked in the rest panel are, and the least its drain fill is. */
    const panel = () => {
      const [box] = ui.root.findByType(RestSlab).children;
      if (typeof box === "string" || !box) throw new Error("no rest panel");
      const parts = box.children.filter((n) => typeof n !== "string");
      const fill = parts.find((n) => style(n).position === "absolute");
      if (!fill) throw new Error("no drain fill");
      const rows = parts.filter((n) => n !== fill).map((n) => style(n).height as number);
      const { height, minHeight } = style(fill);
      return {
        rows: rows.reduce((sum, h) => sum + h, 0),
        fill: Math.max(height ?? 0, minHeight ?? 0),
      };
    };
    // A resize animates the panel down from its old height but lays the fill out at the new one at
    // once, so the fill has to be as tall as the tallest panel already, whatever it sits in now.
    const asking = panel();
    expect(asking.fill).toBeGreaterThanOrEqual(asking.rows);

    await ui.press("2 reps in reserve");
    const picked = panel();
    expect(picked.rows).toBeLessThan(asking.rows);
    expect(picked.fill).toBeGreaterThanOrEqual(asking.rows);

    // Opening a field shrinks it again, to the bar above the keypad.
    await ui.press("kg for set 2");
    const compact = panel();
    expect(compact.rows).toBeLessThan(picked.rows);
    expect(compact.fill).toBeGreaterThanOrEqual(asking.rows);
  });

  it("records nothing on Skip, when the rest ends, or when the next set is logged", async () => {
    const { workout, sets } = benchWorkout();
    saveTrackRir(store, true);
    const ui = await mount();
    await ui.press("Log set 1 of Bench Press");
    await ui.press("Skip, no reps in reserve for set 1");
    expect(prompt(ui, 1)).toBe(false);
    // Resting, the dock shows the timer: the next set is logged from its row.
    await ui.press("Log set 2");
    expect(prompt(ui, 2)).toBe(true);
    await act(() => restTimer.skip(store, workout));
    await ui.rerender();
    expect(prompt(ui, 2)).toBe(false);
    await ui.press("Log set 3 of Bench Press");
    expect(prompt(ui, 3)).toBe(true);
    await ui.undo("Undo logged set 3");
    expect(prompt(ui, 3)).toBe(false);
    expect(sets().map((s) => s.repsInReserve)).toEqual([null, null, null]);
  });

  it("asks the next set instead when it is logged first", async () => {
    const { sets } = benchWorkout();
    saveTrackRir(store, true);
    const ui = await mount();
    await ui.press("Log set 1 of Bench Press");
    await ui.press("Log set 2");
    expect(prompt(ui, 1)).toBe(false);
    expect(prompt(ui, 2)).toBe(true);
    await ui.press("1 reps in reserve");
    expect(sets().map((s) => s.repsInReserve)).toEqual([null, 1, null]);
  });

  it("takes 5+ to a pad for whole numbers up to 10, with one Done", async () => {
    const { sets } = benchWorkout();
    saveTrackRir(store, true);
    const ui = await mount();
    await ui.press("Log set 1 of Bench Press");
    await ui.press("5 or more: opens the number pad");
    // The pad opens on 5, recorded only on Done.
    expect(sets()[0]?.repsInReserve).toBeNull();
    expect(rirCell(ui, 1)).toBe("5");
    expect(ui.all("Done")).toHaveLength(1);
    expect(ui.has("Done typing")).toBe(false);
    expect(ui.has("Decimal point")).toBe(false);
    await ui.press("1");
    // 11 would be past 10: refused.
    await ui.press("1");
    expect(rirCell(ui, 1)).toBe("1");
    await ui.press("Done");
    expect(sets()[0]?.repsInReserve).toBe(1);
    // It opens on the set's RIR, and steps stop at 10.
    await ui.press("reps in reserve for set 1");
    await ui.press("5 or more: opens the number pad");
    expect(rirCell(ui, 1)).toBe("1");
    for (let i = 0; i < 10; i++) await ui.press("Step up 1");
    await ui.press("Done");
    expect(sets()[0]?.repsInReserve).toBe(10);
  });

  it("closes the 5+ pad without recording anything", async () => {
    const { sets } = benchWorkout();
    saveTrackRir(store, true);
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8, repsInReserve: 7 });
    const ui = await mount();
    // Asked after logging: closing the pad leaves it empty, and the question stays.
    await ui.press("Log set 2 of Bench Press");
    await ui.press("5 or more: opens the number pad");
    await ui.press("Close without saving");
    expect(sets()[1]?.repsInReserve).toBeNull();
    expect(prompt(ui, 2)).toBe(true);
    await ui.press("Skip, no reps in reserve for set 2");
    // A set with RIR keeps it.
    await ui.press("reps in reserve for set 1");
    await ui.press("5 or more: opens the number pad");
    expect(rirCell(ui, 1)).toBe("7");
    await ui.press("Close without saving");
    expect(sets()[0]?.repsInReserve).toBe(7);
    expect(rirCell(ui, 1)).toBe("7");
    // Typed, then closed: still kept.
    await ui.press("reps in reserve for set 1");
    await ui.press("5 or more: opens the number pad");
    await ui.press("9");
    await ui.press("Close without saving");
    expect(sets()[0]?.repsInReserve).toBe(7);
  });

  it("doesn't ask after a warm-up, or when Track RIR is off or can't be stored", async () => {
    const { sets } = benchWorkout(3);
    updateSet(store, sets()[0]?.id ?? "", { type: "warmup" });
    saveTrackRir(store, true);
    const ui = await mount();
    await ui.press("Log warm-up of Bench Press");
    expect(ui.has("Skip, no reps in reserve for warm-up")).toBe(false);
    expect(ui.has("0 reps in reserve")).toBe(false);
    await act(() => saveTrackRir(store, false));
    await ui.press("Log set 1");
    expect(prompt(ui, 1)).toBe(false);
    // Off, and nothing logged with RIR: no column either.
    expect(ui.has("reps in reserve for set 1")).toBe(false);
  });

  it("asks above the logging strip when no rest timer runs", async () => {
    const { sets } = benchWorkout(3, 0);
    saveTrackRir(store, true);
    const ui = await mount();
    await ui.press("Log set 1 of Bench Press");
    expect(prompt(ui, 1)).toBe(true);
    expect(ui.root.findAllByType(RestSlab)).toHaveLength(0);
    // The strip is still there to log the next set.
    expect(ui.has("Log set 2 of Bench Press")).toBe(true);
    await ui.press("0 reps in reserve");
    expect(sets()[0]?.repsInReserve).toBe(0);
  });

  it("fills in or fixes a set from its RIR cell", async () => {
    const { sets } = benchWorkout();
    saveTrackRir(store, true);
    const ui = await mount();
    expect(ui.control("reps in reserve for set 2").props.accessibilityHint).toBe("Empty");
    await ui.press("reps in reserve for set 2");
    expect(ui.control("reps in reserve for set 2").props.accessibilityState).toEqual({
      expanded: true,
    });
    await ui.press("3 reps in reserve");
    expect(sets()[1]?.repsInReserve).toBe(3);
    expect(ui.has("3 reps in reserve")).toBe(false);
    // An unlogged set keeps its RIR when it is logged, and isn't asked again.
    await ui.press("Log set 2");
    expect(sets()[1]).toMatchObject({ repsInReserve: 3 });
    expect(prompt(ui, 2)).toBe(false);
  });

  it("answers the question from the row instead, without asking twice", async () => {
    const { sets } = benchWorkout();
    saveTrackRir(store, true);
    const ui = await mount();
    await ui.press("Log set 1 of Bench Press");
    await ui.press("reps in reserve for set 1");
    expect(prompt(ui, 1)).toBe(false);
    expect(ui.all("2 reps in reserve")).toHaveLength(1);
    await ui.press("2 reps in reserve");
    expect(sets()[0]?.repsInReserve).toBe(2);
  });

  it("keeps showing RIR already logged, even with Track RIR off, without rewriting it", async () => {
    const { sets } = benchWorkout();
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8, repsInReserve: 10 });
    const ui = await mount();
    const cell = ui.control("reps in reserve for set 1");
    expect(cell.findByType(Text).props.children).toBe("10");
    expect(ui.control("reps in reserve for set 2").findByType(Text).props.children).toBe("–");
    await ui.press("Log set 2 of Bench Press");
    await ui.press("Edit set 1");
    await ui.pressText("Drop");
    expect(sets()[0]).toMatchObject({ type: "drop", repsInReserve: 10 });
  });

  it("shows RIR read-only while the account can't store it", async () => {
    // A contract with a release from before reps in reserve, as an older server would speak.
    store = await openDeviceStore({
      engine: createSqlJsEngine(SQL),
      contract: previewContract,
      path: `/live-set-${n++}.db`,
      appVersion: "test",
    });
    const { sets } = benchWorkout();
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8, repsInReserve: 2 });
    saveTrackRir(store, true);
    // Synced with a server whose release has no reps in reserve.
    store.bindAccount("server", "user");
    store.setNegotiated("1.1", []);
    const ui = await mount();
    const cell = ui.control("reps in reserve for set 1, 2");
    expect(cell.props.accessibilityRole).toBeUndefined();
    expect(cell.props.onPress).toBeUndefined();
    await ui.press("Log set 2 of Bench Press");
    expect(prompt(ui, 2)).toBe(false);
    expect(sets()[0]?.repsInReserve).toBe(2);
  });

  it.each([
    ["can store RIR but not the Track RIR setting", "1.2", false],
    ["stores both", "2.0", true],
  ] as const)(
    "asks only when Track RIR can be switched off too: a server that %s",
    async (_, release, asks) => {
      // Track RIR stays on from before the account was connected; the older server hides its switch.
      const old = store;
      store = await openDeviceStore({
        engine: createSqlJsEngine(SQL),
        contract: previewContract,
        path: `/live-set-${n++}.db`,
        appVersion: "test",
      });
      old.close();
      const { sets } = benchWorkout();
      saveTrackRir(store, true);
      store.bindAccount("server", "user");
      store.setNegotiated(release, []);
      const ui = await mount();
      await ui.press("Log set 1 of Bench Press");
      expect(prompt(ui, 1)).toBe(asks);
      // RIR can still be recorded from the set's cell either way.
      await ui.press("reps in reserve for set 1");
      await ui.press("1 reps in reserve");
      expect(sets()[0]?.repsInReserve).toBe(1);
    },
  );
});

it("finishes a workout with its RIR as logged", async () => {
  const { workout, sets } = benchWorkout(1);
  saveTrackRir(store, true);
  const ui = await mount();
  await ui.press("Log set 1 of Bench Press");
  await ui.press("4 reps in reserve");
  await act(() => screen?.unmount());
  screen = undefined;
  finishWorkout(store, workout, { countForRoutine: false });
  expect(sets()[0]?.repsInReserve).toBe(4);
});

describe("reps in reserve for a set logged from the Live Activity", () => {
  const prompt = (ui: Awaited<ReturnType<typeof mount>>, set: number) =>
    ui.has(`Skip, no reps in reserve for set ${set}`);
  /** The Live Activity as Leve in the background draws it: the intent's own player logs. */
  const activityFrame = () => {
    const live = liveData(store);
    if (!live) throw Error("No workout");
    const player = buildWorkoutPlayer({
      store,
      change: (write, scope) => applyAppChange(store, write, scope).result,
      live,
      history: workoutTreesAt(store),
      rest: readWorkoutRest(store, live.tree.workout.id),
      target: dockTarget(live.tree, currentEntryIndex(live.tree)),
      drafts: {},
      setDrafts: () => {},
      distanceUnits: {},
      focusExercise: () => {},
      resume: () => {},
    });
    return workoutFrame(player, Date.now(), true, "dark");
  };
  const logOnActivity = () => activityFrame()?.act("log", 0);
  const unmount = async () => {
    await act(() => screen?.unmount());
    screen = undefined;
  };

  it("asks once Leve shows the workout, and records the pick", async () => {
    const { sets } = benchWorkout();
    saveTrackRir(store, true);
    expect(logOnActivity()).toBe(true);
    const ui = await mount();
    expect(prompt(ui, 1)).toBe(true);
    await ui.press("2 reps in reserve");
    expect(sets()[0]?.repsInReserve).toBe(2);
    expect(prompt(ui, 1)).toBe(false);
    // Asked once: showing the workout again doesn't ask again.
    await unmount();
    expect(prompt(await mount(), 1)).toBe(false);
  });

  it("asks on the workout screen left open behind the Lock Screen", async () => {
    benchWorkout();
    saveTrackRir(store, true);
    const ui = await mount();
    await ui.press("Log set 1 of Bench Press");
    await ui.press("Skip, no reps in reserve for set 1");
    await act(() => logOnActivity());
    expect(prompt(ui, 2)).toBe(true);
  });

  it("doesn't ask once the set's rest has ended, and forgets the set", async () => {
    const { workout } = benchWorkout();
    saveTrackRir(store, true);
    expect(logOnActivity()).toBe(true);
    restTimer.skip(store, workout);
    const ui = await mount();
    expect(prompt(ui, 1)).toBe(false);
    expect(takeActivityLoggedSet()).toBeNull();
  });

  it("asks once the set editor left open behind the Lock Screen is closed", async () => {
    benchWorkout();
    saveTrackRir(store, true);
    const ui = await mount();
    await ui.press("kg for set 1");
    await act(() => logOnActivity());
    // The editor left open keeps the dock; the question waits for it, as long as the rest runs.
    expect(prompt(ui, 1)).toBe(false);
    await ui.press("Done typing");
    expect(prompt(ui, 1)).toBe(true);
  });

  it("doesn't ask about a set logged in the app and skipped, or with Track RIR off", async () => {
    benchWorkout();
    saveTrackRir(store, true);
    const ui = await mount();
    await ui.press("Log set 1 of Bench Press");
    await ui.press("Skip, no reps in reserve for set 1");
    await unmount();
    expect(prompt(await mount(), 1)).toBe(false);
    await unmount();
    saveTrackRir(store, false);
    expect(logOnActivity()).toBe(true);
    expect(prompt(await mount(), 2)).toBe(false);
  });

  it("notes nothing when the activity's Log is refused", async () => {
    const { sets } = benchWorkout();
    saveTrackRir(store, true);
    const frame = activityFrame();
    // The set changed after the activity was drawn: its Log records nothing.
    updateSet(store, sets()[0]?.id ?? "", { reps: 10 });
    expect(frame?.act("log", 0)).toBe(false);
    expect(sets()[0]?.completedAt).toBeNull();
    expect(takeActivityLoggedSet()).toBeNull();
  });
});

describe("the logging strip", () => {
  /**
   * The width each value is drawn at between its steppers on a phone this wide: the strip is the
   * phone less the dock's 14 pt gutters, and holds a 56 pt check, its 1 pt border and a 1 pt
   * hairline per field.
   */
  const DRAWN: Record<number, { weight: number; reps: number }> = {
    // 362 pt strip: reps 133 (132 + hairline), weight 171; steppers drawn 34 pt.
    390: { weight: 102, reps: 64 },
    // 347 pt strip: reps 133, weight 156.
    375: { weight: 87, reps: 64 },
    // 292 pt strip: 117 each; steppers drawn 30 pt.
    320: { weight: 56, reps: 56 },
  };
  /** Whether a value fits its column at the size it is drawn at (0.6 em a numeral). */
  const fits = (text: string, width: number, largest: number) =>
    valueSize(text, width, largest) * 0.6 * text.length <= width;

  it.each([390, 375, 320])("draws readable values on a %i pt phone", (phone) => {
    const { weight, reps } = DRAWN[phone] ?? { weight: 0, reps: 0 };
    for (const text of ["8–12", "10", "8"]) expect(fits(text, reps, 31)).toBe(true);
    for (const text of ["60", "102.5"])
      expect(fits(text, weight, text.length > 4 ? 25 : 31)).toBe(true);
    // A short value keeps its full size wherever there is room for it.
    if (phone >= 375) expect(valueSize("10", reps, 31)).toBe(31);
  });

  it("shares a strip without weight evenly, and gives a lone field all of it", () => {
    expect(stripLayout(362, ["distance", "duration"]).boxes).toEqual([152, 152]);
    expect(stripLayout(362, ["reps"]).boxes).toEqual([304]);
    expect(stripLayout(362, ["weight", "duration"]).boxes).toEqual([171, 133]);
    expect(stripLayout(0).boxes).toEqual([]);
  });

  const field = (metric: "weight" | "reps", text: string): StripField => ({
    metric,
    name: metric,
    text,
    firm: true,
    unit: metric === "weight" ? "kg" : "reps",
    ...(metric === "weight" ? { step: "2.5" } : {}),
    steps: 0,
    editing: false,
    onStep: () => true,
    onEdit: () => {},
  });
  type Style = Record<string, number | string | undefined>;
  const flat = (style: unknown): Style =>
    Object.assign({}, ...[style].flat(Number.POSITIVE_INFINITY).filter(Boolean));
  /** The views a component draws, skipping the components between. */
  const drawn = (node: ReactTestInstance): ReactTestInstance[] =>
    node.children.flatMap((child) =>
      typeof child === "string" ? [] : typeof child.type === "string" ? [child] : drawn(child),
    );
  /**
   * Lays the strip's columns out with Yoga, the engine that places views on a phone, at `width`:
   * how wide each is drawn, whatever the strip measured itself as.
   */
  const layOut = (strip: ReactTestInstance, width: number) => {
    const config = Yoga.Config.create();
    config.setPointScaleFactor(0);
    const node = (style: Style) => {
      const n = Yoga.Node.create(config);
      if (typeof style.flex === "number") n.setFlex(style.flex);
      if (typeof style.flexGrow === "number") n.setFlexGrow(style.flexGrow);
      if (typeof style.flexShrink === "number") n.setFlexShrink(style.flexShrink);
      if (typeof style.flexBasis === "number") n.setFlexBasis(style.flexBasis);
      if (typeof style.width === "number") n.setWidth(style.width);
      if (typeof style.minWidth === "number") n.setMinWidth(style.minWidth);
      if (typeof style.maxWidth === "number") n.setMaxWidth(style.maxWidth);
      if (typeof style.borderWidth === "number") n.setBorder(Edge.All, style.borderWidth);
      if (typeof style.borderLeftWidth === "number") n.setBorder(Edge.Left, style.borderLeftWidth);
      return n;
    };
    const root = node({ ...flat(strip.props.style), width });
    root.setFlexDirection(FlexDirection.Row);
    const columns = drawn(strip).map((column) => {
      const n = node(flat(column.props.style));
      root.insertChild(n, root.getChildCount());
      return [column, n] as const;
    });
    root.calculateLayout(width, 72);
    const widths = new Map(columns.map(([column, n]) => [column, n.getComputedWidth()]));
    root.freeRecursive();
    return widths;
  };
  /**
   * The strip laid out on a phone this wide, each part measured from what it is drawn as. It
   * reports `measured` as its own width (the phone's strip unless said otherwise).
   */
  const stripOn = async (phone: number, measured = phone - 28) => {
    let strip: ReactTestRenderer | undefined;
    await act(() => {
      strip = create(
        createElement(SetStrip, {
          fields: [field("weight", "60"), field("reps", "8–12")],
          logLabel: "Log set 2",
          canLog: true,
          onLog: () => {},
        }),
      );
    });
    if (!strip) throw Error("No strip");
    const root = strip.root;
    const tap = (label: string) =>
      root.find((node) => typeof node.type === "string" && node.props.accessibilityLabel === label);
    // The strip itself is the outermost view that measures itself.
    const outer = root.find((node) => typeof node.type === "string" && node.props.onLayout);
    await act(() => outer.props.onLayout({ nativeEvent: { layout: { width: measured } } }));
    const columns = layOut(outer, phone - 28);
    const slop = (label: string, side: "left" | "right") =>
      (tap(label).props.hitSlop?.[side] as number | undefined) ?? 0;
    const widthOf = (node: ReactTestInstance) =>
      columns.get(node) ?? (flat(node.props.style).width as number | undefined) ?? 0;
    /** How wide each part of a field is to touch: −, value and +. */
    const touch = (name: "weight" | "reps") => {
      const step = name === "weight" ? ", 2.5 kg" : "";
      const less = `Less ${name}${step}`;
      const more = `More ${name}${step}`;
      const segment = tap(`Type ${name}`).parent;
      if (!segment) throw Error("No field");
      // The field's hairline is on its left; the value is drawn between the steppers.
      const drawn = widthOf(segment) - 1 - widthOf(tap(less)) - widthOf(tap(more));
      return {
        box: widthOf(segment),
        less: widthOf(tap(less)) + slop(less, "right") + slop(less, "left"),
        value: drawn - slop(less, "right") - slop(more, "left"),
        more: widthOf(tap(more)) + slop(more, "left") + slop(more, "right"),
      };
    };
    const hasSetLabel = () =>
      root.findAll(
        (node) =>
          (node.type === Text && node.props.children === "Set") ||
          String(node.props.accessibilityLabel ?? "").startsWith("Set "),
      ).length > 0;
    return {
      weight: touch("weight"),
      reps: touch("reps"),
      check: widthOf(tap("Log set 2")),
      hasSetLabel,
      unmount: () => act(() => strip?.unmount()),
    };
  };

  // Each field is a row of −, value and + across the strip's full 72 pt height, so a target's
  // width is what decides it. With the set's marker in the line above, reps gets three 44 pt
  // targets wherever the strip has room for them and the weight takes the rest; on the narrowest
  // phone both fields share the strip evenly, and each shares its width evenly between − value +.
  it.each([
    // phone, weight −/value/+, reps −/value/+ (pt to touch)
    [390, [44, 82, 44], [44, 44, 44]],
    [375, [44, 67, 44], [44, 44, 44]],
    [320, [38.7, 38.7, 38.7], [38.7, 38.7, 38.7]],
  ])("keeps every value tappable beside its steppers on a %i pt phone", async (phone, w, r) => {
    const strip = await stripOn(phone);
    for (const [got, want] of [
      [strip.weight, w],
      [strip.reps, r],
    ] as const) {
      expect(got.less).toBeCloseTo(want[0] ?? 0, 1);
      expect(got.value).toBeCloseTo(want[1] ?? 0, 1);
      expect(got.more).toBeCloseTo(want[2] ?? 0, 1);
    }
    // The fields, the check and the borders fill the strip exactly.
    expect(strip.check).toBe(56);
    expect(strip.weight.box + strip.reps.box + 56 + 2).toBeCloseTo(phone - 28, 5);
    // The value keeps a target of its own, never smaller than a stepper's.
    for (const part of [strip.weight, strip.reps])
      expect(part.value).toBeGreaterThanOrEqual(Math.min(44, part.less) - 0.01);
    if (phone >= 375)
      expect(Math.min(strip.weight.value, strip.reps.value)).toBeGreaterThanOrEqual(44);
    await strip.unmount();
  });

  // A phone can report the strip's width before the strip has its place, and nothing after. Sized
  // from that, both fields were drawn 0 pt wide: the check sat at the strip's start, the rest
  // stood empty, and the fields' − and + spilled over the effort column. Whatever width it
  // reports, the fields are laid out as on a correctly measured strip.
  it.each([
    // phone, the width the strip reported, weight and reps drawn
    [390, 2, 171, 133],
    [390, 104, 171, 133],
    [390, 160, 171, 133],
    [390, 300, 171, 133],
    [375, 420, 156, 133],
    [320, 362, 117, 117],
  ])(
    "fills a %i pt phone's strip whatever it was measured as (%i pt)",
    async (phone, measured, weight, reps) => {
      const strip = await stripOn(phone, measured);
      expect(strip.weight.box).toBeCloseTo(weight, 3);
      expect(strip.reps.box).toBeCloseTo(reps, 3);
      expect(strip.weight.box + strip.reps.box + 56 + 2).toBeCloseTo(phone - 28, 3);
      await strip.unmount();
    },
  );

  // The field being typed is outlined on every side. Its left edge used to keep the plain
  // hairline, and the first field's outline was cut off at the strip's rounded corner.
  it.each(["weight", "reps"] as const)("outlines the %s field on all four sides", async (name) => {
    let strip: ReactTestRenderer | undefined;
    await act(() => {
      strip = create(
        createElement(SetStrip, {
          fields: [
            { ...field("weight", "60"), editing: name === "weight" },
            { ...field("reps", "8"), editing: name === "reps" },
          ],
          logLabel: "Log set 2",
          canLog: true,
          onLog: () => {},
        }),
      );
    });
    const root = strip?.root;
    if (!root) throw Error("No strip");
    const segment = root.find(
      (node) => typeof node.type === "string" && node.props.accessibilityLabel === `Type ${name}`,
    ).parent;
    const style = flat(segment?.props.style);
    expect(style.borderLeftWidth).toBe(style.borderWidth);
    expect(style.borderLeftColor).toBe(style.borderColor);
    expect(style.borderLeftColor).not.toBeUndefined();
    // The first field's outline shares the strip's corner, 1 pt inside the strip's own border.
    const corner = name === "weight" ? radius.card - 1 : undefined;
    expect(style.borderTopLeftRadius).toBe(corner);
    expect(style.borderBottomLeftRadius).toBe(corner);
    await act(() => strip?.unmount());
  });

  it.each([390, 375, 320])("has no set column on a %i pt phone", async (phone) => {
    const strip = await stripOn(phone);
    expect(strip.hasSetLabel()).toBe(false);
    await strip.unmount();
  });

  it("shows the set's marker in the line above, and opens the set's editor from it", async () => {
    const { sets } = benchWorkout(3);
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    const ui = await mount();
    const marker = ui.control("Set 2");
    expect(marker.props.accessibilityRole).toBe("button");
    // 44 pt to touch, both ways, around the 20 pt chip.
    const style = Object.assign({}, ...[marker.props.style].flat(2));
    const slop = marker.props.hitSlop;
    expect(style.minWidth + slop.left + slop.right).toBeGreaterThanOrEqual(44);
    expect(style.height + slop.top + slop.bottom).toBeGreaterThanOrEqual(44);
    await ui.press("Set 2");
    expect(ui.has("Done with this set")).toBe(true);
    expect(ui.has("Set 2")).toBe(false);
    await ui.pressText("Remove set");
    expect(sets()).toHaveLength(3);
    expect(ui.has("Undo: Set 2 removed")).toBe(true);
  });
});

it("keeps the field being typed above the dock without animating when motion is reduced", async () => {
  benchWorkout(3);
  vi.stubGlobal("requestAnimationFrame", (run: (time: number) => void) => {
    run(0);
    return 1;
  });
  const scrollTo = vi.fn();
  // The viewport ends at 600. The active row extends 52 pt behind the dock.
  const ui = await mount((element) => ({
    scrollTo,
    focus: () => {},
    measureInWindow: (report: (x: number, y: number, w: number, h: number) => void) =>
      element.type === "Scroll" ? report(0, 100, 390, 500) : report(0, 600, 390, 52),
  }));
  await ui.press("reps for set 3");
  expect(scrollTo).toHaveBeenCalledWith({ y: 60, animated: false });
  expect(scrollTo).not.toHaveBeenCalledWith(expect.objectContaining({ animated: true }));
});

describe("records while training", () => {
  /** A finished Bench Press session of one set, to beat. */
  function earlierBench(kg: number, reps: number) {
    const workout = beginWorkout(store);
    const entry = addExercise(store, workout, EXERCISES.bench, 120);
    const set = addSet(store, entry);
    logSet(store, set, { weightKg: kg, reps });
    finishWorkout(store, workout, { countForRoutine: false });
  }

  it("marks a logged set that beats the best so far and pops up once, not for a tie", async () => {
    earlierBench(57.5, 8);
    const { sets } = benchWorkout();
    const ui = await mount();
    const pops = () => ui.root.findAllByType(RecordPop);
    expect(pops()).toHaveLength(0);
    expect(ui.has("Set 1: personal record")).toBe(false);

    // 60 × 8 beats 57.5 × 8: the heaviest weight and the estimated 1RM, both on set 1.
    await ui.press("Log set 1");
    expect(ui.has("Set 1: personal record")).toBe(true);
    expect(pops()).toHaveLength(1);
    const said =
      "2 records, Bench Press: heaviest weight 60 kg, was 57.5 kg; best estimated 1rm 76 kg, was 72.8 kg";
    expect(pops()[0]?.findByProps({ "aria-live": "polite" }).props.accessibilityLabel).toBe(said);
    expect(announced).toEqual([said]);

    // Set 2 ties set 1: no record of its own, and set 1 keeps them.
    await ui.press("Log set 2");
    expect(ui.has("Set 2: personal record")).toBe(false);
    expect(ui.has("Set 1: personal record")).toBe(true);
    // The pop-up still shows set 1's records.
    expect(pops().map((pop) => pop.props.reached.setId)).toEqual([sets()[0]?.id]);

    // Undoing set 1 hands its records to set 2, without a pop-up for a record it already had.
    await ui.undo("Undo logged set 1");
    expect(ui.has("Set 1: personal record")).toBe(false);
    expect(ui.has("Set 2: personal record")).toBe(true);
    expect(announced).toHaveLength(1);
  });

  it("doesn't pop up again when a removed record set comes back with Undo", async () => {
    earlierBench(57.5, 8);
    benchWorkout();
    const ui = await mount();
    await ui.press("Log set 1");
    expect(announced).toHaveLength(1);
    await ui.press("Edit set 1");
    await ui.pressText("Remove set");
    // While it is removed, set 2 is set 1: unlogged, it holds nothing.
    expect(ui.has("Set 1: personal record")).toBe(false);
    // Removing it ends the pop-up, and Undo doesn't bring it back.
    expect(ui.root.findAllByType(RecordPop)).toHaveLength(0);
    await ui.press("Undo: Set 1 removed");
    expect(ui.has("Set 1: personal record")).toBe(true);
    expect(ui.root.findAllByType(RecordPop)).toHaveLength(0);
    expect(announced).toHaveLength(1);
  });

  it("keeps the pop-up to what its set holds after a quick correction", async () => {
    earlierBench(57.5, 8);
    const { sets } = benchWorkout();
    const ui = await mount();
    const pops = () => ui.root.findAllByType(RecordPop);
    const heaviest = () =>
      pops()[0]?.props.reached.records.find((r: WorkoutRecord) => r.metric === "heaviest");
    await ui.press("Log set 1");
    expect(heaviest()).toMatchObject({ value: 60, before: 57.5 });
    // Corrected up to 62.5 while the pop-up shows: it says 62.5, without popping up again.
    await ui.press("kg for set 1");
    await ui.press("Step up 2.5");
    await ui.press("Done typing");
    expect(sets()[0]?.weightKg).toBe(62.5);
    expect(heaviest()).toMatchObject({ value: 62.5, before: 57.5 });
    expect(announced).toHaveLength(1);
    // Corrected down to 55, the set holds no record and the pop-up goes.
    await ui.press("kg for set 1");
    for (let step = 0; step < 3; step++) await ui.press("Step down 2.5");
    await ui.press("Done typing");
    expect(sets()[0]?.weightKg).toBe(55);
    expect(ui.has("Set 1: personal record")).toBe(false);
    expect(pops()).toHaveLength(0);
    // Corrected back up, the set holds the record again, but the pop-up doesn't come back.
    await ui.press("kg for set 1");
    for (let step = 0; step < 3; step++) await ui.press("Step up 2.5");
    await ui.press("Done typing");
    expect(ui.has("Set 1: personal record")).toBe(true);
    expect(pops()).toHaveLength(0);
    expect(announced).toHaveLength(1);
  });

  it("floats the pop-ups above the dock, outside it, while the rest timer clips it", async () => {
    earlierBench(57.5, 8);
    benchWorkout();
    const ui = await mount();
    // The dock: what holds the rest timer. While it rests it clips what overflows it.
    const dock = () => {
      const parent = ui.root.findByType(RestSlab).parent;
      if (!parent) throw new Error("the rest timer has no dock");
      return parent;
    };
    await ui.press("Log set 1");
    expect(Object.assign({}, ...[dock().props.style].flat(2)).overflow).toBe("hidden");
    // The record pop-up shows, but not inside the dock, where it was cut off and drawn under the
    // dock's own lines.
    expect(ui.root.findAllByType(RecordPop)).toHaveLength(1);
    expect(dock().findAllByType(RecordPop)).toHaveLength(0);
    // It floats over the list, beside it rather than in it, so it doesn't scroll away.
    const list = ui.root.findByType(KeyboardRoom);
    expect(list.findAllByType("Scroll" as never)).toHaveLength(1);
    expect(list.findAllByType(RecordPop)).toHaveLength(0);
    expect(list.parent?.findAllByType(RecordPop)).toHaveLength(1);
    // Nor is the Undo toast, which floats in the same place.
    await ui.press("Edit set 2");
    await ui.pressText("Remove set");
    expect(ui.root.findAllByType(UndoToast)).toHaveLength(1);
    expect(dock().findAllByType(UndoToast)).toHaveLength(0);
  });

  it("marks a record set logged before the workout opened without popping up for it", async () => {
    earlierBench(57.5, 8);
    const { sets } = benchWorkout();
    // Logged seconds ago from the Lock Screen, say, with the workout closed.
    logSet(store, sets()[0]?.id ?? "", { weightKg: 60, reps: 8 });
    const ui = await mount();
    expect(ui.has("Set 1: personal record")).toBe(true);
    expect(ui.root.findAllByType(RecordPop)).toHaveLength(0);
    expect(announced).toHaveLength(0);
  });

  it("marks nothing for an exercise's first session", async () => {
    benchWorkout();
    const ui = await mount();
    await ui.press("Log set 1");
    expect(ui.has("Set 1: personal record")).toBe(false);
    expect(ui.root.findAllByType(RecordPop)).toHaveLength(0);
  });
});

describe("bringing a superset's next exercise into view after a log", () => {
  /** A bench and squat superset with `bench` and `squat` sets, each ready to log. */
  function superset(bench: number, squat: number) {
    const workout = beginWorkout(store);
    for (const [exercise, count] of [
      [EXERCISES.bench, bench],
      [EXERCISES.squat, squat],
    ] as const) {
      const id = addExercise(store, workout, exercise, 0);
      while (store.list("workout_set", { parentId: id }).length < count) addSet(store, id);
      for (const row of store.list("workout_set", { parentId: id }))
        updateSet(store, row.id, { weightKg: 60, reps: 8 });
      const row = store.get("workout_exercise", id);
      if (!row?.content) throw Error("Missing entry");
      store.put("workout_exercise", id, { ...row.content, supersetId: 0 });
    }
  }

  /** Frames asked for, run only when the test says a frame has passed. */
  let frames: ((time: number) => void)[] = [];
  const nextFrame = () =>
    act(() => {
      for (const run of frames.splice(0)) run(0);
    });

  /** The screen on a phone, with the list 500 tall and scrolled to `scrollY`. */
  async function open(scrollY: number) {
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (run: (time: number) => void) => frames.push(run));
    const scrollTo = vi.fn();
    const ui = await mount((element) => ({ ...nativeView(element), scrollTo }));
    const list = ui.root.find((node) => (node.type as unknown) === "Scroll");
    const cards = ui.root.findAll(
      (node) =>
        (node.type as unknown) === "View" && !!node.props.onLayout && "layout" in node.props,
    );
    expect(cards).toHaveLength(2);
    const at = (index: number, y: number, height: number) =>
      act(() =>
        cards[index]?.props.onLayout({ nativeEvent: { layout: { x: 0, y, width: 390, height } } }),
      );
    const scrollTo$ = (y: number) =>
      act(() => list.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y } } }));
    await act(() =>
      list.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 500 } } }),
    );
    await scrollTo$(scrollY);
    await nextFrame();
    scrollTo.mockClear();
    return { ui, at, scrolled: scrollTo$, scrollTo };
  }

  it("tells a screen reader the round, and each exercise's place in the superset", async () => {
    superset(2, 1);
    const ui = await mount();
    expect(ui.has("Superset 1, round 1 of 2")).toBe(true);
    expect(ui.has("0 of 2 sets, A in Superset 1")).toBe(true);
    expect(ui.has("0 of 1 set, B in Superset 1")).toBe(true);
    await ui.press("Log set 1 of Bench Press");
    expect(ui.has("Superset 1, round 1 of 2")).toBe(true);
    await ui.press("Log set 1 of Squat");
    // Squat is finished, so bench goes on to the last round alone.
    expect(ui.has("Superset 1, round 2 of 2")).toBe(true);
  });

  it("scrolls to the next exercise when it is off screen, below or above", async () => {
    superset(2, 2);
    const { ui, at, scrolled, scrollTo } = await open(0);
    await at(0, 60, 700);
    await at(1, 772, 300);
    await ui.press("Log set 1 of Bench Press");
    expect(scrollTo).not.toHaveBeenCalled();
    await nextFrame();
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ y: 772, animated: false });

    await scrolled(772);
    scrollTo.mockClear();
    await ui.press("Log set 1 of Squat");
    await nextFrame();
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ y: 60, animated: false });
  });

  it("leaves the list where it is while enough of the next exercise shows", async () => {
    superset(2, 2);
    const { ui, at, scrollTo } = await open(0);
    await at(0, 60, 228);
    // The top 200 of its 300 show at the foot of the list.
    await at(1, 300, 300);
    await ui.press("Log set 1 of Bench Press");
    await nextFrame();
    expect(ui.has("Log set 1 of Squat")).toBe(true);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("waits for a card folding to keep the lifter's place, and judges from where that ends", async () => {
    superset(1, 2);
    const { ui, at, scrollTo } = await open(400);
    // Bench runs from above the view into it, and squat starts below it.
    await at(0, 60, 900);
    await at(1, 972, 300);
    await ui.press("Log set 1 of Bench Press");
    expect(ui.has("Bench Press, done")).toBe(true);
    await nextFrame();
    expect(scrollTo).not.toHaveBeenCalled();
    // Bench folds to its line, so the list goes back to it, and squat moves up under it.
    await at(0, 60, 56);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ y: 60, animated: false });
    await at(1, 128, 300);
    await nextFrame();
    expect(ui.has("Log set 1 of Squat")).toBe(true);
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it("doesn't scroll when the log keeps to the same exercise", async () => {
    superset(2, 1);
    const [done] = store
      .list("workout_exercise")
      .filter((row) => row.content?.exerciseName === "Squat")
      .flatMap((row) => store.list("workout_set", { parentId: row.id }));
    logSet(store, done?.id ?? "", { weightKg: 60, reps: 8 });
    // Bench is above the view, but squat is finished, so bench stays selected.
    const { ui, at, scrollTo } = await open(300);
    await at(0, 60, 200);
    await at(1, 272, 56);
    await ui.press("Log set 1 of Bench Press");
    await nextFrame();
    expect(ui.has("Log set 2 of Bench Press")).toBe(true);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe("replacing an exercise", () => {
  it("forgets a suggestion taken with Next, which was for the exercise replaced", async () => {
    // Last time's values for both lifts, so each one suggests a weight.
    for (const [exercise, weightKg] of [
      [EXERCISES.bench, 80],
      [EXERCISES.ohp, 40],
    ] as const) {
      const past = beginWorkout(store);
      const entry = addExercise(store, past, exercise, 0);
      const [set] = store.list("workout_set", { parentId: entry });
      logSet(store, set?.id ?? "", { weightKg, reps: 8 });
      finishWorkout(store, past, { title: "Earlier", countForRoutine: false });
    }
    withHistory = true;
    const workout = beginWorkout(store);
    addExercise(store, workout, EXERCISES.bench, 0);
    const ui = await mount();
    const hint = () => ui.control("kg for set 1").props.accessibilityHint;
    expect(cell(ui, "kg for set 1")).toBe("80");
    expect(hint()).toBe("Suggested");
    // Next on the suggestion takes it: it shows as entered.
    await ui.press("kg for set 1");
    await ui.press("Next: reps");
    await ui.press("Done typing");
    expect(hint()).toBeUndefined();
    await ui.press("Manage Bench Press");
    await ui.press("Replace");
    // On iOS the menu closes before its choice runs.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 350)));
    const picker = ui.root.find((node) => (node.type as unknown) === "Picker");
    expect(picker.props.title).toBe("Replace exercise");
    await act(() => picker.props.onPick(EXERCISES.ohp));
    // The overhead press's own suggestion, still only a suggestion.
    expect(cell(ui, "kg for set 1")).toBe("40");
    expect(hint()).toBe("Suggested");
  });
});

it("shows toasts on the screen on top only, so a cover never hides them", async () => {
  // The live workout, under its summary.
  const layer = (name: string, onTop: boolean) =>
    createElement(
      OnTop.Provider,
      { value: onTop },
      // Run as the router runs it: outside the screen it lays out.
      ScreenLayout({ route: { name }, children: createElement(View, { testID: name }) }),
    );
  await act(() => {
    screen = create(
      createElement(Fragment, null, layer("workout/active", false), layer("workout/finish", true)),
    );
  });
  const shown = screen?.root
    .findAllByType(KeptNotes)
    .map((node) => node.parent?.findAllByType(ToastHost).length);
  expect(shown).toEqual([0, 1]);
});
