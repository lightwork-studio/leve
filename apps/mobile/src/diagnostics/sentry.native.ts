import * as Sentry from "@sentry/react-native";
import { channel } from "expo-updates";
import { imageType } from "../data/image-type.ts";
import {
  anonymizeEvent,
  keepBreadcrumb,
  scrubEvent,
  sentryDsn,
  sentryEnvironment,
} from "./scrub.ts";

/**
 * Crash reports and problem reports, through Sentry (its EU region), in every build that carries a
 * DSN: TestFlight and the App Store (`EXPO_PUBLIC_SENTRY_DSN` in eas.json). A development build or
 * a test has none, and then nothing here runs or sends.
 *
 * Reports are anonymous: no IP address, no user and nothing else that stays the same for a phone,
 * no screenshot or view hierarchy of the app, no session replay, no tracing, and none of the app's
 * data (src/diagnostics/scrub.ts decides what may go).
 *
 * The native SDK sends some things on its own, past every JavaScript filter:
 * - Sessions carry the installation ID (`did`), whatever user is set, so session tracking is off,
 *   and Sentry can't count crash-free sessions or users.
 * - Native crashes and app hangs fall back to the installation ID as their user when none is set,
 *   so a user that is the same on every phone is set for them: Sentry.setUser reaches the native
 *   scope, which the crash reporter writes into each crash report, and the user read back from it
 *   keeps the installation ID out. Their device details beyond that are dropped by Sentry when
 *   they arrive (infra's Sentry stack), not here.
 */
const dsn = sentryDsn(process.env.EXPO_PUBLIC_SENTRY_DSN);

/** The user of every report from every phone, so none carries one of its own. */
export const ANONYMOUS_USER = "anonymous";

if (dsn) {
  Sentry.init({
    dsn,
    environment: sentryEnvironment(channel),
    sendDefaultPii: false,
    enableAutoSessionTracking: false,
    // Native crashes and app hangs are what these reports are for, so they stay on (the defaults).
    enableNativeCrashHandling: true,
    enableAppHangTracking: true,
    // Errors and crashes only: no tracing, profiling or replay.
    enableAutoPerformanceTracing: false,
    enableAppStartTracking: false,
    enableNativeFramesTracking: false,
    enableStallTracking: false,
    enableUserInteractionTracing: false,
    // A picture or the view tree of the screen would show workouts.
    attachScreenshot: false,
    attachViewHierarchy: false,
    // Requests carry sync addresses and tokens.
    enableCaptureFailedRequests: false,
    enableNetworkBreadcrumbs: false,
    // The native layer's own breadcrumbs (taps, system events) aren't filtered by beforeBreadcrumb.
    enableAutoBreadcrumbTracking: false,
    enableUserInteractionBreadcrumbs: false,
    enableActivityLifecycleBreadcrumbs: false,
    enableSystemEventBreadcrumbs: false,
    enableAppComponentBreadcrumbs: false,
    enableNetworkEventBreadcrumbs: false,
    maxBreadcrumbs: 30,
    beforeBreadcrumb: (crumb) => keepBreadcrumb(crumb),
    beforeSend: (event) => scrubEvent(event),
  });
  // After the integrations, for every kind of event: problem reports skip beforeSend.
  Sentry.getGlobalScope().addEventProcessor((event) => anonymizeEvent(event));
  // Synced to the native layer, so its events don't take the installation ID as their user. The
  // processor above removes it from the events sent from here.
  Sentry.setUser({ id: ANONYMOUS_USER });
}

/** Whether this build sends crash and problem reports. */
export const reportsEnabled = dsn !== null;

/** Notes the screen now showing, as its route pattern, for the next crash report's trail. */
export function noteScreen(route: string) {
  if (!dsn) return;
  Sentry.addBreadcrumb({ category: "navigation", message: route, level: "info" });
}

export interface ProblemReport {
  message: string;
  email?: string;
  /** A picture the person chose to attach: JPEG or PNG bytes. */
  screenshot?: Uint8Array;
}

/**
 * Sends a problem report the person wrote. Sentry adds the app version and the device; nothing
 * else of the app goes with it. Offline, the SDK keeps it and sends it later. Returns whether it
 * was handed over.
 */
export function sendProblemReport({ message, email, screenshot }: ProblemReport) {
  // captureFeedback returns an event ID even when no client would send it.
  if (!dsn || !Sentry.getClient()) return false;
  // Named and typed by what the bytes are, not by what the picker said they were.
  const kind = screenshot ? imageType(screenshot) : null;
  if (screenshot && !kind) return false;
  const id = Sentry.captureFeedback(
    { message, ...(email ? { email } : {}) },
    screenshot && kind
      ? {
          attachments: [
            {
              filename: `screenshot.${kind.extension}`,
              data: screenshot,
              contentType: kind.contentType,
            },
          ],
        }
      : undefined,
  );
  return typeof id === "string" && id.length > 0;
}
