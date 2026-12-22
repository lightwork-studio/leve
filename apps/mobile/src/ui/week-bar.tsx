import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  type AccessibilityActionEvent,
  FlatList,
  type HostInstance,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Text,
  View,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  PROGRESS_SPANS,
  type ProgressSpan,
  type ProgressSpanKey,
  spanPage,
} from "../model/progress-span.ts";
import {
  comparedLifts,
  dayLifts,
  dayMonograms,
  type LiftChange,
  liftsSplit,
  type SpanBar,
  type SpanColumn,
  spanColumnLabel,
  strengthLabel,
  tickedChanges,
  tickHeight,
  type WeekBar as Week,
  type WeekBarDay,
  type WeekBarMode,
  type WeekBarWeeks,
  weekBarDayLabel,
  weekBarTitle,
} from "../model/week-bar.ts";
import { font, space, type } from "../theme.ts";
import { ChartTabs } from "./chart-controls.tsx";
import { announce, moveFocus, outOfReach } from "./focus.ts";
import { shortDay, shortMonth, spanDates, weekLabel } from "./format.ts";
import { haptic } from "./haptics.ts";
import { ChevronIcon } from "./icons.tsx";
import { easeOut } from "./motion.ts";
import { type Anchor, PopoverMenu } from "./popover-menu.tsx";
import { RecordMark } from "./record-mark.tsx";
import { Tap } from "./tap.tsx";
import { themedStyles, useColors, useStyles } from "./themed.ts";

export type { WeekBarMode };

/** Whether a day has lifts for Progress to list: compared ones, or ones with nothing to compare. */
const hasLifts = (d: WeekBarDay) => d.strength !== null || d.uncompared.length > 0;

/** The height of the marks under the dates, the same on every tab so the bar never moves. */
const MARK_HEIGHT = 14;
const DAY_GAP = 6;
/** More columns than a week has days are set closer, in smaller type. */
const DENSE_GAP = 2;
/** A lift's tick at its widest, with the gap after it. */
const TICK_STEP = 4;
/** How long the week takes to fold away or come back. */
const FOLD_DURATION = 280;

/** Reaches the pill's 26 pt height out to a 44 pt target. */
const PILL_SLOP = { top: 9, bottom: 9, left: 4, right: 4 };

const WEEK_SPAN: ProgressSpan = PROGRESS_SPANS[0];

/** How much the choices of span add under the bar, until they have been measured. */
export const SPANS_ESTIMATE = 34;

/**
 * The week over the tabs: "This week" and its dates, the tab's action beside them (after `status`,
 * such as sync's tag, when there is one), and a day per column with a date and a small mark under
 * it. The frame stays put between tabs; Progress draws a tick per lift compared in the same mark
 * row, up to five (see tickedChanges). Tapping a day shows its workouts on top, tapping again goes
 * back; on Progress it opens a popover under the day listing the lifts its column ticks, and
 * "Show all" lists every lift done there, each of which opens its exercise.
 *
 * The days page sideways, a week at a time: swiping right goes back to the week before, as far as
 * the first workout's week, and left comes forward again, never past this week. An earlier week is
 * named "Week" on top, with a "This week" pill that jumps back; a screen reader pages with the
 * header's actions. The week shown is `back` weeks before this one, changed through `onBack`.
 *
 * It floats over the tab, which scrolls under it. Once the tab scrolls (`folded`), the days fold
 * away and the line on top keeps a dot per day of the shown week (on Progress, each compared day's
 * median tick). Folding only moves and fades things, so the bar's height, and where each tab's
 * content starts, never changes.
 *
 * On Progress the bar covers a `span` of one or more weeks, chosen from a line under it. Over
 * several weeks a column is a week, or a month over a year, with a tick per day trained or one for
 * the column's own change, and a swipe goes back a whole span. `back` still counts weeks: the span
 * shown is the one holding that week, so the other tabs stay on a week of it. The choices sit below
 * the bar rather than in it, so its height stays the same on every tab, and fold away with it.
 */
