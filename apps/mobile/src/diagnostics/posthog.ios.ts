import PostHog from "posthog-react-native";
import { buildInfo } from "../build-info.ts";
import { withoutUrlQueries } from "./timings.ts";

/** PostHog's EU Cloud, where Leve's project lives. */
const host = "https://eu.i.posthog.com";

/**
 * PostHog for TestFlight builds, never the App Store. It records the screen unmasked apart from text
 * being typed (a pasted pairing link, say), because these builds are the maintainer's own: a replay
 * has to show what went wrong. Nothing names the person, though PostHog can store the IP address;
 * sessions are found by time and release. Addresses lose their query, where a pairing code can be.
 * disableGeoip covers only events sent from JavaScript: the native replay SDK's own events can
 * still be located.
 */
export function startPostHog(key: string) {
  const client = new PostHog(key, {
    host,
    enableSessionReplay: true,
    sessionReplayConfig: {
      // On iOS this hides every label too, not only fields. Fields hide what is typed through
      // ph-no-capture instead (src/ui/text-input.tsx).
      maskAllTextInputs: false,
      maskAllImages: false,
      captureLog: true,
      captureNetworkTelemetry: true,
    },
    captureAppLifecycleEvents: true,
    errorTracking: {
      autocapture: { uncaughtExceptions: true, unhandledRejections: true, console: ["error"] },
    },
    disableSurveys: true,
    disableGeoip: true,
    // Leve sends no push notifications, so PostHog captures neither subscriptions nor opens.
    capturePushNotificationSubscriptions: false,
    capturePushNotificationOpened: false,
    before_send: withoutUrlQueries,
  });
  void client.register({
    leve_release: buildInfo.releaseNumber ?? null,
    leve_commit: buildInfo.commit,
    leve_build: buildInfo.label,
  });
  return client;
}
