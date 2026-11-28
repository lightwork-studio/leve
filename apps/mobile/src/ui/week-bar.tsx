import { type ReactNode, useEffect, useState } from "react";
import { Text, View } from "react-native";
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
  weekBarDayLabel,
} from "../model/week-bar.ts";
import { font, space, type } from "../theme.ts";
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

/**
 * The week over the tabs: "This week" and its dates, the tab's action beside them (after `status`,
 * such as sync's tag, when there is one), and a day per column with a date and a small mark under
 * it. The frame stays put between tabs; Progress draws its strength trend in the same mark row.
 * Tapping a day shows its workouts or strength comparison on top; tapping again goes back.
 *
 * It floats over the tab, which scrolls under it. Once the tab scrolls (`folded`), the days fold
 * away and the line on top keeps a dot per day. Folding only moves and fades things, so the bar's
 * height, and where each tab's content starts, never changes.
 */
export function WeekBar({
  week,
  mode,
  action,
  status = null,
  folded = false,
  onHeight,
}: {
  week: Week;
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
  // A pick from another week (the day has moved on) is forgotten.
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
          <Text accessibilityRole="header" style={styles.head} numberOfLines={1}>
            {day ? (
              <>
                <Text style={styles.headStrong}>{`${day.name.slice(0, 3)} ${day.date}`}</Text>
                {` · ${day.strength && strengthMode ? comparedLifts(day.strength) : day.workouts.map((w) => w.title).join(" + ")}`}
              </>
            ) : (
              <>
                <Text style={styles.headStrong}>This week</Text>
                {` · ${weekLabel(week.start)}`}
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
          {status}
          {strength && (
            <Text
              style={styles.strengthSummary}
              numberOfLines={1}
              accessibilityLiveRegion="polite"
              accessibilityLabel={`Strength ${strengthLabel(strength.percent)} compared with last time, ${comparedLifts(strength)}`}
            >
              Strength <Text style={styles.headStrong}>{strengthLabel(strength.percent)}</Text>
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
        {week.days.map((d) => {
          const label = weekBarDayLabel(d, mode);
          const on = day?.start === d.start;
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
                setPicked(on ? null : { week: week.start, start: d.start, strength: strengthMode });
              }}
              scaleTo={0.94}
              style={styles.day}
            >
              {content}
            </Tap>
          );
        })}
        {strengthDay && daysWidth > 0 && (
          <StrengthTrend days={week.days} width={daysWidth} selected={strengthDay.start} />
        )}
      </Animated.View>
    </View>
  );
}

function strengthLabel(percent: number): string {
  const sign = percent > 0 ? "+" : percent < 0 ? "−" : "";
  return `${sign}${Math.abs(percent)}%`;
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
  // Keeps the row as tall as one with an action, so the days don't move between tabs.
  noAction: { width: 36, height: 32 },
  days: { flexDirection: "row", gap: DAY_GAP },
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
