import { act, createElement as h } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import type { WeekBar as Week, WeekBarDay } from "../src/model/week-bar.ts";

vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  View: "View",
  Text: "Text",
  StyleSheet: { create: (s: object) => s },
}));
// Styles are worked out at once from the fold's current value, as if every move were instant.
vi.mock("react-native-reanimated", () => ({
  default: { View: "AnimatedView" },
  useAnimatedStyle: (style: () => object) => style(),
  useReducedMotion: () => true,
  useSharedValue: (value: number) => ({ value }),
  withTiming: (value: number) => value,
}));
vi.mock("../src/ui/motion.ts", () => ({ easeOut: null }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 40 }) }));
vi.mock("react-native-svg", () => ({
  default: "Svg",
  Circle: "Circle",
  Line: "Line",
  Polyline: "Polyline",
}));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/record-mark.tsx", () => ({ RecordMark: "RecordMark" }));
vi.mock("../src/ui/haptics.ts", () => ({ haptic: { select: vi.fn() } }));

const { WeekBar } = await import("../src/ui/week-bar.tsx");

// Monday 9 to Sunday 15 November 2026, on Thursday the 12th.
const start = new Date(2026, 10, 9).getTime();
const day = (i: number, over: Partial<WeekBarDay> = {}): WeekBarDay => {
  const date = new Date(2026, 10, 9 + i);
  const name = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][i];
  return {
    start: date.getTime(),
    date: date.getDate(),
    letter: (name as string).slice(0, 1),
    name: name as string,
    today: i === 3,
    future: i > 3,
    workouts: [],
    strength: null,
    habit: [false, false, false, false],
    ...over,
  };
};
const workout = (id: string, title: string, monogram: string, records = 0) => ({
  id,
  title,
  monogram,
  records,
});
const week: Week = {
  start,
  days: [
    day(0, {
      workouts: [workout("a", "Upper Body A", "UA", 2)],
      habit: [true, true, true, true],
      strength: { percent: 4.4, lifts: 3 },
    }),
    // The first Full Body session, so there are no comparable lifts.
    day(1, { workouts: [workout("d", "Full Body", "FB")] }),
    day(2, {
      workouts: [workout("b", "Lower Body", "LB"), workout("c", "Evening Run", "ER")],
      habit: [false, true, false, true],
      strength: { percent: -1, lifts: 1 },
    }),
    day(3),
    day(4),
    day(5),
    day(6),
  ],
};

/** Whether a node is the stand-in element of this name (the mocks draw strings). */
const isType = (node: { type: unknown }, name: string) => node.type === name;

const text = (node: ReactTestRenderer["root"]) =>
  node
    .findAll((n) => isType(n, "Text"))
    .filter((n) => !(n.parent && isType(n.parent, "Text")))
    .map((n) =>
      n.children
        .map((c) => (typeof c === "string" ? c : (c as { children: string[] }).children.join("")))
        .join(""),
    );

