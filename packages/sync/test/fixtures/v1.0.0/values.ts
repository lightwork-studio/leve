import { readFileSync } from "node:fs";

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
