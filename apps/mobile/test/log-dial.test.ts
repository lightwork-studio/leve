import { describe, expect, it } from "vitest";
import { adjustReps, MAX_REPS_ADJUST } from "../src/model/log-values.ts";
import {
  DIAL_STEP,
  dialActions,
  dialCancelled,
  dialDelta,
  dialStrip,
} from "../src/ui/live/log-dial.ts";

describe("the Log button's rep dial", () => {
  it("counts one rep per full step, fewer to the left and more to the right", () => {
    expect(dialDelta(0, 10)).toBe(0);
    // Wobble around where the finger went down keeps the target.
    expect(dialDelta(DIAL_STEP - 1, 10)).toBe(0);
    expect(dialDelta(-(DIAL_STEP - 1), 10)).toBe(0);
    expect(Object.is(dialDelta(-1, 10), 0)).toBe(true);
    expect(dialDelta(DIAL_STEP, 10)).toBe(1);
    expect(dialDelta(2 * DIAL_STEP + 5, 10)).toBe(2);
    expect(dialDelta(-DIAL_STEP, 10)).toBe(-1);
    expect(dialDelta(-3 * DIAL_STEP, 10)).toBe(-3);
  });

  it("stops at five either way and at one rep", () => {
    expect(dialDelta(20 * DIAL_STEP, 10)).toBe(MAX_REPS_ADJUST);
    expect(dialDelta(-20 * DIAL_STEP, 10)).toBe(-MAX_REPS_ADJUST);
    expect(dialDelta(-20 * DIAL_STEP, 3)).toBe(-2);
    expect(dialDelta(-DIAL_STEP, 1)).toBe(0);
    expect(dialDelta(DIAL_STEP, 1)).toBe(1);
  });

  it("cancels once the finger slides up off the button", () => {
    expect(dialCancelled(0)).toBe(false);
    expect(dialCancelled(-40)).toBe(false);
    expect(dialCancelled(-41)).toBe(true);
    // Sliding down stays on the dial.
    expect(dialCancelled(120)).toBe(false);
  });

  it("shows the pick in the middle, blank where nothing can be picked", () => {
    expect(dialStrip(10, 0)).toEqual([
      { value: 8, picked: false },
      { value: 9, picked: false },
      { value: 10, picked: true },
      { value: 11, picked: false },
      { value: 12, picked: false },
    ]);
    expect(dialStrip(10, 4).map((cell) => cell.value)).toEqual([12, 13, 14, 15, null]);
    expect(dialStrip(2, -1).map((cell) => cell.value)).toEqual([null, null, 1, 2, 3]);
  });

  it("offers VoiceOver the nearest picks, never below one rep", () => {
    expect(dialActions(10).map(({ label, delta }) => [label, delta])).toEqual([
      ["Log 8 reps", -2],
      ["Log 9 reps", -1],
      ["Log 11 reps", 1],
      ["Log 12 reps", 2],
    ]);
    expect(dialActions(2).map((action) => action.label)).toEqual([
      "Log 1 rep",
      "Log 3 reps",
      "Log 4 reps",
    ]);
    expect(new Set(dialActions(10).map((action) => action.name)).size).toBe(4);
  });
});

describe("adjusting the reps Log records", () => {
  const values = { weightKg: 60, reps: 10 };

  it("moves only the reps", () => {
    expect(adjustReps(values, 2)).toEqual({ weightKg: 60, reps: 12 });
    expect(adjustReps(values, -5)).toEqual({ weightKg: 60, reps: 5 });
    expect(adjustReps(values, 0)).toEqual(values);
    expect(adjustReps({ reps: 2 }, -1)).toEqual({ reps: 1 });
    expect(values).toEqual({ weightKg: 60, reps: 10 });
  });

  it("refuses a nudge it doesn't allow", () => {
    expect(adjustReps(values, 6)).toBeNull();
    expect(adjustReps(values, -6)).toBeNull();
    expect(adjustReps(values, 1.5)).toBeNull();
    expect(adjustReps(values, Number.NaN)).toBeNull();
    expect(adjustReps({ reps: 2 }, -2)).toBeNull();
    // A set without reps (timed, distance) has nothing to adjust.
    expect(adjustReps({ durationSeconds: 60 }, 1)).toBeNull();
    expect(adjustReps({ weightKg: 60, reps: null }, 1)).toBeNull();
  });
});
