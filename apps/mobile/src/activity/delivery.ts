import type { ActivityFrame, workoutSession } from "./session.ts";

export interface ActivityTapInbox {
  pendingLeveActivityTaps(): Promise<
    { id: string; source: string; target: string; timestamp: number; reviewOnly: boolean }[]
  >;
  finishLeveActivityTap(id: string, applied: boolean, reviewed: boolean): Promise<void>;
  takeLeveReviewRequest(): boolean;
  clearLeveLogReview?(): Promise<void>;
  canLogLeveActivity?(source: string, target: string): boolean;
  /** Logs a stage of a Lock Screen tap and how long it took, for Console.app. */
  logLeveActivityTiming?(stage: ActivityTimingStage, ms: number): void;
}

/** Fixed stage names: a timing never carries a ticket, a workout or a set's values. */
export type ActivityTimingStage = "js tap age" | "js apply" | "js refresh";

// Serialize app startup and native wakeups. A cold foreground handoff can include an unlock.
export function activityDelivery(
  session: ReturnType<typeof workoutSession>,
  inbox: ActivityTapInbox,
  foreground: () => boolean,
  review: () => void,
) {
  let ready: Promise<void> | undefined;
  let draining = Promise.resolve();
  function drain(afterApply?: () => Promise<void>, recovering = false) {
    if (!ready) return draining;
    draining = draining
      .then(async () => {
        await ready;
        // Surface a failed inbox write even if reads also fail.
        if (foreground() && inbox.takeLeveReviewRequest()) review();
        const pending = await inbox.pendingLeveActivityTaps();
        if (foreground()) {
          // The waiting taps are in hand and each is logged or reviewed below, so the person can
          // retry Log from the Lock Screen without editing the set first.
          try {
            await inbox.clearLeveLogReview?.();
          } catch {
            // Review stays on the Lock Screen until the next foreground delivery.
          }
        }
        const deferred: string[] = [];
        for (const tap of pending) {
          await ready;
          const age = Date.now() - tap.timestamp;
          inbox.logLeveActivityTiming?.("js tap age", age);
          const applying = Date.now();
          const applied =
            !tap.reviewOnly &&
            age >= 0 &&
            age < 120_000 &&
            (!recovering || inbox.canLogLeveActivity?.(tap.source, tap.target) === true) &&
            session.interact(tap.source, tap.target);
          inbox.logLeveActivityTiming?.("js apply", Date.now() - applying);
          const reviewed = !applied && foreground();
          if (reviewed) review();
          if (applied && afterApply) deferred.push(tap.id);
          else await inbox.finishLeveActivityTap(tap.id, applied, reviewed);
        }
        if (afterApply && deferred.length) {
          // iOS may suspend a headless host as soon as the intent receives its receipt.
          const refreshing = Date.now();
          try {
            await afterApply();
          } finally {
            inbox.logLeveActivityTiming?.("js refresh", Date.now() - refreshing);
            for (const id of deferred) await inbox.finishLeveActivityTap(id, true, false);
          }
        }
      })
      .catch(() => {
        // Unacknowledged tickets remain on disk for the next foreground delivery.
      });
    return draining;
  }
  return {
    drain,
    async recover(frame: ActivityFrame, source: string, afterApply: () => Promise<void>) {
      if (!(await session.adoptExisting(frame, source))) return;
      ready = Promise.resolve();
      await drain(afterApply, true);
    },
    publish(frame: ActivityFrame | null, retry = false) {
      const first = !ready;
      ready = session.publish(frame, retry);
      return first || retry ? drain() : ready;
    },
  };
}

/** ActivityKit has already consumed a rest tap. Reconcile the app's timer when it is visible. */
export function activityUpdates({
  isActive,
  refreshRest,
  saveRest,
  refreshActivity,
  drain,
}: {
  isActive(): boolean;
  refreshRest(): void;
  /** Keeps a background rest tap for the next launch without showing it. */
  saveRest(): void;
  refreshActivity(): void;
  drain(): void;
}) {
  return {
    appStateChanged(state: string) {
      if (state === "active") {
        refreshRest();
        refreshActivity();
      }
    },
    interacted(event: { target?: string }) {
      if (event.target === "LeveRestChanged") {
        if (isActive()) refreshRest();
        else saveRest();
      } else {
        drain();
      }
    },
  };
}
