// What the v1.0.0 accounts.db backup holds (capture.ts). These are test values, not real secrets.

export const CAPTURED_AT = "2026-11-10T18:05:00.000Z";

export const ALEX = { id: "4f9d2c6e-1b7a-4e3f-9c8d-2a1b3c4d5e6f", name: "Alex" };
export const SAM = { id: "8a7b6c5d-4e3f-4a1b-9c8d-7e6f5a4b3c2d", name: "Sam" };

export const ALEX_PHONE = {
  id: "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
  name: "Alex's iPhone",
  token: "v1-phone-token-0000000000000000000000000000",
};
export const ALEX_IPAD = {
  id: "d2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f6a",
  name: "Alex's iPad",
  token: "v1-ipad-token-00000000000000000000000000000",
};
/** Sam's pairing code, made at the end of the capture and never used. */
export const SAM_CODE = "v1-sam-code-000000000";

/** The codes and tokens Accounts asks for during the capture, in order, with their byte lengths. */
export function secrets(): { bytes: number; text: string }[] {
  return [
    { bytes: 16, text: "v1-phone-code-0000000" },
    { bytes: 32, text: ALEX_PHONE.token },
    { bytes: 16, text: "v1-ipad-code-00000000" },
    { bytes: 32, text: ALEX_IPAD.token },
    { bytes: 16, text: SAM_CODE },
  ];
}
