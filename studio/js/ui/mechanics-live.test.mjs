// The charts' data extraction on real C++ core replays (the v0.7 pedestrian and motorcycle key cases, the radar rain experiment).
// Needs JUNCTION_CORE_CLI; without it the tests are skipped.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "../../../research/corridor-package.mjs";
import { createRadarRainScenario } from "../../../research/corridor-radar-rain-experiment.mjs";
import { crashPhysicsBlock } from "../../../research/crash-physics-specs.mjs";
import { ISO_CONFIGS, MC_RIDER_IDS, motorcycleScene } from "../../../research/v07/key-case-motorcycle.mjs";
import { pedestrianThrowScene, throwBlock } from "../../../research/v07/key-case-pedestrian.mjs";
import { ReplaySource } from "../sources/replay.js";
import { collectFromSource } from "./mechanics-data.js";

const CLI = process.env.JUNCTION_CORE_CLI;
const skip = CLI ? false : "JUNCTION_CORE_CLI is not set";

async function replayOf(scene, block, { actions = true } = {}) {
  const temp = await mkdtemp(join(tmpdir(), "junction-ui8-"));
  try {
    const dir = join(temp, "p");
    const path = await writeCorridorPackage(scene, dir);
    if (block) {
      const manifest = JSON.parse(await readFile(path, "utf8"));
      manifest.closed_loop.crash_physics = block;
      await writeFile(path, JSON.stringify(manifest));
    }
    const run = spawnSync(CLI, actions ? [dir, "--actions", join(dir, "actions.jsonl")] : [dir], { encoding: "utf8", maxBuffer: 512 << 20 });
    assert.equal(run.status, 0, run.stderr.slice(0, 300));
    const source = new ReplaySource("live");
    for (const line of run.stdout.split("\n")) source.ingest(line);
    return source;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

test("car strikes pedestrian at 40 km/h: collision curves and the struck person", { skip }, async () => {
  const data = await collectFromSource(await replayOf(pedestrianThrowScene(40), throwBlock("car")));
  assert.equal(data.contacts.length, 1);
  const [contact] = data.contacts;
  assert.equal(contact.kind, "pedestrian");
  assert.ok(contact.closing_speed_mps > 9 && contact.closing_speed_mps < 12, String(contact.closing_speed_mps));
  const car = data.curves[0].participants.find(item => item.id === "striker");
  assert.ok(car.peak_decel_mps2 > 0, "the car slows down in the contact frame");
  assert.ok(car.speed.some(point => point.t_s < 0) && car.speed.some(point => point.t_s > 0));
  assert.ok(car.disp.at(-1).v > 5, "the car keeps moving after the contact");
  assert.ok(contact.damage[1].delta_v_mps > 0, "the core's own delta-v of the car is read");
  const [person] = data.people;
  assert.equal(person.kind, "pedestrian");
  assert.equal(person.id, "person");
  assert.ok(person.body_peak_speed_mps > 5);
  assert.ok(person.moved_m > 3, String(person.moved_m));
  assert.ok(person.curve.length > 3);
  assert.deepEqual(data.sensors, []);
});

test("car strikes motorcycle (ISO 13232 configuration 2): the rider is thrown", { skip }, async () => {
  const data = await collectFromSource(await replayOf(motorcycleScene(ISO_CONFIGS[1], MC_RIDER_IDS[0]), crashPhysicsBlock()));
  assert.ok(data.contacts.length >= 1);
  const rider = data.people.find(item => item.kind === "rider");
  assert.equal(rider.outcome, "thrown_over");
  assert.equal(rider.outcome_label, "Thrown over");
  assert.ok(rider.airtime_s > 0);
  assert.equal(rider.separated, true);
  assert.equal(rider.struck_by, "ov");
});

test("radars in heavy rain: the open one loses its target, the partly sheltered one is attenuated, the tunnel one is not touched", { skip }, async () => {
  const data = await collectFromSource(await replayOf(createRadarRainScenario({ wet: true }), null, { actions: false }));
  assert.deepEqual(data.contacts, []);
  const byId = Object.fromEntries(data.sensors.map(sensor => [sensor.id, sensor]));
  assert.equal(byId.bridge.rated_range_m, 100);
  // Open bridge radar: in 100 mm/h the 97 m target is gone (farthest target null); before and after the rain it is seen at 97 m.
  const rainy = byId.bridge.scans.filter(scan => scan.rain_mm_h === 100);
  assert.ok(rainy.length > 100, String(rainy.length));
  assert.ok(rainy.every(scan => scan.farthest_m === null), "no real target in the heavy rain");
  const dry = byId.bridge.scans.filter(scan => scan.rain_mm_h === 0);
  assert.ok(dry.length > 50 && dry.every(scan => Math.abs(scan.farthest_m - 97) < 0.1));
  // Portal radar: its target is at 80 m behind a shelter; the rain attenuation (dB) is larger than 0 and the margin shrinks.
  const portalRain = byId.portal.scans.filter(scan => scan.rain_mm_h === 100);
  assert.ok(portalRain.length > 100 && portalRain.every(scan => scan.rain_db > 0 && scan.margin_db > 0));
  const portalDry = byId.portal.scans.filter(scan => scan.rain_mm_h === 0);
  assert.ok(portalDry[0].margin_db > portalRain[0].margin_db);
  // The radar inside the tunnel shelter never gets the ambient rain.
  assert.ok(byId.tunnel.scans.every(scan => scan.rain_mm_h === 0 && Math.abs(scan.farthest_m - 97) < 0.1));
});
