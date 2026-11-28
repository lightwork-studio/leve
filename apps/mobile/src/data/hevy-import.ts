import {
  HEVY_EXERCISE_ID_PREFIX,
  HEVY_WORKOUT_ID_PREFIX,
  type JsonObject,
  leveContract,
} from "@leve/contract";
import {
  builtInExercise,
  EQUIPMENT,
  type Equipment,
  type ExerciseType,
  exerciseLibrary,
  LIMITS,
  type SetMetric,
  usesMetric,
} from "@leve/core";
import type { DeviceStore } from "@leve/storage";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { type HevyExercise, HevyImportError, parseHevyCsv } from "./hevy-csv.ts";

export type RecordWrite = { kind: string; id: string; content: JsonObject };
type WorkoutImport = { id: string; records: RecordWrite[] };

/** Hevy's "Pull Up" and Leve's "Pull-up" are the same name. */
export function normalizedName(name: string) {
  return name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ").replace(/\b-\b/g, " ");
}

/** Hevy's equipment label against the library's ("Kettlebell" and "Kettlebells"). */
const sameEquipment = (a: string, b: string) =>
  normalizedName(a).replace(/s$/, "") === normalizedName(b).replace(/s$/, "");

/**
 * Hevy names that differ from the name of the same exercise in Leve's library. Hevy writes the
 * names in the app's language, so German names are here too, with Hevy's spelling.
 */
