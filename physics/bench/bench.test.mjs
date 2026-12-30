// Mechanics bench (physics/bench/README.md): the four physics check scripts and the development field cases, against
// the native core. Tolerances and expected statuses are locked in physics/bench/locks.mjs with their sources. A known
// failure is a `todo` test: it is reported with its reason and does not fail the run; if it starts passing, update the
// lock. Run with JUNCTION_NATIVE_CORE set to a built junction_core.node.
import assert from "node:assert/strict";
import test from "node:test";

import { compare, fieldCases, nativeLoaded, runCheckScript } from "./bench.mjs";
import { FIELD_LOCKS, SCRIPT_LOCKS } from "./locks.mjs";

test("the native core is loaded (gates use native results)", () => {
  assert.ok(nativeLoaded, "JUNCTION_NATIVE_CORE must point at a built junction_core.node");
});

async function lockedRows(t, results) {
  for (const row of results) {
    const where = typeof row.line === "number" ? `:${row.line}` : ` ${row.line}`;
    const name = `${row.label} [${row.layer}]`;
    if (row.status === "retired") {
      t.diagnostic(`${name}: limit retired, exceeds it: ${row.exceeds_retired_limit} ${JSON.stringify(row.value)}`);
    } else if (row.status === "no-data") {
      await t.test(name, { skip: row.detail }, () => {});
    } else if (row.expect === "known-fail" || row.expect === "unstable") {
      await t.test(name, { todo: `${row.expect}: ${row.reason}` }, () => assert.equal(row.status, "pass", `tolerance at${where}`));
    } else {
      await t.test(name, () => assert.equal(row.status, row.expect, `tolerance at${where}; ${row.detail ?? ""} ${JSON.stringify(row.value ?? "")}`));
    }
  }
}

for (const lock of SCRIPT_LOCKS) {
  test(lock.script, async t => {
    const run = runCheckScript(lock.script);
    assert.equal(run.sha256, lock.sha256, `${lock.script} changed since the lock: review its tolerances, then update locks.mjs`);
    const { results, extra } = compare(lock.checks, run.rows);
    assert.deepEqual(extra, [], "checks the lock does not list");
    await lockedRows(t, results);
  });
}

test("field cases (development rows only)", async t => {
  const { results, extra } = compare(FIELD_LOCKS, fieldCases());
  assert.deepEqual(extra, []);
  await lockedRows(t, results);
});
