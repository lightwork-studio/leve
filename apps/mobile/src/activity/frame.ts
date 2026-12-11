import { logFromActivity } from "../data/activity-logged-set.ts";
import type { AppearanceSetting } from "../data/appearance-setting.ts";
import type { useWorkoutPlayer } from "../ui/live/use-workout-player.ts";
import type { ActivityFrame } from "./session.ts";

// Keep user-entered strings within ActivityKit's 4 KB payload limit.
const short = (text: string, length = 70) => Array.from(text).slice(0, length).join("");
export function workoutFrame(
  player: ReturnType<typeof useWorkoutPlayer>,
  now: number,
  interactive: boolean,
  appearance: AppearanceSetting,
): ActivityFrame | null {
  const rest = player?.rest;
  if (player) {
    const { tree, target, progress, store } = player;
    const activeRest = rest && rest.endsAt > now ? rest : null;
    const version = target && store.editVersion("workout_set", target.set.id);
    const sync = store.syncState();
    const binding =
      target && version && player.canLog
        ? JSON.stringify([
            sync.server,
            sync.account,
            sync.lineage,
            tree.workout.id,
            target.entry.entry.id,
            target.entry.entry.content.exerciseId,
            target.entry.entry.content.exerciseType,
            target.set.id,
            version,
            player.logValues,
            player.measurements,
          ])
        : null;
    const finish = !target && progress.total > 0 && progress.done === progress.total;
    // A tap applies only to the account, server and workout this frame was built for.
    const owned = () => {
      const owner = store.syncState();
      return (
        owner.server === sync.server &&
        owner.account === sync.account &&
        owner.lineage === sync.lineage &&
        store.activeWorkout()?.id === tree.workout.id
      );
    };
    return {
      workoutId: tree.workout.id,
      binding,
      selection: JSON.stringify([
        sync.server,
        sync.account,
        sync.lineage,
        target?.set.id,
        activeRest?.source.setId,
        activeRest?.source.completedAt,
      ]),
      display: {
        title: short(player.title),
        exercise: short(player.name ?? (finish ? "All sets logged" : "Open workout")),
        set: short(player.setName),
        compact: short(player.unitValues || (finish ? "Done" : "Leve"), 20),
        started: Date.parse(tree.workout.content.startedAt),
        done: progress.done,
        total: progress.total,
        interactive,
        measurements: short(player.measurements),
        previous: short(player.lastValues),
        volume: player.volume,
        restKey: rest?.key,
        restStart: activeRest ? activeRest.endsAt - activeRest.totalSeconds * 1000 : 0,
        restEnd: activeRest?.endsAt ?? 0,
        canLog: player.canLog,
        reps:
          binding !== null && typeof player.logValues?.reps === "number"
            ? player.logValues.reps
            : null,
        repsLead: short(player.repsLead),
        repsDelta: 0,
        finish,
        appearance,
      },
      act(_action, repsDelta) {
        if (!owned()) return;
        if (version === null || !target) return false;
        // Noted, so the workout screen asks for the set's reps in reserve as if logged there.
        return logFromActivity(
          target.set.id,
          () => player.log(version, repsDelta ? { repsDelta } : undefined) === true,
        );
      },
      keepReps(repsDelta) {
        return owned() && player.keepReps(repsDelta);
      },
    };
  }
  return null;
}