export const HEVY_ALIASES = new Map(
  (
    [
      ["Bench Press (Barbell)", "barbell-bench-press"],
      ["Bench Press (Dumbbell)", "dumbbell-bench-press"],
      ["Incline Bench Press (Barbell)", "barbell-incline-bench-press-medium-grip"],
      ["Incline Bench Press (Dumbbell)", "incline-dumbbell-press"],
      ["Squat (Barbell)", "back-squat"],
      ["Overhead Press (Barbell)", "overhead-press"],
      ["Triceps Pushdown (Cable)", "triceps-pushdown"],
      ["Bicep Curl (Dumbbell)", "biceps-curl"],
      ["Bicep Curl (Barbell)", "barbell-curl"],
      ["Hammer Curl (Dumbbell)", "hammer-curls"],
      ["Bent Over Row (Barbell)", "barbell-row"],
      ["Lat Pulldown (Cable)", "wide-grip-lat-pulldown"],
      ["Leg Extension (Machine)", "leg-extensions"],
      ["Hip Thrust (Barbell)", "barbell-hip-thrust"],
      ["Chest Fly (Dumbbell)", "dumbbell-flyes"],
      ["Lunge (Dumbbell)", "dumbbell-lunges"],
      ["Triceps Dip", "dips-triceps-version"],
      ["Pull Up", "pull-up"],
      ["Chin Up", "chin-up"],
      ["Push Up", "pushups"],
      ["Crunch", "crunches"],
      ["Running (Treadmill)", "running-treadmill"],
      ["Cable Crossovers", "cable-crossover"],
      ["Seated Wrist Curl (Barbell)", "seated-palm-up-barbell-wrist-curl"],
      // German
      ["Bankdrücken (Kurzhantel)", "dumbbell-bench-press"],
      ["Bankdrücken (Langhantel)", "barbell-bench-press"],
      ["Beinbeugen sitzend", "seated-leg-curl"],
      ["Beinbeugen sitzend (Maschine)", "seated-leg-curl"],
      ["Beinpresse (Maschine)", "leg-press"],
      ["Beinpresse sitzend", "leg-press"],
      ["Beinstrecken", "leg-extensions"],
      ["Beinstrecken (Maschine)", "leg-extensions"],
      ["Bizepscurl (Kabel)", "standing-biceps-cable-curl"],
      ["Bizepscurl (Kurzhantel)", "biceps-curl"],
      ["Bizepscurl (Langhantel)", "barbell-curl"],
      ["Bizepscurl (Maschine)", "machine-bicep-curl"],
      ["Brustpresse (Maschine)", "leverage-chest-press"],
      ["Crosstrainer", "elliptical-trainer"],
      ["Crunch (Maschine)", "ab-crunch-machine"],
      ["Crunch am Kabelzug", "cable-crunch"],
      ["Curl hinter dem Rücken (Kabelzug)", "cable-behind-the-back-curl"],
      ["Einarmiger Latzug", "one-arm-lat-pulldown"],
      ["Einarmiges Rudern (Kabelzug)", "seated-one-arm-cable-pulley-rows"],
      ["Einarmiges Rudern am Kabel", "seated-one-arm-cable-pulley-rows"],
      ["Einarmiges Seitheben (Kabelzug)", "cable-lateral-raise"],
      ["Fliegende (Maschine)", "butterfly"],
      ["Hammer Curl (Kurzhantel)", "hammer-curls"],
      ["Hip Thrust (Langhantel)", "barbell-hip-thrust"],
      ["Hip Thrust (Maschine)", "machine-hip-thrust"],
      ["Hängendes Beinheben", "hanging-leg-raise"],
      ["Hängendes Knieheben", "hanging-knee-raise"],
      ["Incline Curl sitzend (Kurzhantel)", "incline-dumbbell-curl"],
      ["Iso-Laterales Rudern", "leverage-iso-row"],
      ["Iso-Laterales Rudern (Maschine)", "leverage-iso-row"],
      ["Klimmzug", "pull-up"],
      ["Klimmzug (Unterstützt)", "assisted-pull-up"],
      ["Klimmzüge (Unterstützt)", "assisted-pull-up"],
      ["Kreuzheben (Langhantel)", "deadlift"],
      ["Kurzhantel Rudern", "one-arm-dumbbell-row"],
      ["Kurzhantel Rudern auf Schrägbank (Kurzhantel)", "dumbbell-incline-row"],
      ["Latzug (Kabel)", "wide-grip-lat-pulldown"],
      ["Latzug (Kabelzug)", "wide-grip-lat-pulldown"],
      ["Latzug (Maschine)", "machine-lat-pulldown"],
      ["Latzug - Enger Griff (Kabel)", "close-grip-front-lat-pulldown"],
      ["Latzug - Enger Griff (Kabelzug)", "close-grip-front-lat-pulldown"],
      ["Laufband", "running-treadmill"],
      ["Liegendes Beinbeugen (Maschine)", "leg-curl"],
      ["Liegestütz", "pushups"],
      ["Preacher Curl (Maschine)", "machine-preacher-curls"],
      ["Reverse Fliegende (Maschine)", "reverse-machine-flyes"],
      ["Rudern am Kabel sitzend", "seated-cable-rows"],
      ["Rumänisches Kreuzheben (Langhantel)", "romanian-deadlift"],
      ["Rumpfbeugen mit dem Kabel", "cable-crunch"],
      ["Rückenstrecken (Maschine)", "machine-back-extension"],
      ["Schrägbankdrücken (Kurzhantel)", "incline-dumbbell-press"],
      ["Schrägbankdrücken (Langhantel)", "barbell-incline-bench-press-medium-grip"],
      ["Schulterdrücken (Kurzhantel)", "dumbbell-shoulder-press"],
      ["Schulterdrücken (Langhantel)", "overhead-press"],
      ["Schulterdrücken (Multipresse)", "smith-machine-overhead-shoulder-press"],
      ["Schulterpresse sitzend (Maschine)", "machine-shoulder-military-press"],
      ["Seitheben (Kabelzug)", "cable-lateral-raise"],
      ["Seitheben (Kurzhantel)", "lateral-raise"],
      ["Seitheben (Maschine)", "machine-lateral-raise"],
      ["Seitheben im sitzen (Kurzhantel)", "seated-side-lateral-raise"],
      ["Sitzendes Rudern - Stangengriff (Kabelzug)", "seated-cable-rows"],
      ["Sitzendes Rudern - V-Griff (Kabelzug)", "seated-cable-rows"],
      ["Sitzendes Rudern am Kabelzug - V-Griff (Kabel)", "seated-cable-rows"],
      ["Squat (Langhantel)", "back-squat"],
      ["Stirndrücken (Kurzhantel)", "lying-dumbbell-tricep-extension"],
      ["Tiefe Cable Crossovers", "low-cable-crossover"],
      ["Trizeps-Pushdown mit Seil (Kabelzug)", "triceps-pushdown-rope-attachment"],
      ["Trizepsdrücken", "triceps-pushdown"],
      ["Trizepsdrücken (Kabelzug)", "triceps-pushdown"],
      ["Trizepsdrücken (Maschine)", "dip-machine"],
      ["Trizepsdrücken mit dem Seil", "triceps-pushdown-rope-attachment"],
      ["Unterarmstütz", "plank"],
      ["Vorgebeugtes Rudern (Langhantel)", "barbell-row"],
      ["Wadendrücken (Maschine)", "calf-press"],
      ["Wadenheben (Maschine)", "calf-raise"],
      ["Wadenpressen (Maschine)", "calf-press"],
      ["Wrist Curl mit den Handflächen nach oben sitzend", "seated-dumbbell-palms-up-wrist-curl"],
      ["Überkopf-Trizepsstrecken (Kabelzug)", "cable-rope-overhead-triceps-extension"],
    ] as const
  ).map(([name, id]) => [normalizedName(name), `builtin:${id}`]),
);

