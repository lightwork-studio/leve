// The set the Live Activity logged last, until the workout screen has asked about its reps in
// reserve. A set logged in the app is asked about at once; one logged from the Lock Screen is
// asked about when Leve next shows the workout, if its rest is still running. Only the set's ID is
// kept, in memory, so a relaunched Leve doesn't ask.

let pending: string | null = null;

/** Logs a set from the Live Activity through `log`, and notes it when the log succeeds. */
export function logFromActivity(setId: string, log: () => boolean): boolean {
  // Noted first: a screen that redraws while the set is written already finds it.
  pending = setId;
  let logged = false;
  try {
    logged = log();
    return logged;
  } finally {
    if (!logged && pending === setId) pending = null;
  }
}

/** The set the Live Activity logged since this was last read, if any. Reading it forgets it. */
export function takeActivityLoggedSet(): string | null {
  const setId = pending;
  pending = null;
  return setId;
}
