import { Link } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { choiceLabel } from "../data/custom-exercises.ts";
import {
  AVERAGE_WINDOWS,
  averagedWeeks,
  type MuscleWeeks,
  WEEKS_KEPT,
  weeklyRows,
} from "../model/muscle-weeks.ts";
import { space, type } from "../theme.ts";
import { Group } from "./group.tsx";
import { ChevronIcon } from "./icons.tsx";
import { Tap } from "./tap.tsx";
import { themedStyles, useColors, useStyles } from "./themed.ts";

/** Sets per week to one decimal place, since secondary muscles get half sets. */
export const weeklyFigure = (value: number) => value.toFixed(1);

/** Sets per week for a screen reader, without the decimal when it is zero. */
export const spokenWeekly = (value: number) => {
  const figure = Number.isInteger(value) ? String(value) : weeklyFigure(value);
  return `${figure} ${figure === "1" ? "set" : "sets"}`;
};

/**
 * The note under the weekly figures: what the averages cover, how sets count and what is left out.
 * With less history than a window, it says how many weeks the averages use.
 */
export function weeklyNote(history: number, secondaries: boolean): string {
  const span =
    history === 0
      ? "Averages start once your first week of training is over."
      : history < WEEKS_KEPT
        ? `You have ${history} full ${history === 1 ? "week" : "weeks"} of history, so longer averages use ${history === 1 ? "that week" : `those ${history}`}.`
        : "";
  const credit = secondaries
    ? "Each set counts in full toward its exercise's primary muscles and half toward its secondary ones."
    : "Each set counts toward its exercise's primary muscles only.";
  return [
    "Averages are per full calendar week, without this one. Weeks without training count as zero.",
    span,
    credit,
    "Cardio, full-body exercises and exercises without muscle data are left out.",
  ]
    .filter(Boolean)
    .join(" ");
}

const COLUMNS = [
  { key: "current", label: "This wk", spoken: "this week" },
  ...AVERAGE_WINDOWS.map((window) => ({
    key: String(window),
    label: `${window} wk`,
    spoken: `${window}-week average`,
  })),
] as const;

/**
 * Progress's weekly sets: each muscle's sets so far this week and its average sets per week over
 * the last 4, 13 and 52 full weeks. A row opens the muscle's weeks.
 */
export function WeeklySets({ data, secondaries }: { data: MuscleWeeks; secondaries: boolean }) {
  const styles = useStyles(sheet);
  const c = useColors();
  const rows = weeklyRows(data);
  const used = (window: number) => averagedWeeks(window, data.history);
  return (
    <Group
      label="Weekly sets"
      aside="Per muscle"
      footnote={weeklyNote(data.history, secondaries)}
      style={styles.group}
    >
      {rows.length === 0 ? (
        <Text style={styles.empty}>No counted sets in the last year.</Text>
      ) : (
        <View accessibilityRole="list">
          <View style={styles.head} aria-hidden importantForAccessibility="no-hide-descendants">
            <Text style={[styles.headText, styles.name]}>Muscle</Text>
            {COLUMNS.map((column) => (
              <Text key={column.key} style={[styles.headText, styles.cell]}>
                {column.label}
              </Text>
            ))}
            <View style={styles.chevron} />
          </View>
          {rows.map((row) => {
            const values = [row.current, ...AVERAGE_WINDOWS.map((w) => row.averages[w])];
            const spoken = COLUMNS.map((column, i) => {
              const value = values[i];
              if (value === null || value === undefined) return `${column.spoken} not yet`;
              const window = Number(column.key);
              const short = i > 0 && used(window) < window ? ` over ${used(window)} weeks` : "";
              return `${column.spoken} ${spokenWeekly(value)}${short}`;
            }).join(", ");
            return (
              <Link
                key={row.group}
                href={{
                  pathname: "/muscle/[group]",
                  params: { group: row.group, secondaries: secondaries ? "1" : "0" },
                }}
                asChild
              >
                <Tap
                  accessibilityRole="link"
                  accessibilityLabel={`${choiceLabel(row.group)}: ${spoken}`}
                  accessibilityHint="Opens its sets week by week"
                  scaleTo={0.98}
                  style={StyleSheet.flatten([styles.row, styles.divider])}
                >
                  <Text style={[styles.rowName, styles.name]} numberOfLines={1}>
                    {choiceLabel(row.group)}
                  </Text>
                  {values.map((value, i) => (
                    <Text
                      key={COLUMNS[i]?.key}
                      style={[
                        styles.value,
                        styles.cell,
                        i === 0 && styles.current,
                        !value && styles.dim,
                      ]}
                    >
                      {value ? weeklyFigure(value) : "–"}
                    </Text>
                  ))}
                  <View style={styles.chevron}>
                    <ChevronIcon color={c.fg3} size={14} strokeWidth={2} />
                  </View>
                </Tap>
              </Link>
            );
          })}
        </View>
      )}
    </Group>
  );
}

const sheet = themedStyles((c) => ({
  group: { marginHorizontal: -2, marginBottom: 0 },
  empty: { ...type.body, color: c.fg2, padding: space.lg },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: space.lg,
    paddingTop: 12,
    paddingBottom: 8,
  },
  headText: { ...type.labelSmall, color: c.fg3 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 44,
    paddingHorizontal: space.lg,
  },
  divider: { borderTopWidth: 1, borderTopColor: c.line },
  name: { flex: 1, minWidth: 0 },
  rowName: { ...type.body, fontSize: 13.5, color: c.fg },
  cell: { width: 42, textAlign: "right" },
  value: { ...type.value, color: c.fg2, fontVariant: ["tabular-nums"] },
  current: { color: c.fg },
  dim: { color: c.fg3 },
  chevron: { width: 14, alignItems: "flex-end" },
}));
