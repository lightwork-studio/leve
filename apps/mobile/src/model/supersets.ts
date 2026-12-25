/** Number the visible groups in workout order and link each member to the next one. */
export function supersetMemberships(groupIds: readonly (number | null | undefined)[]) {
  const groups = new Map<number, number[]>();
  groupIds.forEach((id, index) => {
    if (id == null) return;
    const members = groups.get(id);
    if (members) members.push(index);
    else groups.set(id, [index]);
  });
  const result = groupIds.map((): { label: string; next: number } | undefined => undefined);
  let groupNumber = 0;
  for (const members of groups.values()) {
    const first = members[0];
    if (first === undefined || members.length < 2) continue;
    groupNumber += 1;
    const label = `Superset ${groupNumber}`;
    members.forEach((index, i) => {
      result[index] = { label, next: members[i + 1] ?? first };
    });
  }
  return result;
}

export function supersetLabels(groupIds: readonly (number | null | undefined)[]) {
  return supersetMemberships(groupIds).map((member) => member?.label);
}

/** Group adjacent routine entries without changing the membership of any other group. */
export function pairWithPrevious<T extends { id: string; supersetId?: number | null }>(
  entries: T[],
  previousId: string,
  id: string,
  /** Picks the number of a new superset; by default the lowest one not in use. */
  newGroup?: (used: ReadonlySet<number | null | undefined>) => number,
) {
  const index = entries.findIndex((entry) => entry.id === id);
  const current = entries[index];
  const previous = entries[index - 1];
  if (!current || !previous || previous.id !== previousId) return entries;
  if (
    current.supersetId != null &&
    entries.some((e) => e !== current && e.supersetId === current.supersetId)
  )
    return entries;
  let group = previous.supersetId;
  if (group == null) {
    const used = new Set(entries.map((entry) => entry.supersetId));
    if (newGroup) group = newGroup(used);
    else {
      group = 0;
      while (used.has(group)) group++;
    }
  }
  return entries.map((entry) =>
    entry === current || entry === previous ? { ...entry, supersetId: group } : entry,
  );
}

/** When a pair splits, both entries return to ordinary exercises. Larger groups remain intact. */
export function leaveSuperset<T extends { id: string; supersetId?: number | null }>(
  entries: T[],
  id: string,
) {
  const group = entries.find((entry) => entry.id === id)?.supersetId;
  if (group == null) return entries;
  const others = entries.filter((entry) => entry.id !== id && entry.supersetId === group);
  return entries.map((entry) =>
    entry.supersetId === group && (entry.id === id || others.length < 2)
      ? { ...entry, supersetId: null }
      : entry,
  );
}

/** The members of the superset the entry at `index` is in, in workout order; none when it is on its own. */
export function supersetMembers(groupIds: readonly (number | null | undefined)[], index: number) {
  const id = groupIds[index];
  if (id == null) return [];
  const members = groupIds.flatMap((other, i) => (other === id ? [i] : []));
  return members.length > 1 ? members : [];
}

/**
 * The entry whose rest follows a round: the last member of a superset, which is where a round ends,
 * or an exercise on its own.
 */
export function roundRestIndex(groupIds: readonly (number | null | undefined)[], index: number) {
  return supersetMembers(groupIds, index).at(-1) ?? index;
}

/**
 * Moves an entry one place while every superset stays together. Inside its superset it swaps with
 * its neighbour. At the edge of its superset it leaves it (see leaveSuperset), and it passes a
 * neighbouring superset whole instead of landing inside it. Returns `entries` when it can't move.
 */
export function moveKeepingSupersets<T extends { id: string; supersetId?: number | null }>(
  entries: T[],
  id: string,
  direction: -1 | 1,
) {
  const from = entries.findIndex((entry) => entry.id === id);
  if (from < 0 || !entries[from + direction]) return entries;
  const own = supersetMembers(
    entries.map((entry) => entry.supersetId),
    from,
  );
  if (own.includes(from + direction)) {
    const swapped = [...entries];
    [swapped[from], swapped[from + direction]] = [entries[from + direction], entries[from]] as [
      T,
      T,
    ];
    return swapped;
  }
  const left = leaveSuperset(entries, id);
  const moved = left[from] as T;
  const others = left.filter((_, i) => i !== from);
  // Where the moved entry lands: past its neighbour and, when that is in a superset, past the
  // members of it that follow on in the same direction.
  let edge = direction === 1 ? from : from - 1;
  const ids = others.map((entry) => entry.supersetId);
  const group = supersetMembers(ids, edge);
  while (group.includes(edge + direction)) edge += direction;
  others.splice(direction === 1 ? edge + 1 : edge, 0, moved);
  return others;
}

/**
 * Takes an entry out of its superset (see leaveSuperset). Leaving from the middle of a larger
 * superset, with members that stay on both sides, it goes to just after them, so they stay together.
 */
export function leaveKeepingSupersets<T extends { id: string; supersetId?: number | null }>(
  entries: T[],
  id: string,
) {
  const left = leaveSuperset(entries, id);
  const from = left.findIndex((entry) => entry.id === id);
  const group = entries[from]?.supersetId;
  if (left === entries || group == null) return left;
  const first = left.findIndex((entry) => entry.supersetId === group);
  const last = left.findLastIndex((entry) => entry.supersetId === group);
  if (first > from || last < from) return left;
  const others = left.filter((_, i) => i !== from);
  others.splice(last, 0, left[from] as T);
  return others;
}

/** An exercise's place in the one card its superset shows as. */
export interface SupersetPlace {
  /** A, B, C… in the order the exercises are done. */
  letter: string;
  first: boolean;
  last: boolean;
  /** How many exercises share the card. */
  size: number;
}

/**
 * The entries shown together in one card per superset. A superset only shares a card when its
 * members all follow one another: with another exercise in between, each stays on its own.
 */
export function supersetCards(groupIds: readonly (number | null | undefined)[]) {
  return groupIds.map((_, index): SupersetPlace | undefined => {
    const members = supersetMembers(groupIds, index);
    const first = members[0];
    const last = members.at(-1);
    if (first === undefined || last === undefined) return undefined;
    if (last - first + 1 !== members.length) return undefined;
    return {
      letter: String.fromCharCode(65 + ((index - first) % 26)),
      first: index === first,
      last: index === last,
      size: members.length,
    };
  });
}

/**
 * The round a superset is in: the one its exercise furthest behind does next, leaving out those
 * that are finished, of as many as its longest exercise has sets. Nothing without any sets.
 */
export function supersetRound(
  members: readonly { done: number; total: number }[],
): { round: number; of: number } | "done" | null {
  const of = Math.max(0, ...members.map(({ total }) => total));
  if (of === 0) return null;
  const open = members.filter(({ done, total }) => done < total);
  if (open.length === 0) return "done";
  return { round: Math.min(...open.map(({ done }) => done)) + 1, of };
}

/**
 * Who an exercise shares its superset with, for comparing two versions: "With Row, Curl", or "None"
 * on its own. Superset numbers are random, so they never show. `entries` are the exercise's
 * siblings, itself included, in workout order.
 */
export function supersetPartnersText(
  entries: readonly { id: string; name: string; supersetId?: number | null }[],
  id: string,
): string {
  const group = entries.find((entry) => entry.id === id)?.supersetId;
  if (group == null) return "None";
  const names = entries
    .filter((entry) => entry.id !== id && entry.supersetId === group)
    .map((entry) => entry.name);
  return names.length ? `With ${names.join(", ")}` : "None";
}
