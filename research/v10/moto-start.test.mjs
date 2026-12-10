// v10 fix (user 2026-12-10, 「綠燈時帶著偏移直接走」 and 「並排時起步時機」): a motorcycle that stands at the stop line with a lateral offset goes at the green on its own
// signal and leader. It does not wait to re-centre (the v0.10 defect: wait_reason filter_return for the rest of the replay), it is not held by the vehicle beside it, and the
// riders behind it follow it as car-following, not one by one after the row has cleared.
//   scenes   signal-junction-mixed (the Pages replay, exported the way scripts/build-pages-replays.mjs does) and S1 redQueue (research/v10/moto-scenes.mjs)
//   tolerance  an abreast rider starts no later than the vehicle beside it + 1 tick (0.1 s); a rider behind another rider is not "beside" it and is not held to this
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { redQueue, writeScene } from "./moto-scenes.mjs";
import { analyse, gatedByNeighbour, LATERAL_WAITS, sceneDir } from "./moto-start.mjs";

const skipCore = process.env.JUNCTION_CORE_CLI && existsSync(process.env.JUNCTION_CORE_CLI) ? false : "JUNCTION_CORE_CLI is needed";
const TOLERANCE_TICKS = 1;

const frontRowRiders = result => result.onsets.flatMap(onset => onset.rows.filter(row => row.row === 1).flatMap(row => row.vehicles.map(vehicle => ({ onset, row, vehicle })))
  .filter(item => item.vehicle.type === "motorcycle"));

async function run(name) {
  const root = mkdtempSync(join(tmpdir(), "v10-start-test-"));
  try { return await analyse(await sceneDir(name, root)); } finally { rmSync(root, { recursive: true, force: true }); }
}

test("signal-junction-mixed: no rider stands through a green with filter_return or another lateral wait, and abreast riders are not held by the vehicle beside them", { skip: skipCore }, async () => {
  const result = await run("signal-mixed");
  assert.equal(result.waits.filter_return, 0, "no tick of filter_return anywhere in the replay");
  assert.equal(result.waits.motorcycle_seam_clearance, 0);
  for (const onset of result.onsets) assert.deepEqual(onset.lateral_wait, [], `no front-row rider waits the whole green on a lateral reason (${onset.lane} at tick ${onset.tick})`);
  assert.deepEqual(gatedByNeighbour(result, TOLERANCE_TICKS), [], "no front-row rider starts more than one tick after the vehicle beside it because of a lateral wait");
  // the scene must exercise the fix: riders at the line with an offset that do start in the first green tick or two (east and west approach, the second green of the run)
  const offset = frontRowRiders(result).filter(item => Math.abs(item.vehicle.off) > 0.5);
  assert.ok(offset.length >= 3, `riders with an offset stand in a front row (${offset.length})`);
  assert.ok(offset.filter(item => item.vehicle.start_ticks !== null && item.vehicle.start_ticks <= 3).length >= 2, "offset riders at the line start with the green");
  // a row of abreast riders (two or more) does not leave one after the other
  for (const onset of result.onsets) for (const row of onset.rows.filter(item => item.row === 1)) {
    const own = row.vehicles.filter(vehicle => vehicle.type === "motorcycle" && vehicle.start_ticks !== null && !vehicle.waits.some(reason => !["signal", "queue"].includes(reason)));
    if (own.length >= 2) assert.ok(Math.max(...own.map(v => v.start_ticks)) - Math.min(...own.map(v => v.start_ticks)) <= 3, `abreast riders of ${onset.lane} at ${onset.tick} start within 0.3 s of each other`);
  }
});

test("S1 red queue: the rider at the head of the queue, beside the head car, starts with the green", { skip: skipCore }, async () => {
  const root = mkdtempSync(join(tmpdir(), "v10-start-red-"));
  try {
    const dir = join(root, "red");
    mkdirSync(dir);
    writeScene(redQueue(), dir, {});
    const result = await analyse(dir);
    const abreast = frontRowRiders(result).filter(item => Math.abs(item.vehicle.off) > 0.5 && item.row.vehicles.some(vehicle => vehicle.type === "car"));
    assert.ok(abreast.length >= 1, "a rider with an offset stands beside the head car at the end of the red");
    for (const { row, vehicle } of abreast) {
      const car = Math.min(...row.vehicles.filter(other => other.type === "car" && other.start_ticks !== null).map(other => other.start_ticks));
      assert.ok(vehicle.start_ticks !== null && vehicle.start_ticks <= car + TOLERANCE_TICKS, `${vehicle.id} starts at ${vehicle.start_ticks}, the car beside it at ${car}`);
      assert.ok(!vehicle.waits.some(reason => LATERAL_WAITS.includes(reason)), `${vehicle.id} waited on ${vehicle.waits}`);
    }
    assert.equal(result.waits.filter_return, 0);
    assert.equal(result.green_filter_return_ticks, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
