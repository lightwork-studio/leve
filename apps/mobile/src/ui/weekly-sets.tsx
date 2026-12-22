import { Link } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { choiceLabel } from "../data/custom-exercises.ts";
import { saveWeeklyOpen, useWeeklyOpen } from "../data/weekly-sets-setting.ts";
import { WEEKS_KEPT, type WeeklyRow, type WeeklySpan, weeklyScale } from "../model/muscle-weeks.ts";
import { numeral, space, touch, type } from "../theme.ts";
import { type AboutKeyItem, AboutSheet } from "./about-sheet.tsx";
import { Group, InfoAside } from "./group.tsx";
import { ChevronIcon } from "./icons.tsx";
import { ListFold } from "./list-fold.tsx";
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
function historyNote(history: number): string {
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
  return [AVERAGES, historyNote(history), credit, UNCOUNTED].filter(Boolean).join(" ");
}

const weeksCount = (n: number) => `${n} ${n === 1 ? "week" : "weeks"}`;

/**
 * What Weekly sets' ⓘ says under its key: how the sets are averaged and compared, in what order the
 * muscles come, how sets count and where to change that, and what is left out.
 */
export function weeklyAbout(
  { weeks, days, window, used }: Pick<WeeklySpan, "weeks" | "days" | "window" | "used">,
  secondaries: boolean,
): string[] {
  const credit = secondaries
    ? "Secondary muscles count half. Untick Count secondary muscles on the muscle card to leave them out."
    : "Only primary muscles count. Tick Count secondary muscles on the muscle card to give secondary ones half.";
  const compared =
    used === 0
      ? "There is no training before this to compare with yet."
      : [
          weeks === 1
            ? `The average is over the ${weeksCount(window)} before.`
            : `Sets are per week, compared with the ${weeksCount(window)} before.`,
          weeks > 1 && days < 7 ? "The week under way counts for the days of it so far." : "",
          "Weeks without training count as zero.",
          used < window
            ? `Your history starts ${weeksCount(used)} before, so only ${used === 1 ? "that week counts" : "those count"}.`
            : "",
        ]
          .filter(Boolean)
          .join(" ");
  return [
    compared,
    used ? "The muscles that changed most come first." : "",
    credit,
    UNCOUNTED,
  ].filter(Boolean);
}

const SHOWN = 5;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A difference in sets, signed, to one decimal place: "±0" when it rounds to nothing. */
export function weeklyDifference(value: number): string {
  const figure = Math.abs(value).toFixed(1);
  if (figure === "0.0") return "±0";
  return `${value > 0 ? "+" : "−"}${figure}`;
}

/**
 * Weekly sets' key: each mark a row draws and what it stands for. Over several weeks the figure
 * compares with the tick. A week under way compares with the shading instead, where its usual pace
 * would be by today. With nothing earlier to compare with there is only the bar.
 */
export function weeklyKey(
  { weeks, days, window, used }: Pick<WeeklySpan, "weeks" | "days" | "window" | "used">,
  today: number,
): AboutKeyItem[] {
  const midweek = weeks === 1 && days < 7;
  const bar: AboutKeyItem = {
    mark: "sets",
    text:
      weeks > 1
        ? `Sets a week over these ${weeks} weeks`
        : midweek
          ? "The week so far"
          : "The week",
  };
  if (!used) return [bar];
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
    {
      mark: "average",
      text:
        weeks > 1
          ? `Sets a week over the ${window} weeks before`
          : `Your average week over the ${window} weeks before`,
    },
    {
      mark: { figure: "+2.0" },
      text: midweek
        ? "The week against the shading"
        : weeks > 1
          ? `These ${weeks} weeks against the ones before`
          : "The week against your average week",
    },
  ];
}

/** A row for a screen reader: its sets, then how they compare with the weeks before. */
export function spokenWeeklyRow(
  name: string,
  { sets, usual, expected }: Pick<WeeklyRow, "sets" | "usual" | "expected">,
  { weeks, days, window, used }: Pick<WeeklySpan, "weeks" | "days" | "window" | "used">,
): string {
  const midweek = weeks === 1 && days < 7;
  const now = `${name}: ${spokenWeekly(sets)}${weeks > 1 ? ` a week over ${weeks} weeks` : midweek ? " so far" : ""}`;
  if (usual === null || expected === null) return `${now}, nothing earlier to compare with`;
  if (usual === 0) return `${now}, none in the ${weeksCount(used)} before`;
  const average = `${spokenWeekly(usual)} a week in the ${weeksCount(used < window ? used : window)} before`;
  const where = midweek ? `where ${average} puts you by today` : average;
  const difference = sets - expected;
  const compared =
    weeklyDifference(difference) === "±0"
      ? `level with ${where}`
      : `${spokenWeekly(Math.abs(difference))} ${difference > 0 ? "over" : "under"} ${where}`;
  return `${now}, ${compared}`;
}

