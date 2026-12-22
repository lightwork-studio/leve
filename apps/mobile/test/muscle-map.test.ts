import { Link } from "expo-router";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Modal, Text } from "react-native";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";
import { forgetDevicePreferences } from "../src/data/device-preference-store.ts";
import type { MuscleTargets } from "../src/model/muscle-map.ts";
import type { ExerciseHistory, WorkoutPoint } from "../src/model/progress.ts";
import { palettes } from "../src/theme.ts";
import { ChartTabs } from "../src/ui/chart-controls.tsx";
import { PLATE_PRIMARY, PLATE_SECONDARY } from "../src/ui/exercise-image.tsx";
import { FIGURE_MUSCLES } from "../src/ui/muscle-geometry.ts";
import { ExerciseMuscles, MuscleCard, WorkoutMuscleSummary } from "../src/ui/muscle-map.tsx";
import paths from "../src/ui/muscle-paths.json";
import { files } from "./support/expo-file-system.ts";

/** The palette on screen while the system is in dark mode, as these tests set it. */
const dark = palettes.dark;

// Use host elements to inspect the actual SVG fills without a native view manager.
vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  StyleSheet: {
    create: (styles: unknown) => styles,
    flatten: (styles: object[]) => Object.assign({}, ...styles),
  },
  View: "div",
  Text: "span",
  Modal: "section",
  ScrollView: "article",
  Image: "img",
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "button" }));
vi.mock("../src/ui/icons.tsx", () => ({
  ChevronIcon: "chevron",
  CheckIcon: "check",
  PlayIcon: "play",
  PauseIcon: "pause",
}));
vi.mock("../src/ui/chart-controls.tsx", () => ({ ChartTabs: "tabs" }));
let focused = true;
vi.mock("expo-router", () => ({ Link: "link-row", useIsFocused: () => focused }));
const player = {
  status: "readyToPlay",
  loop: false,
  muted: false,
  play: vi.fn(),
  pause: vi.fn(),
  addListener: vi.fn((_event: string, _listener: (event: { status: string }) => void) => ({
    remove: vi.fn(),
  })),
};
vi.mock("expo-video", () => ({
  VideoView: "video",
  useVideoPlayer: (source: number, setup: (value: typeof player) => void) => {
    expect(source).toBe(27);
    setup(player);
    return player;
  },
}));
vi.mock("react-native-svg", () => ({ default: "svg", Path: "path" }));

const TODAY = new Date(2026, 10, 22, 12).getTime();
const DAY = 86_400_000;
/** The span shown, up to the end of today. */
const lastDays = (days: number) => ({
  start: new Date(2026, 10, 23 - days).getTime(),
  end: new Date(2026, 10, 23).getTime(),
});
const session = (daysAgo: number, counted: number, volumeKg: number | null) =>
  ({
    time: TODAY - daysAgo * DAY,
    counted,
    best: { volumeKg },
  }) as unknown as ExerciseHistory["sessions"][number];
const history = (exerciseId: string, name: string, sessions: ExerciseHistory["sessions"]) =>
  ({ exerciseId, name, sessions }) as unknown as ExerciseHistory;
const TARGETS: Record<string, MuscleTargets> = {
  bench: { primaryMuscles: ["chest"], secondaryMuscles: ["triceps"] },
  pushdown: { primaryMuscles: ["triceps"], secondaryMuscles: [] },
  plank: { primaryMuscles: ["abdominals"], secondaryMuscles: [] },
};
const exercises = [
  history("bench", "Bench Press", [session(1, 3, 1200), session(40, 5, 2000)]),
  history("pushdown", "Pushdown", [session(2, 2, 300)]),
  history("plank", "Plank", [session(3, 2, null)]),
];
beforeEach(() => {
  files.clear();
  forgetDevicePreferences();
});

const workouts = [{ time: TODAY - DAY }, { time: TODAY - 2 * DAY }, { time: TODAY - 3 * DAY }];

async function mount(element: ReturnType<typeof createElement>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let screen: ReactTestRenderer | undefined;
  await act(() => {
    screen = create(element);
  });
  if (!screen) throw Error("Did not mount");
  return screen;
}
const texts = (root: ReactTestInstance) =>
  root
    .findAllByType("span")
    .map((node) => node.children.filter((c) => typeof c === "string").join(""));
/** The large figure's props (it is a memoised component, so it is found by what it was given). */
const bigFigure = (root: ReactTestInstance) => {
  const found = root.find(
    (n) => n.props.height === 236 && n.props.amounts !== undefined && !n.props.side,
  );
  return found.props;
};
const row = (root: ReactTestInstance, label: string) =>
  root.findByProps({ accessibilityLabel: label, accessibilityRole: "button" });
