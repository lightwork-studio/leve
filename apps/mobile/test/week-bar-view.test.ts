import { act, createElement as h, type ReactElement } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { progressSpan } from "../src/model/progress-span.ts";
import type {
  SpanBar,
  SpanColumn,
  WeekBar as Week,
  WeekBarDay,
  WeekBarWeeks,
} from "../src/model/week-bar.ts";
import { shortMonth } from "../src/ui/format.ts";

// Where the week pager was told to scroll to, outside a swipe.
const scrolledTo = vi.hoisted((): number[] => []);
// The platform the bar is drawn for, changed by a test of the web.
const platform = vi.hoisted(() => ({ OS: "ios" }));
// What a screen reader was told: where focus went, and what was said.
const accessibility = vi.hoisted(() => ({
  sendAccessibilityEvent: vi.fn(),
  announceForAccessibilityWithOptions: vi.fn(),
}));
vi.mock("react-native", async () => {
  const { createElement, Fragment, useImperativeHandle } = await import("react");
  // Draws every page; a test swipes by calling onScroll as the list would.
  function FlatList({
    ref,
    data,
    renderItem,
    keyExtractor,
    ...props
  }: {
    ref: unknown;
    data: number[];
    renderItem: (info: { item: number; index: number }) => unknown;
    keyExtractor: (item: number) => string;
  }) {
    useImperativeHandle(ref as never, () => ({
      scrollToOffset: ({ offset }: { offset: number }) => scrolledTo.push(offset),
    }));
    return createElement(
      "FlatList",
      { ...props, data },
      data.map((item, index) =>
        createElement(Fragment, { key: keyExtractor(item) }, renderItem({ item, index }) as never),
      ),
    );
  }
  return {
    useColorScheme: () => "dark",
    View: "View",
    Text: "Text",
    FlatList,
    Platform: platform,
    AccessibilityInfo: accessibility,
    StyleSheet: { create: (s: object) => s },
  };
});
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
vi.mock("../src/ui/popover-menu.tsx", () => ({ PopoverMenu: "PopoverMenu" }));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/record-mark.tsx", () => ({ RecordMark: "RecordMark" }));
vi.mock("../src/ui/icons.tsx", () => ({ ChevronIcon: "ChevronIcon" }));
vi.mock("../src/ui/haptics.ts", () => ({ haptic: { select: vi.fn() } }));
vi.mock("../src/ui/chart-controls.tsx", () => ({ ChartTabs: "ChartTabs" }));
vi.mock("expo-router", () => ({ useIsFocused: () => true }));

const { WeekBar } = await import("../src/ui/week-bar.tsx");
const { createShownWeekStore, ShownWeekContext, useShownWeek } = await import(
  "../src/ui/shown-week.ts"
);
/** Holds the shown week for one test, as the tab layout does. */
const shared = (bar: ReactElement, store: ReturnType<typeof createShownWeekStore>) =>
  h(ShownWeekContext.Provider, { value: store }, bar);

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
    uncompared: [],
    habit: [false, false, false, false],
    ...over,
  };
};
/** A day's strength from its lifts' changes, biggest gain first, as the model gives it. */
const lifts = (percent: number, ...changes: [string, number, boolean?][]) => ({
  percent,
  lifts: changes.length,
  changes: changes.map(([name, change, record = false]) => ({
    exerciseId: name.toLowerCase(),
    name,
    percent: change,
    record,
  })),
});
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
      strength: lifts(4.4, ["Squat", 6, true], ["Row", 4.4], ["Bench", -0.5]),
      uncompared: [
        { exerciseId: "curl", name: "Curl", first: true },
        { exerciseId: "plank", name: "Plank", first: false },
      ],
    }),
    // The first Full Body session, so there are no comparable lifts.
    day(1, {
      workouts: [workout("d", "Full Body", "FB")],
      uncompared: [{ exerciseId: "goblet", name: "Goblet Squat", first: true }],
    }),
    day(2, {
      workouts: [workout("b", "Lower Body", "LB"), workout("c", "Evening Run", "ER")],
      habit: [false, true, false, true],
      strength: lifts(-1, ["Deadlift", -1]),
    }),
    day(3),
    day(4),
    day(5),
    day(6),
  ],
  strength: { percent: 2.1, lifts: 4 },
};

/** For bars that only ever show weeks. */
const noSpan = () => {
  throw Error("No longer span is shown here");
};

