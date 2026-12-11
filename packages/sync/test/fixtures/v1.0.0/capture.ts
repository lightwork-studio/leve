import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openStorage } from "@leve/storage";
import { createNodeSqliteEngine } from "@leve/storage/node";
import { accountDatabasePath, ServerStorage, serverStorageDefinition } from "@leve/storage/server";
import { SyncService } from "../../../src/server/index.ts";
import {
  ACCOUNT,
  ALREADY_APPLIED,
  APP,
  afterRestore,
  beforeSnapshot,
  CAPTURED_AT,
  examplePush,
  FIRST_LINEAGE,
  LOST_REPLY,
  MCP_AUTHOR,
  MCP_CREATE,
  MCP_PATCH,
  RESTORED_LINEAGE,
  rolledBack,
  SERVER_APP,
} from "./values.ts";

// Captures an account database the way the v1.0.0 self-hosted server writes it: through the sync
// service, from phone requests. It holds every 1.0 kind, an update, a deletion with its
// descendants, and a restore from an earlier backup followed by more writes: a resend the server
// answers without writing, two MCP writes by an assistant, and an upload the phone never heard
// back about (LOST_REPLY). Tests open the checked-in file, so later changes to
// the writers can't change the input. The clock and lineage ids are fixed, so the capture is
// byte-for-byte repeatable.
const manifest = JSON.parse(
  readFileSync(new URL("../../../../../frozen-paths.json", import.meta.url), "utf8"),
) as { shipped: string[] };
if (manifest.shipped.includes("1.0")) throw new Error("The 1.0 baseline has shipped");

const engine = createNodeSqliteEngine();
const directory = mkdtempSync(join(tmpdir(), "leve-v1-server-"));
let time = Date.parse(CAPTURED_AT);
const now = () => {
  time += 1000;
  return new Date(time);
};

async function accepted(service: SyncService, body: unknown): Promise<void> {
  const reply = await service.push(ACCOUNT, body);
  const results = (reply.body as { results?: { status: string }[] }).results ?? [];
  const refused = results.filter((result) => result.status !== "accepted");
  if (reply.status !== 200 || refused.length > 0) {
    throw new Error(`capture: push refused: ${JSON.stringify(reply.body)}`);
  }
}

try {
  // The account database a new account gets, with a fixed lineage instead of a random one.
  const path = accountDatabasePath(directory, ACCOUNT);
  mkdirSync(dirname(path), { recursive: true });
  const created = await openStorage({
    engine,
    path,
    definition: serverStorageDefinition(),
    appVersion: SERVER_APP,
    randomId: () => FIRST_LINEAGE,
  });
  created.db.close();

  const storage = new ServerStorage({ engine, directory, appVersion: SERVER_APP });
  const service = new SyncService({ storage, now, randomId: () => "unused-lineage" });
  try {
    await service.hello(ACCOUNT, { releases: ["1.0"], app: APP });
    await accepted(service, { release: "1.0", lineage: FIRST_LINEAGE, submissions: examplePush });
    await accepted(service, {
      release: "1.0",
      lineage: FIRST_LINEAGE,
      submissions: beforeSnapshot,
    });

    // The operator's backup, then writes the restore below rolls back.
    const backup = join(directory, "backup.sqlite");
    await engine.backup((await storage.account(ACCOUNT)).db, backup);
    await accepted(service, { release: "1.0", lineage: FIRST_LINEAGE, submissions: rolledBack });
    await storage.restoreAccount(ACCOUNT, backup, { randomId: () => RESTORED_LINEAGE, now });

    // The phone sees the new lineage and keeps syncing. Its last upload went through, but the
    // reply never reached it, so it will send LOST_REPLY again.
    await service.hello(ACCOUNT, { releases: ["1.0"], app: APP });
    await accepted(service, {
      release: "1.0",
      lineage: RESTORED_LINEAGE,
      submissions: afterRestore,
    });
    await accepted(service, {
      release: "1.0",
      lineage: RESTORED_LINEAGE,
      submissions: [ALREADY_APPLIED],
    });
    // An AI assistant adds a comment and unpins the note over MCP.
    const mcp = [
      ...(await service.submit(ACCOUNT, "1.0", [MCP_CREATE], {
        lineage: RESTORED_LINEAGE,
        agent: { name: MCP_AUTHOR },
      })),
      ...(await service.submit(ACCOUNT, "1.0", [MCP_PATCH], {
        lineage: RESTORED_LINEAGE,
        patch: true,
        agent: {},
      })),
    ];
    if (mcp.some((result) => result.status !== "accepted")) {
      throw new Error(`capture: MCP write refused: ${JSON.stringify(mcp)}`);
    }
    await accepted(service, {
      release: "1.0",
      lineage: RESTORED_LINEAGE,
      submissions: [LOST_REPLY],
    });
    await engine.backup((await storage.account(ACCOUNT)).db, join(directory, "server.sqlite"));
  } finally {
    await storage.close();
  }
  copyFileSync(join(directory, "server.sqlite"), new URL("server.sqlite", import.meta.url));
} finally {
  rmSync(directory, { recursive: true, force: true });
}
