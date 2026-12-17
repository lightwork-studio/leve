import type { DeviceStore } from "@leve/storage";
import type { WorkoutNote } from "../model/types.ts";
import {
  addExerciseNote,
  addNoteComment,
  deleteExerciseNote,
  editExerciseNote,
  type NoteKind,
  setExerciseNotePinned,
} from "./exercise-notes.ts";
import { canPinWorkoutNotes, checkedNoteText, writeWorkoutNote } from "./workout-notes.ts";

// Everything typed into a note field and not saved yet lives here, not in the field, so a field or
// screen can go away at any time without taking text with it. Fields show a draft and change it;
// only this file decides what becomes of it, by the same rules for every way out:
//
// - A draft ends when it is saved or sent, when the lifter cancels it or empties it, or when they
//   delete what it belongs to. Nothing else drops one, except deleting everything on the device.
// - Left, a new note or an edit is saved if it can be. An edit is saved only over the version it was
//   started from: replacing another device's version takes a press on Done.
// - A reply is sent only by Send.
// - What is left unsaved stays as a draft and the lifter is told, once, with its text.
//
// Drafts are kept in memory, while the app runs.

/** A note as it was when the lifter started changing it: writes are checked against this copy. */
export interface SeenNote {
  id: string;
  text: string;
  pinned: boolean;
  createdAt: string;
  agent: string | null;
  /** The workout a workout note belongs to; unused for exercise notes. */
  workoutId?: string | null;
}

/** What a draft is for. `about` names its place to the lifter: an exercise or a workout. */
export type DraftSubject =
  | {
      type: "add";
      kind: "exercise_note";
      about: string;
      exerciseId: string;
      /** The workout it is written in, and the exercise's place in it; null outside a workout. */
      workoutId: string | null;
      entryId: string | null;
    }
  | { type: "add"; kind: "workout_note"; about: string; workoutId: string }
  /** The note on the summary, written together with the finished workout. */
  | { type: "summary"; about: string; workoutId: string }
  | { type: "edit"; kind: NoteKind; about: string; noteId: string; workoutId: string | null }
  | { type: "reply"; kind: NoteKind; about: string; noteId: string; workoutId: string | null };

export interface NoteDraft {
  readonly subject: DraftSubject;
  readonly text: string;
  readonly pinned: boolean;
  /** For an edit, the version it was started from. Leaving saves it over this one only. */
  readonly base: SeenNote | null;
  /** For an edit, the newer version the lifter was told about, which Done then replaces. */
  readonly shown: SeenNote | null;
  /** Why it couldn't be saved or sent, until it is typed in again. */
  readonly problem: string | null;
  /** Whether what it was for no longer exists, so it can't be saved at all. */
  readonly gone: boolean;
}

export const CHANGED_ELSEWHERE = "This note was changed on another device.";
export const REPLACE_OR_KEEP = `${CHANGED_ELSEWHERE} Done replaces it with your text; Cancel keeps the new version.`;
export const NEW_VERSION = `${CHANGED_ELSEWHERE} This is the new version.`;
const NOTE_GONE = "This note was deleted.";
const WORKOUT_GONE = "The workout it was written in was deleted.";
const EXERCISE_GONE = "The exercise was removed from the workout.";

type Change = <T>(write: (store: DeviceStore) => T, scope?: "active-workout") => T;

export function draftKey(subject: DraftSubject): string {
  switch (subject.type) {
    case "add":
      return subject.kind === "workout_note"
        ? `add/workout/${subject.workoutId}`
        : `add/exercise/${subject.exerciseId}/${subject.entryId ?? subject.workoutId ?? ""}`;
    case "summary":
      return `summary/${subject.workoutId}`;
    default:
      return `${subject.type}/${subject.kind}/${subject.noteId}`;
  }
}

function asWorkoutNote({ id, text, pinned, createdAt, agent }: SeenNote): WorkoutNote {
  return { id, text, pinned, createdAt, agent };
}

const blank = (text: string) => text.trim() === "";
const sameVersion = (a: SeenNote, b: SeenNote) => a.text === b.text && a.pinned === b.pinned;

/**
 * Whether an edit changes the note, beyond spaces at the ends of its text: the version it was
 * started from, unless another is given.
 */
export function isChanged({ base, text, pinned }: NoteDraft, from = base) {
  return from !== null && (text.trim() !== from.text.trim() || pinned !== base?.pinned);
}

/** Whether an edit's text was changed, and not only its pin. */
const isTyped = ({ base, text }: NoteDraft) => base !== null && text.trim() !== base.text.trim();

