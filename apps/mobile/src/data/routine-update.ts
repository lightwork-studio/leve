import { jsonEqual } from "@leve/contract";
import { type ExerciseType, isRepBased, LIMITS, usesMetric } from "@leve/core";
import type { DeviceStore } from "@leve/storage";
import type { WorkoutPlan } from "../model/types.ts";
import { customExerciseNames } from "./custom-exercises.ts";
import { newId } from "./ids.ts";
import { readWorkoutTree } from "./read.ts";
import type { StoredPlan } from "./routine-actions.ts";
import { hasSyncIssues } from "./routine-from-workout.ts";

/**
 * What finishing a workout would write into the routine it started from, so the routine plans what
 * was done: the exercises and sets as saved, in the workout's order, with their rest and
 * supersets, and each logged set's values as the new target.
 */
export interface RoutineUpdate {
  routineId: string;
  title: string;
  /** The routine's exercises as stored now: saving refuses if they change before it. */
  opened: StoredPlan;
  next: StoredPlan;
  /** What happens to each exercise, in the routine's new order, removed ones where they were. */
  exercises: ExerciseChange[];
  /**
   * Every exercise of the routine before and after, in the order the changes are listed: what
   * pickedPlan builds from when some changes are left out.
   */
  slots: Slot[];
}

/**
 * One place in the routine: the exercise as planned (`before`), as the workout plans it (`after`),
 * or both. Both with different ids is a replaced exercise. `key` stays the same each time the
 * update is worked out, so a change left out on the summary is still found when it saves.
 */
export interface Slot {
  key: string;
  before?: PlanExercise;
  after?: PlanExercise;
}

type PlanExercise = StoredPlan[number];

/**
 * One exercise's part in the update. An exercise done as planned has none, and neither has one
 * skipped (nothing logged): it stays as planned.
 */
export type ExerciseChange = { key: string } & (
  | { kind: "added"; after: PlanExercise }
  | { kind: "removed"; before: PlanExercise }
  /**
   * Removed where an exercise was added in its place, as replacing one in a workout does. `moved`:
   * the place itself moved among the exercises the routine keeps.
   */
  | { kind: "replaced"; before: PlanExercise; after: PlanExercise; moved: boolean }
  | {
      kind: "changed";
      before: PlanExercise;
      after: PlanExercise;
      setsAdded: number;
      setsRemoved: number;
      /** A kept set's targets or the order of the kept sets changed. */
      targets: boolean;
      rest: boolean;
      /** It joined a superset, left one, or has new superset partners. */
      superset: "joined" | "left" | "new" | null;
      /** It moved among the exercises the routine keeps (not merely passed by one that moved). */
      moved: boolean;
      /** Nothing of it was logged: its sets stay as planned. */
      skipped: boolean;
    }
);
type PlanSet = PlanExercise["sets"][number];

/**
 * The update for the workout in progress, or null when there is none to offer: the workout has no
 * routine, the routine is gone, has a sync issue or changed since the workout started (an update
 * would undo that edit), the workout has a sync issue, the result wouldn't fit in a routine, or
 * nothing would change.
 *
 * An exercise the routine planned keeps its id, name and rep mode; a set it planned keeps its id,
 * rep range and effort target. An exercise whose planned sets all went is still matched to an
 * unused plan entry of the same exercise. Sets and exercises the workout added are planned as
 * logged, without an effort target. A rep-range exercise keeps its ranges (and the reps planned
 * before them) and takes only the other values, and a set added to it takes the range of the set
 * before it. A planned set or exercise that was skipped (left unlogged) stays as planned; only one
 * removed during the workout leaves the routine. Sets and exercises added but never logged are
 * left out.
 */
export function routineUpdate(store: DeviceStore, workoutId: string): RoutineUpdate | null {
  const outcome = routineUpdateOutcome(store, workoutId);
  return typeof outcome === "object" ? outcome : null;
}

