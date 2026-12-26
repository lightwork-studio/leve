import type { WeightUnit } from "@leve/core";
import { Link } from "expo-router";
import { type StyleProp, StyleSheet, Text, View, type ViewStyle } from "react-native";
import type { DatedRecord, ExerciseHistory } from "../model/progress.ts";
import { numeral, space, type } from "../theme.ts";
import { metricLabel, metricParts, recordName } from "./exercise-metrics.ts";
import { type DistancePreferences, shortDay } from "./format.ts";
import { ChevronIcon } from "./icons.tsx";
import { RecordMark } from "./record-mark.tsx";
import { Tap } from "./tap.tsx";
import { themedStyles, useColors, useStyles } from "./themed.ts";

/**
 * A record as the Records page lists it: the brass mark, the exercise, which record and
 * the day, then the figure. It opens the exercise's page.
 */
export function RecordRow({
  record,
  history,
  unit,
  settings,
  divider = false,
  style,
}: {
  record: DatedRecord;
  history: ExerciseHistory;
  unit: WeightUnit;
  settings: DistancePreferences;
  divider?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const [figure, figureUnit] = metricParts(record.metric, record.value, unit, settings);
  const what = recordName(record.metric, history.type);
  return (
    <Link
      href={{ pathname: "/exercise/[id]", params: { id: record.exerciseId, from: "records" } }}
      asChild
    >
      <Tap
        accessibilityRole="link"
        accessibilityLabel={`Record: ${history.name}, ${what} ${metricLabel(record.metric, record.value, unit, settings)}, ${shortDay(record.time)}`}
        scaleTo={0.98}
        style={StyleSheet.flatten([styles.row, divider && styles.divider, style])}
      >
        <RecordMark />
        <View style={styles.main}>
          <Text style={styles.title} numberOfLines={1}>
            {history.name}
          </Text>
          <Text style={styles.detail} numberOfLines={1}>
            {what} · {shortDay(record.time)}
          </Text>
        </View>
        <Text style={styles.number}>
          {figure}
          {figureUnit ? <Text style={styles.unit}> {figureUnit}</Text> : null}
        </Text>
        <ChevronIcon color={c.fg3} size={16} strokeWidth={2} />
      </Tap>
    </Link>
  );
}

const sheet = themedStyles((c) => ({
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
  number: { ...numeral(24), color: c.fg, textAlign: "right" },
  unit: { ...type.unit, color: c.fg3 },
}));
