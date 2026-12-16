// @vitest-environment happy-dom
/// <reference lib="dom" />
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// What each rendered React Native field was given, on the platform the test picks.
const native = vi.hoisted(() => ({ os: "ios", fields: [] as Record<string, unknown>[] }));
vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  Platform: {
    get OS() {
      return native.os;
    },
  },
  TextInput: (props: Record<string, unknown>) => {
    native.fields.push(props);
    return null;
  },
}));

const { TextInput } = await import("../src/ui/text-input.tsx");

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  native.fields.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function render(props: Record<string, unknown>) {
  act(() => root.render(h(TextInput, props)));
  return native.fields.at(-1);
}

it("marks a phone's field so the session replay hides what is typed", () => {
  native.os = "ios";
  expect(render({ value: "pairing link" })?.testID).toMatch(/^ph-no-capture \S+$/);
});

it("keeps a field's own testID beside the mark", () => {
  native.os = "ios";
  expect(render({ testID: "note" })?.testID).toMatch(/^note ph-no-capture \S+$/);
});

it("gives each field its own mark, so a reused native view is labelled again", () => {
  // React Native sets a reused view's identifier only when the testID differs from the last
  // field's, and a view switching between one line and several loses it otherwise.
  native.os = "ios";
  const first = render({ multiline: true })?.testID;
  act(() => root.unmount());
  root = createRoot(host);
  const next = render({})?.testID;
  expect(first).toMatch(/ph-no-capture/);
  expect(next).toMatch(/ph-no-capture/);
  expect(next).not.toBe(first);
});

it("leaves the browser's fields as they are, where nothing records", () => {
  native.os = "web";
  expect(render({ testID: "note" })?.testID).toBe("note");
  expect(render({})?.testID).toBeUndefined();
});