/**
 * The update as routineUpdate works it out, or why there is none: "unchanged" when the workout
 * has no routine or nothing would change, "blocked" when the routine or workout stands in the way
 * (the routine changed, went or has a sync issue, the workout has one, or it wouldn't fit).
 */
export function routineUpdateOutcome(
  store: DeviceStore,
  workoutId: string,
): RoutineUpdate | "unchanged" | "blocked" {
  const tree = readWorkoutTree(store, workoutId);
  const workout = tree?.workout.content;
  if (!tree || !workout?.routineId || !workout.initialPlan || workout.endedAt) return "unchanged";
  const record = store.get("routine", workout.routineId);
  if (!record?.content || record.deleted || record.problem || record.fromRestore) return "blocked";
  const opened = record.content.exercises as unknown as StoredPlan;
  if (!jsonEqual(planShape(opened), planShape(workout.initialPlan.exercises))) return "blocked";
  if (hasSyncIssues(store, tree)) return "blocked";

  const names = customExerciseNames(store);
  const done = (entry: (typeof tree.entries)[number]) =>
    entry.sets.some(({ content }) => content.completedAt !== null);
  // Each exercise's plan entry: first by its sets' targets, then, for one with a logged set whose
  // planned sets all went, by exercise.
  const fits = (index: number | undefined, entry: (typeof tree.entries)[number]["entry"]) =>
    index !== undefined &&
    opened[index]?.exerciseId === entry.content.exerciseId &&
    opened[index]?.exerciseType === entry.content.exerciseType;
  const slots = new Map<string, number>();
  const used = new Set<number>();
  for (const { entry, sets } of tree.entries) {
    const slot = sets.find(({ content }) => content.planSlot)?.content.planSlot?.exercise;
    if (slot !== undefined && fits(slot, entry) && !used.has(slot)) {
      slots.set(entry.id, slot);
      used.add(slot);
    }
  }
  for (const item of tree.entries) {
    const { entry } = item;
    if (slots.has(entry.id) || !done(item)) continue;
    const slot = opened.findIndex((_, index) => !used.has(index) && fits(index, entry));
    if (slot >= 0) {
      slots.set(entry.id, slot);
      used.add(slot);
    }
  }
  // An exercise swapped in for a planned one no other entry took: the two are one replaced exercise.
  const stoodIn = new Map<string, number>();
  for (const { entry } of tree.entries) {
    const slot = entry.content.replacedPlanExercise;
    if (slots.has(entry.id) || typeof slot !== "number" || used.has(slot) || !opened[slot])
      continue;
    if (fits(slot, entry)) continue;
    stoodIn.set(entry.id, slot);
    used.add(slot);
  }

  const next: StoredPlan = [];
  const skipped = new Set<string>();
  // A new exercise gets a new id each time this runs: it is known by its workout entry instead.
  const keys = new Map<string, string>();
  // Each new exercise swapped in for a planned one, with the plan id of the one it replaced.
  const replaced = new Map<string, string>();
  for (const { entry, sets } of tree.entries) {
    const { exerciseId, exerciseName, supersetId, restSeconds } = entry.content;
    const exerciseType = entry.content.exerciseType as ExerciseType;
    const slot = slots.get(entry.id);
    const planned = slot === undefined ? undefined : opened[slot];
    const useRepRange = planned?.useRepRange ?? false;
    const repBased = isRepBased(exerciseType);
    const usedSets = new Set<number>();
    const planSets: PlanSet[] = [];
    for (const { content: set } of sets) {
      const planSet = set.planSlot?.exercise === slot ? set.planSlot?.set : undefined;
      const target =
        planned && planSet !== undefined && !usedSets.has(planSet)
          ? planned.sets[planSet]
          : undefined;
      if (target && planSet !== undefined) usedSets.add(planSet);
      if (set.completedAt === null) {
        // Skipped: a planned set stays as planned, an added one goes.
        if (target) planSets.push(target);
        continue;
      }
      const range = target ?? planSets.at(-1) ?? planned?.sets[0];
      planSets.push({
        ...(target ?? { id: newId(), rpe: null }),
        type: set.type,
        weightKg: usesMetric(exerciseType, "weight") ? set.weightKg : null,
        // A rep-range set keeps the reps it planned before it had a range, for when it hasn't one.
        reps: repBased && !useRepRange ? set.reps : (target?.reps ?? null),
        repRangeMin: useRepRange ? (range?.repRangeMin ?? null) : (target?.repRangeMin ?? null),
        repRangeMax: useRepRange ? (range?.repRangeMax ?? null) : (target?.repRangeMax ?? null),
        durationSeconds: usesMetric(exerciseType, "duration") ? set.durationSeconds : null,
        distanceMeters: usesMetric(exerciseType, "distance") ? set.distanceMeters : null,
        count: usesMetric(exerciseType, "count") ? set.count : null,
      });
    }
    // Every set of it removed, or added and never logged: the exercise goes.
    if (!planSets.length) continue;
    if (planSets.length > LIMITS.routineMaxSets) return "blocked";
    if (planned && !sets.some(({ content }) => content.completedAt !== null))
      skipped.add(planned.id);
    const id = planned?.id ?? newId();
    if (!planned) keys.set(id, `entry:${entry.id}`);
    const stoodFor = opened[stoodIn.get(entry.id) ?? -1];
    if (stoodFor) replaced.set(id, stoodFor.id);
    next.push({
      ...(planned ?? {
        id,
        exerciseId,
        // A new exercise of the user's own is planned under its current name.
        exerciseName: names.get(exerciseId) ?? exerciseName,
        exerciseType,
      }),
      supersetId,
      restSeconds,
      useRepRange,
      sets: planSets,
    });
  }
  if (next.length > LIMITS.routineMaxExercises) return "blocked";
  // A superset left with one member (its partner added and never logged) is no superset.
  const members = new Map<number, number>();
  for (const { supersetId } of next)
    if (supersetId != null) members.set(supersetId, (members.get(supersetId) ?? 0) + 1);
  for (const [index, exercise] of next.entries())
    if (exercise.supersetId != null && members.get(exercise.supersetId) === 1)
      next[index] = { ...exercise, supersetId: null };
  if (!next.length || jsonEqual(planShape(opened), planShape(next))) return "unchanged";
  const places = planSlots(opened, next, keys, replaced);
  const exercises = exerciseChanges(opened, next, skipped, places);
  // Only what the summary can show counts, so the list always matches the offer.
  if (!exercises.length) return "unchanged";
  return {
    routineId: workout.routineId,
    title: String(record.content.title),
    opened,
    next,
    exercises,
    slots: places,
  };
}

