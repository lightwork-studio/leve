import { type JsonObject, jsonEqual, MAX_POSITION } from "@leve/contract";
import { LIMITS } from "@leve/core";
import type { DeviceRecord, DeviceStore } from "@leve/storage";
import { autoTitle, emptyWorkoutSet, entryContent, startWorkout } from "../model/live.ts";
import { missingMeasurements, setRangeError } from "../model/log-values.ts";
import {
  leaveKeepingSupersets,
  moveKeepingSupersets,
  pairWithPrevious,
  supersetMembers,
} from "../model/supersets.ts";
import type { Routine, Workout, WorkoutEntry, WorkoutSet } from "../model/types.ts";
import { customExerciseNames, pickerLibrary } from "./custom-exercises.ts";
import type { BuiltInExercise } from "./exercises.ts";
import { newId } from "./ids.ts";
import { forgetWorkoutDrafts } from "./note-drafts.ts";
import type { RoutineUpdate } from "./routine-update.ts";
import { parseRestSeconds } from "./settings-actions.ts";
import { checkedNoteText, workoutNoteReadOnlyReason } from "./workout-notes.ts";

// Changes to a workout in progress. Every change is stored at once, so a restart shows the workout
// exactly as it was; the screens call these through `change()` so they render again.

/** A change the user can fix, with a message to show. */
export class WorkoutActionError extends Error {
  override name = "WorkoutActionError";
}

const asJson = (value: object) => value as unknown as JsonObject;

const content = <T>(store: DeviceStore, kind: string, id: string): T => {
  const record = store.get(kind, id);
  if (!record?.content || record.deleted) throw new Error(`${kind}/${id} doesn't exist`);
  return record.content as unknown as T;
};

/** Starts a workout, or returns the one already running: a device runs one at a time. */
export function beginWorkout(store: DeviceStore, routineId?: string): string {
  const running = store.activeWorkout();
  if (running) return running.id;
  const { id, records } = workoutStart(store, routineId);
  store.putMany(records);
  return id;
}

/**
 * Starts the routine, refusing while any workout is running (where `beginWorkout` would open that
 * one instead): the person asked for this routine.
 */
export function beginRoutineWorkout(store: DeviceStore, routineId: string): string {
  if (store.activeWorkout())
    throw new WorkoutActionError("Another workout is running. Finish or discard it first.");
  const { id, records } = workoutStart(store, routineId);
  store.putMany(records);
  return id;
}

/**
 * The routine with each exercise of the user's own under its current name, so a workout started
 * from it logs that name. The stored routine keeps the name it was planned with.
 */
function withCurrentNames(store: DeviceStore, routine: Routine): Routine {
  const names = customExerciseNames(store);
  return {
    ...routine,
    exercises: routine.exercises.map((exercise) => ({
      ...exercise,
      exerciseName: names.get(exercise.exerciseId) ?? exercise.exerciseName,
    })),
  };
}

/** The records a new workout starts with, from the routine when there is one, not yet stored. */
export function workoutStart(store: DeviceStore, routineId?: string) {
  if (routineId) {
    const routine = store.get("routine", routineId);
    if (!routine?.content || routine.deleted)
      throw new WorkoutActionError("This routine no longer exists.");
  }
  const routine = routineId
    ? {
        id: routineId,
        content: withCurrentNames(store, content<Routine>(store, "routine", routineId)),
      }
    : undefined;
  const started = startWorkout({ ...(routine ? { routine } : {}), now: Date.now(), newId });
  return {
    id: started.workout.id,
    records: [
      { kind: "workout", id: started.workout.id, content: asJson(started.workout.content) },
      ...started.entries.map(({ id, content }) => ({
        kind: "workout_exercise",
        id,
        content: entryContent(content),
      })),
      ...started.sets.map(({ id, content }) => ({
        kind: "workout_set",
        id,
        content: asJson(content),
      })),
    ],
  };
}

export function canRecordSetReserve(store: DeviceStore, scale: "rir" | "rpe" = "rir"): boolean {
  const { account, release, refreshFrom, restoring } = store.syncState();
  return (
    account === null ||
    (!refreshFrom &&
      !restoring &&
      release !== null &&
      store.contract.featureAvailable(scale === "rpe" ? "rpe" : "reps_in_reserve", release))
  );
}

function checkReserveWrite(store: DeviceStore, reserve: WorkoutSet["repsInReserve"]) {
  if (reserve !== undefined && !canRecordSetReserve(store)) {
    throw new WorkoutActionError(
      "Finish syncing with a compatible server to edit reps in reserve.",
    );
  }
}

function editableSet(store: DeviceStore, setId: string): WorkoutSet {
  const set = store.get("workout_set", setId);
  if (set?.status === "conflict")
    throw new WorkoutActionError("Review the conflicting set before changing it.");
  if (!set?.content || set.deleted) throw new WorkoutActionError("This set no longer exists.");
  return set.content as unknown as WorkoutSet;
}

type OpenedSet = {
  expectedVersion?: string;
  id: string;
  values: WorkoutSet;
  parent: JsonObject | null;
  exerciseType: string;
};

