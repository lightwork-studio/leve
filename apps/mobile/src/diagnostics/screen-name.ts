/**
 * A screen's route pattern, such as /workout/[id]: the screen without the workout, exercise or
 * routine it shows. Groups such as (tabs) are left out, so the first tab is /.
 */
export function screenName(segments: readonly string[]) {
  return `/${segments.filter((segment) => !/^\(.*\)$/.test(segment)).join("/")}`;
}
