import { Link } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { choiceLabel } from "../data/custom-exercises.ts";
import {
  saveWeeklyOpen,
  saveWeeklyWindow,
  useWeeklyOpen,
  useWeeklyWindow,
} from "../data/weekly-sets-setting.ts";
import {
  AVERAGE_WINDOWS,
  type AverageWindow,
  averageByNow,
  averagedWeeks,
  type MuscleWeeks,
  WEEKS_KEPT,
  weekDaysGone,
  weeklyRows,
  weeklyScale,
} from "../model/muscle-weeks.ts";
import { numeral, space, touch, type } from "../theme.ts";
import { type AboutKeyItem, AboutSheet } from "./about-sheet.tsx";
import { Segmented } from "./chart-controls.tsx";
import { Group, InfoAside } from "./group.tsx";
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

/** How many weeks of history the averages have, when that is fewer than the longest window. */
function weeklySpan(history: number): string {
  if (history === 0) return "Averages start once your first week of training is over.";
  if (history >= WEEKS_KEPT) return "";
  return `You have ${history} full ${history === 1 ? "week" : "weeks"} of history, so averages over more weeks use ${history === 1 ? "that week" : `those ${history}`}.`;
}

const AVERAGES =
  "Averages are per full calendar week, without this one. Weeks without training count as zero.";
const UNCOUNTED = "Cardio, full body and unknown muscles aren't counted.";

/**
 * The note under a muscle's weeks: what the averages cover, how sets count and what is left out.
 * With less history than a window, it says how many weeks the averages use.
 */
export function weeklyNote(history: number, secondaries: boolean): string {
  const credit = secondaries
    ? "Each set counts in full toward its exercise's primary muscles and half toward its secondary ones."
    : "Each set counts toward its exercise's primary muscles only.";
  return [AVERAGES, weeklySpan(history), credit, UNCOUNTED].filter(Boolean).join(" ");
}

/**
 * What Weekly sets' ⓘ says under its key: what the averages cover, how sets count, where to change
 * that, and what is left out.
 */
export function weeklyAbout(history: number, secondaries: boolean): string[] {
  const credit = secondaries
    ? "Secondary muscles count half. Untick Count secondary muscles on the muscle card to leave them out."
    : "Only primary muscles count. Tick Count secondary muscles on the muscle card to give secondary ones half.";
  return [history ? AVERAGES : "", weeklySpan(history), credit, UNCOUNTED].filter(Boolean);
}

const SHOWN = 5;
const WINDOWS = AVERAGE_WINDOWS.map((window) => ({
  value: String(window) as `${AverageWindow}`,
  label: `${window} weeks`,
}));
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A difference in sets, signed, to one decimal place: "±0" when it rounds to nothing. */
export function weeklyDifference(value: number): string {
  const figure = Math.abs(value).toFixed(1);
  if (figure === "0.0") return "±0";
  return `${value > 0 ? "+" : "−"}${figure}`;
}

/**
 * Weekly sets' key: each mark a row draws and what it stands for. Midweek the figure compares with
 * the shading; on the week's last day there is no shading and it compares with the tick. Before a
 * full week of history there is only the bar.
 */
export function weeklyKey(
  window: number,
  days: number,
  today: number,
  history: number,
): AboutKeyItem[] {
  const midweek = days < 7;
  const bar: AboutKeyItem = { mark: "sets", text: midweek ? "This week so far" : "This week" };
  if (!history) return [bar];
  return [
    bar,
    ...(midweek
      ? [
          {
            mark: "pace" as const,
            text: `Where your ${window}-week average puts you by ${WEEKDAYS[new Date(today).getDay()]}`,
          },
        ]
      : []),
    { mark: "average", text: `Your average week over the last ${window} weeks` },
    {
      mark: { figure: "+2.0" },
      text: midweek ? "This week against the shading" : "This week against your average week",
    },
  ];
}

/** A row for a screen reader: this week's sets, then how they compare with the average by today. */
export function spokenWeeklyRow(
  name: string,
  current: number,
  average: number | null,
  window: number,
  used: number,
  days: number,
): string {
  const now = `${name}: ${spokenWeekly(current)} this week${days < 7 ? " so far" : ""}`;
  if (average === null) return `${now}, no average yet`;
  if (average === 0) return `${now}, none in the last ${used} weeks`;
  const usual = `your ${window}-week average of ${spokenWeekly(average)} a week${used < window ? ` over ${used} weeks` : ""}`;
  const where = days < 7 ? `where ${usual} puts you by today` : usual;
  const difference = current - averageByNow(average, days);
  const compared =
    weeklyDifference(difference) === "±0"
      ? `level with ${where}`
      : `${spokenWeekly(Math.abs(difference))} ${difference > 0 ? "over" : "under"} ${where}`;
  return `${now}, ${compared}`;
}

/**
 * Progress's weekly sets: for each muscle, a bar of its sets this week against a tick at its
 * average week over the last 4, 13 or 52 full weeks. Midweek, shading shows where that average
 * would be by today, and the figure beside the muscle compares with it, so a week under way isn't
 * read as a short one. The top five muscles show until the list is opened; the window and whether
 * the list is open are kept on this phone. A row opens the muscle's weeks, and the ⓘ by the label
 * opens a key to the marks with how the sets count.
 */
