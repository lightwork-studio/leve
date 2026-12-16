import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import type { AppearanceSetting } from "../data/appearance-setting.ts";
import { newId } from "../data/ids.ts";
import {
  clearLiveActivityReps,
  readLiveActivityReps,
  readLiveActivityRest,
} from "../data/live-activity-rest";
import { MAX_REPS_ADJUST } from "../model/log-values.ts";
// Only this display snapshot crosses into ActivityKit. In particular, no notes, history records,
// account identifiers or input objects are shared with the extension.
export interface WorkoutDisplay {
  title: string;
  exercise: string;
  set: string;
  compact: string;
  measurements: string;
  previous: string;
  volume: string;
  started: number;
  done: number;
  total: number;
  restKey?: string;
  restStart: number;
  restEnd: number;
  interactive: boolean;
  canLog: boolean;
  /** The reps Log records for the set as it stands; null for a set without reps or one Log can't record. */
  reps: number | null;
  /** What `measurements` says before the reps, so an adjusted count can follow it. */
  repsLead: string;
  /**
   * The reps adjustment pending from the activity's −1 and +1. The app always sends 0: the widget
   * extension keeps the adjustment and restores it while the set stays the same.
   */
  repsDelta: number;
  finish: boolean;
  /** Leve's Appearance setting, so the activity matches the app rather than only the system. */
  appearance: AppearanceSetting;
}
export type WorkoutContent = WorkoutDisplay & {
  token: string;
  openUrl?: string;
  /** Set by the native intent when it could not confirm a Log tap. */
  logReviewTarget?: string;
  /** When a native intent last sent the activity, so the pressed button is drawn unpressed again. */
  leveRedrawn?: number;
};
export interface WorkoutActivity {
  getId(): string;
  update(content: WorkoutContent, staleDate?: Date): Promise<void>;
  end(policy: "immediate"): Promise<void>;
}
interface Factory {
  getInstances(): WorkoutActivity[];
  start(content: WorkoutContent, url: string, staleDate?: Date): WorkoutActivity;
}
/**
 * Which workout this phone last showed a Live Activity for, kept across launches so that only the
 * user's dismissal keeps a workout's activity away. Only the workout's local ID and Leve's build
 * number are kept, on this phone, and they are forgotten when Leve ends the activity itself.
 */
export interface ActivityMemory {
  shown(): string | undefined;
  remember(workoutId: string): void;
  forget(): void;
}

/**
 * An ActivityMemory kept in one stored string, tied to the native build that showed the activity.
 * Installing a new build of Leve ends its Live Activities, so a workout whose activity is gone
 * after an update was not dismissed: a record from another build doesn't count as shown, and the
 * workout gets its activity back. Within one build, a dismissal still keeps it away.
 */
export function buildActivityMemory(
  stored: { read(): unknown; write(value: string): void },
  build: string,
): ActivityMemory {
  function record(): { workout: string; build: string } | undefined {
    const value = stored.read();
    if (typeof value !== "string" || !value) return;
    try {
      const parsed: unknown = JSON.parse(value);
      if (
        parsed &&
        typeof parsed === "object" &&
        "workout" in parsed &&
        "build" in parsed &&
        typeof parsed.workout === "string" &&
        typeof parsed.build === "string"
      )
        return { workout: parsed.workout, build: parsed.build };
    } catch {
      // A bare workout ID, from a build that didn't record itself: its build is unknown.
    }
    return { workout: value, build: "" };
  }
  return {
    shown() {
      const kept = record();
      return kept?.build === build && kept.workout ? kept.workout : undefined;
    },
    remember(workoutId) {
      const kept = record();
      if (kept?.workout !== workoutId || kept.build !== build)
        stored.write(JSON.stringify({ workout: workoutId, build }));
    },
    forget() {
      if (record()) stored.write("");
    },
  };
}

export interface ActivityFrame {
  workoutId: string;
  // Even visually identical sets need distinct actions.
  selection: string;
  // Private input to SHA-256. Only its digest is carried in the ActivityKit button.
  binding: string | null;
  display: WorkoutDisplay;
  /** Logs the set, its reps moved by `repsDelta`. */
  act(action: "log", repsDelta: number): boolean | undefined;
  /** Puts a reps adjustment made on the activity into the set's draft, so the app shows it. */
  keepReps?(repsDelta: number): boolean;
}

/**
 * The reps adjustment a Log action carries: `log` is none, `log+2` and `log-1` move the reps. Null
 * for anything else, including an adjustment beyond what −1 and +1 can reach.
 */
export function logActionDelta(action: string | undefined): number | null {
  const match = action?.match(/^log(?:([+-])([1-9]\d*))?$/);
  if (!match) return null;
  const delta = match[1] ? Number(`${match[1]}${match[2]}`) : 0;
  return Math.abs(delta) <= MAX_REPS_ADJUST ? delta : null;
}

