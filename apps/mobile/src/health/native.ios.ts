import { TurboModuleRegistry } from "react-native";
import type { HealthWeights } from "./health-weights.ts";

/** Null where there is no Apple Health: in Expo Go, which can't load the library, and on devices without Health. */
export const health: HealthWeights | null = TurboModuleRegistry.get("NitroModules")
  ? (require("./apple-health.ts") as typeof import("./apple-health.ts")).health
  : null;