const card = (
  secondaries = true,
  onSecondariesChange: (on: boolean) => void = () => {},
  days = 28,
  periodName = "4 weeks",
) =>
  createElement(MuscleCard, {
    exercises,
    workouts: workouts as WorkoutPoint[],
    bounds: lastDays(days),
    periodName,
    lookup: (id: string) => TARGETS[id],
    unit: "kg",
    secondaries,
    onSecondariesChange,
  });

it("highlights the same muscle on the figure and in the list from either one", async () => {
  const screen = await mount(card());
  try {
    const root = screen.root;
    const figure = () => bigFigure(root);
    // Four weeks: bench 3 sets (chest 3, triceps 1.5), pushdown 2, plank 2.
    expect(figure().amounts).toEqual({ chest: 3, triceps: 3.5, abdominals: 2 });
    expect(texts(root)).toContain("4 weeks · 3 workouts");
    expect(texts(root)).toContain("7");
    expect(texts(root)).toContain("Most · Triceps · Chest · Abdominals");
    // The legend's shades, bounded to the half set below each quarter of the most (3.5).
    expect(texts(root)).toEqual(expect.arrayContaining(["None", "≤0.5", "≤1.5", "≤2.5", "≤3.5"]));
    // Every trained muscle is listed already, so there is nothing to open.
    expect(root.findAll((n) => n.props.accessibilityState?.expanded !== undefined)).toHaveLength(0);

    await act(() => row(root, "Chest, 3 sets").props.onPress());
    expect(figure().selected).toBe("chest");
    expect(row(root, "Chest, 3 sets").props.accessibilityState).toEqual({ selected: true });
    expect(texts(root)).toContain("Chest · 4 weeks");
    expect(texts(root)).toContain("43% of all sets · step 4 of 4");

    // A tap on the figure's back picks the triceps, and the list follows.
    const back = root.findByProps({ testID: "muscle-figure-back" });
    const scale = 1276 / 236;
    await act(() =>
      back.props.onResponderRelease({
        nativeEvent: { locationX: (904 - 760) / scale, locationY: (462 - 86) / scale },
      }),
    );
    expect(figure().selected).toBe("triceps");
    expect(row(root, "Triceps, 3.5 sets").props.accessibilityState).toEqual({ selected: true });
    expect(row(root, "Chest, 3 sets").props.accessibilityState).toEqual({ selected: false });

    // Choosing it again clears the highlight.
    await act(() => row(root, "Triceps, 3.5 sets").props.onPress());
    expect(figure().selected).toBeNull();
    expect(texts(root)).toContain("4 weeks · 3 workouts");
  } finally {
    await act(() => screen.unmount());
    vi.unstubAllGlobals();
  }
});

