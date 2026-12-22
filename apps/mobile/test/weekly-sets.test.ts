import type { MuscleGroup } from "@leve/core";
import { act, createElement } from "react";
import { Text } from "react-native";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetDevicePreferences } from "../src/data/device-preference-store.ts";
import type { WeeklyRow, WeeklySpan } from "../src/model/muscle-weeks.ts";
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
vi.mock("../src/ui/icons.tsx", () => ({ ChevronIcon: "Chevron" }));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Path: "Path" }));

const PREFERENCES = "document/leve-device-preferences.json";
const day = (date: number, hour = 12) => new Date(2026, 11, date, hour).getTime();
const row = (group: MuscleGroup, sets: number, usual: number | null, days = 7): WeeklyRow => ({
  group,
  sets,
  usual,
  expected: usual === null ? null : (usual * days) / 7,
});
/** This week on its third day, against the four before it. */
const WEEK: WeeklySpan = {
  weeks: 1,
  days: 3,
  window: 4,
  used: 4,
  rows: [
    row("chest", 9, 14, 3),
    row("quadriceps", 4, 1.5, 3),
    row("triceps", 3, 3, 3),
    row("lats", 2, 8, 3),
    row("biceps", 0, 2, 3),
    row("hamstrings", 0, 1, 3),
    row("calves", 0, 0.5, 3),
  ],
};
/** Four weeks against the four before them. */
const MONTH: WeeklySpan = {
  weeks: 4,
  days: 3,
  window: 4,
  used: 4,
  rows: [row("lats", 4, 9), row("chest", 14.5, 12), row("calves", 3, 0), row("biceps", 6, 6)],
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

async function show(
  data: WeeklySpan,
  {
    aside = "This week",
    phrase = "this week",
    past = false,
    secondaries = true,
    today = day(9),
  } = {},
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(() => card?.unmount());
  await act(() => {
    card = create(createElement(WeeklySets, { data, aside, phrase, past, secondaries, today }));
  });
  if (!card) throw Error("Did not mount");
  return card.root;
}

const heading = (root: ReactTestInstance) =>
  root.findByType("Group" as never).props.action.props.aside;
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
  const root = await show(WEEK);
  expect(heading(root)).toBe("This week · vs 4-wk avg");
  const shown = rows(root);
  // The five that come first, in the order given: the biggest change is the model's to find.
  expect(shown.map((row) => line(row)[0])).toEqual([
    "Chest",
    "Quadriceps",
    "Triceps",
    "Lats",
    "Biceps",
  ]);
  // 14 a week is 6 by Wednesday, so 9 is 3 ahead; the bars end at chest's 14.
  const [chest, , , lats, biceps] = shown as [
    ReactTestInstance,
    unknown,
    unknown,
    ReactTestInstance,
    ReactTestInstance,
  ];
  expect(line(chest)).toEqual(["Chest", "9.0", "+3.0"]);
  expect(width(chest, "sets")).toBe(`${(9 / 14) * 100}%`);
  expect(width(chest, "pace")).toBe(`${(6 / 14) * 100}%`);
  expect(line(lats)).toEqual(["Lats", "2.0", "−1.4"]);
  expect(line(biceps)).toEqual(["Biceps", "–", "−0.9"]);
  expect(chest.props.accessibilityLabel).toBe(
    "Chest: 9 sets so far, 3 sets over where 14 sets a week in the 4 weeks before puts you by today",
  );
  // The ⓘ draws each mark beside what it means; the figure compares with the shading midweek.
  const key = await about(root);
  expect(key.marks).toEqual([
    "The week so far",
    "Where your 4-week average puts you by Wednesday",
    "Your average week over the 4 weeks before",
    "The week against the shading",
  ]);
  expect(key.shown).toEqual(["sets", "pace", "average", { figure: "+2.0" }]);
  expect(key.paragraphs).toBe(
    "The average is over the 4 weeks before. Weeks without training count as zero. The muscles that changed most come first. Secondary muscles count half. Untick Count secondary muscles on the muscle card to leave them out. Cardio, full body and unknown muscles aren't counted.",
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
  expect(rows(await show(WEEK))).toHaveLength(7);
});

