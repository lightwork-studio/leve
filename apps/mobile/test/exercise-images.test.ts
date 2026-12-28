import { readdirSync, readFileSync } from "node:fs";
import { EXERCISE_CATALOG as catalog } from "@leve/core";
import { expect, it } from "vitest";
import { exerciseImage, exerciseThumb, usesRedHighlights } from "../src/data/exercise-images.ts";
import { exerciseVideo } from "../src/data/exercise-videos.ts";

it("identifies red highlights independently of playback", () => {
  expect(usesRedHighlights("builtin:hammer-curls")).toBe(true);
  expect(exerciseVideo("builtin:hammer-curls")).toBeNull();
  expect(usesRedHighlights("builtin:standing-palms-in-dumbbell-press")).toBe(true);
  expect(usesRedHighlights("builtin:machine-triceps-extension")).toBe(true);
  expect(usesRedHighlights("builtin:one-arm-dumbbell-preacher-curl")).toBe(true);
  expect(usesRedHighlights("builtin:deadlift")).toBe(true);
  expect(usesRedHighlights("builtin:incline-hammer-curls")).toBe(true);
  expect(usesRedHighlights("builtin:barbell-step-ups")).toBe(true);
  expect(usesRedHighlights("builtin:reverse-hyperextension")).toBe(true);
  expect(usesRedHighlights("custom:hammer-curls")).toBe(false);
});

const folder = new URL("../media/exercises/", import.meta.url);
const thumbFolder = new URL("thumbs/", folder);

// Everything else in the folders must be a .webp image, because REUSE.toml licenses the images
// by that pattern. Hidden files (such as .DS_Store) are ignored.
const visible = (file: string) => !file.startsWith(".");
const images = readdirSync(folder).filter(
  (file) => visible(file) && file !== "README.md" && file !== "thumbs",
);
const thumbs = readdirSync(thumbFolder).filter(visible);

it("names every exercise image after a built-in exercise", () => {
  const ids = new Set(catalog.map((exercise) => exercise.id));
  expect(images.length).toBeGreaterThan(0);
  for (const file of images) {
    expect(file).toMatch(/^[a-z0-9-]+\.webp$/);
    expect(ids.has(`builtin:${file.slice(0, -".webp".length)}`), file).toBe(true);
  }
});

it("stores every exercise image and thumbnail as WebP", () => {
  for (const file of [
    ...images.map((f) => new URL(f, folder)),
    ...thumbs.map((f) => new URL(f, thumbFolder)),
  ]) {
    const head = readFileSync(file).subarray(0, 12);
    expect(head.toString("latin1", 0, 4), file.pathname).toBe("RIFF");
    expect(head.toString("latin1", 8, 12), file.pathname).toBe("WEBP");
  }
});

it("has one 144 × 144 thumbnail for each image", () => {
  expect([...thumbs].sort()).toEqual([...images].sort());
  for (const file of thumbs) {
    // A lossy WebP: the VP8 frame header gives the size (14 bits each) after its start code.
    const data = readFileSync(new URL(file, thumbFolder));
    expect(data.toString("latin1", 12, 16), file).toBe("VP8 ");
    expect([data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff], file).toEqual([
      144, 144,
    ]);
  }
});

it("shows each image and thumbnail for its own exercise and none for the rest", () => {
  // In tests an imported image is its file's path, so each entry can be traced to its file.
  const files = new Set(images.map((file) => file.slice(0, -".webp".length)));
  for (const { id } of catalog) {
    const name = id.slice("builtin:".length);
    expect(usesRedHighlights(id), id).toBe(files.has(name));
    const source = exerciseImage(id);
    const thumb = exerciseThumb(id);
    if (files.has(name)) {
      expect(String(source), id).toMatch(new RegExp(`/exercises/${name}\\.webp$`));
      expect(String(thumb), id).toMatch(new RegExp(`/thumbs/${name}\\.webp$`));
    } else {
      expect(source, id).toBeNull();
      expect(thumb, id).toBeNull();
    }
  }
  for (const lookup of [exerciseImage, exerciseThumb]) {
    expect(lookup("custom:barbell-bench-press")).toBeNull();
    expect(lookup("toString")).toBeNull();
  }
});

it("pairs bundled exercise demos with the same built-in exercise and poster", () => {
  const videos = new URL("../media/exercise-videos/", import.meta.url);
  const files = readdirSync(videos).filter(visible).sort();
  const linked = [];
  for (const { id } of catalog) {
    const source = exerciseVideo(id);
    if (source == null) continue;
    const file = `${id.slice("builtin:".length)}.mp4`;
    expect(String(source).endsWith(`/exercise-videos/${file}`), id).toBe(true);
    expect(exerciseImage(id)).not.toBeNull();
    expect(readFileSync(new URL(file, videos)).toString("ascii", 4, 8)).toBe("ftyp");
    linked.push(file);
  }
  expect(linked.sort()).toEqual(files);
  expect(linked).toContain("barbell-bench-press.mp4");
  expect(exerciseVideo("builtin:incline-hammer-curls")).not.toBeNull();
  expect(exerciseVideo("builtin:arnold-dumbbell-press")).not.toBeNull();
  expect(exerciseVideo("builtin:goblet-squat")).not.toBeNull();
  expect(exerciseVideo("builtin:front-barbell-squat")).not.toBeNull();
  expect(exerciseVideo("builtin:front-barbell-squat-to-a-bench")).toBeNull();
  expect(exerciseVideo("custom:barbell-bench-press")).toBeNull();
  expect(exerciseVideo("toString")).toBeNull();
});
