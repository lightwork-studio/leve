import { createElement } from "react";
import { expect, it } from "vitest";
import { sameData } from "../src/ui/same-data.ts";

it("finds a set read afresh the same as before", () => {
  const read = () => ({
    id: "s1",
    content: { weightKg: 60, reps: 8, completedAt: null, type: "normal" },
    records: [{ metric: "weight", value: 60 }],
  });
  expect(sameData(read(), read())).toBe(true);
  expect(sameData([1, "a", null, undefined], [1, "a", null, undefined])).toBe(true);
  expect(sameData(Number.NaN, Number.NaN)).toBe(true);
});

it("tells a changed value apart, however deep", () => {
  const set = { id: "s1", content: { weightKg: 60, reps: 8, completedAt: null as string | null } };
  const logged = { ...set, content: { ...set.content, completedAt: "2026-12-05T18:00:00Z" } };
  expect(sameData(set, logged)).toBe(false);
  expect(sameData([1, 2], [1, 2, 3])).toBe(false);
  expect(sameData({ a: 1 }, { a: 1, b: undefined })).toBe(false);
  expect(sameData({ a: undefined }, { b: undefined })).toBe(false);
  expect(sameData([1], { 0: 1 })).toBe(false);
  expect(sameData(null, {})).toBe(false);
  expect(sameData(0, -0)).toBe(false);
});

it("treats what isn't plain data as different unless it is the same value", () => {
  const onPress = () => {};
  expect(sameData({ onPress }, { onPress })).toBe(true);
  expect(sameData({ onPress }, { onPress: () => {} })).toBe(false);
  expect(sameData(new Map([[1, 2]]), new Map([[1, 2]]))).toBe(false);
  expect(sameData(new Date(0), new Date(0))).toBe(false);
  // Elements look like plain objects but carry handlers and owners: never compared field by field.
  expect(sameData(createElement("View"), createElement("View"))).toBe(false);
});
