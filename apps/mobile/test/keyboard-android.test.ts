import { act, createElement as h } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// How Android makes room for the keyboard and opens it in a modal. Its windows and keyboard are
// stood in for by the events React Native sends about them.
const native = vi.hoisted(() => ({
  os: "android",
  keyboard: new Map<string, (event: unknown) => void>(),
  app: new Map<string, () => void>(),
  focus: vi.fn(),
  room: { y: 100, height: 600 },
}));
vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  Platform: {
    get OS() {
      return native.os;
    },
  },
  Modal: "Modal",
  View: "View",
  TextInput: "Input",
  AppState: {
    addEventListener: (event: string, callback: () => void) => {
      native.app.set(event, callback);
      return { remove: () => native.app.delete(event) };
    },
  },
  Keyboard: {
    addListener: (event: string, callback: () => void) => {
      native.keyboard.set(event, callback);
      return { remove: () => native.keyboard.delete(event) };
    },
  },
}));

const { KeyboardRoom } = await import("../src/ui/keyboard-room.tsx");
const { SheetModal } = await import("../src/ui/sheet-modal.tsx");
const { TextInput } = await import("../src/ui/text-input.tsx");

let screen: ReactTestRenderer | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  native.os = "android";
  native.focus.mockClear();
});
afterEach(() => {
  act(() => screen?.unmount());
  screen = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const mount = (element: Parameters<typeof create>[0]) => {
  act(() => {
    screen = create(element, {
      createNodeMock: () => ({
        focus: native.focus,
        measureInWindow: (done: (...box: number[]) => void) =>
          done(0, native.room.y, 400, native.room.height),
      }),
    });
  });
  if (!screen) throw new Error("Did not mount");
  return screen.root;
};

it("gives up only what the keyboard covers, and takes it back when it closes", () => {
  const root = mount(h(KeyboardRoom, null, h("List" as never)));
  const padding = () => root.findByType("View" as never).props.style.paddingBottom;
  // The content ends at 700, above a dock; the keyboard starts at 500.
  act(() => native.keyboard.get("keyboardDidShow")?.({ endCoordinates: { screenY: 500 } }));
  expect(padding()).toBe(200);
  act(() => native.keyboard.get("keyboardDidShow")?.({ endCoordinates: { screenY: 550 } }));
  expect(padding()).toBe(150);
  act(() => native.keyboard.get("keyboardDidShow")?.({ endCoordinates: { screenY: 760 } }));
  expect(padding()).toBe(0);
  act(() => native.keyboard.get("keyboardDidShow")?.({ endCoordinates: { screenY: 500 } }));
  act(() => native.keyboard.get("keyboardDidHide")?.({}));
  expect(padding()).toBe(0);
});

it.each(["ios", "web"])("leaves the content as it is on %s", (os) => {
  native.os = os;
  const root = mount(h(KeyboardRoom, null, h("List" as never)));
  expect(root.findAllByType("View" as never)).toHaveLength(0);
});

const field = () => h(SheetModal, null, h(TextInput, { autoFocus: true }));
const shown = (root: ReturnType<typeof mount>) =>
  act(() => root.findByType("Modal" as never).props.onShow({}));

it("focuses a modal's field once the modal's window is in front, and only once", () => {
  const root = mount(field());
  expect(root.findByType("Input" as never).props.autoFocus).toBe(false);
  act(() => vi.advanceTimersByTime(1000));
  expect(native.focus).not.toHaveBeenCalled();
  act(() => native.app.get("blur")?.());
  shown(root);
  act(() => vi.advanceTimersByTime(100));
  expect(native.focus).toHaveBeenCalledTimes(1);
  act(() => vi.advanceTimersByTime(1000));
  expect(native.focus).toHaveBeenCalledTimes(1);
});

it("focuses the field of a modal above another one, where the app's window was already behind", () => {
  const root = mount(field());
  shown(root);
  act(() => vi.advanceTimersByTime(500));
  expect(native.focus).toHaveBeenCalledTimes(1);
});

it("lets a field added to an open modal, or on a screen, focus by itself", () => {
  const root = mount(h(SheetModal, null));
  shown(root);
  act(() => vi.advanceTimersByTime(500));
  act(() => screen?.update(field()));
  expect(root.findByType("Input" as never).props.autoFocus).toBe(true);
  act(() => screen?.unmount());
  const page = mount(h(TextInput, { autoFocus: true }));
  expect(page.findByType("Input" as never).props.autoFocus).toBe(true);
  expect(native.focus).not.toHaveBeenCalled();
});

it("keeps React Native's own autoFocus in a modal on iPhone", () => {
  native.os = "ios";
  const root = mount(field());
  expect(root.findByType("Input" as never).props.autoFocus).toBe(true);
});
