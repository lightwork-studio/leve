import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import { act, createElement } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import initSqlJs from "sql.js";
import { expect, it, vi } from "vitest";
import { recordBodyweight } from "../src/data/bodyweight.ts";
import { progressData } from "../src/data/read.ts";
import { HealthHost } from "../src/health/health-host.tsx";
import { bodyweightEdited, turnOffHealth, turnOnHealth } from "../src/health/health-state.ts";
import { healthKit } from "./support/healthkit.ts";

const appState = vi.hoisted(() => ({ current: "active" }));
const appStates = vi.hoisted(() => new Set<(state: string) => void>());
vi.mock("../src/health/phone-mark", () => import("../src/health/phone-mark.ios.ts"));
vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return appState.current;
    },
    addEventListener: (_: string, listener: (state: string) => void) => {
      appStates.add(listener);
      return { remove: () => appStates.delete(listener) };
    },
  },
}));
vi.mock("../src/health/native", () => import("../src/health/apple-health.ts"));
let store: DeviceStore;
vi.mock("../src/data/app-data.tsx", () => ({
  useAppData: () => ({ store, change: (write: (s: DeviceStore) => unknown) => write(store) }),
}));

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
const comesBack = async () => {
  for (const listener of appStates) listener("active");
  await settle();
};

it("syncs when it is turned on, when Leve comes back, and after an edit, until it is turned off", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  store = await openDeviceStore({
    engine: createSqlJsEngine(await initSqlJs()),
    path: "/host.db",
    appVersion: "test",
  });
  const kgs = () => progressData(store).measurements.map(({ kg }) => kg);
  let screen: ReactTestRenderer | undefined;
  try {
    healthKit.add(80, "2026-11-01T07:00:00Z");
    await act(() => {
      screen = create(createElement(HealthHost));
    });
    await settle();
    expect(kgs()).toEqual([]);

    await act(() => turnOnHealth());
    await settle();
    expect(kgs()).toEqual([80]);

    healthKit.add(81, "2026-11-02T07:00:00Z");
    // Locked just then: the next time Leve opens, it is picked up.
    healthKit.failNext = true;
    await comesBack();
    expect(kgs()).toEqual([80]);
    await comesBack();
    expect(kgs()).toEqual([80, 81]);

    const { id } = recordBodyweight(store, "82", "kg", new Date("2026-11-03T07:00:00Z"));
    bodyweightEdited({ recorded: id });
    await settle();
    expect(healthKit.saved().map(({ kg }) => kg)).toEqual([82]);

    // The last sync on leaving Leve can bring something: it waits until Leve is open again.
    appState.current = "background";
    const later = recordBodyweight(store, "83", "kg", new Date("2026-11-04T07:00:00Z"));
    bodyweightEdited({ recorded: later.id });
    await settle();
    expect(healthKit.saved().map(({ kg }) => kg)).toEqual([82]);
    appState.current = "active";
    await comesBack();
    expect(healthKit.saved().map(({ kg }) => kg)).toEqual([82, 83]);

    await act(() => turnOffHealth());
    expect(appStates.size).toBe(0);
  } finally {
    await act(() => screen?.unmount());
    store.close();
    vi.unstubAllGlobals();
  }
});
