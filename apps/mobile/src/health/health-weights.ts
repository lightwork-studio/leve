/** Starts the key of every weight Leve saves, so each Leve app tells them from others' weights. */
export const SAVED_PREFIX = "leve:";

/**
 * The phone's health store as Leve uses it: the weights in it, and the ones Leve saved. One file per
 * platform implements it (apple-health.ts for Apple Health), so the rules in health-sync.ts stay the
 * same for another store, such as Android's Health Connect.
 */
export interface HealthWeights {
  /** Asks for access. Resolves the same whatever the person chose: reading is never reported. */
  requestAccess(): Promise<void>;
  /** Whether the person lets Leve save weights. */
  canSave(): boolean;
  /**
   * What was added and deleted after `anchor`, oldest first, or everything for null. `more` says
   * another page may follow, from the returned anchor.
   */
  changes(anchor: string | null): Promise<HealthChanges>;
  /**
   * How far `reading` got, or null to start over. Kept out of the phone's backups: an anchor means
   * nothing to another phone's health store. The system may delete it, which costs a full read.
   */
  place(reading: string): string | null;
  keepPlace(reading: string, anchor: string): void;
  /** Every weight this app saved, on any phone that shares this health store. */
  saved(): Promise<SavedWeight[]>;
  /** Saves a weight under `key`, replacing an older version saved under it. */
  save(weight: { key: string; version: number; at: number; kg: number }): Promise<void>;
  /** Deletes weights this app saved. */
  remove(uuids: readonly string[]): Promise<void>;
}

export interface HealthChanges {
  weights: HealthWeight[];
  /** The UUIDs of deleted weights, whoever had saved them. */
  deleted: string[];
  anchor: string;
  more: boolean;
}

export interface HealthWeight {
  uuid: string;
  at: number;
  kg: number;
  /** Saved by a Leve app, on this phone or another. */
  ours: boolean;
}

export interface SavedWeight {
  uuid: string;
  at: number;
  kg: number;
  key: string;
  version: number;
}
