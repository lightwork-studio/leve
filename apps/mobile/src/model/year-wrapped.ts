import type { MuscleGroup } from "@leve/core";
import { periodMuscleActivity, rankedMuscles, type TargetLookup } from "./muscle-map.ts";
import type { ExerciseHistory, WorkoutPoint, WorkoutRecord } from "./progress.ts";
import { calendarDaysBetween, dayKey } from "./time.ts";
import { startOfWeek } from "./train.ts";

/*
 * The year in review ("Wrapped"): a year's training told as a few figures, worked out on the phone
 * from the progress index. Nothing here is stored; the screen works it out when it opens.
 */

/** The year in review opens from 1 December, and the year just gone stays open through January. */
export function wrappedYear(now: number): number | null {
  const date = new Date(now);
  if (date.getMonth() === 11) return date.getFullYear();
  if (date.getMonth() === 0) return date.getFullYear() - 1;
  return null;
}

/** The days, from the end of December, when the app reminds you that the year in review waits. */
export const HINT_DAYS = 7;

/**
 * Whether to offer the year in review with a pop-up: in the last seven days of its year, until it
 * has been seen, and not again on a day it was put off.
 */
export function wrappedHintDue(
  now: number,
  seen: boolean,
  snoozedOn: string | null,
): number | null {
  const date = new Date(now);
  if (date.getMonth() !== 11 || date.getDate() <= 31 - HINT_DAYS) return null;
  if (seen || snoozedOn === dayKey(now)) return null;
  return date.getFullYear();
}

export interface WrappedInput {
  year: number;
  now: number;
  /** Every finished workout, oldest first (the progress index's). */
  workouts: readonly WorkoutPoint[];
  exercises: readonly ExerciseHistory[];
  /** The records each workout set (see `recordsByWorkout`). */
  records: ReadonlyMap<string, readonly WorkoutRecord[]>;
  /** Each workout's title. */
  titles: ReadonlyMap<string, string>;
  lookup: TargetLookup;
  firstWeekday: number;
}

/** Something heavy to weigh the year's volume against, in kilograms. */
export interface Heavy {
  one: string;
  many: string;
  kg: number;
  emoji: string;
}

/** From light to heavy: the year's volume is told in the heaviest of these that it lifts three of. */
export const HEAVY_THINGS: readonly Heavy[] = [
  { one: "grand piano", many: "grand pianos", kg: 450, emoji: "🎹" },
  { one: "car", many: "cars", kg: 1_500, emoji: "🚗" },
  { one: "elephant", many: "elephants", kg: 6_000, emoji: "🐘" },
  { one: "T. rex", many: "T. rexes", kg: 8_000, emoji: "🦖" },
  { one: "city bus", many: "city buses", kg: 12_000, emoji: "🚌" },
  { one: "humpback whale", many: "humpback whales", kg: 30_000, emoji: "🐋" },
  { one: "jumbo jet", many: "jumbo jets", kg: 180_000, emoji: "✈️" },
  { one: "space station", many: "space stations", kg: 420_000, emoji: "🛰️" },
];

/** The heaviest thing the volume lifts at least three of, or the lightest. */
export function heavyComparison(volumeKg: number): { thing: Heavy; count: number } {
  const lightest = HEAVY_THINGS[0] as Heavy;
  let thing = lightest;
  for (const candidate of HEAVY_THINGS) if (volumeKg / candidate.kg >= 3) thing = candidate;
  return { thing, count: volumeKg / thing.kg };
}

export type TimeOfDay = "early" | "morning" | "afternoon" | "evening" | "night";

/** When a workout started: before 8, before noon, before 17, before 21, or later. */
export function timeOfDay(time: number): TimeOfDay {
  const hour = new Date(time).getHours();
  if (hour < 5) return "night";
  if (hour < 8) return "early";
  if (hour < 12) return "morning";
  if (hour < 17) return "afternoon";
  if (hour < 21) return "evening";
  return "night";
}

export type LifterKind =
  | "metronome"
  | "early-bird"
  | "night-owl"
  | "record-breaker"
  | "heavy-hitter"
  | "volume-machine"
  | "explorer"
  | "steady";

