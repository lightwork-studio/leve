import { File, Paths } from "expo-file-system";

/** Every exported file's name starts with this (see workout-export.ts). */
const EXPORT_PREFIX = "leve-workouts-";

/** Deletes the copies of exported workouts still in the app's cache. */
export function removeExportedFiles() {
  for (const entry of Paths.cache.list()) {
    if (entry instanceof File && entry.name.startsWith(EXPORT_PREFIX)) entry.delete();
  }
}
