// Two connectors leave a lane together: a car queued just into one of them still lies in the other's path, and the car behind follows it.
// Oxford, peak, seed 2: a car taking the sibling connector ran into a queued car at 8.7 m/s (tick 618).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
test("a car does not run into one queued on the other connector of a diverge", { skip: cli ? false : "JUNCTION_CORE_CLI is needed" }, async () => {
  const plan = planSiteScenario(await readFile("research/fixtures/place-oxford-the-plain/osm.json"), selectSite("51.7500,-1.2440", 100).area, { trafficProfile: "peak", drivingSide: "left" });
  const scenario = createApproximateSiteScenario(plan, { seed: 2 });
  scenario.arrivals = scenario.arrivals.filter(arrival => arrival.tick < 700);
  scenario.manifest = { ...scenario.manifest, duration_ticks: 700 };
  const directory = await mkdtemp(join(tmpdir(), "diverge-"));
  try {
    const run = spawnSync(cli, [await writeCorridorPackage(scenario, join(directory, "p"))], { encoding: "utf8", maxBuffer: 1 << 29 });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.stdout.trim().split("\n").map(line => JSON.parse(line)).filter(row => row.type === "frame")
      .flatMap(row => row.events).filter(event => event.type === "contact" && Math.hypot(event.position_m[0] + 28.2, event.position_m[1] - 16.9) < 8)
      .map(event => `${event.tick} ${event.agent_ids.join(" ")}`), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