function checkSetExercise(
  store: DeviceStore,
  setId: string,
  latest: WorkoutSet,
  opened: OpenedSet,
) {
  const parent = store.get("workout_exercise", latest.workoutExerciseId);
  if (
    opened.id !== setId ||
    latest.workoutExerciseId !== opened.values.workoutExerciseId ||
    !opened.parent ||
    !parent?.content ||
    parent.deleted ||
    parent.content.workoutId !== opened.parent.workoutId ||
    parent.content.exerciseId !== opened.parent.exerciseId ||
    parent.content.exerciseType !== opened.exerciseType
  )
    throw new WorkoutActionError("This exercise changed. Reopen the set to see the latest values.");
}

export function updateSet(
  store: DeviceStore,
  setId: string,
  patch: Partial<WorkoutSet>,
  opened?: OpenedSet,
): void {
  checkReserveWrite(store, patch.repsInReserve);
  if (patch.rpe !== undefined && !canRecordSetReserve(store, "rpe"))
    throw new WorkoutActionError("Finish syncing with a compatible server to edit RPE.");
  const latest = editableSet(store, setId);
  if (opened) {
    checkSetExercise(store, setId, latest, opened);
    const fields = Object.keys(patch) as (keyof WorkoutSet)[];
    if (
      (latest.completedAt ?? null) !== (opened.values.completedAt ?? null) ||
      fields.some(
        (field) =>
          (latest[field] ?? null) !== (opened.values[field] ?? null) &&
          (latest[field] ?? null) !== (patch[field] ?? null),
      )
    )
      throw new WorkoutActionError("This set changed. Reopen the set to see the latest values.");
    if (fields.every((field) => latest[field] === patch[field])) return;
  }
  const updated = { ...latest, ...patch };
  const error = setRangeError(updated);
  if (error) throw new WorkoutActionError(error);
  store.put("workout_set", setId, asJson(updated), opened?.expectedVersion);
}

export function logSet(
  store: DeviceStore,
  setId: string,
  values: Partial<WorkoutSet>,
  opened?: OpenedSet,
): void {
  updateSet(store, setId, { ...values, completedAt: new Date().toISOString() }, opened);
}

export function unlogSet(store: DeviceStore, setId: string): void {
  updateSet(store, setId, { completedAt: null });
}

/** Adds a set after the entry's last one, with the same type and weight. */
export function addSet(store: DeviceStore, entryId: string): string {
  const sets = store.list("workout_set", { parentId: entryId });
  const last = sets.at(-1)?.content as WorkoutSet | undefined;
  const id = newId();
  const writes: WorkoutWrite[] = [];
  const position = appendPosition(sets, writes);
  writes.push({
    kind: "workout_set",
    id,
    content: asJson({
      ...emptyWorkoutSet(entryId),
      position,
      type: last?.type === "warmup" ? "normal" : (last?.type ?? "normal"),
      weightKg: last?.weightKg ?? null,
    } satisfies WorkoutSet),
  });
  store.putMany(writes);
  return id;
}

type WorkoutWrite = { kind: string; id: string; content: JsonObject };

function appendPosition(rows: DeviceRecord[], writes: WorkoutWrite[], count = 1) {
  const next = Number(rows.at(-1)?.content?.position ?? 0) + 1;
  if (next + count - 1 <= MAX_POSITION) return next;
  if (rows.length + count > MAX_POSITION) throw new WorkoutActionError("This workout is full.");
  for (const [index, row] of rows.entries()) {
    if (!row.content || row.content.position === index + 1) continue;
    if (row.inFlight || row.fromRestore || (row.status !== "synced" && row.status !== "pending"))
      throw new WorkoutActionError("Resolve the sync issue before changing this workout’s order.");
    writes.push({ kind: row.kind, id: row.id, content: { ...row.content, position: index + 1 } });
  }
  return rows.length + 1;
}

function workoutEntry(
  workoutId: string,
  exercise: BuiltInExercise,
  position: number,
  restSeconds: number,
): WorkoutEntry {
  return {
    workoutId,
    exerciseId: exercise.id,
    exerciseName: exercise.name,
    exerciseType: exercise.type,
    position,
    supersetId: null,
    restSeconds,
    doubleDumbbellVolume: false,
  };
}

/**
 * Save sets missed from an exercise already in a finished workout, after the sets it has: all of
 * them or none. `opened` is the exercise as it was when the sets were typed, so sets typed for an
 * exercise that has since been replaced or removed aren't added to whatever is there now.
 */
