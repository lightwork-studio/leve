/**
 * Records a Hevy import creates have ids derived from the file or link, so importing it again, here or on
 * another phone, finds them. Every such id starts with this.
 */
export const HEVY_ID_PREFIX = "hevy:";
/** Workout ids add the CSV's wall-clock start minute and its occurrence within the file. */
export const HEVY_WORKOUT_ID_PREFIX = `${HEVY_ID_PREFIX}workout:`;
/** Custom exercise ids add a hash of the exercise's normalised name. */
export const HEVY_EXERCISE_ID_PREFIX = `${HEVY_ID_PREFIX}exercise:`;
/**
 * Routine ids add the short id of the Hevy link the routine was shared with; its exercises and
 * target sets have ids from their position.
 */
export const HEVY_ROUTINE_ID_PREFIX = `${HEVY_ID_PREFIX}routine:`;

/**
 * Bodyweight readings that came from the phone's health store have ids made from the sample's own
 * UUID there, so reading the store again finds them.
 */
export const HEALTH_ID_PREFIX = "health:";

/**
 * Bodyweight readings an agent records over MCP have ids starting with this, so phones can tell them
 * from the ones typed on another phone, which that phone saves to its health store itself. Not an
 * import: nothing else creates the same record again.
 */
export const AGENT_ID_PREFIX = "agent:";

/** Every prefix of an id an import derived from its source rather than made up. */
export const IMPORT_ID_PREFIXES = [HEVY_ID_PREFIX, HEALTH_ID_PREFIX] as const;

/** Whether an import created the record: the same import elsewhere creates it under the same id. */
export const isImportedId = (id: string): boolean =>
  IMPORT_ID_PREFIXES.some((prefix) => id.startsWith(prefix));
