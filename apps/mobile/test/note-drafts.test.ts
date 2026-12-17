import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { previewContract } from "../../../packages/contract/test/support/preview-contract.ts";
import { addExerciseNote, MAX_PINNED_PER_EXERCISE } from "../src/data/exercise-notes.ts";
import { EXERCISES } from "../src/data/exercises.ts";
import {
  type DraftSubject,
  draftKey,
  forgetNoteDrafts,
  noteDrafts,
  type SeenNote,
} from "../src/data/note-drafts.ts";
import {
  addExercise,
  beginWorkout,
  discardWorkout,
  finishWorkout,
  logSet,
  removeWorkoutExercise,
} from "../src/data/workout-actions.ts";
import { writeWorkoutNote } from "../src/data/workout-notes.ts";

const SQL = await initSqlJs();
let store: DeviceStore;
let workout: string;
let entry: string;
let scopes: (string | undefined)[];

beforeEach(async () => {
  store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    contract: previewContract,
    path: "/drafts.db",
    appVersion: "test",
  });
  scopes = [];
  workout = beginWorkout(store);
  entry = addExercise(store, workout, EXERCISES.bench, 0);
});
afterEach(() => store.close());

const drafts = () =>
  noteDrafts(store, (write, scope) => {
    scopes.push(scope);
    return write(store);
  });
const onBench = (): DraftSubject => ({
  type: "add",
  kind: "exercise_note",
  about: "Bench Press",
  exerciseId: EXERCISES.bench.id,
  workoutId: workout,
  entryId: entry,
});
const onWorkout = (): DraftSubject => ({
  type: "add",
  kind: "workout_note",
  about: "Workout",
  workoutId: workout,
});
const type = (subject: DraftSubject, text: string) =>
  drafts().type(subject, drafts().session(draftKey(subject)), text);
const texts = (kind: string) => store.list(kind).map((row) => String(row.content?.text));
/** What the lifter is told, as "text: reason". */
const told = () =>
  drafts()
    .unread()
    .map((key) => drafts().get(key))
    .map((draft) => `${draft?.text}: ${draft?.problem}`);
/** What a press finishes before a field it removed is dealt with. */
const pressOver = () => Promise.resolve();

function written(text = "Elbows in", pinned = false) {
  const noteId = addExerciseNote(store, {
    exerciseId: EXERCISES.bench.id,
    workoutId: workout,
    text,
    pinned,
  });
  const note = (): SeenNote => ({
    ...(store.get("exercise_note", noteId)?.content as unknown as SeenNote),
    id: noteId,
  });
  const subject = (type: "edit" | "reply"): DraftSubject => ({
    type,
    kind: "exercise_note",
    about: "Bench Press",
    noteId,
    workoutId: null,
  });
  const edit = (next: string) => {
    drafts().openEdit(subject("edit"), note());
    drafts().typeEdit(subject("edit"), note(), drafts().session(draftKey(subject("edit"))), next);
  };
  /** Another device's change, as sync brings it in. */
  const elsewhere = (change: object) =>
    store.put("exercise_note", noteId, {
      ...store.get("exercise_note", noteId)?.content,
      ...change,
    } as never);
  return { noteId, note, subject, edit, elsewhere };
}