export function addHistoricalSets(
  store: DeviceStore,
  workoutId: string,
  opened: { entryId: string; exerciseId: string; exerciseType: string },
  sets: readonly { id: string; content: WorkoutSet }[],
) {
  const changed = new WorkoutActionError("The workout or exercise changed. Reopen it to add sets.");
  const workout = store.get("workout", workoutId);
  const record = store.get("workout_exercise", opened.entryId);
  if (!workout?.content || workout.deleted || !record?.content || record.deleted) throw changed;
  const { endedAt } = workout.content as unknown as Workout;
  const entry = record.content as unknown as WorkoutEntry;
  if (
    !endedAt ||
    entry.workoutId !== workoutId ||
    entry.exerciseId !== opened.exerciseId ||
    entry.exerciseType !== opened.exerciseType
  )
    throw changed;
  if (!sets.length) throw new WorkoutActionError(`Enter a set for ${entry.exerciseName}.`);
  const ids = new Set<string>();
  for (const { id } of sets) {
    if (ids.has(id) || store.get("workout_set", id))
      throw new WorkoutActionError("These sets have already been saved.");
    ids.add(id);
  }
  const writes: WorkoutWrite[] = [];
  const existing = store.list("workout_set", { parentId: opened.entryId });
  const first = appendPosition(existing, writes, sets.length);
  for (const [index, set] of sets.entries()) {
    checkReserveWrite(store, set.content.repsInReserve);
    // A new set's RPE is null unless one was typed.
    if (set.content.rpe != null && !canRecordSetReserve(store, "rpe"))
      throw new WorkoutActionError("Finish syncing with a compatible server to edit RPE.");
    const logged: WorkoutSet = {
      ...set.content,
      workoutExerciseId: opened.entryId,
      position: first + index,
      completedAt: endedAt,
      planSlot: null,
    };
    const error = historicalSetError(entry.exerciseType, logged);
    if (error)
      throw new WorkoutActionError(
        `${entry.exerciseName}, set ${existing.length + index + 1}: ${error}`,
      );
    writes.push({ kind: "workout_set", id: set.id, content: asJson(logged) });
  }
  store.putMany(writes);
}

/** Why a set logged after the fact can't be saved, if it can't. */
function historicalSetError(type: string, logged: WorkoutSet): string | undefined {
  const missing = missingMeasurements(type, logged);
  if (missing.includes("reps")) return "Enter reps to log this set.";
  if (missing.includes("duration")) return "Enter a time to log this set.";
  if (type === "weight_distance" && logged.distanceMeters === null && logged.weightKg === null)
    return "Enter a weight or distance to log this set.";
  return setRangeError(logged);
}

export type HistoricalExercise = {
  /** The new entry's id, chosen when the sets were drafted so a repeated save can't add it twice. */
  entryId: string;
  exercise: BuiltInExercise;
  sets: { id: string; content: WorkoutSet }[];
};

/**
 * Add exercises missing from a finished workout, each with the sets done, in a single local
 * transaction. The sets are stamped with the workout's finish time, like sets added to an
 * exercise already there. Nothing is saved unless every exercise still matches the library and
 * every set is valid.
 */
export function addHistoricalExercises(
  store: DeviceStore,
  workoutId: string,
  additions: readonly HistoricalExercise[],
) {
  if (!additions.length) throw new WorkoutActionError("Select an exercise to add.");
  const workout = content<Workout>(store, "workout", workoutId);
  if (!workout.endedAt)
    throw new WorkoutActionError("The workout changed. Reopen it to add exercises.");
  const library = new Map(pickerLibrary(store).map((row) => [row.id, row]));
  const writes: WorkoutWrite[] = [];
  const first = appendPosition(
    store.list("workout_exercise", { parentId: workoutId }),
    writes,
    additions.length,
  );
  const ids = new Set<string>();
  for (const [index, { entryId, exercise: choice, sets }] of additions.entries()) {
    const exercise = library.get(choice.id);
    if (!exercise || exercise.name !== choice.name || exercise.type !== choice.type)
      throw new WorkoutActionError(`${choice.name} changed. Choose it again from the library.`);
    if (!sets.length) throw new WorkoutActionError(`Enter a set for ${exercise.name}.`);
    for (const id of [entryId, ...sets.map((set) => set.id)]) {
      if (ids.has(id) || store.get("workout_exercise", id) || store.get("workout_set", id))
        throw new WorkoutActionError("These exercises have already been saved.");
      ids.add(id);
    }
    writes.push({
      kind: "workout_exercise",
      id: entryId,
      content: entryContent(workoutEntry(workoutId, exercise, first + index, 0)),
    });
    for (const [position, set] of sets.entries()) {
      checkReserveWrite(store, set.content.repsInReserve);
      // A new set's RPE is null unless one was typed.
      if (set.content.rpe != null && !canRecordSetReserve(store, "rpe"))
        throw new WorkoutActionError("Finish syncing with a compatible server to edit RPE.");
      const logged: WorkoutSet = {
        ...set.content,
        workoutExerciseId: entryId,
        position: position + 1,
        completedAt: workout.endedAt,
        planSlot: null,
      };
      const error = historicalSetError(exercise.type, logged);
      if (error) throw new WorkoutActionError(`${exercise.name}, set ${position + 1}: ${error}`);
      writes.push({ kind: "workout_set", id: set.id, content: asJson(logged) });
    }
  }
  store.putMany(writes);
}

