import { type JsonObject, jsonEqual } from "@leve/contract";
import { supersetPartnersText } from "../model/supersets.ts";

/* The fields that differ between two versions of a routine or measurement, for its sync review. */

const labels: Record<string, string> = {
  title: "Name",
  folderId: "Folder ID",
  position: "Order",
  takenAt: "Recorded at",
  bodyweightKg: "Bodyweight (kg)",
  fatPercent: "Body fat (%)",
  exercises: "Exercise",
  sets: "Set",
  weightKg: "Load (kg)",
  durationSeconds: "Duration (s)",
  distanceMeters: "Distance (m)",
  restSeconds: "Rest (s)",
  rpe: "RPE",
  repRangeMin: "Minimum reps",
  repRangeMax: "Maximum reps",
  useRepRange: "Use rep range",
  supersetId: "Superset",
  exerciseType: "Exercise type",
  exerciseName: "Movement",
  exerciseId: "Movement ID",
  createdAt: "Created",
  id: "ID",
};

type Difference = { path: string; local: string; remote: string };
function differences(local: unknown, remote: unknown, path = ""): Difference[] {
  if (jsonEqual(local ?? null, remote ?? null)) return [];
  const object = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  if ((local && typeof local === "object") || (remote && typeof remote === "object")) {
    const left = object(local);
    const right = object(remote);
    return [...new Set([...Object.keys(left), ...Object.keys(right)])].flatMap((key) => {
      const nested =
        Array.isArray(local) || Array.isArray(remote)
          ? `${path} ${Number(key) + 1}`
          : [path, labels[key] ?? key.charAt(0).toUpperCase() + key.slice(1)]
              .filter(Boolean)
              .join(" · ");
      return differences(left[key], right[key], nested);
    });
  }
  // Who an exercise is with already reads as words (see withSupersetPartners).
  const words = path.endsWith(` · ${labels.supersetId}`);
  const value = (v: unknown) =>
    v == null ? "None" : typeof v === "string" && !words ? JSON.stringify(v) : String(v);
  return [{ path, local: value(local), remote: value(remote) }];
}

/**
 * A routine with each exercise's superset number put as who it is with ("With Row"), since the
 * numbers are random: two versions with the same supersets compare equal however they are numbered.
 */
function withSupersetPartners(content: JsonObject): JsonObject {
  if (!Array.isArray(content.exercises)) return content;
  const exercises = content.exercises as JsonObject[];
  const entries = exercises.map((exercise) => ({
    id: String(exercise.id),
    name: String(exercise.exerciseName ?? "Exercise"),
    supersetId: typeof exercise.supersetId === "number" ? exercise.supersetId : null,
  }));
  return {
    ...content,
    exercises: exercises.map((exercise) => {
      const partners = supersetPartnersText(entries, String(exercise.id));
      // On its own it has none, as an exercise without the field does.
      return { ...exercise, supersetId: partners === "None" ? null : partners };
    }),
  };
}

/** Each differing field of two versions of a routine or measurement, with both values. */
export function reviewDifferences(local: JsonObject, remote: JsonObject): Difference[] {
  const here = withSupersetPartners(local);
  const there = withSupersetPartners(remote);
  const found = differences(here, there);
  if (found.length || jsonEqual(local, remote)) return found;
  // Only superset numbers differ: say who each renumbered exercise is with on both sides, so the
  // review isn't empty.
  const list = (content: JsonObject) =>
    Array.isArray(content.exercises) ? (content.exercises as JsonObject[]) : [];
  return list(local).flatMap((exercise, index) => {
    const other = list(remote)[index];
    if (!other || jsonEqual(exercise.supersetId ?? null, other.supersetId ?? null)) return [];
    const partners = (content: JsonObject) => String(list(content)[index]?.supersetId ?? "None");
    if (partners(here) === "None" && partners(there) === "None") return [];
    return [
      {
        path: `${labels.exercises} ${index + 1} · ${labels.supersetId}`,
        local: partners(here),
        remote: partners(there),
      },
    ];
  });
}
