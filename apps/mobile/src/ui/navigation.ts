import { router, useNavigationContainerRef } from "expo-router";
import { useLayoutEffect } from "react";

/** Back to the tabs, leaving nothing of a workout behind on the stack. */
export function goHome(): void {
  if (router.canDismiss()) router.dismissAll();
  else router.replace("/");
}

/** The screens of the running workout. Each is open at most once. */
export type WorkoutScreen = "workout/active" | "workout/finish";

type RootNavigation = Pick<
  NonNullable<ReturnType<typeof useNavigationContainerRef>["current"]>,
  "getRootState" | "dispatch"
>;
interface OpenScreens {
  index?: number;
  routes: readonly { name: string; state?: OpenScreens }[];
}

let root: { current: RootNavigation | null } = { current: null };

/** Lets `backToOpen` find the open screens. For the root layout. */
export function useRootNavigation(): void {
  const ref = useNavigationContainerRef();
  useLayoutEffect(() => {
    root = ref;
  }, [ref]);
}

/**
 * Closes whatever is above `screen` if it is open, and says whether it was. The router's own
 * `navigate` and `push` only look at the screen in sight, so they would open a second copy over a
 * screen opened from the workout. `dismissTo` would replace the tabs if the workout closed just
 * before; this opens it instead.
 */
export function backToOpen(screen: WorkoutScreen): boolean {
  const navigation = root.current;
  let state = navigation?.getRootState() as OpenScreens | undefined;
  while (state && !state.routes.some(({ name }) => name === screen))
    state = state.routes[state.index ?? state.routes.length - 1]?.state;
  if (!navigation || !state) return false;
  navigation.dispatch({ type: "NAVIGATE", payload: { name: screen, pop: true, merge: true } });
  return true;
}

/** Shows the running workout, from wherever Leve is. */
export function openLiveWorkout(): void {
  if (!backToOpen("workout/active")) router.navigate("/workout/active");
}
