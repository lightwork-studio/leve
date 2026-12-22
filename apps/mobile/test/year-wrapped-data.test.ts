import { openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import initSqlJs from "sql.js";
import { expect, it } from "vitest";
import { progressData, trainedIn, wrappedData } from "../src/data/read.ts";
import { seedSyntheticData } from "../src/data/seed.ts";
import { beginWorkout } from "../src/data/workout-actions.ts";
import { recordsByWorkout } from "../src/model/progress.ts";
import type { Workout } from "../src/model/types.ts";

const SQL = await initSqlJs();
let n = 0;
const open = () =>
  openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: `/wrapped-${n++}.db`,
    appVersion: "test",
  });

it("works out the year in review from the stored workouts", { timeout: 60_000 }, async () => {
  const store = await open();
  const now = new Date(2026, 11, 21, 20); // Monday 21 December 2026
  seedSyntheticData(store, now);
  const progress = progressData(store);
  const finished = store
    .list("workout")
    .map((r) => r.content as unknown as Workout)
    .filter((w) => w.endedAt !== null && Date.parse(w.startedAt) >= new Date(2026, 0, 1).getTime());
  const days = new Set(finished.map((w) => new Date(w.startedAt).toDateString()));

  expect(trainedIn(store, 2026, now.getTime())).toBe(true);
  expect(trainedIn(store, 2025, now.getTime())).toBe(false);

  const year = wrappedData(store, progress, 2026, now.getTime());
  expect(year?.workouts).toBe(finished.length);
  expect(year?.trainedDays.size).toBe(days.size);
  expect(year?.dayShare).toBeCloseTo(days.size / 355);
  // The seed's twelve weeks of push, pull and legs: an unbroken run of weeks, and records.
  expect(year?.weekStreak).toBeGreaterThanOrEqual(11);
  const held = recordsByWorkout(progress.index);
  expect(year?.records).toBe([...held.values()].flat().length);
  expect(year?.records).toBeGreaterThan(0);
  expect(year?.topExercises.length).toBe(5);
  expect(year?.favourite?.count).toBeGreaterThanOrEqual(2);
  expect(year?.lifter.title).toMatch(/^The /);
  // Nothing in a year without workouts.
  expect(wrappedData(store, progress, 2025, now.getTime())).toBeNull();
});

it("doesn't count a workout still in progress", async () => {
  const store = await open();
  beginWorkout(store);
  const now = Date.now() + 1_000;
  expect(store.activeWorkout()).not.toBeNull();
  expect(trainedIn(store, new Date(now).getFullYear(), now)).toBe(false);
});