type LibraryExercise = (typeof exerciseLibrary)[number];
const exercisesByName = new Map<string, LibraryExercise | null>();
for (const exercise of exerciseLibrary) {
  for (const label of new Set([
    normalizedName(exercise.name),
    normalizedName(exercise.catalogName),
  ])) {
    exercisesByName.set(label, exercisesByName.has(label) ? null : exercise);
  }
}

/** The library exercise a normalised name stands for, if any. */
export function matchExercise(name: string) {
  const alias = HEVY_ALIASES.get(name);
  if (alias) return builtInExercise(alias);
  const exact = exercisesByName.get(name);
  if (exact) return exact;
  const withEquipment = /^(.+) \((.+)\)$/.exec(name);
  if (!withEquipment) return undefined;
  const [, base = "", equipment = ""] = withEquipment;
  // "Deadlift (Barbell)" is "Barbell Deadlift"; "Leg Press (Machine)" is "Leg Press" on a machine.
  const swapped = exercisesByName.get(`${equipment} ${base}`);
  if (swapped) return swapped;
  const plain = exercisesByName.get(base);
  return plain && sameEquipment(plain.equipment, equipment) ? plain : undefined;
}

const METRIC_FIELDS = [
  ["weight", "weightKg"],
  ["reps", "reps"],
  ["distance", "distanceMeters"],
  ["duration", "durationSeconds"],
] as const;

/** Floors and steps go in the reps column, as Hevy writes them for its stair machines. */
const takes = (type: ExerciseType, metric: SetMetric) =>
  usesMetric(type, metric) || (metric === "reps" && usesMetric(type, "count"));

type Measured = { weightKg: number | null } & Partial<
  Record<"reps" | "distanceMeters" | "durationSeconds", number | null>
>;

/**
 * The measurements a set gives. Hevy writes zeros in columns an exercise doesn't use, such as a
 * duration of 0 on a strength set: only a real value decides what the exercise measures.
 */
export function setMetrics(set: Measured): SetMetric[] {
  return METRIC_FIELDS.flatMap(([metric, field]) => {
    const value = set[field];
    return value !== null && value !== undefined && value !== 0 ? [metric] : [];
  });
}

/**
 * Whether sets giving these measurements fit an exercise type: it takes every one of them, and
 * assistance only goes on an assisted exercise. An import keeps the library's exercise when its
 * type fits.
 */
export function fitsType(
  type: ExerciseType,
  metrics: Iterable<SetMetric>,
  assisted: boolean,
): boolean {
  return (
    (!assisted || type === "assisted_bodyweight") &&
    [...metrics].every((metric) => takes(type, metric))
  );
}

function inferType(metrics: ReadonlySet<SetMetric>, name: string, assisted: boolean): ExerciseType {
  const weight = metrics.has("weight");
  // Only a count of floors or steps comes with a time and nothing else.
  if (metrics.has("reps") && metrics.has("duration") && !weight && !metrics.has("distance"))
    return /\bsteps?\b/.test(name) ? "steps_duration" : "floors_duration";
  if (metrics.has("reps") || !(metrics.has("distance") || metrics.has("duration"))) {
    if (assisted) return "assisted_bodyweight";
    if (!weight) return "bodyweight_reps";
    return /(?<!\p{L})(weighted|gewichtet)(?!\p{L})/u.test(name)
      ? "weighted_bodyweight"
      : "weight_reps";
  }
  if (metrics.has("distance")) return weight ? "weight_distance" : "distance_duration";
  return weight ? "weight_duration" : "duration";
}

