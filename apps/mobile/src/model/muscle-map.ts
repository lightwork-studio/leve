import type { MuscleGroup } from "@leve/core";
import type { WorkoutTree } from "./past-workouts.ts";
import type { ExerciseHistory } from "./progress.ts";
import { countsTowardTotals } from "./volume.ts";

export interface MuscleTargets {
  primaryMuscles: MuscleGroup[];
  secondaryMuscles: MuscleGroup[];
}
export type TargetLookup = (id: string) => MuscleTargets | undefined;
export type MuscleAmounts = Partial<Record<MuscleGroup, number>>;

/** How much a muscle is shaded, from 0 (untrained) to 4 (as much as the most-trained muscle). */
export type MuscleStep = 0 | 1 | 2 | 3 | 4;

/**
 * A value's shade among the others: ⌈4 × value ÷ max⌉, so the most-trained muscle is always the
 * darkest step and anything trained at all shows at least the first.
 */
export function muscleStep(value: number, max: number): MuscleStep {
  if (!(value > 0) || !(max > 0)) return 0;
  return Math.min(4, Math.ceil((4 * value) / max)) as MuscleStep;
}

/** Each muscle's shade, measured against the largest amount. */
export function muscleSteps(amounts: MuscleAmounts): Map<string, MuscleStep> {
  const rows = Object.entries(amounts) as [string, number][];
  const max = Math.max(0, ...rows.map(([, value]) => value));
  return new Map(rows.map(([group, value]) => [group, muscleStep(value, max)]));
}

/** An exercise's own muscles as amounts: primary at the darkest step, secondary at the middle. */
export function targetAmounts(targets: MuscleTargets | undefined): MuscleAmounts {
  const amounts: MuscleAmounts = {};
  for (const group of targets?.secondaryMuscles ?? []) amounts[group] = 1;
  for (const group of targets?.primaryMuscles ?? []) amounts[group] = 2;
  return amounts;
}

