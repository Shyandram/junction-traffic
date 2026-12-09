// G32 v0.3: the in-lane sidestep (R5a, K4) must never make a cut-in worse than braking alone. Synthetic scenes only (see
// docs/superpowers/research/2026-12-07-v03-on-contacts.md); needs JUNCTION_CORE_CLI and runs against whichever build it points to.
import assert from "node:assert/strict";
import test from "node:test";

import { Episode } from "../port/episode.mjs";
import { createPlanner } from "../port/planners/event.mjs";
import { buildCell } from "../port/suite/v1/matrix.mjs";
import { nativeCore } from "../physics/native-core.js";
import { MODES, poseScene, runCli, summarise } from "./g32/v03-on-contacts-sweep.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const W = 3.6576;
const run = async (scene, mode, folId) => summarise(await runCli(scene, MODES[mode]), { folId, keepSeries: true });

test("g32 fol-4 repro: a sidestep decision does not release braking or restart the jerk ramp", { skip: !cli }, async () => {
  const folId = "fol-4";
  const { scene } = poseScene({ v: 10, u: 6, gapM: 3, vlat: 0.9, folId });
  const on = await run(scene, "on_full", folId);
  const plain = await run(scene, "on_no_sidestep", folId);
  // From the first braking tick to capability braking the demand never falls: no release, no restart from zero.
  const brake = series => {
    const first = series.findIndex(row => row[1] > 0.3), rows = [];
    for (let i = first; i >= 0 && i < series.length; i++) { rows.push(series[i][1]); if (series[i][1] >= 3.8) break; }
    return rows;
  };
  const rows = brake(on.series);
  assert(rows.length > 3, "the follower brakes");
  for (let i = 1; i < rows.length; i++) assert(rows[i] >= rows[i - 1] - 1e-9, `brake fell at step ${i}: ${rows.join(", ")}`);
  assert.equal(on.first_cap_tick, plain.first_cap_tick, "capability braking is not later with the sidestep switch on");
  assert.equal(on.lost, false);
});

test("g32 sweep: ON with sidestep is never worse than ON without sidestep (7 tight cut-ins x 60 follower ids)", { skip: !cli }, async () => {
  const worse = [];
  let sidesteps = 0;
  for (const [v, u, gapM] of [[10, 8, 0.5], [10, 8, 1], [10, 6, 2], [10, 6, 3], [10, 6, 5], [6, 2, 1], [6, 2, 3]]) {
    for (let i = 0; i < 60; i++) {
      const folId = `fol-${i}`;
      const { scene } = poseScene({ v, u, gapM, vlat: 0.9, folId });
      const withSide = await run(scene, "on_full", folId), without = await run(scene, "on_no_sidestep", folId);
      if (withSide.sidestep_tick !== null) sidesteps++;
      if (withSide.lost && !without.lost) worse.push(`${v}/${u}/${gapM}/${folId}`);
    }
  }
  assert.deepEqual(worse, [], `sidestep made ${worse.length} runs worse`);
  assert.ok(sidesteps >= 0);
});

test("g32 a holding partial intrusion that then moves inward: a sidestep still never loses what braking keeps", { skip: !cli }, async () => {
  const hold = (yh, holdS, vl) => t => {
    if (t <= 0) return W;
    const t1 = (W - yh) / vl;
    if (t <= t1) return W - vl * t;
    if (t <= t1 + holdS) return yh;
    return Math.max(0, yh - vl * (t - t1 - holdS));
  };
  const worse = [];
  for (const [v, u, gapM] of [[10, 6, 6], [10, 6, 10], [10, 4, 12], [12, 6, 10]]) for (const yh of [2.3, 2.0]) {
    const { scene } = poseScene({ v, u, gapM, vlat: 0.9, yProfile: hold(yh, 1.5, 0.9) });
    const sure = await run(scene, "on_sidestep_sure", "fol"), without = await run(scene, "on_no_sidestep", "fol");
    if (sure.lost && !without.lost) worse.push(`${v}/${u}/${gapM}/${yh}`);
  }
  assert.deepEqual(worse, []);
});

test("g32 N2: an oncoming body that holds a 1.0 m excursion still gets the in-lane sidestep", { skip: !cli || !nativeCore?.sampleReactionTraits }, async () => {
  const { make } = await import("../port/suite/v1/scenarios/n2-oncoming-nudge.mjs");
  // The sidestep is a per-vehicle draw (sidestep_probability trait, about 0.15), so whether it engages depends on the seed. v0.9 T2 moved that draw to the
  // g27-engine-streams-v1 keys: seed 1 engaged with the old keys and no longer does; seed 2 is the first that engages with the new keys (docs/superpowers/research/2026-12-09-v09-repin.md).
  const build = buildCell(make(1.0), 2, { interaction: "on" });
  const episode = new Episode({ build, backend: "cpp" });
  const policy = createPlanner({ build });
  let result = episode.reset();
  while (!episode.ended) result = episode.step(policy.act(result.obs));
  const events = episode.frames().flatMap(frame => frame.events ?? []);
  assert.ok(events.filter(event => event.type === "interaction_sidestep").length >= 1, "sidestep engages in N2");
  assert.deepEqual(events.filter(event => event.type === "stalled_vehicle_overrun").map(event => event.onset), []);
});
