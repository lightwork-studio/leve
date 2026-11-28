import { HEVY_ROUTINE_ID_PREFIX, leveContract } from "@leve/contract";
import { builtInExercise, type ExerciseType, usesMetric } from "@leve/core";
import type { DeviceStore } from "@leve/storage";
import {
  HEVY_ROUTINE_PATH,
  HEVY_SHORT_ID,
  type HevyRoutine,
  httpTransport,
  type Transport,
  TransportError,
} from "@leve/sync";
import { routineEffortScale } from "../model/effort.ts";
import {
  hevyCustomExercise,
  hevyExerciseId,
  matchExercise,
  normalizedName,
  type RecordWrite,
} from "./hevy-import.ts";
import { nextRoutinePosition } from "./routine-actions.ts";

/*
 * Imports a routine someone shared from Hevy as a link (`https://hevy.com/routine/<short id>`).
 * The phone asks its sync server, which reads the routine from Hevy; without a server (local
 * mode, or a browser) there is no way to read it. The routine's id comes from the link, so
 * importing the same link again, here or on another phone, finds it instead of adding a copy.
 */

export class HevyRoutineImportError extends Error {
  override name = "HevyRoutineImportError";
}

/** Asking a server that can't import from Hevy: an older one, or one of your own without it. */
const NO_IMPORT_HERE =
  "This sync server can't import Hevy routines. If it's your own server, update it.";

/** Hevy can be slow; the server gives up on it after 10 s. */
const IMPORT_TIMEOUT_MS = 20_000;