export interface Lifter {
  kind: LifterKind;
  title: string;
  line: string;
}

const LIFTERS: Record<LifterKind, Omit<Lifter, "kind">> = {
  metronome: {
    title: "The Metronome",
    line: "Week in, week out. You turned showing up into a rhythm.",
  },
  "early-bird": {
    title: "The Early Bird",
    line: "The bar was loaded before most people were awake.",
  },
  "night-owl": {
    title: "The Night Owl",
    line: "When the day was done, yours was just getting started.",
  },
  "record-breaker": {
    title: "The Record Breaker",
    line: "Every few sessions, a new best. Your old numbers never stood a chance.",
  },
  "heavy-hitter": {
    title: "The Heavy Hitter",
    line: "Few reps, big plates. You came to move serious weight.",
  },
  "volume-machine": {
    title: "The Volume Machine",
    line: "Set after set after set. Your workouts were built to last.",
  },
  explorer: {
    title: "The Explorer",
    line: "Always a new lift to try. Your exercise list kept growing.",
  },
  steady: {
    title: "The Steady Builder",
    line: "No drama, just progress. One workout at a time.",
  },
};

export interface WrappedExercise {
  exerciseId: string;
  name: string;
  sets: number;
  sessions: number;
}

export interface YearWrapped {
  year: number;
  /** Whether the year is still going (so its figures are "so far"). */
  ongoing: boolean;
  workouts: number;
  minutes: number;
  volumeKg: number;
  sets: number;
  reps: number;
  /** Calendar days in the year counted so far: all of it once it's over, through today before. */
  daysSoFar: number;
  /** Days in the whole year. */
  daysInYear: number;
  /** Which days of the year (0 = 1 January) had a workout. */
  trainedDays: ReadonlySet<number>;
  /** The share of `daysSoFar` with a workout, 0 to 1. */
  dayShare: number;
  /**
   * The share of days with a workout since the year's first one, when that came after January:
   * a fairer figure for someone who started during the year. Null otherwise.
   */
  sinceFirst: { share: number; first: number } | null;
  /** Workouts in each month, January first. */
  months: readonly number[];
  topMonth: number;
  /** Workouts on each weekday, Sunday first (as `Date.getDay`). */
  weekdays: readonly number[];
  topWeekday: number;
  /** Workouts by when they started. */
  times: Readonly<Record<TimeOfDay, number>>;
  topTime: TimeOfDay;
  /** The earliest time of day a workout started, as minutes after midnight (ignoring 00–05). */
  earliestStart: number | null;
  /** The most weeks in a row with a workout. */
  weekStreak: number;
  /** The most days in a row with a workout. */
  dayStreak: number;
  longestWorkout: { minutes: number; title: string; time: number } | null;
  /** The most-trained exercises by counted sets, at most five. */
  topExercises: readonly WrappedExercise[];
  /** How many different exercises were done. */
  exerciseCount: number;
  /** The biggest rise in an exercise's estimated one-rep max over the year, if one rose. */
  climb: { exerciseId: string; name: string; fromKg: number; toKg: number } | null;
  /** The heaviest weight lifted for at least one rep. */
  heaviest: { exerciseId: string; name: string; kg: number } | null;
  /** Records set in the year's workouts. */
  records: number;
  /** The month with the most records, when there were any. */
  recordMonth: number | null;
  /** The exercise with the most records. */
  recordExercise: { name: string; count: number } | null;
  muscles: Partial<Record<MuscleGroup, number>>;
  topMuscle: MuscleGroup | null;
  /** The routine done most often, when one was done at least twice. */
  favourite: { title: string; count: number } | null;
  lifter: Lifter;
}

function largest(values: readonly number[]): number {
  let best = 0;
  values.forEach((value, i) => {
    if (value > (values[best] ?? 0)) best = i;
  });
  return best;
}

