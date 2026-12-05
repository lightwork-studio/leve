import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import type { ReactElement } from "react";
import { palettes } from "../theme.ts";
import { isAboveModal } from "./above-modal.ts";
import { useAppearance } from "./themed.ts";

/**
 * How a screen arrives: `push` slides in from the side (going deeper), `cover` rises from the
 * bottom (a task such as the live workout, dismissed downwards), `fade` cross-fades, and
 * `reveal` (a result) brings its own content in: phones cross-fade it, browsers show it at once.
 */
export type Transition = "push" | "cover" | "fade" | "reveal";

export interface StackScreen {
  name: string;
  transition: Transition;
  /** Whether a swipe can close it: on for pushed screens, off for covers and fades. */
  swipe?: boolean;
  /** Keep the previous route visible underneath a draggable sheet. */
  transparent?: boolean;
}

/** Wraps each screen, by its route, in what every screen of that kind shows. */
export type ScreenLayout = (props: {
  route: { name: string; params?: object };
  children: ReactElement;
}) => ReactElement;

const ANIMATION = {
  push: "default",
  cover: "slide_from_bottom",
  fade: "fade",
  reveal: "fade",
} as const;

// Expo Router uses the navigation theme for the layer behind screens during native transitions.
const THEMES = {
  dark: { ...DarkTheme, colors: { ...DarkTheme.colors, background: palettes.dark.bg } },
  paper: { ...DefaultTheme, colors: { ...DefaultTheme.colors, background: palettes.paper.bg } },
};

/**
 * A screen's native options. Opened from a modal (see `ABOVE_MODAL`), a pushed screen is presented
 * the way an opaque cover is: iOS would otherwise show it as a page sheet (no presentation) or
 * behind the modal (a card).
 */
export function screenOptions(screen: StackScreen, overModal: boolean) {
  if (screen.transparent)
    return {
      presentation: "transparentModal",
      contentStyle: { backgroundColor: "transparent" },
      animation: ANIMATION[screen.transition],
      gestureEnabled: screen.swipe ?? screen.transition === "push",
    } as const;
  const cover = screen.transition === "cover" || overModal;
  return {
    // An opaque cover draws its own sheet. Without a presentation, one opened above the live
    // workout's modal would become an iOS page sheet around that sheet.
    ...(cover && { presentation: "fullScreenModal" as const }),
    animation: overModal ? ANIMATION.cover : ANIMATION[screen.transition],
    // A cover closes with its own button. A swipe down would have to start anywhere on it (iOS has
    // no edge swipe downwards) and so fight the scrolling list inside.
    gestureEnabled: !overModal && (screen.swipe ?? screen.transition === "push"),
  };
}

/** The app's screen stack on phones: the platform's native navigator and transitions. */
export function AppStack({ screens, layout }: { screens: StackScreen[]; layout?: ScreenLayout }) {
  const theme = THEMES[useAppearance()];
  return (
    <ThemeProvider value={theme}>
      <Stack
        {...(layout ? { screenLayout: layout } : {})}
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: theme.colors.background },
        }}
      >
        {screens.map((screen) => (
          <Stack.Screen
            key={screen.name}
            name={screen.name}
            options={({ route }) => screenOptions(screen, isAboveModal(route))}
          />
        ))}
      </Stack>
    </ThemeProvider>
  );
}
