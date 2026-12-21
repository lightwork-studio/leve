import { act, createElement as h, type ReactElement } from "react";
import { create, type ReactTestInstance } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import type { ExerciseHistory, WorkoutPoint, WorkoutRecord } from "../src/model/progress.ts";
import { type YearWrapped, yearWrapped } from "../src/model/year-wrapped.ts";

vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  View: "View",
  Text: "Text",
  Image: "Image",
  StyleSheet: { create: (s: object) => s, absoluteFill: {}, hairlineWidth: 0.5 },
}));
// Every move lands at once, as with reduced motion.
vi.mock("react-native-reanimated", () => ({
  default: { View: "AnimatedView" },
  Easing: { linear: null, out: () => null, quad: null, inOut: () => null, sin: null },
  useAnimatedStyle: (style: () => object) => style(),
  useReducedMotion: () => true,
  useSharedValue: (value: number) => ({ value }),
  withDelay: (_: number, value: number) => value,
  withRepeat: (value: number) => value,
  withSequence: (value: number) => value,
  withSpring: (value: number) => value,
  withTiming: (value: number) => value,
}));
vi.mock("../src/ui/motion.ts", () => ({ easeOut: null }));
vi.mock("react-native-svg", () => ({
  default: "Svg",
  Circle: "Circle",
  Defs: "Defs",
  LinearGradient: "LinearGradient",
  Polygon: "Polygon",
  RadialGradient: "RadialGradient",
  Rect: "Rect",
  Stop: "Stop",
}));
const player = vi.hoisted(() => ({
  loop: false,
  muted: false,
  play: vi.fn(),
  addListener: () => ({ remove: () => {} }),
}));
vi.mock("expo-video", () => ({
  useVideoPlayer: (_: unknown, setup: (p: typeof player) => void) => {
    setup(player);
    return player;
  },
  VideoView: "VideoView",
}));
vi.mock("../src/data/exercise-videos.ts", () => ({
  exerciseVideo: (id: string) => (id === "builtin:back-squat" ? 7 : null),
}));
vi.mock("../src/data/exercise-images.ts", () => ({ exerciseImage: () => 3 }));
vi.mock("../src/ui/muscle-figure.tsx", () => ({ MuscleFigure: "MuscleFigure" }));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));

const { wrappedSlides, bigNumber, percent, yearLeft } = await import(
  "../src/ui/wrapped/slides.tsx"
);

const at = (month: number, day: number, hour = 18) => new Date(2026, month, day, hour).getTime();
const point = (id: string, time: number): WorkoutPoint => ({
  id,
  time,
  minutes: 75,
  volumeKg: 6_000,
  reps: 120,
  sets: 18,
});
const session = (workoutId: string, time: number, oneRepMaxKg: number) =>
  ({
    workoutId,
    time,
    counted: 5,
    best: { oneRepMaxKg, heaviestKg: oneRepMaxKg - 10 },
  }) as unknown as ExerciseHistory["sessions"][number];

/** Ten weekly workouts through the autumn, squats getting stronger. */
function year(records: boolean): YearWrapped {
  const workouts = Array.from({ length: 10 }, (_, i) => point(`w${i}`, at(8, 7 + i * 7)));
  const squat = {
    exerciseId: "builtin:back-squat",
    name: "Back Squat",
    sessions: [...workouts].reverse().map((w, i) => session(w.id, w.time, 140 - i * 3)),
  } as unknown as ExerciseHistory;
  const held = new Map<string, WorkoutRecord[]>(
    records
      ? workouts.map((w) => [
          w.id,
          [{ exerciseId: squat.exerciseId, metric: "oneRepMax", value: 1, before: 0, setId: null }],
        ])
      : [],
  );
  const result = yearWrapped({
    year: 2026,
    now: at(11, 21, 12),
    workouts,
    exercises: [squat],
    records: held,
    titles: new Map(workouts.map((w) => [w.id, "Legs"])),
    lookup: () => ({ primaryMuscles: ["quadriceps"], secondaryMuscles: ["glutes"] }),
    firstWeekday: 1,
  });
  if (!result) throw new Error("No year");
  return result;
}

const context = {
  unit: "kg" as const,
  appearance: "dark" as const,
  close: vi.fn(),
  restart: vi.fn(),
};

function text(node: ReactTestInstance): string {
  return node
    .findAllByType("Text" as never)
    .flatMap((t) => t.children.filter((c): c is string => typeof c === "string"))
    .join(" ");
}

