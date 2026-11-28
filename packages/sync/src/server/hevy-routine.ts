// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { type ExerciseType, LIMITS, RPE_VALUES, type SetType } from "@leve/core";
import {
  HEVY_SHORT_ID,
  type HevyRoutine,
  type HevyRoutineErrorCode,
  type HevyRoutineExercise,
  type HevyRoutineSet,
} from "../hevy-routine.ts";
import type { AuthOutcome } from "./auth.ts";

export * from "../hevy-routine.ts";

/*
 * Reads a routine someone shared from Hevy (a `hevy.com/routine/<short id>` link) for the phone
 * to import. Hevy's website loads shared routines from this endpoint with its own web key; the
 * server holds that key so it never ships in the app. The server keeps nothing: it passes on a
 * Leve-owned copy of the routine without Hevy's account details, and Hevy only learns the short
 * id.
 */

const HEVY_API = "https://api.hevyapp.com/routine_with_short_id/";
const TIMEOUT_MS = 10_000;
/** A routine of 50 exercises is about 100 KB, mostly Hevy's translated titles. */
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_REST_SECONDS = 3600;
const SUPERSET_MAX = 1000;

export type HevyRoutineResult =
  | { ok: true; routine: HevyRoutine }
  | { ok: false; code: HevyRoutineErrorCode; message: string };

export interface HevyRoutineOptions {
  /** Hevy's web key. */
  apiKey: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Told why Hevy couldn't be read, for the operator. Never given the key or the routine. */
  onError?: (reason: string) => void;
}

/** Hevy's exercise types, as Leve's. Hevy's "bodyweight_reps" takes added weight. */
const EXERCISE_TYPES: Record<string, ExerciseType> = {
  weight_reps: "weight_reps",
  reps_only: "bodyweight_reps",
  bodyweight_reps: "weighted_bodyweight",
  bodyweight_assisted_reps: "assisted_bodyweight",
  duration: "duration",
  weight_duration: "weight_duration",
  distance_duration: "distance_duration",
  short_distance_weight: "weight_distance",
};

const SET_TYPES: Record<string, SetType> = {
  normal: "normal",
  warmup: "warmup",
  failure: "failure",
  dropset: "drop",
};

/** A name from Hevy in a message, cut short: Hevy's text never passes on unbounded. */
const quoted = (name: string) => `"${name.length > 40 ? `${name.slice(0, 39)}…` : name}"`;

class Unreadable extends Error {}
class Unsupported extends Error {}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function text(value: unknown, what: string): string {
  if (typeof value !== "string") throw new Unreadable(`${what} is not text`);
  return value;
}

/** A measurement: null when missing, not a number, or negative. */
function amount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A whole-number measurement such as reps. */
function whole(value: unknown): number | null {
  const number = amount(value);
  return number !== null && Number.isInteger(number) ? number : null;
}

function set(value: unknown): HevyRoutineSet {
  if (!isObject(value)) throw new Unreadable("a set is not an object");
  const indicator = value.indicator ?? "normal";
  const type = SET_TYPES[text(indicator, "a set type")];
  if (!type) throw new Unsupported("The routine has a kind of set Leve doesn't know.");
  // Hevy writes assistance on assisted exercises as a weight; Leve keeps it positive.
  const weight =
    typeof value.weight_kg === "number" && Number.isFinite(value.weight_kg)
      ? Math.abs(value.weight_kg)
      : null;
  const range = isObject(value.rep_range) ? value.rep_range : null;
  let repRangeMin = range ? whole(range.start) : null;
  let repRangeMax = range ? whole(range.end) : null;
  if (repRangeMin !== null && repRangeMax !== null && repRangeMin > repRangeMax) {
    [repRangeMin, repRangeMax] = [repRangeMax, repRangeMin];
  }
  const rpe = (RPE_VALUES as readonly unknown[]).includes(value.rpe) ? (value.rpe as number) : null;
  return {
    type,
    weightKg: weight,
    reps: whole(value.reps),
    repRangeMin,
    repRangeMax,
    distanceMeters: amount(value.distance_meters),
    durationSeconds: amount(value.duration_seconds),
    rpe,
  };
}

function exercise(value: unknown): HevyRoutineExercise {
  if (!isObject(value)) throw new Unreadable("an exercise is not an object");
  const name = text(value.title, "an exercise name").trim().slice(0, LIMITS.titleLength);
  if (!name) throw new Unreadable("an exercise has no name");
  const hevyType = text(value.exercise_type, "an exercise type");
  const exerciseType = EXERCISE_TYPES[hevyType];
  if (!exerciseType) {
    throw new Unsupported(`Leve can't measure sets the way Hevy does for ${quoted(name)}.`);
  }
  if (!Array.isArray(value.sets)) throw new Unreadable("an exercise has no sets");
  if (value.sets.length > LIMITS.routineMaxSets) {
    throw new Unsupported(`${quoted(name)} has more sets than a Leve routine can hold.`);
  }
  const template = value.exercise_template_id;
  const superset = value.superset_id;
  const rest = amount(value.rest_seconds);
  // Hevy lists sets by index; keep that order.
  const sets = value.sets
    .map((item, position) => ({
      item,
      order: isObject(item) && typeof item.index === "number" ? item.index : position,
      position,
    }))
    .sort((a, b) => a.order - b.order || a.position - b.position)
    .map(({ item }) => set(item));
  return {
    name,
    hevyTemplateId: typeof template === "string" && template ? template.slice(0, 100) : null,
    exerciseType,
    supersetId:
      typeof superset === "number" &&
      Number.isInteger(superset) &&
      superset >= 0 &&
      superset <= SUPERSET_MAX
        ? superset
        : null,
    restSeconds: rest === null ? 0 : Math.min(Math.round(rest), MAX_REST_SECONDS),
    sets,
  };
}

