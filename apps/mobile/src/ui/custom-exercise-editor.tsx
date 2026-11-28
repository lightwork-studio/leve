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

const SAVE_FIRST = "Save or undo your changes first";

/**
 * Editing an exercise of the user's own, in the sheet the picker creates it in: the same form,
 * filled in, saved over the exercise as it was when the sheet opened. Archive at the foot hides it
 * from pickers and asks first; an archived exercise offers Unarchive there instead. Both wait
 * while the form has unsaved changes, so they never drop them.
 */
export function CustomExerciseEditor({ id, onClose }: { id: string; onClose: () => void }) {
  const { store, change } = useAppData();
  const [opened] = useState(() => ({
    exercise: customExercise(store, id),
    content: store.get("custom_exercise", id)?.content ?? undefined,
  }));
  const [error, setError] = useState("");
  if (!opened.exercise) return null;
  const { archived, ...draft } = opened.exercise;
  const archive = (next: boolean) => {
    try {
      change((db) => setCustomExerciseArchived(db, id, next, opened.content));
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
          change((db) => updateCustomExercise(db, id, next, opened.content));
          onClose();
        }}
        footer={(changed) => (
          <>
            <FieldError message={error} />
            {archived ? (
              <Button
                rank="text"
                label="Unarchive exercise"
                disabled={changed}
                {...(changed ? { accessibilityHint: SAVE_FIRST } : {})}
                onPress={() => archive(false)}
              />
            ) : (
              <DestructiveButton
                label="Archive exercise"
                message={`${draft.name} won’t be offered when you add exercises. Its history stays, and you can bring it back from its page in Progress, under Exercises.`}
                keep="Keep it"
                disabled={changed}
                {...(changed ? { accessibilityHint: SAVE_FIRST } : {})}
                onConfirm={() => archive(true)}
              />
            )}
          </>
        )}
      />
    </BottomSheet>
  );
}
