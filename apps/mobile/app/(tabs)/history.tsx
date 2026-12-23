import type { WeightUnit } from "@leve/core";
import { Link, useLocalSearchParams, useNavigation } from "expo-router";
import {
  type ComponentRef,
  memo,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type HostInstance,
  Keyboard,
  type LayoutRectangle,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  ScrollView,
  SectionList,
  StyleSheet,
  Text,
  type TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { useHistory, useProgress } from "../../src/data/queries.ts";
import {
  displayedWorkoutTitle,
  filterHistoryMonths,
  type HistorySearchWorkout,
  type MonthOdometer,
  monthOdometer,
  monthPages,
  type WorkoutSummary,
  yearOdometers,
} from "../../src/model/past-workouts.ts";
import { recordsByWorkout, type WorkoutRecord } from "../../src/model/progress.ts";
import { numeral, radius, space, touch, type } from "../../src/theme.ts";
import { SetBarcode } from "../../src/ui/barcode.tsx";
import { ChartTabs } from "../../src/ui/chart-controls.tsx";
import { CrossFade } from "../../src/ui/cross-fade.tsx";
import { EasedHeight } from "../../src/ui/eased-height.tsx";
import { Enter } from "../../src/ui/enter.tsx";
import { Flash, flashDuration } from "../../src/ui/flash.tsx";
import { moveFocus, outOfReach } from "../../src/ui/focus.ts";
import {
  dayLabel,
  durationLabel,
  historySetLabel,
  monthLabel,
  readoutWeight,
  timeLabel,
  workoutMinutesLabel,
} from "../../src/ui/format.ts";
import { ChevronIcon, CloseIcon, SearchIcon } from "../../src/ui/icons.tsx";
import { BarAction } from "../../src/ui/main-action.tsx";
import {
  CalendarFigures,
  MonthDates,
  monthDatesHeight,
  WeekdayLetters,
} from "../../src/ui/month-odometer.tsx";
import { Pages, type PagesHandle } from "../../src/ui/pages.tsx";
import { dayPopoverPlacement } from "../../src/ui/popover-placement.ts";
import { popupCard } from "../../src/ui/popup.tsx";
import { RecordMark } from "../../src/ui/record-mark.tsx";
import {
  BarButton,
  MainActionHeight,
  tabContentStyle,
  useTabBottomPadding,
  useTabScroll,
} from "../../src/ui/screen.tsx";
import { SearchField } from "../../src/ui/search-field.tsx";
import { Tap } from "../../src/ui/tap.tsx";
import { noCapture } from "../../src/ui/text-input.tsx";
import { themedStyles, useColors, useStyles } from "../../src/ui/themed.ts";
import { useToday } from "../../src/ui/use-now.ts";
import { WorkoutSyncReview } from "../../src/ui/workout-sync-review.tsx";
import { YearHeatmap, YearLegend, yearHeight } from "../../src/ui/year-heatmap.tsx";

type Month = ReturnType<typeof useHistory>["months"][number];
type Records = ReadonlyMap<string, WorkoutRecord[]>;
type Section = { month: Month; key: string; data: HistorySearchWorkout[] };
type Day = NonNullable<MonthOdometer["cells"][number]>;
/** A place on the screen, in window coordinates. */
type Box = Pick<LayoutRectangle, "x" | "y" | "width" | "height">;
/** What the month card's popover needs of the list: where it can show, and room to scroll into. */
interface Scroller {
  /** The part of the screen the bars leave uncovered, in window points. */
  visible: () => { top: number; bottom: number };
  /** How much further the list can scroll down. */
  room: () => number;
  /** Scrolls the list up by `dy` without closing the popover. */
  by: (dy: number) => void;
}
const NO_RECORDS: WorkoutRecord[] = [];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/**
 * How long the workout just saved waits to be picked out when the finish sheet's closing doesn't
 * say it has finished: long enough for the sheet to be gone (280 ms in browsers, about 500 ms on
 * phones, where the tabs under a running workout aren't told when it closes).
 */
export const savedSettleMs = Platform.OS === "web" ? 450 : 750;

export default function HistoryScreen() {
  const [query, setQuery] = useState("");
  const { saved } = useLocalSearchParams<{ saved?: string }>();
  const today = useToday();
  const { months, settings, rejectedDeletions } = useHistory();
  const list = useRef<SectionList<HistorySearchWorkout, Section>>(null);
  const reduced = useReducedMotion();
  const lit = useJustSaved(saved, months, setQuery);
  const { index } = useProgress();
  const styles = useStyles(sheet);
  const c = useColors();
  const search = useRef<ComponentRef<typeof TextInput>>(null);
  // The calendar date whose workouts show in a popover under it, by the time it starts.
  const [day, setDay] = useState<number | null>(null);
  // Where the month card and the popover are while it is open: a touch anywhere else closes it.
  const keep = useRef<Box[]>([]);
  // The list's offset, size and content height; `anchor` is the offset `keep` was measured at,
  // and `to` where the list is scrolling to make room for the popover.
  const scroll = useRef({ y: 0, anchor: 0, to: null as number | null, viewport: 0, content: 0 });
  const closeDay = useCallback(() => {
    keep.current = [];
    setDay(null);
  }, []);
  const onDay = useCallback(
    (next: number | null) => {
      if (next === null) return closeDay();
      const at = scroll.current;
      // Still scrolling to make room for the last date's popover: stop where the list is, so the
      // new date is measured where it stays.
      if (at.to !== null)
        list.current?.getScrollResponder()?.scrollTo({ y: at.y, animated: false });
      at.anchor = at.y;
      at.to = null;
      // The keyboard would cover the popover, and typing would change the list under it.
      Keyboard.dismiss();
      setDay(next);
    },
    [closeDay],
  );
  // Leaving History, for another tab or a workout, closes it too.
  const navigation = useNavigation();
  useEffect(() => navigation.addListener("blur", closeDay), [navigation, closeDay]);
  // The field heads the list: scroll back to it, then open it for typing.
  const openSearch = useCallback(() => {
    closeDay();
    list.current?.getScrollResponder()?.scrollTo({ y: 0, animated: !reduced });
    // A browser would also scroll every page around the app to the field, such as the landing
    // page around the web demo. The list's own scroll brings it into view.
    if (Platform.OS === "web") {
      (search.current as unknown as HTMLElement | null)?.focus({ preventScroll: true });
    } else search.current?.focus();
  }, [reduced, closeDay]);
  const paddingBottom = useTabBottomPadding();
  const { paddingTop, scrollProps } = useTabScroll();
  const { height: screenHeight } = useWindowDimensions();
  const bars = useContext(MainActionHeight);
  // Under the week bar (taken at its tallest) and over the tabs and main action. Read when a popover
  // is placed, so the main action coming and going with the tabs doesn't draw the calendar again.
  const visible = useRef({ top: 0, bottom: 0 });
  visible.current = { top: paddingTop, bottom: screenHeight - bars };
  const scroller = useMemo(
    (): Scroller => ({
      visible: () => visible.current,
      room: () => {
        const at = scroll.current;
        return Math.max(0, at.content - at.viewport - at.y);
      },
      by: (dy) => {
        const at = scroll.current;
        at.to = at.y + dy;
        list.current?.getScrollResponder()?.scrollTo({ y: at.to, animated: !reduced });
      },
    }),
    [reduced],
  );
  // The popover's hit boxes are where it was when it opened: the list moving any other way than
  // to make room for it (a tap on the status bar, a card arriving above) closes it.
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollProps.onScroll(event);
    const at = scroll.current;
    const y = event.nativeEvent.contentOffset.y;
    at.y = y;
    if (day === null) return;
    if (at.to !== null) {
      if (Math.abs(y - at.to) <= 1) {
        at.anchor = at.to;
        at.to = null;
        return;
      }
      if (y >= Math.min(at.anchor, at.to) - 1 && y <= Math.max(at.anchor, at.to) + 1) return;
    } else if (Math.abs(y - at.anchor) <= 1) return;
    at.to = null;
    closeDay();
  };
  // What the popover covers is out of a screen reader's reach while it is open.
  const hidden = day !== null;
  const records = useMemo(() => recordsByWorkout(index), [index]);
  // A virtualised list: only the rows near the screen are rendered, so years of workouts open as
  // quickly as a few weeks.
  const sections = useMemo(
    (): Section[] =>
      filterHistoryMonths(months, query).map((month) => ({
        month,
        key: month.key,
        data: month.workouts,
      })),
    [months, query],
  );
  const unit = settings.weightUnit;
  const renderItem = useCallback(
    ({
      item,
      index: at,
      section,
    }: {
      item: HistorySearchWorkout;
      index?: number;
      section?: { month: Month };
    }) => (
      <SessionRow
        workout={item}
        unit={unit}
        records={records.get(item.id) ?? NO_RECORDS}
        flash={item.id === lit}
        first={(at ?? 0) === 0}
        // A section's month holds just the workouts it lists (see filterHistoryMonths).
        last={!section || (at ?? 0) === section.month.workouts.length - 1}
        hidden={hidden}
      />
    ),
    [unit, records, lit, hidden],
  );
  // The row just lit is brought to the middle of the screen, once: on a phone it usually sits
  // below the month card, out of sight. (A section's items count from 1: its header is 0.)
  const scrolledTo = useRef<string | null>(null);
  // Kept until the scroll has been retried, for a row that hadn't been drawn yet.
  const retry = useRef<Parameters<SectionList["scrollToLocation"]>[0] | null>(null);
  useEffect(() => {
    if (!lit || scrolledTo.current === lit) return;
    const sectionIndex = sections.findIndex((s) => s.data.some((w) => w.id === lit));
    const section = sections[sectionIndex];
    if (!section) return;
    scrolledTo.current = lit;
    const location = {
      sectionIndex,
      itemIndex: section.data.findIndex((w) => w.id === lit) + 1,
      viewPosition: 0.5,
      animated: !reduced,
    };
    retry.current = location;
    list.current?.scrollToLocation(location);
  }, [lit, sections, reduced]);
  const renderSectionHeader = useCallback(
    ({ section }: { section: { month: Month } }) => (
      <MonthHeader month={section.month} unit={unit} hidden={hidden} />
    ),
    [unit, hidden],
  );
  return (
    <View
      style={styles.scroll}
      // A touch away from the card and its popover only closes the popover (taps on the card's
      // other dates move it or close it there). Scrolling closes it too.
      onStartShouldSetResponderCapture={({ nativeEvent: { pageX, pageY } }) =>
        day !== null &&
        keep.current.length > 0 &&
        !keep.current.some((box) => contains(box, pageX, pageY))
      }
      onResponderGrant={closeDay}
    >
      <SectionList
        ref={list}
        style={styles.scroll}
        {...scrollProps}
        onScroll={onScroll}
        onLayout={({ nativeEvent }) => {
          scroll.current.viewport = nativeEvent.layout.height;
        }}
        onContentSizeChange={(_, height) => {
          scroll.current.content = height;
        }}
        // Where a scroll to make room ended, should its last onScroll not arrive.
        onMomentumScrollEnd={({ nativeEvent }) => {
          const at = scroll.current;
          at.y = nativeEvent.contentOffset.y;
          if (at.to === null) return;
          at.anchor = at.y;
          at.to = null;
        }}
        onScrollBeginDrag={closeDay}
        extraData={hidden}
        contentContainerStyle={[tabContentStyle, { paddingTop, paddingBottom }]}
        // Over the rows below, so a popover from the card's last week can reach over them.
        ListHeaderComponentStyle={styles.over}
        sections={sections}
        keyboardShouldPersistTaps="handled"
        keyExtractor={(workout) => workout.id}
        stickySectionHeadersEnabled={false}
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={7}
        // A row not drawn yet can't be scrolled to exactly: head for about where it is, so it gets
        // drawn, and try once more.
        onScrollToIndexFailed={({ averageItemLength, index: at }) => {
          list.current
            ?.getScrollResponder()
            ?.scrollTo({ y: averageItemLength * at, animated: false });
          const location = retry.current;
          retry.current = null;
          if (location) setTimeout(() => list.current?.scrollToLocation(location), 100);
        }}
        ListHeaderComponent={
          <View style={styles.head}>
            {/* Search sits beside the week over the tabs: it brings the field into view and opens it. */}
            <BarAction>
              <BarButton label="Search workouts or exercises" onPress={openSearch}>
                <SearchIcon color={c.fg2} size={18} />
              </BarButton>
            </BarAction>
            {rejectedDeletions.map((record) => (
              <WorkoutSyncReview
                key={record.id}
                workoutId={record.id}
                record={record}
                readOnlyReason={null}
              />
            ))}
            <CalendarCard
              months={months}
              today={today}
              unit={unit}
              firstWeekday={settings.firstWeekday}
              records={records}
              day={day}
              onDay={onDay}
              keep={keep}
              scroller={scroller}
            />
            {/* Under an open popover the field takes no touches (the first one only closes it)
                and isn't read out. */}
            <View pointerEvents={hidden ? "none" : "auto"} {...outOfReach(hidden)}>
              <SearchField
                ref={search}
                label="Search workouts or exercises"
                placeholder="Search workouts or exercises"
                value={query}
                onChangeText={setQuery}
              />
            </View>
          </View>
        }
        ListEmptyComponent={
          query.trim() ? (
            <NoResults query={query.trim()} onClear={() => setQuery("")} hidden={hidden} />
          ) : (
            <Text accessibilityLiveRegion="polite" style={styles.empty}>
              No workouts yet.
            </Text>
          )
        }
        renderSectionHeader={renderSectionHeader}
        renderItem={renderItem}
      />
    </View>
  );
}

