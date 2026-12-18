import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { useAppData } from "../data/app-data.tsx";
import { onBodyweightEdit, useHealthOn } from "./health-state.ts";
import { syncHealth } from "./health-sync.ts";
import type { HealthWeights } from "./health-weights.ts";
// Without an extension, so iPhones get the version with the native module.
import { health } from "./native";

/**
 * Keeps bodyweight in step with the phone's health store while that is on: when Leve opens or comes
 * back to the screen, after an edit in Leve, and when sync brings changes while Leve is open.
 */
export function HealthHost() {
  const on = useHealthOn();
  return health && on ? <Running health={health} /> : null;
}

function Running({ health }: { health: HealthWeights }) {
  const { store, change } = useAppData();
  const data = useRef({ store, change });
  useEffect(() => {
    data.current = { store, change };
  });
  useEffect(() => {
    // Nothing is lost when a pass fails, such as while the phone is locked: the next one picks up
    // where it left off.
    const run = () => void syncHealth(health, () => data.current).catch(() => {});
    run();
    // Leaving Leve can set off one last sync. What it brings waits for the next time Leve opens.
    const edits = onBodyweightEdit(() => {
      if (AppState.currentState !== "background") run();
    });
    const app = AppState.addEventListener("change", (state) => {
      if (state === "active") run();
    });
    return () => {
      edits();
      app.remove();
    };
  }, [health]);
  return null;
}