function appendExercises(
  store: DeviceStore,
  workoutId: string,
  entries: { id: string; exercise: BuiltInExercise }[],
  defaultRestSeconds: number,
) {
  const writes: WorkoutWrite[] = [];
  const first = appendPosition(
    store.list("workout_exercise", { parentId: workoutId }),
    writes,
    entries.length,
  );
  const rest = workoutRest(store, workoutId) ?? defaultRestSeconds;
  for (const [index, { id, exercise }] of entries.entries()) {
    writes.push(
      {
        kind: "workout_exercise",
        id,
        content: entryContent(workoutEntry(workoutId, exercise, first + index, rest)),
      },
      { kind: "workout_set", id: newId(), content: asJson(emptyWorkoutSet(id)) },
    );
  }
  store.putMany(writes);
}

/** Adds an exercise at the end of the workout, with one empty set. */
export function addExercise(
  store: DeviceStore,
  workoutId: string,
  exercise: BuiltInExercise,
  defaultRestSeconds: number,
): string {
  const id = newId();
  appendExercises(store, workoutId, [{ id, exercise }], defaultRestSeconds);
  return id;
}

/** Resolve the picker choices against the current catalog, then save the ordered batch together. */
export function addSelectedExercises(
  store: DeviceStore,
  workoutId: string,
  selected: readonly BuiltInExercise[],
  defaultRestSeconds: number,
): string[] {
  if (!selected.length) throw new WorkoutActionError("Select an exercise to add.");
  if (content<Workout>(store, "workout", workoutId).endedAt)
    throw new WorkoutActionError("This workout has finished.");
  const library = new Map(pickerLibrary(store).map((exercise) => [exercise.id, exercise]));
  const entries = selected.map((choice) => {
    const exercise = library.get(choice.id);
    if (!exercise || exercise.type !== choice.type || exercise.name !== choice.name)
      throw new WorkoutActionError(`${choice.name} changed. Review your selection and try again.`);
    return { id: newId(), exercise };
  });
  appendExercises(store, workoutId, entries, defaultRestSeconds);
  return entries.map(({ id }) => id);
}

function activeEntry(store: DeviceStore, workoutId: string, entryId: string) {
  const entry = content<WorkoutEntry>(store, "workout_exercise", entryId);
  if (entry.workoutId !== workoutId || content<Workout>(store, "workout", workoutId).endedAt) {
    throw new WorkoutActionError("This exercise is no longer in the current workout.");
  }
  return entry;
}

/** The running workout's exercise entries, in order. */
function workoutEntries(store: DeviceStore, workoutId: string) {
  return store.list("workout_exercise", { parentId: workoutId }).flatMap((record) =>
    record.content
      ? [
          {
            id: record.id,
            content: record.content as unknown as WorkoutEntry,
            conflict: record.status === "conflict",
          },
        ]
      : [],
  );
}

/** Refuses a change to entries of which one waits for a sync review. */
function checkReviewed(changed: readonly { conflict: boolean }[]) {
  if (changed.some((item) => item.conflict))
    throw new WorkoutActionError("Review the exercise with a sync issue before changing it.");
}

/** The highest superset number the contract allows. */
const SUPERSET_ID_MAX = 1000;

/**
 * A number for a new superset that isn't in use, picked at random, so that supersets made on two
 * devices at once are unlikely to share one and merge when they sync.
 */
function newSupersetId(used: ReadonlySet<number | null | undefined>) {
  const free = Array.from({ length: SUPERSET_ID_MAX + 1 }, (_, i) => i).filter((i) => !used.has(i));
  const id = free[Math.floor(Math.random() * free.length)];
  if (id === undefined) throw new WorkoutActionError("This workout has too many supersets.");
  return id;
}

/**
 * Set the rest after the next sets of this exercise in the running workout. In a superset it is the
 * rest after each round, which every member is given; `originalSeconds` is the round's rest (that of
 * its last member) as it was shown.
 */
export function setExerciseRest(
  store: DeviceStore,
  workoutId: string,
  entryId: string,
  text: string,
  originalSeconds?: number,
) {
  const entry = activeEntry(store, workoutId, entryId);
  const restSeconds = parseRestSeconds(text);
  if (restSeconds === null) throw new WorkoutActionError("Enter 0–3600 seconds of rest.");
  const entries = workoutEntries(store, workoutId);
  const index = entries.findIndex((item) => item.id === entryId);
  const members = supersetMembers(
    entries.map((item) => item.content.supersetId),
    index,
  ).flatMap((i) => entries[i] ?? []);
  const own = entries.find((item) => item.id === entryId) ?? {
    id: entryId,
    content: entry,
    conflict: false,
  };
  const round = members.length > 0 ? members : [own];
  const changed = round.filter((item) => item.content.restSeconds !== restSeconds);
  if (changed.length === 0) return;
  checkReviewed(changed);
  if (originalSeconds !== undefined && originalSeconds !== round.at(-1)?.content.restSeconds)
    throw new WorkoutActionError(
      "Exercise rest changed. Reopen the exercise controls to see the latest time.",
    );
  store.putMany(
    changed.map((item) => ({
      kind: "workout_exercise",
      id: item.id,
      content: asJson({ ...item.content, restSeconds }),
    })),
  );
}

const supersetsOf = (entries: ReturnType<typeof workoutEntries>) =>
  entries.map((item) => ({ id: item.id, supersetId: item.content.supersetId ?? null }));

