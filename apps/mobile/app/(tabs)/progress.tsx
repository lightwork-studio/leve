import type { WeightUnit } from "@leve/core";
import { Link } from "expo-router";
import { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useAppData } from "../../src/data/app-data.tsx";
import { recordBodyweight } from "../../src/data/bodyweight.ts";
import { useProgress } from "../../src/data/queries.ts";
import { muscleWeeks } from "../../src/model/muscle-weeks.ts";
import { mainLifts, recentRecords } from "../../src/model/progress.ts";
import { calendarDaysBetween } from "../../src/model/time.ts";
import { lastDoneLabel } from "../../src/model/train.ts";
import { numeral, space, type } from "../../src/theme.ts";
import { BodyweightEditor } from "../../src/ui/bodyweight-editor.tsx";
import { metricLabel, metricParts, recordName } from "../../src/ui/exercise-metrics.ts";
import { shortDay, weightValue } from "../../src/ui/format.ts";
import { Group } from "../../src/ui/group.tsx";
import { ChevronIcon, PlusIcon } from "../../src/ui/icons.tsx";
import { MuscleCard } from "../../src/ui/muscle-map.tsx";
import { RecordMark } from "../../src/ui/record-mark.tsx";
import { TabScreen } from "../../src/ui/screen.tsx";
import { Sparkline } from "../../src/ui/sparkline.tsx";
import { Tap } from "../../src/ui/tap.tsx";
import { themedStyles, useColors, useStyles } from "../../src/ui/themed.ts";
import { useToday } from "../../src/ui/use-now.ts";
import { WeeklySets } from "../../src/ui/weekly-sets.tsx";

const RECORDS_SHOWN = 5;
const LIFTS_SHOWN = 5;

/**
 * Progress: the muscles trained, the latest records, the main lifts' trends, then bodyweight and
 * the list of every exercise. The week itself is in the bar over the tabs.
 */