/** Just this week, as the bar gets it before there is a workout from an earlier one. */
const weeks: WeekBarWeeks = {
  now: new Date(2026, 10, 12, 20).getTime(),
  earliest: 0,
  week: () => week,
  span: noSpan,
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
      tree = create(h(WeekBar, { weeks, mode: "train", action: h("settings") }));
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
    await act(() => tree?.update(h(WeekBar, { weeks, mode: "history", action: null })));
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

    // Progress: a tick per lift under each comparable day, and the week's change on top.
    const onExercise = vi.fn();
    await act(() =>
      tree?.update(h(WeekBar, { weeks, mode: "progress", action: null, onExercise })),
    );
    const chartRow = root.find(
      (n) => isType(n, "AnimatedView") && "accessibilityElementsHidden" in n.props,
    );
    await act(() =>
      chartRow.props.onLayout({ nativeEvent: { layout: { width: 330, height: 48 } } }),
    );
    expect(text(root)[1]).toBe("Strength +2.1%");
    expect(labels().slice(0, 3)).toEqual([
      "Monday 9, estimated strength up 4.4% since last time, 2 of 3 lifts up",
      "Tuesday 10, no comparable lifts",
      "Wednesday 11, estimated strength down 1% since last time, 0 of 1 lift up",
    ]);
    expect(head()).toBe("This week · 9–15 Nov");
    // Each tick is the bar inside a box as tall as the mark row: up from the middle for a gain,
    // down for a drop, full height from a 3% change, brass for a record.
    const ticks = (label: string) =>
      root
        .find((n) => isType(n, "Tap") && n.props.accessibilityLabel?.startsWith(label))
        .findAll((n) => isType(n, "View") && n.props.style?.position === "absolute")
        .filter((n) => n.props.style.left === 0)
        .map(({ props: { style } }) => [style.top, style.height, style.backgroundColor]);
    expect(ticks("Monday")).toEqual([
      [0, 7, "#E3B341"],
      [0, 7, "#A9AEB8"],
      [7, 2.5, "#858B96"],
    ]);
    expect(ticks("Wednesday")).toEqual([[7, 2.5, "#858B96"]]);
    // Tuesday has lifts though none compares, so it opens too.
    expect(root.findAll((n) => isType(n, "Tap"))).toHaveLength(3);

    // Tapping a day opens every lift done under it: the compared ones best first, then those with
    // nothing to compare with. A lift opens its exercise. The line on top keeps the week.
    const monday = () =>
      root.find((n) => isType(n, "Tap") && n.props.accessibilityLabel?.startsWith("Monday"));
    expect(root.findAll((n) => isType(n, "PopoverMenu"))).toHaveLength(0);
    await act(() => monday().props.onPress());
    const menu = root.find((n) => isType(n, "PopoverMenu"));
    const date = (d: number) =>
      new Date(2026, 10, d).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    expect(menu.props.title).toBe(`Monday · ${date(9)}`);
    expect(menu.props.meta).toBe("2 up · 1 down · +4.4%");
    const rows = (items: { label: string; value: string; hint?: string; apart?: boolean }[]) =>
      items.map((i) => [i.label, i.value, i.hint ?? null, !!i.apart]);
    expect(rows(menu.props.items)).toEqual([
      ["Squat", "+6%", "Set a record", false],
      ["Row", "+4.4%", null, false],
      ["Bench", "−0.5%", null, false],
      ["Curl", "New", "First time", true],
      ["Plank", "–", "Nothing to compare with", false],
    ]);
    await act(() => menu.props.items[4].onPress());
    expect(onExercise).toHaveBeenCalledWith("plank");
    expect(monday().props.accessibilityState).toEqual({ selected: true, expanded: true });
    expect(head()).toBe("This week · 9–15 Nov");
    expect(text(root)[1]).toBe("Strength +2.1%");
    await act(() => menu.props.items[1].onPress());
    expect(onExercise).toHaveBeenCalledWith("row");
    await act(() => menu.props.onClose());
    expect(root.findAll((n) => isType(n, "PopoverMenu"))).toHaveLength(0);
    expect(monday().props.accessibilityState).toEqual({ selected: false, expanded: false });

    // A day with nothing to compare still lists its lifts.
    await act(() =>
      root
        .find((n) => isType(n, "Tap") && n.props.accessibilityLabel?.startsWith("Tuesday"))
        .props.onPress(),
    );
    const tuesday = root.find((n) => isType(n, "PopoverMenu"));
    expect(tuesday.props.title).toBe(`Tuesday · ${date(10)}`);
    expect(tuesday.props.meta).toBe("Nothing to compare yet");
    expect(rows(tuesday.props.items)).toEqual([["Goblet Squat", "New", "First time", true]]);
    await act(() => tuesday.props.onClose());

    await act(() =>
      tree?.update(h(WeekBar, { weeks, mode: "progress", action: null, folded: true })),
    );
    const foldedDots = root.find(
      (n) => isType(n, "AnimatedView") && n.props["aria-hidden"] && !n.props.onLayout,
    );
    // Folded: each compared day's median tick (brass when a lift set a record), a dot for the rest.
    expect(
      foldedDots.children.map((n) => {
        if (typeof n === "string") return n;
        const bar = n.findAll((m) => isType(m, "View") && m.props.style?.position === "absolute");
        return bar.length > 0 ? `tick ${bar[0]?.props.style.backgroundColor}` : "dot";
      }),
    ).toEqual(["tick #E3B341", "dot", "tick #858B96", "dot", "dot", "dot", "dot"]);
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
        h(WeekBar, { weeks, mode: "train", action: h("settings"), status: h("sync-tag") }),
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
    h(WeekBar, { weeks, mode: "train", action: null, folded, onHeight });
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
        (n) =>
          isType(n, "AnimatedView") &&
          !("accessibilityElementsHidden" in n.props) &&
          n.parent?.props.onLayout,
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

const NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
/** A week before this one, Monday `first` on: all behind today. */
const pastWeek = (first: Date, over: Record<number, Partial<WeekBarDay>> = {}): Week => ({
  start: first.getTime(),
  days: NAMES.map((name, i) => {
    const date = new Date(first.getFullYear(), first.getMonth(), first.getDate() + i);
    return {
      start: date.getTime(),
      date: date.getDate(),
      letter: name.slice(0, 1),
      name,
      today: false,
      future: false,
      workouts: [],
      strength: null,
      uncompared: [],
      habit: [false, false, false, false],
      ...over[i],
    };
  }),
  strength: over[0]?.strength ? { percent: 5, lifts: 2 } : null,
});
const lastWeek = pastWeek(new Date(2026, 10, 2), {
  0: { workouts: [workout("p", "Push day", "PD", 1)], strength: lifts(5, ["Bench", 5]) },
  4: { workouts: [workout("l", "Legs", "LE")] },
});
const twoBack = pastWeek(new Date(2026, 9, 26), { 2: { workouts: [workout("q", "Pull", "PU")] } });
const paged: WeekBarWeeks = {
  now: new Date(2026, 10, 12, 20).getTime(),
  earliest: 2,
  week: (back) => [week, lastWeek, twoBack][back] as Week,
  span: noSpan,
};

/** The bar as the tabs hold it: one shown week for every tab, back to this week on a new day. */
function Shared({
  today,
  mode = "train",
  folded = false,
}: {
  today: number;
  mode?: "train" | "history" | "progress";
  folded?: boolean;
}) {
  const [back, setBack] = useShownWeek(today);
  return h(WeekBar, {
    weeks: paged,
    back,
    onBack: setBack,
    mode,
    folded,
    action: h("settings"),
    status: h("sync-tag"),
  });
}

it("pages back to earlier weeks with their own marks, and back to this one, never past it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let tree: ReactTestRenderer | undefined;
  const shownWeek = createShownWeekStore();
  const today = new Date(2026, 10, 12).getTime();
  try {
    await act(() => {
      // Refs get a stand-in for the native view, so focus can be sent to it.
      tree = create(shared(h(Shared, { today }), shownWeek), {
        createNodeMock: (element) => ({ type: element.type, props: element.props }),
      });
    });
    const root = (tree as ReactTestRenderer).root;
    const head = () => text(root)[0];
    const header = () =>
      root.find((n) => isType(n, "Text") && n.props.accessibilityRole === "header");
    const actions = () =>
      header().props.accessibilityActions.map((a: { name: string; label: string }) => a.label);
    const act11y = (actionName: string) =>
      act(() => header().props.onAccessibilityAction({ nativeEvent: { actionName } }));
    const pill = () =>
      root.findAll((n) => isType(n, "Tap") && n.props.accessibilityLabel === "Back to this week");
    const list = () => root.find((n) => isType(n, "FlatList"));
    const scroll = (event: string, x: number, target?: number) =>
      act(() =>
        list().props[event]({
          nativeEvent: {
            contentOffset: { x },
            ...(target === undefined ? {} : { targetContentOffset: { x: target } }),
          },
        }),
      );
    // A swipe: the list moves, then comes to rest on a page at the end of its snap.
    const swipe = (x: number) => scroll("onMomentumScrollEnd", x);
    // The page on show: the others are hidden from assistive tech.
    const page = () =>
      root.find(
        (n) =>
          isType(n, "View") &&
          n.parent !== null &&
          isType(n.parent, "FlatList") &&
          !n.props["aria-hidden"],
      );

    expect(head()).toBe("This week · 9–15 Nov");
    expect(pill()).toHaveLength(0);
    // This week can only go back: there is nothing after it.
    expect(actions()).toEqual(["Previous week"]);

    // Once the days have a width, the weeks lie side by side, oldest first, opening on this week.
    const days = root.find(
      (n) => isType(n, "AnimatedView") && "accessibilityElementsHidden" in n.props,
    );
    await act(() => days.props.onLayout({ nativeEvent: { layout: { width: 330, height: 34 } } }));
    expect(list().props.data).toEqual([2, 1, 0]);
    // Already on this week in the first frame, before the list has measured anything, with the
    // week before drawn too, ready for the first swipe.
    expect(list().props.contentOffset).toEqual({ x: 660, y: 0 });
    expect(list().props.initialScrollIndex).toBe(1);
    expect(list().props.initialNumToRender).toBe(3);
    // On a phone the week settles once the list rests, never while it moves.
    expect(list().props.onScroll).toBeUndefined();
    expect(list().props.pagingEnabled).toBe(true);

    // Swiping right shows last week: named on top, with its own marks, and a way back.
    await swipe(330);
    expect(head()).toBe("Week · 2–8 Nov");
    expect(text(page())).toEqual([
      "M",
      "2",
      "PD",
      "T",
      "3",
      "W",
      "4",
      "T",
      "5",
      "F",
      "6",
      "LE",
      "S",
      "7",
      "S",
      "8",
    ]);
    expect(
      page()
        .findAll((n) => n.props.accessibilityLabel?.match(/^\w+day \d+/))
        .map((n) => n.props.accessibilityLabel)
        .slice(0, 2),
    ).toEqual(["Monday 2, Push day, 1 record", "Tuesday 3, no workout"]);
    expect(actions()).toEqual(["Previous week", "Next week"]);
    // The pill sits before sync's tag and the action, which both stay.
    expect(pill()).toHaveLength(1);
    const end = root.findByType("sync-tag" as never).parent;
    expect((end?.children ?? []).map((c) => (typeof c === "string" ? c : c.type))).toEqual([
      "Tap",
      "sync-tag",
      "settings",
    ]);
    expect(text(pill()[0] as never)).toEqual(["This week"]);
    // A drag past half a page that springs back doesn't change the week, even for a moment.
    await scroll("onScrollEndDrag", 120, 330);
    expect(head()).toBe("Week · 2–8 Nov");
    expect(pill()).toHaveLength(1);
    await swipe(330);
    expect(head()).toBe("Week · 2–8 Nov");
    // Nor does one let go on the way to a page, until the snap there ends.
    await scroll("onScrollEndDrag", 40, 0);
    expect(head()).toBe("Week · 2–8 Nov");
    await swipe(330);
    // A drag let go right on a page has no snap to wait for.
    await scroll("onScrollEndDrag", 0, 0);
    expect(head()).toBe("Week · 26 Oct – 1 Nov");
    await swipe(330);
    expect(head()).toBe("Week · 2–8 Nov");

    // Folded, the line on top keeps last week's name and a dot per day of it.
    await act(() => tree?.update(shared(h(Shared, { today, folded: true }), shownWeek)));
    expect(head()).toBe("Week · 2–8 Nov");
    const colors = root
      .find(
        (n) => isType(n, "AnimatedView") && n.props["aria-hidden"] === true && !n.props.onLayout,
      )
      .findAll((n) => isType(n, "View"))
      .map((n) => Object.assign({}, ...n.props.style.filter(Boolean)).backgroundColor);
    expect(colors.map((c) => c === colors[0])).toEqual([
      true,
      false,
      false,
      false,
      true,
      false,
      false,
    ]);
    await act(() => tree?.update(shared(h(Shared, { today }), shownWeek)));

    // A screen reader pages with the header's actions, as far as the first workout's week.
    // Each says where it went.
    scrolledTo.length = 0;
    const said = () =>
      accessibility.announceForAccessibilityWithOptions.mock.calls.map(([message]) => message);
    await act11y("previous");
    expect(head()).toBe("Week · 26 Oct – 1 Nov");
    expect(scrolledTo).toEqual([0]);
    expect(actions()).toEqual(["Next week"]);
    await act11y("previous");
    expect(head()).toBe("Week · 26 Oct – 1 Nov");
    await act11y("next");
    expect(head()).toBe("Week · 2–8 Nov");
    expect(scrolledTo).toEqual([0, 330]);
    expect(said()).toEqual(["Week, 26 Oct – 1 Nov", "Week, 2–8 Nov"]);

    // The pill jumps back to this week, and goes, handing focus to the header that names it.
    accessibility.sendAccessibilityEvent.mockClear();
    await act(() => pill()[0]?.props.onPress());
    expect(head()).toBe("This week · 9–15 Nov");
    expect(accessibility.sendAccessibilityEvent).toHaveBeenCalledTimes(1);
    const [focused, event] = accessibility.sendAccessibilityEvent.mock.calls[0] ?? [];
    expect(event).toBe("focus");
    expect(focused.props.accessibilityRole).toBe("header");
    expect(scrolledTo).toEqual([0, 330, 660]);
    expect(pill()).toHaveLength(0);
    expect(actions()).toEqual(["Previous week"]);

    // Nothing goes past this week: not a swipe beyond the end, nor the next-week action.
    await swipe(990);
    await act11y("next");
    expect(head()).toBe("This week · 9–15 Nov");

    // On Progress an earlier week shows its strength figure; the pill takes the word's room.
    await swipe(330);
    await act(() => tree?.update(shared(h(Shared, { today, mode: "progress" }), shownWeek)));
    const summary = root.find((n) => n.props.accessibilityLabel?.startsWith("Strength "));
    expect(text(summary)).toEqual(["+5%"]);
    expect(summary.props.accessibilityLabel).toBe("Strength +5% over the week, 2 lifts");
    expect(pill()).toHaveLength(1);

    // The shown week is the bar's, kept across tabs, until a new day brings it back to this week.
    await act(() => tree?.update(shared(h(Shared, { today, mode: "history" }), shownWeek)));
    expect(head()).toBe("Week · 2–8 Nov");
    await act(() =>
      tree?.update(shared(h(Shared, { today: today + 86_400_000, mode: "history" }), shownWeek)),
    );
    expect(head()).toBe("This week · 9–15 Nov");
  } finally {
    await act(() => tree?.unmount());
    vi.unstubAllGlobals();
  }
});

