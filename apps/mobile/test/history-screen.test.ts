/// <reference lib="dom" />
import { Link, useLocalSearchParams } from "expo-router";
import { act, createElement, type ReactElement } from "react";
import { FlatList, SectionList, StyleSheet, Text, TextInput, View } from "react-native";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import HistoryScreen, { savedSettleMs } from "../app/(tabs)/history.tsx";
import type { useHistory } from "../src/data/queries.ts";
import type { WorkoutSummary } from "../src/model/past-workouts.ts";
import type { WorkoutRecord } from "../src/model/progress.ts";
import { palettes } from "../src/theme.ts";
import { flashDuration } from "../src/ui/flash.tsx";
import {
  dayLabel,
  monthLabel,
  readoutWeight,
  timeLabel,
  workoutMinutesLabel,
} from "../src/ui/format.ts";
import { RecordMark } from "../src/ui/record-mark.tsx";
import { MainActionHeight } from "../src/ui/screen.tsx";

/** The palette on screen while the system is in dark mode, as these tests set it. */
const dark = palettes.dark;

let historyMonths: ReturnType<typeof useHistory>["months"] = [];
let fixtureRecords = new Map<string, WorkoutRecord[]>();
let fixtureToday = new Date(2026, 10, 10).getTime();
let screenHeight = 2000;
let fontScale = 1;
let reducedMotion = false;

// The History tab's navigation (its route params, and the stack it sits in), and its list.
const { navigation, stackEvents, screenEvents, sessionList, listProps, keyboard } = vi.hoisted(
  () => {
    const stackEvents: { type: string; listener: (event: unknown) => void }[] = [];
    const screenEvents: { type: string; listener: (event: unknown) => void }[] = [];
    return {
      stackEvents,
      screenEvents,
      navigation: {
        setParams: vi.fn(),
        addListener: (type: string, listener: (event: unknown) => void) => {
          const entry = { type, listener };
          screenEvents.push(entry);
          return () => screenEvents.splice(screenEvents.indexOf(entry), 1);
        },
        getParent: () => ({
          addListener: (type: string, listener: (event: unknown) => void) => {
            const entry = { type, listener };
            stackEvents.push(entry);
            return () => stackEvents.splice(stackEvents.indexOf(entry), 1);
          },
        }),
      },
      sessionList: { scrollToLocation: vi.fn(), getScrollResponder: vi.fn() },
      keyboard: { dismiss: vi.fn() },
      listProps: {
        current: null as {
          onScrollBeginDrag?: () => void;
          onScroll?: (event: { nativeEvent: { contentOffset: { y: number } } }) => void;
          onLayout?: (event: { nativeEvent: { layout: { height: number } } }) => void;
          onContentSizeChange?: (width: number, height: number) => void;
          onMomentumScrollEnd?: (event: { nativeEvent: { contentOffset: { y: number } } }) => void;
          ListEmptyComponent?: ReactElement<{ hidden?: boolean }>;
          renderItem?: (info: {
            item: unknown;
            index: number;
            section: unknown;
          }) => ReactElement<{ hidden?: boolean }>;
          renderSectionHeader?: (info: { section: unknown }) => ReactElement<{ hidden?: boolean }>;
          extraData?: unknown;
        } | null,
      },
    };
  },
);

vi.mock("expo-router", () => ({
  Link: "Link",
  useLocalSearchParams: vi.fn(() => ({})),
  useNavigation: () => navigation,
  router: { canGoBack: () => false, replace: vi.fn() },
}));
vi.mock("react-native-reanimated", () => ({ useReducedMotion: () => reducedMotion }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0 }) }));
vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  SectionList: (props: {
    ListHeaderComponent: ReactElement;
    ref?: { current: unknown } | null;
  }) => {
    listProps.current = props as typeof listProps.current;
    if (props.ref) props.ref.current = sessionList;
    return props.ListHeaderComponent;
  },
  FlatList: "Pages",
  ScrollView: "Scroll",
  Keyboard: keyboard,
  useWindowDimensions: () => ({ width: 390, height: screenHeight, fontScale }),
  Platform: { OS: "web" },
  View: "View",
  Text: "Text",
  TextInput: "Input",
  StyleSheet: {
    create: (s: object) => s,
    flatten: (s: object | object[]) => [s].flat(3).reduce((a, b) => Object.assign(a, b), {}),
  },
}));
vi.mock("../src/ui/icons.tsx", () => ({
  ChevronIcon: "Chevron",
  SearchIcon: "Search",
  CloseIcon: "Close",
}));
// The week bar draws what History offers; here the offer stays in the tree to be pressed.
vi.mock("../src/ui/main-action.tsx", () => ({ BarAction: "BarAction" }));
vi.mock("../src/ui/flash.tsx", () => ({ Flash: "Flash", flashDuration: 2400 }));
// The day's popover drops into place; here it is simply there.
vi.mock("../src/ui/enter.tsx", () => ({ Enter: "Enter" }));
// The calendar card's name, figures and height ease as it pages; here they just change.
vi.mock("../src/ui/cross-fade.tsx", () => ({ CrossFade: "CrossFade" }));
vi.mock("../src/ui/eased-height.tsx", () => ({ EasedHeight: "EasedHeight" }));
vi.mock("../src/ui/chart-controls.tsx", () => ({ ChartTabs: "ChartTabs" }));
// The list starts under the week bar and folds it as it scrolls.
const foldScroll = vi.fn();
vi.mock("../src/ui/screen.tsx", async () => ({
  // How much the tabs and main action cover, given by the tabs' layout.
  MainActionHeight: (await import("react")).createContext(0),
  BarButton: "BarButton",
  BackButton: "BackButton",
  tabContentStyle: {},
  useTabBottomPadding: () => 0,
  useTabScroll: () => ({
    paddingTop: 128,
    scrollProps: { onScroll: foldScroll, scrollEventThrottle: 16 },
  }),
}));
// Where focus is sent, such as back to a date when its popover closes.
const focusMoves = vi.fn();
vi.mock("../src/ui/focus.ts", async (load) => ({
  ...(await load<typeof import("../src/ui/focus.ts")>()),
  moveFocus: (target: unknown) => {
    focusMoves(target);
    return () => {};
  },
}));
vi.mock("../src/ui/workout-sync-review.tsx", () => ({ WorkoutSyncReview: "WorkoutSyncReview" }));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/use-now.ts", () => ({ useToday: () => fixtureToday }));
vi.mock("../src/model/progress.ts", async (load) => ({
  ...(await load<typeof import("../src/model/progress.ts")>()),
  recordsByWorkout: () => fixtureRecords,
}));
vi.mock("../src/data/queries.ts", () => ({
  useHistory: () => ({
    settings: { weightUnit: "kg", firstWeekday: 1 },
    months: historyMonths,
    rejectedDeletions: [],
  }),
  useProgress: () => ({ index: null }),
}));

const session = (
  id: string,
  [year, month, day, hour]: [number, number, number, number],
  over: Partial<WorkoutSummary> = {},
): WorkoutSummary => ({
  id,
  title: id,
  startedAt: new Date(year, month, day, hour).toISOString(),
  durationMinutes: 20,
  volumeKg: 0,
  sets: 1,
  reps: 0,
  loggedWarmups: 0,
  excludedWarmups: 0,
  recordedSeconds: null,
  missingTimedSets: 0,
  exercises: [],
  ...over,
});
const monthOf = (year: number, month: number, workouts: WorkoutSummary[]) => ({
  key: `${year}-${String(month + 1).padStart(2, "0")}`,
  year,
  month,
  workouts,
});
const record = (setId: string | null): WorkoutRecord => ({
  exerciseId: "bench",
  metric: "heaviest",
  value: 100,
  before: 90,
  setId,
});
const calendarHeight = (root: ReactTestInstance) =>
  root.findByType("EasedHeight" as never).props.height;
const longDate = (y: number, m: number, d: number) =>
  new Date(y, m, d).toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  });

async function mountHistory(options?: Parameters<typeof create>[1], bars = 0) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let screen: ReactTestRenderer | undefined;
  await act(() => {
    // Wrapped only when the bars cover something, so updates with HistoryScreen keep its state.
    const history = createElement(HistoryScreen);
    screen = create(
      bars ? createElement(MainActionHeight.Provider, { value: bars }, history) : history,
      options,
    );
  });
  if (!screen) throw Error("Missing History");
  const root = screen.root;
  const layout = (width: number) =>
    act(() =>
      root
        .find((n) => n.type === View && n.props.onLayout)
        .props.onLayout({ nativeEvent: { layout: { width } } }),
    );
  return { screen, root, layout };
}

