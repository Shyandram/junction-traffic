// v0.6 T4: the wording of the core error state and of the unmapped list (pure functions; the DOM is covered by the browser smoke).
import assert from "node:assert/strict";
import test from "node:test";

import { CoreError } from "../sources/core-sandbox.js";
import { LEVEL_LABELS, describeCoreError, describeUnmapped } from "./core-notice.js";

const failed = (code, detail, extra) => ({ engine: "core", status: "error", error: new CoreError(code, detail, extra), unmapped: [] });

test("v06 the 501 and 503 replies each get their own explanation and never mention the JS sandbox as a way out", () => {
  const missing = describeCoreError(failed("not_available", "x", { status: 501 }));
  const gone = describeCoreError(failed("core_unavailable", "x", { status: 503 }));
  assert.match(missing.hint, /核心沙盒/u);
  assert.match(gone.hint, /JUNCTION_CORE_CLI/u);
  assert.notEqual(missing.hint, gone.hint);
  for (const info of [missing, gone]) {
    assert.ok(info.title && info.cause);
    assert.ok(!/JS|離線|靜態/u.test(`${info.title}${info.cause}${info.hint}`.replace("JUNCTION_CORE_CLI", "")));
  }
});

test("v06 a core that exited carries its stderr tail and exit code into the panel", () => {
  const info = describeCoreError(failed("core_exit", "bad map", { stderr_tail: "Invalid lane\n", exit_code: 2 }));
  assert.equal(info.tail, "Invalid lane\n");
  assert.equal(info.exitCode, 2);
});

test("v06 there is no error panel for a healthy source, a legacy source or no source", () => {
  assert.equal(describeCoreError(null), null);
  assert.equal(describeCoreError({ engine: "core", status: "playing", error: null }), null);
  assert.equal(describeCoreError({ status: "error", error: new CoreError("network") }), null);
});

test("v06 unmapped rows list blocked first and carry level label, key and reason", () => {
  const rows = describeUnmapped({ engine: "core", unmapped: [
    { key: "reaction", value: 1, level: "ignored", reason: "沒有反應時間" },
    { key: "vehicleDetail", value: "variant", level: "approximated", reason: "固定車體" },
    { key: "trafficControl", value: "flagger", level: "blocked", reason: "延後" }] });
  assert.deepEqual(rows.map(row => row.level), ["blocked", "approximated", "ignored"]);
  assert.equal(rows[0].label, LEVEL_LABELS.blocked);
  assert.equal(rows[0].reason, "延後");
  assert.deepEqual(describeUnmapped({ unmapped: [{ key: "a", level: "ignored", reason: "r" }] }), [], "legacy sources show none");
});
