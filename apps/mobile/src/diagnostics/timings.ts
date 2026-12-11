/**
 * Lock Screen tap timings that iOS kept in the App Group (LeveActivityTiming in the expo-widgets
 * patch). The widget extension and a tap that ran while Leve's JavaScript slept record there; the
 * app sends them on once it runs. Each carries a fixed stage name and a duration, never a ticket,
 * a workout or a set's values.
 */
export interface ActivityTiming {
  stage: string;
  ms: number;
  /** When the stage finished, in milliseconds since 1970. */
  at: number;
}

/** The event name in PostHog. */
export const timingEvent = "live activity timing";

/** Keeps the well-formed records from what the native module returned. */
export function readTimings(raw: unknown): ActivityTiming[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const { stage, ms, at } = item as Record<string, unknown>;
    if (typeof stage !== "string" || !stage || stage.length > 64) return [];
    if (typeof ms !== "number" || !Number.isFinite(ms)) return [];
    if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return [];
    return [{ stage, ms, at }];
  });
}

type Capture = (
  event: string,
  properties: { stage: string; ms: number },
  options: { timestamp: Date },
) => void;

/** Sends each timing as its own event, at the time it was recorded rather than when it is sent. */
export function sendTimings(raw: unknown, capture: Capture) {
  for (const { stage, ms, at } of readTimings(raw)) {
    capture(timingEvent, { stage, ms: Math.round(ms * 10) / 10 }, { timestamp: new Date(at) });
  }
}

interface CapturedEvent {
  properties?: Record<string, unknown>;
}

/**
 * Cuts the query and fragment off every address an event carries (`url` on Application Opened,
 * `$current_url`): a pairing link opened from outside brings its one-time code there.
 */
export function withoutUrlQueries<Event extends CapturedEvent>(event: Event): Event {
  const properties = event.properties;
  if (!properties) return event;
  let changed = false;
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (typeof value === "string" && /url$/i.test(key) && /[?#]/.test(value)) {
      kept[key] = value.replace(/[?#].*$/s, "");
      changed = true;
    } else kept[key] = value;
  }
  return changed ? { ...event, properties: kept } : event;
}

/**
 * A screen's route pattern, such as /workout/[id]: the screen without the workout, exercise or
 * routine it shows. Groups such as (tabs) are left out, so the first tab is /.
 */
export function screenName(segments: readonly string[]) {
  return `/${segments.filter((segment) => !/^\(.*\)$/.test(segment)).join("/")}`;
}
