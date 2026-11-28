// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { MAX_REQUEST_BYTES } from "@leve/contract";
import { WRITTEN_REVISIONS_HEADER } from "../transport.ts";
import { type Authenticator, type AuthOutcome, authenticateBearer } from "./auth.ts";
import { HEVY_ROUTINE_PATH, hevyRoutineReply } from "./hevy-routine.ts";
import { errorReply, type Reply, type SyncService } from "./service.ts";

const MAX_BODY_BYTES = MAX_REQUEST_BYTES;

export interface SyncHttpOptions {
  service: SyncService;
  /**
   * Who a request acts as, usually `bearerAuthentication(authenticator)`. The sync layer doesn't
   * sign anyone in itself; this is the seam sign-in plugs into. Only a device principal syncs:
   * an agent (an MCP client) is refused here whatever its scopes.
   */
  authenticate(request: IncomingMessage): AuthOutcome | Promise<AuthOutcome>;
  /** Told about every unexpected failure, which the client only sees as `unavailable`. */
  onError?: (error: unknown, request: IncomingMessage) => void | Promise<void>;
  /**
   * Hevy's web key, for importing routines shared from Hevy (`POST /import/hevy-routine`).
   * Without it that endpoint answers that this server doesn't import from Hevy.
   */
  hevyWebKey?: string | undefined;
  /** Told why Hevy couldn't be read. */
  onHevyError?: (reason: string) => void;
  /** Test seam for the request to Hevy. */
  hevyFetch?: typeof fetch;
}

const ROUTES = {
  "/sync/hello": "hello",
  "/sync/push": "push",
  "/sync/pull": "pull",
} as const;

const TOO_LARGE = "request body too large";
/** An import request only names a routine. */
const MAX_IMPORT_BODY_BYTES = 4096;

async function readJson(request: IncomingMessage, limit = MAX_BODY_BYTES): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    // Keep reading without keeping it, so the client gets the answer instead of a reset.
    if (size <= limit) chunks.push(chunk as Buffer);
  }
  if (size > limit) throw new Error(TOO_LARGE);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** Signs requests in with the bearer token of their `Authorization` header. */
export function bearerAuthentication(
  authenticator: Authenticator,
  onError?: (error: unknown) => void,
): (request: IncomingMessage) => Promise<AuthOutcome> {
  return (request) => authenticateBearer(authenticator, request.headers.authorization, onError);
}

class AccessDenied extends Error {
  readonly code: "unauthorized" | "unavailable";
  constructor(code: AccessDenied["code"]) {
    super(code);
    this.code = code;
  }
}

async function device(options: SyncHttpOptions, request: IncomingMessage) {
  const outcome = await options.authenticate(request);
  if ("unavailable" in outcome) throw new AccessDenied("unavailable");
  if (!("principal" in outcome) || outcome.principal.client.kind !== "device") {
    throw new AccessDenied("unauthorized");
  }
  return outcome.principal;
}

/** The sync HTTP endpoints. It only parses, authenticates and routes; the service decides. */
export function createSyncHttpHandler(options: SyncHttpOptions): RequestListener {
  return async (request, response) => {
    const send = (reply: Reply<unknown>) => {
      response.writeHead(reply.status, {
        "content-type": "application/json",
        ...(reply.writtenRevisions
          ? {
              [WRITTEN_REVISIONS_HEADER]: reply.writtenRevisions,
              "access-control-expose-headers": WRITTEN_REVISIONS_HEADER,
            }
          : {}),
      });
      response.end(JSON.stringify(reply.body));
    };
    try {
      const path = (request.url ?? "").split("?")[0] as keyof typeof ROUTES;
      if ((path as string) === HEVY_ROUTINE_PATH && request.method === "POST") {
        await importHevyRoutine(options, request, response);
        return;
      }
      const route = ROUTES[path];
      if (!route || request.method !== "POST") {
        send(errorReply("invalid_request", "unknown endpoint"));
        return;
      }
      const principal = await device(options, request);
      // JSON only: a cross-site form can't send it without the browser asking first.
      const type = request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
      if (type !== "application/json") {
        send(errorReply("invalid_request", "send application/json"));
        return;
      }
      let body: unknown;
      try {
        body = await readJson(request);
      } catch (error) {
        send(errorReply("invalid_request", (error as Error).message.slice(0, 200)));
        return;
      }
      const recheck = async () => {
        const current = await device(options, request);
        if (current.account !== principal.account || current.client.id !== principal.client.id) {
          throw new AccessDenied("unauthorized");
        }
      };
      send(await options.service[route](principal.account, body, recheck));
    } catch (error) {
      if (error instanceof AccessDenied) {
        send(
          error.code === "unavailable"
            ? errorReply("unavailable", "sync is temporarily unavailable")
            : errorReply("unauthorized", "sign in again"),
        );
        return;
      }
      if ((error as Error)?.name === "AccountIdError") {
        send(errorReply("unauthorized", "sign in again"));
        return;
      }
      // Never leak internal errors; the account's data stays as the failed transaction left it.
      // A failing hook, even an async one, must not keep the client from getting its answer.
      Promise.resolve()
        .then(() => options.onError?.(error, request))
        .catch(() => {});
      send(errorReply("unavailable", "sync is temporarily unavailable"));
    }
  };
}

/** Reads a routine shared from Hevy for a signed-in device; see `hevyRoutineReply`. */
async function importHevyRoutine(
  options: SyncHttpOptions,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const send = (reply: { status: number; body: unknown }) => {
    response.writeHead(reply.status, { "content-type": "application/json" });
    response.end(JSON.stringify(reply.body));
  };
  const outcome = await options.authenticate(request);
  let body: unknown = null;
  if ("principal" in outcome) {
    const type = request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
    if (type !== "application/json") {
      request.resume();
      send(errorReply("invalid_request", "send application/json"));
      return;
    }
    try {
      body = await readJson(request, MAX_IMPORT_BODY_BYTES);
    } catch (error) {
      send(errorReply("invalid_request", (error as Error).message.slice(0, 200)));
      return;
    }
  } else {
    request.resume();
  }
  send(
    await hevyRoutineReply(outcome, body, {
      apiKey: options.hevyWebKey,
      ...(options.hevyFetch ? { fetch: options.hevyFetch } : {}),
      ...(options.onHevyError ? { onError: options.onHevyError } : {}),
    }),
  );
}
