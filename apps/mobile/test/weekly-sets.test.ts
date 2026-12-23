import type { MuscleGroup } from "@leve/core";
import { act, createElement } from "react";
import { Text } from "react-native";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetDevicePreferences } from "../src/data/device-preference-store.ts";
import type { MuscleWeeks } from "../src/model/muscle-weeks.ts";
import { WeeklySets } from "../src/ui/weekly-sets.tsx";
import { files } from "./support/expo-file-system.ts";

vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  View: "View",
  Text: "Text",
  StyleSheet: {
    create: (s: object) => s,
    flatten: (s: object[]) => Object.assign({}, ...s.filter(Boolean)),
  },
}));
vi.mock("expo-router", () => ({ Link: "Link" }));
vi.mock("../src/ui/chart-controls.tsx", () => ({ Segmented: "Segmented" }));
vi.mock("../src/ui/icons.tsx", () => ({ ChevronIcon: "Chevron" }));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Path: "Path" }));

const PREFERENCES = "document/leve-device-preferences.json";
const day = (date: number, hour = 12) => new Date(2026, 11, date, hour).getTime();
// With Monday weeks, this week began on Monday 7 December 2026.
const MONDAY = day(7, 0);

/** A year of full weeks: `older` sets a week, then `recent` for each of the last four. */
const weeks = (older: number, recent = older) => [
  ...new Array<number>(48).fill(older),
  ...new Array<number>(4).fill(recent),
];
const DATA: MuscleWeeks = {
  starts: Array.from({ length: 52 }, (_, i) => new Date(2026, 11, 7 - 7 * (52 - i)).getTime()),
  current: MONDAY,
  history: 52,
  muscles: new Map<MuscleGroup, { weeks: number[]; current: number }>([
    ["chest", { weeks: weeks(14), current: 9 }],
    // Eight sets a week lately, four before: 8 over 4 weeks, 68 ÷ 13 over 13.
    ["lats", { weeks: weeks(4, 8), current: 2 }],
    ["triceps", { weeks: weeks(3), current: 3 }],
    ["biceps", { weeks: weeks(2), current: 0 }],
    ["quadriceps", { weeks: weeks(1.5), current: 4 }],
    ["hamstrings", { weeks: weeks(1), current: 0 }],
    ["calves", { weeks: weeks(0.5), current: 0 }],
  ]),
};

let card: ReactTestRenderer | undefined;
beforeEach(() => {
  files.clear();
  forgetDevicePreferences();
});
afterEach(async () => {
  await act(() => card?.unmount());
  card = undefined;
  vi.unstubAllGlobals();
});

async function show(today: number) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(() => card?.unmount());
  await act(() => {
    card = create(createElement(WeeklySets, { data: DATA, secondaries: true, today }));
  });
  if (!card) throw Error("Did not mount");
  return card.root;
}

const rows = (root: ReactTestInstance) =>
  root.findAll((node) => node.type === ("Tap" as never) && node.props.accessibilityRole === "link");
const more = (root: ReactTestInstance) =>
  root.find((node) => node.type === ("Tap" as never) && node.props.accessibilityRole === "button");
/** A row's name, this week's figure and its difference, as they read on screen. */
const line = (row: ReactTestInstance) =>
  row.findAllByType(Text).map((text) => [text.props.children].flat().join(""));
const width = (row: ReactTestInstance, id: string) =>
  row.findAll((node) => node.props.testID === id)[0]?.props.style.at(-1).width;
/** Opens the ⓘ by the label and returns the sheet's key and paragraphs. */
async function about(root: ReactTestInstance) {
  const group = root.findByType("Group" as never);
  expect(group.props.footnote).toBeUndefined();
  await act(() => group.props.action.props.onPress());
  const sheet = root.findByType("About" as never).props;
  return {
    marks: (sheet.marks as { mark: unknown; text: string }[]).map((item) => item.text),
    shown: (sheet.marks as { mark: unknown }[]).map((item) => item.mark),
    paragraphs: (sheet.paragraphs as string[]).join(" "),
    close: () => act(() => sheet.onClose()),
  };
}
const stored = () => JSON.parse(files.get(PREFERENCES) ?? "{}");

vi.mock("../src/ui/group.tsx", () => ({ Group: "Group", InfoAside: "InfoAside" }));
vi.mock("../src/ui/about-sheet.tsx", () => ({ AboutSheet: "About" }));

