// C++ core parity for STOP and flashing-red compliance (the `package-stop-compliance` catalog case).
// The JS world (research/corridor-world.mjs, research/corridor-stop-controls.mjs) draws each driver's rolling willingness from the
// G27 engine stream and emits `stop_sign_violation` when a willing driver crosses the line at rolling speed. The C++ core must
// reach the same decision for the same driver and emit the same event with the fields the studio reads (studio/js/sources/common.js).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { createStopComplianceScenario } from "./corridor-stop-compliance-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

const cli = process.env.JUNCTION_CORE_CLI;

function jsEvents(name) {
  const world = new CorridorWorld();
  world.reset(createStopComplianceScenario(name));
  const events = [];
  let frame;
  do {
    frame = world.step();
    events.push(...frame.events);
  } while (!frame.done);
  return events;
}

async function cppEvents(t, name, manifestEdit) {
  const temp = await mkdtemp(join(tmpdir(), "junction-stop-violation-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dir = join(temp, "pkg");
  const path = await writeCorridorPackage(createStopComplianceScenario(name), dir);
  if (manifestEdit) {
    const manifest = JSON.parse(await readFile(path, "utf8"));
    manifestEdit(manifest);
    await writeFile(path, JSON.stringify(manifest));
  }
  const run = spawnSync(cli, [dir], { encoding: "utf8", maxBuffer: 256 << 20 });
  assert.equal(run.status, 0, run.error?.message ?? run.stderr);
  return run.stdout.trim().split("\n").map(line => JSON.parse(line))
    .filter(row => row.type === "frame").flatMap(row => row.events);
}

const ofType = (events, type) => events.filter(event => event.type === type);
const decisions = events => ofType(events, "stop_sign_compliance_decision").map(event => `${event.agent_id}:${event.decision}`);

for (const name of ["signed-mixed", "flashing-mixed"]) {
  test(`${name}: the C++ core draws the JS rolling decisions and emits stop_sign_violation`, { skip: !cli && "Set JUNCTION_CORE_CLI to the built CLI" }, async t => {
    const js = jsEvents(name);
    const cpp = await cppEvents(t, name);
    assert.deepEqual(decisions(cpp), decisions(js));
    const violations = ofType(cpp, "stop_sign_violation");
    assert(violations.length > 0, "no stop_sign_violation on the C++ core");
    // The same drivers cross at rolling speed in both cores (a crossing is a rolling pass).
    assert.deepEqual(violations.map(event => event.agent_id), ofType(js, "stop_sign_violation").map(event => event.agent_id));
    const rolling = new Set(ofType(cpp, "stop_sign_compliance_decision").filter(event => event.decision === "rolling_stop").map(event => event.agent_id));
    for (const event of violations) {
      assert(rolling.has(event.agent_id), `${event.agent_id} violated without a rolling decision`);
      assert.equal(event.movement_id, "south-to-north");
      assert.equal(event.stop_line_id, "minor-line");
      assert.equal(event.agent_type, Number(event.agent_id.split("-")[1]) % 2 ? "motorcycle" : "car"); // createStopComplianceScenario alternates the types
      assert(Number.isFinite(event.speed_mps) && event.speed_mps > 0 && event.speed_mps <= 1.5 + 1e-6, `speed ${event.speed_mps}`);
      if (name === "flashing-mixed") {
        assert.equal(event.signal_group_id, "minor-signal");
        assert.equal(event.stop_control_id, "flashing-red:south-to-north");
      } else {
        assert.equal(event.stop_control_id, "minor-stop");
        assert.equal(event.signal_group_id, undefined);
      }
    }
    // Signed STOP: each violation is also a stop_sign_pass marked entry_source "rolling_stop", as in the JS core
    // (corridor-world.mjs:1546). The C++ core does not yet report stop_sign_pass for a flashing-red line.
    if (name === "signed-mixed") {
      const marked = new Set(ofType(cpp, "stop_sign_pass").filter(event => event.entry_source === "rolling_stop").map(event => event.agent_id));
      assert.deepEqual([...marked].sort(), violations.map(event => event.agent_id).sort());
    }
    assert.deepEqual(ofType(cpp, "stop_sign_rolling_pass"), []);
  });
}

test("a driver whose rolling probability is zero never violates on the C++ core", { skip: !cli && "Set JUNCTION_CORE_CLI to the built CLI" }, async t => {
  const cpp = await cppEvents(t, "signed-mixed", manifest => {
    manifest.closed_loop.stop_compliance.rolling_willingness_by_type = { car: 0, motorcycle: 0 };
  });
  assert.deepEqual(ofType(cpp, "stop_sign_violation"), []);
  assert(decisions(cpp).every(row => row.endsWith(":full_stop")));
});

test("behaviour_legacy pre-g27 draws the legacy SHA-256 fraction, as the JS core does", { skip: !cli && "Set JUNCTION_CORE_CLI to the built CLI" }, async t => {
  const legacy = manifest => { manifest.closed_loop.behaviour_legacy = "pre-g27"; };
  const world = new CorridorWorld();
  const scenario = createStopComplianceScenario("signed-mixed");
  scenario.manifest.closed_loop.behaviour_legacy = "pre-g27";
  world.reset(scenario);
  const js = [];
  let frame;
  do { frame = world.step(); js.push(...frame.events); } while (!frame.done);
  const cpp = await cppEvents(t, "signed-mixed", legacy);
  assert.deepEqual(decisions(cpp), decisions(js));
});
