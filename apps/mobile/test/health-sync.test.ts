import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../packages/sync/test/support/harness.ts";
import { correctBodyweight, deleteBodyweight, recordBodyweight } from "../src/data/bodyweight.ts";
import { conflicts, settleConflict } from "../src/data/conflicts.ts";
import {
  forgetDevicePreferences,
  readDevicePreference,
  writeDevicePreference,
} from "../src/data/device-preference-store.ts";
import { progressData } from "../src/data/read.ts";
import { health } from "../src/health/apple-health.ts";
import {
  bodyweightEdited,
  forgetHealth,
  onBodyweightEdit,
  readHealthState,
  turnOffHealth,
  turnOnHealth,
  wasOnElsewhere,
} from "../src/health/health-state.ts";
import {
  forgetAccount,
  healthReadingId,
  planHealthChanges,
  previewHealth,
  syncHealth,
} from "../src/health/health-sync.ts";
import { keepPhoneMark, readPhoneMark } from "../src/health/phone-mark.ios.ts";
import { hasLocalData } from "../src/sync/sync-session.ts";
import { File, files } from "./support/expo-file-system.ts";
import { keychain } from "./support/expo-secure-store.ts";
import { healthKit } from "./support/healthkit.ts";

// The whole path from HealthKit's answers to Leve's records and back, on a real store.

vi.mock("../src/health/phone-mark", () => import("../src/health/phone-mark.ios.ts"));
const SQL = await initSqlJs();
let store: DeviceStore;
const apple = health as NonNullable<typeof health>;
const data = () => ({
  store,
  change: (write: (store: DeviceStore) => void) => write(store),
});
const sync = () => syncHealth(apple, data);
const readings = (from = store) => progressData(from).measurements.map(({ kg }) => kg);
const saved = () => healthKit.saved().map(({ kg }) => kg);
/** Records a weight the way the screens do. */
const record = (kg: string, at: string) => {
  const { id } = recordBodyweight(store, kg, "kg", new Date(at));
  bodyweightEdited({ recorded: id });
  return id;
};
const reading = (id: string) => {
  const found = progressData(store).measurements.find((row) => row.id === id);
  if (!found) throw new Error(`No reading ${id}`);
  return found;
};

let opened = 0;
beforeEach(async () => {
  forgetDevicePreferences();
  forgetHealth();
  files.clear();
  keychain.reset();
  healthKit.reset();
  store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: `/health-${++opened}.db`,
    appVersion: "test",
  });
});
afterEach(() => store.close());

it("adds every past weight once, to the gram, and only what is new after that", async () => {
  healthKit.add(80.00012, "2024-03-01T07:00:00Z");
  healthKit.add(181.2 * 0.45359237, "2026-11-01T07:00:00Z");
  expect(await previewHealth(apple, store)).toEqual({
    count: 2,
    first: Date.parse("2024-03-01T07:00:00Z"),
  });
  expect(readings()).toEqual([]);

  turnOnHealth();
  expect(await sync()).toBe(2);
  expect(readings()).toEqual([80, 82.191]);
  expect(await sync()).toBe(0);
  healthKit.add(81, "2026-11-02T07:00:00Z");
  expect(await sync()).toBe(1);
  expect(readings()).toEqual([80, 82.191, 81]);
  // Turned off and on again, it reads everything again and adds nothing twice.
  turnOffHealth();
  healthKit.add(81.5, "2026-11-03T07:00:00Z");
  expect(await sync()).toBe(0);
  turnOnHealth();
  expect(await sync()).toBe(1);
  expect(readings()).toHaveLength(4);
});

it("reads a history longer than one page", async () => {
  const start = Date.parse("2022-01-01T07:00:00Z");
  for (let day = 0; day < 1203; day++)
    healthKit.add(80 + (day % 10) / 10, new Date(start + day * 86_400_000).toISOString());
  expect((await previewHealth(apple, store)).count).toBe(1203);
  turnOnHealth();
  expect(await sync()).toBe(1203);
  expect(readings()).toHaveLength(1203);
});

it("finds older weights once the person allows reading, after having refused", async () => {
  healthKit.mayRead = false;
  healthKit.add(80, "2024-03-01T07:00:00Z");
  turnOnHealth();
  expect(await sync()).toBe(0);
  // Leve's own weight is readable even then, and is no proof of access.
  record("79", "2026-11-01T07:00:00Z");
  await sync();
  await sync();
  expect(saved()).toEqual([79]);
  healthKit.mayRead = true;
  expect(await sync()).toBe(1);
  expect(readings()).toEqual([80, 79]);
});

it("finds older weights once the person allows all of them, after only the last 30 days", async () => {
  healthKit.add(80, "2024-03-01T07:00:00Z");
  const recent = healthKit.add(81, "2026-11-01T07:00:00Z");
  healthKit.readFrom = Date.parse("2026-10-20T00:00:00Z");
  turnOnHealth();
  // Leve's own older weight stays readable and says nothing about the others.
  record("78", "2023-01-01T07:00:00Z");
  expect(await sync()).toBe(1);
  expect(await sync()).toBe(0);
  expect(readings()).toEqual([78, 81]);

  // The same pass still hears about a weight deleted meanwhile.
  healthKit.delete(recent);
  healthKit.add(82, "2026-11-03T07:00:00Z");
  healthKit.readFrom = Number.NEGATIVE_INFINITY;
  expect(await sync()).toBe(2);
  expect(readings()).toEqual([78, 80, 82]);

  // Limited again, and an older weight added meanwhile: it comes once everything is allowed.
  healthKit.readFrom = Date.parse("2026-10-20T00:00:00Z");
  healthKit.add(79.5, "2024-06-01T07:00:00Z");
  expect(await sync()).toBe(0);
  healthKit.readFrom = Number.NEGATIVE_INFINITY;
  expect(await sync()).toBe(1);
  expect(readings()).toEqual([78, 80, 79.5, 82]);
  const read = vi.spyOn(apple, "changes");
  await sync();
  expect(read.mock.calls.some(([anchor]) => anchor === null)).toBe(false);
  read.mockRestore();
});