it("compares a week under way with where the average would be by today, top five first", async () => {
  // Wednesday: three days of the week have begun.
  const root = await show(day(9));
  const shown = rows(root);
  expect(shown.map((row) => line(row)[0])).toEqual([
    "Chest",
    "Lats",
    "Triceps",
    "Biceps",
    "Quadriceps",
  ]);
  // 14 a week is 6 by Wednesday, so 9 is 3 ahead; the bars end at chest's 14.
  expect(line(shown[0] as ReactTestInstance)).toEqual(["Chest", "9.0", "+3.0"]);
  expect(width(shown[0] as ReactTestInstance, "sets")).toBe(`${(9 / 14) * 100}%`);
  expect(width(shown[0] as ReactTestInstance, "pace")).toBe(`${(6 / 14) * 100}%`);
  expect(line(shown[1] as ReactTestInstance)).toEqual(["Lats", "2.0", "−0.2"]);
  expect(line(shown[3] as ReactTestInstance)).toEqual(["Biceps", "–", "−0.9"]);
  expect(shown[0]?.props.accessibilityLabel).toBe(
    "Chest: 9 sets this week so far, 3 sets over where your 13-week average of 14 sets a week puts you by today",
  );
  // The ⓘ draws each mark beside what it means; the figure compares with the shading midweek.
  const key = await about(root);
  expect(key.marks).toEqual([
    "This week so far",
    "Where your 13-week average puts you by Wednesday",
    "Your average week over the last 13 weeks",
    "This week against the shading",
  ]);
  expect(key.shown).toEqual(["sets", "pace", "average", { figure: "+2.0" }]);
  expect(key.paragraphs).toBe(
    "Averages are per full calendar week, without this one. Weeks without training count as zero. Secondary muscles count half. Untick Count secondary muscles on the muscle card to leave them out. Cardio, full body and unknown muscles aren't counted.",
  );
  await key.close();
  expect(root.findAllByType("About" as never)).toHaveLength(0);

  // The rest open below, and stay open on this phone.
  expect(more(root).props.accessibilityLabel).toBe("Show all 7 muscles");
  await act(() => more(root).props.onPress());
  expect(rows(root)).toHaveLength(7);
  expect(more(root).props.accessibilityLabel).toBe("Show the top 5 muscles only");
  expect(stored()).toMatchObject({ weeklySetsOpen: true });
  forgetDevicePreferences();
  expect(rows(await show(day(9)))).toHaveLength(7);
});

it("compares with the chosen window, kept on this phone", async () => {
  const root = await show(day(9));
  await act(() => root.findByType("Segmented" as never).props.onChange("4"));
  // Eight a week over the last four is about 3.4 by Wednesday.
  expect(line(rows(root)[1] as ReactTestInstance)).toEqual(["Lats", "2.0", "−1.4"]);
  expect(stored()).toMatchObject({ weeklySetsWindow: "4" });
  forgetDevicePreferences();
  const again = await show(day(9));
  expect(again.findByType("Segmented" as never).props.value).toBe("4");
  expect(line(rows(again)[1] as ReactTestInstance)).toEqual(["Lats", "2.0", "−1.4"]);
});

it("compares the week's last day with a whole average week, without shading", async () => {
  const root = await show(day(13, 20));
  const chest = rows(root)[0] as ReactTestInstance;
  expect(line(chest)).toEqual(["Chest", "9.0", "−5.0"]);
  expect(width(chest, "pace")).toBeUndefined();
  expect(chest.props.accessibilityLabel).toBe(
    "Chest: 9 sets this week, 5 sets under your 13-week average of 14 sets a week",
  );
  // No shading on the last day, so the key leaves it out and the figure compares with the tick.
  const key = await about(root);
  expect(key.marks).toEqual([
    "This week",
    "Your average week over the last 13 weeks",
    "This week against your average week",
  ]);
});

it("lists every muscle without a button when there are five or fewer", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const few = { ...DATA, muscles: new Map([...DATA.muscles].slice(0, 5)) };
  await act(() => {
    card = create(createElement(WeeklySets, { data: few, secondaries: true, today: day(9) }));
  });
  const root = (card as ReactTestRenderer).root;
  expect(rows(root)).toHaveLength(5);
  expect(
    root.findAll(
      (node) => node.type === ("Tap" as never) && node.props.accessibilityRole === "button",
    ),
  ).toHaveLength(0);
});

it("keys only the bar until there is a full week to average", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const fresh = { ...DATA, history: 0 };
  await act(() => {
    card = create(createElement(WeeklySets, { data: fresh, secondaries: false, today: day(9) }));
  });
  const key = await about((card as ReactTestRenderer).root);
  expect(key.marks).toEqual(["This week so far"]);
  expect(key.paragraphs).toBe(
    "Averages start once your first week of training is over. Only primary muscles count. Tick Count secondary muscles on the muscle card to give secondary ones half. Cardio, full body and unknown muscles aren't counted.",
  );
});

it("says how many weeks the averages use while there are fewer than a year", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const young = { ...DATA, history: 3 };
  await act(() => {
    card = create(createElement(WeeklySets, { data: young, secondaries: true, today: day(9) }));
  });
  const key = await about((card as ReactTestRenderer).root);
  expect(key.paragraphs).toMatch(
    /count as zero\. You have 3 full weeks of history, so averages over more weeks use those 3\. Secondary/,
  );
});
