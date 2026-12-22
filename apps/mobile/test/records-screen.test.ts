import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import { act, createElement, type ReactNode } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import initSqlJs from "sql.js";
import { afterEach, expect, it, vi } from "vitest";
import RecordsScreen from "../app/records.tsx";
import { EXERCISES } from "../src/data/exercises.ts";
import { progressData } from "../src/data/read.ts";
import { addExercise, beginWorkout, finishWorkout, logSet } from "../src/data/workout-actions.ts";

vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  FlatList: ({
    data,
    renderItem,
    keyExtractor,
    ListHeaderComponent,
    ListEmptyComponent,
  }: {
    data: unknown[];
    renderItem: (args: { item: unknown; index: number }) => ReactNode;
    keyExtractor: (item: unknown) => string;
    ListHeaderComponent: ReactNode;
    ListEmptyComponent: ReactNode;
  }) =>
    createElement(
      "List",
      null,
      ListHeaderComponent,
      data.length
        ? data.map((item, index) =>
            createElement("Row", { key: keyExtractor(item) }, renderItem({ item, index })),
          )
        : ListEmptyComponent,
    ),
  View: "View",
  Text: "Text",
  StyleSheet: {
    create: (s: object) => s,
    flatten: (s: object[]) => Object.assign({}, ...s.filter(Boolean)),
  },
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
const params = vi.hoisted(() => ({}) as { week?: string; weeks?: string });
vi.mock("expo-router", () => ({ Link: "Link", useLocalSearchParams: () => params }));
vi.mock("../src/ui/back-link.tsx", () => ({ BackLink: "Back" }));
vi.mock("../src/ui/screen.tsx", () => ({ TabTitle: "Title" }));
vi.mock("../src/ui/empty-state.tsx", () => ({ EmptyState: "Empty" }));
vi.mock("../src/ui/icons.tsx", () => ({ ChevronIcon: "Chevron" }));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));

let store: DeviceStore;
vi.mock("../src/data/queries.ts", () => ({ useProgress: () => progressData(store) }));

let screen: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(() => screen?.unmount());
  screen = undefined;
  store?.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  params.week = undefined;
  params.weeks = undefined;
});

async function open() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(() => {
    screen = create(createElement(RecordsScreen));
  });
  if (!screen) throw Error("Records did not open");
  return screen.root;
}

/** Logs one set of an exercise as a finished workout at noon on a day. */
function train(
  day: string,
  exercise: (typeof EXERCISES)[keyof typeof EXERCISES],
  weightKg: number,
) {
  vi.setSystemTime(new Date(`${day}T12:00:00.000Z`));
  const id = beginWorkout(store);
  const entry = addExercise(store, id, exercise, 0);
  const set = store.list("workout_set", { parentId: entry })[0];
  if (!set) throw Error("Missing set");
  logSet(store, set.id, { reps: 8, weightKg });
  finishWorkout(store, id, { countForRoutine: false });
}

