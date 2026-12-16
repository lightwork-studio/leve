// A storage namespace for the consolidated preview. The prior build can still open its own files.
export const PREVIEW_STORAGE = "leve-preview-protocol-1";

/** The workout database. Android's backup rules name its files (plugins/with-android-backup.js). */
export const DATABASE_PATH = `/${PREVIEW_STORAGE}/device.db`;

/** Where an interrupted database is examined, a folder beside the databases. */
export const INSPECTION_FOLDER = `${PREVIEW_STORAGE}-sqlite-inspection`;