it("names the week on top, keeps the frame on every tab, and changes only the marks", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let tree: ReactTestRenderer | undefined;
  try {
    await act(() => {
      tree = create(h(WeekBar, { week, mode: "train", action: h("settings") }));
    });
    const root = (tree as ReactTestRenderer).root;
    const head = () => text(root)[0];
    expect(head()).toBe("This week · 9–15 Nov");
    expect(root.findAllByType("settings" as never)).toHaveLength(1);
    // Train: a monogram per workout, a record mark on the day that set records.
    expect(text(root).slice(1)).toEqual([
      "M",
      "9",
      "UA",
      "T",
      "10",
      "FB",
      "W",
      "11",
      "LB·ER",
      "T",
      "12",
      "F",
      "13",
      "S",
      "14",
      "S",
      "15",
    ]);
    expect(root.findAllByType("RecordMark" as never)).toHaveLength(1);
    const days = root.findAll((n) => n.props.accessibilityLabel?.match(/^\w+day \d+/));
    expect(days.map((d) => d.props.accessibilityLabel)).toEqual([
      "Monday 9, Upper Body A, 2 records",
      "Tuesday 10, Full Body",
      "Wednesday 11, Lower Body, Evening Run",
      "Thursday 12, today, no workout",
      "Friday 13",
      "Saturday 14",
      "Sunday 15",
    ]);

    // Tapping a trained day names its workouts on top; tapping it again goes back to the week.
    const wednesday = root.find(
      (n) => isType(n, "Tap") && n.props.accessibilityLabel?.startsWith("Wednesday"),
    );
    await act(() => wednesday.props.onPress());
    expect(head()).toBe("Wed 11 · Lower Body + Evening Run");
    expect(wednesday.props.accessibilityState).toEqual({ selected: true });
    await act(() => wednesday.props.onPress());
    expect(head()).toBe("This week · 9–15 Nov");
    // A day without a workout has nothing to name, so it isn't a button.
    expect(root.findAll((n) => isType(n, "Tap"))).toHaveLength(3);

    // History: the weeks before and this one, a mark each, under every date.
    await act(() => tree?.update(h(WeekBar, { week, mode: "history", action: null })));
    expect(root.findAllByType("settings" as never)).toHaveLength(0);
    expect(text(root).slice(1)).toEqual([
      "M",
      "9",
      "T",
      "10",
      "W",
      "11",
      "T",
      "12",
      "F",
      "13",
      "S",
      "14",
      "S",
      "15",
    ]);
    const labels = () =>
      root
        .findAll((n) => n.props.accessibilityLabel?.match(/^\w+day \d+/))
        .map((d) => d.props.accessibilityLabel);
    expect(labels()).toEqual([
      "Monday 9, trained, trained 4 of the 4 weeks before",
      "Tuesday 10, trained, trained 0 of the 4 weeks before",
      "Wednesday 11, trained, trained 2 of the 4 weeks before",
      "Thursday 12, today, not trained, trained 0 of the 4 weeks before",
      "Friday 13, trained 0 of the 4 weeks before",
      "Saturday 14, trained 0 of the 4 weeks before",
      "Sunday 15, trained 0 of the 4 weeks before",
    ]);

    // Progress: only comparable workout days have a dot or can be picked.
    await act(() => tree?.update(h(WeekBar, { week, mode: "progress", action: null })));
    const chartRow = root.find(
      (n) => isType(n, "AnimatedView") && "accessibilityElementsHidden" in n.props,
    );
    await act(() =>
      chartRow.props.onLayout({ nativeEvent: { layout: { width: 330, height: 48 } } }),
    );
    expect(text(root)[1]).toBe("Strength −1%");
    expect(labels().slice(0, 3)).toEqual([
      "Monday 9, estimated strength up 4.4% since last time, 3 lifts",
      "Tuesday 10, no comparable lifts",
      "Wednesday 11, estimated strength down 1% since last time, 1 lift",
    ]);
    expect(head()).toBe("This week · 9–15 Nov");
    const dots = () => root.findAll((n) => isType(n, "Circle"));
    expect(dots().map((d) => d.props.cx)).toEqual([21, 117]);
    expect(dots().map((d) => d.props.r)).toEqual([1.5, 2.5]);
    expect(root.findAll((n) => isType(n, "Tap"))).toHaveLength(2);
    const monday = root.find(
      (n) => isType(n, "Tap") && n.props.accessibilityLabel?.startsWith("Monday"),
    );
    await act(() => monday.props.onPress());
    expect(head()).toBe("Mon 9 · 3 lifts");
    expect(text(root)[1]).toBe("Strength +4.4%");
    expect(dots().map((d) => d.props.r)).toEqual([2.5, 1.5]);
    await act(() => monday.props.onPress());
    expect(head()).toBe("This week · 9–15 Nov");

    await act(() =>
      tree?.update(h(WeekBar, { week, mode: "progress", action: null, folded: true })),
    );
    const foldedDots = root.find(
      (n) => isType(n, "AnimatedView") && n.props["aria-hidden"] && !n.props.onLayout,
    );
    expect(
      foldedDots
        .findAll((n) => isType(n, "View"))
        .map((n) => {
          const style = Object.assign({}, ...n.props.style);
          return style.opacity !== 0;
        }),
    ).toEqual([true, false, true, false, false, false, false]);
  } finally {
    await act(() => tree?.unmount());
    vi.unstubAllGlobals();
  }
});

it("puts a status, such as sync's tag, in the line on top, just before the action", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let tree: ReactTestRenderer | undefined;
  try {
    await act(() => {
      tree = create(
        h(WeekBar, { week, mode: "train", action: h("settings"), status: h("sync-tag") }),
      );
    });
    const root = (tree as ReactTestRenderer).root;
    const tag = root.findByType("sync-tag" as never);
    const row = tag.parent;
    const order = (row?.children ?? []).map((c) => (typeof c === "string" ? c : c.type));
    expect(order.slice(-2)).toEqual(["sync-tag", "settings"]);
  } finally {
    await act(() => tree?.unmount());
  }
});

