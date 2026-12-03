import { openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import initSqlJs from "sql.js";
import { expect, it } from "vitest";
import { World } from "../../../packages/sync/test/support/harness.ts";
import {
  deleteRoutine,
  moveRoutine,
  moveRoutineToFolder,
  organizeRoutine,
} from "../src/data/organize-routine.ts";
import { trainData } from "../src/data/read.ts";
import { seedSyntheticData } from "../src/data/seed.ts";
import { beginWorkout } from "../src/data/workout-actions.ts";

const SQL = await initSqlJs();
it("moves and renames the same routine while retaining its history and concurrent plan edit", {
  timeout: 60000,
}, async () => {
  const engine = createSqlJsEngine(SQL);
  const open = () => openDeviceStore({ engine, path: "/manage", appVersion: "test" });
  let store = await open();
  seedSyntheticData(store, new Date("2026-11-12T12:00:00Z"));
  const id = "seed-routine-push";
  const original = store.get("routine", id)?.content;
  if (!original) throw new Error("Missing seed routine");
  const history = store
    .list("workout")
    .filter((w) => w.content?.routineId === id)
    .map((w) => w.id);
  expect(history.length).toBeGreaterThan(0);
  const opened = { title: String(original.title), folderId: "seed-folder-ppl" };
  // Another editor drops the last exercise after this one opened.
  const edited = (original.exercises as unknown[]).slice(0, -1);
  expect(edited.length).toBeGreaterThan(0);
  store.put("routine", id, { ...original, exercises: edited });
  organizeRoutine(store, id, opened, { title: "  Push A ", folderId: "seed-folder-mobility" });
  store.close();
  store = await open();
  expect(store.get("routine", id)?.content).toMatchObject({
    title: "Push A",
    folderId: "seed-folder-mobility",
    exercises: edited,
  });
  expect(
    store
      .list("workout")
      .filter((w) => w.content?.routineId === id)
      .map((w) => w.id),
  ).toEqual(history);
  expect(() =>
    organizeRoutine(store, id, opened, { ...opened, title: "Conflicting name" }),
  ).toThrow(/changed/);
  expect(() =>
    organizeRoutine(
      store,
      id,
      { title: "Push A", folderId: "seed-folder-mobility" },
      { title: "Push A", folderId: "gone" },
    ),
  ).toThrow(/available folder/);
  expect(store.get("routine", id)?.content?.title).toBe("Push A");
  store.close();
});

it("retains the sync warning and rejected draft when a rename is attempted", async () => {
  const engine = createSqlJsEngine(SQL);
  const open = () => openDeviceStore({ engine, path: "/rejected-routine", appVersion: "test" });
  let store = await open();
  const opened = { title: "Home", folderId: null };
  store.put("routine", "r", { ...opened, position: 1, exercises: [] });
  const [pending] = store.prepareSubmissions("1.0");
  if (!pending) throw new Error("Expected a pending routine");
  store.applyPushResults([
    {
      status: "invalid",
      submissionId: pending.submission.submissionId,
      code: "invalid_content",
      message: "Review this routine",
    },
  ]);
  const original = store.get("routine", "r");
  expect(original?.problem?.reason).toBeTruthy();
  expect(() => organizeRoutine(store, "r", opened, { ...opened, title: "Home A" })).toThrow(
    /sync issue/,
  );
  store.close();
  store = await open();
  expect(store.get("routine", "r")).toEqual(original);
  expect(store.prepareSubmissions("1.0")).toEqual([]);
  store.close();
});

it("deletes a synced routine on every phone and keeps the workouts started from it", {
  timeout: 60000,
}, async () => {
  const world = new World();
  try {
    const server = world.server({ releases: ["1.0"] });
    const account = { server: "s", account: "athlete", transport: server.transport("athlete") };
    const a = await world.phone("a", account);
    const b = await world.phone("b", account);
    const routine = {
      title: "Friday",
      folderId: null,
      exercises: [],
      position: 0,
      effortScale: null,
    };
    a.store.put("routine", "r", routine);
    a.store.put("routine", "other", { ...routine, title: "Monday", position: 1 });
    const workout = beginWorkout(a.store, "r");
    await a.sync();
    await b.sync();

    deleteRoutine(b.store, "r", routine);
    await b.sync();
    await a.sync();
    for (const phone of [a, b]) {
      expect(
        trainData(phone.store, 0).groups.flatMap((group) => group.routines.map((r) => r.title)),
      ).toEqual(["Monday"]);
      expect(phone.store.get("workout", workout)?.content?.routineId).toBe("r");
    }
    expect(await server.row("athlete", "routine", "r")).toMatchObject({ state: "deleted" });
    expect(() => deleteRoutine(a.store, "r", routine)).toThrow(/no longer available/);
  } finally {
    await world.dispose();
  }
});

it("refuses to delete a routine that changed since it was opened, or has a sync conflict", {
  timeout: 60000,
}, async () => {
  const world = new World();
  try {
    const server = world.server({ releases: ["1.0"] });
    const account = { server: "s", account: "athlete", transport: server.transport("athlete") };
    const a = await world.phone("a", account);
    const b = await world.phone("b", account);
    const opened = { title: "Friday", folderId: null, exercises: [], position: 0 };
    a.store.put("routine", "r", opened);
    await a.sync();
    await b.sync();
    // B renames it while A has it open; A downloads the rename before confirming the delete.
    b.store.put("routine", "r", { ...opened, title: "Friday heavy" });
    await b.sync();
    await a.sync();
    expect(() => deleteRoutine(a.store, "r", opened)).toThrow(/changed/);
    await a.sync();
    expect(await server.row("athlete", "routine", "r")).toMatchObject({ state: "live" });
    expect(a.store.get("routine", "r")?.content?.title).toBe("Friday heavy");

    // A conflicting edit is settled by review first, even against the version A opened.
    const theirs = { ...opened, title: "Friday heavy" };
    b.store.put("routine", "r", { ...theirs, position: 3 });
    await b.sync();
    a.store.put("routine", "r", { ...theirs, position: 4 });
    await a.sync();
    const conflicted = a.store.get("routine", "r");
    expect(conflicted?.problem).not.toBeNull();
    expect(() => deleteRoutine(a.store, "r", conflicted?.content ?? {})).toThrow(/sync issue/);
    expect(a.store.get("routine", "r")?.deleted).toBe(false);
  } finally {
    await world.dispose();
  }
});

it("puts a routine moved to no folder after the routines whose folder is gone", async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/unfiled-order.db",
    appVersion: "test",
  });
  const routine = (title: string, folderId: string | null, position: number) => ({
    title,
    folderId,
    position,
    exercises: [],
    effortScale: null,
  });
  store.put("routine_folder", "kept", { title: "Kept", position: 1 });
  store.put("routine", "loose", routine("Loose", null, 2));
  // Its folder was deleted: Train shows it with the routines in no folder, after "Loose".
  store.put("routine", "orphan", routine("Orphan", "gone", 7));
  store.put("routine", "filed", routine("Filed", "kept", 30));
  organizeRoutine(
    store,
    "filed",
    { title: "Filed", folderId: "kept" },
    { title: "Filed", folderId: null },
  );
  expect(store.get("routine", "filed")?.content?.position).toBe(8);
  expect(trainData(store, 0).groups.map((group) => group.routines.map((r) => r.title))).toEqual([
    [],
    ["Loose", "Orphan", "Filed"],
  ]);
  store.close();
});