it("takes declining on iOS's second page as an answer, and passes on any other failure", async () => {
  healthKit.askFails = 'Error Domain=com.apple.healthkit Code=4 "Authorization denied"';
  await expect(apple.requestAccess()).resolves.toBeUndefined();
  healthKit.askFails = 'Error Domain=com.apple.healthkit Code=3 "Invalid argument"';
  await expect(apple.requestAccess()).rejects.toThrow("Code=3");
});

it("deletes a reading for its deleted sample, and never for one it can't see any more", async () => {
  const first = healthKit.add(80, "2026-11-01T07:00:00Z");
  healthKit.add(81, "2026-11-02T07:00:00Z");
  turnOnHealth();
  await sync();
  healthKit.mayRead = false;
  turnOnHealth();
  await sync();
  expect(readings()).toEqual([80, 81]);
  healthKit.mayRead = true;
  healthKit.delete(first);
  await sync();
  expect(readings()).toEqual([81]);
});

it("keeps a reading removed from Leve away, also when everything is read again", async () => {
  const uuid = healthKit.add(80, "2026-11-01T07:00:00Z");
  turnOnHealth();
  await sync();
  const id = healthReadingId(uuid);
  const content = store.get("body_measurement", id)?.content;
  if (!content) throw new Error("Not added");
  deleteBodyweight(store, id, content);
  bodyweightEdited({ deleted: id });
  turnOnHealth();
  expect((await previewHealth(apple, store)).count).toBe(0);
  expect(await sync()).toBe(0);
  expect(readings()).toEqual([]);
  expect(() => correctBodyweight(store, { id, kg: 80, at: 0 }, "70", "kg")).toThrow("Apple Health");
});

it("is off on a phone set up from another one's backup, and starts afresh there", async () => {
  healthKit.add(80, "2026-11-01T07:00:00Z");
  turnOnHealth();
  const id = record("79", "2026-11-02T07:00:00Z");
  await sync();
  // Preferences and data come along. The keychain item and the health store's anchors don't.
  keychain.reset();
  expect(readHealthState()).toBeNull();
  expect(wasOnElsewhere()).toBe(true);
  healthKit.add(81, "2026-11-03T07:00:00Z");
  expect(await sync()).toBe(0);

  turnOnHealth();
  expect(wasOnElsewhere()).toBe(false);
  expect(await sync()).toBe(1);
  expect(readings()).toEqual([80, 79, 81]);
  // What the old phone saved is the old phone's to keep up to date, or the two would take turns.
  correctBodyweight(store, reading(id), "79.5", "kg");
  bodyweightEdited();
  await sync();
  expect(saved()).toEqual([79]);
});

it("stays off after a restart when the phone was too full to save that the data is gone", async () => {
  healthKit.add(80, "2026-11-01T07:00:00Z");
  turnOnHealth();
  const before = new Map(files);
  forgetHealth();
  await Promise.resolve();
  for (const [path, text] of before) files.set(path, text);
  forgetDevicePreferences();
  expect(readHealthState()).toBeNull();
  expect(await sync()).toBe(0);
});

it("saves the other weights when Apple Health refuses one, and keeps trying it", async () => {
  turnOnHealth();
  healthKit.refused = [79];
  record("79", "2026-11-01T07:00:00Z");
  record("80", "2026-11-02T07:00:00Z");
  await expect(sync()).rejects.toThrow("Not authorized");
  expect(saved()).toEqual([80]);
  healthKit.refused = [];
  await sync();
  expect(saved().sort()).toEqual([79, 80]);
});

it("treats each app's copy of a weight as its own reading, to delete on its own", async () => {
  const first = healthKit.add(80, "2026-11-01T07:00:00Z");
  const copy = healthKit.add(80, "2026-11-01T07:00:00Z", "com.example.copy");
  turnOnHealth();
  expect(await sync()).toBe(2);
  healthKit.delete(first);
  await sync();
  expect(readings()).toEqual([80]);
  const id = healthReadingId(copy);
  deleteBodyweight(store, id, store.get("body_measurement", id)?.content ?? {});
  turnOnHealth();
  expect(await sync()).toBe(0);
  expect(readings()).toEqual([]);
});

it("leaves out what another Leve app saved", async () => {
  // Typed in Leve Preview, which is another source to HealthKit.
  healthKit.add(81.647, "2026-11-02T07:00:00Z", "app.leve.preview", {
    HKSyncIdentifier: "leve:another:abc",
    HKSyncVersion: 1,
  });
  turnOnHealth();
  expect(await sync()).toBe(0);
});

it("doesn't add a weight reported as both saved and deleted", () => {
  const weight = { uuid: "A1", at: Date.parse("2026-11-02T07:00:00Z"), kg: 81, ours: false };
  expect(planHealthChanges(store, [weight], []).add).toHaveLength(1);
  expect(planHealthChanges(store, [weight], ["A1"])).toEqual({ add: [], remove: [] });
});

it("never deletes from Apple Health what Leve merely lacks", async () => {
  turnOnHealth();
  record("79", "2026-11-01T07:00:00Z");
  await sync();
  // The same phone, its data brought back from before that weight.
  store.close();
  store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/older.db",
    appVersion: "test",
  });
  await sync();
  expect(saved()).toEqual([79]);
});

it("removes a weight deleted in Leve while it was being saved", async () => {
  turnOnHealth();
  const id = record("79", "2026-11-01T07:00:00Z");
  const racing = {
    ...apple,
    save: async (weight: Parameters<typeof apple.save>[0]) => {
      await apple.save(weight);
      deleteBodyweight(store, id, store.get("body_measurement", id)?.content ?? {});
      bodyweightEdited({ deleted: id });
    },
  };
  await syncHealth(racing, data);
  await sync();
  expect(saved()).toEqual([]);
  expect(readHealthState()?.pending).toEqual([]);
});

