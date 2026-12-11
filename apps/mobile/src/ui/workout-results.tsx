import type { ExerciseType, WeightUnit } from "@leve/core";
import { useState } from "react";
import { Text, View } from "react-native";
import type { BarcodeSet } from "../model/barcode.ts";
import type { ExerciseMetric } from "../model/progress.ts";
import type { ExerciseChange, VersusLastTime } from "../model/session-compare.ts";
import type { Settings } from "../model/types.ts";
import {
  type BestSet,
  type loggedExercises,
  RECORD_HEADLINE,
  type RecordPlace,
} from "../model/workout-done.ts";
import { numeral, radius, space, type } from "../theme.ts";
import { SetBarcode } from "./barcode.tsx";
import { metricLabel, metricParts, recordName } from "./exercise-metrics.ts";
import { durationLabel, shortDay, weightValue } from "./format.ts";
import { Group } from "./group.tsx";
import { ArrowIcon } from "./icons.tsx";
import { RecordMark } from "./record-mark.tsx";
import { Tap } from "./tap.tsx";
import { themedStyles, useColors, useStyles } from "./themed.ts";

/** Records an exercise reached in a workout, each with the best it beat (null the first time). */
export interface ExerciseRecords {
  exerciseId: string;
  exerciseName: string;
  type: ExerciseType;
  records: { metric: ExerciseMetric; value: number; before: number | null }[];
}

/**
 * What a workout reached, leading its summary: how many records it set, in brass (each exercise's
 * own are in its row under Exercises). Without any, how it compares with last time takes their
 * place, in plain ink.
 */
export function WorkoutResults({
  records,
  versus,
  last,
  settings,
}: {
  records: readonly ExerciseRecords[];
  versus: VersusLastTime | null;
  last: { title: string; startedAt: string } | null;
  settings: Settings;
}) {
  const styles = useStyles(sheet);
  const count = records.reduce((sum, group) => sum + group.records.length, 0);
  if (!count) {
    return versus ? <VersusCard versus={versus} last={last} settings={settings} /> : null;
  }
  const exercises = records.filter((group) => group.records.length > 0).length;
  const text = `${count} ${count === 1 ? "record" : "records"} · ${exercises} ${exercises === 1 ? "exercise" : "exercises"}`;
  return (
    <View
      accessible
      accessibilityLabel={`${count} new ${count === 1 ? "record" : "records"}, ${exercises === 1 ? "in 1 exercise" : `across ${exercises} exercises`}`}
      style={styles.recordsLead}
    >
      <RecordMark />
      <Text style={[styles.label, styles.record]}>{text}</Text>
    </View>
  );
}

/**
 * Without records: how many exercises went up on the last time each was done, the volume change
 * since the routine's last session, and what went up. In plain ink; records alone are brass.
 */
