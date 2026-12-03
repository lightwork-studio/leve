import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, type StyleProp, Text, View, type ViewStyle } from "react-native";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { font, type } from "../../theme.ts";
import { haptic } from "../haptics.ts";
import { easeOut } from "../motion.ts";
import { Tap } from "../tap.tsx";
import { themedStyles, useStyles } from "../themed.ts";
import { DIAL_HOLD, dialActions, dialCancelled, dialDelta, dialStrip } from "./log-dial.ts";

interface Dial {
  delta: number;
  cancelled: boolean;
}

/**
 * The minimised workout's Log button. A tap logs the set as shown. Where the set counts reps
 * (`reps` is what Log records), holding it opens a dial above it: sliding left picks fewer reps,
 * right more, letting go logs the pick, and sliding up off the button cancels. VoiceOver offers
 * the nearest picks as actions.
 */
export function LogButton({
  accessibilityLabel,
  reps,
  onLog,
  style,
  children,
}: {
  accessibilityLabel: string;
  /** The reps a tap logs; null where the dial doesn't apply. */
  reps: number | null;
  /** Logs the set with its reps moved by `repsDelta` (0 for as shown). */
  onLog: (repsDelta: number) => void;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const styles = useStyles(sheet);
  const reduced = useReducedMotion();
  const dialReps = reps !== null && reps >= 1 ? reps : null;
  const [dial, setDial] = useState<Dial | null>(null);
  const shown = useSharedValue(0);
  // The gesture reads the latest props through here; `phase` is "held" once the dial opens and
  // "sliding" once it has taken the touch from the button.
  const gesture = useRef({
    phase: "idle" as "idle" | "held" | "sliding",
    x: 0,
    y: 0,
    delta: 0,
    cancelled: false,
    /** Whether this press opened the dial, so letting go of it is never also a tap. */
    opened: false,
  });
  const latest = useRef({ reps: dialReps, onLog });
  latest.current = { reps: dialReps, onLog };

  const close = (log: boolean) => {
    const g = gesture.current;
    if (g.phase === "idle") return;
    g.phase = "idle";
    setDial(null);
    shown.value = 0;
    if (log && !g.cancelled) latest.current.onLog(g.delta);
  };
  const follow = (pageX: number, pageY: number) => {
    const g = gesture.current;
    const target = latest.current.reps;
    if (g.phase === "idle" || target === null) return;
    const delta = dialDelta(pageX - g.x, target);
    const cancelled = dialCancelled(pageY - g.y);
    if (delta === g.delta && cancelled === g.cancelled) return;
    // A tick for each rep passed, and on leaving or coming back to the button.
    haptic.select();
    g.delta = delta;
    g.cancelled = cancelled;
    setDial({ delta, cancelled });
  };
  // Mirrors close/follow through refs, so one responder lives as long as the button.
  const handlers = useRef({ close, follow });
  handlers.current = { close, follow };
  const responder = useMemo(
    () =>
      PanResponder.create({
        // Once the dial is open, the first movement takes the touch from the button, so letting
        // go no longer counts as a tap (and nothing underneath reopens the workout).
        onMoveShouldSetPanResponderCapture: () => gesture.current.phase === "held",
        onPanResponderGrant: () => {
          gesture.current.phase = "sliding";
        },
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (event) =>
          handlers.current.follow(event.nativeEvent.pageX, event.nativeEvent.pageY),
        onPanResponderRelease: () => handlers.current.close(true),
        onPanResponderTerminate: () => handlers.current.close(false),
      }),
    [],
  );
  // A dial left open when the target changes underneath logs nothing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: closes on a new target only.
  useEffect(() => handlers.current.close(false), [dialReps]);
  useEffect(
    () => () => {
      gesture.current.phase = "idle";
    },
    [],
  );

  const appear = useAnimatedStyle(() => ({
    opacity: shown.value,
    transform: [{ translateY: (1 - shown.value) * 6 }, { scale: 0.96 + shown.value * 0.04 }],
  }));
  const actions = dialReps !== null ? dialActions(dialReps) : [];
  return (
    <View {...responder.panHandlers}>
      {dial && dialReps !== null && (
        <Animated.View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.strip, appear]}
        >
          {dial.cancelled ? (
            <Text style={styles.cancel}>Let go to cancel</Text>
          ) : (
            dialStrip(dialReps, dial.delta).map(({ value, picked }, index) => (
              <View
                // biome-ignore lint/suspicious/noArrayIndexKey: the strip's slots are fixed.
                key={index}
                style={[styles.cell, picked && styles.picked]}
              >
                <Text style={[styles.value, picked && styles.pickedValue]}>{value ?? ""}</Text>
              </View>
            ))
          )}
        </Animated.View>
      )}
      <Tap
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityActions={
          actions.length ? actions.map(({ name, label }) => ({ name, label })) : undefined
        }
        onAccessibilityAction={({ nativeEvent }) => {
          const action = actions.find((a) => a.name === nativeEvent.actionName);
          if (action) onLog(action.delta);
        }}
        onPress={() => {
          // iOS reads `onLongPress` again when the finger lifts: if the set stopped counting reps
          // while the dial was open, it would report the hold as a tap. A held press never logs.
          if (!gesture.current.opened) onLog(0);
        }}
        onPressIn={(event) => {
          gesture.current.opened = false;
          gesture.current.x = event.nativeEvent.pageX;
          gesture.current.y = event.nativeEvent.pageY;
        }}
        delayLongPress={DIAL_HOLD}
        onLongPress={
          dialReps === null
            ? undefined
            : () => {
                const g = gesture.current;
                g.phase = "held";
                g.opened = true;
                g.delta = 0;
                g.cancelled = false;
                haptic.tap();
                setDial({ delta: 0, cancelled: false });
                shown.value = reduced ? 1 : withTiming(1, { duration: 140, easing: easeOut });
              }
        }
        onPressOut={() => {
          // Let go without sliding: log the target. The check waits until the event is over, as
          // the dial taking the touch also ends the button's press.
          if (gesture.current.phase !== "held") return;
          queueMicrotask(() => {
            if (gesture.current.phase === "held") handlers.current.close(true);
          });
        }}
        style={style}
      >
        {children}
      </Tap>
    </View>
  );
}

const CELL = 28;

const sheet = themedStyles((c) => ({
  // Above the button, its right edge near the capsule's, clear of the screen edge.
  strip: {
    position: "absolute",
    right: -6,
    bottom: 58,
    height: 40,
    width: CELL * 5 + 12,
    borderRadius: 20,
    backgroundColor: c.s1,
    borderWidth: 1,
    borderColor: c.line2,
    boxShadow: c.shadow,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
  },
  cell: {
    width: CELL,
    height: CELL,
    borderRadius: CELL / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  picked: { backgroundColor: c.commit },
  value: { ...font.monoSemi, fontSize: 13, color: c.fg3 },
  pickedValue: { color: c.commitInk },
  cancel: { ...type.meta, color: c.fg2 },
}));
