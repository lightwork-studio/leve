import type { ExerciseType, WeightUnit } from "@leve/core";
import { Text, View } from "react-native";
import type { WorkoutRecord } from "../../model/progress.ts";
import type { ReachedRecords } from "../../model/record-pop.ts";
import { type } from "../../theme.ts";
import { Enter } from "../enter.tsx";
import { metricParts, recordName } from "../exercise-metrics.ts";
import type { DistancePreferences } from "../format.ts";
import { popupCard } from "../popup.tsx";
import { RecordMark } from "../record-mark.tsx";
import { themedStyles, useStyles } from "../themed.ts";

/** How long the record pop-up stays, in milliseconds. */
export const RECORD_POP_MS = 3200;

const shown = (
  record: WorkoutRecord,
  value: number,
  unit: WeightUnit,
  prefs: DistancePreferences,
) => metricParts(record.metric, value, unit, prefs).filter(Boolean).join(" ");

/** What a pop-up says, for a screen reader: "Record, Bench press: heaviest weight 102.5 kg, was 100 kg". */
export function recordPopMessage(
  reached: ReachedRecords,
  unit: WeightUnit,
  prefs: DistancePreferences,
): string {
  const type = reached.exerciseType as ExerciseType;
  const parts = reached.records.map((record) => {
    const was = record.before === null ? "" : `, was ${shown(record, record.before, unit, prefs)}`;
    return `${recordName(record.metric, type).toLowerCase()} ${shown(record, record.value, unit, prefs)}${was}`;
  });
  const label = reached.records.length === 1 ? "Record" : `${reached.records.length} records`;
  return `${label}, ${reached.exerciseName}: ${parts.join("; ")}`;
}

/**
 * A small note floating just above the dock, on the card every pop-up sits on, when a logged set
 * beats a personal record: the exercise, the record (the first, when the set took several) and
 * what it beat. It doesn't take touches, so the list and the dock work through it, and it goes by
 * itself.
 */
export function RecordPop({
  reached,
  unit,
  prefs,
}: {
  reached: ReachedRecords;
  unit: WeightUnit;
  prefs: DistancePreferences;
}) {
  const styles = useStyles(sheet);
  const [first] = reached.records;
  if (!first) return null;
  const count = reached.records.length;
  const label = count === 1 ? "Record" : `${count} records`;
  return (
    <View pointerEvents="none" style={styles.dock}>
      <Enter distance={10} leaves>
        <View
          aria-live="polite"
          accessibilityLabel={recordPopMessage(reached, unit, prefs)}
          style={styles.pop}
        >
          <RecordMark small />
          <View style={styles.text}>
            <Text style={styles.label} numberOfLines={1}>
              {label} · {reached.exerciseName}
            </Text>
            <Text style={styles.line} numberOfLines={1}>
              {recordName(first.metric, reached.exerciseType as ExerciseType)}{" "}
              <Text style={styles.value}>{shown(first, first.value, unit, prefs)}</Text>
              {first.before !== null && (
                <Text style={styles.was}> · was {shown(first, first.before, unit, prefs)}</Text>
              )}
            </Text>
          </View>
        </View>
      </Enter>
    </View>
  );
}

const sheet = themedStyles((c) => ({
  dock: { position: "absolute", left: 0, right: 0, bottom: "100%", alignItems: "center" },
  // The card every pop-up sits on; the record shows in brass by its mark and label.
  pop: {
    ...popupCard(c),
    marginBottom: 10,
    maxWidth: 320,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 8,
    paddingLeft: 14,
    paddingRight: 16,
  },
  text: { flexShrink: 1, minWidth: 0, gap: 1 },
  label: { ...type.labelSmall, color: c.record },
  line: { ...type.meta, color: c.fg2 },
  value: { color: c.fg },
  was: { color: c.fg3 },
}));
