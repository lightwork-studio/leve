import { memo } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { YearMonth, YearOdometer } from "../model/past-workouts.ts";
import { type } from "../theme.ts";
import { monthLabel } from "./format.ts";
import { Tap } from "./tap.tsx";
import { themedStyles, useColors, useStyles } from "./themed.ts";

const COLUMNS = 4;
const COLUMN_GAP = 13;
const ROW_GAP = 12;
/** Between the squares of a month. */
const GAP = 1.5;
/** A month's name and count over its squares, before the system's text size. */
const HEAD = 18;

/** The size of a date's square and of a month, in a card `width` wide inside. */
function measures(width: number, fontScale: number) {
  const month = (width - COLUMN_GAP * (COLUMNS - 1)) / COLUMNS;
  const square = (month - GAP * 6) / 7;
  const head = Math.round(HEAD * Math.max(1, fontScale));
  // Room for six weeks in every month, so the rows of months line up.
  return { square, head, tall: head + square * 6 + GAP * 5 };
}

/** How tall a year is. */
export function yearHeight(width: number, fontScale: number): number {
  const rows = 12 / COLUMNS;
  return measures(width, fontScale).tall * rows + ROW_GAP * (rows - 1);
}

/**
 * A year as twelve small months, four across: each date a square, its shade stronger the more sets
 * it had beside the year's other dates, with a brass diamond where a record was set. A month that has a
 * page opens it.
 */
export const YearHeatmap = memo(function YearHeatmap({
  year,
  width,
  fontScale,
  onOpen,
}: {
  year: YearOdometer;
  /** The width inside the card. */
  width: number;
  fontScale: number;
  /** A month was tapped: its page's key. */
  onOpen: (key: string) => void;
}) {
  const styles = useStyles(sheet);
  const size = measures(width, fontScale);
  const rows = Array.from({ length: 12 / COLUMNS }, (_, i) =>
    year.months.slice(i * COLUMNS, (i + 1) * COLUMNS),
  );
  const box = { flex: 1, height: size.tall };
  const draw = (month: YearMonth) => {
    const { key } = month;
    const name = monthLabel(month.year, month.month);
    const content = (
      <Month month={month} square={size.square} head={size.head} counted={fontScale <= 1.5} />
    );
    if (key === null)
      return (
        <View
          key={month.month}
          accessible
          accessibilityLabel={month.ahead ? name : `${name}, no sessions`}
          style={box}
        >
          {content}
        </View>
      );
    const said = [
      name,
      `${month.sessions} ${month.sessions === 1 ? "session" : "sessions"}`,
      month.records ? `${month.records} ${month.records === 1 ? "record" : "records"}` : null,
    ];
    return (
      <Tap
        key={month.month}
        accessibilityRole="button"
        accessibilityLabel={said.filter(Boolean).join(", ")}
        accessibilityHint="Opens the month"
        onPress={() => onOpen(key)}
        style={box}
      >
        {content}
      </Tap>
    );
  };
  return (
    <View style={styles.year}>
      {rows.map((row) => (
        <View key={row[0]?.month} style={styles.row}>
          {row.map(draw)}
        </View>
      ))}
    </View>
  );
});

function Month({
  month,
  square,
  head,
  counted,
}: {
  month: YearMonth;
  square: number;
  head: number;
  /** Whether its sessions fit beside its name. */
  counted: boolean;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const current = month.cells.some((day) => day?.today);
  const pitch = square + GAP;
  return (
    <>
      <View style={[styles.head, { height: head }]}>
        <Text numberOfLines={1} style={[styles.label, styles.name, current && styles.current]}>
          {new Date(month.year, month.month, 1).toLocaleDateString(undefined, { month: "short" })}
        </Text>
        {counted && month.sessions > 0 && <Text style={styles.label}>{month.sessions}</Text>}
      </View>
      {/* Placed one by one rather than in rows, so a year is only its dates. */}
      <View>
        {month.cells.map((day, i) => {
          if (!day) return null;
          const step = month.heat.get(day.date);
          return (
            <View
              key={day.date}
              style={[
                styles.square,
                {
                  left: (i % 7) * pitch,
                  top: Math.floor(i / 7) * pitch,
                  width: square,
                  height: square,
                },
                step
                  ? { backgroundColor: c.muscle.ramp[step] }
                  : day.today
                    ? styles.today
                    : day.ahead && styles.ahead,
              ]}
            >
              {day.record && <View style={styles.record} />}
            </View>
          );
        })}
      </View>
    </>
  );
}

/** What the squares' shades and the diamond mean. */
export function YearLegend() {
  const styles = useStyles(sheet);
  const c = useColors();
  return (
    <View
      accessible
      accessibilityLabel="Stronger shades had more sets. A diamond marks a record."
      style={styles.legend}
    >
      <View style={styles.key}>
        <Text style={styles.label}>Sets</Text>
        <View style={styles.swatches}>
          <View style={styles.swatch} />
          {([1, 2, 3, 4] as const).map((step) => (
            <View key={step} style={[styles.swatch, { backgroundColor: c.muscle.ramp[step] }]} />
          ))}
        </View>
      </View>
      <View style={styles.key}>
        <View style={styles.record} />
        <Text style={styles.label}>Record</Text>
      </View>
    </View>
  );
}

const sheet = themedStyles((c) => ({
  year: { gap: ROW_GAP },
  row: { flexDirection: "row", gap: COLUMN_GAP },
  head: { flexDirection: "row", justifyContent: "space-between", gap: 4 },
  label: { ...type.labelSmall, color: c.fg3 },
  name: { flexShrink: 1 },
  current: { color: c.fg },
  square: {
    position: "absolute",
    borderRadius: 1.5,
    backgroundColor: c.s2,
    alignItems: "center",
    justifyContent: "center",
  },
  today: { backgroundColor: "transparent", borderWidth: 1, borderColor: c.fg2 },
  ahead: {
    backgroundColor: "transparent",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.line2,
  },
  // Ringed in the card's colour, so brass stands out on a bright square too.
  record: {
    width: 5.5,
    height: 5.5,
    borderRadius: 1.5,
    borderWidth: 1,
    borderColor: c.s1,
    backgroundColor: c.record,
    transform: [{ rotate: "45deg" }],
  },
  legend: { flexDirection: "row", justifyContent: "space-between", marginTop: 12 },
  key: { flexDirection: "row", alignItems: "center", gap: 6 },
  swatches: { flexDirection: "row", gap: 3 },
  swatch: { width: 8, height: 8, borderRadius: 1.5, backgroundColor: c.s2 },
}));
