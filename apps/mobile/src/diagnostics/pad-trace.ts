/**
 * Where the live workout's number pad loses a key. A trace follows each finger that lands on the
 * pad while it is open through three stages: iOS saw it (a native recorder, modules/leve-touch-trace,
 * that keeps only touches on the pad's own view), the pad received it in JavaScript (on a key, or
 * between keys), and what the key then did. One event goes to the sink when the pad closes. No
 * build sets a sink today: the trace went to PostHog, which Leve no longer uses, and Sentry gets
 * crash reports, not usage events. Without one every call returns at once and the recorder never
 * starts. To look into lost keys again, set a sink for that build (setPadTraceSink).
 *
 * It carries which key each touch pressed, whether it typed, and where on the pad it landed, never
 * the exercise or the set. The keys in order spell what was typed, as the screen recording of these
 * builds shows it too.
 */

/** The event name a sink sends the trace under. */
export const padTraceEvent = "number pad trace";

/** What a key did with a press. */
export type KeyOutcome = "typed" | "refused" | "no field" | "no set" | "timer running";

/** A touch as iOS recorded it: window points, and milliseconds on the touches' clock. */
export interface NativeTouch {
  t: number;
  x: number;
  y: number;
  up?: number;
  cancelled?: boolean;
}

/** What the native recorder handed back. */
export interface NativeRecording {
  touches: NativeTouch[];
  /** It stopped keeping touches at its limit. */
  truncated: boolean;
}

export interface PadTraceSink {
  /** Starts the native recorder from nothing, for the pad's view (its React tag, if known). */
  start(padTag: number | undefined): void;
  /** Stops it and hands back what it recorded, or null when it never ran. */
  stop(): Promise<unknown>;
  send(properties: PadTraceProperties): void;
  /** The clock event timestamps use, to tell how late a touch reached JavaScript. */
  now(): number;
}

interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A touch the pad received in JavaScript. */
interface PadTouch {
  id: number;
  /** When the touch landed, by the event's timestamp. */
  ts: number;
  x: number;
  y: number;
  /** How long after landing it reached JavaScript. */
  lag: number;
  key: string | null;
  outcome: KeyOutcome | null;
}

interface Pressed {
  event: object;
  key: string;
  /** The fingers on the key itself, or null when the event doesn't say. */
  ids: number[] | null;
  outcome: KeyOutcome | null;
  /** When the key's handler began, before it did its work. */
  at: number;
}

interface Session {
  pad: string;
  /** Every field the pad typed into while open (Next moves it on). */
  metrics: string[];
  openedAt: number;
  frame: Frame | null;
  touches: PadTouch[];
  /** The key pressed by the event being dispatched now, until the event reaches the pad. */
  pressed: Pressed | null;
  /** When the first touch past the limit landed: later ones went unkept on both sides. */
  cutAt: number | null;
  /** When the pad closed, on the touches' clock: later touches belong to no pad. */
  closedAt: number | null;
}

/** What one finger came to, in the order the fingers landed. */
export type TracedTouch = {
  /** Milliseconds after the first touch of the trace. */
  t: number;
  /** "key": reached a key; "gap": reached the pad between keys; "lost": iOS saw it, JS never did. */
  reached: "key" | "gap" | "lost";
  key?: string;
  outcome?: KeyOutcome;
  /** How long it took to reach JavaScript. */
  lag?: number;
  /** How long the finger stayed down. */
  held?: number;
  cancelled?: true;
  /** Where it landed, in points from the pad's top left corner. */
  x: number;
  y: number;
};

export type PadTraceProperties = {
  pad: string;
  metric: string;
  open_ms: number;
  /** Whether the native recorder ran; without it, lost touches can't be told. */
  native: boolean;
  /** A limit cut the trace short: later touches are left out. */
  truncated: boolean;
  touches_ios: number;
  touches_js: number;
  on_key: number;
  in_gap: number;
  lost: number;
  typed: number;
  refused: number;
  /** A key press that found nothing to type into, or a field it couldn't type. */
  ignored: number;
  lag_max_ms: number | null;
  touches: TracedTouch[];
};

/** Bounds one event, for a pad left open through a whole workout. */
const MAX_TOUCHES = 120;

let sink: PadTraceSink | null = null;
let session: Session | null = null;

/** Turns the trace on (diagnostics builds) or off. */
export function setPadTraceSink(next: PadTraceSink | null) {
  sink = next;
  session = null;
}

