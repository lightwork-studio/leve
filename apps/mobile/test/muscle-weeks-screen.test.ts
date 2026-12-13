import { act, createElement, type ReactNode } from "react";
import { Text } from "react-native";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import MuscleWeeksScreen from "../app/muscle/[group].tsx";
import type { MuscleTargets } from "../src/model/muscle-map.ts";
import type { ExerciseHistory } from "../src/model/progress.ts";
import { WeekBars } from "../src/ui/week-bars.tsx";

type Item = { start: number; sets: number; current: boolean };

vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  FlatList: ({
    data,
    renderItem,
    keyExtractor,
    ListHeaderComponent,
    ListEmptyComponent,
    ListFooterComponent,
  }: {
    data: Item[];
    renderItem: (args: { item: Item; index: number }) => ReactNode;
    keyExtractor: (item: Item) => string;
    ListHeaderComponent: ReactNode;
    ListEmptyComponent: ReactNode;
    ListFooterComponent: ReactNode;
  }) =>
    createElement(
      "List",
      null,
      ListHeaderComponent,
      data.length
        ? data.map((item, index) =>
            createElement("Row", { key: keyExtractor(item) }, renderItem({ item, index })),
          )
        : ListEmptyComponent,
      ListFooterComponent,
    ),
  View: "View",
  Text: "Text",
  StyleSheet: {
    create: (s: object) => s,
    flatten: (s: object[]) => Object.assign({}, ...s.filter(Boolean)),
  },
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
let params: { group: string; secondaries?: string } = { group: "chest" };
vi.mock("expo-router", () => ({ useLocalSearchParams: () => params, Link: "Link" }));
vi.mock("../src/ui/back-link.tsx", () => ({ BackLink: "Back" }));
vi.mock("../src/ui/screen.tsx", () => ({ TabTitle: "Title" }));
vi.mock("../src/ui/empty-state.tsx", () => ({ EmptyState: "Empty" }));
vi.mock("../src/ui/chart-controls.tsx", () => ({ ChartTabs: "Tabs" }));
vi.mock("../src/ui/icons.tsx", () => ({ ChevronIcon: "Chevron" }));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/about-sheet.tsx", () => ({ AboutSheet: "About" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Path: "Path" }));

// Wednesday 2 December 2026; with Monday weeks, this week began on 30 November.
const NOW = new Date(2026, 11, 2, 12).getTime();
vi.mock("../src/ui/use-now.ts", () => ({ useToday: () => NOW }));

const at = (month: number, day: number) => new Date(2026, month, day, 12).getTime();
const session = (time: number, counted: number) =>
  ({ time, counted }) as unknown as ExerciseHistory["sessions"][number];
const bench = {
  exerciseId: "bench",
  name: "Bench Press",
  // This week, last week, and three weeks back, which is also the first workout.
  sessions: [session(at(11, 1), 3), session(at(10, 24), 4), session(at(10, 9), 6)],
} as unknown as ExerciseHistory;
const TARGETS: Record<string, MuscleTargets> = {
  bench: { primaryMuscles: ["chest"], secondaryMuscles: ["triceps"] },
};
vi.mock("../src/data/queries.ts", () => ({
  useProgress: () => ({
    settings: { firstWeekday: 1 },
    index: { exercises: [bench], workouts: [{ time: at(10, 9) }] },
    muscleTargets: (id: string) => TARGETS[id],
  }),
}));

let screen: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(() => screen?.unmount());
  screen = undefined;
  vi.unstubAllGlobals();
});

async function open(next: typeof params) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  params = next;
  await act(() => {
    screen = create(createElement(MuscleWeeksScreen));
  });
  if (!screen) throw Error("Did not mount");
  return screen.root;
}
/** A text's words, with any text nested in it (such as a unit after a number). */
const words = (children: unknown): string =>
  Array.isArray(children)
    ? children.map(words).join("")
    : typeof children === "string" || typeof children === "number"
      ? String(children)
      : children && typeof children === "object" && "props" in children
        ? words((children as { props: { children?: unknown } }).props.children)
        : "";
const texts = (root: ReactTestInstance) =>
  root.findAllByType(Text).map((n) => words(n.props.children));

it("averages a muscle's full weeks, counting weeks off as zero, and lists each week newest first", async () => {
  const root = await open({ group: "chest" });
  expect(root.findByType("Title" as never).props).toMatchObject({
    title: "Chest",
    eyebrow: "Weekly sets",
  });
  // Three full weeks of history so far: (6 + 0 + 4) ÷ 3.
  expect(texts(root)).toContain("Average · last 3 of 13 weeks");
  expect(texts(root)).toContain("3.3 sets / week");
  expect(texts(root)).toContain("This week so far · 3.0");
  const rows = root
    .findAllByType("Row" as never)
    .map((row) => row.findByProps({ accessible: true }).props.accessibilityLabel);
  expect(rows).toEqual([
    "This week so far: 3 sets",
    "23–29 Nov: 4 sets",
    "16–22 Nov: 0 sets",
    "9–15 Nov: 6 sets",
  ]);
  // The weeks before the first workout are left blank, not drawn as zero.
  const bars = root.findByType(WeekBars).props;
  expect(bars.values).toHaveLength(13);
  expect(bars.values.slice(-3)).toEqual([6, 0, 4]);
  expect(bars.history).toBe(3);
  expect(bars.average).toBeCloseTo(10 / 3);
  // A year shows 52 bars, with the same three weeks to average.
  await act(() => root.findByType("Tabs" as never).props.onChange("52"));
  expect(root.findByType(WeekBars).props.values).toHaveLength(52);
  expect(texts(root)).toContain("Average · last 3 of 52 weeks");
});

it("counts secondary muscles only when the Progress tick did", async () => {
  const half = await open({ group: "triceps", secondaries: "1" });
  expect(texts(half)).toContain("1.7 sets / week");
  await act(() => screen?.unmount());
  const none = await open({ group: "triceps", secondaries: "0" });
  expect(texts(none)).toContain("0.0 sets / week");
  expect(texts(none).join(" ")).toMatch(/primary muscles only/);
  // Untrained, it still charts a zero for each week rather than nothing.
  const bars = none.findByType(WeekBars).props;
  expect(bars.values).toEqual(new Array(13).fill(0));
  expect(bars.starts).toHaveLength(13);
});

it("says a muscle isn't tracked for cardio or an unknown name", async () => {
  for (const group of ["cardio", "not-a-muscle"]) {
    const root = await open({ group });
    expect(root.findAllByType("Empty" as never)).toHaveLength(1);
    expect(root.findAllByType(WeekBars)).toHaveLength(0);
    await act(() => screen?.unmount());
    screen = undefined;
  }
});