const routineAt = (title: string, folderId: string | null, position: number) => ({
  title,
  folderId,
  position,
  exercises: [],
  effortScale: null,
});
const titles = (store: Parameters<typeof trainData>[0]) =>
  trainData(store, 0).groups.map((group) => group.routines.map((r) => r.title));

it("reorders a folder by changing only the dragged routine, on every phone", {
  timeout: 60000,
}, async () => {
  const world = new World();
  try {
    const server = world.server({ releases: ["1.0"] });
    const account = { server: "s", account: "athlete", transport: server.transport("athlete") };
    const a = await world.phone("a", account);
    const b = await world.phone("b", account);
    a.store.put("routine_folder", "ppl", { title: "PPL", position: 1 });
    a.store.put("routine", "push", routineAt("Push", "ppl", 1));
    a.store.put("routine", "pull", routineAt("Pull", "ppl", 2));
    a.store.put("routine", "legs", routineAt("Legs", "ppl", 3));
    a.store.put("routine", "loose", routineAt("Loose", null, 1));
    await a.sync();
    await b.sync();

    // Legs dragged to the top: it alone changes, to a position before Push's.
    moveRoutine(a.store, "legs", ["push", "pull", "legs"], 0);
    expect(titles(a.store)).toEqual([["Legs", "Push", "Pull"], ["Loose"]]);
    expect(
      a.store
        .list("routine")
        .filter((row) => row.status !== "synced")
        .map((row) => row.id),
    ).toEqual(["legs"]);
    expect(a.store.get("routine", "legs")?.content?.position).toBe(0);
    // Then Push dragged between Pull and nothing: last place, after Pull.
    moveRoutine(a.store, "push", ["legs", "push", "pull"], 2);
    expect(titles(a.store)).toEqual([["Legs", "Pull", "Push"], ["Loose"]]);
    await a.sync();

    // B downloads A's order while its screen still shows the old one: that drop is refused
    // rather than landing somewhere B didn't see.
    await b.sync();
    expect(() => moveRoutine(b.store, "pull", ["push", "pull", "legs"], 0)).toThrow(/changed/);
    expect(titles(b.store)).toEqual([["Legs", "Pull", "Push"], ["Loose"]]);
    moveRoutine(b.store, "pull", ["legs", "pull", "push"], 0);
    await b.sync();
    await a.sync();
    for (const phone of [a, b])
      expect(titles(phone.store)).toEqual([["Pull", "Legs", "Push"], ["Loose"]]);
    // A drop where it started, or out of range, writes nothing.
    moveRoutine(a.store, "pull", ["pull", "legs", "push"], 0);
    moveRoutine(a.store, "pull", ["pull", "legs", "push"], 3);
    expect(a.store.list("routine").every((row) => row.status === "synced")).toBe(true);
  } finally {
    await world.dispose();
  }
});

