import {
  type BuiltInExercise,
  builtInExercise,
  type ExerciseHistory,
  exerciseLibrary,
  MUSCLE_REGIONS,
  type MuscleGroup,
  type MuscleRegion,
} from "@leve/core";
import { exerciseMatcher } from "../model/exercise-search.ts";
import type { MuscleTargets, TargetLookup } from "../model/muscle-map.ts";

// The library itself (catalogue, Leve's names and types) is in @leve/core, shared with the server.
export { type BuiltInExercise, builtInExercise, EXERCISES, exerciseLibrary } from "@leve/core";

const TARGETS_BY_ID = new Map(
  exerciseLibrary.map(({ id, primaryMuscles, secondaryMuscles }) => [
    id,
    { primaryMuscles, secondaryMuscles },
  ]),
);

export interface PickerExercise extends BuiltInExercise {
  equipment: string;
  catalogName?: string;
  muscles: string[];
  primaryMuscles: MuscleGroup[];
  secondaryMuscles: MuscleGroup[];
}

export function findExercises(
  query: string,
  muscle: string,
  library: readonly PickerExercise[] = exerciseLibrary,
) {
  const filtered = muscle
    ? library.filter((e) => [...e.primaryMuscles, ...e.secondaryMuscles].some((g) => g === muscle))
    : library;
  if (!query.trim()) return filtered.slice();

  const match = exerciseMatcher(query);
  const exact: PickerExercise[] = [];
  const partial: PickerExercise[] = [];
  for (const exercise of filtered) {
    const names = [exercise.name];
    if (exercise.catalogName && exercise.catalogName !== exercise.name)
      names.push(exercise.catalogName);
    const details = [
      exercise.equipment,
      ...exercise.muscles,
      ...exercise.primaryMuscles,
      ...exercise.secondaryMuscles,
    ].join(" ");
    const result = match(names, details);
    if (result === "exact") exact.push(exercise);
    if (result === "partial") partial.push(exercise);
  }
  return exact.concat(partial);
}

/**
 * Search logged rows in their existing order, including old saved names. `details` adds words a
 * row also matches on, such as its muscles.
 */
export function findLoggedExercises<T extends { exerciseId: string; name: string }>(
  query: string,
  logged: readonly T[],
  details?: (entry: T) => string,
): readonly T[] {
  if (!query.trim()) return logged;
  const match = exerciseMatcher(query);
  return logged.filter((entry) => {
    const builtIn = builtInExercise(entry.exerciseId);
    const names = builtIn ? [entry.name, builtIn.name, builtIn.catalogName] : [entry.name];
    return Boolean(match(names, details?.(entry)));
  });
}

/** An exercise in the Exercises list: one the user has logged, or one of their own. */
export interface CatalogExercise {
  exerciseId: string;
  /** Its name now: an exercise of the user's own goes by its current name, renamed or not. */
  name: string;
  /** One the user created. */
  custom: boolean;
  /** One of the user's own they archived: listed apart, so it can still be opened and restored. */
  archived: boolean;
  /** Sets that count, over all sessions; 0 for one not logged yet. */
  sets: number;
  /** When it was last done, ms; null when it hasn't been. */
  lastDone: number | null;
  targets: MuscleTargets | undefined;
}

/**
 * Every exercise the user has logged, most sets first (the most recently done first among equals),
 * then their own exercises not logged yet, by name, then their archived ones, logged or not, by
 * name.
 */
export function exerciseCatalog(
  logged: readonly ExerciseHistory[],
  custom: readonly { id: string; name: string; archived: boolean }[],
  targets: TargetLookup,
): CatalogExercise[] {
  const own = new Map(custom.map((exercise) => [exercise.id, exercise]));
  const loggedIds = new Set(logged.map((history) => history.exerciseId));
  const byName = (a: CatalogExercise, b: CatalogExercise) => a.name.localeCompare(b.name);
  const entries = [
    ...logged.map((history) => {
      const record = own.get(history.exerciseId);
      return {
        exerciseId: history.exerciseId,
        name: record?.name ?? history.name,
        custom: !!record,
        archived: !!record?.archived,
        sets: history.sets,
        lastDone: history.sessions[0]?.time ?? null,
        targets: targets(history.exerciseId),
      };
    }),
    ...custom
      .filter((exercise) => !loggedIds.has(exercise.id))
      .map((exercise) => ({
        exerciseId: exercise.id,
        name: exercise.name,
        custom: true,
        archived: exercise.archived,
        sets: 0,
        lastDone: null,
        targets: targets(exercise.id),
      })),
  ];
  const active = entries.filter((entry) => !entry.archived);
  return [
    // A stable sort keeps the history's newest-first order among equal counts.
    ...active.filter((entry) => entry.lastDone !== null).sort((a, b) => b.sets - a.sets),
    ...active.filter((entry) => entry.lastDone === null).sort(byName),
    ...entries.filter((entry) => entry.archived).sort(byName),
  ];
}

/** What the Exercises list shows: everything, the user's own, or a region's by primary muscle. */
export type CatalogFilter = "all" | "yours" | MuscleRegion;

const inRegion = (region: MuscleRegion, muscle: MuscleGroup | undefined) =>
  (MUSCLE_REGIONS[region] as readonly MuscleGroup[]).some((m) => m === muscle);

/** The catalog's exercises that pass the filter and match the search, by name or muscle. */
export function findCatalogExercises(
  query: string,
  filter: CatalogFilter,
  catalog: readonly CatalogExercise[],
): readonly CatalogExercise[] {
  const shown =
    filter === "all"
      ? catalog
      : filter === "yours"
        ? catalog.filter((exercise) => exercise.custom)
        : catalog.filter((exercise) => inRegion(filter, exercise.targets?.primaryMuscles[0]));
  return findLoggedExercises(query, shown, (exercise) =>
    [
      ...(exercise.targets?.primaryMuscles ?? []),
      ...(exercise.targets?.secondaryMuscles ?? []),
    ].join(" "),
  );
}

export function builtInTargets(id: string): MuscleTargets | undefined {
  return TARGETS_BY_ID.get(id);
}
