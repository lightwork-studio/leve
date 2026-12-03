import type { MuscleGroup } from "@leve/core";
import { useLocalSearchParams } from "expo-router";
import { useMemo, useState } from "react";
import { FlatList, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { choiceLabel } from "../../src/data/custom-exercises.ts";
import { useProgress } from "../../src/data/queries.ts";
import {
  averagedWeeks,
  muscleWeeks,
  WEEKLY_MUSCLES,
  WEEKS_KEPT,
  weeklyAverage,
} from "../../src/model/muscle-weeks.ts";
import { gutter, numeral, radius, space, type } from "../../src/theme.ts";
import { BackLink } from "../../src/ui/back-link.tsx";
import { ChartTabs } from "../../src/ui/chart-controls.tsx";
import { EmptyState } from "../../src/ui/empty-state.tsx";
import { weekLabel } from "../../src/ui/format.ts";
import { SectionLabel } from "../../src/ui/group.tsx";
import { TabTitle } from "../../src/ui/screen.tsx";
import { themedStyles, useStyles } from "../../src/ui/themed.ts";
import { useToday } from "../../src/ui/use-now.ts";
import { WeekBars } from "../../src/ui/week-bars.tsx";
import { spokenWeekly, weeklyFigure, weeklyNote } from "../../src/ui/weekly-sets.tsx";

// A muscle without sets in the kept weeks: a zero for each.
const NO_WEEKS: readonly number[] = new Array<number>(WEEKS_KEPT).fill(0);
const WEEKS = "Weeks";

type Span = "13" | "52";
const SPANS: readonly { value: Span; label: string }[] = [
  { value: "13", label: "13 weeks" },
  { value: "52", label: "52 weeks" },
];

/**
 * One muscle's sets week by week: its average over the last 13 or 52 full weeks, a bar for each of
 * those weeks with the average across them, then every week's sets, this one first.
 */
export default function MuscleWeeksScreen() {
  const styles = useStyles(sheet);
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ group: string; secondaries?: string }>();
  const group = (WEEKLY_MUSCLES as readonly string[]).includes(params.group)
    ? (params.group as MuscleGroup)
    : null;
  const secondaries = params.secondaries !== "0";
  const { settings, index, muscleTargets } = useProgress();
  const today = useToday();
  const [span, setSpan] = useState<Span>("13");
  const data = useMemo(
    () =>
      muscleWeeks(
        index.exercises,
        index.workouts[0]?.time,
        today,
        settings.firstWeekday,
        muscleTargets,
        secondaries,
      ),
    [index, today, settings.firstWeekday, muscleTargets, secondaries],
  );
  const row = group ? data.muscles.get(group) : undefined;
  const window = Number(span);
  const used = averagedWeeks(window, data.history);
  const weeks = row?.weeks ?? NO_WEEKS;
  const average = weeklyAverage(weeks, window, data.history);
  const name = group ? choiceLabel(group) : "Muscle";
  // Newest first: this week, then each full week back to the oldest kept.
  const list = useMemo(
    () => [
      { start: data.current, sets: row?.current ?? 0, current: true },
      ...data.starts
        .map((start, i) => ({ start, sets: weeks[i] ?? 0, current: false }))
        .slice(data.starts.length - data.history)
        .reverse(),
    ],
    [data, row, weeks],
  );
  const shown = data.starts.slice(-window);
  const bars = weeks.slice(-window);

  return (
    <FlatList
      data={group ? list : []}
      style={styles.page}
      contentContainerStyle={{
        paddingTop: insets.top + space.sm,
        paddingBottom: insets.bottom + space.lg,
      }}
      keyExtractor={(item) => String(item.start)}
      ListHeaderComponent={
        <>
          <View style={styles.nav}>
            <BackLink label="Progress" fallback="/progress" />
          </View>
          <View style={styles.titles}>
            <TabTitle title={name} eyebrow="Weekly sets" />
          </View>
          {group && (
            <View style={styles.card}>
              <View style={styles.tabs}>
                <ChartTabs options={SPANS} value={span} onChange={setSpan} />
              </View>
              <View style={styles.readout} accessibilityLiveRegion="polite">
                <Text style={styles.label}>
                  {used === 0
                    ? "Average · after your first full week"
                    : `Average · last ${used < window ? `${used} of ${window}` : window} weeks`}
                </Text>
                <Text style={styles.number}>
                  {average === null ? "–" : weeklyFigure(average)}
                  <Text style={styles.unit}> sets / week</Text>
                </Text>
                <Text style={styles.line}>
                  This week so far · {weeklyFigure(row?.current ?? 0)}
                </Text>
              </View>
              <View style={styles.chart}>
                <WeekBars
                  values={bars}
                  starts={shown}
                  average={average}
                  history={data.history}
                  accessibilityLabel={`${name}, sets per week over the last ${window} weeks${average === null ? "" : `, averaging ${spokenWeekly(average)}`}. Each week follows.`}
                />
              </View>
            </View>
          )}
          {group && (
            <View style={styles.listHead}>
              <SectionLabel header>{WEEKS}</SectionLabel>
            </View>
          )}
        </>
      }
      ListEmptyComponent={
        <EmptyState
          label="Weekly sets"
          title="This muscle isn't tracked."
          text="Go back to Progress and pick a muscle from the weekly sets."
        />
      }
      renderItem={({ item, index: at }) => (
        <View
          style={[
            styles.row,
            at === 0 && styles.rowFirst,
            at === list.length - 1 && styles.rowLast,
            at > 0 && styles.divider,
          ]}
          accessible
          accessibilityLabel={`${item.current ? "This week so far" : weekLabel(item.start, undefined, today)}: ${spokenWeekly(item.sets)}`}
        >
          <Text style={styles.rowTitle}>
            {item.current ? "This week" : weekLabel(item.start, undefined, today)}
          </Text>
          <Text style={[styles.rowValue, !item.sets && styles.dim]}>
            {item.sets ? weeklyFigure(item.sets) : "–"}
          </Text>
        </View>
      )}
      ListFooterComponent={
        group ? <Text style={styles.note}>{weeklyNote(data.history, secondaries)}</Text> : undefined
      }
    />
  );
}

