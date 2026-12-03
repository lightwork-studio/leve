import { expect, it } from "vitest";
import { type DropZone, dropZone } from "../src/model/routine-drop.ts";

// An open folder of three 80-point rows under a 44-point header, a gap, then two closed folders.
const zones: DropZone[] = [
  {
    key: "home",
    top: 0,
    bottom: 340,
    count: 3,
    rows: [
      { top: 44, height: 80 },
      { top: 124, height: 80 },
      { top: 204, height: 80 },
    ],
  },
  { key: "gym", top: 352, bottom: 410, count: 5 },
  { key: "unfiled", top: 410, bottom: 468, count: 2 },
];

it("lands between the rows of an open folder whose middles it has passed", () => {
  expect(dropZone(zones, 20, 12)).toEqual({ key: "home", place: 0 });
  expect(dropZone(zones, 170, 12)).toEqual({ key: "home", place: 2 });
  // Over the Add routine row, after the last one.
  expect(dropZone(zones, 320, 12)).toEqual({ key: "home", place: 3 });
});

it("lands at the end of a closed folder, and in the gap for the nearer group", () => {
  expect(dropZone(zones, 380, 12)).toEqual({ key: "gym", place: 5 });
  expect(dropZone(zones, 430, 12)).toEqual({ key: "unfiled", place: 2 });
  expect(dropZone(zones, 343, 12)).toEqual({ key: "home", place: 3 });
  expect(dropZone(zones, 349, 12)).toEqual({ key: "gym", place: 5 });
});

it("lands nowhere beyond the groups", () => {
  expect(dropZone(zones, -20, 12)).toBeNull();
  expect(dropZone(zones, 500, 12)).toBeNull();
  expect(dropZone([], 100, 12)).toBeNull();
});