/**
 * The routine's exercises before and after, in the routine's new order with each removed exercise
 * listed after the kept one it followed. A run of removed exercises followed straight away by a run
 * of added ones is paired up in order, first with first: replacing an exercise in a workout leaves
 * the new one where the old one was. `replaced` pairs a new exercise (by plan id) with the removed
 * one it was swapped in for, wherever either sits, in the new one's place. `keys` names the new
 * exercises (by plan id); without one, a new exercise is known by its plan id.
 */
export function planSlots(
  opened: StoredPlan,
  next: StoredPlan,
  keys: ReadonlyMap<string, string> = new Map(),
  replaced: ReadonlyMap<string, string> = new Map(),
): Slot[] {
  const before = new Map(opened.map((exercise) => [exercise.id, exercise]));
  const nextIds = new Set(next.map(({ id }) => id));
  // Each new exercise's replaced one, and the other way round.
  const swappedFor = new Map<string, PlanExercise>();
  const swappedOut = new Map<string, string>();
  for (const [id, old] of replaced) {
    const was = before.get(old);
    if (!was || !nextIds.has(id) || before.has(id) || nextIds.has(old) || swappedOut.has(old))
      continue;
    swappedFor.set(id, was);
    swappedOut.set(old, id);
  }
  // A removed exercise follows the replacement of one it followed, as it would follow that one.
  const removedAfter = new Map<string | null, PlanExercise[]>();
  let last: string | null = null;
  for (const exercise of opened) {
    if (nextIds.has(exercise.id)) last = exercise.id;
    else if (swappedOut.has(exercise.id)) last = swappedOut.get(exercise.id) ?? last;
    else removedAfter.set(last, [...(removedAfter.get(last) ?? []), exercise]);
  }
  const listed: Slot[] = [];
  const removed = (id: string | null) => {
    for (const exercise of removedAfter.get(id) ?? [])
      listed.push({ key: exercise.id, before: exercise });
  };
  removed(null);
  for (const after of next) {
    const was = before.get(after.id) ?? swappedFor.get(after.id);
    listed.push(
      was ? { key: was.id, before: was, after } : { key: keys.get(after.id) ?? after.id, after },
    );
    removed(after.id);
  }
  const slots: Slot[] = [];
  for (let i = 0; i < listed.length; ) {
    const gone: Slot[] = [];
    while (listed[i]?.before && !listed[i]?.after) gone.push(listed[i++] as Slot);
    const come: Slot[] = [];
    while (gone.length && listed[i]?.after && !listed[i]?.before) come.push(listed[i++] as Slot);
    const pairs = Math.min(gone.length, come.length);
    for (let j = 0; j < pairs; j++) {
      const { key, before } = gone[j] as Slot;
      slots.push({ key, before, after: (come[j] as Slot).after });
    }
    slots.push(...gone.slice(pairs), ...come.slice(pairs));
    if (!gone.length) slots.push(listed[i++] as Slot);
  }
  return slots;
}

