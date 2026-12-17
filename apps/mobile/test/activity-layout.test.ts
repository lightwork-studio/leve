import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { LiveActivityEnvironment, LiveActivityLayout } from "expo-widgets";
import { isValidElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { graphite as darkSurfaces, sheet } from "../../../design/surface-colors";
import { workoutActivity } from "../src/activity/layout.ios.tsx";
import type { WorkoutContent } from "../src/activity/session.ts";

vi.mock("expo-widgets", () => ({ createLiveActivity: (_name: string, render: unknown) => render }));
vi.mock("@expo/ui/swift-ui", () => ({
  ...Object.fromEntries(
    [
      "Button",
      "HStack",
      "Link",
      "ProgressView",
      "Rectangle",
      "Spacer",
      "Text",
      "VStack",
      "ZStack",
    ].map((k) => [k, k]),
  ),
  // Components with a slot, as `<Mask.Content>`.
  Mask: Object.assign(function Mask() {}, { Content: "MaskContent" }),
  Background: Object.assign(function Background() {}, { Content: "BackgroundContent" }),
}));
vi.mock("@expo/ui/swift-ui/modifiers", () =>
  Object.fromEntries(
    [
      "accessibilityElement",
      "accessibilityHidden",
      "accessibilityLabel",
      "activityBackgroundTint",
      "background",
      "brightness",
      "buttonStyle",
      "contentTransition",
      "contrast",
      "fixedSize",
      "font",
      "foregroundStyle",
      "frame",
      "invalidatableContent",
      "lineLimit",
      "luminanceToAlpha",
      "minimumScaleFactor",
      "monospacedDigit",
      "multilineTextAlignment",
      "padding",
      "privacySensitive",
      "progressViewStyle",
      "scaleEffect",
      "tint",
    ].map((k) => [k, (...args: unknown[]) => ({ $type: k, args })]),
  ),
);
const layout = workoutActivity as unknown as (
  content: WorkoutContent,
  env: LiveActivityEnvironment,
) => LiveActivityLayout;
const content: WorkoutContent = {
  token: "1",
  openUrl: "leve-dev:///workout/active",
  title: "Push",
  exercise: "Press",
  set: "set 2",
  measurements: "50 kg × 8 reps",
  compact: "50 kg × 8",
  previous: "",
  volume: "400 kg",
  started: 1,
  total: 3,
  done: 1,
  canLog: true,
  reps: 8,
  repsLead: "50 kg × ",
  repsDelta: 0,
  finish: false,
  restStart: 50_000,
  restEnd: 0,
  interactive: true,
  appearance: "system",
};
type Modifier = { $type: string; args: unknown[] };
type Node = { type: unknown; props: { modifiers?: Modifier[]; children?: unknown } };
const modifier = (node: unknown, name: string) =>
  (node as Node).props.modifiers?.find((m) => m.$type === name)?.args[0];
function render(
  restEnd: number,
  colorScheme: "light" | "dark",
  appearance: WorkoutContent["appearance"] = "system",
) {
  const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
  try {
    return layout({ ...content, restEnd, appearance }, { colorScheme, isStale: false });
  } finally {
    clock.mockRestore();
  }
}
const typeName = (node: unknown) =>
  isValidElement(node)
    ? typeof node.type === "string"
      ? node.type
      : (node.type as { name?: string }).name
    : undefined;
/**
 * While resting, a slot draws the set's view and, over it, the rest's, each through a mask that
 * iOS's timer switches at the rest's end: the rest's (0) until then, the set's (1) after. Any other
 * slot is returned as it is. The banner lays the toggle that draws Skip's check over both.
 */
function bannerParts(slot: unknown) {
  const node = slot as Node;
  if (typeName(node) !== "Background") return { cards: node, check: undefined };
  const [cards, check] = ((node.props.children as Node[])[0] as Node).props.children as Node[];
  return { cards: cards as Node, check: check ?? undefined };
}
function layer(slot: unknown, which: 0 | 1): unknown {
  const node = bannerParts(slot).cards;
  const masks = isValidElement(node) ? (node.props.children as Node[]) : [];
  if (
    typeName(node) !== "ZStack" ||
    !Array.isArray(masks) ||
    masks.length !== 2 ||
    !masks.every((mask) => typeName(mask) === "Mask")
  )
    return slot;
  return ((masks[which === 0 ? 1 : 0] as Node).props.children as unknown[])[0];
}
type Toggle = Node & {
  props: {
    label: string;
    target: string;
    mark: string;
    spoken?: string;
    fill: string;
    text: string;
    spokenPressed?: string;
    pressedFill?: string;
    pressedText?: string;
    nextLabel?: string;
    nextFill?: string;
    nextText?: string;
    switchAt?: number;
  };
};
/** The Lock Screen's buttons: nodes Leve's expo-widgets patch draws as toggles. */
function toggles(node: unknown): Toggle[] {
  if (Array.isArray(node)) return node.flatMap(toggles);
  if (!isValidElement<{ leveTapToggle?: boolean; children?: unknown }>(node)) return [];
  if (node.props.leveTapToggle) return [node as unknown as Toggle];
  return toggles(node.props.children);
}
/** The view as it shows until the rest's end (0) or after it (1). */
function shown(view: LiveActivityLayout, which: 0 | 1) {
  return {
    ...view,
    banner: layer(view.banner, which),
    expandedBottom: layer(view.expandedBottom, which),
    compactLeading: layer(view.compactLeading, which),
    minimal: layer(view.minimal, which),
  } as LiveActivityLayout;
}
const atRest = (view: LiveActivityLayout) => shown(view, 0);
const afterRest = (view: LiveActivityLayout) => shown(view, 1);
function controls(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(controls);
  if (!isValidElement<{ label?: string; children?: unknown }>(node)) return [];
  if (node.props.label) return [node.props.label];
  return controls(node.props.children);
}
function destinations(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(destinations);
  if (!isValidElement<{ destination?: string; children?: unknown }>(node)) return [];
  if (node.props.destination) return [node.props.destination];
  return destinations(node.props.children);
}
it.each([
  [false, 120_000, false, ["Open"]],
  [false, 0, false, ["Open"]],
  [true, 120_000, false, ["−15", "+15", "Skip"]],
  [true, 95_000, true, ["Log"]],
  [true, 0, false, ["Log"]],
] as const)(
  "renders executable controls for interactive=%s, restEnd=%s and stale=%s",
  (interactive, restEnd, isStale, expected) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
    try {
      const view = atRest(
        layout(
          {
            token: "1",
            openUrl: "leve-dev:///workout/active",
            title: "Push",
            exercise: "Press",
            set: "Set 2",
            measurements: "50 kg × 8 reps",
            compact: "50×8",
            previous: "",
            volume: "400 kg",
            started: 1,
            total: 3,
            done: 1,
            canLog: true,
            reps: null,
            repsLead: "",
            repsDelta: 0,
            finish: false,
            restStart: 50_000,
            restEnd,
            interactive,
            appearance: "system",
          },
          { colorScheme: "dark", isStale },
        ),
      );
      expect(controls(view.banner)).toEqual(expected);
      expect(controls(view.expandedBottom)).toEqual(expected);
      if (!interactive) {
        expect(destinations(view.banner)).toEqual(["leve-dev:///workout/active"]);
        expect(destinations(view.expandedBottom)).toEqual(["leve-dev:///workout/active"]);
      }
    } finally {
      clock.mockRestore();
    }
  },
);

