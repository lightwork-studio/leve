import { HEALTH_ID_PREFIX, type JsonObject, leveContract } from "@leve/contract";
import type { DeviceStore } from "@leve/storage";
import { type HealthState, keepAnchor, passedOn, readHealthState } from "./health-state.ts";
import { type HealthWeight, type HealthWeights, SAVED_PREFIX } from "./health-weights.ts";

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
  /** Copies of a reading the person removed, which go with it. */
  removedCopies: { kind: string; id: string; content: JsonObject }[];
  remove: { kind: string; id: string }[];
}

/**
 * The same weight at the same moment is one reading: an app's copy of another's, or the sample
 * another phone added if the two know it by different UUIDs. Copies can lose a little on the way.
 */
const moment = (at: number, kg: number) => `${Math.round(at / 1000)} ${toGram(kg)}`;

/** What the health store's changes mean for the readings Leve holds. Reads only. */
export function planHealthChanges(
  store: DeviceStore,
  weights: readonly HealthWeight[],
  deleted: readonly string[],
): Plan {
  const gone = new Set(deleted.map(healthReadingId));
  const remove = [...gone].flatMap((id) => {
    const row = store.get(KIND, id);
    return row && !row.deleted && !row.unavailable ? [{ kind: KIND, id }] : [];
  });
  const add: Plan["add"] = [];
  const removedCopies: Plan["removedCopies"] = [];
  const foreign = weights.filter(({ ours, uuid }) => !ours && !gone.has(healthReadingId(uuid)));
  if (foreign.length === 0) return { add, removedCopies, remove };
  const held = new Set(
    store.list(KIND).flatMap(({ id, content }) => {
      const kg = content?.bodyweightKg;
      return typeof kg === "number" && !gone.has(id)
        ? [moment(Date.parse(String(content?.takenAt)), kg)]
        : [];
    }),
  );
  const removed = new Set(
    foreign.flatMap(({ uuid, at, kg }) =>
      store.get(KIND, healthReadingId(uuid))?.deleted ? [moment(at, kg)] : [],
    ),
  );
  for (const { uuid, at, kg } of foreign) {
    const id = healthReadingId(uuid);
    if (!Number.isFinite(at) || !(kg > 0) || store.get(KIND, id) || held.has(moment(at, kg)))
      continue;
    const content = {
      takenAt: new Date(at).toISOString(),
      bodyweightKg: toGram(kg),
      fatPercent: null,
    };
    if (leveContract.validateContent(KIND, content, id).length) continue;
    if (removed.has(moment(at, kg))) {
      removedCopies.push({ kind: KIND, id, content });
      continue;
    }
    held.add(moment(at, kg));
    add.push({ kind: KIND, id, content });
  }
  return { add, removedCopies, remove };
}

/** Everything added and deleted after `from`, or the whole health store for null. */
async function readAll(health: HealthWeights, from: string | null) {
  const weights: HealthWeight[] = [];
  const deleted: string[] = [];
  let anchor = from;
  for (;;) {
    const page = await health.changes(anchor);
    weights.push(...page.weights);
    deleted.push(...page.deleted);
    anchor = page.anchor;
    if (!page.more) return { weights, deleted, anchor };
  }
}

/** How many readings turning this on would add, and when the first was taken. Changes nothing. */
export async function previewHealth(
  health: HealthWeights,
  store: DeviceStore,
): Promise<{ count: number; first: number | null }> {
  const { add } = planHealthChanges(store, (await readAll(health, null)).weights, []);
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
  const added = await readChanges(health, data, started, current);
  await saveReadings(health, data, phone, current);
  return added;
}

type Current = () => { pending: string[] } | null;

async function readChanges(
  health: HealthWeights,
  data: () => HealthData,
  { phone, reading, anchor, pending }: HealthState,
  current: Current,
): Promise<number> {
  // A reading removed from Leve may have copies, skipped for it earlier. They are only found again
  // by reading everything, and go with it: otherwise one would take its place some day.
  const removed = pending.filter(isHealthReading);
  const from = removed.length ? null : anchor;
  let read = await readAll(health, from);
  if (!current()) return 0;
  let plan = planHealthChanges(data().store, read.weights, read.deleted);
  if (plan.remove.length && from !== null) {
    // A copy of the deleted weight may have been skipped for it earlier, and counts now.
    const whole = await readAll(health, null);
    if (!current()) return 0;
    read = { ...whole, deleted: [...read.deleted, ...whole.deleted] };
    plan = planHealthChanges(data().store, read.weights, read.deleted);
  }
  const { add, removedCopies, remove } = plan;
  if (add.length || removedCopies.length || remove.length)
    // Adding and deleting a copy at once leaves only its deletion, for every phone.
    data().change((store) =>
      store.putAndDelete([...add, ...removedCopies], [...removedCopies, ...remove]),
    );
  for (const id of removed) passedOn(phone, id);
  // Only a weight from elsewhere proves that Leve may read. Without that proof, keep the place:
  // moving past weights Leve can't see yet would skip them for good once the person allows it.
  if (read.anchor !== null && read.weights.some((weight) => !weight.ours))
    keepAnchor(reading, read.anchor);
  return add.length;
}

async function saveReadings(
  health: HealthWeights,
  data: () => HealthData,
  phone: string,
  current: Current,
): Promise<void> {
  if (!current() || !health.canSave()) return;
  const prefix = `${SAVED_PREFIX}${phone}:`;
  const saved = (await health.saved()).filter(({ key }) => key.startsWith(prefix));
  const known = new Set(saved.map(({ key }) => key));
  const reading = (id: string) => {
    const row = data().store.get(KIND, id);
    // Which version stays in a conflict is the person's to settle first.
    if (row?.unavailable || row?.status === "conflict") return "unknown";
    const kg = row?.deleted ? null : row?.content?.bodyweightKg;
    if (typeof kg === "number" && kg > 0)
      return { at: Date.parse(String(row?.content?.takenAt)), kg };
    // Nothing is deleted for being missing here either: a phone set up from this one's backup has
    // the same mark, but not what was recorded here since.
    return row || current()?.pending.includes(id) ? "deleted" : "unknown";
  };
  // One weight the health store refuses doesn't hold up the others. It is tried again next time.
  const problems: unknown[] = [];
  const attempt = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (problem) {
      problems.push(problem);
    }
  };
  for (const { key, uuid, version, at, kg } of saved) {
    if (!current()) return;
    const id = key.slice(prefix.length);
    const now = reading(id);
    if (now === "unknown") continue;
    if (now === "deleted")
      await attempt(async () => {
        await health.remove([uuid]);
        passedOn(phone, id);
      });
    else if (toGram(now.kg) !== toGram(kg) || Math.abs(now.at - at) >= 1000)
      await attempt(() => health.save({ key, version: version + 1, ...now }));
  }
  for (const id of current()?.pending ?? []) {
    if (!current()) return;
    const key = `${prefix}${id}`;
    const now = reading(id);
    // Still to be removed above, or hidden for now.
    if (now === "unknown" || (now === "deleted" && known.has(key))) continue;
    await attempt(async () => {
      if (now !== "deleted" && !known.has(key)) await health.save({ key, version: 1, ...now });
      passedOn(phone, id);
    });
  }
  if (problems.length) throw problems[0];
}
