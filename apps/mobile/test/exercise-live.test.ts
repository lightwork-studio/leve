import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import { act, createElement, type ReactNode } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ExerciseScreen from "../app/exercise/[id].tsx";
import { EXERCISES } from "../src/data/exercises.ts";
import { applyAppChange } from "../src/data/read.ts";
import {
  addExercise,
  addSet,
  beginWorkout,
  finishWorkout,
  logSet,
} from "../src/data/workout-actions.ts";
import { LineChart } from "../src/ui/line-chart.tsx";
import { workoutInputs } from "../src/ui/use-workout-inputs.ts";

// The exercise page while a workout is in progress. Expected values are worked out by hand:
// estimated 1RM = weight × (1 + reps / 30).

const router = vi.hoisted(() => ({ push: vi.fn(), back: vi.fn(), canGoBack: vi.fn() }));
let params: { id: string; activeEntryId?: string };
let store: DeviceStore;
let version = 0;
let historyVersion = 0;
const NOW = new Date(2026, 11, 22, 18, 30);

vi.mock("expo-router", () => ({
  Link: "Link",
  router,
  useLocalSearchParams: () => params,
  useNavigation: () => ({ isFocused: () => true, addListener: () => () => {} }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  useColorScheme: () => "dark",
  FlatList: ({ ListHeaderComponent }: { ListHeaderComponent: ReactNode }) =>
    createElement("List", null, ListHeaderComponent),
  View: "View",
  Text: "Text",
  ScrollView: "Scroll",
  StyleSheet: {
    create: (s: object) => s,
    flatten: (s: object[]) => Object.assign({}, ...s.filter(Boolean)),
  },
}));
vi.mock("../src/data/app-data.tsx", () => ({
  useAppData: () => ({ store, version, historyVersion }),
}));
vi.mock("../src/ui/back-link.tsx", () => ({ BackLink: "Back" }));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/chart-controls.tsx", () => ({ Segmented: "Segmented" }));
vi.mock("../src/ui/count-up.tsx", () => ({ useRolling: (value: number) => value }));
vi.mock("../src/ui/custom-exercise-editor.tsx", () => ({ CustomExerciseEditor: "Editor" }));
vi.mock("../src/ui/exercise-card-notes.tsx", () => ({ ExerciseCardNotes: "Notes" }));
vi.mock("../src/ui/keyboard-room.tsx", () => ({ KeyboardRoom: "Room" }));
vi.mock("../src/ui/muscle-map.tsx", () => ({ ExerciseMuscles: "Muscles" }));
vi.mock("../src/ui/icons.tsx", () => ({ ChevronIcon: "Chevron" }));
vi.mock("../src/ui/line-chart.tsx", () => ({ LineChart: "LineChart" }));
vi.mock("../src/ui/use-now.ts", () => ({ useToday: () => NOW.getTime() }));

let screen: ReactTestRenderer | undefined;
const change = <T>(write: (s: DeviceStore) => T, scope?: "active-workout") => {
  const done = applyAppChange(store, write, scope);
  version++;
  historyVersion = done.historyVersion;
  return done.result;
};
/** Adds bench press with one set per pair of weight and reps; null leaves the set open. */
function bench(workout: string, sets: ([number, number] | null)[]) {
  const entry = change((db) => addExercise(db, workout, EXERCISES.bench, 0));
  for (let i = 1; i < sets.length; i++) change((db) => addSet(db, entry));
  const ids = store
    .list("workout_set", { parentId: entry })
    .sort((a, b) => Number(a.content?.position) - Number(b.content?.position))
    .map((set) => set.id);
  for (const [i, values] of sets.entries()) if (values) log(ids[i] as string, ...values);
  return { entry, ids };
}
const log = (id: string, weightKg: number, reps: number) =>
  change((db) => logSet(db, id, { weightKg, reps }), "active-workout");
const type = (workout: string, id: string, weight: string, reps: string) =>
  workoutInputs(store).update(workout, (inputs) => ({
    ...inputs,
    drafts: { ...inputs.drafts, [id]: { weight, reps } },
  }));
function trained(day: Date, sets: [number, number][]) {
  vi.setSystemTime(day);
  const workout = change((db) => beginWorkout(db));
  bench(workout, sets);
  change((db) => finishWorkout(db, workout, { title: "Push day", countForRoutine: false }));
}
async function show() {
  await act(() => {
    if (screen) screen.update(createElement(ExerciseScreen));
    else screen = create(createElement(ExerciseScreen));
  });
  if (!screen) throw Error("Missing screen");
  const { root } = screen;
  const flat = (node: unknown): string =>
    Array.isArray(node)
      ? node.map(flat).join("")
      : typeof node === "string"
        ? node
        : node && typeof node === "object" && "children" in node
          ? flat((node as { children: unknown }).children)
          : "";
  const chart = root.findByType(LineChart).props;
  return {
    root,
    text: flat(screen.toJSON()),
    chart,
    values: chart.points.map((p: { value: number }) => Number(p.value.toFixed(2))),
  };
}
const pick = async (name: string) => {
  const pill = screen?.root
    .findAllByProps({ accessibilityRole: "radio" })
    .find((node) => node.findAllByType("Text" as never).some((t) => t.props.children === name));
  await act(() => pill?.props.onPress());
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"] });
  for (const mock of Object.values(router)) mock.mockReset();
  store = await openDeviceStore({
    engine: createSqlJsEngine(await initSqlJs()),
    path: "/exercise-live.db",
    appVersion: "test",
  });
  params = { id: EXERCISES.bench.id };
  // 1RM 120, then 110: the record is the earlier one.
  trained(new Date(2026, 11, 5, 18), [
    [90, 10],
    [90, 8],
  ]);
  trained(new Date(2026, 11, 16, 18), [
    [100, 3],
    [90, 6],
  ]);
  vi.setSystemTime(NOW);
});
afterEach(async () => {
  await act(() => screen?.unmount());
  screen = undefined;
  store.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("runs the chart on to the workout in progress as typed, and marks it earned once logged", async () => {
  const workout = change((db) => beginWorkout(db));
  const { entry, ids } = bench(workout, [null, null]);
  params.activeEntryId = entry;
  // 100 × (1 + 8/30) = 126.67 beats 120. The second set keeps last time's 90 × 6.
  type(workout, ids[0] as string, "100", "8");
  let page = await show();
  expect(page.values).toEqual([120, 110, 126.67]);
  expect(page.chart.selected).toBe(2);
  expect(page.chart.live).toEqual({ index: 2, label: "Today", earned: false, record: true });
  expect(page.text).toContain("Today · as entered");
  expect(page.text).toContain("▲ 16.7 kg vs");
  expect(page.text).toContain("would be a record");
  expect(page.chart.accessibilityLabel).toContain("2 days trained");
  expect(page.chart.accessibilityLabel).toContain(
    "Today, as entered: 126.7 kg, would be a record.",
  );

  // Picking an earlier day still reads that day.
  await act(() => page.chart.onSelect(0));
  page = await show();
  expect(page.chart.selected).toBe(0);
  expect(page.text).not.toContain("as entered");
  await act(() => page.chart.onSelect(2));

  log(ids[0] as string, 100, 8);
  page = await show();
  expect(page.values).toEqual([120, 110, 126.67]);
  expect(page.chart.live).toMatchObject({ earned: true, record: true });
  expect(page.text).toContain("Today · logged");
  expect(page.text).not.toContain("would be");
});

it("counts the sets still open in a total, which is earned only with the last of them", async () => {
  const workout = change((db) => beginWorkout(db));
  const { ids } = bench(workout, [[100, 5], null]);
  type(workout, ids[1] as string, "90", "6");
  await show();
  await pick("Session volume");
  let page = await show();
  // 90×10 + 90×8 = 1620; 100×3 + 90×6 = 840; today 100×5 + 90×6 = 1040, not the 500 logged.
  expect(page.values).toEqual([1620, 840, 1040]);
  expect(page.chart.live).toMatchObject({ earned: false, record: false });
  expect(page.text).toContain("1 of 2 sets logged");
  log(ids[1] as string, 90, 6);
  page = await show();
  expect(page.values).toEqual([1620, 840, 1040]);
  expect(page.chart.live).toMatchObject({ earned: true });
});

it("shows last time's values for sets nothing was typed for, and leaves out what Log would refuse", async () => {
  const workout = change((db) => beginWorkout(db));
  const { ids } = bench(workout, [null, null]);
  let page = await show();
  expect(page.values).toEqual([120, 110, 110]);
  expect(page.text).toContain("Same as");
  expect(page.chart.live).toMatchObject({ earned: false, record: false });
  // Unreadable reps can't be logged, so only the second set (90 × 6 = 108) counts.
  type(workout, ids[0] as string, "200", "x");
  page = await show();
  expect(page.values).toEqual([120, 110, 108]);
});

it("puts today in the tile of each record it beats, open until logged, leading to the workout", async () => {
  const workout = change((db) => beginWorkout(db));
  const { entry, ids } = bench(workout, [null]);
  params.activeEntryId = entry;
  // Heaviest stays a tie at 100; the 1RM (126.67) beats 120, and 8 reps don't beat 10.
  type(workout, ids[0] as string, "100", "8");
  let page = await show();
  const tiles = () =>
    page.root
      .findAllByProps({ accessibilityHint: "Goes to the workout in progress" })
      .map((node) => node.props.accessibilityLabel);
  expect(tiles()).toEqual([
    "Best estimated 1RM, 126.7 kg, Today, as entered, not logged yet, was 120 kg",
  ]);
  expect(page.text).toContain("Today · was 120");
  const tile = () =>
    page.root.findByProps({ accessibilityHint: "Goes to the workout in progress" });
  router.canGoBack.mockReturnValue(true);
  tile().props.onPress();
  expect(router.back).toHaveBeenCalledOnce();
  expect(router.push).not.toHaveBeenCalled();

  log(ids[0] as string, 100, 8);
  page = await show();
  expect(tiles()).toEqual(["Best estimated 1RM, 126.7 kg, Today, logged, was 120 kg"]);

  // Opened from elsewhere in the app, the screen before isn't the workout.
  delete params.activeEntryId;
  page = await show();
  tile().props.onPress();
  expect(router.back).toHaveBeenCalledOnce();
  expect(router.push).toHaveBeenCalledWith("/workout/active");
});

it("shows only finished sessions when the workout in progress doesn't have the exercise", async () => {
  const workout = change((db) => beginWorkout(db));
  change((db) => addExercise(db, workout, EXERCISES.pushdown, 0));
  const page = await show();
  expect(page.values).toEqual([120, 110]);
  expect(page.chart.live).toBeNull();
  expect(page.text).not.toContain("Today");
});
