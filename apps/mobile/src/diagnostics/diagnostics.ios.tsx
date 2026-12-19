import { requireOptionalNativeModule } from "expo";
import { useSegments } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";
import { padTraceEvent, setPadTraceSink } from "./pad-trace.ts";
import { screenName, sendTimings } from "./timings.ts";

interface TouchRecorder {
  start(padTag: number): Promise<void>;
  stop(): Promise<unknown>;
}

interface TimingStore {
  setLeveActivityTimingsRecorded?(on: boolean): void;
  takeLeveActivityTimings?(): unknown;
}

// Only builds with a PostHog key load PostHog: TestFlight (eas.json), or a local development
// server that sets it. Elsewhere the key is missing when the bundle is made, the condition is a
// constant, and the SDK isn't bundled. app.config.js refuses the key in App Store builds.
const client = process.env.EXPO_PUBLIC_POSTHOG_KEY
  ? (require("./posthog.ios.ts") as typeof import("./posthog.ios.ts")).startPostHog(
      process.env.EXPO_PUBLIC_POSTHOG_KEY,
    )
  : null;
// Expo Go lacks the widgets module, like any binary without Leve's Live Activity.
const timings = requireOptionalNativeModule<TimingStore>("ExpoWidgets");
// Where fingers land on the live workout's number pad (src/diagnostics/pad-trace.ts). A binary
// without the recorder still sends what JavaScript received.
const recorder = client ? requireOptionalNativeModule<TouchRecorder>("LeveTouchTrace") : null;
if (client)
  setPadTraceSink({
    start: (padTag) => {
      if (padTag !== undefined) void recorder?.start(padTag).catch(() => {});
    },
    stop: () => (recorder ? recorder.stop() : Promise.resolve(null)),
    send: (properties) => void client.capture(padTraceEvent, { ...properties }),
    now: () => performance.now(),
  });

/** Names each screen for PostHog and sends the Lock Screen timings iOS kept meanwhile. */
export function DiagnosticsHost() {
  const screen = screenName(useSegments());
  useEffect(() => {
    void client?.screen(screen);
  }, [screen]);
  useEffect(() => {
    // A build without diagnostics also clears what an earlier one kept.
    timings?.setLeveActivityTimingsRecorded?.(client !== null);
    const store = timings;
    if (!client || !store?.takeLeveActivityTimings) return;
    const send = () =>
      sendTimings(store.takeLeveActivityTimings?.(), (event, properties, options) => {
        void client.capture(event, properties, options);
      });
    send();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") send();
    });
    return () => sub.remove();
  }, []);
  return null;
}
