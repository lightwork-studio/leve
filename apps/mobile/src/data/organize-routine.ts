import { type JsonObject, jsonEqual, MAX_POSITION } from "@leve/contract";
import { type EffortScale, LIMITS } from "@leve/core";
import type { DeviceRecord, DeviceStore } from "@leve/storage";

import { nextRoutinePosition, type StoredPlan } from "./routine-actions.ts";

export interface RoutineLocation {
  title: string;
  folderId: string | null;
  effortScale?: EffortScale | null;
}

/** Whether saving `draft` would change anything about the routine as it was opened. */
export function routineEdited(
  opened: RoutineLocation,
  draft: RoutineLocation,
  plan?: { opened: StoredPlan; next: StoredPlan },
): boolean {
  const { rename, move, editPlan, editScale } = routineEdits(opened, draft, plan);
  return rename || move || !!editPlan || editScale;
}

function routineEdits(
  opened: RoutineLocation,
  draft: RoutineLocation,
  plan?: { opened: StoredPlan; next: StoredPlan },
) {
  return {
    rename: draft.title !== opened.title,
    move: draft.folderId !== opened.folderId,
    editPlan: plan && !jsonEqual(plan.opened, plan.next),
    editScale: draft.effortScale !== undefined && draft.effortScale !== opened.effortScale,
  };
}

/** Apply only the fields the user changed to the latest local copy. */
export function organizeRoutine(
  store: DeviceStore,
  id: string,
  opened: RoutineLocation,
  draft: RoutineLocation,
  plan?: { opened: StoredPlan; next: StoredPlan },
) {
  const { rename, move, editPlan, editScale } = routineEdits(opened, draft, plan);
  if (!rename && !move && !editPlan && !editScale) return;
  const record = store.get("routine", id);
  if (record?.deleted || !record?.content) throw new Error("This routine is no longer available.");
  if (record.problem || record.fromRestore)
    throw new Error("Resolve the sync issue on this routine before changing it.");
  const current = record.content;
  if (
    (rename && current.title !== opened.title) ||
    (move && current.folderId !== opened.folderId)
  ) {
    throw new Error("This routine changed. Reopen it to see the latest name and folder.");
  }
  const next = { ...current };
  if (editPlan || editScale) {
    if (
      (current.effortScale ?? null) !== (opened.effortScale ?? null) ||
      (plan && !jsonEqual(current.exercises, plan.opened))
    )
      throw new Error("The plan changed. Reopen the routine to see the latest exercises.");
  }
  if (editPlan && plan) {
    if (!plan.next.length) throw new Error("Add an exercise to the routine.");
    next.exercises = plan.next;
  }
  if (editScale) next.effortScale = draft.effortScale;
  if (rename) {
    const title = draft.title.trim();
    if (!title || title.length > LIMITS.titleLength)
      throw new Error(`Enter a name of 1–${LIMITS.titleLength} characters.`);
    next.title = title;
  }
  if (move) {
    if (draft.folderId !== null) {
      const target = store.get("routine_folder", draft.folderId);
      if (!target?.content || target.deleted) throw new Error("Choose an available folder.");
    }
    next.folderId = draft.folderId;
    next.position = nextRoutinePosition(store, draft.folderId);
  }
  if (!jsonEqual(current, next)) store.put("routine", id, next);
}

/**
 * The routines Train shows together with `id`, in Train's order: the routines of its folder, or,
 * when it has none or its folder is gone, the routines not in a folder.
 */
function routineGroupOf(store: DeviceStore, id: string) {
  const moved = store.get("routine", id);
  if (moved?.deleted || !moved?.content) throw new Error("This routine is no longer available.");
  const { groupOf, members } = routineGroups(store);
  return members(groupOf(moved.content));
}

/**
 * Train's grouping of routines: which group a routine shows in (its folder, or null for the
 * routines not in a folder, which include those whose folder is gone), and a group's routines in
 * Train's order.
 */
function routineGroups(store: DeviceStore) {
  const folders = new Set(
    store
      .list("routine_folder")
      .filter((row) => row.content && !row.deleted)
      .map((row) => row.id),
  );
  const groupOf = (content: JsonObject) => {
    const filed = typeof content.folderId === "string" ? content.folderId : null;
    return filed && folders.has(filed) ? filed : null;
  };
  const position = (content: JsonObject | null) => Number(content?.position ?? 0);
  const members = (group: string | null) =>
    store
      .list("routine")
      .filter((row) => row.content && !row.deleted && groupOf(row.content) === group)
      .sort((a, b) => position(a.content) - position(b.content) || (a.id < b.id ? -1 : 1));
  return { folders, groupOf, members };
}

const sameOrder = (group: { id: string }[], seen: readonly string[]) =>
  jsonEqual(
    group.map((row) => row.id),
    [...seen],
  );

