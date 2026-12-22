// What screens show, read from the device store. Pure functions, so they run in tests as they do
// in the app; the hooks in queries.ts call them.
import { defaultSettings, type Exercise } from "@leve/core";
import type { DeviceRecord, DeviceStore } from "@leve/storage";
import { workoutAsSaved } from "../model/finish-preview.ts";
import {
  type TargetLookup,
  workoutMuscleActivity,
  workoutMuscleSets,
} from "../model/muscle-map.ts";
import { groupByMonth, summarize, type WorkoutTree } from "../model/past-workouts.ts";
import {
  buildProgress,
  type ExerciseHistory,
  type ExerciseSession,
  liveRecords,
  recordsByWorkout,
  workoutRecords,
} from "../model/progress.ts";
import { compareBarcodes, versusLastTime } from "../model/session-compare.ts";
import { routineGroups, upNextRoutine } from "../model/train.ts";
import type {
  Folder,
  Routine,
  Settings,
  WithId,
  Workout,
  WorkoutEntry,
  WorkoutNote,
  WorkoutSet,
} from "../model/types.ts";
import { weekBarWeeks } from "../model/week-bar.ts";
import { bestSet, loggedExercises, recordPlaces } from "../model/workout-done.ts";
import { carriedWorkoutNotes, journalSessionNumbers } from "../model/workout-notes.ts";
import { yearWrapped } from "../model/year-wrapped.ts";
import { customExerciseNames } from "./custom-exercises.ts";
import { commentsByNote } from "./exercise-notes.ts";
import { builtInExercise, builtInTargets, exerciseCatalog } from "./exercises.ts";
import { withoutHeldSet } from "./set-removal.ts";
import { trainReviews } from "./train-review.ts";

function records<T>(store: DeviceStore, kind: string, parentId?: string): WithId<T>[] {
  return store
    .list(kind, parentId === undefined ? {} : { parentId })
    .map((record) => ({ id: record.id, content: record.content as unknown as T }));
}

/**
 * The settings record, or core's defaults while it is missing. Tracking reps in reserve is on only
 * when the record says so: a copy saved before the setting existed, or one that never set it, reads
 * as off.
 */
export function readSettings(store: DeviceStore): Settings {
  const defaults = defaultSettings();
  const content = store.get("settings", "settings")?.content as Partial<Settings> | undefined;
  return {
    weightUnit: defaults.weightUnit,
    distanceUnit: defaults.distanceUnit,
    shortDistanceUnit: defaults.shortDistanceUnit,
    measurementUnit: defaults.measurementUnit,
    firstWeekday: defaults.firstWeekday,
    defaultRestSeconds: defaults.defaultRestSeconds,
    countWarmups: defaults.countWarmups,
    previousValues: defaults.previousValues,
    autoUpdateRoutineValues: defaults.autoUpdateRoutineValues,
    ...content,
    trackRepsInReserve: content?.trackRepsInReserve === true,
  };
}

export function rejectedWorkoutDeletion(row: DeviceRecord) {
  const oversized =
    row.status === "invalid" && row.problem?.reason === "invalid:too_many_descendants";
  return (
    row.kind === "workout" &&
    row.deleted &&
    (row.server?.state === "live" ||
      (!row.server && !!row.keptContent && (row.problem?.reason === "restored" || oversized))) &&
    (row.status === "conflict" || oversized)
  );
}

export function reviewWorkoutId(row: DeviceRecord) {
  return row.content?.workoutId ?? row.server?.content?.workoutId ?? row.keptContent?.workoutId;
}

export function workoutDetailProblems(store: DeviceStore, workoutId: string) {
  return store
    .problems()
    .filter((row) =>
      row.kind === "workout"
        ? row.id === workoutId &&
          row.status === "conflict" &&
          !!row.content &&
          (row.server?.state === "live" || row.server?.state === "deleted")
        : row.kind === "workout_set"
          ? row.deleted &&
            row.status === "conflict" &&
            typeof row.server?.content?.workoutExerciseId === "string" &&
            store.get("workout_exercise", row.server.content.workoutExerciseId)?.content
              ?.workoutId === workoutId
          : row.kind === "workout_rest"
            ? row.id === workoutId
            : row.kind === "workout_exercise" && reviewWorkoutId(row) === workoutId,
    );
}