/** Each exercise's part in going from `opened` to `next`; `skipped` holds the plan ids not done. */
export function exerciseChanges(
  opened: StoredPlan,
  next: StoredPlan,
  skipped: ReadonlySet<string>,
  slots: readonly Slot[] = planSlots(opened, next),
): ExerciseChange[] {
  const before = new Map(opened.map((exercise) => [exercise.id, exercise]));
  const keptBefore = opened
    .filter(({ id }) => next.some((after) => after.id === id))
    .map(({ id }) => id);
  const keptAfter = next.filter(({ id }) => before.has(id)).map(({ id }) => id);
  const stayed = inOrder(keptAfter.map((id) => keptBefore.indexOf(id)));
  const steady = new Set(keptAfter.filter((_, i) => stayed.has(i)));
  // A replacement stays in place when as many steady exercises come before it as came before the
  // exercise it replaced, and it keeps its order among the replacements that do.
  const steadyBefore = (plan: StoredPlan, id: string) =>
    plan
      .slice(
        0,
        plan.findIndex((exercise) => exercise.id === id),
      )
      .filter((e) => steady.has(e.id)).length;
  const swaps = slots
    .flatMap(({ before: was, after }) =>
      was && after && was.id !== after.id ? [{ was, after }] : [],
    )
    .filter(({ was, after }) => steadyBefore(opened, was.id) === steadyBefore(next, after.id))
    .sort((a, b) => next.indexOf(a.after) - next.indexOf(b.after));
  const swapsStayed = inOrder(swaps.map(({ was }) => opened.indexOf(was)));
  const placed = new Set(swaps.filter((_, i) => swapsStayed.has(i)).map(({ was }) => was.id));

  const result: ExerciseChange[] = [];
  for (const { key, before: was, after } of slots) {
    if (!after) {
      if (was) result.push({ key, kind: "removed", before: was });
      continue;
    }
    if (!was) {
      result.push({ key, kind: "added", after });
      continue;
    }
    if (was.id !== after.id) {
      result.push({ key, kind: "replaced", before: was, after, moved: !placed.has(was.id) });
      continue;
    }
    const wasSets = new Map(was.sets.map((set) => [set.id, set]));
    const afterIds = new Set(after.sets.map(({ id }) => id));
    const setsAdded = after.sets.filter(({ id }) => !wasSets.has(id)).length;
    const setsRemoved = was.sets.filter(({ id }) => !afterIds.has(id)).length;
    const targets =
      after.sets.some((set) => {
        const old = wasSets.get(set.id);
        return old !== undefined && !jsonEqual(setShape(old), setShape(set));
      }) ||
      was.sets
        .filter(({ id }) => afterIds.has(id))
        .map(({ id }) => id)
        .join() !==
        after.sets
          .filter(({ id }) => wasSets.has(id))
          .map(({ id }) => id)
          .join();
    const rest = was.restSeconds !== after.restSeconds;
    const partnersBefore = partnerIds(opened, was.id);
    const partnersAfter = partnerIds(next, after.id);
    const superset =
      partnersBefore === partnersAfter
        ? null
        : !partnersBefore
          ? "joined"
          : !partnersAfter
            ? "left"
            : "new";
    const placeMoved = !stayed.has(keptAfter.indexOf(after.id));
    if (setsAdded || setsRemoved || targets || rest || superset || placeMoved)
      result.push({
        key,
        kind: "changed",
        before: was,
        after,
        setsAdded,
        setsRemoved,
        targets,
        rest,
        superset,
        moved: placeMoved,
        skipped: skipped.has(after.id),
      });
  }
  return result;
}

