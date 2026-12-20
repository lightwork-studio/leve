// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { HEVY_ROUTINE_PATH, type HevyRoutine, type HevyRoutineErrorCode } from "@leve/hevy";
import { fetchHevyRoutine } from "@leve/hevy/read";
import { runHevyCanary } from "./canary.ts";

/*
 * Reads routines people share from Hevy for the app to import: `GET /routine/<short id>` answers
 * Leve's copy of the routine. Anyone may ask, signed in or not, with any sync server or none: a
 * shared routine is already public on hevy.com. What this guards is the Hevy API key and Hevy
 * itself, so each address gets a few imports a minute, only Hevy's one endpoint is ever asked,
 * and nothing is kept.
 */

/** What the Worker needs from its environment (see env.d.ts). */
export type ImportEnv = Pick<Env, "HEVY_WEB_KEY" | "IMPORT_LIMIT">;

export interface ImportOptions {
  /** Test seam for the request to Hevy. */
  hevyFetch?: typeof fetch;
  log?: Pick<Console, "error">;
}

type ErrorCode = HevyRoutineErrorCode | "unknown_endpoint" | "method_not_allowed";

const STATUS: Record<ErrorCode, number> = {
  invalid_request: 400,
  unknown_endpoint: 404,
  method_not_allowed: 405,
  not_found: 404,
  unsupported: 422,
  too_many_requests: 429,
  unavailable: 503,
};

const reply = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extra,
    },
  });

const failure = (code: ErrorCode, message: string, extra?: Record<string, string>) =>
  reply(STATUS[code], { error: { code, message } }, extra);

/**
 * Whose imports a request counts towards: its IPv4 address, or for IPv6 the /64 network, which a
 * single host usually holds whole and could otherwise rotate through. Cloudflare sets
 * `cf-connecting-ip` itself, so a caller can't choose it.
 */
export function limitKey(address: string | null): string {
  if (!address) return "unknown";
  if (!address.includes(":")) return address;
  const [head = "", tail = ""] = address.toLowerCase().split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  // "::" stands for as many zero groups as the address leaves out.
  const groups = address.includes("::")
    ? [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back]
    : front;
  const network = groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "") || "0");
  return `${network.join(":")}::/64`;
}

export async function handleImport(
  request: Request,
  env: ImportEnv,
  options: ImportOptions = {},
): Promise<Response> {
  const log = options.log ?? console;
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith(HEVY_ROUTINE_PATH)) {
    return failure("unknown_endpoint", "unknown endpoint");
  }
  if (request.method !== "GET") {
    return failure("method_not_allowed", "use GET", { allow: "GET" });
  }
  // Counted before anything else, so a flood of bad ids is limited too.
  if (!env.IMPORT_LIMIT) {
    log.error("hevy import: the IMPORT_LIMIT rate limit isn't bound; refusing imports");
    return failure("unavailable", "Leve can't read routines from Hevy right now. Try again later.");
  }
  const { success } = await env.IMPORT_LIMIT.limit({
    key: limitKey(request.headers.get("cf-connecting-ip")),
  });
  if (!success) {
    return failure("too_many_requests", "That's a lot of imports at once. Wait a minute.", {
      "retry-after": "60",
    });
  }
  let shortId: string;
  try {
    shortId = decodeURIComponent(pathname.slice(HEVY_ROUTINE_PATH.length));
  } catch {
    return failure("invalid_request", "That isn't a Hevy routine link.");
  }
  // Pasted secrets often end in a newline.
  const apiKey = env.HEVY_WEB_KEY?.trim();
  if (!apiKey) {
    log.error("hevy import: importing from Hevy is off: set HEVY_WEB_KEY");
    return failure("unavailable", "Leve can't read routines from Hevy right now. Try again later.");
  }
  // fetchHevyRoutine checks the short id before asking Hevy anything.
  const result = await fetchHevyRoutine(shortId, {
    apiKey,
    onError: (reason) => log.error(`hevy import: ${reason}`),
    ...(options.hevyFetch ? { fetch: options.hevyFetch } : {}),
  });
  if (!result.ok) return failure(result.code, result.message);
  const body: { routine: HevyRoutine } = { routine: result.routine };
  return reply(200, body);
}

export default {
  fetch: (request, env) => handleImport(request, env),
  // The cron triggers in wrangler.jsonc: check that reading from Hevy still works.
  scheduled: async (_controller, env) => {
    await runHevyCanary(env);
  },
} satisfies ExportedHandler<Env>;
