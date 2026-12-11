import type { SetDistanceUnit } from "@leve/core";
import type { DeviceStore } from "@leve/storage";
import { router } from "expo-router";
import { type AppData, useAppData } from "../../data/app-data.tsx";
import { useLive, usePastWorkouts } from "../../data/queries.ts";
import type { liveData, readAllWorkoutTrees } from "../../data/read.ts";
import { useRest } from "../../data/rest-timer.ts";
import { logSet } from "../../data/workout-actions.ts";
import { routineTarget, setProgress } from "../../model/live.ts";
import { adjustReps, previousValue } from "../../model/log-values.ts";
import { totalWeight } from "../format.ts";
import { haptic } from "../haptics.ts";
import { readSetStopwatch, useSetStopwatch } from "../use-set-stopwatch.ts";
import { type SetDrafts, type UpdateSetDrafts, useWorkoutInputs } from "../use-workout-inputs.ts";
import { useWorkoutSelection } from "../use-workout-selection.ts";
import {
  fieldUnit,
  fieldView,
  logValues,
  metricsOf,
  setDefaults,
  show,
  valuesLine,
} from "./set-fields.ts";
import {
  afterLog,
  dockTarget,
  entryDistanceUnit,
  exerciseAfterLog,
  pendingAsk,
  previousForWorkout,
  restAfterLog,
} from "./targets.ts";

/**
 * The live workout's player. It logs the selected exercise's next set in order, as the Live Activity
 * and the rest alert show it away from the app, where a pick isn't visible. `{ picked: true }` is for
 * the minimised workout in the app, which logs the set the lifter picked, as the dock does.
 */
export function useWorkoutPlayer({ picked = false }: { picked?: boolean } = {}) {
  const { store, version, change } = useAppData();
  const live = useLive();
  const tree = live?.tree;
  const workoutId = tree?.workout.id;
  const { drafts, setDrafts, distanceUnits } = useWorkoutInputs(store, workoutId);
  const { focusIndex, pickedSetId, focusExercise } = useWorkoutSelection(store, tree);
  const rest = useRest(store, workoutId, version);
  const target = tree ? dockTarget(tree, focusIndex, picked ? pickedSetId : undefined) : null;
  // Last time's values, read with the rest of the history while the minimised workout shows.
  const history = usePastWorkouts(!!live);
  // The set's stopwatch decides whether it can be logged from here.
  useSetStopwatch(store, workoutId ?? "", target?.set.id);
  return buildWorkoutPlayer({
    store,
    change,
    live,
    history,
    rest,
    target,
    drafts,
    setDrafts,
    distanceUnits,
    focusExercise,
    resume: () => router.push("/workout/active"),
    feedback: haptic,
  });
}

