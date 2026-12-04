import { requireOptionalNativeModule } from "expo";
import type { LiveActivityRest } from "./live-activity-rest.ts";

const widgets = requireOptionalNativeModule<{
  leveRestChange?(key: string): LiveActivityRest | null;
  leveRepsDelta?(digest: string): number | null;
  clearLeveRepsDelta?(digest: string): void;
}>("ExpoWidgets");

export function readLiveActivityRest(key: string): LiveActivityRest | null {
  return widgets?.leveRestChange?.(key) ?? null;
}

export function readLiveActivityReps(digest: string): number | null {
  return widgets?.leveRepsDelta?.(digest) ?? null;
}

export function clearLiveActivityReps(digest: string): void {
  widgets?.clearLeveRepsDelta?.(digest);
}
