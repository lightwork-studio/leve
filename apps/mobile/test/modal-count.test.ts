import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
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
  let counter: ReactTestRenderer | undefined;
  let root: ReactTestRenderer | undefined;
  const screen = (a: boolean, b: boolean | null) =>
    h(
      Fragment,
      null,
      h(Modal, { visible: a }),
      b === null ? null : h(Modal, { visible: b, transparent: true }),
    );
  act(() => {
    counter = create(h(Count));
    root = create(screen(false, true));
  });
  expect(seen).toBe(1);
  act(() => root?.update(screen(true, true)));
  expect(seen).toBe(2);
  // Left out, the visible prop means showing, as React Native's does.
  act(() => root?.update(h(Fragment, null, h(Modal, {}), h(Modal, {}))));
  expect(seen).toBe(2);
  act(() => root?.update(screen(true, null)));
  expect(seen).toBe(1);
  act(() => root?.update(screen(false, false)));
  expect(seen).toBe(0);
  // Props reach React Native's modal.
  act(() => root?.update(screen(false, true)));
  expect(root?.root.findAllByType("Modal" as never)[1]?.props.transparent).toBe(true);
  act(() => root?.unmount());
  expect(seen).toBe(0);
  act(() => counter?.unmount());
});

// Lint stops a named import of React Native's Modal; these are the ways around it.
it("leaves no way to React Native's Modal in the app but the counted one", () => {
  const mobile = join(import.meta.dirname, "..");
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return files(path);
      return /\.tsx?$/.test(entry.name) ? [path] : [];
    });
  const around = /import\s+\*\s+as\s+\w+\s+from\s+"react-native"|require\(\s*"react-native"\s*\)/;
  const offenders = [...files(join(mobile, "src")), ...files(join(mobile, "app"))]
    .filter((path) => around.test(readFileSync(path, "utf8")))
    .map((path) => relative(mobile, path));
  expect(offenders).toEqual([]);
});