it("names the year of a week from another year", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let tree: ReactTestRenderer | undefined;
  // Friday 1 January 2027, in a week from 2026, looking back at November 2026.
  const january: WeekBarWeeks = {
    now: new Date(2027, 0, 1, 12).getTime(),
    earliest: 7,
    week: (back) => (back === 0 ? pastWeek(new Date(2026, 11, 28)) : week),
    span: noSpan,
  };
  try {
    await act(() => {
      tree = create(h(WeekBar, { weeks: january, back: 7, mode: "train", action: null }));
    });
    expect(text((tree as ReactTestRenderer).root)[0]).toBe("Week · 9–15 Nov 2026");
    await act(() => tree?.update(h(WeekBar, { weeks: january, mode: "train", action: null })));
    // This week is this week, whichever years it spans.
    expect(text((tree as ReactTestRenderer).root)[0]).toBe("This week · 28 Dec – 3 Jan");
  } finally {
    await act(() => tree?.unmount());
    vi.unstubAllGlobals();
  }
});

it("settles the week on the web where a scroll reaches a page edge", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  platform.OS = "web";
  let tree: ReactTestRenderer | undefined;
  const shownWeek = createShownWeekStore();
  const today = new Date(2026, 10, 12).getTime();
  try {
    await act(() => {
      tree = create(shared(h(Shared, { today }), shownWeek));
    });
    const root = (tree as ReactTestRenderer).root;
    const head = () => text(root)[0];
    const days = root.find(
      (n) => isType(n, "AnimatedView") && "accessibilityElementsHidden" in n.props,
    );
    await act(() => days.props.onLayout({ nativeEvent: { layout: { width: 330, height: 34 } } }));
    const list = () => root.find((n) => isType(n, "FlatList"));
    // The web ignores a content offset, and the list scrolls to its first index only without one.
    expect(list().props.contentOffset).toBeUndefined();
    expect(list().props.initialScrollIndex).toBe(2);
    const scroll = (x: number) =>
      act(() => list().props.onScroll({ nativeEvent: { contentOffset: { x } } }));
    // Past half a page, but not yet at its edge: still this week.
    await scroll(300);
    expect(head()).toBe("This week · 9–15 Nov");
    // Snapped onto last week's page.
    await scroll(330);
    expect(head()).toBe("Week · 2–8 Nov");
    await scroll(500);
    expect(head()).toBe("Week · 2–8 Nov");
    await scroll(660);
    expect(head()).toBe("This week · 9–15 Nov");
  } finally {
    await act(() => tree?.unmount());
    platform.OS = "ios";
    vi.unstubAllGlobals();
  }
});

