import { jsonEqual } from "@leve/contract";
import type { EffortScale, ExerciseType } from "@leve/core";
import { Link, router, useLocalSearchParams } from "expo-router";
import { Fragment, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppData } from "../../src/data/app-data.tsx";
import { notesWrittenIn } from "../../src/data/exercise-notes.ts";
import { useWorkoutDetail, useWorkoutRecords } from "../../src/data/queries.ts";
import { workoutJournalData } from "../../src/data/read.ts";
import { discardWorkout } from "../../src/data/workout-actions.ts";
import { deletedWorkoutReview, workoutDeletionSnapshot } from "../../src/data/workout-review.ts";
import type { ExerciseMetric, WorkoutRecord } from "../../src/model/progress.ts";
import {
  roundRestIndex,
  type SupersetPlace,
  supersetCards,
  supersetLabels,
} from "../../src/model/supersets.ts";
import type { ExerciseNote, WithId, WorkoutEntry, WorkoutSet } from "../../src/model/types.ts";
import { font, radius, space, touch, type } from "../../src/theme.ts";
import { useAboveModal } from "../../src/ui/above-modal.ts";
import { ActionSheet, useConfirmation } from "../../src/ui/action-sheet.tsx";
import { AddPastExercises, AddPastSets } from "../../src/ui/add-past-exercises.tsx";
import { ExerciseCardNotes } from "../../src/ui/exercise-card-notes.tsx";
import { metricParts, recordName } from "../../src/ui/exercise-metrics.ts";
import { FieldError } from "../../src/ui/field.tsx";
import {
  type DistancePreferences,
  dayLabel,
  readoutMinutes,
  readoutWeight,
  timeLabel,
  workoutEffort,
  workoutMinutesLabel,
} from "../../src/ui/format.ts";
import { PlusIcon } from "../../src/ui/icons.tsx";
import { KeyboardRoom } from "../../src/ui/keyboard-room.tsx";
import { MuscleStrip } from "../../src/ui/muscle-strip.tsx";
import { type MenuItem, MoreButton } from "../../src/ui/popover-menu.tsx";
import { Readouts } from "../../src/ui/readout.tsx";
import { RecordMark } from "../../src/ui/record-mark.tsx";
import { BackButton } from "../../src/ui/screen.tsx";
import { SetTable } from "../../src/ui/set-table.tsx";
import { Tap } from "../../src/ui/tap.tsx";
import { themedStyles, useColors, useStyles } from "../../src/ui/themed.ts";
import { clock } from "../../src/ui/use-ticker.ts";
import { WorkoutDetailsEditor } from "../../src/ui/workout-details-editor.tsx";
import { WorkoutNotesPanel } from "../../src/ui/workout-notes-panel.tsx";

type Unit = "kg" | "lbs";