/**
 * How every entry of one exercise is stored: as the built-in exercise when all its sets fit it,
 * else as one custom exercise whose type fits the sets of every entry in the file.
 */
function identifyExercise(key: string, entries: readonly HevyExercise[]) {
  const builtIn = matchExercise(key);
  const sets = entries.flatMap((entry) => entry.sets);
  /** Each measurement the sets give, with the CSV row that first gives it. */
  const metrics = new Map<SetMetric, number>();
  for (const entry of entries) {
    for (const [index, set] of entry.sets.entries()) {
      for (const metric of setMetrics(set)) {
        if (!metrics.has(metric)) metrics.set(metric, entry.setRows[index] ?? entry.row);
      }
    }
  }
  const assisted =
    sets.some((set) => (set.weightKg ?? 0) < 0) || namedAssisted(key, new Set(metrics.keys()));
  const fits = (type: ExerciseType) => fitsType(type, metrics.keys(), assisted);
  const name = entries[0]?.name ?? key;
  if (builtIn && fits(builtIn.type)) return { name, type: builtIn.type, builtIn, like: builtIn };
  const type = inferType(new Set(metrics.keys()), key, assisted);
  if (!fits(type)) {
    throw new HevyImportError(
      `Hevy CSV row ${firstUnfitRow(key, entries)} combines measurements Leve cannot import.`,
    );
  }
  // A library exercise the sets don't fit, such as a pull-up with added weight, still gives the
  // custom exercise its muscles and equipment.
  return { name, type, builtIn: null, like: builtIn ?? null };
}

/**
 * "Assisted" in a name means assistance only for sets of reps: a timed or distance exercise of
 * that name, such as an assisted stretch, measures what its sets say. Hevy's German names say
 * "Unterstützt".
 */
const namedAssisted = (key: string, metrics: ReadonlySet<SetMetric>) =>
  /(?<!\p{L})(assisted|unterstützt)(?!\p{L})/u.test(key) &&
  !metrics.has("distance") &&
  !metrics.has("duration");

/** The library's equipment label as a custom exercise stores it. */
function equipmentOf(label: string): Equipment {
  const key = normalizedName(label).replace(/s$/, "");
  if (key === "bodyweight") return "none";
  if (key === "e z curl bar") return "barbell";
  if (key === "band") return "resistance_band";
  return EQUIPMENT.find((equipment) => equipment === key) ?? "other";
}

/** Muscles and equipment for a custom exercise, taken from the library exercise it is like. */
function customDetails(like: LibraryExercise | null) {
  if (!like) return { primaryMuscle: "other", secondaryMuscles: [], equipment: "other" };
  const [primaryMuscle = "other", ...others] = like.primaryMuscles;
  const secondaryMuscles = [...new Set([...others, ...like.secondaryMuscles])].filter(
    (muscle) => muscle !== primaryMuscle && muscle !== "other",
  );
  return { primaryMuscle, secondaryMuscles, equipment: equipmentOf(like.equipment) };
}

/** The row whose set first makes the exercise's sets fit no type, read in file order. */
function firstUnfitRow(key: string, entries: readonly HevyExercise[]) {
  const metrics = new Set<SetMetric>();
  let negative = false;
  for (const entry of entries) {
    for (const [index, set] of entry.sets.entries()) {
      for (const metric of setMetrics(set)) metrics.add(metric);
      negative ||= (set.weightKg ?? 0) < 0;
      const assisted = negative || namedAssisted(key, metrics);
      if (!fitsType(inferType(metrics, key, assisted), metrics, assisted)) {
        return entry.setRows[index] ?? entry.row;
      }
    }
  }
  return entries[0]?.row;
}

function note(
  kind: "workout_note" | "exercise_note",
  id: string,
  content: JsonObject,
): RecordWrite {
  return { kind, id, content: { ...content, pinned: false, agent: null } };
}

