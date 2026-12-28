/**
 * Browsers (the landing page demo, branch previews) send no reports: Sentry runs only on phones
 * (sentry.native.ts), and this file keeps its SDK out of the web bundle.
 */
export const reportsEnabled = false;

export function noteScreen(_route: string) {}

export interface ProblemReport {
  message: string;
  email?: string;
  screenshot?: Uint8Array;
}

export function sendProblemReport(_report: ProblemReport) {
  return false;
}