it("pages a month's dates inside a still card, oldest to newest, with the shown month's figures", async () => {
  historyMonths = [
    monthOf(2026, 9, [
      session("Legs", [2026, 9, 14, 18], { volumeKg: 4200.4, durationMinutes: 62 }),
      session("Push", [2026, 9, 12, 18], { volumeKg: 3100, durationMinutes: 48 }),
    ]),
  ];
  fixtureRecords = new Map([["Legs", [record("s1"), record(null)]]]);
  const { screen, root, layout } = await mountHistory();
  let page: ReactTestRenderer | undefined;
  try {
    await layout(362);
    const pager = root.findByType(FlatList);
    expect(pager.props).toMatchObject({ horizontal: true, pagingEnabled: true });
    // November has nothing yet but is still there, last, as the current month the pager opens on.
    expect(pager.props.data.map((m: { key: string }) => m.key)).toEqual(["2026-10", "2026-11"]);
    expect(pager.props.initialScrollIndex).toBe(1);
    const october = pager.props.renderItem({ item: pager.props.data[0], index: 0 });
    // Edge to edge inside the card's border.
    expect(october.props.style.width).toBe(360);
    await act(() => {
      page = create(october);
    });
    if (!page) throw Error("Missing October");
    const spoken = (node: ReactTestInstance) =>
      node
        .findAll((n) => typeof n.props.accessibilityLabel === "string")
        .map((n) => n.props.accessibilityLabel);
    // The page is only its dates: the card around it has the name and the figures.
    expect(spoken(page.root)).toEqual([
      ...Array.from({ length: 11 }, (_, i) => longDate(2026, 9, i + 1)),
      `${longDate(2026, 9, 12)}, 1 workout`,
      longDate(2026, 9, 13),
      `${longDate(2026, 9, 14)}, 1 workout, with a record`,
      ...Array.from({ length: 17 }, (_, i) => longDate(2026, 9, i + 15)),
    ]);
    expect(spoken(root)).toEqual(
      expect.arrayContaining([monthLabel(2026, 10), "0 sessions on 0 training days", "Records 0"]),
    );
    // November 2026 takes six weeks from Monday, October five.
    expect(calendarHeight(root)).toBe(6 * 44 + 5 * 5 + 6);
    await act(() => pager.props.onScroll({ nativeEvent: { contentOffset: { x: 0 } } }));
    expect(calendarHeight(root)).toBe(5 * 44 + 4 * 5 + 6);
    expect(spoken(root)).toEqual(
      expect.arrayContaining([
        monthLabel(2026, 9),
        "2 sessions on 2 training days",
        "Volume 7,300 kg",
        "Time 1 h 50 min",
        "Records 2",
      ]),
    );
    const records = root.find(
      (n) =>
        n.type === Text &&
        n.props.children === "2" &&
        n.parent?.props.accessibilityLabel === "Records 2",
    );
    expect([records.props.style].flat().at(-1)).toMatchObject({ color: dark.record });
  } finally {
    await act(() => {
      page?.unmount();
      screen.unmount();
    });
    historyMonths = [];
    fixtureRecords = new Map();
    vi.unstubAllGlobals();
  }
});

it("browses earlier months by button and keeps the controls aligned after a swipe", async () => {
  historyMonths = [monthOf(2026, 8, [session("Walk", [2026, 8, 3, 9])])];
  const scrollToOffset = vi.fn();
  const { screen, root, layout } = await mountHistory({
    createNodeMock: (node) => (node.type === FlatList ? { scrollToOffset } : null),
  });
  try {
    const control = (label: string) => root.findByProps({ accessibilityLabel: label });
    const older = () => control("Show older month");
    const newer = () => control("Show newer month");
    const pageProps = (index: number) => {
      const pager = root.findByType(FlatList);
      return pager.props.renderItem({ item: pager.props.data[index], index }).props;
    };
    const expectVisibleMonth = (visible: number, hidden: number) => {
      expect(pageProps(visible).inert).not.toBe(true);
      expect(pageProps(visible)["aria-hidden"]).not.toBe(true);
      expect(pageProps(hidden)).toMatchObject({
        inert: true,
        "aria-hidden": true,
        accessibilityElementsHidden: true,
        importantForAccessibility: "no-hide-descendants",
      });
    };
    await layout(362);
    // September, then November as the current month, which the pager opens on at the right.
    expect(root.findByType(FlatList).props.initialScrollIndex).toBe(1);
    expectVisibleMonth(1, 0);
    expect(newer().props.disabled).toBe(true);
    // The older month is to the left.
    await act(() => older().props.onPress());
    expect(scrollToOffset).toHaveBeenLastCalledWith({ offset: 0, animated: true });
    expect(older().props.disabled).toBe(true);
    expect(newer().props.disabled).toBe(false);
    expectVisibleMonth(0, 1);
    await layout(430);
    expect(root.findByType(FlatList).props.initialScrollIndex).toBe(0);
    await act(() =>
      root.findByType(FlatList).props.onScroll({ nativeEvent: { contentOffset: { x: 428 } } }),
    );
    expect(newer().props.disabled).toBe(true);
    expect(older().props.disabled).toBe(false);
    expectVisibleMonth(1, 0);
    await act(() => older().props.onPress());
    await act(() => newer().props.onPress());
    expect(scrollToOffset).toHaveBeenLastCalledWith({ offset: 428, animated: true });
  } finally {
    await act(() => screen.unmount());
    historyMonths = [];
    vi.unstubAllGlobals();
  }
});

it("keeps the name on the month a button slides to, and shows where it stopped if cut short", async () => {
  historyMonths = [
    monthOf(2026, 9, [session("Legs", [2026, 9, 14, 18])]),
    monthOf(2026, 8, [session("Walk", [2026, 8, 3, 9])]),
  ];
  const { screen, root, layout } = await mountHistory({
    createNodeMock: (node) => (node.type === FlatList ? { scrollToOffset: () => {} } : null),
  });
  vi.useFakeTimers();
  try {
    await layout(362);
    const name = () => root.findByProps({ accessibilityRole: "header" }).props.accessibilityLabel;
    const scrolled = (x: number) =>
      act(() =>
        root.findByType(FlatList).props.onScroll({ nativeEvent: { contentOffset: { x } } }),
      );
    const older = () =>
      act(() => root.findByProps({ accessibilityLabel: "Show older month" }).props.onPress());
    expect(name()).toBe(monthLabel(2026, 10));
    // Two taps in a row go two months back, and the months passed on the way don't show.
    await older();
    await scrolled(700);
    expect(name()).toBe(monthLabel(2026, 9));
    await older();
    for (const x of [600, 350, 20]) {
      await scrolled(x);
      expect(name()).toBe(monthLabel(2026, 8));
    }
    await scrolled(0);
    // Arrived: a swipe is followed again.
    await scrolled(300);
    expect(name()).toBe(monthLabel(2026, 9));

    // A slide that stops on the page it left shows that page again.
    await older();
    await scrolled(358);
    expect(name()).toBe(monthLabel(2026, 8));
    await act(() => vi.advanceTimersByTime(200));
    expect(name()).toBe(monthLabel(2026, 9));
  } finally {
    await act(() => screen.unmount());
    vi.useRealTimers();
    historyMonths = [];
    vi.unstubAllGlobals();
  }
});

it("switches to the year's twelve months, and opens the month tapped", async () => {
  const title = {};
  historyMonths = [
    monthOf(2026, 9, [
      session("Legs", [2026, 9, 14, 18], { sets: 20, volumeKg: 4000, durationMinutes: 60 }),
      session("Push", [2026, 9, 12, 18], { sets: 8, volumeKg: 3000, durationMinutes: 45 }),
    ]),
    monthOf(2025, 11, [session("Pull", [2025, 11, 3, 18])]),
    monthOf(2025, 2, [session("First", [2025, 2, 3, 18])]),
  ];
  fixtureRecords = new Map([["Legs", [record("s1"), record(null)]]]);
  const { screen, root, layout } = await mountHistory({
    createNodeMock: (node) =>
      node.type === FlatList
        ? { scrollToOffset: () => {} }
        : (node.props as { accessibilityRole?: string }).accessibilityRole === "header"
          ? title
          : null,
  });
  let page: ReactTestRenderer | undefined;
  try {
    await layout(362);
    const name = () => root.findByProps({ accessibilityRole: "header" }).props.accessibilityLabel;
    const tabs = () => root.findByType("ChartTabs" as never).props;
    const pager = () => root.findByType(FlatList);
    const press = (label: string) =>
      act(() => root.findByProps({ accessibilityLabel: label }).props.onPress());
    const months = async (index: number) => {
      await act(() => {
        page?.unmount();
        page = create(pager().props.renderItem({ item: pager().props.data[index], index }));
      });
      if (!page) throw Error("Missing year");
      return page.root;
    };
    expect(tabs().value).toBe("month");
    await act(() => tabs().onChange("year"));
    expect(name()).toBe("2026");
    expect(pager().props.data.map((year: { key: string }) => year.key)).toEqual(["2025", "2026"]);
    // However many years there are, only the ones beside this one are drawn.
    expect(pager().props.windowSize).toBe(3);
    for (const label of ["2 sessions on 2 training days", "Volume 7,000 kg", "Records 2"])
      expect(root.findAllByProps({ accessibilityLabel: label }).length).toBeGreaterThan(0);
    expect(root.findByProps({ accessibilityLabel: "Show newer year" }).props.disabled).toBe(true);

    const year = await months(1);
    const boxes = year
      .findAll((n) => typeof n.props.accessibilityLabel === "string")
      .map((n) => [n.props.accessibilityLabel, n.props.accessibilityRole]);
    expect(boxes).toHaveLength(12);
    expect(boxes[0]).toEqual([`${monthLabel(2026, 0)}, no sessions`, undefined]);
    expect(boxes[9]).toEqual([`${monthLabel(2026, 9)}, 2 sessions, 2 records`, "button"]);
    // The current month opens before it has a session; one still to come only has its name.
    expect(boxes[10]).toEqual([`${monthLabel(2026, 10)}, 0 sessions`, "button"]);
    expect(boxes[11]).toEqual([monthLabel(2026, 11), undefined]);

    // Each trained date has its step's shade, and a diamond where it holds a record.
    const october = year.findByProps({
      accessibilityLabel: `${monthLabel(2026, 9)}, 2 sessions, 2 records`,
    });
    const squares = october
      .findAllByType(View)
      .map((n) => ({ style: StyleSheet.flatten(n.props.style), marks: n.children.length }))
      .filter(({ style }) => style.position === "absolute");
    expect(squares).toHaveLength(31);
    expect([13, 11, 12].map((at) => squares[at]?.style.backgroundColor)).toEqual([
      dark.muscle.ramp[4],
      dark.muscle.ramp[2],
      dark.s2,
    ]);
    expect(squares.flatMap(({ marks }, at) => (marks ? [at + 1] : []))).toEqual([14]);

    // A screen reader goes on from the card's name, which already says the month opened.
    const focused: unknown[] = [];
    focusMoves.mockClear();
    focusMoves.mockImplementation((target) => focused.push(target, name()));
    await act(() =>
      year
        .findByProps({ accessibilityLabel: `${monthLabel(2026, 9)}, 2 sessions, 2 records` })
        .props.onPress(),
    );
    expect(tabs().value).toBe("month");
    expect(name()).toBe(monthLabel(2026, 9));
    expect(pager().props.initialScrollIndex).toBe(2);
    expect(focused).toEqual([title, monthLabel(2026, 9)]);

    // Gone to another year and back by the tabs, the month shown is that year's latest.
    await act(() => tabs().onChange("year"));
    expect(name()).toBe("2026");
    const swipeTo = (index: number) =>
      act(() => pager().props.onScroll({ nativeEvent: { contentOffset: { x: index * 360 } } }));
    await swipeTo(0);
    expect(name()).toBe("2025");
    await swipeTo(1);
    expect(name()).toBe("2026");
    await press("Show older year");
    expect(name()).toBe("2025");
    expect(root.findByProps({ accessibilityLabel: "Show older year" }).props.disabled).toBe(true);
    await act(() => tabs().onChange("month"));
    expect(name()).toBe(monthLabel(2025, 11));
    // Back within the same year, the month left behind is still there.
    await press("Show older month");
    await act(() => tabs().onChange("year"));
    expect(name()).toBe("2025");
    await act(() => tabs().onChange("month"));
    expect(name()).toBe(monthLabel(2025, 2));
  } finally {
    await act(() => {
      page?.unmount();
      screen.unmount();
    });
    focusMoves.mockReset();
    historyMonths = [];
    fixtureRecords = new Map();
    vi.unstubAllGlobals();
  }
});

