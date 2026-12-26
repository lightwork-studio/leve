import { type ReactNode, useEffect, useRef, useState } from "react";
import { PanResponder, Platform, View } from "react-native";
import type { EdgeScroll } from "./edge-scroll.ts";
import { haptic } from "./haptics.ts";
import { GripIcon } from "./icons.tsx";
import { themedStyles, useColors, useStyles } from "./themed.ts";

/** How far a held grip moves before it counts as a drag rather than a touch. */
const DRAG_SLOP = 8;
/** How small a shrunk block is drawn. */
const SHRUNK = 0.86;

/**
 * A block of rows that follows the finger while one of its grips is held. It reports how far it
 * has been dragged over the page; the list around it decides where that lands and moves the other
 * rows aside. With `edge`, holding it near the top or bottom of the page scrolls the page, which
 * counts as dragging it further.
 */
export function DragBlock({
  lifted,
  offset,
  shrunk = false,
  onStart,
  onGrab,
  onMove,
  onEnd,
  edge,
  children,
}: {
  lifted: boolean;
  offset: number;
  /** Drawn a little smaller, to show what lies under it (where it would land, say). */
  shrunk?: boolean;
  /** A grip is taken, on every platform, before it moves. */
  onStart?: () => void;
  /** A grip is taken where the page should stop scrolling for it (not in browsers). */
  onGrab: () => void;
  onMove: (dy: number) => void;
  /** The distance dragged when it is let go, or undefined when it never moved or was cancelled. */
  onEnd: (dy?: number) => void;
  /** Scrolls the page this block is on. */
  edge?: EdgeScroll;
  children: (grip: (label: string) => ReactNode) => ReactNode;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  // The latest callbacks, for the gesture made once.
  const handlers = useRef({ onStart, onGrab, onMove, onEnd, edge });
  handlers.current = { onStart, onGrab, onMove, onEnd, edge };
  const [{ pan, letGo }] = useState(() => {
    let held = false;
    let dragging = false;
    /** How far the finger has moved, and so the block over the page with what that scrolled. */
    let finger = 0;
    const distance = () => finger + (handlers.current.edge?.scrolled() ?? 0);
    const report = () => handlers.current.onMove(distance());
    const letGo = () => {
      if (held) handlers.current.edge?.stop();
      held = false;
      dragging = false;
    };
    const end = (dy?: number) => {
      if (dy !== undefined) finger = dy;
      const dragged = dragging && dy !== undefined ? distance() : undefined;
      letGo();
      handlers.current.onEnd(dragged);
    };
    const pan = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      // Start fires once the grip has acquired the responder, even on a scrolling page.
      onPanResponderStart: () => {
        // Another finger landing mid-drag starts nothing new.
        if (held) return;
        held = true;
        finger = 0;
        handlers.current.edge?.start();
        handlers.current.onStart?.();
        // On web the grip's touch action handles the swipe and keeps the scrollbar in place.
        if (Platform.OS !== "web") handlers.current.onGrab();
      },
      onPanResponderMove: (_, { dx, dy, moveY }) => {
        if (!dragging) {
          if (Math.abs(dy) < DRAG_SLOP || Math.abs(dy) <= Math.abs(dx)) return;
          dragging = true;
          haptic.tap();
        }
        finger = dy;
        handlers.current.edge?.follow(moveY, dy, report);
        report();
      },
      onPanResponderRelease: (_, { dy }) => end(dy),
      onPanResponderTerminate: () => end(),
    });
    return { pan, letGo };
  });
  // A block that goes while it is held never hears of its release.
  useEffect(() => letGo, [letGo]);
  return (
    <View
      style={[
        lifted && styles.lifted,
        (offset !== 0 || shrunk) && {
          transform: shrunk
            ? [{ translateY: offset }, { scale: SHRUNK }]
            : [{ translateY: offset }],
        },
      ]}
    >
      {children((label) => (
        <View
          {...pan.panHandlers}
          accessibilityLabel={label}
          importantForAccessibility="no"
          accessibilityElementsHidden
          style={styles.grip}
        >
          <GripIcon color={c.fg3} size={20} />
        </View>
      ))}
    </View>
  );
}

const sheet = themedStyles((c) => ({
  lifted: {
    zIndex: 3,
    backgroundColor: c.s2,
    borderRadius: 16,
    boxShadow: c.shadow,
  },
  grip: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    // The browser decides whether to scroll before React can update the ScrollView.
    ...(Platform.OS === "web" && { touchAction: "none" }),
  },
}));
