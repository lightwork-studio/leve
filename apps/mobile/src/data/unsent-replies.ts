import { useSyncExternalStore } from "react";

/**
 * Replies typed under a note but not sent, by the note's id. Only Send sends one, so it waits here
 * when its field goes away. Every field for the same note shows the same one, so it can't be sent
 * twice. Kept while the app runs.
 */
const replies = new Map<string, string>();
const listeners = new Set<() => void>();

function changed() {
  for (const listener of listeners) listener();
}

export function setUnsentReply(noteId: string, text: string) {
  if (text === "") replies.delete(noteId);
  else replies.set(noteId, text);
  changed();
}

/** Drops them all, when the notes they answer are deleted from the phone. */
export function forgetUnsentReplies() {
  replies.clear();
  changed();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The reply waiting under a note, or "". */
export function useUnsentReply(noteId: string) {
  const read = () => replies.get(noteId) ?? "";
  return useSyncExternalStore(subscribe, read, read);
}