it("doesn't count deletions kept after the account was deleted as data on the phone", () => {
  expect(hasLocalData(store)).toBe(false);
  store.put("body_measurement", "health:a", {
    takenAt: "2026-11-01T07:00:00.000Z",
    bodyweightKg: 80,
    fatPercent: null,
  });
  expect(hasLocalData(store)).toBe(true);
  store.delete("body_measurement", "health:a");
  expect(store.get("body_measurement", "health:a")?.deleted).toBe(true);
  expect(hasLocalData(store)).toBe(false);
});

it("says when turning it off couldn't be saved", () => {
  turnOnHealth();
  const write = vi.spyOn(File.prototype, "writeSync").mockImplementation(() => {
    throw new Error("No space left");
  });
  try {
    expect(turnOffHealth()).toBe(false);
  } finally {
    write.mockRestore();
  }
  expect(turnOffHealth()).toBe(true);
});

it("skips weights no record can hold", async () => {
  healthKit.add(0, "2026-11-01T07:00:00Z");
  healthKit.add(5000, "2026-11-02T07:00:00Z");
  healthKit.add(80, "2026-11-03T07:00:00Z");
  turnOnHealth();
  expect(await sync()).toBe(1);
  expect(readings()).toEqual([80]);
});

it("saves what is recorded while on, follows its edits and deletion, and reads none of it back", async () => {
  record("78", "2026-10-01T07:00:00Z");
  turnOnHealth();
  await sync();
  expect(saved()).toEqual([]);

  const id = record("79", "2026-11-01T07:00:00Z");
  await sync();
  await sync();
  expect(healthKit.saved()).toMatchObject([
    { kg: 79, at: "2026-11-01T07:00:00.000Z", HKSyncVersion: 1, HKWasUserEntered: true },
  ]);

  correctBodyweight(store, reading(id), "79.5", "kg");
  bodyweightEdited();
  await sync();
  expect(healthKit.saved()).toMatchObject([{ kg: 79.5, HKSyncVersion: 2 }]);
  expect(readings()).toEqual([78, 79.5]);

  const content = store.get("body_measurement", id)?.content;
  if (!content) throw new Error("Missing");
  deleteBodyweight(store, id, content);
  bodyweightEdited({ deleted: id });
  await sync();
  expect(saved()).toEqual([]);
  expect(readings()).toEqual([78]);
});

it("leaves a weight deleted in Apple Health deleted there, and keeps it in Leve", async () => {
  turnOnHealth();
  record("79", "2026-11-01T07:00:00Z");
  await sync();
  healthKit.delete(healthKit.saved()[0]?.uuid ?? "");
  await sync();
  expect(saved()).toEqual([]);
  expect(readings()).toEqual([79]);
});

it("leaves alone what another phone with this health store saved", async () => {
  turnOnHealth();
  record("79", "2026-11-01T07:00:00Z");
  await sync();
  // The same app on another phone: its data, and so its mark, are its own.
  forgetHealth();
  store.close();
  store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/other-phone.db",
    appVersion: "test",
  });
  turnOnHealth();
  expect(await sync()).toBe(0);
  expect(saved()).toEqual([79]);
  expect(readings()).toEqual([]);
});

it("deletes what it saved for a reading deleted while it was off", async () => {
  turnOnHealth();
  const id = record("79", "2026-11-01T07:00:00Z");
  await sync();
  turnOffHealth();
  deleteBodyweight(store, id, store.get("body_measurement", id)?.content ?? {});
  bodyweightEdited({ deleted: id });
  record("78", "2026-11-02T07:00:00Z");
  expect(await sync()).toBe(0);
  expect(saved()).toEqual([79]);
  turnOnHealth();
  await sync();
  // And what was recorded while it was off stays in Leve alone.
  expect(saved()).toEqual([]);
  expect(readHealthState()?.pending).toEqual([]);
});

it("removes a weight whose deletion an earlier version had still to pass on", async () => {
  turnOnHealth();
  const id = record("79", "2026-11-01T07:00:00Z");
  await sync();
  // Never synced, so its deletion leaves no record.
  deleteBodyweight(store, id, store.get("body_measurement", id)?.content ?? {});
  expect(store.get("body_measurement", id)).toBeNull();
  const { deleted: _, ...earlier } = readHealthState() ?? {};
  writeDevicePreference("health", JSON.stringify({ ...earlier, pending: [id] }));
  await sync();
  expect(saved()).toEqual([]);
  expect(readHealthState()).toMatchObject({ pending: [], deleted: [], removed: [] });
});

it.each([true, false])(
  "never saves one for a deletion an earlier version had still to pass on (on: %s)",
  async (on) => {
    const world = new World();
    try {
      const server = world.server();
      const account = { account: "alice", server: "s", transport: server.transport("alice") };
      const phone = await world.phone("one", account);
      const other = await world.phone("two", account);
      const pass = () =>
        syncHealth(apple, () => ({ store: phone.store, change: (write) => write(phone.store) }));
      // Typed on the other phone, so this one has nothing to do with it in Apple Health.
      const at = new Date("2026-11-01T07:00:00Z");
      const { id } = recordBodyweight(other.store, "79", "kg", at);
      await other.sync();
      await phone.sync();
      const held = phone.store.get("body_measurement", id)?.content ?? {};
      deleteBodyweight(phone.store, id, held);
      turnOnHealth();
      const waiting = recordBodyweight(phone.store, "70", "kg", at).id;
      if (!on) turnOffHealth();
      const { deleted: _, earlier: __, ...before } = readHealthState() ?? {};
      writeDevicePreference("health", JSON.stringify({ ...before, pending: [id, waiting] }));
      if (!on) turnOnHealth();
      await pass();
      // What was waiting to be saved still is.
      expect(saved()).toEqual([70]);
      other.store.put("body_measurement", id, { ...held, bodyweightKg: 80 });
      await other.sync();
      await phone.sync();
      const [conflict] = conflicts(phone.store);
      if (!conflict) throw new Error("No conflict");
      settleConflict(phone.store, conflict, "account");
      await pass();
      expect(readings(phone.store).toSorted()).toEqual([70, 80]);
      expect(saved()).toEqual([70]);
    } finally {
      await world.dispose();
    }
  },
);