it("lists every record, newest workout first, each opening its exercise", async () => {
  store = await openDeviceStore({
    engine: createSqlJsEngine(await initSqlJs()),
    path: "/records.db",
    appVersion: "test",
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  train("2026-11-05", EXERCISES.bench, 60);
  // Heavier for the same reps: every weight record again, but not most reps.
  train("2026-11-08", EXERCISES.bench, 70);
  // The same weight again beats nothing.
  train("2026-11-09", EXERCISES.bench, 70);
  train("2026-11-10", EXERCISES.pushdown, 20);
  const root = await open();
  const rows = root.findAllByType("Link" as never);
  const labels = rows.map((row) => row.props.children.props.accessibilityLabel as string);
  expect(root.findByType("Title" as never).props).toMatchObject({
    title: "Records",
    eyebrow: "14 records",
  });
  expect(labels).toEqual([
    "Record: Triceps Pushdown, Heaviest weight 20 kg, Nov 10",
    "Record: Triceps Pushdown, Best estimated 1RM 25.3 kg, Nov 10",
    "Record: Triceps Pushdown, Best set volume 160 kg, Nov 10",
    "Record: Triceps Pushdown, Best session volume 160 kg, Nov 10",
    "Record: Triceps Pushdown, Most reps in a set 8 reps, Nov 10",
    "Record: Bench Press, Heaviest weight 70 kg, Nov 8",
    "Record: Bench Press, Best estimated 1RM 88.7 kg, Nov 8",
    "Record: Bench Press, Best set volume 560 kg, Nov 8",
    "Record: Bench Press, Best session volume 560 kg, Nov 8",
    "Record: Bench Press, Heaviest weight 60 kg, Nov 5",
    "Record: Bench Press, Best estimated 1RM 76 kg, Nov 5",
    "Record: Bench Press, Best set volume 480 kg, Nov 5",
    "Record: Bench Press, Best session volume 480 kg, Nov 5",
    "Record: Bench Press, Most reps in a set 8 reps, Nov 5",
  ]);
  expect(rows[0]?.props.href).toEqual({
    pathname: "/exercise/[id]",
    params: { id: EXERCISES.pushdown.id },
  });
  expect(rows.at(-1)?.props.href).toEqual({
    pathname: "/exercise/[id]",
    params: { id: EXERCISES.bench.id },
  });
});

it("says there are no records yet before a workout is finished", async () => {
  store = await openDeviceStore({
    engine: createSqlJsEngine(await initSqlJs()),
    path: "/no-records.db",
    appVersion: "test",
  });
  const root = await open();
  expect(root.findAllByType("Link" as never)).toHaveLength(0);
  expect(root.findByType("Title" as never).props.eyebrow).toBeUndefined();
  expect(root.findByType("Empty" as never).props.title).toBe("No records yet.");
});

it("lists one week's records when Progress opens a week", async () => {
  store = await openDeviceStore({
    engine: createSqlJsEngine(await initSqlJs()),
    path: "/week-records.db",
    appVersion: "test",
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  train("2026-11-05", EXERCISES.bench, 60);
  // Sunday the 8th closes the week before.
  train("2026-11-08", EXERCISES.bench, 70);
  train("2026-11-10", EXERCISES.pushdown, 20);
  params.week = String(new Date(2026, 10, 9).getTime());
  const root = await open();
  const labels = root
    .findAllByType("Link" as never)
    .map((row) => row.props.children.props.accessibilityLabel as string);
  expect(labels).toHaveLength(5);
  expect(labels.every((label) => label.startsWith("Record: Triceps Pushdown,"))).toBe(true);
  expect(root.findByType("Title" as never).props.eyebrow).toBe("9–15 Nov · 5 records");
});

it("says a week opened from Progress has no records, and ignores a week it can't read", async () => {
  store = await openDeviceStore({
    engine: createSqlJsEngine(await initSqlJs()),
    path: "/empty-week.db",
    appVersion: "test",
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  train("2026-11-05", EXERCISES.bench, 60);
  params.week = String(new Date(2026, 10, 9).getTime());
  let root = await open();
  expect(root.findAllByType("Link" as never)).toHaveLength(0);
  expect(root.findByType("Title" as never).props.eyebrow).toBe("9–15 Nov");
  expect(root.findByType("Empty" as never).props.title).toBe("No records that week.");
  await act(() => screen?.unmount());
  params.week = "soon";
  root = await open();
  expect(root.findAllByType("Link" as never)).toHaveLength(5);
  expect(root.findByType("Title" as never).props.eyebrow).toBe("5 records");
});

it("lists the records of all the weeks Progress shows, and no others", async () => {
  store = await openDeviceStore({
    engine: createSqlJsEngine(await initSqlJs()),
    path: "/span-records.db",
    appVersion: "test",
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  // The day before the four weeks, their first and last days, and the day after.
  train("2026-10-11", EXERCISES.bench, 50);
  train("2026-10-12", EXERCISES.bench, 60);
  train("2026-11-08", EXERCISES.bench, 70);
  train("2026-11-09", EXERCISES.bench, 80);
  params.week = String(new Date(2026, 9, 12).getTime());
  params.weeks = "4";
  let root = await open();
  const labels = root
    .findAllByType("Link" as never)
    .map((row) => row.props.children.props.accessibilityLabel as string)
    .filter((label) => label.includes("Heaviest"));
  expect(labels).toEqual([
    "Record: Bench Press, Heaviest weight 70 kg, Nov 8",
    "Record: Bench Press, Heaviest weight 60 kg, Oct 12",
  ]);
  expect(root.findByType("Title" as never).props.eyebrow).toBe("12 Oct – 8 Nov · 8 records");
  await act(() => screen?.unmount());
  params.week = String(new Date(2026, 7, 17).getTime());
  root = await open();
  expect(root.findByType("Empty" as never).props.title).toBe("No records in those weeks.");
});