export function WeekBar({
  weeks,
  back: wanted = 0,
  onBack,
  mode,
  action,
  status = null,
  folded = false,
  onHeight,
  onExercise,
  span: chosen = WEEK_SPAN,
  onSpan,
  onSpansHeight,
}: {
  weeks: WeekBarWeeks;
  /** The week shown, as weeks before this one. */
  back?: number;
  onBack?: (back: number) => void;
  mode: WeekBarMode;
  action: ReactNode | null;
  /** A small tag before the action, in the same line, that doesn't change the bar's height. */
  status?: ReactNode;
  folded?: boolean;
  /**
   * The bar's full height, status bar included, and how much of that still covers the tab once
   * the days have folded away, whenever either changes.
   */
  onHeight?: (height: number, folded: number) => void;
  /** Opens an exercise, picked from a day's lifts on Progress. */
  onExercise?: (exerciseId: string) => void;
  /** How much time the bar covers on Progress; a week on the other tabs. */
  span?: ProgressSpan;
  /** Offers the spans under the bar on Progress, and takes the one picked. */
  onSpan?: (span: ProgressSpanKey) => void;
  /** How much the choices of span add under the bar, whenever it changes. */
  onSpansHeight?: (height: number) => void;
}) {
  const styles = useStyles(sheet);
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const [picked, setPicked] = useState<{ week: number; start: number } | null>(null);
  // The day whose lifts show in a popover on Progress, and where its column is on the screen.
  // `all` once "Show all" lists every lift.
  const [lifts, setLifts] = useState<{
    week: number;
    start: number;
    anchor: Anchor;
    all?: boolean;
  } | null>(null);
  // Folding lets go of a picked day: with the days hidden there would be no way to let go of it.
  if (folded && picked !== null) setPicked(null);
  if (folded && lifts !== null) setLifts(null);
  const [daysHeight, setDaysHeight] = useState(0);
  const [daysWidth, setDaysWidth] = useState(0);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (height > 0) onHeight?.(height, height - daysHeight);
  }, [height, daysHeight, onHeight]);
  const fold = useSharedValue(folded ? 1 : 0);
  useEffect(() => {
    const to = folded ? 1 : 0;
    fold.value = reduced ? to : withTiming(to, { duration: FOLD_DURATION, easing: easeOut });
  }, [folded, reduced, fold]);
  // The ground slides up by the days' height, so what scrolls under them shows once they've gone.
  const ground = useAnimatedStyle(() => ({
    transform: [{ translateY: -fold.value * daysHeight }],
  }));
  const hairline = useAnimatedStyle(() => ({ opacity: fold.value }));
  const days = useAnimatedStyle(() => ({
    opacity: 1 - fold.value,
    transform: [{ translateY: -6 * fold.value }],
  }));
  const dots = useAnimatedStyle(() => ({ opacity: fold.value }));
  const strengthMode = mode === "progress";
  const span = strengthMode ? chosen : WEEK_SPAN;
  const long = span.weeks > 1;
  // Pages are spans before the one ending with this week: weeks, when the span is one.
  const earliest = spanPage(weeks.earliest, weeks.earliest, span.weeks);
  const back = spanPage(Math.floor(wanted), weeks.earliest, span.weeks);
  const week = weeks.week(back * span.weeks);
  const shownSpan = long ? weeks.span(span.weeks, back) : null;
  const title = (at: number) => (long ? span.label : weekBarTitle(at));
  // An earlier week from another year says which; this week never needs to.
  const named = (at: number) => {
    const now = at === 0 ? undefined : weeks.now;
    return long
      ? spanDates({ weeks: span.weeks, ...weeks.span(span.weeks, at) }, now)
      : weekLabel(weeks.week(at).start, undefined, now);
  };
  const go = (to: number) => {
    const next = Math.max(0, Math.min(earliest, to));
    if (next !== back) onBack?.(next * span.weeks);
    return next;
  };
  // The pill goes once it has taken the bar back to this week, so focus moves on to the header,
  // once it names this week.
  const header = useRef<HostInstance>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (!refocus.current || back !== 0) return;
    refocus.current = false;
    return moveFocus(header.current);
  }, [back]);
  // Swiping isn't there for everyone: the header pages too, as a screen reader's actions.
  const pageActions = [
    ...(back < earliest ? [{ name: "previous", label: `Previous ${span.name}` }] : []),
    ...(back > 0 ? [{ name: "next", label: `Next ${span.name}` }] : []),
  ];
  const onPageAction = (event: AccessibilityActionEvent) => {
    const { actionName } = event.nativeEvent;
    if (actionName !== "previous" && actionName !== "next") return;
    const next = go(actionName === "previous" ? back + 1 : back - 1);
    // The header changes under the screen reader without a word: say where it went.
    if (next !== back) announce(`${title(next)}, ${named(next)}`);
  };
  // A pick from another week (another week shown, or the day has moved on) is forgotten. On
  // Progress a pick opens the day's lifts instead, and the line on top keeps the week's figure.
  const day =
    !strengthMode && picked && picked.week === week.start
      ? week.days.find((d) => d.start === picked.start && d.workouts.length > 0)
      : undefined;
  const liftsDay =
    strengthMode && !long && lifts && lifts.week === week.start
      ? week.days.find((d) => d.start === lifts.start && hasLifts(d))
      : undefined;
  const shownLifts = liftsDay ? dayLifts(liftsDay, lifts?.all) : null;
  const strength = strengthMode ? (shownSpan ?? week).strength : null;
  const pick = (start: number | null, node: HostInstance | null) => {
    if (!strengthMode) return setPicked(start === null ? null : { week: week.start, start });
    if (start === null) return setLifts(null);
    const shown = week.start;
    measureInWindow(node, (anchor) => setLifts({ week: shown, start, anchor }));
  };
  const bar = (
    <View
      pointerEvents="box-none"
      onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
      style={[styles.bar, { paddingTop: insets.top + space.sm }]}
    >
      <Animated.View style={[styles.ground, ground]}>
        <Animated.View style={[styles.hairline, hairline]} />
      </Animated.View>
      <View style={styles.row}>
        <View style={styles.headLine}>
          <Text
            ref={header}
            accessibilityRole="header"
            accessibilityActions={pageActions}
            onAccessibilityAction={onPageAction}
            style={styles.head}
            numberOfLines={1}
          >
            {day ? (
              <>
                <Text style={styles.headStrong}>{`${day.name.slice(0, 3)} ${day.date}`}</Text>
                {` · ${day.workouts.map((w) => w.title).join(" + ")}`}
              </>
            ) : (
              <>
                <Text style={styles.headStrong}>{title(back)}</Text>
                {` · ${named(back)}`}
              </>
            )}
          </Text>
          {/* The folded week keeps a slot per day. Progress keeps each compared day's median
              tick, and a dim dot for the rest. Three months or a year have too many columns to
              leave their dates room beside them. */}
          {folded && (shownSpan?.columns.length ?? 0) <= 7 && (
            <Animated.View
              aria-hidden
              importantForAccessibility="no-hide-descendants"
              pointerEvents="none"
              style={[styles.dots, dots]}
            >
              {shownSpan?.columns.map((column) =>
                column.strength ? (
                  <Tick
                    key={column.start}
                    percent={column.strength.percent}
                    record={column.ticks.some((tick) => tick.record)}
                    width={3}
                  />
                ) : (
                  <View key={column.start} style={styles.dot} />
                ),
              )}
              {(shownSpan ? [] : week.days).map((d) =>
                strengthMode && d.strength ? (
                  <Tick
                    key={d.start}
                    percent={d.strength.percent}
                    record={d.strength.changes.some((change) => change.record)}
                    width={3}
                  />
                ) : (
                  <View
                    key={d.start}
                    style={[
                      styles.dot,
                      !strengthMode && d.workouts.length > 0 && styles.dotOn,
                      d.today && styles.dotToday,
                      d.future && styles.dotFuture,
                    ]}
                  />
                ),
              )}
            </Animated.View>
          )}
        </View>
        <View style={styles.end}>
          {back > 0 && (
            <Tap
              accessibilityRole="button"
              accessibilityLabel={long ? `Back to the latest ${span.name}` : "Back to this week"}
              onPress={() => {
                haptic.select();
                refocus.current = true;
                go(0);
              }}
              scaleTo={0.94}
              hitSlop={PILL_SLOP}
              style={styles.pill}
            >
              <Text style={styles.pillText} numberOfLines={1}>
                {long ? "Latest" : "This week"}
              </Text>
            </Tap>
          )}
          {status}
          {strength && (
            <Text
              style={styles.strengthSummary}
              numberOfLines={1}
              accessibilityLiveRegion="polite"
              accessibilityLabel={`Strength ${strengthLabel(strength.percent)} over the ${span.name}, ${comparedLifts(strength)}`}
            >
              {/* On an earlier week the pill takes the word's room; the figure stays. */}
              {back === 0 && !long && "Strength "}
              <Text style={styles.headStrong}>{strengthLabel(strength.percent)}</Text>
            </Text>
          )}
          {action ?? (!strength && <View style={styles.noAction} />)}
        </View>
      </View>
      <Animated.View
        pointerEvents={folded ? "none" : "box-none"}
        accessibilityElementsHidden={folded}
        aria-hidden={folded}
        importantForAccessibility={folded ? "no-hide-descendants" : "auto"}
        onLayout={(event) => {
          const { height, width } = event.nativeEvent.layout;
          setDaysHeight(height);
          if (width > 0) setDaysWidth(width);
        }}
        style={[styles.days, days]}
      >
        {earliest > 0 && daysWidth > 0 ? (
          <WeekPager
            // Another span has pages of its own.
            key={span.value}
            earliest={earliest}
            back={back}
            width={daysWidth}
            onBack={go}
            render={(at) =>
              long ? (
                <SpanColumns span={weeks.span(span.weeks, at)} />
              ) : (
                <WeekDays
                  week={weeks.week(at)}
                  mode={mode}
                  picked={at === back ? ((day ?? liftsDay)?.start ?? null) : null}
                  folded={folded}
                  width={daysWidth}
                  onPick={pick}
                />
              )
            }
          />
        ) : shownSpan ? (
          <SpanColumns span={shownSpan} />
        ) : (
          <WeekDays
            week={week}
            mode={mode}
            picked={(day ?? liftsDay)?.start ?? null}
            folded={folded}
            width={daysWidth}
            onPick={pick}
          />
        )}
      </Animated.View>
      {liftsDay && lifts && shownLifts && (
        <PopoverMenu
          anchor={lifts.anchor}
          title={`${liftsDay.name} · ${shortDay(liftsDay.start, undefined, weeks.now)}`}
          meta={
            liftsDay.strength
              ? `${liftsSplit(liftsDay.strength)} · ${strengthLabel(liftsDay.strength.percent)}`
              : "Nothing to compare yet"
          }
          // Every lift can run long: the list scrolls, a row cut off to show there is more. The
          // short list never scrolls, so Show all stays in sight at any text size.
          {...(lifts.all ? { maxRows: 7.5 } : {})}
          items={[
            ...shownLifts.changes.map((change) => ({
              label: change.name,
              value: strengthLabel(change.percent),
              icon: () => <Ticks ticks={[liftTick(change)]} />,
              ...(change.record ? { hint: "Set a record" } : {}),
              onPress: () => onExercise?.(change.exerciseId),
            })),
            // Lifts with nothing earlier to compare with follow, set apart, so Show all lists
            // every lift done.
            ...shownLifts.uncompared.map((lift, i) => ({
              label: lift.name,
              value: lift.first ? "New" : "–",
              hint: lift.first ? "First time" : "Nothing to compare with",
              // As wide as a compared row's tick, so the values line up.
              icon: () => <View style={{ width: TICK_STEP / 2 }} />,
              apart: i === 0,
              onPress: () => onExercise?.(lift.exerciseId),
            })),
            // The rest of the day's lifts, listed in place.
            ...(shownLifts.hidden > 0
              ? [
                  {
                    label: `Show all ${shownLifts.total} lifts`,
                    icon: (color: string) => (
                      <ChevronIcon direction="down" color={color} size={16} />
                    ),
                    hint: `Lists ${shownLifts.hidden} more`,
                    apart: true,
                    keepOpen: true,
                    onPress: () => {
                      setLifts({ ...lifts, all: true });
                      // The row goes as the list grows under it: say what happened.
                      announce(`Showing all ${shownLifts.total} lifts`);
                    },
                  },
                ]
              : []),
          ]}
          onClose={() => setLifts(null)}
        />
      )}
    </View>
  );
  return (
    <>
      {bar}
      {strengthMode && onSpan && (
        <Animated.View
          testID="spans"
          pointerEvents={folded ? "none" : "auto"}
          {...outOfReach(folded)}
          onLayout={(event) => onSpansHeight?.(event.nativeEvent.layout.height - SPANS_LIFT)}
          style={[styles.spans, days]}
        >
          <ChartTabs quiet spread options={PROGRESS_SPANS} value={span.value} onChange={onSpan} />
        </Animated.View>
      )}
    </>
  );
}