it("removes a weight that left no trace once Apple Health lets it, after refusing", async () => {
  turnOnHealth();
  const id = record("79", "2026-11-01T07:00:00Z");
  await sync();
  deleteBodyweight(store, id, store.get("body_measurement", id)?.content ?? {});
  bodyweightEdited({ deleted: id });
  const removing = vi.spyOn(apple, "remove").mockRejectedValueOnce(new Error("Locked"));
  await expect(sync()).rejects.toThrow("Locked");
  removing.mockRestore();
  expect(saved()).toEqual([79]);
  await sync();
  expect(saved()).toEqual([]);
});

it("tries a weight again that couldn't be saved, without saving it twice", async () => {
  turnOnHealth();
  healthKit.maySave = false;
  record("79", "2026-11-01T07:00:00Z");
  await sync();
  expect(saved()).toEqual([]);
  healthKit.maySave = true;
  healthKit.failNext = true;
  await expect(sync()).rejects.toThrow("inaccessible");
  await sync();
  await sync();
  expect(saved()).toEqual([79]);
  expect(readHealthState()?.pending).toEqual([]);
});

it("writes nothing once it is turned off or the data is deleted while Apple Health answers", async () => {
  healthKit.add(80, "2026-11-01T07:00:00Z");
  for (const stop of [turnOffHealth, forgetHealth]) {
    turnOnHealth();
    const pass = sync();
    await Promise.resolve();
    stop();
    expect(await pass).toBe(0);
    expect(readings()).toEqual([]);
  }
  // Off until the person turns it on again.
  expect(readHealthState()).toBeNull();
  expect(await sync()).toBe(0);
});

it("saves no more once it is turned off while a weight is being saved", async () => {
  turnOnHealth();
  record("79", "2026-11-01T07:00:00Z");
  record("78", "2026-11-02T07:00:00Z");
  const { save } = apple;
  const saving = vi.spyOn(apple, "save").mockImplementationOnce(async (weight) => {
    await save(weight);
    turnOffHealth();
  });
  await sync();
  saving.mockRestore();
  expect(saved()).toEqual([79]);
  turnOnHealth();
  await sync();
  expect(saved()).toEqual([79, 78]);
});

it.each([true, false])(
  "changes no more once it is turned off while a change is being saved (refused: %s)",
  async (refused) => {
    turnOnHealth();
    const ids = [record("79", "2026-11-01T07:00:00Z"), record("78", "2026-11-02T07:00:00Z")];
    await sync();
    for (const id of ids) correctBodyweight(store, reading(id), "70", "kg");
    const { save } = apple;
    const saving = vi.spyOn(apple, "save").mockImplementationOnce(async (weight) => {
      turnOffHealth();
      if (refused) throw new Error("Locked");
      await save(weight);
    });
    await sync().catch(() => {});
    expect(saving).toHaveBeenCalledOnce();
    saving.mockRestore();
    expect(saved().filter((kg) => kg === 70)).toHaveLength(refused ? 0 : 1);
  },
);

it("runs passes one after another, so none adds or saves what another is on", async () => {
  healthKit.add(80, "2026-11-01T07:00:00Z");
  turnOnHealth();
  record("79", "2026-11-02T07:00:00Z");
  expect(await Promise.all([sync(), sync(), sync()])).toEqual([1, 0, 0]);
  expect(saved()).toEqual([79]);
});

it("tells the sync about edits only while it is on", () => {
  const edited = vi.fn();
  const stop = onBodyweightEdit(edited);
  bodyweightEdited({ recorded: "before" });
  expect(edited).not.toHaveBeenCalled();
  turnOnHealth();
  bodyweightEdited({ recorded: "after" });
  expect(edited).toHaveBeenCalledOnce();
  expect(readHealthState()?.pending).toEqual(["after"]);
  stop();
});

it("asks for weight alone, to read and to save", async () => {
  await apple.requestAccess();
  expect(healthKit.asked).toEqual([
    {
      toRead: ["HKQuantityTypeIdentifierBodyMass"],
      toShare: ["HKQuantityTypeIdentifierBodyMass"],
    },
  ]);
});

it("leaves Apple Health alone while a deletion conflicts with another phone's change", async () => {
  const world = new World();
  try {
    const server = world.server();
    const account = { account: "alice", server: "s", transport: server.transport("alice") };
    const phone = await world.phone("one", account);
    const other = await world.phone("two", account);
    const here = () => ({ ...data(), store: phone.store });
    turnOnHealth();
    const { id } = recordBodyweight(phone.store, "79", "kg", new Date("2026-11-01T07:00:00Z"));
    bodyweightEdited({ recorded: id });
    const pass = () =>
      syncHealth(apple, () => ({ ...here(), change: (write) => write(phone.store) }));
    await pass();
    await phone.sync();
    await other.sync();
    const { content } = other.store.get("body_measurement", id) ?? {};
    other.store.put("body_measurement", id, { ...content, bodyweightKg: 79.2 });
    await other.sync();
    deleteBodyweight(phone.store, id, content ?? {});
    bodyweightEdited({ deleted: id });
    await phone.sync();
    expect(phone.store.get("body_measurement", id)?.status).toBe("conflict");
    await pass();
    expect(saved()).toEqual([79]);
    phone.store.resolve("body_measurement", id, { choice: "keep_theirs" });
    await pass();
    expect(saved()).toEqual([79.2]);
  } finally {
    await world.dispose();
  }
});

