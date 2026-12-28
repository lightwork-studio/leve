/** Browsers send no problem reports (src/diagnostics/sentry.ts), so they never pick a picture. */
export async function pickScreenshot(): Promise<Uint8Array | null> {
  return null;
}