it("keeps a busy day's column and popover to five lifts, its worst drops among them, until Show all", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let tree: ReactTestRenderer | undefined;
  // Monday: five gains, three drops and a lift that stayed level.
  const busy: Week = {
    ...week,
    days: week.days.map((d, i) =>
      i === 0
        ? {
            ...d,
            strength: lifts(
              2,
              ["A", 9],
              ["B", 8],
              ["C", 7],
              ["D", 6],
              ["E", 5],
              ["F", 0],
              ["G", -1],
              ["H", -1.5],
              ["I", -3],
            ),
            uncompared: [],
          }
        : d,
    ),
  };
  try {
    await act(() => {
      tree = create(
        h(WeekBar, { weeks: { ...weeks, week: () => busy }, mode: "progress", action: null }),
      );
    });
    const root = (tree as ReactTestRenderer).root;
    const monday = () =>
      root.find((n) => isType(n, "Tap") && n.props.accessibilityLabel?.startsWith("Monday"));
    // Each tick's top and height: three full gains (from 3%), then the two worst drops.
    const ticks = monday()
      .findAll((n) => isType(n, "View") && n.props.style?.position === "absolute")
      .filter((n) => n.props.style.left === 0)
      .map(({ props: { style } }) => [style.top, style.height]);
    expect(ticks).toEqual([
      [0, 7],
      [0, 7],
      [0, 7],
      [7, 3.5],
      [7, 7],
    ]);
    // The popover lists the same lifts, then Show all, which lists every lift without closing.
    await act(() => monday().props.onPress());
    const menu = () => root.find((n) => isType(n, "PopoverMenu"));
    const labels = () => menu().props.items.map((i: { label: string }) => i.label);
    expect(menu().props.meta).toBe("5 up · 1 level · 3 down · +2%");
    expect(labels()).toEqual(["A", "B", "C", "H", "I", "Show all 9 lifts"]);
    const showAll = menu().props.items[5];
    expect([showAll.keepOpen, showAll.apart, showAll.hint]).toEqual([true, true, "Lists 4 more"]);
    // The short list never scrolls; the full one does, past seven and a half rows.
    expect(menu().props.maxRows).toBeUndefined();
    await act(() => showAll.onPress());
    expect(labels()).toEqual([..."ABCDEFGHI"]);
    expect(menu().props.maxRows).toBe(7.5);
    expect(accessibility.announceForAccessibilityWithOptions).toHaveBeenLastCalledWith(
      "Showing all 9 lifts",
      { queue: true },
    );
    // Opening the day again starts from the short list.
    await act(() => menu().props.onClose());
    await act(() => monday().props.onPress());
    expect(labels()).toHaveLength(6);
  } finally {
    await act(() => tree?.unmount());
    vi.unstubAllGlobals();
  }
});