it("compares a week that is over with a whole average week, without shading", async () => {
  const root = await show({ ...WEEK, days: 7, rows: [row("chest", 9, 14)] });
  const chest = rows(root)[0] as ReactTestInstance;
  expect(line(chest)).toEqual(["Chest", "9.0", "−5.0"]);
  expect(width(chest, "pace")).toBeUndefined();
  expect(chest.props.accessibilityLabel).toBe(
    "Chest: 9 sets, 5 sets under 14 sets a week in the 4 weeks before",
  );
  // No shading, so the key leaves it out and the figure compares with the tick.
  expect((await about(root)).marks).toEqual([
    "The week",
    "Your average week over the 4 weeks before",
    "The week against your average week",
  ]);
});

it("compares a longer span a week at a time with the one before it", async () => {
  const root = await show(MONTH, { aside: "Last 4 weeks" });
  expect(heading(root)).toBe("Last 4 weeks · vs before");
  expect(rows(root).map(line)).toEqual([
    ["Lats", "4.0", "−5.0"],
    ["Chest", "14.5", "+2.5"],
    ["Calves", "3.0", "+3.0"],
    ["Biceps", "6.0", "±0"],
  ]);
  // The week under way is a small part of the span, so nothing is shaded.
  expect(width(rows(root)[0] as ReactTestInstance, "pace")).toBeUndefined();
  expect(rows(root).map((r) => r.props.accessibilityLabel)).toEqual([
    "Lats: 4 sets a week over 4 weeks, 5 sets under 9 sets a week in the 4 weeks before",
    "Chest: 14.5 sets a week over 4 weeks, 2.5 sets over 12 sets a week in the 4 weeks before",
    "Calves: 3 sets a week over 4 weeks, none in the 4 weeks before",
    "Biceps: 6 sets a week over 4 weeks, level with 6 sets a week in the 4 weeks before",
  ]);
  // Four muscles or fewer than six: nothing to open.
  expect(
    root.findAll(
      (node) => node.type === ("Tap" as never) && node.props.accessibilityRole === "button",
    ),
  ).toHaveLength(0);
  const key = await about(root);
  expect(key.marks).toEqual([
    "Sets a week over these 4 weeks",
    "Sets a week over the 4 weeks before",
    "These 4 weeks against the ones before",
  ]);
  expect(key.paragraphs).toMatch(
    /^Sets are per week, compared with the 4 weeks before\. The week under way counts for the days/,
  );
  // Nothing is under way in a span that is over.
  const over = await about(await show({ ...MONTH, days: 7 }));
  expect(over.paragraphs).not.toMatch(/under way/);
  // An earlier span is named by its dates alone.
  const earlier = await show(MONTH, { aside: "26 Oct – 22 Nov", past: true });
  expect(heading(earlier)).toBe("26 Oct – 22 Nov");
});

it("shows only the bars, without a comparison, until there is training before the span", async () => {
  const fresh: WeeklySpan = { ...WEEK, used: 0, rows: [row("chest", 9, null)] };
  const root = await show(fresh, { secondaries: false });
  expect(heading(root)).toBe("This week");
  const chest = rows(root)[0] as ReactTestInstance;
  expect(line(chest)).toEqual(["Chest", "9.0", ""]);
  expect(width(chest, "pace")).toBeUndefined();
  expect(chest.props.accessibilityLabel).toBe(
    "Chest: 9 sets so far, nothing earlier to compare with",
  );
  const key = await about(root);
  expect(key.marks).toEqual(["The week so far"]);
  expect(key.paragraphs).toBe(
    "There is no training before this to compare with yet. Only primary muscles count. Tick Count secondary muscles on the muscle card to give secondary ones half. Cardio, full body and unknown muscles aren't counted.",
  );
});

it("says how much of the time before the comparison has to go on", async () => {
  const key = await about(await show({ ...MONTH, used: 3 }));
  expect(key.paragraphs).toMatch(
    /count as zero\. Your history starts 3 weeks before, so only those count\. The muscles/,
  );
  const one = await about(await show({ ...MONTH, used: 1 }));
  expect(one.paragraphs).toMatch(/Your history starts 1 week before, so only that week counts\./);
});

it("keeps its place with a line when there were no sets", async () => {
  const root = await show(
    { ...MONTH, rows: [] },
    { aside: "Last 4 weeks", phrase: "in the last 4 weeks" },
  );
  expect(heading(root)).toBe("Last 4 weeks");
  expect(root.findAllByType(Text).map((n) => [n.props.children].flat().join(""))).toEqual([
    "No muscle sets in the last 4 weeks.",
  ]);
});
