import { type ComponentProps, useRef } from "react";
import {
  type GestureResponderEvent,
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
   * under them. iOS only: Android sends every later finger to the first finger's view, and browsers
   * have their own clicks, so both keep the ordinary press.
   */
  pressOnTouch?: boolean;
};

/**
 * A Pressable that gives way under the finger: it shrinks a little at once while held, then springs
 * back. Use it for anything tappable, so every control answers a touch the same way. It doesn't dim:
 * on filled buttons that only muddies the colour.
 */
export function Tap({ pressOnTouch = false, ...props }: TapProps) {
  if (pressOnTouch && Platform.OS === "ios") return <TouchTap {...props} />;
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
  const lift = (all: boolean) => {
    fingers.current = all ? 0 : Math.max(0, fingers.current - 1);
    if (fingers.current === 0) feedback.up();
  };
  return (
    <Animated.View
      {...props}
      accessible={props.accessible ?? true}
      collapsable={false}
      // VoiceOver activates it here instead of with a made-up touch, so a double tap presses once.
      onAccessibilityTap={off ? undefined : () => onPress?.(undefined as never)}
      onTouchStart={(event: GestureResponderEvent) => {
        if (off) return;
        fingers.current += 1;
        feedback.down();
        onPress?.(event);
      }}
      onTouchEnd={() => lift(false)}
      onTouchCancel={() => lift(true)}
      style={[style, feedback.style]}
    >
      {typeof children === "function" ? children({ pressed: false }) : children}
    </Animated.View>
  );
}