/** A workout's own notes, the earlier notes that come back in it, and the comments on all of them. */
export function workoutJournalData(
  store: DeviceStore,
  workoutId: string,
  { numberMatchingSessions = false } = {},
) {
  const row = store.get("workout", workoutId);
  if (!row?.content || row.deleted) return null;
  const workout = { id: workoutId, content: row.content as unknown as Workout };
  const notesByWorkout = new Map<string, WorkoutNote[]>();
  for (const { id, content } of records<Omit<WorkoutNote, "id"> & { workoutId: string }>(
    store,
    "workout_note",
  )) {
    const notes = notesByWorkout.get(content.workoutId) ?? [];
    notes.push({ ...content, id, agent: content.agent ?? null });
    notesByWorkout.set(content.workoutId, notes);
  }
  const notes = notesByWorkout.get(workoutId) ?? [];
  const hasOtherNotes = notesByWorkout.size > (notes.length ? 1 : 0);
  const workouts =
    hasOtherNotes || numberMatchingSessions ? records<Workout>(store, "workout") : [];
  const comments = commentsByNote(store, "workout_note");
  const carried = hasOtherNotes
    ? carriedWorkoutNotes(workouts, workout, notesByWorkout, comments)
    : [];
  const sessionNumbers = numberMatchingSessions ? journalSessionNumbers(workouts) : undefined;
  const rejected = store.problems().filter((item) => item.kind === "workout_note");
  const problems = rejected.filter((item) => reviewWorkoutId(item) === workoutId);
  const rejectedIds = new Set(rejected.map((item) => item.id));
  return { workout, notes, carried, comments, problems, rejectedIds, sessionNumbers };
}

/**
 * The parts of a journal that change while its workout runs: the workout's own notes, every
 * comment and the notes with a sync problem. The notes that came back from earlier workouts stay
 * as they were read, so a running workout needn't read all of history again for every set.
 */
export function refreshedJournal(
  store: DeviceStore,
  journal: NonNullable<ReturnType<typeof workoutJournalData>>,
) {
  const workoutId = journal.workout.id;
  const notes = records<Omit<WorkoutNote, "id">>(store, "workout_note", workoutId)
    .map(({ id, content }) => ({ ...content, id, agent: content.agent ?? null }))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id));
  const rejected = store.problems().filter((item) => item.kind === "workout_note");
  const row = store.get("workout", workoutId);
  return {
    ...journal,
    // Renamed while it runs, the workout's title shows in its notes at once.
    workout: row?.content
      ? { id: workoutId, content: row.content as unknown as Workout }
      : journal.workout,
    notes,
    comments: commentsByNote(store, "workout_note"),
    problems: rejected.filter((item) => reviewWorkoutId(item) === workoutId),
    rejectedIds: new Set(rejected.map((item) => item.id)),
  };
}

/** Older sets can omit the timestamp. Screens use null for an unfinished set. */
export function displayedSet(record: DeviceRecord): WorkoutTree["entries"][number]["sets"][number] {
  const content = record.content as unknown as WorkoutSet;
  return {
    id: record.id,
    content: content.completedAt === undefined ? { ...content, completedAt: null } : content,
    ...(record.status === "conflict" && { hasSyncConflict: true as const }),
    ...(record.status === "conflict" &&
    (record.server?.state === "live" || record.server?.state === "deleted")
      ? { needsSyncReview: true as const }
      : {}),
  };
}