/** The activity and on-screen player derive their Log action from the same recorded workout. */
export function buildWorkoutPlayer({
  store,
  change,
  live,
  history,
  rest,
  target,
  drafts,
  setDrafts,
  distanceUnits,
  focusExercise,
  resume,
  feedback,
}: {
  store: DeviceStore;
  change: AppData["change"];
  live: ReturnType<typeof liveData>;
  history: ReturnType<typeof readAllWorkoutTrees> | null;
  rest: ReturnType<typeof useRest>;
  target: ReturnType<typeof dockTarget>;
  drafts: SetDrafts;
  setDrafts: UpdateSetDrafts;
  distanceUnits: Record<string, SetDistanceUnit>;
  focusExercise(entryId: string): void;
  resume(): void;
  feedback?: Pick<typeof haptic, "tap" | "warning">;
}) {
  if (!live) return null;
  const { tree } = live;
  const previous = history
    ? previousForWorkout(history, tree, live.settings, live.initialPlan)
    : null;
  const { settings, initialPlan } = live;
  const unit = settings.weightUnit;
  const title = tree.workout.content.title || "Workout";
  const progress = setProgress(tree);
  const name = target?.entry.entry.content.exerciseName;
  const distanceUnit = target
    ? entryDistanceUnit(
        target.entry.entry.content.exerciseType,
        distanceUnits[target.entry.entry.id],
        settings,
      )
    : "m";
  const defaults = target
    ? setDefaults(
        target.entry,
        target.setIndex,
        drafts,
        unit,
        previous?.get(target.entry.entry.id)?.sets[target.setIndex],
        initialPlan,
      )
    : undefined;
  const metrics = target ? metricsOf(target.entry.entry.content.exerciseType) : [];
  const views = target
    ? metrics.map((metric) => ({
        metric,
        view: fieldView({
          set: target.set.content,
          metric,
          type: target.entry.entry.content.exerciseType,
          unit,
          distanceUnit,
          draft: drafts[target.set.id],
          timer: readSetStopwatch(store, tree.workout.id, target.set.id),
          previous: defaults,
          target: routineTarget(initialPlan, target.set.content),
          ready: previous !== null,
        }),
      }))
    : [];
  const values = valuesLine(views, unit);
  const unitValues = valuesLine(views, unit, true);
  const measured = views.map(({ metric, view }) =>
    metric === "duration" ? view.text : `${view.text} ${fieldUnit(metric, unit, distanceUnit)}`,
  );
  const measurements = measured.join(metrics.includes("reps") ? " × " : " · ");
  // Reps come last: what the values say before them, so an adjusted count can follow it.
  const repsLead =
    metrics.at(-1) === "reps"
      ? measured
          .slice(0, -1)
          .map((text) => `${text} × `)
          .join("")
      : "";
  const last = target && previous?.get(target.entry.entry.id)?.sets[target.setIndex];
  const lastValues = last
    ? metrics
        .map((metric) => show(metric, previousValue(last, metric), unit, distanceUnit) || "–")
        .join(metrics.includes("reps") ? " × " : " · ")
    : "";
  const result =
    target &&
    logValues({
      set: target.set.content,
      type: target.entry.entry.content.exerciseType,
      unit,
      distanceUnit,
      draft: drafts[target.set.id],
      timer: readSetStopwatch(store, tree.workout.id, target.set.id),
      previous: defaults,
      target: routineTarget(initialPlan, target.set.content),
    });
  /**
   * Logs the next set if it can be logged as it stands; otherwise opens it to be typed.
   * `adjust.repsDelta` (the Log dial, or the Live Activity's −1 and +1) logs a few reps fewer or
   * more than it would (see `adjustReps`); a nudge that isn't allowed logs nothing and opens the
   * set instead.
   */
  const log = (expectedVersion?: string, adjust?: { repsDelta: number }) => {
    if (!target) return;
    // Until last time's values are known, a set logged here could miss them.
    if (!previous) return resume();
    const { entry, set } = target;
    const type = entry.entry.content.exerciseType;
    if (result === null) return resume();
    const ask = (message: string, metric = metricsOf(type)[0] ?? "reps") => {
      feedback?.warning();
      pendingAsk.set(store, {
        workoutId: tree.workout.id,
        entryId: entry.entry.id,
        setId: set.id,
        metric,
        message,
      });
      resume();
    };
    if ("error" in result) return ask(result.error, result.missing);
    const values = adjust ? adjustReps(result.values, adjust.repsDelta) : result.values;
    if (!values) {
      feedback?.warning();
      return resume();
    }
    try {
      const recorded = change((db) => {
        const row = db.get("workout_set", set.id);
        if (
          db !== store ||
          db.activeWorkout()?.id !== tree.workout.id ||
          row?.deleted ||
          row?.content?.workoutExerciseId !== entry.entry.id ||
          db.get("workout_exercise", entry.entry.id)?.content?.workoutId !== tree.workout.id ||
          (row.content.completedAt ?? null) !== null
        )
          return false;
        logSet(db, set.id, values, {
          expectedVersion,
          id: set.id,
          values: set.content,
          parent: { workoutId: tree.workout.id, exerciseId: entry.entry.content.exerciseId },
          exerciseType: type,
        });
        return true;
      }, "active-workout");
      if (!recorded) return;
    } catch (error) {
      return ask((error as Error).message);
    }
    feedback?.tap();
    const next = exerciseAfterLog(tree, entry.entry.id);
    focusExercise(next);
    afterLog(store, tree.workout.id, set.id, restAfterLog(tree, entry.entry.id, next), setDrafts);
    return true;
  };
  /**
   * Types a reps adjustment made on the Live Activity into the set's reps, through the same draft
   * the dock edits, so the app shows the count the activity did. Logs nothing.
   */
  const keepReps = (repsDelta: number) => {
    if (!target || !result || !("values" in result) || repsDelta === 0) return false;
    const reps = adjustReps(result.values, repsDelta)?.reps;
    if (typeof reps !== "number") return false;
    const setId = target.set.id;
    setDrafts((current) => ({ ...current, [setId]: { ...current[setId], reps: String(reps) } }));
    return true;
  };
  const setName = target
    ? target.set.content.type === "warmup"
      ? "warm-up"
      : `set ${target.label}`
    : "";
  return {
    store,
    tree,
    rest,
    target,
    name,
    title,
    setName,
    values,
    unitValues,
    progress,
    resume,
    log,
    keepReps,
    canLog: !!(previous && result && "values" in result),
    /** The reps Log records, when the set counts reps and can be logged as it stands. */
    logReps:
      previous && result && "values" in result && metrics.includes("reps")
        ? (result.values.reps ?? null)
        : null,
    logValues: result && "values" in result ? result.values : null,
    measurements,
    repsLead,
    lastValues,
    volume: totalWeight(live.summary.volumeKg, unit),
  };
}