/** Whether a draft holds something that would be lost with it. */
export function holdsWork(draft: NoteDraft) {
  return draft.subject.type === "edit"
    ? isChanged(draft) && !blank(draft.text)
    : !blank(draft.text);
}

function message(cause: unknown, fallback: string) {
  return cause instanceof Error ? cause.message : fallback;
}

/** The drafts of one open store. Every read and write is synchronous. */
export class NoteDrafts {
  private readonly store: DeviceStore;
  private readonly change: Change;
  private readonly drafts = new Map<string, NoteDraft>();
  /** Counts the drafts each place has had: what a field sends for an earlier one is ignored. */
  private readonly sessions = new Map<string, number>();
  /** How many fields on screen show each draft, and how many of those can be typed in. */
  private readonly shownBy = new Map<string, number>();
  private readonly openIn = new Map<string, number>();
  /** What was last told about each draft, so the same thing isn't said twice. */
  private readonly told = new Map<string, string>();
  private notices: readonly string[] = [];
  private readonly listeners = new Set<() => void>();
  private closed = false;

  constructor(store: DeviceStore, change: Change) {
    this.store = store;
    this.change = change;
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly get = (key: string): NoteDraft | undefined => this.drafts.get(key);
  readonly session = (key: string): number => this.sessions.get(key) ?? 0;
  /** The drafts left unsaved or unsent that the lifter still has to be told about, oldest first. */
  readonly unread = (): readonly string[] => this.notices;

  private tell() {
    for (const listener of [...this.listeners]) listener();
  }

  private put(key: string, draft: NoteDraft) {
    if (this.closed) return;
    this.drafts.set(key, draft);
    this.tell();
  }

  private patch(key: string, change: Partial<NoteDraft>) {
    const draft = this.drafts.get(key);
    if (draft) this.put(key, { ...draft, ...change });
  }

  /** Its field shows the draft again, or it ended: there is nothing left to tell. */
  private acknowledge(key: string) {
    if (this.notices.includes(key)) this.notices = this.notices.filter((other) => other !== key);
  }

  /**
   * Ends a draft. Late changes from its field are ignored from here on, unless there was nothing
   * in it (`empty`): its field goes on as it is.
   */
  private end(key: string, empty = false) {
    const had = this.drafts.delete(key);
    this.told.delete(key);
    this.acknowledge(key);
    if (!had) return;
    if (!empty) this.sessions.set(key, this.session(key) + 1);
    this.tell();
  }

  /** Drops every draft for good, with the data they belong to. Nothing is written afterwards. */
  close() {
    this.closed = true;
    this.drafts.clear();
    this.told.clear();
    this.notices = [];
    this.tell();
  }

  // ---- Typing ----

  /** Types into a new note, a reply or the summary's note, starting its draft if there is none. */
  type(subject: DraftSubject, session: number, text: string, pinned = false) {
    const key = draftKey(subject);
    if (session !== this.session(key)) return;
    this.acknowledge(key);
    if (!this.drafts.has(key)) {
      if (text === "") return;
      this.start(key, subject);
      this.patch(key, { pinned });
    }
    this.patch(key, { text, problem: null });
  }

  /** Types into an edit. One saved meanwhile goes on from the note as its field shows it. */
  typeEdit(subject: DraftSubject, note: SeenNote, session: number, text: string) {
    const key = draftKey(subject);
    if (session !== this.session(key)) return;
    this.acknowledge(key);
    if (!this.drafts.has(key)) this.start(key, subject, note);
    this.patch(key, { text, problem: null });
  }

  /** Sets the pin a note will be saved with, which can come before its text. */
  choosePin(subject: DraftSubject, pinned: boolean) {
    const key = draftKey(subject);
    if (!this.drafts.has(key)) this.start(key, subject);
    this.patch(key, { pinned, problem: null });
  }

  private start(key: string, subject: DraftSubject, note?: SeenNote) {
    this.put(key, {
      subject,
      text: note?.text ?? "",
      pinned: note?.pinned ?? false,
      base: note ?? null,
      shown: null,
      problem: null,
      gone: false,
    });
  }

  /**
   * Opens a note for editing as `note`, the version on screen. A change to it still unsaved comes
   * back, and says so if the note has changed since.
   */
  openEdit(subject: DraftSubject, note: SeenNote) {
    const key = draftKey(subject);
    this.acknowledge(key);
    const draft = this.drafts.get(key);
    const conflict = !!draft?.base && !sameVersion(draft.base, note);
    // With only its pin changed, there is no text to keep over a newer version.
    if (!draft?.base || !holdsWork(draft) || (conflict && !isTyped(draft))) {
      this.start(key, subject, note);
      return;
    }
    this.put(key, {
      ...draft,
      shown: conflict ? note : null,
      problem: conflict
        ? REPLACE_OR_KEEP
        : draft.problem === REPLACE_OR_KEEP
          ? null
          : draft.problem,
      gone: false,
    });
  }

  // ---- What the lifter presses ----

  /** Says beside a field why what was asked of it can't be done yet. */
  refuse(subject: DraftSubject, problem: string) {
    const key = draftKey(subject);
    if (!this.drafts.has(key)) this.start(key, subject);
    this.patch(key, { problem });
  }

  /** Drops a draft the lifter cancelled. */
  cancel(key: string) {
    this.end(key);
  }

  /** Done: saves an edit, over another device's version too once the lifter was told about it. */
  finishEdit(key: string): boolean {
    const draft = this.drafts.get(key);
    if (!draft?.base) return true;
    if (!isChanged(draft, draft.shown ?? draft.base)) {
      this.end(key);
      return true;
    }
    return this.writeEdit(key, draft, draft.shown ?? draft.base);
  }

  /** Pins or unpins a note being edited, at once, saving what was typed first as leaving does. */
  togglePin(key: string) {
    const opened = this.drafts.get(key);
    if (!opened?.base) return;
    // The opposite of what the note shows, also when a pin chosen earlier is saved with the text.
    const pinned = !opened.base.pinned;
    if (isChanged(opened) && !this.writeEdit(key, opened, opened.base, true)) return;
    const { base, subject } = this.drafts.get(key) ?? opened;
    if (!base || subject.type !== "edit" || base.pinned === pinned) return;
    const latest = this.version(subject);
    if (!latest || !sameVersion(latest, base)) return this.showLatest(key, latest);
    try {
      this.change((db) => {
        if (subject.kind === "workout_note")
          writeWorkoutNote(db, String(subject.workoutId), asWorkoutNote(base), {
            text: base.text,
            pinned,
          });
        else setExerciseNotePinned(db, base.id, pinned);
      });
      this.patch(key, { base: { ...base, pinned }, pinned, problem: null });
    } catch (cause) {
      this.patch(key, { problem: message(cause, "Couldn't save the note.") });
    }
  }

  /** Deletes the note being edited, with what was typed for it, if it is still as it was shown. */
  removeNote(key: string) {
    const draft = this.drafts.get(key);
    const seen = draft?.shown ?? draft?.base;
    if (!draft || !seen || draft.subject.type !== "edit") return;
    const { kind, workoutId } = draft.subject;
    const latest = this.version(draft.subject);
    if (latest && !sameVersion(latest, seen)) return this.showLatest(key, latest);
    try {
      if (latest)
        this.change((db) => {
          if (kind === "workout_note")
            writeWorkoutNote(db, String(workoutId), asWorkoutNote(seen), null);
          else deleteExerciseNote(db, seen.id);
        });
      this.forgetNote(kind, seen.id);
    } catch (cause) {
      this.patch(key, { problem: message(cause, "Couldn't delete the note.") });
    }
  }

  /** Send: the only way a reply is sent. The draft ends with it, so a second press sends nothing. */
  send(key: string) {
    const draft = this.drafts.get(key);
    if (draft?.subject.type !== "reply" || blank(draft.text)) return;
    const { kind, noteId } = draft.subject;
    try {
      this.change((db) => addNoteComment(db, kind, noteId, draft.text));
      this.end(key);
    } catch (cause) {
      this.patch(key, { problem: message(cause, "Couldn't save the reply.") });
    }
  }

  /** Drops what was typed for a note the lifter deleted. */
  forgetNote(kind: NoteKind, noteId: string) {
    this.end(`edit/${kind}/${noteId}`);
    this.end(`reply/${kind}/${noteId}`);
  }

  /** Drops what was typed for a workout the lifter discarded: its confirmation said so. */
  forgetWorkout(workoutId: string) {
    for (const [key, { subject }] of [...this.drafts]) {
      const inWorkout =
        subject.workoutId === workoutId &&
        // A note on an exercise outlives the workout it was written in, so edits of one do too.
        (subject.type === "add" || subject.type === "summary" || subject.kind === "workout_note");
      if (inWorkout) this.end(key);
    }
  }

  /** The lifter has read a notice. One whose note is gone has nowhere to wait, so it ends here. */
  dismiss(key: string) {
    const draft = this.drafts.get(key);
    // What it was for can have come back since, and its field with it.
    if (draft?.gone && this.goneReason(draft.subject)) return this.end(key);
    this.acknowledge(key);
    this.tell();
  }

  // ---- Leaving ----

  /**
   * Says that a field shows a draft, until the returned function is called. `open` is for one it
   * can be typed in. A field can go away without a word, so this is where leaving it is noticed;
   * it is dealt with once the press that closed it is over, when what that press deleted is gone.
   */
  attend(key: string, open: boolean): () => void {
    const counts = open ? [this.shownBy, this.openIn] : [this.shownBy];
    for (const count of counts) count.set(key, (count.get(key) ?? 0) + 1);
    if (open) this.showAgain(key);
    return () => {
      for (const count of counts) count.set(key, (count.get(key) ?? 1) - 1);
      queueMicrotask(() => {
        if (!this.openIn.get(key)) this.settle(key);
        if (!this.shownBy.get(key)) this.report(key);
      });
    };
  }

  /** An edit still open on a screen come back to says what it would replace, for Done to do so. */
  private showAgain(key: string) {
    const draft = this.drafts.get(key);
    if (draft?.problem !== REPLACE_OR_KEEP || draft.shown) return;
    const latest = this.version(draft.subject);
    if (latest) this.patch(key, { shown: latest });
  }

  /** Leaves every note field at once, as a change of screen does. */
  leaveAll() {
    for (const key of [...this.drafts.keys()]) {
      this.settle(key);
      this.report(key);
    }
  }

  /**
   * What leaving does with a draft: saves it if it can be, and otherwise keeps it with the reason.
   * True when nothing unsaved is left.
   */
  settle(key: string): boolean {
    const draft = this.drafts.get(key);
    if (!draft) return true;
    const { subject } = draft;
    if (!holdsWork(draft)) {
      // An open edit stays as it is, still checked against the version it was opened on.
      if (subject.type !== "edit" || !this.openIn.get(key)) this.end(key, true);
      return true;
    }
    const gone = this.goneReason(subject);
    if (gone) {
      this.patch(key, { problem: gone, gone: true });
      return false;
    }
    if (draft.gone) this.patch(key, { problem: null, gone: false });
    switch (subject.type) {
      case "edit":
        return !draft.base || this.writeEdit(key, draft, draft.base, true);
      case "reply":
        return false;
      case "summary":
        // It comes back when the summary is opened again, unless the workout ended without it.
        if (this.running(subject.workoutId)) return false;
        return this.writeNew(key, draft, {
          type: "add",
          kind: "workout_note",
          about: subject.about,
          workoutId: subject.workoutId,
        });
      case "add":
        return this.writeNew(key, draft, subject);
    }
  }

  /** Puts a draft that is still unsaved before the lifter, unless they have been told already. */
  private report(key: string) {
    const draft = this.drafts.get(key);
    if (!draft || !holdsWork(draft)) return;
    if (draft.subject.type === "summary" && !draft.problem) return;
    const said = JSON.stringify([draft.text, draft.problem]);
    if (this.told.get(key) === said) return;
    this.told.set(key, said);
    this.acknowledge(key);
    this.notices = [...this.notices, key];
    this.tell();
  }

  // ---- Writing ----

  private running(workoutId: string | null) {
    const row = workoutId === null ? null : this.store.get("workout", workoutId);
    return !!row?.content && !row.deleted && !row.content.endedAt;
  }

  /** A note as it is stored now, or null once it is deleted. */
  private version(subject: DraftSubject): SeenNote | null {
    if (subject.type !== "edit" && subject.type !== "reply") return null;
    const row = this.store.get(subject.kind, subject.noteId);
    if (!row?.content || row.deleted) return null;
    const content = row.content as unknown as Omit<SeenNote, "id">;
    return { ...content, id: row.id, agent: content.agent ?? null };
  }

  /** Why a draft's note, workout or exercise can't take it any more: it doesn't exist. */
  private goneReason(subject: DraftSubject): string | null {
    const { store } = this;
    if (subject.type === "edit" || subject.type === "reply")
      return this.version(subject) ? null : NOTE_GONE;
    if (subject.workoutId !== null) {
      const workout = store.get("workout", subject.workoutId);
      if (!workout?.content || workout.deleted) return WORKOUT_GONE;
    }
    if (subject.type === "add" && subject.kind === "exercise_note") {
      if (subject.entryId !== null) {
        const entry = store.get("workout_exercise", subject.entryId);
        if (!entry?.content || entry.deleted || entry.content.exerciseId !== subject.exerciseId)
          return EXERCISE_GONE;
      }
      if (store.get("custom_exercise", subject.exerciseId)?.deleted)
        return "The exercise was deleted.";
    }
    return null;
  }

  private writeNew(
    key: string,
    { text, pinned }: NoteDraft,
    subject: DraftSubject & { type: "add" },
  ): boolean {
    try {
      this.change(
        (db) => {
          if (subject.kind === "workout_note") {
            // The workout can have lost its routine since, and with it the pin's switch.
            const workout = db.get("workout", subject.workoutId)?.content;
            const canPin = !!workout && canPinWorkoutNotes(workout);
            writeWorkoutNote(db, subject.workoutId, null, { text, pinned: pinned && canPin });
          } else
            addExerciseNote(db, {
              exerciseId: subject.exerciseId,
              workoutId: subject.workoutId,
              text,
              pinned,
            });
        },
        // A note on the running workout needn't refresh history.
        this.running(subject.workoutId) ? "active-workout" : undefined,
      );
      this.end(key);
      return true;
    } catch (cause) {
      this.patch(key, { problem: message(cause, "Couldn't save the note.") });
      return false;
    }
  }

  /**
   * Saves an edit over `expected`, the only version it may replace. Refused when the note has
   * changed since. With `keepOpen` an edit still open in a field goes on from the saved note.
   */
  private writeEdit(key: string, draft: NoteDraft, expected: SeenNote, keepOpen = false): boolean {
    const { subject, text } = draft;
    if (subject.type !== "edit") return true;
    // A pin the lifter didn't touch stays as the version being replaced has it.
    const pinned = draft.pinned === draft.base?.pinned ? expected.pinned : draft.pinned;
    const latest = this.version(subject);
    if (!latest || !sameVersion(latest, expected)) {
      this.showLatest(key, latest);
      return this.drafts.get(key)?.problem == null;
    }
    try {
      this.change((db) => {
        checkedNoteText(text);
        if (subject.kind === "workout_note")
          writeWorkoutNote(db, String(subject.workoutId), asWorkoutNote(expected), {
            text,
            pinned,
          });
        else editExerciseNote(db, subject.noteId, text);
      });
    } catch (cause) {
      this.patch(key, { problem: message(cause, "Couldn't save the note.") });
      return false;
    }
    if (keepOpen && this.openIn.get(key)) {
      // Stored trimmed, so the copy to check later writes against is trimmed too.
      const saved = { ...expected, text: text.trim(), pinned };
      this.patch(key, { base: saved, text: saved.text, pinned, shown: null, problem: null });
    } else this.end(key);
    return true;
  }

  /**
   * A change refused because the note isn't the version it was made on: says so, and keeps what was
   * typed for the lifter to decide on. With no text typed the field takes the new version, pin and
   * all, so Done can't write the old text back.
   */
  private showLatest(key: string, latest: SeenNote | null) {
    const draft = this.drafts.get(key);
    if (!draft) return;
    if (!latest) return this.patch(key, { problem: NOTE_GONE, gone: true });
    const open = !!this.openIn.get(key);
    if (isTyped(draft) && draft.text.trim() !== latest.text.trim())
      // Only a field that is open tells the lifter about this version, for Done to replace it.
      this.patch(key, { shown: open ? latest : null, problem: REPLACE_OR_KEEP });
    else if (open)
      this.patch(key, {
        base: latest,
        shown: null,
        text: latest.text,
        pinned: latest.pinned,
        problem: NEW_VERSION,
      });
    else this.end(key);
  }
}

const byStore = new WeakMap<DeviceStore, NoteDrafts>();

/** The drafts for the notes in `store`. `change` is how the app writes to it. */
export function noteDrafts(store: DeviceStore, change: Change): NoteDrafts {
  const existing = byStore.get(store);
  if (existing) return existing;
  const drafts = new NoteDrafts(store, change);
  byStore.set(store, drafts);
  return drafts;
}

/** Drops the drafts for a workout the lifter discarded. */
export function forgetWorkoutDrafts(store: DeviceStore, workoutId: string) {
  byStore.get(store)?.forgetWorkout(workoutId);
}

/** Drops every draft of a store that is being deleted. */
export function forgetNoteDrafts(store: DeviceStore) {
  byStore.get(store)?.close();
}
