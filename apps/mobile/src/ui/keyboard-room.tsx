import { type ComponentRef, type ReactNode, useEffect, useRef, useState } from "react";
import { Keyboard, Platform, View } from "react-native";

/**
 * Keeps a screen's scrolling content above the keyboard on Android, as iOS does for its scroll views
 * by itself. Android draws the app behind the keyboard, so the content gives up the part the
 * keyboard covers, and Android then scrolls the field being typed in into what is left. Whatever is
 * under the content, such as the live workout's dock, stays behind the keyboard. Sheets and dialogs
 * make their own room (see `keyboardBehavior`).
 */
export function KeyboardRoom({ children }: { children: ReactNode }) {
  return Platform.OS === "android" ? <Room>{children}</Room> : children;
}

function Room({ children }: { children: ReactNode }) {
  const view = useRef<ComponentRef<typeof View>>(null);
  const [covered, setCovered] = useState(0);
  useEffect(() => {
    let open = false;
    const show = Keyboard.addListener("keyboardDidShow", ({ endCoordinates }) => {
      open = true;
      view.current?.measureInWindow((_x, y, _width, height) => {
        if (open) setCovered(Math.max(0, y + height - endCoordinates.screenY));
      });
    });
    const hide = Keyboard.addListener("keyboardDidHide", () => {
      open = false;
      setCovered(0);
    });
    return () => {
      open = false;
      show.remove();
      hide.remove();
    };
  }, []);
  return (
    // Padding keeps the view's own size, so a keyboard that changes height is measured right again.
    <View ref={view} collapsable={false} style={{ flex: 1, paddingBottom: covered }}>
      {children}
    </View>
  );
}
