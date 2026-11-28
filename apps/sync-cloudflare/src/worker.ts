// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { runHevyCanary } from "./canary.ts";
import { handleRequest } from "./gate.ts";

export { AccountObject, RestoreMarker } from "./account-object.ts";

export default {
  fetch: (request, env) => handleRequest(request, env),
  // The cron triggers in wrangler.jsonc: check that importing from Hevy still works.
  scheduled: async (_controller, env) => {
    await runHevyCanary(env);
  },
} satisfies ExportedHandler<Env>;