/**
 * Writes `order`, a group's routines with `moved` placed at `to`, giving `moved` the content
 * `content` and a position between its neighbours'. When no number fits there the group is
 * numbered afresh, changing each routine whose position moves.
 */
function place(
  store: DeviceStore,
  order: readonly DeviceRecord[],
  moved: DeviceRecord,
  to: number,
  content: JsonObject,
) {
  const before = order[to - 1]?.content?.position;
  const after = order[to + 1]?.content?.position;
  const low = typeof before === "number" ? before : -MAX_POSITION;
  const high = typeof after === "number" ? after : MAX_POSITION;
  // Alone in its group it starts where a new routine would.
  const position =
    before === undefined && after === undefined
      ? 1
      : before === undefined
        ? high - 1
        : after === undefined
          ? low + 1
          : (low + high) / 2;
  if (low < position && position < high) {
    store.put("routine", moved.id, { ...content, position });
    return;
  }
  // Equal neighbours, exhausted floating-point precision, or the protocol bound leave no gap.
  const writes = order.flatMap((row, i) => {
    if (row.id === moved.id) {
      const next = { ...content, position: i + 1 };
      return jsonEqual(next, row.content) ? [] : [{ kind: "routine", id: row.id, content: next }];
    }
    if (!row.content || row.content.position === i + 1) return [];
    if (row.problem || row.fromRestore)
      throw new Error("Resolve the sync issues in this folder before reordering it.");
    return [{ kind: "routine", id: row.id, content: { ...row.content, position: i + 1 } }];
  });
  store.putMany(writes);
}

/**
 * Moves a routine to place `to` among the routines Train shows with it. `seen` is that group's
 * order as it was on screen; a group that changed since is refused, so a drop never lands
 * somewhere the person didn't see. Only the routine's position changes, to one between its new
 * neighbours', unless no number fits there: then the group is numbered afresh, changing each
 * routine whose position moves.
 */
export function moveRoutine(store: DeviceStore, id: string, seen: readonly string[], to: number) {
  const group = routineGroupOf(store, id);
  if (!sameOrder(group, seen)) throw new Error("Your routines changed. Try moving it again.");
  const from = group.findIndex((row) => row.id === id);
  const moved = group[from];
  if (!moved?.content || to === from || to < 0 || to >= group.length) return;
  if (moved.problem || moved.fromRestore)
    throw new Error("Resolve the sync issue on this routine before moving it.");
  const order = [...group];
  order.splice(from, 1);
  order.splice(to, 0, moved);
  place(store, order, moved, to, moved.content);
}

/**
 * Moves a routine out of its group into another folder (`folderId`, or null for no folder), at
 * place `to` among that group's routines. `seen` and `seenThere` are the two groups' orders as
 * they were on screen; either one changed since is refused, as is a folder that is gone. Only the
 * routine changes, unless no position fits at its new place (see `moveRoutine`). A move within its
 * own group is a reorder.
 */
export function moveRoutineToFolder(
  store: DeviceStore,
  id: string,
  seen: readonly string[],
  folderId: string | null,
  seenThere: readonly string[],
  to: number,
) {
  const moved = store.get("routine", id);
  if (moved?.deleted || !moved?.content) throw new Error("This routine is no longer available.");
  const { folders, groupOf, members } = routineGroups(store);
  if (folderId !== null && !folders.has(folderId)) throw new Error("Choose an available folder.");
  const from = groupOf(moved.content);
  if (!sameOrder(members(from), seen))
    throw new Error("Your routines changed. Try moving it again.");
  if (from === folderId) return moveRoutine(store, id, seen, to);
  const there = members(folderId);
  if (!sameOrder(there, seenThere)) throw new Error("Your routines changed. Try moving it again.");
  // A place beyond the folder was worked out from more routines than it has.
  if (to < 0 || to > there.length) throw new Error("Your routines changed. Try moving it again.");
  if (moved.problem || moved.fromRestore)
    throw new Error("Resolve the sync issue on this routine before moving it.");
  const order = [...there];
  order.splice(to, 0, moved);
  place(store, order, moved, to, { ...moved.content, folderId });
}

/**
 * Deletes the routine as it was opened. Workouts started from it keep their own copy of what was
 * done, so History is unchanged; a workout running from it carries on. A version that arrived since
 * it was opened is refused, so an edit made elsewhere is never deleted unseen.
 */
export function deleteRoutine(store: DeviceStore, id: string, opened: JsonObject): void {
  const record = store.get("routine", id);
  if (record?.deleted || !record?.content) throw new Error("This routine is no longer available.");
  if (record.problem) throw new Error("Resolve the sync issue on this routine before deleting it.");
  if (record.fromRestore) throw new Error("Sync this routine before deleting it.");
  if (!jsonEqual(record.content, opened))
    throw new Error("This routine changed. Reopen it to see the latest before deleting it.");
  store.delete("routine", id);
}
