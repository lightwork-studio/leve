import type { ExerciseType, SetType } from "@leve/core";

/*
 * A routine someone shared from Hevy, as the import Worker (apps/hevy-import) passes it on to the
 * app. Both use these.
 */

/** The Worker answers `GET <this><short id>`. */
export const HEVY_ROUTINE_PATH = "/routine/";
/** The short id of a `hevy.com/routine/<id>` link. */
export const HEVY_SHORT_ID = /^[A-Za-z0-9_-]{6,32}$/;

/** A shared Hevy routine in Leve's terms, version 1. */
export interface HevyRoutine {
  version: 1;
  shortId: string;
  title: string;
  exercises: HevyRoutineExercise[];
}

export interface HevyRoutineExercise {
  /** Hevy's English name, such as "Bench Press (Barbell)". */
  name: string;
  /** Hevy's id for the exercise, or null for one Hevy doesn't name. */
  hevyTemplateId: string | null;
  exerciseType: ExerciseType;
  supersetId: number | null;
  restSeconds: number;
  sets: HevyRoutineSet[];
}

export interface HevyRoutineSet {
  type: SetType;
  weightKg: number | null;
  reps: number | null;
  repRangeMin: number | null;
  repRangeMax: number | null;
  distanceMeters: number | null;
  durationSeconds: number | null;
  rpe: number | null;
}

/**
 * Why a routine couldn't be read: a bad id (`invalid_request`), a link Hevy doesn't know
 * (`not_found`), a routine Leve can't represent (`unsupported`), or Hevy, the Worker's key or its rate
 * limit not letting it through (`unavailable`, `too_many_requests`).
 */
export type HevyRoutineErrorCode =
  | "invalid_request"
  | "not_found"
  | "unsupported"
  | "unavailable"
  | "too_many_requests";