/** The ids of the exercise's superset partners in `plan`, sorted and joined; "" for none. */
function partnerIds(plan: StoredPlan, id: string) {
  const group = plan.find((exercise) => exercise.id === id)?.supersetId;
  if (group == null) return "";
  return plan
    .filter((other) => other.id !== id && other.supersetId === group)
    .map((other) => other.id)
    .sort()
    .join();
}

/**
 * The keys of the changes that tick together with the one keyed `key`: exercises in one superset,
 * in the routine or in the workout, are taken or left out as one, so a superset is always saved
 * whole as one plan has it. Just `key` for an exercise outside supersets.
 */
export function partnerKeys(update: RoutineUpdate, key: string): string[] {
  const group = linked(update).get(key);
  const changed = new Set(update.exercises.map((change) => change.key));
  return (group ?? [key]).filter((other) => changed.has(other));
}

/** Each slot's key with the keys of every slot it shares a superset with, in either plan. */
function linked(update: RoutineUpdate): Map<string, string[]> {
  const { slots } = update;
  const root = slots.map((_, i) => i);
  const find = (i: number): number => (root[i] === i ? i : find(root[i] as number));
  for (const side of ["before", "after"] as const) {
    const first = new Map<number, number>();
    for (const [i, slot] of slots.entries()) {
      const group = slot[side]?.supersetId;
      if (group == null) continue;
      const at = first.get(group);
      if (at === undefined) first.set(group, i);
      else root[find(i)] = find(at);
    }
  }
  const members = new Map<number, string[]>();
  for (const [i, { key }] of slots.entries())
    members.set(find(i), [...(members.get(find(i)) ?? []), key]);
  return new Map(slots.map(({ key }, i) => [key, members.get(find(i)) ?? [key]]));
}

/**
 * The routine as saving the update with the changes keyed in `left` left out, or null when that
 * leaves the routine as it is. A change left out also leaves out its superset partners' (see
 * partnerKeys), and keeps each exercise as the routine plans it: an added exercise isn't added, a
 * replaced one stays in its replacement's place, a changed one keeps its plan, and a removed one,
 * or one whose move is left out (a replaced one's too, when its place moved), goes back after the
 * exercise it followed in the routine (past that exercise's superset, unless it belongs to it).
 *
 * So each superset comes whole from one plan. A routine superset's members are gathered after its
 * first one, should a change taken from the workout sit between them. Supersets keep their numbers, the workout's first; a routine superset whose number
 * the workout's took gets a free one.
 */