/** Where a node is on the screen; nowhere, when it can't be measured (as in a test). */
function measureInWindow(node: HostInstance | null, then: (anchor: Anchor) => void) {
  const view = node as (HostInstance & { measureInWindow?: unknown }) | null;
  if (!view || typeof view.measureInWindow !== "function") {
    return then({ x: 0, y: 0, width: 0, height: 0 });
  }
  view.measureInWindow((x, y, width, height) => then({ x, y, width, height }));
}

/**
 * The weeks (or longer spans) side by side, oldest first, opening on the shown one: a page each that
 * snaps into place, with this week at the right-hand end so there is nothing to swipe to past it.
 * Only the pages on and beside the screen are drawn, so a week's marks are worked out once it comes
 * near.
 */
function WeekPager({
  earliest,
  back,
  width,
  onBack,
  render,
}: {
  /** How many pages there are before the last one. */
  earliest: number;
  back: number;
  width: number;
  onBack: (back: number) => void;
  render: (back: number) => ReactNode;
}) {
  const list = useRef<FlatList<number>>(null);
  // The week the list is on: a swipe gets there first, a change from outside (the pill, a screen
  // reader's action, a new day) moves the list to it.
  const page = useRef(back);
  const pages = useMemo(
    () => Array.from({ length: earliest + 1 }, (_, i) => earliest - i),
    [earliest],
  );
  useEffect(() => {
    if (page.current === back) return;
    page.current = back;
    list.current?.scrollToOffset({ offset: (earliest - back) * width, animated: false });
  }, [back, earliest, width]);
  // The week changes once the list comes to rest on a page, not as a drag passes half of one: a
  // drag that springs back leaves the week as it was.
  const settle = (x: number, resting: boolean) => {
    const at = Math.round(x / width);
    if (!resting && Math.abs(x - at * width) > 1) return;
    const next = Math.max(0, Math.min(earliest, earliest - at));
    if (next === page.current) return;
    page.current = next;
    onBack(next);
  };
  // On a phone the end of a snap settles the week, or the end of a drag let go right on a page,
  // with no snap to follow. The web sends neither: there, a scroll that reaches a page edge does.
  const web = Platform.OS === "web";
  const onRest = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) =>
    settle(nativeEvent.contentOffset.x, true);
  const onDragEnd = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const x = nativeEvent.contentOffset.x;
    const target = nativeEvent.targetContentOffset?.x;
    // A snap is still to come: its end settles the week.
    if (target !== undefined && Math.abs(target - x) > 1) return;
    settle(x, false);
  };
  const onMove = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) =>
    settle(nativeEvent.contentOffset.x, false);
  const shown = earliest - back;
  return (
    <FlatList
      // Laid out afresh when the width or the weeks change, opening on the shown week.
      key={`${width}:${earliest}`}
      ref={list}
      horizontal
      pagingEnabled
      showsHorizontalScrollIndicator={false}
      data={pages}
      extraData={render}
      // On a phone the list opens on the shown week from its first frame, and its first window
      // starts a page earlier so the week before is drawn too, ready for the first swipe. The web
      // ignores the offset, and the list scrolls itself to the first index only without one.
      initialScrollIndex={web ? shown : Math.max(0, shown - 1)}
      {...(web ? {} : { contentOffset: { x: shown * width, y: 0 } })}
      initialNumToRender={3}
      windowSize={3}
      keyExtractor={(at) => String(at)}
      getItemLayout={(_, at) => ({ length: width, offset: width * at, index: at })}
      onMomentumScrollEnd={onRest}
      onScrollEndDrag={onDragEnd}
      onScroll={web ? onMove : undefined}
      scrollEventThrottle={32}
      renderItem={({ item: at }) => (
        <View style={{ width }} {...outOfReach(at !== back)}>
          {render(at)}
        </View>
      )}
    />
  );
}