describe("a weight saved as new after another phone deleted it", () => {
  let world: World;
  beforeEach(() => {
    world = new World();
  });
  afterEach(() => world.dispose());

  /** Records 79 kg, and settles another phone's deletion by keeping this one's 79.5 as new. */
  async function keepAsNew({
    settleWhileOff = false,
    recordedBefore = false,
    neverSaved = false,
    duringPass = false,
  } = {}) {
    const server = world.server();
    const account = { account: "alice", server: "s", transport: server.transport("alice") };
    const phone = await world.phone("one", account);
    const other = await world.phone("two", account);
    const pass = () =>
      syncHealth(apple, () => ({ store: phone.store, change: (write) => write(phone.store) }));
    const typed = (kg = "79", at = "2026-11-01T07:00:00Z") => {
      const { id } = recordBodyweight(phone.store, kg, "kg", new Date(at));
      bodyweightEdited({ recorded: id });
      return id;
    };
    const before = recordedBefore ? typed() : null;
    turnOnHealth();
    if (neverSaved) healthKit.maySave = false;
    const another = duringPass ? typed("70", "2026-11-02T07:00:00Z") : "";
    const id = before ?? typed();
    await pass();
    await phone.sync();
    await other.sync();
    const { content } = phone.store.get("body_measurement", id) ?? {};
    other.store.delete("body_measurement", id);
    await other.sync();
    if (settleWhileOff) turnOffHealth();
    phone.store.put("body_measurement", id, { ...content, bodyweightKg: 79.5 });
    bodyweightEdited();
    await phone.sync();
    const [conflict] = conflicts(phone.store);
    if (!conflict) throw new Error("No conflict");
    healthKit.maySave = true;
    if (duringPass) {
      // While the pass waits for another weight to be saved.
      const { content: first } = phone.store.get("body_measurement", another) ?? {};
      phone.store.put("body_measurement", another, { ...first, bodyweightKg: 71 });
      const { save } = apple;
      const saving = vi.spyOn(apple, "save").mockImplementationOnce(async (weight) => {
        settleConflict(phone.store, conflict, "phone");
        await save(weight);
      });
      await pass();
      expect(saving).toHaveBeenCalled();
      saving.mockRestore();
    } else settleConflict(phone.store, conflict, "phone");
    expect(progressData(phone.store).measurements.map(({ kg }) => kg)).toContain(79.5);
    if (settleWhileOff) turnOnHealth();
    return pass;
  }

  it.each([false, true])("replaces it in Apple Health (off meanwhile: %s)", async (off) => {
    const pass = await keepAsNew({ settleWhileOff: off });
    // Saving fails at first, after the old one is gone.
    healthKit.refused = [79.5];
    await expect(pass()).rejects.toThrow("Not authorized");
    healthKit.refused = [];
    await pass();
    await pass();
    expect(saved()).toEqual([79.5]);
    expect(readHealthState()).toMatchObject({ pending: [], copies: [] });
  });

  it.each([false, true])(
    "replaces it when settled during a pass (not saved yet: %s)",
    async (neverSaved) => {
      const pass = await keepAsNew({ duringPass: true, neverSaved });
      await pass();
      await pass();
      expect(saved()).toEqual([71, 79.5]);
      expect(readHealthState()).toMatchObject({ deleted: [], copies: [] });
    },
  );

  it("saves it when the original was still waiting to be saved", async () => {
    const pass = await keepAsNew({ neverSaved: true });
    await pass();
    expect(saved()).toEqual([79.5]);
  });

  it("removes the original there also when Leve has no trace of it", async () => {
    turnOnHealth();
    const from = record("79", "2026-11-01T07:00:00Z");
    await sync();
    store.close();
    store = await openDeviceStore({
      engine: createSqlJsEngine(SQL),
      path: "/no-trace.db",
      appVersion: "test",
    });
    const { id: to } = recordBodyweight(store, "79.5", "kg", new Date("2026-11-01T07:00:00Z"));
    bodyweightEdited({ copied: { from, to } });
    await sync();
    expect(saved()).toEqual([79.5]);
  });

  it("doesn't export one Apple Health never had", async () => {
    const pass = await keepAsNew({ recordedBefore: true });
    await pass();
    expect(saved()).toEqual([]);
    expect(readHealthState()).toMatchObject({ pending: [], copies: [] });
  });
});

