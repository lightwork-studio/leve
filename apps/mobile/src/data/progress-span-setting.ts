import { useSyncExternalStore } from "react";
import {
  DEFAULT_SPAN,
  type ProgressSpan,
  type ProgressSpanKey,
  progressSpan,
} from "../model/progress-span.ts";
import {
  readDevicePreference,
  subscribeDevicePreferences,
  writeDevicePreference,
} from "./device-preference-store.ts";

// How much time Progress was left showing on this phone.
const SPAN = "progressSpan";

export function readProgressSpan(): ProgressSpan {
  return progressSpan(readDevicePreference(SPAN));
}

export function useProgressSpan(): ProgressSpan {
  return useSyncExternalStore(subscribeDevicePreferences, readProgressSpan, () =>
    progressSpan(DEFAULT_SPAN),
  );
}

export function saveProgressSpan(span: ProgressSpanKey): void {
  writeDevicePreference(SPAN, span);
}
