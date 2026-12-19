import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type NativeTouch,
  type PadTraceProperties,
  padTrace,
  readNative,
  setPadTraceSink,
} from "../src/diagnostics/pad-trace.ts";

// The live workout pad's diagnostics trace: which fingers iOS saw, which reached the pad in
// JavaScript, on which key, and what that key did.

/** The pad as measured in the window: 390 points wide, from y 500. */
const FRAME = [0, 500, 390, 240] as const;

interface Touch {
  identifier: number;
  timestamp: number;
  pageX: number;
  pageY: number;
}
const touch = (identifier: number, timestamp: number, pageX: number, pageY: number): Touch => ({
  identifier,
  timestamp,
  pageX,
  pageY,
});
/** A touch event as React Native gives it to one view: `onKey` are the fingers on that view. */
const event = (changed: Touch[], onKey: Touch[] = changed) => ({
  nativeEvent: { changedTouches: changed, targetTouches: onKey, touches: changed },
});

function traced(recorded: NativeTouch[] | null, now = 1300) {
  const sent: PadTraceProperties[] = [];
  const start = vi.fn();
  setPadTraceSink({
    start,
    stop: () => Promise.resolve(recorded),
    send: (properties) => sent.push(properties),
    now: () => now,
  });
  /** Closes the pad and waits for its event. */
  const close = async () => {
    padTrace.close();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    return sent[0] as PadTraceProperties;
  };
  return { sent, start, close };
}

/** A key pressed by a touch event, which then bubbles up to the pad, as on an iPhone. */
function press(key: string, touchEvent: object, outcome: "typed" | "refused" = "typed") {
  padTrace.key(key, touchEvent);
  padTrace.outcome(outcome);
  padTrace.touch(touchEvent);
}

afterEach(() => setPadTraceSink(null));

describe("the number pad trace", () => {
  it("records and sends nothing in a build without diagnostics", async () => {
    setPadTraceSink(null);
    padTrace.open("set", "weight");
    expect(padTrace.on).toBe(false);
    padTrace.key("1", event([touch(1, 1000, 50, 520)]));
    padTrace.touch(event([touch(1, 1000, 50, 520)]));
    padTrace.close();
    // A sink set later sees nothing of it.
    const { sent } = traced([]);
    await Promise.resolve();
    expect(sent).toHaveLength(0);
  });

  it("tells a key, a touch between keys and a touch that never reached JavaScript apart", async () => {
    const { start, close } = traced([
      { t: 1000, x: 50, y: 520, up: 1080 },
      { t: 1100, x: 97.4, y: 520.2, up: 1150 },
      // iOS saw this finger on the pad; JavaScript never got it.
      { t: 1200, x: 150, y: 580, up: 1260 },
      // Off the pad, so not the pad's business.
      { t: 1250, x: 10, y: 100 },
    ]);
    padTrace.open("set", "weight");
    expect(start).toHaveBeenCalledTimes(1);
    padTrace.frame(...FRAME);
    press("1", event([touch(1, 1000, 50, 520)]));
    // Between keys: no key ran, so the event reaches the pad on its own.
    padTrace.touch(event([touch(2, 1100, 97, 520)]));
    const trace = await close();
    expect(trace).toMatchObject({
      pad: "set",
      metric: "weight",
      native: true,
      touches_ios: 3,
      touches_js: 2,
      on_key: 1,
      in_gap: 1,
      lost: 1,
      typed: 1,
      refused: 0,
      lag_max_ms: 300,
    });
    expect(trace.touches).toEqual([
      { t: 0, reached: "key", key: "1", outcome: "typed", lag: 300, held: 80, x: 50, y: 20 },
      { t: 100, reached: "gap", lag: 200, held: 50, x: 97, y: 20 },
      { t: 200, reached: "lost", held: 60, x: 150, y: 80 },
    ]);
  });

  it("gives each of two fingers landing together its own key", async () => {
    const { close } = traced(null);
    padTrace.open("set", "weight");
    padTrace.frame(...FRAME);
    const one = touch(1, 1000, 50, 520);
    const two = touch(2, 1000, 150, 520);
    // iOS sends each key the event, with both fingers changed and its own finger on it.
    press("1", event([one, two], [one]));
    press("2", event([one, two], [two]), "refused");
    const trace = await close();
    expect(trace).toMatchObject({ touches_js: 2, on_key: 2, in_gap: 0, typed: 1, refused: 1 });
    expect(trace.touches.map(({ key, outcome }) => [key, outcome])).toEqual([
      ["1", "typed"],
      ["2", "refused"],
    ]);
  });

  it("still sends what JavaScript received when the build has no recorder", async () => {
    const { close } = traced(null);
    padTrace.open("effort", "reps");
    padTrace.frame(...FRAME);
    press("5", event([touch(1, 1000, 50, 520)]));
    const trace = await close();
    expect(trace).toMatchObject({ pad: "effort", native: false, touches_ios: 0, lost: 0 });
    expect(trace.touches).toEqual([
      { t: 0, reached: "key", key: "5", outcome: "typed", lag: 300, x: 50, y: 20 },
    ]);
  });

  it("names every field the pad typed into while it stayed open", async () => {
    const { close } = traced([]);
    padTrace.open("set", "weight");
    padTrace.field("reps");
    padTrace.field("weight");
    expect((await close()).metric).toBe("weight,reps");
  });

  it("keeps only well-formed records from the recorder", () => {
    expect(
      readNative([
        { t: 1, x: 2, y: 3, up: 4, cancelled: true },
        { t: 1, x: "2", y: 3 },
        { t: Number.NaN, x: 2, y: 3 },
        null,
        { t: 5, x: 6, y: 7, up: "later" },
      ]),
    ).toEqual([
      { t: 1, x: 2, y: 3, up: 4, cancelled: true },
      { t: 5, x: 6, y: 7 },
    ]);
    expect(readNative("nothing")).toEqual([]);
  });
});
