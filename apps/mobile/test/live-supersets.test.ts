import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXERCISES } from "../src/data/exercises.ts";
import {
  addExercise,
  beginWorkout,
  leaveWorkoutSuperset,
  moveWorkoutExercise,
  setExerciseRest,
  supersetWithPrevious,
  WorkoutActionError,
} from "../src/data/workout-actions.ts";

// Supersets set up and changed during a running workout, on real storage.

const SQL = await initSqlJs();
let store: DeviceStore;
let workout: string;
/** The workout's entries by name, so each test reads as the lifter sees it. */
let ids: Record<"bench" | "row" | "squat" | "curl", string>;

beforeEach(async () => {
  store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/a.db",
    appVersion: "test",
  });
  workout = beginWorkout(store);
  ids = {
    bench: addExercise(store, workout, EXERCISES.bench, 90),
    row: addExercise(store, workout, EXERCISES.row, 60),
    squat: addExercise(store, workout, EXERCISES.squat, 180),
    curl: addExercise(store, workout, EXERCISES.curl, 45),
  };
});
afterEach(() => store.close());

const names = new Map<string, string>();
/** The workout as a list: each entry's name, with its superset partners in brackets. */
const shown = () => {
  for (const [name, id] of Object.entries(ids)) names.set(id, name);
  const rows = store.list("workout_exercise", { parentId: workout });
  const group = (id: unknown) =>
    id == null ? 0 : rows.filter((row) => row.content?.supersetId === id).length;
  const out: string[] = [];
  let open: unknown = null;
  for (const row of rows) {
    const id = row.content?.supersetId;
    const name = names.get(row.id) ?? row.id;
    const grouped = group(id) > 1;
    if (open !== null && (!grouped || id !== open)) out.push("]");
    if (grouped && id !== open) out.push("[");
    open = grouped ? id : null;
    out.push(name);
  }
  if (open !== null) out.push("]");
  return out.join(" ");
};
const rest = (name: keyof typeof ids) =>
  store.get("workout_exercise", ids[name])?.content?.restSeconds;

describe("making supersets in a running workout", () => {
  it("pairs an exercise with the one before it, and a third joins that superset", () => {
    supersetWithPrevious(store, workout, ids.row, ids.bench);
    expect(shown()).toBe("[ bench row ] squat curl");
    supersetWithPrevious(store, workout, ids.squat, ids.row);
    expect(shown()).toBe("[ bench row squat ] curl");
    // Making a superset changes no one's rest.
    expect([rest("bench"), rest("row"), rest("squat")]).toEqual([90, 60, 180]);
  });

  it("refuses a pairing whose exercise before it has changed, and writes nothing", () => {
    moveWorkoutExercise(store, workout, ids.squat, -1);
    const before = store.list("workout_exercise", { parentId: workout });
    // The menu was drawn when Bench was just before Row; Squat is there now.
    expect(() => supersetWithPrevious(store, workout, ids.row, ids.bench)).toThrow(
      WorkoutActionError,
    );
    expect(store.list("workout_exercise", { parentId: workout })).toEqual(before);
  });

  it("leaves a pair as two exercises on their own", () => {
    supersetWithPrevious(store, workout, ids.row, ids.bench);
    leaveWorkoutSuperset(store, workout, ids.bench);
    expect(shown()).toBe("bench row squat curl");
    expect(store.get("workout_exercise", ids.row)?.content?.supersetId).toBeNull();
  });

  it("leaving from the middle of a superset goes after it, so the rest stays together", () => {
    supersetWithPrevious(store, workout, ids.row, ids.bench);
    supersetWithPrevious(store, workout, ids.squat, ids.row);
    leaveWorkoutSuperset(store, workout, ids.row);
    expect(shown()).toBe("[ bench squat ] row curl");
  });
});

describe("moving an exercise in a running workout", () => {
  beforeEach(() => {
    supersetWithPrevious(store, workout, ids.row, ids.bench);
    supersetWithPrevious(store, workout, ids.curl, ids.squat);
    expect(shown()).toBe("[ bench row ] [ squat curl ]");
  });

  it("swaps places inside its superset", () => {
    moveWorkoutExercise(store, workout, ids.curl, -1);
    expect(shown()).toBe("[ bench row ] [ curl squat ]");
  });

  it("leaves its superset at the edge and passes the next superset whole", () => {
    moveWorkoutExercise(store, workout, ids.row, 1);
    expect(shown()).toBe("bench [ squat curl ] row");
    moveWorkoutExercise(store, workout, ids.bench, 1);
    expect(shown()).toBe("[ squat curl ] bench row");
    moveWorkoutExercise(store, workout, ids.bench, -1);
    expect(shown()).toBe("bench [ squat curl ] row");
  });

  it("goes nowhere past the end of the workout", () => {
    moveWorkoutExercise(store, workout, ids.bench, -1);
    expect(shown()).toBe("[ bench row ] [ squat curl ]");
  });
});

describe("the rest of a superset in a running workout", () => {
  beforeEach(() => {
    supersetWithPrevious(store, workout, ids.row, ids.bench);
  });

  it("is set for every member, from any of them", () => {
    // The round's rest is Row's: it ends the round.
    setExerciseRest(store, workout, ids.bench, "120", 60);
    expect([rest("bench"), rest("row"), rest("squat")]).toEqual([120, 120, 180]);
  });

  it("is refused when the round's rest changed since it was shown", () => {
    // Another phone changes Row's rest while this one shows 60.
    const row = store.get("workout_exercise", ids.row)?.content;
    if (!row) throw new Error("Missing Row");
    store.put("workout_exercise", ids.row, { ...row, restSeconds: 75 });
    expect(() => setExerciseRest(store, workout, ids.bench, "120", 60)).toThrow(/changed/);
    expect([rest("bench"), rest("row")]).toEqual([90, 75]);
  });
});
