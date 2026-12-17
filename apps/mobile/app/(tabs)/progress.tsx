import type { WeightUnit } from "@leve/core";
import { Link } from "expo-router";
import { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useAppData } from "../../src/data/app-data.tsx";
import { recordBodyweight } from "../../src/data/bodyweight.ts";
import { useProgress } from "../../src/data/queries.ts";
import { bodyweightEdited } from "../../src/health/health-state.ts";
import { muscleWeeks } from "../../src/model/muscle-weeks.ts";
import { mainLifts, recentRecords } from "../../src/model/progress.ts";
import { calendarDaysBetween } from "../../src/model/time.ts";
import { lastDoneLabel } from "../../src/model/train.ts";
import { numeral, space, type } from "../../src/theme.ts";
import { AboutSheet } from "../../src/ui/about-sheet.tsx";
import { BodyweightEditor } from "../../src/ui/bodyweight-editor.tsx";
import { metricLabel, metricParts } from "../../src/ui/exercise-metrics.ts";
import { shortDay, weightValue } from "../../src/ui/format.ts";
import { Group, InfoAside } from "../../src/ui/group.tsx";
import { ChevronIcon, PlusIcon } from "../../src/ui/icons.tsx";
import { MoreLink } from "../../src/ui/more-link.tsx";
import { MuscleCard } from "../../src/ui/muscle-map.tsx";
import { RecordRow } from "../../src/ui/record-row.tsx";
import { TabScreen } from "../../src/ui/screen.tsx";
import { Sparkline } from "../../src/ui/sparkline.tsx";
import { Tap } from "../../src/ui/tap.tsx";
import { themedStyles, useColors, useStyles } from "../../src/ui/themed.ts";
import { useToday } from "../../src/ui/use-now.ts";
import { WeeklySets } from "../../src/ui/weekly-sets.tsx";

const RECORDS_SHOWN = 5;
const LIFTS_SHOWN = 5;

/** What the ⓘ by Muscles says, with or without secondary muscles' half credit. */
export function musclesAbout(secondaries: boolean): string[] {
  return [
    "The figure and the list show each muscle's sets or volume over the period you pick. The list shows the top five, plus any cardio, full-body or other sets, which the figure can't show. Tap a muscle on the figure for its own figures.",
    secondaries
      ? "A set counts in full toward its exercise's primary muscles and half toward its secondary ones. Untick Count secondary muscles to count primary muscles only."
      : "A set counts toward its exercise's primary muscles only. Tick Count secondary muscles to give secondary ones half.",
    "A picked muscle's readout opens the exercises its sets came from.",
  ];
}

/**
 * Progress: the muscles trained, the weekly sets, the latest records and the most trained lifts'
 * trends, each list ending in a way to see the rest, then bodyweight. The week itself is in the
 * bar over the tabs.
 */
export default function ProgressScreen() {
  const { settings, index, muscleTargets, measurements, catalog } = useProgress();
  const styles = useStyles(sheet);
  const unit = settings.weightUnit;
  // Muscles and lifts change with the day, not the minute: this renders again only when it turns.
  const today = useToday();
  const allRecords = useMemo(
    () => recentRecords(index).filter((record) => index.byExercise.has(record.exerciseId)),
    [index],
  );
  const records = allRecords.slice(0, RECORDS_SHOWN);
  const lifts = useMemo(() => mainLifts(index, today, LIFTS_SHOWN), [index, today]);
  // The user's own exercises still in use: archived ones are left out of the count.
  const own = useMemo(
    () => catalog.filter((exercise) => exercise.custom && !exercise.archived).length,
    [catalog],
  );
  // Whether secondary muscles get their half credit on the muscle card, for this visit.
  const [secondaries, setSecondaries] = useState(true);
  const [aboutMuscles, setAboutMuscles] = useState(false);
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
        action={
          <InfoAside
            aside={secondaries ? "By primary and secondary" : "By primary only"}
            about="About muscles"
            onPress={() => setAboutMuscles(true)}
          />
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
            return (
              <RecordRow
                key={`${record.workoutId}-${record.exerciseId}-${record.metric}`}
                record={record}
                history={history}
                unit={unit}
                settings={settings}
                divider={i > 0}
              />
            );
          })}
          {allRecords.length > records.length && (
            <MoreLink
              href="/records"
              label="All records"
              count={allRecords.length}
              accessibilityLabel={`All ${allRecords.length} records`}
            />
          )}
        </Group>
      )}

      {lifts.length > 0 && (
        <Group label="Most trained" aside="Last 3 months" style={styles.group}>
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
          <MoreLink
            href="/exercises"
            label="All exercises"
            count={index.exercises.length}
            accessibilityLabel={`All exercises. ${index.exercises.length} done${own ? `, ${own} of your own` : ""}.`}
          />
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
          // Most trained ends in All exercises; until there is a lift to show, this row leads there.
          exercisesRow={lifts.length === 0}
        />
      </Group>
      {aboutMuscles && (
        <AboutSheet
          title="Muscles"
          paragraphs={musclesAbout(secondaries)}
          onClose={() => setAboutMuscles(false)}
        />
      )}
    </TabScreen>
  );
}

/**
 * Bodyweight as a row that opens its page, the exercises done as another until Most trained has a
 * lift to show, and a quiet row at the foot that records bodyweight.
 */
function MoreRows({
  unit,
  today,
  measurements,
  exercisesDone,
  ownExercises,
  exercisesRow,
}: {
  unit: WeightUnit;
  today: number;
  measurements: readonly { at: number; kg: number }[];
  exercisesDone: number;
  ownExercises: number;
  exercisesRow: boolean;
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
      {exercisesRow && (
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
      )}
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
              const { id } = change((store) =>
                recordBodyweight(store, text, entryUnit, measuredAt),
              );
              bodyweightEdited({ recorded: id });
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