it("lists the top five muscles and what the figure can't draw, and adds one picked further down", async () => {
  // One exercise per muscle, each with a set fewer than the last: chest 7 down to calves 2, and
  // one without known muscles, which counts as Other.
  const muscles = ["chest", "lats", "quadriceps", "hamstrings", "biceps", "calves"];
  const many = [
    ...muscles.map((muscle, i) =>
      history(muscle, muscle, [session(1, muscles.length + 1 - i, null)]),
    ),
    history("mystery", "Mystery", [session(1, 1, null)]),
  ];
  const element = createElement(MuscleCard, {
    exercises: many,
    workouts: workouts as WorkoutPoint[],
    bounds: lastDays(28),
    periodName: "4 weeks",
    lookup: (id: string) =>
      id === "mystery"
        ? undefined
        : ({ primaryMuscles: [id], secondaryMuscles: [] } as MuscleTargets),
    unit: "kg",
    secondaries: true,
    onSecondariesChange: () => {},
  });
  const screen = await mount(element);
  try {
    const root = screen.root;
    const listedIn = (on: ReactTestInstance) =>
      on
        .findAll(
          (n) =>
            n.type === "button" &&
            n.props.accessibilityRole === "button" &&
            /, (\d.* sets?|not trained)$/.test(n.props.accessibilityLabel ?? ""),
        )
        .map((n) => [n.props.accessibilityLabel, n.props.accessibilityState?.selected]);
    const listed = () => listedIn(root);
    expect(listed()).toEqual([
      ["Chest, 7 sets", false],
      ["Lats, 6 sets", false],
      ["Quadriceps, 5 sets", false],
      ["Hamstrings, 4 sets", false],
      ["Biceps, 3 sets", false],
      // Seventh, but nowhere on the figure, so it keeps its row.
      ["Other, 1 set", false],
    ]);
    // The fold offers the muscle the figure shows below the top five.
    const fold = () => root.find((n) => n.props.accessibilityState?.expanded !== undefined);
    expect(fold().props.accessibilityLabel).toBe("Show all 7 muscles");
    expect(fold().props.accessibilityState).toEqual({ expanded: false });
    expect(texts(fold())).toEqual(["All 7 muscles", "+1"]);
    expect(texts(root).some((text) => /untrained/.test(text))).toBe(false);
    // A screen reader picks from the figure's actions, one per muscle drawn.
    const figure = root.find((n) => n.props.accessibilityActions !== undefined);
    expect(figure.props.accessibilityActions).toContainEqual({
      name: "calves",
      label: "Pick Calves",
    });
    expect(figure.props.accessibilityActions.map((a: { name: string }) => a.name)).toEqual(
      FIGURE_MUSCLES,
    );
    // Calves, sixth, picked there: its row joins the list, picked, until it is cleared.
    await act(() => figure.props.onAccessibilityAction({ nativeEvent: { actionName: "calves" } }));
    expect(listed().at(-1)).toEqual(["Calves, 2 sets", true]);
    expect(listed()).toHaveLength(7);
    const actions = root.find((n) => n.props.accessibilityActions !== undefined).props;
    expect(actions.accessibilityActions).toContainEqual({ name: "calves", label: "Clear Calves" });
    // An untrained muscle picked on the figure takes its place, and the readout says so.
    await act(() => bigFigure(root).onSelect("glutes"));
    expect(listed().at(-1)).toEqual(["Glutes, not trained", true]);
    expect(listed()).toHaveLength(7);
    expect(texts(root)).toContain("Not trained in this period");
    // A muscle in the top five stays where it is.
    await act(() => bigFigure(root).onSelect("lats"));
    expect(listed()).toHaveLength(6);
    expect(listed()[1]).toEqual(["Lats, 6 sets", true]);
    await act(() => bigFigure(root).onSelect("lats"));
    expect(listed().every(([, selected]) => selected === false)).toBe(true);

    // Opened, it lists every trained muscle in order, and stays open on this phone.
    await act(() => fold().props.onPress());
    expect(listed().map(([label]) => label)).toEqual([
      "Chest, 7 sets",
      "Lats, 6 sets",
      "Quadriceps, 5 sets",
      "Hamstrings, 4 sets",
      "Biceps, 3 sets",
      "Calves, 2 sets",
      "Other, 1 set",
    ]);
    expect(fold().props.accessibilityLabel).toBe("Show the top 5 muscles only");
    expect(texts(fold())).toEqual(["Top 5 only"]);
    expect(JSON.parse(files.get("document/leve-device-preferences.json") ?? "{}")).toMatchObject({
      muscleCardOpen: true,
    });
    // Picking a muscle further down leaves the fold as it is, open or closed.
    await act(() => bigFigure(root).onSelect("calves"));
    expect(listed()).toHaveLength(7);
    expect(fold().props.accessibilityLabel).toBe("Show the top 5 muscles only");
    await act(() => bigFigure(root).onSelect("calves"));
    // An untrained muscle picked there still gets its row, last.
    await act(() => bigFigure(root).onSelect("glutes"));
    expect(listed().at(-1)).toEqual(["Glutes, not trained", true]);
    expect(listed()).toHaveLength(8);
    await act(() => bigFigure(root).onSelect("glutes"));
    // Shown again after a restart, the card starts open.
    forgetDevicePreferences();
    const again = await mount(element);
    expect(listedIn(again.root)).toHaveLength(7);
    await act(() => again.unmount());
    // Closed again, it is back to the top five and what the figure can't draw.
    await act(() => fold().props.onPress());
    expect(listed()).toHaveLength(6);
    await act(() => bigFigure(root).onSelect("calves"));
    expect(texts(fold())).toEqual(["All 7 muscles", "+1"]);
  } finally {
    await act(() => screen.unmount());
    vi.unstubAllGlobals();
  }
});

