import { openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import initSqlJs from "sql.js";
import { expect, it, vi } from "vitest";
import { progressData, weekBarData } from "../src/data/read.ts";
import { seedSyntheticData } from "../src/data/seed.ts";
import { recordsByWorkout } from "../src/model/progress.ts";
import type { Workout } from "../src/model/types.ts";
import { monogram } from "../src/model/week-bar.ts";

const SQL = await initSqlJs();
let n = 0;
const open = () =>
  openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: `/week-bar-${n++}.db`,
    appVersion: "test",
  });

it("reads each day's strength and records from the shared progress index", {
  timeout: 60_000,
}, async () => {
  const store = await open();
  const now = new Date(2026, 10, 12, 20); // Thursday 12 November 2026
  seedSyntheticData(store, now);
  const { index } = progressData(store);
  const held = recordsByWorkout(index);
  const list = vi.spyOn(store, "list");
  const weeks = weekBarData(store, now.getTime(), held, index.exercises);
  const bar = weeks.week(0);
  expect(list.mock.calls.map(([kind]) => kind)).toEqual(["workout", "routine"]);
  list.mockRestore();
  const shown = bar.days.flatMap((day) => day.workouts);
  // The seed trains this week, from routines done before, and sets records along the way.
  expect(shown.length).toBeGreaterThan(1);
  expect(bar.days.some((day) => (day.strength?.lifts ?? 0) > 0)).toBe(true);
  expect(shown.some((w) => w.records > 0)).toBe(true);
  for (const w of shown) {
    expect(w.records).toBe(held.get(w.id)?.length ?? 0);
  }
  // Earlier weeks come from the same read, back to the first workout's week, each worked out
  // when asked for without reading the store again.
  const again = vi.spyOn(store, "list");
  const last = weeks.week(1);
  expect(again).not.toHaveBeenCalled();
  again.mockRestore();
  const first = new Date(bar.start);
  expect(last.start).toBe(
    new Date(first.getFullYear(), first.getMonth(), first.getDate() - 7).getTime(),
  );
  expect(last.days.every((day) => !day.today && !day.future)).toBe(true);
  expect(last.days.flatMap((day) => day.workouts).length).toBeGreaterThan(1);
  // The seed goes back twelve weeks.
  expect(weeks.earliest).toBeGreaterThanOrEqual(11);
  expect(weeks.week(weeks.earliest).days.some((day) => day.workouts.length > 0)).toBe(true);
  // Without the index read yet, the bar shows no records rather than waiting for it.
  const cold = weekBarData(store, now.getTime(), null).week(0);
  expect(cold.days.flatMap((d) => d.workouts.map((w) => w.records))).toEqual(shown.map(() => 0));
  expect(cold.days.every((day) => day.strength === null)).toBe(true);

  // Push day keeps PD, so Pull day, trained later, moves on to PU.
  const pull = shown.find((w) => w.title === "Pull day");
  expect(pull?.monogram).toBe("PU");
  // Once its routine is deleted, its workouts are named from their own titles, clash or not.
  const routineId = (store.get("workout", pull?.id ?? "")?.content as Workout | null)?.routineId;
  store.delete("routine", routineId as string);
  const after = weekBarData(store, now.getTime(), held)
    .week(0)
    .days.flatMap((day) => day.workouts)
    .find((w) => w.id === pull?.id);
  expect(after?.monogram).toBe(monogram("Pull day"));
  expect(after?.monogram).toBe("PD");
  store.close();
});
