import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeSqliteEngine } from "@leve/storage/node";
import { Accounts } from "../../../src/accounts.ts";
import { ALEX, ALEX_IPAD, ALEX_PHONE, CAPTURED_AT, SAM, SAM_CODE, secrets } from "./values.ts";

// Captures the self-hosted server's accounts.db with the v1.0.0 code before the first release
// that keeps real data. Tests open the checked-in file, so later changes to Accounts can't change
// the input. Ids, codes and tokens are fixed so the capture is byte-for-byte repeatable and the
// tests can sign in with the tokens.
const manifest = JSON.parse(
  readFileSync(new URL("../../../../../frozen-paths.json", import.meta.url), "utf8"),
) as { shipped: string[] };
if (manifest.shipped.includes("1.0")) throw new Error("The 1.0 baseline has shipped");

const engine = createNodeSqliteEngine();
const directory = mkdtempSync(join(tmpdir(), "leve-v1-accounts-"));
try {
  let time = Date.parse(CAPTURED_AT);
  const ids = [ALEX.id, SAM.id, ALEX_PHONE.id, ALEX_IPAD.id];
  const values = secrets();
  const accounts = Accounts.open({
    engine,
    path: join(directory, "accounts.db"),
    wal: true,
    now: () => new Date(time),
    randomId: () => {
      const id = ids.shift();
      if (!id) throw new Error("capture: ran out of ids");
      return id;
    },
    randomSecret: (bytes) => {
      const value = values.shift();
      if (value?.bytes !== bytes) throw new Error(`capture: no ${bytes}-byte secret left`);
      return value.text;
    },
  });
  try {
    accounts.addAccount(ALEX.name);
    accounts.addAccount(SAM.name);
    // Two paired devices, one of them used again later, and a pairing code nobody used yet.
    for (const device of [ALEX_PHONE, ALEX_IPAD]) {
      const { code } = accounts.createPairing(ALEX.name);
      if (!accounts.pair(code, device.name)) throw new Error("capture: pairing failed");
      time += 60_000;
    }
    time += 3 * 60 * 60_000;
    if (!accounts.deviceForToken(ALEX_PHONE.token)) throw new Error("capture: token refused");
    if (accounts.createPairing(SAM.name).code !== SAM_CODE) throw new Error("capture: code");
    await engine.backup(accounts.db, join(directory, "accounts.sqlite"));
  } finally {
    accounts.close();
  }
  copyFileSync(join(directory, "accounts.sqlite"), new URL("accounts.sqlite", import.meta.url));
} finally {
  rmSync(directory, { recursive: true, force: true });
}
