// Freeze record (v0.5 Task 4a): a manifest fixed at a time, plus a counter that keeps the test split to one baseline run (spec §6.2).
export const FREEZE_SCHEMA = "junction-bench-freeze-v1";

export class BenchFreezeError extends Error {
  constructor(code, message) { super(message); this.name = "BenchFreezeError"; this.code = code; }
}

const refuse = freeze => new BenchFreezeError("test_split_already_run",
  `the test split of manifest ${freeze.manifest_content_sha256} (frozen ${freeze.frozen_at}) already has ${freeze.test_run_count} baseline run(s); it must not produce baseline results again`);

// previous: an earlier freeze record. Freezing a test-split manifest on top of a freeze whose test split already ran is refused.
export function freezeManifest(manifest, { frozen_at: frozenAt, note = null, previous = null } = {}) {
  if (manifest?.schema !== "junction-bench-manifest-v1") throw new TypeError("freezeManifest needs a junction-bench-manifest-v1 manifest");
  if (typeof frozenAt !== "string" || Number.isNaN(Date.parse(frozenAt))) throw new TypeError("frozen_at must be an ISO time string");
  if (manifest.split === "test" && previous?.manifest?.split === "test" && previous.test_run_count >= 1) throw refuse(previous);
  return { schema: FREEZE_SCHEMA, frozen_at: frozenAt, note, manifest_content_sha256: manifest.content_sha256, manifest, test_run_count: 0 };
}

// A new record with one more baseline run counted; the test split allows exactly one.
export function recordBaselineRun(freeze, { ran_at: ranAt = null } = {}) {
  if (freeze?.schema !== FREEZE_SCHEMA) throw new TypeError("recordBaselineRun needs a junction-bench-freeze-v1 record");
  if (freeze.manifest.split === "test" && freeze.test_run_count >= 1) throw refuse(freeze);
  return { ...freeze, test_run_count: freeze.test_run_count + 1, last_baseline_run_at: ranAt };
}
