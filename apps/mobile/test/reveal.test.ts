// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { revealInList, revealUnlessShown, showsEnough } from "../src/ui/reveal.ts";

/** Lays an element out at `top` (relative to the window) with `height`, as a browser would. */
function place(element: Element, top: number, height: number) {
  const box = new DOMRect(0, top, 300, height);
  element.getBoundingClientRect = () => box;
  element.getClientRects = () => [box] as unknown as DOMRectList;
}

function size(element: HTMLElement, clientHeight: number, scrollHeight: number) {
  Object.defineProperty(element, "clientHeight", { configurable: true, value: clientHeight });
  Object.defineProperty(element, "scrollHeight", { configurable: true, value: scrollHeight });
}

/** A scrolling list 600 tall whose top is 100 down the page, inside a page that also scrolls. */
function setUp() {
  const page = document.createElement("main");
  page.style.overflowY = "auto";
  size(page, 800, 3000);
  place(page, 0, 800);
  const list = document.createElement("div");
  list.style.overflowY = "auto";
  size(list, 600, 2000);
  place(list, 100, 600);
  const row = document.createElement("div");
  const target = document.createElement("span");
  row.append(target);
  list.append(row);
  page.append(list);
  document.body.append(page);
  return { page, list, target };
}

afterEach(() => {
  document.body.replaceChildren();
});

it("brings the element to the top of its list without scrolling the page around it", () => {
  const { page, list, target } = setUp();
  place(target, 900, 40);
  revealInList(target, "start");
  expect(list.scrollTop).toBe(800);
  expect(page.scrollTop).toBe(0);
});

it("moves the list only as far as it takes to show the element", () => {
  const { page, list, target } = setUp();
  place(target, 680, 40);
  revealInList(target, "nearest");
  expect(list.scrollTop).toBe(20);

  place(target, 85, 40);
  revealInList(target, "nearest");
  expect(list.scrollTop).toBe(5);
  expect(page.scrollTop).toBe(0);
});

it("leaves the list alone when the element already shows", () => {
  const { list, target } = setUp();
  list.scrollTop = 50;
  place(target, 300, 40);
  revealInList(target, "nearest");
  expect(list.scrollTop).toBe(50);
});

it("shows the top of an element taller than its list", () => {
  const { list, target } = setUp();
  place(target, 400, 900);
  revealInList(target, "nearest");
  expect(list.scrollTop).toBe(300);
});

it("skips an ancestor that hides its overflow or has nothing to scroll", () => {
  const { page, list, target } = setUp();
  list.style.overflowY = "hidden";
  place(target, 1000, 40);
  revealInList(target, "start");
  expect(list.scrollTop).toBe(0);
  expect(page.scrollTop).toBe(1000);
});

it("skips an ancestor whose content all fits", () => {
  const { page, list, target } = setUp();
  size(list, 600, 600);
  place(target, 1000, 40);
  revealInList(target, "start");
  expect(list.scrollTop).toBe(0);
  expect(page.scrollTop).toBe(1000);
});

it("leaves everything alone for an element that isn't shown", () => {
  const { page, list, target } = setUp();
  list.scrollTop = 50;
  place(target, 0, 0);
  target.getClientRects = () => [] as unknown as DOMRectList;
  revealInList(target, "nearest");
  expect(list.scrollTop).toBe(50);
  expect(page.scrollTop).toBe(0);
});

describe("bringing a card to the top unless enough of it shows", () => {
  // The list is 600 tall and starts 100 down the window; the card is 300 tall.
  it("brings a card below or above the list to its top", () => {
    const { page, list, target } = setUp();
    place(target, 900, 40);
    revealUnlessShown(target, 300);
    expect(list.scrollTop).toBe(800);

    place(target, -400, 40);
    revealUnlessShown(target, 300);
    expect(list.scrollTop).toBe(300);
    expect(page.scrollTop).toBe(0);
  });

  it("counts a sliver at the edge of the list as not shown", () => {
    const { list, target } = setUp();
    // 40 of its 300 show at the foot of the list.
    place(target, 660, 40);
    revealUnlessShown(target, 300);
    expect(list.scrollTop).toBe(560);
  });

  it("leaves the list alone while the whole card, or a third of the list, shows", () => {
    const { list, target } = setUp();
    list.scrollTop = 50;
    place(target, 350, 40);
    revealUnlessShown(target, 300);
    // Its top is above the list, but it fills it.
    place(target, -200, 40);
    revealUnlessShown(target, 1000);
    // Its top 200 show at the foot of the list.
    place(target, 500, 40);
    revealUnlessShown(target, 300);
    expect(list.scrollTop).toBe(50);
  });
});

it("judges a card where a list still scrolling ends up", () => {
  const { list, target } = setUp();
  // The list is at 0 on its way to 400, and the card is 500 down the list.
  place(target, 600, 40);
  revealUnlessShown(target, 300, 400);
  // There it shows, so the list's scroll goes on undisturbed.
  expect(list.scrollTop).toBe(0);
  // A card 1000 down doesn't show there: it is brought to the top.
  place(target, 1100, 40);
  revealUnlessShown(target, 300, 400);
  expect(list.scrollTop).toBe(1000);
});

it("judges a card sliding into place where it lands, not where it is drawn", () => {
  const { list, target } = setUp();
  const row = target.parentElement as HTMLElement;
  /** Lays `node` out `top` down from `parent`, as offsets give it, which leave out transforms. */
  const offset = (node: HTMLElement, parent: Element, top: number) => {
    Object.defineProperty(node, "offsetParent", { configurable: true, value: parent });
    Object.defineProperty(node, "offsetTop", { configurable: true, value: top });
  };
  offset(target, row, 10);
  offset(row, list, 118);
  // Drawn 844 lower as its layout animation starts, below a list on its way to 60.
  place(target, 100 + 128 + 844, 40);
  revealUnlessShown(target, 300, 60);
  // It lands at 128, which the list shows at 60.
  expect(list.scrollTop).toBe(0);
  // Laid out at 1000, it is brought to the top.
  offset(row, list, 990);
  revealUnlessShown(target, 300, 60);
  expect(list.scrollTop).toBe(1000);
});

it("judges how much of something a list shows", () => {
  expect(showsEnough(0, 300, 600)).toBe(true);
  expect(showsEnough(300, 300, 600)).toBe(true);
  expect(showsEnough(400, 300, 600)).toBe(true);
  expect(showsEnough(401, 300, 600)).toBe(false);
  expect(showsEnough(-100, 300, 600)).toBe(true);
  expect(showsEnough(-101, 300, 600)).toBe(false);
  expect(showsEnough(700, 300, 600)).toBe(false);
  expect(showsEnough(-900, 2000, 600)).toBe(true);
  expect(showsEnough(100, 50, 600)).toBe(true);
  expect(showsEnough(570, 50, 600)).toBe(false);
});