export function readWorkoutTree(store: DeviceStore, workoutId: string): WorkoutTree | null {
  const record = store.get("workout", workoutId);
  if (!record?.content || record.deleted) return null;
  const entries = records<WorkoutEntry>(store, "workout_exercise", workoutId);
  // Every entry's sets in one read, then shared out (in position order) by entry.
  const sets = new Map<string, WorkoutTree["entries"][number]["sets"]>();
  for (const record of store.list("workout_set", { parentIds: entries.map((e) => e.id) })) {
    const set = displayedSet(record);
    const list = sets.get(set.content.workoutExerciseId) ?? [];
    list.push(set);
    sets.set(set.content.workoutExerciseId, list);
  }
  return {
    workout: { id: record.id, content: record.content as unknown as Workout },
    entries: entries.map((entry) => ({ entry, sets: sets.get(entry.id) ?? [] })),
  };
}

/** Every workout's tree from three reads, however long the history is. */
export function readAllWorkoutTrees(store: DeviceStore): WorkoutTree[] {
  const setsByEntry = new Map<string, WorkoutTree["entries"][number]["sets"]>();
  for (const record of store.list("workout_set")) {
    const set = displayedSet(record);
    const list = setsByEntry.get(set.content.workoutExerciseId) ?? [];
    list.push(set);
    setsByEntry.set(set.content.workoutExerciseId, list);
  }
  const entriesByWorkout = new Map<string, WorkoutTree["entries"]>();
  for (const entry of records<WorkoutEntry>(store, "workout_exercise")) {
    const list = entriesByWorkout.get(entry.content.workoutId) ?? [];
    list.push({ entry, sets: setsByEntry.get(entry.id) ?? [] });
    entriesByWorkout.set(entry.content.workoutId, list);
  }
  return records<Workout>(store, "workout").map((workout) => ({
    workout,
    entries: entriesByWorkout.get(workout.id) ?? [],
  }));
}

function bodyweightMeasurements(store: DeviceStore) {
  return records<{ takenAt: string; bodyweightKg: number | null }>(store, "body_measurement")
    .flatMap(({ id, content: { takenAt, bodyweightKg } }) =>
      bodyweightKg === null ? [] : [{ id, at: Date.parse(takenAt), kg: bodyweightKg }],
    )
    .sort((a, b) => a.at - b.at);
}

/** Finds the latest bodyweight measured at or before a moment, after one read. */
export function bodyweightLookup(
  store: DeviceStore,
  measured = bodyweightMeasurements(store),
): (time: number) => number | null {
  return (time) => {
    let low = 0;
    let high = measured.length - 1;
    let found: number | null = null;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const m = measured[mid] as { at: number; kg: number };
      if (m.at <= time) {
        found = m.kg;
        low = mid + 1;
      } else high = mid - 1;
    }
    return found;
  };
}

/** Whether an exercise's volume includes bodyweight: the custom exercise's flag, or the library's. */
export function bodyweightFlags(store: DeviceStore): (exerciseId: string) => boolean {
  const custom = new Map(
    records<{ usesBodyweight: boolean }>(store, "custom_exercise").map((e) => [
      e.id,
      e.content.usesBodyweight,
    ]),
  );
  return (id) => custom.get(id) ?? builtInExercise(id)?.usesBodyweight ?? false;
}

export function trainData(store: DeviceStore, now: number) {
  const settings = readSettings(store);
  const workouts = records<Workout>(store, "workout");
  const routines = records<Routine>(store, "routine");
  const folders = records<Folder>(store, "routine_folder");
  return {
    settings,
    groups: routineGroups(routines, folders, workouts, now, customExerciseNames(store)),
    upNext: upNextRoutine(routines, folders, workouts),
    active: store.activeWorkout(),
    reviews: trainReviews(store),
  };
}

/**
 * The week bar over the tabs, this week and those before it, each worked out when shown. Records
 * and exercise estimates come from the shared progress index when needed, so this read does not
 * open workout trees.
 */
export function weekBarData(
  store: DeviceStore,
  now: number,
  held: ReadonlyMap<string, readonly { exerciseId: string }[]> | null,
  exercises?: readonly ExerciseHistory[],
) {
  const settings = readSettings(store);
  const workouts = records<Workout>(store, "workout");
  const routines = records<Routine>(store, "routine");
  return weekBarWeeks(
    {
      workouts,
      routines,
      now,
      firstWeekday: settings.firstWeekday,
      exercises,
      isRecord: (workoutId, exerciseId) =>
        held?.get(workoutId)?.some((record) => record.exerciseId === exerciseId) ?? false,
    },
    (id) => held?.get(id)?.length ?? 0,
  );
}