it("numbers a group afresh when no position fits, and refuses routines with sync issues", async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/reorder-renumber.db",
    appVersion: "test",
  });
  // Equal positions show by id; a routine whose folder is gone shows with the ones in none.
  store.put("routine", "a", routineAt("A", null, 1));
  store.put("routine", "b", routineAt("B", null, 1));
  store.put("routine", "c", routineAt("C", "gone", 1));
  expect(titles(store)).toEqual([["A", "B", "C"]]);
  moveRoutine(store, "c", ["a", "b", "c"], 1);
  expect(titles(store)).toEqual([["A", "C", "B"]]);
  expect(["a", "c", "b"].map((id) => store.get("routine", id)?.content?.position)).toEqual([
    1, 2, 3,
  ]);
  // The folder it names is still gone; only its position changed.
  expect(store.get("routine", "c")?.content?.folderId).toBe("gone");

  const [first] = store.prepareSubmissions("1.0");
  if (!first) throw new Error("Expected a pending routine");
  store.applyPushResults([
    {
      status: "invalid",
      submissionId: first.submission.submissionId,
      code: "invalid_content",
      message: "Review this routine",
    },
  ]);
  const stuck = first.submission.id;
  expect(store.get("routine", stuck)?.problem).not.toBeNull();
  const order = titles(store)[0]?.map((title) => title.toLowerCase()) ?? [];
  expect(() => moveRoutine(store, stuck, order, order.indexOf(stuck) === 0 ? 1 : 0)).toThrow(
    /sync issue/,
  );
  expect(titles(store)).toEqual([["A", "C", "B"]]);
  store.close();
});