export default function WorkoutDetailScreen() {
  // `back` names the screen it was opened from, for the back button.
  const {
    id,
    back: backTo,
    fromExercise,
  } = useLocalSearchParams<{
    id: string;
    back?: string;
    fromExercise?: string;
  }>();
  const aboveModal = useAboveModal();
  const data = useWorkoutDetail(id);
  const insets = useSafeAreaInsets();
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  // The exercise sets are being added to, and the sets it had, as they were when that opened.
  const [addingSets, setAddingSets] = useState<{
    entry: WithId<WorkoutEntry>;
    sets: WithId<WorkoutSet>[];
  } | null>(null);
  const [problem, setProblem] = useState("");
  const { change, store } = useAppData();
  // Read with the workout's data, so a new or deleted note shows on the next render.
  const writtenNotes = notesWrittenIn(store, id);
  const journal = workoutJournalData(store, id);
  // What the workout held when deleting it was asked: it is deleted only if nothing changed since.
  const deletionReview = useRef<ReturnType<typeof workoutDeletionSnapshot>>(null);
  const styles = useStyles(sheet);
  const c = useColors();
  // Records are judged among finished workouts, so they show only once this one has ended.
  const { records, firsts } = useWorkoutRecords(id, !!data?.tree.workout.content.endedAt);
  const held = useMemo(() => recordsBy(records), [records]);

  const backLabel = fromExercise
    ? backTo || "Exercise"
    : (router.canGoBack() && backTo) || "History";
  const back = () => {
    if (router.canGoBack()) return router.back();
    if (fromExercise)
      return router.replace({ pathname: "/exercise/[id]", params: { id: fromExercise } });
    router.replace("/history");
  };
  const unit = data?.settings.weightUnit ?? "kg";
  const effort = data && workoutEffort(data.summary, unit);
  const ended = data?.tree.workout.content.endedAt;
  const unknownTargets = !!(
    data?.tree.workout.content.routineId && !data.tree.workout.content.initialPlan
  );
  const visibleEntries = data?.tree.entries.filter((item) => ended || item.sets.length > 0) ?? [];
  const groupIds = visibleEntries.map(({ entry }) => entry.content.supersetId);
  const groups = supersetLabels(groupIds);
  const cards = supersetCards(groupIds);
  // An exercise logged twice lists its records once, on its first card.
  const recordsShownOn = new Map<string, string>();
  for (const { entry } of visibleEntries) {
    if (!recordsShownOn.has(entry.content.exerciseId))
      recordsShownOn.set(entry.content.exerciseId, entry.id);
  }
  const recordCount = ended ? records.length : 0;
  const time = data && readoutMinutes(data.summary.durationMinutes);
  const started = data ? new Date(data.summary.startedAt) : null;
  const logged = !!data?.tree.entries.some(({ sets }) =>
    sets.some(({ content }) => content.completedAt !== null),
  );
  const setCount = data?.tree.entries.reduce((sum, { sets }) => sum + sets.length, 0) ?? 0;
  const removal = useConfirmation(
    () => {
      try {
        change((store) => {
          if (
            !deletionReview.current ||
            !jsonEqual(deletionReview.current, workoutDeletionSnapshot(store, id))
          )
            throw Error("The workout changed. Look it over and review it again before deleting.");
          discardWorkout(store, id);
        });
        back();
      } catch (error) {
        setProblem((error as Error).message);
      }
    },
    false,
    () => {
      deletionReview.current = workoutDeletionSnapshot(store, id);
    },
  );
  // A workout deleted on another device is reviewed instead (save a copy or accept the deletion).
  const deletedElsewhere = !!deletedWorkoutReview(store, id);
  const menu: MenuItem[] = [
    { label: "Edit name and duration", onPress: () => setEditing(true) },
    {
      label: "Workout notes",
      onPress: () =>
        router.push({ pathname: "/workout/notes/[id]", params: { id, ...aboveModal } }),
    },
    ...(logged
      ? [
          {
            label: "Save as routine",
            onPress: () =>
              router.push({ pathname: "/routine/new", params: { fromWorkout: id, ...aboveModal } }),
          },
        ]
      : []),
    { label: "Add exercise", onPress: () => setAdding(true) },
    ...(deletedElsewhere
      ? []
      : [{ label: "Delete workout", destructive: true, onPress: removal.ask }]),
  ];

  return (
    <KeyboardRoom>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        // So a button in a set or details editor opened here answers the first tap while its
        // keyboard is up.
        keyboardShouldPersistTaps="handled"
      >
        {/* A small bar: the way back, the workout's title and date, and its details. */}
        <View style={[styles.bar, { paddingTop: insets.top + space.sm }]}>
          <View style={styles.side}>
            <BackButton
              label={backLabel}
              accessibilityLabel={`Back to ${backLabel}`}
              onPress={back}
            />
          </View>
          <View style={styles.barTitle}>
            {data && (
              <>
                <Text accessibilityRole="header" style={styles.title} numberOfLines={1}>
                  {data.summary.title || "Workout"}
                </Text>
                <Text style={styles.titleDate} numberOfLines={1}>
                  {dayLabel(data.summary.startedAt)}
                </Text>
              </>
            )}
          </View>
          <View style={[styles.side, styles.sideEnd]}>
            {ended && data ? (
              <>
                {data.needsDetailReview && (
                  // A sync problem with the details comes first: it is fixed in the editor. The
                  // menu stays beside it for everything else.
                  <Tap
                    accessibilityRole="button"
                    accessibilityLabel="Review sync issue"
                    onPress={() => setEditing(true)}
                    scaleTo={0.96}
                    style={[styles.tile, styles.tileAlert]}
                  >
                    <Text style={[styles.tileLabel, styles.alert]}>Review</Text>
                  </Tap>
                )}
                <MoreButton
                  label="Workout options"
                  title={data.summary.title || "Workout"}
                  meta={`${dayLabel(data.summary.startedAt)} · ${setCount} ${setCount === 1 ? "set" : "sets"}`}
                  items={menu}
                />
              </>
            ) : null}
          </View>
        </View>
        {editing && data && (
          <WorkoutDetailsEditor
            workout={data.tree.workout}
            onClose={() => setEditing(false)}
            onDeleted={() => {
              setEditing(false);
              back();
            }}
          />
        )}

        {!data || !time || !started ? (
          <Text style={[styles.muted, styles.missingText]}>This workout no longer exists.</Text>
        ) : (
          <>
            <View style={styles.group}>
              <View style={styles.groupHead}>
                <Text style={[styles.label, styles.strong, styles.shrink]}>
                  {started.toLocaleDateString(undefined, { weekday: "long" })} ·{" "}
                  {timeLabel(data.summary.startedAt)}
                  {ended ? `–${timeLabel(ended)}` : ""}
                  {/* The routine only when it isn't already the title. */}
                  {data.routineTitle && data.routineTitle !== data.summary.title
                    ? ` · ${data.routineTitle}`
                    : ""}
                </Text>
                <Text style={styles.label}>
                  {recordCount > 0 && (
                    <Text style={styles.recordLabel}>
                      {recordCount} {recordCount === 1 ? "record" : "records"} ·{" "}
                    </Text>
                  )}
                  {visibleEntries.length} {visibleEntries.length === 1 ? "exercise" : "exercises"}
                </Text>
              </View>
              <View style={styles.card}>
                <Readouts
                  cells={[
                    {
                      label: "Time",
                      value: time.value,
                      unit: time.unit,
                      accessibilityLabel: `Time ${workoutMinutesLabel(data.summary.durationMinutes)}`,
                    },
                    ...(effort
                      ? [
                          {
                            label: effort.label,
                            value:
                              effort.label === "Volume"
                                ? readoutWeight(data.summary.volumeKg, unit)
                                : effort.amount,
                            unit: effort.unit,
                            width: 1.35,
                            accessibilityLabel: `${effort.label} ${[effort.amount, effort.unit].filter(Boolean).join(" ")}`,
                          },
                        ]
                      : []),
                    { label: "Sets", value: String(data.summary.sets), width: 0.8 },
                    { label: "Reps", value: String(data.summary.reps), width: 0.85 },
                  ]}
                />
                <MuscleStrip
                  amounts={data.muscleSets}
                  exercises={data.muscleExercises}
                  height={56}
                />
              </View>
              {(data.excludedWarmups > 0 || unknownTargets) && (
                <Text style={styles.footnote}>
                  {[
                    data.excludedWarmups > 0 &&
                      `${data.excludedWarmups} logged ${data.excludedWarmups === 1 ? "warm-up" : "warm-ups"} excluded from set and volume totals.`,
                    unknownTargets && "Original routine targets unknown.",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                </Text>
              )}
            </View>
            <FieldError message={problem} />

            {journal && (
              <View style={styles.notes}>
                <Text style={styles.notesLabel}>Workout notes</Text>
                <WorkoutNotesPanel journal={journal} onlyOwn />
              </View>
            )}

            {visibleEntries.map(({ entry, sets }, index) => {
              const place = cards[index];
              const members = place ? visibleEntries.slice(index, index + place.size) : [];
              return (
                // The header takes a slot of its own, so a card keeps its place as supersets change.
                <Fragment key={entry.id}>
                  {place?.first ? (
                    <SupersetHeader
                      label={groups[index] ?? "Superset"}
                      members={members.map(({ entry }) => entry.content.exerciseName)}
                      rounds={Math.max(...members.map(({ sets }) => sets.length))}
                      rest={
                        visibleEntries[roundRestIndex(groupIds, index)]?.entry.content
                          .restSeconds ?? 0
                      }
                    />
                  ) : null}
                  <ExerciseCard
                    notes={writtenNotes.get(entry.content.exerciseId) ?? []}
                    workoutId={id}
                    effortScale={data.tree.workout.content.initialPlan?.effortScale}
                    group={groups[index]}
                    place={place}
                    finished={!!ended}
                    entry={entry}
                    sets={sets}
                    unit={unit}
                    prefs={data.settings}
                    records={
                      ended && recordsShownOn.get(entry.content.exerciseId) === entry.id
                        ? (held.byExercise.get(entry.content.exerciseId) ?? NO_RECORDS)
                        : NO_RECORDS
                    }
                    recordSets={ended ? held.bySet : undefined}
                    first={firsts.has(entry.content.exerciseId)}
                    {...(ended ? { onAddSets: () => setAddingSets({ entry, sets }) } : {})}
                  />
                </Fragment>
              );
            })}
            {ended && (
              <Tap
                accessibilityRole="button"
                accessibilityLabel="Add exercises to this workout"
                onPress={() => setAdding(true)}
                scaleTo={0.98}
                style={styles.addExercise}
              >
                <PlusIcon color={c.fg2} size={15} strokeWidth={2} />
                <Text style={styles.addExerciseLabel}>Add exercise</Text>
              </Tap>
            )}
            {ended && addingSets && (
              <AddPastSets
                key={addingSets.entry.id}
                workoutId={id}
                startedAt={data.tree.workout.content.startedAt}
                eyebrow={`${data.summary.title || "Workout"} · ${dayLabel(data.summary.startedAt)}`}
                entry={addingSets.entry}
                logged={addingSets.sets}
                effortScale={data.tree.workout.content.initialPlan?.effortScale ?? "rir"}
                unit={unit}
                prefs={data.settings}
                onClose={() => setAddingSets(null)}
              />
            )}
            {ended && adding && (
              <AddPastExercises
                key={id}
                workoutId={id}
                startedAt={data.tree.workout.content.startedAt}
                eyebrow={`${data.summary.title || "Workout"} · ${dayLabel(data.summary.startedAt)}`}
                included={data.tree.entries.map(({ entry }) => entry.content.exerciseId)}
                effortScale={data.tree.workout.content.initialPlan?.effortScale ?? "rir"}
                unit={unit}
                prefs={data.settings}
                onClose={() => setAdding(false)}
              />
            )}
            {removal.asking && (
              <ActionSheet
                message={`${data.summary.title || "This workout"} on ${dayLabel(data.summary.startedAt)} and its ${setCount} ${setCount === 1 ? "set" : "sets"} will be deleted. This can’t be undone.`}
                action="Delete workout"
                keep="Keep it"
                busy={removal.busy}
                busyLabel="Deleting…"
                onConfirm={removal.confirm}
                onClose={removal.cancel}
              />
            )}
          </>
        )}
      </ScrollView>
    </KeyboardRoom>
  );
}

const NO_RECORDS: readonly WorkoutRecord[] = [];

/** A workout's records by exercise, and the records each set reached, by set id. */
function recordsBy(records: readonly WorkoutRecord[]) {
  const byExercise = new Map<string, WorkoutRecord[]>();
  const bySet = new Map<string, ExerciseMetric[]>();
  for (const record of records) {
    byExercise.set(record.exerciseId, [...(byExercise.get(record.exerciseId) ?? []), record]);
    if (record.setId) bySet.set(record.setId, [...(bySet.get(record.setId) ?? []), record.metric]);
  }
  return { byExercise, bySet };
}

/**
 * One exercise: its name and a Trend pill (opening its history), the records it set in this
 * workout, its notes, and its sets as logged, each tappable to correct it.
 */
function ExerciseCard({
  notes,
  group,
  place,
  workoutId,
  effortScale,
  entry,
  finished,
  sets,
  unit,
  prefs,
  records,
  recordSets,
  first,
  onAddSets,
}: {
  notes: readonly ExerciseNote[];
  group: string | undefined;
  /** Its place in its superset's card; none on its own, or with its partners apart in the list. */
  place: SupersetPlace | undefined;
  entry: WithId<WorkoutEntry>;
  workoutId: string;
  effortScale?: EffortScale | null | undefined;
  finished: boolean;
  sets: WithId<WorkoutSet>[];
  unit: Unit;
  prefs: DistancePreferences;
  records: readonly WorkoutRecord[];
  recordSets: ReadonlyMap<string, readonly ExerciseMetric[]> | undefined;
  /** Whether this workout was the exercise's first session, so its records are all firsts. */
  first: boolean;
  /** Opens the page to log sets missed from this exercise, once the workout has finished. */
  onAddSets?: () => void;
}) {
  const styles = useStyles(sheet);
  const aboveModal = useAboveModal();
  const { exerciseId, exerciseName, exerciseType } = entry.content;
  const ownSets =
    recordSets &&
    new Map(
      sets.flatMap(({ id }) => {
        const held = recordSets.get(id);
        return held ? [[id, held] as const] : [];
      }),
    );
  return (
    // In a superset's card, its exercises close up under the header, each with a hairline over it.
    <View style={[styles.group, place && !place.last && styles.groupOver]}>
      <View
        style={[
          styles.card,
          styles.exerciseCard,
          place && styles.cardUnder,
          place && !place.last && styles.cardOver,
        ]}
      >
        {group && !place && <Text style={styles.label}>{group}</Text>}
        <Link
          href={{
            pathname: "/exercise/[id]",
            params: { id: exerciseId, workoutId, ...aboveModal },
          }}
          asChild
        >
          <Tap
            accessibilityRole="link"
            accessibilityLabel={`${exerciseName}${place ? `, ${place.letter} in ${group}` : ""}, trend and history`}
            scaleTo={0.98}
            // A link passes its style on as one object.
            style={StyleSheet.flatten([styles.exerciseHead])}
          >
            {records.length > 0 && <RecordMark />}
            {place && (
              <Text style={styles.letter} accessibilityElementsHidden aria-hidden>
                {place.letter}
              </Text>
            )}
            <Text style={styles.exercise} numberOfLines={1}>
              {exerciseName}
            </Text>
            <View style={styles.pill}>
              <Text style={styles.pillLabel}>Trend ›</Text>
            </View>
          </Tap>
        </Link>
        {records.length > 0 && (
          <View style={styles.records}>
            {/* An exercise's first session reaches every record at once: one mark says so. */}
            {first ? (
              <View
                accessible
                accessibilityLabel={`First time logged, ${records.length} ${records.length === 1 ? "record" : "records"}`}
                style={styles.recordChip}
              >
                <RecordMark small />
                <Text style={styles.recordText} numberOfLines={1}>
                  First time logged
                </Text>
              </View>
            ) : null}
            {!first &&
              records.map((record) => {
                const name = recordName(record.metric, exerciseType as ExerciseType);
                const value = metricParts(record.metric, record.value, unit, prefs)
                  .filter(Boolean)
                  .join(" ");
                const was =
                  record.before === null
                    ? "first time"
                    : `was ${metricParts(record.metric, record.before, unit, prefs)
                        .filter(Boolean)
                        .join(" ")}`;
                return (
                  <View
                    key={record.metric}
                    accessible
                    accessibilityLabel={`${name} record, ${value}, ${was}`}
                    style={styles.recordChip}
                  >
                    <RecordMark small />
                    <Text style={styles.recordText} numberOfLines={1}>
                      {name} <Text style={styles.recordValue}>{value}</Text>
                    </Text>
                  </View>
                );
              })}
          </View>
        )}
        {finished && (
          <ExerciseCardNotes
            exerciseId={exerciseId}
            exerciseName={exerciseName}
            workoutId={workoutId}
            entryId={entry.id}
            notes={notes}
          />
        )}
        <SetTable
          workoutId={workoutId}
          effortScale={effortScale}
          {...(finished && onAddSets ? { onAddSets } : {})}
          editableExercise={exerciseName}
          type={exerciseType}
          sets={sets}
          unit={unit}
          prefs={prefs}
          records={ownSets}
        />
      </View>
    </View>
  );
}

/**
 * The top of a superset's card, as in the live workout: how many rounds it held and the rest after
 * each round, which its exercises shared.
 */
function SupersetHeader({
  label,
  members,
  rounds,
  rest,
}: {
  label: string;
  /** Its exercises' names, in the order they were done. */
  members: readonly string[];
  rounds: number;
  rest: number;
}) {
  const styles = useStyles(sheet);
  const roundsText = `${rounds} ${rounds === 1 ? "round" : "rounds"}`;
  const restText = rest > 0 ? `rest ${clock(rest)}` : "rest off";
  return (
    <View
      style={styles.supersetHead}
      accessible
      accessibilityLabel={`${label}, ${roundsText}, ${restText}: ${members.join(", ")}`}
    >
      <Text style={styles.supersetLine} numberOfLines={1}>
        Superset · <Text style={styles.strong}>{roundsText}</Text>
      </Text>
      <Text style={styles.supersetLine} numberOfLines={1}>
        {restText}
      </Text>
    </View>
  );
}

const sheet = themedStyles((c) => ({
  scroll: { flex: 1, backgroundColor: c.bg },
  content: { paddingBottom: space.xxl },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: 14,
    paddingBottom: 14,
  },
  side: { flexDirection: "row", alignItems: "center", minWidth: 96, minHeight: touch },
  sideEnd: { justifyContent: "flex-end", gap: space.sm },
  barTitle: { flex: 1, minWidth: 0, alignItems: "center" },
  title: { ...type.rowTitle, fontSize: 15, color: c.fg, textAlign: "center" },
  titleDate: { ...type.meta, fontSize: 10, letterSpacing: 0.8, color: c.fg3, marginTop: 3 },
  tile: {
    minWidth: touch,
    height: touch,
    paddingHorizontal: 13,
    borderRadius: radius.input,
    backgroundColor: c.s1,
    borderWidth: 1,
    borderColor: c.line,
    alignItems: "center",
    justifyContent: "center",
  },
  tileAlert: { borderColor: c.alert },
  tileLabel: { ...type.action, color: c.fg2 },
  alert: { color: c.alert },
  group: { marginHorizontal: 14, marginBottom: 22 },
  // A superset's exercises share one card: its header, then each with a hairline over it.
  groupOver: { marginBottom: 0 },
  cardUnder: { borderTopLeftRadius: 0, borderTopRightRadius: 0 },
  cardOver: { borderBottomLeftRadius: 0, borderBottomRightRadius: 0, borderBottomWidth: 0 },
  supersetHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    minHeight: 44,
    marginHorizontal: 14,
    paddingHorizontal: space.lg,
    backgroundColor: c.s1,
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: c.line,
  },
  supersetLine: { ...type.label, color: c.fg3, flexShrink: 1 },
  letter: { ...font.monoSemi, fontSize: 12, color: c.fg2 },
  notes: { marginHorizontal: 14, marginBottom: 22, gap: 8 },
  notesLabel: { ...type.label, color: c.fg3, paddingHorizontal: 4 },
  addExercise: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    minHeight: 52,
    marginHorizontal: 14,
    marginBottom: 22,
    borderRadius: radius.card,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: c.line2,
  },
  addExerciseLabel: { ...type.action, letterSpacing: 1.47, color: c.fg2 },
  groupHead: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: 10,
    paddingHorizontal: 6,
    paddingBottom: 9,
  },
  label: { ...type.label, color: c.fg3 },
  strong: { color: c.fg },
  shrink: { flexShrink: 1 },
  card: {
    backgroundColor: c.s1,
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: radius.card,
    overflow: "hidden",
  },
  exerciseCard: { paddingTop: 14, paddingHorizontal: space.lg, paddingBottom: space.xs },
  footnote: { ...type.caption, fontSize: 12, color: c.fg3, paddingTop: 9, paddingHorizontal: 6 },
  muted: { ...type.body, color: c.fg2 },
  missingText: { paddingHorizontal: space.xl },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    minHeight: 52,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
  },
  divider: { borderTopWidth: 1, borderTopColor: c.line },
  rowTitle: { ...type.rowTitle, color: c.fg },
  exerciseHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: touch,
    marginBottom: space.xs,
  },
  exercise: { ...type.rowTitle, fontSize: 16, color: c.fg, flex: 1, minWidth: 0 },
  pill: {
    height: 32,
    paddingHorizontal: 11,
    borderRadius: radius.chip,
    borderWidth: 1,
    borderColor: c.line2,
    alignItems: "center",
    justifyContent: "center",
  },
  pillLabel: { ...type.action, fontSize: 10, letterSpacing: 1, color: c.fg2 },
  recordLabel: { color: c.record },
  records: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: space.sm },
  recordChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    maxWidth: "100%",
    height: 28,
    paddingHorizontal: 10,
    borderRadius: radius.chip,
    borderWidth: 1,
    borderColor: c.record,
  },
  recordText: { ...type.meta, fontSize: 11, color: c.fg2, flexShrink: 1 },
  recordValue: { color: c.record },
}));
