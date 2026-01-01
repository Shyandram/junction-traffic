// Where G15 reads AMIT clips from: the release, the through movement and the ledger-listed trajectory prefix.
import { join, resolve } from "node:path";

import { ROOT } from "./ledger.mjs";

export const CHANNELS_PATH = join(ROOT, "research/fixtures/g15/channels.json");
// G15 Task 15 fix round 1: the start rule's per-site standing-jitter amplitude (parity/cli.mjs jitter) and the pin of the
// field runs' start rows (parity/cli.mjs pin-starts). Neither is part of the protocol lock.
export const STANDING_JITTER_PATH = join(ROOT, "research/fixtures/g15/standing-jitter.json");
export const STARTS_PIN_PATH = join(ROOT, "research/fixtures/g15/starts-pin.json");
export const FIELD_PROBES_PATH = join(ROOT, "research/fixtures/g15/field-probes.json");
// AMIT-SI release 4.3 and the A:C through movement: docs/engine-field-validation-results.md:188 (lock) and :203 (command).
export const AMIT_RELEASE = "4.3";
export const AMIT_MOVEMENT = { approach: "A", exit: "C" };

/** The clip's trajectory prefix, taken from the ledger's `<clip>_TRJ.csv` path so every read is of a locked file. */
export function trajectoryPrefix(dataset, clip) {
  const file = dataset.files.find(f => f.path.endsWith(`/${clip}_TRJ.csv`));
  if (!file) throw new Error(`G15 ledger: ${dataset.id} lists no ${clip}_TRJ.csv`);
  return resolve(ROOT, file.path.slice(0, -"_TRJ.csv".length));
}