/** History: every finished workout by month. */
export function historyData(store: DeviceStore) {
  const settings = readSettings(store);
  const bodyweightAt = bodyweightLookup(store);
  const usesBodyweight = bodyweightFlags(store);
  const summaries = readAllWorkoutTrees(store)
    .filter((tree) => tree.workout.content.endedAt !== null)
    .map((tree) =>
      summarize(tree, {
        countWarmups: settings.countWarmups,
        bodyweightKg: bodyweightAt(Date.parse(tree.workout.content.startedAt)),
        usesBodyweight,
      }),
    );
  return {
    settings,
    rejectedDeletions: store.problems().filter(rejectedWorkoutDeletion),
    months: groupByMonth(summaries),
  };
}

export function muscleLookup(
  store: DeviceStore,
  exercises = records<Exercise>(store, "custom_exercise"),
): TargetLookup {
  const custom = new Map(
    exercises.map(({ id, content }) => [
      id,
      { primaryMuscles: [content.primaryMuscle], secondaryMuscles: content.secondaryMuscles },
    ]),
  );
  return (id) => custom.get(id) ?? builtInTargets(id);
}

export function workoutDetail(store: DeviceStore, workoutId: string) {
  const tree = readWorkoutTree(store, workoutId);
  if (!tree) return null;
  const settings = readSettings(store);
  const summary = summarize(tree, {
    countWarmups: settings.countWarmups,
    bodyweightKg: bodyweightLookup(store)(Date.parse(tree.workout.content.startedAt)),
    usesBodyweight: bodyweightFlags(store),
  });
  const muscles = workoutMuscleActivity(tree, settings.countWarmups, muscleLookup(store));
  return {
    tree,
    needsDetailReview: workoutDetailProblems(store, tree.workout.id).length > 0,
    settings,
    muscleSets: muscles.amounts,
    /** The exercises behind each muscle's sets, most first. */
    muscleExercises: muscles.byGroup,
    excludedWarmups: summary.excludedWarmups,
    routineTitle: tree.workout.content.initialPlan?.title ?? null,
    summary,
  };
}

/**
 * The previous finished session of the same routine as a workout, summarised, for "compared with
 * last time"; null when the workout has no routine or the routine has no earlier session.
 */
export function lastTime(store: DeviceStore, workoutId: string) {
  const workout = store.get("workout", workoutId)?.content as Workout | null | undefined;
  if (!workout?.routineId) return null;
  const startedAt = Date.parse(workout.startedAt);
  let latest: WithId<Workout> | null = null;
  for (const other of records<Workout>(store, "workout")) {
    const c = other.content;
    if (other.id === workoutId || c.routineId !== workout.routineId || c.endedAt === null) continue;
    const at = Date.parse(c.startedAt);
    if (at < startedAt && (!latest || at > Date.parse(latest.content.startedAt))) latest = other;
  }
  if (!latest) return null;
  return workoutDetail(store, latest.id)?.summary ?? null;
}

/** The workout in progress with what the screen needs around it, or null. */
export function liveData(store: DeviceStore) {
  const active = store.activeWorkout();
  if (!active) return null;
  const read = readWorkoutTree(store, active.id);
  if (!read) return null;
  // A set just removed is left out at once, while it can still be undone.
  const tree = withoutHeldSet(store, read);
  const settings = readSettings(store);
  const usesBodyweight = bodyweightFlags(store);
  const options = {
    countWarmups: settings.countWarmups,
    bodyweightKg: bodyweightLookup(store)(Date.parse(tree.workout.content.startedAt)),
    usesBodyweight,
  };
  const summary = summarize(tree, options);
  // Each exercise's own volume, which its card shows once the exercise is finished.
  const volumes = new Map(
    tree.entries.map((entry) => [
      entry.entry.id,
      summarize({ workout: tree.workout, entries: [entry] }, options).volumeKg,
    ]),
  );
  // Past workouts (for previous values) are read separately: see usePastWorkouts.
  return {
    tree,
    needsDetailReview: workoutDetailProblems(store, tree.workout.id).length > 0,
    settings,
    initialPlan: tree.workout.content.initialPlan ?? null,
    summary,
    volumes,
    muscleSets: workoutMuscleSets(tree, settings.countWarmups, muscleLookup(store)),
  };
}