describe("a weight an agent recorded", () => {
  let world: World;
  beforeEach(() => {
    world = new World();
  });
  afterEach(() => world.dispose());

  const id = "agent:weigh-in";
  const content = (bodyweightKg: number | null, at = "2026-11-01T07:00:00Z") => ({
    takenAt: new Date(at).toISOString(),
    bodyweightKg,
    fatPercent: bodyweightKg === null ? 20 : null,
  });
  /** A phone with Apple Health, and the account as the agent changes it. */
  async function setup() {
    const server = world.server();
    const account = { account: "alice", server: "s", transport: server.transport("alice") };
    const phone = await world.phone("one", account);
    const agent = await world.phone("agent", account);
    const pass = () =>
      syncHealth(apple, () => ({ store: phone.store, change: (write) => write(phone.store) }));
    /** The agent's change arrives on the phone, which then passes it on. */
    const arrives = async () => {
      await agent.sync();
      await phone.sync();
      await pass();
    };
    const put = (kg: number | null, key = id) =>
      agent.store.put("body_measurement", key, content(kg));
    return { account, phone, agent, pass, arrives, put };
  }

  it("goes to Apple Health with its later changes, and isn't read back", async () => {
    const { phone, agent, pass, arrives, put } = await setup();
    put(90, "agent:before");
    await agent.sync();
    await phone.sync();
    turnOnHealth();
    await pass();
    // Like a typed one, a weight from before it was turned on stays in Leve alone.
    expect(saved()).toEqual([]);

    put(79);
    await arrives();
    expect(healthKit.saved()).toMatchObject([{ kg: 79, at: "2026-11-01T07:00:00.000Z" }]);
    put(79.5);
    await arrives();
    expect(saved()).toEqual([79.5]);
    await pass();
    expect(progressData(phone.store).measurements).toHaveLength(2);
    agent.store.delete("body_measurement", id);
    await arrives();
    expect(saved()).toEqual([]);
    expect(readHealthState()?.pending).toEqual([]);
  });

  it("waits for a weight when it starts as body fat alone", async () => {
    const { arrives, put } = await setup();
    turnOnHealth();
    await arrives();
    put(null);
    await arrives();
    expect(saved()).toEqual([]);
    put(79);
    await arrives();
    expect(saved()).toEqual([79]);
  });

  it("isn't saved again after the person deletes it in Apple Health", async () => {
    const { pass, arrives, put } = await setup();
    turnOnHealth();
    await arrives();
    put(79);
    await arrives();
    healthKit.delete(String(healthKit.saved()[0]?.uuid));
    await pass();
    put(79.5);
    await arrives();
    expect(saved()).toEqual([]);
  });

  it("is saved later when Apple Health refused it", async () => {
    const { pass, arrives, put } = await setup();
    turnOnHealth();
    await arrives();
    put(79);
    healthKit.refused = [79];
    await expect(arrives()).rejects.toThrow("Not authorized");
    healthKit.refused = [];
    await pass();
    expect(saved()).toEqual([79]);
  });

  it("stays out when it arrived while this was off, or before this version", async () => {
    const { phone, agent, pass, arrives, put } = await setup();
    turnOnHealth();
    await pass();
    turnOffHealth();
    put(79);
    await arrives();
    turnOnHealth();
    await pass();
    expect(saved()).toEqual([]);

    // What an earlier version kept says nothing about agents' weights.
    const { agents: _, agentsNoted: __, ...earlier } = readHealthState() ?? {};
    writeDevicePreference("health", JSON.stringify(earlier));
    put(80, "agent:by-then");
    await agent.sync();
    await phone.sync();
    await pass();
    expect(saved()).toEqual([]);
    put(81, "agent:from-then-on");
    await arrives();
    expect(saved()).toEqual([81]);
  });

  it("is saved again once it has a weight again, after the agent cleared it", async () => {
    const { arrives, put } = await setup();
    // With this, Leve hears about its own deletion too.
    healthKit.add(78, "2026-10-01T07:00:00Z");
    turnOnHealth();
    await arrives();
    put(79);
    await arrives();
    put(null);
    await arrives();
    expect(saved()).toEqual([]);
    put(80);
    await arrives();
    expect(saved()).toEqual([80]);

    // Also when the first one never got there.
    const other = "agent:refused";
    put(90, other);
    healthKit.refused = [90];
    await expect(arrives()).rejects.toThrow("Not authorized");
    put(null, other);
    await arrives();
    put(81, other);
    await arrives();
    expect(saved().toSorted()).toEqual([80, 81]);
  });

  it.each([true, false])(
    "leaves Apple Health when it was deleted before the account was (on: %s)",
    async (on) => {
      const { phone, agent, pass, arrives, put } = await setup();
      turnOnHealth();
      await arrives();
      put(79);
      await arrives();
      const typed = recordBodyweight(phone.store, "78", "kg", new Date("2026-11-02T07:00:00Z")).id;
      bodyweightEdited({ recorded: typed });
      phone.store.put("body_measurement", "health:a", content(77));
      phone.store.delete("body_measurement", "health:a");
      await pass();
      await phone.sync();
      await agent.sync();
      expect(saved().toSorted()).toEqual([78, 79]);
      if (!on) turnOffHealth();
      for (const gone of [id, typed]) agent.store.delete("body_measurement", gone);
      await agent.sync();
      await phone.sync();
      // No pass heard of it yet, and the account takes the deletions along.
      forgetAccount(phone.store);
      expect(phone.store.get("body_measurement", id)).toBeNull();
      expect(readHealthState()?.deleted.toSorted()).toEqual([id, typed].toSorted());
      if (!on) turnOnHealth();
      await pass();
      expect(saved()).toEqual([]);
      expect(readHealthState()?.pending).toEqual([]);
    },
  );

  it("goes back when the account's version is kept over a deletion on this phone", async () => {
    const { phone, agent, pass, arrives, put } = await setup();
    put(90, "agent:before");
    await agent.sync();
    await phone.sync();
    turnOnHealth();
    await arrives();
    put(79);
    await arrives();
    for (const key of [id, "agent:before"]) {
      deleteBodyweight(phone.store, key, phone.store.get("body_measurement", key)?.content ?? {});
      bodyweightEdited({ deleted: key });
    }
    await pass();
    expect(saved()).toEqual([]);
    put(81);
    put(91, "agent:before");
    await arrives();
    for (const conflict of conflicts(phone.store)) settleConflict(phone.store, conflict, "account");
    await pass();
    // Only the one that was there.
    expect(readings(phone.store).toSorted()).toEqual([81, 91]);
    expect(saved()).toEqual([81]);
  });

  /** Deletes the weight on this phone, and then keeps the agent's change over that. */
  async function deletedAndBack(
    { phone, agent }: Awaited<ReturnType<typeof setup>>,
    kg: number,
    meanwhile: () => Promise<unknown> = async () => {},
  ) {
    deleteBodyweight(phone.store, id, phone.store.get("body_measurement", id)?.content ?? {});
    bodyweightEdited({ deleted: id });
    await meanwhile();
    agent.store.put("body_measurement", id, content(kg));
    await agent.sync();
    await phone.sync();
    const [conflict] = conflicts(phone.store);
    if (!conflict) throw new Error("No conflict");
    settleConflict(phone.store, conflict, "account");
    expect(readings(phone.store)).toContain(kg);
  }

  it("stays out when it returns in Leve after the person deleted it in Apple Health", async () => {
    const first = await setup();
    turnOnHealth();
    await first.arrives();
    first.put(79);
    await first.arrives();
    healthKit.delete(String(healthKit.saved()[0]?.uuid));
    await first.pass();
    // No pass hears of the deletion in Leve before it is undone.
    await deletedAndBack(first, 80);
    await first.pass();
    expect(saved()).toEqual([]);
    expect(readHealthState()).toMatchObject({ pending: [], deleted: [] });
  });

  it("stays out when it arrived, was deleted and returned while this was off", async () => {
    const first = await setup();
    turnOnHealth();
    await first.arrives();
    turnOffHealth();
    first.put(79);
    await first.arrives();
    await deletedAndBack(first, 80);
    turnOnHealth();
    await first.pass();
    expect(saved()).toEqual([]);
  });

  it("goes back when this was turned off and on since it was taken out", async () => {
    const first = await setup();
    turnOnHealth();
    await first.arrives();
    first.put(79);
    await first.arrives();
    await deletedAndBack(first, 80, async () => {
      await first.pass();
      expect(saved()).toEqual([]);
      turnOffHealth();
      turnOnHealth();
    });
    await first.pass();
    expect(saved()).toEqual([80]);
  });

  it("goes back when it returned and was deleted again before that", async () => {
    const first = await setup();
    const { phone, pass, arrives, put } = first;
    turnOnHealth();
    await arrives();
    put(79);
    await arrives();
    put(null);
    await arrives();
    expect(saved()).toEqual([]);
    put(80);
    await first.agent.sync();
    await phone.sync();
    await deletedAndBack(first, 81, pass);
    await pass();
    expect(saved()).toEqual([81]);
  });

  it("goes back each time it returns, also after changes there", async () => {
    const { arrives, put } = await setup();
    turnOnHealth();
    await arrives();
    for (const kg of [79, 80, null, 81, 82, 83, null, 84]) {
      put(kg);
      await arrives();
      expect(saved()).toEqual(kg === null ? [] : [kg]);
    }
  });

  it("stays out when the person deletes it there after it went back", async () => {
    const { pass, arrives, put } = await setup();
    turnOnHealth();
    await arrives();
    for (const kg of [79, null, 80]) {
      put(kg);
      await arrives();
    }
    healthKit.delete(String(healthKit.saved()[0]?.uuid));
    await pass();
    put(81);
    await arrives();
    expect(saved()).toEqual([]);
  });

  it("is replaced by the copy saved as new, also while it is taken out", async () => {
    const first = await setup();
    const { phone, agent, pass, arrives, put } = first;
    turnOnHealth();
    await arrives();
    put(79);
    await arrives();
    put(null);
    await arrives();
    expect(saved()).toEqual([]);
    phone.store.put("body_measurement", id, content(80));
    agent.store.delete("body_measurement", id);
    await agent.sync();
    await phone.sync();
    const [conflict] = conflicts(phone.store);
    if (!conflict) throw new Error("No conflict");
    settleConflict(phone.store, conflict, "phone");
    await pass();
    expect(readings(phone.store)).toEqual([80]);
    expect(saved()).toEqual([80]);
  });

  it("goes back when it returns while it is being taken out", async () => {
    const { phone, arrives, pass, put } = await setup();
    turnOnHealth();
    await arrives();
    put(79);
    await arrives();
    const { remove } = apple;
    const removing = vi.spyOn(apple, "remove").mockImplementationOnce(async (uuids) => {
      await remove(uuids);
      phone.store.put("body_measurement", id, content(80));
    });
    put(null);
    await arrives();
    expect(removing).toHaveBeenCalled();
    removing.mockRestore();
    await pass();
    expect(saved()).toEqual([80]);
  });

  it("goes there when Apple Health refused it, and it was deleted and returned", async () => {
    const first = await setup();
    turnOnHealth();
    await first.arrives();
    first.put(79);
    healthKit.refused = [79];
    await expect(first.arrives()).rejects.toThrow("Not authorized");
    await deletedAndBack(first, 80, first.pass);
    await first.pass();
    expect(saved()).toEqual([80]);
  });

  describe("with another phone on the same Apple Health", () => {
    /** The agent's 79 is on both phones, and the first saved it. Runs passes as either phone. */
    async function two({ arrivesLater = false } = {}) {
      const first = await setup();
      const { account, arrives, pass, put } = first;
      const other = await world.phone("two", account);
      const marks = new Map<string, () => void>();
      let mine = "one";
      /** Takes the other phone's place: its own notes and mark, the same health store. */
      const as = (phone: "one" | "two") => {
        if (phone === mine) return;
        const state = readDevicePreference("health");
        const mark = readPhoneMark();
        marks.set(mine, () => {
          if (mark) keepPhoneMark(mark);
          writeDevicePreference("health", String(state));
        });
        mine = phone;
        forgetHealth();
        marks.get(phone)?.();
      };
      const otherPass = () =>
        syncHealth(apple, () => ({ store: other.store, change: (write) => write(other.store) }));
      // Leve keeps its place in Apple Health only once it sees a weight that isn't its own.
      healthKit.add(78, "2026-10-01T07:00:00Z");
      turnOnHealth();
      await pass();
      as("two");
      turnOnHealth();
      await otherPass();
      as("one");
      put(79);
      await arrives();
      expect(saved()).toEqual([79]);
      as("two");
      if (!arrivesLater) {
        await other.sync();
        await otherPass();
        expect(saved()).toEqual([79]);
        expect(readHealthState()?.pending).toEqual([]);
      }
      return { ...first, other, as, otherPass };
    }

    it("is looked after by the phone that saved it, also while the other is behind", async () => {
      const { agent, arrives, put, other, as, otherPass } = await two();
      as("one");
      put(79.5);
      await arrives();
      as("two");
      // It still holds 79.
      await otherPass();
      expect(saved()).toEqual([79.5]);
      agent.store.delete("body_measurement", id);
      await agent.sync();
      await other.sync();
      await otherPass();
      expect(saved()).toEqual([79.5]);
      as("one");
      await arrives();
      expect(saved()).toEqual([]);
    });

    it("takes this phone's own copy away when both had saved it", async () => {
      const { agent, pass, other, as, otherPass } = await two({ arrivesLater: true });
      // Apple Health hasn't told the second phone yet.
      const told = vi.spyOn(apple, "saved").mockResolvedValueOnce([]);
      await other.sync();
      await otherPass();
      told.mockRestore();
      expect(saved()).toEqual([79, 79]);
      // Local from here on, so a deletion leaves no record of itself.
      forgetAccount(other.store);
      other.store.delete("body_measurement", id);
      expect(other.store.get("body_measurement", id)).toBeNull();
      bodyweightEdited({ deleted: id });
      await otherPass();
      expect(saved()).toEqual([79]);
      as("one");
      agent.store.delete("body_measurement", id);
      await agent.sync();
      await pass();
      expect(saved()).toEqual([79]);
    });

    it.each([
      ["one", false],
      ["two", false],
      ["one", true],
    ] as const)(
      "is saved by one phone when it returns after both took theirs out (first: %s, told late: %s)",
      async (first, late) => {
        const { agent, pass, phone, put, other, as, otherPass } = await two({ arrivesLater: true });
        const told = vi.spyOn(apple, "saved").mockResolvedValueOnce([]);
        await other.sync();
        await otherPass();
        told.mockRestore();
        expect(saved()).toEqual([79, 79]);
        const both = async () => {
          const passes = { one: pass, two: otherPass };
          for (const name of [first, first === "one" ? "two" : "one"] as const) {
            as(name);
            await passes[name]();
          }
        };
        const change = async (kg: number | null) => {
          put(kg);
          await agent.sync();
          await phone.sync();
          await other.sync();
        };
        await change(null);
        // Told late, neither hears of the other's removal until it has made its own.
        const changes = vi.spyOn(apple, "changes");
        const nothing = async (anchor: string | null) => ({
          weights: [],
          deleted: [],
          deletedKeys: [],
          anchor: String(anchor),
          more: false,
        });
        if (late) changes.mockImplementationOnce(nothing).mockImplementationOnce(nothing);
        await both();
        changes.mockRestore();
        expect(saved()).toEqual([]);
        await change(80);
        await both();
        await both();
        expect(saved()).toEqual([80]);
        await change(81);
        await both();
        expect(saved()).toEqual([81]);
      },
    );

    it("isn't saved twice when one typed on the other phone was deleted here and returned", async () => {
      const { phone, pass, other, as, otherPass } = await two();
      as("one");
      const typed = recordBodyweight(phone.store, "77", "kg", new Date("2026-11-03T07:00:00Z")).id;
      bodyweightEdited({ recorded: typed });
      await pass();
      await phone.sync();
      as("two");
      await other.sync();
      const held = other.store.get("body_measurement", typed)?.content ?? {};
      deleteBodyweight(other.store, typed, held);
      bodyweightEdited({ deleted: typed });
      phone.store.put("body_measurement", typed, { ...held, bodyweightKg: 76 });
      await phone.sync();
      await other.sync();
      const [conflict] = conflicts(other.store);
      if (!conflict) throw new Error("No conflict");
      settleConflict(other.store, conflict, "account");
      await otherPass();
      expect(saved().toSorted()).toEqual([77, 79]);
      as("one");
      await pass();
      expect(saved().toSorted()).toEqual([76, 79]);
    });

    it("stays deleted when the person deleted it before it reached the other phone", async () => {
      const { other, otherPass } = await two({ arrivesLater: true });
      healthKit.delete(String(healthKit.saved()[0]?.uuid));
      // Heard of before the weight itself.
      await otherPass();
      await other.sync();
      await otherPass();
      expect(saved()).toEqual([]);
      expect(readHealthState()?.pending).toEqual([]);
    });
  });

  it("never touches another account's weight with the same id", async () => {
    const { arrives, put } = await setup();
    turnOnHealth();
    await arrives();
    put(79);
    await arrives();
    // The phone starts over with an account whose agent chose the same id.
    forgetHealth();
    const bob = { account: "bob", server: "s", transport: world.server().transport("bob") };
    const phone = await world.phone("bob-phone", bob);
    const pass = () =>
      syncHealth(apple, () => ({ store: phone.store, change: (write) => write(phone.store) }));
    turnOnHealth();
    await pass();
    phone.store.put("body_measurement", id, content(60, "2026-12-01T07:00:00Z"));
    await pass();
    phone.store.delete("body_measurement", id);
    await pass();
    expect(saved()).toEqual([79]);
  });
});

