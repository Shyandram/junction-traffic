// G31: a sandbox run is bitwise identical across JavaScript runtimes. ECMAScript leaves Math.pow's last bit to the
// implementation, and V8 12.4 (Node 22) and V8 13.6 (Node 24) differ there (e.g. Math.pow(x, 4) for about one input in
// ten), which moved the pinned T1 stress contacts when the suite ran under Node 22. The simulation path therefore must
// not call Math.pow: this test perturbs its every non-zero result by one ulp and requires the identical trace.
// The ** operator does not go through Math.pow and is not covered here; the sandbox uses it only with exponent 2.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { DT, SandboxWorld } from "./engine.js";
import { SCENARIOS, settingsFor } from "./scenarios.js";

const SCENE = SCENARIOS.find(item => item.id === "obstacle");

// Hash of every event and every agent's state per step, flagger at 1200/1200 veh/h (the T1 stress setting).
function traceHash(seconds) {
  const w = new SandboxWorld(SCENE, settingsFor(SCENE, { seed: 1, maxFrames: 0, eastRate: 1200, westRate: 1200, fidelity: "detailed",
    trafficControl: "flagger" }));
  const hash = createHash("sha256");
  for (let i = 0; i < seconds / DT; i++) {
    const { events } = w.step({ observe: false });
    hash.update(JSON.stringify(events));
    for (const a of w.agents.values()) hash.update(JSON.stringify([a.id, a.s, a.v, a.d, a.x, a.y, a.yaw, a.vx, a.vy, a.state]));
  }
  return hash.digest("hex");
}

// The next double away from zero (one ulp).
function ulpAway(x) {
  if (x === 0 || !Number.isFinite(x)) return x;
  const f = new Float64Array([x]), bits = new BigUint64Array(f.buffer);
  bits[0] += 1n;
  return f[0];
}

test("sandbox trace does not depend on the runtime's Math.pow rounding", () => {
  const reference = traceHash(60);
  const pow = Math.pow;
  Math.pow = (base, exponent) => ulpAway(pow(base, exponent));
  let perturbed;
  try { perturbed = traceHash(60); } finally { Math.pow = pow; }
  assert.equal(perturbed, reference);
});
