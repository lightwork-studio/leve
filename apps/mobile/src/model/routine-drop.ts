/**
 * A group of routines on Train, as a place a dragged routine can land. `top` and `bottom` bound
 * it on the page. An open group lists its rows' tops and heights, and takes the routine between
 * them; a closed one takes it at its end, after its `count` routines.
 */
export interface DropZone {
  key: string;
  top: number;
  bottom: number;
  count: number;
  rows?: readonly { top: number; height: number }[];
}

/**
 * The group a dragged routine's middle, at `y`, is over, and its place there: the number of rows
 * whose middle it has passed. A middle in the gap between two groups counts for the nearer one,
 * as long as it is no further than `slack` from it; anywhere else it is over no group.
 */
export function dropZone(
  zones: readonly DropZone[],
  y: number,
  slack: number,
): { key: string; place: number } | null {
  let nearest: DropZone | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (const zone of zones) {
    const away = y < zone.top ? zone.top - y : y > zone.bottom ? y - zone.bottom : 0;
    if (away < distance) {
      nearest = zone;
      distance = away;
    }
  }
  if (!nearest || distance > slack) return null;
  const place = nearest.rows
    ? nearest.rows.filter((row) => row.top + row.height / 2 < y).length
    : nearest.count;
  return { key: nearest.key, place };
}