it("hears about a weight deleted while it was off", async () => {
  const first = healthKit.add(80, "2026-11-01T07:00:00Z");
  healthKit.add(81, "2026-11-02T07:00:00Z");
  turnOnHealth();
  await sync();
  turnOffHealth();
  healthKit.delete(first);
  turnOnHealth();
  await sync();
  expect(readings()).toEqual([81]);
});

it("finds a weight added just after everything was read again", async () => {
  healthKit.add(79, "2024-03-01T07:00:00Z");
  healthKit.add(81, "2026-11-01T07:00:00Z");
  healthKit.readFrom = Date.parse("2026-10-20T00:00:00Z");
  turnOnHealth();
  await sync();
  healthKit.readFrom = Number.NEGATIVE_INFINITY;
  const { changes } = apple;
  let everything = false;
  let added = false;
  const read = vi.spyOn(apple, "changes").mockImplementation(async (anchor) => {
    const page = await changes(anchor);
    everything ||= anchor === null;
    if (everything && !page.more && !added) {
      added = true;
      healthKit.add(82, "2026-11-03T07:00:00Z");
    }
    return page;
  });
  await sync();
  read.mockRestore();
  await sync();
  expect(added).toBe(true);
  expect(readings()).toEqual([79, 81, 82]);
});

it("hears about a deletion only the full read reports", async () => {
  healthKit.add(79, "2024-03-01T07:00:00Z");
  const recent = healthKit.add(81, "2026-11-01T07:00:00Z");
  healthKit.readFrom = Date.parse("2026-10-20T00:00:00Z");
  turnOnHealth();
  await sync();
  healthKit.readFrom = Number.NEGATIVE_INFINITY;
  const { changes } = apple;
  const read = vi.spyOn(apple, "changes").mockImplementation(async (anchor) => {
    const page = await changes(anchor);
    return anchor === null ? { ...page, deleted: [recent] } : page;
  });
  await sync();
  read.mockRestore();
  expect(readings()).toEqual([79]);
});

it("hears about a weight deleted while everything is read again", async () => {
  healthKit.add(79, "2024-03-01T07:00:00Z");
  const recent = healthKit.add(81, "2026-11-01T07:00:00Z");
  healthKit.readFrom = Date.parse("2026-10-20T00:00:00Z");
  turnOnHealth();
  await sync();
  healthKit.readFrom = Number.NEGATIVE_INFINITY;
  const { changes } = apple;
  const read = vi.spyOn(apple, "changes").mockImplementation((anchor) => {
    if (anchor === null) healthKit.delete(recent);
    return changes(anchor);
  });
  await sync();
  read.mockRestore();
  expect(readings()).toEqual([79]);
});