it("jumps between months under reduced motion", async () => {
  historyMonths = [monthOf(2026, 9, [session("Legs", [2026, 9, 14, 18])])];
  reducedMotion = true;
  const scrollToOffset = vi.fn();
  const { screen, root, layout } = await mountHistory({
    createNodeMock: (node) => (node.type === FlatList ? { scrollToOffset } : null),
  });
  try {
    await layout(362);
    await act(() => root.findByProps({ accessibilityLabel: "Show older month" }).props.onPress());
    expect(scrollToOffset).toHaveBeenCalledExactlyOnceWith({ offset: 0, animated: false });
    expect(root.findByProps({ accessibilityRole: "header" }).props.accessibilityLabel).toBe(
      monthLabel(2026, 9),
    );
  } finally {
    await act(() => screen.unmount());
    reducedMotion = false;
    historyMonths = [];
    vi.unstubAllGlobals();
  }
});

it("gives Month and Year their own line in large text or on a narrow screen, so the month's name fits", async () => {
  historyMonths = [];
  const beside = (root: ReactTestInstance) =>
    root.findByType("ChartTabs" as never).parent ===
    root.findByProps({ accessibilityRole: "header" }).parent;
  for (const [scale, width, together] of [
    [1, 358, true],
    [1.6, 358, false],
    [1, 288, false],
  ] as const) {
    fontScale = scale;
    const { screen, root, layout } = await mountHistory();
    try {
      await layout(width);
      expect(beside(root)).toBe(together);
    } finally {
      await act(() => screen.unmount());
      fontScale = 1;
      vi.unstubAllGlobals();
    }
  }
});

it("keeps the month on screen when an older month arrives in front of it", async () => {
  historyMonths = [monthOf(2026, 9, [session("Legs", [2026, 9, 14, 18])])];
  const { screen, root, layout } = await mountHistory({
    createNodeMock: (node) => (node.type === FlatList ? { scrollToOffset: () => {} } : null),
  });
  try {
    await layout(362);
    const pager = () => root.findByType(FlatList);
    const older = () => root.findByProps({ accessibilityLabel: "Show older month" });
    const shown = () => {
      const at = pager().props.data.findIndex(
        (_: unknown, index: number) =>
          pager().props.renderItem({ item: pager().props.data[index], index }).props.inert !== true,
      );
      return pager().props.data[at].key;
    };
    await act(() => older().props.onPress());
    expect(shown()).toBe("2026-10");
    const before = pager();
    // Say a sync brings in August: it lands to the left, and October stays on screen.
    historyMonths = [
      monthOf(2026, 9, [session("Legs", [2026, 9, 14, 18])]),
      monthOf(2026, 7, [session("Pull", [2026, 7, 3, 18])]),
    ];
    await act(() => screen.update(createElement(HistoryScreen)));
    expect(pager().props.data.map((m: { key: string }) => m.key)).toEqual([
      "2026-08",
      "2026-10",
      "2026-11",
    ]);
    expect(shown()).toBe("2026-10");
    // Laid out afresh so it opens on October, not left at the old offset showing August.
    expect(pager()).not.toBe(before);
    expect(pager().props.initialScrollIndex).toBe(1);
    expect(older().props.disabled).toBe(false);
  } finally {
    await act(() => screen.unmount());
    historyMonths = [];
    vi.unstubAllGlobals();
  }
});

it("points the older month's chevron left and the newer month's right", async () => {
  historyMonths = [monthOf(2026, 9, [session("Legs", [2026, 9, 14, 18])])];
  const { screen, root, layout } = await mountHistory();
  try {
    await layout(362);
    const direction = (label: string) =>
      root.findByProps({ accessibilityLabel: label }).findByType("Chevron" as never).props
        .direction ?? "right";
    expect(direction("Show older month")).toBe("left");
    expect(direction("Show newer month")).toBe("right");
  } finally {
    await act(() => screen.unmount());
    historyMonths = [];
    vi.unstubAllGlobals();
  }
});

it("stays on an earlier month across a new month, and falls back to the newest once it has gone", async () => {
  const october = monthOf(2026, 9, [session("Legs", [2026, 9, 14, 18])]);
  const november = monthOf(2026, 10, [session("Push", [2026, 10, 3, 18])]);
  historyMonths = [november, october];
  const { screen, root, layout } = await mountHistory({
    createNodeMock: (node) => (node.type === FlatList ? { scrollToOffset: () => {} } : null),
  });
  try {
    await layout(362);
    const pager = () => root.findByType(FlatList);
    const keys = () => pager().props.data.map((m: { key: string }) => m.key);
    const shown = () =>
      pager().props.data.find(
        (_: unknown, index: number) =>
          pager().props.renderItem({ item: pager().props.data[index], index }).props.inert !== true,
      ).key;
    await act(() => pager().props.onScroll({ nativeEvent: { contentOffset: { x: 0 } } }));
    expect(shown()).toBe("2026-10");
    // December begins while October is on screen: it stays there, with December at the far end.
    fixtureToday = new Date(2026, 11, 1).getTime();
    await act(() => screen.update(createElement(HistoryScreen)));
    expect(keys()).toEqual(["2026-10", "2026-11", "2026-12"]);
    expect(shown()).toBe("2026-10");
    expect(pager().props.initialScrollIndex).toBe(0);
    // Swiping to the newest page and then into another new month follows the newest.
    await act(() => pager().props.onScroll({ nativeEvent: { contentOffset: { x: 724 } } }));
    fixtureToday = new Date(2027, 0, 2).getTime();
    await act(() => screen.update(createElement(HistoryScreen)));
    expect(shown()).toBe("2027-01");
    // Back on October, its only workout is deleted: the newest month takes its place.
    await act(() => pager().props.onScroll({ nativeEvent: { contentOffset: { x: 0 } } }));
    expect(shown()).toBe("2026-10");
    historyMonths = [november];
    await act(() => screen.update(createElement(HistoryScreen)));
    expect(keys()).toEqual(["2026-11", "2027-01"]);
    expect(shown()).toBe("2027-01");
    expect(pager().props.initialScrollIndex).toBe(1);
  } finally {
    await act(() => screen.unmount());
    historyMonths = [];
    fixtureToday = new Date(2026, 10, 10).getTime();
    vi.unstubAllGlobals();
  }
});

/** Where the month card is on the screen in the popover tests, and a cell's size. */
const CARD = { x: 16, y: 100, width: 360, height: 420 };
const CELL = 44;
/** Answers measureInWindow for the pager's frame, as the card at CARD. */
const measuredCard = (node: { type: unknown; props: unknown }) =>
  node.type === View && (node.props as { onLayout?: unknown }).onLayout
    ? { measureInWindow: (then: (...box: number[]) => void) => then(...Object.values(CARD)) }
    : null;
/** Answers measureInWindow for the date cells labelled in `cells`, at those window positions. */
const measuredCells =
  (cells: Record<string, { x: number; y: number }>) =>
  (node: { type: unknown; props: unknown }) => {
    const cell = cells[(node.props as { accessibilityLabel?: string }).accessibilityLabel ?? ""];
    if (node.type !== "Tap" || !cell) return null;
    return {
      measureInWindow: (then: (...box: number[]) => void) => then(cell.x, cell.y, CELL, CELL),
    };
  };
