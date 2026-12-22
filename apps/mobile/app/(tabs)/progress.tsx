import type { WeightUnit } from "@leve/core";
import { Link } from "expo-router";
import { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useAppData } from "../../src/data/app-data.tsx";
import { recordBodyweight } from "../../src/data/bodyweight.ts";
import { useProgress } from "../../src/data/queries.ts";
import { bodyweightEdited } from "../../src/health/health-state.ts";
import { weeklySpan } from "../../src/model/muscle-weeks.ts";
import { recentRecords } from "../../src/model/progress.ts";
import {
  recordedLifts,
  type SpanBodyweight,
  spanBodyweight,
  spanLifts,
} from "../../src/model/progress-span.ts";
import { calendarDaysBetween } from "../../src/model/time.ts";
import { lastDoneLabel } from "../../src/model/train.ts";
import { numeral, space, type } from "../../src/theme.ts";
import { AboutSheet } from "../../src/ui/about-sheet.tsx";
import { BodyweightEditor } from "../../src/ui/bodyweight-editor.tsx";
import { metricLabel, metricParts } from "../../src/ui/exercise-metrics.ts";
import { spanAside, spanPhrase, weightValue } from "../../src/ui/format.ts";
import { Group, InfoAside } from "../../src/ui/group.tsx";
import { ChevronIcon, PlusIcon } from "../../src/ui/icons.tsx";
import { MoreLink } from "../../src/ui/more-link.tsx";
import { MuscleCard } from "../../src/ui/muscle-map.tsx";
import { TabScreen } from "../../src/ui/screen.tsx";
import { useShownSpan } from "../../src/ui/shown-week.ts";
import { SpanRecords } from "../../src/ui/span-records.tsx";
import { Sparkline } from "../../src/ui/sparkline.tsx";
import { Tap } from "../../src/ui/tap.tsx";
import { themedStyles, useColors, useStyles } from "../../src/ui/themed.ts";
import { useToday } from "../../src/ui/use-now.ts";
import { WeeklySets } from "../../src/ui/weekly-sets.tsx";
import { WrappedCard } from "../../src/ui/wrapped/wrapped-entry.tsx";

const LIFTS_SHOWN = 5;

/** What the ⓘ by Muscles says, with or without secondary muscles' half credit. */
export function musclesAbout(secondaries: boolean): string[] {
  return [
    "The figure and the list show each muscle's sets or volume over the time picked under the week bar. The list shows the top five, plus any cardio, full-body or other sets, which the figure can't show. Tap a muscle on the figure for its own figures.",
    secondaries
      ? "A set counts in full toward its exercise's primary muscles and half toward its secondary ones. Untick Count secondary muscles to count primary muscles only."
      : "A set counts toward its exercise's primary muscles only. Tick Count secondary muscles to give secondary ones half.",
    "A picked muscle's readout opens the exercises its sets came from.",
  ];
}

/**
 * Progress over one span, picked under the week bar and paged with it: the muscles trained, the
 * weekly sets against the span before, the records it brought and its most trained lifts, then
 * bodyweight. Every card covers the same time and says so in the same words.
 */