/**
 * A note as Leve keeps it. Text longer than one note, such as several notes a Leve export joined
 * with blank lines, becomes several notes split at blank lines. Short text stays one note, so its
 * id doesn't change.
 */
function noteParts(text: string): string[] {
  if (!text.trim()) return [];
  if (text.length <= LIMITS.noteLength) return [text];
  const parts: string[] = [];
  for (const paragraph of text.split("\n\n")) {
    const last = parts.at(-1);
    if (last !== undefined && last.length + 2 + paragraph.length <= LIMITS.noteLength)
      parts[parts.length - 1] = `${last}\n\n${paragraph}`;
    else parts.push(paragraph);
  }
  // A paragraph longer than a note stays whole, and checkRecord names its row.
  return parts.filter((part) => part.trim());
}

/** Stops at the first value Leve can't store, naming the CSV row it came from. */
function checkRecord(record: RecordWrite, row: number) {
  const content = leveContract.normalize(record.kind, record.content);
  const [issue] = leveContract.validateContent(record.kind, content, record.id);
  if (issue) {
    const field = issue.path.replace(/^\$\.?/, "") || record.kind;
    throw new HevyImportError(`Hevy CSV row ${row} has a value Leve can't store (${field}).`);
  }
}

type IdentifiedExercise = ReturnType<typeof identifyExercise> & {
  id: string;
  /** The custom exercise to create; null for a built-in one. */
  record: RecordWrite | null;
};

/**
 * The id of the custom exercise an import creates for a Hevy exercise Leve's library lacks, from
 * its normalised name: the CSV and routine link imports create the same one.
 */
export async function hevyExerciseId(key: string) {
  const digest = await digestStringAsync(CryptoDigestAlgorithm.SHA256, key);
  return `${HEVY_EXERCISE_ID_PREFIX}${digest.slice(0, 48)}`;
}

/**
 * The custom exercise an import creates for a Hevy exercise Leve's library lacks, with the muscles
 * and equipment of the library exercise it is like (one its sets don't fit), if any.
 */
export function hevyCustomExercise(
  id: string,
  name: string,
  type: ExerciseType,
  like: LibraryExercise | null = null,
): RecordWrite {
  return {
    kind: "custom_exercise",
    id,
    content: {
      name,
      type,
      ...customDetails(like),
      usesBodyweight: type === "weighted_bodyweight" || type === "assisted_bodyweight",
      archived: false,
    },
  };
}