/**
 * Stores a new order and superset membership of a running workout's entries, where only `movedId`
 * may have changed place. Its sets and original routine targets follow its stable ID.
 */
function writeOrder(
  store: DeviceStore,
  entries: ReturnType<typeof workoutEntries>,
  order: { id: string; supersetId: number | null }[],
  movedId: string,
) {
  const byId = new Map(entries.map((item) => [item.id, item.content]));
  const placed = order.flatMap((item) => {
    const content = byId.get(item.id);
    return content ? [{ id: item.id, content: { ...content, supersetId: item.supersetId } }] : [];
  });
  const moved = placed.findIndex((item) => item.id === movedId);
  const entry = placed[moved];
  if (entry && entries[moved]?.id !== movedId) {
    const before = placed[moved - 1]?.content.position;
    const after = placed[moved + 1]?.content.position;
    const low = typeof before === "number" ? before : -MAX_POSITION;
    const high = typeof after === "number" ? after : MAX_POSITION;
    const position =
      before === undefined ? high - 1 : after === undefined ? low + 1 : (low + high) / 2;
    if (low < position && position < high) entry.content.position = position;
    // Adjacent ties, exhausted floating-point precision, or the protocol bound leave no gap.
    else
      placed.forEach((item, i) => {
        item.content.position = i + 1;
      });
  }
  const changes = placed.flatMap((item) =>
    jsonEqual(asJson(item.content), asJson(byId.get(item.id) ?? {}))
      ? []
      : [{ kind: "workout_exercise", id: item.id, content: asJson(item.content) }],
  );
  if (changes.length === 0) return;
  const changedIds = new Set(changes.map((change) => change.id));
  checkReviewed(entries.filter((item) => changedIds.has(item.id)));
  store.putMany(changes);
}

/**
 * Makes an exercise of the running workout a superset with the one before it, or adds it to that
 * one's superset (see pairWithPrevious). Refused when `previousId` is no longer just before it, or
 * when it has joined another superset since.
 */
export function supersetWithPrevious(
  store: DeviceStore,
  workoutId: string,
  entryId: string,
  previousId: string,
) {
  activeEntry(store, workoutId, entryId);
  const entries = workoutEntries(store, workoutId);
  const plain = supersetsOf(entries);
  const grouped = pairWithPrevious(plain, previousId, entryId, newSupersetId);
  if (grouped === plain)
    throw new WorkoutActionError("The exercises changed. Check their order and try again.");
  writeOrder(store, entries, grouped, entryId);
}

/**
 * Takes an exercise of the running workout out of its superset (see leaveKeepingSupersets).
 * Refused when it is no longer in the superset that was shown (`shownSupersetId`).
 */
export function leaveWorkoutSuperset(
  store: DeviceStore,
  workoutId: string,
  entryId: string,
  shownSupersetId: number | null,
) {
  const entry = activeEntry(store, workoutId, entryId);
  if ((entry.supersetId ?? null) !== shownSupersetId)
    throw new WorkoutActionError("The superset changed. Check it and try again.");
  const entries = workoutEntries(store, workoutId);
  writeOrder(store, entries, leaveKeepingSupersets(supersetsOf(entries), entryId), entryId);
}

/** Reorder the actual entries, keeping supersets together (see moveKeepingSupersets). */
export function moveWorkoutExercise(
  store: DeviceStore,
  workoutId: string,
  entryId: string,
  direction: -1 | 1,
) {
  activeEntry(store, workoutId, entryId);
  const entries = workoutEntries(store, workoutId);
  writeOrder(
    store,
    entries,
    moveKeepingSupersets(supersetsOf(entries), entryId, direction),
    entryId,
  );
}

export function exerciseRemovalSnapshot(store: DeviceStore, entryId: string) {
  return {
    entry: store.get("workout_exercise", entryId),
    sets: store.list("workout_set", { parentId: entryId }),
    server: store.serverDescendants("workout_exercise", entryId),
  };
}

export function removeWorkoutExercise(
  store: DeviceStore,
  workoutId: string,
  entryId: string,
  reviewed?: ReturnType<typeof exerciseRemovalSnapshot>,
) {
  activeEntry(store, workoutId, entryId);
  if (reviewed && !jsonEqual(reviewed, exerciseRemovalSnapshot(store, entryId)))
    throw new WorkoutActionError("The exercise changed. Review it before removing it.");
  store.delete("workout_exercise", entryId);
}

const SET_VALUES = [
  "weightKg",
  "reps",
  "distanceMeters",
  "durationSeconds",
  "count",
  "rpe",
  "repsInReserve",
] as const satisfies readonly (keyof WorkoutSet)[];

/**
 * Whether a swap may record the planned exercise it replaced: always without an account, and once
 * sync settles on a release that has the field, so a signed-in swap never leaves the entry
 * partially synced on a server without it.
 */
function canLinkReplacement(store: DeviceStore): boolean {
  const { account, release, refreshFrom, restoring } = store.syncState();
  return (
    account === null ||
    (!refreshFrom &&
      !restoring &&
      release !== null &&
      store.contract.fieldNames("workout_exercise", release).includes("replacedPlanExercise"))
  );
}