export function pickedPlan(update: RoutineUpdate, left: ReadonlySet<string>): StoredPlan | null {
  const changes = new Map(update.exercises.map((change) => [change.key, change]));
  const groups = linked(update);
  const out = new Set<string>();
  for (const key of left)
    if (changes.has(key)) for (const other of groups.get(key) ?? [key]) out.add(other);
  if (!out.size) return update.next;
  /** `holds`: for a replacement that kept its place, the routine exercise it replaced. */
  type Pick = { exercise: PlanExercise; from: "before" | "after"; holds?: string };
  const picked: Pick[] = [];
  const restored: Pick[] = [];
  for (const { key, before, after } of update.slots) {
    if (!out.has(key)) {
      const change = changes.get(key);
      const holds = before && change?.kind === "replaced" && !change.moved ? before.id : undefined;
      if (after) picked.push({ exercise: after, from: "after", ...(holds && { holds }) });
      continue;
    }
    // An added exercise left out isn't saved.
    if (!before) continue;
    const change = changes.get(key);
    const pick: Pick = { exercise: before, from: "before" };
    const moved = (change?.kind === "changed" || change?.kind === "replaced") && change.moved;
    if (after && !moved) picked.push(pick);
    else restored.push(pick);
  }
  const together = (a: Pick | undefined, b: Pick | undefined) =>
    !!a &&
    !!b &&
    a.from === b.from &&
    a.exercise.supersetId != null &&
    a.exercise.supersetId === b.exercise.supersetId;
  // A pick stands for a routine exercise when it is that exercise or a replacement in its place.
  const is = (pick: Pick, id: string) => pick.exercise.id === id || pick.holds === id;
  // Back in the routine's order, each after the exercise it followed there.
  const place = (id: string) => update.opened.findIndex((exercise) => exercise.id === id);
  restored.sort((a, b) => place(a.exercise.id) - place(b.exercise.id));
  for (const pick of restored) {
    const previous = update.opened
      .slice(0, place(pick.exercise.id))
      .reverse()
      .find(({ id }) => picked.some((other) => is(other, id)));
    let index = previous ? picked.findIndex((other) => is(other, previous.id)) + 1 : 0;
    if (!together(picked[index - 1], pick))
      while (index > 0 && index < picked.length && together(picked[index - 1], picked[index]))
        index++;
    picked.splice(index, 0, pick);
  }
  // A routine superset kept whole: a change taken from the workout may sit between its members, so
  // they gather after its first one, in the routine's order.
  for (const group of new Set(
    picked.flatMap(({ from, exercise }) =>
      from === "before" && exercise.supersetId != null ? [exercise.supersetId] : [],
    ),
  )) {
    const member = (pick: Pick) => pick.from === "before" && pick.exercise.supersetId === group;
    const first = picked.findIndex(member);
    const members = picked.filter(member);
    const rest = picked.filter((pick) => !member(pick));
    members.sort((a, b) => place(a.exercise.id) - place(b.exercise.id));
    const at = rest.findIndex((pick) => pick === picked[first - 1]) + 1;
    picked.splice(0, picked.length, ...rest.slice(0, at), ...members, ...rest.slice(at));
  }
  // Supersets that still sit together, each once, with at least two members.
  const label = ({ from, exercise }: Pick) => `${from}:${exercise.supersetId}`;
  const runs: number[][] = [];
  for (const i of picked.keys()) {
    const run = runs.at(-1);
    if (run && together(picked[i - 1], picked[i])) run.push(i);
    else runs.push([i]);
  }
  const runsOf = new Map<string, number>();
  for (const run of runs) {
    const first = picked[run[0] as number] as Pick;
    if (first.exercise.supersetId != null)
      runsOf.set(label(first), (runsOf.get(label(first)) ?? 0) + 1);
  }
  const supersets = runs.filter(
    (run) => run.length > 1 && runsOf.get(label(picked[run[0] as number] as Pick)) === 1,
  );
  supersets.sort(
    (a, b) =>
      Number((picked[a[0] as number] as Pick).from === "before") -
      Number((picked[b[0] as number] as Pick).from === "before"),
  );
  const used = new Set<number>();
  const supersetIds: (number | null)[] = picked.map(() => null);
  for (const run of supersets) {
    let number = (picked[run[0] as number] as Pick).exercise.supersetId as number;
    if (used.has(number)) {
      number = 0;
      while (
        used.has(number) ||
        supersets.some(
          (other) =>
            other !== run && (picked[other[0] as number] as Pick).exercise.supersetId === number,
        )
      )
        number++;
    }
    used.add(number);
    for (const i of run) supersetIds[i] = number;
  }
  const plan: StoredPlan = picked.map(({ exercise }, i) => ({
    ...exercise,
    supersetId: supersetIds[i] ?? null,
  }));
  // The same routine with its supersets numbered differently is no change.
  if (jsonEqual(planShape(numbered(update.opened)), planShape(numbered(plan)))) return null;
  if (plan.length > LIMITS.routineMaxExercises)
    throw new Error(
      `${update.title} can hold ${LIMITS.routineMaxExercises} exercises. Leave out fewer of the changes that add one.`,
    );
  return plan;
}

