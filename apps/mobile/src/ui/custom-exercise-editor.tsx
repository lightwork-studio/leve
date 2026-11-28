import { useState } from "react";
import { useAppData } from "../data/app-data.tsx";
import {
  customExercise,
  setCustomExerciseArchived,
  updateCustomExercise,
} from "../data/custom-exercises.ts";
import { DestructiveButton } from "./action-sheet.tsx";
import { BottomSheet } from "./bottom-sheet.tsx";
import { Button } from "./buttons.tsx";
import { CustomExerciseForm } from "./custom-exercise-form.tsx";
import { FieldError } from "./field.tsx";

/**
 * Editing an exercise of the user's own, in the sheet the picker creates it in: the same form,
 * filled in, saved over the exercise as it was when the sheet opened. Archive at the foot hides it
 * from pickers and asks first; an archived exercise offers Unarchive there instead.
 */
export function CustomExerciseEditor({ id, onClose }: { id: string; onClose: () => void }) {
  const { store, change } = useAppData();
  const [opened] = useState(() => ({
    exercise: customExercise(store, id),
    version: store.editVersion("custom_exercise", id) ?? undefined,
  }));
  const [error, setError] = useState("");
  if (!opened.exercise) return null;
  const { archived, ...draft } = opened.exercise;
  const archive = (next: boolean) => {
    try {
      change((db) => setCustomExerciseArchived(db, id, next, opened.version));
      onClose();
    } catch (cause) {
      setError((cause as Error).message);
    }
  };
  return (
    <BottomSheet title="Edit exercise" size="large" scroll={false} onClose={onClose}>
      <CustomExerciseForm
        initial={draft}
        saveLabel="Save"
        typeFixed
        onSave={(next) => {
          // A refused save throws to the form, which keeps the fields and shows why.
          change((db) => updateCustomExercise(db, id, next, opened.version));
          onClose();
        }}
        footer={
          <>
            <FieldError message={error} />
            {archived ? (
              <Button rank="text" label="Unarchive exercise" onPress={() => archive(false)} />
            ) : (
              <DestructiveButton
                label="Archive exercise"
                message={`${draft.name} will no longer be offered when you add exercises. Its history stays, and you can unarchive it from its page.`}
                keep="Keep it"
                onConfirm={() => archive(true)}
              />
            )}
          </>
        }
      />
    </BottomSheet>
  );
}