/** A week's days in a row, each with its date and the tab's mark under it. */
function WeekDays({
  week,
  mode,
  picked,
  folded,
  width,
  onPick,
}: {
  week: Week;
  mode: WeekBarMode;
  /** The picked day's start, when it is in this week. */
  picked: number | null;
  folded: boolean;
  width: number;
  /** A day picked, or let go of (null), with its column to anchor the lifts' popover to. */
  onPick: (start: number | null, node: HostInstance | null) => void;
}) {
  const styles = useStyles(sheet);
  const strengthMode = mode === "progress";
  const canPick = (d: WeekBarDay) => (strengthMode ? hasLifts(d) : d.workouts.length > 0);
  const nodes = useRef(new Map<number, HostInstance | null>());
  // A lift's tick and gap narrow when more lifts than fit a day's column at full width.
  const column = width > 0 ? (width - DAY_GAP * (week.days.length - 1)) / week.days.length : 0;
  return (
    <View style={styles.week}>
      {week.days.map((d) => {
        const label = weekBarDayLabel(d, mode);
        const on = picked === d.start;
        const content = (
          <>
            <Text style={[styles.letter, d.today && styles.letterToday]}>{d.letter}</Text>
            <Text
              style={[
                styles.date,
                d.workouts.length > 0 && styles.dateTrained,
                d.today && styles.dateToday,
                d.future && styles.dateFuture,
              ]}
            >
              {d.date}
            </Text>
            <View style={[styles.mark, d.future && styles.markFuture]}>
              {!strengthMode ? (
                <Mark day={d} mode={mode} picked={on} />
              ) : d.strength ? (
                <Ticks
                  ticks={tickedChanges(d.strength.changes).map(liftTick)}
                  picked={on}
                  room={column}
                />
              ) : (
                <View style={styles.stub} />
              )}
            </View>
          </>
        );
        if (!canPick(d)) {
          return (
            <View key={d.start} accessible accessibilityLabel={label} style={styles.day}>
              {content}
            </View>
          );
        }
        return (
          <Tap
            key={d.start}
            ref={(node: HostInstance | null) => {
              nodes.current.set(d.start, node);
            }}
            accessibilityRole="button"
            accessibilityLabel={label}
            // On Progress the day opens its lifts in a popover.
            accessibilityState={strengthMode ? { selected: on, expanded: on } : { selected: on }}
            focusable={!folded}
            // The web ignores focusable on a pressable; this keeps hidden days out of Tab order.
            {...(folded ? { tabIndex: -1 as const } : {})}
            onPress={() => {
              haptic.select();
              onPick(on ? null : d.start, nodes.current.get(d.start) ?? null);
            }}
            scaleTo={0.94}
            style={styles.day}
          >
            {content}
          </Tap>
        );
      })}
    </View>
  );
}

