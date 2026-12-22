import { useIsFocused } from "expo-router";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { useProgressSpan } from "../data/progress-span-setting.ts";
import {
  type ProgressSpan,
  type SpanBounds,
  spanBounds,
  spanPage,
  weeksOfHistory,
} from "../model/progress-span.ts";

/** The week the bar shows, kept apart from the tab layout so paging redraws only what follows it. */
export interface ShownWeekStore {
  /** The week shown, as weeks before this one. A new day brings it back to this week. */
  back(today: number): number;
  show(today: number, back: number): void;
  subscribe(listener: () => void): () => void;
}

export function createShownWeekStore(): ShownWeekStore {
  let shown = { today: 0, back: 0 };
  const listeners = new Set<() => void>();
  return {
    back: (today) => (shown.today === today ? shown.back : 0),
    show(today, back) {
      shown = { today, back };
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const ShownWeekContext = createContext<ShownWeekStore>(createShownWeekStore());

/** Which week the bar shows, as weeks before this one, shared by every tab. */
export function useShownWeek(today: number): [number, (back: number) => void] {
  const store = useContext(ShownWeekContext);
  const read = () => store.back(today);
  const back = useSyncExternalStore(store.subscribe, read, read);
  const show = useCallback((to: number) => store.show(today, to), [store, today]);
  return [back, show];
}

/**
 * The time Progress covers: the chosen span that holds the week the bar shows. Out of sight,
 * Progress keeps the one it last showed, so paging the bar on another tab doesn't work its figures
 * out again.
 */
export function useShownSpan(
  today: number,
  firstWorkout: number | undefined,
  firstWeekday: number,
): { span: ProgressSpan; bounds: SpanBounds } {
  const store = useContext(ShownWeekContext);
  const span = useProgressSpan();
  const focused = useIsFocused();
  const earliest = weeksOfHistory(firstWorkout, today, firstWeekday);
  const held = useRef(0);
  const read = () => (focused ? spanPage(store.back(today), earliest, span.weeks) : held.current);
  const page = useSyncExternalStore(store.subscribe, read, read);
  held.current = page;
  const bounds = useMemo(
    () => spanBounds(span.weeks, page, today, firstWeekday),
    [span, page, today, firstWeekday],
  );
  return { span, bounds };
}
