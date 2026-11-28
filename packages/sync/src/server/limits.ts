// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { QuotaLimit } from "@leve/contract";

/*
 * Limits on what one account can cost a server. The write service enforces the account quotas
 * inside each write's transaction; the MCP endpoint takes its writes through a rate window. Hosts
 * choose them: the managed server sets HOSTED_LIMITS, a self-hosted server none unless its operator
 * asks.
 */

/** Account quotas. A missing limit isn't enforced. */
export interface AccountLimits {
  /** Bytes of content (UTF-8 JSON) the account's live records may hold together. */
  maxContentBytes?: number;
  /** How many live records the account may hold. */
  maxRecords?: number;
  /**
   * Deletion markers (of every kind) past which deleting an id the account never had stores no
   * marker; the deletion is still accepted (defaults to maxRecords). Nothing is refused for it, and
   * deleting a record the account has always stores its marker.
   */
  maxDeletionMarkers?: number;
}

/** The managed server's limits. */
export const HOSTED_LIMITS = {
  maxContentBytes: 100 * 1_000_000,
  maxRecords: 200_000,
  maxDeletionMarkers: 200_000,
  mcpWritesPerMinute: 30,
} as const;

/** A write would take the account past one of its quotas; nothing of that write was stored. */
export class QuotaExceededError extends Error {
  override name = "QuotaExceededError";
  readonly limit: QuotaLimit;
  /** How many submissions of the same call were decided before the refused one. */
  decided = 0;
  constructor(limit: QuotaLimit) {
    super(
      limit === "storage"
        ? "The account has reached its storage limit; delete records to make room"
        : "The account has reached its record limit; delete records to make room",
    );
    this.limit = limit;
  }
}

/** What an account holds: its live records, the bytes of their content, its deletion markers. */
export interface AccountUsage {
  records: number;
  bytes: number;
  markers: number;
}

/**
 * Counts calls per key in a sliding window of one minute, in memory. A host keeps one per process
 * (or per account object); a restart forgets the window, which only ever lets more through.
 */
export class RateWindow {
  readonly perMinute: number;
  readonly #now: () => number;
  readonly #calls = new Map<string, number[]>();

  constructor(perMinute: number, now: () => number = Date.now) {
    if (!Number.isInteger(perMinute) || perMinute < 1) throw new Error("perMinute must be ≥ 1");
    this.perMinute = perMinute;
    this.#now = now;
  }

  /** Counts a call for `key` if the window has room; otherwise says how long until it has. */
  take(key: string): { ok: true } | { ok: false; retryAfterSeconds: number } {
    const now = this.#now();
    const since = now - 60_000;
    const calls = (this.#calls.get(key) ?? []).filter((at) => at > since);
    if (calls.length >= this.perMinute) {
      this.#calls.set(key, calls);
      const oldest = calls[0] as number;
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((oldest - since) / 1000)) };
    }
    calls.push(now);
    this.#calls.set(key, calls);
    // Forget keys whose window has passed, so the map stays as small as the active accounts.
    if (this.#calls.size > 1000) {
      for (const [other, times] of this.#calls) {
        if (!times.some((at) => at > since)) this.#calls.delete(other);
      }
    }
    return { ok: true };
  }
}