/** The short id of the first Hevy routine link in pasted or shared text, or null. */
export function hevyRoutineShortId(text: string): string | null {
  // The host must start the link or follow its scheme: not "nothevy.com", nor a link inside another.
  const match = /(?:^|[\s(<"']|https?:\/\/)(?:www\.)?hevy\.com\/routine\/([A-Za-z0-9_-]+)/i.exec(
    text,
  );
  const id = match?.[1];
  return id && HEVY_SHORT_ID.test(id) ? id : null;
}

/** The server this phone is signed in to, for the import's request. */
export interface ImportServer {
  server: string;
  token(): Promise<string | null>;
}

/** Asks the server for the shared routine, in Leve's terms. */
export async function fetchSharedHevyRoutine(
  shortId: string,
  connection: ImportServer,
  connect: (server: string, headers: () => Promise<Record<string, string>>) => Transport = (
    server,
    headers,
  ) => httpTransport(server, headers, IMPORT_TIMEOUT_MS),
): Promise<HevyRoutine> {
  const transport = connect(connection.server, async () => {
    const token = await connection.token();
    if (!token) throw new Error("not signed in");
    return { authorization: `Bearer ${token}` };
  });
  let status: number;
  let body: unknown;
  try {
    ({ status, body } = await transport(HEVY_ROUTINE_PATH, { shortId }));
  } catch (error) {
    if (error instanceof TransportError) {
      throw new HevyRoutineImportError(
        "Leve couldn't reach its sync server. Check your connection and try again.",
      );
    }
    throw error;
  }
  const answer = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  if (status === 200 && answer.routine && typeof answer.routine === "object") {
    const routine = answer.routine as HevyRoutine;
    if (routine.version !== 1 || !Array.isArray(routine.exercises)) {
      throw new HevyRoutineImportError("This version of Leve can't read the routine. Update Leve.");
    }
    return routine;
  }
  const error = (answer.error ?? {}) as { code?: unknown; message?: unknown };
  const message = typeof error.message === "string" ? error.message : "";
  if (error.code === "invalid_request" && message === "unknown endpoint") {
    throw new HevyRoutineImportError(NO_IMPORT_HERE);
  }
  switch (error.code) {
    case "unauthorized":
      throw new HevyRoutineImportError("Sign in again to import from Hevy.");
    case "not_found":
      throw new HevyRoutineImportError(
        "Hevy doesn't know this routine. Check the link, or ask for a new one.",
      );
    case "invalid_request":
      throw new HevyRoutineImportError("That isn't a Hevy routine link.");
    case "unsupported":
      throw new HevyRoutineImportError(message || "Leve can't import this Hevy routine.");
    default:
      throw new HevyRoutineImportError(
        message || "Leve can't read routines from Hevy right now. Try again later.",
      );
  }
}

export interface PreparedHevyRoutine {
  id: string;
  title: string;
  /** The routine, without its position, which is chosen when it is written. */
  routine: RecordWrite;
  /** Custom exercises for Hevy exercises Leve's library lacks. */
  exercises: RecordWrite[];
}

/** Stops at the first value Leve can't store. */
function checkRecord(record: RecordWrite) {
  const content = leveContract.normalize(record.kind, record.content);
  const [issue] = leveContract.validateContent(record.kind, content, record.id);
  if (issue) {
    const field = issue.path.replace(/^\$\.?/, "") || record.kind;
    throw new HevyRoutineImportError(`The Hevy routine has a value Leve can't store (${field}).`);
  }
}

/**
 * The records for a shared routine. Each exercise is the library's when it measures sets the
 * same way, else the custom exercise the CSV import would create for the same name. An existing
 * custom exercise keeps its own type, and the targets follow it.
 */
export async function prepareHevyRoutine(
  store: DeviceStore,
  routine: HevyRoutine,
): Promise<PreparedHevyRoutine> {
  const id = `${HEVY_ROUTINE_ID_PREFIX}${routine.shortId}`;
  const customs = new Map<string, RecordWrite>();
  const exercises = [];
  for (const [index, entry] of routine.exercises.entries()) {
    const key = normalizedName(entry.name);
    const builtIn = matchExercise(key);
    let exerciseId: string;
    let type: ExerciseType;
    if (builtIn && builtIn.type === entry.exerciseType) {
      exerciseId = builtIn.id;
      type = builtIn.type;
    } else {
      exerciseId = await hevyExerciseId(key);
      const existing = store.get("custom_exercise", exerciseId)?.content?.type;
      type = typeof existing === "string" ? (existing as ExerciseType) : entry.exerciseType;
      if (existing === undefined && !customs.has(exerciseId)) {
        const record = hevyCustomExercise(exerciseId, entry.name, type);
        checkRecord(record);
        customs.set(exerciseId, record);
      }
    }
    const entryId = `${id}:e:${index + 1}`;
    exercises.push({
      id: entryId,
      exerciseId,
      exerciseName: builtInExercise(exerciseId)?.name ?? entry.name,
      exerciseType: type,
      supersetId: entry.supersetId,
      restSeconds: entry.restSeconds,
      useRepRange: entry.sets.some((set) => set.repRangeMin !== null || set.repRangeMax !== null),
      sets: entry.sets.map((set, setIndex) => ({
        id: `${entryId}:s:${setIndex + 1}`,
        type: set.type,
        // Measurements the type doesn't use stay empty, whatever Hevy wrote there.
        weightKg: usesMetric(type, "weight") ? set.weightKg : null,
        reps: usesMetric(type, "reps") ? set.reps : null,
        repRangeMin: usesMetric(type, "reps") ? set.repRangeMin : null,
        repRangeMax: usesMetric(type, "reps") ? set.repRangeMax : null,
        distanceMeters: usesMetric(type, "distance") ? set.distanceMeters : null,
        durationSeconds: usesMetric(type, "duration") ? set.durationSeconds : null,
        count: null,
        rpe: set.rpe,
      })),
    });
  }
  const record: RecordWrite = {
    kind: "routine",
    id,
    content: {
      title: routine.title,
      folderId: null,
      position: 1,
      effortScale: routineEffortScale({ exercises }),
      exercises,
    },
  };
  checkRecord(record);
  return { id, title: routine.title, routine: record, exercises: [...customs.values()] };
}

export type HevyRoutineImportResult = "added" | "existing" | "deleted";

/**
 * Adds the routine, unfiled after the others, with the custom exercises it needs, in one local
 * transaction. A routine already imported from the same link stays as it is, and one deleted
 * stays deleted: an import never overwrites or brings back a record.
 */
export function importHevyRoutine(
  store: DeviceStore,
  prepared: PreparedHevyRoutine,
): HevyRoutineImportResult {
  const current = store.get("routine", prepared.id);
  if (current) return current.deleted ? "deleted" : "existing";
  const writes = prepared.exercises.filter(
    (record) => store.editVersion(record.kind, record.id) === null,
  );
  writes.push({
    ...prepared.routine,
    content: { ...prepared.routine.content, position: nextRoutinePosition(store, null) },
  });
  store.putMany(writes);
  return "added";
}

/** What an import did, in a sentence. */
export function hevyRoutineImportSummary(result: HevyRoutineImportResult, title: string) {
  switch (result) {
    case "added":
      return `Added the routine "${title}".`;
    case "existing":
      return `"${title}" is already in Leve, so nothing changed.`;
    case "deleted":
      return `"${title}" was imported before and deleted in Leve, so it stays deleted.`;
  }
}
