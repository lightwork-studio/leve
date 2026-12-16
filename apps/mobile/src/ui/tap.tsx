import { type ComponentProps, useEffect, useRef } from "react";
import {
  type GestureResponderEvent,
  type HostInstance,
  Platform,
  Pressable,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { emphasised, pressScale, spring } from "./motion.ts";

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type TapProps = Omit<ComponentProps<typeof Pressable>, "style"> & {
  style?: StyleProp<ViewStyle>;
  /** How far it shrinks while held; 1 keeps it still. */
  scaleTo?: number;
  /**
   * Presses as the finger lands rather than as it lifts, and never holds the touch, so a key
   * pressed before the last finger has lifted counts too and no other control waits for it. For
   * keys typed in quick bursts, such as a number pad, and only where nothing scrolls or drags
   * under them. Browsers have their own clicks, so they keep the ordinary press.
   */
  pressOnTouch?: boolean;
};

/**
 * A Pressable that gives way under the finger: it shrinks a little at once while held, then springs
 * back. Use it for anything tappable, so every control answers a touch the same way. It doesn't dim:
 * on filled buttons that only muddies the colour.
 */
export function Tap({ pressOnTouch = false, ...props }: TapProps) {
  if (pressOnTouch && Platform.OS !== "web") return <TouchTap {...props} />;
  return <PressTap {...props} />;
}

function usePressFeedback(scaleTo: number) {
  const held = useSharedValue(0);
  const style = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - held.value * (1 - scaleTo) }],
  }));
  return {
    style,
    down: () => {
      held.value = withTiming(1, { duration: 80, easing: emphasised });
    },
    up: () => {
      held.value = withSpring(0, spring);
    },
  };
}

function PressTap({ style, scaleTo = pressScale, onPressIn, onPressOut, ...props }: TapProps) {
  const feedback = usePressFeedback(scaleTo);
  return (
    <AnimatedPressable
      aria-checked={props.accessibilityState?.checked}
      aria-expanded={props.accessibilityState?.expanded}
      {...props}
      onPressIn={(event) => {
        feedback.down();
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        feedback.up();
        onPressOut?.(event);
      }}
      style={[style, feedback.style]}
    />
  );
}

interface TouchKey {
  bounds(): { left: number; top: number; right: number; bottom: number } | undefined;
  land(event: GestureResponderEvent): void;
  lift(): void;
}

// Android sends every later finger of a touch to the view the first finger landed on. The mounted
// keys are kept here so that view can hand the finger to the key it really landed on.
const touchKeys = new Set<TouchKey>();
/** The key each finger is holding on Android, by touch identifier. */
const heldKeys = new Map<number, TouchKey>();

function keyAt(x: number, y: number): TouchKey | undefined {
  for (const key of touchKeys) {
    const box = key.bounds();
    if (box && x >= box.left && x < box.right && y >= box.top && y < box.bottom) return key;
  }
  return undefined;
}

/**
 * A key pressed by its touches alone. React Native gives one control a touch at a time: while a
 * finger rests on one Pressable, a second finger landing on another reaches neither, so a quick
 * "1" then "0" typed with two thumbs came out as "1". Touch events reach every view a finger lands
 * on, so each landing presses this key at once, however many other fingers are down, and the key
 * never claims the touch from anything else (a set's check, say).
 */
function TouchTap({
  style,
  scaleTo = pressScale,
  onPress,
  onPressIn: _onPressIn,
  onPressOut: _onPressOut,
  onLongPress: _onLongPress,
  disabled,
  children,
  ...props
}: Omit<TapProps, "pressOnTouch">) {
  const feedback = usePressFeedback(scaleTo);
  // Fingers on the key now, so it stays down until the last one lifts.
  const fingers = useRef(0);
  const off = !!disabled || !!props.accessibilityState?.disabled;
  const land = (event: GestureResponderEvent) => {
    if (off) return;
    fingers.current += 1;
    feedback.down();
    onPress?.(event);
  };
  const lift = (all: boolean) => {
    fingers.current = all ? 0 : Math.max(0, fingers.current - 1);
    if (fingers.current === 0) feedback.up();
  };
  const android = Platform.OS === "android";
  const view = useRef<HostInstance>(null);
  const latest = useRef({ land, lift });
  latest.current = { land, lift };
  const key = useRef<TouchKey>({
    bounds: () => view.current?.getBoundingClientRect(),
    land: (event) => latest.current.land(event),
    lift: () => latest.current.lift(false),
  }).current;
  useEffect(() => {
    if (!android) return;
    touchKeys.add(key);
    return () => {
      touchKeys.delete(key);
      for (const [finger, held] of heldKeys) if (held === key) heldKeys.delete(finger);
    };
  }, [android, key]);
  const landed = (event: GestureResponderEvent) => {
    if (!android) return land(event);
    const { changedTouches, touches } = event.nativeEvent;
    for (const touch of changedTouches) {
      const hit = touches.length > 1 ? keyAt(touch.pageX, touch.pageY) : key;
      if (!hit) continue;
      heldKeys.set(touch.identifier, hit);
      hit.land(event);
    }
  };
  const lifted = (event: GestureResponderEvent) => {
    if (!android) return lift(false);
    for (const { identifier } of event.nativeEvent.changedTouches) {
      heldKeys.get(identifier)?.lift();
      heldKeys.delete(identifier);
    }
  };
  const cancelled = () => {
    // Android cancels the whole touch, so every finger's key comes up.
    for (const held of heldKeys.values()) held.lift();
    heldKeys.clear();
    lift(true);
  };
  return (
    <Animated.View
      {...props}
      ref={view}
      accessible={props.accessible ?? true}
      collapsable={false}
      // VoiceOver activates it here instead of with a made-up touch, so a double tap presses once.
      onAccessibilityTap={off ? undefined : () => onPress?.(undefined as never)}
      // TalkBack and a hardware keyboard click it, which a touch never does.
      {...(android && { focusable: !off, onClick: off ? undefined : onPress })}
      onTouchStart={landed}
      onTouchEnd={lifted}
      onTouchCancel={cancelled}
      style={[style, feedback.style]}
    >
      {typeof children === "function" ? children({ pressed: false }) : children}
    </Animated.View>
  );
}