/** The bar as the tabs hold it, with a span for Progress. */
function Tabs({
  mode,
  folded = false,
  value = "4w",
  weeks,
  today,
  ...told
}: {
  mode: "train" | "progress";
  folded?: boolean;
  value?: "week" | "4w";
  weeks: WeekBarWeeks;
  today: number;
  onSpan: (span: string) => void;
  onHeight: (height: number, covered: number) => void;
  onSpansHeight: (height: number) => void;
}) {
  const [back, setBack] = useShownWeek(today);
  return h(WeekBar, {
    weeks,
    back,
    onBack: setBack,
    mode,
    folded,
    action: null,
    span: progressSpan(value),
    ...told,
  });
}

it("covers the chosen span on Progress alone, paging by whole spans, with the choices under it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let tree: ReactTestRenderer | undefined;
  // Nine weeks of history: three spans of four weeks, the last ending with this week.
  const column = (first: Date, over: Partial<SpanColumn> = {}): SpanColumn => ({
    start: first.getTime(),
    last: first.getTime(),
    month: null,
    current: false,
    workouts: 0,
    ticks: [],
    strength: null,
    ...over,
  });
  const monday = (ago: number) => new Date(2026, 10, 9 - 7 * ago);
  const tick = (percent: number, record = false) => ({ start: percent, percent, record });
  const spanAt = (_weeks: number, page: number): SpanBar => ({
    start: monday(4 * page + 3).getTime(),
    last: monday(4 * page).getTime(),
    columns: [3, 2, 1, 0].map((ago) =>
      column(monday(4 * page + ago), {
        current: page === 0 && ago === 0,
        ...(ago === 0
          ? { workouts: 2, ticks: [tick(4, true), tick(-1)], strength: { percent: 1.5, lifts: 3 } }
          : {}),
      }),
    ),
    strength: { percent: page ? -2 : 3.4, lifts: 5 },
  });
  const long: WeekBarWeeks = {
    now: new Date(2026, 10, 12, 20).getTime(),
    earliest: 9,
    week: (back) => pastWeek(monday(back)),
    span: spanAt,
  };
  const shownWeek = createShownWeekStore();
  const today = new Date(2026, 10, 12).getTime();
  const onSpan = vi.fn();
  const onHeight = vi.fn();
  const onSpansHeight = vi.fn();
  const bar = { weeks: long, today, onSpan, onHeight, onSpansHeight };
  try {
    await act(() => {
      tree = create(shared(h(Tabs, { ...bar, mode: "progress" }), shownWeek));
    });
    const root = (tree as ReactTestRenderer).root;
    const head = () => text(root)[0];
    const columns = () =>
      root
        .findAll((n) => isType(n, "View") && /workouts?/.test(n.props.accessibilityLabel ?? ""))
        .map((n) => n.props.accessibilityLabel);
    const choices = () =>
      root.findAll((n) => n.props.testID === "spans" && isType(n, "AnimatedView"));

    // Four weeks: a column each, named by its first day, with the month where it changes.
    expect(head()).toBe("4 weeks · 19 Oct – 15 Nov");
    expect(columns()).toEqual([
      "19–25 Oct, no workouts",
      "26 Oct – 1 Nov, no workouts",
      "2–8 Nov, no workouts",
      "9–15 Nov, this week, 2 workouts, estimated strength up 1.5%, set a record",
    ]);
    expect(text(root).slice(1)).toEqual([
      "+3.4%",
      "Oct",
      "19",
      "\u00a0",
      "26",
      "Nov",
      "2",
      "\u00a0",
      "9",
    ]);
    expect(
      root.find((n) => n.props.accessibilityLabel?.startsWith("Strength ")).props
        .accessibilityLabel,
    ).toBe("Strength +3.4% over the 4 weeks, 5 lifts");

    // The choices sit under it, and picking one is passed on.
    const tabs = choices()[0]?.findByType("ChartTabs" as never).props;
    expect(tabs?.options.map((o: { label: string }) => o.label)).toEqual([
      "Week",
      "4 weeks",
      "3 months",
      "Year",
    ]);
    expect(tabs?.value).toBe("4w");
    tabs?.onChange("year");
    expect(onSpan).toHaveBeenCalledWith("year");
    // Their height is reported apart from the bar's, so other tabs' content doesn't move.
    choices()[0]?.props.onLayout({ nativeEvent: { layout: { height: 44 } } });
    expect(onSpansHeight).toHaveBeenLastCalledWith(34);
    expect(onHeight).not.toHaveBeenCalled();

    // A swipe goes back a whole span, as far as the one the first workout is in.
    const days = root.find(
      (n) =>
        isType(n, "AnimatedView") &&
        "accessibilityElementsHidden" in n.props &&
        n.props.testID !== "spans",
    );
    await act(() => days.props.onLayout({ nativeEvent: { layout: { width: 330, height: 48 } } }));
    const list = () => root.find((n) => isType(n, "FlatList"));
    expect(list().props.data).toEqual([2, 1, 0]);
    const swipe = (x: number) =>
      act(() => list().props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x } } }));
    await swipe(330);
    expect(head()).toBe("4 weeks · 21 Sept – 18 Oct".replace("Sept", shortMonth(8)));
    const pill = () =>
      root.findAll(
        (n) => isType(n, "Tap") && n.props.accessibilityLabel === "Back to the latest 4 weeks",
      );
    expect(text(pill()[0] as never)).toEqual(["Latest"]);
    const header = root.find((n) => isType(n, "Text") && n.props.accessibilityRole === "header");
    expect(header.props.accessibilityActions.map((a: { label: string }) => a.label)).toEqual([
      "Previous 4 weeks",
      "Next 4 weeks",
    ]);

    // Another tab shows a week of that span, with no choices; Week on Progress keeps that week.
    await act(() => tree?.update(shared(h(Tabs, { ...bar, mode: "train" }), shownWeek)));
    expect(head()).toBe("Week · 12–18 Oct");
    expect(choices()).toHaveLength(0);
    await act(() =>
      tree?.update(shared(h(Tabs, { ...bar, mode: "progress", value: "week" }), shownWeek)),
    );
    expect(head()).toBe("Week · 12–18 Oct");
    expect(choices()).toHaveLength(1);
    // Back on four weeks, it is still the span holding it.
    await act(() => tree?.update(shared(h(Tabs, { ...bar, mode: "progress" }), shownWeek)));
    expect(head()).toBe("4 weeks · 21 Sept – 18 Oct".replace("Sept", shortMonth(8)));

    // Folded, the choices go with the columns, out of reach of taps and screen readers.
    await act(() =>
      tree?.update(shared(h(Tabs, { ...bar, mode: "progress", folded: true }), shownWeek)),
    );
    expect(choices()[0]?.props).toMatchObject({
      pointerEvents: "none",
      accessibilityElementsHidden: true,
      "aria-hidden": true,
    });
    await act(() => tree?.update(shared(h(Tabs, { ...bar, mode: "progress" }), shownWeek)));
    expect(choices()[0]?.props.pointerEvents).toBe("auto");
    await act(() => pill()[0]?.props.onPress());
    expect(head()).toBe("4 weeks · 19 Oct – 15 Nov");
  } finally {
    await act(() => tree?.unmount());
    vi.unstubAllGlobals();
  }
});

