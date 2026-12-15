import { act, createElement, useState } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RestSlab } from "../src/ui/live/dock.tsx";

// The rest panel's drain fill against the wall clock. Animations don't run in Node, so a shared
// value records what it was set to, an animation is where it is headed and for how long, and the
// ticker is driven by hand.
type Timing = { to: number; ms: number };
const state = vi.hoisted(() => ({
  now: 0,
  shared: [] as (number | { to: number; ms: number })[][],
}));

vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  View: "View",
  Text: "Text",
  Platform: { OS: "ios" },
  PanResponder: { create: (config: object) => ({ panHandlers: config }) },
  StyleSheet: { create: (s: object) => s, absoluteFill: {} },
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Line: "Line" }));
vi.mock("react-native-reanimated", () => ({
  default: { View: "View", Text: "Text" },
  useSharedValue: (initial: number) =>
    useState(() => {
      const writes: (number | Timing)[] = [];
      state.shared.push(writes);
      return {
        get value() {
          return initial;
        },
        set value(next: number | Timing) {
          writes.push(next);
        },
      };
    })[0],
  useAnimatedStyle: () => ({}),
  withTiming: (to: number, config: { duration: number }): Timing => ({ to, ms: config.duration }),
  Easing: { linear: (n: number) => n, bezier: () => (n: number) => n },
  ReduceMotion: { Never: "never" },
}));
vi.mock("../src/ui/motion.ts", () => ({ layout: {}, layoutDuration: 220, easeOut: {} }));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/icons.tsx", () => ({ EditIcon: "Icon" }));
vi.mock("../src/ui/use-ticker.ts", async (original) => ({
  ...(await original<typeof import("../src/ui/use-ticker.ts")>()),
  useTicker: () => state.now,
}));

let screen: ReactTestRenderer | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  state.shared.length = 0;
  at(0);
});

afterEach(() => {
  act(() => screen?.unmount());
  screen = undefined;
  vi.useRealTimers();
});

const rest = { endsAt: 150_000, totalSeconds: 150 };
const panel = () =>
  createElement(RestSlab, { rest, onTime: () => {}, onAdjust: () => {}, onSkip: () => {} });

/** Sets the wall clock and the ticker's last reading to `ms`. */
function at(ms: number) {
  vi.setSystemTime(ms);
  state.now = ms;
}

/** A tick at `ms`: the ticker reads the wall clock and the panel draws again. */
function tick(ms: number) {
  at(ms);
  act(() => screen?.update(panel()));
}

/** What the panel wrote to its drain fill (the shared value made after the clock's size). */
const fill = () => state.shared[1] ?? [];

describe("rest drain fill", () => {
  it("drains from full over the whole rest", () => {
    act(() => {
      screen = create(panel());
    });
    expect(fill()).toEqual([1, { to: 0, ms: 150_000 }]);
  });

  it("catches up with the countdown on the next tick after the phone slept", () => {
    act(() => {
      screen = create(panel());
    });
    fill().length = 0;
    // Two minutes asleep: the animation clock stood still, so the drain still showed about the
    // whole rest. The first tick after waking shows the 30 seconds left and drains over those.
    tick(120_000);
    expect(fill()).toEqual([30 / 150, { to: 0, ms: 30_000 }]);
  });

  it("keeps the fill on the wall clock on every tick of the same rest", () => {
    act(() => {
      screen = create(panel());
    });
    fill().length = 0;
    tick(1_000);
    tick(149_000);
    expect(fill()).toEqual([149 / 150, { to: 0, ms: 149_000 }, 1 / 150, { to: 0, ms: 1_000 }]);
  });
});