it("refuses to renumber over another routine's sync issue, and to move one offered again after a restore", async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/reorder-guards.db",
    appVersion: "test",
  });
  // Three ties: moving c between a and b renumbers all three, b included.
  store.put("routine", "a", routineAt("A", null, 1));
  store.put("routine", "b", routineAt("B", null, 1));
  store.put("routine", "c", routineAt("C", null, 1));
  const submissions = store.prepareSubmissions("1.0");
  store.applyPushResults(
    submissions.map(({ submission }, i) =>
      submission.id === "b"
        ? {
            status: "invalid" as const,
            submissionId: submission.submissionId,
            code: "invalid_content",
            message: "Review this routine",
          }
        : { status: "accepted" as const, submissionId: submission.submissionId, revision: i + 1 },
    ),
  );
  expect(store.get("routine", "b")?.problem).not.toBeNull();
  expect(() => moveRoutine(store, "c", ["a", "b", "c"], 1)).toThrow(/sync issues in this folder/);
  expect(["a", "b", "c"].map((id) => store.get("routine", id)?.content?.position)).toEqual([
    1, 1, 1,
  ]);
  store.close();

  // After a server restore, a routine waits to be offered again: it can't be moved meanwhile,
  // and neither can a neighbour a renumber would rewrite.
  const restored = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/reorder-restore.db",
    appVersion: "test",
  });
  restored.put("routine", "x", routineAt("X", null, 1));
  restored.put("routine", "y", routineAt("Y", null, 2));
  restored.applyPushResults(
    restored.prepareSubmissions("1.0").map(({ submission }, i) => ({
      status: "accepted" as const,
      submissionId: submission.submissionId,
      revision: i + 1,
    })),
  );
  restored.resetForServerRestore();
  expect(restored.get("routine", "y")?.fromRestore).toBe(true);
  expect(() => moveRoutine(restored, "y", ["x", "y"], 0)).toThrow(/sync issue/);
  expect(titles(restored)).toEqual([["X", "Y"]]);
  restored.close();
});

it("keeps another phone's concurrent rename when a routine is moved, as a conflict to review", {
  timeout: 60000,
}, async () => {
  const world = new World();
  try {
    const server = world.server({ releases: ["1.0"] });
    const account = { server: "s", account: "athlete", transport: server.transport("athlete") };
    const a = await world.phone("a", account);
    const b = await world.phone("b", account);
    a.store.put("routine", "push", routineAt("Push", null, 1));
    a.store.put("routine", "pull", routineAt("Pull", null, 2));
    await a.sync();
    await b.sync();

    // B renames Pull offline while A moves it to the top; A's move reaches the server first.
    const pull = b.store.get("routine", "pull")?.content;
    if (!pull) throw new Error("Missing routine");
    b.store.put("routine", "pull", { ...pull, title: "Pull heavy" });
    moveRoutine(a.store, "pull", ["push", "pull"], 0);
    await a.sync();
    await b.sync();

    // B's rename isn't lost or merged: B keeps it as a conflict to settle, and can't move it
    // until it does.
    const conflicted = b.store.get("routine", "pull");
    expect(conflicted?.problem).not.toBeNull();
    expect(conflicted?.content?.title).toBe("Pull heavy");
    expect(conflicted?.server?.content?.position).toBe(0);
    expect(() => moveRoutine(b.store, "pull", ["push", "pull"], 0)).toThrow(/sync issue/);
    expect(titles(a.store)).toEqual([["Pull", "Push"]]);
  } finally {
    await world.dispose();
  }
});

