# Exercise images

One still per exercise, showing a key position of the movement on its equipment. There are 1036,
one for every built-in exercise. The app shows an exercise's image
at the top of its screen and of its sheet in the current workout, and a small square crop of it (in
`thumbs/`) beside its name in the exercise picker, the Exercises list, the current workout and the
routine editor. Exercises without one keep the body figure, or their number in the workout and
routine editor.

For 108 exercises, tapping the poster on the detail screen plays or pauses a silent loop.
The [video lookup](../../src/data/exercise-videos.ts) pairs each 1024 × 1024 MP4 in
`../exercise-videos/` with the same basename here.

- **Names:** each file is named after the built-in exercise it shows, without the `builtin:`
  prefix: `barbell-bench-press.webp` is `builtin:barbell-bench-press`. A new image also needs its
  line in [`src/data/exercise-images.ts`](../../src/data/exercise-images.ts), which the app
  bundles the images from.
- **Releases:** a new or changed image or video reaches phones only with a new build, not with an
  update ([why](../../README.md#testflight)).
- **Highlights** use red for primary muscles and pink for secondary muscles. Within a listed group,
  only the parts the exercise works are coloured, such as the front deltoid for "Shoulders" on
  the bench press, or the front and side deltoids on overhead presses. Where the catalog lists
  "Full body" as the primary muscle, as on the kettlebell swing, only the secondary muscles are
  coloured. "Abductors" colours the gluteus medius and the muscle along the outer hip
  (tensor fasciae latae).
- **Camera:** each exercise is seen from the side where its primary muscles show, so most back
  exercises are shown from behind. Where a seat or bench hides a muscle, as on the seated leg
  curl, only the visible part is coloured.
- **Thumbnails:** `thumbs/` has a 144 × 144 WebP of each image with the same name, for 48 points
  on screen. Each frames the whole person, centred with the same margin, so the exercise reads at
  that size and every thumbnail matches in scale. Every image needs its thumbnail.
- **Format:** 1024 × 1024 WebP (quality 90) on a warm off-white `#F4F0E7`, between the paper
  palette's ground (`#EEEBE4`) and its cards (`#F8F6F1`). There is no dark version yet.
- **Equipment:** the goblet squat is shown with a dumbbell, although the catalog lists a
  kettlebell.
- **How they are made:** rendered in Blender (Cycles). The figure is posed on a rig made for Leve,
  with grips, foot contacts and pad contacts placed on the equipment. Selected contact points are checked
  against the posed mesh. The Blender scenes aren't
  in this repository, because the anatomy model can't be shared, so new or changed images come
  from the maintainers.

[`apps/mobile/test/exercise-images.test.ts`](../../test/exercise-images.test.ts) checks the names,
the thumbnails and that list against the catalog. See the
[exercise media notice](../../../../LICENSES/LicenseRef-Leve-Exercise-Demos.txt) for reuse of the
videos, stills and thumbnails and the [third-party notices](../../../../THIRD_PARTY_NOTICES.md)
for the anatomy model credit.
