import { useIsFocused } from "expo-router";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useAppData } from "../data/app-data.tsx";
import { type DraftSubject, draftKey, type NoteDraft, noteDrafts } from "../data/note-drafts.ts";

/** What is typed into the app's notes and not saved yet (see `note-drafts.ts`). */
export function useNoteDrafts() {
  const { store, change } = useAppData();
  return noteDrafts(store, change);
}

/**
 * The draft for one place, kept up to date, with the session its field types in. A component that
 * uses this shows the draft: once none does, the draft is left, and saved if it can be. `open`
 * says that it can be typed in here. A screen under another one doesn't count: what is closed on the
 * screen above it is left, even if the same draft's field is there below.
 */
export function useNoteDraft(subject: DraftSubject, open: boolean) {
  const drafts = useNoteDrafts();
  const key = draftKey(subject);
  const draft = useSyncExternalStore<NoteDraft | undefined>(
    drafts.subscribe,
    () => drafts.get(key),
    () => undefined,
  );
  const session = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.session(key),
    () => 0,
  );
  const focused = useIsFocused();
  const typing = focused && open;
  useEffect(() => (focused ? drafts.attend(key, false) : undefined), [drafts, key, focused]);
  useEffect(() => (typing ? drafts.attend(key, true) : undefined), [drafts, key, typing]);
  return { drafts, key, draft, session };
}

/** A value read from the drafts, kept up to date. `read` returns the same primitive while nothing it covers changes. */
export function useFromNoteDrafts<T extends string | boolean>(
  read: (drafts: ReturnType<typeof useNoteDrafts>) => T,
): T {
  const drafts = useNoteDrafts();
  const snapshot = useCallback(() => read(drafts), [read, drafts]);
  return useSyncExternalStore(drafts.subscribe, snapshot, snapshot);
}