/** The day's popover (a menu), and how many there are. */
const menus = (root: ReactTestInstance) =>
  root.findAll((n) => n.type === View && n.props.role === "menu");
const menu = (root: ReactTestInstance) => {
  const [found] = menus(root);
  if (!found) throw Error("Missing popover");
  return found;
};
/** What drops the popover into place: around it, unlike the one that shows the calendar's dates. */
const popoverEnter = (root: ReactTestInstance) => {
  const found = root.findAllByType("Enter" as never).find((n) => n.props.distance !== 0);
  if (!found) throw Error("Missing popover entrance");
  return found;
};
/** The popover reports its height, as it does once drawn, and is placed. */
const measurePopover = (root: ReactTestInstance, height: number) =>
  act(() =>
    menu(root).props.onLayout({ nativeEvent: { layout: { x: 10, y: 0, width: 340, height } } }),
  );
const placedTop = (root: ReactTestInstance) => StyleSheet.flatten(menu(root).props.style).top;

it("opens a trained date's sessions in a popover under it, moves it to another date and closes it on a second tap", async () => {
  const month = (workouts: WorkoutSummary[]) => [monthOf(2026, 10, workouts)];
  historyMonths = month([
    session("Evening", [2026, 10, 9, 18], { volumeKg: 3100, durationMinutes: 48 }),
    session("Morning", [2026, 10, 9, 8]),
    session("Other day", [2026, 10, 10, 8]),
  ]);
  fixtureRecords = new Map([["Evening", [record("s1")]]]);
  // Monday the 9th is the first cell of its third week and Tuesday the 10th the one beside it.
  const { screen, root, layout } = await mountHistory({ createNodeMock: measuredCard });
  let page: ReactTestRenderer | undefined;
  try {
    await layout(CARD.width);
    const pager = () => root.findByType(FlatList);
    const renderPage = () => pager().props.renderItem({ item: pager().props.data[0], index: 0 });
    await act(() => {
      page = create(renderPage(), {
        createNodeMock: measuredCells({
          [`${longDate(2026, 10, 9)}, 2 workouts, with a record`]: { x: 33, y: 380 },
          [`${longDate(2026, 10, 10)}, today, 1 workout`]: { x: 82, y: 380 },
        }),
      });
    });
    if (!page) throw Error("Missing month card");
    const days = page.root;
    const monday = () =>
      days.findByProps({
        accessibilityLabel: `${longDate(2026, 10, 9)}, 2 workouts, with a record`,
      });
    const tuesday = () =>
      days.findByProps({ accessibilityLabel: `${longDate(2026, 10, 10)}, today, 1 workout` });
    // Taps reach the card's cells as they are drawn now: the pager redraws the page as it changes.
    const tap = async (cell: () => ReactTestInstance) => {
      await act(() => cell().props.onPress());
      await act(() => page?.update(renderPage()));
    };
    const links = () =>
      root
        .findAllByType(Link)
        .map((link) => link.props.href)
        .filter((href) => href.pathname === "/workout/[id]")
        .map((href) => href.params.id);
    const texts = (node: ReactTestInstance) =>
      node.findAllByType(Text).map((n) => n.children.join(""));
    expect(menus(root)).toHaveLength(0);
    expect(links()).toEqual([]);

    // Opening it puts the keyboard away, should the search field have it.
    keyboard.dismiss.mockClear();
    await tap(monday);
    expect(keyboard.dismiss).toHaveBeenCalledOnce();
    expect(monday().props.accessibilityState.expanded).toBe(true);
    const date = dayLabel(new Date(2026, 10, 9).toISOString(), undefined, fixtureToday);
    expect(menu(root).props).toMatchObject({ role: "menu", "aria-label": `${date}, 2 workouts` });
    // Measured out of sight first, then shown under the cell (its bottom is 324 pt down the card),
    // its arrow at the cell's middle.
    expect(StyleSheet.flatten(menu(root).props.style).opacity).toBe(0);
    expect(menu(root).props["aria-hidden"]).toBe(true);
    expect(menu(root).props.pointerEvents).toBe("none");
    await measurePopover(root, 150);
    expect(menu(root).props.pointerEvents).toBe("auto");
    expect(StyleSheet.flatten(menu(root).props.style)).toMatchObject({ position: "absolute" });
    expect(StyleSheet.flatten(menu(root).props.style).opacity).toBeUndefined();
    expect(placedTop(root)).toBe(333);
    const arrow = () => {
      const [first] = menu(root).findAll((n) => n.type === View && n.props["aria-hidden"]);
      if (!first) throw Error("Missing arrow");
      return first;
    };
    expect(StyleSheet.flatten(arrow().props.style).left).toBe(17 + 22 - 10 - 6);
    expect(texts(menu(root)).slice(0, 2)).toEqual([date, "2 workouts"]);
    // A row per workout, opening it, with its time, length and volume and a diamond for its record.
    expect(
      menu(root)
        .findAllByType(Link)
        .map((link) => link.props.href),
    ).toEqual(["Evening", "Morning"].map((id) => ({ pathname: "/workout/[id]", params: { id } })));
    const evening = menu(root).findAllByType(Link)[0];
    if (!evening) throw Error("Missing Evening");
    const detail = `${timeLabel(new Date(2026, 10, 9, 18).toISOString())} · ${workoutMinutesLabel(48)} · ${readoutWeight(3100, "kg")} kg`;
    expect(texts(evening)).toEqual(["Evening", detail]);
    expect(evening.findAllByType(RecordMark)).toHaveLength(1);
    expect(evening.findByType("Tap" as never).props).toMatchObject({
      accessibilityRole: "menuitem",
      accessibilityLabel: `Evening, 1 record, ${detail.split(" · ").join(", ")}`,
    });
    expect(menu(root).findAllByType(Link)[1]?.findAllByType(RecordMark)).toHaveLength(0);
    // The old list under the card is gone: every workout link is in the popover.
    expect(links()).toEqual(["Evening", "Morning"]);

    // Another trained date moves it there, measured afresh.
    await tap(tuesday);
    expect(menus(root)).toHaveLength(1);
    expect(links()).toEqual(["Other day"]);
    expect(StyleSheet.flatten(menu(root).props.style).opacity).toBe(0);
    await measurePopover(root, 90);
    expect(StyleSheet.flatten(arrow().props.style).left).toBe(66 + 22 - 10 - 6);
    expect(monday().props.accessibilityState.expanded).toBe(false);
    expect(tuesday().props.accessibilityState.expanded).toBe(true);

    // The same date again closes it.
    await tap(tuesday);
    expect(menus(root)).toHaveLength(0);
    expect(links()).toEqual([]);
    expect(tuesday().props.accessibilityState.expanded).toBe(false);
    const wednesday = days.findByProps({ children: 11 });
    expect(wednesday.props.accessibilityLabel).toBe(longDate(2026, 10, 11));
    expect(wednesday.parent?.props.onPress).toBeUndefined();

    // Opened again, it is measured again rather than shown where it last was.
    await tap(tuesday);
    expect(StyleSheet.flatten(menu(root).props.style).opacity).toBe(0);

    // Once Tuesday's and Monday's sessions are gone, nothing stays open.
    historyMonths = month([session("Later", [2026, 10, 12, 8])]);
    await act(() => screen.update(createElement(HistoryScreen)));
    await act(() => page?.update(renderPage()));
    expect(menus(root)).toHaveLength(0);
    const refreshed = days.findByProps({ children: 9 });
    expect(refreshed.props.accessibilityLabel).toBe(longDate(2026, 10, 9));
    // Like Sunday the 8th, an earlier date without a workout.
    expect(refreshed.parent?.props.style).toEqual(
      days.findByProps({ children: 8 }).parent?.props.style,
    );

    // A session added to that date later, say by sync, leaves it closed until it is picked.
    historyMonths = month([
      session("Synced", [2026, 10, 9, 7]),
      session("Later", [2026, 10, 12, 8]),
    ]);
    await act(() => screen.update(createElement(HistoryScreen)));
    await act(() => page?.update(renderPage()));
    expect(menus(root)).toHaveLength(0);
    const synced = days.findByProps({ accessibilityLabel: `${longDate(2026, 10, 9)}, 1 workout` });
    expect(synced.props.accessibilityState.expanded).toBe(false);
    await act(() => synced.props.onPress());
    expect(links()).toEqual(["Synced"]);
  } finally {
    await act(() => {
      page?.unmount();
      screen.unmount();
    });
    historyMonths = [];
    fixtureRecords = new Map();
    vi.unstubAllGlobals();
  }
});