/**
 * The places in `order` that keep their relative order (a longest increasing run, not necessarily
 * adjacent): the rest are the ones that moved.
 */
function inOrder(order: readonly number[]): Set<number> {
  const length: number[] = [];
  const previous: number[] = [];
  order.forEach((value, i) => {
    length[i] = 1;
    previous[i] = -1;
    for (let j = 0; j < i; j++)
      if ((order[j] ?? 0) < value && (length[j] ?? 0) + 1 > (length[i] ?? 0)) {
        length[i] = (length[j] ?? 0) + 1;
        previous[i] = j;
      }
  });
  const result = new Set<number>();
  let at = length.lastIndexOf(Math.max(0, ...length));
  while (at >= 0) {
    result.add(at);
    at = previous[at] ?? -1;
  }
  return result;
}

/** The plan with its supersets of two or more numbered 1, 2, … in order, and the rest null. */
function numbered(plan: StoredPlan): StoredPlan {
  const count = new Map<number, number>();
  for (const { supersetId } of plan)
    if (supersetId != null) count.set(supersetId, (count.get(supersetId) ?? 0) + 1);
  const numbers = new Map<number, number>();
  return plan.map((exercise) => {
    const group = exercise.supersetId;
    if (group == null || (count.get(group) ?? 0) < 2) return { ...exercise, supersetId: null };
    if (!numbers.has(group)) numbers.set(group, numbers.size + 1);
    return { ...exercise, supersetId: numbers.get(group) ?? null };
  });
}

type AnySet = PlanSet | WorkoutPlan["exercises"][number]["sets"][number];

/** A set's targets, with absent values as null. */
const setShape = (set: AnySet) => ({
  type: set.type ?? "normal",
  weightKg: set.weightKg ?? null,
  reps: set.reps ?? null,
  repRangeMin: set.repRangeMin ?? null,
  repRangeMax: set.repRangeMax ?? null,
  durationSeconds: set.durationSeconds ?? null,
  distanceMeters: set.distanceMeters ?? null,
  count: set.count ?? null,
  rpe: set.rpe ?? null,
  repsInReserve: set.repsInReserve ?? null,
});

/** A plan's exercises and targets, without ids or names, and with absent values as null. */
function planShape(exercises: StoredPlan | WorkoutPlan["exercises"]) {
  return exercises.map((exercise) => ({
    exerciseId: exercise.exerciseId,
    exerciseType: exercise.exerciseType,
    restSeconds: exercise.restSeconds,
    supersetId: exercise.supersetId ?? null,
    useRepRange: exercise.useRepRange ?? false,
    sets: exercise.sets.map(setShape),
  }));
}
