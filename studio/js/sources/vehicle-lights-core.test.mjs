// closed_loop.vehicle_lights / --vehicle-lights on the real CLI (needs JUNCTION_CORE_CLI; otherwise skipped): the frames gain
// route_ahead and lane_change_target and not one other byte of the traffic changes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { writePackage } from "../../builder/compile.mjs";
import { OFFERED_SCENARIOS, sandboxPackage } from "../../builder/sandbox-package.mjs";
import { signalVehicles } from "./vehicle-lights.js";

const CLI = process.env.JUNCTION_CORE_CLI;
const parent = mkdtempSync(join(tmpdir(), "vehicle-lights-"));
after(() => rmSync(parent, { recursive: true, force: true }));
const run = (dir, ...flags) => {
  const done = spawnSync(CLI, [dir, ...flags], { encoding: "utf8", maxBuffer: 1 << 29 });
  assert.equal(done.status, 0, done.stderr);
  return done.stdout.trim().split("\n");
};
// The frame as the core wrote it, less the two added fields: cut out of the text, so that no number is written anew.
const bare = line => line.replace(/,"route_ahead":\[[^\]]*\]/g, "").replace(/,"lane_change_target":"[^"]*"/g, "");

test("the lamp facts change nothing of the traffic, and turns and lane changes come to be signalled", { skip: !CLI }, () => {
  const lit = { left: 0, right: 0 };
  let targets = 0, changing = 0, compared = 0;
  const cases = OFFERED_SCENARIOS.flatMap(scenarioId => [1, 7].map(seed => ({ scenarioId, seed, settings: { seed } })));
  // Two and three lanes an approach, so that vehicles change lanes and some have to wait for a gap.
  for (const lanesPerApproach of [2, 3]) cases.push({ scenarioId: "junction", seed: lanesPerApproach, settings: { seed: 1, lanesPerApproach, heavyShare: 0.3 } });
  for (const { scenarioId, seed, settings } of cases) {
    const dir = join(parent, `${scenarioId}-${seed}-${settings.lanesPerApproach ?? 1}`);
    writePackage(dir, sandboxPackage({ scenarioId, settings, durationS: 90 }).files);
    const plain = run(dir), flagged = run(dir, "--vehicle-lights");
    assert.deepEqual(flagged.map(bare), plain, `${scenarioId} ${JSON.stringify(settings)}`);
    assert.ok(!plain.some(line => line.includes('"route_ahead"')), "nothing added unasked");
    compared += plain.length;
    const map = JSON.parse(flagged[0]).map;
    for (const line of flagged.slice(1)) {
      const row = JSON.parse(line);
      if (row.type !== "frame") continue;
      targets += row.observation.agents.filter(agent => agent.lane_change_target).length;
      for (const agent of signalVehicles(row.observation, map).agents) {
        if (agent.indicator in lit) lit[agent.indicator]++;
        if (agent.lane_change) { changing++; assert.ok(agent.indicator, `${agent.id} changes lane unsignalled`); }
      }
    }
    if (scenarioId === OFFERED_SCENARIOS[0] && seed === 1) {
      const path = join(dir, "manifest.json"), manifest = JSON.parse(readFileSync(path, "utf8"));
      manifest.closed_loop.vehicle_lights = true;
      writeFileSync(path, JSON.stringify(manifest));
      assert.equal(createHash("sha256").update(run(dir).slice(1).join("\n")).digest("hex"),
        createHash("sha256").update(flagged.slice(1).join("\n")).digest("hex"), "the manifest key is the flag");
    }
  }
  console.log(JSON.stringify({ cases: cases.length, compared, targets, changing, lit }));
  assert.ok(lit.left > 0 && lit.right > 0, JSON.stringify(lit));
  assert.ok(targets > 0 && changing > 0, `lane changes were met: waiting ${targets}, changing ${changing}`);
});