export default function ProgressScreen() {
  const { settings, index, muscleTargets, measurements, catalog } = useProgress();
  const styles = useStyles(sheet);
  const unit = settings.weightUnit;
  // Muscles and lifts change with the day, not the minute: this renders again only when it turns.
  const today = useToday();
  const records = useMemo(
    () => recentRecords(index).filter((record) => index.byExercise.has(record.exerciseId)),
    [index],
  );
  const { span, bounds } = useShownSpan(today, index.workouts[0]?.time, settings.firstWeekday);
  const aside = spanAside(bounds, span.label, today);
  const phrase = spanPhrase(bounds, span.label, today);
  const recorded = useMemo(() => recordedLifts(records, bounds), [records, bounds]);
  const lifts = useMemo(() => spanLifts(index, bounds, LIFTS_SHOWN), [index, bounds]);
  const trained = index.workouts.some((w) => w.time >= bounds.start && w.time < bounds.end);
  const bodyweight = useMemo(() => spanBodyweight(measurements, bounds), [measurements, bounds]);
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
      weeklySpan(
        index.exercises,
        index.workouts[0]?.time,
        bounds,
        settings.firstWeekday,
        muscleTargets,
        secondaries,
      ),
    [index, bounds, settings.firstWeekday, muscleTargets, secondaries],
  );

  return (
    <TabScreen hasTextInput spans>
      <WrappedCard today={today} />
      <Group
        label="Muscles"
        action={
          <InfoAside aside={aside} about="About muscles" onPress={() => setAboutMuscles(true)} />
        }
        style={styles.group}
      >
        <MuscleCard
          exercises={index.exercises}
          workouts={index.workouts}
          bounds={bounds}
          periodName={bounds.page > 0 ? aside : span.weeks === 1 ? "This week" : span.label}
          lookup={muscleTargets}
          unit={unit}
          secondaries={secondaries}
          onSecondariesChange={setSecondaries}
        />
      </Group>

      {index.exercises.length > 0 && (
        <WeeklySets
          data={weekly}
          aside={aside}
          phrase={phrase}
          past={bounds.page > 0}
          secondaries={secondaries}
          today={today}
        />
      )}

      {records.length > 0 && (
        <SpanRecords
          lifts={recorded}
          index={index}
          bounds={bounds}
          aside={aside}
          phrase={phrase}
          unit={unit}
          settings={settings}
        />
      )}

      {index.exercises.length > 0 && (
        <Group label="Most trained" aside={aside} style={styles.group}>
          {lifts.length === 0 && (
            <Text style={styles.empty}>
              {trained ? "No lifts to compare" : "Nothing trained"} {phrase}.
            </Text>
          )}
          {lifts.map((lift, i) => {
            const { history, metric } = lift;
            const [figure] = metricParts(metric, lift.latest, unit, settings);
            const { change, sinceLast } = lift;
            const [step, stepUnit] = metricParts(metric, Math.abs(change ?? 0), unit, settings);
            const sessions = `${lift.sessions} ${lift.sessions === 1 ? "session" : "sessions"}`;
            // A change too small to show reads as none.
            const level = change === 0 || step === "0";
            const spoken =
              change === null
                ? ""
                : level
                  ? `, level${sinceLast ? " with last time" : ""}`
                  : `, ${change > 0 ? "up" : "down"} ${metricLabel(metric, Math.abs(change), unit, settings)}${sinceLast ? " on last time" : ""}`;
            return (
              <Link
                key={history.exerciseId}
                href={{ pathname: "/exercise/[id]", params: { id: history.exerciseId } }}
                asChild
              >
                <Tap
                  accessibilityRole="link"
                  accessibilityLabel={`${history.name}: ${sessions} ${phrase}, latest ${metricLabel(metric, lift.latest, unit, settings)}${spoken}`}
                  scaleTo={0.98}
                  style={StyleSheet.flatten([styles.row, i > 0 && styles.divider])}
                >
                  <View style={styles.rowMain}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {history.name}
                    </Text>
                    <Text style={styles.rowDetail} numberOfLines={1}>
                      {sessions}
                      {sinceLast && change !== null ? " · vs last time" : ""}
                    </Text>
                  </View>
                  {!sinceLast && <Sparkline values={lift.values} />}
                  <View style={styles.liftValue}>
                    <Text style={styles.rowNumber}>{figure}</Text>
                    {change !== null && (
                      <Text style={styles.rowDetail}>
                        {level ? "±" : change > 0 ? "+" : "−"}
                        {step}
                        {stepUnit ? ` ${stepUnit}` : ""}
                      </Text>
                    )}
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
          bodyweight={bodyweight}
          recorded={measurements.length > 0}
          phrase={phrase}
          exercisesDone={index.exercises.length}
          ownExercises={own}
          // Most trained ends in All exercises; until anything has been done, this row leads there.
          exercisesRow={index.exercises.length === 0}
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
 * Bodyweight as a row that opens its page, the exercises done as another until Most trained is
 * there, and a quiet row at the foot that records bodyweight.
 */
function MoreRows({
  unit,
  today,
  bodyweight,
  recorded,
  phrase,
  exercisesDone,
  ownExercises,
  exercisesRow,
}: {
  unit: WeightUnit;
  today: number;
  bodyweight: SpanBodyweight | null;
  /** Whether any bodyweight is recorded, in the span shown or not. */
  recorded: boolean;
  /** The span in a sentence: "in the last 4 weeks". */
  phrase: string;
  exercisesDone: number;
  ownExercises: number;
  exercisesRow: boolean;
}) {
  const { change: changeData } = useAppData();
  const styles = useStyles(sheet);
  const c = useColors();
  const [entryUnit, setEntryUnit] = useState<WeightUnit | null>(null);
  const weighed = bodyweight && `${weightValue(bodyweight.latest.kg, unit)} ${unit}`;
  const change = weightValue(Math.abs(bodyweight?.change ?? 0), unit);
  let detail = recorded ? "None by then" : "None yet";
  let spoken = recorded ? "None recorded by then." : "No bodyweight recorded.";
  if (bodyweight && bodyweight.change === null) {
    const days = Math.max(0, calendarDaysBetween(bodyweight.latest.at, today));
    const when = lastDoneLabel(days).toLowerCase();
    detail = `${weighed} · ${when}`;
    spoken = `Latest ${weighed}, ${when}.`;
  } else if (bodyweight?.change && change !== weightValue(0, unit)) {
    const step = `${change} ${unit}`;
    detail = `${weighed} · ${bodyweight.change > 0 ? "+" : "−"}${step} ${phrase}`;
    spoken = `Latest ${weighed}, ${bodyweight.change > 0 ? "up" : "down"} ${step} ${phrase}.`;
  } else if (bodyweight) {
    detail = `${weighed} · no change ${phrase}`;
    spoken = `Latest ${weighed}, no change ${phrase}.`;
  }
  const exercises = `${exercisesDone} done${ownExercises ? ` · ${ownExercises} of your own` : ""}`;
  return (
    <View>
      <Link href="/bodyweight" asChild>
        <Tap
          accessibilityRole="link"
          accessibilityLabel={`Bodyweight history. ${spoken}`}
          scaleTo={0.98}
          style={styles.row}
        >
          <View style={styles.rowMain}>
            <Text style={styles.rowTitle}>Bodyweight</Text>
            <Text style={styles.rowDetail} numberOfLines={1}>
              {detail}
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
              const { id } = changeData((store) =>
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
  empty: { ...type.body, fontSize: 14, color: c.fg3, padding: space.lg },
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