it("folds the days into the line on top, out of reach and out of the way of what scrolls under", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let tree: ReactTestRenderer | undefined;
  const onHeight = vi.fn();
  const bar = (folded: boolean) =>
    h(WeekBar, { week, mode: "train", action: null, folded, onHeight });
  try {
    await act(() => {
      tree = create(bar(false));
    });
    const root = (tree as ReactTestRenderer).root;
    const days = () =>
      root.find((n) => isType(n, "AnimatedView") && "accessibilityElementsHidden" in n.props);
    // The first animated view: the ground, holding the hairline.
    const ground = () =>
      root.find(
        (n) => isType(n, "AnimatedView") && n.children.length === 1 && n.parent?.props.onLayout,
      );
    // The dots: hidden from assistive tech always, and with no layout of their own to report.
    const dots = () =>
      root.find(
        (n) => isType(n, "AnimatedView") && n.props["aria-hidden"] === true && !n.props.onLayout,
      );
    const style = (node: ReturnType<typeof days>) =>
      Object.assign({}, ...[node.props.style].flat(2).filter(Boolean));
    const opacity = (node: ReturnType<typeof days>) => style(node).opacity;
    const shift = (node: ReturnType<typeof days>) => style(node).transform[0].translateY;

    // The bar reports its height, so the tabs can start their content under it.
    await act(() =>
      root
        .find((n) => isType(n, "View") && n.props.pointerEvents === "box-none")
        .props.onLayout({ nativeEvent: { layout: { height: 132 } } }),
    );
    await act(() => days().props.onLayout({ nativeEvent: { layout: { height: 34 } } }));
    // Folded, the days' height no longer covers the tab.
    expect(onHeight).toHaveBeenLastCalledWith(132, 98);

    // Open: the days are there to tap, the dots aren't shown, and the ground covers the days.
    expect(days().props.pointerEvents).toBe("box-none");
    expect(days().props.accessibilityElementsHidden).toBe(false);
    expect(opacity(days())).toBe(1);
    // Open, the dots aren't there at all, so the line has its whole width.
    expect(
      root.findAll(
        (n) => isType(n, "AnimatedView") && n.props["aria-hidden"] === true && !n.props.onLayout,
      ),
    ).toHaveLength(0);
    expect(shift(ground())).toBeCloseTo(0);

    // Folded: the days fade out of reach and of VoiceOver, the ground slides up by their height
    // so what scrolls under them shows, and a dot per day is left, filled where there was a workout.
    await act(() => tree?.update(bar(true)));
    expect(days().props.pointerEvents).toBe("none");
    expect(days().props.accessibilityElementsHidden).toBe(true);
    expect(days().props.importantForAccessibility).toBe("no-hide-descendants");
    // On the web, where only aria-hidden counts, and out of the keyboard's way too.
    expect(days().props["aria-hidden"]).toBe(true);
    const taps = root.findAll((n) => isType(n, "Tap"));
    expect(taps.every((n) => n.props.focusable === false && n.props.tabIndex === -1)).toBe(true);
    expect(opacity(days())).toBe(0);
    expect(opacity(dots())).toBe(1);
    expect(shift(ground())).toBe(-34);
    expect(dots().children).toHaveLength(7);
    // The line on top still says which week it is.
    expect(text(root)[0]).toBe("This week · 9–15 Nov");

    // And it opens again when the tab is back at the top.
    await act(() => tree?.update(bar(false)));
    expect(days().props.pointerEvents).toBe("box-none");
    expect(opacity(days())).toBe(1);

    // A picked day's names get the whole line: the dots are left out while it is picked.
    const monday = () =>
      root.find((n) => isType(n, "Tap") && n.props.accessibilityLabel?.startsWith("Monday"));
    await act(() => monday().props.onPress());
    expect(text(root)[0]).toBe("Mon 9 · Upper Body A");
    expect(
      root.findAll(
        (n) => isType(n, "AnimatedView") && n.props["aria-hidden"] === true && !n.props.onLayout,
      ),
    ).toHaveLength(0);
    // Folding lets go of it, since the days that would let go are hidden; the dots come back.
    await act(() => tree?.update(bar(true)));
    expect(text(root)[0]).toBe("This week · 9–15 Nov");
    expect(dots().children).toHaveLength(7);
    await act(() => tree?.update(bar(false)));
    expect(monday().props.accessibilityState).toEqual({ selected: false });
  } finally {
    await act(() => tree?.unmount());
    vi.unstubAllGlobals();
  }
});