/**
 * The banner's ground until the rest's end (0) or after it (1). While resting, both are painted
 * under the cards, each through the mask that switches them; otherwise the card paints its own.
 */
function groundOf(banner: unknown, which: 0 | 1) {
  if (typeName(banner) !== "Background") return modifier(banner, "background");
  const [, content] = (banner as Node).props.children as [unknown, Node];
  return modifier(layer(content.props.children, which), "foregroundStyle");
}
const bone = "#F3F1EC";
const graphite = "#171A20";
// The banner's grounds are the app's screen backgrounds, so it matches the screen it came from.
const paperGround = sheet.bg;
const darkGround = darkSurfaces.bg;
it.each([
  ["system", "dark", 0, darkGround],
  ["system", "light", 0, paperGround],
  ["system", "dark", 120_000, paperGround],
  ["system", "light", 120_000, darkGround],
  ["dark", "light", 0, darkGround],
  ["light", "dark", 0, paperGround],
  ["dark", "light", 120_000, paperGround],
  ["light", "dark", 120_000, darkGround],
] as const)(
  "paints the app's screen ground for Appearance %s, a %s system and rest end %s",
  (appearance, scheme, restEnd, ground) => {
    const { banner } = render(restEnd, scheme, appearance);
    const between = modifier(render(0, scheme, appearance).banner, "background");
    // iOS can shift the background tint on the Lock Screen, so the ground is drawn as well.
    expect(groundOf(banner, 0)).toBe(ground);
    // From the rest's end the set's ground shows, and it is the tint the activity keeps.
    expect(groundOf(banner, 1)).toBe(between);
    expect(modifier(banner, "activityBackgroundTint")).toBe(between);
  },
);

it("shows the sets done and the set's values in the island between rests", () => {
  const view = render(0, "dark");
  for (const slot of [view.compactLeading, view.minimal] as Node[]) {
    expect(slot.type).toBe("Text");
    expect(slot.props.children).toBe("1/3");
  }
  expect((view.compactTrailing as Node).props.children).toBe("50 kg × 8");
});

it("counts the rest down once in the island, in a ring that fits its countdown", () => {
  const view = atRest(render(120_000, "dark"));
  for (const slot of [view.compactLeading, view.minimal] as Node[]) {
    expect(slot.type).toBe("ZStack");
    // One VoiceOver element for the ring and its countdown.
    expect(modifier(slot, "accessibilityElement")).toBe("combine");
    expect(modifier(slot, "accessibilityLabel")).toBe("Rest remaining");
    const [ring, countdown] = slot.props.children as [
      Node & { props: { leveHidesValueLabel?: boolean; timerInterval?: unknown } },
      Node & { props: { timerInterval?: unknown } },
    ];
    // iOS prints the ring's own countdown too large for the island (it ran over the ring), so
    // the ring has to hide it and leave the countdown to a text sized to fit inside.
    expect(ring.type).toBe("ProgressView");
    expect(modifier(ring, "progressViewStyle")).toBe("circular");
    expect(ring.props.leveHidesValueLabel).toBe(true);
    const diameter = (modifier(ring, "frame") as { width: number }).width;
    expect(countdown.type).toBe("Text");
    expect(countdown.props.timerInterval).toEqual(ring.props.timerInterval);
    expect(modifier(countdown, "multilineTextAlignment")).toBe("center");
    const width = (modifier(countdown, "frame") as { width: number }).width;
    const size = (modifier(countdown, "font") as { size: number }).size;
    // "0:00" in tabular figures is about 2.2 ems wide; keep it clear of the ring's stroke.
    expect(width).toBeLessThanOrEqual(diameter - 6);
    expect(size * 2.2).toBeLessThanOrEqual(width);
  }
  const trailing = view.compactTrailing as Node & { props: { timerInterval?: unknown } };
  expect(trailing.props.timerInterval).toBeUndefined();
  expect(trailing.props.children).toBe("50 kg × 8");
});

it("hides the ring's own countdown through the flag the patched renderer reads", () => {
  const view = atRest(render(120_000, "dark"));
  const [ring] = (view.minimal as Node).props.children as [Node];
  const flags = Object.keys(ring.props).filter((key) => key.startsWith("leve"));
  expect(flags).toEqual(["leveHidesValueLabel"]);
  // The installed, patched expo-widgets, as `pod install` will build it.
  const widgets = dirname(createRequire(import.meta.url).resolve("expo-widgets/package.json"));
  const renderer = readFileSync(join(widgets, "ios", "Widgets", "ViewRenderer.swift"), "utf8");
  expect(renderer).toMatch(
    new RegExp(
      `\\["${flags[0]}"\\] as\\? Bool == true \\{\\s*return renderWithModifiers\\(LeveTimerRingView\\.self`,
    ),
  );
  const ringView = readFileSync(join(widgets, "ios", "Widgets", "LeveTimerRing.swift"), "utf8");
  expect(ringView).toContain("currentValueLabel: { EmptyView() }");
});

it("prints the wordmark's full stop in vermilion on the banner", () => {
  const texts: Node[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!isValidElement(node)) return;
    if (node.type === "Text") texts.push(node as unknown as Node);
    walk((node.props as Node["props"]).children);
  };
  walk(render(0, "light").banner);
  const mark = texts.find((t) => Array.isArray(t.props.children) && t.props.children[0] === "Leve");
  if (!mark) throw Error("Missing wordmark");
  const stop = (mark.props.children as unknown[])[1] as Node;
  expect(stop.props.children).toBe(".");
  expect(modifier(stop, "foregroundStyle")).toBe("#FF5A32");
});

it("follows the system for an activity started before the Appearance setting was sent", () => {
  const { appearance: _sent, ...older } = content;
  const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
  try {
    const view = layout(older as WorkoutContent, { colorScheme: "light", isStale: false });
    expect(modifier(view.banner, "background")).toBe(paperGround);
  } finally {
    clock.mockRestore();
  }
});

function targets(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(targets);
  if (!isValidElement<{ target?: string; children?: unknown }>(node)) return [];
  return node.props.target ? [node.props.target] : targets(node.props.children);
}

