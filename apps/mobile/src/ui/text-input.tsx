import {
  type ComponentRef,
  forwardRef,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import { TextInput as NativeTextInput, Platform, type TextInputProps } from "react-native";
import { focusOpenedField } from "./focus.ts";
import { ModalReady } from "./sheet-modal.tsx";
import { useColors } from "./themed.ts";

type Field = ComponentRef<typeof NativeTextInput>;

/**
 * React Native's text field, for fields that may open focused. In a browser React focuses an
 * autoFocus field with focus(), which scrolls every page around the app to show it, so a note
 * opened for editing in the web demo moved the landing page. Here the browser focuses it without
 * that and only the list it sits in moves. Phones keep React Native's own autoFocus, except in a
 * modal that is still opening on Android: focused then, a field gets no keyboard, so it waits until
 * the modal is ready for one.
 *
 * On phones every field also carries PostHog's ph-no-capture mark in its testID (the view's
 * accessibilityIdentifier, which VoiceOver doesn't read), so a TestFlight session replay hides
 * what is typed while showing the rest of the screen. The app's other files use this component
 * rather than React Native's, so no field goes without it. The mark is unique to each field:
 * React Native reuses a field's native view for the next one, and a reused view that switches
 * between one line and several gets a new inner view, which it labels only when the testID
 * changes. With one shared mark the next field would come up unmarked, and recorded. For the
 * same reason the mark changes with multiline, should a field ever switch while on screen.
 */
export const TextInput = forwardRef<Field, TextInputProps>(function TextInput(
  { autoFocus, testID, ...props },
  ref,
) {
  const web = Platform.OS === "web";
  const android = Platform.OS === "android";
  const c = useColors();
  const modalReady = useContext(ModalReady);
  const focusLate = useRef(android && !!autoFocus && modalReady === false);
  const mark = useId();
  const node = useRef<Field | null>(null);
  const attach = useCallback(
    (field: Field | null) => {
      node.current = field;
      assign(ref, field);
    },
    [ref],
  );
  // Only when the field appears, as autoFocus does: not again when React shows it again without
  // mounting it anew, such as a Suspense boundary revealing it.
  const focusOnOpen = useRef(web && !!autoFocus).current;
  const opened = useRef(false);
  useLayoutEffect(() => {
    if (!focusOnOpen || opened.current) return;
    return focusOpenedField(node.current as unknown as HTMLElement | null, () => {
      opened.current = true;
    });
  }, [focusOnOpen]);
  useEffect(() => {
    if (!focusLate.current || modalReady === false) return;
    focusLate.current = false;
    node.current?.focus();
  }, [modalReady]);
  return (
    <NativeTextInput
      ref={attach}
      // Android draws its own teal unless told otherwise.
      {...(android && { cursorColor: c.fg, selectionHandleColor: c.fg })}
      {...props}
      testID={web ? testID : noCapture(testID, props.multiline ? `${mark}m` : mark)}
      {...(!web && autoFocus !== undefined ? { autoFocus: autoFocus && !focusLate.current } : {})}
    />
  );
});

/**
 * A testID that makes PostHog's replay mask the view and all it holds: it masks any view whose
 * accessibilityIdentifier contains ph-no-capture. The browser ignores it.
 */
export function noCapture(testID?: string, unique?: string) {
  return [testID, "ph-no-capture", unique].filter(Boolean).join(" ");
}

function assign<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === "function") ref(value);
  else if (ref) ref.current = value;
}
