import type { NativeIntent } from "expo-router";
import { backToOpen, type WorkoutScreen } from "../src/ui/navigation.ts";

/** The links on the Live Activity (see `workoutSession`), which carry nothing else. */
const WORKOUT_LINK = /^[a-z][a-z\d+.-]*:\/\/\/?(workout\/(?:active|finish))$/i;

/**
 * Takes a link to the running workout back to it where it is open already, since the router would
 * open it a second time above a screen opened from it. Every other link goes to the router.
 */
export const redirectSystemPath: NonNullable<NativeIntent["redirectSystemPath"]> = ({
  path,
  initial,
}) => {
  // Leve opens with this link: nothing is on the stack yet.
  if (initial) return path;
  const screen = WORKOUT_LINK.exec(path)?.[1] as WorkoutScreen | undefined;
  return screen && backToOpen(screen) ? null : path;
};