it("closes the day's popover on a touch outside it, on scrolling or paging, and on Escape", async () => {
  historyMonths = [
    monthOf(2026, 10, [session("Push", [2026, 10, 9, 18])]),
    monthOf(2026, 9, [session("Legs", [2026, 9, 14, 18])]),
  ];
  const { screen, root, layout } = await mountHistory({
    createNodeMock: (node) =>
      node.type === FlatList ? { scrollToOffset: () => {} } : measuredCard(node),
  });
  let page: ReactTestRenderer | undefined;
  try {
    await layout(CARD.width);
    const pager = () => root.findByType(FlatList);
    const label = `${longDate(2026, 10, 9)}, 1 workout`;
    const cells = measuredCells({ [label]: { x: 33, y: 380 } });
    let cellNode: unknown = null;
    await act(() => {
      page = create(pager().props.renderItem({ item: pager().props.data[1], index: 1 }), {
        createNodeMock: (node) => {
          const found = cells(node);
          if (found) cellNode = found;
          return found;
        },
      });
    });
    if (!page) throw Error("Missing month card");
    const day = page.root.findByProps({ accessibilityLabel: label });
    // Opened and measured: under the cell, 433 to 533 pt down the screen.
    const open = async () => {
      await act(() => day.props.onPress());
      await measurePopover(root, 100);
    };
    const touchStart = (pageX: number, pageY: number) =>
      root
        .find((n) => n.type === View && n.props.onStartShouldSetResponderCapture)
        .props.onStartShouldSetResponderCapture({ nativeEvent: { pageX, pageY } });
    const grant = () =>
      act(() =>
        root.find((n) => n.type === View && n.props.onResponderGrant).props.onResponderGrant(),
      );

    // Closed, the screen leaves every touch alone.
    expect(touchStart(30, 700)).toBe(false);
    await open();
    expect(menus(root)).toHaveLength(1);
    // Touches on the card go to its dates; touches on the popover stay in it.
    expect(touchStart(30, 200)).toBe(false);
    expect(menu(root).props.onStartShouldSetResponder()).toBe(true);
    // Below the card, the popover from its last weeks still counts as inside.
    expect(touchStart(40, 528)).toBe(false);
    // Anywhere else, the touch is taken and only closes it.
    expect(touchStart(40, 650)).toBe(true);
    await grant();
    expect(menus(root)).toHaveLength(0);
    expect(touchStart(40, 650)).toBe(false);

    // The card moving down the list, say a review card arriving above it.
    const frame = root.find((n) => n.type === View && n.props.onResponderRelease);
    const frameAt = (y: number) =>
      act(() => frame.props.onLayout({ nativeEvent: { layout: { width: CARD.width, y } } }));
    await frameAt(0);
    await open();
    await frameAt(0);
    expect(menus(root)).toHaveLength(1);
    await frameAt(64);
    expect(menus(root)).toHaveLength(0);

    // A tap on the card away from its trained dates.
    await open();
    expect(frame.props.onStartShouldSetResponder()).toBe(true);
    await act(() => frame.props.onResponderRelease());
    expect(menus(root)).toHaveLength(0);
    expect(frame.props.onStartShouldSetResponder()).toBe(false);

    // Dragging the page.
    await open();
    await act(() => listProps.current?.onScrollBeginDrag?.());
    expect(menus(root)).toHaveLength(0);

    // The page moving without a drag, say a tap on the status bar: the popover's place is stale.
    await open();
    await act(() => listProps.current?.onScroll?.({ nativeEvent: { contentOffset: { y: 40 } } }));
    expect(foldScroll).toHaveBeenCalled();
    expect(menus(root)).toHaveLength(0);
    await act(() => listProps.current?.onScroll?.({ nativeEvent: { contentOffset: { y: 0 } } }));

    // Swiping to another month, or going there by button.
    await open();
    await act(() => pager().props.onScrollBeginDrag());
    expect(menus(root)).toHaveLength(0);
    await open();
    await act(() => root.findByProps({ accessibilityLabel: "Show older month" }).props.onPress());
    expect(menus(root)).toHaveLength(0);
    // Opened while the months are still sliding, where its date was measured is already stale.
    await act(() => root.findByProps({ accessibilityLabel: "Show newer month" }).props.onPress());
    await open();
    await act(() => pager().props.onScroll({ nativeEvent: { contentOffset: { x: 200 } } }));
    expect(menus(root)).toHaveLength(0);
    await act(() =>
      pager().props.onScroll({ nativeEvent: { contentOffset: { x: CARD.width - 2 } } }),
    );

    // Switching to the year.
    await open();
    const tabs = () => root.findByType("ChartTabs" as never).props;
    await act(() => tabs().onChange("year"));
    expect(menus(root)).toHaveLength(0);
    await act(() => tabs().onChange("month"));
    expect(menus(root)).toHaveLength(0);

    // Opening one of its workouts, or leaving History for another tab.
    await open();
    await act(() => menu(root).findByType(Link).props.onPress());
    expect(menus(root)).toHaveLength(0);
    await open();
    await act(() => {
      for (const { type, listener } of [...screenEvents]) if (type === "blur") listener({});
    });
    expect(menus(root)).toHaveLength(0);

    // The week bar's search, which scrolls back up to the field.
    await open();
    await act(() =>
      root
        .findByType("BarAction" as never)
        .findByType("BarButton" as never)
        .props.onPress(),
    );
    expect(menus(root)).toHaveLength(0);

    // A screen reader's Escape, or its Close action, which go back to the date.
    await open();
    focusMoves.mockClear();
    await act(() => menu(root).props.onAccessibilityEscape());
    expect(menus(root)).toHaveLength(0);
    expect(focusMoves).toHaveBeenLastCalledWith(cellNode);
    await open();
    expect(menu(root).props.accessibilityActions).toEqual([{ name: "escape", label: "Close" }]);
    focusMoves.mockClear();
    await act(() =>
      menu(root).props.onAccessibilityAction({ nativeEvent: { actionName: "escape" } }),
    );
    expect(menus(root)).toHaveLength(0);
    expect(focusMoves).toHaveBeenLastCalledWith(cellNode);
  } finally {
    await act(() => {
      page?.unmount();
      screen.unmount();
    });
    historyMonths = [];
    vi.unstubAllGlobals();
  }
});

it("closes the popover when a newer month takes the pager's place, so touches aren't swallowed", async () => {
  historyMonths = [monthOf(2026, 10, [session("Push", [2026, 10, 9, 18])])];
  const { screen, root, layout } = await mountHistory({ createNodeMock: measuredCard });
  let page: ReactTestRenderer | undefined;
  try {
    await layout(CARD.width);
    const pager = () => root.findByType(FlatList);
    const label = `${longDate(2026, 10, 9)}, 1 workout`;
    await act(() => {
      page = create(pager().props.renderItem({ item: pager().props.data[0], index: 0 }), {
        createNodeMock: measuredCells({ [label]: { x: 33, y: 380 } }),
      });
    });
    await act(() => page?.root.findByProps({ accessibilityLabel: label }).props.onPress());
    await measurePopover(root, 100);
    expect(menus(root)).toHaveLength(1);
    // Midnight into December: the pager now shows December, newest, without the 9th.
    fixtureToday = new Date(2026, 11, 1, 0, 5).getTime();
    await act(() => screen.update(createElement(HistoryScreen)));
    expect(pager().props.data.map((m: { key: string }) => m.key)).toEqual(["2026-11", "2026-12"]);
    expect(menus(root)).toHaveLength(0);
    const capture = root.find((n) => n.type === View && n.props.onStartShouldSetResponderCapture)
      .props.onStartShouldSetResponderCapture;
    expect(capture({ nativeEvent: { pageX: 40, pageY: 650 } })).toBe(false);
  } finally {
    await act(() => {
      page?.unmount();
      screen.unmount();
    });
    fixtureToday = new Date(2026, 10, 10).getTime();
    historyMonths = [];
    vi.unstubAllGlobals();
  }
});

it("scrolls the list up to make room for a popover that would run under the tabs", async () => {
  historyMonths = [monthOf(2026, 10, [session("Push", [2026, 10, 30, 18])])];
  // An iPhone SE with a workout running: the tabs and the mini player cover its bottom 140 pt.
  screenHeight = 667;
  const scrollTo = vi.fn();
  sessionList.getScrollResponder.mockReturnValue({ scrollTo });
  const { screen, root, layout } = await mountHistory({ createNodeMock: measuredCard }, 140);
  let page: ReactTestRenderer | undefined;
  try {
    await layout(CARD.width);
    await act(() => {
      listProps.current?.onLayout?.({ nativeEvent: { layout: { height: 667 } } });
      listProps.current?.onContentSizeChange?.(390, 2000);
    });
    const pager = () => root.findByType(FlatList);
    // Monday the 30th, alone in the last week, 480 to 524 pt down the screen.
    const label = `${longDate(2026, 10, 30)}, 1 workout`;
    await act(() => {
      page = create(pager().props.renderItem({ item: pager().props.data[0], index: 0 }), {
        createNodeMock: measuredCells({ [label]: { x: 33, y: 480 } }),
      });
    });
    await act(() => page?.root.findByProps({ accessibilityLabel: label }).props.onPress());
    // 160 pt tall from 533 pt down, it would end 174 pt past the 519 pt it can reach (667 less
    // the bars' 140 and an 8 pt margin).
    await measurePopover(root, 160);
    expect(scrollTo).toHaveBeenCalledWith({ y: 174, animated: true });
    // It stays under the date, which moves up with the list.
    expect(placedTop(root)).toBe(424 + 9);
    // That scroll doesn't close it, nor do the touches on its new place.
    for (const y of [60, 174]) {
      await act(() => listProps.current?.onScroll?.({ nativeEvent: { contentOffset: { y } } }));
    }
    expect(menus(root)).toHaveLength(1);
    const capture = root.find((n) => n.type === View && n.props.onStartShouldSetResponderCapture)
      .props.onStartShouldSetResponderCapture;
    // Now 359 to 519 pt down the screen, under the card that ends at 346.
    expect(capture({ nativeEvent: { pageX: 40, pageY: 500 } })).toBe(false);
    expect(capture({ nativeEvent: { pageX: 40, pageY: 530 } })).toBe(true);
    // Grown by a synced workout to 220 pt, it would run 60 pt under the tabs again: placed afresh,
    // the list scrolls on to make room.
    await measurePopover(root, 220);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 234, animated: true });
    expect(menus(root)).toHaveLength(1);
    await act(() => listProps.current?.onScroll?.({ nativeEvent: { contentOffset: { y: 234 } } }));
    // Its taller self, now 299 to 519 pt down the screen, is all inside.
    expect(capture({ nativeEvent: { pageX: 40, pageY: 510 } })).toBe(false);
    // Moving on from there closes it.
    await act(() => listProps.current?.onScroll?.({ nativeEvent: { contentOffset: { y: 250 } } }));
    expect(menus(root)).toHaveLength(0);
  } finally {
    await act(() => {
      page?.unmount();
      screen.unmount();
    });
    screenHeight = 2000;
    sessionList.getScrollResponder.mockReset();
    historyMonths = [];
    vi.unstubAllGlobals();
  }
});

