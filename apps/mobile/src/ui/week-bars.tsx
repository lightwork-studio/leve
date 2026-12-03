import { Text, View } from "react-native";
import { type } from "../theme.ts";
import { shortDay } from "./format.ts";
import { themedStyles, useStyles } from "./themed.ts";
import { weeklyFigure } from "./weekly-sets.tsx";

const HEIGHT = 132;
// The bars' own height, under room for the scale's label.
const PLOT = HEIGHT - 16;

/**
 * A bar per week, oldest on the left, scaled to the most sets in a week, with the average drawn
 * across them. Weeks before the first workout (outside `history`, counted back from the newest)
 * are left blank rather than drawn as zero.
 */
export function WeekBars({
  values,
  starts,
  average,
  history,
  accessibilityLabel,
}: {
  values: readonly number[];
  /** Each week's start, aligned with `values`. */
  starts: readonly number[];
  average: number | null;
  history: number;
  accessibilityLabel: string;
}) {
  const styles = useStyles(sheet);
  const max = Math.max(1, average ?? 0, ...values);
  const first = starts[0];
  const last = starts.at(-1);
  const recorded = values.length - Math.min(history, values.length);
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel}>
      <View style={styles.plot}>
        <Text style={styles.max}>{weeklyFigure(max)}</Text>
        <View style={styles.bars}>
          {values.map((value, i) => (
            <View
              key={starts[i] ?? i}
              style={[
                styles.bar,
                i < recorded ? styles.before : { height: (value / max) * PLOT },
                values.length > 20 && styles.thin,
              ]}
            />
          ))}
        </View>
        {average !== null && (
          <View style={[styles.average, { bottom: (average / max) * PLOT }]} pointerEvents="none">
            <View style={styles.averageLine} />
          </View>
        )}
      </View>
      <View style={styles.axis}>
        <Text style={styles.axisText}>{first === undefined ? "" : shortDay(first)}</Text>
        <Text style={styles.axisText}>{last === undefined ? "" : shortDay(last)}</Text>
      </View>
    </View>
  );
}

const sheet = themedStyles((c) => ({
  plot: {
    height: HEIGHT,
    justifyContent: "flex-end",
    borderBottomWidth: 1,
    borderBottomColor: c.line2,
  },
  max: { ...type.meta, fontSize: 10, color: c.fg3, position: "absolute", top: -2, left: 0 },
  bars: { height: PLOT, flexDirection: "row", alignItems: "flex-end", gap: 3 },
  bar: {
    flex: 1,
    minHeight: 0,
    backgroundColor: c.fg2,
    borderTopLeftRadius: 2,
    borderTopRightRadius: 2,
  },
  thin: { borderTopLeftRadius: 1, borderTopRightRadius: 1 },
  before: { height: 0 },
  average: { position: "absolute", left: 0, right: 0, height: 0 },
  averageLine: {
    borderTopWidth: 1.5,
    borderStyle: "dashed",
    borderColor: c.fg,
  },
  axis: { flexDirection: "row", justifyContent: "space-between", paddingTop: 6 },
  axisText: { ...type.meta, fontSize: 10, color: c.fg3 },
}));
