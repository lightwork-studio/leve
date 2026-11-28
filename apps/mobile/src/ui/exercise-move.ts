import { type ComponentRef, type RefObject, useLayoutEffect, useRef } from "react";
import { type HostInstance, Keyboard, Platform, type ScrollView } from "react-native";
import { space } from "../theme.ts";
import { moveFocus } from "./focus.ts";
import { revealInList } from "./reveal.ts";

/**
 * Moving an exercise up or down from a control that moves with it, such as its card's ⋯ button.
 * Once the list has drawn the new order, the control is scrolled into view and takes focus, so the
 * lifter (or a screen reader) follows the exercise to its new place.
 */
export function useExerciseMove({
  control,
  index,
  count,
  scroll,
  topInset = 0,
}: {
  control: RefObject<HostInstance | null>;
  index: number;
  count: number;
  scroll: RefObject<ComponentRef<typeof ScrollView> | null>;
  topInset?: number;
}) {
  const pending = useRef(false);
  const move = (direction: -1 | 1, onMove: (direction: -1 | 1) => boolean | undefined) => {
    if (Platform.OS !== "web") Keyboard.dismiss();
    pending.current = true;
    if (onMove(direction) === false) pending.current = false;
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new place in the list is what a move changes.
  useLayoutEffect(() => {
    if (!pending.current) return;
    pending.current = false;
    const button = control.current;
    if (!button) return;
    if (Platform.OS === "web") {
      const element = button as unknown as HTMLElement;
      const frame = requestAnimationFrame(() => revealInList(element, "nearest"));
      const cancelFocus = moveFocus(button);
      return () => {
        cancelAnimationFrame(frame);
        cancelFocus();
      };
    }
    const viewport = scroll.current;
    const content = viewport?.getInnerViewRef();
    if (!viewport || !content) return;
    let current = true;
    button.measureLayout(content, (_x, y) => {
      if (current) viewport.scrollTo({ y: Math.max(0, y - topInset - space.md), animated: false });
    });
    const cancelFocus = moveFocus(button);
    return () => {
      current = false;
      cancelFocus();
    };
  }, [index, count, control, scroll, topInset]);
  return move;
}
