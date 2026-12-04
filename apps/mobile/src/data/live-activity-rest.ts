export interface LiveActivityRest {
  start: number;
  end: number;
}

export function readLiveActivityRest(_key: string): LiveActivityRest | null {
  return null;
}

/** The reps adjustment the Live Activity's −1 and +1 left on the set with this ticket digest. */
export function readLiveActivityReps(_digest: string): number | null {
  return null;
}

/** Forgets the Live Activity's reps adjustment for the set with this ticket digest. */
export function clearLiveActivityReps(_digest: string): void {}
