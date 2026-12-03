// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { loadSavedRest, saveRest } from "../src/data/saved-rest.web.ts";

const build = vi.hoisted(() => ({ webDemo: false }));
vi.mock("../src/build-info.ts", () => ({ buildInfo: build }));

afterEach(() => {
  build.webDemo = false;
  localStorage.clear();
});

it("keeps the rest in its own key, apart from the device preferences", () => {
  localStorage.setItem("leve-device-preferences:appearance", '"dark"');
  saveRest('{"endsAt":1}');
  expect(loadSavedRest()).toBe('{"endsAt":1}');
  saveRest("");
  expect(loadSavedRest()).toBe("");
  expect(localStorage.getItem("leve-rest-timer")).toBeNull();
  expect(localStorage.getItem("leve-device-preferences:appearance")).toBe('"dark"');
});

it("keeps nothing in the landing page demo", () => {
  build.webDemo = true;
  saveRest('{"endsAt":1}');
  expect(loadSavedRest()).toBe("");
  expect(localStorage.length).toBe(0);
});
