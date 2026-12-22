// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** What a phone calls itself; shown in the device list. */
const MAX_DEVICE_NAME = 64;

/**
 * A phone chooses its own name, and people read it in a list or a terminal: control characters and
 * other invisible ones go, and it is cut by characters, not UTF-16 units.
 */
export function cleanDeviceName(name: string, fallback = "Phone"): string {
  const visible = name
    // Joiners stay: emoji sequences and many scripts need them, and they can't steer a terminal.
    .replace(/(?:[^\P{C}\u200c\u200d]|[\p{Zl}\p{Zp}])+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return [...visible].slice(0, MAX_DEVICE_NAME).join("").trim() || fallback;
}
