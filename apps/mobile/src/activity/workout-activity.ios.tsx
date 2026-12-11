import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import { router } from "expo-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { useAppearanceSetting } from "../data/appearance-setting.ts";
import { readDevicePreference, writeDevicePreference } from "../data/device-preference-store.ts";
import { restTimer } from "../data/rest-timer.ts";
import { useWorkoutPlayer } from "../ui/live/use-workout-player.ts";
import { showToast } from "../ui/notice.tsx";
import { type ActivityTapInbox, activityDelivery, activityUpdates } from "./delivery.ts";
import { workoutFrame } from "./frame.ts";
import { refreshAfterLog } from "./log-player.ios.ts";
import { workoutSession } from "./session.ts";

/** The workout this phone last showed a Live Activity for. */
const ACTIVITY_WORKOUT = "liveActivityWorkout";

function loadWidgets() {
  // Expo Go lacks the native extension. Import its module only in a capable binary.
  const inbox = requireOptionalNativeModule<ActivityTapInbox>("ExpoWidgets");
  const scheme = Constants.expoConfig?.scheme;
  if (!inbox?.pendingLeveActivityTaps || typeof scheme !== "string") return null;
  const { workoutActivity } = require("./layout.ios.tsx") as typeof import("./layout.ios.tsx");
  const { addUserInteractionListener } = require("expo-widgets") as typeof import("expo-widgets");
  const activity = workoutSession(workoutActivity, scheme, {
    shown: () => {
      const id = readDevicePreference(ACTIVITY_WORKOUT);
      return typeof id === "string" && id ? id : undefined;
    },
    remember: (id) => {
      if (readDevicePreference(ACTIVITY_WORKOUT) !== id)
        writeDevicePreference(ACTIVITY_WORKOUT, id);
    },
    forget: () => {
      if (readDevicePreference(ACTIVITY_WORKOUT)) writeDevicePreference(ACTIVITY_WORKOUT, "");
    },
  });
  return {
    activity,
    inbox,
    workoutActivity,
    session: activityDelivery(
      activity,
      inbox,
      () => AppState.currentState === "active",
      () => {
        router.navigate("/workout/active");
        showToast("Review the current set before logging.");
      },
    ),
    addUserInteractionListener,
  };
}
export const widgets = loadWidgets();

export function UnavailableWorkoutActivity() {
  useEffect(() => {
    const clear = () => void widgets?.activity.publish(null, true);
    clear();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") clear();
    });
    return () => sub.remove();
  }, []);
  return null;
}

export function WorkoutActivityHost() {
  return widgets ? <LiveWorkout /> : null;
}

function LiveWorkout() {
  const player = useWorkoutPlayer({ inOrder: true });
  const appearance = useAppearanceSetting();
  const [revision, refresh] = useState(0);
  const rest = player?.rest;
  const latestStore = useRef(player?.store);
  useEffect(() => {
    if (!rest) return;
    const timer = setTimeout(
      () => refresh((n) => n + 1),
      Math.max(0, rest.endsAt - Date.now()) + 1,
    );
    return () => clearTimeout(timer);
  }, [rest]);
  useEffect(() => {
    const drain = () => {
      if (!widgets) return;
      const store = latestStore.current;
      void widgets.session.drain(
        store && AppState.currentState !== "active"
          ? () => refreshAfterLog(store, widgets.activity)
          : undefined,
      );
    };
    const updates = activityUpdates({
      isActive: () => AppState.currentState === "active",
      refreshRest: restTimer.refresh,
      saveRest: () => {
        const store = latestStore.current;
        if (store) restTimer.save(store);
      },
      refreshActivity: () => refresh((n) => n + 1),
      drain,
    });
    const app = AppState.addEventListener("change", updates.appStateChanged);
    const events = widgets?.addUserInteractionListener(updates.interacted);
    drain();
    return () => {
      app.remove();
      events?.remove();
    };
  }, []);
  const lastRevision = useRef(-1);
  // Sent in a task of its own, after the screen has painted. React runs effects of a change made by
  // a tap (a logged set, say) before the paint, so building and sending the frame there held back
  // the next set and the rest timer until the activity had its frame. Changes that come quicker
  // than that send only the latest frame.
  const scheduled = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retry = useRef(false);
  const ended = useRef(false);
  useEffect(() => {
    latestStore.current = player?.store;
    if (!widgets) return;
    const loaded = widgets;
    retry.current ||= lastRevision.current !== revision;
    lastRevision.current = revision;
    if (scheduled.current !== null) clearTimeout(scheduled.current);
    scheduled.current = setTimeout(() => {
      scheduled.current = null;
      if (ended.current) return;
      const frame = workoutFrame(
        player,
        Date.now(),
        Number.parseInt(String(Platform.Version), 10) >= 17,
        appearance,
      );
      const again = retry.current;
      retry.current = false;
      void loaded.session.publish(frame, again).then(() => {
        // Back in the app, −1 and +1 pressed on the activity become the set's typed reps.
        if (AppState.currentState === "active") loaded.activity.keepReps();
      });
    }, 0);
  });
  useLayoutEffect(() => {
    ended.current = false;
    return () => {
      // A frame still waiting must not bring back the activity this ends.
      ended.current = true;
      if (scheduled.current !== null) clearTimeout(scheduled.current);
      void widgets?.session.publish(null);
    };
  }, []);
  return null;
}
