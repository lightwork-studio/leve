/// <reference lib="dom" />
// The live table heads a weight column like History does: assistance takes −, added load +.
import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import { act, createElement } from "react";
import { Text } from "react-native";
import { create, type ReactTestRenderer } from "react-test-renderer";
import initSqlJs from "sql.js";
import { expect, it, vi } from "vitest";
import ActiveWorkoutScreen from "../app/workout/active.tsx";
import { liveData, liveWorkoutRecords, progressData, readSettings } from "../src/data/read.ts";
import { saveSettings } from "../src/data/settings-actions.ts";
import { addExercise, addSet, beginWorkout } from "../src/data/workout-actions.ts";
import type { WorkoutTree } from "../src/model/past-workouts.ts";

// Drive the screen's controls and SQLite writes. Native views and animations are inert in Node.
vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  View: "View",
  Text: "Text",
  TextInput: "Input",
  ScrollView: "Scroll",
  Pressable: "Press",
  Modal: "Modal",
  Platform: { OS: "ios" },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  Keyboard: { dismiss: () => {} },
  PanResponder: { create: () => ({ panHandlers: {} }) },
  StyleSheet: { create: (s: object) => s, absoluteFill: {} },
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Path: "Path", Line: "Line" }));
vi.mock("react-native-reanimated", () => ({
  default: { View: "View" },
  useSharedValue: (value: number) => ({ value }),
  useAnimatedStyle: () => ({}),
  useReducedMotion: () => true,
  withTiming: (n: number) => n,
  withSpring: (n: number) => n,
  Easing: { linear: (n: number) => n },
  ReduceMotion: { Never: "never" },
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("expo-video", () => ({}));
vi.mock("expo-router", () => ({
  useIsFocused: () => true,
  router: {},
  useNavigation: () => ({ addListener: () => () => {} }),
}));
vi.mock("../src/ui/enter.tsx", () => ({
  Enter: "View",
  StillOnOpen: "View",
  useExit: () => undefined,
  useArrivedLater: () => false,
}));
vi.mock("../src/ui/motion.ts", () => ({ layout: {}, sinkOut: {}, spring: {}, easeOut: {} }));
vi.mock("../src/ui/haptics.ts", () => ({
  haptic: { tap: () => {}, warning: () => {}, select: () => {}, success: () => {} },
}));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/icons.tsx", () => ({
  CheckIcon: "Icon",
  ChevronIcon: "Icon",
  MoreIcon: "Icon",
  PlusIcon: "Icon",
  DeleteIcon: "Icon",
  EditIcon: "Icon",
  ForwardIcon: "Icon",
  MinusIcon: "Icon",
  TimerIcon: "Icon",
  NoteIcon: "Icon",
}));
vi.mock("../src/ui/progress.tsx", () => ({ Fill: "Fill" }));
vi.mock("../src/ui/navigation.ts", () => ({ goHome: () => {} }));
vi.mock("../src/ui/exercise-picker.tsx", () => ({ ExercisePicker: "Picker" }));
vi.mock("../src/ui/use-settled.ts", () => ({ useSettled: () => true }));
vi.mock("../src/ui/use-ticker.ts", () => ({ useTicker: () => 0, clock: () => "0:00" }));
vi.mock("../src/ui/count-up.tsx", () => ({ useRolling: (n: number) => n }));
vi.mock("../src/data/rest-timer.ts", () => ({
  useRest: () => null,
  restTimer: { start: () => {} },
}));

let store: DeviceStore;
vi.mock("../src/data/queries.ts", () => ({
  useLive: () => liveData(store),
  // Records judged as the app does, against the finished workouts in the store.
  useLiveRecords: (tree: WorkoutTree | undefined) =>
    tree ? liveWorkoutRecords(store, progressData(store), tree) : null,
  usePastWorkouts: () => [],
  useSettings: () => readSettings(store),
}));
vi.mock("../src/data/app-data.tsx", () => ({
  useAppData: () => ({ store, change: (write: (store: DeviceStore) => void) => write(store) }),
}));

it("signs the weight heading for assisted and weighted bodyweight exercises", {
  timeout: 60000,
}, async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  store = await openDeviceStore({
    engine: createSqlJsEngine(await initSqlJs()),
    path: "/weight-heading.db",
    appVersion: "test",
  });
  let screen: ReactTestRenderer | undefined;
  try {
    const workout = beginWorkout(store);
    const exercises: Parameters<typeof addExercise>[2][] = [
      { id: "assisted-pull-up", name: "Assisted Pull-Up", type: "assisted_bodyweight" },
      { id: "weighted-chin-up", name: "Weighted Chin-Up", type: "weighted_bodyweight" },
      { id: "bench", name: "Bench Press", type: "weight_reps" },
    ];
    for (const [index, exercise] of exercises.entries())
      addSet(store, addExercise(store, workout, exercise, index));
    await act(() => {
      screen = create(createElement(ActiveWorkoutScreen));
    });
    if (!screen) throw new Error("Workout did not open");
    const headings = () =>
      (screen as ReactTestRenderer).root
        .findAllByType(Text)
        .map((node) => node.props.children)
        .filter((child): child is string => typeof child === "string")
        .filter((text) => /^[−+]?(KG|LBS)$/.test(text));
    expect(headings()).toEqual(["−KG", "+KG", "KG"]);
    saveSettings(store, { weightUnit: "lbs" });
    await act(() => screen?.update(createElement(ActiveWorkoutScreen)));
    expect(headings()).toEqual(["−LBS", "+LBS", "LBS"]);
  } finally {
    await act(() => screen?.unmount());
    store.close();
    vi.unstubAllGlobals();
  }
});