it("uses rest-specific intent targets for lock-screen and island buttons", () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(100_000);
    const env = { colorScheme: "dark", isStale: false } as const;
    // A hidden button can still take a tap, so no button drawn while resting can log a set: the
    // rest's controls until its end, and after it Ready, which is Skip.
    const rest = [
      "leveRest.timer-edit:less",
      "leveRest.timer-edit:more",
      "leveRest.timer-edit:skip",
    ];
    for (const change of [{}, { reps: null, repsLead: "" }, { canLog: false }]) {
      const view = layout(
        { ...content, ...change, restKey: "timer-edit", restEnd: 120_000 } as WorkoutContent,
        env,
      );
      for (const slot of ["banner", "expandedBottom"] as const) {
        expect(targets(atRest(view)[slot])).toEqual(rest);
        expect(targets(afterRest(view)[slot])).toEqual(["leveRest.timer-edit:skip"]);
        // No Open link lies over Skip: a tap on the activity opens Leve anyway.
        expect(destinations(view[slot])).toEqual([]);
      }
    }
    expect(targets(layout(content, env).banner)).toEqual(["1:fewer", "1:extra", "1:log"]);
  } finally {
    vi.useRealTimers();
  }
});

it("uses the actual countdown deadline in Log after a native skip", () => {
  const env = { colorScheme: "dark", isStale: false } as const;
  const display = layout({ ...content, token: "leve1.epoch.2.120000.digest", restEnd: 0 }, env);
  expect(targets(display.banner)).toEqual([
    "leve1.epoch.2.0.digest:fewer",
    "leve1.epoch.2.0.digest:extra",
    "leve1.epoch.2.0.digest:log",
  ]);
});

it("disables content fades for the countdown and its progress views", () => {
  const timersIn = (view: LiveActivityLayout) => {
    const timers: Node[] = [];
    const visit = (node: unknown) => {
      if (Array.isArray(node)) {
        node.forEach(visit);
      } else if (isValidElement<{ timerInterval?: unknown; children?: unknown }>(node)) {
        if (node.props.timerInterval) timers.push(node as Node);
        visit(node.props.children);
      }
    };
    [view.banner, view.expandedBottom, view.compactLeading, view.minimal].forEach(visit);
    return timers;
  };
  const view = render(120_000, "dark");
  // The banner's countdown, the expanded countdown, and each island slot's ring and countdown.
  expect(timersIn(atRest(view))).toHaveLength(6);
  // Those, and the bars that switch the views at the rest's end.
  for (const timer of timersIn(view)) expect(modifier(timer, "contentTransition")).toBe("identity");
});

