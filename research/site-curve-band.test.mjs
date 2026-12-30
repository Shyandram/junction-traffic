// On a curve a car's outer corner passes further from its path than half its width: a rider standing just there is still ahead of it.
// A05 peak, seed 42: a car turning behind a filtering motorcycle on a 6.7 m radius clipped it at tick 1372.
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
test("a car turning behind a motorcycle at the outer side of the curve does not clip it", { skip: cli ? false : "JUNCTION_CORE_CLI is needed" }, async () => {
  const plan = planSiteScenario(await readFile("research/fixtures/place-a05/osm.json"), selectSite("25.006206,121.312167", 150).area, { trafficProfile: "peak" });
  const scenario = createApproximateSiteScenario(plan, { seed: 42 });
  scenario.manifest = { ...scenario.manifest, duration_ticks: 1600 };
  const directory = await mkdtemp(join(tmpdir(), "curve-band-"));
  try {
    const run = spawnSync(cli, [await writeCorridorPackage(scenario, join(directory, "p"))], { encoding: "utf8", maxBuffer: 1 << 28 });
    assert.equal(run.status, 0, run.stderr);
    const contacts = run.stdout.trim().split("\n").map(line => JSON.parse(line)).filter(row => row.type === "frame")
      .flatMap(row => row.events).filter(event => event.type === "contact");
    assert.deepEqual(contacts.map(event => `${event.tick} ${event.agent_ids.join(" ")}`), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