function rendered(element: ReactElement) {
  let root!: ReturnType<typeof create>;
  act(() => {
    root = create(element);
  });
  return root;
}

it("tells the year in slides, each drawing without trouble", () => {
  const slides = wrappedSlides(year(true), context);
  expect(slides.map((s) => s.key)).toEqual([
    "intro",
    "workouts",
    "days",
    "rhythm",
    "streak",
    "volume",
    "number1",
    "climb",
    "records",
    "months",
    "muscles",
    "repeat",
    "lifter",
    "summary",
  ]);
  for (const slide of slides) {
    const root = rendered(h("View", null, slide.render({ width: 390, height: 844 })));
    expect(text(root.root).length).toBeGreaterThan(0);
    act(() => root.unmount());
  }
});

// iOS and Android draw a gradient stop's colour as solid, whatever alpha it carries, which
// floods a slide with its glows. Transparency has to go through stopOpacity.
it("gives every gradient stop an opaque colour, with the glows faint through their opacity", () => {
  let glowing = 0;
  for (const slide of wrappedSlides(year(true), context)) {
    const root = rendered(h("View", null, slide.render({ width: 390, height: 844 })));
    for (const stop of root.root.findAllByType("Stop" as never)) {
      expect(stop.props.stopColor, slide.key).not.toMatch(/rgba|^#[0-9a-f]{8}$/i);
    }
    const glows = root.root
      .findAllByType("RadialGradient" as never)
      .map((g) => g.findAllByType("Stop" as never)[0]?.props.stopOpacity as number);
    glowing += glows.length;
    for (const opacity of glows) expect(opacity, slide.key).toBeLessThan(0.7);
    act(() => root.unmount());
  }
  expect(glowing).toBeGreaterThan(20);
});

it("names days and months in English on a phone set to another language", () => {
  const original = Date.prototype.toLocaleDateString;
  // A German phone: the default locale is de-DE.
  const spy = vi.spyOn(Date.prototype, "toLocaleDateString").mockImplementation(function (
    this: Date,
    locale,
    options,
  ) {
    return original.call(this, locale ?? "de-DE", options);
  });
  try {
    const slides = wrappedSlides(year(true), context);
    const rhythm = slides.find((s) => s.key === "rhythm");
    expect(rhythm?.spoken).toMatch(/^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)days were your day\./);
    const root = rendered(h("View", null, rhythm?.render({ width: 390, height: 844 })));
    expect(text(root.root)).toContain("M T W T F S S");
    act(() => root.unmount());
    // Dates in sentences too: "Legs on 9 October", not "9. Oktober".
    const workouts = slides.find((s) => s.key === "workouts");
    const page = rendered(h("View", null, workouts?.render({ width: 390, height: 844 })));
    expect(text(page.root)).toMatch(
      /\b\d{1,2} (January|February|March|April|May|June|July|August|September|October|November|December)\b/,
    );
    act(() => page.unmount());
    const months = slides.find((s) => s.key === "months");
    expect(months?.spoken).toMatch(
      /^(January|February|March|April|May|June|July|August|September|October|November|December) /,
    );
  } finally {
    spy.mockRestore();
  }
});

it("draws the lifter type's rays past every corner of the screen", () => {
  const slide = wrappedSlides(year(true), context).find((s) => s.key === "lifter");
  const root = rendered(h("View", null, slide?.render({ width: 390, height: 844 })));
  expect(text(root.root)).not.toContain("✺");
  const svg = root.root.findAll(
    (n) => n.type === ("Svg" as never) && n.findAllByType("Polygon" as never).length > 0,
  )[0];
  // Turning about the screen's centre, the rays reach its corners at any angle.
  expect(svg?.props.width / 2).toBeGreaterThan(Math.hypot(390, 844) / 2);
  const rays = svg?.findAllByType("Polygon" as never) ?? [];
  expect(rays).toHaveLength(16);
  const centre = svg?.props.width / 2;
  // Each ray ends in a flat edge between its two outer points; its middle must clear the corners.
  for (const ray of rays) {
    const [, outerA, outerB] = String(ray.props.points)
      .split(" ")
      .map((p) => p.split(",").map(Number) as [number, number]);
    const mid = [
      ((outerA?.[0] ?? 0) + (outerB?.[0] ?? 0)) / 2,
      ((outerA?.[1] ?? 0) + (outerB?.[1] ?? 0)) / 2,
    ];
    expect(Math.hypot((mid[0] ?? 0) - centre, (mid[1] ?? 0) - centre)).toBeGreaterThan(
      Math.hypot(390, 844) / 2,
    );
  }
});