/**
 * Everything the progress screens show, from one read of the whole history: weekly figures, every
 * exercise's sessions and the latest bodyweight. The hooks share it until the data changes.
 */
export function progressData(store: DeviceStore) {
  const settings = readSettings(store);
  const measurements = bodyweightMeasurements(store);
  const bodyweightAt = bodyweightLookup(store, measurements);
  const index = buildProgress(readAllWorkoutTrees(store), {
    countWarmups: settings.countWarmups,
    bodyweightAt,
    usesBodyweight: bodyweightFlags(store),
  });
  const custom = records<Exercise>(store, "custom_exercise");
  // An exercise of the user's own goes by its current name, so a rename shows in every list of
  // exercises. Each workout keeps the name it was logged under on its own entry.
  for (const { id, content } of custom) {
    const history = index.byExercise.get(id);
    if (history && typeof content.name === "string" && !builtInExercise(id))
      history.name = content.name;
  }
  const muscleTargets = muscleLookup(store, custom);
  return {
    settings,
    index,
    /** Every exercise logged, plus the user's own not logged yet, for the Exercises list. */
    catalog: exerciseCatalog(
      index.exercises,
      custom.map(({ id, content }) => ({ id, name: content.name, archived: content.archived })),
      muscleTargets,
    ),
    muscleTargets,
    latestBodyweightKg: measurements.at(-1)?.kg ?? null,
    measurements,
  };
}

export type ProgressData = ReturnType<typeof progressData>;

const revisions = new WeakMap<DeviceStore, number>();
const progressCache = new WeakMap<DeviceStore, { version: number; data: ProgressData }>();

export function applyAppChange<T>(
  store: DeviceStore,
  write: (store: DeviceStore) => T,
  scope?: "active-workout",
) {
  const result = write(store);
  const historyVersion = (revisions.get(store) ?? 0) + (scope === "active-workout" ? 0 : 1);
  revisions.set(store, historyVersion);
  return { result, historyVersion };
}

const workoutTreesCache = new WeakMap<DeviceStore, { version: number; data: WorkoutTree[] }>();

/**
 * Every workout as of a history version, read once for that version. Changes to the workout in
 * progress keep the version, so that workout's sets here can be out of date: use this for the past
 * ones. The version defaults to the store's own. Null when `read` is false and it hasn't been read.
 */
export function workoutTreesAt(
  store: DeviceStore,
  version = revisions.get(store) ?? 0,
  read = true,
): WorkoutTree[] | null {
  const cached = workoutTreesCache.get(store);
  if (cached?.version === version) return cached.data;
  if (!read) return null;
  const data = readAllWorkoutTrees(store);
  workoutTreesCache.set(store, { version, data });
  return data;
}

/** The shared progress data if it has already been read for this version, without reading it. */
export function cachedProgress(store: DeviceStore, version: number): ProgressData | null {
  const cached = progressCache.get(store);
  return cached?.version === version ? cached.data : null;
}

export function sharedProgress(store: DeviceStore, version: number): ProgressData {
  const cached = progressCache.get(store);
  if (cached?.version === version) return cached.data;
  const data = progressData(store);
  progressCache.set(store, { version, data });
  return data;
}

/**
 * The records the workout in progress holds so far (see `liveRecords`), judged against the finished
 * workouts in an already-read progress index, so logging a set never reads the whole history.
 */
export function liveWorkoutRecords(store: DeviceStore, progress: ProgressData, tree: WorkoutTree) {
  const start = Date.parse(tree.workout.content.startedAt);
  return liveRecords(progress.index, tree, {
    countWarmups: progress.settings.countWarmups,
    bodyweightKg: bodyweightLookup(store, progress.measurements)(start),
  });
}