export function WeeklySets({
  data,
  secondaries,
  today,
}: {
  data: MuscleWeeks;
  secondaries: boolean;
  today: number;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const window = useWeeklyWindow();
  const open = useWeeklyOpen();
  const [about, setAbout] = useState(false);
  const rows = weeklyRows(data);
  // Like Records and Most trained, the group waits until there is something to show.
  if (rows.length === 0) return null;
  const days = weekDaysGone(data, today);
  const used = averagedWeeks(window, data.history);
  const scale = weeklyScale(rows);
  const at = (value: number) => `${Math.min(100, (value / scale) * 100)}%` as const;
  const hidden = rows.length - SHOWN;
  const shown = open ? rows : rows.slice(0, SHOWN);
  return (
    <Group
      label="Weekly sets"
      action={
        <InfoAside aside="Per muscle" about="About weekly sets" onPress={() => setAbout(true)} />
      }
      style={styles.group}
    >
      <View style={styles.control}>
        <Segmented
          kind="choice"
          soft
          label="Average over"
          options={WINDOWS}
          value={`${window}`}
          onChange={(next) => saveWeeklyWindow(Number(next) as AverageWindow)}
        />
      </View>
      <View accessibilityRole="list">
        {shown.map((row) => {
          const average = row.averages[window];
          const pace = average === null ? null : averageByNow(average, days);
          const difference = pace === null ? null : row.current - pace;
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
                accessibilityLabel={spokenWeeklyRow(
                  choiceLabel(row.group),
                  row.current,
                  average,
                  window,
                  used,
                  days,
                )}
                accessibilityHint="Opens its sets week by week"
                scaleTo={0.98}
                style={StyleSheet.flatten([styles.row, styles.divider])}
              >
                <View style={styles.line}>
                  <Text style={styles.name} numberOfLines={1}>
                    {choiceLabel(row.group)}
                  </Text>
                  <Text style={[styles.figure, !row.current && styles.dim]}>
                    {row.current ? weeklyFigure(row.current) : "–"}
                  </Text>
                  <Text
                    style={[
                      styles.difference,
                      difference !== null && weeklyDifference(difference).startsWith("−")
                        ? styles.dim
                        : null,
                    ]}
                  >
                    {difference === null ? "" : weeklyDifference(difference)}
                  </Text>
                  <ChevronIcon color={c.fg3} size={14} strokeWidth={2} />
                </View>
                <View style={styles.track}>
                  {pace !== null && days < 7 && (
                    <View testID="pace" style={[styles.fill, styles.pace, { width: at(pace) }]} />
                  )}
                  {row.current > 0 && (
                    <View
                      testID="sets"
                      style={[styles.fill, styles.sets, { width: at(row.current) }]}
                    />
                  )}
                  {average ? (
                    <View testID="average" style={[styles.tick, { left: at(average) }]}>
                      <View style={styles.tickMark} />
                    </View>
                  ) : null}
                </View>
              </Tap>
            </Link>
          );
        })}
      </View>
      {hidden > 0 && (
        <Tap
          accessibilityRole="button"
          accessibilityLabel={
            open ? `Show the top ${SHOWN} muscles only` : `Show all ${rows.length} muscles`
          }
          accessibilityState={{ expanded: open }}
          onPress={() => saveWeeklyOpen(!open)}
          scaleTo={0.98}
          style={StyleSheet.flatten([styles.more, styles.divider])}
        >
          <Text style={styles.moreText}>
            {open ? `Top ${SHOWN} only` : `All ${rows.length} muscles`}
          </Text>
          {open ? null : <Text style={styles.moreCount}>+{hidden}</Text>}
          <View style={open ? styles.flip : null}>
            <ChevronIcon direction="down" color={c.fg3} size={12} strokeWidth={2} />
          </View>
        </Tap>
      )}
      {about && (
        <AboutSheet
          title="Weekly sets"
          marks={weeklyKey(window, days, today, data.history)}
          paragraphs={weeklyAbout(data.history, secondaries)}
          onClose={() => setAbout(false)}
        />
      )}
    </Group>
  );
}

const sheet = themedStyles((c) => ({
  group: { marginHorizontal: -2, marginBottom: 0 },
  control: { paddingHorizontal: space.md, paddingTop: space.md, paddingBottom: 10 },
  row: { minHeight: touch, paddingHorizontal: space.lg, paddingTop: 10, paddingBottom: 12 },
  divider: { borderTopWidth: 1, borderTopColor: c.line },
  line: { flexDirection: "row", alignItems: "center", gap: space.sm },
  name: { ...type.body, fontSize: 14, color: c.fg, flex: 1, minWidth: 0 },
  figure: { ...numeral(20), color: c.fg },
  difference: { ...type.value, width: 44, textAlign: "right", color: c.fg },
  dim: { color: c.fg3 },
  // Ends under the figures, leaving the chevron's column clear.
  track: { height: 6, borderRadius: 3, backgroundColor: c.s3, marginTop: 8, marginRight: 22 },
  fill: { position: "absolute", left: 0, top: 0, bottom: 0, borderRadius: 3 },
  pace: { backgroundColor: c.bar },
  sets: { backgroundColor: c.fg },
  // The tick stands clear of the bar on a sliver of the card's colour.
  tick: {
    position: "absolute",
    top: -4,
    width: 6,
    height: 14,
    marginLeft: -3,
    alignItems: "center",
    borderRadius: 2,
    backgroundColor: c.s1,
  },
  tickMark: { width: 2, height: 14, borderRadius: 1, backgroundColor: c.fg2 },
  more: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space.sm,
    minHeight: touch,
  },
  moreText: { ...type.action, color: c.fg2 },
  moreCount: { ...type.action, color: c.fg3 },
  flip: { transform: [{ rotate: "180deg" }] },
}));