it("reads the body by the appearance it is drawn in", () => {
  const body = (appearance: "dark" | "paper") => {
    const slide = wrappedSlides(year(true), { ...context, appearance }).find(
      (s) => s.key === "muscles",
    );
    const root = rendered(h("View", null, slide?.render({ width: 390, height: 844 })));
    return text(root.root);
  };
  // The dark ramp runs from the card's grey up to bone, the light one down to ink.
  expect(body("dark")).toContain("The brighter, the more.");
  expect(body("paper")).toContain("The darker, the more.");
});

it("says what share of the year's days had a workout", () => {
  const days = wrappedSlides(year(true), context).find((s) => s.key === "days");
  expect(days?.spoken).toBe("3% of the days in 2026 so far had a workout: 10 of 355.");
  const root = rendered(h("View", null, days?.render({ width: 390, height: 844 })));
  // One dot for every day of the year, the days trained lit.
  const dots = root.root.findAll(
    (node) => node.type === ("View" as never) && typeof node.props.style?.borderRadius === "number",
  );
  expect(dots.filter((d) => d.props.style.width === d.props.style.height)).toHaveLength(365);
  expect(dots.filter((d) => d.props.style.backgroundColor === "#FF5A2C")).toHaveLength(10);
});

it("plays the top exercise's demonstration behind its slide", () => {
  const slide = wrappedSlides(year(true), context).find((s) => s.key === "number1");
  const root = rendered(h("View", null, slide?.render({ width: 390, height: 844 })));
  expect(root.root.findAllByType("VideoView" as never)).toHaveLength(1);
  expect(player.muted).toBe(true);
  expect(player.loop).toBe(true);
  expect(player.play).toHaveBeenCalled();
});

it("leaves out what the year has nothing for, and weighs in the lifter's unit", () => {
  const slides = wrappedSlides(year(false), { ...context, unit: "lbs" });
  expect(slides.some((s) => s.key === "records")).toBe(false);
  // 60,000 kg is 132,277 lb.
  expect(slides.find((s) => s.key === "volume")?.spoken).toBe(
    "You lifted 132,277 lbs in total. That's about 5 city buses.",
  );
});

it("ends on a summary with Done and Watch again", () => {
  const summary = wrappedSlides(year(true), context).at(-1);
  const root = rendered(h("View", null, summary?.footer));
  const buttons = root.root.findAllByType("Tap" as never);
  expect(buttons.map((b) => b.props.accessibilityLabel)).toEqual(["Done", "Watch again"]);
  act(() => buttons[0]?.props.onPress());
  act(() => buttons[1]?.props.onPress());
  expect(context.close).toHaveBeenCalledTimes(1);
  expect(context.restart).toHaveBeenCalledTimes(1);
});

it("never rounds a day trained to 0% or a day missed to 100%", () => {
  expect(percent(0)).toBe("0%");
  expect(percent(1 / 355)).toBe("<1%");
  expect(percent(37 / 355)).toBe("10%");
  expect(percent(354 / 355)).toBe("99%");
  expect(percent(1)).toBe("100%");
});

it("says how much of the year is left", () => {
  const on = (daysSoFar: number, ongoing = true) =>
    yearLeft({ year: 2026, daysInYear: 365, daysSoFar, ongoing } as YearWrapped);
  expect(on(335)).toBe("30 days of 2026 left. Make them count.");
  expect(on(355)).toBe("A few days of 2026 left. Make them count.");
  expect(on(365)).toBe("The last day of 2026. Make it count.");
  expect(on(365, false)).toBe("See you in 2027.");
});

it("names the rest of the top five only when there are any", () => {
  const one = { ...year(true) };
  one.topExercises = one.topExercises.slice(0, 1);
  const slide = wrappedSlides(one, context).find((s) => s.key === "number1");
  expect(slide?.spoken).toBe("Your number one exercise: Back Squat, 50 sets.");
});

it("shortens totals past a million", () => {
  expect(bigNumber(999_999.4)).toBe("999,999");
  expect(bigNumber(1_234_567)).toBe("1.23M");
});
