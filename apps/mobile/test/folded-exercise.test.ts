import { describe, expect, it } from "vitest";
import { emptyWorkoutSet } from "../src/model/live.ts";
import type { WorkoutSet } from "../src/model/types.ts";
import { foldedFigure, foldedSets, foldScroll } from "../src/ui/folded-exercise.ts";

const prefs = { distanceUnit: "km", shortDistanceUnit: "m" } as const;
const done = "2026-11-30T10:00:00.000Z";
const set = (values: Partial<WorkoutSet>): WorkoutSet => ({
  ...emptyWorkoutSet("entry"),
  completedAt: done,
  ...values,
});
const lifts = (weightKg: number | null, ...reps: number[]) =>
  reps.map((r) => set({ weightKg, reps: r }));

describe("a finished exercise's folded line", () => {
  it("says the sets as one count when every set is the same", () => {
    expect(foldedSets("weight_reps", lifts(87.5, 8, 8, 8), "kg", prefs)).toBe("3 × 8 · 87.5 kg");
  });

  it("lists the reps when they differ, and the range of weights used", () => {
    expect(foldedSets("weight_reps", lifts(87.5, 8, 8, 7), "kg", prefs)).toBe("8, 8, 7 · 87.5 kg");
    const sets = [...lifts(80, 8), ...lifts(87.5, 6)];
    expect(foldedSets("weight_reps", sets, "kg", prefs)).toBe("8, 6 · 80–87.5 kg");
  });

  it("writes weights in the lifter's unit", () => {
    expect(foldedSets("weight_reps", lifts(100, 5, 5), "lbs", prefs)).toBe("2 × 5 · 220.5 lbs");
  });

  it("counts warm-ups after the working sets instead of in them", () => {
    const sets = [set({ type: "warmup", weightKg: 40, reps: 10 }), ...lifts(87.5, 8, 8)];
    expect(foldedSets("weight_reps", sets, "kg", prefs)).toBe("2 × 8 · 87.5 kg · 1 warm-up");
    const warmups = [set({ type: "warmup", weightKg: 40, reps: 10 })];
    expect(foldedSets("weight_reps", warmups, "kg", prefs)).toBe("10 · 40 kg");
  });

  it("keeps the sign of added load and assistance, and says reps on their own", () => {
    expect(foldedSets("weighted_bodyweight", lifts(10, 6, 6), "kg", prefs)).toBe("2 × 6 · +10 kg");
    expect(foldedSets("assisted_bodyweight", lifts(20, 8), "kg", prefs)).toBe("8 · −20 kg");
    expect(foldedSets("bodyweight_reps", lifts(null, 12, 10), "kg", prefs)).toBe("12, 10 reps");
    expect(foldedSets("weight_reps", lifts(null, 5, 5), "kg", prefs)).toBe("2 × 5 reps");
  });

  it("says each set when only some have a weight, rather than one weight for all", () => {
    const sets = [...lifts(80, 8), ...lifts(null, 8), ...lifts(80, 8)];
    expect(foldedSets("weight_reps", sets, "kg", prefs)).toBe(
      "80 kg × 8 reps, — kg × 8 reps, 80 kg × 8 reps",
    );
  });

  it("reads weights as shown, with no range of one and no sign on nothing", () => {
    // Both are 176.4 lbs as shown.
    const close = [...lifts(80, 5), ...lifts(80.01, 5)];
    expect(foldedSets("weight_reps", close, "lbs", prefs)).toBe("2 × 5 · 176.4 lbs");
    expect(foldedSets("assisted_bodyweight", lifts(0, 8), "kg", prefs)).toBe("8 · 0 kg");
  });

  it("uses each set's own label for timed and distance exercises", () => {
    const planks = [set({ durationSeconds: 45 }), set({ durationSeconds: 45 })];
    expect(foldedSets("duration", planks, "kg", prefs)).toBe("2 × 0:45");
    const runs = [
      set({ distanceMeters: 5000, durationSeconds: 1500 }),
      set({ distanceMeters: 400, durationSeconds: 90 }),
    ];
    expect(foldedSets("distance_duration", runs, "kg", prefs)).toBe("5 km · 25:00, 400 m · 1:30");
  });
});

describe("a finished exercise's folded figure", () => {
  const options = { unit: "kg", prefs, countWarmups: false } as const;

  it("is the volume when the exercise has one", () => {
    expect(foldedFigure("weight_reps", lifts(87.5, 8, 8, 8), 2100, options)).toEqual({
      amount: "2,100",
      unit: "kg",
    });
  });

  it("falls back to time, then distance, then reps, counted as the workout counts them", () => {
    const planks = [
      set({ type: "warmup", durationSeconds: 30 }),
      set({ durationSeconds: 45 }),
      set({ durationSeconds: 60 }),
    ];
    expect(foldedFigure("duration", planks, 0, options)).toEqual({ amount: "1:45", unit: "" });
    expect(foldedFigure("duration", planks, 0, { ...options, countWarmups: true })).toEqual({
      amount: "2:15",
      unit: "",
    });
    const carries = [set({ weightKg: 30, distanceMeters: 40 }), set({ distanceMeters: 40 })];
    expect(foldedFigure("weight_distance", carries, 0, options)).toEqual({
      amount: "80 m",
      unit: "",
    });
    expect(foldedFigure("bodyweight_reps", lifts(null, 12, 10), 0, options)).toEqual({
      amount: "22",
      unit: "reps",
    });
  });

  it("is left out when the sets recorded nothing it could show", () => {
    expect(foldedFigure("duration", [set({})], 0, options)).toBeNull();
  });
});

describe("where the list goes once a card has folded", () => {
  const card = { top: 1000, height: 400 };

  it("brings back the line of a card whose top was above the view", () => {
    expect(foldScroll(card, 64, 1200)).toEqual({ y: 1000, still: false });
  });

  it("keeps the view still for a card wholly above it, by the height it lost", () => {
    expect(foldScroll(card, 64, 1500)).toEqual({ y: 1164, still: true });
    expect(foldScroll(card, 64, 1400)).toEqual({ y: 1064, still: true });
  });

  it("leaves the list alone for a card in view or below it, or one that didn't shrink", () => {
    expect(foldScroll(card, 64, 900)).toBeNull();
    expect(foldScroll(card, 64, 1000)).toBeNull();
    expect(foldScroll(card, 400, 1200)).toBeNull();
    expect(foldScroll(card, 480, 1500)).toBeNull();
  });
});