it("leaves the calendar as drawn when the main action comes or goes with the tabs, and still keeps its popover clear of it", async () => {
  historyMonths = [monthOf(2026, 10, [session("Push", [2026, 10, 30, 18])])];
  screenHeight = 667;
  const scrollTo = vi.fn();
  sessionList.getScrollResponder.mockReturnValue({ scrollTo });
  const { screen, root, layout } = await mountHistory({ createNodeMock: measuredCard }, 80);
  let page: ReactTestRenderer | undefined;
  try {
    await layout(CARD.width);
    await act(() => {
      listProps.current?.onLayout?.({ nativeEvent: { layout: { height: 667 } } });
      listProps.current?.onContentSizeChange?.(390, 2000);
    });
    const pager = () => root.findByType(FlatList);
    const drawn = pager().props;
    // A tab with a main action comes on show, so more of every tab is covered. The card holds
    // hundreds of dates: drawing them again on each switch is what made the tabs lag.
    await act(() =>
      screen.update(
        createElement(MainActionHeight.Provider, { value: 140 }, createElement(HistoryScreen)),
      ),
    );
    expect(pager().props).toBe(drawn);
    // The popover keeps clear of the 140 pt covered now, not the 80 pt when the card was drawn.
    const label = `${longDate(2026, 10, 30)}, 1 workout`;
    await act(() => {
      page = create(pager().props.renderItem({ item: pager().props.data[0], index: 0 }), {
        createNodeMock: measuredCells({ [label]: { x: 33, y: 480 } }),
      });
    });
    await act(() => page?.root.findByProps({ accessibilityLabel: label }).props.onPress());
    await measurePopover(root, 160);
    expect(scrollTo).toHaveBeenCalledWith({ y: 174, animated: true });
  } finally {
    await act(() => {
      page?.unmount();
      screen.unmount();
    });
    screenHeight = 2000;
    sessionList.getScrollResponder.mockReset();
    historyMonths = [];
    vi.unstubAllGlobals();
  }
});

it("places the popover again when a synced workout makes it taller, so its new row counts as inside", async () => {
  historyMonths = [monthOf(2026, 10, [session("Push", [2026, 10, 9, 18])])];
  const { screen, root, layout } = await mountHistory({ createNodeMock: measuredCard });
  let page: ReactTestRenderer | undefined;
  try {
    await layout(CARD.width);
    const pager = () => root.findByType(FlatList);
    const label = `${longDate(2026, 10, 9)}, 1 workout`;
    await act(() => {
      page = create(pager().props.renderItem({ item: pager().props.data[0], index: 0 }), {
        createNodeMock: measuredCells({ [label]: { x: 33, y: 380 } }),
      });
    });
    await act(() => page?.root.findByProps({ accessibilityLabel: label }).props.onPress());
    // 433 to 533 pt down the screen.
    await measurePopover(root, 100);
    const capture = () =>
      root
        .find((n) => n.type === View && n.props.onStartShouldSetResponderCapture)
        .props.onStartShouldSetResponderCapture({ nativeEvent: { pageX: 40, pageY: 570 } });
    expect(capture()).toBe(true);
    historyMonths = [
      monthOf(2026, 10, [session("Push", [2026, 10, 9, 18]), session("Synced", [2026, 10, 9, 7])]),
    ];
    await act(() => screen.update(createElement(HistoryScreen)));
    expect(menu(root).findAllByType(Link)).toHaveLength(2);
    await measurePopover(root, 158);
    expect(placedTop(root)).toBe(333);
    expect(capture()).toBe(false);
  } finally {
    await act(() => {
      page?.unmount();
      screen.unmount();
    });
    historyMonths = [];
    vi.unstubAllGlobals();
  }
});

it("moves the popover to a date tapped while the list scrolls to make room, rather than closing it", async () => {
  historyMonths = [
    monthOf(2026, 10, [session("Wed", [2026, 10, 25, 18]), session("Fri", [2026, 10, 27, 18])]),
  ];
  screenHeight = 667;
  const scrollTo = vi.fn();
  sessionList.getScrollResponder.mockReturnValue({ scrollTo });
  const { screen, root, layout } = await mountHistory({ createNodeMock: measuredCard }, 140);
  let page: ReactTestRenderer | undefined;
  try {
    await layout(CARD.width);
    await act(() => {
      listProps.current?.onLayout?.({ nativeEvent: { layout: { height: 667 } } });
      listProps.current?.onContentSizeChange?.(390, 2000);
    });
    const pager = () => root.findByType(FlatList);
    const renderPage = () => pager().props.renderItem({ item: pager().props.data[0], index: 0 });
    const wednesday = `${longDate(2026, 10, 25)}, 1 workout`;
    const friday = `${longDate(2026, 10, 27)}, 1 workout`;
    await act(() => {
      page = create(renderPage(), {
        createNodeMock: measuredCells({
          [wednesday]: { x: 131, y: 480 },
          [friday]: { x: 229, y: 480 },
        }),
      });
    });
    const tap = async (label: string) => {
      await act(() => page?.update(renderPage()));
      await act(() => page?.root.findByProps({ accessibilityLabel: label }).props.onPress());
    };
    await tap(wednesday);
    await measurePopover(root, 160);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 174, animated: true });
    // Part way there, Friday: the scroll stops where it is and Friday's popover takes over.
    await act(() => listProps.current?.onScroll?.({ nativeEvent: { contentOffset: { y: 60 } } }));
    await tap(friday);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 60, animated: false });
    await act(() => listProps.current?.onScroll?.({ nativeEvent: { contentOffset: { y: 60 } } }));
    expect(menu(root).findByType(Link).props.href.params.id).toBe("Fri");
    // Friday's own room is made from there; its scroll ending without a last onScroll still
    // settles where the popover's place was worked out.
    await measurePopover(root, 160);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 234, animated: true });
    await act(() =>
      listProps.current?.onMomentumScrollEnd?.({ nativeEvent: { contentOffset: { y: 234 } } }),
    );
    await act(() => listProps.current?.onScroll?.({ nativeEvent: { contentOffset: { y: 234 } } }));
    expect(menus(root)).toHaveLength(1);
    await act(() => listProps.current?.onScroll?.({ nativeEvent: { contentOffset: { y: 200 } } }));
    expect(menus(root)).toHaveLength(0);
  } finally {
    await act(() => {
      page?.unmount();
      screen.unmount();
    });
    screenHeight = 2000;
    sessionList.getScrollResponder.mockReset();
    historyMonths = [];
    vi.unstubAllGlobals();
  }
});

it("opens the popover above its date when the list can't scroll, its rows scrolling when it's too tall", async () => {
  historyMonths = [
    monthOf(2026, 10, [
      session("Push", [2026, 10, 30, 18]),
      ...[1, 2, 3, 4, 5, 6].map((n) => session(`Walk ${n}`, [2026, 10, 30, n])),
    ]),
  ];
  screenHeight = 667;
  const { screen, root, layout } = await mountHistory({ createNodeMock: measuredCard }, 140);
  let page: ReactTestRenderer | undefined;
  try {
    await layout(CARD.width);
    // A short history: nothing below the card to scroll up.
    await act(() => {
      listProps.current?.onLayout?.({ nativeEvent: { layout: { height: 667 } } });
      listProps.current?.onContentSizeChange?.(390, 667);
    });
    const pager = () => root.findByType(FlatList);
    const renderPage = () => pager().props.renderItem({ item: pager().props.data[0], index: 0 });
    const label = `${longDate(2026, 10, 30)}, 7 workouts`;
    await act(() => {
      page = create(renderPage(), {
        createNodeMock: measuredCells({ [label]: { x: 33, y: 480 } }),
      });
    });
    // Taps reach the card's cells as they are drawn now.
    const open = async (height: number) => {
      await act(() => page?.update(renderPage()));
      await act(() => page?.root.findByProps({ accessibilityLabel: label }).props.onPress());
      await measurePopover(root, height);
    };
    const arrowStyle = () => {
      const [first] = menu(root).findAll((n) => n.type === View && n.props["aria-hidden"]);
      return StyleSheet.flatten(first?.props.style);
    };
    // 160 pt fits in the 335 pt over the date (its top 380 pt down the card), arrow pointing down.
    await open(160);
    expect(placedTop(root)).toBe(380 - 9 - 160);
    expect(arrowStyle()).toMatchObject({ bottom: -7, borderBottomWidth: 1, borderTopWidth: 0 });
    expect(root.findAllByType("Scroll" as never)).toHaveLength(0);
    await act(() => page?.update(renderPage()));
    await act(() => page?.root.findByProps({ accessibilityLabel: label }).props.onPress());
    // 450 pt doesn't fit either side: it takes the 335 over the date and its rows scroll.
    await open(450);
    expect(placedTop(root)).toBe(380 - 9 - 335);
    expect(root.findByType("Scroll" as never).findAllByType(Link)).toHaveLength(7);
    expect(StyleSheet.flatten(popoverEnter(root).props.style).maxHeight).toBe(335);
  } finally {
    await act(() => {
      page?.unmount();
      screen.unmount();
    });
    screenHeight = 2000;
    historyMonths = [];
    vi.unstubAllGlobals();
  }
});

