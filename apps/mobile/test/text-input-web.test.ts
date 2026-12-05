// @vitest-environment happy-dom
/// <reference lib="dom" />
import { act, type ComponentRef, createRef, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TextInput } from "../src/ui/text-input.tsx";

vi.mock("react-native", () => vi.importActual("react-native-web"));

/** Where each element sits relative to the window, as a browser would lay it out. */
const boxes = new Map<Element, DOMRect>();
/** Every focus() call with the options it was given. */
const focusCalls: (FocusOptions | undefined)[] = [];
const realFocus = HTMLElement.prototype.focus;
/** Whether the browser lets a field take focus yet: not while an entrance still hides it. */
let focusable = true;

function size(element: HTMLElement, clientHeight: number, scrollHeight: number) {
  Object.defineProperty(element, "clientHeight", { configurable: true, value: clientHeight });
  Object.defineProperty(element, "scrollHeight", { configurable: true, value: scrollHeight });
}

let host: HTMLDivElement;
let page: HTMLDivElement;
let list: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return boxes.get(this) ?? new DOMRect(0, 0, 0, 0);
  });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (
    this: HTMLElement,
  ) {
    const box = boxes.get(this);
    return (box ? [box] : []) as unknown as DOMRectList;
  });
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
    this: HTMLElement,
    options?: FocusOptions,
  ) {
    focusCalls.push(options);
    if (focusable) realFocus.call(this, options);
  });
  // The landing page around the demo scrolls, and so does the workout list inside the app.
  page = document.createElement("div");
  page.style.overflowY = "auto";
  size(page, 800, 3000);
  boxes.set(page, new DOMRect(0, 0, 300, 800));
  list = document.createElement("div");
  list.style.overflowY = "auto";
  size(list, 600, 2000);
  boxes.set(list, new DOMRect(0, 100, 300, 600));
  host = document.createElement("div");
  list.append(host);
  page.append(list);
  document.body.append(page);
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  document.body.innerHTML = "";
  boxes.clear();
  focusCalls.length = 0;
  focusable = true;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Lays the field out at `top` once React creates it, before the field takes focus. */
function placeField(top: number) {
  const create = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation((tag: string, options?: object) => {
    const element = create(tag, options as ElementCreationOptions);
    if (tag === "input" || tag === "textarea") boxes.set(element, new DOMRect(0, top, 300, 40));
    return element;
  });
}

const field = () => document.querySelector("input, textarea");

it("opens focused on the web without scrolling the page around the app", async () => {
  // The field opens partly below what the list shows, like a note at the edge of the screen.
  placeField(680);
  await act(() =>
    root.render(h(TextInput, { autoFocus: true, accessibilityLabel: "Edit note", value: "" })),
  );
  expect(document.activeElement).toBe(field());
  // focus() without preventScroll scrolls every page around the frame to show the field.
  expect(focusCalls.length).toBeGreaterThan(0);
  expect(focusCalls.every((options) => options?.preventScroll === true)).toBe(true);
  expect(page.scrollTop).toBe(0);
  // Only the list moves, as far as it takes to show the whole field.
  expect(list.scrollTop).toBe(20);
});

it("focuses only when the field appears, not again when it updates", async () => {
  placeField(200);
  const render = (value: string) =>
    root.render(h(TextInput, { autoFocus: true, accessibilityLabel: "Edit note", value }));
  await act(() => render(""));
  expect(document.activeElement).toBe(field());
  (field() as HTMLElement).blur();
  focusCalls.length = 0;
  await act(() => render("Elbows tucked"));
  expect(focusCalls).toEqual([]);
  expect(document.activeElement).not.toBe(field());
  expect(list.scrollTop).toBe(0);
});

it("leaves a field that doesn't open focused alone", async () => {
  placeField(200);
  await act(() => root.render(h(TextInput, { accessibilityLabel: "Note", value: "" })));
  expect(focusCalls).toEqual([]);
  expect(document.activeElement).not.toBe(field());
});

it("still hands the field to a ref passed in", async () => {
  placeField(200);
  const ref = createRef<ComponentRef<typeof TextInput>>();
  await act(() =>
    root.render(h(TextInput, { ref, autoFocus: true, accessibilityLabel: "Note", value: "" })),
  );
  expect(ref.current).toBe(field());
});

it("keeps trying while the field is still being shown, then shows it in its list", async () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  focusable = false;
  placeField(680);
  await act(() =>
    root.render(h(TextInput, { autoFocus: true, accessibilityLabel: "Folder name", value: "" })),
  );
  expect(document.activeElement).not.toBe(field());
  expect(list.scrollTop).toBe(0);
  // The entrance starts and the field shows.
  focusable = true;
  await act(() => frames.shift()?.(0));
  expect(document.activeElement).toBe(field());
  expect(focusCalls.every((options) => options?.preventScroll === true)).toBe(true);
  expect(page.scrollTop).toBe(0);
  expect(list.scrollTop).toBe(20);
});

it("keeps the cursor where the field asks for it and selects text on focus", async () => {
  placeField(200);
  // The note editor opens with the cursor after the text.
  await act(() =>
    root.render(
      h(TextInput, {
        autoFocus: true,
        accessibilityLabel: "Edit note",
        value: "Elbows tucked",
        selection: { start: 13, end: 13 },
      }),
    ),
  );
  const note = field() as HTMLInputElement;
  expect(document.activeElement).toBe(note);
  expect([note.selectionStart, note.selectionEnd]).toEqual([13, 13]);
  await act(() => root.render(h("div")));
  // The bodyweight editor opens with its value selected, to type over.
  await act(() =>
    root.render(
      h(TextInput, {
        autoFocus: true,
        selectTextOnFocus: true,
        accessibilityLabel: "Bodyweight in kg",
        value: "72.5",
      }),
    ),
  );
  const weight = field() as HTMLInputElement;
  expect(document.activeElement).toBe(weight);
  // React Native for Web selects the text in a timer after focus, as Safari needs.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  expect([weight.selectionStart, weight.selectionEnd]).toEqual([0, 4]);
});
