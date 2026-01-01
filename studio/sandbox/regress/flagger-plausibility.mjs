// flagger-plausibility.mjs <root> <seed> <vph> [secs=3600] [--settings <json>]
// G19 Task 10 Step 3 (spec §9 合理性報告, not a gate): the obstacle scene under the automatic flagger
// (trafficControl "flagger", fidelity "detailed"), both directions at <vph>, for <secs>. Prints one JSON line with the
// director's metrics() (hold_mean_s, hold_max_s, queue_mean, queue_max, platoon_mean, delay_mean_s, ...; the TTI
// 0-6407-1 Table 21 p.63 definitions, directors.js watch()) and, sampled each second, the wait reason of each side's
// queue head (the nearest uncommitted driver within detect_m short of its own stop position, when it is at rest) while
// that side is held: the stop-position finding (Task 10 ruling) shows as heads reporting "queue" instead of
// "single_lane_control". Director violations are split as in the T1 gates (director-t1.mjs, Task 4 ruling): distracted
// when the driver was in a distraction episode within the stop horizon before the crossing, else attentive.
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { load } from "./common.mjs";

// G26: a trailing --settings <json> is merged into the world's settings.
const argv = process.argv.slice(2);
const settingsAt = argv.indexOf("--settings");
const extraSettings = settingsAt >= 0 ? JSON.parse(argv.splice(settingsAt, 2)[1]) : {};
const [root, seedS, vphS, secsS = "3600"] = argv;
if (!root || !(+seedS > 0) || !(+vphS >= 0) || !(+secsS > 0)) {
  console.error("usage: flagger-plausibility.mjs <root> <seed> <vph> [secs] [--settings <json>]");
  process.exit(2);
}
const { SandboxWorld, settingsFor, SCENARIOS } = await load(root);
const { stopBrake } = await import(pathToFileURL(resolve(root, "studio/sandbox/directors.js")).href);
// The stop horizon before a crossing at speed v: reaction + v / stopBrake + 1 s (director-t1.mjs stopHorizon).
const distracted = agent => !!agent && (agent.distractedUntil ?? 0) >
  world.time - ((agent.profile?.reaction ?? 0) + agent.v / stopBrake(agent, world.physics ? world.driverLimits(agent) : null) + 1);
const scene = SCENARIOS.find(item => item.id === "obstacle");
const world = new SandboxWorld(scene, settingsFor(scene, {
  seed: +seedS, maxFrames: 0, trafficControl: "flagger", fidelity: "detailed", eastRate: +vphS, westRate: +vphS, ...extraSettings }));
const ids = [...world.directors.directors.keys()].sort();
if (ids.length !== 1) { console.error(`expected one automatic flagger, found ${JSON.stringify(ids)}`); process.exit(1); }
const zone = world.directors.get(ids[0]);
const heads = { A: {}, B: {} };
const violations = { attentive: 0, distracted: 0 };
while (world.time < +secsS) {
  const { events } = world.step({ observe: false });
  for (const e of events) if (e.type === "director_violation") violations[distracted(world.agents.get(e.agent_id)) ? "distracted" : "attentive"]++;
  if (world.tick % 20) continue;
  for (const side of ["A", "B"]) {
    if (zone.sides[side].state === "go") continue;
    let head = null, best = Infinity;
    for (const a of world.agents.values()) {
      if (a.static) continue;
      const g = zone.geometry(a.route);
      if (!g || g.side !== side || zone.committed(a)) continue;
      const gap = g.stopS - (a.s + a.length / 2);
      if (gap < -0.05 || gap > zone.params.detect_m || gap >= best) continue;
      best = gap; head = a;
    }
    if (!head || head.v > 0.1) continue;
    const key = `${head.type}:${head.waitReason ?? "none"}`;
    heads[side][key] = (heads[side][key] ?? 0) + 1;
  }
}
const m = world.metrics().directors[ids[0]];
console.log(JSON.stringify({ seed: +seedS, vph: +vphS, secs: +secsS, id: ids[0], completed: world.stats.completed,
  director_violations: violations.attentive + violations.distracted, attentive_violations: violations.attentive,
  distracted_violations: violations.distracted, ...m, head_wait_s: heads }));
