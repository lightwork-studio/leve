/**
 * Scrolls the list an element sits in so the element shows, like the browser's scrollIntoView but
 * moving only that list. scrollIntoView also scrolls every page around the app, so on a page that
 * shows the app in a frame (the web demo) each jump would scroll that page too. Browsers only.
 *
 * `start` puts the element's top at the list's top. `nearest` moves the list only as far as it
 * takes to show the element, and not at all when it already shows.
 */
export function revealInList(element: HTMLElement, block: "start" | "nearest") {
  // Something not laid out has no place to scroll to.
  if (element.getClientRects().length === 0) return;
  const list = scrollingAncestor(element);
  if (!list) return;
  const box = element.getBoundingClientRect();
  const top = box.top - viewportTop(list);
  const bottom = top + box.height;
  const height = list.clientHeight;
  let by = 0;
  if (block === "start" || top < 0) by = top;
  // A taller element than the list shows its top.
  else if (bottom > height) by = Math.min(top, bottom - height);
  if (by !== 0) list.scrollTop += by;
}

/**
 * Brings an element to the top of its list, as `revealInList(element, "start")` does, unless the
 * list already shows enough (see `showsEnough`) of the `extent` px from the element's top down,
 * such as the card it heads. While the list is still scrolling, pass where it is scrolling to as
 * `offset`, to judge what it will show there. Browsers only.
 */
export function revealUnlessShown(element: HTMLElement, extent: number, offset?: number) {
  if (element.getClientRects().length === 0) return;
  const list = scrollingAncestor(element);
  if (!list) return;
  const at = offset ?? list.scrollTop;
  const top =
    (laidOutTop(element, list) ??
      element.getBoundingClientRect().top - viewportTop(list) + list.scrollTop) - at;
  if (!showsEnough(top, extent, list.clientHeight)) list.scrollTop = at + top;
}

/**
 * Where an element is laid out in its list's content, leaving out transforms: a card still sliding
 * into its new place counts where it lands. Null when the list isn't among its offset parents.
 */
function laidOutTop(element: HTMLElement, list: Element): number | null {
  let top = 0;
  for (let node: HTMLElement = element; ; ) {
    top += node.offsetTop;
    const parent = node.offsetParent;
    if (parent === list) return top;
    if (!(parent instanceof HTMLElement)) return null;
    // Offsets start inside a parent's border, but the parent's own offset is to its border.
    top += parent.clientTop;
    node = parent;
  }
}

/**
 * Whether a list `view` px tall shows enough of something `height` px tall whose top is `top` px
 * below the top of what the list shows: all of it, or at least a third of the list. A sliver at
 * either edge doesn't count.
 */
export function showsEnough(top: number, height: number, view: number): boolean {
  const seen = Math.min(top + height, view) - Math.max(top, 0);
  return seen >= Math.min(height, view / 3);
}

/** The top of what the list shows, inside its border. */
function viewportTop(list: Element) {
  const document = list.ownerDocument;
  if (list === document.scrollingElement) return 0;
  return list.getBoundingClientRect().top + list.clientTop;
}

/** The nearest ancestor that scrolls up and down, or the frame's own page when none does. */
function scrollingAncestor(element: HTMLElement): Element | null {
  const view = element.ownerDocument.defaultView;
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = view?.getComputedStyle(node).overflowY;
    if (
      (overflow === "auto" || overflow === "scroll" || overflow === "overlay") &&
      node.scrollHeight > node.clientHeight
    ) {
      return node;
    }
  }
  return element.ownerDocument.scrollingElement;
}
