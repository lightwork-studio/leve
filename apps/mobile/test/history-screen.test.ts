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
import { dayLabel, readoutWeight, timeLabel, workoutMinutesLabel } from "../src/ui/format.ts";
import { RecordMark } from "../src/ui/record-mark.tsx";

/** The palette on screen while the system is in dark mode, as these tests set it. */
const dark = palettes.dark;

let historyMonths: ReturnType<typeof useHistory>["months"] = [];
let fixtureRecords = new Map<string, WorkoutRecord[]>();
let fixtureToday = new Date(2026, 10, 10).getTime();

// The History tab's navigation (its route params, and the stack it sits in), and its list.
const { navigation, stackEvents, screenEvents, sessionList, listProps } = vi.hoisted(() => {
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
    listProps: { current: null as { onScrollBeginDrag?: () => void } | null },
  };
});

vi.mock("expo-router", () => ({
  Link: "Link",
  useLocalSearchParams: vi.fn(() => ({})),
  useNavigation: () => navigation,
  router: { canGoBack: () => false, replace: vi.fn() },
}));
vi.mock("react-native-reanimated", () => ({ useReducedMotion: () => false }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0 }) }));
vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  SectionList: (props: {
    ListHeaderComponent: ReactElement;
    ref?: { current: unknown } | null;
    onScrollBeginDrag?: () => void;
  }) => {
    listProps.current = props;
    if (props.ref) props.ref.current = sessionList;
    return props.ListHeaderComponent;
  },
  FlatList: "Pages",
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
// The list starts under the week bar and folds it as it scrolls.
const foldScroll = vi.fn();
vi.mock("../src/ui/screen.tsx", () => ({
  BarButton: "BarButton",
  BackButton: "BackButton",
  tabContentStyle: {},
  useTabBottomPadding: () => 0,
  useTabScroll: () => ({
    paddingTop: 128,
    scrollProps: { onScroll: foldScroll, scrollEventThrottle: 16 },
  }),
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
const longDate = (y: number, m: number, d: number) =>
  new Date(y, m, d).toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  });

async function mountHistory(options?: Parameters<typeof create>[1]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let screen: ReactTestRenderer | undefined;
  await act(() => {
    screen = create(createElement(HistoryScreen), options);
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

it("pages through full-width months, oldest to newest, with each month's figures", async () => {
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
    expect(october.props.style.width).toBe(362);
    await act(() => {
      page = create(october);
    });
    if (!page) throw Error("Missing October");
    const spoken = page.root
      .findAll((n) => typeof n.props.accessibilityLabel === "string")
      .map((n) => n.props.accessibilityLabel);
    expect(spoken).toEqual(
      expect.arrayContaining([
        "2 sessions on 2 training days",
        "Volume 7,300 kg",
        "Time 1 h 50 min",
        "Records 2",
        `${longDate(2026, 9, 14)}, 1 workout, with a record`,
        `${longDate(2026, 9, 12)}, 1 workout`,
      ]),
    );
    const records = page.root.find(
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
    expect(scrollToOffset).toHaveBeenLastCalledWith({ offset: 0, animated: false });
    expect(older().props.disabled).toBe(true);
    expect(newer().props.disabled).toBe(false);
    expectVisibleMonth(0, 1);
    await layout(430);
    expect(root.findByType(FlatList).props.initialScrollIndex).toBe(0);
    await act(() =>
      root.findByType(FlatList).props.onScroll({ nativeEvent: { contentOffset: { x: 430 } } }),
    );
    expect(newer().props.disabled).toBe(true);
    expect(older().props.disabled).toBe(false);
    expectVisibleMonth(1, 0);
    await act(() => older().props.onPress());
    await act(() => newer().props.onPress());
    expect(scrollToOffset).toHaveBeenLastCalledWith({ offset: 430, animated: false });
  } finally {
    await act(() => screen.unmount());
    historyMonths = [];
    vi.unstubAllGlobals();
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

it("opens a trained date's sessions in a popover under it, moves it to another date and closes it on a second tap", async () => {
  const month = (workouts: WorkoutSummary[]) => [monthOf(2026, 10, workouts)];
  historyMonths = month([
    session("Evening", [2026, 10, 9, 18], { volumeKg: 3100, durationMinutes: 48 }),
    session("Morning", [2026, 10, 9, 8]),
    session("Other day", [2026, 10, 10, 8]),
  ]);
  fixtureRecords = new Map([["Evening", [record("s1")]]]);
  // The card sits 100 pt down the screen, 16 pt in; Monday the 9th is the first cell of its third
  // week and Tuesday the 10th the one beside it.
  const card = { x: 16, y: 100, width: 360, height: 420 };
  const cells: Record<string, { x: number; y: number }> = {
    [`${longDate(2026, 10, 9)}, 2 workouts, with a record`]: { x: 33, y: 380 },
    [`${longDate(2026, 10, 10)}, today, 1 workout`]: { x: 82, y: 380 },
  };
  const { screen, root, layout } = await mountHistory({
    createNodeMock: (node) =>
      node.type === View && (node.props as { onLayout?: unknown }).onLayout
        ? { measureInWindow: (then: (...box: number[]) => void) => then(...Object.values(card)) }
        : null,
  });
  let page: ReactTestRenderer | undefined;
  try {
    await layout(card.width);
    const pager = () => root.findByType(FlatList);
    const renderPage = () => pager().props.renderItem({ item: pager().props.data[0], index: 0 });
    await act(() => {
      page = create(renderPage(), {
        createNodeMock: (node) => {
          const cell =
            cells[(node.props as { accessibilityLabel?: string }).accessibilityLabel ?? ""];
          if (node.type !== "Tap" || !cell) return null;
          return {
            measureInWindow: (then: (...box: number[]) => void) => then(cell.x, cell.y, 44, 44),
          };
        },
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
    const popovers = () => root.findAll((n) => n.type === ("Enter" as never));
    const popover = () => root.find((n) => n.type === ("Enter" as never));
    const links = () =>
      root
        .findAllByType(Link)
        .map((link) => link.props.href)
        .filter((href) => href.pathname === "/workout/[id]")
        .map((href) => href.params.id);
    const texts = (node: ReturnType<typeof popover>) =>
      node.findAllByType(Text).map((n) => n.children.join(""));
    expect(popovers()).toHaveLength(0);
    expect(links()).toEqual([]);

    await tap(monday);
    expect(monday().props.accessibilityState.expanded).toBe(true);
    const menu = popover();
    const date = dayLabel(new Date(2026, 10, 9).toISOString(), undefined, fixtureToday);
    expect(menu.props).toMatchObject({ role: "menu", "aria-label": `${date}, 2 workouts` });
    // Under the cell (its bottom is 324 pt down the card), its arrow at the cell's middle.
    expect(StyleSheet.flatten(menu.props.style)).toMatchObject({ position: "absolute", top: 333 });
    // The arrow is drawn first; the rows' record diamonds are hidden from screen readers too.
    const arrow = () => {
      const [first] = popover().findAll((n) => n.type === View && n.props["aria-hidden"]);
      if (!first) throw Error("Missing arrow");
      return first;
    };
    expect(StyleSheet.flatten(arrow().props.style).left).toBe(17 + 22 - 10 - 6);
    expect(texts(menu).slice(0, 2)).toEqual([date, "2 workouts"]);
    // A row per workout, opening it, with its time, length and volume and a diamond for its record.
    expect(menu.findAllByType(Link).map((link) => link.props.href)).toEqual(
      ["Evening", "Morning"].map((id) => ({ pathname: "/workout/[id]", params: { id } })),
    );
    const evening = menu.findAllByType(Link)[0];
    if (!evening) throw Error("Missing Evening");
    const detail = `${timeLabel(new Date(2026, 10, 9, 18).toISOString())} · ${workoutMinutesLabel(48)} · ${readoutWeight(3100, "kg")} kg`;
    expect(texts(evening)).toEqual(["Evening", detail]);
    expect(evening.findAllByType(RecordMark)).toHaveLength(1);
    expect(evening.findByType("Tap" as never).props).toMatchObject({
      accessibilityRole: "menuitem",
      accessibilityLabel: `Evening, 1 record, ${detail.split(" · ").join(", ")}`,
    });
    expect(menu.findAllByType(Link)[1]?.findAllByType(RecordMark)).toHaveLength(0);
    // The old list under the card is gone: every workout link is in the popover.
    expect(links()).toEqual(["Evening", "Morning"]);

    // Another trained date moves it there.
    await tap(tuesday);
    expect(popovers()).toHaveLength(1);
    expect(links()).toEqual(["Other day"]);
    expect(StyleSheet.flatten(arrow().props.style).left).toBe(66 + 22 - 10 - 6);
    expect(monday().props.accessibilityState.expanded).toBe(false);
    expect(tuesday().props.accessibilityState.expanded).toBe(true);

    // The same date again closes it.
    await tap(tuesday);
    expect(popovers()).toHaveLength(0);
    expect(links()).toEqual([]);
    expect(tuesday().props.accessibilityState.expanded).toBe(false);
    const wednesday = days.findByProps({ children: 11 });
    expect(wednesday.props.accessibilityLabel).toBe(longDate(2026, 10, 11));
    expect(wednesday.parent?.props.onPress).toBeUndefined();

    // Once Monday's sessions are gone, its date is like any other and nothing stays open.
    await tap(monday);
    historyMonths = month([session("Other day", [2026, 10, 10, 8])]);
    await act(() => screen.update(createElement(HistoryScreen)));
    await act(() => page?.update(renderPage()));
    expect(popovers()).toHaveLength(0);
    const refreshed = days.findByProps({ children: 9 });
    expect(refreshed.props.accessibilityLabel).toBe(longDate(2026, 10, 9));
    // Like Sunday the 8th, an earlier date without a workout.
    expect(refreshed.parent?.props.style).toEqual(
      days.findByProps({ children: 8 }).parent?.props.style,
    );

    // A session added to that date later, say by sync, leaves it closed until it is picked.
    historyMonths = month([
      session("Synced", [2026, 10, 9, 7]),
      session("Other day", [2026, 10, 10, 8]),
    ]);
    await act(() => screen.update(createElement(HistoryScreen)));
    await act(() => page?.update(renderPage()));
    expect(popovers()).toHaveLength(0);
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
  const card = { x: 16, y: 100, width: 360, height: 420 };
  const { screen, root, layout } = await mountHistory({
    createNodeMock: (node) => {
      if (node.type === FlatList) return { scrollToOffset: () => {} };
      if (node.type === View && (node.props as { onLayout?: unknown }).onLayout)
        return {
          measureInWindow: (then: (...box: number[]) => void) => then(...Object.values(card)),
        };
      return null;
    },
  });
  let page: ReactTestRenderer | undefined;
  try {
    await layout(card.width);
    const pager = () => root.findByType(FlatList);
    await act(() => {
      page = create(pager().props.renderItem({ item: pager().props.data[1], index: 1 }));
    });
    if (!page) throw Error("Missing month card");
    const day = page.root.findByProps({
      accessibilityLabel: `${longDate(2026, 10, 9)}, 1 workout`,
    });
    const open = () => act(() => day.props.onPress());
    const popovers = () => root.findAll((n) => n.type === ("Enter" as never));
    const popover = () => root.find((n) => n.type === ("Enter" as never));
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
    expect(popovers()).toHaveLength(1);
    // Touches on the card go to its dates; touches on the popover stay in it.
    expect(touchStart(30, 200)).toBe(false);
    expect(popover().props.onStartShouldSetResponder()).toBe(true);
    await act(() =>
      popover().props.onLayout({
        nativeEvent: { layout: { x: 10, y: 420, width: 340, height: 120 } },
      }),
    );
    // Below the card, the popover from its last week still counts as inside.
    expect(touchStart(40, 560)).toBe(false);
    // Anywhere else, the touch is taken and only closes it.
    expect(touchStart(40, 650)).toBe(true);
    await grant();
    expect(popovers()).toHaveLength(0);

    // A tap on the card away from its trained dates.
    await open();
    const frame = root.find((n) => n.type === View && n.props.onResponderRelease);
    expect(frame.props.onStartShouldSetResponder()).toBe(true);
    await act(() => frame.props.onResponderRelease());
    expect(popovers()).toHaveLength(0);
    expect(frame.props.onStartShouldSetResponder()).toBe(false);

    // Scrolling the page.
    await open();
    await act(() => listProps.current?.onScrollBeginDrag?.());
    expect(popovers()).toHaveLength(0);

    // Swiping to another month, or going there by button.
    await open();
    await act(() => pager().props.onScrollBeginDrag());
    expect(popovers()).toHaveLength(0);
    await open();
    await act(() => root.findByProps({ accessibilityLabel: "Show older month" }).props.onPress());
    expect(popovers()).toHaveLength(0);
    await act(() => root.findByProps({ accessibilityLabel: "Show newer month" }).props.onPress());

    // Opening one of its workouts, or leaving History for another tab.
    await open();
    await act(() => popover().findByType(Link).props.onPress());
    expect(popovers()).toHaveLength(0);
    await open();
    await act(() => {
      for (const { type, listener } of [...screenEvents]) if (type === "blur") listener({});
    });
    expect(popovers()).toHaveLength(0);

    // The week bar's search, which scrolls back up to the field.
    await open();
    await act(() =>
      root
        .findByType("BarAction" as never)
        .findByType("BarButton" as never)
        .props.onPress(),
    );
    expect(popovers()).toHaveLength(0);

    // A screen reader's Escape, or its Close action.
    await open();
    await act(() => popover().props.onAccessibilityEscape());
    expect(popovers()).toHaveLength(0);
    await open();
    expect(popover().props.accessibilityActions).toEqual([{ name: "escape", label: "Close" }]);
    await act(() =>
      popover().props.onAccessibilityAction({ nativeEvent: { actionName: "escape" } }),
    );
    expect(popovers()).toHaveLength(0);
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
    expect(list.props.onScroll).toBe(foldScroll);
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
    expect(focus).toHaveBeenCalledOnce();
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
    expect(days.findByProps({ accessibilityLabel: "2 sessions on 1 training day" })).toBeDefined();
    const weekdays = days.findAll((n) => n.type === Text && n.props["aria-hidden"]);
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
