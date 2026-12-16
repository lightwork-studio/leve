import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BackHandler,
  type GestureResponderHandlers,
  type HostInstance,
  KeyboardAvoidingView,
  PanResponder,
  Platform,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SheetBar } from "./bottom-sheet.tsx";
import { moveFocus } from "./focus.ts";
import { KeyboardAccessory } from "./keyboard-accessory.tsx";
import { easeIn, easeOut, spring } from "./motion.ts";
import { keyboardBehavior } from "./sheet-modal.tsx";
import { themedStyles, useStyles } from "./themed.ts";

/**
 * What a sheet that shows pages inside itself gives them: the drag that moves the sheet (a page's
 * bar drags it just as the sheet's own header does).
 */
export const SheetPageHost = createContext<{ dragHandlers?: GestureResponderHandlers }>({});

const ENTER_DURATION = 300;
const LEAVE_DURATION = 220;
/** How far right (a share of its width) or how fast a swipe from the edge must go to go back. */
const BACK_SHARE = 1 / 3;
const BACK_SPEED = 0.5;
/** However narrow it is, a slow swipe goes back only past this many points. */
const BACK_MIN = 80;
/** How near the left edge a swipe back starts. */
const EDGE_WIDTH = 24;

/**
 * A page inside a sheet, for a step that would otherwise stack a second sheet on top: it slides in
 * from the right over the sheet's content, below its grabber. Its bar names where Back returns on
 * the left, then the title and an optional action; a body and an optional footer follow. Back, a
 * swipe from the left edge or Android's back button go back. The host places it (it fills its
 * parent) and keeps what it covers out of reach meanwhile.
 */
export function SheetPage({
  title,
  eyebrow,
  backLabel,
  backLeaves = true,
  onBack,
  action,
  footer,
  children,
}: {
  title: string;
  eyebrow?: string;
  /** Where Back returns: "Workout". */
  backLabel: string;
  /** Whether Back leaves the page (it slides away first) rather than going back a step inside it. */
  backLeaves?: boolean;
  onBack: () => void;
  action?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const styles = useStyles(sheet);
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const { dragHandlers } = useContext(SheetPageHost);
  // About the window's width until it has laid out: the sheet is barely narrower.
  const [width, setWidth] = useState(useWindowDimensions().width);
  const shown = useSharedValue(reduced ? 1 : 0);
  const dragged = useSharedValue(0);
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(leaving.current), []);
  // Once it is sliding away, taps go to the workout coming back into view.
  const [left, setLeft] = useState(false);
  // How far down the window it starts, for the keyboard to lift its footer clear: the sheet keeps
  // it below the grabber and the screen's top.
  const frame = useRef<HostInstance>(null);
  const [top, setTop] = useState(0);
  const latest = useRef({ onBack, backLeaves, reduced, width });
  latest.current = { onBack, backLeaves, reduced, width };
  const back = () => {
    const now = latest.current;
    if (leaving.current) return;
    if (!now.backLeaves || now.reduced) {
      dragged.value = withSpring(0, spring);
      now.onBack();
      return;
    }
    shown.value = withTiming(0, { duration: LEAVE_DURATION, easing: easeIn });
    setLeft(true);
    leaving.current = setTimeout(now.onBack, LEAVE_DURATION);
  };
  const goBack = useRef(back);
  goBack.current = back;
  const edge = useMemo(
    () =>
      PanResponder.create({
        // Taken from whatever is under the finger, but only for a sideways drag from the left edge.
        onMoveShouldSetPanResponderCapture: (_, g) =>
          g.x0 <= EDGE_WIDTH && g.dx > 6 && Math.abs(g.dx) > Math.abs(g.dy),
        onPanResponderMove: (_, g) => {
          // Only a page that leaves follows the finger; a step back inside it just happens.
          if (latest.current.backLeaves) dragged.value = Math.max(0, g.dx);
        },
        onPanResponderRelease: (_, g) => {
          const reach = Math.max(latest.current.width * BACK_SHARE, BACK_MIN);
          const far = g.dx > reach || (g.dx > 24 && g.vx > BACK_SPEED);
          if (far) goBack.current();
          else dragged.value = withSpring(0, spring);
        },
        onPanResponderTerminate: () => {
          dragged.value = withSpring(0, spring);
        },
      }),
    [dragged],
  );
  const slide = useAnimatedStyle(() => ({
    transform: [{ translateX: (1 - shown.value) * width + dragged.value }],
  }));
  // biome-ignore lint/correctness/useExhaustiveDependencies: it slides in once, as it opens.
  useEffect(() => {
    if (!reduced) shown.value = withTiming(1, { duration: ENTER_DURATION, easing: easeOut });
  }, []);
  useEffect(() => {
    if (Platform.OS === "android") {
      const listener = BackHandler.addEventListener("hardwareBackPress", () => {
        goBack.current();
        return true;
      });
      return () => listener.remove();
    }
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    // Escape goes back, unless something open over the page (a sheet, a menu) takes it.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      goBack.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // Focus starts on the way back, as it would in a sheet, once the page has slid into place.
  const backRef = useRef<HostInstance>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: focus moves once, as it opens.
  useEffect(() => {
    if (reduced) return moveFocus(backRef.current);
    let cancel = () => {};
    const timer = setTimeout(() => {
      cancel = moveFocus(backRef.current);
    }, ENTER_DURATION);
    return () => {
      clearTimeout(timer);
      cancel();
    };
  }, []);
  return (
    <Animated.View
      accessibilityViewIsModal
      aria-label={title}
      onLayout={({ nativeEvent }) => {
        if (nativeEvent.layout.width > 0) setWidth(nativeEvent.layout.width);
        frame.current?.measureInWindow((_x, y) => setTop(y));
      }}
      pointerEvents={left ? "none" : "auto"}
      style={[styles.page, slide]}
    >
      {/* Everything on the page, which a swipe back from its edge is taken from. */}
      <View ref={frame} {...edge.panHandlers} style={styles.fill}>
        <KeyboardAvoidingView
          behavior={keyboardBehavior}
          keyboardVerticalOffset={top}
          style={styles.fill}
        >
          <View {...dragHandlers}>
            <SheetBar
              title={title}
              {...(eyebrow ? { eyebrow } : {})}
              closeLabel={backLabel}
              closeRef={backRef}
              action={action}
              onClose={back}
            />
          </View>
          <View style={styles.fill}>{children}</View>
          {footer ? (
            <View style={[styles.footer, { paddingBottom: insets.bottom + 22 }]}>{footer}</View>
          ) : (
            <View style={{ height: insets.bottom + 12 }} />
          )}
          <KeyboardAccessory />
        </KeyboardAvoidingView>
      </View>
    </Animated.View>
  );
}

const sheet = themedStyles((c) => ({
  page: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: c.bg },
  fill: { flex: 1 },
  footer: {
    paddingTop: 10,
    paddingHorizontal: 14,
    gap: 2,
    borderTopWidth: 1,
    borderTopColor: c.line,
  },
}));
