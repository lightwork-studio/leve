import { HEALTH_ID_PREFIX, type JsonObject, leveContract } from "@leve/contract";
import type { DeviceStore } from "@leve/storage";
import { readHealthState, updateHealthState } from "./health-state.ts";
import type { HealthWeight, HealthWeights } from "./health-weights.ts";

/*
 * Keeps bodyweight in step with the phone's health store. Leve's records stay the source for its
 * own screens, sync and volumes:
 * - a weight another app or a scale saved is added as a reading whose id comes from the sample, so
 *   reading the store again finds it. Samples never change, so neither do these readings; one the
 *   person removed from Leve stays removed;
 * - a deleted sample deletes its reading. Nothing is deleted for being missing: the store doesn't
 *   say when Leve may not read it, it only looks empty;
 * - a reading recorded in Leve is saved to the store by the phone it was recorded on, which also
 *   passes on later changes. Leve skips its own weights when it reads.
 */

const KIND = "body_measurement";

/** The app's data, as the open store gives it. `change` tells every screen. */
export interface HealthData {
  store: DeviceStore;
  change(write: (store: DeviceStore) => void): void;
}

export const healthReadingId = (uuid: string) => `${HEALTH_ID_PREFIX}${uuid.toLowerCase()}`;

/** Whether a reading came from the health store, on this phone or another. */
export const isHealthReading = (id: string) => id.startsWith(HEALTH_ID_PREFIX);

/** To the gram: what a scale in pounds saves isn't a round number of kilograms. */
const toGram = (kg: number) => Math.round(kg * 1000) / 1000;

interface Plan {
  add: { kind: string; id: string; content: JsonObject }[];
  remove: { kind: string; id: string }[];
}

/** What a page of changes means for the readings Leve holds. Reads only. */
export function planHealthChanges(
  store: DeviceStore,
  weights: readonly HealthWeight[],
  deleted: readonly string[],
): Plan {
  const plan: Plan = { add: [], remove: [] };
  for (const uuid of deleted) {
    const id = healthReadingId(uuid);
    const row = store.get(KIND, id);
    if (row && !row.deleted && !row.unavailable) plan.remove.push({ kind: KIND, id });
  }
  const foreign = weights.filter((weight) => !weight.ours);
  if (foreign.length === 0) return plan;
  const removed = new Set(plan.remove.map(({ id }) => id));
  const moment = (content: JsonObject) => `${content.takenAt} ${content.bodyweightKg}`;
  // The same weight at the same moment is one reading: an app's copy of another's, or the sample
  // another phone added if the two know it by different UUIDs.
  const held = new Set(
    store
      .list(KIND)
      .flatMap((row) => (row.content && !removed.has(row.id) ? [moment(row.content)] : [])),
  );
  for (const { uuid, at, kg } of foreign) {
    const id = healthReadingId(uuid);
    if (!Number.isFinite(at) || !(kg > 0) || store.get(KIND, id)) continue;
    const content = {
      takenAt: new Date(at).toISOString(),
      bodyweightKg: toGram(kg),
      fatPercent: null,
    };
    if (held.has(moment(content)) || leveContract.validateContent(KIND, content, id).length)
      continue;
    held.add(moment(content));
    plan.add.push({ kind: KIND, id, content });
  }
  return plan;
}

/** How many readings turning this on would add, and when the first was taken. Changes nothing. */
export async function previewHealth(
  health: HealthWeights,
  store: DeviceStore,
): Promise<{ count: number; first: number | null }> {
  const weights: HealthWeight[] = [];
  let anchor: string | null = null;
  for (;;) {
    const page = await health.changes(anchor);
    weights.push(...page.weights);
    if (!page.more) break;
    anchor = page.anchor;
  }
  const { add } = planHealthChanges(store, weights, []);
  const times = add.map(({ content }) => Date.parse(String(content.takenAt)));
  return {
    count: add.length,
    first: times.length ? times.reduce((a, b) => Math.min(a, b)) : null,
  };
}

let last: Promise<unknown> = Promise.resolve();

/**
 * One pass in both directions, after any pass already running. Resolves to how many readings it
 * added; rejects if the health store can't be read or written, and the next pass tries again.
 */
export function syncHealth(health: HealthWeights, data: () => HealthData): Promise<number> {
  const pass = last.then(() => runPass(health, data));
  last = pass.catch(() => {});
  return pass;
}

async function runPass(health: HealthWeights, data: () => HealthData): Promise<number> {
  const started = readHealthState();
  if (!started?.on) return 0;
  const { phone } = started;
  // Turned off, or this phone's data replaced, while the health store answered.
  const current = () => {
    const state = readHealthState();
    return state?.on && state.phone === phone ? state : null;
  };
  const added = await readChanges(health, data, started.anchor, phone, current);
  await saveReadings(health, data, phone, current);
  return added;
}

type Current = () => { pending: string[] } | null;

async function readChanges(
  health: HealthWeights,
  data: () => HealthData,
  from: string | null,
  phone: string,
  current: Current,
): Promise<number> {
  let anchor = from;
  let added = 0;
  for (;;) {
    const page = await health.changes(anchor);
    if (!current()) return added;
    const plan = planHealthChanges(data().store, page.weights, page.deleted);
    if (plan.add.length || plan.remove.length)
      data().change((store) => store.putAndDelete(plan.add, plan.remove));
    added += plan.add.length;
    if (!page.more) return added;
    anchor = page.anchor;
    // Only a weight from elsewhere proves that Leve may read. Without that proof, keep the place:
    // moving past weights Leve can't see yet would skip them for good once the person allows it.
    if (page.weights.some((weight) => !weight.ours)) updateHealthState(phone, { anchor });
  }
}

async function saveReadings(
  health: HealthWeights,
  data: () => HealthData,
  phone: string,
  current: Current,
): Promise<void> {
  if (!current() || !health.canSave()) return;
  const prefix = `leve:${phone}:`;
  const saved = (await health.saved()).filter(({ key }) => key.startsWith(prefix));
  const known = new Set(saved.map(({ key }) => key));
  const reading = (id: string) => {
    const row = data().store.get(KIND, id);
    if (row?.unavailable) return "unknown";
    const kg = row?.deleted ? null : row?.content?.bodyweightKg;
    if (typeof kg === "number" && kg > 0)
      return { at: Date.parse(String(row?.content?.takenAt)), kg };
    // Nothing is deleted for being missing here either: a phone set up from this one's backup has
    // the same mark, but not what was recorded here since.
    return row || current()?.pending.includes(id) ? "deleted" : "unknown";
  };
  for (const { key, uuid, version, at, kg } of saved) {
    if (!current()) return;
    const now = reading(key.slice(prefix.length));
    if (now === "unknown") continue;
    if (now === "deleted") await health.remove([uuid]);
    else if (toGram(now.kg) !== toGram(kg) || Math.abs(now.at - at) >= 1000)
      await health.save({ key, version: version + 1, ...now });
  }
  for (const id of current()?.pending ?? []) {
    if (!current()) return;
    const key = `${prefix}${id}`;
    const now = reading(id);
    if (now === "unknown") continue;
    if (now !== "deleted" && !known.has(key)) await health.save({ key, version: 1, ...now });
    const state = current();
    if (state)
      updateHealthState(phone, { pending: state.pending.filter((waiting) => waiting !== id) });
  }
}
