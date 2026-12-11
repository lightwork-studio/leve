/// <reference lib="dom" />
import { defaultSettings } from "@leve/core";
import { act, createElement } from "react";
import { Text, View } from "react-native";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { summarize, type WorkoutSummary, type WorkoutTree } from "../src/model/past-workouts.ts";
import { buildProgress, recordsByWorkout, workoutRecords } from "../src/model/progress.ts";
import { compareBarcodes, versusLastTime } from "../src/model/session-compare.ts";
import type { WorkoutSet } from "../src/model/types.ts";
import { bestSet, loggedExercises, recordPlaces } from "../src/model/workout-done.ts";
import { palettes } from "../src/theme.ts";
import { MuscleStrip } from "../src/ui/muscle-strip.tsx";
import { RecordMark } from "../src/ui/record-mark.tsx";
import { ExercisesCompared, WorkoutResults } from "../src/ui/workout-results.tsx";

/** The palette on screen while the system is in dark mode, as these tests set it. */
const dark = palettes.dark;

let shown: ReturnType<typeof createElement> | null = null;

vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  ScrollView: "Scroll",
  View: "View",
  Text: "Text",
  StyleSheet: {
    create: (s: object) => s,
    flatten: (s: object[]) => Object.assign({}, ...s.flat().filter(Boolean)),
  },
}));
vi.mock("react-native-reanimated", () => ({ default: { View: "Animated" } }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("../src/ui/motion.ts", () => ({ pop: () => undefined }));
vi.mock("../src/ui/enter.tsx", () => ({ Enter: "Enter" }));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/barcode.tsx", () => ({ SetBarcode: "Barcode" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Path: "Path" }));
vi.mock("../src/ui/icons.tsx", () => ({
  ArrowIcon: "Arrow",
  CheckIcon: "Check",
  ChevronIcon: "Chevron",
  EditIcon: "Edit",
}));

type SetSpec = { kg: number; reps: number };
let ids = 0;
function tree(day: number, sets: SetSpec[], routineId: string | null = null): WorkoutTree {
  const workoutId = `w${++ids}`;
  const start = new Date(2026, 10, day, 18).getTime();
  const entryId = `${workoutId}-e0`;
  return {
    workout: {
      id: workoutId,
      content: {
        title: routineId ? "Push" : `Day ${day}`,
        startedAt: new Date(start).toISOString(),
        endedAt: new Date(start + 72 * 60_000).toISOString(),
        routineId,
      },
    },
    entries: [
      {
        entry: {
          id: entryId,
          content: {
            workoutId,
            exerciseId: "bench",
            exerciseName: "Bench Press",
            exerciseType: "weight_reps",
            position: 1,
            supersetId: null,
            restSeconds: 120,
            doubleDumbbellVolume: false,
          },
        },
        sets: sets.map((s, j) => ({
          id: `${entryId}-s${j}`,
          content: {
            workoutExerciseId: entryId,
            position: j + 1,
            type: "normal",
            weightKg: s.kg,
            reps: s.reps,
            distanceMeters: null,
            durationSeconds: null,
            count: null,
            rpe: null,
            completedAt: "2026-11-12T18:00:00.000Z",
          } satisfies WorkoutSet,
        })),
      },
    ],
  };
}

const counting = { countWarmups: false, bodyweightKg: null, usesBodyweight: () => false };
let muscleSets: Record<string, number> = { chest: 1, triceps: 0.5 };
/** The results of `done`, judged against `trees` (which include it), as the summary shows them. */
function show(trees: WorkoutTree[], done: WorkoutTree, last: WorkoutTree | null) {
  const index = buildProgress(trees, { ...counting, bodyweightAt: () => null });
  const settings = { ...defaultSettings(), weightUnit: "kg" as const };
  const summary = summarize(done, counting);
  const lastTime: WorkoutSummary | null = last ? summarize(last, counting) : null;
  const held = recordsByWorkout(index).get(done.workout.id) ?? [];
  const recordSets = new Set(held.flatMap((record) => (record.setId ? [record.setId] : [])));
  const best = bestSet(done, false);
  const records = workoutRecords(index, done);
  shown = createElement(
    View,
    null,
    createElement(WorkoutResults, {
      records,
      versus: versusLastTime(index, done, summary, lastTime),
      last: lastTime,
      settings,
    }),
    createElement(ExercisesCompared, {
      exercises: loggedExercises(done),
      bars: compareBarcodes(index, done, recordSets),
      best,
      records,
      places: recordPlaces(done, held),
      settings,
    }),
    createElement(MuscleStrip, {
      amounts: muscleSets,
      label: "Muscles worked · sets",
      height: 64,
      expandable: true,
    }),
  );
}

let screen: ReactTestRenderer | undefined;
async function render() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(() => {
    if (shown) screen = create(shown);
  });
  if (!screen) throw Error("Summary did not mount");
  return screen.root;
}
afterEach(async () => {
  await act(() => screen?.unmount());
  vi.unstubAllGlobals();
});

const labels = (root: ReactTestInstance) =>
  root
    .findAll((n) => typeof n.props.accessibilityLabel === "string")
    .map((n) => n.props.accessibilityLabel);
const textColor = (node: ReactTestInstance) =>
  [node.props.style].flat(3).reduce((found, style) => style?.color ?? found, undefined);

const texts = (root: ReactTestInstance) =>
  root.findAll((n) => n.type === Text).map((n) => [n.props.children].flat().join(""));

it("counts the records up front, and shows each exercise's in its row, in brass", async () => {
  const before = tree(1, [{ kg: 100, reps: 5 }]);
  const done = tree(3, [{ kg: 110, reps: 3 }]);
  show([before, done], done, null);
  const root = await render();
  const all = labels(root);
  expect(all).toContain("2 new records, in 1 exercise");
  const lead = root.find((n) => n.type === Text && n.props.children === "2 records · 1 exercise");
  expect(textColor(lead)).toBe(dark.record);
  // 110 kg beats 100 kg; its estimate 110 × (1 + 3/30) = 121 beats 100 × (1 + 5/30) = 116.7.
  // VoiceOver reads them, and what each beat, as one stop.
  expect(all).toContain(
    "Bench Press, 2 records: Heaviest weight 110 kg, was 100 kg; Best estimated 1RM 121 kg from 110 kg × 3, was 116.7 kg, 1 set · best 110 kg × 3",
  );
  const line = root.find(
    (n) => n.type === Text && n.props.children === "110 kg heaviest · 121 kg e1RM",
  );
  expect(textColor(line)).toBe(dark.record);
  expect(root.findAllByType(RecordMark).length).toBeGreaterThan(0);
  expect(all.some((label) => label.includes("up on last time"))).toBe(false);
  // What each beat shows on a tap, not before.
  expect(texts(root)).not.toContain("was 100 kg");
  const row = root.find((n) => (n.type as unknown) === "Tap");
  expect(row.props.accessibilityState).toEqual({ expanded: false });
  await act(() => row.props.onPress());
  expect(texts(root)).toEqual(
    expect.arrayContaining([
      "Heaviest weight",
      "110 kg",
      "was 100 kg",
      "Best estimated 1RM · from 110 kg × 3",
      "121 kg",
      "was 116.7 kg",
    ]),
  );
  expect(root.find((n) => (n.type as unknown) === "Tap").props.accessibilityState).toEqual({
    expanded: true,
  });
  // The barcode shows last time's 500 kg set behind this time's 330 kg one, marked a record.
  const [bars] = root.findByType("Barcode" as never).props.exercises;
  expect(bars).toEqual([{ magnitude: 330, previous: 500, warmup: false, record: true }]);
});

it("compares with last time in plain ink when there are no records", async () => {
  const best = tree(1, [{ kg: 120, reps: 5 }]);
  const last = tree(3, [{ kg: 100, reps: 5 }], "push");
  const done = tree(5, [{ kg: 105, reps: 5 }], "push");
  show([best, last, done], done, last);
  const root = await render();
  const all = labels(root);
  expect(all.some((label) => label.includes("record"))).toBe(false);
  // 525 kg against the routine's last 500 kg is 5% more.
  expect(all.find((label) => label.startsWith("1 exercise up on last time"))).toMatch(
    /, volume \+5% on Push · /,
  );
  // 105 × (1 + 5/30) = 122.5 against 116.7: up 5.8 kg.
  expect(all).toContain("Bench Press, Best estimated 1RM up 5.8 kg, 122.5 kg, was 116.7 kg");
  const lead = root.find((n) => n.type === Text && n.props.children === 1);
  expect(textColor(lead)).toBe(dark.fg);
  expect(root.findAllByType(RecordMark)).toHaveLength(0);
});

it("leaves the comparison out without an earlier session", async () => {
  const done = tree(7, [{ kg: 60, reps: 8 }]);
  show([done], done, null);
  const root = await render();
  const all = labels(root);
  // The first session of an exercise sets its records, with nothing to say they beat.
  expect(all.find((label) => label.startsWith("Bench Press, "))).toMatch(
    /records: Heaviest weight 60 kg, first time; /,
  );
  // Heaviest leads, then the estimate, and the rest are counted.
  expect(texts(root)).toContain("60 kg heaviest · 76 kg e1RM · +3");
  expect(all.some((label) => label.includes("last time"))).toBe(false);
  expect(root.findAll((n) => n.type === View && n.props.accessible).length).toBeGreaterThan(0);
});

/** `tree` with one entry per item, each its own exercise type and sets, same exercise id. */
function treeOf(day: number, items: { type: string; sets: SetSpec[] }[]): WorkoutTree {
  const base = tree(day, []);
  const [template] = base.entries;
  if (!template) throw Error("Missing entry");
  return {
    ...base,
    entries: items.map(({ type, sets }, i) => {
      const id = `${base.workout.id}-e${i}`;
      const one = tree(day, sets).entries[0];
      if (!one) throw Error("Missing entry");
      return {
        entry: {
          id,
          content: { ...template.entry.content, exerciseType: type, position: i + 1 },
        },
        sets: one.sets.map((set, j) => ({
          id: `${id}-s${j}`,
          content: { ...set.content, workoutExerciseId: id },
        })),
      };
    }) as WorkoutTree["entries"],
  };
}

it("puts the records of an exercise done twice on the entry that set them, with its best set", async () => {
  const before = tree(1, [{ kg: 100, reps: 5 }]);
  const done = treeOf(3, [
    { type: "weight_reps", sets: [{ kg: 60, reps: 5 }] },
    { type: "weight_reps", sets: [{ kg: 110, reps: 3 }] },
  ]);
  show([before, done], done, null);
  const root = await render();
  const all = labels(root);
  const first = all.find((label) => label.startsWith("Bench Press, 1 set"));
  expect(first).toBe("Bench Press, 1 set");
  const second = all.find((label) => /^Bench Press, \d records:/.test(label));
  expect(second).toContain("Best estimated 1RM 121 kg from 110 kg × 3, was 116.7 kg");
  expect(second).toMatch(/, 1 set · best 110 kg × 3$/);
});

it("puts an exercise's records on the entry that lifted its heaviest, when both entries hold some", async () => {
  const before = tree(1, [{ kg: 100, reps: 5 }]);
  const done = treeOf(3, [
    // Most reps in a set: a record of its own.
    { type: "weight_reps", sets: [{ kg: 60, reps: 12 }] },
    { type: "weight_reps", sets: [{ kg: 110, reps: 3 }] },
  ]);
  show([before, done], done, null);
  const root = await render();
  const all = labels(root);
  // The first row keeps its record mark; the records are listed on the row that lifted 110 kg.
  expect(all.filter((label) => label.startsWith("Bench Press"))[0]).toBe(
    "Bench Press, record, 1 set",
  );
  const holder = all.find((label) => /^Bench Press, \d records:/.test(label));
  expect(holder).toContain("Heaviest weight 110 kg, was 100 kg");
  expect(holder).toContain("from 110 kg × 3");
  expect(holder).toMatch(/, 1 set · best 110 kg × 3$/);
});

it("names the set an estimate came from even when another exercise had the workout's best set", async () => {
  const done = treeOf(3, [{ type: "weight_reps", sets: [{ kg: 60, reps: 8 }] }]);
  shown = createElement(ExercisesCompared, {
    exercises: loggedExercises(done),
    bars: new Map(),
    best: null,
    records: [
      {
        exerciseId: "bench",
        exerciseName: "Bench Press",
        type: "weight_reps",
        records: [{ metric: "oneRepMax", value: 76, before: 70 }],
      },
    ],
    places: new Map([
      ["bench", { entryId: `${done.workout.id}-e0`, oneRepMaxFrom: { weightKg: 60, reps: 8 } }],
    ]),
    settings: { ...defaultSettings(), weightUnit: "kg" },
  });
  const root = await render();
  expect(labels(root)[0]).toContain("Best estimated 1RM 76 kg from 60 kg × 8, was 70 kg");
});

it("leads a run's line with its distance, then its time", async () => {
  const done = treeOf(3, [{ type: "distance_duration", sets: [{ kg: 0, reps: 0 }] }]);
  shown = createElement(ExercisesCompared, {
    exercises: loggedExercises(done),
    bars: new Map(),
    best: null,
    records: [
      {
        exerciseId: "bench",
        exerciseName: "Run",
        type: "distance_duration",
        records: [
          { metric: "longestDuration", value: 1800, before: null },
          { metric: "longestDistance", value: 5200, before: null },
        ],
      },
    ],
    settings: { ...defaultSettings(), weightUnit: "kg" },
  });
  const root = await render();
  expect(texts(root).find((text) => text.includes("longest"))).toMatch(
    /^5\.2 km longest · 30:00 longest$/,
  );
});

it("leads an exercise's line with its heaviest, then its estimate, whatever order they come in", async () => {
  const done = tree(3, [{ kg: 60, reps: 8 }]);
  shown = createElement(ExercisesCompared, {
    exercises: loggedExercises(done),
    bars: new Map(),
    best: null,
    records: [
      {
        exerciseId: "bench",
        exerciseName: "Bench Press",
        type: "weight_reps",
        records: [
          { metric: "sessionVolume", value: 480, before: null },
          { metric: "oneRepMax", value: 76, before: null },
          { metric: "heaviest", value: 60, before: null },
        ],
      },
    ],
    settings: { ...defaultSettings(), weightUnit: "kg" },
  });
  const root = await render();
  expect(texts(root)).toContain("60 kg heaviest · 76 kg e1RM · +1");
});

it("shows the muscles worked under the readouts, opening the full list past four", async () => {
  muscleSets = { chest: 3, triceps: 1.5, shoulders: 1.5, abdominals: 1, biceps: 0.5 };
  const done = tree(9, [{ kg: 60, reps: 8 }]);
  show([done], done, null);
  const root = await render();
  expect(labels(root)).toContain(
    "Muscles worked: Chest 3 sets, Shoulders 1.5 sets, Triceps 1.5 sets, Abdominals 1 set, Biceps 0.5 sets",
  );
  expect(labels(root)).not.toContain("Abdominals 1 set");
  await act(() => root.findByProps({ accessibilityLabel: "Show 2 more muscles" }).props.onPress());
  expect(labels(root)).toContain("Abdominals 1 set");
  expect(labels(root)).toContain("Biceps 0.5 sets");
});