describe("leaving a new note", () => {
  it("saves it once, however many ways out are taken", async () => {
    const leave = drafts().attend(draftKey(onBench()), true);
    type(onBench(), " Elbows in ");
    leave();
    drafts().leaveAll();
    await pressOver();
    drafts().leaveAll();
    expect(texts("exercise_note")).toEqual(["Elbows in"]);
    expect(told()).toEqual([]);
    // Written on the running workout, it doesn't refresh history.
    expect(scopes).toEqual(["active-workout"]);
  });

  it("keeps one that can't be saved, says why once, and saves it when it can be", () => {
    for (let i = 0; i < MAX_PINNED_PER_EXERCISE; i++) written(`Cue ${i}`, true);
    type(onBench(), "One too many");
    drafts().choosePin(onBench(), true);
    drafts().leaveAll();
    expect(told()).toEqual([
      `One too many: This exercise already has ${MAX_PINNED_PER_EXERCISE} pinned notes.`,
    ]);
    drafts().dismiss(draftKey(onBench()));
    drafts().leaveAll();
    expect(told()).toEqual([]);
    expect(drafts().get(draftKey(onBench()))?.text).toBe("One too many");
    store.delete("exercise_note", store.list("exercise_note")[0]?.id ?? "");
    drafts().leaveAll();
    expect(texts("exercise_note")).toContain("One too many");
    expect(drafts().get(draftKey(onBench()))).toBeUndefined();
  });

  it("ignores what its field still sends once it is saved", () => {
    const session = drafts().session(draftKey(onBench()));
    type(onBench(), "Elbows in");
    drafts().settle(draftKey(onBench()));
    drafts().type(onBench(), session, "Elbows in");
    drafts().leaveAll();
    expect(texts("exercise_note")).toEqual(["Elbows in"]);
  });

  it("writes nothing to a workout discarded in the same press", async () => {
    const leave = [onBench(), onWorkout()].map((subject) => {
      const left = drafts().attend(draftKey(subject), true);
      type(subject, "Too late");
      return left;
    });
    discardWorkout(store, workout);
    for (const left of leave) left();
    await pressOver();
    drafts().leaveAll();
    expect(texts("exercise_note")).toEqual([]);
    expect(store.list("workout_note")).toEqual([]);
    // Its confirmation said everything in it goes, so there is nothing more to say.
    expect(told()).toEqual([]);
  });

  it("writes nothing for an exercise removed in the same press, and says so", async () => {
    const left = drafts().attend(draftKey(onBench()), true);
    type(onBench(), "Seat on 4");
    removeWorkoutExercise(store, workout, entry);
    left();
    await pressOver();
    expect(texts("exercise_note")).toEqual([]);
    expect(told()).toEqual(["Seat on 4: The exercise was removed from the workout."]);
    // It has no field to wait in, so reading the message ends it.
    drafts().dismiss(draftKey(onBench()));
    expect(drafts().get(draftKey(onBench()))).toBeUndefined();
  });

  it("says so when the workout was deleted on another device", () => {
    type(onWorkout(), "Slept badly");
    store.delete("workout", workout);
    drafts().leaveAll();
    expect(store.list("workout_note")).toEqual([]);
    expect(told()).toEqual(["Slept badly: The workout it was written in was deleted."]);
  });

  it("waits for a field that only moves on the screen", async () => {
    const key = draftKey(onBench());
    const left = drafts().attend(key, true);
    type(onBench(), "Elbo");
    left();
    const again = drafts().attend(key, true);
    await pressOver();
    expect(texts("exercise_note")).toEqual([]);
    type(onBench(), "Elbows in");
    again();
    await pressOver();
    expect(texts("exercise_note")).toEqual(["Elbows in"]);
  });

  it("keeps the drafts of an exercise done twice in one workout apart", () => {
    const second = addExercise(store, workout, EXERCISES.bench, 0);
    type(onBench(), "First round");
    expect(drafts().get(draftKey({ ...onBench(), entryId: second } as DraftSubject))).toBe(
      undefined,
    );
  });
});