/**
 * One exercise's session in a workout, finished or not, with the figures it would have once saved.
 * Null when the workout has no sets of it.
 */
export function exerciseSessionOf(
  store: DeviceStore,
  progress: ProgressData,
  tree: WorkoutTree,
  exerciseId: string,
): ExerciseSession | null {
  const { content } = tree.workout;
  const saved: WorkoutTree = {
    ...tree,
    workout: { ...tree.workout, content: { ...content, endedAt: content.startedAt } },
    entries: tree.entries.filter(({ entry }) => entry.content.exerciseId === exerciseId),
  };
  const { byExercise } = buildProgress([saved], {
    countWarmups: progress.settings.countWarmups,
    bodyweightAt: bodyweightLookup(store, progress.measurements),
    usesBodyweight: bodyweightFlags(store),
  });
  return byExercise.get(exerciseId)?.sessions[0] ?? null;
}

/**
 * What finishing the workout in progress would show, worked out before it is saved: the workout
 * as it would be saved (see workoutAsSaved), its figures, the records it would set, how it compares
 * with last time, and its sets against last time's. Records and comparisons are judged against
 * every finished workout, exactly as they are once it is saved. Null without a workout in progress.
 */
export function finishPreview(store: DeviceStore, countForRoutine: boolean, now = Date.now()) {
  const active = store.activeWorkout();
  if (!active) return null;
  const live = readWorkoutTree(store, active.id);
  if (!live) return null;
  const tree = workoutAsSaved(live, { countForRoutine, now });
  const settings = readSettings(store);
  const measurements = bodyweightMeasurements(store);
  const bodyweightAt = bodyweightLookup(store, measurements);
  const usesBodyweight = bodyweightFlags(store);
  const index = buildProgress(
    [...readAllWorkoutTrees(store).filter(({ workout }) => workout.id !== tree.workout.id), tree],
    { countWarmups: settings.countWarmups, bodyweightAt, usesBodyweight },
  );
  const summary = summarize(tree, {
    countWarmups: settings.countWarmups,
    bodyweightKg: bodyweightAt(Date.parse(tree.workout.content.startedAt)),
    usesBodyweight,
  });
  // The routine's last session is only compared with when this one counts for the routine.
  const last = countForRoutine ? lastTime(store, tree.workout.id) : null;
  const held = recordsByWorkout(index).get(tree.workout.id) ?? [];
  const recordSets = new Set(held.flatMap((record) => (record.setId ? [record.setId] : [])));
  return {
    tree,
    summary,
    last,
    records: workoutRecords(index, tree),
    versus: versusLastTime(index, tree, summary, last),
    bars: compareBarcodes(index, tree, recordSets),
    best: bestSet(tree, settings.countWarmups),
    exercises: loggedExercises(tree),
    places: recordPlaces(tree, held),
  };
}

/** Whether a finished workout started in `year`, by `now`: a cheap look, before reading history. */
export function trainedIn(store: DeviceStore, year: number, now: number): boolean {
  const start = new Date(year, 0, 1).getTime();
  const end = Math.min(new Date(year + 1, 0, 1).getTime(), now + 1);
  return records<Workout>(store, "workout").some(({ content }) => {
    if (content.endedAt === null) return false;
    const time = Date.parse(content.startedAt);
    return time >= start && time < end;
  });
}

/** The year in review (see `yearWrapped`), from an already-read progress index. */
export function wrappedData(store: DeviceStore, progress: ProgressData, year: number, now: number) {
  const titles = new Map(records<Workout>(store, "workout").map((w) => [w.id, w.content.title]));
  return yearWrapped({
    year,
    now,
    workouts: progress.index.workouts,
    exercises: progress.index.exercises,
    records: recordsByWorkout(progress.index),
    titles,
    lookup: progress.muscleTargets,
    firstWeekday: progress.settings.firstWeekday,
  });
}