/** Leve's copy of Hevy's answer, without Hevy's account details, ids or media. */
export function normalizeHevyRoutine(shortId: string, answer: unknown): HevyRoutine {
  const routine = isObject(answer) && isObject(answer.routine) ? answer.routine : null;
  if (!routine) throw new Unreadable("the answer holds no routine");
  const title = text(routine.title, "the routine name").trim().slice(0, LIMITS.titleLength);
  if (!Array.isArray(routine.exercises)) throw new Unreadable("the routine has no exercises");
  if (!routine.exercises.length) throw new Unsupported("This Hevy routine has no exercises.");
  if (routine.exercises.length > LIMITS.routineMaxExercises) {
    throw new Unsupported("This Hevy routine has more exercises than a Leve routine can hold.");
  }
  return {
    version: 1,
    shortId,
    title: title || "Hevy routine",
    exercises: routine.exercises.map(exercise),
  };
}

/** Reads the body as text, giving up past `limit` bytes. */
async function limitedText(response: Response, limit: number): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (declared > limit) throw new Unreadable(`the answer is ${declared} bytes`);
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new Unreadable(`the answer is over ${limit} bytes`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

const UNAVAILABLE = "Leve can't read routines from Hevy right now. Try again later.";

/** Asks Hevy for the routine behind a short id. */
export async function fetchHevyRoutine(
  shortId: string,
  options: HevyRoutineOptions,
): Promise<HevyRoutineResult> {
  if (!HEVY_SHORT_ID.test(shortId)) {
    return { ok: false, code: "invalid_request", message: "That isn't a Hevy routine link." };
  }
  const report = (reason: string) => {
    try {
      options.onError?.(reason);
    } catch {}
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(`${HEVY_API}${encodeURIComponent(shortId)}`, {
        headers: { accept: "application/json", "x-api-key": options.apiKey },
        redirect: "error",
        signal: controller.signal,
      });
    } catch (error) {
      report(
        controller.signal.aborted
          ? "Hevy didn't answer in time"
          : `couldn't reach Hevy: ${(error as Error)?.message ?? error}`,
      );
      return { ok: false, code: "unavailable", message: UNAVAILABLE };
    }
    if (response.status === 404) {
      await response.body?.cancel().catch(() => {});
      return {
        ok: false,
        code: "not_found",
        message: "Hevy doesn't know this routine. Check the link, or ask for a new one.",
      };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      report(
        response.status === 401 || response.status === 403
          ? `Hevy refused the key (${response.status}); HEVY_WEB_KEY may need replacing`
          : `Hevy answered ${response.status}`,
      );
      return { ok: false, code: "unavailable", message: UNAVAILABLE };
    }
    let answer: unknown;
    try {
      answer = JSON.parse(await limitedText(response, MAX_RESPONSE_BYTES));
    } catch (error) {
      report(
        controller.signal.aborted
          ? "Hevy didn't finish its answer in time"
          : `Hevy's answer can't be read: ${error instanceof Unreadable ? error.message : "not JSON"}`,
      );
      return { ok: false, code: "unavailable", message: UNAVAILABLE };
    }
    try {
      return { ok: true, routine: normalizeHevyRoutine(shortId, answer) };
    } catch (error) {
      if (error instanceof Unsupported) {
        return { ok: false, code: "unsupported", message: error.message };
      }
      report(`Hevy's routine has an unexpected shape: ${(error as Error).message}`);
      return { ok: false, code: "unavailable", message: UNAVAILABLE };
    }
  } finally {
    clearTimeout(timer);
  }
}

const STATUS: Record<HevyRoutineErrorCode | "unauthorized", number> = {
  invalid_request: 400,
  unauthorized: 401,
  not_found: 404,
  unsupported: 422,
  unavailable: 503,
};

export interface HevyRoutineReply {
  status: number;
  body:
    | { routine: HevyRoutine }
    | { error: { code: HevyRoutineErrorCode | "unauthorized"; message: string } };
}

const failure = (code: HevyRoutineErrorCode | "unauthorized", message: string) => ({
  status: STATUS[code],
  body: { error: { code, message } },
});

/**
 * The answer to `POST /import/hevy-routine` with `{ "shortId": "…" }`, for a host that has
 * already read the request's sign-in and JSON body. Only the lifter's own devices may ask, as for
 * sync; without a key the server doesn't import from Hevy (503).
 */
export async function hevyRoutineReply(
  outcome: AuthOutcome,
  body: unknown,
  options: Omit<HevyRoutineOptions, "apiKey"> & { apiKey: string | undefined },
): Promise<HevyRoutineReply> {
  if ("unavailable" in outcome) {
    return failure("unavailable", "Sign-in can't be checked right now. Try again later.");
  }
  if (!("principal" in outcome) || outcome.principal.client.kind !== "device") {
    return failure("unauthorized", "sign in again");
  }
  const shortId = isObject(body) ? body.shortId : undefined;
  if (typeof shortId !== "string" || !HEVY_SHORT_ID.test(shortId)) {
    return failure("invalid_request", "That isn't a Hevy routine link.");
  }
  if (!options.apiKey) {
    options.onError?.("importing from Hevy is off: set HEVY_WEB_KEY");
    return failure("unavailable", "This server doesn't import routines from Hevy.");
  }
  const result = await fetchHevyRoutine(shortId, { ...options, apiKey: options.apiKey });
  return result.ok
    ? { status: 200, body: { routine: result.routine } }
    : failure(result.code, result.message);
}