it("measures volume and follows the span it is given, saying when a muscle had sets but no weight", async () => {
  const screen = await mount(card());
  try {
    const root = screen.root;
    const figure = () => bigFigure(root);
    await act(() => root.findByType(ChartTabs).props.onChange("volume"));
    expect(figure().amounts).toEqual({ chest: 1200, triceps: 900 });
    await act(() => screen.update(card(true, undefined, 91, "3 months")));
    expect(figure().amounts).toEqual({ chest: 3200, triceps: 1900 });
    const scale = 1276 / 236;
    await act(() =>
      root.findByProps({ testID: "muscle-figure-front" }).props.onResponderRelease({
        nativeEvent: { locationX: (256 - 40) / scale, locationY: (438 - 86) / scale },
      }),
    );
    expect(bigFigure(root).selected).toBe("abdominals");
    expect(texts(root)).toContain("Sets logged, but no lifted weight");
    expect(texts(root)).toContain("Abdominals · 3 months");
    await act(() => screen.update(card(true, undefined, 7, "This week")));
    await act(() => root.findByType(ChartTabs).props.onChange("sets"));
    expect(figure().amounts).toEqual({ chest: 3, triceps: 3.5, abdominals: 2 });
  } finally {
    await act(() => screen.unmount());
    vi.unstubAllGlobals();
  }
});

it("leaves secondary muscles out when unticked, and offers to count them again", async () => {
  const changes: boolean[] = [];
  const screen = await mount(card(true, (on) => changes.push(on)));
  try {
    const root = screen.root;
    const tick = () => root.findByProps({ accessibilityRole: "checkbox" });
    expect(tick().props.accessibilityState).toEqual({ checked: true });
    await act(() => tick().props.onPress());
    expect(changes).toEqual([false]);

    // Unticked: the bench press no longer credits the triceps, but its sets still count once.
    await act(() => screen.update(card(false, (on) => changes.push(on))));
    expect(tick().props.accessibilityState).toEqual({ checked: false });
    expect(bigFigure(root).amounts).toEqual({ chest: 3, triceps: 2, abdominals: 2 });
    expect(texts(root)).toContain("7");
    expect(texts(root)).toContain("Most · Chest · Abdominals · Triceps");
    await act(() => row(root, "Triceps, 2 sets").props.onPress());
    expect(root.findAllByProps({ accessibilityLabel: "Triceps: view 1 exercise" })).toHaveLength(1);
    // Volume follows the same choice.
    await act(() => root.findByType(ChartTabs).props.onChange("volume"));
    expect(bigFigure(root).amounts).toEqual({ chest: 1200, triceps: 300 });

    await act(() => tick().props.onPress());
    expect(changes).toEqual([false, true]);
  } finally {
    await act(() => screen.unmount());
    vi.unstubAllGlobals();
  }
});

it("opens the exercises behind a picked muscle, each linking to its sessions", async () => {
  const screen = await mount(card());
  try {
    const root = screen.root;
    const sheet = () => root.findAllByProps({ presentationStyle: "pageSheet" });
    await act(() => row(root, "Triceps, 3.5 sets").props.onPress());
    await act(() =>
      root.findByProps({ accessibilityLabel: "Triceps: view 2 exercises" }).props.onPress(),
    );
    expect(root.findByType(Modal).props["aria-label"]).toBe("Sets for triceps");
    const detail = sheet()[0];
    if (!detail) throw Error("Missing exercise list");
    expect(texts(detail)).toEqual(
      expect.arrayContaining([
        "3.5 sets · 4 weeks",
        "Pushdown",
        "2 counted sets · Full credit",
        "Bench Press",
        "3 counted sets · Half credit",
        "1.5 sets",
      ]),
    );
    expect(root.findAllByType(Link).map((link) => link.props.href)).toEqual([
      { pathname: "/exercise/[id]", params: { id: "pushdown", from: "muscleActivity" } },
      { pathname: "/exercise/[id]", params: { id: "bench", from: "muscleActivity" } },
    ]);
    const bench = root.findAllByType(Link)[1]?.findByProps({ accessibilityRole: "link" });
    await act(() => bench?.props.onPress());
    expect(sheet()).toHaveLength(0);
    // Untrained muscles have nothing to open.
    await act(() => row(root, "Triceps, 3.5 sets").props.onPress());
    expect(root.findAll((n) => /: view \d/.test(n.props.accessibilityLabel ?? ""))).toHaveLength(0);
  } finally {
    await act(() => screen.unmount());
    vi.unstubAllGlobals();
  }
});

