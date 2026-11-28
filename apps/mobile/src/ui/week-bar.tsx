import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import Svg, { Circle, Line, Polyline } from "react-native-svg";
import {
  comparedLifts,
  dayMonograms,
  type WeekBar as Week,
  type WeekBarDay,
  type WeekBarMode,
  type WeekBarWeeks,
  weekBarDayLabel,
  weekBarTitle,
} from "../model/week-bar.ts";
import { font, space, type } from "../theme.ts";
import { announce, moveFocus, outOfReach } from "./focus.ts";
import { weekLabel } from "./format.ts";
import { haptic } from "./haptics.ts";
import { easeOut } from "./motion.ts";
import { RecordMark } from "./record-mark.tsx";
import { Tap } from "./tap.tsx";
import { themedStyles, useColors, useStyles } from "./themed.ts";

export type { WeekBarMode };

/** The height of the marks under the dates, the same on every tab so the bar never moves. */
const MARK_HEIGHT = 14;
const DAY_GAP = 6;
/** How long the week takes to fold away or come back. */
const FOLD_DURATION = 280;

/** Reaches the pill's 26 pt height out to a 44 pt target. */
const PILL_SLOP = { top: 9, bottom: 9, left: 4, right: 4 };

/**
 * Which week the bar shows, as weeks before this one, shared by every tab. A new day (the app
 * coming back to it, say) brings the bar back to this week.
 */
export function useShownWeek(today: number): [number, (back: number) => void] {
  const [shown, setShown] = useState({ today, back: 0 });
  const back = shown.today === today ? shown.back : 0;
  const show = useCallback((to: number) => setShown({ today, back: to }), [today]);
  return [back, show];
}

/**
 * The week over the tabs: "This week" and its dates, the tab's action beside them (after `status`,
 * such as sync's tag, when there is one), and a day per column with a date and a small mark under
 * it. The frame stays put between tabs; Progress draws its strength trend in the same mark row.
 * Tapping a day shows its workouts or strength comparison on top; tapping again goes back.
 *
 * The days page sideways, a week at a time: swiping right goes back to the week before, as far as
 * the first workout's week, and left comes forward again, never past this week. An earlier week is
 * named "Week" on top, with a "This week" pill that jumps back; a screen reader pages with the
 * header's actions. The week shown is `back` weeks before this one, changed through `onBack`.
 *
 * It floats over the tab, which scrolls under it. Once the tab scrolls (`folded`), the days fold
 * away and the line on top keeps a dot per day of the shown week. Folding only moves and fades
 * things, so the bar's height, and where each tab's content starts, never changes.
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
}) {
  const styles = useStyles(sheet);
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const [picked, setPicked] = useState<{ week: number; start: number; strength: boolean } | null>(
    null,
  );
  // Folding lets go of a picked day: with the days hidden there would be no way to let go of it.
  if (folded && picked !== null) setPicked(null);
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
  const back = Math.max(0, Math.min(weeks.earliest, Math.floor(wanted)));
  const week = weeks.week(back);
  // An earlier week from another year says which; this week never needs to.
  const named = (at: number) =>
    weekLabel(weeks.week(at).start, undefined, at === 0 ? undefined : weeks.now);
  const go = (to: number) => {
    const next = Math.max(0, Math.min(weeks.earliest, to));
    if (next !== back) onBack?.(next);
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
    ...(back < weeks.earliest ? [{ name: "previous", label: "Previous week" }] : []),
    ...(back > 0 ? [{ name: "next", label: "Next week" }] : []),
  ];
  const onPageAction = (event: AccessibilityActionEvent) => {
    const { actionName } = event.nativeEvent;
    if (actionName !== "previous" && actionName !== "next") return;
    const next = go(actionName === "previous" ? back + 1 : back - 1);
    // The header changes under the screen reader without a word: say where it went.
    if (next !== back) announce(`${weekBarTitle(next)}, ${named(next)}`);
  };
  // A pick from another week (another week shown, or the day has moved on) is forgotten.
  const strengthMode = mode === "progress";
  const canPick = (d: WeekBarDay) => (strengthMode ? d.strength !== null : d.workouts.length > 0);
  const day =
    picked && picked.week === week.start && picked.strength === strengthMode
      ? week.days.find((d) => d.start === picked.start && canPick(d))
      : undefined;
  const strengthDay = strengthMode
    ? (day ?? week.days.filter((d) => d.strength !== null).at(-1))
    : undefined;
  const strength = strengthDay?.strength;
  const pick = (start: number | null) =>
    setPicked(start === null ? null : { week: week.start, start, strength: strengthMode });
  return (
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
                {` · ${day.strength && strengthMode ? comparedLifts(day.strength) : day.workouts.map((w) => w.title).join(" + ")}`}
              </>
            ) : (
              <>
                <Text style={styles.headStrong}>{weekBarTitle(back)}</Text>
                {` · ${named(back)}`}
              </>
            )}
          </Text>
          {/* The folded week keeps a slot per day. Progress marks only comparable days. */}
          {folded && (
            <Animated.View
              aria-hidden
              importantForAccessibility="no-hide-descendants"
              pointerEvents="none"
              style={[styles.dots, dots]}
            >
              {week.days.map((d) => (
                <View
                  key={d.start}
                  style={[
                    styles.dot,
                    (strengthMode ? d.strength !== null : d.workouts.length > 0) && styles.dotOn,
                    d.today && styles.dotToday,
                    d.future && styles.dotFuture,
                    strengthMode && d.strength === null && styles.dotEmpty,
                  ]}
                />
              ))}
            </Animated.View>
          )}
        </View>
        <View style={styles.end}>
          {back > 0 && (
            <Tap
              accessibilityRole="button"
              accessibilityLabel="Back to this week"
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
                This week
              </Text>
            </Tap>
          )}
          {status}
          {strength && (
            <Text
              style={styles.strengthSummary}
              numberOfLines={1}
              accessibilityLiveRegion="polite"
              accessibilityLabel={`Strength ${strengthLabel(strength.percent)} compared with last time, ${comparedLifts(strength)}`}
            >
              {/* On an earlier week the pill takes the word's room; the figure stays. */}
              {back === 0 && "Strength "}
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
        {weeks.earliest > 0 && daysWidth > 0 ? (
          <WeekPager
            weeks={weeks}
            back={back}
            width={daysWidth}
            onBack={go}
            render={(shown, at) => (
              <WeekDays
                week={shown}
                mode={mode}
                picked={at === back ? (day?.start ?? null) : null}
                folded={folded}
                width={daysWidth}
                onPick={pick}
              />
            )}
          />
        ) : (
          <WeekDays
            week={week}
            mode={mode}
            picked={day?.start ?? null}
            folded={folded}
            width={daysWidth}
            onPick={pick}
          />
        )}
      </Animated.View>
    </View>
  );
}