it("drops a routine into another folder between the routines shown there, on every phone", {
  timeout: 60000,
}, async () => {
  const world = new World();
  try {
    const server = world.server({ releases: ["1.0"] });
    const account = { server: "s", account: "athlete", transport: server.transport("athlete") };
    const a = await world.phone("a", account);
    const b = await world.phone("b", account);
    a.store.put("routine_folder", "ppl", { title: "PPL", position: 1 });
    a.store.put("routine_folder", "cardio", { title: "Cardio", position: 2 });
    a.store.put("routine_folder", "empty", { title: "Empty", position: 3 });
    a.store.put("routine", "push", routineAt("Push", "ppl", 1));
    a.store.put("routine", "pull", routineAt("Pull", "ppl", 2));
    a.store.put("routine", "run", routineAt("Run", "cardio", 1));
    a.store.put("routine", "row", routineAt("Row", "cardio", 2));
    a.store.put("routine", "loose", routineAt("Loose", null, 1));
    await a.sync();
    await b.sync();

    // Pull dropped between Run and Row: it alone changes, taking the folder and a position
    // between theirs.
    moveRoutineToFolder(a.store, "pull", ["push", "pull"], "cardio", ["run", "row"], 1);
    expect(titles(a.store)).toEqual([["Push"], ["Run", "Pull", "Row"], [], ["Loose"]]);
    expect(
      a.store
        .list("routine")
        .filter((row) => row.status !== "synced")
        .map((row) => row.id),
    ).toEqual(["pull"]);
    expect(a.store.get("routine", "pull")?.content).toMatchObject({
      folderId: "cardio",
      position: 1.5,
    });
    // Dropped after the last routine of a folder (as onto a closed one), it follows it.
    moveRoutineToFolder(a.store, "push", ["push"], "cardio", ["run", "pull", "row"], 3);
    expect(titles(a.store)).toEqual([[], ["Run", "Pull", "Row", "Push"], [], ["Loose"]]);
    expect(a.store.get("routine", "push")?.content?.position).toBe(3);
    // Push goes back to PPL for the cases below.
    moveRoutineToFolder(a.store, "push", ["run", "pull", "row", "push"], "ppl", [], 0);
    // Into an empty folder it starts where a new routine would; to no folder, before Loose.
    moveRoutineToFolder(a.store, "push", ["push"], "empty", [], 0);
    moveRoutineToFolder(a.store, "row", ["run", "pull", "row"], null, ["loose"], 0);
    expect(a.store.get("routine", "push")?.content).toMatchObject({
      folderId: "empty",
      position: 1,
    });
    expect(titles(a.store)).toEqual([[], ["Run", "Pull"], ["Push"], ["Row", "Loose"]]);
    await a.sync();
    await b.sync();
    expect(titles(b.store)).toEqual([[], ["Run", "Pull"], ["Push"], ["Row", "Loose"]]);
    expect(b.store.get("routine", "row")?.content?.folderId).toBeNull();
  } finally {
    await world.dispose();
  }
});

it("refuses a drop into another folder when either folder changed from what was shown", async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/drop-folder-guards.db",
    appVersion: "test",
  });
  store.put("routine_folder", "ppl", { title: "PPL", position: 1 });
  store.put("routine_folder", "cardio", { title: "Cardio", position: 2 });
  store.put("routine", "push", routineAt("Push", "ppl", 1));
  store.put("routine", "pull", routineAt("Pull", "ppl", 2));
  store.put("routine", "run", routineAt("Run", "cardio", 1));
  const before = titles(store);
  // Cardio gained a routine since the screen showed it; PPL lost one; the folder went away.
  store.put("routine", "row", routineAt("Row", "cardio", 2));
  expect(() => moveRoutineToFolder(store, "pull", ["push", "pull"], "cardio", ["run"], 1)).toThrow(
    /changed/,
  );
  expect(() =>
    moveRoutineToFolder(store, "pull", ["push", "pull", "legs"], "cardio", ["run", "row"], 1),
  ).toThrow(/changed/);
  expect(() => moveRoutineToFolder(store, "pull", ["push", "pull"], "gone", [], 0)).toThrow(
    /available folder/,
  );
  // A folder deleted since the screen showed it, empty when it went.
  store.put("routine_folder", "old", { title: "Old", position: 3 });
  store.delete("routine_folder", "old");
  expect(() => moveRoutineToFolder(store, "pull", ["push", "pull"], "old", [], 0)).toThrow(
    /available folder/,
  );
  expect(titles(store)).toEqual([before[0], ["Run", "Row"]]);
  expect(store.get("routine", "pull")?.content?.folderId).toBe("ppl");
  // A place beyond the folder (worked out from more routines than it has) is refused; within its
  // own folder it is a reorder.
  expect(() =>
    moveRoutineToFolder(store, "pull", ["push", "pull"], "cardio", ["run", "row"], 3),
  ).toThrow(/changed/);
  expect(store.get("routine", "pull")?.content?.folderId).toBe("ppl");
  moveRoutineToFolder(store, "pull", ["push", "pull"], "ppl", ["push", "pull"], 0);
  expect(titles(store)).toEqual([
    ["Pull", "Push"],
    ["Run", "Row"],
  ]);
  store.close();
});

