import type { WeightUnit } from "@leve/core";
import { Link } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import type { ProgressIndex } from "../model/progress.ts";
import type { RecordedLift, SpanBounds } from "../model/progress-span.ts";
import { space, type } from "../theme.ts";
import { metricLabel, recordName } from "./exercise-metrics.ts";
import type { DistancePreferences } from "./format.ts";
import { Group } from "./group.tsx";
import { ChevronIcon } from "./icons.tsx";
import { MoreLink } from "./more-link.tsx";
import { RecordMark } from "./record-mark.tsx";
import { Tap } from "./tap.tsx";
import { themedStyles, useColors, useStyles } from "./themed.ts";

const LIFTS_SHOWN = 4;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * Progress's Records: how many the span brought, then the lifts that set them, most recent first,
 * each with its latest record. A lift opens its exercise; the last row opens the span's records.
 */
export function SpanRecords({
  lifts,
  index,
  bounds,
  aside,
  phrase,
  unit,
  settings,
}: {
  lifts: readonly RecordedLift[];
  index: ProgressIndex;
  bounds: SpanBounds;
  /** The span on the label line: "Last 4 weeks". */
  aside: string;
  /** The span in a sentence: "in the last 4 weeks". */
  phrase: string;
  unit: WeightUnit;
  settings: DistancePreferences;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const count = lifts.reduce((sum, lift) => sum + lift.records.length, 0);
  if (count === 0) {
    return (
      <Group label="Records" aside={aside} style={styles.group}>
        <Text style={styles.empty}>No records {phrase}.</Text>
      </Group>
    );
  }
  return (
    <Group label="Records" aside={aside} style={styles.group}>
      <View
        accessible
        accessibilityLabel={`${plural(count, "record")} in ${plural(lifts.length, "exercise")} ${phrase}`}
        style={styles.lead}
      >
        <RecordMark />
        <Text style={styles.count} numberOfLines={1}>
          {plural(count, "record")}
          <Text style={styles.exercises}> · {plural(lifts.length, "exercise")}</Text>
        </Text>
      </View>
      {lifts.slice(0, LIFTS_SHOWN).map(({ exerciseId, records }) => {
        const history = index.byExercise.get(exerciseId);
        const [latest] = records;
        if (!history || !latest) return null;
        const figure = metricLabel(latest.metric, latest.value, unit, settings);
        const what = recordName(latest.metric, history.type);
        const more = records.length - 1;
        return (
          <Link
            key={exerciseId}
            href={{ pathname: "/exercise/[id]", params: { id: exerciseId } }}
            asChild
          >
            <Tap
              accessibilityRole="link"
              accessibilityLabel={`${history.name}: ${what} ${figure}${more ? `, and ${plural(more, "more record")}` : ""}`}
              scaleTo={0.98}
              style={StyleSheet.flatten([styles.row, styles.divider])}
            >
              <View style={styles.main}>
                <Text style={styles.title} numberOfLines={1}>
                  {history.name}
                </Text>
                <View style={styles.detail}>
                  <RecordMark tiny />
                  <Text style={styles.detailText} numberOfLines={1}>
                    {`${figure} ${what.toLowerCase().replace("1rm", "1RM")}${more ? ` · +${more} more` : ""}`}
                  </Text>
                </View>
              </View>
              <ChevronIcon color={c.fg3} size={16} strokeWidth={2} />
            </Tap>
          </Link>
        );
      })}
      <MoreLink
        href={{
          pathname: "/records",
          params: { week: String(bounds.start), weeks: String(bounds.weeks) },
        }}
        label="All records"
        count={count}
        accessibilityLabel={`All ${plural(count, "record")} ${phrase}`}
      />
    </Group>
  );
}

const sheet = themedStyles((c) => ({
  group: { marginHorizontal: -2, marginBottom: 0 },
  lead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    paddingHorizontal: space.lg,
  },
  count: { ...type.action, color: c.record, flexShrink: 1 },
  exercises: { color: c.fg3 },
  empty: { ...type.body, fontSize: 14, color: c.fg3, padding: space.lg },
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
  detail: { flexDirection: "row", alignItems: "center", gap: 7, marginTop: 4, marginLeft: 1 },
  detailText: { ...type.meta, color: c.record, flexShrink: 1 },
}));