it("names a month over its first full column in a longer span, so narrow heads don't run together", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let tree: ReactTestRenderer | undefined;
  // Thirteen weeks from Monday 28 September: the only one of its month.
  const columns = Array.from({ length: 13 }, (_, i): SpanColumn => {
    const start = new Date(2026, 8, 28 + 7 * i).getTime();
    const empty = { month: null, current: i === 12, workouts: 0, ticks: [], strength: null };
    return { start, last: start, ...empty };
  });
  const quarter: SpanBar = {
    start: columns[0]?.start as number,
    last: columns[12]?.start as number,
    columns,
    strength: null,
  };
  try {
    await act(() => {
      tree = create(
        h(WeekBar, {
          weeks: { ...weeks, now: new Date(2026, 11, 22).getTime(), span: () => quarter },
          mode: "progress",
          action: null,
          span: progressSpan("3m"),
        }),
      );
    });
    const root = (tree as ReactTestRenderer).root;
    const heads = root
      .findAll((n) => isType(n, "View") && /workouts/.test(n.props.accessibilityLabel ?? ""))
      .map((column) => text(column)[0] ?? "");
    expect(heads.map((head) => head.trim())).toEqual([
      "",
      "Oct",
      "",
      "",
      "",
      "Nov",
      "",
      "",
      "",
      "",
      "Dec",
      "",
      "",
    ]);
    // The narrow columns limit how far their type grows; an unlimited line beside them keeps the
    // bar as tall as on the other tabs at any text size.
    const limits = root
      .findAll((n) => isType(n, "FlatList") || isType(n, "View"))
      .filter((n) => n.props.style?.width === 0)
      .flatMap((strut) => strut.findAll((n) => isType(n, "Text")))
      .map((n) => n.props.maxFontSizeMultiplier);
    expect(limits).toEqual([undefined, undefined]);
  } finally {
    await act(() => tree?.unmount());
    vi.unstubAllGlobals();
  }
});
