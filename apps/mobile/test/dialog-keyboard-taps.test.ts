import { act, createElement as h, type ReactElement } from "react";
import { ScrollView, Text, TextInput } from "react-native";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";
import { Dialog, DialogField } from "../src/ui/dialog.tsx";
import { NewFolderDialog } from "../src/ui/new-folder-dialog.tsx";
import { TabScreen } from "../src/ui/screen.tsx";

vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  View: "View",
  Text: "Text",
  TextInput: "Input",
  ScrollView: "Scroll",
  Modal: "Modal",
  Pressable: "Pressable",
  KeyboardAvoidingView: "Keyboard",
  Keyboard: { dismiss: () => {} },
  Platform: { OS: "ios" },
  StyleSheet: { create: (s: object) => s, absoluteFill: {} },
}));
vi.mock("react-native-reanimated", () => ({ default: { View: "Animated", Text: "Text" } }));
vi.mock("../src/ui/icons.tsx", () => ({
  CheckIcon: "Check",
  ChevronIcon: "Chevron",
  CloseIcon: "Close",
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("../src/ui/shake.tsx", () => ({ Shake: "Shake" }));
vi.mock("../src/ui/enter.tsx", () => ({
  Enter: ({ children }: { children: ReactElement }) => children,
  StillOnOpen: ({ children }: { children: ReactElement }) => children,
}));
const foldBar = vi.hoisted(() => vi.fn());
vi.mock("../src/ui/week-bar-fold.ts", () => ({
  useWeekBarFold: () => ({ height: 0, onScroll: foldBar }),
}));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/haptics.ts", () => ({
  haptic: { tap: () => {}, select: () => {}, warning: () => {}, success: () => {} },
}));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

function render(element: ReactElement) {
  let renderer: ReactTestRenderer | undefined;
  act(() => {
    renderer = create(element);
  });
  if (!renderer) throw Error("Not rendered");
  return renderer.root;
}

/**
 * Taps a button while a dialog's field has the keyboard up, as React Native routes the touch. The
 * responder system follows the React tree, so a scroll view around the dialog's Modal sees the
 * touch first: unless it keeps taps ("handled" or "always"), it takes the first one to put the
 * keyboard away and the button never hears it.
 */
function tapWithKeyboardUp(root: ReactTestInstance, text: string) {
  let button = root.find((n) => n.type === Text && n.props.children === text);
  while (!button.props.onPress && button.parent) button = button.parent;
  for (let node: ReactTestInstance | null = button; node; node = node.parent) {
    const keep = node.props.keyboardShouldPersistTaps;
    if (node.type === ScrollView && keep !== "handled" && keep !== "always") return false;
  }
  act(() => button.props.onPress());
  return true;
}

it("creates a folder on the first tap while naming it on a tab with no field of its own", () => {
  const finish = vi.fn();
  const props = { title: "Train", children: h(NewFolderDialog, { onFinish: finish }) };
  const root = render(h(TabScreen, props));
  // A phone opens the keyboard with React Native's own autoFocus.
  expect(root.findByType(TextInput).props.autoFocus).toBe(true);
  act(() => root.findByType(TextInput).props.onChangeText("Push"));
  expect(tapWithKeyboardUp(root, "Create folder")).toBe(true);
  expect(finish).toHaveBeenCalledWith("Push");
});

it("keeps where a tab is scrolled to for what scrolls it, and still folds the week bar", () => {
  const place = { current: { y: 0, viewport: 0, content: 0 } };
  const props = { place, children: null };
  const page = render(h(TabScreen, props)).findByType(ScrollView).props;
  page.onLayout({ nativeEvent: { layout: { height: 600 } } });
  page.onContentSizeChange(390, 1400);
  const event = { nativeEvent: { contentOffset: { x: 0, y: 120 } } };
  page.onScroll(event);
  expect(place.current).toEqual({ y: 120, viewport: 600, content: 1400 });
  expect(foldBar).toHaveBeenCalledExactlyOnceWith(event);
});

it("confirms a scrolling dialog's value on the first tap", () => {
  const confirm = vi.fn();
  const props = {
    eyebrow: "Pairing link",
    scroll: true,
    confirm: { label: "Connect", onPress: confirm },
    children: h(DialogField, { accessibilityLabel: "Pairing link", value: "" }),
  };
  const root = render(h(Dialog, props));
  expect(tapWithKeyboardUp(root, "Connect")).toBe(true);
  expect(confirm).toHaveBeenCalledTimes(1);
});
