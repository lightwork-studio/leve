import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PutSubmission } from "@leve/contract";

// What the phone sent to make the v1.0.0 account database backup (capture.ts).

export const ACCOUNT = "4f9d2c6e-1b7a-4e3f-9c8d-2a1b3c4d5e6f";
export const APP = "leve 3e1f0c7";
export const SERVER_APP = "sync-node";
export const CAPTURED_AT = "2026-11-10T18:05:00.000Z";
export const FIRST_LINEAGE = "v1-first-history";
export const RESTORED_LINEAGE = "v1-restored-history";

type Submission = Record<string, unknown>;

/** The 1.0 contract's own push example: one record of every kind, an update and a deletion. */
export const examplePush: Submission[] = JSON.parse(
  readFileSync(new URL("../../../../contract/frozen/1.0/examples.json", import.meta.url), "utf8"),
).pushRequest.submissions;

const WORKOUT = "0b5c3f1e-6f1a-4c39-9a51-2f5e8d7c1a01";
const workout = examplePush.find((s) => s.id === WORKOUT)?.content as Record<string, unknown>;
const settings = examplePush.find((s) => s.kind === "settings")?.content as Record<string, unknown>;

/** Written before the operator's backup: the workout ends and a setting changes. */
export const beforeSnapshot: Submission[] = [
  {
    op: "put",
    submissionId: "v1-finish-workout",
    kind: "workout",
    id: WORKOUT,
    baseRevision: 8,
    content: { ...workout, endedAt: "2026-11-10T19:20:00.000Z" },
  },
  {
    op: "put",
    submissionId: "v1-rest-setting",
    kind: "settings",
    id: "settings",
    baseRevision: 7,
    content: { ...settings, defaultRestSeconds: 120 },
  },
];

/** Written after the backup, and so rolled back when the operator restores it. */
export const rolledBack: Submission[] = [
  {
    op: "put",
    submissionId: "v1-rolled-back",
    kind: "body_measurement",
    id: "measurement-rolled-back",
    baseRevision: null,
    content: { bodyweightKg: 81, fatPercent: null, takenAt: "2026-11-11T07:00:00.000Z" },
  },
];

/** Written after the restore, on the new lineage. */
export const afterRestore: Submission[] = [
  {
    op: "delete",
    submissionId: "v1-delete-folder",
    kind: "routine_folder",
    id: "folder-1",
    baseRevision: 6,
    descendants: [],
  },
  {
    op: "put",
    submissionId: "v1-edit-comment",
    kind: "workout_note_comment",
    id: "note-comment-1",
    baseRevision: 11,
    content: {
      agent: "Coach",
      createdAt: "2026-11-10T18:30:00.000Z",
      noteId: "note-1",
      text: "Back to three sets next week, then a top set",
    },
  },
  {
    op: "put",
    submissionId: "v1-measurement",
    kind: "body_measurement",
    id: "measurement-2",
    baseRevision: null,
    content: { bodyweightKg: 80.6, fatPercent: 14.5, takenAt: "2026-11-12T07:00:00.000Z" },
  },
];

/**
 * A phone resends a note edit it made elsewhere: its base is stale, but the content is already
 * there, so the server accepts it without writing a revision.
 */
export const ALREADY_APPLIED: Submission = {
  ...(examplePush.find((s) => s.kind === "workout_note") as Submission),
  submissionId: "v1-already-applied",
  baseRevision: 3,
};

/** The submission id the MCP write tools derive from an assistant's request id. */
const mcpSubmissionId = (clientId: string, requestId: string) =>
  createHash("sha256")
    .update(JSON.stringify(["leve-mcp", "receipt", clientId, requestId]))
    .digest("hex");
const MCP_CLIENT = "v1-coach-client";

/**
 * Written by an AI assistant over MCP, as the `add_comment` and `update_record` tools submit them:
 * a comment the server attributes to the assistant, and a patch of one field.
 */
export const MCP_CREATE: PutSubmission = {
  op: "put",
  submissionId: mcpSubmissionId(MCP_CLIENT, "coach-request-1"),
  kind: "workout_note_comment",
  id: "mcp-comment-1",
  baseRevision: null,
  content: {
    noteId: "note-1",
    text: "Add a back-off set after the top set",
    createdAt: "2026-11-12T08:00:00.000Z",
  },
};
export const MCP_AUTHOR = "Coach";
export const MCP_PATCH: PutSubmission = {
  op: "put",
  submissionId: mcpSubmissionId(MCP_CLIENT, "coach-request-2"),
  kind: "workout_note",
  id: "note-1",
  baseRevision: 10,
  content: { pinned: false },
};

/** Accepted and stored, but its reply never reached the phone, which sends it again. */
export const LOST_REPLY: Submission = {
  op: "put",
  submissionId: "v1-lost-reply",
  kind: "workout",
  id: "0b5c3f1e-6f1a-4c39-9a51-2f5e8d7c1b01",
  baseRevision: null,
  content: {
    ...workout,
    startedAt: "2026-11-12T18:00:00.000Z",
    title: "Pull day",
    initialPlan: { title: "Pull day", effortScale: "rpe", exercises: [] },
  },
};

/** What the account holds, in revision order: every 1.0 kind, live or deleted. */
export const RECORDS = [
  ["body_measurement", "measurement-1", 1, "live"],
  ["custom_exercise", "custom-1", 2, "live"],
  ["exercise_note", "exercise-note-1", 3, "live"],
  ["exercise_note_comment", "exercise-note-comment-1", 4, "live"],
  ["routine", "routine-1", 5, "live"],
  ["workout_rest", WORKOUT, 12, "live"],
  ["workout_set", "0b5c3f1e-6f1a-4c39-9a51-2f5e8d7c1a03", 15, "deleted"],
  ["workout_exercise", "0b5c3f1e-6f1a-4c39-9a51-2f5e8d7c1a02", 16, "deleted"],
  ["workout", WORKOUT, 17, "live"],
  ["settings", "settings", 18, "live"],
  ["routine_folder", "folder-1", 19, "deleted"],
  ["workout_note_comment", "note-comment-1", 20, "live"],
  ["body_measurement", "measurement-2", 21, "live"],
  ["workout_note_comment", "mcp-comment-1", 22, "live"],
  ["workout_note", "note-1", 23, "live"],
  ["workout", LOST_REPLY.id, 24, "live"],
].map(([kind, id, revision, state]) => ({ kind, id, revision, state }));

/** The account's head revision and receipt count in the backup. */
export const HEAD = 24;
export const RECEIPTS = 24;

/** A pull's changes for the stored rows of a `records` table, content included. */
export function changesOf(rows: readonly Record<string, unknown>[]): Record<string, unknown>[] {
  return [...rows]
    .sort((a, b) => Number(a.revision) - Number(b.revision))
    .map(({ kind, id, revision, state, content }) =>
      state === "live"
        ? { state, kind, id, revision, content: JSON.parse(String(content)) }
        : { state, kind, id, revision },
    );
}