describe("leaving an edit", () => {
  it("saves it over the version it was started from", () => {
    const { edit } = written();
    edit("Elbows tucked");
    drafts().leaveAll();
    expect(texts("exercise_note")).toEqual(["Elbows tucked"]);
    expect(told()).toEqual([]);
  });

  it("never replaces another device's version, however often it is left, until Done", () => {
    const { edit, elsewhere, subject, note } = written();
    const key = draftKey(subject("edit"));
    edit("Elbows tucked");
    elsewhere({ text: "Elbows at 45°" });
    for (let i = 0; i < 3; i++) drafts().leaveAll();
    const open = drafts().attend(key, true);
    drafts().openEdit(subject("edit"), note());
    drafts().leaveAll();
    drafts().togglePin(key);
    drafts().togglePin(key);
    drafts().leaveAll();
    expect(note()).toMatchObject({ text: "Elbows at 45°", pinned: false });
    expect(drafts().get(key)?.text).toBe("Elbows tucked");
    expect(drafts().finishEdit(key)).toBe(true);
    expect(note()).toMatchObject({ text: "Elbows tucked", pinned: false });
    open();
  });

  it("asks again when the note changes once more after the lifter was told", () => {
    const { edit, elsewhere, subject, note } = written();
    const key = draftKey(subject("edit"));
    drafts().attend(key, true);
    edit("Elbows tucked");
    elsewhere({ text: "Second" });
    expect(drafts().finishEdit(key)).toBe(false);
    elsewhere({ text: "Third" });
    expect(drafts().finishEdit(key)).toBe(false);
    expect(note().text).toBe("Third");
    expect(drafts().finishEdit(key)).toBe(true);
    expect(note().text).toBe("Elbows tucked");
  });

  it("keeps the other device's pin when Done replaces its text", () => {
    const { edit, subject } = written();
    writeWorkoutNote(store, workout, null, { text: "Slept badly", pinned: false });
    const row = store.list("workout_note")[0];
    const seen = { ...(row?.content as unknown as SeenNote), id: row?.id ?? "" };
    const onNote: DraftSubject = {
      type: "edit",
      kind: "workout_note",
      about: "Workout",
      noteId: seen.id,
      workoutId: workout,
    };
    const key = draftKey(onNote);
    drafts().attend(key, true);
    drafts().openEdit(onNote, seen);
    drafts().typeEdit(onNote, seen, drafts().session(key), "Slept well");
    store.put("workout_note", seen.id, {
      ...row?.content,
      text: "Slept ok",
      pinned: true,
    } as never);
    expect(drafts().finishEdit(key)).toBe(false);
    expect(drafts().finishEdit(key)).toBe(true);
    expect(store.get("workout_note", seen.id)?.content).toMatchObject({
      text: "Slept well",
      pinned: true,
    });
    // Another note's draft is none of its business.
    edit("Elbows tucked");
    expect(drafts().get(draftKey(subject("edit")))?.text).toBe("Elbows tucked");
  });

  it("gives back the text of an edit and a reply whose note was deleted elsewhere", () => {
    const { noteId, edit, subject } = written();
    edit("Elbows tucked");
    type(subject("reply"), "Felt good");
    store.delete("exercise_note", noteId);
    drafts().leaveAll();
    expect(told()).toEqual([
      "Elbows tucked: This note was deleted.",
      "Felt good: This note was deleted.",
    ]);
    expect(store.list("exercise_note_comment")).toEqual([]);
  });

  /** A note on a routine's workout, opened in its sheet with only its pin switched on. */
  const pinnedInSheet = () => {
    const seen = { text: "Slept badly", pinned: false };
    store.put("workout", workout, {
      ...store.get("workout", workout)?.content,
      routineId: "push",
    } as never);
    writeWorkoutNote(store, workout, null, seen);
    const row = store.list("workout_note")[0];
    if (!row) throw Error("Missing note");
    const onNote: DraftSubject = {
      type: "edit",
      kind: "workout_note",
      about: "Workout",
      noteId: row.id,
      workoutId: workout,
    };
    drafts().openEdit(onNote, { ...(row.content as unknown as SeenNote), id: row.id });
    drafts().choosePin(onNote, true);
    const now = () => store.get("workout_note", row.id)?.content;
    return {
      onNote,
      key: draftKey(onNote),
      now,
      seen: () => ({ ...(now() as unknown as SeenNote), id: row.id }),
      elsewhere: () => store.put("workout_note", row.id, { ...now(), text: "Slept well" } as never),
    };
  };

  it("never offers the old text as typed when only the pin was changed", () => {
    const { key, elsewhere } = pinnedInSheet();
    elsewhere();
    drafts().leaveAll();
    expect(drafts().get(key)).toBeUndefined();
    expect(texts("workout_note")).toEqual(["Slept well"]);
  });

  it("opens on the newer text when only a pin was kept", () => {
    const { onNote, key, seen, elsewhere } = pinnedInSheet();
    elsewhere();
    drafts().openEdit(onNote, seen());
    expect(drafts().get(key)?.text).toBe("Slept well");
    drafts().finishEdit(key);
    expect(texts("workout_note")).toEqual(["Slept well"]);
  });

  it("pins a note whose pin wasn't saved yet with one press", () => {
    const { key, now } = pinnedInSheet();
    const close = drafts().attend(key, true);
    drafts().togglePin(key);
    expect(now()).toMatchObject({ text: "Slept badly", pinned: true });
    close();
  });

  it("has nothing left to tell once the lifter goes on typing", () => {
    const { edit, subject, elsewhere } = written();
    drafts().attend(draftKey(subject("edit")), true);
    edit("Elbows tucked");
    elsewhere({ text: "Elbows out" });
    drafts().leaveAll();
    expect(told()).toHaveLength(1);
    edit("Elbows tucked, slow");
    expect(told()).toEqual([]);
    drafts().leaveAll();
    expect(told()).toHaveLength(1);
  });

  it("goes on from the saved note when it is still open underneath", () => {
    const { edit, subject, note } = written();
    const key = draftKey(subject("edit"));
    drafts().attend(key, true);
    edit("Elbows tucked");
    drafts().leaveAll();
    drafts().typeEdit(subject("edit"), note(), drafts().session(key), "Elbows tucked, slow");
    drafts().leaveAll();
    expect(texts("exercise_note")).toEqual(["Elbows tucked, slow"]);
  });
});

