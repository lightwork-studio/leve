import { AGENT_ID_PREFIX, HEALTH_ID_PREFIX, type JsonObject, leveContract } from "@leve/contract";
import type { DeviceStore } from "@leve/storage";
import {
  type HealthState,
  keepAnchor,
  leaveAgentWeights,
  noteDeletions,
  placeCopies,
  queueAgentWeights,
  readHealthState,
  removedReading,
  savedReading,
  settledDeletion,
  sortEarlier,
} from "./health-state.ts";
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
 *   passes on later changes. Leve skips its own weights when it reads;
 * - a reading an agent recorded belongs to no phone, so the first one with this on saves it and
 *   looks after it from then on, like one typed there. The others leave it alone once they see it
 *   in the store, or that it was deleted there.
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

/** Whether an agent recorded a reading over MCP. */
const isAgentReading = (id: string) => id.startsWith(AGENT_ID_PREFIX);

/** The agents' weights among what other phones saved to the health store, by their keys. */
const savedElsewhere = (phone: string, keys: readonly string[]) =>
  keys.flatMap((key) => {
    const [, by, id] = /^([^:]*):(.*)$/.exec(key.slice(SAVED_PREFIX.length)) ?? [];
    return key.startsWith(SAVED_PREFIX) && by !== phone && id && isAgentReading(id) ? [id] : [];
  });

/** To the gram: what a scale in pounds saves isn't a round number of kilograms. */
const toGram = (kg: number) => Math.round(kg * 1000) / 1000;

interface Plan {
  add: { kind: string; id: string; content: JsonObject }[];
  remove: { kind: string; id: string }[];
}

/**
 * What the health store's changes mean for the readings Leve holds. Reads only. Each sample is its
 * own reading, as in the health store: two apps that save the same weight give two.
 */
export function planHealthChanges(
  store: DeviceStore,
  weights: readonly HealthWeight[],
  deleted: readonly string[],
): Plan {
  const plan: Plan = { add: [], remove: [] };
  const gone = new Set(deleted.map(healthReadingId));
  for (const id of gone) {
    const row = store.get(KIND, id);
    if (row && !row.deleted && !row.unavailable) plan.remove.push({ kind: KIND, id });
  }
  for (const { uuid, at, kg, ours } of weights) {
    const id = healthReadingId(uuid);
    // One the person removed from Leve is still known, as deleted.
    if (ours || gone.has(id) || !Number.isFinite(at) || !(kg > 0) || store.get(KIND, id)) continue;
    const content = {
      takenAt: new Date(at).toISOString(),
      bodyweightKg: toGram(kg),
      fatPercent: null,
    };
    if (leveContract.validateContent(KIND, content, id).length === 0)
      plan.add.push({ kind: KIND, id, content });
  }
  return plan;
}

