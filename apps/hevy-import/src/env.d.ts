// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The Worker's bindings, as declared in wrangler.jsonc, and its secrets.
interface Env {
  /** Hevy's web key (the `x-api-key` hevy.com's own pages send). Without it imports are off. */
  HEVY_WEB_KEY?: string;
  /** The short id of a shared Hevy routine the scheduled check reads. */
  HEVY_CANARY_ROUTINE?: string;
  /** Imports allowed per address (see wrangler.jsonc). */
  IMPORT_LIMIT?: RateLimit;
}