// The frame identity stays fixed when ActivityKit supplies an updated deadline for Log.
function logTicketIdentity(ticket: string) {
  const [format, process, generation, , digest] = ticket.split(".");
  return [format, process, generation, digest].join(".");
}

export type FramePublisher = ReturnType<typeof framePublisher>;

/**
 * Mints and checks the tickets that surfaces put on their buttons. Keep one per process and share
 * it between surfaces, so that a set logged from one surface is never logged again from another,
 * and so that a surface gets tickets without an ActivityKit handle. A ticket depends only on the
 * process, the frame's generation, its rest deadline and the digest of its binding, so every
 * surface showing the same frame shows the same ticket. Every surface must be given the same
 * sequence of frames: a surface that sets a different one replaces the frame for all of them.
 */
export function framePublisher() {
  const epoch = newId(); // A tap from a former process must never authorize a new frame.
  let current: ActivityFrame | null = null;
  let signature: string | undefined;
  let generation = 0;
  let published = "";
  let applied = "";
  let currentDigest = "";
  // The shown frame whose adjustment the app took into its draft: its activity no longer shows
  // what Log would record, until the next frame (the draft's) is shown.
  let carried: number | null = null;
  let publishedGeneration = -1;
  const shownRestTickets = new Set<string>();
  return {
    /** Makes the frame current. Its generation changes whenever what the frame shows does. */
    set(frame: ActivityFrame | null) {
      current = frame;
      const next = JSON.stringify(
        frame && [frame.workoutId, frame.selection, frame.binding, frame.display],
      );
      if (next !== signature) generation++;
      signature = next;
      return generation;
    },
    generation: () => generation,
    /** The ticket for a frame of this generation, or none once a newer frame has replaced it. */
    async ticket(frame: ActivityFrame, scheduled: number) {
      const digest = frame.binding
        ? await digestStringAsync(CryptoDigestAlgorithm.SHA256, frame.binding)
        : "-";
      if (scheduled !== generation) return;
      return {
        token: ["leve1", epoch, scheduled, frame.display.restEnd, digest].join("."),
        digest,
      };
    },
    /** Records that a surface now shows this frame's ticket. */
    shown(frame: ActivityFrame, ticket: { token: string; digest: string }, scheduled: number) {
      // A surface that finishes late never takes back a newer frame another surface shows.
      if (scheduled < publishedGeneration) return;
      const { token, digest } = ticket;
      if (publishedGeneration !== scheduled) {
        const wasResting = Number(published.split(".")[3]) > 0;
        if (digest !== currentDigest || !wasResting) shownRestTickets.clear();
        // Native Skip can expose Log from any frame that was visible during this rest.
        if (frame.display.restEnd && digest !== "-") shownRestTickets.add(logTicketIdentity(token));
      }
      published = token;
      publishedGeneration = scheduled;
      currentDigest = digest;
    },
    /**
     * Forgets the shown ticket, when a surface stops showing a workout. Keeps it while some
     * surface already shows the current frame.
     */
    clear() {
      if (publishedGeneration !== generation) published = "";
    },
    /** Applies a button's `<ticket>:<action>` target if it still matches what is shown. */
    interact(target: string) {
      if (!current || publishedGeneration !== generation || !current.display.interactive)
        return false;
      const [ticket, action, ...rest] = target.split(":");
      const delta = logActionDelta(action);
      if (delta === null || rest.length || !ticket || !current.display.canLog) return false;
      if (delta !== 0 && current.display.reps === null) return false;
      const parts = ticket.split(".");
      const [format, process, , deadline, digest] = parts;
      if (parts.length !== 5 || format !== "leve1") return false;
      const now = Date.now();
      const { restKey, restEnd } = current.display;
      const activeDeadline = (restKey ? readLiveActivityRest(restKey)?.end : undefined) ?? restEnd;
      if (activeDeadline > now) return false;
      const identity = logTicketIdentity(ticket);
      const restoredLog =
        process !== epoch && digest === currentDigest && digest !== "-" && Number(deadline) <= now;
      if (
        identity !== logTicketIdentity(published) &&
        !shownRestTickets.has(identity) &&
        !restoredLog
      )
        return false;
      if (applied === currentDigest) return true;
      if (carried === publishedGeneration) return false;
      // Log only what the activity shows now: a tap drawn before a later −1 or +1 carries a
      // different adjustment. A set without reps has none, as the widget extension reads it.
      const shownDelta =
        current.display.reps === null ? 0 : (readLiveActivityReps(currentDigest) ?? 0);
      if (delta !== shownDelta) return false;
      const success = current.act("log", delta) === true;
      if (success) {
        applied = currentDigest;
        // Logged: the adjustment is spent, so opening Leve doesn't type it into the set again.
        if (delta !== 0) clearLiveActivityReps(currentDigest);
      }
      return success;
    },
    /**
     * Moves a reps adjustment left on the shown frame's activity into the app's draft for the set,
     * then clears it from the activity, which shows the draft's value from the next frame on.
     */
    keepReps() {
      if (!current || publishedGeneration !== generation || currentDigest === "-") return false;
      if (applied === currentDigest) return false;
      const delta = readLiveActivityReps(currentDigest);
      if (!delta || current.keepReps?.(delta) !== true) return false;
      clearLiveActivityReps(currentDigest);
      carried = publishedGeneration;
      return true;
    },
  };
}

