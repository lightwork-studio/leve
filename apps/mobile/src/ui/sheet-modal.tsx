import { type ComponentProps, createContext, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { Modal } from "./modal.tsx";

/** Whether the modal around a field can show the keyboard yet. Null outside a modal. */
export const ModalReady = createContext<boolean | null>(null);

/** From the app's window losing the front to the modal's window having it. */
const HANDOVER_MS = 50;
/** For a modal above another one, where the app's window had already lost the front. */
const FALLBACK_MS = 350;

/**
 * React Native's Modal for anything that may hold a text field. On Android a modal is a window of
 * its own and the keyboard only opens for the window in front, so a field that opens focused waits
 * for that (see `TextInput`).
 */
export function SheetModal({ onShow, children, ...props }: ComponentProps<typeof Modal>) {
  const [shown, setShown] = useState(false);
  const [ready, setReady] = useState(Platform.OS !== "android");
  const inFront = useRef(false);
  const visible = props.visible !== false;
  useEffect(() => {
    if (ready || !visible) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const readyIn = (delay: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => setReady(true), delay);
    };
    const front = AppState.addEventListener("blur", () => {
      inFront.current = true;
      readyIn(HANDOVER_MS);
    });
    if (shown) readyIn(inFront.current ? HANDOVER_MS : FALLBACK_MS);
    return () => {
      clearTimeout(timer);
      front.remove();
    };
  }, [shown, ready, visible]);
  return (
    <Modal
      {...props}
      onShow={(event) => {
        setShown(true);
        onShow?.(event);
      }}
    >
      <ModalReady.Provider value={ready}>{children}</ModalReady.Provider>
    </Modal>
  );
}

/**
 * How a sheet or dialog makes room for the keyboard. Android draws the app behind the keyboard too
 * (edge to edge), so it needs the same room as iOS. Browsers resize or scroll by themselves.
 */
export const keyboardBehavior = Platform.OS === "web" ? undefined : "padding";