/** Every button of a slot, whether a plain one or a Lock Screen toggle. */
function buttons(node: unknown): Node[] {
  if (Array.isArray(node)) return node.flatMap(buttons);
  if (!isValidElement(node)) return [];
  if (node.type === "Button" || (node.props as { leveTapToggle?: boolean }).leveTapToggle)
    return [node as unknown as Node];
  return buttons((node.props as Node["props"]).children);
}
// WCAG's contrast ratio between two #RRGGBB colours.
function contrast(a: string, b: string) {
  const luminance = (hex: string) => {
    const linear = (i: number) => {
      const c = Number.parseInt(hex.slice(1 + i, 3 + i), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(0) + 0.7152 * linear(2) + 0.0722 * linear(4);
  };
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
it.each([
  ["dark", 120_000],
  ["light", 120_000],
  ["dark", 0],
  ["light", 0],
] as const)(
  "labels each control legibly on its own fill in the %s appearance (rest end %s)",
  (scheme, restEnd) => {
    const view = render(restEnd, scheme, scheme);
    for (const slot of [view.banner, view.expandedBottom]) {
      const found = buttons(slot);
      expect(found.length).toBeGreaterThan(0);
      for (const button of found) {
        const fill = modifier(button, "tint") as string;
        const label = modifier(button, "foregroundStyle") as string;
        // Set on the button, so the banner's own ink can't reach the label.
        expect(label).toMatch(/^#[0-9A-F]{6}$/i);
        expect(contrast(fill, label)).toBeGreaterThanOrEqual(4.5);
        // Held at its own size, so "Skip" can't shorten to "S…".
        expect(button.props.modifiers?.some((m) => m.$type === "fixedSize")).toBe(true);
      }
    }
  },
);

// `ink` at `alpha` over `ground`, as #RRGGBB.
function over(ink: string, ground: string, alpha: number) {
  const channel = (hex: string, i: number) => Number.parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16);
  const mixed = [0, 1, 2].map((i) =>
    Math.round(channel(ink, i) * alpha + channel(ground, i) * (1 - alpha)),
  );
  return `#${mixed.map((c) => c.toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}
const skipOf = (slot: unknown) =>
  buttons(slot).find((b) => (b.props as { label?: string }).label === "Skip");
it.each([
  ["dark", paperGround, graphite],
  ["light", darkGround, bone],
] as const)(
  "sets the rest buttons apart from the resting ground of the %s appearance",
  (scheme, ground, ink) => {
    const view = atRest(render(120_000, scheme, scheme));
    // −15 and +15 are the ink at 13% over the ground, as in the app; Skip is solid ink, labelled
    // in the ground's colour.
    const nudge = over(ink, ground, 0.13);
    expect(buttons(view.banner).map((b) => modifier(b, "tint"))).toEqual([nudge, nudge, ink]);
    expect(modifier(skipOf(view.banner), "foregroundStyle")).toBe(ground);
    // The island is black whatever the appearance, so it takes the dark ground's controls.
    const islandNudge = over(bone, darkGround, 0.13);
    expect(buttons(view.expandedBottom).map((b) => modifier(b, "tint"))).toEqual([
      islandNudge,
      islandNudge,
      bone,
    ]);
    expect(modifier(skipOf(view.expandedBottom), "foregroundStyle")).toBe(darkGround);
  },
);

// What the banner and the island show besides the usual controls, each in a state that shows it.
// The last item is the link each card and the island draw, if any.
const states: [string, Partial<WorkoutContent>, number, string[]][] = [
  ["between sets", {}, 0, []],
  ["while resting", {}, 120_000, []],
  ["with an adjusted count", { repsDelta: 2 }, 0, []],
  ["with an adjusted count while resting", { repsDelta: 2 }, 120_000, []],
  ["with Open", { interactive: false }, 0, ["Open"]],
  ["with Open while resting", { interactive: false }, 120_000, ["Open"]],
  ["with Finish", { canLog: false, finish: true, set: "" }, 0, ["Finish"]],
  ["with Review", { logReviewTarget: "1:log+1", repsDelta: 1 }, 0, ["Review"]],
];
function renderWith(
  change: Partial<WorkoutContent>,
  restEnd: number,
  scheme: "light" | "dark",
): LiveActivityLayout {
  const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
  try {
    return layout(
      { ...content, ...change, restEnd, appearance: scheme },
      { colorScheme: scheme, isStale: false },
    );
  } finally {
    clock.mockRestore();
  }
}
it.each(
  (["dark", "light"] as const).flatMap((scheme) =>
    states.map(
      ([state, change, restEnd, links]) => [scheme, state, change, restEnd, links] as const,
    ),
  ),
)(
  "keeps the banner's text legible on its ground in the %s appearance %s",
  (scheme, _, change, restEnd, links) => {
    const view = renderWith(change, restEnd, scheme);
    // While resting, each card against the ground shown with it.
    for (const which of [0, 1] as const) {
      const { banner, expandedBottom } = shown(view, which);
      const ground = groundOf(view.banner, which) as string;
      expect(
        contrast(modifier(banner, "foregroundStyle") as string, ground),
      ).toBeGreaterThanOrEqual(7);
      // Every text and link that sets its own colour, on the banner's ground and on the island's
      // black. The wordmark's full stop is vermilion: a mark beside the name, not text to read.
      // The paper ground takes a deeper vermilion; the dark ground and the island's black keep it.
      for (const [slot, on, vermilion] of [
        [banner, ground, ground === paperGround ? "#BD320F" : "#FF5A32"],
        [expandedBottom, "#000000", "#FF5A32"],
      ] as const) {
        // The link this state shows, in the vermilion for its ground. A link without its own
        // colour would take the system's tint.
        const found = collect(slot, (n) => n.type === "Link");
        expect(found.map((l) => (l.props as { label?: string }).label)).toEqual(links);
        for (const link of found) expect(modifier(link, "foregroundStyle")).toBe(vermilion);
        const inks = collect(slot, (n) => n.type === "Text" || n.type === "Link")
          .filter((n) => n.props.children !== ".")
          .map((n) => modifier(n, "foregroundStyle") as string | undefined)
          .filter((c): c is string => !!c);
        expect(inks.length).toBeGreaterThan(0);
        for (const color of inks) expect(contrast(color, on)).toBeGreaterThanOrEqual(4.5);
      }
    }
  },
);

it.each([
  ["light", 0],
  ["dark", 0],
  ["light", 120_000],
  ["dark", 120_000],
] as const)(
  "prints Open in the vermilion for its ground in the %s appearance (rest end %s)",
  (scheme, restEnd) => {
    const view = renderWith({ interactive: false }, restEnd, scheme);
    for (const which of [0, 1] as const) {
      const { banner, expandedBottom } = shown(view, which);
      const onPaper = groundOf(view.banner, which) === paperGround;
      // The island is black whatever the appearance, so its link keeps the plain vermilion.
      for (const [slot, color] of [
        [banner, onPaper ? "#BD320F" : "#FF5A32"],
        [expandedBottom, "#FF5A32"],
      ] as const) {
        const [link, ...more] = collect(slot, (n) => n.type === "Link");
        if (!link || more.length) throw Error("Expected one link");
        expect((link.props as { label?: string }).label).toBe("Open");
        expect(modifier(link, "foregroundStyle")).toBe(color);
      }
    }
  },
);

function collect(node: unknown, keep: (node: Node) => boolean): Node[] {
  if (Array.isArray(node)) return node.flatMap((child) => collect(child, keep));
  if (!isValidElement(node)) return [];
  const own = keep(node as unknown as Node) ? [node as unknown as Node] : [];
  return [...own, ...collect((node.props as Node["props"]).children, keep)];
}
const textOf = (node: Node): string => {
  const { children } = node.props;
  if (typeof children === "string") return children;
  if (Array.isArray(children))
    // React leaves out null children, as the rendered Text does.
    return children
      .map((c) => (isValidElement(c) ? textOf(c as Node) : c == null ? "" : String(c)))
      .join("");
  return "";
};
const texts = (node: unknown) =>
  collect(node, (n) => n.type === "Text")
    .map(textOf)
    .filter(Boolean);

it("counts the rest down once, large, with no bar while resting", () => {
  const { banner } = atRest(render(120_000, "dark"));
  const timers = collect(banner, (n) => "timerInterval" in n.props || "date" in n.props);
  // The countdown and the workout's elapsed time; no bar prints the rest a second time.
  expect(timers.map((t) => t.type)).toEqual(["Text", "Text"]);
  const fonts = (timers[1]?.props.modifiers ?? []).filter((m) => m.$type === "font");
  // One font only: SwiftUI would ignore any font after the first.
  expect(fonts.map((m) => m.args[0])).toEqual([{ size: 44, weight: "light" }]);
  expect(collect(banner, (n) => n.type === "ProgressView")).toEqual([]);
  // Between rests the bar shows the sets done.
  const bars = collect(render(0, "dark").banner, (n) => n.type === "ProgressView");
  expect(bars.map((b) => (b.props as { value?: number }).value)).toEqual([1 / 3]);
});

it("leads with the countdown while resting and with the exercise between sets", () => {
  // The row under the header tells the states apart at a glance.
  const second = (end: number) =>
    ((atRest(render(end, "dark")).banner as Node).props.children as Node[])[1];
  const restRow = second(120_000) as Node;
  expect(restRow.type).toBe("HStack");
  expect("timerInterval" in ((restRow.props.children as Node[])[0] as Node).props).toBe(true);
  const setRow = second(0) as Node;
  expect(setRow.type).toBe("Text");
  expect(textOf(setRow)).toBe("Press");
});

it.each([
  [0, "dark"],
  [120_000, "dark"],
  [120_000, "light"],
] as const)("leaves the word rest off the banner and island (rest end %s, %s)", (end, scheme) => {
  const view = render(end, scheme);
  for (const slot of [view.banner, view.expandedBottom])
    for (const line of texts(slot)) expect(line).not.toMatch(/rest/i);
});

it("says what comes next under the countdown while resting", () => {
  const view = atRest(render(120_000, "dark"));
  for (const slot of [view.banner, view.expandedBottom]) {
    const lines = texts(slot);
    expect(lines).toEqual(
      expect.arrayContaining(["next", "Press", "set 2 · 50 kg × 8 reps · 1/3 sets"]),
    );
  }
  // A warm-up says so in place of a set number.
  const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
  try {
    const warmUp = layout(
      { ...content, set: "warm-up", restEnd: 120_000 },
      { colorScheme: "dark", isStale: false },
    );
    expect(texts(warmUp.banner)).toContain("warm-up · 50 kg × 8 reps · 1/3 sets");
  } finally {
    clock.mockRestore();
  }
});

it("shows the set's values large between rests, with the set and last time's values below", () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
  try {
    const view = layout(
      { ...content, previous: "47.5 kg × 8" },
      { colorScheme: "light", isStale: false },
    );
    const lines = texts(view.banner);
    expect(lines).toContain("Press");
    expect(lines).toContain("50 kg × 8 reps");
    expect(lines).toContain("set 2 · last 47.5 kg × 8");
    // The exercise isn't repeated as the big figure when there are no values to show.
    const empty = texts(
      layout({ ...content, measurements: "" }, { colorScheme: "light", isStale: false }).banner,
    );
    expect(empty.filter((line) => line === "Press")).toHaveLength(1);
  } finally {
    clock.mockRestore();
  }
});

it("prints secondary lines in the app's secondary ink for the ground", () => {
  for (const [scheme, end, muted] of [
    ["dark", 0, "#A9AEB8"],
    ["light", 0, "#484D57"],
    ["dark", 120_000, "#484D57"],
    ["light", 120_000, "#A9AEB8"],
  ] as const) {
    const title = collect(
      atRest(render(end, scheme)).banner,
      (n) => n.type === "Text" && textOf(n) === "Push",
    );
    expect(modifier(title[0], "foregroundStyle")).toBe(muted);
  }
});

it("doesn't promise a next set during the rest after the last one", () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
  try {
    const last = { ...content, exercise: "All sets logged", set: "", measurements: "", done: 3 };
    const view = layout(
      { ...last, finish: true, restEnd: 120_000 },
      { colorScheme: "dark", isStale: false },
    );
    for (const slot of [view.banner, view.expandedBottom]) {
      const lines = texts(slot);
      expect(lines).toContain("All sets logged");
      expect(lines).not.toContain("next");
    }
  } finally {
    clock.mockRestore();
  }
});

it.each([
  ["a set with reps", {}, ["−1", "+1", "Log"]],
  ["a timed set", { reps: null, repsLead: "" }, ["Log"]],
  ["an activity started before −1 and +1", { reps: undefined, repsLead: undefined }, ["Log"]],
  ["a set Log can't record", { canLog: false, reps: null }, ["Open"]],
  ["a rest", { restKey: "rest", restEnd: 120_000 }, ["−15", "+15", "Skip"]],
  ["a non-interactive activity", { interactive: false }, ["Open"]],
] as const)("offers −1 and +1 beside Log only for %s", (_case, change, expected) => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
  try {
    const view = atRest(
      layout({ ...content, ...change } as WorkoutContent, {
        colorScheme: "dark",
        isStale: false,
      }),
    );
    for (const slot of [view.banner, view.expandedBottom]) expect(controls(slot)).toEqual(expected);
    // In the slot Log has: the Lock Screen gets no extra row.
    const rows = (view.banner as Node).props.children as unknown[];
    expect(rows).toHaveLength((expected as readonly string[]).includes("Skip") ? 4 : 5);
  } finally {
    clock.mockRestore();
  }
});

it("styles −1 and +1 as the rest's −15 and +15, and Log in vermilion", () => {
  const [fewer, more, log] = buttons(render(0, "dark", "dark").banner);
  // A rest inverts the ground, so the light appearance's rest is drawn on the same graphite.
  const [less] = buttons(atRest(render(120_000, "light", "light")).banner);
  const [islandFewer] = buttons(render(0, "dark", "dark").expandedBottom);
  const [islandLess] = buttons(atRest(render(120_000, "dark", "dark")).expandedBottom);
  for (const button of [fewer, more]) {
    for (const name of ["tint", "foregroundStyle", "font"])
      expect(modifier(button, name)).toEqual(modifier(less, name));
  }
  expect(modifier(islandFewer, "tint")).toBe(modifier(islandLess, "tint"));
  expect(modifier(log, "tint")).toBe("#FF5A32");
  // VoiceOver says what −1 and +1 do rather than reading the figures.
  expect([fewer, more].map((b) => (b as Toggle).props.spoken)).toEqual([
    "One rep fewer",
    "One rep more",
  ]);
  const [islandMore] = buttons(render(0, "dark", "dark").expandedBottom).slice(1);
  expect(modifier(islandFewer, "accessibilityLabel")).toBe("One rep fewer");
  expect(modifier(islandMore, "accessibilityLabel")).toBe("One rep more");
});

function adjusted(change: Partial<WorkoutContent>) {
  const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
  try {
    return layout(
      { ...content, token: "leve1.epoch.2.0.digest", ...change },
      { colorScheme: "dark", isStale: false },
    );
  } finally {
    clock.mockRestore();
  }
}

it("offers an explicit Review link after Log could not confirm the save", () => {
  const view = adjusted({ logReviewTarget: "leve1.epoch.2.0.digest:log+2", repsDelta: 2 });
  for (const slot of [view.banner, view.expandedBottom]) {
    expect(controls(slot)).toEqual(["Review"]);
    expect(destinations(slot)).toEqual(["leve-dev:///workout/active"]);
    expect(targets(slot)).toEqual([]);
  }
});

it("keeps the native Log intent background-only even when delivery fails", () => {
  const widgets = dirname(createRequire(import.meta.url).resolve("expo-widgets/package.json"));
  const source = readFileSync(join(widgets, "ios", "Widgets", "AppIntent.swift"), "utf8");
  const intent = source.match(
    /struct LiveActivityUserInteraction: LiveActivityIntent \{[\s\S]*?\n\}/,
  )?.[0];
  expect(intent).toContain("static var openAppWhenRun: Bool = false");
  expect(intent).toContain("static var supportedModes: IntentModes { .background }");
  expect(intent).toMatch(/func perform\(\) async throws -> some IntentResult \{/);
  expect(intent).not.toMatch(
    /opensIntent|requestToContinueInForeground|continueInForeground|ForegroundContinuableIntent/i,
  );
  // A conformance added in an extension would also let the intent bring Leve forward.
  expect(source).not.toMatch(/extension\s+LiveActivityUserInteraction\b/);
});

it.each([
  [0, "log"],
  [2, "log+2"],
  [-1, "log-1"],
  [-5, "log-5"],
])("has Log carry the shown adjustment %s", (repsDelta, action) => {
  const view = adjusted({ repsDelta });
  for (const slot of [view.banner, view.expandedBottom])
    expect(targets(slot)).toEqual([
      "leve1.epoch.2.0.digest:fewer",
      "leve1.epoch.2.0.digest:extra",
      `leve1.epoch.2.0.digest:${action}`,
    ]);
});

it("shows the adjusted count in vermilion, with the count Log would otherwise record below", () => {
  const view = adjusted({ repsDelta: 2, previous: "47.5 kg × 8" });
  for (const slot of [view.banner, view.expandedBottom]) {
    const figure = collect(slot, (n) => n.type === "Text" && textOf(n) === "50 kg × 10 reps");
    const [shown] = figure;
    if (figure.length !== 1 || !shown) throw Error("Expected one adjusted figure");
    const [lead, count, unit] = shown.props.children as [string, Node, string];
    expect([lead, unit]).toEqual(["50 kg × ", " reps"]);
    expect(count.props.children).toBe("10");
    expect(modifier(count, "foregroundStyle")).toBe("#FF5A32");
    // The set's usual caption gives way to the count before −1 and +1.
    expect(texts(slot)).toContain("Target 8");
    expect(texts(slot)).not.toContain("set 2 · last 47.5 kg × 8");
  }
  expect((view.compactTrailing as Node).props.children).toBe("50 kg × 10");
  // Without an adjustment, the figure and caption are as before.
  const plain = adjusted({ previous: "47.5 kg × 8" });
  expect(texts(plain.banner)).toEqual(
    expect.arrayContaining(["50 kg × 8 reps", "set 2 · last 47.5 kg × 8"]),
  );
  expect(texts(plain.banner)).not.toContain("Target 8");
});

it("prints the adjusted count in the deeper vermilion on paper, and the plain one in the island", () => {
  const view = renderWith({ token: "leve1.epoch.2.0.digest", repsDelta: 2 }, 0, "light");
  const countIn = (slot: unknown) => {
    const [figure] = collect(slot, (n) => n.type === "Text" && textOf(n) === "50 kg × 10 reps");
    if (!figure) throw Error("Expected the adjusted figure");
    return (figure.props.children as [string, Node, string])[1];
  };
  expect(modifier(countIn(view.banner), "foregroundStyle")).toBe("#BD320F");
  expect(modifier(countIn(view.expandedBottom), "foregroundStyle")).toBe("#FF5A32");
});

it("adjusts a bodyweight set's reps alone", () => {
  const view = adjusted({
    measurements: "12 reps",
    compact: "12",
    reps: 12,
    repsLead: "",
    repsDelta: -3,
  });
  const figure = collect(view.banner, (n) => n.type === "Text" && textOf(n) === "9 reps");
  const [shown] = figure;
  if (!shown) throw Error("Missing adjusted figure");
  const parts = (shown.props.children as unknown[]).filter((c) => c != null);
  const [count, unit] = parts as [Node, string];
  expect(count.props.children).toBe("9");
  expect(unit).toBe(" reps");
  expect((view.compactTrailing as Node).props.children).toBe("9");
  expect(texts(view.banner)).toContain("Target 12");
});

it("ignores an adjustment on a set without reps", () => {
  const view = adjusted({ reps: null, repsLead: "", measurements: "1:30", repsDelta: 2 });
  expect(targets(view.banner)).toEqual(["leve1.epoch.2.0.digest:log"]);
  expect(texts(view.banner)).toContain("1:30");
  expect(texts(view.banner)).not.toContain("Target 8");
});

it.each([
  [0, "dark"],
  [120_000, "dark"],
  [120_000, "light"],
] as const)("keeps the island's lines on its leading edge (rest end %s, %s)", (end, scheme) => {
  const view = atRest(render(end, scheme));
  // The last modifier must be a frame of exactly the offered width, aligned leading: with no
  // minimum, a line wider than its region would widen the frame and be centred again.
  const pinned = (node: unknown) => {
    const last = (node as Node).props.modifiers?.at(-1);
    const args = last?.args[0] as { minWidth?: number; maxWidth?: number; alignment?: string };
    return (
      last?.$type === "frame" &&
      args.minWidth === 0 &&
      args.maxWidth === Number.POSITIVE_INFINITY &&
      args.alignment === "leading"
    );
  };
  expect((view.expandedLeading as Node).props.children).toBe("Push");
  expect(pinned(view.expandedLeading)).toBe(true);
  // The details column beside the buttons takes the rest of the row, with no Spacer to share it.
  const row = ((view.expandedBottom as Node).props.children as unknown[]).filter((child) =>
    isValidElement(child),
  ) as Node[];
  expect(row.map((child) => child.type)).not.toContain("Spacer");
  const [column] = row.filter((child) => child.type === "VStack");
  expect(pinned(column)).toBe(true);
});

describe("the switch at the rest's end", () => {
  /** Every pair of views a resting layout switches between, with the masks that switch them. */
  function switches(view: LiveActivityLayout) {
    const found: [Node, Node][] = [];
    const visit = (node: unknown) => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!isValidElement(node)) return;
      const children = (node.props as Node["props"]).children;
      if (
        typeName(node) === "ZStack" &&
        Array.isArray(children) &&
        children.length === 2 &&
        children.every((child) => typeName(child) === "Mask")
      ) {
        found.push(children as [Node, Node]);
      }
      visit(children);
    };
    for (const slot of Object.values(view)) visit(slot);
    return found;
  }
  /** The bar a mask is made of, and the group that turns it into an alpha mask. */
  function maskOf(mask: Node) {
    const content = (mask.props.children as Node[])[1] as Node;
    expect(typeName(content)).toBe("MaskContent");
    const group = content.props.children as Node;
    const [ground, bar] = group.props.children as [Node, Node & { props: Record<string, unknown> }];
    return { group, ground, bar };
  }

  it("draws the rest until its end and the set from then on, through masks iOS's timer switches", () => {
    const view = render(120_000, "dark");
    // The banner's cards and their grounds, the island's bottom, leading and minimal slots, and
    // the small banner's figure.
    expect(switches(view)).toHaveLength(6);
    // The set's from the end, under the rest's until then.
    for (const [from, until] of switches(view)) {
      for (const [mask, countsDown] of [
        [until, true],
        [from, false],
      ] as const) {
        const { group, ground, bar } = maskOf(mask);
        // White on black, with enough contrast that the bar's grey track goes black, as alpha.
        // Dimmed first, so the threshold keeps only the near-white fill: a track drawn light grey
        // in the system's light scheme still goes black.
        expect(modifier(group, "brightness")).toBeLessThanOrEqual(-0.4);
        expect(modifier(group, "contrast")).toBeGreaterThanOrEqual(20);
        expect(group.props.modifiers?.at(-1)?.$type).toBe("luminanceToAlpha");
        expect(ground.type).toBe("Rectangle");
        expect(modifier(ground, "foregroundStyle")).toBe("#000000");
        expect(bar.type).toBe("ProgressView");
        expect(modifier(bar, "progressViewStyle")).toBe("linear");
        expect(modifier(bar, "tint")).toBe("#FFFFFF");
        expect((modifier(bar, "scaleEffect") as { y: number }).y).toBeGreaterThanOrEqual(500);
        // Without the bar's own countdown, which the patched renderer hides.
        expect(bar.props.leveHidesValueLabel).toBe(true);
        // Full until the rest's last 50 ms, then empty, or the other way round.
        expect(bar.props.countsDown).toBe(countsDown);
        expect(bar.props.timerInterval).toEqual({
          lower: new Date(119_950),
          upper: new Date(120_000),
        });
      }
    }
  });

  it.each([
    ["a set with reps", {}],
    ["a timed set", { reps: null, repsLead: "" }],
    ["a set Log can't record", { canLog: false }],
    ["the last set's rest", { exercise: "All sets logged", set: "", finish: true }],
  ] as const)(
    "shows %s after the rest as between rests, with Ready for its buttons",
    (_case, change) => {
      const env = { colorScheme: "light", isStale: false } as const;
      const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
      try {
        const between = layout({ ...content, ...change } as WorkoutContent, env);
        const after = afterRest(
          layout({ ...content, ...change, restEnd: 120_000 } as WorkoutContent, env),
        );
        for (const slot of ["banner", "expandedBottom", "compactLeading", "minimal"] as const)
          expect(texts(after[slot])).toEqual(texts(between[slot]));
        for (const slot of ["banner", "expandedBottom"] as const)
          expect(controls(after[slot])).toEqual(["Ready"]);
      } finally {
        clock.mockRestore();
      }
    },
  );

  it("keeps Open in both views when the activity takes no taps", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
    try {
      const view = layout(
        { ...content, interactive: false, restEnd: 120_000 },
        { colorScheme: "dark", isStale: false },
      );
      for (const shownView of [atRest(view), afterRest(view)])
        for (const slot of ["banner", "expandedBottom"] as const) {
          expect(controls(shownView[slot])).toEqual(["Open"]);
          expect(targets(shownView[slot])).toEqual([]);
        }
    } finally {
      clock.mockRestore();
    }
  });

  it("draws one view, with nothing to switch, between rests and once iOS marks the rest stale", () => {
    expect(switches(render(0, "dark"))).toEqual([]);
    const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
    try {
      const stale = layout(
        { ...content, restEnd: 120_000 },
        { colorScheme: "dark", isStale: true },
      );
      expect(switches(stale)).toEqual([]);
      expect(controls(stale.banner)).toEqual(["−1", "+1", "Log"]);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("the buttons while resting", () => {
  /** Each button of a slot, with the width of its place. */
  const places = (slot: unknown) =>
    buttons(slot).map((b) => ({
      target: (b.props as { target?: string }).target,
      width: (modifier(b, "frame") as { width?: number } | undefined)?.width,
    }));

  it.each([
    ["a set with reps", {}],
    ["a timed set", { reps: null, repsLead: "" }],
    ["a set Log can't record", { canLog: false }],
  ] as const)("put Ready under Skip, with the rest's view on top, for %s", (_case, change) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
    try {
      const view = layout(
        { ...content, ...change, restKey: "k", restEnd: 120_000 } as WorkoutContent,
        { colorScheme: "dark", isStale: false },
      );
      for (const slot of ["banner", "expandedBottom"] as const) {
        const until = places(atRest(view)[slot]);
        const after = places(afterRest(view)[slot]);
        // Right-aligned rows: Ready is centred in the width Skip is centred in, at the row's end.
        expect(after).toEqual([until.at(-1)]);
        expect(after[0]?.width).toBeGreaterThan(0);
      }
      // The banner's two cards are drawn from the top, with the buttons' row second in each, at
      // one height.
      const cards = bannerParts(view.banner).cards as Node & {
        props: { alignment?: string };
      };
      expect(cards.props.alignment).toBe("top");
      const rowOf = (card: unknown) =>
        ((card as Node).props.children as unknown[]).filter(Boolean)[1] as Node;
      const rows = [atRest(view).banner, afterRest(view).banner].map(rowOf);
      for (const row of rows) expect(modifier(row, "frame")).toEqual({ height: 58 });
      expect(controls(rows[0])).toContain("Skip");
      expect(controls(rows[1])).toEqual(["Ready"]);
      // The rest's view lies on top, so its buttons take the taps while it shows.
      const [from, until] = cards.props.children as [Node, Node];
      expect(layer(view.banner, 0)).toBe((until.props.children as unknown[])[0]);
      expect(layer(view.banner, 1)).toBe((from.props.children as unknown[])[0]);
    } finally {
      clock.mockRestore();
    }
  });

  it("leaves VoiceOver the rest's view", () => {
    const view = render(120_000, "dark");
    // The banner's cards: the set's mask, then the rest's over it.
    const { cards, check } = bannerParts(view.banner);
    const [from, until] = cards.props.children as Node[];
    expect(modifier(from, "accessibilityHidden")).toBe(true);
    expect(modifier(until, "accessibilityHidden")).toBeUndefined();
    // And its Skip, rather than the toggle over it.
    expect(modifier(toggles(check)[0], "accessibilityHidden")).toBe(true);
  });
});

describe("the Lock Screen's buttons as toggles", () => {
  function drawn(change: Partial<WorkoutContent> = {}, colorScheme: "dark" | "light" = "dark") {
    const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
    try {
      return layout(
        { ...content, token: "leve1.epoch.2.0.digest", restKey: "k", ...change } as WorkoutContent,
        { colorScheme, isStale: false },
      );
    } finally {
      clock.mockRestore();
    }
  }
  const byLabel = (slot: unknown) =>
    Object.fromEntries(toggles(slot).map((t) => [t.props.label, t.props]));

  it("make every button one, each holding its own pill alone", () => {
    for (const [change, expected, plain] of [
      [{}, ["−1", "+1", "Log"], []],
      [{ reps: null }, ["Log"], []],
      // Skip and Ready are buttons, with one toggle over both.
      [{ restEnd: 120_000 }, ["−15", "+15", "Skip"], ["Ready", "Skip"]],
    ] as const) {
      const { banner } = drawn(change);
      expect(toggles(banner).map((t) => t.props.label)).toEqual(expected);
      const left = buttons(banner).filter((b) => b.type === "Button");
      expect(left.map((b) => (b.props as { label?: string }).label)).toEqual(plain);
      for (const toggle of toggles(banner)) expect(toggle.props.children ?? null).toBeNull();
    }
  });

  it.each(["dark", "light"] as const)(
    "fill the ones that adjust, in solid ink, and check Log (%s)",
    (scheme) => {
      const set = byLabel(drawn({}, scheme).banner);
      const rest = byLabel(drawn({ restEnd: 120_000 }, scheme).banner);
      const [setInk, setGround, restInk, restGround] =
        scheme === "dark"
          ? [bone, darkGround, graphite, paperGround]
          : [graphite, paperGround, bone, darkGround];
      for (const label of ["−1", "+1"])
        expect(set[label]).toMatchObject({ pressedFill: setInk, pressedText: setGround });
      for (const label of ["−15", "+15"])
        expect(rest[label]).toMatchObject({ pressedFill: restInk, pressedText: restGround });
      // Without a fill of its own, the patch draws a check.
      expect(set.Log?.pressedFill).toBeUndefined();
      expect(set.Log?.spokenPressed).toBe("Logged");
    },
  );

  it.each(["dark", "light"] as const)(
    "lay one toggle over Skip and Ready, which checks whichever shows (%s)",
    (scheme) => {
      const view = drawn({ restEnd: 120_000 }, scheme);
      const { cards, check } = bannerParts(view.banner);
      // The hidden rest's card still takes taps: a check inside it would never show on Ready.
      expect(toggles(cards).map((t) => t.props.label)).toEqual(["−15", "+15"]);
      const [toggle, ...more] = toggles(check);
      expect(more).toEqual([]);
      const button = (which: 0 | 1) =>
        buttons(layer(view.banner, which)).find((b) => b.type === "Button") as Node & {
          props: { label?: string; target?: string };
        };
      const [skip, ready] = [button(0), button(1)];
      // A tap that misses the toggle reaches a button that does the same.
      expect(skip.props.target).toBe(toggle?.props.target);
      expect(ready.props.target).toBe(toggle?.props.target);
      // The check covers each in its own colours, and nothing is drawn pressed but the check.
      expect(toggle?.props).toMatchObject({
        label: skip.props.label,
        fill: modifier(skip, "tint"),
        text: modifier(skip, "foregroundStyle"),
        nextLabel: ready.props.label,
        nextFill: modifier(ready, "tint"),
        nextText: modifier(ready, "foregroundStyle"),
        switchAt: 120_000,
      });
      expect(toggle?.props.pressedFill).toBeUndefined();
      // In their place on each card: drawn from the same corner, last in a row that ends with them,
      // with the same padding, spacing, header, row, width and text.
      const over = ((view.banner as Node).props.children as Node[])[0] as Node;
      expect((over.props as { alignment?: string }).alignment).toBe("top");
      const inRow = (node: unknown) => {
        const row = ((node as Node).props.children as unknown[]).filter(Boolean)[1] as Node;
        return (row.props.children as unknown[]).filter(Boolean);
      };
      expect(inRow(check).map(typeName)).toEqual(["Spacer", "ZStack"]);
      expect(inRow(check)[1]).toBe(toggle);
      for (const which of [0, 1] as const) {
        const [spacer, last] = inRow(layer(view.banner, which)).slice(-2);
        expect(typeName(spacer)).toBe("Spacer");
        expect(buttons(last).at(-1)).toBe(button(which));
      }
      const spacing = (node: unknown) => {
        const { alignment, spacing } = (node as { props: Record<string, unknown> }).props;
        return { alignment, spacing, padding: modifier(node, "padding") };
      };
      const line = (node: unknown, i: number) =>
        modifier(((node as Node).props.children as unknown[]).filter(Boolean)[i], "frame");
      expect(line(check, 0)).toEqual({ height: expect.any(Number) });
      for (const which of [0, 1] as const) {
        const card = layer(view.banner, which);
        expect(spacing(check)).toEqual(spacing(card));
        expect(line(check, 0)).toEqual(line(card, 0));
        expect(line(check, 1)).toEqual(line(card, 1));
        for (const name of ["frame", "font", "buttonStyle", "fixedSize"])
          expect(modifier(toggle, name)).toEqual(modifier(button(which), name));
      }
    },
  );

  it("change their mark with each update, so a pressed one is drawn unpressed again", () => {
    const mark = (change: Partial<WorkoutContent>) => toggles(drawn(change).banner)[0]?.props.mark;
    const marks = [
      mark({}),
      mark({ repsDelta: 1 }),
      mark({ token: "leve1.epoch.3.0.digest" }),
      // A tap that changed nothing, or −1 then +1: the same content with the native mark.
      mark({ leveRedrawn: 5 }),
      mark({ restEnd: 120_000 }),
      mark({ restEnd: 135_000 }),
    ];
    expect(new Set(marks).size).toBe(marks.length);
  });

  it("carry what the patched renderer reads", () => {
    const widgets = dirname(createRequire(import.meta.url).resolve("expo-widgets/package.json"));
    const read = (file: string) => readFileSync(join(widgets, "ios", "Widgets", file), "utf8");
    expect(read("ViewRenderer.swift")).toMatch(
      /\["leveTapToggle"\] as\? Bool == true \{\s*return renderWithModifiers\(LeveTapToggleView\.self/,
    );
    const toggle = read("LeveTapToggle.swift");
    // A new mark is a new toggle, drawn unpressed.
    expect(toggle).toContain(".id(props.mark");
    // The check moves from Skip to Ready through the cards' own mask, which the patch repeats.
    const banner = drawn({ restEnd: 120_000 }).banner;
    const mask = collect(banner, (n) => modifier(n, "brightness") !== undefined)[0] as Node;
    const bar = (mask.props.children as Node[])[1] as Node & {
      props: { timerInterval: { lower: Date } };
    };
    const window = (120_000 - bar.props.timerInterval.lower.getTime()) / 1000;
    for (const part of [
      `addingTimeInterval(-${window})`,
      `.brightness(${modifier(mask, "brightness")})`,
      `.contrast(${modifier(mask, "contrast")})`,
      `y: ${(modifier(bar, "scaleEffect") as { y: number }).y})`,
    ])
      expect(toggle).toContain(part);
    const fields = [...toggle.matchAll(/@Field var (\w+):/g)].map((m) => m[1]);
    const sent = [drawn(), drawn({ restEnd: 120_000 })].flatMap((view) =>
      toggles(view.banner).flatMap((t) => Object.keys(t.props)),
    );
    expect(new Set(sent)).toEqual(new Set([...fields, "modifiers", "children"]));
  });

  it("are styled as the buttons they replace", () => {
    for (const change of [{}, { restEnd: 120_000 }]) {
      // In the dark appearance's set, and the light one's rest, the card is as dark as the island.
      const view = atRest(drawn(change, "restEnd" in change ? "light" : "dark"));
      const island = buttons(view.expandedBottom);
      buttons(view.banner).forEach((toggle, i) => {
        // The patch draws the pill in these, over the modifiers around it.
        if (toggle.type !== "Button")
          expect((toggle as Toggle).props).toMatchObject({
            fill: modifier(island[i], "tint"),
            text: modifier(island[i], "foregroundStyle"),
          });
        for (const name of [
          "buttonStyle",
          "tint",
          "foregroundStyle",
          "font",
          "lineLimit",
          "fixedSize",
          "frame",
        ])
          expect(modifier(toggle, name)).toEqual(modifier(island[i], name));
      });
    }
  });

  it("run the adjustment the set shows", () => {
    expect(byLabel(drawn({ repsDelta: 2 }).banner).Log?.target).toBe(
      "leve1.epoch.2.0.digest:log+2",
    );
  });

  it("leave the island its buttons", () => {
    for (const change of [{}, { restEnd: 120_000 }]) {
      const view = drawn(change);
      expect(toggles(view.expandedBottom)).toEqual([]);
      expect(buttons(view.expandedBottom).length).toBeGreaterThan(0);
    }
  });

  it.each([
    ["once Log couldn't confirm the save", { logReviewTarget: "leve1.epoch.2.0.digest:log" }],
    ["for a set Log can't record", { canLog: false }],
    ["for an activity that takes no taps", { interactive: false }],
    ["for a rest that takes no taps", { interactive: false, restEnd: 120_000 }],
  ] as const)("are not drawn %s", (_, change) => {
    expect(toggles(drawn(change).banner)).toEqual([]);
  });

  it("pulses the figures while a tap's intent runs", () => {
    const figures = (node: unknown) =>
      collect(node, (n) => n.type === "Text" && modifier(n, "minimumScaleFactor") === 0.6);
    for (const banner of [atRest(render(120_000, "dark")).banner, drawn().banner]) {
      expect(figures(banner).length).toBeGreaterThan(0);
      for (const figure of figures(banner))
        expect(figure.props.modifiers?.map((m) => m.$type)).toContain("invalidatableContent");
    }
  });
});