const sheet = themedStyles((c) => ({
  page: { flex: 1, backgroundColor: c.bg },
  nav: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: gutter.group,
    paddingBottom: space.sm,
  },
  titles: { paddingHorizontal: gutter.screen, paddingTop: 2, paddingBottom: 18 },
  card: {
    marginHorizontal: gutter.group,
    marginBottom: 22,
    backgroundColor: c.s1,
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: radius.card,
    overflow: "hidden",
  },
  tabs: { paddingTop: 4, paddingHorizontal: 16 },
  readout: { paddingTop: 14, paddingHorizontal: 16 },
  label: { ...type.label, color: c.fg3 },
  number: { ...numeral(52), color: c.fg, marginTop: 10 },
  unit: { ...type.unit, fontSize: 12, color: c.fg3 },
  line: { ...type.value, fontSize: 11.5, color: c.fg2, marginTop: 10 },
  chart: { paddingTop: 16, paddingHorizontal: 16, paddingBottom: 14 },
  listHead: { paddingHorizontal: gutter.group + 6, paddingBottom: 9 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    minHeight: 46,
    marginHorizontal: gutter.group,
    paddingHorizontal: space.lg,
    backgroundColor: c.s1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: c.line,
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
  rowTitle: { ...type.body, fontSize: 14, color: c.fg },
  rowValue: { ...type.value, color: c.fg, fontVariant: ["tabular-nums"] },
  dim: { color: c.fg3 },
  note: {
    ...type.caption,
    fontSize: 12,
    color: c.fg3,
    paddingTop: 9,
    paddingHorizontal: gutter.group + 6,
  },
}));
