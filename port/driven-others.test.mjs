// What other cars do about the car driven by its pedals, on small made roads (driven-others.fixture.mjs).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { follow, laneAt, place, run, turnRightAndStand, withCar } from "./driven-others.fixture.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const skip = cli ? false : "no junction_core_cli";

// A major road west-east through a minor one; the ego goes straight north on the minor one, the other car comes from the west.
function crossing(tick = 200) {
  const build = place(true);
  const south = laneAt(build, 0, -150, 0, 1), north = laneAt(build, 0, 0, 0, 1), west = laneAt(build, -150, 0, 1, 0), east = laneAt(build, 0, 0, 1, 0);
  return withCar(place(true, { entry: south, exit: north, entry_time_s: 1 }), { id: "other", tick, from: west, to: east });
}

// One two-way road: the ego goes north, the other car comes south.
function road(tick = 150) {
  const build = place(false);
  const up = laneAt(build, 0, -150, 0, 1), upEnd = laneAt(build, 0, 0, 0, 1), down = laneAt(build, 0, 150, 0, -1), downEnd = laneAt(build, 0, 0, 0, -1);
  return withCar(place(false, { entry: up, exit: upEnd, entry_time_s: 1 }), { id: "other", tick, from: down, to: downEnd });
}

const seen = rows => rows.filter(row => row.other);
const last = rows => seen(rows).at(-1);
const hit = rows => rows.some(row => row.end === "ego_collision");
const told = rows => JSON.stringify(rows.filter((row, i) => i % 50 === 0 || i === rows.length - 1));

// Stops in the middle of the major road, on its own way north.
const standAcross = car => car.position_m[1] < -6 ? { throttle: car.speed_mps < 7 ? 0.25 : 0, brake: car.speed_mps < 7 ? 0 : 0.1 } : { throttle: 0, brake: 0.6 };

for (const [name, policy, onRoute, westOf] of [
  ["standing on its own path in the junction", standAcross, true, -4],
  ["turned across the junction, within its route's reach", turnRightAndStand(6), true, -4],
  ["off its route, on the other's path past the junction", turnRightAndStand(12), false, 6],
  ["off its route, far along the other's way out", turnRightAndStand(30), false, 27],
]) {
  test(`another car stops for the driven car ${name}`, { skip }, () => {
    const rows = run(crossing(), policy, 600);
    assert.equal(rows.at(-1).ego.on_route, onRoute, told(rows));
    assert.ok(!hit(rows), told(rows));
    assert.ok(last(rows).other.speed < 0.1 && last(rows).other.at[0] < westOf, told(rows));
  });
}

// The ego on the major road, the other car on the minor one, which gives way to it.
function yielding() {
  const build = place(true);
  const south = laneAt(build, 0, -150, 0, 1), north = laneAt(build, 0, 0, 0, 1), west = laneAt(build, -150, 0, 1, 0), east = laneAt(build, 0, 0, 1, 0);
  return withCar(place(true, { entry: west, exit: east, entry_time_s: 1 }), { id: "other", tick: 20, from: south, to: north });
}
// Eastwards along y = `y(car)`, braking from x = `stopX`.
const eastAlong = (y, stopX = Infinity) => car => ({ throttle: car.speed_mps < 8 ? 0.3 : 0, brake: car.position_m[0] > stopX ? 0.8 : 0,
  steer_rad: follow(car, 0, y(car) - car.position_m[1]) });
const crossedAt = rows => seen(rows).find(row => row.other.at[1] > -5)?.tick;

test("another car goes when the driven car has left its route and its body is off the paths", { skip }, () => {
  const stayed = run(yielding(), eastAlong(() => -1.75), 320);
  // Beside the road, stopping short of the minor road's lane.
  const left = run(yielding(), eastAlong(car => car.position_m[0] < -60 ? -1.75 : -13, -16), 320);
  assert.equal(left.at(-1).ego.on_route, false, told(left));
  assert.ok(!hit(left) && crossedAt(left) !== undefined, told(left));
  // While the ego is on its way it is waited for; once it has left, the other goes, with the ego still moving beside the road.
  assert.ok(crossedAt(left) + 30 < crossedAt(stayed), `${crossedAt(left)} ${crossedAt(stayed)}`);
  assert.ok(left.find(row => row.tick === crossedAt(left)).ego.speed > 1, told(left));
});

// Keeps to x = `x` going north.
const along = (car, x) => follow(car, Math.PI / 2, car.position_m[0] - x);

test("oncoming traffic stops for the driven car standing in its lane", { skip }, () => {
  const rows = run(road(), car => car.position_m[1] < -60
    ? { throttle: car.speed_mps < 6 ? 0.3 : 0, steer_rad: along(car, -1.75) } : { throttle: 0, brake: 0.5, steer_rad: 0 }, 600);
  assert.ok(!hit(rows), told(rows));
  assert.ok(last(rows).other.speed < 0.1 && last(rows).other.at[1] > rows.at(-1).ego.at[1] + 5, told(rows));
});

// A car cannot back away: driven into, it has stopped, as for a thing that stands there, and the speed of the hit is the driver's.
test("oncoming traffic brakes for the driven car coming the wrong way, and does not take it for a car ahead that drives off", { skip }, () => {
  const rows = run(road(), car => ({ throttle: car.speed_mps < 4 ? 0.25 : 0, steer_rad: along(car, -1.75) }), 600);
  assert.ok(hit(rows), told(rows));
  const before = seen(rows).at(-2);
  assert.ok(before.other.speed < 1, told(rows.slice(-12)));
});

// World::reset must not carry the driven car's body into the next episode.
test("a second episode in one process is as in a new one", { skip }, async () => {
  const build = crossing();
  const directory = await mkdtemp(join(tmpdir(), "junction-reset-"));
  try {
    for (const [name, text] of build.files) await writeFile(join(directory, name), text);
    const result = spawnSync(join(dirname(cli), "junction_driven_reset_test"), [directory, "ego", "600"], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr || String(result.error));
    assert.match(result.stdout, /driven reset ok/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