it("shows an exercise's primary muscles darkest and its secondary ones at the middle step", () => {
  const html = renderToStaticMarkup(
    createElement(ExerciseMuscles, {
      targets: { primaryMuscles: ["chest"], secondaryMuscles: ["triceps", "shoulders"] },
    }),
  );
  expect(html).toContain(`d="${paths.front.chest}" fill="${dark.muscle.ramp[4]}"`);
  expect(html).toContain(`d="${paths.back.triceps}" fill="${dark.muscle.ramp[2]}"`);
  expect(html).toContain(`d="${paths.back.glutes}" fill="${dark.muscle.ramp[0]}"`);
  expect(html).toContain("Triceps · Shoulders");
  expect(renderToStaticMarkup(createElement(ExerciseMuscles, { targets: undefined }))).toContain(
    "Muscle information unavailable.",
  );
});

it.each([false, true])("keys a still to its palette (red highlights %s)", async (redHighlights) => {
  const screen = await mount(
    createElement(ExerciseMuscles, {
      targets: { primaryMuscles: ["chest"], secondaryMuscles: ["triceps", "shoulders"] },
      // Metro hands an imported image to the app as a number.
      image: 7,
      redHighlights,
      name: "Bench Press",
    }),
  );
  try {
    const root = screen.root;
    const plate = root.find(
      (n) => n.props.accessibilityLabel === "Bench Press, with the muscles it works highlighted",
    );
    expect(plate.findByType("img").props.source).toBe(7);
    expect(root.findAllByType("path")).toHaveLength(0);
    const fills = root
      .findAllByType("div")
      .flatMap((n) => [n.props.style].flat(2))
      .map((style) => (style as { backgroundColor?: string } | undefined)?.backgroundColor)
      .filter(Boolean);
    expect(fills).toEqual(
      expect.arrayContaining(
        redHighlights ? ["#FF594D", "#EFAEA9"] : [PLATE_PRIMARY, PLATE_SECONDARY],
      ),
    );
    expect(fills).not.toContain(dark.muscle.ramp[4]);
    expect(texts(root)).toContain("Triceps · Shoulders");
  } finally {
    await act(() => screen.unmount());
    vi.unstubAllGlobals();
  }
});

it("opens the current workout's muscles on demand and dismisses it", async () => {
  const screen = await mount(
    createElement(WorkoutMuscleSummary, { amounts: { chest: 1, triceps: 0.5 }, sets: 1 }),
  );
  try {
    const root = screen.root;
    expect(root.findAllByType(Modal)).toHaveLength(0);
    // The row names how many sets count and the muscles worked most.
    const shown = root.findAllByType(Text).map((node) => node.props.children);
    expect(shown).toContain("Muscles · 1 set");
    expect(shown).toContain("Chest · Triceps");
    await act(() =>
      root
        .findByProps({
          accessibilityLabel: "Muscles in this workout: Chest 1 set, Triceps 0.5 sets",
        })
        .props.onPress(),
    );
    expect(root.findByType(Modal).props["aria-label"]).toBe("Muscle activity");
    await act(() => row(root, "Triceps, 0.5 sets").props.onPress());
    expect(bigFigure(root).selected).toBe("triceps");
    await act(() => root.findByProps({ children: "Close" }).parent?.props.onPress());
    expect(root.findAllByType(Modal)).toHaveLength(0);
  } finally {
    await act(() => screen.unmount());
    vi.unstubAllGlobals();
  }
});

it("plays a silent demo on request, pauses and releases it on blur, and falls back on error", async () => {
  const card = () =>
    createElement(ExerciseMuscles, {
      targets: { primaryMuscles: ["chest"], secondaryMuscles: [] },
      image: 7,
      name: "Bench Press",
      video: 27,
    });
  const screen = await mount(card());
  try {
    const root = screen.root;
    const tap = async (action: string) =>
      act(() =>
        row(root, `${action} Bench Press, with the muscles it works highlighted`).props.onPress(),
      );
    expect(root.findAllByType("video")).toHaveLength(0);
    await tap("Play");
    expect(root.findByType("video").props.player).toBe(player);
    expect(player.loop && player.muted).toBe(true);
    expect(player.play).toHaveBeenCalledTimes(1);
    await tap("Pause");
    expect(player.pause).toHaveBeenCalledOnce();
    await tap("Play");
    expect(player.play).toHaveBeenCalledTimes(2);
    focused = false;
    await act(() => screen.update(card()));
    expect(root.findAllByType("video")).toHaveLength(0);
    focused = true;
    await act(() => screen.update(card()));
    await tap("Play");
    await act(() => player.addListener.mock.calls.at(-1)?.[1]({ status: "error" }));
    expect(root.findAllByType("video")).toHaveLength(0);
    expect(root.findByType("img").props.source).toBe(7);
  } finally {
    focused = true;
    await act(() => screen.unmount());
    vi.unstubAllGlobals();
  }
});