it("numbers the folder it lands in afresh when no position fits, and refuses routines with sync issues", async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/drop-folder-renumber.db",
    appVersion: "test",
  });
  store.put("routine_folder", "ppl", { title: "PPL", position: 1 });
  store.put("routine_folder", "cardio", { title: "Cardio", position: 2 });
  store.put("routine", "push", routineAt("Push", "ppl", 1));
  // Two ties: nothing fits between them.
  store.put("routine", "run", routineAt("Run", "cardio", 4));
  store.put("routine", "row", routineAt("Row", "cardio", 4));
  moveRoutineToFolder(store, "push", ["push"], "cardio", ["row", "run"], 1);
  expect(titles(store)).toEqual([[], ["Row", "Push", "Run"]]);
  expect(["row", "push", "run"].map((id) => store.get("routine", id)?.content)).toMatchObject([
    { position: 1 },
    { position: 2, folderId: "cardio" },
    { position: 3 },
  ]);

  // A routine rejected by the server stays where it is until its issue is settled, and so does a
  // routine dropped where a renumber would rewrite one.
  store.put("routine", "legs", routineAt("Legs", "ppl", 1));
  store.put("routine_folder", "ties", { title: "Ties", position: 3 });
  store.put("routine", "t1", routineAt("T1", "ties", 1));
  store.put("routine", "t2", routineAt("T2", "ties", 1));
  const pending = store.prepareSubmissions("1.0");
  store.applyPushResults(
    pending.map(({ submission }, i) =>
      submission.id === "legs" || submission.id === "t2"
        ? {
            status: "invalid" as const,
            submissionId: submission.submissionId,
            code: "invalid_content",
            message: "Review this routine",
          }
        : { status: "accepted" as const, submissionId: submission.submissionId, revision: i + 1 },
    ),
  );
  expect(() =>
    moveRoutineToFolder(store, "legs", ["legs"], "cardio", ["row", "push", "run"], 0),
  ).toThrow(/sync issue/);
  expect(store.get("routine", "legs")?.content?.folderId).toBe("ppl");
  expect(() =>
    moveRoutineToFolder(store, "run", ["row", "push", "run"], "ties", ["t1", "t2"], 1),
  ).toThrow(/sync issues in this folder/);
  expect(store.get("routine", "run")?.content?.folderId).toBe("cardio");
  expect(["t1", "t2"].map((id) => store.get("routine", id)?.content?.position)).toEqual([1, 1]);
  store.close();

  // After a server restore, a routine waiting to be offered again can't change folder meanwhile.
  const restored = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/drop-folder-restore.db",
    appVersion: "test",
  });
  restored.put("routine_folder", "ppl", { title: "PPL", position: 1 });
  restored.put("routine_folder", "cardio", { title: "Cardio", position: 2 });
  restored.put("routine", "push", routineAt("Push", "ppl", 1));
  restored.applyPushResults(
    restored.prepareSubmissions("1.0").map(({ submission }, i) => ({
      status: "accepted" as const,
      submissionId: submission.submissionId,
      revision: i + 1,
    })),
  );
  restored.resetForServerRestore();
  expect(restored.get("routine", "push")?.fromRestore).toBe(true);
  expect(() => moveRoutineToFolder(restored, "push", ["push"], "cardio", [], 0)).toThrow(
    /sync issue/,
  );
  expect(restored.get("routine", "push")?.content?.folderId).toBe("ppl");
  restored.close();
});
