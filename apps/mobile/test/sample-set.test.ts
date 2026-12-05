import { expect, it } from "vitest";
import { sampleRoutineLine, sampleSetRows } from "../src/ui/live/sample-set.ts";

const texts = (row: ReturnType<typeof sampleSetRows>[number]) => ({
  previous: row.previous,
  from: row.from,
  values: row.cells.map((cell) => cell.text),
  targets: row.cells.map((cell) => cell.target),
});

it("shows the routine's start the first time, and last time from any workout once logged", () => {
  const [first, logged] = sampleSetRows({
    previousValues: "any_workout",
    showTargets: true,
    unit: "kg",
  });
  expect(first?.label).toBe("First time");
  expect(first && texts(first)).toEqual({
    previous: "–",
    from: null,
    values: ["60", "8"],
    targets: ["60", "8–10"],
  });
  // The routine's weight is no longer hinted once last time has a weight; the rep goal stays.
  expect(logged?.label).toBe("Once logged");
  expect(logged && texts(logged)).toEqual({
    previous: "62.5 × 8",
    from: "Upper day · Thu",
    values: ["62.5", "8"],
    targets: [null, "8–10"],
  });
});

it("takes last time from the same routine when Previous values asks for it", () => {
  const [first, logged] = sampleSetRows({
    previousValues: "same_routine",
    showTargets: true,
    unit: "kg",
  });
  expect(first?.previous).toBe("–");
  expect(logged && texts(logged)).toEqual({
    previous: "60 × 10",
    from: "Push day · Mon",
    values: ["60", "10"],
    targets: [null, "8–10"],
  });
});

it("shows no goals under the values with Show targets off, and keeps the suggestions", () => {
  const rows = sampleSetRows({ previousValues: "any_workout", showTargets: false, unit: "kg" });
  expect(rows.map((row) => row.cells.map((cell) => cell.target))).toEqual([
    [null, null],
    [null, null],
  ]);
  expect(rows.map((row) => row.cells.map((cell) => cell.text))).toEqual([
    ["60", "8"],
    ["62.5", "8"],
  ]);
});

it("draws the sample in pounds when weight reads in lbs", () => {
  const [first, logged] = sampleSetRows({
    previousValues: "any_workout",
    showTargets: true,
    unit: "lbs",
  });
  expect(first?.cells[0]?.text).toBe("132.3");
  expect(first?.cells[0]?.target).toBe("132.3");
  expect(logged?.previous).toBe("137.8 × 8");
  expect(sampleRoutineLine("lbs")).toBe("132.3 lbs × 8–10");
  expect(sampleRoutineLine("kg")).toBe("60 kg × 8–10");
});