/** A longer span's columns, each a week or a month with its ticks under it. */
function SpanColumns({ span }: { span: SpanBar }) {
  const styles = useStyles(sheet);
  const { columns } = span;
  const dense = columns.length > 7;
  // Smaller type in narrow columns only has room to grow a little with the text size.
  const text = dense ? { maxFontSizeMultiplier: 1.1 } : {};
  return (
    <View style={[styles.week, dense && styles.weekDense]}>
      {columns.map((column, i) => {
        const { head, name } = columnText(
          column,
          columns[i - 1],
          dense ? columns[i + 1] : undefined,
        );
        return (
          <View
            key={column.start}
            accessible
            accessibilityLabel={spanColumnLabel(columnName(column), column)}
            style={styles.day}
          >
            <Text
              {...text}
              numberOfLines={1}
              style={[
                styles.letter,
                dense && styles.letterDense,
                column.current && styles.letterToday,
              ]}
            >
              {/* Keeps the line's height where there is nothing to say; the web drops a plain space. */}
              {head || "\u00a0"}
            </Text>
            <Text
              {...text}
              numberOfLines={1}
              style={[
                styles.date,
                dense && styles.dateDense,
                column.workouts > 0 && styles.dateTrained,
                column.current && styles.dateToday,
              ]}
            >
              {name}
            </Text>
            <View style={styles.mark}>
              {column.ticks.length > 0 ? (
                <Ticks
                  ticks={column.ticks.map(({ start, ...tick }) => ({
                    key: String(start),
                    ...tick,
                  }))}
                  {...(dense ? { width: 3 } : {})}
                />
              ) : (
                <View style={[styles.stub, dense && styles.stubDense]} />
              )}
            </View>
          </View>
        );
      })}
      {dense && (
        // No width, but as tall as a day at any text size: the bar stays as high as on other tabs.
        <View aria-hidden importantForAccessibility="no-hide-descendants" style={styles.strut}>
          <Text numberOfLines={1} style={styles.letter}>
            {"\u00a0"}
          </Text>
          <Text numberOfLines={1} style={styles.date}>
            {"\u00a0"}
          </Text>
          <View style={styles.mark} />
        </View>
      )}
    </View>
  );
}