/**
 * Swap the exercise of an entry nothing has been logged for yet, keeping its place, rest and
 * its sets with their types. The sets' values and routine targets are cleared, even when the new
 * exercise is measured the same way: they were for the exercise replaced. `shownExerciseId` is the
 * exercise the lifter chose to replace: a change meanwhile refuses the swap.
 */
export function replaceWorkoutExercise(
  store: DeviceStore,
  workoutId: string,
  entryId: string,
  shownExerciseId: string,
  choice: BuiltInExercise,
) {
  const entry = activeEntry(store, workoutId, entryId);
  const record = store.get("workout_exercise", entryId);
  if (record?.status === "conflict" || entry.exerciseId !== shownExerciseId)
    throw new WorkoutActionError("The exercise changed. Review it before replacing it.");
  const exercise = pickerLibrary(store).find((item) => item.id === choice.id);
  if (!exercise || exercise.type !== choice.type || exercise.name !== choice.name)
    throw new WorkoutActionError(`${choice.name} changed. Choose the exercise again.`);
  if (exercise.id === entry.exerciseId) return;
  const sets = store.list("workout_set", { parentId: entryId });
  if (sets.some((set) => set.status === "conflict" || !set.content))
    throw new WorkoutActionError(
      "Review the sets with a sync issue before replacing the exercise.",
    );
  if (sets.some((set) => set.content?.completedAt != null))
    throw new WorkoutActionError(
      "A set of this exercise is logged. Undo it to replace the exercise.",
    );
  // The planned exercise the entry stands in for, so the routine update can list the swap as one
  // replaced exercise wherever the entry has moved. Swapping it again keeps that link.
  const planned =
    sets
      .map((set) => (set.content as unknown as WorkoutSet | null)?.planSlot)
      .find((slot) => slot != null)?.exercise ?? entry.replacedPlanExercise;
  const writes: WorkoutWrite[] = [
    {
      kind: "workout_exercise",
      id: entryId,
      content: entryContent({
        ...entry,
        exerciseId: exercise.id,
        exerciseName: exercise.name,
        exerciseType: exercise.type,
        // Counting dumbbells twice was a choice for the exercise replaced.
        doubleDumbbellVolume: false,
        ...(typeof planned === "number" &&
          canLinkReplacement(store) && { replacedPlanExercise: planned }),
      }),
    },
  ];
  for (const set of sets) {
    const values = set.content as unknown as WorkoutSet;
    // Only fields the set already has: an older sync server may not know the newer ones.
    const updated: WorkoutSet = { ...values, ...(values.planSlot != null && { planSlot: null }) };
    for (const field of SET_VALUES) if (field in updated) updated[field] = null;
    if (!jsonEqual(asJson(updated), asJson(values)))
      writes.push({ kind: "workout_set", id: set.id, content: asJson(updated) });
  }
  store.putMany(writes);
}

/**
 * When a workout that started at `startedAt` ends if it lasted `seconds`: never before its start
 * and never after now, or the duration is refused.
 */
export function durationEnd(startedAt: string, seconds: number, now = Date.now()): string {
  const end = Date.parse(startedAt) + seconds * 1000;
  if (!Number.isFinite(end) || seconds < 0 || end > now)
    throw new WorkoutActionError("Enter a duration that ends between the workout start and now.");
  return new Date(end).toISOString();
}

/**
 * Ends the workout now, or after `durationSeconds` when the lifter set how long it lasted (see
 * durationEnd). Provisional rules: sets that were never logged are removed, and so are local-only
 * exercises left without sets; an untitled workout is named after the time of day it started.
 * With `routineUpdate` (see routineUpdate), the routine it started from is saved with it, refused
 * if that routine changed since the update was worked out. Without an account, swaps drop the link
 * to the exercise they replaced: only the routine update reads it, and a server without the field
 * would leave the entry partially synced once the phone signs in.
 */