const contains = (box: Box, x: number, y: number) =>
  x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;

/** Where a view is on the screen, or nowhere in particular when that can't be told. */
function measure(node: HostInstance | null, then: (box: Box) => void) {
  const view = node as (HostInstance & { measureInWindow?: unknown }) | null;
  if (!view || typeof view.measureInWindow !== "function") {
    then({ x: 0, y: 0, width: 0, height: 0 });
    return;
  }
  view.measureInWindow((x, y, width, height) => then({ x, y, width, height }));
}

/**
 * The workout just saved (passed in as `saved` on the way to History), picked out once: a search
 * that would hide it is cleared, and when the finish sheet has gone its id is returned for as long
 * as its row stays lit. It is then taken off the route, so coming back to History or reloading
 * doesn't light it again.
 */
function useJustSaved(
  saved: string | undefined,
  months: Month[],
  setQuery: (update: (query: string) => string) => void,
): string | null {
  const navigation = useNavigation();
  const [arriving, setArriving] = useState<string | null>(null);
  const [lit, setLit] = useState<string | null>(null);
  useEffect(() => {
    if (!saved) return;
    setArriving(saved);
    setQuery((query) =>
      filterHistoryMonths(months, query).some((month) => month.workouts.some((w) => w.id === saved))
        ? query
        : "",
    );
    navigation.setParams({ saved: undefined } as never);
  }, [saved, months, setQuery, navigation]);
  // Lit once the finish sheet over History has closed, or after a moment when its closing isn't
  // reported (browsers report only the closing screen's own transition).
  useEffect(() => {
    if (!arriving) return;
    let off: ReturnType<typeof setTimeout> | undefined;
    const light = () => {
      if (off) return;
      setLit(arriving);
      off = setTimeout(() => {
        setLit(null);
        setArriving(null);
      }, flashDuration);
    };
    const settle = setTimeout(light, savedSettleMs);
    const stop = navigation.getParent()?.addListener("transitionEnd" as never, (event: never) => {
      if (!(event as { data?: { closing?: boolean } }).data?.closing) light();
    });
    return () => {
      clearTimeout(settle);
      clearTimeout(off);
      stop?.();
    };
  }, [arriving, navigation]);
  return lit;
}

