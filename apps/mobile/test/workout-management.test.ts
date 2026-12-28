// @vitest-environment happy-dom
/// <reference lib="dom" />
import { join } from "node:path";
import { LIMITS } from "@leve/core";
import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import {
  act,
  Fragment,
  createElement as h,
  type ReactNode,
  type Ref,
  useLayoutEffect,
} from "react";
import { createRoot } from "react-dom/client";
import { Platform } from "react-native";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { previewContract } from "../../../packages/contract/test/support/preview-contract.ts";
import { World } from "../../../packages/sync/test/support/harness.ts";
import HistoryScreen from "../app/(tabs)/history.tsx";
import ExerciseScreen from "../app/exercise/[id].tsx";
import WorkoutDetailScreen from "../app/workout/[id].tsx";
import ActiveWorkoutScreen from "../app/workout/active.tsx";
import FinishScreen from "../app/workout/finish.tsx";
import { workoutFrame } from "../src/activity/frame.ts";
import { type WorkoutContent, workoutSession } from "../src/activity/session.ts";
import { createCustomExercise, pickerLibrary } from "../src/data/custom-exercises.ts";
import {
  readDevicePreference,
  writeDevicePreference,
} from "../src/data/device-preference-store.ts";
import {
  addExerciseNote,
  deleteExerciseNote,
  workoutExerciseNotes,
} from "../src/data/exercise-notes.ts";
import { type BuiltInExercise, builtInExercise, EXERCISES } from "../src/data/exercises.ts";
import { newId } from "../src/data/ids.ts";
import {
  clearLiveActivityReps,
  readLiveActivityReps,
  readLiveActivityRest,
} from "../src/data/live-activity-rest";
import {
  applyAppChange,
  historyData,
  liveData,
  progressData,
  readAllWorkoutTrees,
  readSettings,
  readWorkoutTree,
  sharedProgress,
  workoutDetail,
} from "../src/data/read.ts";
import { readWorkoutRest, restTimer } from "../src/data/rest-timer.ts";
import { createRoutine, type StoredPlan, writePlan } from "../src/data/routine-actions.ts";
import { saveSettings } from "../src/data/settings-actions.ts";
import { saveShowTargets } from "../src/data/show-targets.ts";
import {
  addExercise,
  addHistoricalExercises,
  addHistoricalSets,
  addSet,
  beginWorkout,
  discardWorkout,
  finishWorkout,
  type HistoricalExercise,
  logSet,
  moveWorkoutExercise,
  removeWorkoutExercise,
  removeWorkoutSet,
  replaceWorkoutExercise,
  supersetWithPrevious,
  updateSet,
} from "../src/data/workout-actions.ts";
import { writeWorkoutNote } from "../src/data/workout-notes.ts";
import { currentEntryIndex, emptyWorkoutSet } from "../src/model/live.ts";
import { heldRecords } from "../src/model/progress.ts";
import type { WorkoutSet } from "../src/model/types.ts";
import { ABOVE_MODAL } from "../src/ui/above-modal.ts";
import { ExerciseCardNotes } from "../src/ui/exercise-card-notes.tsx";
import { KeptNotes } from "../src/ui/kept-notes.tsx";
import { MiniPlayer } from "../src/ui/live/mini-player.tsx";
import { dockTarget } from "../src/ui/live/targets.ts";
import { buildWorkoutPlayer, useWorkoutPlayer } from "../src/ui/live/use-workout-player.ts";
import { SetEditor } from "../src/ui/set-editor.tsx";
import { readSetStopwatch, useSetStopwatch } from "../src/ui/use-set-stopwatch.ts";
import { workoutInputs } from "../src/ui/use-workout-inputs.ts";
import { useWorkoutSelection } from "../src/ui/use-workout-selection.ts";
import { WorkoutDetailsEditor } from "../src/ui/workout-details-editor.tsx";
import { feedbackScheduler } from "./support/feedback.ts";

const feedback = feedbackScheduler();
vi.mock("../src/data/live-activity-rest", () => ({
  readLiveActivityRest: vi.fn(() => null),
  readLiveActivityReps: vi.fn(() => null),
  clearLiveActivityReps: vi.fn(),
}));
vi.mock("../src/ui/after-feedback.ts", () => ({
  afterFeedback: (run: () => void) => feedback.afterFeedback(run),
}));
let store: DeviceStore;
let version = 0;
let historyVersion = 0;
let preventRemoval = false;
let detailId: string;
let detailReturn: {
  back?: string;
  fromExercise?: string;
  from?: string;
  workoutId?: string;
  aboveModal?: string;
} = {};
let activeEntryId: string | undefined;
/** When on, a press on anything that drags (a sheet's header) acts as a long drag down. */
const dragging = vi.hoisted(() => ({ onPress: false }));
/** What the app hears when it goes to the background or comes back. */
const appState = vi.hoisted(() => ({ listeners: new Set<(state: string) => void>() }));
const { pushRoute, replaceRoute, backRoute, canGoBack, navigateRoute, blurListeners } = vi.hoisted(
  () => ({
    backRoute: vi.fn(),
    canGoBack: vi.fn(),
    pushRoute: vi.fn(),
    replaceRoute: vi.fn(),
    navigateRoute: vi.fn(),
    /** What runs when the screen stops being the one shown. */
    blurListeners: new Set<() => void>(),
  }),
);
const navigation = {
  isFocused: () => true,
  addListener: (event: string, listener: () => void) => {
    if (event !== "blur") return () => {};
    blurListeners.add(listener);
    return () => blurListeners.delete(listener);
  },
};
function change<T>(write: (value: DeviceStore) => T, scope?: "active-workout"): T {
  const updated = applyAppChange(store, write, scope);
  version++;
  historyVersion = updated.historyVersion;
  return updated.result;
}
vi.mock("../src/data/app-data.tsx", () => ({
  useAppData: () => ({
    store,
    version,
    historyVersion,
    change,
  }),
}));
vi.mock("expo-router", () => ({
  useSegments: () => ["(tabs)", "index"],
  useNavigation: () => navigation,
  // The tab screens offer their week bar action while focused.
  useIsFocused: () => true,
  usePreventRemove: (enabled: boolean) => {
    preventRemoval = enabled;
    return () => {
      preventRemoval = false;
    };
  },
  Link: ({ children, href }: { children: ReactNode; href: unknown }) =>
    h("div", { "data-destination": JSON.stringify(href) }, children),
  useLocalSearchParams: () => ({ id: detailId, activeEntryId, ...detailReturn }),
  usePathname: () => "/workout/active",
  router: {
    push: pushRoute,
    replace: replaceRoute,
    navigate: navigateRoute,
    canGoBack,
    canDismiss: () => false,
    back: backRoute,
  },
}));
vi.mock("../src/data/queries.ts", async (load) => ({
  ...(await load<typeof import("../src/data/queries.ts")>()),
  useWorkoutDetail: (id: string) => workoutDetail(store, id),
  useHistory: () => historyData(store),
  useProgress: () => progressData(store),
  // Read at once here; the hook's idle read has its own test.
  useWorkoutRecords: (id: string, ended = true) =>
    ended ? heldRecords(progressData(store).index, id) : { records: [], firsts: new Set() },
}));
vi.mock("../src/ui/line-chart.tsx", () => ({ LineChart: () => null }));
const toasts: string[] = [];
vi.mock("../src/ui/notice.tsx", async (load) => {
  const notice = await load<typeof import("../src/ui/notice.tsx")>();
  return {
    ...notice,
    showToast: (text: string) => {
      toasts.push(text);
      notice.showToast(text);
    },
  };
});
vi.mock("../src/ui/use-now.ts", () => ({ useToday: () => Date.now() }));
vi.mock("../src/ui/chart-controls.tsx", () => ({
  ChartTabs: "ChartTabs",
  Segmented: ({
    options,
    onChange,
  }: {
    options: { label: string; value: string }[];
    onChange: (value: string) => void;
  }) =>
    options.map(({ label, value }) =>
      h("button", { type: "button", key: value, onClick: () => onChange(value) }, label),
    ),
  RangePills: () => null,
}));
let settled = true;
vi.mock("../src/ui/use-settled.ts", () => ({ useSettled: () => settled }));
// Records what each jump or move brings into sight, still scrolling as it would in a browser.
const { reveal } = vi.hoisted(() => ({ reveal: vi.fn() }));
vi.mock("../src/ui/reveal.ts", async (load) => {
  const actual = await load<typeof import("../src/ui/reveal.ts")>();
  reveal.mockImplementation(actual.revealInList);
  return { ...actual, revealInList: reveal };
});
vi.mock("../src/ui/enter.tsx", () => ({
  Enter: ({ children }: { children: ReactNode }) => children,
  StillOnOpen: ({ children }: { children: ReactNode }) => children,
  useExit: () => undefined,
  useArrivedLater: () => false,
}));
vi.mock("react-native-reanimated", () => ({
  useReducedMotion: () => true,
  default: {
    // One with a ref is an exercise's place in the workout's list.
    View: ({ children, ref }: { children: ReactNode; ref?: Ref<HTMLDivElement> }) =>
      ref ? h("div", { ref, "data-place": true }, children) : children,
    Text: ({ children }: { children: ReactNode }) => children,
  },
  useSharedValue: (value: number) => ({ value }),
  useAnimatedStyle: () => ({}),
  Easing: { linear: (value: number) => value },
  ReduceMotion: { Never: "never" },
  withTiming: (value: number) => value,
  withSpring: (value: number) => value,
}));
vi.mock("../src/ui/motion.ts", () => ({
  easeIn: undefined,
  easeOut: undefined,
  fade: undefined,
  layout: undefined,
  layoutDuration: 220,
  sinkOut: undefined,
  spring: undefined,
}));
vi.mock("../src/ui/icons.tsx", () => ({
  ArrowIcon: () => null,
  SwapIcon: () => null,
  LinkIcon: () => null,
  UnlinkIcon: () => null,
  TrashIcon: () => null,
  HistoryIcon: () => null,
  ProgressIcon: () => null,
  TrainIcon: () => null,
  CheckIcon: () => null,
  ChevronIcon: () => null,
  MoreIcon: () => null,
  PlusIcon: () => null,
  DeleteIcon: () => null,
  EditIcon: () => null,
  ForwardIcon: () => null,
  MinusIcon: () => null,
  TimerIcon: () => null,
  SearchIcon: () => null,
  CloseIcon: () => null,
  SkipIcon: () => null,
  NoteIcon: () => null,
  PinIcon: () => null,
  CommentIcon: () => null,
}));
vi.mock("../src/ui/progress.tsx", () => ({ Fill: () => null }));
vi.mock("react-native-svg", () => ({
  default: "svg",
  Path: "path",
  Line: "line",
  Circle: "circle",
}));
vi.mock("../src/ui/muscle-map.tsx", () => ({
  // Says which version of the muscles card a screen chose, so its placement can be checked.
  ExerciseMuscles: ({ image, video }: { image?: unknown; video?: unknown }) =>
    h(
      "div",
      null,
      image ? "[muscles with image]" : "[muscles with figure]",
      video ? `[video ${video}]` : "",
    ),
  WorkoutMuscleSummary: () => null,
}));
vi.mock("../src/ui/haptics.ts", () => ({
  haptic: { tap: () => {}, select: () => {}, warning: () => {}, success: () => {} },
}));
// Exercise the editor and its real confirmation component with DOM controls.
vi.mock("react-native", () => {
  const container = ({ children }: { children: ReactNode }) => h("div", null, children);
  return {
    ActivityIndicator: () => null,
    useColorScheme: () => "dark",
    Easing: { linear: (value: number) => value },
    Platform: { OS: "web" },
    AppState: {
      currentState: "active",
      addEventListener: (_event: string, listener: (state: string) => void) => {
        appState.listeners.add(listener);
        return { remove: () => appState.listeners.delete(listener) };
      },
    },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
    Keyboard: { dismiss: () => (document.activeElement as HTMLElement | null)?.blur() },
    AccessibilityInfo: { sendAccessibilityEvent: vi.fn() },
    PanResponder: {
      create: (config: { onPanResponderRelease?: (event: object, gesture: object) => void }) => ({
        panHandlers: dragging.onPress
          ? {
              onMouseDown: () =>
                config.onPanResponderRelease?.({}, { dx: 0, dy: 200, vx: 0, vy: 2 }),
            }
          : {},
      }),
    },
    FlatList: ({
      data,
      renderItem,
      ListHeaderComponent,
      ListFooterComponent,
      keyExtractor,
    }: {
      ListHeaderComponent?: ReactNode;
      ListFooterComponent?: ReactNode;
      keyExtractor?: (item: BuiltInExercise) => string;
      data: BuiltInExercise[];
      renderItem: (props: { item: BuiltInExercise; index: number }) => ReactNode;
    }) =>
      h(
        "div",
        null,
        ListHeaderComponent,
        data
          .slice(0, 10)
          .map((item, index) =>
            h("div", { key: keyExtractor?.(item) ?? item.id }, renderItem({ item, index })),
          ),
        ListFooterComponent,
      ),
    SectionList: ({
      sections,
      renderItem,
      ListHeaderComponent,
      keyExtractor,
    }: {
      ListHeaderComponent?: ReactNode;
      keyExtractor?: (item: BuiltInExercise) => string;
      sections: { data: BuiltInExercise[] }[];
      renderItem: (props: {
        item: BuiltInExercise;
        index: number;
        section: { data: BuiltInExercise[] };
      }) => ReactNode;
    }) =>
      h(
        "div",
        null,
        ListHeaderComponent,
        sections.flatMap((section) =>
          section.data
            .slice(0, 10)
            .map((item, index) =>
              h(
                "div",
                { key: keyExtractor?.(item) ?? item.id },
                renderItem({ item, index, section }),
              ),
            ),
        ),
      ),
    Modal: ({ children, "aria-label": label }: { children: ReactNode; "aria-label"?: string }) =>
      h("div", { role: "dialog", "aria-label": label }, children),
    Pressable: container,
    Image: ({ source }: { source: unknown }) => h("img", { src: String(source) }),
    ScrollView: ({
      children,
      inert,
      keyboardShouldPersistTaps = "never",
    }: {
      children: ReactNode;
      inert?: boolean;
      keyboardShouldPersistTaps?: string;
    }) => h("div", { inert, "data-keyboard-taps": keyboardShouldPersistTaps }, children),
    View: ({
      children,
      onMouseDown,
      dataSet,
      accessible,
      accessibilityLabel,
      style,
      ref,
      inert,
    }: {
      ref?: React.Ref<HTMLDivElement>;
      children: ReactNode;
      onMouseDown?: React.MouseEventHandler<HTMLDivElement>;
      dataSet?: { keyboardAccessory?: boolean };
      accessible?: boolean;
      accessibilityLabel?: string;
      style?: unknown;
      inert?: boolean;
    }) =>
      h(
        "div",
        {
          ref,
          inert,
          onMouseDown,
          "data-keyboard-accessory": dataSet?.keyboardAccessory,
          "data-accessible": accessible,
          "aria-label": accessibilityLabel,
          // What a view hides with `display: none` is hidden here too.
          hidden: [style]
            .flat(Number.POSITIVE_INFINITY)
            .some(
              (part) =>
                typeof part === "object" &&
                part !== null &&
                (part as { display?: unknown }).display === "none",
            ),
        },
        children,
      ),
    // Keeps a line limit, so a test can tell a folded line from a whole one.
    Text: ({ children, numberOfLines }: { children: ReactNode; numberOfLines?: number }) =>
      h("div", numberOfLines ? { "data-lines": String(numberOfLines) } : null, children),
    TextInput: ({
      value,
      placeholder,
      accessibilityLabel,
      onChangeText,
      onBlur,
      ref,
    }: {
      value: string;
      placeholder?: string;
      accessibilityLabel?: string;
      onChangeText: (text: string) => void;
      onBlur?: () => void;
      ref?: React.Ref<HTMLInputElement>;
    }) =>
      h("input", {
        ref,
        value,
        placeholder,
        "aria-label": accessibilityLabel,
        onInput: (e) => onChangeText(e.currentTarget.value),
        onBlur,
      }),
    KeyboardAvoidingView: container,
    StyleSheet: {
      absoluteFill: {},
      create: (styles: unknown) => styles,
      flatten: (styles: object[]) => Object.assign({}, ...styles),
    },
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("../src/ui/tap.tsx", () => ({
  Tap: ({
    "aria-busy": busy,
    accessibilityRole,
    accessibilityState,
    children,
    onPress,
    onFocus,
    onBlur,
    accessibilityLabel,
    disabled,
    ref,
  }: {
    "aria-busy"?: boolean;
    ref?: React.Ref<HTMLButtonElement>;
    accessibilityRole?: string;
    accessibilityState?: { checked?: boolean; expanded?: boolean };
    children: ReactNode;
    onPress: () => void;
    onFocus?: () => void;
    onBlur?: () => void;
    accessibilityLabel?: string;
    disabled?: boolean;
  }) =>
    h(
      "button",
      {
        type: "button",
        ref,
        role: accessibilityRole,
        onClick: onPress,
        onFocus,
        onBlur,
        disabled,
        "aria-busy": busy,
        "aria-label": accessibilityLabel,
        "aria-checked": accessibilityState?.checked,
        "aria-expanded": accessibilityState?.expanded,
      },
      children,
    ),
}));

const sql = await initSqlJs();
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
async function openWorkoutStore(contract?: typeof previewContract) {
  return openDeviceStore({
    engine: createSqlJsEngine(sql),
    path: "/test.db",
    appVersion: "test",
    ...(contract ? { contract } : {}),
  });
}

async function usePreviewContract() {
  store.close();
  store = await openWorkoutStore(previewContract);
}

beforeEach(async () => {
  version = 0;
  historyVersion = 0;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  store = await openWorkoutStore();
  saveShowTargets(true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  canGoBack.mockReturnValue(true);
  backRoute.mockImplementation(() => root.render(null));
});
afterEach(async () => {
  blurListeners.clear();
  await act(() => root.unmount());
  await act(feedback.release);
  host.remove();
  store.close();
  vi.unstubAllGlobals();
  activeEntryId = undefined;
  detailReturn = {};
  pushRoute.mockReset();
  replaceRoute.mockReset();
  navigateRoute.mockReset();
  backRoute.mockReset();
  canGoBack.mockReset();
});
/** A plank set as drafted, for adding to a finished workout. */
function plankSet(durationSeconds: number | null): WorkoutSet {
  return { ...emptyWorkoutSet(""), durationSeconds };
}

/** Whether a button with this text or label is on screen. */
const hasButton = (label: string) =>
  Array.from(host.querySelectorAll("button")).some(
    (el) => el.textContent === label || el.getAttribute("aria-label") === label,
  );

/** Whether the summary offers to update Push: its changes, and Update or Keep above Save. */
const offersPushUpdate = () =>
  !!host.textContent?.includes("Changes to Push") && hasButton("Update") && hasButton("Keep");

/** Presses the button with this text or label; `nth` picks a later one of several (0 is the first). */
async function press(label: string, nth = 0) {
  const button = Array.from(host.querySelectorAll("button")).filter(
    (el) => el.textContent === label || el.getAttribute("aria-label") === label,
  )[nth];
  if (!button) throw new Error(`Missing button: ${label}`);
  await act(() => button.click());
}

/** Undoes a logged set from its check, and waits for the frame after which the undo is written. */
async function undoLogged(set: number) {
  await press(`Undo logged set ${set}`);
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 120)));
}

/** Confirms a destructive action in the action sheet it opened. */
async function confirmAction(action: string) {
  const sheet = host.querySelector(`[role="dialog"][aria-label="${action}"]`);
  const button = Array.from(sheet?.querySelectorAll("button") ?? []).find(
    (el) => el.textContent === action,
  );
  if (!button) throw new Error(`Missing confirmation: ${action}`);
  // The confirmation settles once its action has run.
  await act(async () => button.click());
}

async function pressKey(key: string) {
  const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${key}"]`);
  if (!button) throw new Error(`Missing key: ${key}`);
  await act(() => button.click());
}
/** Opens a set's field on the number pad and types `text` there (a time as its digits). */
async function typeInto(field: string, text: string) {
  await press(field);
  for (const char of text) {
    if (char === ":") continue;
    await pressKey(char === "." || char === "," ? "Decimal point" : char);
  }
}
/** What a set's field shows. */
const field = (name: string) => host.querySelector(`button[aria-label="${name}"]`);
const fieldText = (name: string) => field(name)?.firstElementChild?.textContent ?? null;
const fieldTarget = (name: string) => field(name)?.children[1]?.textContent || null;

it("keeps a note draft while the dock adjusts and skips the workout rest, then saves it", async () => {
  const id = beginWorkout(store);
  const entry = addExercise(store, id, EXERCISES.bench, 90);
  const set = store.list("workout_set", { parentId: entry })[0];
  if (!set) throw Error("Missing set");
  logSet(store, set.id, { weightKg: 60, reps: 8 });
  const noteId = addExerciseNote(store, {
    exerciseId: EXERCISES.bench.id,
    workoutId: id,
    text: "Hold",
    pinned: false,
  });
  restTimer.start(store, id, set.id, 90);
  await act(() => root.render(h(ActiveWorkoutScreen)));
  // Today's note is edited where it is, on the workout itself, with no sheet over it.
  await press("Hold");
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Edit note"]');
  if (!input) throw Error("Missing note editor");
  await act(() => {
    input.focus();
    input.value = "Hold at the top";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // The workout's one rest timer is the dock's.
  expect(host.querySelectorAll('button[aria-label="15 seconds more"]')).toHaveLength(1);
  await press("15 seconds more");
  expect(host.textContent).toContain("Rest · 1:45");
  await press("Skip rest");
  expect(host.querySelector('button[aria-label="15 seconds more"]')).toBeNull();
  expect(host.querySelector<HTMLInputElement>('input[aria-label="Edit note"]')?.value).toBe(
    "Hold at the top",
  );
  await press("Done");
  expect(host.querySelector('input[aria-label="Edit note"]')).toBeNull();
  expect(store.list("exercise_note").map(({ id, content }) => ({ id, ...content }))).toEqual([
    expect.objectContaining({
      id: noteId,
      exerciseId: EXERCISES.bench.id,
      workoutId: id,
      pinned: false,
      text: "Hold at the top",
    }),
  ]);
});

it("allows tab navigation to the rest controls without advancing the edited set field", async () => {
  const id = beginWorkout(store);
  const entry = addExercise(store, id, EXERCISES.bench, 90);
  const first = store.list("workout_set", { parentId: entry })[0];
  if (!first) throw Error("Missing set");
  addSet(store, entry);
  logSet(store, first.id, { weightKg: 60, reps: 8 });
  restTimer.start(store, id, first.id, 90);
  await act(() => root.render(h(ActiveWorkoutScreen)));
  await typeInto("kg for set 2", "7");
  for (const shiftKey of [false, true]) {
    const tab = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey,
      bubbles: true,
      cancelable: true,
    });
    await act(() => document.dispatchEvent(tab));
    expect(tab.defaultPrevented).toBe(false);
  }
  const adjust = host.querySelector<HTMLButtonElement>('button[aria-label="15 seconds more"]');
  if (!adjust) throw Error("Missing compact timer");
  await act(() => {
    adjust.focus();
    adjust.click();
  });
  expect(host.textContent).toContain("Rest · 1:45");
  await pressKey("5");
  expect(fieldText("kg for set 2")).toBe("75");
});

function Screen({ id }: { id: string }) {
  const tree = readWorkoutTree(store, id);
  if (!tree) throw new Error("Missing workout");
  const { focusIndex, focusExercise } = useWorkoutSelection(store, tree);
  return h(
    "div",
    null,
    h("output", null, tree.entries[focusIndex]?.entry.content.exerciseName),
    tree.entries.map(({ entry }) =>
      h(
        "button",
        { type: "button", key: entry.id, onClick: () => focusExercise(entry.id) },
        entry.content.exerciseName,
      ),
    ),
  );
}

it.each([true, false])(
  "returns from Finish to the live session with a back stack: %s",
  async (hasStack) => {
    const session = beginWorkout(store);
    canGoBack.mockReturnValue(hasStack);
    await act(() => root.render(h(FinishScreen)));
    await press("Back to the workout");
    if (hasStack) {
      expect(backRoute).toHaveBeenCalledOnce();
      expect(replaceRoute).not.toHaveBeenCalled();
    } else {
      expect(replaceRoute).toHaveBeenCalledWith("/workout/active");
      expect(backRoute).not.toHaveBeenCalled();
    }
    expect(liveData(store)?.tree.workout.id).toBe(session);
  },
);

it("restores the chosen exercise on remount and opens a different workout at its first exercise", async () => {
  const push = beginWorkout(store);
  addExercise(store, push, EXERCISES.bench, 120);
  addExercise(store, push, EXERCISES.ohp, 120);
  await act(() => root.render(h(Screen, { id: push })));
  expect(host.querySelector("output")?.textContent).toBe("Bench Press");
  await press("Overhead Press");
  await act(() => root.render(null));
  await act(() => root.render(h(Screen, { id: push })));
  expect(host.querySelector("output")?.textContent).toBe("Overhead Press");
  discardWorkout(store, push);
  const pull = beginWorkout(store);
  addExercise(store, pull, EXERCISES.curl, 90);
  await act(() => root.render(h(Screen, { id: pull })));
  expect(host.querySelector("output")?.textContent).toBe("Biceps Curl");
});

it.each([
  ["training", ActiveWorkoutScreen],
  ["finishing", FinishScreen],
] as const)(
  "requires a new discard confirmation after switching sessions while %s",
  async (_, Screen) => {
    const first = beginWorkout(store);
    const entry = addExercise(store, first, EXERCISES.bench, 60);
    const logged = store.list("workout_set", { parentId: entry })[0];
    if (!logged) throw Error("Missing set");
    logSet(store, logged.id, { reps: 5, weightKg: 30 });
    const show = () => act(() => root.render(h(Screen)));
    await show();
    await press("Discard workout");
    const second = change((db) => {
      finishWorkout(db, first, { title: "Finished elsewhere", countForRoutine: false });
      const next = beginWorkout(db);
      addExercise(db, next, EXERCISES.squat, 60);
      return next;
    });
    await show();
    // The sheet opened for the first session closed with it.
    expect(host.querySelector('[role="dialog"][aria-label="Discard workout"]')).toBeNull();
    await press("Discard workout");
    expect(store.activeWorkout()?.id).toBe(second);
    expect(store.get("workout", first)?.content?.title).toBe("Finished elsewhere");
    await confirmAction("Discard workout");
    expect(store.activeWorkout()).toBeNull();
    expect(store.get("workout", first)?.content?.title).toBe("Finished elsewhere");
  },
);

it.each(["finished", "deleted"] as const)(
  "preserves local edits when the workout is %s remotely between discard taps",
  async (change) => {
    const id = beginWorkout(store);
    const entry = addExercise(store, id, EXERCISES.bench, 60);
    const first = store.list("workout_set", { parentId: entry })[0];
    if (!first) throw Error("Missing set");
    logSet(store, first.id, { reps: 5, weightKg: 30 });
    store.applyPushResults(
      store.prepareSubmissions("1.0").map(({ submission }, index) => ({
        submissionId: submission.submissionId,
        status: "accepted",
        revision: index + 1,
      })),
    );
    const original = store.get("workout", id)?.server?.content;
    if (!original) throw Error("Missing synced workout");
    if (change === "finished") store.put("workout", id, { ...original, title: "Local edit" });
    updateSet(store, first.id, { reps: 8 });
    await act(() => root.render(h(ActiveWorkoutScreen)));
    await press("Discard workout");
    const incoming =
      change === "finished"
        ? {
            kind: "workout",
            id,
            revision: 50,
            state: "live" as const,
            content: { ...original, endedAt: new Date().toISOString() },
          }
        : { kind: "workout", id, revision: 50, state: "deleted" as const };
    store.applyPull([incoming], 50);
    expect(store.activeWorkout()?.id).toBe(id);
    await confirmAction("Discard workout");
    expect(store.get("workout", id)).toMatchObject({ deleted: false, status: "conflict" });
    expect(store.list("workout_set", { parentId: entry })[0]?.content?.reps).toBe(8);
  },
);

it.each(["save", "delete"])(
  "can %s a locally edited set after that set alone is deleted on the server",
  async (choice) => {
    detailId = beginWorkout(store);
    const entry = addExercise(store, detailId, EXERCISES.bench, 90);
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set) throw Error("Missing set");
    logSet(store, set.id, { reps: 5, weightKg: 35 });
    finishWorkout(store, detailId, { title: "Bench", countForRoutine: false });
    store.applyPushResults(
      store.prepareSubmissions("1.0").map(({ submission }, i) => ({
        submissionId: submission.submissionId,
        status: "accepted",
        revision: i + 1,
      })),
    );
    updateSet(store, set.id, { reps: 7 });
    store.applyPull([{ kind: "workout_set", id: set.id, state: "deleted", revision: 50 }], 50);
    await act(() => root.render(h(WorkoutDetailScreen)));
    await press("Review changes to set 1");
    expect(host.textContent).toContain("This set was deleted on another device");
    await press(choice === "save" ? "Save as a new set" : "Accept set deletion");
    const remaining = store.list("workout_set", { parentId: entry });
    expect(remaining.map((row) => row.content?.reps)).toEqual(choice === "save" ? [7] : []);
    expect(remaining.some((row) => row.id === set.id)).toBe(false);
    expect(store.get("workout_exercise", entry)?.content?.workoutId).toBe(detailId);
  },
);
it("requires a fresh confirmation after cancelling and deletes only the selected session", async () => {
  const id = beginWorkout(store);
  const entry = addExercise(store, id, EXERCISES.bench, 90);
  const [first] = store.list("workout_set", { parentId: entry });
  if (!first) throw new Error("Missing first set");
  logSet(store, first.id, { weightKg: 20, reps: 8 });
  finishWorkout(store, id, { title: "Selected session", countForRoutine: false });
  const selected = readWorkoutTree(store, id)?.workout;
  if (!selected) throw new Error("Missing saved session");
  const other = beginWorkout(store);
  const open = () =>
    act(() =>
      root.render(
        h(WorkoutDetailsEditor, {
          workout: selected,
          onClose: () => root.render(null),
          onDeleted: () => root.render(null),
        }),
      ),
    );
  await open();
  await press("Delete workout");
  expect(readWorkoutTree(store, selected.id)).not.toBeNull();
  await press("Cancel");
  expect(readWorkoutTree(store, selected.id)).not.toBeNull();
  expect(store.activeWorkout()?.id).toBe(other);
  await open();
  await press("Delete workout");
  expect(readWorkoutTree(store, selected.id)).not.toBeNull();
  await confirmAction("Delete workout");
  expect(readWorkoutTree(store, selected.id)).toBeNull();
  expect(store.activeWorkout()?.id).toBe(other);
});

it("lets the lifter correct an invalid duration and save it from workout history", async () => {
  store.put("workout", "evening", {
    title: "Evening",
    routineId: null,
    startedAt: "2021-01-02T23:55:00.000Z",
    endedAt: "2021-01-03T01:05:20.000Z",
  });
  const row = readWorkoutTree(store, "evening")?.workout;
  if (!row) throw Error("Missing workout");
  const close = vi.fn();
  await act(() =>
    root.render(h(WorkoutDetailsEditor, { workout: row, onDeleted: close, onClose: close })),
  );
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Workout duration"]');
  if (!input) throw Error("Missing duration field");
  expect(input.value).toBe("1:10:20");
  const enter = async (value: string) => {
    await act(() => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await enter("wrong");
  await press("Save changes");
  expect(close).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Enter a duration");
  expect(store.get("workout", row.id)?.content?.endedAt).toBe("2021-01-03T01:05:20.000Z");
  await enter("12:15");
  await press("Save changes");
  expect(close).toHaveBeenCalledOnce();
  expect(store.get("workout", row.id)?.content?.endedAt).toBe("2021-01-03T00:07:15.000Z");
});

function TimerProbe({ workout, set }: { workout: string; set: string }) {
  const timer = useSetStopwatch(store, workout, set);
  return h(
    "div",
    null,
    h("output", null, timer.value?.seconds ?? (timer.value ? "running" : "idle")),
    h("button", { type: "button", onClick: timer.start }, "Start"),
    h("button", { type: "button", onClick: timer.stop }, "Stop"),
    h("button", { type: "button", onClick: timer.clear }, "Clear"),
  );
}

it("measures elapsed time across remounts without applying it to another set or session", async () => {
  const now = vi.spyOn(Date, "now");
  const screen = (workout: string, set: string) =>
    act(() => root.render(h(TimerProbe, { workout, set })));
  const value = () => host.querySelector("output")?.textContent;
  try {
    await screen("morning", "plank");
    now.mockReturnValue(1_000);
    await press("Start");
    await act(() => root.render(null));
    await screen("morning", "stretch");
    expect(value()).toBe("idle");
    await screen("morning", "plank");
    expect(value()).toBe("running");
    now.mockReturnValue(46_600);
    await press("Stop");
    expect(value()).toBe("45");
    await act(() => root.render(null));
    await screen("morning", "plank");
    expect(value()).toBe("45");
    await screen("evening", "plank");
    expect(value()).toBe("idle");
    await press("Start");
    await press("Clear");
    expect(value()).toBe("idle");
  } finally {
    now.mockRestore();
  }
});

it("logs the corrected stopwatch value after minimising, even with another duration in history", async () => {
  const addPlank = () => {
    const workoutId = beginWorkout(store);
    const entry = addExercise(store, workoutId, EXERCISES.plank, 0);
    const [set] = store.list("workout_set", { parentId: entry });
    if (!set) throw new Error("Missing plank set");
    return { workoutId, setId: set.id };
  };
  const prior = addPlank();
  logSet(store, prior.setId, { durationSeconds: 62 });
  finishWorkout(store, prior.workoutId, {
    title: "Earlier",
    countForRoutine: false,
  });
  const current = addPlank();
  const open = () => act(() => root.render(h(ActiveWorkoutScreen)));
  await open();
  expect(host.textContent).toContain("Logged time 0:00");
  // Last time's time is suggested until a time is measured or typed.
  expect(fieldText("time for set 1")).toBe("1:02");
  const now = vi.spyOn(Date, "now");
  try {
    now.mockReturnValue(1000);
    await press("Start timer");
    now.mockReturnValue(46000);
    await press("Stop timer");
    expect(fieldText("time for set 1")).toBe("0:45");
    await typeInto("time for set 1", "0:40");
    await press("Minimise workout");
    expect(fieldText("time for set 1")).toBeNull();
    await open();
    expect(fieldText("time for set 1")).toBe("0:40");
    await press("Log set 1");
    const saved = readWorkoutTree(store, current.workoutId)?.entries[0]?.sets[0];
    expect(saved?.content.durationSeconds).toBe(40);
    expect(saved?.content.completedAt).toEqual(expect.any(String));
  } finally {
    now.mockRestore();
  }
});

it("opens a saved duration as a clock time and stores a clock-formatted correction", async () => {
  const id = beginWorkout(store);
  const entry = addExercise(store, id, EXERCISES.plank, 0);
  const [planned] = store.list("workout_set", { parentId: entry });
  if (!planned) throw new Error("Missing plank set");
  logSet(store, planned.id, { durationSeconds: 75.5 });
  finishWorkout(store, id, { title: "Mobility", countForRoutine: false });
  const set = readWorkoutTree(store, id)?.entries[0]?.sets[0];
  if (!set) throw new Error("Missing saved plank");
  const open = () =>
    act(() =>
      root.render(
        h(SetEditor, {
          set,
          exercise: "Plank",
          rowLabel: "1",
          exerciseType: "duration",
          unit: "kg",
          distanceUnit: "m",
          onClose: () => root.render(null),
        }),
      ),
    );
  await open();
  expect(host.querySelector("input")?.value).toBe("1:16");
  await press("Save changes");
  expect(readWorkoutTree(store, id)?.entries[0]?.sets[0]?.content.durationSeconds).toBe(75.5);
  await open();
  const input = host.querySelector("input");

  if (!input) throw new Error("Missing time field");
  await act(() => {
    input.value = "1:20";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Save changes");
  expect(readWorkoutTree(store, id)?.entries[0]?.sets[0]?.content.durationSeconds).toBe(80);
});

it("keeps a newer correction when History receives changes while editing a logged set", async () => {
  const original = store;
  const world = new World();
  try {
    const server = world.server();
    const account = { server: "s", account: "alice", transport: server.transport("alice") };
    const editor = await world.phone("editor", account);
    const other = await world.phone("other", account);
    store = editor.store;
    detailId = beginWorkout(store);
    const entry = addExercise(store, detailId, EXERCISES.bench, 0);
    const row = store.list("workout_set", { parentId: entry })[0];
    if (!row) throw Error("Missing set");
    logSet(store, row.id, { reps: 8, weightKg: 60 });
    finishWorkout(store, detailId, { countForRoutine: false });
    await editor.sync();
    await other.sync();
    const render = () => act(() => root.render(h(WorkoutDetailScreen)));
    const editReps = async (text: string) => {
      const field = host.querySelector<HTMLInputElement>('input[aria-label="REPS"]');
      if (!field) throw Error("Missing rep field");
      await act(() => {
        field.value = text;
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    await render();
    await press("Edit set 1");
    await editReps("10");
    // The editor opens over the screen's scroll view with its keyboard up. With "never" that scroll
    // view would take the first tap on Save changes only to put the keyboard away.
    const save = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent === "Save changes",
    );
    expect(save?.closest('[data-keyboard-taps="never"]')).toBeNull();
    updateSet(other.store, row.id, { reps: 12, weightKg: 65 });
    await other.sync();
    await editor.sync();
    await render();
    await press("Save changes");
    expect(store.get("workout_set", row.id)?.content).toMatchObject({ reps: 12, weightKg: 65 });
    expect(host.textContent).toContain("Reopen the set");
    expect(host.querySelector<HTMLInputElement>('input[aria-label="REPS"]')?.value).toBe("10");

    updateSet(other.store, row.id, { reps: 10 });
    await other.sync();
    await editor.sync();
    await render();
    await press("Save changes");
    expect(host.querySelector('input[aria-label="REPS"]')).toBeNull();
    expect(store.get("workout_set", row.id)?.status).toBe("synced");
    expect(store.prepareSubmissions("1.0")).toEqual([]);
    updateSet(other.store, row.id, { weightKg: 60 });
    await other.sync();
    await editor.sync();
    expect(store.get("workout_set", row.id)).toMatchObject({
      status: "synced",
      content: { reps: 10, weightKg: 60 },
    });
    await render();
    await press("Edit set 1");
    await editReps("9");
    updateSet(other.store, row.id, { type: "drop", weightKg: 67.5 });
    await other.sync();
    await editor.sync();
    await render();
    await press("Save changes");
    expect(store.get("workout_set", row.id)?.content).toMatchObject({
      reps: 9,
      type: "drop",
      weightKg: 67.5,
    });
    expect(host.querySelector('input[aria-label="REPS"]')).toBeNull();
    await editor.sync();
    await other.sync();
    await other.restart();
    expect(other.store.get("workout_set", row.id)?.content).toMatchObject({
      reps: 9,
      type: "drop",
      weightKg: 67.5,
    });
  } finally {
    store = original;
    await world.dispose();
  }
});

it.each(["reps arrive", "set moves", "exercise changes type"])(
  "keeps the Finish correction attached to the opened exercise when %s",
  async (scenario) => {
    const id = beginWorkout(store);
    const entry = addExercise(store, id, EXERCISES.bench, 0);
    const first = store.list("workout_set", { parentId: entry })[0];
    if (!first) throw Error("Missing first set");
    const second = addSet(store, entry);
    logSet(store, first.id, { weightKg: 70, reps: null });
    logSet(store, second, { weightKg: 65, reps: null });
    const render = () => act(() => root.render(h(FinishScreen)));
    await render();
    const review = Array.from(host.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("2 sets have missing values"),
    );
    if (!review) throw Error("Missing Finish review");
    await act(() => review.click());
    const field = host.querySelector<HTMLInputElement>('input[aria-label="REPS"]');
    if (!field) throw Error("Missing rep field");
    await act(() => {
      field.value = "10";
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    if (scenario === "set moves") {
      const plank = addExercise(store, id, EXERCISES.plank, 0);
      updateSet(store, first.id, { workoutExerciseId: plank });
    } else if (scenario === "exercise changes type") {
      const saved = store.get("workout_exercise", entry);
      if (!saved?.content) throw Error("Missing exercise");
      store.put("workout_exercise", entry, { ...saved.content, exerciseType: "duration" });
    } else {
      updateSet(store, first.id, { reps: 12 });
    }
    await render();
    await press("Save changes");
    expect(store.get("workout_set", first.id)?.content?.reps).toBe(
      scenario === "reps arrive" ? 12 : null,
    );
    expect(store.get("workout_set", second)?.content?.reps).toBeNull();
    expect(host.textContent).toContain("Reopen the set");
    expect(host.querySelector<HTMLInputElement>('input[aria-label="REPS"]')?.value).toBe("10");
  },
);

it.each(["moved", "corrected"])(
  "refuses a stale removal from Finish when the set was %s",
  async (scenario) => {
    const id = beginWorkout(store);
    const bench = addExercise(store, id, EXERCISES.bench, 0);
    const row = store.list("workout_set", { parentId: bench })[0];
    if (!row) throw Error("Missing set");
    logSet(store, row.id, { reps: null, weightKg: 50 });
    const show = () => act(() => root.render(h(FinishScreen)));
    await show();
    const review = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("1 set has missing values"),
    );
    if (!review) throw Error("Missing Finish review");
    await act(() => review.click());
    await press("Remove set");
    const parent = scenario === "moved" ? addExercise(store, id, EXERCISES.plank, 0) : bench;
    const correction =
      scenario === "moved"
        ? { workoutExerciseId: parent, durationSeconds: 90, weightKg: null }
        : { reps: 8 };
    updateSet(store, row.id, correction);
    await show();
    await confirmAction("Remove set");
    expect(store.get("workout_set", row.id)).toMatchObject({
      deleted: false,
      content: { workoutExerciseId: parent, ...correction },
    });
    expect(host.textContent).toContain("Reopen the set");
  },
);

it.each(["type", "identity"])(
  "refuses a missing-set draft when the exercise changes %s",
  async (field) => {
    detailId = beginWorkout(store);
    const bench = addExercise(store, detailId, EXERCISES.bench, 0);
    const row = store.list("workout_set", { parentId: bench })[0];
    if (!row) throw Error("Missing set");
    logSet(store, row.id, { reps: 8, weightKg: 50 });
    finishWorkout(store, detailId, { countForRoutine: false });
    const show = () => act(() => root.render(h(WorkoutDetailScreen)));
    await show();
    await press("Add set to Bench Press");
    for (const [label, text] of [
      ["Bench Press set 2 KG", "75"],
      ["Bench Press set 2 REPS", "6"],
    ] as const) {
      const el = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      if (!el) throw Error("Missing input");
      await act(() => {
        el.value = text;
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    const parent = store.get("workout_exercise", bench);
    if (!parent?.content) throw Error("Missing exercise");
    store.put("workout_exercise", bench, {
      ...parent.content,
      ...(field === "type"
        ? { exerciseType: "bodyweight_reps" }
        : { exerciseId: EXERCISES.row.id }),
    });
    await show();
    await press("Save · 1 set");
    expect(store.list("workout_set", { parentId: bench })).toHaveLength(1);
    expect(host.textContent).toContain("The workout or exercise changed. Reopen it to add sets.");
    // The typed set is still there to copy elsewhere.
    expect(
      host.querySelector<HTMLInputElement>('input[aria-label="Bench Press set 2 KG"]')?.value,
    ).toBe("75");
  },
);

it("moves, replaces and removes an exercise from the small menu off its ⋯ button", async () => {
  const workout = beginWorkout(store);
  const bench = addExercise(store, workout, EXERCISES.bench, 0);
  const plank = addExercise(store, workout, EXERCISES.plank, 0);
  const first = store.list("workout_set", { parentId: plank })[0];
  if (!first) throw Error("Missing first plank");
  const second = addSet(store, plank);
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  const ticks = () => Array.from(host.querySelectorAll<HTMLButtonElement>('[role="checkbox"]'));
  const order = () => store.list("workout_exercise", { parentId: workout }).map((e) => e.id);
  const menu = () => host.querySelector('[role="dialog"][aria-label="Plank options"]');
  // Each row of the menu, and whether it can be chosen.
  const rows = () =>
    Array.from(menu()?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []).map(
      (row) => [row.textContent, !row.disabled],
    );
  await render();
  await typeInto("time for set 2", "0:45");
  await press("Log set 2");
  expect(ticks().map((node) => node.getAttribute("aria-checked"))).toEqual([
    "false",
    "false",
    "true",
  ]);
  expect(store.get("workout_set", first.id)?.content?.completedAt).toBeNull();
  // A menu, not a sheet: no picture, rest timer or history, and no Replace once a set is logged.
  await press("Manage Plank");
  expect(host.querySelector('[aria-label="Manage Plank"]')?.getAttribute("aria-expanded")).toBe(
    "true",
  );
  expect(rows()).toEqual([
    ["Superset with Bench Press", true],
    ["Move up", true],
    ["Move down", false],
    ["Replace", false],
    ["Remove", true],
  ]);
  expect(menu()?.querySelector("img")).toBeNull();
  vi.spyOn(store, "putMany").mockImplementationOnce(() => {
    throw Error("Move refused");
  });
  await press("Move up");
  // The menu closes; the card says what went wrong, where the lifter is, and only there.
  expect(menu()).toBeNull();
  expect(host.textContent?.split("Move refused")).toHaveLength(2);
  const message = Array.from(host.querySelectorAll("div")).find(
    (node) => node.textContent === "Move refused",
  );
  let card = message?.parentElement ?? null;
  while (card && !card.querySelector('[aria-label="Manage Plank"]')) card = card.parentElement;
  expect(card?.querySelector('[aria-label="Manage Plank"]')).not.toBeNull();
  expect(card?.querySelector('[aria-label="Manage Bench Press"]')).toBeNull();
  expect(order()).toEqual([bench, plank]);
  await press("Manage Plank");
  await press("Move up");
  await render();
  expect(order()).toEqual([plank, bench]);
  expect(ticks()).toHaveLength(3);
  // Focus follows the exercise to its new place.
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Manage Plank");
  await press("Manage Plank");
  // First in the workout, it has nothing before it to make a superset with.
  expect(rows()).toEqual([
    ["Move up", false],
    ["Move down", true],
    ["Replace", false],
    ["Remove", true],
  ]);
  await press("Remove");
  expect(menu()).toBeNull();
  expect(store.get("workout_set", second)?.content?.durationSeconds).toBe(45);
  await confirmAction("Remove exercise");
  await render();
  expect(order()).toEqual([bench]);
  expect(store.list("workout_set", { parentId: plank })).toEqual([]);
  expect(ticks()).toHaveLength(1);

  // With nothing logged, Replace offers the library and swaps the exercise in place.
  await typeInto("kg for set 1", "60");
  await press("Done typing");
  change((db) => {
    addSet(db, bench);
    addExercise(db, workout, EXERCISES.squat, 0);
  });
  await render();
  await press("Manage Bench Press");
  const benchRows = Array.from(
    host.querySelectorAll<HTMLButtonElement>(
      '[role="dialog"][aria-label="Bench Press options"] [role="menuitem"]',
    ),
  ).map((row) => [row.textContent, !row.disabled]);
  expect(benchRows).toEqual([
    ["Move up", false],
    ["Move down", true],
    ["Replace", true],
    ["Remove", true],
  ]);
  await press("Replace");
  // A page inside the workout sheet, with the way back to the workout.
  const picker = () => host.querySelector('button[aria-label="Workout"]');
  expect(picker()).not.toBeNull();
  expect(host.textContent).toContain("Replace exercise");
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  await press("Replace with Overhead Press, Weight and reps");
  expect(picker()).toBeNull();
  const [replaced, squat] = store.list("workout_exercise", { parentId: workout });
  expect(replaced?.id).toBe(bench);
  expect(replaced?.content).toMatchObject({
    exerciseId: EXERCISES.ohp.id,
    exerciseName: "Overhead Press",
  });
  expect(squat?.content?.exerciseId).toBe(EXERCISES.squat.id);
  // The sets stay, but what was typed was for the bench press: even the same type starts afresh.
  expect(store.list("workout_set", { parentId: bench })).toHaveLength(2);
  expect(fieldText("kg for set 1")).toBe("–");
  expect(host.querySelector('[aria-label="Manage Overhead Press"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="Manage Bench Press"]')).toBeNull();
  // Choosing the exercise it already is changes nothing, so what is typed stays.
  await typeInto("kg for set 1", "50");
  await press("Done typing");
  await press("Manage Overhead Press");
  await press("Replace");
  const again = host.querySelector<HTMLInputElement>('input[aria-label="Search exercises"]');
  if (!again) throw Error("Missing exercise search");
  await act(() => {
    again.value = "Overhead Press";
    again.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Replace with Overhead Press, Weight and reps");
  expect(store.get("workout_exercise", bench)?.content?.exerciseId).toBe(EXERCISES.ohp.id);
  expect(fieldText("kg for set 1")).toBe("50");
  // Another type clears it.
  await press("Manage Overhead Press");
  await press("Replace");
  const search = host.querySelector<HTMLInputElement>('input[aria-label="Search exercises"]');
  if (!search) throw Error("Missing exercise search");
  await act(() => {
    search.value = "Plank";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Replace with Plank, Time");
  expect(store.get("workout_exercise", bench)?.content?.exerciseType).toBe("duration");
  expect(store.list("workout_set", { parentId: bench })).toHaveLength(2);
  expect(
    store.list("workout_set", { parentId: bench }).map(({ content }) => content?.weightKg),
  ).toEqual([null, null]);
  expect(fieldText("time for set 1")).toBe("m:ss");
  // Only the squat still asks for a weight.
  expect(host.querySelectorAll('button[aria-label="kg for set 1"]')).toHaveLength(1);
  // A running stopwatch, and the weight typed for the overhead press, went with their type.
  const [timed] = store.list("workout_set", { parentId: bench });
  if (!timed) throw Error("Missing plank set");
  await press("Start timer");
  expect(readSetStopwatch(store, workout, timed.id)?.startedAt).toEqual(expect.any(Number));
  await press("Manage Plank");
  await press("Replace");
  // Choosing the exercise being replaced isn't adding it again.
  const find = async (value: string) => {
    const field = host.querySelector<HTMLInputElement>('input[aria-label="Search exercises"]');
    if (!field) throw Error("Missing exercise search");
    await act(() => {
      field.value = value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await find("Plank");
  expect(host.querySelector('[aria-label="Replace with Plank, Time"]')).not.toBeNull();
  expect(host.querySelector('[aria-label^="Replace with Plank again"]')).toBeNull();
  await find("Bench Press");
  await press("Replace with Bench Press, Weight and reps");
  expect(store.get("workout_exercise", bench)?.content?.exerciseName).toBe("Bench Press");
  expect(readSetStopwatch(store, workout, timed.id)?.startedAt).toBeUndefined();
  expect(fieldText("kg for set 1")).toBe("–");
});

it("opens Replace with the exercises done most often for the same muscle", async () => {
  // Finished workouts: the incline press twice, the crossover once, and other muscles more often.
  const crossover = builtInExercise("builtin:cable-crossover");
  if (!crossover) throw Error("Missing cable crossover");
  const done = (...exercises: BuiltInExercise[]) => {
    const id = beginWorkout(store);
    for (const exercise of exercises) {
      const entry = addExercise(store, id, exercise, 0);
      const [set] = store.list("workout_set", { parentId: entry });
      if (!set) throw Error("Missing set");
      logSet(store, set.id, { weightKg: 20, reps: 8 });
    }
    finishWorkout(store, id, { countForRoutine: false });
  };
  done(EXERCISES.ohp, EXERCISES.bench, EXERCISES.incline);
  done(EXERCISES.ohp, EXERCISES.incline, crossover);
  done(EXERCISES.ohp, EXERCISES.bench);
  beginWorkout(store);
  const workout = store.activeWorkout()?.id;
  if (!workout) throw Error("Missing workout");
  addExercise(store, workout, EXERCISES.bench, 0);
  // The history is read before the picker opens, as the tabs under the workout read it.
  sharedProgress(store, historyVersion);
  await act(() => root.render(h(ActiveWorkoutScreen)));
  await press("Manage Bench Press");
  await press("Replace");
  const choices = () =>
    Array.from(host.querySelectorAll('[aria-label^="Replace with "]')).map((row) =>
      row.getAttribute("aria-label")?.replace(/^Replace with (.*?),.*$/, "$1"),
    );
  // Bench press itself and the shoulder press are left out of the top; the rest follow.
  expect(choices().slice(0, 3)).toEqual([
    "Incline Dumbbell Press",
    "Cable Crossover",
    "Bench Press",
  ]);
  expect(host.textContent).toContain("Most done · Chest");
  expect(host.textContent).toContain("All exercises");
  expect(choices().filter((name) => name === "Incline Dumbbell Press")).toHaveLength(1);
  // Searching shows matches in their usual order, without the top group.
  const search = host.querySelector<HTMLInputElement>('input[aria-label="Search exercises"]');
  if (!search) throw Error("Missing exercise search");
  await act(() => {
    search.value = "Press";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.textContent).not.toContain("Most done");
  expect(choices()).toContain("Incline Dumbbell Press");
  await act(() => {
    search.value = "";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Replace with Cable Crossover, Weight and reps");
  expect(store.list("workout_exercise", { parentId: workout })[0]?.content?.exerciseId).toBe(
    crossover.id,
  );
});

it("shows a refused set deletion on its card and uses up the tap, and an Add set error by its button", async () => {
  const workout = beginWorkout(store);
  const entry = addExercise(store, workout, EXERCISES.bench, 90);
  const second = addSet(store, entry);
  await act(() => root.render(h(ActiveWorkoutScreen)));
  const sets = () => store.list("workout_set", { parentId: entry });
  const message = (text: string) =>
    Array.from(host.querySelectorAll("div")).find((node) => node.textContent === text);
  await press("Edit set 2");
  await press("Remove set");
  // Changed on another device while its Undo shows, so deleting it is refused.
  updateSet(store, second, { reps: 8 });
  await press("Add set");
  const refused = message("This set changed. Reopen the set before removing it.");
  expect(refused).toBeDefined();
  // The tap only settled the removal: no set was added, and what it says stays.
  expect(sets()).toHaveLength(2);
  expect(store.get("workout_set", second)?.content?.reps).toBe(8);
  // An Add set error shows by the button, at the foot of the card.
  vi.spyOn(store, "putMany").mockImplementationOnce(() => {
    throw Error("Add refused");
  });
  await press("Add set");
  expect(message("This set changed. Reopen the set before removing it.")).toBeUndefined();
  expect(message("Add refused")?.nextElementSibling?.textContent).toBe("Add set");
  expect(sets()).toHaveLength(2);
});

it("keeps the moved exercise’s control and unfinished set together through repeated moves", async () => {
  const workout = beginWorkout(store);
  const first = addExercise(store, workout, EXERCISES.bench, 0);
  const second = addExercise(store, workout, EXERCISES.bench, 0);
  const last = addExercise(store, workout, EXERCISES.plank, 0);
  reveal.mockClear();
  await act(() => root.render(h(ActiveWorkoutScreen)));
  await typeInto("kg for set 1", "72.5");
  await press("Done typing");
  await press("Manage Bench Press");
  await press("Move down");
  // Focus stays on the moved card's ⋯ button (the second Bench Press card now), in view.
  const focusedMore = async () => {
    const button = document.activeElement;
    if (!(button instanceof HTMLButtonElement)) throw Error("Manage control lost focus");
    expect(button.getAttribute("aria-label")).toBe("Manage Bench Press");
    expect(
      Array.from(host.querySelectorAll('button[aria-label="Manage Bench Press"]')).indexOf(button),
    ).toBe(1);
    await vi.waitFor(() => expect(reveal).toHaveBeenCalledWith(button, "nearest"));
    reveal.mockClear();
    return button;
  };
  const order = () =>
    store.list("workout_exercise", { parentId: workout }).map((entry) => entry.id);
  const down = await focusedMore();
  expect(order()).toEqual([second, first, last]);
  await act(() => down.click());
  await press("Move down");
  const up = await focusedMore();
  expect(order()).toEqual([second, last, first]);
  await act(() => up.click());
  await press("Move up");
  await focusedMore();
  expect(order()).toEqual([second, first, last]);
  const weights = Array.from(host.querySelectorAll('button[aria-label="kg for set 1"]')).map(
    (cell) => cell.textContent,
  );
  // The typed weight moved with its exercise, now second.
  expect(weights).toEqual(["–", "72.5"]);
  expect(store.list("workout_set", { parentId: first })[0]?.content?.completedAt).toBeNull();
});

it("saves a running workout's name and protects a newer name when the editor is stale", async () => {
  const id = beginWorkout(store);
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  const edit = async (value: string) => {
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Workout name"]');
    if (!input) throw Error("Missing workout name");
    await act(() => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const changeStored = (patch: Record<string, string>) => {
    const row = store.get("workout", id);
    if (!row?.content) throw Error("Missing workout");
    store.put("workout", id, { ...row.content, ...patch });
  };
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  await render();
  await press("Edit workout details");
  expect(host.querySelector('input[aria-label="Workout duration"]')).toBeNull();
  await edit("Leg day");
  await press("Cancel");
  expect(store.get("workout", id)?.content?.title).toBe("");
  await press("Edit workout details");
  await edit("Leg day");
  changeStored({ startedAt });
  await press("Save changes");
  expect(store.get("workout", id)?.content).toMatchObject({
    title: "Leg day",
    startedAt,
    endedAt: null,
  });
  await render();
  await press("Edit workout details");
  await edit("My draft");
  changeStored({ title: "Updated on another device" });
  await press("Save changes");
  expect(host.textContent).toContain("Workout details changed");
  expect(store.get("workout", id)?.content?.title).toBe("Updated on another device");
});

it.each(["startedAt", "endedAt"] as const)(
  "protects a saved duration when %s changes while the History editor is open",
  async (field) => {
    const schedule = {
      title: "Evening",
      routineId: null,
      startedAt: "2021-01-02T18:00:00.000Z",
      endedAt: "2021-01-02T19:00:00.000Z",
    };
    store.put("workout", "evening", schedule);
    const saved = readWorkoutTree(store, "evening")?.workout;
    if (!saved) throw Error("Missing saved workout");
    const close = vi.fn();
    await act(() =>
      root.render(h(WorkoutDetailsEditor, { workout: saved, onClose: close, onDeleted: close })),
    );
    const duration = host.querySelector<HTMLInputElement>('input[aria-label="Workout duration"]');
    if (!duration) throw Error("Missing duration input");
    await act(() => {
      duration.value = "40:00";
      duration.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const changed = { ...schedule, [field]: "2021-01-02T18:50:00.000Z" };
    store.put("workout", "evening", changed);
    await press("Save changes");
    expect(close).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Workout details changed");
    expect(store.get("workout", "evening")?.content).toMatchObject(changed);
  },
);

it("shows the records before saving, then saves the workout and opens History at it", async () => {
  const past = beginWorkout(store);
  const pastEntry = addExercise(store, past, EXERCISES.bench, 0);
  const pastSet = store.list("workout_set", { parentId: pastEntry })[0];
  if (!pastSet) throw Error("Missing set");
  logSet(store, pastSet.id, { weightKg: 100, reps: 5 });
  finishWorkout(store, past, { countForRoutine: false });
  const id = beginWorkout(store);
  const entry = addExercise(store, id, EXERCISES.bench, 0);
  addSet(store, entry);
  const [set] = store.list("workout_set", { parentId: entry });
  if (!set) throw Error("Missing set");
  logSet(store, set.id, { weightKg: 105, reps: 5 });
  await act(() => root.render(h(FinishScreen)));
  // Records are worked out before saving: counted up front, and in the exercise's row.
  expect(host.textContent).toMatch(/\d records · 1 exercise/);
  expect(host.textContent).toMatch(/105 kg heaviest · [\d.]+ kg e1RM/);
  // A tap on the row shows what each beat.
  expect(host.textContent).not.toContain("was 100 kg");
  const row = Array.from(host.querySelectorAll("[aria-label]")).find((el) =>
    el.getAttribute("aria-label")?.startsWith("Bench Press, "),
  );
  if (!(row instanceof HTMLElement)) throw Error("Missing Bench Press row");
  await act(() => row.click());
  expect(host.textContent).toContain("Heaviest weight105 kgwas 100 kg");
  expect(host.textContent).toContain("1 unfinished. Only logged sets will be saved.");
  // Nothing is saved by looking.
  expect(store.get("workout", id)?.content?.endedAt).toBeNull();
  feedback.hold();
  await press("Save workout");
  const saving = host.querySelector<HTMLButtonElement>('button[aria-label="Saving workout…"]');
  expect(saving?.getAttribute("aria-busy")).toBe("true");
  expect(saving?.disabled).toBe(true);
  expect(preventRemoval).toBe(true);
  expect(
    host.querySelector<HTMLButtonElement>('button[aria-label="Back to the workout"]')?.disabled,
  ).toBe(true);
  expect(host.querySelector('input[aria-label="Workout note"]')?.closest("[inert]")).toBeInstanceOf(
    HTMLElement,
  );
  expect(store.get("workout", id)?.content?.endedAt).toBeNull();
  expect(navigateRoute).not.toHaveBeenCalled();
  await act(feedback.release);
  expect(preventRemoval).toBe(false);
  expect(store.get("workout", id)?.content?.endedAt).toEqual(expect.any(String));
  expect(store.list("workout_set", { parentId: entry })).toHaveLength(1);
  expect(navigateRoute).toHaveBeenCalledWith({ pathname: "/history", params: { saved: id } });
});

it.each(["kept", "deleted", "another running"] as const)(
  "saves the workout and then starts the routine chosen on Train (%s)",
  async (state) => {
    const id = beginWorkout(store);
    const entry = addExercise(store, id, EXERCISES.bench, 0);
    const [set] = store.list("workout_set", { parentId: entry });
    if (!set) throw Error("Missing set");
    logSet(store, set.id, { weightKg: 60, reps: 5 });
    const next = createRoutine(
      store,
      "Pull day",
      null,
      [
        {
          id: "row",
          exercise: EXERCISES.bench,
          sets: [{ id: "a", values: { weight: "40", reps: "8" } }],
        },
      ],
      readSettings(store),
    );
    detailReturn = { next } as typeof detailReturn;
    await act(() => root.render(h(FinishScreen)));
    expect(host.textContent).toContain("Pull day starts after saving.");
    // Changed on another device while the summary was open: saving still saves.
    if (state === "deleted") store.delete("routine", next);
    const other = newId();
    if (state === "another running") {
      const content = store.get("workout", id)?.content;
      if (!content) throw Error("Missing workout");
      store.put("workout", other, { ...content, title: "On the iPad" });
    }
    toasts.length = 0;
    await press("Save workout");
    await act(feedback.release);
    expect(store.get("workout", id)?.content?.endedAt).toEqual(expect.any(String));
    if (state === "kept") {
      expect(store.activeWorkout()?.content).toMatchObject({ routineId: next, endedAt: null });
      expect(pushRoute).toHaveBeenCalledWith("/workout/active");
      expect(navigateRoute).not.toHaveBeenCalled();
      expect(toasts).toEqual(["Workout added to History"]);
    } else {
      // Nothing else starts, and the running workout from the iPad isn't opened in its place.
      expect(store.activeWorkout()?.id ?? null).toBe(state === "deleted" ? null : other);
      expect(pushRoute).not.toHaveBeenCalled();
      expect(navigateRoute).toHaveBeenCalledWith({ pathname: "/history", params: { saved: id } });
      expect(toasts).toEqual(["Workout added to History. Pull day couldn’t be started."]);
    }
  },
);

it("sets how long the workout lasted before saving it, by the same rules as a saved one", async () => {
  const id = beginWorkout(store);
  const row = store.get("workout", id);
  if (!row?.content) throw Error("Missing workout");
  // Started two hours ago.
  const startedAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
  store.put("workout", id, { ...row.content, startedAt });
  const entry = addExercise(store, id, EXERCISES.bench, 0);
  const [set] = store.list("workout_set", { parentId: entry });
  if (!set) throw Error("Missing set");
  logSet(store, set.id, { weightKg: 60, reps: 5 });
  await act(() => root.render(h(FinishScreen)));
  const time = () =>
    Array.from(host.querySelectorAll("button")).find((el) =>
      el.getAttribute("aria-label")?.startsWith("Time "),
    );
  expect(time()?.getAttribute("aria-label")).toMatch(/Change the duration$/);
  const type = async (text: string) => {
    const field = host.querySelector<HTMLInputElement>('input[aria-label="Workout duration"]');
    if (!field) throw Error("Missing duration field");
    await act(() => {
      field.value = text;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await act(() => time()?.click());
  // Longer than it has run: it would end after now.
  await type("3:00:00");
  await press("Set duration");
  expect(host.textContent).toContain(
    "Enter a duration that ends between the workout start and now.",
  );
  await type("soon");
  await press("Set duration");
  expect(host.textContent).toContain(
    "Enter a duration in minutes:seconds or hours:minutes:seconds.",
  );
  await type("45:00");
  await press("Set duration");
  expect(host.querySelector('input[aria-label="Workout duration"]')).toBeNull();
  expect(time()?.getAttribute("aria-label")).toContain("45");
  // Nothing is saved until Save workout.
  expect(store.get("workout", id)?.content?.endedAt).toBeNull();
  await press("Save workout");
  expect(store.get("workout", id)?.content).toMatchObject({
    startedAt,
    endedAt: new Date(Date.parse(startedAt) + 45 * 60_000).toISOString(),
  });
  expect(store.list("workout_set", { parentId: entry })).toHaveLength(1);
});

it("discards the workout from Finish only once the action sheet is confirmed", async () => {
  const id = beginWorkout(store);
  const entry = addExercise(store, id, EXERCISES.plank, 30);
  const set = store.list("workout_set", { parentId: entry })[0];
  if (!set) throw Error("Missing set");
  logSet(store, set.id, { durationSeconds: 30 });
  await act(() => root.render(h(FinishScreen)));
  await press("Discard workout");
  expect(store.get("workout", id)?.deleted).toBe(false);
  expect(host.textContent).toContain("This workout and its 1 logged set will be deleted.");
  await press("Keep training");
  await act(() => root.render(h(FinishScreen)));
  expect(store.get("workout", id)?.deleted).toBe(false);
  await press("Discard workout");
  await confirmAction("Discard workout");
  expect(store.activeWorkout()).toBeNull();
});

it("keeps a Finish note draft open if another device renames the workout while typing", async () => {
  const id = beginWorkout(store);
  const entry = addExercise(store, id, EXERCISES.plank, 30);
  const set = store.list("workout_set", { parentId: entry })[0];
  if (!set) throw Error("Missing set");
  logSet(store, set.id, { durationSeconds: 30 });
  await act(() => root.render(h(FinishScreen)));
  const type = async (label: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    if (!input) throw Error(`Missing ${label}`);
    await act(() => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return input;
  };
  await type("Workout name", "Core");
  const field = await type("Workout note", "Local draft");
  const row = store.get("workout", id);
  if (!row?.content) throw Error("Missing workout");
  store.put("workout", id, { ...row.content, title: "Renamed on another device" });
  await act(() => root.render(h(FinishScreen)));
  await press("Save workout");
  expect(host.textContent).toContain("Workout details changed");
  expect(field.value).toBe("Local draft");
  expect(store.get("workout", id)?.content).toMatchObject({
    title: "Renamed on another device",
    endedAt: null,
  });
  expect(store.list("workout_note")).toEqual([]);
});

it("saves the Finish note as an unpinned note on the workout", async () => {
  const id = beginWorkout(store);
  const entry = addExercise(store, id, EXERCISES.plank, 30);
  const set = store.list("workout_set", { parentId: entry })[0];
  if (!set) throw Error("Missing set");
  logSet(store, set.id, { durationSeconds: 30 });
  await act(() => root.render(h(FinishScreen)));
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Workout note"]');
  if (!field) throw Error("Missing Finish notes field");
  await act(() => {
    field.value = "  Felt strong  ";
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Save workout");
  await act(feedback.release);
  const endedAt = store.get("workout", id)?.content?.endedAt;
  expect(endedAt).toEqual(expect.any(String));
  expect(store.list("workout_note").map((note) => note.content)).toEqual([
    {
      workoutId: id,
      pinned: false,
      text: "Felt strong",
      createdAt: expect.any(String),
      agent: null,
    },
  ]);
});

it("offers to update the routine from Finish only when the workout differs, and saves it with the workout", async () => {
  const routine = createRoutine(
    store,
    "Push",
    null,
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        sets: [{ id: "b", values: { weight: "60", reps: "8" } }],
      },
    ],
    { ...readSettings(store), weightUnit: "kg" },
  );
  const id = beginWorkout(store, routine);
  const set = store.list("workout_set")[0];
  if (!set) throw Error("Missing set");
  logSet(store, set.id, { weightKg: 60, reps: 8 });
  await act(() => root.render(h(FinishScreen)));
  expect(offersPushUpdate()).toBe(false);

  const entry = store.list("workout_exercise")[0];
  if (!entry) throw Error("Missing entry");
  logSet(store, addSet(store, entry.id), { weightKg: 62.5, reps: 6 });
  version++;
  await act(() => root.render(h(FinishScreen)));
  expect(offersPushUpdate()).toBe(true);
  // Keep, as the Update routines setting starts it, until the lifter picks Update.
  expect(hasButton("Save and update Push")).toBe(false);
  expect(host.textContent).toContain("Push stays as it is.");
  // Keep comes first.
  const choices = Array.from(host.querySelectorAll("button"))
    .map((el) => el.textContent)
    .filter((text) => text === "Keep" || text === "Update");
  expect(choices).toEqual(["Keep", "Update"]);
  await press("Update");
  expect(hasButton("Save and update Push")).toBe(true);
  expect(host.textContent).toMatch(/Push1 change(?!s)/);
  expect(host.textContent).toContain("1 more set");
  feedback.hold();
  await press("Save and update Push");
  // While saving, Update / Keep can't change the choice it saves with.
  expect(
    Array.from(host.querySelectorAll("button"))
      .find((el) => el.textContent === "Keep")
      ?.closest("[inert]"),
  ).toBeInstanceOf(HTMLElement);
  await act(feedback.release);
  expect(store.get("workout", id)?.content?.endedAt).toEqual(expect.any(String));
  expect(store.get("routine", routine)?.content?.exercises).toMatchObject([
    {
      sets: [
        { weightKg: 60, reps: 8 },
        { weightKg: 62.5, reps: 6 },
      ],
    },
  ]);
  expect(toasts.at(-1)).toBe("Workout added to History. Push updated.");
  // The next summary starts from Update.
  expect(readSettings(store).autoUpdateRoutineValues).toBe(true);
});

it("leaves a skipped exercise off the Finish change list, and keeps it in the routine", async () => {
  const routine = createRoutine(
    store,
    "Push",
    null,
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        sets: [{ id: "b", values: { weight: "60", reps: "8" } }],
      },
      {
        id: "row",
        exercise: EXERCISES.row,
        sets: [{ id: "r", values: { weight: "50", reps: "10" } }],
      },
    ],
    { ...readSettings(store), weightUnit: "kg" },
  );
  const planned = store.get("routine", routine)?.content?.exercises as { id: string }[];
  const id = beginWorkout(store, routine);
  const bench = store
    .list("workout_exercise")
    .find((entry) => entry.content?.exerciseId === EXERCISES.bench.id);
  const set = store.list("workout_set", { parentId: bench?.id ?? "" })[0];
  if (!set) throw Error("Missing set");
  logSet(store, set.id, { weightKg: 62.5, reps: 8 });
  await act(() => root.render(h(FinishScreen)));
  await press("Update");
  expect(host.textContent).toContain("60 kg × 8 → 62.5 kg × 8");
  // The row stays as planned: it isn't listed or counted.
  expect(host.textContent).not.toContain("Barbell Row");
  expect(host.textContent).toMatch(/Push1 change(?!s)/);
  expect(host.textContent).not.toContain("skipped stay");
  await press("Save and update Push");
  await act(feedback.release);
  expect(store.get("workout", id)?.content?.endedAt).toEqual(expect.any(String));
  const saved = store.get("routine", routine)?.content?.exercises as {
    id: string;
    sets: unknown[];
  }[];
  expect(saved.map((exercise) => exercise.id)).toEqual(planned.map((exercise) => exercise.id));
  expect(saved[1]).toEqual(planned[1]);
});

it("stops a Finish save once when the routine changed after its update was turned on", async () => {
  const routine = createRoutine(
    store,
    "Push",
    null,
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        sets: [{ id: "b", values: { weight: "60", reps: "8" } }],
      },
    ],
    { ...readSettings(store), weightUnit: "kg" },
  );
  const id = beginWorkout(store, routine);
  const set = store.list("workout_set")[0];
  if (!set) throw Error("Missing set");
  logSet(store, set.id, { weightKg: 70, reps: 5 });
  await act(() => root.render(h(FinishScreen)));
  expect(offersPushUpdate()).toBe(true);
  await press("Update");
  expect(hasButton("Save and update Push")).toBe(true);
  // Edited on another device while the summary is open.
  const planned = store.get("routine", routine)?.content;
  if (!planned) throw Error("Missing routine");
  const edited = { ...planned, exercises: [] as unknown[] };
  edited.exercises = [
    ...(planned.exercises as unknown[]),
    {
      id: "added",
      exerciseId: EXERCISES.row.id,
      exerciseName: "Barbell Row",
      exerciseType: "weight_reps",
      supersetId: null,
      restSeconds: 90,
      useRepRange: false,
      sets: [],
    },
  ];
  store.put("routine", routine, edited as never);
  version++;
  await act(() => root.render(h(FinishScreen)));
  expect(offersPushUpdate()).toBe(false);
  await press("Save workout");
  await act(feedback.release);
  expect(host.textContent).toContain("The routine can’t be updated from this workout anymore.");
  expect(store.get("workout", id)?.content?.endedAt).toBeNull();
  await press("Save workout");
  await act(feedback.release);
  expect(store.get("workout", id)?.content?.endedAt).toEqual(expect.any(String));
  expect(store.get("routine", routine)?.content).toEqual(edited);
  expect(toasts.at(-1)).toBe("Workout added to History");
  // Leve switched to Keep, not the lifter: the next summary still starts from Update.
  expect(readSettings(store).autoUpdateRoutineValues).toBe(true);
});

it.each([
  ["the workout went back to the plan", "matched"],
  ["the routine changed before the summary opened", "edited"],
] as const)("saves at once with Update routines on when %s", async (_, change) => {
  saveSettings(store, { autoUpdateRoutineValues: true });
  const routine = createRoutine(
    store,
    "Push",
    null,
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        sets: [{ id: "b", values: { weight: "60", reps: "8" } }],
      },
    ],
    { ...readSettings(store), weightUnit: "kg" },
  );
  const id = beginWorkout(store, routine);
  const set = store.list("workout_set")[0];
  if (!set) throw Error("Missing set");
  logSet(store, set.id, { weightKg: 60, reps: 7 });
  const planned = store.get("routine", routine)?.content;
  if (!planned) throw Error("Missing routine");
  if (change === "edited") store.put("routine", routine, { ...planned, exercises: [] } as never);
  await act(() => root.render(h(FinishScreen)));
  expect(offersPushUpdate()).toBe(change === "matched");
  if (change === "matched") {
    updateSet(store, set.id, { reps: 8 });
    version++;
    await act(() => root.render(h(FinishScreen)));
    expect(offersPushUpdate()).toBe(false);
  }
  const before = store.get("routine", routine)?.content;
  await press("Save workout");
  await act(feedback.release);
  expect(store.get("workout", id)?.content?.endedAt).toEqual(expect.any(String));
  expect(store.get("routine", routine)?.content).toEqual(before);
  expect(toasts.at(-1)).toBe("Workout added to History");
});

it.each([
  ["turned off on the summary", true],
  ["off in Settings", false],
])("leaves the routine as it was when Finish saves with its update %s", async (_, setting) => {
  saveSettings(store, { autoUpdateRoutineValues: setting });
  const routine = createRoutine(
    store,
    "Push",
    null,
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        sets: [{ id: "b", values: { weight: "60", reps: "8" } }],
      },
    ],
    { ...readSettings(store), weightUnit: "kg" },
  );
  const planned = store.get("routine", routine)?.content;
  const id = beginWorkout(store, routine);
  const set = store.list("workout_set")[0];
  if (!set) throw Error("Missing set");
  logSet(store, set.id, { weightKg: 70, reps: 5 });
  await act(() => root.render(h(FinishScreen)));
  expect(offersPushUpdate()).toBe(true);
  expect(hasButton("Save and update Push")).toBe(setting);
  if (setting) await press("Keep");
  expect(hasButton("Save and update Push")).toBe(false);
  expect(host.textContent).toContain("Push stays as it is.");
  // VoiceOver reads the change as words, and that Keep leaves it out.
  expect(
    host.querySelector('[aria-label^="Bench Press, changed"]')?.getAttribute("aria-label"),
  ).toBe("Bench Press, changed, 60 kg by 8 to 70 kg by 5, not saved");
  await press("Save workout");
  await act(feedback.release);
  expect(store.get("workout", id)?.content?.endedAt).toEqual(expect.any(String));
  expect(store.get("routine", routine)?.content).toEqual(planned);
  expect(toasts.at(-1)).toBe("Workout added to History");
  // Keep is where the next summary starts.
  expect(readSettings(store).autoUpdateRoutineValues).toBe(false);
});

it("saves only the ticked changes, Done or not, and bundles a replaced exercise", async () => {
  const routine = createRoutine(
    store,
    "Push",
    null,
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        sets: [{ id: "b", values: { weight: "60", reps: "8" } }],
      },
      {
        id: "row",
        exercise: EXERCISES.row,
        sets: [{ id: "r", values: { weight: "50", reps: "10" } }],
      },
    ],
    { ...readSettings(store), weightUnit: "kg" },
  );
  const planned = store.get("routine", routine)?.content?.exercises as StoredPlan;
  const id = beginWorkout(store, routine);
  const [bench, row] = store
    .list("workout_exercise")
    .sort((a, b) => Number(a.content?.position) - Number(b.content?.position));
  if (!bench || !row) throw Error("Missing entries");
  replaceWorkoutExercise(store, id, row.id, EXERCISES.row.id, EXERCISES.facepull);
  const curl = addExercise(store, id, EXERCISES.curl, 60);
  for (const entry of [bench.id, row.id, curl]) {
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set) throw Error("Missing set");
    logSet(store, set.id, { weightKg: 20, reps: 12 });
  }
  await act(() => root.render(h(FinishScreen)));
  await press("Update");
  // The row and the face pull that replaced it are one change, under one tag.
  expect(host.textContent).toMatch(
    /–Barbell RowReplaced1 set · 50 kg × 10\+Face Pull1 set · 20 kg × 12\+Biceps CurlNew/,
  );
  expect(host.textContent).toMatch(/Push3 changes/);
  // No ticks until Choose.
  const box = (name: string) =>
    host.querySelector<HTMLElement>(`[role="checkbox"][aria-label^="${name}"]`);
  expect(box("Bench Press")).toBeNull();
  await press("Choose");
  await act(() => box("Bench Press")?.click());
  await act(() => box("Barbell Row")?.click());
  expect(box("Bench Press")?.getAttribute("aria-checked")).toBe("false");
  expect(host.textContent).toContain("Stays at 60 kg × 8");
  expect(host.textContent).toContain("Not added to Push");
  expect(host.textContent).toMatch(/Push1 of 3 changes/);
  // Saved straight away, without Done.
  await press("Save and update Push");
  await act(feedback.release);
  expect(store.get("workout", id)?.content?.endedAt).toEqual(expect.any(String));
  const saved = store.get("routine", routine)?.content?.exercises as StoredPlan;
  expect(saved.slice(0, 2)).toEqual(planned);
  expect(saved.map(({ exerciseId }) => exerciseId)).toEqual([
    EXERCISES.bench.id,
    EXERCISES.row.id,
    EXERCISES.curl.id,
  ]);
  expect(saved[2]?.sets).toMatchObject([{ weightKg: 20, reps: 12 }]);
});

it("unticks superset partners together and saves their superset as the routine had it", async () => {
  saveSettings(store, { autoUpdateRoutineValues: true });
  const routine = createRoutine(
    store,
    "Push",
    null,
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        supersetId: 0,
        sets: [{ id: "b", values: { weight: "60", reps: "8" } }],
      },
      {
        id: "row",
        exercise: EXERCISES.row,
        supersetId: 0,
        sets: [{ id: "r", values: { weight: "50", reps: "10" } }],
      },
      {
        id: "lateral",
        exercise: EXERCISES.lateral,
        sets: [{ id: "l", values: { weight: "8", reps: "12" } }],
      },
    ],
    { ...readSettings(store), weightUnit: "kg" },
  );
  const planned = store.get("routine", routine)?.content?.exercises as StoredPlan;
  expect(planned.map(({ supersetId }) => supersetId)).toEqual([0, 0, null]);
  const id = beginWorkout(store, routine);
  for (const set of store.list("workout_set")) logSet(store, set.id, { weightKg: 70, reps: 12 });
  await act(() => root.render(h(FinishScreen)));
  expect(host.textContent).toMatch(/Push3 changes/);
  await press("Choose");
  const box = (name: string) =>
    host.querySelector<HTMLElement>(`[role="checkbox"][aria-label^="${name}"]`);
  await act(() => box("Bench Press")?.click());
  expect(box("Barbell Row")?.getAttribute("aria-checked")).toBe("false");
  expect(box("Lateral Raise")?.getAttribute("aria-checked")).toBe("true");
  expect(host.textContent).toMatch(/Push1 of 3 changes/);
  await press("Done");
  expect(box("Bench Press")).toBeNull();
  await press("Save and update Push");
  await act(feedback.release);
  expect(store.get("workout", id)?.content?.endedAt).toEqual(expect.any(String));
  const saved = store.get("routine", routine)?.content?.exercises as StoredPlan;
  expect(saved.slice(0, 2)).toEqual(planned.slice(0, 2));
  expect(saved[2]?.sets).toMatchObject([{ weightKg: 70, reps: 12 }]);
});

it("switches to Keep when every change is unticked, and Update ticks them all again", async () => {
  saveSettings(store, { autoUpdateRoutineValues: true });
  const routine = createRoutine(
    store,
    "Push",
    null,
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        sets: [{ id: "b", values: { weight: "60", reps: "8" } }],
      },
    ],
    { ...readSettings(store), weightUnit: "kg" },
  );
  beginWorkout(store, routine);
  const set = store.list("workout_set")[0];
  if (!set) throw Error("Missing set");
  logSet(store, set.id, { weightKg: 70, reps: 5 });
  await act(() => root.render(h(FinishScreen)));
  expect(hasButton("Save and update Push")).toBe(true);
  await press("Choose");
  const box = () => host.querySelector<HTMLElement>('[role="checkbox"][aria-label^="Bench Press"]');
  await act(() => box()?.click());
  expect(hasButton("Save and update Push")).toBe(false);
  expect(host.textContent).toContain("Push stays as it is.");
  expect(box()).toBeNull();
  await press("Update");
  expect(host.textContent).toMatch(/Push1 change(?!s)/);
  expect(host.textContent).toContain("60 kg × 8 → 70 kg × 5");
});

it("cancels rest when undoing its set and keeps rest when undoing an earlier set", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  onTestFinished(() => now.mockRestore());
  const workout = beginWorkout(store);
  const entry = addExercise(store, workout, EXERCISES.bench, 90);
  addSet(store, entry);
  for (const set of store.list("workout_set", { parentId: entry }))
    updateSet(store, set.id, { reps: 8, weightKg: 40 });
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  await render();
  await press("Log set 1");
  await press("Log set 2");
  await render();
  await undoLogged(1);
  await render();
  const more = host.querySelector<HTMLButtonElement>('[aria-label="15 seconds more"]');
  if (!more) throw Error("Undoing a different set cleared the timer");
  await act(() => {
    more.click();
    more.click();
  });
  expect(host.textContent).toContain("2:00");
  await undoLogged(2);
  await render();
  expect(host.textContent).not.toContain("Skip");
});

it("folds a finished exercise to one line, opens it again, and folds it once it is finished again", async () => {
  const workout = beginWorkout(store);
  const entry = addExercise(store, workout, EXERCISES.bench, 90);
  addSet(store, entry);
  for (const set of store.list("workout_set", { parentId: entry }))
    updateSet(store, set.id, { reps: 8, weightKg: 40 });
  addExercise(store, workout, EXERCISES.squat, 90);
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  const button = (label: string) =>
    Array.from(host.querySelectorAll("button")).find(
      (el) => el.textContent === label || el.getAttribute("aria-label") === label,
    ) ?? null;
  const shown = (label: string) => {
    const found = button(label);
    return !!found && !found.closest("[hidden]");
  };
  await render();
  await press("Log set 1");
  await render();
  // Not yet finished: the card stays open.
  expect(button("Bench Press, done")).toBeNull();
  expect(shown("Undo logged set 1")).toBe(true);

  await press("Log set 2");
  await render();
  // Finished: one line with the sets and the volume, and the rows out of sight under it.
  const line = button("Bench Press, done");
  expect(line?.getAttribute("aria-expanded")).toBe("false");
  expect(line?.textContent).toContain("2 × 8 · 40 kg");
  expect(line?.textContent).toContain("640KG");
  expect(shown("Undo logged set 1")).toBe(false);
  expect(shown("Undo logged set 2")).toBe(false);
  // The next exercise stays as it was.
  expect(shown("Log set 1")).toBe(true);

  // Opened, it shows its sets until it is folded again.
  await press("Bench Press, done");
  expect(button("Bench Press, done")).toBeNull();
  expect(shown("Undo logged set 2")).toBe(true);
  await press("Fold Bench Press");
  expect(shown("Bench Press, done")).toBe(true);

  // A set undone unfolds it for good; finished again, it folds again.
  await press("Bench Press, done");
  await undoLogged(2);
  await render();
  expect(button("Bench Press, done")).toBeNull();
  expect(button("Fold Bench Press")).toBeNull();
  expect(shown("Log set 2")).toBe(true);
  await press("Log set 2");
  await render();
  expect(shown("Bench Press, done")).toBe(true);
  expect(shown("Undo logged set 2")).toBe(false);

  // Adding a set opens it for that set.
  await press("Bench Press, done");
  await press("Add set");
  await render();
  expect(button("Bench Press, done")).toBeNull();
  expect(shown("Log set 3")).toBe(true);
});

it("takes focus to the folded line after a press on the card, not after the dock", async () => {
  const workout = beginWorkout(store);
  const entry = addExercise(store, workout, EXERCISES.bench, 90);
  const [set] = store.list("workout_set", { parentId: entry });
  if (!set) throw Error("Missing set");
  updateSet(store, set.id, { reps: 8, weightKg: 40 });
  const other = addExercise(store, workout, EXERCISES.squat, 90);
  addSet(store, other);
  for (const squat of store.list("workout_set", { parentId: other }))
    updateSet(store, squat.id, { reps: 5, weightKg: 60 });
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  const line = (name: string) =>
    Array.from(host.querySelectorAll("button")).find(
      (el) => el.getAttribute("aria-label") === `${name}, done`,
    );
  await render();
  // Logged from its row, the row's control goes under the line: focus moves to the line.
  await press("Log set 1");
  await render();
  expect(line("Bench Press")).toBeDefined();
  expect(document.activeElement).toBe(line("Bench Press"));
  // Opened, focus goes to its title; folded, back to the line.
  await press("Bench Press, done");
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Bench Press");
  await press("Fold Bench Press");
  expect(document.activeElement).toBe(line("Bench Press"));
  // A set logged from its row that leaves one open, then the last from the dock: the card
  // folds, and focus stays where it was.
  // The dock shows only the rest after a set is logged.
  await press("Skip");
  await render();
  await press("Log set 1");
  await render();
  await press("Skip");
  await render();
  (document.activeElement as HTMLElement | null)?.blur();
  await press("Log set 2 of Squat");
  await render();
  expect(line("Squat")).toBeDefined();
  expect(document.activeElement).not.toBe(line("Squat"));
});

it("keeps a finished exercise open while a note on it is being written, then folds it", async () => {
  const workout = beginWorkout(store);
  const entry = addExercise(store, workout, EXERCISES.bench, 90);
  const [set] = store.list("workout_set", { parentId: entry });
  if (!set) throw Error("Missing set");
  updateSet(store, set.id, { reps: 8, weightKg: 40 });
  addExercise(store, workout, EXERCISES.squat, 90);
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  await render();
  const note = host.querySelector<HTMLInputElement>('input[aria-label="Note for Bench Press"]');
  if (!note) throw Error("Missing note field");
  await act(() => {
    note.value = "Left elbow twinged";
    note.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Log set 1");
  await render();
  // The unsaved note stays in sight, with its Save, instead of folding away under the line.
  const folded = () =>
    Array.from(host.querySelectorAll("button")).find(
      (el) => el.getAttribute("aria-label") === "Bench Press, done",
    );
  expect(folded()).toBeUndefined();
  expect(note.closest("[hidden]")).toBeNull();
  await press("Save note for bench press");
  await render();
  expect(folded()).toBeDefined();
  expect(store.list("exercise_note").map(({ content }) => content?.text)).toEqual([
    "Left elbow twinged",
  ]);
});

it("folds a finished exercise after a note on it is deleted from its edit", async () => {
  const workout = beginWorkout(store);
  const entry = addExercise(store, workout, EXERCISES.bench, 90);
  addSet(store, entry);
  for (const set of store.list("workout_set", { parentId: entry }))
    updateSet(store, set.id, { reps: 8, weightKg: 40 });
  addExercise(store, workout, EXERCISES.squat, 90);
  addExerciseNote(store, {
    exerciseId: EXERCISES.bench.id,
    workoutId: workout,
    text: "Left elbow twinged",
    pinned: false,
  });
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  const folded = () =>
    Array.from(host.querySelectorAll("button")).some(
      (el) => el.getAttribute("aria-label") === "Bench Press, done",
    );
  await render();
  await press("Log set 1");
  await render();
  // Deleted from its edit, the note leaves nothing open on the card.
  await press("Left elbow twinged");
  await press("Delete note");
  await confirmAction("Delete note");
  await render();
  expect(host.textContent).not.toContain("Left elbow twinged");
  await press("Log set 2");
  await render();
  expect(folded()).toBe(true);
});

it("folds a finished exercise whose note was deleted elsewhere while it was being edited", async () => {
  const workout = beginWorkout(store);
  const entry = addExercise(store, workout, EXERCISES.bench, 90);
  const [set] = store.list("workout_set", { parentId: entry });
  if (!set) throw Error("Missing set");
  updateSet(store, set.id, { reps: 8, weightKg: 40 });
  addExercise(store, workout, EXERCISES.squat, 90);
  const note = addExerciseNote(store, {
    exerciseId: EXERCISES.bench.id,
    workoutId: workout,
    text: "Left elbow twinged",
    pinned: false,
  });
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  const folded = () =>
    Array.from(host.querySelectorAll("button")).some(
      (el) => el.getAttribute("aria-label") === "Bench Press, done",
    );
  await render();
  await press("Left elbow twinged");
  await press("Log set 1");
  await render();
  // Still being edited: the card stays open.
  expect(folded()).toBe(false);
  // Another device deletes it.
  deleteExerciseNote(store, note);
  version++;
  await render();
  expect(folded()).toBe(true);
});

it("ignores a queued Skip from the previous set after a new rest has started", async () => {
  const workout = beginWorkout(store);
  const entry = addExercise(store, workout, EXERCISES.bench, 90);
  addSet(store, entry);
  for (const set of store.list("workout_set", { parentId: entry }))
    updateSet(store, set.id, { reps: 8 });
  await act(() => root.render(h(ActiveWorkoutScreen)));
  await press("Log set 1");
  const log = host.querySelector<HTMLButtonElement>('[aria-label="Log set 2"]');
  const skip = Array.from(host.querySelectorAll("button")).find((el) => el.textContent === "Skip");
  if (!log || !skip) throw Error("Missing controls for the next set and current rest");
  await act(() => {
    log.click();
    skip.click();
  });
  expect(host.textContent).toContain("Skip");
  await press("Skip");
  expect(host.textContent).not.toContain("Skip");
});

it.each(["remove", "move"])(
  "ends rest on both screens after a synced exercise changes owner (%s)",
  async (action) => {
    const original = store;
    const world = new World();
    try {
      const server = world.server();
      const editor = await world.phone("timer", {
        server: "s",
        account: "alice",
        transport: server.transport("alice"),
      });
      store = editor.store;
      const workout = beginWorkout(store);
      const entry = addExercise(store, workout, EXERCISES.bench, 90);
      const set = store.list("workout_set", { parentId: entry })[0];
      if (!set) throw Error("Missing first set");
      updateSet(store, set.id, { reps: 8 });
      await act(() => root.render(h(ActiveWorkoutScreen)));
      await press("Log set 1");
      await editor.sync();
      await press("Minimise workout");
      const bar = () => act(() => root.render(h(MiniPlayer)));
      await bar();
      expect(host.textContent).toContain("Rest");
      const parent = store.get("workout_exercise", entry)?.content;
      if (!parent) throw Error("Missing synced exercise");
      if (action === "remove") removeWorkoutExercise(store, workout, entry);
      else store.put("workout_exercise", entry, { ...parent, workoutId: "another-session" });
      expect(store.get("workout_set", set.id)?.content?.completedAt).toBeTruthy();
      version++;
      await bar();
      expect(host.querySelector('[aria-label="Resume Workout"]')).not.toBeNull();
      expect(host.textContent).not.toContain("Rest");
      await act(() => root.render(h(ActiveWorkoutScreen)));
      expect(host.textContent).not.toContain("Skip");
      store.put("workout_exercise", entry, parent);
      version++;
      await bar();
      expect(host.textContent).not.toContain("Rest");
      await act(() => root.render(h(ActiveWorkoutScreen)));
      expect(host.querySelector('[aria-label="Undo logged set 1"]')).not.toBeNull();
      expect(host.textContent).not.toContain("Skip");
    } finally {
      await act(() => root.render(null));
      store = original;
      await world.dispose();
    }
  },
);

it("opens a replacement workout without the previous workout’s rest countdown", async () => {
  const first = beginWorkout(store);
  const entry = addExercise(store, first, EXERCISES.bench, 90);
  const set = store.list("workout_set", { parentId: entry })[0];
  if (!set) throw Error("Missing bench set");
  updateSet(store, set.id, { reps: 8 });
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  await render();
  await press("Log set 1");
  await press("Minimise workout");
  await render();
  expect(host.textContent).toContain("Skip");
  await press("Minimise workout");
  finishWorkout(store, first, { countForRoutine: false });
  const second = beginWorkout(store);
  addExercise(store, second, EXERCISES.ohp, 30);
  await render();
  expect(host.textContent).not.toContain("Skip");
});

it("keeps rest local to the phone that checked a set and stops after a different completion syncs", async () => {
  const original = store;
  const world = new World();
  try {
    const server = world.server();
    const account = { server: "s", account: "alice", transport: server.transport("alice") };
    const editor = await world.phone("timer", account);
    const other = await world.phone("other", account);
    store = editor.store;
    const workout = beginWorkout(store);
    const entry = addExercise(store, workout, EXERCISES.bench, 90);
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set) throw Error("Missing first set");
    updateSet(store, set.id, { reps: 8 });
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    await press("Log set 1");
    await editor.sync();
    await other.sync();
    await press("Minimise workout");
    store = other.store;
    await render();
    expect(host.textContent).not.toContain("Skip");
    updateSet(other.store, set.id, { reps: 9 });
    await other.sync();
    await editor.sync();
    await press("Minimise workout");
    store = editor.store;
    await render();
    expect(host.textContent).toContain("Skip");
    const completed = other.store.get("workout_set", set.id)?.content?.completedAt;
    if (typeof completed !== "string") throw Error("Missing synced completion time");
    updateSet(other.store, set.id, {
      completedAt: new Date(Date.parse(completed) + 1000).toISOString(),
    });
    await other.sync();
    await editor.sync();
    version++;
    await render();
    expect(host.querySelector('[aria-label="Undo logged set 1"]')).not.toBeNull();
    expect(host.textContent).not.toContain("Skip");
  } finally {
    await act(() => root.render(null));
    store = original;
    await world.dispose();
  }
});

it("changes rest for one exercise from its card and restores the interval on reopen", async () => {
  const workout = beginWorkout(store);
  const bench = addExercise(store, workout, EXERCISES.bench, 90);
  const plank = addExercise(store, workout, EXERCISES.plank, 30);
  const first = store.list("workout_set", { parentId: plank })[0];
  const neighbour = store.list("workout_set", { parentId: bench })[0];
  if (!first || !neighbour) throw Error("Missing sets");
  updateSet(store, first.id, { durationSeconds: 30 });
  updateSet(store, addSet(store, plank), { durationSeconds: 45 });
  updateSet(store, neighbour.id, { reps: 8, weightKg: 20 });
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  onTestFinished(() => now.mockRestore());
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  const typeRest = async (digits: string) => {
    await press("Type");
    for (const key of digits) await pressKey(key);
  };
  await render();
  await press("Rest 0:30 for Plank. Change it");
  expect(host.querySelector('[aria-label="Set rest to 0:30"]')).not.toBeNull();
  // A typed time past the longest rest an exercise can have stops at that hour.
  await typeRest("6100");
  expect(host.querySelector('[aria-label="Set rest to 1:00:00"]')).not.toBeNull();
  await press("Cancel");
  expect(store.get("workout_exercise", plank)?.content?.restSeconds).toBe(30);
  await press("Rest 0:30 for Plank. Change it");
  await typeRest("115");
  await press("Set rest to 1:15");
  expect(store.get("workout_exercise", plank)?.content?.restSeconds).toBe(75);
  expect(store.get("workout_exercise", bench)?.content?.restSeconds).toBe(90);
  await act(() => root.render(null));
  await render();
  expect(host.querySelector('[aria-label="Rest 1:15 for Plank. Change it"]')).not.toBeNull();
  // The plank's first set, under the bench's.
  await press("Log set 1", 1);
  expect(host.textContent).toContain("1:15");
  await press("Rest 1:15 for Plank. Change it");
  await typeRest("0");
  await press("Set rest to Off");
  expect(store.get("workout_exercise", plank)?.content?.restSeconds).toBe(0);
  await render();
  await press("Log set 2");
  expect(host.textContent).not.toContain("Skip");
  expect(
    store.list("workout_set", { parentId: plank }).every((set) => set.content?.completedAt),
  ).toBe(true);
  await press("Log set 1");
  expect(host.textContent).toContain("1:30");
  await press("Skip");
});

it("drops an unfinished entry when undoing a set logged while the workout was minimised", async () => {
  const workout = beginWorkout(store);
  const entry = addExercise(store, workout, EXERCISES.bench, 0);
  const [set] = store.list("workout_set", { parentId: entry });
  if (!set) throw Error("Missing bench set");
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  await render();
  await typeInto("kg for set 1", "70");
  await press("Minimise workout");
  change((db) => logSet(db, set.id, { weightKg: 80, reps: 8 }), "active-workout");
  await render();
  await undoLogged(1);
  await render();
  // Not the 70 typed before: the stored 80 is suggested.
  expect(fieldText("kg for set 1")).toBe("80");
  await press("Log set 1");
  expect(store.get("workout_set", set.id)?.content?.weightKg).toBe(80);
});

it("keeps unfinished inputs private to each open device copy of the same workout", async () => {
  const original = store;
  const workout = beginWorkout(original);
  addExercise(original, workout, EXERCISES.bench, 0);
  const other = await openDeviceStore({
    engine: createSqlJsEngine(sql),
    path: "/second.db",
    appVersion: "test",
  });
  const open = async (device: DeviceStore) => {
    await act(() => root.render(null));
    store = device;
    await act(() => root.render(h(ActiveWorkoutScreen)));
  };
  try {
    for (const kind of ["workout", "workout_exercise", "workout_set"]) {
      for (const row of original.list(kind)) {
        if (row.content) other.put(kind, row.id, row.content);
      }
    }
    await open(original);
    await typeInto("kg for set 1", "72.5");
    await open(other);
    expect(fieldText("kg for set 1")).toBe("–");
    await typeInto("kg for set 1", "58");
    await open(original);
    expect(fieldText("kg for set 1")).toBe("72.5");
    await open(other);
    expect(fieldText("kg for set 1")).toBe("58");
  } finally {
    await act(() => root.render(null));
    store = original;
    other.close();
  }
});

it.each(["completed", "conflict"] as const)(
  "lets editable sets switch distance units after another set becomes %s while minimised",
  async (state) => {
    const original = store;
    const world = new World();
    try {
      const server = world.server();
      const account = { server: "s", account: "alice", transport: server.transport("alice") };
      const editor = await world.phone("editor", account);
      const other = await world.phone("other", account);
      store = editor.store;
      const workout = beginWorkout(store);
      const entry = addExercise(
        store,
        workout,
        { id: "qa-run", name: "Run", type: "distance_duration" },
        0,
      );
      const first = store.list("workout_set", { parentId: entry })[0];
      if (!first) throw Error("Missing first set");
      addSet(store, entry);
      await editor.sync();
      await other.sync();
      const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
      await render();
      await typeInto("km for set 1", "0.");
      await press("Done typing");
      await press("Distance in km. Switch to m");
      expect(host.textContent).toContain("Finish entering the distance");
      await press("Minimise workout");
      if (state === "completed") {
        logSet(other.store, first.id, { distanceMeters: 450, durationSeconds: 75 });
      } else {
        updateSet(store, first.id, { distanceMeters: 400 });
        updateSet(other.store, first.id, { distanceMeters: 450 });
      }
      await other.sync();
      await editor.sync();
      version++;
      await render();
      if (state === "completed")
        expect(store.get("workout_set", first.id)?.content?.completedAt).toEqual(
          expect.any(String),
        );
      else expect(store.get("workout_set", first.id)?.status).toBe("conflict");
      // The unfinished distance went with the set's completion or review.
      expect(fieldText("km for set 1")).not.toBe("0.");
      await press("Distance in km. Switch to m");
      expect(fieldText("m for set 2")).not.toBeNull();
      expect(host.textContent).not.toContain("Finish entering the distance");
    } finally {
      await act(() => root.render(null));
      store = original;
      await world.dispose();
    }
  },
);

it("restores the chosen distance unit and unfinished text only for the minimised workout", async () => {
  const run: BuiltInExercise = { id: "qa-run", name: "Run", type: "distance_duration" };
  saveSettings(store, { distanceUnit: "km", shortDistanceUnit: "m" });
  const workout = beginWorkout(store);
  const entry = addExercise(store, workout, run, 0);
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  await render();
  await press("Distance in km. Switch to m");
  await typeInto("m for set 1", "450.");
  await press("Minimise workout");
  await render();
  expect(fieldText("m for set 1")).toBe("450.");
  expect(store.list("workout_set", { parentId: entry })[0]?.content).toMatchObject({
    distanceMeters: null,
    completedAt: null,
  });
  change((db) => {
    discardWorkout(db, workout);
    addExercise(db, beginWorkout(db), run, 0);
  }, "active-workout");
  await render();
  expect(fieldText("km for set 1")).toBe("–");
  expect(host.querySelector('[aria-label="m for set 1"]')).toBeNull();
});

it("keeps the weight typed in an unfinished set when synced preferences switch units", async () => {
  const workout = beginWorkout(store);
  const entry = addExercise(store, workout, EXERCISES.bench, 0);
  addSet(store, entry);
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  const enter = typeInto;
  await render();
  await enter("kg for set 1", "40,125");
  await enter("kg for set 2", "50");
  await press("Minimise workout");
  expect(fieldText("kg for set 1")).toBeNull();
  expect(
    store.list("workout_set", { parentId: entry }).map((row) => row.content?.weightKg),
  ).toEqual([null, null]);
  change((db) => saveSettings(db, { weightUnit: "lbs" }));
  await render();
  expect(fieldText("lbs for set 1")).toBe("88.46");
  await enter("reps for set 1", "8");
  await press("Log set 1");
  expect(readWorkoutTree(store, workout)?.entries[0]?.sets[0]?.content).toMatchObject({
    weightKg: 40.125,
    reps: 8,
  });
  // The second set is edited in pounds, then logged after switching back to kilograms.
  await enter("lbs for set 2", "100");
  change((db) => saveSettings(db, { weightUnit: "kg" }));
  await render();
  expect(fieldText("kg for set 2")).toBe("45.36");
  await enter("reps for set 2", "6");
  await press("Log set 2");
  expect(readWorkoutTree(store, workout)?.entries[0]?.sets[1]?.content).toMatchObject({
    weightKg: 45.359,
    reps: 6,
  });
});

it("uses a corrected previous set while the current workout stays open", async () => {
  const past = beginWorkout(store);
  const oldEntry = addExercise(store, past, EXERCISES.bench, 0);
  const [oldSet] = store.list("workout_set", { parentId: oldEntry });
  if (!oldSet) throw Error("Missing previous bench set");
  logSet(store, oldSet.id, { weightKg: 80, reps: 8 });
  finishWorkout(store, past, { countForRoutine: false });
  const current = beginWorkout(store);
  const entry = addExercise(store, current, EXERCISES.bench, 0);
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  await render();
  expect(host.textContent).toContain("80 × 8");

  change((db) => updateSet(db, oldSet.id, { weightKg: 75, reps: 9 }));
  await render();
  expect(host.textContent).toContain("75 × 9");
  const list = vi.spyOn(store, "list");
  await press("Log set 1");
  await render();
  expect(store.list("workout_set", { parentId: entry })[0]?.content).toMatchObject({
    weightKg: 75,
    reps: 9,
  });
  expect(
    list.mock.calls.filter(
      ([kind, options]) => kind === "workout_set" && !options?.parentId && !options?.parentIds,
    ),
  ).toHaveLength(0);
});

it("hints a routine weight only where no weight was logged last time", async () => {
  const past = beginWorkout(store);
  const priorEntry = addExercise(store, past, EXERCISES.bench, 0);
  const priorSet = store.list("workout_set", { parentId: priorEntry })[0];
  if (!priorSet) throw Error("Missing previous set");
  logSet(store, priorSet.id, { weightKg: 92.5, reps: 6 });
  finishWorkout(store, past, { countForRoutine: false });
  const routine = createRoutine(
    store,
    "Light day",
    null,
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        useRepRange: true,
        sets: [
          { id: "work", values: { weight: "40", repRangeMin: "8", repRangeMax: "10" } },
          { id: "unloaded", values: { weight: "0", repRangeMin: "10", repRangeMax: "12" } },
        ],
      },
    ],
    readSettings(store),
  );
  const workout = beginWorkout(store, routine);
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  await render();
  expect(host.textContent).toContain("92.5 × 6");
  // Last time's 92.5 kg leads set 1; set 2 has no history, so its routine weight still shows.
  expect(fieldTarget("kg for set 1")).toBeNull();
  expect(fieldTarget("reps for set 1")).toBe("8–10");
  expect(fieldTarget("kg for set 2")).toBe("0");
  expect(fieldTarget("reps for set 2")).toBe("10–12");
  expect(fieldText("reps for set 2")).toBe("10");
  // The dock follows the same rule for the set it logs next.
  expect(field("Type weight")?.textContent).toMatch(/^92\.5kg/);
  expect(field("Type weight")?.textContent).not.toContain("·");
  expect(field("Type reps")?.textContent).toBe("6reps · 8–10");
  await act(() => saveShowTargets(false));
  expect(fieldTarget("kg for set 1")).toBeNull();
  expect(fieldTarget("reps for set 1")).toBeNull();
  expect(fieldText("kg for set 1")).toBe("92.5");
  expect(fieldText("reps for set 1")).toBe("6");
  expect(fieldText("kg for set 2")).toBe("0");
  expect(host.textContent).not.toMatch(/\bTarget\b/);
  await act(() => saveShowTargets(true));
  change((db) => saveSettings(db, { weightUnit: "lbs" }));
  await render();
  expect(fieldTarget("lbs for set 1")).toBeNull();
  expect(fieldTarget("lbs for set 2")).toBe("0");
  expect(fieldTarget("reps for set 1")).toBe("8–10");
  await press("Log set 1");
  await render();
  expect(readWorkoutTree(store, workout)?.entries[0]?.sets[0]?.content).toMatchObject({
    weightKg: 92.5,
    reps: 6,
  });
  expect(fieldTarget("lbs for set 1")).toBeNull();
  expect(fieldTarget("lbs for set 2")).toBe("0");
  expect(field("Type weight")?.textContent).toMatch(/lbs · 0$/);
});

it("keeps previous running values and the next set’s planned duration in the fields", async () => {
  const run: BuiltInExercise = { id: "run", name: "Run", type: "distance_duration" };
  const past = beginWorkout(store);
  const entry = addExercise(store, past, run, 0);
  const first = store.list("workout_set", { parentId: entry })[0];
  if (!first) throw Error("Missing previous run");
  logSet(store, first.id, { distanceMeters: 2000, durationSeconds: 900 });
  finishWorkout(store, past, { countForRoutine: false });
  saveSettings(store, { distanceUnit: "km", shortDistanceUnit: "m" });
  const routine = createRoutine(
    store,
    "Intervals",
    null,
    [
      {
        id: "run",
        exercise: run,
        sets: [
          { id: "work", values: { distance: "1.2", duration: "5:30" } },
          { id: "recovery", values: { duration: "1:37" } },
        ],
      },
    ],
    readSettings(store),
  );
  const workout = beginWorkout(store, routine);
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  await render();
  expect(fieldTarget("km for set 1")).toBe("1.2");
  expect(fieldTarget("time for set 1")).toBe("5:30");
  expect(fieldTarget("time for set 2")).toBe("1:37");
  await press("Distance in km. Switch to m");
  expect(fieldTarget("m for set 1")).toBe("1200");
  await press("Log set 1");
  await render();
  expect(readWorkoutTree(store, workout)?.entries[0]?.sets[0]?.content).toMatchObject({
    distanceMeters: 2000,
    durationSeconds: 900,
  });
  expect(fieldTarget("time for set 2")).toBe("1:37");
  expect(fieldTarget("m for set 1")).toBe("1200");
});

it.each([
  ["steps_duration", "12", 85, 85],
  ["floors_duration", "1", 0, 0],
  ["steps_duration", "12", null, 12],
] as const)(
  "shows the planned count and reuses the last logged count for %s",
  async (type, count, previousCount, expectedCount) => {
    const exercise = { id: type, name: "Climb", type };
    const previous = beginWorkout(store);
    const entry = addExercise(store, previous, exercise, 0);
    const first = store.list("workout_set", { parentId: entry })[0];
    if (!first) throw Error("Missing previous climb");
    logSet(store, first.id, { count: previousCount, durationSeconds: 70 });
    finishWorkout(store, previous, { countForRoutine: false });
    const routine = createRoutine(
      store,
      "Climb",
      null,
      [
        {
          id: "climb",
          exercise,
          sets: [{ id: "work", values: { count, duration: "30" } }],
        },
      ],
      readSettings(store),
    );
    const workout = beginWorkout(store, routine);
    await act(() => root.render(h(ActiveWorkoutScreen)));
    expect(fieldTarget("count for set 1")).toBe(count);
    expect(fieldTarget("time for set 1")).toBe("0:30");
    expect(host.textContent).toContain(`${previousCount ?? "–"} × 1:10`);
    expect(fieldText("count for set 1")).toBe(String(expectedCount));
    await press("Log set 1");
    expect(readWorkoutTree(store, workout)?.entries[0]?.sets[0]?.content).toMatchObject({
      count: expectedCount,
      durationSeconds: 70,
    });
  },
);

it.each([
  { completed: true, countForRoutine: true, movedPreviously: false, weightKg: 50, reps: 12 },
  { completed: true, countForRoutine: true, movedPreviously: true, weightKg: 50, reps: 12 },
  { completed: true, countForRoutine: false, movedPreviously: true, weightKg: 50, reps: 12 },
  { completed: false, countForRoutine: true, movedPreviously: true, weightKg: 40, reps: 8 },
])(
  "keeps previous loads with reordered routine exercises (completed=$completed, credited=$countForRoutine, previously moved=$movedPreviously)",
  async ({ completed, countForRoutine, movedPreviously, weightKg, reps }) => {
    const routine = createRoutine(
      store,
      "Bench twice",
      null,
      ["heavy", "light"].map((id) => ({
        id,
        exercise: EXERCISES.bench,
        sets: [{ id: `${id}-set`, values: { weight: "40", reps: "8" } }],
      })),
      readSettings(store),
    );
    const earlier = beginWorkout(store, routine);
    const priorEntries = readWorkoutTree(store, earlier)?.entries;
    const heavy = priorEntries?.[0]?.sets[0];
    const lightEntry = priorEntries?.[1];
    const light = lightEntry?.sets[0];
    if (!heavy || !lightEntry || !light) throw Error("Expected two planned bench sets");
    if (movedPreviously) moveWorkoutExercise(store, earlier, lightEntry.entry.id, -1);
    logSet(store, heavy.id, { weightKg: 85, reps: 4 });
    if (completed) logSet(store, light.id, { weightKg: 50, reps: 12 });
    finishWorkout(store, earlier, { countForRoutine });
    const current = beginWorkout(store, routine);
    const secondEntry = readWorkoutTree(store, current)?.entries[1];
    if (!secondEntry) throw Error("Missing second planned bench");
    moveWorkoutExercise(store, current, secondEntry.entry.id, -1);
    await act(() => root.render(h(ActiveWorkoutScreen)));
    await press("Log set 1");
    const recorded = readWorkoutTree(store, current)?.entries[0];
    expect(recorded?.entry.id).toBe(secondEntry.entry.id);
    expect(recorded?.sets[0]?.content).toMatchObject({ weightKg, reps });
    if (completed) expect(host.textContent).toContain("50 × 12");
    expect(host.textContent).toContain("85 × 4");
  },
);

it("omits the planned effort caption and logs effort only when entered", async () => {
  const plan = writePlan(
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        sets: [
          { id: "first", values: { reps: "8", weight: "40" } },
          { id: "second", values: { reps: "6", weight: "42" } },
        ],
      },
      {
        id: "plank",
        exercise: EXERCISES.plank,
        sets: [{ id: "hold", values: { duration: "30" } }],
      },
    ],
    readSettings(store),
  );
  const effortBySet: Record<string, number> = { first: 7.5, second: 8, hold: 9 };
  const routine = {
    title: "Effort targets",
    folderId: null,
    position: 1,
    exercises: plan.map((entry) => ({
      ...entry,
      restSeconds: 0,
      sets: entry.sets.map((set) => ({ ...set, rpe: effortBySet[set.id] ?? null })),
    })),
  };
  store.put("routine", "effort", routine);
  const workout = beginWorkout(store, "effort");
  store.put("routine", "effort", { ...routine, exercises: [] });
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  await render();
  expect(fieldTarget("RPE for set 1")).toBe("7.5");
  expect(fieldTarget("RPE for set 2")).toBe("8");
  expect(field("RPE for set 1")?.textContent).toBe("–7.5");
  await press("Log set 1");
  await render();
  expect(fieldTarget("RPE for set 1")).toBe("7.5");
  expect(fieldTarget("RPE for set 2")).toBe("8");
  const completed = readWorkoutTree(store, workout)?.entries[0]?.sets[0]?.content;
  expect(completed?.completedAt).toEqual(expect.any(String));
  expect(completed?.rpe).toBeNull();
  expect(completed?.repsInReserve ?? null).toBeNull();
});

it("keeps the original effort scale and numbers in a running workout and in history", async () => {
  saveSettings(store, { trackRepsInReserve: true });
  const routineId = createRoutine(
    store,
    "Push A",
    null,
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        restSecondsText: "0",
        sets: [
          { id: "work1", values: { reps: "10" }, effortText: "2" },
          { id: "work2", values: { reps: "10" }, effortText: "2" },
        ],
      },
    ],
    readSettings(store),
    "rir",
  );
  const originalId = beginWorkout(store, routineId);
  const saved = store.get("routine", routineId)?.content;
  if (!saved) throw Error("Missing routine");
  // Change the routine while its RIR workout is already running.
  const exercises = writePlan(
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        restSecondsText: "60",
        sets: [{ id: "work1", values: { reps: "10" }, effortText: "8.5" }],
      },
    ],
    readSettings(store),
    "rpe",
  );
  store.put("routine", routineId, { ...saved, effortScale: "rpe", exercises });
  const live = () => act(() => root.render(h(ActiveWorkoutScreen)));
  await live();
  expect(fieldTarget("reps in reserve for set 1")).toBe("2");
  await press("Log set 1");
  await press("1 reps in reserve");
  await press("Log set 2");
  await press("2 reps in reserve");
  const original = readWorkoutTree(store, originalId);
  expect(original?.workout.content.initialPlan?.effortScale).toBe("rir");
  expect(
    original?.entries[0]?.sets.map(({ content }) => [content.repsInReserve, content.rpe]),
  ).toEqual([
    [1, null],
    [2, null],
  ]);
  const nextId = change((db) => {
    finishWorkout(db, originalId, { countForRoutine: false });
    return beginWorkout(db, routineId);
  });
  await live();
  expect(field("reps in reserve for set 1")).toBeNull();
  expect(fieldTarget("RPE for set 1")).toBe("8.5");
  await press("Log set 1");
  expect(field("Skip rest")).not.toBeNull();
  expect(field("Skip, no RPE for set 1")).not.toBeNull();
  expect(readWorkoutTree(store, nextId)?.entries[0]?.sets[0]?.content.rpe).toBeNull();
  await press("RPE 8.5");
  expect(readWorkoutTree(store, nextId)?.entries[0]?.sets[0]?.content.rpe).toBe(8.5);
  finishWorkout(store, nextId, { countForRoutine: false });
  detailId = originalId;
  await act(() => root.render(h(WorkoutDetailScreen)));
  expect(host.textContent).toContain("RIR");
  expect(host.textContent).not.toContain("RPE");
  await press("Edit set 2");
  expect(host.querySelector<HTMLInputElement>('input[aria-label="Reps in reserve"]')?.value).toBe(
    "2",
  );
  await act(() => root.render(null));
  detailId = nextId;
  await act(() => root.render(h(WorkoutDetailScreen)));
  expect(host.textContent).toContain("RPE");
  expect(host.textContent).not.toContain("RIR");
  expect(host.textContent).toContain("8.5");
});

it("shows planned effort in the dock and can record actual effort with captions off", async () => {
  const routine = createRoutine(
    store,
    "Push",
    null,
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        restSecondsText: "0",
        sets: [
          { id: "work", values: { reps: "8" }, effortText: "8.5" },
          { id: "next", values: { reps: "8" }, effortText: "7.5" },
        ],
      },
    ],
    readSettings(store),
    "rpe",
  );
  const workout = beginWorkout(store, routine);
  await act(() => root.render(h(ActiveWorkoutScreen)));
  expect(field("RPE in dock")?.textContent).toBe("RPE–8.5");
  expect(field("RPE 8.5")).toBeNull();
  await press("RPE in dock");
  await press("RPE 7.5");
  expect(readWorkoutTree(store, workout)?.entries[0]?.sets[0]?.content.rpe).toBe(7.5);
  expect(field("Log set 1 of Bench Press")).not.toBeNull();
  await press("RPE in dock");
  await press("Clear effort");
  await press("reps for set 2");
  await press("Done typing");
  expect(field("RPE in dock")?.textContent).toBe("RPE–7.5");
  await act(() => saveShowTargets(false));
  expect(field("RPE in dock")).toBeNull();
  await press("Log set 1");
  expect(readWorkoutTree(store, workout)?.entries[0]?.sets[0]?.content.rpe).toBeNull();
  expect(field("RPE for set 1")).toBeNull();
  expect(field("RPE 8.5")).toBeNull();
  await press("Edit set 1");
  await press("Edit RPE");
  await press("RPE 8.5");
  expect(readWorkoutTree(store, workout)?.entries[0]?.sets[0]?.content.rpe).toBe(8.5);
  expect(fieldText("RPE for set 1")).toBe("8.5");
});

it("records RPE 6 or less on the pad that 6− opens, in half steps from 1 to 10", async () => {
  const routine = createRoutine(
    store,
    "Easy",
    null,
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        restSecondsText: "0",
        sets: [
          { id: "light", values: { reps: "8" }, effortText: "4.5" },
          { id: "next", values: { reps: "8" }, effortText: "6" },
        ],
      },
    ],
    readSettings(store),
    "rpe",
  );
  saveSettings(store, { trackRepsInReserve: true });
  const workout = beginWorkout(store, routine);
  const rpe = () => readWorkoutTree(store, workout)?.entries[0]?.sets[0]?.content.rpe;
  await act(() => root.render(h(ActiveWorkoutScreen)));
  expect(fieldTarget("RPE for set 1")).toBe("4.5");
  await press("Log set 1");
  // The strip offers 6− in place of a plain 6, and nothing below it.
  expect(field("RPE 6")).toBeNull();
  expect(field("RPE 5")).toBeNull();
  await press("6 or less: opens the number pad");
  // The pad opens on 6, takes a decimal point, and records only on Done.
  expect(fieldText("RPE for set 1")).toBe("6");
  expect(field("Decimal point")).not.toBeNull();
  expect(rpe()).toBeNull();
  // 0 isn't an RPE, and only halves follow the point: 4.3 is refused, 4.5 kept.
  await pressKey("0");
  expect(fieldText("RPE for set 1")).toBe("6");
  await pressKey("4");
  await pressKey("Decimal point");
  await pressKey("3");
  await pressKey("5");
  expect(fieldText("RPE for set 1")).toBe("4.5");
  await press("Done");
  expect(rpe()).toBe(4.5);
  // It reopens on the logged value; steps go by half and stop at 1.
  await press("RPE for set 1");
  await press("6 or less: opens the number pad");
  expect(fieldText("RPE for set 1")).toBe("4.5");
  for (let i = 0; i < 9; i++) await press("Step down 0.5");
  expect(fieldText("RPE for set 1")).toBe("1");
  await press("Step up 0.5");
  await press("Done");
  expect(rpe()).toBe(1.5);
  // Values the strip already offers are still picked directly.
  await press("RPE for set 1");
  await press("RPE 7.5");
  expect(rpe()).toBe(7.5);
});

it("shows a legacy RPE target beside the actual RIR without reinterpreting either", async () => {
  const routine = createRoutine(
    store,
    "Previous build",
    null,
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        sets: [{ id: "work", values: { reps: "8" }, effortText: "8.5" }],
      },
    ],
    readSettings(store),
    "rpe",
  );
  const workout = beginWorkout(store, routine);
  const record = store.get("workout", workout)?.content;
  const plan = record?.initialPlan;
  if (!record || !plan || typeof plan !== "object" || !("effortScale" in plan))
    throw Error("Missing original plan");
  const { effortScale: _scale, ...legacyPlan } = plan;
  store.put("workout", workout, { ...record, initialPlan: legacyPlan });
  const logged = readWorkoutTree(store, workout)?.entries[0]?.sets[0];
  if (!logged) throw Error("Missing legacy set");
  logSet(store, logged.id, { reps: 8, repsInReserve: 1 });
  await act(() => root.render(h(ActiveWorkoutScreen)));
  expect(fieldText("reps in reserve for set 1")).toBe("1");
  expect(fieldTarget("reps in reserve for set 1")).toBe("RPE 8.5");
});

it("shows the original scale of each logged effort in an older running workout", async () => {
  const workout = beginWorkout(store);
  const entry = addExercise(store, workout, EXERCISES.bench, 0);
  const first = readWorkoutTree(store, workout)?.entries[0]?.sets[0];
  if (!first) throw Error("Missing legacy set");
  const second = addSet(store, entry);
  logSet(store, first.id, { reps: 8, rpe: 8.5 });
  logSet(store, second, { reps: 8, repsInReserve: 0, rpe: 8 });
  await act(() => root.render(h(ActiveWorkoutScreen)));
  expect(fieldText("RPE for set 1")).toBe("RPE 8.5");
  expect(field("reps in reserve for set 2")?.textContent).toBe("RIR 0RPE 8");
  await press("RPE for set 1");
  await press("RPE 9");
  expect(readWorkoutTree(store, workout)?.entries[0]?.sets[0]?.content.rpe).toBe(9);
  expect(fieldText("RPE for set 1")).toBe("RPE 9");
});

it("shows a factual top-of-range cue only after the original working sets all qualify", async () => {
  const routine = createRoutine(
    store,
    "Range day",
    null,
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        restSecondsText: "0",
        useRepRange: true,
        sets: [
          { id: "warmup", type: "warmup", values: { reps: "5" } },
          { id: "work1", values: { repRangeMin: "8", repRangeMax: "12" } },
          { id: "work2", type: "failure", values: { repRangeMin: "15", repRangeMax: "15" } },
          { id: "drop", type: "drop", values: { repRangeMin: "8", repRangeMax: "12" } },
        ],
      },
    ],
    readSettings(store),
  );
  const workout = beginWorkout(store, routine);
  const tree = readWorkoutTree(store, workout);
  const [entry] = tree?.entries ?? [];
  const [, first, second] = entry?.sets ?? [];
  if (!entry || !first || !second) throw Error("Missing planned work");
  logSet(store, first.id, { reps: 12 });
  logSet(store, second.id, { reps: 14 });
  const extra = addSet(store, entry.entry.id);
  logSet(store, extra, { reps: 20 });
  const live = () => act(() => root.render(h(ActiveWorkoutScreen)));
  await live();
  expect(host.textContent).not.toContain("Top of range");
  change((db) => updateSet(db, second.id, { reps: 15 }), "active-workout");
  await live();
  expect(host.textContent).toContain("Top of range in all 2 sets");
  change((db) => {
    finishWorkout(db, workout, { countForRoutine: false });
    beginWorkout(db, routine);
  });
  await live();
  expect(host.textContent).toContain("Last time · Top of range in all 2 sets");
  store.applyPushResults(
    store.prepareSubmissions("1.0").map(({ submission }, i) => ({
      submissionId: submission.submissionId,
      status: "accepted",
      revision: i + 1,
    })),
  );
  const synced = store.get("workout_set", second.id)?.server?.content;
  if (!synced) throw Error("Missing acknowledged set");
  updateSet(store, second.id, { reps: 16 });
  store.applyPull(
    [
      {
        kind: "workout_set",
        id: second.id,
        state: "live",
        revision: 50,
        content: { ...synced, reps: 14 },
      },
    ],
    50,
  );
  expect(store.get("workout_set", second.id)?.status).toBe("conflict");
  historyVersion += 1;
  await live();
  expect(host.textContent).not.toContain("Last time · Top of range");
  store.resetForServerRestore();
  store.completeRestore();
  expect(store.get("workout_set", second.id)).toMatchObject({ status: "conflict", server: null });
  historyVersion += 1;
  await live();
  expect(field("Log set 1")).not.toBeNull();
  expect(host.textContent).not.toContain("Last time · Top of range");
});

it("shows an exercise's pinned notes and saves an additional note on that exercise only", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date("2026-03-04T09:00:00.000Z"));
  const pinned = (id: string, text: string, createdAt: string) => {
    const content = {
      exerciseId: EXERCISES.bench.id,
      workoutId: null,
      pinned: true,
      text,
      createdAt,
      agent: null,
    };
    store.put("exercise_note", id, content);
    return { id, ...content };
  };
  const cue = pinned("cue", "Pause on the chest", "2026-03-04T08:00:00.000Z");
  const setup = pinned("setup", "Plant both feet", "2026-03-04T08:01:00.000Z");
  const plan = writePlan(
    [{ id: "planned", exercise: EXERCISES.bench, sets: [{ id: "s", values: { reps: "8" } }] }],
    readSettings(store),
  );
  const template = {
    title: "Strength",
    effortScale: null,
    position: 1,
    folderId: null,
    exercises: plan,
  };
  store.put("routine", "template", template);
  const workout = beginWorkout(store, "template");
  const entry = store.list("workout_exercise", { parentId: workout })[0];
  if (!entry?.content) throw Error("Missing planned exercise");
  addExercise(store, workout, EXERCISES.squat, 0);
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  await render();
  const lines = () =>
    [...host.querySelectorAll("button")]
      .map((button) => button.getAttribute("aria-label") ?? "")
      .filter((label) => /chest|feet|grip|hooks/.test(label));
  // Both pinned notes are always on the card, each on a line of its own; the squat has none,
  // only the field to write one.
  expect(lines()).toEqual(["Pinned. Pause on the chest", "Pinned. Plant both feet"]);
  expect(host.querySelector('input[aria-label="Note for Squat"]')).not.toBeNull();
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Note for Bench Press"]');
  if (!input) throw Error("Missing exercise note input");
  await act(() => {
    input.value = "  Narrower grip  ";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(
    host.querySelector('[aria-label="Pin to Bench Press"]')?.getAttribute("aria-checked"),
  ).toBe("false");
  // A dialog opened and closed over the card leaves the draft as it was.
  const rest = host.querySelector(
    'button[aria-label^="Rest "][aria-label$=" for Bench Press. Change it"]',
  );
  if (!(rest instanceof HTMLButtonElement)) throw Error("Missing exercise rest action");
  await act(() => rest.click());
  await press("Cancel");
  expect(
    host.querySelector<HTMLInputElement>('input[aria-label="Note for Bench Press"]')?.value,
  ).toBe("  Narrower grip  ");
  vi.setSystemTime(new Date("2026-03-04T09:10:00.000Z"));
  // Written on another device while the draft was open.
  const addedElsewhere = {
    exerciseId: EXERCISES.bench.id,
    workoutId: workout,
    pinned: false,
    text: "Move the hooks",
    createdAt: "2026-03-04T09:05:00.000Z",
    agent: null,
  };
  store.put("exercise_note", "parallel", addedElsewhere);
  await press("Save note for bench press");
  await render();
  expect(
    host.querySelector<HTMLInputElement>('input[aria-label="Note for Bench Press"]')?.value,
  ).toBe("");
  expect(lines()).toEqual([
    "Pinned. Pause on the chest",
    "Pinned. Plant both feet",
    "Move the hooks",
    "Narrower grip",
  ]);
  const added = {
    id: expect.any(String),
    exerciseId: EXERCISES.bench.id,
    workoutId: workout,
    pinned: false,
    text: "Narrower grip",
    createdAt: "2026-03-04T09:10:00.000Z",
    agent: null,
  };
  const notes = () =>
    store
      .list("exercise_note")
      .sort((a, b) => String(a.content?.createdAt).localeCompare(String(b.content?.createdAt)))
      .map(({ id, content }) => ({ id, ...content }));
  expect(notes()).toEqual([cue, setup, { id: "parallel", ...addedElsewhere }, added]);
  expect(store.get("routine", "template")?.content).toEqual(template);
  const first = store.list("workout_set", { parentId: entry.id })[0];
  if (!first) throw Error("Missing set");
  logSet(store, first.id, { weightKg: 60, reps: 8 });
  vi.setSystemTime(new Date("2026-03-04T10:00:00.000Z"));
  finishWorkout(store, workout, { countForRoutine: false });
  vi.setSystemTime(new Date("2026-03-05T09:00:00.000Z"));
  const next = beginWorkout(store, "template");
  // The pinned notes come back every time, and the other two once, in the next workout.
  expect(workoutExerciseNotes(store, next).get(EXERCISES.bench.id)).toEqual({
    pinned: [cue, setup],
    lastTime: [added, { id: "parallel", ...addedElsewhere }],
    today: [],
  });
  expect(notes()).toHaveLength(4);
});

it("adds a missed set from a finished workout without changing its timeline or any other logged set", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date("2023-06-01T12:00:00Z"));
  const routine = createRoutine(
    store,
    "Strength",
    null,
    [
      { id: "press", exercise: EXERCISES.bench, sets: [{ id: "a", values: { reps: "8" } }] },
      { id: "hold", exercise: EXERCISES.plank, sets: [{ id: "b", values: { duration: "0:25" } }] },
    ],
    readSettings(store),
  );
  const template = store.get("routine", routine);
  detailId = beginWorkout(store, routine);
  const [bench, plank] = store
    .list("workout_exercise", { parentId: detailId })
    .map((row) => row.id);
  if (!bench || !plank) throw Error("Missing planned exercises");
  const first = store.list("workout_set", { parentId: bench })[0];
  const hold = store.list("workout_set", { parentId: plank })[0];
  if (!first || !hold) throw Error("Missing fixture sets");
  logSet(store, first.id, { weightKg: 20, reps: 8 });
  logSet(store, hold.id, { durationSeconds: 25 });
  const open = () => act(() => root.render(h(WorkoutDetailScreen)));
  await open();
  expect(host.querySelector('[aria-label="Add set to Bench Press"]')).toBeNull();
  finishWorkout(store, detailId, { title: "Earlier", countForRoutine: true });
  vi.setSystemTime(new Date("2023-06-05T16:00:00Z"));
  removeWorkoutSet(store, hold.id);
  const saved = store.get("workout", detailId);
  const benchSet = store.get("workout_set", first.id);
  const current = beginWorkout(store, routine);
  const active = readWorkoutTree(store, current);
  const pending = store.summary();
  await open();
  const fieldValue = (label: string, value: string) =>
    act(() => {
      const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      if (!input) throw Error("Missing " + label);
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const logSets = () => host.querySelector('[role="dialog"][aria-label="Log sets"]');
  await press("Add set to Bench Press");
  expect(logSets()).not.toBeNull();
  // The new set follows the one Bench Press has.
  await press("Save · 0 sets");
  expect(host.textContent).toContain("Enter a set for Bench Press.");
  // With nothing typed, Cancel leaves at once.
  await press("Cancel");
  expect(logSets()).toBeNull();
  expect(store.summary()).toEqual(pending);
  expect(store.list("workout_set", { parentId: bench })).toHaveLength(1);
  // The exercise entry survives deleting its final set in History.
  await press("Add set to Plank");
  await fieldValue("Plank set 1 TIME", "1:15");
  await press("Save · 1 set");
  expect(logSets()).toBeNull();
  // Only the fields to write notes are left.
  expect(
    [...host.querySelectorAll("input")].map((input) => input.getAttribute("aria-label")),
  ).toEqual(["Workout note", "Note for Bench Press", "Note for Plank"]);
  expect(store.get("workout", detailId)).toEqual(saved);
  expect(store.get("workout_set", first.id)).toEqual(benchSet);
  const sets = store.list("workout_set", { parentId: plank });
  expect(sets).toHaveLength(1);
  expect(sets[0]?.content).toMatchObject({
    position: 1,
    durationSeconds: 75,
    completedAt: saved?.content?.endedAt,
    planSlot: null,
  });
  expect(workoutDetail(store, detailId)?.summary.sets).toBe(2);
  await press("Add set to Bench Press");
  await fieldValue("Bench Press set 2 REPS", "5");
  await fieldValue("Bench Press set 2 reps in reserve", "0");
  await press("Save · 1 set");
  const benchSets = store.list("workout_set", { parentId: bench });
  expect(benchSets).toHaveLength(2);
  expect(benchSets[1]?.content).toMatchObject({
    position: 2,
    reps: 5,
    repsInReserve: 0,
    planSlot: null,
    completedAt: saved?.content?.endedAt,
  });
  expect(store.get("workout_set", first.id)).toEqual(benchSet);
  expect(store.get("routine", routine)).toEqual(template);
  expect(store.activeWorkout()?.id).toBe(current);
  expect(readWorkoutTree(store, current)).toEqual(active);
});

it("logs several missed sets of an exercise in History on the Log sets page, asking before dropping them", async () => {
  const editField = async (label: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    if (!input) throw Error(`Missing field ${label}`);
    await act(() => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const fieldValue = (label: string) =>
    host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)?.value;
  const logSets = () => host.querySelector('[role="dialog"][aria-label="Log sets"]');
  /** The page's own Add set, not the one on the card it covers. */
  const addRow = async () => {
    const button = logSets()?.querySelector<HTMLButtonElement>(
      'button[aria-label="Add set to Bench Press"]',
    );
    if (!button) throw Error("Missing Add set on the Log sets page");
    await act(() => button.click());
  };
  /** A finished bench session, with each set's weight and type. */
  const session = (sets: [number, "warmup" | "normal"][]) => {
    const workout = beginWorkout(store);
    const entry = addExercise(store, workout, EXERCISES.bench, 0);
    for (const [index, [weightKg, type]] of sets.entries()) {
      const set =
        index === 0 ? store.list("workout_set", { parentId: entry })[0]?.id : addSet(store, entry);
      if (!set) throw Error("Missing set");
      if (type === "warmup") updateSet(store, set, { type });
      logSet(store, set, { weightKg, reps: 10 });
    }
    finishWorkout(store, workout, { countForRoutine: false });
    return { workout, entry };
  };
  session([[60, "normal"]]);
  const { workout, entry } = session([
    [40, "warmup"],
    [80, "normal"],
  ]);
  detailId = workout;
  const before = readWorkoutTree(store, workout);
  const pending = store.summary();
  await act(() => root.render(h(WorkoutDetailScreen)));

  await press("Add set to Bench Press");
  expect(logSets()).not.toBeNull();
  expect(host.textContent).toContain("Before this:");
  // A warm-up and one working set come first, so the new row is set 3 and working set 2.
  expect(host.querySelector('[aria-label="Bench Press set 3, Working"]')).not.toBeNull();
  await editField("Bench Press set 3 KG", "85");
  await editField("Bench Press set 3 REPS", "6");
  await addRow();
  expect(fieldValue("Bench Press set 4 KG")).toBe("85");
  await editField("Bench Press set 4 REPS", "");
  await press("Save · 2 sets");
  expect(host.textContent).toContain("Bench Press, set 4: Enter reps to log this set.");
  expect(store.summary()).toEqual(pending);

  // Leaving asks first, and keeping on loses nothing.
  await press("Cancel");
  expect(host.textContent).toContain("The 2 sets you’ve typed won’t be saved.");
  await press("Keep editing");
  expect(logSets()).not.toBeNull();
  expect([fieldValue("Bench Press set 3 KG"), fieldValue("Bench Press set 3 REPS")]).toEqual([
    "85",
    "6",
  ]);
  await press("Cancel");
  await confirmAction("Discard sets");
  expect(logSets()).toBeNull();
  expect(store.summary()).toEqual(pending);
  expect(readWorkoutTree(store, workout)).toEqual(before);

  // Typed sets start afresh; saving adds them all after the sets the exercise has.
  await press("Add set to Bench Press");
  expect(fieldValue("Bench Press set 3 KG")).toBe("");
  await editField("Bench Press set 3 KG", "85");
  await editField("Bench Press set 3 REPS", "6");
  await addRow();
  await editField("Bench Press set 4 REPS", "5");
  await press("Save · 2 sets");
  expect(logSets()).toBeNull();
  const after = readWorkoutTree(store, workout);
  expect(after?.workout).toEqual(before?.workout);
  expect(
    after?.entries[0]?.sets.map(({ content }) => [
      content.position,
      content.type,
      content.weightKg,
      content.reps,
    ]),
  ).toEqual([
    [1, "warmup", 40, 10],
    [2, "normal", 80, 10],
    [3, "normal", 85, 6],
    [4, "normal", 85, 5],
  ]);
  // The new sets take the workout's finish time; the others are untouched.
  expect(
    after?.entries[0]?.sets.slice(2).map(({ content }) => [content.completedAt, content.planSlot]),
  ).toEqual([
    [before?.workout.content.endedAt, null],
    [before?.workout.content.endedAt, null],
  ]);
  expect(after?.entries[0]?.sets.slice(0, 2)).toEqual(before?.entries[0]?.sets);
  expect(store.list("workout_set", { parentId: entry })).toHaveLength(4);
});

it("copies one set at a time from the session before for an exercise in History that has sets", async () => {
  const editField = async (label: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    if (!input) throw Error(`Missing field ${label}`);
    await act(() => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const fieldValue = (label: string) =>
    host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)?.value;
  const copy = async () => {
    const button = Array.from(host.querySelectorAll("button")).find((candidate) =>
      candidate.getAttribute("aria-label")?.startsWith("Copy Bench Press from"),
    );
    if (!button) throw Error("Missing copy from the session before");
    await act(() => button.click());
  };
  /** A finished bench session, with each set's weight and type. */
  const session = (sets: [number, "warmup" | "normal"][]) => {
    const workout = beginWorkout(store);
    const entry = addExercise(store, workout, EXERCISES.bench, 0);
    for (const [index, [weightKg, type]] of sets.entries()) {
      const set =
        index === 0 ? store.list("workout_set", { parentId: entry })[0]?.id : addSet(store, entry);
      if (!set) throw Error("Missing set");
      if (type === "warmup") updateSet(store, set, { type });
      logSet(store, set, { weightKg, reps: 10 });
    }
    finishWorkout(store, workout, { countForRoutine: false });
    return workout;
  };
  session([
    [40, "warmup"],
    [70, "normal"],
    [75, "normal"],
    [72, "normal"],
  ]);
  const workout = session([
    [40, "warmup"],
    [80, "normal"],
  ]);
  detailId = workout;
  await act(() => root.render(h(WorkoutDetailScreen)));

  await press("Add set to Bench Press");
  expect(host.textContent).toContain("Before this:");
  // Two sets are logged, so Copy fills in only the third set from last time, not all four.
  await copy();
  expect(fieldValue("Bench Press set 3 KG")).toBe("75");
  expect(fieldValue("Bench Press set 4 KG")).toBeUndefined();
  // Another Copy keeps what was typed and adds the next set; past the end it repeats the last.
  await editField("Bench Press set 3 KG", "77");
  await copy();
  await copy();
  expect([
    fieldValue("Bench Press set 3 KG"),
    fieldValue("Bench Press set 4 KG"),
    fieldValue("Bench Press set 5 KG"),
    fieldValue("Bench Press set 6 KG"),
  ]).toEqual(["77", "72", "72", undefined]);
  await press("Save · 3 sets");
  expect(
    readWorkoutTree(store, workout)?.entries[0]?.sets.map(({ content }) => [
      content.position,
      content.type,
      content.weightKg,
      content.reps,
    ]),
  ).toEqual([
    [1, "warmup", 40, 10],
    [2, "normal", 80, 10],
    [3, "normal", 77, 10],
    [4, "normal", 72, 10],
    [5, "normal", 72, 10],
  ]);
});

it("appends after intervening changes and keeps repeated saves and stale exercises from adding rows", () => {
  const id = beginWorkout(store);
  const entry = addExercise(store, id, EXERCISES.bench, 30);
  const original = readWorkoutTree(store, id)?.entries[0]?.sets[0];
  if (!original) throw Error("Missing fixture set");
  const missed = (setId: string, reps: number | null) => ({
    id: setId,
    content: { ...original.content, reps },
  });
  const opened = { entryId: entry, exerciseId: EXERCISES.bench.id, exerciseType: "weight_reps" };
  const save = (...sets: ReturnType<typeof missed>[]) => addHistoricalSets(store, id, opened, sets);
  expect(() => save(missed("a", 7))).toThrow("workout or exercise changed");
  logSet(store, original.id, { reps: 8 });
  finishWorkout(store, id, { countForRoutine: false });
  updateSet(store, original.id, { position: 1_000_000_000_000_000 });
  const pending = store.summary();
  const refused: [() => void, string][] = [
    [
      () => addHistoricalSets(store, id, { ...opened, exerciseType: "duration" }, [missed("a", 7)]),
      "workout or exercise changed",
    ],
    [
      () => addHistoricalSets(store, id, { ...opened, exerciseId: "squat" }, [missed("a", 7)]),
      "workout or exercise changed",
    ],
    [
      () => addHistoricalSets(store, id, { ...opened, entryId: "gone" }, [missed("a", 7)]),
      "workout or exercise changed",
    ],
    [() => save(), "Enter a set for Bench Press."],
    [() => save(missed("a", 7), missed("a", 6)), "already been saved"],
    [() => save(missed(original.id, 7)), "already been saved"],
    // A refused set leaves out the whole save, including the renumbering it needed.
    [() => save(missed("a", 7), missed("b", null)), "Bench Press, set 3: Enter reps"],
  ];
  for (const [attempt, message] of refused) {
    expect(attempt).toThrow(message);
    expect(store.summary()).toEqual(pending);
  }
  save(missed("a", 7), missed("b", 6));
  expect(
    store
      .list("workout_set", { parentId: entry })
      .map((s) => [s.id, s.content?.position, s.content?.reps]),
  ).toEqual([
    [original.id, 1, 8],
    ["a", 2, 7],
    ["b", 3, 6],
  ]);
  expect(() => save(missed("a", 7), missed("b", 6))).toThrow("already been saved");
  expect(store.list("workout_set", { parentId: entry })).toHaveLength(3);
});

it("keeps the Log sets page open for a blank carry and records its distance in the displayed unit", async () => {
  detailId = beginWorkout(store);
  const entry = addExercise(
    store,
    detailId,
    { id: "carry", name: "Carry", type: "weight_distance" },
    0,
  );
  const first = store.list("workout_set", { parentId: entry })[0];
  if (!first) throw Error("Missing carry");
  logSet(store, first.id, { distanceMeters: 30, weightKg: 12 });
  finishWorkout(store, detailId, { countForRoutine: false });
  await act(() => root.render(h(WorkoutDetailScreen)));
  await press("Add set to Carry");
  await press("Save · 0 sets");
  expect(host.textContent).toContain("Enter a set for Carry.");
  expect(host.querySelector('[role="dialog"][aria-label="Log sets"]')).not.toBeNull();
  expect(store.list("workout_set", { parentId: entry })).toHaveLength(1);
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Carry set 2 DIST"]');
  if (!field) throw Error("Missing distance");
  await act(() => {
    field.value = "42";
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Save · 1 set");
  expect(
    store.list("workout_set", { parentId: entry }).map((row) => row.content?.distanceMeters),
  ).toEqual([30, 42]);
});

it("records zero reps in reserve before completion, then clears it without changing the logged set", async () => {
  const id = beginWorkout(store);
  const entry = addExercise(store, id, EXERCISES.bench, 0);
  const open = async () => {
    const set = readWorkoutTree(store, id)?.entries[0]?.sets[0];
    if (!set) throw Error("Missing set");
    await act(() =>
      root.render(
        h(SetEditor, {
          set,
          exercise: "Bench press",
          rowLabel: "1",
          exerciseType: "weight_reps",
          unit: "kg",
          distanceUnit: "m",
          onClose: () => root.render(null),
        }),
      ),
    );
  };
  const enter = async (value: string) => {
    const input = Array.from(host.querySelectorAll("input")).find(
      (el) => el.getAttribute("aria-label") === "Reps in reserve",
    );
    if (!input) throw Error("Missing RIR input");
    await act(() => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const first = store.list("workout_set", { parentId: entry })[0];
  if (!first) throw Error("Missing set");
  await open();
  await enter("-1");
  await press("Save changes");
  expect(host.textContent).toContain("whole number");
  await enter("0");
  await press("Save changes");
  expect(store.get("workout_set", first.id)?.content).toMatchObject({
    repsInReserve: 0,
    completedAt: null,
    rpe: null,
  });
  const showWorkout = () => act(() => root.render(h(ActiveWorkoutScreen)));
  // The set's RIR shows in its own column of the live workout, logged or not.
  const reserveCell = () =>
    host.querySelector('button[aria-label="reps in reserve for set 1"]')?.textContent;
  await showWorkout();
  expect(reserveCell()).toBe("0");
  logSet(store, first.id, { reps: 8, weightKg: 60 });
  await showWorkout();
  expect(reserveCell()).toBe("0");
  finishWorkout(store, id, { title: "Bench", countForRoutine: false });
  const before = store.get("workout_set", first.id)?.content;
  await open();
  await enter("");
  await press("Save changes");
  expect(store.get("workout_set", first.id)?.content).toEqual({ ...before, repsInReserve: null });
});

it("keeps an unsynced reserve value read-only during the first richer download", async () => {
  await usePreviewContract();
  const id = beginWorkout(store);
  const entry = addExercise(store, id, EXERCISES.bench, 0);
  const record = store.list("workout_set", { parentId: entry })[0];
  if (!record) throw Error("Missing set");
  updateSet(store, record.id, { repsInReserve: 2 });
  store.bindAccount("server", "user");
  store.setNegotiated("1.1", []);
  store.setNegotiated("1.2", ["reps_in_reserve"]);
  expect(() => updateSet(store, record.id, { repsInReserve: null })).toThrow(/Finish syncing/);
  expect(store.get("workout_set", record.id)?.content?.repsInReserve).toBe(2);
  store.applyPull([], 0, { cursor: 0, lineage: null, release: "1.2", lastPage: true });
  updateSet(store, record.id, { repsInReserve: 0 });
  expect(store.get("workout_set", record.id)?.content?.repsInReserve).toBe(0);
});

it("adds several omitted exercises in History with all their sets, starting from the session before", async () => {
  const editField = async (label: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    if (!input) throw Error(`Missing field ${label}`);
    await act(() => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const fieldValue = (label: string) =>
    host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)?.value;
  const select = async (name: string) => {
    await editField("Search exercises", name);
    const row = Array.from(
      host.querySelectorAll<HTMLButtonElement>('button[role="checkbox"]'),
    ).find((button) => button.getAttribute("aria-label")?.startsWith(`${name},`));
    if (!row) throw Error(`Missing ${name} in exercise picker`);
    await act(() => row.click());
  };
  /** A finished bench session on a given day, with the weights logged. */
  const session = (day: string, kg: number[]) => {
    const workout = beginWorkout(store);
    const entry = addExercise(store, workout, EXERCISES.bench, 0);
    for (const [index, weightKg] of kg.entries()) {
      const set =
        index === 0 ? store.list("workout_set", { parentId: entry })[0]?.id : addSet(store, entry);
      if (!set) throw Error("Missing set");
      logSet(store, set, { weightKg, reps: 10 });
    }
    finishWorkout(store, workout, { countForRoutine: false });
    redate(workout, day);
    return workout;
  };
  const redate = (workout: string, day: string) => {
    const content = store.get("workout", workout)?.content;
    store.put("workout", workout, {
      ...content,
      startedAt: `${day}T08:00:00.000Z`,
      endedAt: `${day}T09:00:00.000Z`,
    });
  };
  session("2026-11-11", [40, 50]);
  detailId = beginWorkout(store);
  const curl = addExercise(store, detailId, EXERCISES.curl, 0);
  const curlSet = store.list("workout_set", { parentId: curl })[0];
  if (!curlSet) throw Error("Missing curl set");
  logSet(store, curlSet.id, { weightKg: 12, reps: 10 });
  await act(() => root.render(h(WorkoutDetailScreen)));
  expect(host.textContent).not.toContain("Add exercise");
  finishWorkout(store, detailId, { countForRoutine: false });
  redate(detailId, "2026-11-18");
  // A later session isn't what an older workout's sets are filled in from.
  session("2026-11-22", [90]);
  const activeId = beginWorkout(store);
  const activeBefore = readWorkoutTree(store, activeId);
  const before = readWorkoutTree(store, detailId);
  await act(() => root.render(h(WorkoutDetailScreen)));

  await press("Add exercises to this workout");
  expect(host.querySelector('[role="dialog"][aria-label="Add exercise"]')).not.toBeNull();
  await select("Bench Press");
  await select("Plank");
  await press("Next, 2 exercises");
  expect(host.querySelector('[role="dialog"][aria-label="Log sets"]')).not.toBeNull();
  expect(host.textContent).toContain("No earlier sessions");
  // Back to the list keeps the choice.
  await press("Exercises");
  await press("Review selection");
  expect(
    Array.from(host.querySelectorAll('button[aria-checked="true"]')).map(
      (button) => button.getAttribute("aria-label")?.split(",")[0],
    ),
  ).toEqual(["Bench Press", "Plank"]);
  await press("Back");
  await press("Next, 2 exercises");

  const pending = store.summary();
  await press("Save · 2 exercises · 0 sets");
  expect(host.textContent).toContain("Enter a set for Bench Press.");
  const copy = Array.from(host.querySelectorAll("button")).find((button) =>
    button.getAttribute("aria-label")?.startsWith("Copy Bench Press from"),
  );
  if (!copy) throw Error("Missing copy from the session before");
  await act(() => copy.click());
  expect([fieldValue("Bench Press set 1 KG"), fieldValue("Bench Press set 2 KG")]).toEqual([
    "40",
    "50",
  ]);
  await press("Add set to Bench Press");
  expect(fieldValue("Bench Press set 3 KG")).toBe("50");
  await editField("Bench Press set 3 REPS", "6");
  await press("Bench Press set 1, Working");
  await editField("Plank set 1 TIME", "45");
  await press("Add set to Plank");
  await editField("Plank set 2 TIME", "");
  await press("Add set to Plank");
  await editField("Plank set 3 TIME", "1:00");
  await editField("Bench Press set 2 REPS", "");
  await press("Save · 2 exercises · 5 sets");
  expect(host.textContent).toContain("Before this: Wed, Nov 11 · 2 sets · top 50 kg × 10 reps");
  expect(host.textContent).toContain("Bench Press, set 2: Enter reps to log this set.");
  expect(store.summary()).toEqual(pending);
  expect(readWorkoutTree(store, detailId)).toEqual(before);

  await editField("Bench Press set 2 REPS", "9");
  await press("Save · 2 exercises · 5 sets");
  expect(host.querySelector('[role="dialog"][aria-label="Log sets"]')).toBeNull();
  const after = readWorkoutTree(store, detailId);
  expect(after?.workout).toEqual(before?.workout);
  expect(after?.entries[0]).toEqual(before?.entries[0]);
  expect(
    after?.entries.slice(1).map(({ entry, sets }) => ({
      exercise: entry.content.exerciseId,
      position: entry.content.position,
      sets: sets.map(({ content }) => [
        content.type,
        content.weightKg,
        content.reps ?? content.durationSeconds,
        content.completedAt,
        content.planSlot,
      ]),
    })),
  ).toEqual([
    {
      exercise: EXERCISES.bench.id,
      position: 2,
      sets: [
        ["warmup", 40, 10, "2026-11-18T09:00:00.000Z", null],
        ["normal", 50, 9, "2026-11-18T09:00:00.000Z", null],
        ["normal", 50, 6, "2026-11-18T09:00:00.000Z", null],
      ],
    },
    {
      exercise: EXERCISES.plank.id,
      position: 3,
      sets: [
        ["normal", null, 45, "2026-11-18T09:00:00.000Z", null],
        ["normal", null, 60, "2026-11-18T09:00:00.000Z", null],
      ],
    },
  ]);
  expect(readWorkoutTree(store, activeId)).toEqual(activeBefore);
  expect(workoutDetail(store, detailId)?.summary.sets).toBe(6);
});

it("asks before Cancel drops sets typed for exercises added to a finished workout", async () => {
  const editField = async (label: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    if (!input) throw Error(`Missing field ${label}`);
    await act(() => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const select = async (name: string) => {
    await editField("Search exercises", name);
    const row = Array.from(
      host.querySelectorAll<HTMLButtonElement>('button[role="checkbox"]'),
    ).find((button) => button.getAttribute("aria-label")?.startsWith(`${name},`));
    if (!row) throw Error(`Missing ${name} in exercise picker`);
    await act(() => row.click());
  };
  const picker = () => host.querySelector('[role="dialog"][aria-label="Add exercise"]');
  detailId = beginWorkout(store);
  const curl = addExercise(store, detailId, EXERCISES.curl, 0);
  const curlSet = store.list("workout_set", { parentId: curl })[0];
  if (!curlSet) throw Error("Missing curl set");
  logSet(store, curlSet.id, { weightKg: 12, reps: 10 });
  finishWorkout(store, detailId, { countForRoutine: false });
  const before = readWorkoutTree(store, detailId);
  const pending = store.summary();
  await act(() => root.render(h(WorkoutDetailScreen)));

  // Nothing typed yet: Cancel closes at once, even with exercises chosen.
  await press("Add exercises to this workout");
  await select("Plank");
  await press("Cancel");
  expect(picker()).toBeNull();

  await press("Add exercises to this workout");
  await select("Bench Press");
  await select("Plank");
  await press("Next, 2 exercises");
  await editField("Bench Press set 1 REPS", "8");
  await press("Add set to Bench Press");
  await editField("Plank set 1 TIME", "45");
  await press("Exercises");
  await press("Cancel");
  expect(host.textContent).toContain("The 3 sets you’ve typed won’t be saved.");
  await press("Keep editing");
  expect(host.querySelector('[role="dialog"][aria-label="Discard sets"]')).toBeNull();
  expect(picker()).not.toBeNull();
  await press("Next, 2 exercises");
  expect(
    ["Bench Press set 1 REPS", "Plank set 1 TIME"].map(
      (label) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)?.value,
    ),
  ).toEqual(["8", "45"]);

  // Only the chosen exercises' sets count: Plank's are kept aside once it's deselected.
  await press("Exercises");
  await select("Bench Press");
  await press("Cancel");
  expect(host.textContent).toContain("The set you’ve typed won’t be saved.");
  await confirmAction("Discard set");
  expect(picker()).toBeNull();
  expect(store.summary()).toEqual(pending);
  expect(readWorkoutTree(store, detailId)).toEqual(before);
});

it("leaves a finished workout unchanged when exercises added after the fact are refused", () => {
  const workout = beginWorkout(store);
  const bench = addExercise(store, workout, EXERCISES.bench, 0);
  const benchSet = store.list("workout_set", { parentId: bench })[0];
  if (!benchSet) throw Error("Missing bench set");
  logSet(store, benchSet.id, { reps: 8 });
  const plank = (entryId: string, ...seconds: (number | null)[]) => ({
    entryId,
    exercise: EXERCISES.plank,
    sets: seconds.map((value, index) => ({ id: `${entryId}-${index}`, content: plankSet(value) })),
  });
  expect(() => addHistoricalExercises(store, workout, [plank("a", 30)])).toThrow("workout changed");
  finishWorkout(store, workout, { countForRoutine: false });
  const before = readWorkoutTree(store, workout);
  const pending = store.summary();
  const refused: [HistoricalExercise[], string][] = [
    [[plank("a", 30), plank("b", 40, null)], "Plank, set 2: Enter a time to log this set."],
    [[plank("a", 30), plank("b")], "Enter a set for Plank."],
    [
      [
        plank("a", 30),
        { ...plank("b", 40), exercise: { ...EXERCISES.plank, type: "weight_reps" } },
      ],
      "Plank changed",
    ],
    [[plank("a", 30), plank("a", 40)], "already been saved"],
    [[], "Select an exercise"],
  ];
  for (const [additions, message] of refused) {
    expect(() => addHistoricalExercises(store, workout, additions)).toThrow(message);
    expect(store.summary()).toEqual(pending);
    expect(readWorkoutTree(store, workout)).toEqual(before);
  }
  addHistoricalExercises(store, workout, [plank("a", 30, 45)]);
  expect(() => addHistoricalExercises(store, workout, [plank("a", 30, 45)])).toThrow(
    "already been saved",
  );
  expect(
    readWorkoutTree(store, workout)?.entries.map(({ sets }) =>
      sets.map(({ content }) => content.durationSeconds ?? content.reps),
    ),
  ).toEqual([[8], [30, 45]]);
});

it("rejects an archived custom pick and rolls back a renumber and entry when its set is refused", () => {
  const workout = beginWorkout(store);
  const bench = addExercise(store, workout, EXERCISES.bench, 30);
  const original = readWorkoutTree(store, workout)?.entries[0]?.sets[0];
  if (!original) throw Error("Missing set");
  logSet(store, original.id, { reps: 8 });
  finishWorkout(store, workout, { countForRoutine: false });
  const entry = store.get("workout_exercise", bench)?.content;
  if (!entry) throw Error("Missing entry");
  store.put("workout_exercise", bench, { ...entry, position: 1_000_000_000_000_000 });
  const custom = {
    name: "Test hold",
    type: "duration",
    primaryMuscle: "abdominals",
    secondaryMuscles: [],
    equipment: "none",
    usesBodyweight: false,
    archived: false,
  };
  store.put("custom_exercise", "custom-hold", custom);
  const exercise = pickerLibrary(store).find((row) => row.id === "custom-hold");
  if (!exercise) throw Error("Missing custom pick");
  const saved = (id: string) =>
    addHistoricalExercises(store, workout, [
      {
        entryId: "extra-entry",
        exercise,
        sets: [{ id, content: { ...original.content, durationSeconds: 45 } }],
      },
    ]);
  store.put("custom_exercise", "custom-hold", { ...custom, archived: true });
  expect(() => saved("set")).toThrow("Choose it again");
  store.put("custom_exercise", "custom-hold", custom);
  expect(() => saved("")).toThrow();
  expect(
    store.list("workout_exercise", { parentId: workout }).map((row) => row.content?.position),
  ).toEqual([1_000_000_000_000_000]);
  saved("set");
  expect(
    store.list("workout_exercise", { parentId: workout }).map((row) => row.content?.position),
  ).toEqual([1, 2]);
  expect(() => saved("another-set")).toThrow("already been saved");
  expect(store.list("workout_set", { parentId: "extra-entry" })).toHaveLength(1);
});

it.each(["running", "history"] as const)(
  "compares routine targets and measurements before resolving a %s set",
  async (screen) => {
    detailId = beginWorkout(store);
    const bench = addExercise(store, detailId, EXERCISES.bench, 0);
    const set = store.list("workout_set", { parentId: bench })[0];
    if (!set) throw Error("Missing bench set");
    logSet(store, set.id, { weightKg: 15, reps: 8, planSlot: { exercise: 0, set: 0 } });
    if (screen === "history")
      finishWorkout(store, detailId, { title: "Bench", countForRoutine: false });
    const outgoing = store.prepareSubmissions("1.0");
    store.applyPushResults(
      outgoing.map(({ submission }, i) => ({
        submissionId: submission.submissionId,
        status: "accepted",
        revision: i + 1,
      })),
    );
    const original = store.get("workout_set", set.id)?.server?.content;
    if (!original) throw Error("Missing acknowledged set");
    updateSet(store, set.id, { reps: 10, repsInReserve: 0 });
    const incoming = {
      kind: "workout_set",
      id: set.id,
      state: "live" as const,
      revision: 50,
      content: { ...original, reps: 9, repsInReserve: 2, planSlot: { exercise: 0, set: 2 } },
    };
    store.applyPull([incoming], 50);
    const show = () =>
      act(() =>
        root.render(screen === "history" ? h(WorkoutDetailScreen) : h(ActiveWorkoutScreen)),
      );
    await show();
    await press("Review changes to set 1");
    expect(host.textContent).toContain("Reps in reserve · 0");
    expect(host.textContent).toContain("Reps in reserve · 2");
    expect(host.textContent).toContain("Routine target · Exercise 1, set 1");
    expect(host.textContent).toContain("Routine target · Exercise 1, set 3");
    expect(host.textContent).toContain("Reps · 10");
    expect(host.textContent).toContain("Reps · 9");
    const choice = screen === "history" ? "Use synced set" : "Use this device’s set";
    store.applyPull(
      [{ ...incoming, revision: 51, content: { ...incoming.content, reps: 11 } }],
      51,
    );
    await press(choice);
    expect(host.textContent).toContain("This set changed.");
    expect(store.get("workout_set", set.id)?.status).toBe("conflict");
    await show();
    expect(host.textContent).toContain("Reps · 11");
    await press(choice);
    expect(store.get("workout_set", set.id)).toMatchObject(
      screen === "history"
        ? { status: "synced", content: { reps: 11, planSlot: { exercise: 0, set: 2 } } }
        : {
            status: "pending",
            baseRevision: 51,
            content: { reps: 10, planSlot: { exercise: 0, set: 0 } },
          },
    );
    await show();
    expect(host.textContent).not.toContain("Review changes to set 1");
  },
);

it("protects offline set edits when the exercise is deleted during review", async () => {
  detailId = beginWorkout(store);
  const entry = addExercise(store, detailId, EXERCISES.bench, 0);
  const set = store.list("workout_set", { parentId: entry })[0];
  if (!set) throw Error("Missing bench set");
  logSet(store, set.id, { reps: 6, weightKg: 45 });
  const uploads = store.prepareSubmissions("1.0");
  store.applyPushResults(
    uploads.map(({ submission }, i) => ({
      status: "accepted",
      submissionId: submission.submissionId,
      revision: i + 1,
    })),
  );
  const original = store.get("workout_set", set.id)?.content;
  if (!original) throw Error("Missing set content");
  updateSet(store, set.id, { reps: 10 });
  store.applyPull(
    [
      {
        kind: "workout_set",
        id: set.id,
        state: "live",
        revision: 50,
        content: { ...original, reps: 8 },
      },
    ],
    50,
  );
  const show = () => act(() => root.render(h(ActiveWorkoutScreen)));
  await show();
  await press("Review changes to set 1");
  store.applyPull([{ kind: "workout_exercise", id: entry, state: "deleted", revision: 51 }], 51);
  await press("Use synced set");
  expect(store.get("workout_set", set.id)).toMatchObject({
    status: "conflict",
    problem: { reason: "parent_deleted" },
    content: { reps: 10 },
  });
  await show();
  expect(host.textContent).not.toContain("Use synced set");
  expect(host.textContent).toContain("Set 1 is saved on this device");
});

it("clears the resolved set’s unsaved timer and preserves the duration typed for its neighbor", async () => {
  detailId = beginWorkout(store);
  const entry = addExercise(store, detailId, EXERCISES.plank, 0);
  const first = store.list("workout_set", { parentId: entry })[0];
  if (!first) throw Error("Missing plank set");
  const second = addSet(store, entry);
  const outgoing = store.prepareSubmissions("1.0");
  store.applyPushResults(
    outgoing.map(({ submission }, i) => ({
      status: "accepted",
      submissionId: submission.submissionId,
      revision: i + 1,
    })),
  );
  const original = store.get("workout_set", first.id)?.content;
  if (!original) throw Error("Missing synced plank set");
  updateSet(store, first.id, { durationSeconds: 25 });
  const show = () => act(() => root.render(h(ActiveWorkoutScreen)));
  await show();
  await typeInto("time for set 1", "1:00");
  await typeInto("time for set 2", "0:40");
  await press("Done typing");
  change((db) =>
    db.applyPull(
      [
        {
          kind: "workout_set",
          id: first.id,
          state: "live",
          revision: 50,
          content: { ...original, durationSeconds: 90 },
        },
      ],
      50,
    ),
  );
  await show();
  await press("Review changes to set 1");
  await press("Use synced set");
  await show();
  await press("Log set 1");
  await press("Log set 2");
  expect(store.get("workout_set", first.id)?.content?.durationSeconds).toBe(90);
  expect(store.get("workout_set", second)?.content?.durationSeconds).toBe(40);
});

function acknowledgedBenchPair() {
  detailId = beginWorkout(store);
  const entry = addExercise(store, detailId, EXERCISES.bench, 0);
  const first = store.list("workout_set", { parentId: entry })[0];
  if (!first) throw Error("Missing bench set");
  const second = addSet(store, entry);
  for (const id of [first.id, second]) logSet(store, id, { reps: 6, weightKg: 45 });
  finishWorkout(store, detailId, { title: "Morning", countForRoutine: false });
  const another = beginWorkout(store);
  const uploads = store.prepareSubmissions("1.0");
  store.applyPushResults(
    uploads.map(({ submission }, i) => ({
      status: "accepted",
      submissionId: submission.submissionId,
      revision: i + 1,
    })),
  );
  const original = store.get("workout_set", first.id)?.content;
  if (!original) throw Error("Missing synced set");
  updateSet(store, first.id, { reps: 10 });
  return {
    entry,
    another,
    first: first.id,
    competing: {
      kind: "workout_set",
      id: first.id,
      state: "live" as const,
      revision: 50,
      content: { ...original, reps: 8 },
    },
  };
}

it("rejects a choice from History after its exercise moves into another workout", async () => {
  const t = acknowledgedBenchPair();
  store.applyPull([t.competing], 50);
  await act(() => root.render(h(WorkoutDetailScreen)));
  await press("Review changes to set 1");
  const entry = store.get("workout_exercise", t.entry)?.content;
  if (!entry) throw Error("Missing exercise");
  store.applyPull(
    [
      {
        kind: "workout_exercise",
        id: t.entry,
        state: "live",
        revision: 51,
        content: { ...entry, workoutId: t.another },
      },
    ],
    51,
  );
  await press("Use synced set");
  expect(store.get("workout_set", t.first)).toMatchObject({
    status: "conflict",
    content: { reps: 10 },
  });
});

it("keeps both recorded versions when an open set editor becomes stale", async () => {
  const t = acknowledgedBenchPair();
  const show = () => act(() => root.render(h(WorkoutDetailScreen)));
  await show();
  await press("Edit set 1");
  await press("Remove set");
  store.applyPull([t.competing], 50);
  await confirmAction("Remove set");
  expect(store.get("workout_set", t.first)).toMatchObject({
    status: "conflict",
    content: { reps: 10 },
    server: { content: { reps: 8 } },
  });
  expect(() => updateSet(store, t.first, { reps: 12 })).toThrow(/review/i);
  await show();
  expect(host.querySelector('[role="dialog"][aria-label="Remove set"]')).toBeNull();
  expect(host.textContent).not.toContain("Save changes");
  await press("Review changes to set 1");
  expect(host.textContent).toContain("Reps · 10");
  await press("Use synced set");
  await show();
  expect(host.textContent).not.toContain("Save changes");
});

it("reuses the workout notes snapshot when the transition settles", async () => {
  beginWorkout(store);
  const list = vi.spyOn(store, "list");
  settled = false;
  try {
    await act(() => root.render(h(ActiveWorkoutScreen)));
    expect(host.querySelector('[aria-label="Workout notes, 0"]')).not.toBeNull();
    expect(list.mock.calls.filter(([kind]) => kind === "workout_note")).toHaveLength(1);
    list.mockClear();
    settled = true;
    await act(() => root.render(h(ActiveWorkoutScreen)));
    expect(list.mock.calls.filter(([kind]) => kind === "workout_note")).toHaveLength(0);
  } finally {
    settled = true;
    list.mockRestore();
  }
});

it("saves a workout rest default from Edit details and only copies it to earlier exercises when selected", async () => {
  const id = beginWorkout(store);
  const entry = addExercise(store, id, EXERCISES.bench, 90);
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  const edit = async (value: string) => {
    const input = host.querySelector<HTMLInputElement>(
      'input[aria-label="Workout rest in seconds"]',
    );
    if (!input) throw Error("Missing workout rest control");
    await act(() => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await render();
  await press("Edit workout details");
  await edit("75");
  await press("Cancel");
  expect(store.get("workout_rest", id)).toBeNull();
  await press("Edit workout details");
  await edit("3601");
  await press("Save changes");
  expect(host.textContent).toContain("0–3600");
  await edit("75");
  await press("Save changes");
  expect(store.get("workout_rest", id)?.content?.seconds).toBe(75);
  expect(store.get("workout_exercise", entry)?.content?.restSeconds).toBe(90);
  await render();
  // The exercise's rest dialog stays open while its rest changes from the workout's details.
  await press("Rest 1:30 for Bench Press. Change it");
  await press("Type");
  await pressKey("3");
  await pressKey("0");
  await press("Edit workout details");
  await edit("0");
  await press("Also apply to the exercises already here");
  await press("Save changes");
  expect(store.get("workout_rest", id)?.content?.seconds).toBe(0);
  expect(store.get("workout_exercise", entry)?.content?.restSeconds).toBe(0);
  await render();
  await press("Set rest to 0:30");
  expect(store.get("workout_exercise", entry)?.content?.restSeconds).toBe(0);
  expect(host.textContent).toContain("Exercise rest changed");
  await press("Cancel");
  expect(host.querySelector('[aria-label="Rest off for Bench Press. Change it"]')).not.toBeNull();
});

it.each([null, 0])(
  "waits for the real restored effort before comparing a local value of %s",
  async (local) => {
    const original = store;
    const world = new World(previewContract);
    try {
      const server = world.server();
      const a = await world.phone("a", {
        server: "s",
        account: "alice",
        transport: server.transport("alice"),
      });
      store = a.store;
      await a.sync();
      detailId = beginWorkout(store);
      const bench = addExercise(store, detailId, EXERCISES.bench, 0);
      const set = store.list("workout_set", { parentId: bench })[0];
      if (!set) throw Error("Missing set");
      logSet(store, set.id, { reps: 8, weightKg: 20, repsInReserve: 3 });
      await a.sync();
      const backup = join(world.directory, "before-effort-edit.db");
      await server.snapshot("alice", backup);
      updateSet(store, set.id, { repsInReserve: local });
      await server.restart({ releases: ["1.1"] });
      await server.restoreWithCommand("alice", backup);
      await a.sync();
      expect(store.get("workout_set", set.id)).toMatchObject({
        status: "conflict",
        partialFields: expect.arrayContaining(["repsInReserve"]),
      });
      const show = () => act(() => root.render(h(ActiveWorkoutScreen)));
      await show();
      await press("Review changes to set 1");
      expect(host.textContent).toContain("Reps in reserve · Unavailable");
      expect(host.textContent).not.toContain("Use synced set");
      expect(host.textContent).not.toContain("Both versions have the same set values");
      await server.restart({ releases: ["1.2"] });
      await a.sync();
      await show();
      expect(host.textContent).toContain("Reps in reserve · 3");
      expect(host.textContent).toContain(
        local === null ? "Reps in reserve · None" : "Reps in reserve · 0",
      );
      await press("Use this device’s set");
      await a.sync();
      expect((await server.row("alice", "workout_set", set.id))?.content?.repsInReserve).toBe(
        local,
      );
    } finally {
      store = original;
      await world.dispose();
    }
  },
);

it("selects multiple exercises across searches in a page of the workout sheet, goes back cleanly and adds them in selection order", async () => {
  const id = beginWorkout(store);
  const show = () => act(() => root.render(h(ActiveWorkoutScreen)));
  const select = async (name: string) => {
    const button = Array.from(
      host.querySelectorAll<HTMLButtonElement>('button[role="checkbox"]'),
    ).find((row) => row.getAttribute("aria-label")?.startsWith(name + ","));
    if (!button) throw Error(`Missing exercise checkbox for ${name}`);
    await act(() => button.click());
  };
  const search = async (value: string) => {
    const field = host.querySelector<HTMLInputElement>('input[aria-label="Search exercises"]');
    if (!field) throw Error("Missing exercise search");
    await act(() => {
      field.value = value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const searchField = () => host.querySelector('input[aria-label="Search exercises"]');
  // The workout's list, out of reach while the picker covers it.
  const coveredList = () => host.querySelector("[inert]");
  await show();
  await press("Add exercise");
  // A page inside the workout sheet, never a second sheet (a modal) over it.
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(searchField()).not.toBeNull();
  expect(coveredList()).not.toBeNull();
  expect(host.querySelector('button[aria-label="Workout"]')).not.toBeNull();
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Workout");
  await select("Bench Press");
  await press("Workout");
  expect(readWorkoutTree(store, id)?.entries).toHaveLength(0);
  expect(searchField()).toBeNull();
  expect(coveredList()).toBeNull();
  // Focus comes back to where the picker was opened.
  expect(document.activeElement?.textContent).toBe("Add exercise");
  await press("Add exercise");
  // The custom exercise form is a step inside the page: its Back returns to the list.
  await press("Create custom exercise");
  expect(host.textContent).toContain("New exercise");
  expect(searchField()).toBeNull();
  await press("Back");
  expect(searchField()).not.toBeNull();
  await select("Overhead Press");
  await select("Bench Press");
  await select("Bench Press");
  await press("Abdominals");
  await search("Plank");
  await select("Plank");
  expect(readWorkoutTree(store, id)?.entries).toHaveLength(0);
  // The selection can be reviewed on a step of its own, and kept going back.
  await press("Review selection");
  expect(host.textContent).toContain("Selected exercises");
  await press("Back");
  expect(searchField()).not.toBeNull();
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  const add = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "Add 2 exercises",
  );
  if (!add) throw Error("Missing exercise selection submit button");
  await act(() => {
    add.click();
    add.click();
  });
  expect(
    readWorkoutTree(store, id)?.entries.map(({ entry, sets }) => [
      entry.content.exerciseName,
      sets.length,
      sets[0]?.content.completedAt,
    ]),
  ).toEqual([
    ["Overhead Press", 1, null],
    ["Plank", 1, null],
  ]);
  expect(host.querySelector('input[aria-label="Search exercises"]')).toBeNull();
});

it("minimises the workout when the picker page's bar is dragged down, as its header does", async () => {
  beginWorkout(store);
  dragging.onPress = true;
  onTestFinished(() => {
    dragging.onPress = false;
  });
  await act(() => root.render(h(ActiveWorkoutScreen)));
  await press("Add exercise");
  // Pressing anywhere on its bar (here its way back) starts the drag.
  const bar = host.querySelector('button[aria-label="Workout"]');
  if (!bar) throw Error("Missing picker bar");
  await act(() => bar.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  expect(backRoute).toHaveBeenCalledTimes(1);
});

it("finishes the set being typed as the picker opens, keeping what was typed", async () => {
  const id = beginWorkout(store);
  addExercise(store, id, EXERCISES.bench, 0);
  await act(() => root.render(h(ActiveWorkoutScreen)));
  await typeInto("kg for set 1", "72.5");
  await press("Add exercise");
  // Opening it closed the pad, so keys typed now don't reach that set.
  expect(host.querySelector('button[aria-label="Done typing"]')).toBeNull();
  await act(() => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "9", bubbles: true }));
  });
  await press("Workout");
  expect(fieldText("kg for set 1")).toBe("72.5");
});

it("drops pending exercise choices when a different active workout replaces the one being edited", async () => {
  const first = beginWorkout(store);
  const show = () => act(() => root.render(h(ActiveWorkoutScreen)));
  await show();
  await press("Add exercise");
  await press("Bench Press, Weight and reps");
  const pending = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "Add 1 exercise",
  );
  expect(pending).toBeDefined();
  const next = change((db) => {
    db.put("workout", first, {
      ...db.get("workout", first)?.content,
      endedAt: new Date().toISOString(),
    });
    return beginWorkout(db);
  });
  await show();
  const stale = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "Add 1 exercise",
  );
  if (stale) await act(() => stale.click());
  expect(readWorkoutTree(store, next)?.entries).toHaveLength(0);
  expect(host.querySelector('input[aria-label="Search exercises"]')).toBeNull();
  await press("Add exercise");
  // No exercise is chosen any more, and no muscle filter either.
  const checked = Array.from(host.querySelectorAll('button[aria-checked="true"]'));
  expect(checked.map((button) => button.textContent)).toEqual([]);
});

it("opens the selected exercise’s earlier sets from training without logging its current draft", async () => {
  const prior = beginWorkout(store);
  const previousPlank = addExercise(store, prior, EXERCISES.plank, 0);
  const previousSet = store.list("workout_set", { parentId: previousPlank })[0];
  if (!previousSet) throw Error("Missing prior set");
  logSet(store, previousSet.id, { durationSeconds: 45 });
  finishWorkout(store, prior, { title: "Previous core session", countForRoutine: false });

  const active = beginWorkout(store);
  addExercise(store, active, EXERCISES.bench, 0);
  const plank = addExercise(store, active, EXERCISES.plank, 0);
  const before = readWorkoutTree(store, active);
  const stack = (historyOpen: boolean) =>
    h(
      "main",
      null,
      h("section", { hidden: historyOpen }, h(ActiveWorkoutScreen)),
      historyOpen && h(ExerciseScreen),
    );
  pushRoute.mockImplementation(({ params }) => {
    detailId = params.id;
    activeEntryId = params.activeEntryId;
    root.render(stack(true));
  });
  backRoute.mockImplementation(() => root.render(stack(false)));
  replaceRoute.mockImplementation(() => root.render(h(ActiveWorkoutScreen)));
  await act(() => root.render(stack(false)));
  await typeInto("time for set 1", "0:35");
  await press("Done typing");
  // The exercise's name opens its page.
  await press("Plank");
  expect(pushRoute).toHaveBeenCalledWith({
    pathname: "/exercise/[id]",
    // Above the live workout: presented as a cover, without a way to Settings.
    params: { id: EXERCISES.plank.id, activeEntryId: plank, aboveModal: "1" },
  });
  expect(host.querySelector("section")?.hidden).toBe(true);
  expect(host.textContent).toContain("Previous core session");
  expect(host.textContent).toContain("0:45");
  await press("Back to Current workout");
  const returned = host.querySelector('section:not([hidden]) [aria-label="time for set 1"]');
  expect(returned?.textContent).toBe("0:35");
  expect(host.textContent).not.toContain("Previous core session");
  expect(readWorkoutTree(store, active)).toEqual(before);
});

it("shows an exercise's image at the top of its screen, before its notes", async () => {
  // On the exercise's screen, the card with the image comes before the pinned notes, with no
  // Muscles heading; an exercise without one keeps its figure under the notes.
  const order = () => {
    const text = host.textContent ?? "";
    const muscles = Math.max(
      text.indexOf("[muscles with image]"),
      text.indexOf("[muscles with figure]"),
    );
    return muscles < text.indexOf("Pinned notes") ? "muscles first" : "notes first";
  };
  activeEntryId = undefined;
  detailId = EXERCISES.bench.id;
  await act(() => root.render(h(ExerciseScreen)));
  expect(host.textContent).toContain("[muscles with image]");
  expect(host.textContent).toContain("barbell-bench-press.mp4");
  expect(order()).toBe("muscles first");
  expect(host.textContent).not.toContain("This exercise");
  await act(() => root.render(h("div")));
  detailId = EXERCISES.plank.id;
  await act(() => root.render(h(ExerciseScreen)));
  expect(host.textContent).toContain("[muscles with image]");
  expect(host.textContent).not.toContain("[video ");
  expect(order()).toBe("muscles first");
  await act(() => root.render(h("div")));
  // An exercise of the user's own never has an image.
  detailId = createCustomExercise(store, {
    name: "Landmine row",
    type: "weight_reps",
    equipment: "plate",
    primaryMuscle: "lats",
    secondaryMuscles: [],
    usesBodyweight: false,
  }).id;
  await act(() => root.render(h(ExerciseScreen)));
  expect(host.textContent).toContain("[muscles with figure]");
  expect(host.textContent).not.toContain("[video ");
  expect(order()).toBe("notes first");
  expect(host.textContent).toContain("This exercise");
});

it("names an exercise of the user's own on its page before it is ever logged", async () => {
  const own = createCustomExercise(store, {
    name: "Landmine row",
    type: "weight_reps",
    equipment: "plate",
    primaryMuscle: "lats",
    secondaryMuscles: [],
    usesBodyweight: false,
  });
  activeEntryId = undefined;
  detailId = own.id;
  await act(() => root.render(h(ExerciseScreen)));
  // The details line, then the title: the exercise's own name, not the "Exercise" placeholder.
  expect(host.textContent).toContain("Plate · LatsLandmine rowNo workouts with this exercise.");
});

it("shows each card's thumbnail beside its name, or its number without one, with the rest time under the name", async () => {
  const workout = beginWorkout(store);
  addExercise(store, workout, EXERCISES.bench, 0);
  addExercise(store, workout, { ...EXERCISES.plank, id: "custom-hold", name: "Ring hold" }, 0);
  await act(() => root.render(h(ActiveWorkoutScreen)));
  const heading = (name: string) =>
    host.querySelector<HTMLElement>(`button[role="link"][aria-label="${name}"]`);
  // The card's head: the picture, then the title area that the link to the exercise fills.
  const title = (name: string) => heading(name)?.parentElement ?? null;
  const thumb = (name: string) => title(name)?.parentElement?.firstElementChild ?? null;
  expect(thumb("Bench Press")?.querySelector("img")?.getAttribute("src")).toMatch(
    /\/thumbs\/barbell-bench-press\.webp$/,
  );
  expect(thumb("Ring hold")?.querySelector("img")).toBeNull();
  expect(thumb("Ring hold")?.textContent).toMatch(/^0[12]$/);
  // Nothing is shaded over a picture until its exercise is done.
  expect(thumb("Bench Press")?.childElementCount).toBe(1);
  expect(thumb("Ring hold")?.childElementCount).toBe(1);
  for (const name of ["Bench Press", "Ring hold"]) {
    expect(
      title(name)?.querySelector(`[aria-label^="Rest "][aria-label$=" for ${name}. Change it"]`),
    ).not.toBeNull();
  }
});

it("shades a finished card's thumbnail under a check, and drops the number of one without an image", async () => {
  const workout = beginWorkout(store);
  addExercise(store, workout, EXERCISES.bench, 0);
  addExercise(store, workout, { ...EXERCISES.plank, id: "custom-hold", name: "Ring hold" }, 0);
  for (const entry of store.list("workout_exercise", { parentId: workout })) {
    for (const set of store.list("workout_set", { parentId: entry.id })) {
      logSet(store, set.id, { weightKg: 60, reps: 8, durationSeconds: 60 });
    }
  }
  await act(() => root.render(h(ActiveWorkoutScreen)));
  const thumb = (name: string) =>
    host.querySelector(`button[role="link"][aria-label="${name}"]`)?.parentElement?.parentElement
      ?.firstElementChild ?? null;
  // The picture stays, with the shade over it; the number gives way to the same shade.
  expect(thumb("Bench Press")?.querySelector("img")).not.toBeNull();
  expect(thumb("Bench Press")?.childElementCount).toBe(2);
  expect(thumb("Ring hold")?.childElementCount).toBe(2);
  expect(thumb("Ring hold")?.textContent).toBe("");
});

it("identifies a custom exercise with no earlier sessions from the workout entry", async () => {
  const active = beginWorkout(store);
  canGoBack.mockReturnValue(false);
  detailId = "custom-hold";
  activeEntryId = addExercise(
    store,
    active,
    { ...EXERCISES.plank, id: detailId, name: "Custom ring hold" },
    0,
  );
  await act(() => root.render(h(ExerciseScreen)));
  expect(host.textContent).toContain("Custom ring hold");
  expect(host.textContent).toContain("No workouts with this exercise.");
  await press("Back to Current workout");
  expect(replaceRoute).toHaveBeenCalledWith("/workout/active");
});

it("keeps each exercise's saved notes readable on the finished workout", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date("2026-03-04T09:00:00.000Z"));
  // Pinned on the exercise screen, outside any workout: not one written in this one.
  addExerciseNote(store, {
    exerciseId: EXERCISES.bench.id,
    workoutId: null,
    text: "Keep the elbows tucked",
    pinned: true,
  });
  detailId = beginWorkout(store);
  const first = addExercise(store, detailId, EXERCISES.bench, 0);
  const second = addExercise(store, detailId, EXERCISES.squat, 0);
  const third = addExercise(store, detailId, EXERCISES.plank, 0);
  for (const entry of [first, second, third]) {
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set) throw Error("Missing workout set");
    logSet(store, set.id, entry === third ? { durationSeconds: 45 } : { weightKg: 40, reps: 8 });
  }
  const write = (exercise: BuiltInExercise, text: string, at: string) => {
    vi.setSystemTime(new Date(at));
    addExerciseNote(store, { exerciseId: exercise.id, workoutId: detailId, text, pinned: false });
  };
  write(EXERCISES.bench, "Use the narrow grip", "2026-03-04T09:10:00.000Z");
  write(EXERCISES.bench, "Paused on the last rep", "2026-03-04T09:20:00.000Z");
  write(EXERCISES.squat, "Wide stance", "2026-03-04T09:30:00.000Z");
  vi.setSystemTime(new Date("2026-03-04T10:00:00.000Z"));
  finishWorkout(store, detailId, { countForRoutine: false });
  await act(() => root.render(h(WorkoutDetailScreen)));
  const card = (name: string) =>
    [...host.querySelectorAll("[data-destination]")].find(
      (link) => link.textContent === `${name}Trend ›`,
    )?.parentElement;
  const bench = card("Bench Press");
  const squat = card("Squat");
  if (!bench || !squat) throw Error("Missing exercise cards");
  const lines = (card: Element) =>
    [...card.querySelectorAll("button")]
      .map((button) => button.getAttribute("aria-label"))
      .filter((label) => label && /grip|rep|stance|elbows/.test(label));
  // Every note written in the workout is shown on its own exercise, oldest first.
  expect(lines(bench)).toEqual(["Use the narrow grip", "Paused on the last rep"]);
  expect(lines(squat)).toEqual(["Wide stance"]);
  // The pinned note wasn't written in this workout.
  expect(host.textContent).not.toContain("Keep the elbows tucked");
  // The plank has no notes, only the field to write one.
  const plank = card("Plank");
  if (!plank) throw Error("Missing plank card");
  expect(lines(plank)).toEqual([]);
  const field = plank.querySelector<HTMLInputElement>('input[aria-label="Note for Plank"]');
  if (!field) throw Error("Missing plank note field");
  // A note added afterwards is written in this workout.
  vi.setSystemTime(new Date("2026-03-04T12:00:00.000Z"));
  await act(() => {
    field.value = "Hips sagged at the end";
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Save note for plank");
  expect(
    store
      .list("exercise_note")
      .map((note) => note.content)
      .filter((note) => note?.exerciseId === EXERCISES.plank.id),
  ).toEqual([
    {
      exerciseId: EXERCISES.plank.id,
      workoutId: detailId,
      pinned: false,
      text: "Hips sagged at the end",
      createdAt: "2026-03-04T12:00:00.000Z",
      agent: null,
    },
  ]);
});

it("opens a routine draft from the completed workout with its source ID", async () => {
  detailId = beginWorkout(store);
  const entry = addExercise(store, detailId, EXERCISES.bench, 30);
  const first = store.list("workout_set", { parentId: entry })[0];
  if (!first) throw Error("Missing bench set");
  logSet(store, first.id, { weightKg: 40, reps: 8 });
  const render = () => act(() => root.render(h(WorkoutDetailScreen)));
  await render();
  expect(host.textContent).not.toContain("Save as routine");
  finishWorkout(store, detailId, { countForRoutine: false });
  await render();
  await press("Workout options");
  await press("Save as routine");
  expect(pushRoute).toHaveBeenCalledWith({
    pathname: "/routine/new",
    params: { fromWorkout: detailId },
  });
  expect(store.list("routine")).toHaveLength(0);
});

it("marks every screen opened above the live workout, however deep", async () => {
  const workout = beginWorkout(store);
  const entry = addExercise(store, workout, EXERCISES.bench, 60);
  const set = store.list("workout_set", { parentId: entry })[0];
  if (!set) throw Error("Missing bench set");
  logSet(store, set.id, { weightKg: 42, reps: 8 });
  finishWorkout(store, workout, { title: "Press practice", countForRoutine: false });
  const links = () =>
    Array.from(host.querySelectorAll<HTMLElement>("[data-destination]")).map((node) =>
      JSON.parse(node.dataset.destination ?? "null"),
    );
  /** Opens a screen with the params a link to it carries, as the router does. */
  const open = async (screen: Parameters<typeof h>[0], { id, ...rest }: { id: string }) => {
    detailId = id;
    detailReturn = rest;
    await act(() => root.render(h("div")));
    await act(() => root.render(h(screen)));
  };
  // The exercise's page as the live workout opens it: its records and sessions open workouts.
  await open(ExerciseScreen, { id: EXERCISES.bench.id, ...ABOVE_MODAL });
  const workouts = links();
  expect(workouts.length).toBeGreaterThan(1);
  for (const link of workouts)
    expect(link).toMatchObject({ pathname: "/workout/[id]", params: { aboveModal: "1" } });
  // Everything that workout opens.
  await open(WorkoutDetailScreen, workouts[0].params);
  const exercises = links();
  expect(exercises).toEqual([
    {
      pathname: "/exercise/[id]",
      params: { id: EXERCISES.bench.id, workoutId: workout, aboveModal: "1" },
    },
  ]);
  await press("Workout options");
  await press("Workout notes");
  expect(pushRoute).toHaveBeenLastCalledWith({
    pathname: "/workout/notes/[id]",
    params: { id: workout, aboveModal: "1" },
  });
  await press("Workout options");
  await press("Save as routine");
  expect(pushRoute).toHaveBeenLastCalledWith({
    pathname: "/routine/new",
    params: { fromWorkout: workout, aboveModal: "1" },
  });
  // And back to an exercise's page, one level further.
  await open(ExerciseScreen, exercises[0].params);
  expect(links()[0]).toMatchObject({ params: { aboveModal: "1" } });
});

it("keeps the workout menu beside Review while the details have a sync issue", async () => {
  detailId = beginWorkout(store);
  const entry = addExercise(store, detailId, EXERCISES.bench, 30);
  const first = store.list("workout_set", { parentId: entry })[0];
  if (!first) throw Error("Missing bench set");
  logSet(store, first.id, { weightKg: 40, reps: 8 });
  finishWorkout(store, detailId, { countForRoutine: false });
  // The workout's rest is changed here and, differently, on another device.
  store.put("workout_rest", detailId, { workoutId: detailId, seconds: 60 });
  store.applyPushResults(
    store.prepareSubmissions("2.0").map(({ submission }, i) => ({
      submissionId: submission.submissionId,
      status: "accepted",
      revision: i + 1,
    })),
  );
  store.put("workout_rest", detailId, { workoutId: detailId, seconds: 75 });
  store.applyPull(
    [
      {
        kind: "workout_rest",
        id: detailId,
        state: "live",
        revision: 50,
        content: { workoutId: detailId, seconds: 30 },
      },
    ],
    50,
  );
  await act(() => root.render(h(WorkoutDetailScreen)));
  expect(host.querySelector('[aria-label="Review sync issue"]')).not.toBeNull();
  await press("Workout options");
  await press("Add exercise");
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  await press("Workout options");
  await press("Save as routine");
  expect(pushRoute).toHaveBeenCalledWith({
    pathname: "/routine/new",
    params: { fromWorkout: detailId },
  });
});

it("returns a directly opened workout to History or its source exercise", async () => {
  detailId = "missing-workout";
  canGoBack.mockReturnValue(false);
  const open = () => act(() => root.render(h(WorkoutDetailScreen)));
  // A link saved while the calendar screen existed opens on History now.
  detailReturn = { back: "Calendar", from: "progress" };
  await open();
  await press("History");
  expect(replaceRoute).toHaveBeenLastCalledWith("/history");

  detailReturn = { back: "Calendar", fromExercise: "my-calendar-exercise" };
  await open();
  await press("Calendar");
  expect(replaceRoute).toHaveBeenLastCalledWith({
    pathname: "/exercise/[id]",
    params: { id: "my-calendar-exercise" },
  });

  detailReturn = { back: "Old exercise link" };
  await open();
  await press("History");
  expect(replaceRoute).toHaveBeenLastCalledWith("/history");
  canGoBack.mockReturnValue(true);
  await open();
  await press("Old exercise link");
  expect(backRoute).toHaveBeenCalledOnce();
});

it("links both records and past sessions back to the exercise that opened them", async () => {
  const workout = beginWorkout(store);
  const entry = addExercise(store, workout, EXERCISES.bench, 60);
  const set = store.list("workout_set", { parentId: entry })[0];
  if (!set) throw Error("Missing bench set");
  logSet(store, set.id, { weightKg: 42, reps: 8 });
  finishWorkout(store, workout, { title: "Press practice", countForRoutine: false });
  detailId = EXERCISES.bench.id;
  await act(() => root.render(h(ExerciseScreen)));
  const destination = (text: string) => {
    const link = Array.from(host.querySelectorAll<HTMLElement>("[data-destination]")).find((node) =>
      node.textContent?.includes(text),
    );
    return JSON.parse(link?.dataset.destination ?? "null");
  };
  const expected = {
    pathname: "/workout/[id]",
    params: { id: workout, back: "Bench Press", fromExercise: EXERCISES.bench.id },
  };
  expect(destination("Heaviest weight")).toEqual(expected);
  // The session log is on the same page, and marks the session that set records.
  expect(destination("Press practice")).toEqual(expected);
  const row = Array.from(host.querySelectorAll<HTMLElement>("[data-destination]")).find((node) =>
    node.textContent?.includes("Press practice"),
  );
  expect(row?.textContent).toContain("42×8");
  expect(row?.textContent).toContain("record");
});

it("shows the chart and records before the sessions wherever the exercise is opened from", async () => {
  // Nine sessions: one more than the list shows before "Show all".
  const workouts: string[] = [];
  for (let i = 0; i < 9; i++) {
    const workout = beginWorkout(store);
    const entry = addExercise(store, workout, EXERCISES.bench, 30);
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set) throw Error("Missing bench set");
    logSet(store, set.id, { weightKg: 40 + i, reps: 8 });
    finishWorkout(store, workout, { title: `Press day ${i + 1}`, countForRoutine: false });
    workouts.push(workout);
  }
  const active = beginWorkout(store);
  const liveEntry = addExercise(store, active, EXERCISES.bench, 0);
  const sessionRows = () =>
    Array.from(host.querySelectorAll<HTMLElement>("[data-destination]")).filter((link) =>
      link.textContent?.includes("Press day"),
    );
  const origins = [
    { name: "Exercises", entry: undefined, from: {} },
    { name: "Current workout", entry: liveEntry, from: {} },
    { name: "Workout", entry: undefined, from: { workoutId: workouts[0] } },
    { name: "Records", entry: undefined, from: { from: "records" } },
    { name: "Progress", entry: undefined, from: { from: "progress" } },
  ];
  for (const origin of origins) {
    detailId = EXERCISES.bench.id;
    activeEntryId = origin.entry;
    detailReturn = origin.from;
    await act(() => root.render(h("div")));
    await act(() => root.render(h(ExerciseScreen)));
    const text = host.textContent ?? "";
    expect(host.querySelector(`[aria-label="Back to ${origin.name}"]`)).not.toBeNull();
    const records = text.indexOf("Personal records");
    expect(text.indexOf("Pinned notes")).toBeGreaterThan(-1);
    expect(text.indexOf("Pinned notes")).toBeLessThan(records);
    expect(records).toBeLessThan(text.indexOf("Sessions · 9"));
    expect(sessionRows()).toHaveLength(8);
    expect(text).toContain("Show all 9 sessions");
  }
  await press("Show all 9 sessions");
  expect(sessionRows()).toHaveLength(9);
  expect(JSON.parse(sessionRows()[0]?.dataset.destination ?? "null")).toMatchObject({
    pathname: "/workout/[id]",
    params: { id: workouts.at(-1) },
  });
  canGoBack.mockReturnValue(false);
  await press("Back to Progress");
  expect(replaceRoute).toHaveBeenLastCalledWith("/progress");
  detailReturn = { from: "records" };
  await act(() => root.render(h("div")));
  await act(() => root.render(h(ExerciseScreen)));
  await press("Back to Records");
  expect(replaceRoute).toHaveBeenLastCalledWith("/records");
});

it("shows each superset on the live and completed cards independently of its template", async () => {
  const groups = [9, 0, null, 9, 0, 27];
  const plan = groups.map((supersetId, i) => ({
    id: `entry-${i}`,
    exerciseId: EXERCISES.bench.id,
    exerciseName: `Press ${i + 1}`,
    exerciseType: "weight_reps",
    supersetId,
    restSeconds: 60,
    useRepRange: false,
    sets: [
      {
        id: `target-${i}`,
        type: "normal",
        weightKg: 30,
        reps: 6,
        durationSeconds: null,
        distanceMeters: null,
        count: null,
        rpe: null,
        repRangeMin: null,
        repRangeMax: null,
      },
    ],
  }));
  const template = {
    title: "Paired presses",
    folderId: null,
    position: 0,
    exercises: plan,
  };
  store.put("routine", "paired", template);
  detailId = beginWorkout(store, "paired");
  store.put("routine", "paired", {
    ...template,
    exercises: plan.map((e) => ({ ...e, supersetId: null })),
  });
  const entries = store.list("workout_exercise", { parentId: detailId });
  for (const entry of entries) {
    const first = store.list("workout_set", { parentId: entry.id })[0];
    if (!first) throw Error("Missing workout set");
    logSet(store, first.id, { weightKg: 30, reps: 6 });
  }
  await act(() => root.render(h(ActiveWorkoutScreen)));
  const expected = [
    ["Press 1", "Superset 1"],
    ["Press 2", "Superset 2"],
    ["Press 3", null],
    ["Press 4", "Superset 1"],
    ["Press 5", "Superset 2"],
    ["Press 6", null],
  ];
  const groupOn = (element: Element | null) =>
    element?.textContent?.match(/Superset \d+/)?.[0] ?? null;
  // Each card names its exercise and, on the line under it, the superset it belongs to.
  const headings = Array.from(
    host.querySelectorAll<HTMLButtonElement>('button[role="link"]'),
  ).filter((el) => /^Press \d$/.test(el.getAttribute("aria-label") ?? ""));
  expect(
    headings.map((heading) => [
      heading.getAttribute("aria-label"),
      // The line under the name (after the name), before its rest button.
      groupOn(heading.nextElementSibling?.nextElementSibling?.firstElementChild ?? null),
    ]),
  ).toEqual(expected);
  finishWorkout(store, detailId, {
    title: "Paired presses",
    countForRoutine: false,
  });
  await act(() => root.render(h(WorkoutDetailScreen)));
  const exerciseLinks = Array.from(host.querySelectorAll("[data-destination]")).filter((link) =>
    link.textContent?.endsWith("Trend ›"),
  );
  expect(
    exerciseLinks.map((link) => [
      link.textContent?.replace(/Trend ›$/, ""),
      groupOn(link.parentElement),
    ]),
  ).toEqual(expected);
});

it("makes and leaves a superset from the ⋯ menu, resting once per round", async () => {
  const workout = beginWorkout(store);
  const bench = addExercise(store, workout, EXERCISES.bench, 90);
  const row = addExercise(store, workout, EXERCISES.row, 60);
  for (const entry of [bench, row])
    for (const set of store.list("workout_set", { parentId: entry }))
      if (set.content) store.put("workout_set", set.id, { ...set.content, weightKg: 50, reps: 8 });
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  const supersets = () =>
    [bench, row].map((id) => store.get("workout_exercise", id)?.content?.supersetId);
  const chips = () =>
    Array.from(host.querySelectorAll('button[aria-label^="Rest "]')).map((chip) =>
      chip.getAttribute("aria-label"),
    );
  await render();
  await press("Manage Barbell Row");
  await press("Superset with Bench Press");
  await render();
  const [first, second] = supersets();
  expect(first).not.toBeNull();
  expect(second).toBe(first);
  // The superset's card says its round and the rest after it, Row's, once for both.
  const round = () => host.textContent?.match(/Superset · (round \d of \d|done)/)?.[1] ?? null;
  expect(chips()).toEqual(["Rest 1:00 after each round of Superset 1. Change it"]);
  expect(round()).toBe("round 1 of 1");
  // Going to its first exercise shows the header too.
  reveal.mockClear();
  await press("Jump to Bench Press, 0 of 1 set done");
  expect(reveal).toHaveBeenCalledOnce();
  expect(reveal.mock.lastCall?.[0].textContent).toMatch(/^Superset · round 1 of 1/);
  // Bench leads on to Row with no rest; Row ends the round and the rest starts.
  await press("Log set 1", 0);
  expect(readWorkoutRest(store, workout)).toBeNull();
  expect(round()).toBe("round 1 of 1");
  await press("Log set 1", 0);
  expect(readWorkoutRest(store, workout)?.totalSeconds).toBe(60);
  expect(round()).toBe("done");
  await press("Manage Bench Press");
  await press("Leave superset");
  await render();
  expect(supersets()).toEqual([null, null]);
  expect(round()).toBeNull();
  expect(chips()).toEqual([
    "Rest 1:30 for Bench Press. Change it",
    "Rest 1:00 for Barbell Row. Change it",
  ]);
});

it("keeps what is open on a card when it joins and leaves a superset, and changes the shared rest", async () => {
  const workout = beginWorkout(store);
  const bench = addExercise(store, workout, EXERCISES.bench, 90);
  const row = addExercise(store, workout, EXERCISES.row, 60);
  const set = store.list("workout_set", { parentId: row })[0];
  if (!set) throw Error("Missing row set");
  logSet(store, set.id, { weightKg: 50, reps: 8 });
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  const fold = () => host.querySelector('button[aria-label="Fold Barbell Row"]');
  await render();
  // Row is finished and folded; opened again it stays open until it is folded.
  await press("Barbell Row, done");
  expect(fold()).not.toBeNull();
  await press("Manage Barbell Row");
  await press("Superset with Bench Press");
  await render();
  expect(host.textContent).toContain("Superset · round 1 of 1");
  expect(fold()).not.toBeNull();

  await press("Rest 1:00 after each round of Superset 1. Change it");
  await press("Type");
  for (const key of "200") await pressKey(key);
  await press("Set rest to 2:00");
  expect([bench, row].map((id) => store.get("workout_exercise", id)?.content?.restSeconds)).toEqual(
    [120, 120],
  );

  await press("Manage Barbell Row");
  await press("Leave superset");
  await render();
  expect(host.textContent).not.toContain("Superset · ");
  expect(fold()).not.toBeNull();
});

it("folds a finished superset exercise and adds a set to it from its part of the card", async () => {
  const workout = beginWorkout(store);
  const ids = [EXERCISES.bench, EXERCISES.row].map((exercise) => {
    const id = addExercise(store, workout, exercise, 60);
    const row = store.get("workout_exercise", id);
    if (!row?.content) throw Error("Missing entry");
    store.put("workout_exercise", id, { ...row.content, supersetId: 0 });
    const set = store.list("workout_set", { parentId: id })[0];
    if (!set) throw Error("Missing set");
    logSet(store, set.id, { weightKg: 50, reps: 8 });
    return id;
  });
  const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
  const button = (label: string) => host.querySelector(`button[aria-label="${label}"]`);
  const setCounts = () => ids.map((id) => store.list("workout_set", { parentId: id }).length);
  await render();
  expect(host.textContent).toContain("Superset · done");

  // Only the exercise opened again offers Fold, by name and in words.
  await press("Barbell Row, done");
  expect(button("Fold Bench Press")).toBeNull();
  expect(button("Fold Barbell Row")?.textContent).toBe("Fold");
  await press("Fold Barbell Row");
  expect(button("Barbell Row, done")).not.toBeNull();
  expect(button("Fold Barbell Row")).toBeNull();

  // Its Add set adds to it, not to its partner, and leaves nothing to fold.
  await press("Barbell Row, done");
  const add = Array.from(host.querySelectorAll("button")).find(
    (el) => el.textContent === "Add set" && !el.closest("[hidden]"),
  );
  await act(() => add?.click());
  await render();
  expect(setCounts()).toEqual([1, 2]);
  expect(button("Fold Barbell Row")).toBeNull();
  expect(button("Barbell Row, done")).toBeNull();
  expect(button("Bench Press, done")).not.toBeNull();
});

it("jumps between exercises from the progress bar without checking off sets", async () => {
  const workout = beginWorkout(store);
  const first = addExercise(store, workout, EXERCISES.bench, 60);
  addExercise(store, workout, EXERCISES.squat, 60);
  const second = addExercise(store, workout, EXERCISES.bench, 60);
  const third = addExercise(store, workout, EXERCISES.squat, 60);
  for (const id of [first, second, third]) {
    const row = store.get("workout_exercise", id);
    if (!row?.content) throw Error("Missing entry");
    store.put("workout_exercise", id, { ...row.content, supersetId: 0 });
  }
  await act(() => root.render(h(ActiveWorkoutScreen)));
  await typeInto("kg for set 1", "72.5");
  await press("Done typing");
  const heading = (name: string, occurrence: number) =>
    host.querySelectorAll<HTMLButtonElement>(`button[aria-label="${name}"]`)[occurrence];
  const links = () =>
    Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-label^="Jump to "]'));
  const jump = async (index: number) => {
    const link = links()[index];
    if (!link) throw Error("Missing progress bar segment");
    await act(() => link.click());
  };
  // Apart in the list, a superset's exercises keep their own cards, each saying its superset.
  expect(host.textContent).not.toContain("Superset · ");
  expect(host.textContent?.match(/Superset 1/g)).toHaveLength(3);
  expect(
    host.querySelectorAll(
      'button[aria-label="Rest 1:00 after each round of Superset 1. Change it"]',
    ),
  ).toHaveLength(3);
  // Earlier cards can grow without a fresh layout event on this destination.
  addSet(store, first);
  const before = readWorkoutTree(store, workout);
  await act(() => root.render(h(ActiveWorkoutScreen)));
  const destination = heading("Bench Press", 1);
  if (!destination) throw Error("Missing second bench press heading");
  reveal.mockClear();
  await jump(2);
  expect(reveal).toHaveBeenCalledExactlyOnceWith(destination.closest("[data-place]"), "start");
  expect(document.activeElement).toBe(heading("Bench Press", 1));
  await jump(3);
  expect(document.activeElement).toBe(heading("Squat", 1));
  await jump(0);
  expect(document.activeElement).toBe(heading("Bench Press", 0));
  const platform = Platform.OS;
  Object.assign(Platform, { OS: "ios" });
  const weight = host.querySelector<HTMLButtonElement>('[aria-label="kg for set 1"]');
  if (!weight) throw Error("Missing first set weight");
  try {
    weight.focus();
    expect(document.activeElement).toBe(weight);
    await jump(0);
    expect(document.activeElement).not.toBe(weight);
  } finally {
    Object.assign(Platform, { OS: platform });
  }
  expect(fieldText("kg for set 1")).toBe("72.5");
  expect(readWorkoutTree(store, workout)).toEqual(before);
});

describe("the logging dock and the number pad", () => {
  /** A finished bench session of 80 × 8 sets, so the next one has last time's values. */
  const benchBefore = (sets: number) => {
    const past = beginWorkout(store);
    const entry = addExercise(store, past, EXERCISES.bench, 0);
    for (let i = 1; i < sets; i++) addSet(store, entry);
    for (const set of store.list("workout_set", { parentId: entry }))
      logSet(store, set.id, { weightKg: 80, reps: 8 });
    finishWorkout(store, past, { title: "Earlier", countForRoutine: false });
  };
  const sets = (entry: string) =>
    store
      .list("workout_set", { parentId: entry })
      .map((set) => set.content as unknown as WorkoutSet);
  const nextKey = () =>
    host
      .querySelector('button[aria-label^="Next: "], button[aria-label="Done"]')
      ?.getAttribute("aria-label");

  it("walks fields with Next, with last time's reps still leading the next set", async () => {
    benchBefore(2);
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 0);
    addSet(store, bench);
    const squat = addExercise(store, workout, EXERCISES.squat, 0);
    await act(() => root.render(h(ActiveWorkoutScreen)));
    expect(fieldText("kg for set 1")).toBe("80");
    await press("kg for set 1");
    expect(nextKey()).toBe("Next: reps");
    // Next takes the suggestion as it is.
    await press("Next: reps");
    await pressKey("1");
    await pressKey("0");
    expect(fieldText("reps for set 1")).toBe("10");
    expect(nextKey()).toBe("Next: set 2");
    await press("Next: set 2");
    expect(fieldText("reps for set 2")).toBe("8");
    await pressKey("8");
    await pressKey("5");
    await press("Next: reps");
    expect(nextKey()).toBe("Next: Squat · set 1");
    await press("Next: Squat · set 1");
    expect(nextKey()).toBe("Next: reps");
    await press("Done typing");
    expect(nextKey()).toBeUndefined();
    // Typing records nothing until a set is logged.
    expect(sets(bench).map((set) => set.completedAt)).toEqual([null, null]);
    await press("Log set 1");
    await press("Log set 2");
    expect(sets(bench).map(({ weightKg, reps }) => [weightKg, reps])).toEqual([
      [80, 10],
      [85, 8],
    ]);
    expect(sets(squat)[0]?.completedAt).toBeNull();
  });

  it("fills every empty set after the one typed into, until another value is typed", async () => {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 0);
    for (let i = 0; i < 3; i++) addSet(store, bench);
    await act(() => root.render(h(ActiveWorkoutScreen)));
    expect(fieldText("kg for set 4")).toBe("–");
    await typeInto("kg for set 1", "60");
    await typeInto("reps for set 1", "8");
    await typeInto("reps for set 3", "6");
    await press("Done typing");
    expect(
      [2, 3, 4].map((n) => [fieldText(`kg for set ${n}`), fieldText(`reps for set ${n}`)]),
    ).toEqual([
      ["60", "8"],
      ["60", "6"],
      ["60", "6"],
    ]);
    for (const n of [1, 2, 3, 4]) await press(`Log set ${n}`);
    expect(sets(bench).map(({ weightKg, reps }) => [weightKg, reps])).toEqual([
      [60, 8],
      [60, 8],
      [60, 6],
      [60, 6],
    ]);
  });

  it("keeps last time's values in later sets, and fills only sets without them", async () => {
    benchBefore(2);
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 0);
    addSet(store, bench);
    addSet(store, bench);
    await act(() => root.render(h(ActiveWorkoutScreen)));
    expect(fieldText("kg for set 2")).toBe("80");
    expect(fieldText("kg for set 3")).toBe("–");
    await typeInto("kg for set 1", "85");
    await typeInto("reps for set 1", "6");
    await press("Done typing");
    // Set 2 has a set from last time, so it keeps it; set 3 has none and takes today's.
    expect([fieldText("kg for set 2"), fieldText("reps for set 2")]).toEqual(["80", "8"]);
    expect([fieldText("kg for set 3"), fieldText("reps for set 3")]).toEqual(["85", "6"]);
    // Logging set 1 changes none of that.
    await press("Log set 1");
    expect([fieldText("kg for set 2"), fieldText("reps for set 2")]).toEqual(["80", "8"]);
    expect([fieldText("kg for set 3"), fieldText("reps for set 3")]).toEqual(["85", "6"]);
    // Set 3 follows the nearest logged set once there is one.
    await press("Log set 2");
    expect([fieldText("kg for set 3"), fieldText("reps for set 3")]).toEqual(["80", "8"]);
    await press("Log set 3");
    expect(sets(bench).map(({ weightKg, reps }) => [weightKg, reps])).toEqual([
      [85, 6],
      [80, 8],
      [80, 8],
    ]);
  });

  it("keeps a routine's own targets in later sets, carrying only into sets with the same", async () => {
    const routine = createRoutine(
      store,
      "Pyramid",
      null,
      [
        {
          id: "bench",
          exercise: EXERCISES.bench,
          sets: [
            { id: "warmup", type: "warmup", values: { weight: "40", reps: "10" } },
            { id: "light", values: { weight: "60", reps: "8" } },
            { id: "top1", values: { weight: "70", reps: "6" } },
            { id: "top2", values: { weight: "70", reps: "6" } },
          ],
        },
      ],
      readSettings(store),
    );
    const workout = beginWorkout(store, routine);
    const bench = readWorkoutTree(store, workout)?.entries[0]?.entry.id ?? "";
    await act(() => root.render(h(ActiveWorkoutScreen)));
    const row = (set: string) => [fieldText(`kg for set ${set}`), fieldText(`reps for set ${set}`)];
    await typeInto("kg for set W", "45");
    await press("Done typing");
    // The warm-up's weight stays out of the working sets, which plan weights of their own.
    expect([row("W"), row("1"), row("2"), row("3")]).toEqual([
      ["45", "10"],
      ["60", "8"],
      ["70", "6"],
      ["70", "6"],
    ]);
    await typeInto("kg for set 2", "72.5");
    await press("Done typing");
    expect(row("3")).toEqual(["72.5", "6"]);
    for (const set of ["W", "1", "2", "3"]) await press(`Log set ${set}`);
    expect(sets(bench).map(({ weightKg, reps }) => [weightKg, reps])).toEqual([
      [45, 10],
      [60, 8],
      [72.5, 6],
      [72.5, 6],
    ]);
  });

  it("logs the dock's set with its steppers, then shows only the rest until it is skipped", async () => {
    benchBefore(2);
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 90);
    addSet(store, bench);
    await act(() => root.render(h(ActiveWorkoutScreen)));
    await press("More weight, 2.5 kg");
    expect(fieldText("kg for set 1")).toBe("82.5");
    await press("Less reps");
    await press("Log set 1 of Bench Press");
    expect(sets(bench)[0]).toMatchObject({
      weightKg: 82.5,
      reps: 7,
      completedAt: expect.any(String),
    });
    // Resting: the timer is the whole dock, with the set that comes next.
    expect(host.textContent).toContain("Skip");
    expect(host.textContent).toContain("Up next · Bench Press · set 2/2");
    expect(host.querySelector('[aria-label="Log set 2 of Bench Press"]')).toBeNull();
    await press("Skip");
    expect(host.textContent).not.toContain("Skip");
    // Set 2 keeps last time's values rather than set 1's.
    expect(fieldText("kg for set 2")).toBe("80");
    expect(fieldText("reps for set 2")).toBe("8");
    await press("Log set 2 of Bench Press");
    expect(sets(bench)[1]).toMatchObject({ weightKg: 80, reps: 8 });
    expect(host.textContent).toContain("All sets logged");
    await press("Skip");
    expect(host.textContent).toContain("Finish workout");
  });

  /** The workout screen with the Live Activity beside it, which records what it offers. */
  const withLockScreen = () => {
    const shown = { set: "" };
    const render = () =>
      act(() =>
        root.render(h(Fragment, null, h(ActiveWorkoutScreen), h(LockScreenProbe, { shown }))),
      );
    return { shown, render };
  };
  const toBackground = () =>
    act(() => {
      for (const listener of appState.listeners) listener("background");
    });
  const dockOffers = (label: string) => host.querySelector(`[aria-label="Log ${label}"]`) !== null;

  it("logs an edited later set from the dock, while the lock screen keeps to the order", async () => {
    benchBefore(3);
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 0);
    addSet(store, bench);
    addSet(store, bench);
    const { shown, render } = withLockScreen();
    await render();
    await press("Log set 1 of Bench Press");
    // Set 3 changed ahead of time: in the app the dock offers the set it shows.
    await typeInto("reps for set 3", "6");
    await press("Done typing");
    expect(dockOffers("set 3 of Bench Press")).toBe(true);
    expect(shown.set).toBe("Bench Press · set 2");
    // Locking the phone drops the pick, so the app agrees with the lock screen when it is back.
    await toBackground();
    expect(dockOffers("set 2 of Bench Press")).toBe(true);
    expect(shown.set).toBe("Bench Press · set 2");
    expect(fieldText("reps for set 3")).toBe("6");
    await press("Log set 2 of Bench Press");
    expect(sets(bench).map((set) => set.completedAt !== null)).toEqual([true, true, false]);
    expect(dockOffers("set 3 of Bench Press")).toBe(true);
  });

  it("keeps a set picked while it is still being typed as the app goes to the background", async () => {
    benchBefore(3);
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 0);
    addSet(store, bench);
    addSet(store, bench);
    const { shown, render } = withLockScreen();
    await render();
    await press("Log set 1 of Bench Press");
    await typeInto("reps for set 3", "6");
    await toBackground();
    // Back in the app, the pad is still on set 3 and the dock agrees with it.
    await pressKey("5");
    await press("Done typing");
    expect(fieldText("reps for set 3")).toBe("65");
    expect(fieldText("reps for set 2")).toBe("8");
    expect(dockOffers("set 3 of Bench Press")).toBe(true);
    expect(shown.set).toBe("Bench Press · set 2");
    // Left again with nothing open, the pick goes.
    await toBackground();
    expect(dockOffers("set 2 of Bench Press")).toBe(true);
  });

  it("keeps the selected exercise through the background, at its next set in order", async () => {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 0);
    addSet(store, bench);
    const squat = addExercise(store, workout, EXERCISES.squat, 0);
    addSet(store, squat);
    for (const set of [...sets(bench), ...sets(squat)]) expect(set.completedAt).toBeNull();
    const { shown, render } = withLockScreen();
    await render();
    expect(shown.set).toBe("Bench Press · set 1");
    // Squat's second set, picked by typing into it, moves the workout over to squat.
    await press("reps for set 2", 1);
    await pressKey("5");
    await press("Done typing");
    expect(dockOffers("set 2 of Squat")).toBe(true);
    expect(shown.set).toBe("Squat · set 1");
    await toBackground();
    expect(dockOffers("set 1 of Squat")).toBe(true);
    expect(shown.set).toBe("Squat · set 1");
  });

  it("opens the missing reps on the pad when the dock can't log a set, then logs what was typed", async () => {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 0);
    await act(() => root.render(h(ActiveWorkoutScreen)));
    await press("Log set 1 of Bench Press");
    expect(sets(bench)[0]?.completedAt).toBeNull();
    expect(host.textContent).toContain("Enter reps to log this set.");
    expect(host.textContent).toContain("Set 1 · reps");
    await pressKey("6");
    await press("Done");
    await press("Log set 1 of Bench Press");
    expect(sets(bench)[0]).toMatchObject({
      weightKg: null,
      reps: 6,
      completedAt: expect.any(String),
    });
  });

  it("corrects a logged set from its row and keeps it logged", async () => {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 0);
    const [set] = store.list("workout_set", { parentId: bench });
    if (!set) throw Error("Missing set");
    logSet(store, set.id, { weightKg: 60, reps: 8 });
    const completedAt = store.get("workout_set", set.id)?.content?.completedAt;
    await act(() => root.render(h(ActiveWorkoutScreen)));
    await typeInto("reps for set 1", "10");
    expect(host.textContent).toContain("Set 1 · reps · logged");
    // Nothing is saved until the field is left.
    expect(sets(bench)[0]?.reps).toBe(8);
    await press("Done typing");
    expect(sets(bench)[0]).toMatchObject({ weightKg: 60, reps: 10, completedAt });
    // Emptying a field on the pad clears that value, and the set stays logged.
    await press("kg for set 1");
    await pressKey("Delete");
    await press("Done typing");
    expect(sets(bench)[0]).toMatchObject({ weightKg: null, reps: 10, completedAt });
  });

  it("changes the running rest and the exercise's next ones from the rest dialog", async () => {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 90);
    addSet(store, bench);
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    onTestFinished(() => now.mockRestore());
    await act(() => root.render(h(ActiveWorkoutScreen)));
    await typeInto("reps for set 1", "5");
    await press("Log set 1");
    await press("Rest, 1:30 left of 1:30. Change the rest time");
    expect(host.textContent).toContain("This rest, and the next ones for this exercise");
    now.mockReturnValue(1_020_000);
    await press("2:00");
    await press("Set rest to 2:00");
    expect(store.get("workout_exercise", bench)?.content?.restSeconds).toBe(120);
    // The countdown now runs for 2 minutes (counted from when it began: see retimeRest).
    expect(
      host.querySelector(
        '[aria-label^="Rest, "][aria-label$=" left of 2:00. Change the rest time"]',
      ),
    ).not.toBeNull();
    expect(host.querySelector('[aria-label="Set rest to 2:00"]')).toBeNull();
  });

  it("keeps the running rest when the new length has already passed", async () => {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 90);
    addSet(store, bench);
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    onTestFinished(() => now.mockRestore());
    await act(() => root.render(h(ActiveWorkoutScreen)));
    await typeInto("reps for set 1", "5");
    await press("Log set 1");
    await press("Rest, 1:30 left of 1:30. Change the rest time");
    // A minute in, the rest is shortened to 45 seconds: that applies from the next rest.
    now.mockReturnValue(1_060_000);
    await press("0:45");
    await press("Set rest to 0:45");
    expect(store.get("workout_exercise", bench)?.content?.restSeconds).toBe(45);
    // Still the 1:30 rest. (The clock in its label moves on the next tick.)
    const running = host.querySelector<HTMLElement>(
      '[aria-label^="Rest, "][aria-label$=" left of 1:30. Change the rest time"]',
    );
    expect(running).not.toBeNull();
    // The next set rests for the new length.
    await typeInto("reps for set 2", "5");
    await press("Log set 2");
    await press("Rest, 0:45 left of 0:45. Change the rest time");
    // Off still ends a running rest.
    await press("Off");
    await press("Set rest to Off");
    expect(store.get("workout_exercise", bench)?.content?.restSeconds).toBe(0);
    expect(host.querySelector('[aria-label^="Rest, "]')).toBeNull();
  });

  it("closes the rest dialog before the workout is left in any way", async () => {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 90);
    await act(() => root.render(h(ActiveWorkoutScreen)));
    const restDialog = () => host.querySelector('[aria-label="Rest time"]');
    const openRest = () => press("Rest 1:30 for Bench Press. Change it");

    await openRest();
    expect(restDialog()).not.toBeNull();
    await press("Finish");
    expect(pushRoute).toHaveBeenCalledWith("/workout/finish");
    expect(restDialog()).toBeNull();

    await openRest();
    canGoBack.mockReturnValue(true);
    await press("Minimise workout");
    expect(backRoute).toHaveBeenCalled();
    expect(restDialog()).toBeNull();

    // Opened again from the mini-player. The notes tile leaves for the notes screen when a note
    // needs a sync review.
    const problems = store.problems.bind(store);
    const review = vi.spyOn(store, "problems").mockImplementation(() => [
      ...problems(),
      {
        kind: "workout_note",
        id: "rejected",
        content: { workoutId: workout, pinned: false, text: "Seat 3", createdAt: "", agent: null },
      } as never,
    ]);
    change(() => {});
    try {
      await act(() => root.render(h(ActiveWorkoutScreen)));
      await openRest();
      await press("Workout notes, 0, review sync issue");
      expect(pushRoute).toHaveBeenLastCalledWith({
        pathname: "/workout/notes/[id]",
        params: { id: workout, aboveModal: "1" },
      });
      expect(restDialog()).toBeNull();
    } finally {
      review.mockRestore();
      change(() => {});
    }
    await act(() => root.render(h(ActiveWorkoutScreen)));

    // However else the screen is left, it closes as the screen goes out of sight.
    await openRest();
    expect(blurListeners.size).toBeGreaterThan(0);
    await act(() => {
      for (const listener of blurListeners) listener();
    });
    expect(restDialog()).toBeNull();
    // Nothing was changed on the way.
    expect(store.get("workout_exercise", bench)?.content?.restSeconds).toBe(90);
  });

  it("turns an exercise's rest off from Off, the length after the longest", async () => {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 90);
    await act(() => root.render(h(ActiveWorkoutScreen)));
    await press("Rest 1:30 for Bench Press. Change it");
    const lengths = Array.from(host.querySelectorAll('[aria-label="Rest time"] [role="radio"]'))
      .map((radio) => radio.getAttribute("aria-label") ?? "")
      .filter((label) => /^(\d|Off)/.test(label));
    expect(lengths.slice(-2)).toEqual(["5:00", "Off"]);
    await press("Off");
    await press("Set rest to Off");
    expect(store.get("workout_exercise", bench)?.content?.restSeconds).toBe(0);
    expect(host.querySelector('[aria-label="Rest off for Bench Press. Change it"]')).not.toBeNull();
  });

  it("jumps to an exercise from its segment, which the dock then logs", async () => {
    const workout = beginWorkout(store);
    addExercise(store, workout, EXERCISES.bench, 0);
    addExercise(store, workout, EXERCISES.squat, 0);
    await act(() => root.render(h(ActiveWorkoutScreen)));
    const squat = host.querySelector<HTMLButtonElement>('button[aria-label="Squat"]');
    if (!squat) throw Error("Missing squat heading");
    reveal.mockClear();
    expect(host.querySelector('[aria-label="Log set 1 of Bench Press"]')).not.toBeNull();
    await press("Jump to Squat, 0 of 1 set done");
    expect(reveal).toHaveBeenCalledExactlyOnceWith(squat.closest("[data-place]"), "start");
    expect(document.activeElement).toBe(squat);
    expect(host.querySelector('[aria-label="Log set 1 of Squat"]')).not.toBeNull();
  });

  it("moves the dock to the next exercise of a superset after each logged set", async () => {
    supersetWorkout();
    const screen = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await screen();
    await press("Log set 1 of Bench Press");
    await screen();
    expect(host.querySelector('[aria-label="Log set 1 of Squat"]')).not.toBeNull();
    await press("Log set 1 of Squat");
    await screen();
    expect(host.querySelector('[aria-label="Log set 2 of Bench Press"]')).not.toBeNull();
    await press("Log set 2 of Bench Press");
    await screen();
    await press("Log set 2 of Squat");
    await screen();
    expect(host.querySelector('[aria-label^="Log set"]')).toBeNull();
  });
});

/** A bench and squat superset of two sets each, with last time's values to log them from. */
function supersetWorkout() {
  const past = beginWorkout(store);
  for (const [exercise, weightKg] of [
    [EXERCISES.bench, 80],
    [EXERCISES.squat, 105],
  ] as const) {
    const id = addExercise(store, past, exercise, 0);
    addSet(store, id);
    for (const set of store.list("workout_set", { parentId: id }))
      logSet(store, set.id, { weightKg, reps: 5 });
  }
  finishWorkout(store, past, { countForRoutine: false });
  const workout = beginWorkout(store);
  for (const exercise of [EXERCISES.bench, EXERCISES.squat]) {
    const id = addExercise(store, workout, exercise, 0);
    addSet(store, id);
    const row = store.get("workout_exercise", id);
    if (!row?.content) throw Error("Missing entry");
    store.put("workout_exercise", id, { ...row.content, supersetId: 0 });
  }
  return workout;
}

function PlayerProbe({ capture }: { capture: (frame: ReturnType<typeof workoutFrame>) => void }) {
  capture(workoutFrame(useWorkoutPlayer(), Date.now(), true, "dark"));
  return null;
}

/** What the Live Activity offers to log: the selected exercise's next set in order. */
function LockScreenProbe({ shown }: { shown: { set: string } }) {
  const player = useWorkoutPlayer();
  shown.set = player ? `${player.name} · ${player.setName}` : "";
  return null;
}

function WorkoutCommitProbe({ onCommit }: { onCommit: () => void }) {
  useLayoutEffect(onCommit, [onCommit]);
  return h(ActiveWorkoutScreen);
}

describe("the minimised workout", () => {
  it("logs the set picked on the workout screen, as its dock would", async () => {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 0);
    addSet(store, bench);
    addSet(store, bench);
    const sets = () => store.list("workout_set", { parentId: bench });
    for (const set of sets()) updateSet(store, set.id, { weightKg: 60, reps: 8 });
    await act(() => root.render(h(ActiveWorkoutScreen)));
    await press("Log set 1 of Bench Press");
    await typeInto("reps for set 3", "6");
    await press("Done typing");
    await act(() => root.render(h(MiniPlayer)));
    expect(host.querySelector('[aria-label="Log set 3 of Bench Press"]')).not.toBeNull();
    await press("Log set 3 of Bench Press");
    expect(sets().map((set) => set.content?.completedAt !== null)).toEqual([true, false, true]);
    expect(store.get("workout_set", sets()[2]?.id ?? "")?.content).toMatchObject({ reps: 6 });
  });

  it("logs a superset in turn, moving to the next exercise after each set", async () => {
    supersetWorkout();
    const mini = () => act(() => root.render(h(MiniPlayer)));
    await mini();
    await press("Log set 1 of Bench Press");
    await mini();
    expect(host.querySelector('[aria-label="Log set 1 of Squat"]')).not.toBeNull();
    await press("Log set 1 of Squat");
    await mini();
    expect(host.querySelector('[aria-label="Log set 2 of Bench Press"]')).not.toBeNull();
  });

  it("logs a working set at its own target, not at the warm-up's weight", () => {
    const routine = createRoutine(
      store,
      "Warm-up first",
      null,
      [
        {
          id: "bench",
          exercise: EXERCISES.bench,
          sets: [
            { id: "warmup", type: "warmup", values: { weight: "40", reps: "10" } },
            { id: "work", values: { weight: "60", reps: "8" } },
          ],
        },
      ],
      readSettings(store),
    );
    const workout = beginWorkout(store, routine);
    const [warmup, work] = readWorkoutTree(store, workout)?.entries[0]?.sets ?? [];
    if (!warmup || !work) throw Error("Missing sets");
    logSet(store, warmup.id, { weightKg: 45, reps: 10 });
    const live = liveData(store);
    const player = buildWorkoutPlayer({
      store,
      change,
      live,
      history: readAllWorkoutTrees(store),
      rest: null,
      target: live ? dockTarget(live.tree, currentEntryIndex(live.tree)) : null,
      drafts: {},
      setDrafts: () => {},
      distanceUnits: {},
      focusExercise: () => {},
      resume: () => {},
    });
    expect(player?.logValues).toEqual({ weightKg: 60, reps: 8 });
    expect(player?.log()).toBe(true);
    expect(store.get("workout_set", work.id)?.content).toMatchObject({
      weightKg: 60,
      reps: 8,
      completedAt: expect.any(String),
    });
  });

  it("rests once per round of a superset when logging from outside the workout", () => {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 90);
    const row = addExercise(store, workout, EXERCISES.row, 60);
    supersetWithPrevious(store, workout, row, bench);
    for (const entry of [bench, row])
      for (const set of store.list("workout_set", { parentId: entry }))
        updateSet(store, set.id, { weightKg: 50, reps: 8 });
    const player = () => {
      const live = liveData(store);
      return buildWorkoutPlayer({
        store,
        change,
        live,
        history: readAllWorkoutTrees(store),
        rest: null,
        target: live ? dockTarget(live.tree, currentEntryIndex(live.tree)) : null,
        drafts: {},
        setDrafts: () => {},
        distanceUnits: {},
        focusExercise: () => {},
        resume: () => {},
      });
    };
    expect(player()?.log()).toBe(true);
    expect(readWorkoutRest(store, workout)).toBeNull();
    expect(player()?.target?.entry.entry.id).toBe(row);
    expect(player()?.log()).toBe(true);
    expect(readWorkoutRest(store, workout)?.totalSeconds).toBe(60);
  });

  it("logs a few reps fewer or more than the target, and refuses a nudge too far", () => {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 0);
    addSet(store, bench);
    const plank = addExercise(store, workout, EXERCISES.plank, 0);
    const [first, second] = store.list("workout_set", { parentId: bench });
    const [hold] = store.list("workout_set", { parentId: plank });
    if (!first || !second || !hold) throw Error("Missing sets");
    for (const set of [first, second]) updateSet(store, set.id, { weightKg: 60, reps: 10 });
    updateSet(store, hold.id, { durationSeconds: 45 });
    const resume = vi.fn();
    const feedback = { tap: vi.fn(), warning: vi.fn() };
    const player = () => {
      const live = liveData(store);
      return buildWorkoutPlayer({
        store,
        change,
        live,
        history: readAllWorkoutTrees(store),
        rest: null,
        target: live ? dockTarget(live.tree, currentEntryIndex(live.tree)) : null,
        drafts: {},
        setDrafts: () => {},
        distanceUnits: {},
        focusExercise: () => {},
        resume,
        feedback,
      });
    };

    // Held and slid two to the left: 8 of the 10.
    const before = player();
    expect(before?.logReps).toBe(10);
    expect(before?.log(undefined, { repsDelta: -2 })).toBe(true);
    expect(store.get("workout_set", first.id)?.content).toMatchObject({
      weightKg: 60,
      reps: 8,
      completedAt: expect.any(String),
    });

    // Six more than the target, or below one rep, is refused: nothing is logged and the set opens.
    const next = player();
    expect(next?.target?.set.id).toBe(second.id);
    const saved = store.get("workout_set", second.id)?.content;
    const savedVersion = store.editVersion("workout_set", second.id);
    expect(next?.log(undefined, { repsDelta: 6 })).toBeUndefined();
    expect(next?.log(undefined, { repsDelta: -10 })).toBeUndefined();
    expect(store.get("workout_set", second.id)?.content).toEqual(saved);
    expect(store.editVersion("workout_set", second.id)).toEqual(savedVersion);
    expect(resume).toHaveBeenCalledTimes(2);
    expect(feedback.warning).toHaveBeenCalledTimes(2);

    // A nudge within reach logs the adjusted reps, keeping the weight.
    expect(next?.log(undefined, { repsDelta: 3 })).toBe(true);
    expect(store.get("workout_set", second.id)?.content).toMatchObject({ weightKg: 60, reps: 13 });

    // A timed set has no reps to dial, and a reps nudge never logs it.
    const timed = player();
    expect(timed?.target?.set.id).toBe(hold.id);
    expect(timed?.canLog).toBe(true);
    expect(timed?.logReps).toBeNull();
    expect(timed?.log(undefined, { repsDelta: 1 })).toBeUndefined();
    expect(store.get("workout_set", hold.id)?.content?.completedAt).toBeNull();
  });

  it("resumes with notes, logged values, and previous-set suggestions before the transition ends", async () => {
    const past = beginWorkout(store);
    const pastBench = addExercise(store, past, EXERCISES.bench, 0);
    const pastSquat = addExercise(store, past, EXERCISES.squat, 0);
    const [benchSet] = store.list("workout_set", { parentId: pastBench });
    const [squatSet] = store.list("workout_set", { parentId: pastSquat });
    if (!benchSet || !squatSet) throw Error("Missing sets from last time");
    logSet(store, benchSet.id, { weightKg: 80, reps: 8 });
    logSet(store, squatSet.id, { weightKg: 105, reps: 5 });
    finishWorkout(store, past, { countForRoutine: false });

    const workout = beginWorkout(store);
    addExercise(store, workout, EXERCISES.bench, 0);
    const squat = addExercise(store, workout, EXERCISES.squat, 0);
    writeWorkoutNote(store, workout, null, { text: "Use rack three", pinned: false });
    const cue = addExerciseNote(store, {
      exerciseId: EXERCISES.squat.id,
      workoutId: null,
      text: "Brace before unracking",
      pinned: true,
    });
    store.put("exercise_note_comment", "cue-reply", {
      noteId: cue,
      text: "Reset your brace between reps",
      createdAt: new Date().toISOString(),
      agent: "Coach",
    });
    for (let i = 0; i < 10; i++) addSet(store, squat);
    const mini = () => act(() => root.render(h(MiniPlayer)));
    await mini();
    expect(host.textContent).toContain("Bench Press · 80 × 8");
    await press("Log set 1 of Bench Press");
    await mini();
    expect(host.textContent).toContain("Squat · 105 × 5");
    const list = vi.spyOn(store, "list");
    const syncState = vi.spyOn(store, "syncState");
    settled = false;
    try {
      await press("Resume Workout");
      expect(navigateRoute).toHaveBeenCalledWith("/workout/active");
      const onCommit = () => {
        expect(host.querySelector('[aria-label="Workout notes, 1"]')).not.toBeNull();
        expect(
          host.querySelector('[aria-label="Pinned. Brace before unracking. 1 reply. new reply"]'),
        ).not.toBeNull();
        expect(host.textContent).toContain("Reset your brace between reps");
        expect(syncState.mock.calls.length).toBeLessThanOrEqual(6);
      };
      await act(() => root.render(h(WorkoutCommitProbe, { onCommit })));
      expect(
        Array.from(host.querySelectorAll('button[aria-label="kg for set 1"]')).map(
          (field) => field.textContent,
        ),
      ).toEqual(["80", "105"]);
      expect(host.textContent).toContain("105 × 5");
      expect(host.querySelector('[aria-label="Log set 1 of Squat"]')).toHaveProperty(
        "disabled",
        false,
      );
      expect(list).not.toHaveBeenCalled();

      settled = true;
      await act(() => root.render(h(WorkoutCommitProbe, { onCommit })));
      expect(list.mock.calls.filter(([kind]) => kind === "workout_set")).toHaveLength(0);
    } finally {
      settled = true;
      list.mockRestore();
      syncState.mockRestore();
    }
  });

  it.each(["direct open", "resume before the mini-player catches up"])(
    "reads current notes on the first frame on %s",
    async (entry) => {
      const workout = beginWorkout(store);
      addExercise(store, workout, EXERCISES.bench, 0);
      const note = addExerciseNote(store, {
        exerciseId: EXERCISES.bench.id,
        workoutId: workout,
        text: "Pause on the chest",
        pinned: false,
      });
      if (entry === "resume before the mini-player catches up") {
        await act(() => root.render(h(MiniPlayer)));
      }
      change((db) => {
        writeWorkoutNote(db, workout, null, { text: "Keep rests short", pinned: false });
        db.put("exercise_note_comment", "new-cue-reply", {
          noteId: note,
          text: "Try a two-second pause",
          createdAt: new Date().toISOString(),
          agent: "Coach",
        });
      });

      settled = false;
      onTestFinished(() => {
        settled = true;
      });
      if (entry !== "direct open") await press("Resume Workout");
      const onCommit = () => {
        expect(host.querySelector('[aria-label="Workout notes, 1"]')).not.toBeNull();
        expect(
          host.querySelector('[aria-label="Pause on the chest. 1 reply. new reply"]'),
        ).not.toBeNull();
        expect(host.textContent).toContain("Try a two-second pause");
      };
      await act(() => root.render(h(WorkoutCommitProbe, { onCommit })));
      await press("Workout notes, 1");
      expect(host.textContent).toContain("Keep rests short");
    },
  );

  it.each([
    "unchanged",
    "edited",
    "lost draft",
    "committed before acknowledgement",
    "logged then undone",
    "another account",
    "another server",
    "restored lineage",
  ])("recovers an interrupted Lock Screen Log with a %s set", async (scenario) => {
    store.close();
    const options = {
      engine: createSqlJsEngine(sql),
      path: "/activity-recovery.db",
      appVersion: "test",
    };
    store = await openDeviceStore(options);
    const workout = beginWorkout(store);
    const entry = addExercise(store, workout, EXERCISES.bench, 0);
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set) throw Error("Missing set");
    updateSet(store, set.id, { weightKg: 50, reps: 8 });
    // Clone an unbound data-bearing database. Both owners start with identical IDs,
    // row versions, workout values and selection, so only the ownership boundary differs.
    const otherPath = "/other-owner.db";
    const db = options.engine.open(options.path, { readOnly: true });
    try {
      await options.engine.backup(db, otherPath);
    } finally {
      db.close();
    }
    store.bindAccount("server-A", "alice");
    store.setNegotiated("1.0", [], "lineage-A");
    const snapshots: WorkoutContent[] = [];
    const handle = {
      getId: () => "system activity",
      async end() {},
      async update(p: WorkoutContent) {
        snapshots.push(p);
      },
    };
    const factory = { getInstances: () => [handle], start: () => handle };
    const memory = { shown: () => undefined, remember: () => {}, forget: () => {} };
    let session = workoutSession(factory, "leve-preview", memory);
    let pending = Promise.resolve();
    const capture = (frame: ReturnType<typeof workoutFrame>) => {
      pending = session.publish(frame);
    };
    if (scenario === "lost draft") {
      workoutInputs(store).update(workout, (inputs) => ({
        ...inputs,
        drafts: { [set.id]: { reps: "12" } },
      }));
    }
    await act(() => root.render(h(PlayerProbe, { capture })));
    await pending;
    if (scenario === "lost draft") {
      expect(snapshots[0]).toMatchObject({
        canLog: true,
        measurements: expect.stringContaining("12"),
      });
    }
    const ticket = snapshots[0]?.token + ":log";
    if (scenario === "edited") updateSet(store, set.id, { reps: 10 });
    if (scenario === "committed before acknowledgement" || scenario === "logged then undone") {
      expect(session.interact(handle.getId(), ticket)).toBe(true);
      if (scenario === "logged then undone") updateSet(store, set.id, { completedAt: null });
    }
    const before = store.get("workout_set", set.id)?.content;
    await act(() => root.render(null));
    store.close();
    const changedOwner = ["another account", "another server", "restored lineage"].includes(
      scenario,
    );
    store = await openDeviceStore(changedOwner ? { ...options, path: otherPath } : options);
    if (changedOwner) {
      store.bindAccount(
        scenario === "another server" ? "server-B" : "server-A",
        scenario === "another account" ? "bob" : "alice",
      );
      store.setNegotiated("1.0", [], scenario === "restored lineage" ? "lineage-B" : "lineage-A");
    }
    const versionBefore = store.editVersion("workout_set", set.id);
    // The intent's cold path can reconstruct the ordinary player without a React screen.
    session = workoutSession(factory, "leve-preview", memory);
    const live = liveData(store);
    const resume = vi.fn();
    const player = buildWorkoutPlayer({
      store,
      change,
      live,
      history: readAllWorkoutTrees(store),
      rest: null,
      target: live ? dockTarget(live.tree, currentEntryIndex(live.tree)) : null,
      drafts: {},
      setDrafts: () => {},
      distanceUnits: {},
      focusExercise: () => {},
      resume,
    });
    const reconstructed = workoutFrame(player, Date.now(), true, "dark");
    if (!reconstructed) throw Error("Missing background frame");
    expect(await session.adoptExisting(reconstructed, handle.getId())).toBe(true);
    const accepted = session.interact(handle.getId(), ticket);
    expect(snapshots).toHaveLength(1);
    expect(resume).not.toHaveBeenCalled();
    const saved = store.get("workout_set", set.id)?.content;
    if (scenario === "unchanged") {
      expect(accepted).toBe(true);
      expect(saved).toMatchObject({ weightKg: 50, reps: 8, completedAt: expect.any(String) });
    } else {
      expect(accepted).toBe(false);
      expect(saved).toEqual(before);
      expect(store.editVersion("workout_set", set.id)).toEqual(versionBefore);
    }
    session.interact(handle.getId(), ticket);
    expect(store.get("workout_set", set.id)?.content).toEqual(saved);
  });

  it.each(["account binding", "lineage change"])(
    "rejects a previous owner's rest button after %s clears its authority",
    async (transition) => {
      const workout = beginWorkout(store);
      const entry = addExercise(store, workout, EXERCISES.bench, 90);
      const set = store.list("workout_set", { parentId: entry })[0];
      if (!set) throw Error("Missing set");
      logSet(store, set.id, { weightKg: 50, reps: 8 });
      restTimer.start(store, workout, set.id, 90);
      if (transition === "lineage change") {
        store.bindAccount("server-A", "alice");
        store.setNegotiated("1.0", [], "original");
      }
      const published: WorkoutContent[] = [];
      const handle = {
        getId: () => "system activity",
        async end() {},
        async update(content: WorkoutContent) {
          published.push(content);
        },
      };
      const session = workoutSession(
        { getInstances: () => [handle], start: () => handle },
        "leve-preview",
        { shown: () => undefined, remember: () => {}, forget: () => {} },
      );
      let ready = Promise.resolve();
      const capture = (frame: ReturnType<typeof workoutFrame>) => {
        ready = session.publish(frame);
      };
      await act(() => root.render(h(PlayerProbe, { capture })));
      await ready;
      const old = published.at(-1);
      if (!old?.restKey || old.restEnd <= 0 || old.canLog)
        throw Error("Expected rest after the final set");
      const nativeChange = vi.mocked(readLiveActivityRest);
      onTestFinished(() => {
        nativeChange.mockReset();
      });
      if (transition === "account binding") store.bindAccount("server-A", "alice");
      else store.setNegotiated("1.0", [], "restored");
      nativeChange.mockImplementation((key) => (key === old.restKey ? { start: 0, end: 0 } : null));
      version++;
      await act(() => root.render(h(PlayerProbe, { capture })));
      await ready;
      const current = published.at(-1);
      if (!current?.restKey) throw Error("Missing replacement rest ticket");
      expect(current.restKey).not.toBe(old.restKey);
      expect(current.restEnd).toBe(old.restEnd);
      nativeChange.mockImplementation((key) =>
        key === current.restKey ? { start: 0, end: 0 } : null,
      );
      await act(() => restTimer.refresh());
      await ready;
      expect(published.at(-1)?.restEnd).toBe(0);
    },
  );

  it("only publishes display fields at start and after a measurement edit", async () => {
    const received: WorkoutContent[] = [];
    const handle = {
      getId: () => "native",
      async end() {},
      async update(content: WorkoutContent) {
        received.push(content);
      },
    };
    const session = workoutSession(
      {
        getInstances: () => [handle],
        start(content) {
          received.push(content);
          return handle;
        },
      },
      "leve-preview",
      { shown: () => undefined, remember: () => {}, forget: () => {} },
    );
    await session.publish(null);
    let pending = Promise.resolve();
    const capture = (frame: ReturnType<typeof workoutFrame>) => {
      pending = session.publish(frame);
    };
    const workout = beginWorkout(store);
    const row = store.get("workout", workout);
    if (!row?.content) throw Error("Missing workout");
    store.put("workout", workout, { ...row.content, title: "Training" });
    store.put("workout_note", "private", {
      workoutId: workout,
      pinned: false,
      text: "PRIVATE WORKOUT NOTE",
      createdAt: String(row.content.startedAt),
      agent: null,
    });
    const bench = addExercise(store, workout, EXERCISES.bench, 60);
    addExerciseNote(store, {
      exerciseId: EXERCISES.bench.id,
      workoutId: workout,
      text: "PRIVATE NOTE",
      pinned: true,
    });
    const set = store.list("workout_set", { parentId: bench })[0];
    if (!set) throw Error("Missing set");
    updateSet(store, set.id, { weightKg: 50, reps: 8 });
    await act(() => root.render(h(PlayerProbe, { capture })));
    await pending;
    updateSet(store, set.id, { reps: 10 });
    version++;
    await act(() => root.render(h(PlayerProbe, { capture })));
    await pending;
    const expected = {
      title: "Training",
      exercise: "Bench Press",
      set: "set 1",
      compact: "50 kg × 8",
      measurements: "50 kg × 8 reps",
      previous: "",
      volume: "0 kg",
      started: Date.parse(String(row.content.startedAt)),
      done: 0,
      total: 1,
      interactive: true,
      restStart: 0,
      restEnd: 0,
      canLog: true,
      reps: 8,
      repsLead: "50 kg × ",
      repsDelta: 0,
      finish: false,
      appearance: "dark",
      token: expect.any(String),
      openUrl: "leve-preview:///workout/active",
    };
    expect(received).toEqual([
      expected,
      { ...expected, compact: "50 kg × 10", measurements: "50 kg × 10 reps", reps: 10 },
    ]);
  });

  /** A set of 50 kg × `reps` shown on the Live Activity, from the real player and store. */
  async function adjustableSet(reps = 8) {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 0);
    const set = store.list("workout_set", { parentId: bench })[0];
    if (!set) throw Error("Missing set");
    updateSet(store, set.id, { weightKg: 50, reps });
    const published: WorkoutContent[] = [];
    const handle = {
      getId: () => "native",
      async end() {},
      async update(content: WorkoutContent) {
        published.push(content);
      },
    };
    const session = workoutSession(
      { getInstances: () => [handle], start: () => handle },
      "leve-preview",
      { shown: () => undefined, remember: () => {}, forget: () => {} },
    );
    let pending = Promise.resolve();
    const capture = (frame: ReturnType<typeof workoutFrame>) => {
      pending = session.publish(frame);
    };
    await act(() => root.render(h(PlayerProbe, { capture })));
    await pending;
    const shown = published.at(-1);
    if (!shown) throw Error("Missing activity");
    onTestFinished(() => {
      vi.mocked(readLiveActivityReps).mockReset();
      vi.mocked(clearLiveActivityReps).mockReset();
    });
    const digest = (token: string | undefined) => token?.split(".")[4];
    return {
      workout,
      setId: set.id,
      session,
      shown,
      published,
      digest,
      settled: () => pending,
      /** What the widget extension kept for the shown set after −1 and +1. */
      nativeReps(delta: number | null) {
        vi.mocked(readLiveActivityReps).mockImplementation((key) =>
          key === digest(shown.token) ? delta : null,
        );
      },
    };
  }

  it.each([
    [2, "log+2", 10],
    [-3, "log-3", 5],
  ])("records the reps adjusted by %s on the Live Activity", async (delta, action, recorded) => {
    const { session, setId, shown, nativeReps } = await adjustableSet();
    expect(shown).toMatchObject({ reps: 8, repsLead: "50 kg × ", repsDelta: 0 });
    nativeReps(delta);
    await act(async () => {
      expect(session.interact("native", `${shown.token}:${action}`)).toBe(true);
    });
    expect(store.get("workout_set", setId)?.content).toMatchObject({
      weightKg: 50,
      reps: recorded,
      completedAt: expect.any(String),
    });
  });

  it.each([
    ["a tap drawn before a later +1", 8, 1, "log+2"],
    ["a tap drawn before any −1 or +1", 8, 2, "log"],
    ["an adjustment past five", 8, 6, "log+6"],
    ["an adjustment below one rep", 2, -2, "log-2"],
  ])("records nothing for %s", async (_case, reps, delta, action) => {
    const { session, setId, shown, nativeReps } = await adjustableSet(reps);
    const before = store.get("workout_set", setId)?.content;
    const version = store.editVersion("workout_set", setId);
    nativeReps(delta);
    expect(session.interact("native", `${shown.token}:${action}`)).toBe(false);
    expect(store.get("workout_set", setId)?.content).toEqual(before);
    expect(store.editVersion("workout_set", setId)).toEqual(version);
  });

  it("brings an adjustment made on the Live Activity into the set's reps when Leve opens", async () => {
    const { workout, setId, session, shown, published, digest, settled, nativeReps } =
      await adjustableSet();
    nativeReps(2);
    await act(async () => {
      expect(session.keepReps()).toBe(true);
    });
    await settled();
    expect(clearLiveActivityReps).toHaveBeenCalledExactlyOnceWith(digest(shown.token));
    // The dock's draft, so the app shows the same count. Nothing is logged yet.
    expect(workoutInputs(store).read(workout).drafts[setId]).toEqual({ reps: "10" });
    expect(store.get("workout_set", setId)?.content).toMatchObject({ reps: 8, completedAt: null });
    // The activity now shows 10 as the set's own count, under a new digest, so the extension
    // keeps no adjustment for it.
    const latest = published.at(-1);
    expect(latest).toMatchObject({ reps: 10, measurements: "50 kg × 10 reps", repsDelta: 0 });
    expect(digest(latest?.token)).not.toBe(digest(shown.token));
    // A Log tap drawn before Leve opened can't add the adjustment a second time.
    expect(session.interact("native", `${shown.token}:log+2`)).toBe(false);
    vi.mocked(readLiveActivityReps).mockReturnValue(null);
    await act(async () => {
      expect(session.interact("native", `${latest?.token}:log`)).toBe(true);
    });
    expect(store.get("workout_set", setId)?.content).toMatchObject({
      reps: 10,
      completedAt: expect.any(String),
    });
  });

  it("preserves a changed measurement when Log is pressed on a stale display", async () => {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 0);
    const set = store.list("workout_set", { parentId: bench })[0];
    if (!set) throw Error("Missing set");
    updateSet(store, set.id, { reps: 8 });
    await act(() => root.render(h(MiniPlayer)));
    updateSet(store, set.id, { reps: 10 });
    await press("Log set 1 of Bench Press");
    expect(store.get("workout_set", set.id)?.content).toMatchObject({
      reps: 10,
      completedAt: null,
    });
  });

  it("logs a legacy unfinished set with an omitted completion timestamp", async () => {
    store.close();
    const engine = createSqlJsEngine(sql);
    const options = { engine, path: "/legacy.db", appVersion: "test" };
    store = await openDeviceStore(options);
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 0);
    const set = store.list("workout_set", { parentId: bench })[0];
    if (!set?.content) throw Error("Missing set");
    const { completedAt: _, ...unfinished } = set.content;
    store.close();
    const db = engine.open(options.path);
    db.run("UPDATE records SET local_content = ? WHERE kind = ? AND id = ?", [
      JSON.stringify({ ...unfinished, reps: 8 }),
      "workout_set",
      set.id,
    ]);
    db.close();
    store = await openDeviceStore(options);
    expect(store.get("workout_set", set.id)?.content).not.toHaveProperty("completedAt");
    await act(() => root.render(h(MiniPlayer)));
    await press("Log set 1 of Bench Press");
    expect(store.get("workout_set", set.id)?.content).toMatchObject({
      reps: 8,
      completedAt: expect.any(String),
    });
  });

  it("logs its next set, drains during the rest, and skips it", async () => {
    const past = beginWorkout(store);
    const before = addExercise(store, past, EXERCISES.bench, 0);
    for (const set of store.list("workout_set", { parentId: before }))
      logSet(store, set.id, { weightKg: 80, reps: 8 });
    finishWorkout(store, past, { title: "Earlier", countForRoutine: false });
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 60);
    addSet(store, bench);
    const mini = () => act(() => root.render(h(MiniPlayer)));
    await mini();
    expect(host.querySelector('[aria-label="Resume Workout"]')?.textContent).toContain("0/2");
    // The next set with last time's values.
    expect(host.textContent).toContain("Bench Press · 80 × 8");
    await press("Log set 1 of Bench Press");
    version++;
    await mini();
    expect(
      store.list("workout_set", { parentId: bench }).map((set) => set.content?.reps ?? null),
    ).toEqual([8, null]);
    expect(host.textContent).toContain("Rest");
    expect(host.textContent).toContain("Up next · Bench Press");
    await press("Skip rest");
    await mini();
    expect(host.textContent).not.toContain("Up next");
    expect(host.querySelector('[aria-label="Resume Workout"]')?.textContent).toContain("1/2");
    expect(host.textContent).toContain("Bench Press · 80 × 8");
    await press("Log set 2 of Bench Press");
    expect(store.list("workout_set", { parentId: bench })[1]?.content).toMatchObject({
      weightKg: 80,
      reps: 8,
      completedAt: expect.any(String),
    });
  });

  it("opens the workout on the field a set can't be logged without", async () => {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 0);
    await act(() => root.render(h(MiniPlayer)));
    await press("Log set 1 of Bench Press");
    expect(navigateRoute).toHaveBeenCalledWith("/workout/active");
    expect(store.list("workout_set", { parentId: bench })[0]?.content?.completedAt).toBeNull();
    await act(() => root.render(h(ActiveWorkoutScreen)));
    expect(host.textContent).toContain("Enter reps to log this set.");
    expect(host.textContent).toContain("Set 1 · reps");
    await pressKey("5");
    await press("Done typing");
    expect(fieldText("reps for set 1")).toBe("5");
  });
});

it("shows a past session's title and date in its bar, then its time, volume, sets and reps, and its first time", async () => {
  detailId = beginWorkout(store);
  const bench = addExercise(store, detailId, EXERCISES.bench, 0);
  const row = store.list("workout_set", { parentId: bench })[0];
  if (!row) throw Error("Missing set");
  logSet(store, row.id, { reps: 8, weightKg: 50 });
  finishWorkout(store, detailId, { countForRoutine: false });
  const workout = store.get("workout", detailId)?.content as { title: string; startedAt: string };
  await act(() => root.render(h(WorkoutDetailScreen)));
  const text = host.textContent ?? "";
  expect(text).toContain(workout.title);
  expect(text).toContain(
    new Date(workout.startedAt).toLocaleDateString(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
    }),
  );
  // 50 kg × 8 is 400 kg over one set of 8 reps. The first session reaches every record, which one
  // mark sums up instead of a list of firsts.
  expect(text).toContain("Volume400 kg");
  expect(text).toContain("Sets1");
  expect(text).toContain("Reps8");
  expect(text).toContain("First time logged");
  expect(text).not.toContain("Heaviest weight");
  expect(host.querySelector('[aria-label="First time logged, 5 records"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="Workout options"]')).not.toBeNull();
  // Each set shows its estimated one-rep max: 50 × (1 + 8/30) is 63.3 kg.
  expect(text).toContain("E1RM");
  expect(text).toContain("63");
});

it("deletes a past workout from its menu only once the action sheet is confirmed", async () => {
  detailId = beginWorkout(store);
  const entry = addExercise(store, detailId, EXERCISES.bench, 30);
  const first = store.list("workout_set", { parentId: entry })[0];
  if (!first) throw Error("Missing bench set");
  logSet(store, first.id, { weightKg: 40, reps: 8 });
  finishWorkout(store, detailId, { title: "Light", countForRoutine: false });
  await act(() => root.render(h(WorkoutDetailScreen)));
  await press("Workout options");
  await press("Delete workout");
  expect(readWorkoutTree(store, detailId)).not.toBeNull();
  expect(host.textContent).toContain("and its 1 set will be deleted.");
  await press("Keep it");
  expect(readWorkoutTree(store, detailId)).not.toBeNull();
  await press("Workout options");
  await press("Delete workout");
  await confirmAction("Delete workout");
  expect(readWorkoutTree(store, detailId)).toBeNull();
  expect(backRoute).toHaveBeenCalled();
});

describe("Undo after removing a set in a browser", () => {
  const removeSet2 = async () => {
    const workout = beginWorkout(store);
    const entry = addExercise(store, workout, EXERCISES.bench, 90);
    addSet(store, entry);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await act(() => root.render(h(ActiveWorkoutScreen)));
    await press("Edit set 2");
    await press("Remove set");
  };
  const undo = () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="Undo: Set 2 removed"]');

  it("goes by itself though it was given focus as it showed", async () => {
    await removeSet2();
    expect(document.activeElement).toBe(undo());
    await act(() => vi.advanceTimersByTime(7900));
    expect(undo()).not.toBeNull();
    await act(() => vi.advanceTimersByTime(200));
    expect(undo()).toBeNull();
    // Focus was still on Undo, so it goes to the exercise instead of being lost.
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Bench Press");
  });

  it("waits while the person moves keyboard focus back to it", async () => {
    await removeSet2();
    const button = undo();
    await act(() => button?.blur());
    await act(() => button?.focus());
    await act(() => vi.advanceTimersByTime(30000));
    expect(undo()).not.toBeNull();
    await act(() => button?.blur());
    await act(() => vi.advanceTimersByTime(8100));
    expect(undo()).toBeNull();
  });

  it("leaves focus where the person moved it when Undo goes", async () => {
    await removeSet2();
    const weight = host.querySelector<HTMLButtonElement>('button[aria-label="kg for set 1"]');
    await act(() => weight?.focus());
    expect(document.activeElement).toBe(weight);
    await act(() => vi.advanceTimersByTime(8100));
    expect(undo()).toBeNull();
    expect(document.activeElement).toBe(weight);
  });
});

function acknowledgeWorkoutRows(release: "1.0" | "2.0" = "1.0") {
  store.applyPushResults(
    store.prepareSubmissions(release).map(({ submission }, i) => ({
      submissionId: submission.submissionId,
      status: "accepted",
      revision: i + 1,
    })),
  );
}

it.each(["exercise", "set", "waiting for receipt"])(
  "refuses Finish before cleanup deletes a disputed %s",
  (scope) => {
    const id = beginWorkout(store);
    const entry = addExercise(store, id, EXERCISES.bench, 60);
    const set = store.list("workout_set", { parentId: entry })[0]!;
    logSet(store, set.id, { reps: 5, weightKg: 20 });
    const other =
      scope === "set"
        ? addSet(store, entry)
        : store.list("workout_set", { parentId: addExercise(store, id, EXERCISES.bench, 60) })[0]!
            .id;
    logSet(store, other, { reps: 7, weightKg: 10 });
    acknowledgeWorkoutRows();
    const synced = store.get("workout_set", set.id)!.content!;
    updateSet(store, set.id, { completedAt: null });
    if (scope === "waiting for receipt") store.prepareSubmissions("1.0");
    store.applyPull(
      [
        {
          kind: "workout_set",
          id: set.id,
          state: "live",
          revision: 50,
          content: { ...synced, reps: 12, completedAt: "2026-11-01T12:00:00Z" },
        },
      ],
      50,
    );
    const before = store.get("workout_set", set.id);
    if (scope === "waiting for receipt") expect(before?.inFlight).toBe(true);
    else expect(before?.status).toBe("conflict");
    const summary = store.summary();
    expect(() => finishWorkout(store, id, { countForRoutine: false })).toThrow(/review/i);
    expect(store.activeWorkout()?.id).toBe(id);
    expect(store.get("workout_set", set.id)).toEqual(before);
    expect(store.summary()).toEqual(summary);
  },
);

it.each([
  "Keep set deletion",
  "Use synced set",
  "later revision",
  "moved exercise",
  "deleted exercise",
])("offers %s for a deleted set in its workout details", async (choice) => {
  detailId = beginWorkout(store);
  const entry = addExercise(store, detailId, EXERCISES.bench, 60);
  const set = store.list("workout_set", { parentId: entry })[0]!;
  logSet(store, set.id, { reps: 5, weightKg: 10 });
  logSet(store, addSet(store, entry), { reps: 8, weightKg: 20 });
  finishWorkout(store, detailId, { countForRoutine: false });
  acknowledgeWorkoutRows();
  const original = store.get("workout_set", set.id)!.content!;
  removeWorkoutSet(store, set.id);
  store.applyPull(
    [
      {
        kind: "workout_set",
        id: set.id,
        revision: 50,
        state: "live",
        content: { ...original, reps: 12 },
      },
    ],
    50,
  );
  expect(readWorkoutTree(store, detailId)?.entries[0]?.sets).toHaveLength(1);
  await act(() => root.render(h(WorkoutDetailScreen)));
  await press("Review sync issue");
  await press("Review changes to set " + original.position);
  expect(host.textContent).toContain("Reps · 12");
  if (choice === "later revision" || choice === "moved exercise" || choice === "deleted exercise") {
    if (choice === "later revision")
      store.applyPull(
        [
          {
            kind: "workout_set",
            id: set.id,
            state: "live",
            revision: 51,
            content: { ...original, reps: 17 },
          },
        ],
        51,
      );
    else if (choice === "moved exercise") {
      const other = beginWorkout(store);
      const previous = store.get("workout_exercise", entry)?.content;
      store.applyPull(
        [
          {
            kind: "workout_exercise",
            id: entry,
            state: "live",
            revision: 51,
            content: { ...previous, workoutId: other },
          },
        ],
        51,
      );
    } else
      store.applyPull(
        [{ kind: "workout_exercise", id: entry, state: "deleted", revision: 51 }],
        51,
      );
    const before = store.get("workout_set", set.id);
    await press("Keep set deletion");
    expect(store.get("workout_set", set.id)).toEqual(before);
    return;
  }
  await press(choice);
  expect(store.get("workout_set", set.id)?.deleted).toBe(choice === "Keep set deletion");
  expect(store.get("workout_set", set.id)?.status).not.toBe("conflict");
});

it("resolves concurrent workout titles before copying the session to a routine", async () => {
  detailId = beginWorkout(store);
  const entry = addExercise(store, detailId, EXERCISES.bench, 60);
  logSet(store, store.list("workout_set", { parentId: entry })[0]!.id, { weightKg: 10, reps: 5 });
  finishWorkout(store, detailId, { countForRoutine: false });
  acknowledgeWorkoutRows();
  const original = store.get("workout", detailId)!.content!;
  store.put("workout", detailId, { ...original, title: "Local name" });
  store.applyPull(
    [
      {
        kind: "workout",
        id: detailId,
        revision: 50,
        state: "live",
        content: { ...original, title: "Remote name" },
      },
    ],
    50,
  );
  const { routineFromWorkout } = await import("../src/data/routine-from-workout.ts");
  expect(routineFromWorkout(store, detailId)).toHaveProperty("error");
  await act(() => root.render(h(WorkoutDetailScreen)));
  await press("Review sync issue");
  expect(host.textContent).toContain("Remote name");
  store.applyPull(
    [
      {
        kind: "workout",
        id: detailId,
        state: "live",
        revision: 51,
        content: { ...original, title: "Latest name" },
      },
    ],
    51,
  );
  await press("Use server version");
  expect(store.get("workout", detailId)?.status).toBe("conflict");
  await act(() => root.render(h(WorkoutDetailScreen)));
  await press("Use server version");
  expect(routineFromWorkout(store, detailId)).toMatchObject({ name: "Latest name" });
});

it.each([false, true])(
  "keeps the captured workout plan through a 1.0 title conflict (interrupted upgrade: %s)",
  async (interrupted) => {
    await usePreviewContract();
    detailId = beginWorkout(store);
    const entry = addExercise(store, detailId, EXERCISES.bench, 0);
    const [set] = store.list("workout_set", { parentId: entry });
    if (!set) throw Error("Missing set");
    logSet(store, set.id, { reps: 8, weightKg: 20 });
    finishWorkout(store, detailId, { countForRoutine: false });
    const bare = store.get("workout", detailId)?.content;
    if (!bare) throw Error("Missing workout");
    const plan = { title: "Captured", exercises: [] };
    store.put("workout", detailId, { ...bare, initialPlan: plan });
    store.bindAccount("s", "alice");
    store.setNegotiated("1.0", []);
    store.applyPushResults(
      store.prepareSubmissions("1.0").map(({ submission }, i) => ({
        submissionId: submission.submissionId,
        status: "accepted",
        revision: i + 1,
      })),
    );
    store.put("workout", detailId, { ...bare, initialPlan: plan, title: "Local title" });
    if (interrupted) {
      store.setNegotiated("1.1", []);
      store.applyPull([], 0, { cursor: 0, lineage: null, release: "1.1", lastPage: true });
      store.setNegotiated("2.0", []);
      store.setNegotiated("1.0", []);
      expect(store.syncState().refreshFrom).toBe("1.1");
    }
    const remote: typeof bare = { ...bare, title: "Server title" };
    delete remote.initialPlan;
    store.applyPull(
      [{ kind: "workout", id: detailId, revision: 50, state: "live", content: remote }],
      50,
    );
    await act(() => root.render(h(WorkoutDetailScreen)));
    await press("Review sync issue");
    expect(host.textContent).toContain("supports the saved workout fields");
    expect(host.textContent).not.toContain("Use server version");
    const row = store.get("workout", detailId);
    if (!row) throw Error("Missing conflict");
    const { resolveWorkoutRecord } = await import("../src/data/workout-review.ts");
    expect(() => resolveWorkoutRecord(store, detailId, row, "keep_theirs")).toThrow();
    expect(store.get("workout", detailId)?.content?.initialPlan).toEqual(plan);
    store.setNegotiated("1.1", []);
    store.applyPull(
      [
        {
          kind: "workout",
          id: detailId,
          state: "live",
          revision: 50,
          content: { ...remote, initialPlan: null },
        },
      ],
      50,
      { cursor: 0, lineage: null, release: "1.1", lastPage: true },
    );
    await act(() => root.render(h(WorkoutDetailScreen)));
    await press("Keep my version");
    expect(store.get("workout", detailId)).toMatchObject({
      status: "pending",
      content: { title: "Local title", initialPlan: plan },
    });
  },
);

it("preserves a set corrected after offline Finish and before deletion uploads", async () => {
  detailId = beginWorkout(store);
  const a = addExercise(store, detailId, EXERCISES.bench, 60);
  const b = addExercise(store, detailId, EXERCISES.plank, 60);
  const [bench] = store.list("workout_set", { parentId: a });
  const [plank] = store.list("workout_set", { parentId: b });
  if (!bench || !plank) throw Error("Missing sets");
  logSet(store, bench.id, { weightKg: 20, reps: 5 });
  logSet(store, plank.id, { durationSeconds: 30 });
  acknowledgeWorkoutRows();
  const before = store.get("workout_set", bench.id)?.content;
  updateSet(store, bench.id, { completedAt: null });
  finishWorkout(store, detailId, { countForRoutine: false });
  store.applyPull(
    [
      {
        kind: "workout_set",
        id: bench.id,
        state: "live",
        revision: 51,
        content: { ...before, reps: 12 },
      },
    ],
    51,
  );
  expect(store.get("workout_set", bench.id)).toMatchObject({
    status: "conflict",
    server: { content: { reps: 12 } },
  });
  expect(store.prepareSubmissions("1.0").map((s) => s.submission.id)).not.toContain(a);
  await act(() => root.render(h(WorkoutDetailScreen)));
  await press("Review sync issue");
  await press("Review changes to set " + before?.position);
  await press("Use synced set");
  expect(store.get("workout_set", bench.id)?.content?.reps).toBe(12);
});

it.each(["before", "after"])(
  "keeps shared exercise ownership when Finish runs %s a delayed create receipt",
  (timing) => {
    detailId = beginWorkout(store);
    const entry = addExercise(store, detailId, EXERCISES.bench, 60);
    const other = addExercise(store, detailId, EXERCISES.plank, 60);
    const [plank] = store.list("workout_set", { parentId: other });
    if (!plank) throw Error("Missing plank");
    logSet(store, plank.id, { durationSeconds: 30 });
    acknowledgeWorkoutRows();
    const set = addSet(store, entry);
    const sent = store.prepareSubmissions("1.0").find((row) => row.submission.id === set);
    const original = store.get("workout_set", set)?.content;
    if (!sent || !original) throw Error("Missing create");
    removeWorkoutSet(store, set);
    const finish = () => finishWorkout(store, detailId, { countForRoutine: false });
    if (timing === "before") finish();
    store.applyPull(
      [
        {
          kind: "workout_set",
          id: set,
          state: "live",
          revision: 51,
          content: { ...original, reps: 12, completedAt: "2026-11-02T12:00:00Z" },
        },
      ],
      51,
    );
    store.applyPushResults([
      { submissionId: sent.submission.submissionId, status: "accepted", revision: 50 },
    ]);
    if (timing === "after") finish();
    expect(store.get("workout_exercise", entry)?.deleted).toBe(false);
    const batch = store.prepareSubmissions("1.0").map((row) => row.submission);
    expect(batch.map((s) => s.id)).not.toContain(entry);
    expect(batch.find((s) => s.id === set)).toMatchObject({ baseRevision: 50 });
    expect(store.get("workout_set", set)?.server?.content?.reps).toBe(12);
  },
);

it.each([false, true])(
  "withholds a deleted-set decision on 1.1 (interrupted upgrade: %s)",
  async (interrupted) => {
    await usePreviewContract();
    detailId = beginWorkout(store);
    const entry = addExercise(store, detailId, EXERCISES.bench, 60);
    const [set] = store.list("workout_set", { parentId: entry });
    if (!set) throw Error("Missing set");
    logSet(store, set.id, { reps: 5, weightKg: 20, repsInReserve: 3 });
    logSet(store, addSet(store, entry), { reps: 8, weightKg: 10 });
    finishWorkout(store, detailId, { countForRoutine: false });
    acknowledgeWorkoutRows("2.0");
    if (interrupted) {
      store.setNegotiated("1.2", []);
      store.setNegotiated("2.0", []);
    }
    store.setNegotiated("1.1", []);
    const server = store.get("workout_set", set.id)?.content;
    if (!server) throw Error("Missing server set");
    const projection = { ...server, reps: 12 };
    Reflect.deleteProperty(projection, "repsInReserve");
    removeWorkoutSet(store, set.id);
    store.applyPull(
      [{ kind: "workout_set", id: set.id, state: "live", revision: 51, content: projection }],
      51,
    );
    await act(() => root.render(h(WorkoutDetailScreen)));
    await press("Review sync issue");
    await press("Review changes to set " + server.position);
    expect(host.textContent).toContain("Reps in reserve · Unavailable");
    expect(host.textContent).not.toContain("Keep set deletion");
  },
);

it.each(["save a copy", "accept deletion"])(
  "can %s after only the running workout title changed offline",
  async (decision) => {
    const id = beginWorkout(store);
    acknowledgeWorkoutRows();
    store.put("workout", id, { ...store.get("workout", id)!.content!, title: "My training" });
    store.applyPull([{ kind: "workout", id, state: "deleted", revision: 50 }], 50);
    expect(store.problems().map((row) => row.kind)).toEqual(["workout"]);
    await act(() => root.render(h(ActiveWorkoutScreen)));
    await press("Review workout sync issue");
    if (decision === "save a copy") {
      await press("Save workout as new");
      expect(store.activeWorkout()?.content?.title).toBe("My training");
      expect(store.activeWorkout()?.id).not.toBe(id);
      expect(replaceRoute).toHaveBeenCalledWith("/workout/active");
    } else {
      await press("Accept workout deletion");
      await press("Delete workout and its local changes");
      expect(store.activeWorkout()).toBeNull();
      expect(beginWorkout(store)).not.toBe(id);
    }
    expect(store.get("workout", id)?.deleted).toBe(true);
  },
);

it("restores a rejected workout deletion from History before offering a fresh deletion of its corrected sets", async () => {
  const id = beginWorkout(store);
  const entry = addExercise(store, id, EXERCISES.bench, 60);
  const set = store.list("workout_set", { parentId: entry })[0]!;
  logSet(store, set.id, { weightKg: 20, reps: 5 });
  finishWorkout(store, id, { countForRoutine: false });
  acknowledgeWorkoutRows();
  const header = store.get("workout", id)!.content!;
  const original = store.get("workout_set", set.id)!.content!;
  discardWorkout(store, id);
  const edit = (revision: number) =>
    store.applyPull(
      [
        {
          kind: "workout",
          id,
          state: "live",
          revision,
          content: { ...header, title: "Corrected " + revision },
        },
      ],
      revision,
    );
  edit(50);
  expect(historyData(store).months).toEqual([]);
  const renderHistory = () => act(() => root.render(h(HistoryScreen)));
  await renderHistory();
  expect(host.textContent).toContain("Corrected 50");
  edit(51);
  await press("Restore workout to review");
  expect(store.get("workout", id)?.deleted).toBe(true);
  await renderHistory();
  await press("Restore workout to review");
  expect(store.get("workout", id)?.content?.title).toBe("Corrected 51");
  expect(replaceRoute).toHaveBeenCalledWith({ pathname: "/workout/[id]", params: { id } });
  detailId = id;
  await act(() => root.render(h(WorkoutDetailScreen)));
  await press("Workout options");
  await press("Delete workout");
  store.applyPull(
    [
      {
        kind: "workout_set",
        id: set.id,
        state: "live",
        revision: 52,
        content: { ...original, reps: 12 },
      },
    ],
    52,
  );
  await confirmAction("Delete workout");
  expect(store.get("workout", id)?.deleted).toBe(false);
  expect(store.get("workout_set", set.id)?.content?.reps).toBe(12);
  expect(host.textContent).toContain("review it again");
  await act(() => root.render(h(WorkoutDetailScreen)));
  await press("Workout options");
  await press("Delete workout");
  await confirmAction("Delete workout");
  expect(store.get("workout", id)?.deleted).toBe(true);
});

it("keeps the other phone's correction when a workout deletion is rejected by the server", async () => {
  const original = store;
  const world = new World();
  try {
    const server = world.server();
    const account = { server: "s", account: "alice", transport: server.transport("alice") };
    const a = await world.phone("a", account);
    const b = await world.phone("b", account);
    store = a.store;
    const id = beginWorkout(store);
    const entry = addExercise(store, id, EXERCISES.bench, 60);
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set) throw Error("Missing set");
    logSet(store, set.id, { weightKg: 20, reps: 5 });
    finishWorkout(store, id, { countForRoutine: false });
    await a.sync();
    await b.sync();
    discardWorkout(store, id);
    updateSet(b.store, set.id, { reps: 12 });
    await b.sync();
    await a.sync();
    await a.restart();
    store = a.store;
    await act(() => root.render(h(HistoryScreen)));
    await press("Restore workout to review");
    expect(readWorkoutTree(store, id)?.entries[0]?.sets[0]?.content.reps).toBe(12);
    await a.sync();
    expect(store.hasUnsyncedWork()).toBe(false);
    expect((await server.row("alice", "workout_set", set.id))?.content?.reps).toBe(12);
  } finally {
    store = original;
    await world.dispose();
  }
});

it("restores a disputed deletion from History when the backup predates that workout", async () => {
  const previous = store;
  const world = new World();
  try {
    const server = world.server();
    const account = { server: "s", account: "alice", transport: server.transport("alice") };
    const a = await world.phone("local", account);
    const b = await world.phone("remote", account);
    store = a.store;
    await a.sync();
    const backup = join(world.directory, "before-workout.db");
    await server.snapshot("alice", backup);
    const id = beginWorkout(store);
    const entry = addExercise(store, id, EXERCISES.bench, 60);
    const set = store.list("workout_set", { parentId: entry })[0]!;
    logSet(store, set.id, { weightKg: 20, reps: 5 });
    finishWorkout(store, id, { countForRoutine: false });
    await a.sync();
    await b.sync();
    discardWorkout(store, id);
    updateSet(b.store, set.id, { reps: 12 });
    await b.sync();
    await a.sync();
    await server.restoreWithCommand("alice", backup);
    await a.sync();
    await a.restart();
    store = a.store;
    expect(store.get("workout", id)).toMatchObject({
      deleted: true,
      status: "conflict",
      server: null,
      problem: { reason: "restored" },
    });
    await act(() => root.render(h(HistoryScreen)));
    expect(host.textContent).toContain("Previous server copy");
    await press("Restore workout to review");
    expect(replaceRoute).toHaveBeenCalledWith({ pathname: "/workout/[id]", params: { id } });
    expect(readWorkoutTree(store, id)?.entries[0]?.sets[0]?.content.reps).toBe(12);
    await a.sync();
    expect((await server.row("alice", "workout_set", set.id))?.content?.reps).toBe(12);
    expect(store.hasUnsyncedWork()).toBe(false);
  } finally {
    store = previous;
    await world.dispose();
  }
});

it("requires the replacement session to finish before restoring an unfinished workout", async () => {
  const id = beginWorkout(store);
  acknowledgeWorkoutRows();
  const header = store.get("workout", id)!.content!;
  discardWorkout(store, id);
  store.applyPull(
    [{ kind: "workout", id, state: "live", revision: 50, content: { ...header, title: "Remote" } }],
    50,
  );
  const render = () => act(() => root.render(h(HistoryScreen)));
  await render();
  const replacement = beginWorkout(store);
  await press("Restore workout to review");
  expect(store.activeWorkout()?.id).toBe(replacement);
  expect(store.get("workout", id)?.deleted).toBe(true);
  await render();
  expect(host.textContent).toContain("Finish or discard the current workout");
  discardWorkout(store, replacement);
  await render();
  await press("Restore workout to review");
  expect(store.activeWorkout()?.id).toBe(id);
});

it.each([ActiveWorkoutScreen, FinishScreen])(
  "keeps a corrected set when discarding a restored running workout on %s",
  async (Screen) => {
    const id = beginWorkout(store);
    const entry = addExercise(store, id, EXERCISES.bench, 60);
    const set = store.list("workout_set", { parentId: entry })[0]!;
    logSet(store, set.id, { weightKg: 20, reps: 5 });
    acknowledgeWorkoutRows();
    const header = store.get("workout", id)!.content!;
    discardWorkout(store, id);
    store.applyPull(
      [
        {
          kind: "workout",
          id,
          state: "live",
          revision: 50,
          content: { ...header, title: "Restored" },
        },
      ],
      50,
    );
    await act(() => root.render(h(HistoryScreen)));
    await press("Restore workout to review");
    await act(() => root.render(h(Screen)));
    await press("Discard workout");
    const original = store.get("workout_set", set.id)!.content!;
    store.applyPull(
      [
        {
          kind: "workout_set",
          id: set.id,
          state: "live",
          revision: 51,
          content: { ...original, reps: 12 },
        },
      ],
      51,
    );
    await confirmAction("Discard workout");
    expect(store.activeWorkout()?.id).toBe(id);
    expect(store.get("workout_set", set.id)?.content?.reps).toBe(12);
  },
);

it("preserves a corrected hidden set when sync rejects its deletion between discard taps", async () => {
  const original = store;
  const world = new World();
  try {
    const server = world.server();
    const account = { server: "s", account: "alice", transport: server.transport("alice") };
    const a = await world.phone("a", account),
      b = await world.phone("b", account);
    store = a.store;
    const id = beginWorkout(store),
      entry = addExercise(store, id, EXERCISES.bench, 60);
    const set = store.list("workout_set", { parentId: entry })[0]!;
    logSet(store, set.id, { reps: 5, weightKg: 20 });
    addSet(store, entry);
    await a.sync();
    await b.sync();
    removeWorkoutSet(store, set.id);
    await act(() => root.render(h(ActiveWorkoutScreen)));
    await press("Discard workout");
    updateSet(b.store, set.id, { reps: 12 });
    await b.sync();
    await a.sync();
    expect(store.get("workout_set", set.id)?.status).toBe("conflict");
    await confirmAction("Discard workout");
    expect(store.activeWorkout()?.id).toBe(id);
    await a.sync();
    expect((await server.row("alice", "workout_set", set.id))?.content?.reps).toBe(12);
  } finally {
    store = original;
    await world.dispose();
  }
});

it.each([false, true])(
  "restores an oversized deletion from History (backup predates workout: %s)",
  async (restored) => {
    const id = beginWorkout(store),
      entry = addExercise(store, id, EXERCISES.bench, 60);
    const set = store.list("workout_set", { parentId: entry })[0]!;
    acknowledgeWorkoutRows();
    store.applyPull(
      Array.from({ length: 1999 }, (_, index) => ({
        kind: "workout_set",
        id: "extra-" + index,
        revision: 10 + index,
        state: "live" as const,
        content: { ...set.content!, position: index + 2 },
      })),
      2008,
    );
    discardWorkout(store, id);
    store.prepareSubmissions("1.0");
    if (restored) {
      store.resetForServerRestore();
      store.setNegotiated("1.0", [], "restored");
      store.completeRestore();
      expect(store.get("workout", id)).toMatchObject({
        deleted: true,
        server: null,
        status: "invalid",
        problem: { reason: "invalid:too_many_descendants" },
      });
    }
    await act(() => root.render(h(HistoryScreen)));
    expect(host.textContent).toContain("too large to delete");
    await press("Restore workout to review");
    expect(store.activeWorkout()?.id).toBe(id);
    expect(store.list("workout_set", { parentId: entry })).toHaveLength(2000);
  },
  60_000,
);

it("keeps the corrected set when an exercise changes between removal taps", async () => {
  const id = beginWorkout(store),
    e = addExercise(store, id, EXERCISES.bench, 60);
  const set = store.list("workout_set", { parentId: e })[0]!;
  logSet(store, set.id, { reps: 5, weightKg: 20 });
  acknowledgeWorkoutRows();
  const content = store.get("workout_set", set.id)!.content!;
  await act(() => root.render(h(ActiveWorkoutScreen)));
  await press("Manage Bench Press");
  await press("Remove");
  store.applyPull(
    [
      {
        kind: "workout_set",
        id: set.id,
        state: "live",
        revision: 50,
        content: { ...content, reps: 12 },
      },
    ],
    50,
  );
  await confirmAction("Remove exercise");
  expect(store.get("workout_exercise", e)?.deleted).toBe(false);
  expect(store.get("workout_set", set.id)?.content?.reps).toBe(12);
  expect(host.textContent).toContain("Review it before removing");
});

it("allows keeping a finished session when the server version would reopen it beside another workout", async () => {
  detailId = beginWorkout(store);
  const e = addExercise(store, detailId, EXERCISES.bench, 60);
  logSet(store, store.list("workout_set", { parentId: e })[0]!.id, { reps: 5, weightKg: 20 });
  acknowledgeWorkoutRows();
  const original = store.get("workout", detailId)!.content!;
  finishWorkout(store, detailId, { countForRoutine: false });
  store.applyPull(
    [
      {
        kind: "workout",
        id: detailId,
        state: "live",
        revision: 50,
        content: { ...original, title: "Still running" },
      },
    ],
    50,
  );
  await act(() => root.render(h(WorkoutDetailScreen)));
  await press("Review sync issue");
  const next = beginWorkout(store);
  await press("Use server version");
  expect(store.get("workout", detailId)?.status).toBe("conflict");
  await act(() => root.render(h(WorkoutDetailScreen)));
  expect(host.textContent).not.toContain("Use server version");
  await press("Keep my version");
  expect(store.activeWorkout()?.id).toBe(next);
  expect(store.get("workout", detailId)?.content?.endedAt).toBeTruthy();
});

describe("notes where they apply", () => {
  beforeEach(() => {
    // Which agent comments were seen is kept on the device, so each test starts with none seen.
    writeDevicePreference("seenNoteComments", "{}");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-02T09:00:00.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Types `value` into the field with this spoken label. */
  async function typeIn(label: string, value: string) {
    const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    if (!input) throw Error(`Missing ${label}`);
    await act(() => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return input;
  }
  /** The field a new note is written in. Each saved note hands the next one a new field. */
  const addField = (label: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    if (!input) throw Error(`Missing ${label}`);
    return input;
  };
  /** The spoken labels of the buttons that match, in the order shown. */
  const labels = (pattern: RegExp, within: ParentNode = host) =>
    [...within.querySelectorAll("button")]
      .map((button) => button.getAttribute("aria-label") ?? "")
      .filter((label) => pattern.test(label));
  /** The field a note's text is edited in, while one is. */
  const editField = () => host.querySelector<HTMLInputElement>('input[aria-label="Edit note"]');
  /** A note's button that shows or hides its replies. */
  const repliesButton = (label: string) => host.querySelector(`button[aria-label="${label}"]`);
  const noteContent = (id: string) => store.get("exercise_note", id)?.content;
  /** Changes an exercise note as another device would, behind the screen's back. */
  const changeNote = (id: string, change: { text?: string; pinned?: boolean }) => {
    store.put("exercise_note", id, { ...store.get("exercise_note", id)?.content, ...change });
    version++;
  };
  const REPLACE_OR_KEEP =
    "This note was changed on another device. Done replaces it with your text; Cancel keeps the new version.";
  const NEW_VERSION = "This note was changed on another device. This is the new version.";
  const UNSAVED = "Your change wasn't saved: this note changed elsewhere. Tap it to choose.";
  /** A dot a screen reader reads as New. */
  const isNewDot = (node: Node | null | undefined) =>
    node instanceof Element &&
    node.getAttribute("aria-label") === "New" &&
    node.getAttribute("data-accessible") === "true";

  /**
   * A finished bench workout from yesterday with two notes, then today's workout with the bench
   * and a note written in it.
   */
  function benchWithNotes() {
    vi.setSystemTime(new Date("2026-03-01T09:00:00.000Z"));
    const past = beginWorkout(store);
    const pastBench = addExercise(store, past, EXERCISES.bench, 0);
    const pastSet = store.list("workout_set", { parentId: pastBench })[0];
    if (!pastSet) throw Error("Missing set");
    logSet(store, pastSet.id, { weightKg: 60, reps: 8 });
    vi.setSystemTime(new Date("2026-03-01T09:10:00.000Z"));
    const pinned = addExerciseNote(store, {
      exerciseId: EXERCISES.bench.id,
      workoutId: past,
      text: "Feet tucked",
      pinned: true,
    });
    const lastTime = addExerciseNote(store, {
      exerciseId: EXERCISES.bench.id,
      workoutId: past,
      text: "Elbow felt sore",
      pinned: false,
    });
    vi.setSystemTime(new Date("2026-03-01T10:00:00.000Z"));
    finishWorkout(store, past, { countForRoutine: false });
    vi.setSystemTime(new Date("2026-03-02T09:00:00.000Z"));
    const workout = beginWorkout(store);
    addExercise(store, workout, EXERCISES.bench, 0);
    vi.setSystemTime(new Date("2026-03-02T09:05:00.000Z"));
    const today = addExerciseNote(store, {
      exerciseId: EXERCISES.bench.id,
      workoutId: workout,
      text: "Warm-up felt heavy",
      pinned: false,
    });
    return { past, workout, pinned, lastTime, today };
  }

  it("shows every note on the live card and saves one pinned from there", async () => {
    const { workout } = benchWithNotes();
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    const notes = () => labels(/tucked|sore|heavy|Seat/);
    // Pinned, last time's and today's notes, without opening anything.
    expect(notes()).toEqual([
      "Pinned. Feet tucked",
      "Last time. Elbow felt sore",
      "Warm-up felt heavy",
    ]);
    // Only spaces: nothing to pin or save.
    await typeIn("Note for Bench Press", "   ");
    expect(host.querySelector('[aria-label="Save note for bench press"]')).toBeNull();
    expect(host.querySelector('[aria-label="Pin to Bench Press"]')).toBeNull();

    vi.setSystemTime(new Date("2026-03-02T09:20:00.000Z"));
    const field = await typeIn("Note for Bench Press", " Seat on 4 ");
    expect(host.textContent).toContain("Shows next time you do Bench Press");
    await press("Pin to Bench Press");
    expect(
      host.querySelector('[aria-label="Pin to Bench Press"]')?.getAttribute("aria-checked"),
    ).toBe("true");
    expect(host.textContent).toContain("Shows on every Bench Press");
    await press("Save note for bench press");
    // A new field, so nothing the saved one still sends can put the text back.
    expect(addField("Note for Bench Press")).not.toBe(field);
    expect(addField("Note for Bench Press").value).toBe("");
    expect(host.querySelector('[aria-label="Save note for bench press"]')).toBeNull();
    expect(
      store
        .list("exercise_note")
        .filter((note) => note.content?.text === "Seat on 4")
        .map((note) => note.content),
    ).toEqual([
      {
        exerciseId: EXERCISES.bench.id,
        workoutId: workout,
        pinned: true,
        text: "Seat on 4",
        createdAt: "2026-03-02T09:20:00.000Z",
        agent: null,
      },
    ]);
    await render();
    expect(notes()).toEqual([
      "Pinned. Feet tucked",
      "Pinned. Seat on 4",
      "Last time. Elbow felt sore",
      "Warm-up felt heavy",
    ]);
    expect(store.list("exercise_note")).toHaveLength(4);
  });

  it("folds last time's notes on the live card under one header, a line each", async () => {
    const { past } = benchWithNotes();
    vi.setSystemTime(new Date("2026-03-01T09:20:00.000Z"));
    const grip =
      "Grip slipped on the third set, so chalk up next time and try the thicker bar for the top sets";
    addExerciseNote(store, {
      exerciseId: EXERCISES.bench.id,
      workoutId: past,
      text: grip,
      pinned: false,
    });
    vi.setSystemTime(new Date("2026-03-02T09:10:00.000Z"));
    await act(() => root.render(h(ActiveWorkoutScreen)));
    const note = (label: string) => {
      const button = host.querySelector(`button[aria-label="${label}"]`);
      if (!button) throw Error(`Missing ${label}`);
      return button;
    };
    /** How many lines a note's text may take, or "whole" without a limit. */
    const lines = (label: string) =>
      note(label).querySelector("[data-lines]")?.getAttribute("data-lines") ?? "whole";
    // Each note still says it came from last time, newest first.
    expect(labels(/tucked|sore|heavy|Grip/)).toEqual([
      "Pinned. Feet tucked",
      `Last time. ${grip}`,
      "Last time. Elbow felt sore",
      "Warm-up felt heavy",
    ]);
    // "Last time" shows once, as a header over both, and each of them takes one line.
    expect(host.textContent?.match(/LAST TIME/g)).toEqual(["LAST TIME"]);
    expect(note(`Last time. ${grip}`).textContent).toBe(grip);
    expect(lines(`Last time. ${grip}`)).toBe("1");
    expect(lines("Last time. Elbow felt sore")).toBe("1");
    // Pinned and today's notes keep their three lines.
    expect(lines("Pinned. Feet tucked")).toBe("3");
    expect(lines("Warm-up felt heavy")).toBe("3");
    // A tap opens the note whole, ready to edit.
    await press(`Last time. ${grip}`);
    expect(editField()?.value).toBe(grip);
  });

  it("saves a new note when its field loses focus, without a press on Save", async () => {
    const { workout } = benchWithNotes();
    await act(() => root.render(h(ActiveWorkoutScreen)));
    const field = host.querySelector<HTMLInputElement>('input[aria-label="Note for Bench Press"]');
    if (!field) throw Error("Missing note field");
    // Leaving a field with only spaces in it saves nothing and says nothing.
    await act(() => field.focus());
    await typeIn("Note for Bench Press", "   ");
    await act(() => field.blur());
    expect(store.list("exercise_note")).toHaveLength(3);
    expect(host.querySelector('[role="alert"]')).toBeNull();

    vi.setSystemTime(new Date("2026-03-02T09:20:00.000Z"));
    await act(() => field.focus());
    await typeIn("Note for Bench Press", " Seat on 4 ");
    await act(() => field.blur());
    expect(addField("Note for Bench Press")).not.toBe(field);
    expect(addField("Note for Bench Press").value).toBe("");
    expect(host.querySelector('[aria-label="Save note for bench press"]')).toBeNull();
    expect(
      store
        .list("exercise_note")
        .filter((note) => note.content?.text === "Seat on 4")
        .map((note) => note.content),
    ).toEqual([
      {
        exerciseId: EXERCISES.bench.id,
        workoutId: workout,
        pinned: false,
        text: "Seat on 4",
        createdAt: "2026-03-02T09:20:00.000Z",
        agent: null,
      },
    ]);
    // Coming back to the empty field and leaving again writes nothing more.
    const next = addField("Note for Bench Press");
    await act(() => next.focus());
    await act(() => next.blur());
    expect(store.list("exercise_note")).toHaveLength(4);
  });

  it("keeps the caret in a new note's field through a mouse press on its Pin or Save", async () => {
    const routine = createRoutine(
      store,
      "Strength",
      null,
      [{ id: "press", exercise: EXERCISES.bench, sets: [{ id: "a", values: { reps: "8" } }] }],
      readSettings(store),
    );
    const workout = beginWorkout(store, routine);
    await act(() => root.render(h(ActiveWorkoutScreen)));
    await press("Workout notes, 0");
    const field = host.querySelector<HTMLInputElement>('input[aria-label="Workout note"]');
    if (!field) throw Error("Missing workout note field");
    await act(() => field.focus());
    await typeIn("Workout note", "Bring chalk");
    // A browser moves the focus as a mouse button goes down unless that is prevented, and the
    // field would then save before the press lands.
    const mouseDown = (label: string) => {
      const button = host.querySelector(`[aria-label="${label}"]`);
      if (!button) throw Error(`Missing ${label}`);
      const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      button.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(mouseDown("Pin to Strength")).toBe(true);
    expect(mouseDown("Save workout note")).toBe(true);
    await press("Pin to Strength");
    expect(store.list("workout_note")).toEqual([]);
    // Leaving the field then saves the note, pinned.
    await act(() => field.blur());
    expect(addField("Workout note").value).toBe("");
    expect(store.list("workout_note").map((row) => row.content)).toEqual([
      {
        workoutId: workout,
        pinned: true,
        text: "Bring chalk",
        createdAt: "2026-03-02T09:00:00.000Z",
        agent: null,
      },
    ]);
  });

  it("saves a new note once Tab takes the focus past its Pin and Save", async () => {
    const routine = createRoutine(
      store,
      "Strength",
      null,
      [{ id: "press", exercise: EXERCISES.bench, sets: [{ id: "a", values: { reps: "8" } }] }],
      readSettings(store),
    );
    const workout = beginWorkout(store, routine);
    await act(() => root.render(h(ActiveWorkoutScreen)));
    await press("Workout notes, 0");
    const field = host.querySelector<HTMLInputElement>('input[aria-label="Workout note"]');
    if (!field) throw Error("Missing workout note field");
    await act(() => field.focus());
    await typeIn("Workout note", "Bring chalk");
    const pin = host.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Pin to Strength"]',
    );
    if (!pin) throw Error("Missing pin");
    // Tab moves from the field to Pin, and Enter presses it.
    await act(() => pin.focus());
    expect(store.list("workout_note")).toEqual([]);
    await act(() => pin.click());
    expect(pin.getAttribute("aria-checked")).toBe("true");
    // Back to the field to go on writing, and then away from both.
    await act(() => field.focus());
    await typeIn("Workout note", "Bring chalk and straps");
    await act(() => pin.focus());
    expect(store.list("workout_note")).toEqual([]);
    await act(() => pin.blur());
    expect(addField("Workout note").value).toBe("");
    expect(store.list("workout_note").map((row) => row.content)).toEqual([
      {
        workoutId: workout,
        pinned: true,
        text: "Bring chalk and straps",
        createdAt: "2026-03-02T09:00:00.000Z",
        agent: null,
      },
    ]);
  });

  it("leaves the exercise being used alone when a note saves because its field was left", async () => {
    const { workout } = benchWithNotes();
    const onInteract = vi.fn();
    const render = () =>
      act(() =>
        root.render(
          h(ExerciseCardNotes, {
            exerciseId: EXERCISES.bench.id,
            exerciseName: "Bench Press",
            workoutId: workout,
            notes: [],
            onInteract,
          }),
        ),
      );
    await render();
    const field = host.querySelector<HTMLInputElement>('input[aria-label="Note for Bench Press"]');
    if (!field) throw Error("Missing note field");
    // Left for another exercise: that one is the one in use now.
    await act(() => field.focus());
    await typeIn("Note for Bench Press", "Seat on 4");
    await act(() => field.blur());
    expect(store.list("exercise_note").map((note) => note.content?.text)).toContain("Seat on 4");
    expect(onInteract).not.toHaveBeenCalled();
    // Saved with its button, the note's exercise is the one in use.
    await typeIn("Note for Bench Press", "Elbows in");
    await press("Save note for bench press");
    expect(store.list("exercise_note").map((note) => note.content?.text)).toContain("Elbows in");
    expect(onInteract).toHaveBeenCalled();
  });

  it("edits the lifter's own note where it is, and refuses text that is only spaces", async () => {
    const { workout, today } = benchWithNotes();
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    expect(editField()).toBeNull();
    await press("Warm-up felt heavy");
    expect(editField()?.value).toBe("Warm-up felt heavy");
    expect(labels(/heavy/)).toEqual([]);
    expect(labels(/^(Delete note|Done|Pin to Bench Press)$/)).toEqual([
      "Pin to Bench Press",
      "Delete note",
      "Done",
    ]);
    // One note is edited at a time.
    await press("Last time. Elbow felt sore");
    expect(host.querySelectorAll('[aria-label="Edit note"]')).toHaveLength(1);
    expect(editField()?.value).toBe("Elbow felt sore");
    expect(labels(/heavy/)).toEqual(["Warm-up felt heavy"]);
    await press("Done");
    expect(editField()).toBeNull();
    await press("Warm-up felt heavy");

    await typeIn("Edit note", "   ");
    await press("Done");
    expect(host.textContent).toContain("Enter a note.");
    expect(editField()?.value).toBe("   ");
    expect(noteContent(today)).toMatchObject({ text: "Warm-up felt heavy" });

    await typeIn("Edit note", " Warm-up felt light ");
    expect(host.textContent).not.toContain("Enter a note.");
    await press("Done");
    expect(editField()).toBeNull();
    expect(noteContent(today)).toEqual({
      exerciseId: EXERCISES.bench.id,
      workoutId: workout,
      pinned: false,
      text: "Warm-up felt light",
      createdAt: "2026-03-02T09:05:00.000Z",
      agent: null,
    });
    await render();
    expect(labels(/heavy|light/)).toEqual(["Warm-up felt light"]);
  });

  it("offers to replace a note changed on another device while it was edited, and Done does", async () => {
    const { today } = benchWithNotes();
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    await press("Warm-up felt heavy");
    await typeIn("Edit note", "Warm-up felt fine");
    // Another device changes the note meanwhile.
    changeNote(today, { text: "Warm-up was slow" });
    await render();
    await press("Done");
    expect(host.textContent).toContain(REPLACE_OR_KEEP);
    expect(editField()?.value).toBe("Warm-up felt fine");
    expect(noteContent(today)).toMatchObject({ text: "Warm-up was slow", pinned: false });
    // Done again replaces it with the typed text.
    await press("Done");
    expect(editField()).toBeNull();
    expect(host.textContent).not.toContain("changed on another device");
    expect(noteContent(today)).toMatchObject({ text: "Warm-up felt fine", pinned: false });
    await render();
    expect(labels(/Warm-up/)).toEqual(["Warm-up felt fine"]);
  });

  it("keeps the other device's version when a refused edit is cancelled", async () => {
    const { today } = benchWithNotes();
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    await press("Warm-up felt heavy");
    await typeIn("Edit note", "Warm-up felt fine");
    changeNote(today, { text: "Warm-up was slow" });
    await render();
    await press("Done");
    expect(host.textContent).toContain(REPLACE_OR_KEEP);
    await press("Cancel");
    expect(editField()).toBeNull();
    expect(host.textContent).not.toContain("changed on another device");
    expect(noteContent(today)).toMatchObject({ text: "Warm-up was slow", pinned: false });
    expect(labels(/Warm-up/)).toEqual(["Warm-up was slow"]);
    // Edited again, it starts from the new version.
    await press("Warm-up was slow");
    expect(editField()?.value).toBe("Warm-up was slow");
  });

  it("discards typed text when an edit is cancelled", async () => {
    const { today } = benchWithNotes();
    const before = noteContent(today);
    await act(() => root.render(h(ActiveWorkoutScreen)));
    await press("Warm-up felt heavy");
    await typeIn("Edit note", "Warm-up felt light");
    await press("Cancel");
    expect(editField()).toBeNull();
    expect(noteContent(today)).toEqual(before);
    expect(labels(/Warm-up/)).toEqual(["Warm-up felt heavy"]);
    await press("Warm-up felt heavy");
    expect(editField()?.value).toBe("Warm-up felt heavy");
  });

  it("saves typed text when another note is tapped, and edits that one", async () => {
    const { today, lastTime } = benchWithNotes();
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    await press("Warm-up felt heavy");
    await typeIn("Edit note", " Warm-up felt light ");
    await press("Last time. Elbow felt sore");
    expect(noteContent(today)).toMatchObject({ text: "Warm-up felt light", pinned: false });
    expect(noteContent(lastTime)).toMatchObject({ text: "Elbow felt sore", pinned: false });
    expect(host.querySelectorAll('[aria-label="Edit note"]')).toHaveLength(1);
    expect(editField()?.value).toBe("Elbow felt sore");
    await render();
    expect(labels(/Warm-up/)).toEqual(["Warm-up felt light"]);
  });

  it("saves typed text and a pin toggled in the same edit together", async () => {
    const { workout, today } = benchWithNotes();
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    await press("Warm-up felt heavy");
    await typeIn("Edit note", "Warm-up felt light");
    await press("Pin to Bench Press");
    expect(noteContent(today)).toEqual({
      exerciseId: EXERCISES.bench.id,
      workoutId: workout,
      pinned: true,
      text: "Warm-up felt light",
      createdAt: "2026-03-02T09:05:00.000Z",
      agent: null,
    });
    expect(store.list("exercise_note")).toHaveLength(3);
    expect(editField()?.value).toBe("Warm-up felt light");
    await render();
    await press("Done");
    expect(labels(/Warm-up/)).toEqual(["Pinned. Warm-up felt light"]);
  });

  it("saves typed text when a note is unpinned on the exercise screen and leaves its list", async () => {
    const workout = beginWorkout(store);
    addExercise(store, workout, EXERCISES.bench, 0);
    const noteId = addExerciseNote(store, {
      exerciseId: EXERCISES.bench.id,
      workoutId: null,
      text: "Keep the elbows tucked",
      pinned: true,
    });
    detailId = EXERCISES.bench.id;
    const render = () => act(() => root.render(h(ExerciseScreen)));
    await render();
    await press("Pinned. Keep the elbows tucked");
    await typeIn("Edit note", "Keep the elbows in");
    await press("Pin to Bench Press");
    expect(noteContent(noteId)).toEqual({
      exerciseId: EXERCISES.bench.id,
      workoutId: null,
      pinned: false,
      text: "Keep the elbows in",
      createdAt: "2026-03-02T09:00:00.000Z",
      agent: null,
    });
    await render();
    expect(labels(/elbows/)).toEqual([]);
    expect(editField()).toBeNull();
  });

  it("keeps a first reply being typed open when the edit ends, and sends it", async () => {
    const { today } = benchWithNotes();
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    const replyField = () =>
      host.querySelector<HTMLInputElement>('input[aria-label="Reply to Warm-up felt heavy"]');
    await press("Warm-up felt heavy");
    await press("Reply to this note");
    await typeIn("Reply to Warm-up felt heavy", "Felt better later");
    await press("Done");
    expect(editField()).toBeNull();
    expect(replyField()?.value).toBe("Felt better later");
    expect(labels(/^Send reply$/)).toEqual(["Send reply"]);
    vi.setSystemTime(new Date("2026-03-02T09:30:00.000Z"));
    await press("Send reply");
    expect(store.list("exercise_note_comment").map((row) => row.content)).toEqual([
      {
        noteId: today,
        text: "Felt better later",
        createdAt: "2026-03-02T09:30:00.000Z",
        agent: null,
      },
    ]);
    await render();
    expect(labels(/heavy/)).toEqual(["Warm-up felt heavy. 1 reply"]);
  });

  it("refuses to pin an exercise note whose text or pin changed since its edit began", async () => {
    const { today } = benchWithNotes();
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    // Pinned on another device meanwhile: the pin isn't flipped back unseen.
    await press("Warm-up felt heavy");
    changeNote(today, { pinned: true });
    await render();
    await press("Pin to Bench Press");
    expect(host.textContent).toContain(NEW_VERSION);
    expect(noteContent(today)).toMatchObject({ pinned: true, text: "Warm-up felt heavy" });
    // Shown the new version, the next press unpins it as asked.
    await press("Pin to Bench Press");
    expect(host.textContent).not.toContain("changed on another device");
    expect(noteContent(today)).toMatchObject({ pinned: false, text: "Warm-up felt heavy" });
    await press("Cancel");
    await render();

    // Its text changed on another device meanwhile.
    await press("Warm-up felt heavy");
    changeNote(today, { text: "Warm-up was slow" });
    await render();
    await press("Pin to Bench Press");
    expect(host.textContent).toContain("changed on another device");
    expect(noteContent(today)).toMatchObject({ pinned: false, text: "Warm-up was slow" });
  });

  it("refuses to delete an exercise note whose text or pin changed since its edit began", async () => {
    const { today } = benchWithNotes();
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    const live = () => !(store.get("exercise_note", today)?.deleted ?? true);
    await press("Warm-up felt heavy");
    changeNote(today, { pinned: true });
    await render();
    await press("Delete note");
    await confirmAction("Delete note");
    expect(live()).toBe(true);
    expect(host.textContent).toContain(
      "This note was changed on another device. This is the new version.",
    );
    expect(noteContent(today)).toMatchObject({ pinned: true, text: "Warm-up felt heavy" });
    await press("Cancel");
    await render();

    await press("Pinned. Warm-up felt heavy");
    changeNote(today, { text: "Warm-up was slow" });
    await render();
    await press("Delete note");
    await confirmAction("Delete note");
    expect(live()).toBe(true);
    expect(host.textContent).toContain(
      "This note was changed on another device. This is the new version.",
    );
    expect(noteContent(today)).toMatchObject({ pinned: true, text: "Warm-up was slow" });
    // Recovered: the copy is now the new version, so a second Delete goes through.
    await press("Delete note");
    await confirmAction("Delete note");
    expect(live()).toBe(false);
  });

  it("keeps a draft refused when another note is tapped, and Done on the note saves it", async () => {
    const { today } = benchWithNotes();
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    await press("Warm-up felt heavy");
    await typeIn("Edit note", "Warm-up felt fine");
    changeNote(today, { text: "Warm-up was slow" });
    await render();
    await press("Last time. Elbow felt sore");
    expect(host.textContent).toContain(UNSAVED);
    expect(noteContent(today)).toMatchObject({ text: "Warm-up was slow", pinned: false });
    expect(host.querySelectorAll('[aria-label="Edit note"]')).toHaveLength(1);
    expect(editField()?.value).toBe("Elbow felt sore");
    expect(labels(/Warm-up/)).toEqual(["Warm-up was slow"]);
    // Tapped again, the note offers the typed text against the newer copy.
    await press("Warm-up was slow");
    expect(host.querySelectorAll('[aria-label="Edit note"]')).toHaveLength(1);
    expect(editField()?.value).toBe("Warm-up felt fine");
    expect(host.textContent).toContain(REPLACE_OR_KEEP);
    expect(host.textContent).not.toContain(UNSAVED);
    await press("Done");
    expect(editField()).toBeNull();
    expect(noteContent(today)).toMatchObject({ text: "Warm-up felt fine", pinned: false });
    expect(host.textContent).not.toContain("changed on another device");
  });

  it("keeps the other device's text when a draft refused on leaving is cancelled", async () => {
    const { today } = benchWithNotes();
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    await press("Warm-up felt heavy");
    await typeIn("Edit note", "Warm-up felt fine");
    changeNote(today, { text: "Warm-up was slow" });
    await render();
    await press("Last time. Elbow felt sore");
    await press("Warm-up was slow");
    expect(editField()?.value).toBe("Warm-up felt fine");
    await press("Cancel");
    expect(editField()).toBeNull();
    expect(noteContent(today)).toMatchObject({ text: "Warm-up was slow", pinned: false });
    expect(labels(/Warm-up/)).toEqual(["Warm-up was slow"]);
    expect(host.textContent).not.toContain("changed elsewhere");
    // The draft is gone: edited again, the note starts from the newer copy.
    await press("Warm-up was slow");
    expect(editField()?.value).toBe("Warm-up was slow");
    expect(host.textContent).not.toContain("changed on another device");
  });

  it("never writes the old text back after a refused pin when nothing was typed", async () => {
    const { today } = benchWithNotes();
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    await press("Warm-up felt heavy");
    changeNote(today, { text: "Warm-up was slow" });
    await render();
    await press("Pin to Bench Press");
    expect(host.textContent).toContain(NEW_VERSION);
    expect(editField()?.value).toBe("Warm-up was slow");
    const before = store.get("exercise_note", today);
    expect(before?.content).toMatchObject({ text: "Warm-up was slow", pinned: false });
    await press("Done");
    expect(editField()).toBeNull();
    expect(store.get("exercise_note", today)).toEqual(before);
  });

  it("writes nothing for an edit that only adds spaces when another note is tapped", async () => {
    const { today } = benchWithNotes();
    await act(() => root.render(h(ActiveWorkoutScreen)));
    const before = store.get("exercise_note", today);
    const put = vi.spyOn(store, "put");
    onTestFinished(() => put.mockRestore());
    await press("Warm-up felt heavy");
    await typeIn("Edit note", "Warm-up felt heavy ");
    await press("Last time. Elbow felt sore");
    expect(editField()?.value).toBe("Elbow felt sore");
    expect(put).not.toHaveBeenCalled();
    expect(store.get("exercise_note", today)).toEqual(before);
    expect(host.textContent).not.toContain("changed elsewhere");
  });

  it("says an empty draft left by tapping another note needs text, and saves nothing", async () => {
    const { today } = benchWithNotes();
    await act(() => root.render(h(ActiveWorkoutScreen)));
    const before = store.get("exercise_note", today);
    const put = vi.spyOn(store, "put");
    onTestFinished(() => put.mockRestore());
    await press("Warm-up felt heavy");
    await typeIn("Edit note", "   ");
    await press("Last time. Elbow felt sore");
    expect(host.textContent).toContain("Enter a note.");
    expect(host.textContent).not.toContain("changed elsewhere");
    expect(put).not.toHaveBeenCalled();
    expect(store.get("exercise_note", today)).toEqual(before);
    // Tapped again, it starts from the stored text with nothing to settle.
    await press("Warm-up felt heavy");
    expect(editField()?.value).toBe("Warm-up felt heavy");
    expect(host.textContent).not.toContain("Enter a note.");
    expect(host.textContent).not.toContain("changed on another device");
  });

  it("pins and deletes an agent's note without offering its text for editing", async () => {
    const { workout } = benchWithNotes();
    store.put("exercise_note", "coach-note", {
      exerciseId: EXERCISES.bench.id,
      workoutId: workout,
      pinned: false,
      text: "Drive through the heels",
      createdAt: "2026-03-02T09:06:00.000Z",
      agent: "Coach",
    });
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    await press("by Coach. Drive through the heels");
    // The agent's text is shown, not offered for editing.
    expect(editField()).toBeNull();
    expect(labels(/heels/)).toEqual(["by Coach. Drive through the heels"]);
    const pin = () => host.querySelector('[role="switch"][aria-label="Pin to Bench Press"]');
    expect(pin()?.getAttribute("aria-checked")).toBe("false");
    // A pin is saved at once, without Done.
    await press("Pin to Bench Press");
    expect(noteContent("coach-note")).toEqual({
      exerciseId: EXERCISES.bench.id,
      workoutId: workout,
      pinned: true,
      text: "Drive through the heels",
      createdAt: "2026-03-02T09:06:00.000Z",
      agent: "Coach",
    });
    await render();
    expect(pin()?.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain("Shows on every Bench Press");
    expect(labels(/heels/)).toEqual(["Pinned. by Coach. Drive through the heels"]);
    // Unpinned and pinned again from the same edit.
    await press("Pin to Bench Press");
    expect(noteContent("coach-note")).toMatchObject({ pinned: false });
    await render();
    await press("Pin to Bench Press");
    expect(noteContent("coach-note")).toMatchObject({
      pinned: true,
      text: "Drive through the heels",
    });
    await press("Done");
    expect(pin()).toBeNull();
    await render();

    await press("Pinned. by Coach. Drive through the heels");
    await press("Delete note");
    // Nothing goes until the deletion is confirmed, and Keep it keeps the note.
    expect(host.textContent).toContain("This note and its replies will be deleted.");
    await press("Keep it");
    expect(host.querySelector('[role="dialog"][aria-label="Delete note"]')).toBeNull();
    expect(noteContent("coach-note")).toMatchObject({ pinned: true });
    await press("Delete note");
    await confirmAction("Delete note");
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(store.get("exercise_note", "coach-note")?.deleted ?? true).toBe(true);
    await render();
    expect(labels(/heels/)).toEqual([]);
  });

  it("deletes the lifter's note with its replies once confirmed", async () => {
    const { today, lastTime } = benchWithNotes();
    store.put("exercise_note_comment", "on-today", {
      noteId: today,
      text: "Sleep?",
      createdAt: "2026-03-02T09:07:00.000Z",
      agent: "Coach",
    });
    store.put("exercise_note_comment", "on-last-time", {
      noteId: lastTime,
      text: "Ice it",
      createdAt: "2026-03-01T20:00:00.000Z",
      agent: "Coach",
    });
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    await press("Warm-up felt heavy. 1 reply");
    await press("Delete note");
    expect(noteContent(today)).toMatchObject({ text: "Warm-up felt heavy" });
    await confirmAction("Delete note");
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(store.get("exercise_note", today)?.deleted ?? true).toBe(true);
    expect(store.list("exercise_note_comment").map((row) => row.id)).toEqual(["on-last-time"]);
    await render();
    expect(labels(/heavy/)).toEqual([]);
    expect(noteContent(lastTime)).toMatchObject({ text: "Elbow felt sore" });
  });

  it("opens an agent's new reply under its note by itself, and adds and deletes the lifter's reply", async () => {
    const { lastTime } = benchWithNotes();
    // An unlisted agent, stored by its client metadata URL cut to the name limit.
    store.put("exercise_note_comment", "reply", {
      noteId: lastTime,
      text: "Drop the weight 5 kg today",
      createdAt: "2026-03-01T20:00:00.000Z",
      agent: "https://nousresearch.github.io/hermes-agent/docs/oauth/clien",
    });
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    // Shown without a tap, and seen as soon as it shows: nothing calls it new any more.
    expect(host.textContent).toContain("Drop the weight 5 kg today");
    expect(host.textContent).toContain("NOUSRESEARCH.GITHUB.IO");
    expect(host.textContent).not.toContain("HTTPS://");
    expect(labels(/sore|repl/)).toEqual(["Last time. Elbow felt sore. 1 reply", "1 reply"]);
    expect(repliesButton("1 reply")?.getAttribute("aria-expanded")).toBe("true");
    // The agent's reply can't be deleted here, and Send waits for text.
    expect(host.querySelector('[aria-label="Delete your reply"]')).toBeNull();
    expect(host.querySelector('[aria-label="Send reply"]')).toBeNull();

    vi.setSystemTime(new Date("2026-03-02T09:30:00.000Z"));
    const field = await typeIn("Reply to Elbow felt sore", "  Did that, felt fine  ");
    await press("Send reply");
    const own = () =>
      store
        .list("exercise_note_comment")
        .map((row) => row.content)
        .filter((comment) => comment?.agent === null);
    expect(own()).toEqual([
      {
        noteId: lastTime,
        text: "Did that, felt fine",
        createdAt: "2026-03-02T09:30:00.000Z",
        agent: null,
      },
    ]);
    // A new field, so nothing the sent one still sends can put the text back.
    expect(addField("Reply to Elbow felt sore")).not.toBe(field);
    expect(addField("Reply to Elbow felt sore").value).toBe("");
    expect(host.querySelector('[aria-label="Send reply"]')).toBeNull();
    await render();
    expect(host.textContent).toContain("YOUMon, Mar 2");
    expect(host.textContent).toContain("Did that, felt fine");
    // The lifter's own reply is never new.
    expect(labels(/sore|repl/)).toEqual([
      "Last time. Elbow felt sore. 2 replies",
      "2 replies",
      "Delete your reply",
    ]);

    await press("Delete your reply");
    expect(own()).toEqual([]);
    expect(store.list("exercise_note_comment").map((row) => row.id)).toEqual(["reply"]);
    await render();
    expect(host.textContent).not.toContain("Did that, felt fine");
    expect(labels(/sore|repl/)).toEqual(["Last time. Elbow felt sore. 1 reply", "1 reply"]);

    // A later reply from the agent opens the replies again while the note is shown.
    await press("1 reply");
    expect(host.textContent).not.toContain("Drop the weight 5 kg today");
    change((db) =>
      db.put("exercise_note_comment", "reply-2", {
        noteId: lastTime,
        text: "Good, keep it there",
        createdAt: "2026-03-02T09:40:00.000Z",
        agent: "Coach",
      }),
    );
    await render();
    expect(host.textContent).toContain("Good, keep it there");
    expect(labels(/sore|repl/)).toEqual(["Last time. Elbow felt sore. 2 replies", "2 replies"]);
    expect(repliesButton("2 replies")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps replies already read folded until their button opens them", async () => {
    const { lastTime } = benchWithNotes();
    store.put("exercise_note_comment", "reply", {
      noteId: lastTime,
      text: "Drop the weight 5 kg today",
      createdAt: "2026-03-01T20:00:00.000Z",
      agent: "Coach",
    });
    writeDevicePreference(
      "seenNoteComments",
      JSON.stringify({ [lastTime]: "2026-03-01T20:00:00.000Z" }),
    );
    await act(() => root.render(h(ActiveWorkoutScreen)));
    expect(labels(/sore|repl/)).toEqual(["Last time. Elbow felt sore. 1 reply", "1 reply"]);
    expect(repliesButton("1 reply")?.getAttribute("aria-expanded")).toBe("false");
    expect(host.textContent).not.toContain("Drop the weight 5 kg today");
    expect(host.querySelector('[aria-label="Reply to Elbow felt sore"]')).toBeNull();
    await press("1 reply");
    expect(repliesButton("1 reply")?.getAttribute("aria-expanded")).toBe("true");
    expect(host.textContent).toContain("Drop the weight 5 kg today");
    expect(host.querySelector('[aria-label="Reply to Elbow felt sore"]')).not.toBeNull();
    await press("1 reply");
    expect(repliesButton("1 reply")?.getAttribute("aria-expanded")).toBe("false");
    expect(host.textContent).not.toContain("Drop the weight 5 kg today");
    expect(host.querySelector('[aria-label="Reply to Elbow felt sore"]')).toBeNull();
  });

  it("shows a note whole while its replies are open, and cut short again once they close", async () => {
    const { today, lastTime } = benchWithNotes();
    const reply = (id: string, noteId: string, text: string, createdAt: string) =>
      store.put("exercise_note_comment", id, { noteId, text, createdAt, agent: "Coach" });
    reply("on-last-time", lastTime, "Drop the weight 5 kg today", "2026-03-01T20:00:00.000Z");
    reply("on-today", today, "Add a lighter set first", "2026-03-02T09:07:00.000Z");
    // Only the reply on today's note is new, so only that one opens by itself.
    writeDevicePreference(
      "seenNoteComments",
      JSON.stringify({ [lastTime]: "2026-03-01T20:00:00.000Z" }),
    );
    await act(() => root.render(h(ActiveWorkoutScreen)));
    const note = (text: string) => {
      const button = host.querySelector(`button[aria-label*="${text}"]`);
      if (!button) throw Error(`Missing ${text}`);
      return button;
    };
    /** How many lines a note's text may take, or "whole" without a limit. */
    const lines = (text: string) =>
      note(text).querySelector("[data-lines]")?.getAttribute("data-lines") ?? "whole";
    /** Presses the replies button beside a note. */
    const toggleReplies = async (text: string) => {
      const button = note(text).parentElement?.querySelector<HTMLElement>(
        'button[aria-label^="1 reply"]',
      );
      if (!button) throw Error(`Missing replies to ${text}`);
      await act(() => button.click());
    };
    expect(host.textContent).toContain("Add a lighter set first");
    expect(lines("Warm-up felt heavy")).toBe("whole");
    expect(host.textContent).not.toContain("Drop the weight 5 kg today");
    expect(lines("Elbow felt sore")).toBe("1");

    await toggleReplies("Elbow felt sore");
    expect(host.textContent).toContain("Drop the weight 5 kg today");
    expect(lines("Elbow felt sore")).toBe("whole");
    // Reading the replies doesn't start an edit, and leaves the other notes as they were.
    expect(editField()).toBeNull();
    expect(lines("Feet tucked")).toBe("3");

    await toggleReplies("Elbow felt sore");
    await toggleReplies("Warm-up felt heavy");
    expect(host.textContent).not.toContain("Drop the weight 5 kg today");
    expect(lines("Elbow felt sore")).toBe("1");
    expect(lines("Warm-up felt heavy")).toBe("3");
  });

  it("opens the workout's notes under its tile and adds one there", async () => {
    vi.setSystemTime(new Date("2026-03-01T09:00:00.000Z"));
    const past = beginWorkout(store);
    const pastPlank = addExercise(store, past, EXERCISES.plank, 0);
    const pastSet = store.list("workout_set", { parentId: pastPlank })[0];
    if (!pastSet) throw Error("Missing set");
    logSet(store, pastSet.id, { durationSeconds: 60 });
    vi.setSystemTime(new Date("2026-03-01T10:00:00.000Z"));
    finishWorkout(store, past, {
      note: { text: "Slept badly", pinned: false },
      countForRoutine: false,
    });
    vi.setSystemTime(new Date("2026-03-02T09:00:00.000Z"));
    const workout = beginWorkout(store);
    addExercise(store, workout, EXERCISES.plank, 0);
    writeWorkoutNote(store, workout, null, { text: "Gym was busy", pinned: false });
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    const tile = () => host.querySelector('button[aria-label^="Workout notes, "]');
    expect(tile()?.getAttribute("aria-label")).toBe("Workout notes, 2");
    expect(tile()?.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector('input[aria-label="Workout note"]')).toBeNull();
    await press("Workout notes, 2");
    expect(pushRoute).not.toHaveBeenCalled();
    expect(tile()?.getAttribute("aria-expanded")).toBe("true");
    expect(labels(/badly|busy|Rack/)).toEqual(["Last time. Slept badly", "Gym was busy"]);

    vi.setSystemTime(new Date("2026-03-02T09:15:00.000Z"));
    await typeIn("Workout note", "Rack 3 was free");
    // A workout without a routine has nowhere for a pinned note to come back.
    expect(host.querySelector('[role="switch"][aria-label^="Pin to"]')).toBeNull();
    expect(host.textContent).toContain("Shows in your next workout");
    await press("Save workout note");
    expect(
      store
        .list("workout_note")
        .map((row) => row.content)
        .filter((note) => note?.workoutId === workout)
        .sort((a, b) => String(a?.createdAt).localeCompare(String(b?.createdAt))),
    ).toEqual([
      expect.objectContaining({ text: "Gym was busy" }),
      {
        workoutId: workout,
        pinned: false,
        text: "Rack 3 was free",
        createdAt: "2026-03-02T09:15:00.000Z",
        agent: null,
      },
    ]);
    await render();
    expect(tile()?.getAttribute("aria-label")).toBe("Workout notes, 3");
    expect(labels(/badly|busy|Rack/)).toEqual([
      "Last time. Slept badly",
      "Gym was busy",
      "Rack 3 was free",
    ]);
    await press("Workout notes, 3");
    expect(tile()?.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector('input[aria-label="Workout note"]')).toBeNull();
  });

  it("pins a workout note to the routine from the notes under the tile", async () => {
    const routine = createRoutine(
      store,
      "Strength",
      null,
      [{ id: "press", exercise: EXERCISES.bench, sets: [{ id: "a", values: { reps: "8" } }] }],
      readSettings(store),
    );
    const workout = beginWorkout(store, routine);
    await act(() => root.render(h(ActiveWorkoutScreen)));
    await press("Workout notes, 0");
    await typeIn("Workout note", "Bring chalk");
    expect(host.textContent).toContain("Shows in the next Strength");
    await press("Pin to Strength");
    expect(host.textContent).toContain("Shows in every Strength");
    await press("Save workout note");
    expect(store.list("workout_note").map((row) => row.content)).toEqual([
      {
        workoutId: workout,
        pinned: true,
        text: "Bring chalk",
        createdAt: "2026-03-02T09:00:00.000Z",
        agent: null,
      },
    ]);
  });

  it("writes the first reply to a note from its edit, and folds the empty thread when it ends", async () => {
    const { workout } = benchWithNotes();
    store.put("exercise_note", "coach-note", {
      exerciseId: EXERCISES.bench.id,
      workoutId: workout,
      pinned: false,
      text: "Drive through the heels",
      createdAt: "2026-03-02T09:06:00.000Z",
      agent: "Coach",
    });
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    const replyField = (to: string) =>
      host.querySelector<HTMLInputElement>(`input[aria-label="Reply to ${to}"]`);
    // A note without replies offers none until it is being edited.
    expect(labels(/^Reply to this note$/)).toEqual([]);
    expect(replyField("Drive through the heels")).toBeNull();
    await press("by Coach. Drive through the heels");
    expect(labels(/^Reply to this note$/)).toEqual(["Reply to this note"]);
    expect(replyField("Drive through the heels")).toBeNull();
    await press("Reply to this note");
    expect(labels(/^Reply to this note$/)).toEqual([]);
    expect(replyField("Drive through the heels")?.value).toBe("");
    expect(host.querySelector('[aria-label="Send reply"]')).toBeNull();

    vi.setSystemTime(new Date("2026-03-02T09:30:00.000Z"));
    await typeIn("Reply to Drive through the heels", " Will try ");
    await press("Send reply");
    expect(store.list("exercise_note_comment").map((row) => row.content)).toEqual([
      {
        noteId: "coach-note",
        text: "Will try",
        createdAt: "2026-03-02T09:30:00.000Z",
        agent: null,
      },
    ]);
    expect(replyField("Drive through the heels")?.value).toBe("");
    await render();
    expect(host.textContent).toContain("YOUMon, Mar 2");
    expect(labels(/heels|^Reply to this note$|repl/)).toEqual([
      "by Coach. Drive through the heels. 1 reply",
      "1 reply",
      "Delete your reply",
    ]);
    // With a reply, the thread stays open once the edit ends.
    await press("Done");
    expect(host.textContent).toContain("Will try");
    expect(repliesButton("1 reply")?.getAttribute("aria-expanded")).toBe("true");

    // Opened for a first reply that wasn't written, the empty thread folds with the edit.
    await press("Warm-up felt heavy");
    await press("Reply to this note");
    expect(replyField("Warm-up felt heavy")).not.toBeNull();
    await press("Done");
    expect(editField()).toBeNull();
    expect(replyField("Warm-up felt heavy")).toBeNull();
    expect(labels(/^Reply to this note$/)).toEqual([]);
    expect(store.list("exercise_note_comment")).toHaveLength(1);
  });

  it("keeps the dot on replies that were new for as long as their note is shown", async () => {
    const { lastTime } = benchWithNotes();
    store.put("exercise_note_comment", "read-reply", {
      noteId: lastTime,
      text: "Ice it tonight",
      createdAt: "2026-03-01T19:00:00.000Z",
      agent: "Coach",
    });
    store.put("exercise_note_comment", "new-reply", {
      noteId: lastTime,
      text: "Drop the weight 5 kg today",
      createdAt: "2026-03-01T20:00:00.000Z",
      agent: "Coach",
    });
    // The first reply was read on this device before the second came.
    writeDevicePreference(
      "seenNoteComments",
      JSON.stringify({ [lastTime]: "2026-03-01T19:00:00.000Z" }),
    );
    /** Each reply's text with whether a dot marks it new, from its byline. */
    const replies = () =>
      [...host.querySelectorAll("div")]
        .filter((el) => el.children.length === 0 && /^(COACH|YOU)$/.test(el.textContent ?? ""))
        .map((author) => ({
          text: author.parentElement?.nextElementSibling?.textContent,
          dot: isNewDot(author.previousElementSibling),
        }));
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    const records: MutationRecord[] = [];
    const changes = new MutationObserver((batch) => records.push(...batch));
    changes.observe(host, { childList: true, subtree: true });
    await render();
    // The replies button wore a dot named New until its replies came into view and were seen.
    const buttonDots = [...records, ...changes.takeRecords()]
      .filter((record) => record.target instanceof HTMLButtonElement)
      .flatMap((record) =>
        [...record.removedNodes]
          .filter((node) => isNewDot(node))
          .map(() => (record.target as Element).getAttribute("aria-label")),
      );
    changes.disconnect();
    expect(buttonDots).toEqual(["2 replies"]);
    // Seen as it came into view, so the line no longer calls it new, but its dot stays.
    expect(labels(/sore|repl/)).toEqual(["Last time. Elbow felt sore. 2 replies", "2 replies"]);
    expect(JSON.parse(String(readDevicePreference("seenNoteComments")))).toEqual({
      [lastTime]: "2026-03-01T20:00:00.000Z",
    });
    expect(replies()).toEqual([
      { text: "Ice it tonight", dot: false },
      { text: "Drop the weight 5 kg today", dot: true },
    ]);
    await render();
    expect(replies()).toEqual([
      { text: "Ice it tonight", dot: false },
      { text: "Drop the weight 5 kg today", dot: true },
    ]);
    // Folding and opening the replies keeps it too, while the note stays on screen.
    await press("2 replies");
    await press("2 replies");
    expect(replies()).toEqual([
      { text: "Ice it tonight", dot: false },
      { text: "Drop the weight 5 kg today", dot: true },
    ]);
    // Shown again later, it is no longer new.
    await act(() => root.render(null));
    await render();
    expect(replies()).toEqual([]);
    await press("2 replies");
    expect(replies()).toEqual([
      { text: "Ice it tonight", dot: false },
      { text: "Drop the weight 5 kg today", dot: false },
    ]);
  });

  it("edits, pins and answers a workout note under the tile, with no pin for a note from a workout without a routine", async () => {
    vi.setSystemTime(new Date("2026-03-01T09:00:00.000Z"));
    const past = beginWorkout(store);
    const pastPlank = addExercise(store, past, EXERCISES.plank, 0);
    const pastSet = store.list("workout_set", { parentId: pastPlank })[0];
    if (!pastSet) throw Error("Missing set");
    logSet(store, pastSet.id, { durationSeconds: 60 });
    vi.setSystemTime(new Date("2026-03-01T10:00:00.000Z"));
    finishWorkout(store, past, {
      note: { text: "Slept badly", pinned: false },
      countForRoutine: false,
    });
    vi.setSystemTime(new Date("2026-03-02T09:00:00.000Z"));
    const routine = createRoutine(
      store,
      "Strength",
      null,
      [{ id: "press", exercise: EXERCISES.bench, sets: [{ id: "a", values: { reps: "8" } }] }],
      readSettings(store),
    );
    const workout = beginWorkout(store, routine);
    writeWorkoutNote(store, workout, null, { text: "Gym was busy", pinned: false });
    const noteId = store.list("workout_note").find((row) => row.content?.workoutId === workout)?.id;
    if (!noteId) throw Error("Missing note");
    store.put("workout_note_comment", "coach-reply", {
      noteId,
      text: "Try the early slot",
      createdAt: "2026-03-02T09:01:00.000Z",
      agent: "Coach",
    });
    const workoutNote = (id: string) => store.get("workout_note", id)?.content;
    const render = () => act(() => root.render(h(ActiveWorkoutScreen)));
    await render();
    await press("Workout notes, 2, new reply");
    expect(labels(/badly|busy/)).toEqual(["Last time. Slept badly", "Gym was busy. 1 reply"]);
    // The agent's new reply shows under the note by itself.
    expect(host.textContent).toContain("Try the early slot");

    vi.setSystemTime(new Date("2026-03-02T09:10:00.000Z"));
    await typeIn("Reply to Gym was busy", " Will do ");
    await press("Send reply");
    expect(
      store
        .list("workout_note_comment")
        .map((row) => row.content)
        .sort((a, b) => String(a?.createdAt).localeCompare(String(b?.createdAt))),
    ).toEqual([
      expect.objectContaining({ text: "Try the early slot", agent: "Coach" }),
      { noteId, text: "Will do", createdAt: "2026-03-02T09:10:00.000Z", agent: null },
    ]);
    expect(addField("Reply to Gym was busy").value).toBe("");
    await render();
    expect(labels(/badly|busy/)).toEqual(["Last time. Slept badly", "Gym was busy. 2 replies"]);

    // A note from a workout without a routine has nowhere to be pinned.
    await press("Last time. Slept badly");
    expect(editField()?.value).toBe("Slept badly");
    expect(host.querySelector('[role="switch"]')).toBeNull();
    expect(host.textContent).toContain("Shows in your next workout");
    await press("Done");
    expect(editField()).toBeNull();

    await press("Gym was busy. 2 replies");
    const pin = () => host.querySelector('[role="switch"][aria-label="Pin to Strength"]');
    expect(pin()?.getAttribute("aria-checked")).toBe("false");
    await typeIn("Edit note", "Gym was quiet");
    await press("Done");
    expect(editField()).toBeNull();
    expect(workoutNote(noteId)).toEqual({
      workoutId: workout,
      pinned: false,
      text: "Gym was quiet",
      createdAt: "2026-03-02T09:00:00.000Z",
      agent: null,
    });
    await render();
    await press("Gym was quiet. 2 replies");
    await press("Pin to Strength");
    expect(workoutNote(noteId)).toMatchObject({ pinned: true, text: "Gym was quiet" });
    await render();
    expect(pin()?.getAttribute("aria-checked")).toBe("true");
    await press("Done");
    expect(labels(/badly|busy|quiet/)).toEqual([
      "Last time. Slept badly",
      "Pinned. Gym was quiet. 2 replies",
    ]);
    // The note from the earlier workout is left as it was.
    expect(
      store
        .list("workout_note")
        .map((row) => row.content)
        .filter((note) => note?.workoutId === past),
    ).toEqual([expect.objectContaining({ text: "Slept badly", pinned: false })]);
  });

  it.each([
    ["a routine workout counted for it", true, true],
    ["a routine workout not counted for it", true, false],
    ["a workout without a routine", false, true],
  ] as const)("offers to pin the Finish note only for %s", async (_, fromRoutine, counted) => {
    const routine = createRoutine(
      store,
      "Strength",
      null,
      [
        {
          id: "hold",
          exercise: EXERCISES.plank,
          sets: [{ id: "a", values: { duration: "0:30" } }],
        },
      ],
      readSettings(store),
    );
    const id = fromRoutine ? beginWorkout(store, routine) : beginWorkout(store);
    const entry = fromRoutine
      ? store.list("workout_exercise", { parentId: id })[0]?.id
      : addExercise(store, id, EXERCISES.plank, 0);
    const set = store.list("workout_set", { parentId: entry ?? "" })[0];
    if (!set) throw Error("Missing set");
    logSet(store, set.id, { durationSeconds: 30 });
    await act(() => root.render(h(FinishScreen)));
    if (!counted) await press("Count as Strength");
    await typeIn("Workout note", "New gloves helped");
    const pin = () => host.querySelector('[role="switch"][aria-label="Pin to Strength"]');
    if (fromRoutine && counted) {
      expect(host.textContent).toContain("Shows in the next Strength, then stays with this one.");
      await press("Pin to Strength");
      expect(pin()?.getAttribute("aria-checked")).toBe("true");
      expect(host.textContent).toContain("Shows in every Strength until you delete it.");
    } else {
      expect(pin()).toBeNull();
      expect(host.textContent).toContain("Shows in your next workout, then stays with this one.");
    }
    await press("Save workout");
    await act(feedback.release);
    expect(store.list("workout_note").map((row) => row.content)).toEqual([
      {
        workoutId: id,
        pinned: fromRoutine && counted,
        text: "New gloves helped",
        createdAt: expect.any(String),
        agent: null,
      },
    ]);
  });

  /** A finished workout with a note on its exercise and a field to write another. */
  function finishedBench() {
    const id = beginWorkout(store);
    const entry = addExercise(store, id, EXERCISES.bench, 0);
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set) throw Error("Missing set");
    logSet(store, set.id, { weightKg: 60, reps: 8 });
    const noteId = addExerciseNote(store, {
      exerciseId: EXERCISES.bench.id,
      workoutId: id,
      text: "Felt quick",
      pinned: true,
    });
    finishWorkout(store, id, { countForRoutine: false });
    return { id, noteId };
  }

  it.each([
    ["a past workout", WorkoutDetailScreen],
    ["an exercise's page", ExerciseScreen],
  ])("saves notes typed on %s when it goes away with its fields focused", async (_, Screen) => {
    const { id, noteId } = finishedBench();
    detailId = Screen === ExerciseScreen ? EXERCISES.bench.id : id;
    const show = () => act(() => root.render(h("div", null, h(Screen), h(KeptNotes))));
    const leave = () => act(() => root.render(h("div", null, null, h(KeptNotes))));
    await show();
    await press("Pinned. Felt quick");
    await typeIn("Edit note", "Felt slow");
    await typeIn("Note for Bench Press", "Seat on 4");
    await leave();
    const texts = () => store.list("exercise_note").map((row) => row.content?.text);
    expect(texts().sort()).toEqual(["Felt slow", "Seat on 4"]);
    expect(host.textContent).not.toContain("not saved");

    // Changed elsewhere meanwhile: the other version stays, and the typed text is shown.
    await show();
    await press("Pinned. Felt slow");
    await typeIn("Edit note", "Felt fine");
    changeNote(noteId, { text: "Felt heavy" });
    await leave();
    expect(texts().sort()).toEqual(["Felt heavy", "Seat on 4"]);
    expect(host.textContent).toContain("Note not saved · Bench Press");
    expect(host.textContent).toContain("Felt fine");
    // Seen, it waits under its note, where only Done puts it in place of the other version.
    await press("OK");
    expect(host.textContent).toBe("");
    await show();
    expect(host.textContent).toContain(UNSAVED);
    await press("Pinned. Felt heavy");
    expect(editField()?.value).toBe("Felt fine");
    expect(host.textContent).toContain(REPLACE_OR_KEEP);
    await press("Done");
    expect(texts().sort()).toEqual(["Felt fine", "Seat on 4"]);
  });

  it("writes nothing to a past workout deleted with a note half typed", async () => {
    const { id } = finishedBench();
    detailId = id;
    await act(() => root.render(h("div", null, h(WorkoutDetailScreen), h(KeptNotes))));
    await typeIn("Workout note", "Slept badly");
    await typeIn("Note for Bench Press", "Seat on 4");
    backRoute.mockImplementation(() => root.render(h("div", null, null, h(KeptNotes))));
    await press("Workout options");
    await press("Delete workout");
    await confirmAction("Delete workout");
    expect(store.get("workout", id)?.deleted ?? true).toBe(true);
    expect(store.list("workout_note")).toEqual([]);
    expect(store.list("exercise_note").map((row) => row.content?.text)).toEqual(["Felt quick"]);
    expect(host.textContent).toBe("");
  });

  it("keeps the summary's note while logging more, and saves it once with the workout", async () => {
    const { workout } = benchWithNotes();
    const set = store
      .list("workout_set")
      .find((row) => row.content?.completedAt === null || !row.content?.completedAt);
    if (!set) throw Error("Missing set");
    logSet(store, set.id, { weightKg: 60, reps: 8 });
    await act(() => root.render(h(FinishScreen)));
    await typeIn("Workout note", "Good one");
    await act(() => root.render(h(ActiveWorkoutScreen)));
    expect(store.list("workout_note")).toEqual([]);
    await act(() => root.render(h(FinishScreen)));
    expect(addField("Workout note").value).toBe("Good one");
    await press("Save workout");
    await act(feedback.release);
    await act(() => root.render(null));
    expect(store.list("workout_note").map((row) => row.content)).toEqual([
      expect.objectContaining({ workoutId: workout, text: "Good one" }),
    ]);
  });

  it("lists an exercise's pinned notes on its screen and pins every note added there", async () => {
    const workout = beginWorkout(store);
    addExercise(store, workout, EXERCISES.bench, 0);
    addExerciseNote(store, {
      exerciseId: EXERCISES.bench.id,
      workoutId: workout,
      text: "Felt quick today",
      pinned: false,
    });
    addExerciseNote(store, {
      exerciseId: EXERCISES.bench.id,
      workoutId: null,
      text: "Keep the elbows tucked",
      pinned: true,
    });
    addExerciseNote(store, {
      exerciseId: EXERCISES.squat.id,
      workoutId: null,
      text: "Wide stance",
      pinned: true,
    });
    detailId = EXERCISES.bench.id;
    const render = () => act(() => root.render(h(ExerciseScreen)));
    await render();
    expect(host.textContent).toContain("Pinned notes");
    expect(labels(/quick|elbows|stance|Seat/)).toEqual(["Pinned. Keep the elbows tucked"]);
    expect(host.textContent).not.toContain("Felt quick today");
    const field = host.querySelector<HTMLInputElement>('input[aria-label="Note for Bench Press"]');
    expect(field?.placeholder).toBe("Add a pinned note");
    vi.setSystemTime(new Date("2026-03-02T11:00:00.000Z"));
    await typeIn("Note for Bench Press", "Seat on 4");
    // Every note here is pinned, so there is no switch for it.
    expect(host.querySelector('[role="switch"][aria-label="Pin to Bench Press"]')).toBeNull();
    expect(host.textContent).toContain("Shows on every Bench Press");
    await press("Save note for bench press");
    expect(
      store
        .list("exercise_note")
        .map((row) => row.content)
        .filter((note) => note?.text === "Seat on 4"),
    ).toEqual([
      {
        exerciseId: EXERCISES.bench.id,
        workoutId: null,
        pinned: true,
        text: "Seat on 4",
        createdAt: "2026-03-02T11:00:00.000Z",
        agent: null,
      },
    ]);
    await render();
    expect(labels(/quick|elbows|stance|Seat/)).toEqual([
      "Pinned. Keep the elbows tucked",
      "Pinned. Seat on 4",
    ]);
  });
});

describe("editing a custom exercise from its page", () => {
  const nameField = () => host.querySelector<HTMLInputElement>('input[aria-label="Exercise name"]');
  async function rename(text: string) {
    const input = nameField();
    if (!input) throw Error("Missing name field");
    await act(() => {
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  const editSheet = () => host.querySelector('[role="dialog"][aria-label="Edit exercise"]');

  it("shows no Edit pill or Custom tag for a built-in exercise", async () => {
    detailId = EXERCISES.bench.id;
    await act(() => root.render(h(ExerciseScreen)));
    expect(host.textContent).toContain("Bench Press");
    expect(host.querySelector('button[aria-label^="Edit "]')).toBeNull();
    expect(host.textContent).not.toContain("Custom");
  });

  it("counts only what saving would change as unsaved: not spaces around the name or muscle order", async () => {
    const exercise = createCustomExercise(store, {
      name: "Cable row",
      type: "weight_reps",
      equipment: "cable",
      primaryMuscle: "upper_back",
      secondaryMuscles: ["biceps", "lats"],
      usesBodyweight: false,
    });
    detailId = exercise.id;
    await act(() => root.render(h(ExerciseScreen)));
    await press("Edit Cable row");
    const archiveButton = () =>
      Array.from(editSheet()?.querySelectorAll("button") ?? []).find(
        (el) => el.textContent === "Archive exercise",
      );
    await rename("Cable row  ");
    await press("Biceps");
    await press("Biceps");
    expect(archiveButton()?.disabled).toBe(false);
    await press("Lats");
    expect(archiveButton()?.disabled).toBe(true);
  });

  it("edits a logged custom exercise in a sheet, with its type fixed, then archives and unarchives it", async () => {
    const exercise = createCustomExercise(store, {
      name: "Latzug eng",
      type: "weight_reps",
      equipment: "cable",
      primaryMuscle: "lats",
      secondaryMuscles: ["biceps"],
      usesBodyweight: false,
    });
    const workout = beginWorkout(store);
    const entry = addExercise(store, workout, exercise, 0);
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set) throw Error("Missing set");
    logSet(store, set.id, { weightKg: 60, reps: 10 });
    finishWorkout(store, workout, { countForRoutine: false });
    detailId = exercise.id;
    await act(() => root.render(h(ExerciseScreen)));
    expect(host.textContent).toContain("Latzug eng");
    expect(host.textContent).toContain("Custom");
    expect(host.textContent).toContain("Cable · Lats, Biceps");
    await press("Edit Latzug eng");
    expect(editSheet()).not.toBeNull();
    expect(nameField()?.value).toBe("Latzug eng");
    // The type shows as it is, with nothing to open: the contract fixes it once created.
    expect(editSheet()?.textContent).toContain("Fixed after creation");
    expect(editSheet()?.textContent).toContain("Weight and reps");
    expect(host.querySelector('button[aria-label^="Exercise type"]')).toBeNull();
    const saved = () => store.get("custom_exercise", exercise.id)?.content;
    const before = saved();
    // A blank or too long name is refused, saying why, and nothing is written.
    const nameMessage = `Enter an exercise name between 1 and ${LIMITS.titleLength} characters.`;
    for (const refused of ["   ", "x".repeat(LIMITS.titleLength + 1)]) {
      await rename(refused);
      await press("Save");
      expect(editSheet()?.textContent).toContain(nameMessage);
      expect(saved()).toEqual(before);
    }
    const archiveButton = () =>
      Array.from(editSheet()?.querySelectorAll("button") ?? []).find(
        (el) => el.textContent === "Archive exercise",
      );
    // Archiving would drop unsaved changes, so it waits for them to be saved or undone.
    expect(archiveButton()?.disabled).toBe(true);
    await rename("Latzug eng");
    expect(archiveButton()?.disabled).toBe(false);
    await rename("Close-grip pulldown");
    expect(archiveButton()?.disabled).toBe(true);
    // Biceps comes chosen from the saved exercise; Upper back is added to it.
    await press("Upper back");
    await press("Save");
    expect(editSheet()).toBeNull();
    expect(saved()).toEqual({
      name: "Close-grip pulldown",
      type: "weight_reps",
      equipment: "cable",
      primaryMuscle: "lats",
      secondaryMuscles: ["biceps", "upper_back"],
      usesBodyweight: false,
      archived: false,
    });
    expect(host.textContent).toContain("Close-grip pulldown");
    expect(host.textContent).not.toContain("Latzug eng");
    // The workout keeps the name it was logged under.
    expect(readWorkoutTree(store, workout)?.entries[0]?.entry.content.exerciseName).toBe(
      "Latzug eng",
    );

    await press("Edit Close-grip pulldown");
    await press("Archive exercise");
    expect(saved()?.archived).toBe(false);
    await confirmAction("Archive exercise");
    expect(saved()?.archived).toBe(true);
    expect(editSheet()).toBeNull();
    expect(host.textContent).toContain("Archived");
    expect(pickerLibrary(store).some((item) => item.id === exercise.id)).toBe(false);
    // Its sessions still show.
    expect(host.textContent).toContain("Sessions · 1");
    await press("Edit Close-grip pulldown");
    expect(host.textContent).not.toContain("Archive exercise");
    await press("Unarchive exercise");
    expect(saved()?.archived).toBe(false);
    expect(host.textContent).not.toContain("Archived");
    expect(pickerLibrary(store).some((item) => item.id === exercise.id)).toBe(true);
  });
});

it("marks the records a past workout set and opens its sets per muscle", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const session = (day: number, sets: { weightKg: number; reps: number }[]) => {
    vi.setSystemTime(new Date(`2026-03-0${day}T09:00:00.000Z`));
    const id = beginWorkout(store);
    const bench = addExercise(store, id, EXERCISES.bench, 0);
    sets.forEach((values, i) => {
      const set =
        i === 0 ? store.list("workout_set", { parentId: bench })[0]?.id : addSet(store, bench);
      if (!set) throw Error("Missing workout set");
      logSet(store, set, values);
    });
    const pushdown = addExercise(store, id, EXERCISES.pushdown, 0);
    const set = store.list("workout_set", { parentId: pushdown })[0];
    if (!set) throw Error("Missing workout set");
    logSet(store, set.id, { weightKg: 20, reps: 12 });
    vi.setSystemTime(new Date(`2026-03-0${day}T10:00:00.000Z`));
    finishWorkout(store, id, { countForRoutine: false });
    return id;
  };
  session(2, [{ weightKg: 40, reps: 8 }]);
  // Heavier than before on the second set, but no more reps than last time.
  const better = session(3, [
    { weightKg: 40, reps: 8 },
    { weightKg: 50, reps: 5 },
  ]);
  const lighter = session(4, [{ weightKg: 30, reps: 8 }]);

  detailId = better;
  await act(() => root.render(h(WorkoutDetailScreen)));
  const labels = () =>
    [...host.querySelectorAll("[aria-label]")].map((node) => node.getAttribute("aria-label"));
  expect(labels()).toContain("Heaviest weight record, 50 kg, was 40 kg");
  expect(labels()).toContain("Best estimated 1RM record, 58.3 kg, was 50.7 kg");
  expect(labels().some((label) => label?.startsWith("Most reps"))).toBe(false);
  // Only the set that reached them is marked, and the pushdown, unchanged, has no record.
  expect(labels().filter((label) => label?.endsWith(": personal record"))).toEqual([
    "Set 2: personal record",
  ]);
  const pushdownCard = [...host.querySelectorAll("[data-destination]")].find(
    (link) => link.textContent === "Triceps PushdownTrend ›",
  )?.parentElement;
  expect(pushdownCard?.querySelector('[aria-label*="record"]')).toBeNull();

  // The muscle strip opens into every muscle with its sets and where they came from.
  const strip = host.querySelector<HTMLButtonElement>('button[aria-label^="Muscles worked:"]');
  expect(strip?.getAttribute("aria-expanded")).toBe("false");
  expect(labels()).not.toContain("Triceps, 2 sets, from Bench Press 1 set, Triceps Pushdown 1 set");
  await act(() => strip?.click());
  expect(strip?.getAttribute("aria-expanded")).toBe("true");
  expect(labels()).toContain("Chest, 2 sets, from Bench Press 2 sets");
  expect(labels()).toContain("Triceps, 2 sets, from Bench Press 1 set, Triceps Pushdown 1 set");
  expect(labels()).toContain("Shoulders, 1 set, from Bench Press 1 set");
  expect(host.textContent).toContain("0.5 to the ones it also works");
  await act(() => strip?.click());
  expect(labels()).not.toContain("Chest, 2 sets, from Bench Press 2 sets");

  // A session that beat nothing shows no records.
  detailId = lighter;
  await act(() => root.render(h(WorkoutDetailScreen)));
  expect(labels().some((label) => label?.includes("record"))).toBe(false);
});

it("lists records an exercise reached for the first time after earlier sessions without them", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const session = (day: number, values: { weightKg: number; reps: number }) => {
    vi.setSystemTime(new Date(`2026-03-0${day}T09:00:00.000Z`));
    const id = beginWorkout(store);
    const bench = addExercise(store, id, EXERCISES.bench, 0);
    const set = store.list("workout_set", { parentId: bench })[0];
    if (!set) throw Error("Missing workout set");
    logSet(store, set.id, values);
    vi.setSystemTime(new Date(`2026-03-0${day}T10:00:00.000Z`));
    finishWorkout(store, id, { countForRoutine: false });
    return id;
  };
  // An empty bar first: no weight, so nothing to beat when weight comes in.
  const empty = session(2, { weightKg: 0, reps: 10 });
  detailId = session(3, { weightKg: 40, reps: 5 });
  await act(() => root.render(h(WorkoutDetailScreen)));
  const labels = () =>
    [...host.querySelectorAll("[aria-label]")].map((node) => node.getAttribute("aria-label"));
  expect(host.textContent).not.toContain("First time logged");
  expect(labels()).toContain("Heaviest weight record, 40 kg, first time");
  expect(labels()).toContain("Set 1: personal record");

  // The real first session still sums up its firsts.
  detailId = empty;
  await act(() => root.render(h(WorkoutDetailScreen)));
  expect(host.textContent).toContain("First time logged");
  expect(labels().some((label) => label?.startsWith("Heaviest weight"))).toBe(false);
});

it("shows a superset as one card on a completed workout, with its rounds and rest once", async () => {
  const exercises = [
    ["Press", 4, 60],
    ["Row", 4, 90],
    ["Curl", null, 30],
  ] as const;
  const plan = exercises.map(([name, supersetId, restSeconds], i) => ({
    id: `entry-${i}`,
    exerciseId: EXERCISES.bench.id,
    exerciseName: name,
    exerciseType: "weight_reps",
    supersetId,
    restSeconds,
    useRepRange: false,
    sets: [0, 1].map((n) => ({
      id: `target-${i}-${n}`,
      type: "normal",
      weightKg: 30,
      reps: 6,
      durationSeconds: null,
      distanceMeters: null,
      count: null,
      rpe: null,
      repRangeMin: null,
      repRangeMax: null,
    })),
  }));
  store.put("routine", "joined", { title: "Joined", folderId: null, position: 0, exercises: plan });
  detailId = beginWorkout(store, "joined");
  for (const entry of store.list("workout_exercise", { parentId: detailId }))
    for (const set of store.list("workout_set", { parentId: entry.id }))
      logSet(store, set.id, { weightKg: 30, reps: 6 });
  finishWorkout(store, detailId, { title: "Joined", countForRoutine: false });
  await act(() => root.render(h(WorkoutDetailScreen)));

  // One header for the pair: its rounds and the rest after each, the last member's.
  const header = host.querySelector('[aria-label="Superset 1, 2 rounds, rest 1:30: Press, Row"]');
  expect(header?.textContent).toBe("Superset · 2 roundsrest 1:30");
  // Each member lettered under it, without a tag of its own; the exercise on its own unchanged.
  const links = Array.from(host.querySelectorAll('[aria-label$="trend and history"]'));
  expect(links.map((link) => link.getAttribute("aria-label"))).toEqual([
    "Press, A in Superset 1, trend and history",
    "Row, B in Superset 1, trend and history",
    "Curl, trend and history",
  ]);
  expect(links.map((link) => link.textContent)).toEqual([
    "APressTrend ›",
    "BRowTrend ›",
    "CurlTrend ›",
  ]);
  expect(host.textContent).not.toContain("Superset 1");
});