it("keeps what an open popover covers out of reach: the search field and the rows", async () => {
  historyMonths = [monthOf(2026, 10, [session("Push", [2026, 10, 9, 18])])];
  const { screen, root, layout } = await mountHistory({ createNodeMock: measuredCard });
  let page: ReactTestRenderer | undefined;
  try {
    await layout(CARD.width);
    const pager = () => root.findByType(FlatList);
    const label = `${longDate(2026, 10, 9)}, 1 workout`;
    await act(() => {
      page = create(pager().props.renderItem({ item: pager().props.data[0], index: 0 }));
    });
    const field = () =>
      root.find(
        (n) =>
          n.type === View && "pointerEvents" in n.props && n.findAllByType(TextInput).length > 0,
      );
    const row = () => {
      const section = { month: historyMonths[0] };
      return listProps.current?.renderItem?.({
        item: historyMonths[0]?.workouts[0],
        index: 0,
        section,
      }).props;
    };
    const header = () =>
      listProps.current?.renderSectionHeader?.({ section: { month: historyMonths[0] } }).props;
    // A search that finds nothing, under the field.
    await act(() => root.findByType(TextInput).props.onChangeText("zzz"));
    expect(listProps.current?.ListEmptyComponent?.props.hidden).toBe(false);
    expect(field()?.props.pointerEvents).toBe("auto");
    expect(field()?.props["aria-hidden"]).toBeUndefined();
    expect(row()?.hidden).toBe(false);
    expect(header()?.hidden).toBe(false);
    await act(() => page?.root.findByProps({ accessibilityLabel: label }).props.onPress());
    // A first tap on the field only closes the popover: it takes no touches meanwhile.
    expect(field()?.props).toMatchObject({
      pointerEvents: "none",
      "aria-hidden": true,
      accessibilityElementsHidden: true,
      importantForAccessibility: "no-hide-descendants",
    });
    expect(row()?.hidden).toBe(true);
    expect(header()?.hidden).toBe(true);
    expect(listProps.current?.ListEmptyComponent?.props.hidden).toBe(true);
    expect(listProps.current?.extraData).toBe(true);
    await act(() =>
      page?.update(pager().props.renderItem({ item: pager().props.data[0], index: 0 })),
    );
    await act(() => page?.root.findByProps({ accessibilityLabel: label }).props.onPress());
    expect(field()?.props.pointerEvents).toBe("auto");
    expect(row()?.hidden).toBe(false);
  } finally {
    await act(() => {
      page?.unmount();
      screen.unmount();
    });
    historyMonths = [];
    vi.unstubAllGlobals();
  }
});

it("draws each session's sets as a barcode with its record set in brass", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const workout = session("Push", [2026, 10, 3, 17], {
    volumeKg: 2450,
    durationMinutes: 72,
    sets: 3,
    exercises: [
      {
        id: "e1",
        name: "Bench Press",
        sets: 2,
        bars: [
          { setId: "s0", magnitude: 400, warmup: true },
          { setId: "s1", magnitude: 800, warmup: false },
        ],
      },
      { id: "e2", name: "Dip", sets: 1, bars: [{ setId: "s2", magnitude: 12, warmup: false }] },
    ],
  });
  historyMonths = [monthOf(2026, 10, [workout])];
  fixtureRecords = new Map([["Push", [record("s1")]]]);
  const { screen, root } = await mountHistory();
  let row: ReactTestRenderer | undefined;
  try {
    const list = root.findByType(SectionList);
    // The list scrolls under the week bar, from below it, and folds it as it goes.
    const scrolled = { nativeEvent: { contentOffset: { y: 12 } } };
    list.props.onScroll(scrolled);
    expect(foldScroll).toHaveBeenLastCalledWith(scrolled);
    expect(list.props.contentContainerStyle[1]).toEqual({ paddingTop: 128, paddingBottom: 0 });
    await act(() => {
      row = create(
        list.props.renderItem({ item: workout, index: 0, section: list.props.sections[0] }),
      );
    });
    if (!row) throw Error("Missing row");
    const link = row.root.findByType("Tap" as never);
    expect(link.props.accessibilityLabel).toContain("Push");
    expect(link.props.accessibilityLabel).toContain("1 record");
    expect(link.props.accessibilityLabel).toContain("1 h 12 min, 2,450 kg, 3 sets");
    const texts = row.root.findAllByType(Text).map((n) => n.children.join(""));
    expect(texts).toEqual(
      expect.arrayContaining(["03", "Tue", "1", "1 h 12 min · 2,450 kg · 3 sets"]),
    );
    const { SetBarcode } = await import("../src/ui/barcode.tsx");
    expect(row.root.findByType(SetBarcode).props.exercises).toEqual([
      [
        { magnitude: 400, warmup: true, record: false },
        { magnitude: 800, warmup: false, record: true },
      ],
      [{ magnitude: 12, warmup: false, record: false }],
    ]);
    // The only row of its month is rounded at both ends.
    const style = link.props.style;
    expect(style.borderTopLeftRadius).toBeGreaterThan(0);
    expect(style.borderBottomLeftRadius).toBeGreaterThan(0);
  } finally {
    await act(() => {
      row?.unmount();
      screen.unmount();
    });
    historyMonths = [];
    fixtureRecords = new Map();
    vi.unstubAllGlobals();
  }
});

it("finds a workout by its fourth movement, shows the match on its card, and clears the search", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const workout = {
    id: "strength",
    title: "Evening strength",
    startedAt: new Date(2026, 10, 3, 17).toISOString(),
    durationMinutes: 35,
    volumeKg: 400,
    sets: 4,
    loggedWarmups: 0,
    excludedWarmups: 0,
    recordedSeconds: null,
    missingTimedSets: 0,
    reps: 0,
    exercises: ["Squat", "Row", "Curl", "Ring Pull-up"].map((name) => ({
      id: name,
      name,
      sets: 1,
      bars: [],
    })),
  };
  historyMonths = [
    {
      key: "2026-11",
      year: 2026,
      month: 10,
      workouts: [workout, { ...workout, id: "other", title: "Easy day", exercises: [] }],
    },
  ];
  let screen: ReactTestRenderer | undefined;
  let card: ReactTestRenderer | undefined;
  try {
    await act(() => {
      screen = create(createElement(HistoryScreen));
    });
    if (!screen) throw Error("Missing history");
    const root = screen.root;
    const list = () => root.findByType(SectionList);
    const input = root.findByType(TextInput);
    expect(input.props.accessibilityLabel).toBe("Search workouts or exercises");
    await act(() => input.props.onChangeText("pullup"));
    const rows = list().props.sections[0].data;
    expect(rows.map((row: { id: string }) => row.id)).toEqual(["strength"]);
    await act(() => {
      card = create(list().props.renderItem({ item: rows[0] }));
    });
    if (!card) throw Error("Missing result card");
    const labels = card.root.findAllByType(Text).map((node) => node.children.join(""));
    expect(labels).toContain("Ring Pull-up +3");
    expect(card.root.findByType(Link).props.href).toBe("/workout/strength");
    await act(() => root.findByProps({ accessibilityLabel: "Clear search" }).props.onPress());
    expect(list().props.sections[0].data).toEqual(historyMonths[0]?.workouts);

    // A search that finds nothing says what search looks at, and its card's foot clears it.
    await act(() => input.props.onChangeText("  zercher "));
    expect(list().props.sections).toEqual([]);
    let empty: ReactTestRenderer | undefined;
    await act(() => {
      empty = create(list().props.ListEmptyComponent);
    });
    if (!empty) throw Error("Missing the empty state");
    const texts = empty.root.findAllByType(Text).map((node) => node.children.join(""));
    expect(texts).toEqual([
      "0 results",
      "Names and exercises",
      "Nothing matches “zercher”",
      "Search looks at workout names and the exercises in them.",
      "Clear search",
    ]);
    // The heading repeats the search, so session replays hide it like the field.
    const echo = empty.root
      .findAllByType(Text)
      .find((node) => node.children.join("").startsWith("Nothing"));
    expect(echo?.props.testID).toMatch(/\bph-no-capture\b/);
    const clear = empty.root.findAll((n) => n.props.accessibilityLabel === "Clear search");
    expect(clear).toHaveLength(1);
    await act(() => clear[0]?.props.onPress());
    expect(list().props.sections[0].data).toEqual(historyMonths[0]?.workouts);
    await act(() => empty?.unmount());
  } finally {
    await act(() => {
      card?.unmount();
      screen?.unmount();
    });
    historyMonths = [];
    vi.unstubAllGlobals();
  }
});

