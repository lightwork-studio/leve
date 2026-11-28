/**
 * Consent to keep workouts on the build's own sync server. Workouts, notes and body measurements
 * can say something about a person's health, so they are health data under Article 9 GDPR: they go
 * to the server only once the person explicitly agreed (see the privacy policy). The answer is
 * kept with the account at Clerk, with when it was given, so every phone signed in to the account
 * knows it and it can be shown later. Deleting the account withdraws it.
 */

/** Where the answer is kept in the Clerk user's metadata. */
const KEY = "healthDataConsent";
/**
 * The wording agreed to. A change to what is stored or who stores it that the person couldn't
 * have expected raises this, and everyone is asked again.
 */
export const CONSENT_VERSION = 1;

/** The privacy policy the question links to. */
export const PRIVACY_POLICY_URL = "https://leve-dfa.pages.dev/privacy";

/** The part of Clerk's user that holds the answer. */
export interface ConsentHolder {
  unsafeMetadata: Record<string, unknown>;
  /** Fetches the user again from Clerk, so another phone's answer isn't overwritten. */
  reload(): Promise<ConsentHolder>;
  update(params: { unsafeMetadata: Record<string, unknown> }): Promise<unknown>;
}

/** Whether the account's owner agreed to the current wording. */
export function hasHealthDataConsent(metadata: Record<string, unknown> | undefined): boolean {
  const answer = metadata?.[KEY];
  if (typeof answer !== "object" || answer === null) return false;
  const { version } = answer as { version?: unknown };
  return typeof version === "number" && version >= CONSENT_VERSION;
}

/**
 * Keeps the person's agreement with their account. An agreement already on record (given on another
 * phone meanwhile) stays as it is, with when it was first given. Throws when Clerk can't be reached.
 */
export async function recordHealthDataConsent(
  user: ConsentHolder,
  now = new Date(),
): Promise<void> {
  const current = await user.reload();
  if (hasHealthDataConsent(current.unsafeMetadata)) return;
  // Clerk replaces the whole object, so whatever else is kept there stays.
  await current.update({
    unsafeMetadata: {
      ...current.unsafeMetadata,
      [KEY]: { version: CONSENT_VERSION, givenAt: now.toISOString() },
    },
  });
}