/**
 * A search that found nothing: what search looks at, and a row at the card's foot that clears it
 * (as the ✕ in the field does).
 */
function NoResults({
  query,
  onClear,
  hidden = false,
}: {
  query: string;
  onClear: () => void;
  /** Covered by the month card's popover. */
  hidden?: boolean;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  return (
    <View {...outOfReach(hidden)}>
      <View style={styles.results}>
        <Text style={styles.label}>0 results</Text>
        <Text style={styles.label}>Names and exercises</Text>
      </View>
      <View style={styles.noResults}>
        <View accessibilityLiveRegion="polite" style={styles.noResultsBody}>
          <View style={styles.noResultsIcon}>
            <SearchIcon color={c.fg3} size={21} />
          </View>
          {/* The search as typed, which session replays hide like the field itself. */}
          <Text accessibilityRole="header" testID={noCapture()} style={styles.noResultsTitle}>
            {`Nothing matches “${query}”`}
          </Text>
          <Text style={styles.noResultsText}>
            Search looks at workout names and the exercises in them.
          </Text>
        </View>
        <Tap
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          onPress={onClear}
          scaleTo={0.98}
          style={styles.clear}
        >
          <CloseIcon color={c.fg2} size={14} />
          <Text style={styles.clearText}>Clear search</Text>
        </Tap>
      </View>
    </View>
  );
}

/** Room above and below the calendar's dates for a browser's focus ring, which the pages cut off. */
const FOCUS_RING = 3;
/** Whether the longest month's name fits beside Month and Year and the buttons, by the text size. */
const headingFits = (width: number, fontScale: number) => width >= 138 + 184 * fontScale;

type CalendarView = "month" | "year";
const VIEWS = [
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
] as const satisfies readonly { value: CalendarView; label: string }[];

/**
 * A month or a year at a glance. The card stays where it is, and only its dates page, oldest to
 * newest like a calendar, opening on the current month at the right-hand end: its name and figures
 * follow. Browsed by swiping (right goes back in time) or with the buttons beside its name
 * (disabled at either end, so both while there is one page). In a month, a trained date opens its
 * sessions in a popover under it, which paging closes. In a year, a month opens that month.
 *
 * It holds hundreds of dates, so it is drawn again only when something it shows changes: History
 * itself is also drawn again as the tabs switch, even while it is out of sight.
 */
const CalendarCard = memo(function CalendarCard({
  months,
  today,
  unit,
  firstWeekday,
  records,
  day,
  onDay,
  keep,
  scroller,
}: {
  months: Month[];
  today: number;
  unit: WeightUnit;
  firstWeekday: number;
  records: Records;
  /** The date whose popover is open, by the time it starts. */
  day: number | null;
  onDay: (day: number | null) => void;
  /** Set to where the card and its popover are on the screen while it is open. */
  keep: RefObject<Box[]>;
  scroller: Scroller;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const reduced = useReducedMotion();
  const { fontScale = 1 } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const [view, setView] = useState<CalendarView>("month");
  // Whether Month and Year have been switched, so the first one shown is simply there.
  const [switched, setSwitched] = useState(false);
  // The month on screen by its key, or null for the newest, so it stays put as months come and go.
  const [shown, setShown] = useState<string | null>(null);
  // The year on screen, while a year is. The newest takes its place once it has gone.
  const [shownYear, setShownYear] = useState<string | null>(null);
  const list = useRef<PagesHandle>(null);
  const frame = useRef<HostInstance>(null);
  const frameY = useRef<number | undefined>(undefined);
  const titleNode = useRef<HostInstance>(null);
  // The picked date's cell, for a screen reader to go back to when the popover closes.
  const cellNode = useRef<HostInstance | null>(null);
  // Where the picked date's cell is in the card once measured, and the popover's place once it
  // has been measured too.
  const [spot, setSpot] = useState<Spot | null>(null);
  // Closed, nothing measured is kept for the next date.
  if (day === null && spot !== null) setSpot(null);
  const pages = useMemo(() => monthPages(months, today), [months, today]);
  const recordsIn = useCallback((id: string) => records.get(id)?.length ?? 0, [records]);
  const odometers = useMemo(
    () => pages.map((month) => monthOdometer(month, today, firstWeekday, recordsIn)),
    [pages, today, firstWeekday, recordsIn],
  );
  const years = useMemo(
    () => (view === "year" ? yearOdometers(pages, today, firstWeekday, recordsIn) : []),
    [view, pages, today, firstWeekday, recordsIn],
  );
  // A page that has gone, its last workout deleted, gives way to the newest.
  const pageOf = (all: { key: string }[], key: string | null) => {
    const at = key === null ? -1 : all.findIndex((page) => page.key === key);
    return at < 0 ? Math.max(0, all.length - 1) : at;
  };
  const month = pageOf(pages, shown);
  const inYear = view === "year";
  const current = inYear ? pageOf(years, shownYear) : month;
  const last = Math.max(0, (inYear ? years : pages).length - 1);
  const showMonth = (to: number) => {
    if (to !== month) onDay(null);
    setShown(to >= pages.length - 1 ? null : (pages[to]?.key ?? null));
  };
  const showYear = (to: number) => setShownYear(years[to]?.key ?? null);
  const switchTo = (next: CalendarView) => {
    onDay(null);
    setSwitched(true);
    setView(next);
  };
  const changeView = (next: CalendarView) => {
    const year = years[current]?.year;
    if (next === "year") setShownYear(String(pages[month]?.year));
    // Back from another year than the month left behind, its latest month shows.
    else if (year !== undefined && pages[month]?.year !== year)
      showMonth(pages.findLastIndex((page) => page.year === year));
    switchTo(next);
  };
  // The month tapped is gone with its year: a screen reader goes on from the new one's name, once
  // that is what the card says.
  const opening = useRef(false);
  useEffect(() => {
    if (view !== "month" || !opening.current) return;
    opening.current = false;
    return moveFocus(titleNode.current);
  }, [view]);
  const openMonth = useCallback(
    (key: string) => {
      setShown(pages.at(-1)?.key === key ? null : key);
      setView("month");
      opening.current = true;
    },
    [pages],
  );
  const selectedDay = inYear
    ? undefined
    : odometers[month]?.cells.find((cell) => cell?.start === day && cell.sessions.length > 0);
  // The picked date closes once it isn't on the month shown with sessions to list: its last
  // session gone (so one added later doesn't open it), or a newer month arriving in front of it.
  const lost = day !== null && !selectedDay;
  useEffect(() => {
    if (lost) onDay(null);
  }, [lost, onDay]);
  const open = selectedDay && spot?.start === selectedDay.start ? spot : null;
  const pick = (start: number, cell: HostInstance | null) => {
    setSpot(null);
    if (day === start) return onDay(null);
    cellNode.current = cell;
    onDay(start);
    measure(cell, (at) =>
      measure(frame.current, (box) => {
        keep.current = [box];
        setSpot({
          start,
          x: at.x - box.x + at.width / 2,
          top: at.y - box.y,
          bottom: at.y - box.y + at.height,
          frame: box,
          place: null,
        });
      }),
    );
  };
  // Measured, the popover goes where its rows stay clear of the bars, scrolling the list up first
  // when that makes room. Placed again when its height changes, say a synced workout adding a row
  // (unless its rows already scroll inside it).
  const place = (height: number) => {
    if (!open) return;
    if (open.place && (open.place.maxHeight !== null || Math.abs(open.place.height - height) < 1))
      return;
    const placement = dayPopoverPlacement({
      anchor: { top: open.frame.y + open.top, bottom: open.frame.y + open.bottom },
      height,
      gap: POPOVER_GAP,
      visible: scroller.visible(),
      scrollRoom: scroller.room(),
      minHeight: POPOVER_MIN,
    });
    if (placement.scrollBy > 0) scroller.by(placement.scrollBy);
    const moved = { ...open.frame, y: open.frame.y - placement.scrollBy };
    const tall = Math.min(height, placement.maxHeight ?? height);
    const top = placement.up ? open.top - POPOVER_GAP - tall : open.bottom + POPOVER_GAP;
    keep.current = [
      moved,
      {
        x: moved.x + POPOVER_INSET,
        y: moved.y + top,
        width: width - POPOVER_INSET * 2,
        height: tall,
      },
    ];
    setSpot({
      ...open,
      frame: moved,
      place: { top, up: placement.up, maxHeight: placement.maxHeight, height: tall },
    });
  };
  const goTo = (to: number) => {
    onDay(null);
    list.current?.goTo(to, !reduced);
  };
  const stacked = !headingFits(width, fontScale);
  const tabs = <ChartTabs quiet options={VIEWS} value={view} onChange={changeView} />;
  const unitName = inYear ? "year" : "month";
  const shownYearPage = years[current];
  const figures = inYear ? shownYearPage : odometers[month];
  const title = inYear
    ? (shownYearPage?.key ?? "")
    : monthLabel(pages[month]?.year ?? 0, pages[month]?.month ?? 0);
  // The pages reach the card's edges, inside its border.
  const pageWidth = width - 2;
  const inner = pageWidth - space.lg * 2;
  const shownMonth = odometers[month];
  const height = inYear
    ? yearHeight(inner, fontScale)
    : shownMonth
      ? monthDatesHeight(shownMonth)
      : 0;
  return (
    <View
      ref={frame}
      style={styles.over}
      onLayout={({ nativeEvent }) => {
        setWidth(nativeEvent.layout.width);
        // Moved down or up the list, say by a card arriving above it, its popover's place is stale.
        if (day !== null && frameY.current !== nativeEvent.layout.y) onDay(null);
        frameY.current = nativeEvent.layout.y;
      }}
      // A tap on the card away from its trained dates closes the popover.
      onStartShouldSetResponder={() => day !== null}
      onResponderRelease={() => onDay(null)}
    >
      {width > 0 && (
        <View style={styles.calendar}>
          <View style={styles.calendarHead}>
            <View
              ref={titleNode}
              accessible
              accessibilityRole="header"
              accessibilityLabel={title}
              // Browsers can only focus what says it takes focus; this keeps it out of Tab order.
              {...(Platform.OS === "web" ? { tabIndex: -1 as const } : {})}
              style={styles.calendarTitle}
            >
              <CrossFade id={title}>
                <Text numberOfLines={stacked ? 2 : 1} style={styles.calendarName}>
                  {title}
                </Text>
              </CrossFade>
            </View>
            {!stacked && tabs}
            <View style={styles.pagerControls}>
              <Tap
                accessibilityRole="button"
                accessibilityLabel={`Show older ${unitName}`}
                accessibilityState={{ disabled: current === 0 }}
                disabled={current === 0}
                style={[styles.pagerButton, current === 0 && styles.disabled]}
                onPress={() => goTo(current - 1)}
              >
                <ChevronIcon direction="left" color={c.fg2} size={16} strokeWidth={2} />
              </Tap>
              <Tap
                accessibilityRole="button"
                accessibilityLabel={`Show newer ${unitName}`}
                accessibilityState={{ disabled: current === last }}
                disabled={current === last}
                style={[styles.pagerButton, current === last && styles.disabled]}
                onPress={() => goTo(current + 1)}
              >
                <ChevronIcon color={c.fg2} size={16} strokeWidth={2} />
              </Tap>
            </View>
          </View>
          {stacked && <View style={styles.calendarInset}>{tabs}</View>}
          {figures && (
            <CrossFade id={title} style={styles.calendarFigures}>
              <CalendarFigures figures={figures} unit={unit} />
            </CrossFade>
          )}
          <View style={styles.calendarDates}>
            <View style={styles.calendarLine} />
            {!inYear && (
              <View style={styles.calendarInset}>
                <WeekdayLetters firstWeekday={firstWeekday} />
              </View>
            )}
            <View style={styles.calendarWindow}>
              <EasedHeight height={height + FOCUS_RING * 2}>
                <Enter key={view} distance={0} duration={switched ? undefined : 0}>
                  {inYear ? (
                    <Pages
                      ref={list}
                      pages={years}
                      width={pageWidth}
                      current={current}
                      onShow={showYear}
                      // A year is hundreds of squares: only the years beside this one are drawn.
                      windowSize={3}
                      extraData={[current, years]}
                      renderPage={(at) => {
                        const year = years[at];
                        return (
                          year && (
                            <View style={styles.calendarPage}>
                              <YearHeatmap
                                year={year}
                                width={inner}
                                fontScale={fontScale}
                                onOpen={openMonth}
                              />
                            </View>
                          )
                        );
                      }}
                    />
                  ) : (
                    <Pages
                      ref={list}
                      pages={pages}
                      width={pageWidth}
                      current={current}
                      onShow={showMonth}
                      onMove={() => onDay(null)}
                      // A few months either side for quick swipes, not the ten drawn by default.
                      windowSize={5}
                      extraData={[current, day, odometers]}
                      renderPage={(at) => {
                        const odometer = odometers[at];
                        if (!odometer) return null;
                        const picked = odometer.cells.find((cell) => cell?.start === day);
                        return (
                          <View style={styles.calendarPage}>
                            <MonthDates
                              odometer={odometer}
                              selected={picked?.date ?? null}
                              onSelect={(date, cell) =>
                                pick(new Date(odometer.year, odometer.month, date).getTime(), cell)
                              }
                            />
                          </View>
                        );
                      }}
                    />
                  )}
                </Enter>
              </EasedHeight>
            </View>
            {inYear && (
              <View style={styles.calendarInset}>
                <YearLegend />
              </View>
            )}
          </View>
        </View>
      )}
      {open && selectedDay && (
        <DayPopover
          key={selectedDay.start}
          day={selectedDay}
          today={today}
          unit={unit}
          records={records}
          place={open.place}
          below={open.bottom + POPOVER_GAP}
          arrow={open.x}
          width={width}
          onMeasure={place}
          onClose={() => onDay(null)}
          onEscape={() => {
            onDay(null);
            moveFocus(cellNode.current);
          }}
        />
      )}
    </View>
  );
});

/** Where the picked date's cell is in the card, and where its popover went. */
interface Spot {
  start: number;
  /** The middle of the cell, from the card's left edge. */
  x: number;
  /** The cell's top and bottom, from the top of the card. */
  top: number;
  bottom: number;
  /** The card on the screen. */
  frame: Box;
  /** The popover's top in the card, once it has been measured and placed. */
  place: { top: number; up: boolean; maxHeight: number | null; height: number } | null;
}

/** How far the popover keeps from the card's sides and from its date, and its arrow's size. */
const POPOVER_INSET = 10;
const ARROW = 12;
const POPOVER_GAP = ARROW / 2 + 3;
const POPOVER_RADIUS = radius.popup;
/** The least a popover shows, its heading and a row, however little room there is. */
const POPOVER_MIN = 100;

/**
 * A date's sessions in a popover by its cell, its arrow pointing at the date: the date and how many
 * workouts, then a row per workout that opens it. Kept within the card's width; under the last
 * weeks it reaches over what follows the card. It is measured hidden first, then placed (see
 * dayPopoverPlacement) and shown. Escape closes it for a screen reader.
 */
function DayPopover({
  day,
  today,
  unit,
  records,
  place,
  below,
  arrow,
  width,
  onMeasure,
  onClose,
  onEscape,
}: {
  day: Day;
  today: number;
  unit: WeightUnit;
  records: Records;
  /** Where it goes in the card, once measured. */
  place: Spot["place"];
  /** Its top under the date, where it is measured. */
  below: number;
  /** The middle of the date's cell, from the card's left edge. */
  arrow: number;
  width: number;
  /** Its full height, measured before it is placed. */
  onMeasure: (height: number) => void;
  onClose: () => void;
  onEscape: () => void;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const heading = useRef<HostInstance>(null);
  const count = day.sessions.length;
  const date = dayLabel(new Date(day.start).toISOString(), undefined, today);
  const counted = `${count} ${count === 1 ? "workout" : "workouts"}`;
  const placed = place !== null;
  // A screen reader moves into the popover as it shows, starting with what it lists.
  useEffect(() => {
    if (placed) return moveFocus(heading.current);
  }, [placed]);
  const inner = width - POPOVER_INSET * 2;
  const point = Math.min(
    Math.max(arrow - POPOVER_INSET - ARROW / 2, POPOVER_RADIUS),
    inner - POPOVER_RADIUS - ARROW,
  );
  const rows = day.sessions.map((workout, i) => {
    const held = records.get(workout.id)?.length ?? 0;
    const figures = [
      timeLabel(workout.startedAt),
      workoutMinutesLabel(workout.durationMinutes),
      effortText(workout, unit),
    ].filter(Boolean);
    return (
      <Link
        key={workout.id}
        href={{ pathname: "/workout/[id]", params: { id: workout.id } }}
        onPress={onClose}
        asChild
      >
        <Tap
          accessibilityRole="menuitem"
          accessibilityLabel={[
            displayedWorkoutTitle(workout),
            held ? `${held} ${held === 1 ? "record" : "records"}` : null,
            ...figures,
          ]
            .filter(Boolean)
            .join(", ")}
          scaleTo={0.98}
          style={StyleSheet.flatten([styles.daySession, i > 0 && styles.divider])}
        >
          <View style={styles.rowMain}>
            <View style={styles.titleLine}>
              <Text style={[styles.rowTitle, styles.shrink]} numberOfLines={1}>
                {displayedWorkoutTitle(workout)}
              </Text>
              {held > 0 && <RecordMark small />}
            </View>
            <Text style={styles.rowDetail} numberOfLines={1}>
              {figures.join(" · ")}
            </Text>
          </View>
          <ChevronIcon color={c.fg3} size={16} strokeWidth={2} />
        </Tap>
      </Link>
    );
  });
  const content = (
    <>
      <View aria-hidden style={[styles.arrow, place?.up && styles.arrowDown, { left: point }]} />
      <View
        ref={heading}
        accessible
        accessibilityLabel={`${date}, ${counted}`}
        style={styles.popoverHead}
      >
        <Text style={styles.label}>{date}</Text>
        <Text style={styles.label}>{counted}</Text>
      </View>
      {place?.maxHeight != null ? (
        // Too tall for the screen either side of its date: its rows scroll inside it.
        <ScrollView style={styles.popoverRows} bounces={false}>
          {rows}
        </ScrollView>
      ) : (
        rows
      )}
    </>
  );
  const box = [styles.popover, place?.maxHeight != null && { maxHeight: place.maxHeight }];
  return (
    <View
      role="menu"
      aria-label={`${date}, ${counted}`}
      onAccessibilityEscape={onEscape}
      accessibilityActions={[{ name: "escape", label: "Close" }]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === "escape") onEscape();
      }}
      // Touches on it stay in it, rather than closing it from the card below.
      onStartShouldSetResponder={() => true}
      onLayout={({ nativeEvent }) => onMeasure(nativeEvent.layout.height)}
      // Measured out of sight, it takes no touches until it is shown.
      pointerEvents={placed ? "auto" : "none"}
      {...outOfReach(!placed)}
      style={[styles.popoverFrame, { top: place?.top ?? below }, !placed && styles.unplaced]}
    >
      {placed ? (
        // Drops into place from its date, or rises to it when it opens above.
        <Enter distance={place.up ? 6 : -6} style={box}>
          {content}
        </Enter>
      ) : (
        <View style={box}>{content}</View>
      )}
    </View>
  );
}

const MonthHeader = memo(function MonthHeader({
  month,
  unit,
  hidden = false,
}: {
  month: Month;
  unit: WeightUnit;
  /** Covered by the month card's popover. */
  hidden?: boolean;
}) {
  const styles = useStyles(sheet);
  const volume = month.workouts.reduce((sum, w) => sum + w.volumeKg, 0);
  const count = month.workouts.length;
  return (
    <View style={styles.month} {...outOfReach(hidden)}>
      <Text accessibilityRole="header" style={styles.label}>
        {monthLabel(month.year, month.month)}
      </Text>
      <Text style={styles.label}>
        {count} {count === 1 ? "workout" : "workouts"}
        {volume > 0 ? ` · ${readoutWeight(volume, unit)} ${unit}` : ""}
      </Text>
    </View>
  );
});

/**
 * One session: its date, title and records, its time, sets and volume, the exercises it did,
 * and a barcode of its sets. Memoised: a row re-renders only when its workout changes.
 */
const SessionRow = memo(function SessionRow({
  workout,
  unit,
  records,
  flash = false,
  first,
  last,
  hidden = false,
}: {
  workout: HistorySearchWorkout;
  unit: WeightUnit;
  records: WorkoutRecord[];
  flash?: boolean;
  first: boolean;
  last: boolean;
  /** Covered by the month card's popover. */
  hidden?: boolean;
}) {
  const styles = useStyles(sheet);
  const names = workout.exercises.map((e) => e.name);
  const shown = (workout.matchingExerciseNames ?? names).slice(0, 3);
  const started = new Date(workout.startedAt);
  const recordSets = new Set(records.flatMap((record) => (record.setId ? [record.setId] : [])));
  const bars = workout.exercises
    .filter((exercise) => exercise.bars.length)
    .map((exercise) =>
      exercise.bars.map((bar) => ({
        magnitude: bar.magnitude,
        warmup: bar.warmup,
        record: recordSets.has(bar.setId),
      })),
    );
  // Volume before sets, so a narrow row cuts the set details rather than the volume.
  const figures = [
    workoutMinutesLabel(workout.durationMinutes),
    effortText(workout, unit),
    historySetLabel(workout),
  ].filter(Boolean);
  return (
    <Link href={`/workout/${workout.id}`} asChild>
      <Tap
        {...outOfReach(hidden)}
        accessibilityRole="link"
        accessibilityLabel={[
          displayedWorkoutTitle(workout),
          started.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }),
          records.length
            ? `${records.length} ${records.length === 1 ? "record" : "records"}`
            : null,
          ...figures,
          shown.join(", "),
        ]
          .filter(Boolean)
          .join(", ")}
        scaleTo={0.98}
        style={StyleSheet.flatten([
          styles.row,
          first && styles.rowFirst,
          last && styles.rowLast,
          !first && styles.divider,
        ])}
      >
        {flash && <Flash />}
        <View style={styles.date}>
          <Text style={styles.dateNumber}>{String(started.getDate()).padStart(2, "0")}</Text>
          <Text style={styles.label}>{WEEKDAYS[started.getDay()]}</Text>
        </View>
        <View style={styles.rowMain}>
          <View style={styles.titleLine}>
            <Text style={[styles.rowTitle, styles.shrink]} numberOfLines={1}>
              {displayedWorkoutTitle(workout)}
            </Text>
            {records.length > 0 && (
              <View style={styles.records}>
                <RecordMark />
                <Text style={styles.recordCount}>{records.length}</Text>
              </View>
            )}
          </View>
          <Text style={styles.figures} numberOfLines={1}>
            {figures.join(" · ")}
          </Text>
          <Text style={styles.exercises} numberOfLines={1}>
            {shown.join(" · ")}
            {names.length > shown.length ? ` +${names.length - shown.length}` : ""}
          </Text>
        </View>
        {bars.length > 0 && <SetBarcode exercises={bars} />}
      </Tap>
    </Link>
  );
});