it("keeps the month controls on screen, greyed out, while there is only one month", async () => {
  historyMonths = [];
  const focus = vi.fn();
  const scrollTo = vi.fn();
  sessionList.getScrollResponder.mockReturnValue({ scrollTo });
  const { screen, root, layout } = await mountHistory({
    createNodeMock: (node) => (node.type === TextInput ? { focus } : null),
  });
  try {
    await layout(362);
    for (const label of ["Show newer month", "Show older month"]) {
      const control = root.findByProps({ accessibilityLabel: label });
      expect(control.props.disabled).toBe(true);
      expect(control.props.accessibilityState).toEqual({ disabled: true });
    }
    // The week bar's only History action is search: it scrolls back to the field and opens it.
    const search = root.findByType("BarAction" as never).findByType("BarButton" as never);
    expect(search.props.label).toBe("Search workouts or exercises");
    expect(focus).not.toHaveBeenCalled();
    await act(() => search.props.onPress());
    expect(scrollTo).toHaveBeenCalledWith({ y: 0, animated: true });
    // Without scrolling the page around the app, such as the landing page around the web demo.
    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  } finally {
    await act(() => screen.unmount());
    vi.unstubAllGlobals();
  }
});

it("opens leap-day sessions from an earlier month in the chosen weekday order", async () => {
  historyMonths = [
    monthOf(2024, 1, [
      session("evening", [2024, 1, 29, 18], { durationMinutes: 25 }),
      session("morning", [2024, 1, 29, 8], { durationMinutes: 0 }),
    ]),
  ];
  const { screen, root, layout } = await mountHistory({
    createNodeMock: (node) => (node.type === FlatList ? { scrollToOffset: () => {} } : null),
  });
  let card: ReactTestRenderer | undefined;
  try {
    await layout(362);
    await act(() => root.findByProps({ accessibilityLabel: "Show older month" }).props.onPress());
    const pager = () => root.findByType(FlatList);
    const renderFebruary = () =>
      pager().props.renderItem({ item: pager().props.data[0], index: 0 });
    await act(() => {
      card = create(renderFebruary());
    });
    if (!card) throw Error("Missing month card");
    const days = card.root;
    const text = () => root.findAllByType(Text).map((n) => n.children.join(""));
    expect(root.findByProps({ accessibilityLabel: "2 sessions on 1 training day" })).toBeDefined();
    const weekdays = root.findAll((n) => n.type === Text && n.props["aria-hidden"]);
    expect(weekdays.map((n) => n.children.join(""))).toEqual(["M", "T", "W", "T", "F", "S", "S"]);
    expect(days.findAllByProps({ children: 30 })).toHaveLength(0);
    const day = days.findByProps({ accessibilityRole: "button" });
    expect(day.props.accessibilityLabel).toContain("2 workouts");
    expect(day.findByType(Text).children.join("")).toBe("29");
    // Thursday, the fourth column with Monday first.
    const cell = day.parent;
    expect(cell?.parent?.children.indexOf(cell)).toBe(3);
    expect(text()).not.toContain("morning");
    await act(() => day.props.onPress());
    expect(text()).toContain("evening");
    expect(text().some((label) => label.endsWith(" · <1 min"))).toBe(true);
    expect(root.findAllByType(Link).map((link) => link.props.href)).toEqual(
      ["evening", "morning"].map((id) => ({ pathname: "/workout/[id]", params: { id } })),
    );
    await act(() => card?.update(renderFebruary()));
    await act(() => days.findByProps({ accessibilityRole: "button" }).props.onPress());
    expect(text()).not.toContain("evening");
  } finally {
    await act(() => {
      card?.unmount();
      screen.unmount();
    });
    historyMonths = [];
    vi.unstubAllGlobals();
  }
});

it("picks out the workout just saved once the finish sheet has gone, in view, and only once", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  historyMonths = [
    monthOf(2026, 10, [
      session("Push", [2026, 10, 10, 18], {
        exercises: [{ id: "bench", name: "Bench Press", sets: 3, bars: [] }],
      }),
      session("Legs", [2026, 10, 8, 18]),
    ]),
  ];
  let screen: ReactTestRenderer | undefined;
  try {
    await act(() => {
      screen = create(createElement(HistoryScreen));
    });
    if (!screen) throw Error("Missing History");
    const root = screen.root;
    const list = () => root.findByType(SectionList);
    const lit = () =>
      list()
        .props.sections.flatMap((section: { data: { id: string }[] }) =>
          section.data.map((item, index) => list().props.renderItem({ item, index, section })),
        )
        .filter((row: ReactElement<{ flash: boolean }>) => row.props.flash)
        .map((row: ReactElement<{ workout: { id: string } }>) => row.props.workout.id);
    const finishSheetClosed = (closing: boolean) =>
      act(() => {
        for (const { type, listener } of [...stackEvents]) {
          if (type === "transitionEnd") listener({ data: { closing } });
        }
      });

    // Searching for Legs before training: the Push saved next would be hidden by it.
    await act(() => root.findByType(TextInput).props.onChangeText("legs"));
    expect(list().props.sections[0].data.map((w: { id: string }) => w.id)).toEqual(["Legs"]);

    vi.mocked(useLocalSearchParams).mockReturnValue({ saved: "Push" });
    await act(() => screen?.update(createElement(HistoryScreen)));
    expect(root.findByType(TextInput).props.value).toBe("");
    expect(navigation.setParams).toHaveBeenCalledWith({ saved: undefined });
    // Nothing lights up under the finish sheet while it is still closing.
    expect(lit()).toEqual([]);
    await finishSheetClosed(true);
    expect(lit()).toEqual([]);
    expect(sessionList.scrollToLocation).not.toHaveBeenCalled();

    await finishSheetClosed(false);
    expect(lit()).toEqual(["Push"]);
    // The list's first item counts as 1 (its month's header is 0).
    expect(sessionList.scrollToLocation).toHaveBeenCalledExactlyOnceWith({
      sectionIndex: 0,
      itemIndex: 1,
      viewPosition: 0.5,
      animated: true,
    });
    // The fallback doesn't light it a second time.
    await act(() => vi.advanceTimersByTime(savedSettleMs));
    expect(lit()).toEqual(["Push"]);
    await act(() => vi.advanceTimersByTime(flashDuration - savedSettleMs));
    expect(lit()).toEqual([]);

    // With its id taken off the route, History doesn't play it again.
    vi.mocked(useLocalSearchParams).mockReturnValue({});
    await act(() => screen?.update(createElement(HistoryScreen)));
    await act(() => vi.advanceTimersByTime(savedSettleMs + flashDuration));
    expect(lit()).toEqual([]);
    expect(sessionList.scrollToLocation).toHaveBeenCalledTimes(1);
  } finally {
    await act(() => screen?.unmount());
    vi.mocked(useLocalSearchParams).mockReturnValue({});
    vi.clearAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    historyMonths = [];
  }
});

it("lights a saved workout after a moment when the closing sheet doesn't report it, keeping a search that shows it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  historyMonths = [
    monthOf(2026, 10, [session("Legs", [2026, 10, 8, 18])]),
    monthOf(2026, 9, [session("Hike", [2026, 9, 20, 9]), session("Easy legs", [2026, 9, 2, 9])]),
  ];
  let screen: ReactTestRenderer | undefined;
  try {
    await act(() => {
      screen = create(createElement(HistoryScreen));
    });
    if (!screen) throw Error("Missing History");
    const root = screen.root;
    const list = () => root.findByType(SectionList);
    await act(() => root.findByType(TextInput).props.onChangeText("legs"));
    // Synced in from another device while this one was training: an older workout.
    vi.mocked(useLocalSearchParams).mockReturnValue({ saved: "Easy legs" });
    await act(() => screen?.update(createElement(HistoryScreen)));
    expect(root.findByType(TextInput).props.value).toBe("legs");
    await act(() => vi.advanceTimersByTime(savedSettleMs - 1));
    expect(sessionList.scrollToLocation).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTime(1));
    const october = list().props.sections[1];
    expect(october.data.map((w: { id: string }) => w.id)).toEqual(["Easy legs"]);
    expect(
      list().props.renderItem({ item: october.data[0], index: 0, section: october }).props.flash,
    ).toBe(true);
    expect(sessionList.scrollToLocation).toHaveBeenCalledExactlyOnceWith({
      sectionIndex: 1,
      itemIndex: 1,
      viewPosition: 0.5,
      animated: true,
    });

    // Its row hadn't been drawn yet: the list heads for about where it is, then tries once more.
    const scrollTo = vi.fn();
    sessionList.getScrollResponder.mockReturnValue({ scrollTo });
    const failed = { averageItemLength: 90, index: 4, highestMeasuredFrameIndex: 2 };
    await act(() => list().props.onScrollToIndexFailed(failed));
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ y: 360, animated: false });
    await act(() => vi.advanceTimersByTime(100));
    expect(sessionList.scrollToLocation).toHaveBeenCalledTimes(2);
    expect(sessionList.scrollToLocation).toHaveBeenLastCalledWith({
      sectionIndex: 1,
      itemIndex: 1,
      viewPosition: 0.5,
      animated: true,
    });
    // Failing again doesn't keep retrying.
    await act(() => list().props.onScrollToIndexFailed(failed));
    await act(() => vi.advanceTimersByTime(1000));
    expect(sessionList.scrollToLocation).toHaveBeenCalledTimes(2);
  } finally {
    await act(() => screen?.unmount());
    vi.mocked(useLocalSearchParams).mockReturnValue({});
    vi.clearAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    historyMonths = [];
  }
});
