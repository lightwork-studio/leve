import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEVICE_STORAGE_VERSION, snapshotPath } from "@leve/storage";
import { expoFileName } from "@leve/storage/expo-sqlite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { saveDevicePreference } from "../src/data/device-preferences.ts";
import { DATABASE_PATH, INSPECTION_FOLDER } from "../src/data/preview-storage.ts";
import { saveRest } from "../src/data/saved-rest.ts";
import { files } from "./support/expo-file-system.ts";

// Android matches whole file names only, so a renamed file would silently stop being backed up. A
// new file that should survive a new phone has to be added to the rules and written below.

const require = createRequire(import.meta.url);
const { getConfig } = require("expo/config");
const { compileModsAsync } = require("expo/config-plugins");
const app = fileURLToPath(new URL("..", import.meta.url));

const output = mkdtempSync(join(tmpdir(), "leve-backup-rules-"));
afterAll(() => rmSync(output, { recursive: true }));

interface Rule {
  domain: string;
  path: string;
}
let rules: Record<"older" | "cloud" | "transfer", Rule[]>;

/** The rules of one section. Anything but plain includes would need more than `isBackedUp`. */
function includesIn(xml: string, section: string): Rule[] {
  const body = xml.match(new RegExp(`<${section}>(.*?)</${section}>`, "s"))?.[1] ?? "";
  const includes = [...body.matchAll(/<include domain="([^"]+)" path="([^"]+)"\/>/g)];
  expect(body.replaceAll(/<include [^>]*\/>/g, "").trim()).toBe("");
  return includes.map(([, domain = "", path = ""]) => ({ domain, path }));
}

beforeAll(async () => {
  const { mods } = require("../plugins/with-android-backup.js")({ name: "Leve", slug: "leve" });
  await mods.android.dangerous({
    modRequest: { platformProjectRoot: output, projectRoot: app },
    modResults: {},
  });
  const read = (name: string) =>
    readFileSync(join(output, "app/src/main/res/xml", `${name}.xml`), "utf8");
  const current = read("leve_data_extraction_rules");
  rules = {
    older: includesIn(read("leve_backup_rules"), "full-backup-content"),
    cloud: includesIn(current, "cloud-backup"),
    transfer: includesIn(current, "device-transfer"),
  };
});

const isBackedUp = (list: Rule[], domain: string, file: string) =>
  list.some(
    (rule) => rule.domain === domain && (file === rule.path || file.startsWith(`${rule.path}/`)),
  );

const database = `SQLite/${expoFileName(DATABASE_PATH)}`;

it.each(["older", "cloud", "transfer"] as const)(
  "backs up the workouts and this phone's settings and nothing else (%s rules)",
  (kind) => {
    saveDevicePreference("appearance", "dark");
    saveRest("a running rest");
    const written = [...files.keys()].map((path) => path.replace(/^document\//, ""));
    expect(written).toHaveLength(2);

    for (const file of [database, `${database}-journal`, `${database}-wal`, ...written]) {
      expect(isBackedUp(rules[kind], "file", file), file).toBe(true);
    }
    const snapshots = Array.from({ length: DEVICE_STORAGE_VERSION }, (_, i) =>
      snapshotPath(database, i + 1),
    );
    for (const file of [
      ...snapshots,
      ...snapshots.map((path) => `${path}.tmp`),
      `${database}-shm`,
      `SQLite/${INSPECTION_FOLDER}/${expoFileName(DATABASE_PATH)}`,
      ".expo-internal/updates.db",
    ]) {
      expect(isBackedUp(rules[kind], "file", file), file).toBe(false);
    }
    // Secure store's values, and everything else outside the app's files folder.
    expect(rules[kind].every((rule) => rule.domain === "file")).toBe(true);
  },
);

it("uses these rules in the app rather than secure store's", async () => {
  const { exp } = getConfig(app, { isModdedConfig: true });
  const { android } = (
    await compileModsAsync(exp, { projectRoot: app, introspect: true, platforms: ["android"] })
  )._internal.modResults;
  const application = android.manifest.manifest.application[0];
  expect(application.$).toMatchObject({
    "android:allowBackup": "true",
    "android:fullBackupContent": "@xml/leve_backup_rules",
    "android:dataExtractionRules": "@xml/leve_data_extraction_rules",
  });
  // Android shuts the app down while it copies the database.
  expect(application.property).toEqual([
    {
      $: {
        "android:name": "android.app.backup.PROPERTY_USE_RESTRICTED_BACKUP_MODE",
        "android:value": "true",
      },
    },
  ]);
});