/** The longest run of consecutive numbers among sorted, distinct ones. */
function longestRun(sorted: readonly number[], step: (a: number, b: number) => boolean): number {
  let longest = 0;
  let run = 0;
  for (let i = 0; i < sorted.length; i++) {
    const previous = sorted[i - 1];
    run = previous !== undefined && step(previous, sorted[i] as number) ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  return longest;
}

/** The year's figures, or null when it has no finished workout. */
export function yearWrapped(input: WrappedInput): YearWrapped | null {
  const { year, now, firstWeekday } = input;
  const start = new Date(year, 0, 1).getTime();
  const end = new Date(year + 1, 0, 1).getTime();
  // Nothing dated after now counts (another device's clock, an edited start), workouts or sets.
  const last = Math.min(end, now + 1);
  const workouts = input.workouts.filter((w) => w.time >= start && w.time < last);
  if (!workouts.length) return null;

  const daysInYear = calendarDaysBetween(start, end);
  const ongoing = now < end;
  const daysSoFar = ongoing ? calendarDaysBetween(start, now) + 1 : daysInYear;

  const trainedDays = new Set<number>();
  const weeks = new Set<number>();
  const months = Array<number>(12).fill(0);
  const weekdays = Array<number>(7).fill(0);
  const times: Record<TimeOfDay, number> = {
    early: 0,
    morning: 0,
    afternoon: 0,
    evening: 0,
    night: 0,
  };
  let minutes = 0;
  let volumeKg = 0;
  let sets = 0;
  let reps = 0;
  let earliestStart: number | null = null;
  let longest: WorkoutPoint | null = null;
  const titleCounts = new Map<string, number>();
  for (const workout of workouts) {
    const date = new Date(workout.time);
    trainedDays.add(calendarDaysBetween(start, workout.time));
    weeks.add(startOfWeek(workout.time, firstWeekday));
    months[date.getMonth()] = (months[date.getMonth()] ?? 0) + 1;
    weekdays[date.getDay()] = (weekdays[date.getDay()] ?? 0) + 1;
    times[timeOfDay(workout.time)]++;
    minutes += workout.minutes;
    volumeKg += workout.volumeKg;
    sets += workout.sets;
    reps += workout.reps;
    const clock = date.getHours() * 60 + date.getMinutes();
    if (date.getHours() >= 5 && (earliestStart === null || clock < earliestStart))
      earliestStart = clock;
    if (!longest || workout.minutes > longest.minutes) longest = workout;
    const title = input.titles.get(workout.id)?.trim();
    if (title) titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
  }

  const days = [...trainedDays].sort((a, b) => a - b);
  const dayStreak = longestRun(days, (a, b) => b === a + 1);
  const weekStarts = [...weeks].sort((a, b) => a - b);
  const weekStreak = longestRun(weekStarts, (a, b) => calendarDaysBetween(a, b) === 7);

  const firstDay = days[0] ?? 0;
  const first = workouts[0]?.time ?? start;
  const sinceFirst =
    new Date(first).getMonth() > 0
      ? { share: trainedDays.size / (daysSoFar - firstDay), first }
      : null;

  // Exercises: sets in the year, the climb in estimated max, the heaviest lift, records.
  const topExercises: WrappedExercise[] = [];
  let climb: YearWrapped["climb"] = null;
  let heaviest: YearWrapped["heaviest"] = null;
  for (const exercise of input.exercises) {
    const sessions = exercise.sessions.filter((s) => s.time >= start && s.time < last);
    if (!sessions.length) continue;
    const counted = sessions.reduce((sum, s) => sum + s.counted, 0);
    if (counted > 0)
      topExercises.push({
        exerciseId: exercise.exerciseId,
        name: exercise.name,
        sets: counted,
        sessions: sessions.length,
      });
    // Sessions are newest first: the year's first estimate against its best one after that.
    const estimates = [...sessions]
      .reverse()
      .map((s) => s.best.oneRepMaxKg)
      .filter((kg): kg is number => kg !== null && kg > 0);
    if (estimates.length >= 3) {
      const fromKg = estimates[0] as number;
      const toKg = Math.max(...estimates.slice(1));
      const gain = toKg - fromKg;
      if (gain > 0 && (!climb || gain > climb.toKg - climb.fromKg))
        climb = { exerciseId: exercise.exerciseId, name: exercise.name, fromKg, toKg };
    }
    for (const session of sessions) {
      const kg = session.best.heaviestKg;
      if (kg !== null && kg > 0 && (!heaviest || kg > heaviest.kg))
        heaviest = { exerciseId: exercise.exerciseId, name: exercise.name, kg };
    }
  }
  topExercises.sort((a, b) => b.sets - a.sets || a.name.localeCompare(b.name));

  const names = new Map(input.exercises.map((e) => [e.exerciseId, e.name]));
  const recordMonths = Array<number>(12).fill(0);
  const recordExercises = new Map<string, number>();
  let records = 0;
  for (const workout of workouts) {
    const held = input.records.get(workout.id) ?? [];
    records += held.length;
    const month = new Date(workout.time).getMonth();
    recordMonths[month] = (recordMonths[month] ?? 0) + held.length;
    for (const record of held)
      recordExercises.set(record.exerciseId, (recordExercises.get(record.exerciseId) ?? 0) + 1);
  }
  let recordExercise: YearWrapped["recordExercise"] = null;
  for (const [id, count] of recordExercises)
    if (!recordExercise || count > recordExercise.count)
      recordExercise = { name: names.get(id) ?? "", count };

  const muscles = periodMuscleActivity([...input.exercises], start, last, input.lookup).amounts;
  const topMuscle = rankedMuscles(muscles).find(
    ([group]) => group !== "cardio" && group !== "full_body" && group !== "other",
  );

  let favourite: YearWrapped["favourite"] = null;
  for (const [title, count] of titleCounts)
    if (count >= 2 && (!favourite || count > favourite.count)) favourite = { title, count };

  const timeKeys = Object.keys(times) as TimeOfDay[];
  const topTime = timeKeys.reduce((best, key) => (times[key] > times[best] ? key : best));
  const weeksSoFar = Math.max(1, Math.ceil(daysSoFar / 7));

  const wrapped: Omit<YearWrapped, "lifter"> = {
    year,
    ongoing,
    workouts: workouts.length,
    minutes,
    volumeKg,
    sets,
    reps,
    daysSoFar,
    daysInYear,
    trainedDays,
    dayShare: trainedDays.size / daysSoFar,
    sinceFirst,
    months,
    topMonth: largest(months),
    weekdays,
    topWeekday: largest(weekdays),
    times,
    topTime,
    earliestStart,
    weekStreak,
    dayStreak,
    longestWorkout: longest
      ? {
          minutes: longest.minutes,
          title: input.titles.get(longest.id) ?? "",
          time: longest.time,
        }
      : null,
    topExercises: topExercises.slice(0, 5),
    exerciseCount: topExercises.length,
    climb,
    heaviest,
    records,
    recordMonth: records > 0 ? largest(recordMonths) : null,
    recordExercise,
    muscles,
    topMuscle: topMuscle?.[0] ?? null,
    favourite,
  };
  return { ...wrapped, lifter: lifterFor(wrapped, weeksSoFar) };
}

/**
 * The kind of lifter the year shows: each kind scores how far the year goes past what makes it
 * stand out (1 is just there), and the highest wins. A year that stands out nowhere is steady.
 */
export function lifterFor(year: Omit<YearWrapped, "lifter">, weeksSoFar: number): Lifter {
  const n = year.workouts;
  const repsPerSet = year.sets > 0 ? year.reps / year.sets : 0;
  const scores: [LifterKind, number][] = [
    // Most of the year's weeks in one unbroken run.
    ["metronome", n >= 8 ? year.weekStreak / (0.6 * weeksSoFar) : 0],
    ["early-bird", (year.times.early / n) * 2],
    ["night-owl", (year.times.night / n) * 2],
    // A record every other workout.
    ["record-breaker", n >= 5 ? year.records / n / 1.5 : 0],
    ["heavy-hitter", repsPerSet > 0 && year.sets >= 30 ? 6 / repsPerSet : 0],
    ["volume-machine", year.sets / n / 22],
    ["explorer", year.exerciseCount / 40],
  ];
  let best: [LifterKind, number] = ["steady", 1];
  for (const score of scores) if (score[1] > best[1]) best = score;
  return { kind: best[0], ...LIFTERS[best[0]] };
}