/**
 * Progress's weekly sets: for each muscle, a bar of its sets a week over the span shown against a
 * tick at the same for the weeks before it, the biggest change first. Over a single week the bar is
 * that week's sets and the tick the average of the four before; while it is under way, shading shows
 * where that average would be by today and the figure compares with it, so it isn't read as a short
 * week. The top five muscles show until the list is opened, which is kept on this phone. A row opens
 * the muscle's weeks, and the ⓘ by the label opens a key to the marks with how the sets count.
 */
export function WeeklySets({
  data,
  aside,
  phrase,
  past,
  secondaries,
  today,
}: {
  data: WeeklySpan;
  /** The span on the label line: "Last 4 weeks". */
  aside: string;
  /** The span in a sentence: "in the last 4 weeks". */
  phrase: string;
  /** An earlier span than the one ending with this week. */
  past: boolean;
  secondaries: boolean;
  today: number;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const open = useWeeklyOpen();
  const [about, setAbout] = useState(false);
  const { rows, weeks, days, used, window } = data;
  const midweek = weeks === 1 && days < 7;
  // An earlier span's dates take the whole line; the key says what it compares with.
  const against = weeks === 1 ? `vs ${window}-wk avg` : "vs before";
  const compared = used > 0 && !past && rows.length > 0 ? `${aside} · ${against}` : aside;
  const scale = weeklyScale(rows);
  const at = (value: number) => `${Math.min(100, (value / scale) * 100)}%` as const;
  const hidden = rows.length - SHOWN;
  const shown = open ? rows : rows.slice(0, SHOWN);
  return (
    <Group
      label="Weekly sets"
      action={
        <InfoAside aside={compared} about="About weekly sets" onPress={() => setAbout(true)} />
      }
      style={styles.group}
    >
      {rows.length === 0 && <Text style={styles.empty}>No muscle sets {phrase}.</Text>}
      <View accessibilityRole="list">
        {shown.map((row, i) => {
          const { group, sets, usual, expected } = row;
          const difference = expected === null ? null : weeklyDifference(sets - expected);
          return (
            <Link
              key={group}
              href={{
                pathname: "/muscle/[group]",
                params: { group, secondaries: secondaries ? "1" : "0" },
              }}
              asChild
            >
              <Tap
                accessibilityRole="link"
                accessibilityLabel={spokenWeeklyRow(choiceLabel(group), row, data)}
                accessibilityHint="Opens its sets week by week"
                scaleTo={0.98}
                style={StyleSheet.flatten([styles.row, i > 0 && styles.divider])}
              >
                <View style={styles.line}>
                  <Text style={styles.name} numberOfLines={1}>
                    {choiceLabel(group)}
                  </Text>
                  <Text style={[styles.figure, !sets && styles.dim]}>
                    {sets ? weeklyFigure(sets) : "–"}
                  </Text>
                  <Text style={[styles.difference, difference?.startsWith("−") && styles.dim]}>
                    {difference ?? ""}
                  </Text>
                  <ChevronIcon color={c.fg3} size={14} strokeWidth={2} />
                </View>
                <View style={styles.track}>
                  {midweek && expected !== null && (
                    <View
                      testID="pace"
                      style={[styles.fill, styles.pace, { width: at(expected) }]}
                    />
                  )}
                  {sets > 0 && (
                    <View testID="sets" style={[styles.fill, styles.sets, { width: at(sets) }]} />
                  )}
                  {usual ? (
                    <View testID="average" style={[styles.tick, { left: at(usual) }]}>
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
        <ListFold
          open={open}
          total={rows.length}
          hidden={hidden}
          top={SHOWN}
          noun="muscles"
          onToggle={() => saveWeeklyOpen(!open)}
        />
      )}
      {about && (
        <AboutSheet
          title="Weekly sets"
          marks={weeklyKey(data, today)}
          paragraphs={weeklyAbout(data, secondaries)}
          onClose={() => setAbout(false)}
        />
      )}
    </Group>
  );
}

const sheet = themedStyles((c) => ({
  group: { marginHorizontal: -2, marginBottom: 0 },
  row: { minHeight: touch, paddingHorizontal: space.lg, paddingTop: 10, paddingBottom: 12 },
  empty: { ...type.body, fontSize: 14, color: c.fg3, padding: space.lg },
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
}));