/** Muscles with their amounts, most first; ties keep the order of the muscle's name. */
export function rankedMuscles(amounts: MuscleAmounts): [MuscleGroup, number][] {
  return (Object.entries(amounts) as [MuscleGroup, number][])
    .filter(([, value]) => value > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** The muscle card lists this many muscles until it is opened; its figure shows the rest. */
export const MUSCLES_LISTED = 5;

/**
 * The muscle card's list: the first few of the ranked muscles; then, further down, every trained
 * group the figure can't draw (cardio, full body, other), since nothing else on the card shows
 * them; then the picked muscle when it isn't listed yet, so a muscle picked on the figure always
 * has its row.
 */
export function listedMuscles(
  ranked: readonly [MuscleGroup, number][],
  selected: string | null,
  amounts: MuscleAmounts,
  drawn: ReadonlySet<string>,
  limit = MUSCLES_LISTED,
): [string, number][] {
  const listed: [string, number][] = [
    ...ranked.slice(0, limit),
    ...ranked.slice(limit).filter(([group]) => !drawn.has(group)),
  ];
  if (!selected || listed.some(([group]) => group === selected)) return listed;
  return [...listed, [selected, amounts[selected as MuscleGroup] ?? 0]];
}

/** A strip names at most this many muscles before it shortens to the first few and a count. */
export const STRIP_CAP = 4;
const STRIP_SHOWN = 3;

/**
 * The names a compact strip shows: every muscle up to four; past that the first three and how many
 * more there are (unless the whole list is open).
 */
export function stripNames<T>(rows: readonly T[], expanded = false): { shown: T[]; more: number } {
  if (rows.length <= STRIP_CAP || expanded) return { shown: [...rows], more: 0 };
  return { shown: rows.slice(0, STRIP_SHOWN), more: rows.length - STRIP_SHOWN };
}

/**
 * Adds `value` in full to each primary muscle and, with `secondaries`, half to each secondary one
 * that is not also primary. Unknown targets count as "other".
 */
export function creditMuscles(
  amounts: MuscleAmounts,
  targets: MuscleTargets | undefined,
  value: number,
  secondaries = true,
) {
  if (value <= 0) return;
  const primary = new Set(targets?.primaryMuscles ?? (["other"] as const));
  for (const group of primary) amounts[group] = (amounts[group] ?? 0) + value;
  if (!secondaries) return;
  for (const secondary of new Set(targets?.secondaryMuscles)) {
    if (!primary.has(secondary)) amounts[secondary] = (amounts[secondary] ?? 0) + value / 2;
  }
}

export function workoutMuscleSets(tree: WorkoutTree, countWarmups: boolean, lookup: TargetLookup) {
  return workoutMuscleActivity(tree, countWarmups, lookup).amounts;
}

export interface MuscleContribution {
  exerciseId: string;
  name: string;
  /** Counted sets, or kilograms lifted when measuring volume. */
  sets: number;
  credit: number;
}

/**
 * A workout's sets per muscle, and the exercises behind each muscle's count. Each counted set adds
 * one to its exercise's primary muscles and half to its secondary ones. An exercise logged twice
 * counts once, with its sets together.
 */
export function workoutMuscleActivity(
  tree: WorkoutTree,
  countWarmups: boolean,
  lookup: TargetLookup,
) {
  const counted = new Map<string, { exerciseId: string; name: string; sets: number }>();
  for (const { entry, sets } of tree.entries) {
    const { exerciseId, exerciseName } = entry.content;
    const n = sets.filter((set) => countsTowardTotals(set.content, countWarmups)).length;
    const known = counted.get(exerciseId);
    if (known) known.sets += n;
    else counted.set(exerciseId, { exerciseId, name: exerciseName, sets: n });
  }
  return muscleActivity([...counted.values()], lookup, true);
}

/** Credits each exercise's amount to its muscles, keeping which exercises made up each total. */
function muscleActivity(
  counted: readonly { exerciseId: string; name: string; sets: number }[],
  lookup: TargetLookup,
  secondaries: boolean,
) {
  const amounts: MuscleAmounts = {};
  const byGroup = new Map<string, MuscleContribution[]>();
  for (const { exerciseId, name, sets } of counted) {
    if (!sets) continue;
    const contributed: MuscleAmounts = {};
    creditMuscles(contributed, lookup(exerciseId), sets, secondaries);
    for (const group of Object.keys(contributed) as MuscleGroup[]) {
      const value = contributed[group] ?? 0;
      amounts[group] = (amounts[group] ?? 0) + value;
      const row = { exerciseId, name, sets, credit: value };
      const rows = byGroup.get(group);
      if (rows) rows.push(row);
      else byGroup.set(group, [row]);
    }
  }
  for (const rows of byGroup.values()) {
    rows.sort(
      (a, b) =>
        b.credit - a.credit ||
        a.name.localeCompare(b.name) ||
        a.exerciseId.localeCompare(b.exerciseId),
    );
  }
  return { amounts, byGroup };
}

/** What a muscle total counts: counted sets, or the kilograms those sets lifted. */
export type MuscleMeasure = "sets" | "volume";

/**
 * Each muscle's share of a period's training. Every counted set (or its volume) adds in full to
 * each primary muscle of its exercise and, unless `secondaries` is off, half to each secondary one.
 * `total` is the period's own count, each set once, for shares of the whole.
 */
export function periodMuscleActivity(
  exercises: ExerciseHistory[],
  start: number,
  end: number,
  lookup: TargetLookup,
  measure: MuscleMeasure = "sets",
  secondaries = true,
) {
  const counted: { exerciseId: string; name: string; sets: number }[] = [];
  let total = 0;
  for (const exercise of exercises) {
    let sets = 0;
    for (const session of exercise.sessions) {
      if (session.time >= start && session.time < end) {
        sets += measure === "sets" ? session.counted : (session.best.volumeKg ?? 0);
      }
    }
    if (!sets) continue;
    total += sets;
    counted.push({ exerciseId: exercise.exerciseId, name: exercise.name, sets });
  }
  return { ...muscleActivity(counted, lookup, secondaries), total };
}

export function periodMuscleSets(
  exercises: ExerciseHistory[],
  start: number,
  end: number,
  lookup: TargetLookup,
) {
  return periodMuscleActivity(exercises, start, end, lookup).amounts;
}

/** A list of exercises under a heading, e.g. the ones that work a chosen muscle first. */
export interface ExerciseSection<T> {
  key: string;
  title: string;
  data: T[];
}

/**
 * Exercises split by a chosen muscle: the ones that target it first (primary), then the ones that
 * also work it (secondary). Each keeps the order it came in. Exercises without known muscles count
 * as "other". With no muscle chosen, one untitled list.
 */
export function muscleSections<T>(
  items: readonly T[],
  muscle: string,
  targets: (item: T) => MuscleTargets | undefined,
  name: (muscle: string) => string,
): ExerciseSection<T>[] {
  if (!muscle) return [{ key: "all", title: "", data: [...items] }];
  const primary: T[] = [];
  const also: T[] = [];
  for (const item of items) {
    const own = targets(item);
    const first: readonly string[] = own ? own.primaryMuscles : ["other"];
    if (first.includes(muscle)) primary.push(item);
    else if (own?.secondaryMuscles.some((group) => group === muscle)) also.push(item);
  }
  const label = name(muscle);
  return [
    { key: "primary", title: `${label} · primary`, data: primary },
    { key: "also", title: `Also works ${label.toLowerCase()}`, data: also },
  ].filter((section) => section.data.length > 0);
}

/** How many of the exercises done most often lead the list when replacing one. */
export const USUAL_LIMIT = 5;

/**
 * The list for replacing an exercise: first, up to `limit` of the exercises done before that share
 * a primary muscle with it, done in the most workouts first (the most recently done first among
 * equals); then every other item, in its order. `done` is the history, most recently done first.
 * The exercise being replaced isn't one of the first: choosing it changes nothing.
 */
export function usualSections<T extends { id: string } & MuscleTargets>(
  items: readonly T[],
  replaced: { id: string; targets: MuscleTargets | undefined },
  done: readonly { exerciseId: string; sessions: readonly unknown[] }[],
  name: (muscle: string) => string,
  limit = USUAL_LIMIT,
): ExerciseSection<T>[] {
  const muscles: readonly string[] = replaced.targets?.primaryMuscles ?? [];
  const byId = new Map(items.map((item) => [item.id, item]));
  const usual: T[] = [];
  // A stable sort keeps the history's most-recent-first order among equal counts.
  const often = [...done].sort((a, b) => b.sessions.length - a.sessions.length);
  for (const { exerciseId, sessions } of often) {
    if (usual.length >= limit) break;
    const item = byId.get(exerciseId);
    if (!item || !sessions.length || exerciseId === replaced.id) continue;
    if (item.primaryMuscles.some((group) => muscles.includes(group))) usual.push(item);
  }
  if (!usual.length) return [{ key: "all", title: "", data: [...items] }];
  const first = new Set(usual);
  const label = muscles.map((group, i) => (i ? name(group).toLowerCase() : name(group)));
  return [
    { key: "usual", title: `Most done · ${label.join(", ")}`, data: usual },
    { key: "all", title: "All exercises", data: items.filter((item) => !first.has(item)) },
  ].filter((section) => section.data.length > 0);
}

/** How far back the muscle breakdown looks. */
export type MusclePeriod = "7d" | "30d" | "3m";
export const MUSCLE_PERIODS: readonly { value: MusclePeriod; label: string }[] = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "3m", label: "3 months" },
];

/**
 * A period's bounds, given `now`: from the start of the day 6 or 29 days earlier (so today is the
 * seventh or thirtieth day), or of the same day three months earlier, to the end of today.
 */
export function musclePeriodBounds(period: MusclePeriod, now: number) {
  const d = new Date(now);
  const end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  if (period === "3m") {
    const month = d.getMonth() - 3;
    const days = new Date(d.getFullYear(), month + 1, 0).getDate();
    return { start: new Date(d.getFullYear(), month, Math.min(d.getDate(), days)).getTime(), end };
  }
  const back = period === "7d" ? 6 : 29;
  return { start: new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime(), end };
}