/** Parse and prepare records before opening the device write transaction. */
export async function prepareHevyImport(csv: string): Promise<WorkoutImport[]> {
  const workouts = parseHevyCsv(csv);
  const entriesByName = new Map<string, HevyExercise[]>();
  for (const workout of workouts) {
    for (const exercise of workout.exercises) {
      const key = normalizedName(exercise.name);
      const entries = entriesByName.get(key);
      if (entries) entries.push(exercise);
      else entriesByName.set(key, [exercise]);
    }
  }
  const exercises = new Map<string, IdentifiedExercise>();
  for (const [key, entries] of entriesByName) {
    const identified = identifyExercise(key, entries);
    if (identified.builtIn) {
      exercises.set(key, { ...identified, id: identified.builtIn.id, record: null });
      continue;
    }
    const id = await hevyExerciseId(key);
    const record = hevyCustomExercise(id, identified.name, identified.type, identified.like);
    checkRecord(record, entries[0]?.row ?? 0);
    exercises.set(key, { ...identified, id, record });
  }

  const occurrences = new Map<string, number>();
  const result: WorkoutImport[] = [];
  for (const workout of workouts) {
    const occurrence = (occurrences.get(workout.minute) ?? 0) + 1;
    occurrences.set(workout.minute, occurrence);
    const id = `${HEVY_WORKOUT_ID_PREFIX}${workout.minute}:${occurrence}`;
    const records: RecordWrite[] = [];
    const add = (record: RecordWrite, row: number) => {
      checkRecord(record, row);
      records.push(record);
    };
    add(
      {
        kind: "workout",
        id,
        content: {
          title: workout.title,
          startedAt: workout.startedAt,
          endedAt: workout.endedAt,
          routineId: null,
        },
      },
      workout.row,
    );
    for (const [part, text] of noteParts(workout.description).entries()) {
      add(
        note("workout_note", `${id}:note${part ? `:${part + 1}` : ""}`, {
          workoutId: id,
          text,
          createdAt: workout.endedAt,
        }),
        workout.row,
      );
    }
    for (const [entryIndex, exercise] of workout.exercises.entries()) {
      const identified = exercises.get(normalizedName(exercise.name));
      if (!identified) throw new HevyImportError(`Hevy CSV row ${exercise.row} has no exercise.`);
      const { type } = identified;
      const entryId = `${id}:e:${entryIndex + 1}`;
      // Written with the first workout that uses it, unless that one is skipped.
      if (identified.record) records.push(identified.record);
      add(
        {
          kind: "workout_exercise",
          id: entryId,
          content: {
            workoutId: id,
            exerciseId: identified.id,
            exerciseName: exercise.name,
            exerciseType: type,
            position: entryIndex + 1,
            supersetId: exercise.supersetId,
            restSeconds: 0,
            doubleDumbbellVolume: false,
          },
        },
        exercise.row,
      );
      for (const [part, text] of noteParts(exercise.notes).entries()) {
        add(
          note("exercise_note", `${entryId}:note${part ? `:${part + 1}` : ""}`, {
            exerciseId: identified.id,
            workoutId: id,
            text,
            createdAt: workout.endedAt,
          }),
          exercise.row,
        );
      }
      for (const [setIndex, set] of exercise.sets.entries()) {
        add(
          {
            kind: "workout_set",
            id: `${entryId}:s:${setIndex + 1}`,
            content: {
              ...set,
              workoutExerciseId: entryId,
              position: setIndex + 1,
              // Measurements the type doesn't use stay empty, whatever the file wrote there.
              weightKg:
                set.weightKg === null || !usesMetric(type, "weight")
                  ? null
                  : Math.abs(set.weightKg),
              reps: usesMetric(type, "reps") ? set.reps : null,
              distanceMeters: usesMetric(type, "distance") ? set.distanceMeters : null,
              durationSeconds: usesMetric(type, "duration") ? set.durationSeconds : null,
              count: usesMetric(type, "count") ? set.reps : null,
              completedAt: workout.endedAt,
            },
          },
          exercise.setRows[setIndex] ?? exercise.row,
        );
      }
    }
    result.push({ id, records });
  }
  return result;
}

export interface HevyImportResult {
  added: number;
  /** Workouts already in Leve, left as they are. */
  existing: number;
  /** Workouts deleted in Leve, which an import never brings back. */
  deleted: number;
}

/** An existing or deleted workout owns its whole tree. Add the rest in one local transaction. */
export function importHevyWorkouts(
  store: DeviceStore,
  workouts: readonly WorkoutImport[],
): HevyImportResult {
  const writes: RecordWrite[] = [];
  const seen = new Set<string>();
  const result = { added: 0, existing: 0, deleted: 0 };
  for (const workout of workouts) {
    const current = store.get("workout", workout.id);
    if (current) {
      if (current.deleted) result.deleted++;
      else result.existing++;
      continue;
    }
    for (const record of workout.records) {
      const key = `${record.kind}/${record.id}`;
      if (seen.has(key) || store.editVersion(record.kind, record.id) !== null) continue;
      seen.add(key);
      writes.push(record);
    }
    result.added++;
  }
  if (writes.length) store.putMany(writes);
  return result;
}

const workoutCount = (count: number) => `${count} workout${count === 1 ? "" : "s"}`;
const were = (count: number) => (count === 1 ? "was" : "were");

/** What an import did, in a sentence or two. */
export function hevyImportSummary({ added, existing, deleted }: HevyImportResult) {
  const sentences = [
    added === 0 ? "No new workouts in this file." : `Added ${workoutCount(added)}.`,
  ];
  if (existing) sentences.push(`${workoutCount(existing)} ${were(existing)} already in Leve.`);
  if (deleted) {
    const stay = deleted === 1 ? "it stays" : "they stay";
    sentences.push(
      `${workoutCount(deleted)} ${were(deleted)} deleted in Leve, so ${stay} deleted.`,
    );
  }
  return sentences.join(" ");
}