export const padTrace = {
  /** Whether a pad's touches are being followed now. */
  get on() {
    return session !== null;
  },

  /** The pad appeared; `padTag` is its native view's, for the recorder. */
  open(pad: string, metric: string, padTag?: number) {
    if (!sink) return;
    if (session) padTrace.close();
    session = {
      pad,
      metrics: [metric],
      openedAt: Date.now(),
      frame: null,
      touches: [],
      pressed: null,
      cutAt: null,
      closedAt: null,
    };
    sink.start(padTag);
  },

  /** Where the pad is in the window, as measured. */
  frame(x: number, y: number, width: number, height: number) {
    if (session) session.frame = { x, y, width, height };
  },

  /** The pad now types into another kind of field (Next moved it on). */
  field(metric: string) {
    if (session && !session.metrics.includes(metric)) session.metrics.push(metric);
  },

  /** A key was pressed by this touch event, before its handler runs. */
  key(key: string, event: unknown) {
    if (!session || !sink) return;
    const target = event && typeof event === "object" ? event : null;
    session.pressed = target
      ? { event: target, key, ids: pressedIds(target), outcome: null, at: sink.now() }
      : // No event (VoiceOver, or a test): the next touch to reach the pad gets nothing from it.
        null;
  },

  /** What the key just pressed did. */
  outcome(outcome: KeyOutcome) {
    if (session?.pressed && session.pressed.outcome === null) session.pressed.outcome = outcome;
  },

  /** A touch event reached the pad (on a key, which runs first, or between keys). */
  touch(event: unknown) {
    const current = session;
    if (!current || !sink) return;
    const native = nativeOf(event);
    if (!native) return;
    const pressed = current.pressed?.event === event ? current.pressed : null;
    current.pressed = null;
    const now = sink.now();
    // Only the fingers on the view that received the event: a finger landing elsewhere at the same
    // moment comes along in changedTouches.
    const here = native.targetTouches
      ? new Set(native.targetTouches.map((touch) => Number(touch.identifier)))
      : null;
    for (const touch of native.changedTouches ?? []) {
      const id = Number(touch.identifier);
      const ts = Number(touch.timestamp);
      if (here && !here.has(id)) continue;
      const mine =
        pressed && (pressed.ids ? pressed.ids.includes(id) : native.changedTouches?.length === 1)
          ? pressed
          : null;
      // A touch landing on two keys at once reaches the pad once per key.
      const seen = current.touches.find((one) => one.id === id && one.ts === ts);
      if (seen) {
        if (mine && seen.key === null) {
          seen.key = mine.key;
          seen.outcome = mine.outcome;
          seen.lag = Math.max(0, mine.at - ts);
        }
        continue;
      }
      if (current.cutAt !== null && ts >= current.cutAt) continue;
      if (current.touches.length >= MAX_TOUCHES) {
        current.cutAt = ts;
        continue;
      }
      current.touches.push({
        id,
        ts,
        x: Number(touch.pageX),
        y: Number(touch.pageY),
        // For a key, when its handler began: what the key did afterwards is not lateness.
        lag: Math.max(0, (mine ? mine.at : now) - ts),
        key: mine ? mine.key : null,
        outcome: mine ? mine.outcome : null,
      });
    }
  },

  /** The pad went away: send what it saw. */
  close() {
    const current = session;
    const out = sink;
    session = null;
    if (!current || !out) return;
    current.closedAt = out.now();
    const openMs = Date.now() - current.openedAt;
    void out
      .stop()
      .catch(() => null)
      .then((raw) => out.send(traceProperties(current, readNative(raw), openMs)))
      .catch(() => {});
  },
};

interface TouchLike {
  identifier?: unknown;
  timestamp?: unknown;
  pageX?: unknown;
  pageY?: unknown;
}

function nativeOf(event: unknown) {
  if (!event || typeof event !== "object") return null;
  const native = (event as { nativeEvent?: unknown }).nativeEvent;
  if (!native || typeof native !== "object") return null;
  return native as { changedTouches?: TouchLike[]; targetTouches?: TouchLike[] };
}

/** The fingers that just landed on the key itself (iOS sends each key its own targetTouches). */
function pressedIds(event: object): number[] | null {
  const native = nativeOf(event);
  if (!native?.targetTouches || !native.changedTouches) return null;
  const onKey = new Set(native.targetTouches.map((touch) => Number(touch.identifier)));
  return native.changedTouches
    .map((touch) => Number(touch.identifier))
    .filter((id) => onKey.has(id));
}

/** What the recorder returned, keeping only well-formed touches; null when it never ran. */
export function readNative(raw: unknown): NativeRecording | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { touches, truncated } = raw as Record<string, unknown>;
  if (!Array.isArray(touches)) return null;
  return {
    truncated: truncated === true,
    touches: touches.flatMap((item) => {
      if (typeof item !== "object" || item === null) return [];
      const { t, x, y, up, cancelled } = item as Record<string, unknown>;
      if (![t, x, y].every((n) => typeof n === "number" && Number.isFinite(n))) return [];
      return [
        {
          t: t as number,
          x: x as number,
          y: y as number,
          ...(typeof up === "number" && Number.isFinite(up) ? { up } : {}),
          ...(cancelled === true ? { cancelled: true } : {}),
        },
      ];
    }),
  };
}

