import { useLocalSearchParams } from "expo-router";

/**
 * The route param of a screen opened from a native modal, such as the live workout. Without a
 * presentation of its own, iOS would show such a screen as a page sheet over the modal (or, as a
 * card, behind it), so the stack presents it the way it presents an opaque cover, and its sync line
 * doesn't lead to Settings, which would open as a sheet in turn. A param, because the stack's
 * state is one render behind in the render that first shows a route. So a screen that opens others
 * passes the mark on (see `useAboveModal`).
 */
export const ABOVE_MODAL = { aboveModal: "1" } as const;

/** Whether `route` was opened from a native modal (see `ABOVE_MODAL`). */
export function isAboveModal(route: { params?: object }): boolean {
  return (
    (route.params as { aboveModal?: unknown } | undefined)?.aboveModal === ABOVE_MODAL.aboveModal
  );
}

/**
 * The mark for this screen to add to the params of every screen it opens: `ABOVE_MODAL` when it is
 * above a native modal itself, since what it opens is too, and nothing otherwise.
 */
export function useAboveModal(): Partial<typeof ABOVE_MODAL> {
  return isAboveModal({ params: useLocalSearchParams() }) ? ABOVE_MODAL : {};
}
