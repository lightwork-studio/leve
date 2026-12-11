import PostHog from "posthog-react-native";
import { buildInfo } from "../build-info.ts";

/** PostHog's EU Cloud, where Leve's project lives. */
const host = "https://eu.i.posthog.com";

/**
 * PostHog for builds with diagnostics: TestFlight and development, never the App Store. It records
 * the screen unmasked, because these builds are the maintainer's own: a replay has to show what
 * went wrong. Nothing identifies the person; sessions are found by time and release.
 */
export function startPostHog(key: string) {
  const client = new PostHog(key, {
    host,
    enableSessionReplay: true,
    sessionReplayConfig: {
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
  });
  void client.register({
    leve_release: buildInfo.releaseNumber ?? null,
    leve_commit: buildInfo.commit,
    leve_build: buildInfo.label,
  });
  return client;
}
