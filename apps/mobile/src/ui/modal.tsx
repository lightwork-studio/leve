import { type ComponentProps, useLayoutEffect, useSyncExternalStore } from "react";
import { Modal as NativeModal } from "react-native";

let open = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function change(by: number) {
  open += by;
  for (const listener of listeners) listener();
}

const read = () => open;

/**
 * React Native's Modal, counted while it shows, so something that would appear by itself (such as
 * a reminder) can wait until no sheet, menu or dialog is open. Use it in place of React Native's.
 */
export function Modal(props: ComponentProps<typeof NativeModal>) {
  const showing = props.visible !== false;
  // Counted in the same commit that shows it, so nothing can slip in between.
  useLayoutEffect(() => {
    if (!showing) return;
    change(1);
    return () => change(-1);
  }, [showing]);
  return <NativeModal {...props} />;
}

/** How many modals are showing right now. */
export function useOpenModals(): number {
  return useSyncExternalStore(subscribe, read, read);
}