export function finishWorkout(
  store: DeviceStore,
  workoutId: string,
  details: Partial<Pick<Workout, "title">> & {
    countForRoutine: boolean;
    durationSeconds?: number;
    /** A note on the whole workout, written on the finish screen; blank adds none. */
    note?: { text: string; pinned: boolean };
    routineUpdate?: Pick<RoutineUpdate, "routineId" | "opened" | "next">;
  },
  original?: Partial<Pick<Workout, "title" | "startedAt" | "endedAt">>,
): void {
  const workout = content<Workout>(store, "workout", workoutId);
  if (workout.endedAt) throw new WorkoutActionError("This workout has already finished.");
  if (original) checkWorkoutDraft(workout, original, details);
  const endedAt =
    details.durationSeconds === undefined
      ? new Date(Math.max(Date.now(), Date.parse(workout.startedAt))).toISOString()
      : durationEnd(workout.startedAt, details.durationSeconds);
  const entries = store.list("workout_exercise", { parentId: workoutId });
  const removals: { kind: string; id: string }[] = [];
  const unlinked: WorkoutWrite[] = [];
  const signedOut = store.syncState().account === null;
  let hasLoggedSet = false;
  for (const entry of entries) {
    const sets = store.list("workout_set", { parentId: entry.id });
    const unlogged = sets.filter((set) => !set.content?.completedAt);
    const empty = unlogged.length === sets.length;
    hasLoggedSet ||= !empty;
    if (
      (empty && (entry.problem || entry.inFlight)) ||
      unlogged.some((set) => set.problem || set.inFlight)
    ) {
      throw new WorkoutActionError(
        "Finish syncing and review workout or set conflicts before finishing.",
      );
    }
    // A shared entry can gain a corrected or entirely new set after Finish, even while offline.
    // Keep the entry and delete each skipped set against its own revision.
    if (empty && store.isLocalOnlyTree("workout_exercise", entry.id)) {
      removals.push({ kind: "workout_exercise", id: entry.id });
    } else {
      for (const set of unlogged) removals.push({ kind: "workout_set", id: set.id });
      if (signedOut && entry.content?.replacedPlanExercise != null)
        unlinked.push({
          kind: "workout_exercise",
          id: entry.id,
          content: { ...entry.content, replacedPlanExercise: null },
        });
    }
  }
  if (!hasLoggedSet) throw new WorkoutActionError("Log at least one set, or discard the workout.");
  if (store.get("workout", workoutId)?.problem)
    throw new WorkoutActionError("Review the workout sync issue before finishing.");
  const finished: Workout = {
    ...workout,
    title:
      (details.title?.trim().slice(0, LIMITS.titleLength) ?? workout.title) ||
      autoTitle(workout.startedAt),
    routineId: details.countForRoutine ? workout.routineId : null,
    endedAt,
  };
  const writes = [{ kind: "workout", id: workoutId, content: asJson(finished) }, ...unlinked];
  if (details.routineUpdate) writes.push(routineWrite(store, workout, details.routineUpdate));
  // Not counted for its routine, the workout has no later workouts for its pinned notes.
  if (finished.routineId === null)
    for (const note of store.list("workout_note", { parentId: workoutId }))
      if (note.content?.pinned === true)
        writes.push({
          kind: "workout_note",
          id: note.id,
          content: { ...note.content, pinned: false },
        });
  const noteText = details.note?.text.trim();
  if (noteText) {
    const reason = workoutNoteReadOnlyReason(store);
    if (reason) throw new WorkoutActionError(reason);
    writes.push({
      kind: "workout_note",
      id: newId(),
      content: {
        workoutId,
        // Only a workout counted for its routine has later workouts for a pin to show in.
        pinned: !!details.note?.pinned && finished.routineId !== null,
        text: checkedNoteText(noteText),
        // Written now, which is after the workout started even when its duration was set to zero.
        createdAt: new Date(Math.max(Date.now(), Date.parse(workout.startedAt) + 1)).toISOString(),
        agent: null,
      },
    });
  }
  store.putAndDelete(writes, removals);
}

/** The routine with the workout's plan, refused if it changed since the update was worked out. */
function routineWrite(
  store: DeviceStore,
  workout: Workout,
  { routineId, opened, next }: Pick<RoutineUpdate, "routineId" | "opened" | "next">,
) {
  const record = store.get("routine", routineId);
  if (
    routineId !== workout.routineId ||
    !record?.content ||
    record.deleted ||
    record.problem ||
    record.fromRestore ||
    !jsonEqual(record.content.exercises, opened)
  )
    throw new WorkoutActionError(
      "The routine changed while you trained. Review the summary and save again.",
    );
  return {
    kind: "routine",
    id: routineId,
    content: asJson({ ...record.content, exercises: next }),
  };
}

/** Deletes the workout and everything in it. */
export function discardWorkout(store: DeviceStore, workoutId: string): void {
  store.delete("workout", workoutId);
  forgetWorkoutDrafts(store, workoutId);
}

/** A stale screen must never discard a finished or replacement session. */
export function discardActiveWorkout(store: DeviceStore, workoutId: string) {
  checkActiveDiscard(store, workoutId);
  discardWorkout(store, workoutId);
}

/** Refuses unless the workout is the active one and can be discarded as it stands. */
export function checkActiveDiscard(store: DeviceStore, workoutId: string) {
  const active = store.activeWorkout();
  if (
    active?.id !== workoutId ||
    active.status === "conflict" ||
    (active.server && (active.server.state !== "live" || active.server.content?.endedAt != null))
  )
    throw new WorkoutActionError("The active workout changed. Review it before discarding.");
}

type WorkoutDetailsPatch = Partial<Pick<Workout, "title">> & {
  durationSeconds?: number;
};

function checkWorkoutDraft(
  workout: Workout,
  original: Partial<Workout>,
  patch: WorkoutDetailsPatch,
) {
  const changed = (["title"] as const).some(
    (field) => patch[field] !== undefined && workout[field] !== original[field],
  );
  if (
    changed ||
    (patch.durationSeconds !== undefined &&
      (workout.startedAt !== original.startedAt || workout.endedAt !== original.endedAt))
  )
    throw new WorkoutActionError(
      "Workout details changed. Reopen the editor to see the latest version.",
    );
}

