import { expect, it } from "vitest";
import { reviewDifferences } from "../src/ui/review-differences.ts";

const exercise = (id: string, name: string, supersetId: number | null) => ({
  id,
  exerciseId: `${id}-exercise`,
  exerciseName: name,
  supersetId,
  restSeconds: 90,
});
const routine = (exercises: ReturnType<typeof exercise>[]) => ({ title: "Push", exercises });

it("compares who a routine's exercises do supersets with, never the supersets' random numbers", () => {
  const here = routine([
    exercise("x1", "Bench Press", 3),
    exercise("x2", "Row", null),
    exercise("x3", "Curl", 3),
  ]);
  const there = routine([
    exercise("x1", "Bench Press", 734),
    exercise("x2", "Row", 734),
    exercise("x3", "Curl", null),
  ]);
  expect(reviewDifferences(here, there)).toEqual([
    { path: "Exercise 1 · Superset", local: "With Curl", remote: "With Row" },
    { path: "Exercise 2 · Superset", local: "None", remote: "With Bench Press" },
    { path: "Exercise 3 · Superset", local: "With Bench Press", remote: "None" },
  ]);
});

it("shows no number when the same exercises share a superset under another number", () => {
  const here = routine([exercise("x1", "Bench Press", 0), exercise("x2", "Row", 0)]);
  const there = routine([exercise("x1", "Bench Press", 512), exercise("x2", "Row", 512)]);
  // Nothing else differs: who each renumbered exercise is with, on both sides.
  expect(reviewDifferences(here, there)).toEqual([
    { path: "Exercise 1 · Superset", local: "With Row", remote: "With Row" },
    { path: "Exercise 2 · Superset", local: "With Bench Press", remote: "With Bench Press" },
  ]);
  // Beside a real difference, the renumbering is left out.
  expect(reviewDifferences({ ...here, title: "Pull" }, there)).toEqual([
    { path: "Name", local: '"Pull"', remote: '"Push"' },
  ]);
  // A lone number is no superset, as none is: said as such rather than leaving the review blank.
  expect(
    reviewDifferences(
      routine([exercise("x1", "Bench Press", 4)]),
      routine([exercise("x1", "Bench Press", null)]),
    ),
  ).toEqual([{ path: "Exercise 1 · Superset", local: "None", remote: "None" }]);
});
