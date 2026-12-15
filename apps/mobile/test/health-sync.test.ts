import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { World } from "../../../packages/sync/test/support/harness.ts";
import { correctBodyweight, deleteBodyweight, recordBodyweight } from "../src/data/bodyweight.ts";
import { forgetDevicePreferences } from "../src/data/device-preference-store.ts";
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
import { healthReadingId, previewHealth, syncHealth } from "../src/health/health-sync.ts";
import { files } from "./support/expo-file-system.ts";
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
const readings = () => progressData(store).measurements.map(({ kg }) => kg);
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

it("takes the same weight at the same moment as one reading", async () => {
  // A scale's app and an app that copies from it.
  healthKit.add(80, "2026-11-01T07:00:00Z");
  healthKit.add(80, "2026-11-01T07:00:00Z", "com.example.copy");
  healthKit.add(80.4, "2026-11-01T07:00:00Z", "com.example.other");
  turnOnHealth();
  expect(await sync()).toBe(2);
  expect(readings().sort()).toEqual([80, 80.4]);
});

it("keeps the other copy when one of two is deleted later, and neither once removed in Leve", async () => {
  const first = healthKit.add(80, "2026-11-01T07:00:00Z");
  turnOnHealth();
  await sync();
  healthKit.add(80, "2026-11-01T07:00:00.4Z", "com.example.copy");
  expect(await sync()).toBe(0);
  healthKit.delete(first);
  await sync();
  expect(readings()).toEqual([80]);

  const third = healthKit.add(80, "2026-11-01T07:00:00Z", "com.example.other");
  await sync();
  const { id } = progressData(store).measurements[0] ?? {};
  if (!id) throw new Error("Missing");
  deleteBodyweight(store, id, store.get("body_measurement", id)?.content ?? {});
  turnOnHealth();
  expect(await sync()).toBe(0);
  expect(readings()).toEqual([]);
  expect(store.get("body_measurement", healthReadingId(third))?.deleted).toBe(true);
});

it("doesn't add a weight typed in pounds again, from another Leve app or an app that copied it", async () => {
  const { id } = recordBodyweight(store, "180", "lbs", new Date("2026-11-01T07:00:00Z"));
  const kg = 180 * 0.45359237;
  healthKit.add(kg, "2026-11-01T07:00:00Z", "com.example.copy");
  // Typed in Leve Preview, whose data this app doesn't hold.
  healthKit.add(70, "2026-11-02T07:00:00Z", "app.leve.preview", {
    HKSyncIdentifier: "leve:another:abc",
    HKSyncVersion: 1,
  });
  turnOnHealth();
  expect(await sync()).toBe(0);
  expect(progressData(store).measurements.map((row) => row.id)).toEqual([id]);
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

it("removes a reading for good, with the copies of it that were skipped", async () => {
  const first = healthKit.add(80, "2026-11-01T07:00:00Z");
  const copy = healthKit.add(80, "2026-11-01T07:00:00Z", "com.example.copy");
  turnOnHealth();
  await sync();
  const id = healthReadingId(first);
  deleteBodyweight(store, id, store.get("body_measurement", id)?.content ?? {});
  bodyweightEdited({ deleted: id });
  await sync();
  expect(readHealthState()?.pending).toEqual([]);
  // The first is deleted in Apple Health as well: the copy doesn't take its place.
  healthKit.delete(first);
  turnOnHealth();
  expect((await previewHealth(apple, store)).count).toBe(0);
  expect(await sync()).toBe(0);
  expect(readings()).toEqual([]);
  expect(store.get("body_measurement", healthReadingId(copy))?.deleted).toBe(true);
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