function VersusCard({
  versus,
  last,
  settings,
}: {
  versus: VersusLastTime;
  last: { title: string; startedAt: string } | null;
  settings: Settings;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const unit = settings.weightUnit;
  const up = versus.up.length;
  const matched = !up && !versus.down.length && versus.same.length > 0;
  const percent = versus.volume?.percent;
  const volume =
    percent === undefined
      ? null
      : `volume ${percent > 0 ? "+" : percent < 0 ? "−" : "±"}${Math.abs(percent)}%`;
  const since =
    last && versus.volume ? `${last.title} · ${shortDay(Date.parse(last.startedAt))}` : null;
  const heading = matched
    ? "Matched last time"
    : `${up === 1 ? "Exercise" : "Exercises"} up on last time`;
  const names = (list: ExerciseChange[]) => list.map((change) => change.exerciseName).join(", ");
  return (
    <View style={styles.group}>
      <View style={styles.card}>
        <View
          accessible
          accessibilityLabel={[
            matched ? "Matched last time" : `${up} ${heading.toLowerCase()}`,
            volume && since ? `${volume} on ${since}` : volume,
          ]
            .filter(Boolean)
            .join(", ")}
          style={styles.lead}
        >
          <Text style={styles.leadNumber}>{matched ? "±0" : up}</Text>
          <View style={styles.leadKey}>
            <Text style={[styles.label, styles.strong]}>{heading}</Text>
            {(since || volume) && (
              <Text style={styles.label}>{[since, volume].filter(Boolean).join(" · ")}</Text>
            )}
          </View>
        </View>
        {versus.up.map((change) => {
          const [now, nowUnit] = metricParts(change.metric, change.now, unit, settings);
          const was = metricParts(change.metric, change.before, unit, settings)
            .filter(Boolean)
            .join(" ");
          const [gain, gainUnit] = increase(change, unit, settings);
          const name = recordName(change.metric, change.type as ExerciseType);
          return (
            <View
              key={change.exerciseId}
              accessible
              accessibilityLabel={`${change.exerciseName}, ${name} up ${[gain, gainUnit].filter(Boolean).join(" ")}, ${[now, nowUnit].filter(Boolean).join(" ")}, was ${was}`}
              style={[styles.row, styles.divider]}
            >
              <ArrowIcon direction="up" color={c.fg} size={14} strokeWidth={2.6} />
              <View style={styles.rowMain}>
                <Text style={styles.rowTitle} numberOfLines={1}>
                  {change.exerciseName}
                </Text>
                <Text style={styles.rowDetail} numberOfLines={1}>
                  {name} · <Text style={styles.was}>was {was}</Text>
                </Text>
              </View>
              <Text style={styles.rowNumber}>
                +{gain}
                {gainUnit ? <Text style={styles.unit}> {gainUnit}</Text> : null}
              </Text>
            </View>
          );
        })}
        {(versus.same.length > 0 || versus.down.length > 0) && (
          <View style={styles.versusTail}>
            {versus.same.length > 0 && (
              <Text style={styles.tailText}>
                Same as last time · <Text style={styles.tailNames}>{names(versus.same)}</Text>
              </Text>
            )}
            {versus.down.length > 0 && (
              <Text style={styles.tailText}>
                Below last time · <Text style={styles.tailNames}>{names(versus.down)}</Text>
              </Text>
            )}
          </View>
        )}
      </View>
      <Text style={styles.footnote}>
        No records this time. Each exercise is compared with the last time you did it.
      </Text>
    </View>
  );
}

/** How much an exercise went up, in its measure's unit. */
function increase(change: ExerciseChange, unit: WeightUnit, settings: Settings) {
  return metricParts(change.metric, change.now - change.before, unit, settings);
}

/** A record in a few words, value first: "95 kg heaviest", "120.3 kg e1RM", "15 reps in a set". */
function recordPhrase(
  metric: ExerciseMetric,
  value: number,
  exerciseType: ExerciseType,
  settings: Settings,
) {
  const amount = metricLabel(metric, value, settings.weightUnit, settings);
  switch (metric) {
    case "heaviest":
      return `${amount} ${exerciseType === "weighted_bodyweight" ? "added" : "heaviest"}`;
    case "oneRepMax":
      return `${amount} e1RM`;
    case "bestSetVolume":
      return `${amount} set volume`;
    case "sessionVolume":
      return `${amount} session volume`;
    case "mostReps":
      return `${amount} in a set`;
    case "sessionReps":
      return `${amount} total`;
    case "longestDuration":
    case "longestDistance":
      return `${amount} longest`;
  }
}

/** An exercise's records in headline order. */
const inHeadlineOrder = (records: ExerciseRecords["records"]) =>
  [...records].sort(
    (a, b) => RECORD_HEADLINE.indexOf(a.metric) - RECORD_HEADLINE.indexOf(b.metric),
  );

/**
 * Each exercise done, with its sets as a barcode in front of last time's, and a key under them. An
 * exercise that set records says so in a brass line under it ("95 kg heaviest · 120.3 kg e1RM ·
 * +2"); tapping it lists each record with what it beat.
 */
export function ExercisesCompared({
  exercises,
  bars,
  best,
  records = [],
  places,
  settings,
}: {
  exercises: ReturnType<typeof loggedExercises>;
  bars: ReadonlyMap<string, BarcodeSet[]>;
  best: BestSet | null;
  records?: readonly ExerciseRecords[];
  /** Where each exercise's records show, by exercise id (see recordPlaces). */
  places?: ReadonlyMap<string, RecordPlace>;
  settings: Settings;
}) {
  const styles = useStyles(sheet);
  const unit = settings.weightUnit;
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const sets = (n: number) => `${n} ${n === 1 ? "set" : "sets"}`;
  // An exercise done twice shows its records once: on the entry holding its leading record's set
  // (see recordPlaces), else on the first entry whose sets hold a record, else on its first entry.
  const recordsOf = new Map<string, ExerciseRecords>();
  for (const group of records) {
    if (!group.records.length) continue;
    const entries = exercises.filter((exercise) => exercise.exerciseId === group.exerciseId);
    const placed = places?.get(group.exerciseId)?.entryId;
    const holder =
      entries.find((exercise) => exercise.id === placed) ??
      entries.find((exercise) => bars.get(exercise.id)?.some((bar) => bar.record)) ??
      entries[0];
    if (holder) recordsOf.set(holder.id, group);
  }
  return (
    <>
      <Group
        label={`Exercises · ${exercises.length}`}
        aside="This time vs last"
        style={styles.flatGroup}
      >
        {exercises.map((exercise, i) => {
          const marks = bars.get(exercise.id) ?? [];
          const group = recordsOf.get(exercise.id);
          const held = group ? inHeadlineOrder(group.records) : [];
          const holdsRecord = held.length > 0 || marks.some((bar) => bar.record);
          const bestHere = best?.entryId === exercise.id ? best : null;
          const detail = [
            exercise.otherSets > 0 && sets(exercise.otherSets),
            exercise.warmups > 0 &&
              `${exercise.warmups} ${exercise.warmups === 1 ? "warm-up" : "warm-ups"}`,
            exercise.seconds !== null &&
              (exercise.partialTime
                ? `${durationLabel(exercise.seconds)} recorded (partial)`
                : durationLabel(exercise.seconds)),
            bestHere && `best ${weightValue(bestHere.weightKg, unit)} ${unit} × ${bestHere.reps}`,
          ]
            .filter(Boolean)
            .join(" · ");
          const type = group?.type ?? "weight_reps";
          const phrase = (record: (typeof held)[number]) =>
            recordPhrase(record.metric, record.value, type, settings);
          const line = [...held.slice(0, 2).map(phrase), held.length > 2 && `+${held.length - 2}`]
            .filter(Boolean)
            .join(" · ");
          const was = (record: (typeof held)[number]) =>
            record.before === null
              ? "first time"
              : `was ${metricLabel(record.metric, record.before, unit, settings)}`;
          // The set the estimate came from, which may be in another entry of the same exercise.
          const estimate = group ? places?.get(group.exerciseId)?.oneRepMaxFrom : null;
          const from = (record: (typeof held)[number]) =>
            record.metric === "oneRepMax" && estimate
              ? `from ${weightValue(estimate.weightKg, unit)} ${unit} × ${estimate.reps}`
              : null;
          const spoken = held.length
            ? `${held.length} ${held.length === 1 ? "record" : "records"}: ${held
                .map(
                  (record) =>
                    `${[recordName(record.metric, type), metricLabel(record.metric, record.value, unit, settings), from(record)].filter(Boolean).join(" ")}, ${was(record)}`,
                )
                .join("; ")}`
            : holdsRecord
              ? "record"
              : null;
          const expanded = open.has(exercise.id);
          const row = (
            <View style={[styles.row, styles.rowTop]}>
              <View style={styles.rowMain}>
                <View style={styles.nameLine}>
                  <Text style={[styles.rowTitle, styles.shrink]} numberOfLines={1}>
                    {exercise.name}
                  </Text>
                  {holdsRecord && !held.length && <RecordMark small />}
                </View>
                <Text style={styles.rowDetail} numberOfLines={1}>
                  {detail}
                </Text>
                {held.length > 0 && (
                  <View style={styles.recordLine}>
                    <RecordMark small />
                    <Text style={[styles.rowDetail, styles.recordText]} numberOfLines={1}>
                      {line}
                    </Text>
                  </View>
                )}
              </View>
              <SetBarcode exercises={[marks]} variant="compare" />
            </View>
          );
          const label = [exercise.name, spoken, detail].filter(Boolean).join(", ");
          return (
            <View key={exercise.id} style={i > 0 && styles.divider}>
              {held.length ? (
                <Tap
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  accessibilityState={{ expanded }}
                  accessibilityHint={
                    expanded ? "Hides what each record beat" : "Shows what each record beat"
                  }
                  scaleTo={0.99}
                  onPress={() =>
                    setOpen((current) => {
                      const next = new Set(current);
                      if (!next.delete(exercise.id)) next.add(exercise.id);
                      return next;
                    })
                  }
                >
                  {row}
                </Tap>
              ) : (
                <View accessible accessibilityLabel={label}>
                  {row}
                </View>
              )}
              {expanded && (
                <View
                  style={styles.records}
                  importantForAccessibility="no-hide-descendants"
                  accessibilityElementsHidden
                >
                  {held.map((record) => (
                    <View key={record.metric} style={styles.recordRow}>
                      <Text style={styles.recordName} numberOfLines={2}>
                        {[recordName(record.metric, type), from(record)]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                      <Text style={[styles.recordValue, styles.record]}>
                        {metricLabel(record.metric, record.value, unit, settings)}
                      </Text>
                      <Text style={styles.recordWas}>{was(record)}</Text>
                    </View>
                  ))}
                </View>
              )}
            </View>
          );
        })}
      </Group>
      <View style={styles.legend}>
        <LegendItem kind="now" label="This time" />
        <LegendItem kind="last" label="Last time" />
        <LegendItem kind="record" label="Record" />
      </View>
    </>
  );
}

/** One swatch of the barcode key. */
function LegendItem({ kind, label }: { kind: "now" | "last" | "record"; label: string }) {
  const styles = useStyles(sheet);
  return (
    <View style={styles.legendItem}>
      <View
        style={[
          styles.swatch,
          kind === "now"
            ? styles.swatchNow
            : kind === "last"
              ? styles.swatchLast
              : styles.swatchRecord,
        ]}
      />
      <Text style={styles.footnoteText}>{label}</Text>
    </View>
  );
}

const sheet = themedStyles((c) => ({
  label: { ...type.label, color: c.fg3 },
  strong: { color: c.fg },
  record: { color: c.record },
  group: { marginHorizontal: 14, marginBottom: 22 },
  flatGroup: { marginBottom: 0 },
  card: {
    backgroundColor: c.s1,
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: radius.card,
    overflow: "hidden",
  },
  lead: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 14,
    paddingTop: space.lg,
    paddingBottom: space.md,
    paddingHorizontal: space.lg,
  },
  leadNumber: { ...numeral(64), color: c.fg },
  leadKey: { flex: 1, minWidth: 0, gap: 6, paddingBottom: 6 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: 58,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
  },
  divider: { borderTopWidth: 1, borderTopColor: c.line },
  rowTop: { alignItems: "center" },
  recordsLead: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    marginHorizontal: 20,
    marginTop: -6,
    marginBottom: 18,
  },
  recordLine: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
  recordText: { marginTop: 0, color: c.record, flexShrink: 1 },
  records: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: 6 },
  recordRow: { flexDirection: "row", alignItems: "baseline", gap: space.sm },
  recordName: { ...type.meta, color: c.fg2, flex: 1 },
  recordValue: { ...type.value },
  recordWas: { ...type.meta, color: c.fg3, minWidth: 92, textAlign: "right" },
  rowMain: { flex: 1, minWidth: 0 },
  nameLine: { flexDirection: "row", alignItems: "center", gap: space.sm },
  shrink: { flexShrink: 1 },
  rowTitle: { ...type.rowTitle, color: c.fg },
  rowDetail: { ...type.meta, color: c.fg3, marginTop: 4 },
  was: { color: c.fg2 },
  rowNumber: { ...numeral(24), color: c.fg, textAlign: "right" },
  unit: { ...type.unit, color: c.fg3 },
  versusTail: {
    gap: 2,
    paddingTop: space.md,
    paddingBottom: 14,
    paddingHorizontal: space.lg,
    borderTopWidth: 1,
    borderTopColor: c.line,
  },
  tailText: { ...type.meta, lineHeight: 17, color: c.fg3 },
  tailNames: { color: c.fg2 },
  footnote: { ...type.caption, fontSize: 12, color: c.fg3, paddingTop: 9, paddingHorizontal: 6 },
  footnoteText: { ...type.caption, fontSize: 12, color: c.fg3 },
  legend: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 14,
    rowGap: 6,
    paddingTop: 9,
    paddingBottom: 22,
    paddingHorizontal: 20,
  },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 6 },
  swatch: { width: 6, height: 12, borderTopLeftRadius: 1.5, borderTopRightRadius: 1.5 },
  swatchNow: { backgroundColor: c.fg },
  swatchLast: { borderWidth: 1, borderBottomWidth: 0, borderColor: c.fg3 },
  swatchRecord: { backgroundColor: c.record },
}));
