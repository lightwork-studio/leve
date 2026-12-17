import type { HealthWeights } from "./health-weights.ts";

// Metro selects native.ios.ts for iPhone builds. Other platforms have no health store yet.
export const health: HealthWeights | null = null;
