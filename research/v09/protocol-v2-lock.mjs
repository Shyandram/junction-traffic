// v0.9 Task 22: lock protocol v2. Reads the draft (research/v09/protocol-v2.json), fills the four hash fields, sets status
// "locked" and writes research/fixtures/g15/protocol-v2.json plus protocol-v2.lock.json. It writes only those two paths, refuses to
// overwrite an existing lock and never touches the v1 ledger, the v1 protocol or the v2 ledger (it only hashes them).
//   node research/v09/protocol-v2-lock.mjs            (dry run: prints the hashes)
//   node research/v09/protocol-v2-lock.mjs --write    (writes the two files)
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { LEDGER_PATH } from "../../parity/ledger.mjs";
import { LEDGER_V2_PATH } from "../../parity/ledger-v2.mjs";
import { PROTOCOL_PATH, deltasSha256 } from "../../parity/protocol.mjs";
import { LOCK_V2_PATH, PROTOCOL_V2_DRAFT_PATH, PROTOCOL_V2_PATH, validateProtocolV2Document } from "../../parity/protocol-v2.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

/** Pure: the locked document and the lock for a draft and the bytes of the three inherited files. */
export function lockProtocolV2({ draft, v1ProtocolBytes, ledgerBytes, ledgerV2Bytes }) {
  validateProtocolV2Document(draft);
  const v1 = JSON.parse(v1ProtocolBytes.toString("utf8"));
  const doc = structuredClone(draft);
  doc.status = "locked";
  doc.data_ledger_sha256 = sha256(ledgerBytes);
  doc.data_ledger_v2_sha256 = sha256(ledgerV2Bytes);
  doc.inherits.v1_protocol_sha256 = sha256(v1ProtocolBytes);
  doc.inherits.v1_deltas_sha256 = deltasSha256(v1.deltas);
  validateProtocolV2Document(doc, { locked: true });
  const text = `${JSON.stringify(doc, null, 2)}\n`;
  const lock = {
    protocol_sha256: sha256(Buffer.from(text)),
    data_ledger_sha256: doc.data_ledger_sha256,
    data_ledger_v2_sha256: doc.data_ledger_v2_sha256,
    v1_protocol_sha256: doc.inherits.v1_protocol_sha256,
  };
  return { text, lock: `${JSON.stringify(lock, null, 2)}\n` };
}

function main(argv) {
  const out = lockProtocolV2({
    draft: JSON.parse(readFileSync(PROTOCOL_V2_DRAFT_PATH, "utf8")),
    v1ProtocolBytes: readFileSync(PROTOCOL_PATH),
    ledgerBytes: readFileSync(LEDGER_PATH),
    ledgerV2Bytes: readFileSync(LEDGER_V2_PATH),
  });
  console.log(out.lock);
  if (!argv.includes("--write")) return 0;
  if (existsSync(LOCK_V2_PATH) || existsSync(PROTOCOL_V2_PATH)) {
    console.error("protocol v2 is already locked; refusing to overwrite");
    return 1;
  }
  writeFileSync(PROTOCOL_V2_PATH, out.text);
  writeFileSync(LOCK_V2_PATH, out.lock);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
