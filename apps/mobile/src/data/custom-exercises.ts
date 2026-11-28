import { type Exercise, isRepBased, LIMITS } from "@leve/core";
import type { DeviceStore } from "@leve/storage";
import { exerciseLibrary } from "./exercises.ts";
import { newId } from "./ids.ts";

type StoredExercise = Omit<Exercise, "custom" | "id">;
export type CustomExerciseDraft = Omit<StoredExercise, "archived">;

export function choiceLabel(value: string): string {
  return value[0]?.toUpperCase() + value.slice(1).replaceAll("_", " ");
}

/** The name as saved: trimmed, and refused when empty or too long. */
function checkedName(name: string) {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > LIMITS.titleLength) {
    throw new Error(`Enter an exercise name between 1 and ${LIMITS.titleLength} characters.`);
  }
  return trimmed;
}

export function createCustomExercise(store: DeviceStore, draft: CustomExerciseDraft) {
  const name = checkedName(draft.name);
  const id = newId();
  if (store.get("custom_exercise", id)) throw new Error("Please try creating the exercise again.");
  store.put("custom_exercise", id, { ...draft, name, archived: false });
  return { id, name, type: draft.type, usesBodyweight: draft.usesBodyweight };
}

/** The user's own exercise as stored, or null for a built-in one or one this app can't show. */
export function customExercise(store: DeviceStore, id: string): StoredExercise | null {
  const record = store.get("custom_exercise", id);
  if (!record?.content || record.deleted || record.unavailable) return null;
  return record.content as unknown as StoredExercise;
}

function storedExercise(store: DeviceStore, id: string, openedVersion: string | undefined) {
  const record = store.get("custom_exercise", id);
  const current = customExercise(store, id);
  if (!record?.content || !current) throw new Error("This exercise can’t be edited here.");
  if (openedVersion !== undefined && store.editVersion("custom_exercise", id) !== openedVersion) {
    throw new Error("The exercise changed while you were editing. Close this and try again.");
  }
  return { content: record.content, current };
}

/**
 * Saves an edit of the user's own exercise. The name is checked as on creation and the type stays
 * as it was created (the contract fixes it). `openedVersion`, the record's edit version when the
 * form opened, refuses the edit if the exercise changed meanwhile, here or through sync. Fields
 * this build doesn't know are kept.
 */
export function updateCustomExercise(
  store: DeviceStore,
  id: string,
  draft: CustomExerciseDraft,
  openedVersion?: string,
) {
  const { content, current } = storedExercise(store, id, openedVersion);
  const name = checkedName(draft.name);
  if (draft.type !== current.type) {
    throw new Error("An exercise’s type can’t change after it is created.");
  }
  store.put(
    "custom_exercise",
    id,
    {
      ...content,
      name,
      equipment: draft.equipment,
      primaryMuscle: draft.primaryMuscle,
      secondaryMuscles: draft.secondaryMuscles,
      usesBodyweight: isRepBased(current.type) && draft.usesBodyweight,
    },
    openedVersion,
  );
  return { id, name };
}

/**
 * Archives the user's own exercise, hiding it from pickers while its history stays, or brings it
 * back. Nothing else about it changes.
 */
export function setCustomExerciseArchived(
  store: DeviceStore,
  id: string,
  archived: boolean,
  openedVersion?: string,
) {
  const { content } = storedExercise(store, id, openedVersion);
  store.put("custom_exercise", id, { ...content, archived }, openedVersion);
}

export function pickerLibrary(store: DeviceStore) {
  const custom = store.list("custom_exercise").flatMap((record) => {
    const exercise = record.content as unknown as StoredExercise;
    if (exercise.archived) return [];
    return [
      {
        id: record.id,
        name: exercise.name,
        type: exercise.type,
        usesBodyweight: exercise.usesBodyweight,
        equipment: exercise.equipment === "none" ? "Bodyweight" : choiceLabel(exercise.equipment),
        primaryMuscles: [exercise.primaryMuscle],
        secondaryMuscles: exercise.secondaryMuscles,
        muscles: [exercise.primaryMuscle, ...exercise.secondaryMuscles].map(choiceLabel),
      },
    ];
  });
  return [...custom, ...exerciseLibrary];
}