function strengthLabel(percent: number): string {
  const sign = percent > 0 ? "+" : percent < 0 ? "−" : "";
  return `${sign}${Math.abs(percent)}%`;
}

/**
 * The weeks side by side, oldest first, opening on the shown one: a page per week that snaps into
 * place, with this week at the right-hand end so there is nothing to swipe to past it. Only the
 * pages on and beside the screen are drawn, so a week's marks are worked out once it comes near.
 */
function WeekPager({
  weeks,
  back,
  width,
  onBack,
  render,
}: {
  weeks: WeekBarWeeks;
  back: number;
  width: number;
  onBack: (back: number) => void;
  render: (week: Week, back: number) => ReactNode;
}) {
  const list = useRef<FlatList<number>>(null);
  const { earliest } = weeks;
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
          {render(weeks.week(at), at)}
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
  onPick: (start: number | null) => void;
}) {
  const styles = useStyles(sheet);
  const strengthMode = mode === "progress";
  const canPick = (d: WeekBarDay) => (strengthMode ? d.strength !== null : d.workouts.length > 0);
  const strengthDay = strengthMode
    ? (week.days.find((d) => d.start === picked) ?? week.days.filter((d) => d.strength).at(-1))
    : undefined;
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
              {!strengthMode && <Mark day={d} mode={mode} picked={on} />}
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
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected: on }}
            focusable={!folded}
            // The web ignores focusable on a pressable; this keeps hidden days out of Tab order.
            {...(folded ? { tabIndex: -1 as const } : {})}
            onPress={() => {
              haptic.select();
              onPick(on ? null : d.start);
            }}
            scaleTo={0.94}
            style={styles.day}
          >
            {content}
          </Tap>
        );
      })}
      {strengthDay && width > 0 && (
        <StrengthTrend days={week.days} width={width} selected={strengthDay.start} />
      )}
    </View>
  );
}

/** Plot only comparable workout days, at the centers of the existing date columns. */
function StrengthTrend({
  days,
  width,
  selected,
}: {
  days: readonly WeekBarDay[];
  width: number;
  selected: number;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const column = Math.max(0, (width - DAY_GAP * (days.length - 1)) / days.length);
  const half = MARK_HEIGHT / 2;
  const limit = Math.max(5, ...days.map((d) => Math.abs(d.strength?.percent ?? 0)));
  const points = days.flatMap((day, index) =>
    day.strength
      ? [
          {
            start: day.start,
            x: column / 2 + index * (column + DAY_GAP),
            y: half - (day.strength.percent / limit) * (half - 3),
          },
        ]
      : [],
  );
  const first = points[0];
  const last = points.at(-1);
  return (
    <View
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={styles.strengthChart}
    >
      <Svg width={width} height={MARK_HEIGHT}>
        {first && last && first !== last && (
          <>
            <Line x1={first.x} x2={last.x} y1={half} y2={half} stroke={c.s3} />
            <Polyline
              points={points.map(({ x, y }) => `${x},${y}`).join(" ")}
              stroke={c.fg2}
              strokeWidth={1}
              fill="none"
            />
          </>
        )}
        {points.map(({ start, x, y }) => (
          <Circle
            key={start}
            cx={x}
            cy={y}
            r={start === selected ? 2.5 : 1.5}
            fill={start === selected ? c.fg : c.fg2}
          />
        ))}
      </Svg>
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

const sheet = themedStyles((c) => ({
  bar: { paddingHorizontal: space.lg, paddingBottom: 10, gap: 4 },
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
  strengthChart: { position: "absolute", bottom: 0, left: 0, height: MARK_HEIGHT },
  dots: { flexDirection: "row", gap: 4, marginLeft: 10 },
  dot: { width: 5, height: 5, borderRadius: 2.5, backgroundColor: c.s3 },
  dotOn: { backgroundColor: c.fg },
  dotToday: { borderWidth: 1, borderColor: c.fg3 },
  dotFuture: { opacity: 0.4 },
  dotEmpty: { opacity: 0 },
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
  day: { flex: 1, minWidth: 0, alignItems: "center", gap: 2 },
  letter: { ...type.label, fontSize: 9.5, color: c.fg3 },
  letterToday: { color: c.fg },
  date: { ...font.mono, fontSize: 14, lineHeight: 16, color: c.fg3 },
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