export function workoutRest(store: DeviceStore, id: string): number | null {
  const row = store.get("workout_rest", id);
  return typeof row?.content?.seconds === "number" && !row.deleted ? row.content.seconds : null;
}

export function workoutRestReadOnlyReason(store: DeviceStore): string | null {
  const { account, release, refreshFrom, restoring } = store.syncState();
  if (account === null) return null;
  if (!release || !store.contract.featureAvailable("workout_rest", release))
    return "Update the connected server to change workout rest.";
  if (restoring || refreshFrom) return "Workout rest will be editable when this sync finishes.";
  return null;
}

interface WorkoutRestEdit {
  originalSeconds: number | null;
  seconds: number | null;
  /** Entry IDs and rest values seen when the user opened the editor. */
  applyTo?: ReadonlyMap<string, number>;
}

/** Save only the running workout fields the lifter changed. */
export function updateRunningWorkoutDetails(
  store: DeviceStore,
  workoutId: string,
  original: Workout,
  patch: Partial<Pick<Workout, "title">>,
  rest?: WorkoutRestEdit,
) {
  const workout = content<Workout>(store, "workout", workoutId);
  if (workout.endedAt) throw new WorkoutActionError("This workout has already finished.");
  checkWorkoutDraft(workout, original, patch);
  const records = [];
  if (rest) {
    const reason = workoutRestReadOnlyReason(store);
    if (reason) throw new WorkoutActionError(reason);
    if (store.get("workout_rest", workoutId)?.status === "conflict")
      throw new WorkoutActionError("Review the sync issue before changing workout rest.");
    if (workoutRest(store, workoutId) !== rest.originalSeconds)
      throw new WorkoutActionError(
        "Workout rest changed. Reopen the editor to see the latest value.",
      );
    if (rest.seconds !== null && parseRestSeconds(String(rest.seconds)) !== rest.seconds)
      throw new WorkoutActionError("Enter 0–3600 seconds of rest.");
    if (rest.seconds !== rest.originalSeconds)
      records.push({
        kind: "workout_rest",
        id: workoutId,
        content: { workoutId, seconds: rest.seconds },
      });
    if (rest.applyTo) {
      if (rest.seconds === null)
        throw new WorkoutActionError("Enter a rest time to apply to the exercises already here.");
      const entries = store.list("workout_exercise", { parentId: workoutId });
      if (
        entries.length !== rest.applyTo.size ||
        entries.some((entry) => rest.applyTo?.get(entry.id) !== entry.content?.restSeconds)
      )
        throw new WorkoutActionError(
          "The exercises or their rest times changed. Reopen the editor before applying to all.",
        );
      for (const entry of entries) {
        if (entry.content && entry.content.restSeconds !== rest.seconds)
          records.push({
            kind: "workout_exercise",
            id: entry.id,
            content: { ...entry.content, restSeconds: rest.seconds },
          });
      }
    }
  }
  if (Object.keys(patch).length)
    records.push({
      kind: "workout",
      id: workoutId,
      content: asJson({
        ...workout,
        title: patch.title?.trim() ?? workout.title,
      }),
    });
  if (records.length) store.putMany(records);
}

/** Correct only the saved workout fields the lifter edited. Keep the start time and routine link. */
export function updateWorkoutDetails(
  store: DeviceStore,
  workoutId: string,
  patch: WorkoutDetailsPatch,
  original?: Workout,
) {
  const workout = content<Workout>(store, "workout", workoutId);
  if (!workout.endedAt)
    throw new WorkoutActionError("Finish the workout before editing its details.");
  if (original) checkWorkoutDraft(workout, original, patch);
  const title = patch.title === undefined ? workout.title : patch.title.trim();
  if (patch.title !== undefined && !title) throw new WorkoutActionError("Enter a workout name.");
  let endedAt = workout.endedAt;
  if (patch.durationSeconds !== undefined)
    endedAt = durationEnd(workout.startedAt, patch.durationSeconds);
  store.put(
    "workout",
    workoutId,
    asJson({
      ...workout,
      title,
      endedAt,
    }),
  );
}

export function removeWorkoutSet(store: DeviceStore, setId: string, opened?: OpenedSet) {
  const set = editableSet(store, setId);
  if (opened) {
    checkSetExercise(store, setId, set, opened);
    if (
      !jsonEqual(
        { ...set, completedAt: set.completedAt ?? null },
        { ...opened.values, completedAt: opened.values.completedAt ?? null },
      )
    )
      throw new WorkoutActionError("This set changed. Reopen the set before removing it.");
  }
  const entry = content<WorkoutEntry>(store, "workout_exercise", set.workoutExerciseId);
  const workout = content<Workout>(store, "workout", entry.workoutId);
  if (workout.endedAt && set.completedAt) {
    const entries = store.list("workout_exercise", { parentId: entry.workoutId });
    const others = store.list("workout_set", { parentIds: entries.map((item) => item.id) });
    if (!others.some((other) => other.id !== setId && other.content?.completedAt)) {
      throw new WorkoutActionError(
        "This is the only logged set. To remove the session, choose Delete workout in Edit workout.",
      );
    }
  }
  store.delete("workout_set", setId);
}