export default function ProgressScreen() {
  const { settings, index, muscleTargets, measurements, catalog } = useProgress();
  const styles = useStyles(sheet);
  const c = useColors();
  const unit = settings.weightUnit;
  // Muscles and lifts change with the day, not the minute: this renders again only when it turns.
  const today = useToday();
  const records = useMemo(() => recentRecords(index, RECORDS_SHOWN), [index]);
  const lifts = useMemo(() => mainLifts(index, today, LIFTS_SHOWN), [index, today]);
  // The user's own exercises still in use: archived ones are left out of the count.
  const own = useMemo(
    () => catalog.filter((exercise) => exercise.custom && !exercise.archived).length,
    [catalog],
  );
  // Whether secondary muscles get their half credit on the muscle card, for this visit.
  const [secondaries, setSecondaries] = useState(true);
  const weekly = useMemo(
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

  return (
    <TabScreen hasTextInput>
      <Group
        label="Muscles"
        aside={secondaries ? "By primary and secondary" : "By primary only"}
        footnote={
          secondaries
            ? "Each set counts in full toward its exercise's primary muscles and half toward its secondary ones. Tap a muscle or a row."
            : "Each set counts in full toward its exercise's primary muscles only. Tap a muscle or a row."
        }
        style={styles.group}
      >
        <MuscleCard
          exercises={index.exercises}
          workouts={index.workouts}
          today={today}
          lookup={muscleTargets}
          unit={unit}
          secondaries={secondaries}
          onSecondariesChange={setSecondaries}
        />
      </Group>

      <WeeklySets data={weekly} secondaries={secondaries} today={today} />

      {records.length > 0 && (
        <Group label="Records" aside="Recent" style={styles.group}>
          {records.map((record, i) => {
            const history = index.byExercise.get(record.exerciseId);
            if (!history) return null;
            const [figure, figureUnit] = metricParts(record.metric, record.value, unit, settings);
            const what = recordName(record.metric, history.type);
            return (
              <Link
                key={`${record.workoutId}-${record.exerciseId}-${record.metric}`}
                href={{ pathname: "/exercise/[id]", params: { id: record.exerciseId } }}
                asChild
              >
                <Tap
                  accessibilityRole="link"
                  accessibilityLabel={`Record: ${history.name}, ${what} ${metricLabel(record.metric, record.value, unit, settings)}, ${shortDay(record.time)}`}
                  scaleTo={0.98}
                  style={StyleSheet.flatten([styles.row, i > 0 && styles.divider])}
                >
                  <RecordMark />
                  <View style={styles.rowMain}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {history.name}
                    </Text>
                    <Text style={styles.rowDetail} numberOfLines={1}>
                      {what} · {shortDay(record.time)}
                    </Text>
                  </View>
                  <Text style={styles.rowNumber}>
                    {figure}
                    {figureUnit ? <Text style={styles.unit}> {figureUnit}</Text> : null}
                  </Text>
                  <ChevronIcon color={c.fg3} size={16} strokeWidth={2} />
                </Tap>
              </Link>
            );
          })}
        </Group>
      )}

      {lifts.length > 0 && (
        <Group label="Main lifts" aside="Latest sessions" style={styles.group}>
          {lifts.map((lift, i) => {
            const { history, metric } = lift;
            const [figure] = metricParts(metric, lift.latest, unit, settings);
            const [step, stepUnit] = metricParts(metric, Math.abs(lift.change), unit, settings);
            const latest = history.sessions[0];
            return (
              <Link
                key={history.exerciseId}
                href={{ pathname: "/exercise/[id]", params: { id: history.exerciseId } }}
                asChild
              >
                <Tap
                  accessibilityRole="link"
                  accessibilityLabel={`${history.name}: latest ${metricLabel(metric, lift.latest, unit, settings)}, ${lift.change >= 0 ? "up" : "down"} ${metricLabel(metric, Math.abs(lift.change), unit, settings)}`}
                  scaleTo={0.98}
                  style={StyleSheet.flatten([styles.row, i > 0 && styles.divider])}
                >
                  <View style={styles.rowMain}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {history.name}
                    </Text>
                    <Text style={styles.rowDetail} numberOfLines={1}>
                      {latest ? shortDay(latest.time) : ""} · {history.sessions.length}{" "}
                      {history.sessions.length === 1 ? "session" : "sessions"}
                    </Text>
                  </View>
                  <Sparkline values={lift.values} />
                  <View style={styles.liftValue}>
                    <Text style={styles.rowNumber}>{figure}</Text>
                    <Text style={styles.rowDetail}>
                      {lift.change >= 0 ? "+" : "−"}
                      {step}
                      {stepUnit ? ` ${stepUnit}` : ""}
                    </Text>
                  </View>
                </Tap>
              </Link>
            );
          })}
        </Group>
      )}

      <Group style={styles.group}>
        <MoreRows
          key={unit}
          unit={unit}
          today={today}
          measurements={measurements}
          exercisesDone={index.exercises.length}
          ownExercises={own}
        />
      </Group>
    </TabScreen>
  );
}

/**
 * Bodyweight and the exercises done, each a row that opens its page, and a quiet row at the foot
 * that records bodyweight.
 */
function MoreRows({
  unit,
  today,
  measurements,
  exercisesDone,
  ownExercises,
}: {
  unit: WeightUnit;
  today: number;
  measurements: readonly { at: number; kg: number }[];
  exercisesDone: number;
  ownExercises: number;
}) {
  const { change } = useAppData();
  const styles = useStyles(sheet);
  const c = useColors();
  const [entryUnit, setEntryUnit] = useState<WeightUnit | null>(null);
  const latest = measurements.at(-1);
  const when = latest
    ? lastDoneLabel(Math.max(0, calendarDaysBetween(latest.at, today))).toLowerCase()
    : "";
  const exercises = `${exercisesDone} done${ownExercises ? ` · ${ownExercises} of your own` : ""}`;
  return (
    <View>
      <Link href="/bodyweight" asChild>
        <Tap
          accessibilityRole="link"
          accessibilityLabel={
            latest
              ? `Bodyweight history. Latest ${weightValue(latest.kg, unit)} ${unit}, ${when}.`
              : "Bodyweight history. No bodyweight recorded."
          }
          scaleTo={0.98}
          style={styles.row}
        >
          <View style={styles.rowMain}>
            <Text style={styles.rowTitle}>Bodyweight</Text>
            <Text style={styles.rowDetail} numberOfLines={1}>
              {latest ? `${weightValue(latest.kg, unit)} ${unit} · ${when}` : "None yet"}
            </Text>
          </View>
          <ChevronIcon color={c.fg3} size={16} strokeWidth={2} />
        </Tap>
      </Link>
      <Link href="/exercises" asChild>
        <Tap
          accessibilityRole="link"
          accessibilityLabel={`All exercises. ${exercises.replace(" · ", ", ")}.`}
          scaleTo={0.98}
          style={StyleSheet.flatten([styles.row, styles.divider])}
        >
          <View style={styles.rowMain}>
            <Text style={styles.rowTitle}>Exercises</Text>
            <Text style={styles.rowDetail} numberOfLines={1}>
              {exercises}
            </Text>
          </View>
          <ChevronIcon color={c.fg3} size={16} strokeWidth={2} />
        </Tap>
      </Link>
      <Tap
        accessibilityRole="button"
        onPress={() => setEntryUnit(unit)}
        disabled={entryUnit !== null}
        scaleTo={0.98}
        style={styles.record}
      >
        <PlusIcon color={c.fg2} size={15} strokeWidth={2} />
        <Text style={styles.recordText}>Record bodyweight</Text>
      </Tap>
      {entryUnit !== null && (
        <View style={styles.editor}>
          <BodyweightEditor
            label="Today's bodyweight"
            unit={entryUnit}
            onCancel={() => setEntryUnit(null)}
            onSave={(text, measuredAt) => {
              change((store) => recordBodyweight(store, text, entryUnit, measuredAt));
              setEntryUnit(null);
            }}
          />
        </View>
      )}
    </View>
  );
}

const sheet = themedStyles((c) => ({
  // Groups sit 14 points from the screen's edge, like everywhere else.
  group: { marginHorizontal: -2, marginBottom: 0 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: 58,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
  },
  divider: { borderTopWidth: 1, borderTopColor: c.line },
  rowMain: { flex: 1, minWidth: 0 },
  rowTitle: { ...type.rowTitle, color: c.fg },
  rowDetail: { ...type.meta, color: c.fg3, marginTop: 4 },
  rowNumber: { ...numeral(24), color: c.fg, textAlign: "right" },
  unit: { ...type.unit, color: c.fg3 },
  liftValue: { minWidth: 66, alignItems: "flex-end" },
  record: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    minHeight: 46,
    borderTopWidth: 1,
    borderTopColor: c.line,
  },
  recordText: { ...type.action, letterSpacing: 1.47, color: c.fg2 },
  editor: { padding: space.lg, borderTopWidth: 1, borderTopColor: c.line },
}));
