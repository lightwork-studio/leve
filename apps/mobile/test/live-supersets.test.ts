import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { supersetCards, supersetRound } from "../src/model/supersets.ts";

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
afterEach(() => {
  vi.restoreAllMocks();
  store.close();
});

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
const groupOf = (name: keyof typeof ids) =>
  (store.get("workout_exercise", ids[name])?.content?.supersetId as number | null) ?? null;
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
    leaveWorkoutSuperset(store, workout, ids.bench, groupOf("bench"));
    expect(shown()).toBe("bench row squat curl");
    expect(store.get("workout_exercise", ids.row)?.content?.supersetId).toBeNull();
  });

  it("leaving from the middle of a superset goes after it, so the rest stays together", () => {
    supersetWithPrevious(store, workout, ids.row, ids.bench);
    supersetWithPrevious(store, workout, ids.squat, ids.row);
    leaveWorkoutSuperset(store, workout, ids.row, groupOf("row"));
    expect(shown()).toBe("[ bench squat ] row curl");
  });

  it("leaving from either end of a superset keeps the exercise where it is", () => {
    supersetWithPrevious(store, workout, ids.row, ids.bench);
    supersetWithPrevious(store, workout, ids.squat, ids.row);
    leaveWorkoutSuperset(store, workout, ids.bench, groupOf("bench"));
    expect(shown()).toBe("bench [ row squat ] curl");
    supersetWithPrevious(store, workout, ids.curl, ids.squat);
    leaveWorkoutSuperset(store, workout, ids.curl, groupOf("curl"));
    expect(shown()).toBe("bench [ row squat ] curl");
  });

  it("refuses to leave a superset other than the one shown", () => {
    // Two different numbers, as random picks almost always are.
    vi.spyOn(Math, "random").mockReturnValueOnce(0.1).mockReturnValueOnce(0.9);
    supersetWithPrevious(store, workout, ids.row, ids.bench);
    const shownId = groupOf("row");
    // Meanwhile another phone took Row out of that superset and into a new one with Squat.
    leaveWorkoutSuperset(store, workout, ids.row, shownId);
    supersetWithPrevious(store, workout, ids.squat, ids.row);
    expect(() => leaveWorkoutSuperset(store, workout, ids.row, shownId)).toThrow(
      WorkoutActionError,
    );
    expect(shown()).toBe("bench [ row squat ] curl");
  });

  it("numbers a new superset at random among the free ones, so two phones rarely agree", () => {
    // Two phones each making their first superset would both pick 0 if numbers went in order.
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    supersetWithPrevious(store, workout, ids.row, ids.bench);
    expect(groupOf("bench")).toBe(500);
    supersetWithPrevious(store, workout, ids.curl, ids.squat);
    // 500 is taken now, so the middle of what is left is 501.
    expect(groupOf("squat")).toBe(501);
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

describe("a superset's card", () => {
  /** Each entry's letter, with `[` on a card's first exercise and `]` on its last. */
  const cards = (groupIds: (number | null | undefined)[]) =>
    supersetCards(groupIds)
      .map((p) => (p ? `${p.first ? "[" : ""}${p.letter}${p.last ? "]" : ""}` : "-"))
      .join(" ");

  it("holds exercises that follow one another, lettered in order", () => {
    expect(cards([null, 4, 4, 4, undefined])).toBe("- [A B C] -");
    // Two supersets next to each other keep to their own cards.
    expect(cards([7, 7, 2, 2])).toBe("[A B] [A B]");
  });

  it("is left out for a superset with another exercise in between, and for one on its own", () => {
    expect(cards([1, null, 1])).toBe("- - -");
    // Two together don't share a card without the third.
    expect(cards([1, 1, null, 1, 5])).toBe("- - - - -");
    expect(cards([1, 2, 1, 2])).toBe("- - - -");
  });

  it("counts a round once every exercise has done its set", () => {
    const round = (...members: [number, number][]) =>
      supersetRound(members.map(([done, total]) => ({ done, total })));
    expect(round([0, 3], [0, 3])).toEqual({ round: 1, of: 3 });
    expect(round([1, 3], [0, 3])).toEqual({ round: 1, of: 3 });
    expect(round([1, 3], [1, 3])).toEqual({ round: 2, of: 3 });
    // With fewer sets, an exercise that is finished no longer holds the round back.
    expect(round([3, 4], [2, 2])).toEqual({ round: 4, of: 4 });
    expect(round([3, 3], [2, 2])).toBe("done");
    expect(round([0, 0], [1, 2])).toEqual({ round: 2, of: 2 });
    expect(round([0, 0], [0, 0])).toBeNull();
  });
});