// The Live Activity surface. Serialize native operations. A queued tap must still belong to the
// same activity and exact displayed set/rest when it reaches the workout. Never resurrect a
// user-dismissed activity.
export function workoutSession(
  factory: Factory,
  scheme: string,
  memory: ActivityMemory,
  frames: FramePublisher = framePublisher(),
) {
  const activeUrl = `${scheme}:///workout/active`;
  const finishUrl = `${scheme}:///workout/finish`;
  let seen: number | undefined;
  let owner: string | undefined;
  let handle: WorkoutActivity | undefined;
  let cleanStart = true;
  let work = Promise.resolve();
  return {
    publish(frame: ActivityFrame | null, retry = false) {
      const scheduled = frames.set(frame);
      if (scheduled === seen && !retry) return work;
      seen = scheduled;
      work = work
        .then(async () => {
          if (scheduled !== frames.generation()) return;
          if (cleanStart) {
            const existing = factory.getInstances();
            // Reuse a surviving surface even when iOS relaunched Leve in the background,
            // where ActivityKit can update an activity but may refuse to start one.
            // Any other activity ends below.
            handle = frame ? existing[0] : undefined;
            // A workout that already had an activity, now gone, was dismissed: keep it hidden
            // across launches. One that never had one (begun before this launch) gets one now.
            owner =
              frame && (handle || memory.shown() === frame.workoutId) ? frame.workoutId : undefined;
            if (owner) memory.remember(owner);
            cleanStart = false;
          }
          if (owner !== frame?.workoutId) {
            if (handle) {
              const shown = factory.getInstances().some((a) => a.getId() === handle?.getId());
              // Ended even when the lookup misses it: ending a dismissed activity changes nothing.
              try {
                await handle.end("immediate");
                // Ended by Leve, not dismissed. A dismissed workout's memory stays.
                if (shown) memory.forget();
              } catch {
                // Already gone.
              }
            }
            handle = undefined;
            owner = undefined;
            frames.clear();
          }
          // Leve keeps one activity, for the workout it shows. Check that against what iOS shows:
          // the workout takes back an activity Leve lost track of, and any other activity ends.
          // Otherwise a finished workout could leave its activity on the Lock Screen until iOS
          // ended Leve, opening the app onto no workout.
          const live = factory.getInstances();
          if (
            frame &&
            owner === frame.workoutId &&
            !live.some((a) => a.getId() === handle?.getId())
          )
            handle = live[0];
          const strays = live.filter((a) => a.getId() !== handle?.getId());
          for (const stray of strays) await stray.end("immediate");
          // Ended by Leve, not dismissed: a later launch may show the workout again.
          if (!frame && strays.length > 0) memory.forget();
          if (!frame || scheduled !== frames.generation()) return;
          const ticket = await frames.ticket(frame, scheduled);
          if (!ticket || scheduled !== frames.generation()) return;
          const props = {
            ...frame.display,
            token: ticket.token,
            openUrl: frame.display.finish ? finishUrl : activeUrl,
          };
          const stale = props.restEnd ? new Date(props.restEnd) : undefined;
          if (!owner) {
            handle = factory.start(props, activeUrl, stale);
            owner = frame.workoutId;
            memory.remember(owner);
          } else if (handle && factory.getInstances().some((a) => a.getId() === handle?.getId())) {
            await handle.update(props, stale);
          } else {
            handle = undefined;
            return;
          }
          frames.shown(frame, ticket, scheduled);
        })
        .catch(() => {
          // Disabled activities and a background start are normal. Retry on foreground or change.
        });
      return work;
    },
    async adoptExisting(frame: ActivityFrame, source: string) {
      const existing = factory.getInstances().find((activity) => activity.getId() === source);
      if (!existing) return false;
      const scheduled = frames.set(frame);
      const ticket = await frames.ticket(frame, scheduled);
      if (!ticket || scheduled !== frames.generation()) return false;
      handle = existing;
      owner = frame.workoutId;
      cleanStart = false;
      // Bind a fresh local frame for validation without replacing the live countdown.
      frames.shown(frame, ticket, scheduled);
      return true;
    },
    interact(source: string, target: string) {
      return source === handle?.getId() && frames.interact(target);
    },
    keepReps: () => frames.keepReps(),
  };
}
