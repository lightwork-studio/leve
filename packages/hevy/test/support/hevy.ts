// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

/*
 * A made-up shared routine in the shape Hevy's routine_with_short_id endpoint answers with,
 * including the sharer's account details and media the server must not pass on.
 */

export const SHORT_ID = "Ab3dE5fG7h9";

const exercise = (overrides: Record<string, unknown>) => ({
  id: "00000000-0000-4000-8000-000000000001",
  username: "hevy",
  exercise_template_id: "79D0BB3A",
  parent_exercise_template_id: null,
  warmup_set_count: 0,
  normal_set_count: 0,
  title: "Bench Press (Barbell)",
  de_title: "Bankdrücken (Langhantel)",
  muscle_group: "chest",
  other_muscles: [],
  exercise_type: "weight_reps",
  equipment_category: "barbell",
  sets: [],
  notes: null,
  url: "https://media.example/bench.mp4",
  custom_exercise_image_url: null,
  thumbnail_url: "https://media.example/bench.jpg",
  media_type: "video",
  superset_id: null,
  rest_seconds: 120,
  pinned_notes: [],
  ...overrides,
});

const set = (index: number, overrides: Record<string, unknown> = {}) => ({
  index,
  indicator: "normal",
  weight_kg: null,
  reps: null,
  distance_meters: null,
  duration_seconds: null,
  custom_metric: null,
  rpe: null,
  ...overrides,
});

export function hevyAnswer() {
  return {
    routine: {
      id: "00000000-0000-4000-8000-0000000000aa",
      title: "Upper A – Synthetic",
      username: "sharer_name",
      profile_pic: "https://pictures.example/sharer.jpg",
      updated_at: "2026-11-20T10:00:00.000Z",
      parent_routine_id: null,
      index: 0,
      folder_id: null,
      short_id: SHORT_ID,
      program_id: null,
      coach_id: null,
      notes: "The sharer's notes",
      coach_force_rpe_enabled: false,
      hevy_trainer_program_id: null,
      created_at: "2026-01-01T10:00:00.000Z",
      exercises: [
        exercise({
          sets: [
            // Listed out of order: the index decides.
            set(1, { weight_kg: 80, reps: 5, rpe: 8.5 }),
            set(0, { indicator: "warmup", weight_kg: 40, reps: 10 }),
            set(2, { indicator: "failure", weight_kg: 80, rep_range: { start: 6, end: 8 } }),
          ],
          superset_id: 0,
          notes: "Pause on the chest",
        }),
        exercise({
          title: "Pull Up (Assisted)",
          exercise_template_id: "A1B2C3D4",
          exercise_type: "bodyweight_assisted_reps",
          sets: [set(0, { weight_kg: -20, reps: 8 })],
          superset_id: 0,
          rest_seconds: 90,
        }),
        exercise({
          title: "Lateral Raise (Cable)",
          exercise_template_id: "E5F6A7B8",
          sets: [
            set(0, { weight_kg: 10, reps: 12 }),
            set(1, { indicator: "dropset", weight_kg: 7.5, reps: 10, rpe: 11 }),
          ],
          rest_seconds: 5000,
        }),
        exercise({
          title: "Treadmill Run",
          exercise_template_id: null,
          exercise_type: "distance_duration",
          sets: [set(0, { distance_meters: 5000, duration_seconds: 1800 })],
          rest_seconds: null,
        }),
      ],
    },
  };
}
