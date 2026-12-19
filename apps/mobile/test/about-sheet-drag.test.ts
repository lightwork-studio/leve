import { act, createElement as h, type ReactNode } from "react";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AboutSheet } from "../src/ui/about-sheet.tsx";
import { BottomSheet } from "../src/ui/bottom-sheet.tsx";

// Where a sheet takes the drag that closes it. Each PanResponder's handlers are its config, so the
// test finds the view that holds them and lets go of a drag there by hand.
vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  Keyboard: { addListener: () => ({ remove: () => {} }) },
  KeyboardAvoidingView: "KeyboardAvoidingView",
  Modal: "Modal",
  PanResponder: { create: (config: object) => ({ panHandlers: config }) },
  Platform: { OS: "ios", select: (choices: { ios?: unknown }) => choices.ios },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: {
    create: (styles: object) => styles,
    flatten: (style: unknown) => style,
    absoluteFill: {},
    hairlineWidth: 1,
  },
  Text: "Text",
  View: "View",
  useColorScheme: () => "dark",
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: "AnimatedView" },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: number) => ({ value }),
  withSpring: (value: number) => value,
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("../src/ui/motion.ts", () => ({ spring: {} }));
vi.mock("../src/ui/enter.tsx", () => ({
  Enter: ({ children }: { children?: ReactNode }) => h("Enter", null, children),
}));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/icons.tsx", () => ({ ChevronIcon: "Icon", CloseIcon: "Icon" }));
vi.mock("../src/ui/keyboard-accessory.tsx", () => ({ KeyboardAccessory: () => null }));
vi.mock("../src/ui/sheet-outline.tsx", () => ({
  SheetOutline: () => null,
  sheetBorderWidth: 1,
  sheetRadius: 24,
}));
vi.mock("../src/data/appearance-setting.ts", () => ({ useAppearanceSetting: () => "dark" }));

let screen: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => screen?.unmount());
  screen = undefined;
});

const paragraph = "Sets count for each muscle they train.";

function about(onClose: () => void) {
  act(() => {
    screen = create(
      h(AboutSheet, { title: "About weekly sets", paragraphs: [paragraph], onClose }),
    );
  });
  if (!screen) throw Error("Not rendered");
  return screen.root;
}

/** The view that takes the closing drag: the one holding a PanResponder's release. */
function dragged(root: ReactTestInstance) {
  const [view, ...more] = root.findAll(
    (node) =>
      typeof node.type === "string" && typeof node.props.onPanResponderRelease === "function",
  );
  if (!view || more.length > 0) throw Error("Expected one draggable view");
  return view;
}

/** Lays the body out `viewport` points tall around content `content` points tall. */
function measure(root: ReactTestInstance, viewport: number, content: number) {
  const body = root.findByType("ScrollView" as never);
  act(() => {
    body.props.onLayout({ nativeEvent: { layout: { height: viewport } } });
    body.props.onContentSizeChange(390, content);
  });
  return body;
}

/** A drag down `dy` points let go on `view`, as the PanResponder hands it over. */
function dragDown(view: ReactTestInstance, dy: number) {
  const gesture = { dx: 0, dy, vx: 0, vy: 0 };
  const takes = view.props.onMoveShouldSetPanResponder({}, gesture);
  if (takes) act(() => view.props.onPanResponderRelease({}, gesture));
  return takes;
}

/** Whether `node` is the mocked host component `name`, which React's types can't name. */
const is = (node: ReactTestInstance, name: string) => (node.type as unknown) === name;

const holdsText = (view: ReactTestInstance, text: string) =>
  view.findAll((node) => node.children.includes(text)).length > 0;

describe("info sheet drag", () => {
  it("closes when its body is dragged down, not only its bar", () => {
    const onClose = vi.fn();
    const root = about(onClose);
    const body = measure(root, 240, 240);
    const view = dragged(root);
    // The drag is on the whole sheet: its paragraphs and its bar.
    expect(holdsText(view, paragraph)).toBe(true);
    expect(holdsText(view, "About weekly sets")).toBe(true);
    // The body doesn't scroll, so iOS's bounce can't take the touch from the drag.
    expect(body.props.scrollEnabled).toBe(false);
    // Nor does a mouse drag on the web select the text, which would end the drag.
    const text = root.find((node) => is(node, "Text") && node.children.includes(paragraph));
    expect(text.props.selectable).toBe(false);
    expect(dragDown(view, 200)).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("stays open on a short drag down its body", () => {
    const onClose = vi.fn();
    const root = about(onClose);
    measure(root, 240, 240);
    dragDown(dragged(root), 40);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("scrolls a body too long to fit, and drags by its bar alone", () => {
    const onClose = vi.fn();
    const root = about(onClose);
    // Large text: the paragraphs run past the screen, so a drag on them has to scroll.
    const body = measure(root, 600, 900);
    const view = dragged(root);
    expect(holdsText(view, paragraph)).toBe(false);
    expect(holdsText(view, "About weekly sets")).toBe(true);
    expect(body.props.scrollEnabled).toBe(true);
    expect(dragDown(view, 200)).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("leaves a sheet with fields to drag by its bar", () => {
    const field = h("TextInput", { accessibilityLabel: "Bodyweight" });
    const props = { title: "Record bodyweight", onClose: () => {}, children: field };
    act(() => {
      screen = create(h(BottomSheet, props));
    });
    if (!screen) throw Error("Not rendered");
    const view = dragged(screen.root);
    expect(view.findAll((node) => is(node, "TextInput"))).toHaveLength(0);
    expect(holdsText(view, "Record bodyweight")).toBe(true);
  });
});
