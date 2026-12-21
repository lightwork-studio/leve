import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  type StyleProp,
  StyleSheet,
  Text,
  type TextStyle,
  View,
  type ViewStyle,
} from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle, Defs, RadialGradient, Stop } from "react-native-svg";
import { easeOut } from "../motion.ts";

/*
 * The year in review's moves. Each slide is mounted when it is shown, so everything here plays once
 * on mount. Reduced motion shows the end state at once and stops the drifting backdrop.
 */

/** Fades in as it rises into place, after `delay` ms. */
export function Rise({
  delay = 0,
  distance = 24,
  duration = 520,
  style,
  children,
}: {
  delay?: number;
  distance?: number;
  duration?: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const shown = useSharedValue(reduced ? 1 : 0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: an entrance runs once, at mount.
  useEffect(() => {
    if (reduced) return;
    shown.value = withDelay(delay, withTiming(1, { duration, easing: easeOut }));
  }, []);
  const animated = useAnimatedStyle(() => ({
    opacity: shown.value,
    transform: [{ translateY: (1 - shown.value) * distance }],
  }));
  return <Animated.View style={[style, animated]}>{children}</Animated.View>;
}

/** Springs up from small, after `delay` ms: for marks that land (a diamond, an emoji). */
export function Pop({
  delay = 0,
  style,
  children,
}: {
  delay?: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const shown = useSharedValue(reduced ? 1 : 0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: an entrance runs once, at mount.
  useEffect(() => {
    if (reduced) return;
    shown.value = withDelay(delay, withSpring(1, { damping: 11, stiffness: 180, mass: 0.8 }));
  }, []);
  const animated = useAnimatedStyle(() => ({
    opacity: Math.min(1, shown.value * 2),
    transform: [{ scale: 0.3 + 0.7 * shown.value }],
  }));
  return <Animated.View style={[style, animated]}>{children}</Animated.View>;
}

/** A bar that grows from its foot to `share` (0 to 1) of `height`, after `delay` ms. */
export function GrowBar({
  share,
  height,
  delay = 0,
  color,
  style,
}: {
  share: number;
  height: number;
  delay?: number;
  color: string;
  style?: StyleProp<ViewStyle>;
}) {
  const reduced = useReducedMotion();
  const grown = useSharedValue(reduced ? 1 : 0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: an entrance runs once, at mount.
  useEffect(() => {
    if (reduced) return;
    grown.value = withDelay(delay, withTiming(1, { duration: 700, easing: easeOut }));
  }, []);
  const full = Math.max(share > 0 ? 3 : 0, share * height);
  const animated = useAnimatedStyle(() => ({ height: full * grown.value }));
  return (
    <View style={[{ height, justifyContent: "flex-end" }, style]}>
      <Animated.View style={[{ backgroundColor: color, borderRadius: 3 }, animated]} />
    </View>
  );
}

/** Reveals its content from the left over `duration` ms, after `delay` ms: a sweep. */
export function Sweep({
  delay = 0,
  duration = 600,
  width,
  style,
  children,
}: {
  delay?: number;
  duration?: number;
  /** The content's own width, which the reveal runs across. */
  width: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const shown = useSharedValue(reduced ? 1 : 0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: an entrance runs once, at mount.
  useEffect(() => {
    if (reduced) return;
    shown.value = withDelay(delay, withTiming(1, { duration, easing: Easing.out(Easing.quad) }));
  }, []);
  const animated = useAnimatedStyle(() => ({ width: width * shown.value }));
  return (
    <Animated.View style={[{ overflow: "hidden" }, style, animated]}>
      <View style={{ width }}>{children}</View>
    </Animated.View>
  );
}

/** A number that runs from `from` to `to` after `delay` ms, written by `format`. */
export function Tween({
  from = 0,
  to,
  delay = 0,
  duration = 1200,
  format,
  style,
}: {
  from?: number;
  to: number;
  delay?: number;
  duration?: number;
  format: (value: number) => string;
  style?: StyleProp<TextStyle>;
}) {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(reduced ? to : from);
  useEffect(() => {
    if (reduced) return setShown(to);
    let frame = 0;
    let start: number | null = null;
    const step = (time: number) => {
      start ??= time + delay;
      const t = Math.min(1, Math.max(0, (time - start) / duration));
      setShown(from + (to - from) * (1 - (1 - t) ** 4));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [from, to, delay, duration, reduced]);
  return (
    <Text accessibilityLabel={format(to)} style={style}>
      {format(shown)}
    </Text>
  );
}

/** Text that appears one word after another, each rising a little. */
export function Words({
  text,
  delay = 0,
  step = 70,
  style,
  lineStyle,
}: {
  text: string;
  delay?: number;
  step?: number;
  style: StyleProp<TextStyle>;
  lineStyle?: StyleProp<ViewStyle>;
}) {
  const words = text.split(" ");
  return (
    <View
      accessible
      accessibilityLabel={text}
      style={[{ flexDirection: "row", flexWrap: "wrap" }, lineStyle]}
    >
      {words.map((word, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: words repeat, and their order is fixed.
        <Rise key={i} delay={delay + i * step} distance={14} duration={420}>
          <Text style={style}>
            {word}
            {i < words.length - 1 ? " " : ""}
          </Text>
        </Rise>
      ))}
    </View>
  );
}

/** One soft disc of the backdrop, drifting and breathing on its own loop. */
/** A CSS colour as its opaque part and its alpha: "rgba(255, 90, 44, 0.4)" → rgb(255, 90, 44), 0.4. */
export function splitAlpha(color: string): { rgb: string; alpha: number } {
  const rgba = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(color);
  if (rgba) return { rgb: `rgb(${rgba[1]}, ${rgba[2]}, ${rgba[3]})`, alpha: Number(rgba[4]) };
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(color);
  if (hex) return { rgb: `#${hex[1]}`, alpha: Number.parseInt(hex[2] ?? "ff", 16) / 255 };
  return { rgb: color, alpha: 1 };
}

function Orb({
  id,
  color,
  size,
  x,
  y,
  period,
  reach,
}: {
  id: string;
  color: string;
  size: number;
  x: number;
  y: number;
  period: number;
  reach: number;
}) {
  const reduced = useReducedMotion();
  const t = useSharedValue(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the loop starts once, at mount.
  useEffect(() => {
    if (reduced) return;
    t.value = withRepeat(
      withSequence(
        withTiming(1, { duration: period, easing: Easing.inOut(Easing.sin) }),
        withTiming(0, { duration: period, easing: Easing.inOut(Easing.sin) }),
      ),
      -1,
    );
  }, []);
  const animated = useAnimatedStyle(() => ({
    transform: [
      { translateX: (t.value - 0.5) * reach },
      { translateY: (0.5 - t.value) * reach * 0.6 },
      { scale: 0.9 + 0.2 * t.value },
    ],
  }));
  // A glow rather than a disc: the colour fades out to its edge. Its alpha goes into the stops'
  // opacity, because iOS and Android draw a stop colour's own alpha as solid.
  const { rgb, alpha } = splitAlpha(color);
  return (
    <Animated.View
      style={[
        { position: "absolute", left: x - size / 2, top: y - size / 2, width: size, height: size },
        animated,
      ]}
    >
      <Svg width={size} height={size}>
        <Defs>
          <RadialGradient id={id} cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor={rgb} stopOpacity={alpha} />
            <Stop offset="0.55" stopColor={rgb} stopOpacity={0.55 * alpha} />
            <Stop offset="1" stopColor={rgb} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Circle cx={size / 2} cy={size / 2} r={size / 2} fill={`url(#${id})`} />
      </Svg>
    </Animated.View>
  );
}

/**
 * Slow, drifting discs behind a slide, so it never sits still: the moving ground a story has.
 * `seed` places them differently on each slide.
 */
export function Backdrop({
  colors,
  width,
  height,
  seed = 0,
}: {
  colors: readonly string[];
  width: number;
  height: number;
  seed?: number;
}) {
  // Fixed per seed, so a slide's discs don't jump when it renders again.
  const placed = useRef(
    colors.map((color, i) => {
      const r = (n: number) => {
        const v = Math.sin((seed + 1) * 12.9898 + (i + 1) * 78.233 + n * 37.719) * 43758.5453;
        return v - Math.floor(v);
      };
      return {
        color,
        size: Math.max(width, height) * (0.85 + 0.45 * r(1)),
        x: width * (0.1 + 0.8 * r(2)),
        y: height * (0.1 + 0.8 * r(3)),
        period: 5200 + 2600 * r(4),
        reach: 60 + 80 * r(5),
      };
    }),
  ).current;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: "hidden" }]}>
      {placed.map((orb, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the discs are fixed for the slide.
        <Orb key={i} id={`wrapped-orb-${seed}-${i}`} {...orb} />
      ))}
    </View>
  );
}

/** A glyph that spins slowly forever (the lifter-type reveal's rays). */
export function Spin({ period = 24_000, children }: { period?: number; children: ReactNode }) {
  const reduced = useReducedMotion();
  const turn = useSharedValue(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the loop starts once, at mount.
  useEffect(() => {
    if (reduced) return;
    turn.value = withRepeat(withTiming(1, { duration: period, easing: Easing.linear }), -1);
  }, []);
  const animated = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 360}deg` }] }));
  return <Animated.View style={animated}>{children}</Animated.View>;
}
