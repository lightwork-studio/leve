import { Link } from "expo-router";
import { useMemo, useState } from "react";
import { type StyleProp, StyleSheet, Text, View, type ViewStyle } from "react-native";
import type { DatedRecord } from "../model/progress.ts";
import { RECORD_WEEKS, type RecordWeek, recordPeak, recordWeeks } from "../model/record-weeks.ts";
import { numeral, space, type } from "../theme.ts";
import { shortDay, weekLabel } from "./format.ts";
import { Group } from "./group.tsx";
import { haptic } from "./haptics.ts";
import { ChevronIcon } from "./icons.tsx";
import { RecordMark } from "./record-mark.tsx";
import { Tap } from "./tap.tsx";
import { themedStyles, useColors, useStyles } from "./themed.ts";

// The bars' own height; an empty week keeps a stub so the weeks still read as a row.
const PLOT = 64;
const STUB = 3;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The week as a reader names it: "This week", or its days. */
function weekName(week: RecordWeek, current: boolean, today: number): string {
  return current ? "This week" : weekLabel(week.start, undefined, today);
}

/**
 * The line beside a week's count: which week it is and how it compares with the weeks before,
 * "this week · most since Oct 6".
 */
export function recordWeekLine(
  week: RecordWeek,
  current: boolean,
  all: readonly DatedRecord[],
  firstWeekday: number,
  today: number,
): string {
  const name = current ? "this week" : weekLabel(week.start, undefined, today);
  if (!week.records.length) return current ? "none yet this week" : `none in ${name}`;
  const peak = recordPeak(all, week.start, firstWeekday);
  if (!peak) return name;
  return `${name} · ${peak.kind === "most" ? "most in a week yet" : `most since ${shortDay(peak.since, undefined, today)}`}`;
}

/**
 * Progress's Records: how many records each of the last twelve weeks brought, as a count and a
 * bar per week. A bar picks its week; the row under the chart names the lifts that set that week's
 * records and opens them.
 */
export function RecordRhythm({
  records,
  names,
  today,
  firstWeekday,
  style,
}: {
  /** Every record, newest workout first. */
  records: readonly DatedRecord[];
  /** An exercise's name by its id. */
  names: (exerciseId: string) => string;
  today: number;
  firstWeekday: number;
  style?: StyleProp<ViewStyle>;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const weeks = useMemo(
    () => recordWeeks(records, today, firstWeekday),
    [records, today, firstWeekday],
  );
  // The week picked, by its start; the week under way until a bar is tapped.
  const [picked, setPicked] = useState<number | null>(null);
  const currentAt = weeks.length - 1;
  // A picked week that has since left the chart falls back to the week under way.
  const pickedAt = picked === null ? -1 : weeks.findIndex((week) => week.start === picked);
  const at = pickedAt < 0 ? currentAt : pickedAt;
  const week = weeks[at];
  if (!week) return null;
  const current = at === currentAt;
  const most = Math.max(1, ...weeks.map((w) => w.records.length));
  const count = week.records.length;
  const lifts = week.exerciseIds.map(names);
  const first = weeks[0];
  const line = recordWeekLine(week, current, records, firstWeekday, today);

  return (
    <Group label="Records" aside={`Last ${RECORD_WEEKS} weeks`} style={style}>
      <View style={styles.chart}>
        <View
          accessible
          accessibilityLabel={`${count ? plural(count, "record") : "No records"}, ${line}`}
          style={styles.head}
        >
          <Text style={styles.count}>{count}</Text>
          <Text style={styles.line} numberOfLines={1}>
            {line}
          </Text>
        </View>
        <View style={styles.bars}>
          {weeks.map((w, i) => {
            const n = w.records.length;
            const selected = i === at;
            return (
              <Tap
                key={w.start}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={`${weekName(w, i === currentAt, today)}: ${n ? plural(n, "record") : "no records"}`}
                onPress={() => {
                  if (selected) return;
                  haptic.select();
                  setPicked(i === currentAt ? null : w.start);
                }}
                scaleTo={0.94}
                style={styles.slot}
              >
                <View
                  style={[
                    styles.bar,
                    {
                      height: n ? Math.max(STUB * 2, (n / most) * PLOT) : STUB,
                      backgroundColor: selected ? c.record : n ? c.bar : c.line,
                    },
                  ]}
                />
              </Tap>
            );
          })}
        </View>
        <View style={styles.axis}>
          <Text style={styles.axisText}>
            {first ? shortDay(first.start, undefined, today) : ""}
          </Text>
          <Text style={styles.axisText}>This week</Text>
        </View>
      </View>
      {count > 0 && (
        <Link href={{ pathname: "/records", params: { week: String(week.start) } }} asChild>
          <Tap
            accessibilityRole="link"
            accessibilityLabel={`${current ? "This week's" : `${weekName(week, false, today)}:`} ${plural(count, "record")} in ${plural(lifts.length, "lift")}: ${lifts.join(", ")}`}
            scaleTo={0.98}
            style={StyleSheet.flatten([styles.row, styles.divider])}
          >
            <RecordMark />
            <View style={styles.main}>
              <Text style={styles.title} numberOfLines={1}>
                {lifts.join(", ")}
              </Text>
              <Text style={styles.detail} numberOfLines={1}>
                {plural(lifts.length, "lift")} · {plural(count, "record")}
              </Text>
            </View>
            <ChevronIcon color={c.fg3} size={16} strokeWidth={2} />
          </Tap>
        </Link>
      )}
    </Group>
  );
}

const sheet = themedStyles((c) => ({
  chart: { paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.md },
  head: { flexDirection: "row", alignItems: "baseline", gap: space.sm },
  count: { ...numeral(40), color: c.fg },
  line: { ...type.meta, color: c.fg3, flexShrink: 1 },
  bars: {
    flexDirection: "row",
    alignItems: "flex-end",
    height: PLOT + space.md,
    marginTop: space.sm,
  },
  // Each week's whole column is its target, not just the bar.
  slot: { flex: 1, height: "100%", justifyContent: "flex-end", paddingHorizontal: 3 },
  bar: { borderRadius: 3 },
  axis: { flexDirection: "row", justifyContent: "space-between", marginTop: space.sm },
  axisText: { ...type.meta, color: c.fg3 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: 58,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
  },
  divider: { borderTopWidth: 1, borderTopColor: c.line },
  main: { flex: 1, minWidth: 0 },
  title: { ...type.rowTitle, color: c.fg },
  detail: { ...type.meta, color: c.fg3, marginTop: 4 },
}));