describe("a reply", () => {
  it("is never sent by leaving, is told about once, and can't be sent twice", () => {
    const { subject } = written();
    const reply = subject("reply");
    const key = draftKey(reply);
    const session = drafts().session(key);
    type(reply, "Felt good");
    drafts().leaveAll();
    drafts().leaveAll();
    expect(store.list("exercise_note_comment")).toEqual([]);
    expect(told()).toEqual(["Felt good: null"]);
    drafts().send(key);
    drafts().send(key);
    // iOS still correcting the last word after Send.
    drafts().type(reply, session, "Felt good");
    drafts().send(key);
    expect(texts("exercise_note_comment")).toEqual(["Felt good"]);
    expect(told()).toEqual([]);
  });
});

describe("the summary's note", () => {
  const summary = (): DraftSubject => ({ type: "summary", about: "Workout", workoutId: workout });

  it("waits for the summary to open again, without a message", () => {
    type(summary(), "Good one");
    drafts().leaveAll();
    expect(store.list("workout_note")).toEqual([]);
    expect(told()).toEqual([]);
    expect(drafts().get(draftKey(summary()))?.text).toBe("Good one");
  });

  it("is saved on the workout when that was finished without it, and goes with a discarded one", () => {
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set) throw Error("Missing set");
    logSet(store, set.id, { weightKg: 60, reps: 8 });
    type(summary(), "Good one");
    finishWorkout(store, workout, { countForRoutine: false });
    drafts().leaveAll();
    expect(texts("workout_note")).toEqual(["Good one"]);

    workout = beginWorkout(store);
    type(summary(), "Never mind");
    discardWorkout(store, workout);
    drafts().leaveAll();
    expect(texts("workout_note")).toEqual(["Good one"]);
    expect(told()).toEqual([]);
  });
});

it("saves a pinned note without its pin once the workout can't pin any more", () => {
  type(onWorkout(), "Slept badly");
  drafts().choosePin(onWorkout(), true);
  drafts().leaveAll();
  expect(store.list("workout_note")[0]?.content).toMatchObject({
    text: "Slept badly",
    pinned: false,
  });
  expect(told()).toEqual([]);
});

it("keeps a text whose exercise came back when the message about it is dismissed", () => {
  type(onBench(), "Elbows in");
  const before = store.get("workout_exercise", entry)?.content;
  store.put("workout_exercise", entry, { ...before, exerciseId: EXERCISES.squat.id } as never);
  drafts().leaveAll();
  expect(told()).toHaveLength(1);
  store.put("workout_exercise", entry, before as never);
  drafts().dismiss(draftKey(onBench()));
  expect(told()).toEqual([]);
  expect(drafts().get(draftKey(onBench()))?.text).toBe("Elbows in");
});

it("drops every draft with the data on the device, and writes nothing afterwards", async () => {
  const { edit } = written();
  const before = drafts();
  const left = before.attend(draftKey(onBench()), true);
  type(onBench(), "Seat on 4");
  edit("Elbows tucked");
  forgetNoteDrafts(store);
  left();
  before.type(onBench(), before.session(draftKey(onBench())), "Seat on 4");
  await pressOver();
  before.leaveAll();
  expect(texts("exercise_note")).toEqual(["Elbows in"]);
  expect(before.unread()).toEqual([]);
});
