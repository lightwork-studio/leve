import type { DeviceRecord } from "@leve/storage";
import { useAppData } from "../data/app-data.tsx";
import { deleteNoteComment, type NoteKind, resolveNoteProblem } from "../data/exercise-notes.ts";

/**
 * Changes to one kind of note that nothing is typed for, made where the note is shown. Each runs as
 * one write and throws a message to show beside the note when it can't be made. What is typed into a
 * note goes through its draft (see `note-drafts.ts`).
 */
export function useNoteWrites(kind: NoteKind) {
  const { change } = useAppData();
  return {
    /** Delete one of the lifter's own comments. */
    deleteReply(commentId: string) {
      change((db) => deleteNoteComment(db, kind, commentId));
    },
    /** Settle a note's sync problem with this device's version or the other one. */
    resolve(row: DeviceRecord, choice: "keep_mine" | "keep_theirs") {
      change((db) => resolveNoteProblem(db, row, choice));
    },
  };
}

/** This device's version can be kept only while it and its parent are still live on the server. */
export function canKeepMine(row: DeviceRecord) {
  return (
    !!row.content &&
    row.server?.state !== "deleted" &&
    row.server?.state !== "unavailable" &&
    row.problem?.reason !== "parent_deleted"
  );
}
