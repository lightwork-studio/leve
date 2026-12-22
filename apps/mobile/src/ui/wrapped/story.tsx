import { StatusBar } from "expo-status-bar";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  type GestureResponderEvent,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { haptic } from "../haptics.ts";
import { CloseIcon } from "../icons.tsx";
import { Tap } from "../tap.tsx";

/** A slide's ground and inks. */
export interface Ground {
  bg: string;
  fg: string;
  fg2: string;
  accent: string;
  /** Whether the ground is dark, for the status bar and the progress marks. */
  dark: boolean;
}

export interface Slide {
  key: string;
  ground: Ground;
  /** How long it shows before the next, in ms. The last slide stays. */
  duration: number;
  /** What a screen reader says for the slide. */
  spoken: string;
  render: (size: { width: number; height: number }) => ReactNode;
  /** Buttons at the foot, outside the tap areas. */
  footer?: ReactNode;
}

/** The share of the width, from the left, that goes back a slide. */
export const BACK_AREA = 0.3;

/**
 * Slides told like a story: they move on by themselves, marks at the top show how far along it
 * is, a tap on the right goes on and on the left goes back, and holding pauses. With a screen
 * reader on, nothing moves on by itself and swipes up or down go between slides.
 */
export function Story({
  slides,
  index,
  onIndex,
  onClose,
}: {
  slides: readonly Slide[];
  index: number;
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const size = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [held, setHeld] = useState(false);
  const [reader, setReader] = useState(false);
  const slide = slides[index] as Slide;
  const last = index === slides.length - 1;
  const progress = useSharedValue(0);
  // Time already shown of the current slide, so a pause resumes where it stopped.
  const shown = useRef({ index, ms: 0 });

  useEffect(() => {
    let live = true;
    AccessibilityInfo.isScreenReaderEnabled().then(
      (on) => live && setReader(on),
      () => {},
    );
    const sub = AccessibilityInfo.addEventListener("screenReaderChanged", setReader);
    return () => {
      live = false;
      sub.remove();
    };
  }, []);

  const go = useCallback(
    (to: number) => {
      if (to < 0 || to >= slides.length) return;
      shown.current = { index: to, ms: 0 };
      progress.value = 0;
      onIndex(to);
    },
    [slides.length, onIndex, progress],
  );
  const next = useCallback(() => {
    if (last) onClose();
    else go(index + 1);
  }, [last, onClose, go, index]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: progress is a shared value.
  useEffect(() => {
    if (shown.current.index !== index) shown.current = { index, ms: 0 };
    if (reader) {
      progress.value = 1;
      return;
    }
    if (held) return;
    const left = Math.max(0, slide.duration - shown.current.ms);
    const started = Date.now();
    progress.value = shown.current.ms / slide.duration;
    progress.value = withTiming(1, { duration: left, easing: Easing.linear });
    // The last slide fills its mark and stays.
    const timer = last ? undefined : setTimeout(() => go(index + 1), left);
    return () => {
      clearTimeout(timer);
      cancelAnimation(progress);
      if (shown.current.index === index) shown.current.ms += Date.now() - started;
    };
  }, [index, held, reader, slide.duration, last, go]);

  // Keys in a browser: arrows and space step, Escape closes.
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowRight" || event.key === " ") next();
      else if (event.key === "ArrowLeft") go(index - 1);
      else if (event.key === "Escape") onClose();
      else return;
      event.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [next, go, index, onClose]);

  const spokenAt = (at: number) =>
    `Year in review, ${at + 1} of ${slides.length}. ${slides[at]?.spoken ?? ""}`;

  const onPress = (event: GestureResponderEvent) => {
    haptic.select();
    if (event.nativeEvent.pageX < size.width * BACK_AREA) go(index - 1);
    else next();
  };

  const { ground } = slide;
  const mark = ground.dark ? "rgba(243, 241, 236, 0.28)" : "rgba(16, 18, 23, 0.2)";
  const markFill = ground.dark ? "#F3F1EC" : "#101217";
  return (
    <View style={[styles.fill, { backgroundColor: ground.bg }]}>
      <StatusBar style={ground.dark ? "light" : "dark"} />
      <Pressable
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={spokenAt(index)}
        accessibilityHint={
          Platform.OS === "ios"
            ? "Swipe up or down for the next or previous one."
            : "Use the adjust actions for the next or previous one."
        }
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }, { name: "activate" }]}
        onAccessibilityAction={(event) => {
          const action = event.nativeEvent.actionName;
          const to = action === "decrement" ? index - 1 : index + 1;
          if (action === "decrement") go(to);
          else if (action === "increment" || action === "activate") next();
          else return;
          // Screen readers read an adjusted element before it has drawn the new slide, so the new
          // slide is said here rather than left to the label.
          if (to >= 0 && to < slides.length)
            AccessibilityInfo.announceForAccessibility(spokenAt(to));
        }}
        onPress={onPress}
        onLongPress={() => setHeld(true)}
        onPressOut={() => setHeld(false)}
        delayLongPress={220}
        style={styles.fill}
      >
        <View key={slide.key} style={styles.fill}>
          {slide.render(size)}
        </View>
      </Pressable>
      <View pointerEvents="box-none" style={[styles.top, { paddingTop: insets.top + 8 }]}>
        <View style={styles.marks} importantForAccessibility="no-hide-descendants">
          {slides.map((s, i) => (
            <View key={s.key} style={[styles.mark, { backgroundColor: mark }]}>
              {i < index ? (
                <View style={[styles.markFill, { backgroundColor: markFill }]} />
              ) : i === index ? (
                <Filling progress={progress} color={markFill} />
              ) : null}
            </View>
          ))}
        </View>
        <Tap
          accessibilityRole="button"
          accessibilityLabel="Close year in review"
          onPress={onClose}
          hitSlop={8}
          style={styles.close}
        >
          <CloseIcon color={ground.fg} size={22} />
        </Tap>
      </View>
      {slide.footer ? (
        <View
          pointerEvents="box-none"
          style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) + 8 }]}
        >
          {slide.footer}
        </View>
      ) : null}
    </View>
  );
}

function Filling({
  progress,
  color,
}: {
  progress: ReturnType<typeof useSharedValue<number>>;
  color: string;
}) {
  const animated = useAnimatedStyle(() => ({ width: `${progress.value * 100}%` }));
  return <Animated.View style={[styles.markFill, { backgroundColor: color }, animated]} />;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  top: { position: "absolute", top: 0, left: 0, right: 0, paddingHorizontal: 10 },
  marks: { flexDirection: "row", gap: 4 },
  mark: { flex: 1, height: 3, borderRadius: 2, overflow: "hidden" },
  markFill: { position: "absolute", left: 0, top: 0, bottom: 0, width: "100%", borderRadius: 2 },
  close: {
    alignSelf: "flex-end",
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  footer: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 24,
    gap: 10,
  },
});