/** The session's volume, or its logged time when it has no volume. */
function effortText(workout: WorkoutSummary, unit: WeightUnit) {
  if (workout.volumeKg > 0) return `${readoutWeight(workout.volumeKg, unit)} ${unit}`;
  if (workout.recordedSeconds !== null)
    return `${durationLabel(workout.recordedSeconds)} ${workout.missingTimedSets ? "partial time" : "timed"}`;
  return null;
}

const sheet = themedStyles((c) => ({
  shrink: { flexShrink: 1 },
  scroll: { flex: 1, backgroundColor: c.bg },
  head: { gap: space.xl, paddingBottom: space.sm },
  label: { ...type.label, color: c.fg3 },
  calendar: {
    backgroundColor: c.s1,
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: radius.card,
    overflow: "hidden",
    paddingTop: space.md,
    paddingBottom: 14,
  },
  calendarHead: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: touch,
    paddingLeft: space.lg,
    // The chevron, in the middle of its button, ends where the card's content does.
    paddingRight: 2,
  },
  calendarTitle: { flex: 1, minWidth: 0 },
  calendarName: { ...type.label, color: c.fg },
  calendarFigures: { paddingHorizontal: space.lg },
  calendarDates: { marginTop: 14 },
  calendarLine: {
    height: 1,
    marginHorizontal: space.lg,
    marginBottom: 14,
    backgroundColor: c.line,
  },
  calendarInset: { paddingHorizontal: space.lg },
  calendarWindow: { marginVertical: -FOCUS_RING },
  calendarPage: { paddingHorizontal: space.lg, paddingVertical: FOCUS_RING },
  pagerControls: { flexDirection: "row" },
  pagerButton: { width: touch, height: touch, alignItems: "center", justifyContent: "center" },
  disabled: { opacity: 0.3 },
  over: { zIndex: 1 },
  popover: popupCard(c),
  popoverFrame: { position: "absolute", left: POPOVER_INSET, right: POPOVER_INSET },
  arrow: {
    position: "absolute",
    top: -ARROW / 2 - 1,
    width: ARROW,
    height: ARROW,
    backgroundColor: c.s1,
    borderLeftWidth: 1,
    borderTopWidth: 1,
    borderColor: c.line2,
    borderTopLeftRadius: 2,
    transform: [{ rotate: "45deg" }],
  },
  // Under a popover that opens above its date, pointing down at it.
  arrowDown: {
    top: undefined,
    bottom: -ARROW / 2 - 1,
    borderLeftWidth: 0,
    borderTopWidth: 0,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderTopLeftRadius: 0,
    borderBottomRightRadius: 2,
  },
  popoverRows: { flexShrink: 1 },
  unplaced: { opacity: 0 },
  popoverHead: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 10,
    paddingTop: space.md,
    paddingHorizontal: space.lg,
  },
  daySession: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: 54,
    paddingHorizontal: space.lg,
    paddingVertical: 10,
  },
  empty: { ...type.body, color: c.fg2, marginTop: space.xl },
  results: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 10,
    paddingTop: 18,
    paddingHorizontal: 6,
    paddingBottom: 10,
  },
  noResults: {
    backgroundColor: c.s1,
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: radius.card,
    overflow: "hidden",
  },
  noResultsBody: {
    alignItems: "center",
    paddingTop: 28,
    paddingHorizontal: 22,
    paddingBottom: 24,
  },
  noResultsIcon: {
    width: 48,
    height: 48,
    borderRadius: 15,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: c.line2,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  noResultsTitle: {
    ...type.cardTitle,
    fontSize: 18,
    lineHeight: 23,
    color: c.fg,
    textAlign: "center",
  },
  noResultsText: {
    ...type.body,
    fontSize: 14,
    lineHeight: 21,
    color: c.fg2,
    textAlign: "center",
    marginTop: 6,
    maxWidth: 290,
  },
  clear: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    minHeight: 48,
    borderTopWidth: 1,
    borderTopColor: c.line,
  },
  clearText: { ...type.action, letterSpacing: 1.47, color: c.fg2 },
  month: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: 10,
    paddingTop: 22,
    paddingBottom: 9,
    paddingHorizontal: 6,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: 58,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
    backgroundColor: c.s1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: c.line,
    // Keeps a flash inside the card's rounded corners.
    overflow: "hidden",
  },
  rowFirst: {
    borderTopWidth: 1,
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
  },
  rowLast: {
    borderBottomWidth: 1,
    borderBottomLeftRadius: radius.card,
    borderBottomRightRadius: radius.card,
  },
  divider: { borderTopWidth: 1, borderTopColor: c.line },
  date: { width: 42, gap: 5 },
  dateNumber: { ...numeral(34), color: c.fg },
  rowMain: { flex: 1, minWidth: 0 },
  titleLine: { flexDirection: "row", alignItems: "center", gap: space.sm },
  rowTitle: { ...type.rowTitle, color: c.fg },
  rowDetail: { ...type.meta, color: c.fg3, marginTop: 4 },
  records: { flexDirection: "row", alignItems: "center", gap: 6 },
  recordCount: { ...type.meta, fontWeight: "600", color: c.record },
  figures: { ...type.meta, color: c.fg2, marginTop: 4 },
  exercises: { ...type.caption, color: c.fg3, marginTop: 3 },
}));
