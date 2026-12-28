import { requireOptionalNativeModule } from "expo";
import { useSegments } from "expo-router";
import { useEffect } from "react";
import { screenName } from "./screen-name.ts";
// Without an extension, so phones get Sentry and browsers the version without it.
import { noteScreen } from "./sentry";

interface TimingStore {
  setLeveActivityTimingsRecorded?(on: boolean): void;
}

// Expo Go lacks the widgets module, like any binary without Leve's Live Activity.
const timings = requireOptionalNativeModule<TimingStore>("ExpoWidgets");

/**
 * Notes each screen, as its route pattern, for the trail of the next crash report
 * (src/diagnostics/sentry.native.ts). It also tells iOS to stop keeping the Lock Screen tap
 * timings that earlier TestFlight builds sent on, and to drop what it kept.
 */
export function DiagnosticsHost() {
  const screen = screenName(useSegments());
  useEffect(() => {
    noteScreen(screen);
  }, [screen]);
  useEffect(() => {
    timings?.setLeveActivityTimingsRecorded?.(false);
  }, []);
  return null;
}
