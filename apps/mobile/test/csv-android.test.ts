import { beforeEach, expect, it, vi } from "vitest";
import { pickCsv } from "../src/data/pick-csv.android.ts";
import { shareCsv } from "../src/data/share-csv.android.ts";

const state = vi.hoisted(() => ({
  cache: new Map<string, string>(),
  share: vi.fn<(uri: string, options: unknown) => Promise<void>>(),
  pick: vi.fn(),
}));
vi.mock("expo-sharing", () => ({ shareAsync: state.share }));
vi.mock("expo-file-system", () => {
  class File {
    static pickFileAsync = state.pick;
    constructor(
      readonly folder: string,
      readonly name: string,
    ) {}
    get uri() {
      return `file:///cache/${this.name}`;
    }
    create() {
      state.cache.set(this.name, "");
    }
    writeSync(text: string) {
      state.cache.set(this.name, text);
    }
    delete() {
      state.cache.delete(this.name);
    }
  }
  const cache = { list: () => [...state.cache.keys()].map((name) => new File("cache", name)) };
  return { File, Paths: { cache } };
});

beforeEach(() => {
  state.cache.clear();
  state.share.mockReset().mockResolvedValue();
  state.pick.mockReset();
});

it("shares the CSV as a file and leaves it for the app that receives it", async () => {
  state.cache.set("leve-workouts-2026-12-01.csv", "an older export");
  state.cache.set("image-cache", "not an export");
  let shared: string | undefined;
  state.share.mockImplementation(async (uri) => {
    shared = state.cache.get(uri.replace("file:///cache/", ""));
  });
  // Android can't tell whether an app took the file, so it must not be reported as shared.
  await expect(shareCsv("leve-workouts-2026-12-15.csv", "Date,Exercise")).resolves.toBe(
    "dismissed",
  );
  expect(shared).toBe("Date,Exercise");
  expect(state.share.mock.calls[0]?.[1]).toMatchObject({ mimeType: "text/csv" });
  expect([...state.cache]).toEqual([
    ["image-cache", "not an export"],
    ["leve-workouts-2026-12-15.csv", "Date,Exercise"],
  ]);
});

it("reports a share sheet that can't open", async () => {
  state.share.mockRejectedValue(new Error("Failed to share the file"));
  await expect(shareCsv("leve-workouts-2026-12-15.csv", "Date")).rejects.toThrow("Failed to share");
});

it("offers files of every type, since Android apps label CSVs differently", async () => {
  state.pick.mockResolvedValue({
    canceled: false,
    result: { size: 4, text: async () => "Date" },
  });
  await expect(pickCsv()).resolves.toBe("Date");
  expect(state.pick).toHaveBeenCalledWith({ mimeTypes: ["*/*"] });
  state.pick.mockResolvedValue({ canceled: true, result: null });
  await expect(pickCsv()).resolves.toBeNull();
});

it("refuses a file too large to be an export without reading it", async () => {
  const text = vi.fn();
  state.pick.mockResolvedValue({ canceled: false, result: { size: 2 ** 31, text } });
  await expect(pickCsv()).rejects.toThrow("Choose a workout CSV exported from Hevy.");
  expect(text).not.toHaveBeenCalled();
});
