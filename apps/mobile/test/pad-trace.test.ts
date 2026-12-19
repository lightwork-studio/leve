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

/** A sink like the TestFlight build's; `recorded` null is a build without the recorder. */
function traced(recorded: NativeTouch[] | null, { now = 1300, truncated = false } = {}) {
  const sent: PadTraceProperties[] = [];
  const start = vi.fn();
  setPadTraceSink({
    start,
    stop: () => Promise.resolve(recorded && { touches: recorded, truncated }),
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
    padTrace.open("set", "weight", 42);
    // The recorder keeps the touches on the pad's own view.
    expect(start).toHaveBeenCalledWith(42);
    padTrace.frame(...FRAME);
    press("1", event([touch(1, 1000, 50, 520)]));
    // Between keys: no key ran, so the event reaches the pad on its own.
    padTrace.touch(event([touch(2, 1100, 97, 520)]));
    const trace = await close();
    expect(trace).toMatchObject({
      pad: "set",
      metric: "weight",
      native: true,
      truncated: false,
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

  it("doesn't credit a lost touch with a later one on the same spot", async () => {
    const { close } = traced([
      { t: 1000, x: 50, y: 520 },
      { t: 1200, x: 50.5, y: 520 },
    ]);
    padTrace.open("set", "weight");
    padTrace.frame(...FRAME);
    // The first "1" never reached JavaScript; the second did.
    press("1", event([touch(2, 1200, 50, 520)]));
    const trace = await close();
    expect(trace.touches.map(({ t, reached }) => [t, reached])).toEqual([
      [0, "lost"],
      [200, "key"],
    ]);
  });

  it("leaves out a finger that landed off the pad in the same moment", async () => {
    const { close } = traced([{ t: 1000, x: 50, y: 520 }]);
    padTrace.open("set", "weight");
    // Even before the pad's place is known.
    const onPad = touch(1, 1000, 50, 520);
    // The other thumb, on Done typing above the pad, changed in the same event.
    press("1", event([onPad, touch(2, 1000, 300, 460)], [onPad]));
    const trace = await close();
    expect(trace).toMatchObject({ touches_js: 1, on_key: 1, in_gap: 0, lost: 0 });
  });

  it("counts nothing as lost past its limit, and says it stopped there", async () => {
    // A pad left open through a long workout: 130 taps, every one received.
    const taps = Array.from({ length: 130 }, (_, i) => touch(i, 1000 + i * 10, 20 + (i % 9), 520));
    const { close } = traced(
      taps.map(({ timestamp, pageX, pageY }) => ({ t: timestamp, x: pageX, y: pageY })),
      { now: 5000 },
    );
    padTrace.open("set", "weight");
    padTrace.frame(...FRAME);
    for (const tap of taps) press("1", event([tap]));
    const trace = await close();
    expect(trace).toMatchObject({ truncated: true, touches_js: 120, lost: 0, on_key: 120 });
  });

  it("leaves out touches that landed after the pad closed", async () => {
    // A tap on the pad as it goes, which no pad was left to receive.
    const { close } = traced(
      [
        { t: 1000, x: 50, y: 520 },
        { t: 1400, x: 50, y: 520 },
      ],
      { now: 1300 },
    );
    padTrace.open("set", "weight");
    padTrace.frame(...FRAME);
    press("1", event([touch(1, 1000, 50, 520)]));
    expect(await close()).toMatchObject({ touches_ios: 1, lost: 0, on_key: 1 });
  });

  it("says when the recorder stopped keeping touches", async () => {
    const { close } = traced([], { truncated: true });
    padTrace.open("set", "weight");
    expect(await close()).toMatchObject({ native: true, truncated: true });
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
      readNative({
        touches: [
          { t: 1, x: 2, y: 3, up: 4, cancelled: true },
          { t: 1, x: "2", y: 3 },
          { t: Number.NaN, x: 2, y: 3 },
          null,
          { t: 5, x: 6, y: 7, up: "later" },
        ],
        truncated: "yes",
      }),
    ).toEqual({
      truncated: false,
      touches: [
        { t: 1, x: 2, y: 3, up: 4, cancelled: true },
        { t: 5, x: 6, y: 7 },
      ],
    });
    // A recorder that never ran.
    expect(readNative(null)).toBeNull();
    expect(readNative({ touches: "none" })).toBeNull();
  });
});