/** Everything added and deleted after `from`, or the whole health store for null. */
async function readAll(health: HealthWeights, from: string | null) {
  const weights: HealthWeight[] = [];
  const deleted: string[] = [];
  const deletedKeys: string[] = [];
  let anchor = from;
  for (;;) {
    const page = await health.changes(anchor);
    weights.push(...page.weights);
    deleted.push(...page.deleted);
    deletedKeys.push(...page.deletedKeys);
    anchor = page.anchor;
    if (!page.more) return { weights, deleted, deletedKeys, anchor };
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
  sortEarlier(phone, (id) => data().store.get(KIND, id)?.deleted === false);
  queueAgentWeights(agentWeights(data().store));
  // Turned off, or this phone's data replaced, while the health store answered.
  const current = () => {
    const state = readHealthState();
    return state?.on && state.phone === phone ? state : null;
  };
  const added = await readChanges(health, data, started, current);
  await saveReadings(health, data, phone, current);
  return added;
}

/** The weights agents recorded. One with only body fat counts once it has a weight. */
const agentWeights = (store: DeviceStore) =>
  store
    .list(KIND)
    .filter(({ id, content }) => isAgentReading(id) && Number(content?.bodyweightKg) > 0)
    .map(({ id }) => id);

/**
 * Forgets the deleted account on this phone (see DeviceStore.forgetAccount). That drops every
 * deletion the account held, so the health store's sync notes them first.
 */
export function forgetAccount(store: DeviceStore): void {
  const state = readHealthState();
  if (state)
    noteDeletions(
      state.phone,
      store.db
        .all(
          "SELECT id FROM records WHERE kind = ? AND COALESCE(local_state, server_state) = 'deleted'",
          [KIND],
        )
        .map(({ id }) => String(id))
        .filter((id) => !isHealthReading(id)),
    );
  store.forgetAccount();
}

type Current = () => Pick<HealthState, "pending" | "deleted" | "removed" | "copies"> | null;

async function readChanges(
  health: HealthWeights,
  data: () => HealthData,
  { phone, reading, anchor, oldest: before }: HealthState,
  current: Current,
): Promise<number> {
  const oldest = await health.oldest();
  // The person can let Leve read only the last 30 days (iOS 27) and all of it later. The anchor is
  // past those older weights by then, so seeing further back than before means reading everything.
  const widened = anchor !== null && oldest !== null && (before === null || oldest < before);
  const all = widened ? await readAll(health, null) : null;
  // Also then, and after it: what was deleted since the anchor, or while everything was read.
  const read = await readAll(health, anchor);
  if (all) {
    read.weights = all.weights;
    read.deleted.push(...all.deleted);
    read.deletedKeys.push(...all.deletedKeys);
    // Not the later one, which is past weights added since everything was read.
    read.anchor = all.anchor;
  }
  if (!current()) return 0;
  leaveAgentWeights(phone, savedElsewhere(phone, read.deletedKeys), false);
  const { add, remove } = planHealthChanges(data().store, read.weights, read.deleted);
  if (add.length || remove.length) data().change((store) => store.putAndDelete(add, remove));
  // Only a weight from elsewhere proves that Leve may read. Without that proof, keep the place:
  // moving past weights Leve can't see yet would skip them for good once the person allows it.
  if (read.anchor !== null && oldest !== null) keepAnchor(reading, read.anchor, oldest);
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
  const all = await health.saved();
  leaveAgentWeights(
    phone,
    savedElsewhere(
      phone,
      all.map(({ key }) => key),
    ),
    true,
  );
  const saved = all.filter(({ key }) => key.startsWith(prefix));
  const known = new Set(saved.map(({ key }) => key));
  placeCopies(phone, (id) => known.has(`${prefix}${id}`));
  // Read again only after waiting: each time takes the keychain.
  let state = current();
  const row = (id: string) => data().store.get(KIND, id);
  const reading = (id: string) => {
    // Saved as new during this pass: the next one replaces it with its copy.
    if (state?.copies.some(({ from }) => from === id)) return "unknown";
    const held = row(id);
    // Which version stays in a conflict is the person's to settle first.
    if (held?.unavailable || held?.status === "conflict") return "unknown";
    const kg = held?.deleted ? null : held?.content?.bodyweightKg;
    if (typeof kg === "number" && kg > 0)
      return { at: Date.parse(String(held?.content?.takenAt)), kg };
    // Nothing is deleted for being missing here either: data brought back from an older backup lacks
    // what was recorded since.
    return held || state?.deleted.includes(id) ? "deleted" : "unknown";
  };
  // One weight the health store refuses doesn't hold up the others. It is tried again next time.
  const problems: unknown[] = [];
  const attempt = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (problem) {
      problems.push(problem);
    }
    state = current();
  };
  for (const { key, uuid, version, at, kg } of saved) {
    if (!state) return;
    const id = key.slice(prefix.length);
    const now = reading(id);
    if (now === "unknown") continue;
    if (now === "deleted")
      await attempt(async () => {
        await health.remove([uuid]);
        known.delete(key);
        removedReading(phone, id, version);
      });
    else if (toGram(now.kg) !== toGram(kg) || Math.abs(now.at - at) >= 1000)
      await attempt(() => health.save({ key, version: version + 1, ...now }));
  }
  // Before anything is saved, so one deleted while it is being saved stays noted.
  for (const id of state?.deleted ?? []) {
    const now = reading(id);
    if (typeof now === "object" || (now === "deleted" && !known.has(`${prefix}${id}`)))
      settledDeletion(phone, id, row(id) !== null);
  }
  state = current();
  const { pending = [], removed = [] } = state ?? {};
  const versions = new Map(removed.map(({ id, version }) => [id, version]));
  for (const id of new Set([...pending, ...versions.keys()])) {
    if (!state) return;
    const key = `${prefix}${id}`;
    const now = reading(id);
    // Without a weight for now. It stays this phone's to save if it gets one.
    if (typeof now === "string") continue;
    await attempt(async () => {
      const version = (versions.get(id) ?? 0) + 1;
      if (!known.has(key)) await health.save({ key, version, ...now });
      savedReading(phone, id);
    });
  }
  if (problems.length) throw problems[0];
}