/** Three letters of a month at most, so a year's months fit side by side ("Sept", "Dez."). */
const monthLetters = (time: number) => shortMonth(new Date(time).getMonth()).slice(0, 3);

/**
 * What a column says: a week its first day, under the month where that changes; a month its name,
 * under the year where that changes. `after` is the next column where the columns are narrow.
 */
function columnText(
  column: SpanColumn,
  before: SpanColumn | undefined,
  after: SpanColumn | undefined,
) {
  if (column.month !== null) {
    const year = new Date(column.month).getFullYear();
    const changed = !before?.month || new Date(before.month).getFullYear() !== year;
    return {
      head: changed ? String(year % 100).padStart(2, "0") : "",
      name: monthLetters(column.month),
    };
  }
  const start = new Date(column.start);
  // Close together, a month with only the first column leaves the room to the next one's name.
  const changed = before
    ? new Date(before.start).getMonth() !== start.getMonth()
    : !after || new Date(after.start).getMonth() === start.getMonth();
  return { head: changed ? monthLetters(column.start) : "", name: String(start.getDate()) };
}

/** A column's name for a screen reader: its week's dates, or its month and year. */
function columnName({ month, start }: SpanColumn): string {
  return month === null
    ? weekLabel(start)
    : new Date(month).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

interface TickMark {
  key: string;
  percent: number;
  record: boolean;
}

const liftTick = ({ exerciseId, percent, record }: LiftChange): TickMark => ({
  key: exerciseId,
  percent,
  record,
});

/**
 * A tick per lift compared, from a hairline through the middle: up for a gain, down for a drop,
 * as tall as the change (full height at TICK_FULL_PERCENT), brass for a lift that set a record. Over
 * a longer span a tick is a day's median, or a whole column's change. The ticks narrow to fit `room`
 * when there are many.
 */
function Ticks({
  ticks,
  picked = false,
  room = 0,
  width: wanted,
}: {
  ticks: readonly TickMark[];
  picked?: boolean;
  room?: number;
  /** A tick's own width, for one that stands alone. */
  width?: number;
}) {
  const styles = useStyles(sheet);
  const count = ticks.length;
  const step = room > 0 ? Math.min(TICK_STEP, (room - 6 + TICK_STEP / 2) / count) : TICK_STEP;
  const width = wanted ?? Math.max(1, step / 2);
  return (
    <View style={[styles.ticks, { gap: Math.max(0, step - width) }]}>
      <View style={styles.tickLine} />
      {ticks.map(({ key, percent, record }) => (
        <Tick key={key} percent={percent} record={record} picked={picked} width={width} />
      ))}
    </View>
  );
}

/** One change's tick in a box as tall as the mark row, rising or falling from its middle. */
function Tick({
  percent,
  record,
  picked = false,
  width,
}: {
  percent: number;
  record: boolean;
  picked?: boolean;
  width: number;
}) {
  const c = useColors();
  const half = MARK_HEIGHT / 2;
  const height = tickHeight(percent, half);
  const top = percent > 0 ? half - height : percent < 0 ? half : half - height / 2;
  const color = record ? c.record : percent < 0 ? c.fg3 : picked ? c.fg : c.fg2;
  return (
    <View style={{ width, height: MARK_HEIGHT }}>
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top,
          height,
          borderRadius: 1,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

function Mark({
  day,
  mode,
  picked,
}: {
  day: WeekBarDay;
  mode: Exclude<WeekBarMode, "progress">;
  picked: boolean;
}) {
  const styles = useStyles(sheet);
  if (mode === "history") {
    // The weeks before, oldest first, then this week a little wider.
    return (
      <View style={styles.habit}>
        {day.habit.map((on, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: one mark per week before, in order.
          <View key={i} style={[styles.habitMark, on && styles.habitOn]} />
        ))}
        <View
          style={[styles.habitMark, styles.habitNow, day.workouts.length > 0 && styles.habitNowOn]}
        />
      </View>
    );
  }
  if (day.workouts.length === 0) return <View style={styles.stub} />;
  // Just the letters, with a small brass diamond on a day that set records.
  const records = day.workouts.some((w) => w.records > 0);
  return (
    <View style={styles.monogram}>
      <Text style={[styles.monogramText, picked && styles.monogramPicked]}>
        {dayMonograms(day)}
      </Text>
      {records && (
        <View style={styles.gem}>
          <RecordMark tiny />
        </View>
      )}
      {picked && <View style={styles.underline} />}
    </View>
  );
}

/** The space under the days, which the choices of span take on Progress. */
const SPANS_LIFT = 10;

const sheet = themedStyles((c) => ({
  bar: { paddingHorizontal: space.lg, paddingBottom: SPANS_LIFT, gap: 4 },
  ground: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    // Solid: without a blur behind it, a see-through ground shows ghosts of what scrolls under.
    backgroundColor: c.bg,
  },
  hairline: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 1,
    backgroundColor: c.line,
  },
  // Drawn up over the bar's own padding. The labels take a full tap, so they need no more room.
  spans: { marginTop: -SPANS_LIFT, paddingHorizontal: space.lg, backgroundColor: c.bg },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    minHeight: 32,
    paddingLeft: 6,
  },
  end: { flexDirection: "row", alignItems: "center", gap: 10 },
  headLine: { flexDirection: "row", alignItems: "center", flexShrink: 1, minWidth: 0 },
  head: { ...type.label, color: c.fg3, flexShrink: 1 },
  headStrong: { color: c.fg, fontWeight: "600" },
  strengthSummary: { ...type.labelSmall, color: c.fg2 },
  dots: { flexDirection: "row", alignItems: "center", gap: 4, marginLeft: 10 },
  dot: { width: 5, height: 5, borderRadius: 2.5, backgroundColor: c.s3 },
  dotOn: { backgroundColor: c.fg },
  dotToday: { borderWidth: 1, borderColor: c.fg3 },
  dotFuture: { opacity: 0.4 },
  // Like sync's tag beside it, so the line keeps its height.
  pill: {
    minHeight: 26,
    flexShrink: 0,
    justifyContent: "center",
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: c.line2,
  },
  pillText: { ...type.labelSmall, color: c.fg },
  // Keeps the row as tall as one with an action, so the days don't move between tabs.
  noAction: { width: 36, height: 32 },
  // The days' frame, which holds this week, or the weeks paging side by side.
  days: { alignSelf: "stretch" },
  week: { flexDirection: "row", gap: DAY_GAP },
  weekDense: { gap: DENSE_GAP },
  day: { flex: 1, minWidth: 0, alignItems: "center", gap: 2 },
  strut: { width: 0, marginLeft: -DENSE_GAP, gap: 2, overflow: "hidden" },
  letter: { ...type.label, fontSize: 9.5, color: c.fg3 },
  letterToday: { color: c.fg },
  date: { ...font.mono, fontSize: 14, lineHeight: 16, color: c.fg3 },
  // Wider than its column, so a month's name shows whole over the empty heads beside it.
  letterDense: { width: 40, maxWidth: 40, textAlign: "center" },
  dateDense: { fontSize: 10.5, letterSpacing: -0.2 },
  dateTrained: { color: c.fg },
  dateToday: { ...font.monoBold },
  dateFuture: { color: c.line2 },
  mark: {
    height: MARK_HEIGHT,
    alignSelf: "stretch",
    alignItems: "center",
    justifyContent: "center",
  },
  markFuture: { opacity: 0.4 },
  stub: { width: 10, height: 1.5, borderRadius: 1, backgroundColor: c.s3 },
  stubDense: { width: 6 },
  ticks: { flexDirection: "row", alignItems: "center", height: MARK_HEIGHT },
  tickLine: {
    position: "absolute",
    left: -3,
    right: -3,
    top: MARK_HEIGHT / 2 - 0.5,
    height: 1,
    backgroundColor: c.s3,
  },
  monogram: { alignItems: "center", justifyContent: "center" },
  monogramText: {
    ...font.monoSemi,
    fontSize: 9.5,
    lineHeight: 12,
    letterSpacing: 0.8,
    color: c.fg2,
  },
  monogramPicked: { color: c.fg },
  gem: { position: "absolute", top: 2, right: -7 },
  underline: {
    position: "absolute",
    left: -2,
    right: -2,
    bottom: -3,
    height: 1.5,
    borderRadius: 1,
    backgroundColor: c.fg,
  },
  habit: { flexDirection: "row", alignItems: "center", gap: 2 },
  habitMark: { width: 4, height: 4, borderRadius: 1, backgroundColor: c.s3 },
  habitOn: { backgroundColor: c.fg3 },
  habitNow: { width: 7, marginLeft: 1 },
  habitNowOn: { backgroundColor: c.fg },
}));