/** Points a touch may differ by between iOS and React Native (rounding). */
const SAME_PLACE = 2;
/** Milliseconds a touch's time may differ by between iOS and React Native (rounding). */
const SAME_TIME = 1;

/**
 * Pairs each touch iOS recorded on the pad with the one JavaScript received, by the time and place
 * both give it, and says what became of each finger.
 */
export function traceProperties(
  current: Pick<Session, "pad" | "metrics" | "frame" | "touches" | "cutAt" | "closedAt">,
  recorded: NativeRecording | null,
  openMs: number,
): PadTraceProperties {
  const frame = current.frame;
  const onPad = (x: number, y: number) =>
    !frame ||
    (x >= frame.x - SAME_PLACE &&
      x <= frame.x + frame.width + SAME_PLACE &&
      y >= frame.y - SAME_PLACE &&
      y <= frame.y + frame.height + SAME_PLACE);
  // Past JavaScript's limit, or after the pad closed (its touches then reach no pad), iOS touches
  // have nothing to pair with and would read as lost.
  const until = Math.min(current.cutAt ?? Infinity, current.closedAt ?? Infinity);
  const ios = (recorded?.touches ?? [])
    .filter((touch) => onPad(touch.x, touch.y) && touch.t < until)
    .sort((a, b) => a.t - b.t);
  // A finger landing elsewhere in the same moment as one on the pad comes with its event.
  const js = current.touches.filter((touch) => onPad(touch.x, touch.y)).sort((a, b) => a.ts - b.ts);
  const pairs = new Map<NativeTouch, PadTouch>();
  const samePlace = (native: NativeTouch, touch: PadTouch) =>
    Math.abs(touch.x - native.x) <= SAME_PLACE && Math.abs(touch.y - native.y) <= SAME_PLACE;
  const pair = (same: (native: NativeTouch, touch: PadTouch) => boolean) => {
    const taken = new Set(pairs.values());
    for (const native of ios) {
      if (pairs.has(native)) continue;
      const match = js.find((touch) => !taken.has(touch) && same(native, touch));
      if (match) {
        pairs.set(native, match);
        taken.add(match);
      }
    }
  };
  // Both sides carry the touch's own time, so a lost touch can't take a later one's place.
  pair((native, touch) => Math.abs(touch.ts - native.t) <= SAME_TIME && samePlace(native, touch));
  // Should the clocks ever disagree, place and order alone.
  if (pairs.size === 0) pair(samePlace);
  const paired = new Set(pairs.values());
  const rows: (TracedTouch & { at: number })[] = [];
  const relative = (x: number, y: number) => ({
    x: Math.round(x - (frame?.x ?? 0)),
    y: Math.round(y - (frame?.y ?? 0)),
  });
  const fromJs = (touch: PadTouch) => ({
    reached: touch.key === null ? ("gap" as const) : ("key" as const),
    ...(touch.key !== null ? { key: touch.key } : {}),
    ...(touch.outcome !== null ? { outcome: touch.outcome } : {}),
    lag: Math.round(touch.lag),
  });
  for (const native of ios) {
    const match = pairs.get(native);
    rows.push({
      at: native.t,
      t: 0,
      ...(match ? fromJs(match) : { reached: "lost" as const }),
      ...(native.up !== undefined ? { held: Math.round(native.up - native.t) } : {}),
      ...(native.cancelled ? { cancelled: true as const } : {}),
      ...relative(native.x, native.y),
    });
  }
  // Without the recorder, or for a touch it missed, what JavaScript received still counts.
  for (const touch of js) {
    if (paired.has(touch)) continue;
    rows.push({ at: touch.ts, t: 0, ...fromJs(touch), ...relative(touch.x, touch.y) });
  }
  rows.sort((a, b) => a.at - b.at);
  const first = rows[0]?.at ?? 0;
  const touches = rows.slice(0, MAX_TOUCHES).map(({ at, ...row }) => ({
    ...row,
    t: Math.round(at - first),
  }));
  const count = (test: (row: TracedTouch) => boolean) => rows.filter(test).length;
  const lags = js.map((touch) => touch.lag);
  return {
    pad: current.pad,
    metric: current.metrics.join(","),
    open_ms: openMs,
    native: recorded !== null,
    truncated: (recorded?.truncated ?? false) || current.cutAt !== null,
    touches_ios: ios.length,
    touches_js: js.length,
    on_key: count((row) => row.reached === "key"),
    in_gap: count((row) => row.reached === "gap"),
    lost: count((row) => row.reached === "lost"),
    typed: count((row) => row.outcome === "typed"),
    refused: count((row) => row.outcome === "refused"),
    ignored: count(
      (row) =>
        row.outcome === "no field" || row.outcome === "no set" || row.outcome === "timer running",
    ),
    lag_max_ms: lags.length ? Math.round(Math.max(...lags)) : null,
    touches,
  };
}
