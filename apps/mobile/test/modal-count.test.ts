import { act, Fragment, createElement as h } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Modal: "Modal" }));

const { Modal, useOpenModals } = await import("../src/ui/modal.tsx");

let seen = -1;
function Count() {
  seen = useOpenModals();
  return null;
}

it("counts the modals showing, not hidden or closed ones", () => {
  let root: ReactTestRenderer | undefined;
  const screen = (a: boolean, b: boolean | null) =>
    h(
      Fragment,
      null,
      h(Count),
      h(Modal, { visible: a }),
      b === null ? null : h(Modal, { visible: b, transparent: true }),
    );
  act(() => {
    root = create(screen(false, true));
  });
  expect(seen).toBe(1);
  act(() => root?.update(screen(true, true)));
  expect(seen).toBe(2);
  // Left out, the visible prop means showing, as React Native's does.
  act(() => root?.update(h(Fragment, null, h(Count), h(Modal, {}), h(Modal, {}))));
  expect(seen).toBe(2);
  act(() => root?.update(screen(true, null)));
  expect(seen).toBe(1);
  act(() => root?.update(screen(false, false)));
  expect(seen).toBe(0);
  // Props reach React Native's modal.
  act(() => root?.update(screen(false, true)));
  expect(root?.root.findAllByType("Modal" as never)[1]?.props.transparent).toBe(true);
  act(() => root?.unmount());
  expect(seen).toBe(1);
});
