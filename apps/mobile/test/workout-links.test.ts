import { createRequire } from "node:module";
import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

// Links and taps on the Live Activity, over the router's own stack: Leve decides whether to go back
// to a screen that is open, and the router's real reducer says what the stack becomes.

interface Route {
  key?: string;
  name: string;
  params?: object;
}
interface State {
  key: string;
  index: number;
  routes: Route[];
}
type Reduce = (
  state: State,
  action: object,
  options: { routeNames: string[]; routeParamList: object; routeGetIdList: object },
) => { state: State };

const { StackRouter } = createRequire(import.meta.url)(
  "expo-router/build/react-navigation/routers/StackRouter.js",
) as { StackRouter: (options: object) => { getStateForAction: Reduce } };

const SCREENS = ["(tabs)", "workout/active", "workout/finish", "exercise/[id]", "settings"];
const stack = vi.hoisted(() => ({
  state: undefined as unknown,
  ref: { current: null as null | { getRootState(): unknown; dispatch(action: object): void } },
  navigate: vi.fn(),
}));
vi.mock("expo-router", () => ({
  router: { navigate: stack.navigate },
  useNavigationContainerRef: () => stack.ref,
}));

const { openLiveWorkout, useRootNavigation } = await import("../src/ui/navigation.ts");
const { redirectSystemPath } = await import("../app/+native-intent.ts");

const reduce = (action: object) => {
  const options = { routeNames: SCREENS, routeParamList: {}, routeGetIdList: {} };
  stack.state = StackRouter({}).getStateForAction(stack.state as State, action, options).state;
};
/** Opens Leve on these screens, the last one in sight. */
function open(...routes: (string | Route)[]) {
  stack.state = {
    type: "stack",
    key: "stack",
    stale: false,
    routeKeySeq: 0,
    routeNames: SCREENS,
    index: routes.length - 1,
    routes: routes.map((route, i) => ({
      key: `screen-${i}`,
      ...(typeof route === "string" ? { name: route } : route),
    })),
  };
}
const shown = () => (stack.state as State).routes.map(({ name }) => name);
/** iOS hands Leve a link while it is running; the router opens what Leve leaves to it. */
const follow = (path: string) => redirectSystemPath({ path, initial: false });

function Root() {
  useRootNavigation();
  return null;
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stack.ref.current = {
    // As the router nests it: the app's stack is inside its own root route.
    getRootState: () => ({ index: 0, routes: [{ name: "__root", state: stack.state }] }),
    dispatch: reduce,
  };
  stack.navigate.mockReset().mockImplementation((path: string) => {
    reduce({ type: "NAVIGATE", payload: { name: path.slice(1) } });
  });
  await act(async () => void create(createElement(Root)));
});

const exercise = { name: "exercise/[id]", params: { id: "squat", aboveModal: "1" } };

it("takes the activity's link back to the workout under the screens opened from it", () => {
  open("(tabs)", "workout/active", exercise);
  const workout = (stack.state as State).routes[1]?.key;
  expect(follow("leve:///workout/active")).toBeNull();
  expect(shown()).toEqual(["(tabs)", "workout/active"]);
  // The same screen, not a new one in its place.
  expect((stack.state as State).routes[1]?.key).toBe(workout);
});

it("keeps the workout, and the chosen next routine, when their screen is already in sight", () => {
  open("(tabs)", "workout/active");
  expect(follow("leve-preview:///workout/active")).toBeNull();
  expect(shown()).toEqual(["(tabs)", "workout/active"]);

  open("(tabs)", { name: "workout/finish", params: { next: "legs" } });
  expect(follow("leve:///workout/finish")).toBeNull();
  expect((stack.state as State).routes).toMatchObject([
    { name: "(tabs)" },
    { name: "workout/finish", params: { next: "legs" } },
  ]);
});

it("leaves the finish screen for the workout it was opened from", () => {
  open("(tabs)", "workout/active", "workout/finish");
  expect(follow("leve:///workout/active")).toBeNull();
  expect(shown()).toEqual(["(tabs)", "workout/active"]);
});

it("leaves the link to the router while that screen isn't open, or Leve is still starting", () => {
  open("(tabs)", "settings");
  expect(follow("leve:///workout/active")).toBe("leve:///workout/active");
  open("(tabs)", "workout/active");
  expect(follow("leve:///workout/finish")).toBe("leve:///workout/finish");
  expect(shown()).toEqual(["(tabs)", "workout/active"]);

  expect(redirectSystemPath({ path: "leve:///workout/active", initial: true })).toBe(
    "leve:///workout/active",
  );
  stack.ref.current = null;
  expect(follow("leve:///workout/active")).toBe("leve:///workout/active");
});

it("leaves every other link to the router", () => {
  open("(tabs)", "workout/active", exercise);
  for (const path of [
    "leve:///",
    "leve:///workout/active-1",
    "leve:///workout/notes/active",
    "leve://connect?code=workout/active",
  ])
    expect(follow(path)).toBe(path);
  expect(shown()).toEqual(["(tabs)", "workout/active", "exercise/[id]"]);
});

it("opens the workout once for a set to review, however often it asks", () => {
  open("(tabs)", "workout/active", exercise);
  openLiveWorkout();
  openLiveWorkout();
  expect(shown()).toEqual(["(tabs)", "workout/active"]);

  open("(tabs)", "settings");
  openLiveWorkout();
  openLiveWorkout();
  expect(shown()).toEqual(["(tabs)", "settings", "workout/active"]);
});
