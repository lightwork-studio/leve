const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

/**
 * What Google's backup and the transfer to a new phone copy on Android, as paths in the app's
 * files folder. Android leaves out everything that isn't listed: upgrade snapshots and the
 * inspection copy beside the database, exported files in the cache, downloaded updates, and the
 * shared preferences, where expo-secure-store keeps values that only this phone can decrypt.
 *
 * Android has no patterns for file names, so each one is spelled out here. The test compares them
 * with the names the app writes.
 */
const DATABASE = "SQLite/leve-preview-protocol-1__device.db";
const BACKED_UP_FILES = [
  DATABASE,
  // SQLite needs these to open a database whose last write was cut short.
  `${DATABASE}-journal`,
  `${DATABASE}-wal`,
  "leve-device-preferences.json",
  "leve-rest-timer.json",
];

const RESTRICTED_MODE = "android.app.backup.PROPERTY_USE_RESTRICTED_BACKUP_MODE";

const includes = (indent) =>
  BACKED_UP_FILES.map((path) => `${indent}<include domain="file" path="${path}"/>`).join("\n");

const RULES = {
  // Android 11 and older.
  leve_backup_rules: `<?xml version="1.0" encoding="utf-8"?>
<full-backup-content>
${includes("  ")}
</full-backup-content>
`,
  // Android 12 and newer.
  leve_data_extraction_rules: `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup>
${includes("    ")}
  </cloud-backup>
  <device-transfer>
${includes("    ")}
  </device-transfer>
</data-extraction-rules>
`,
};

module.exports = function withAndroidBackup(config) {
  const withRules = withDangerousMod(config, [
    "android",
    (mod) => {
      const folder = join(mod.modRequest.platformProjectRoot, "app/src/main/res/xml");
      mkdirSync(folder, { recursive: true });
      for (const [name, xml] of Object.entries(RULES)) {
        writeFileSync(join(folder, `${name}.xml`), xml);
      }
      return mod;
    },
  ]);
  return withAndroidManifest(withRules, (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    application.$["android:allowBackup"] = "true";
    application.$["android:fullBackupContent"] = "@xml/leve_backup_rules";
    application.$["android:dataExtractionRules"] = "@xml/leve_data_extraction_rules";
    // Android shuts the app down while it copies the files, so a set logged meanwhile can't leave
    // half a write in the backup. From Android 16 an app has to ask for that.
    application.property = [
      ...(application.property ?? []).filter((item) => item.$["android:name"] !== RESTRICTED_MODE),
      { $: { "android:name": RESTRICTED_MODE, "android:value": "true" } },
    ];
    return mod;
  });
};
