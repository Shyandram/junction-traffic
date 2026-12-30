// Closing a lane while a run of an imported place is going (live control "lane_closures", native/core/world/live_controls.h): the
// package's own traffic goes on, and only the lane closes. Needs the CLI: skipped without JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { closureActions, derivePackage } from "../studio/place-closures.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const skip = cli ? false : "JUNCTION_CORE_CLI is not set";
const root = mkdtempSync(join(tmpdir(), "junction-place-closures-"));
after(() => rmSync(root, { recursive: true, force: true }));

const TICKS = 1500, CLOSE = 300, REOPEN = 1000;
let made = null;
async function packages() {
  if (made) return made;
  const bytes = readFileSync(new URL("./fixtures/place-a05/osm.json", import.meta.url));
  const area = { origin: { lat: 25.006206, lon: 121.312167, elevation_m: 0 }, half_size_m: 150 };
  const settings = { trafficProfile: "mixed", vehiclesPerHour: 1800, durationSeconds: 600 };
  const scenario = createApproximateSiteScenario(planSiteScenario(bytes, area, settings), settings);
  const original = join(root, "original");
  await writeCorridorPackage(scenario, original);
  const derived = join(root, "derived");
  await derivePackage(original, derived);
  // The lane most arrivals pass through after their first one.
  const through = new Map();
  for (const row of scenario.arrivals) for (const id of row.route_lane_ids.slice(1, -1)) through.set(id, (through.get(id) ?? 0) + 1);
  const lane = [...through].sort((a, b) => b[1] - a[1])[0][0];
  made = { original, derived, lane, arrivals: scenario.arrivals };
  return made;
}

// The frames of ticks 1..TICKS through --stdin-actions; `closures` are the recorded changes.
function run(dir, closures = []) {
  const result = spawnSync(cli, [dir, "--stdin-actions", "--vehicle-lights"], { input: closureActions(closures, TICKS), maxBuffer: 1 << 30 });
  const lines = result.stdout.toString().trim().split("\n").filter(line => line.startsWith('{"type":"frame"'));
  const error = result.stderr.toString().replace(/^Missing boundary action for target tick \d+\s*$/mu, "").trim();
  assert.equal(error, "");
  return { lines, rows: lines.map(line => JSON.parse(line)) };
}
const events = (rows, type) => rows.flatMap(row => (row.events ?? []).filter(event => event.type === type).map(event => ({ tick: row.observation.tick, ...event })));
const ids = rows => events(rows, "arrival_requested").map(event => `${event.tick} ${event.agent_id}`);

test("place closures: the derived package without a change gives the frames of the original", { skip }, async () => {
  const { original, derived } = await packages();
  assert.deepEqual(run(derived).lines, run(original).lines);
});

test("place closures: close and reopen at recorded ticks, traffic goes on, the past is untouched", { skip }, async () => {
  const { derived, lane } = await packages();
  const base = run(derived);
  const changes = [{ tick: CLOSE, close: [lane] }, { tick: REOPEN, open: [lane] }];
  const closed = run(derived, changes);
  assert.deepEqual(closed.lines.slice(0, CLOSE), base.lines.slice(0, CLOSE), "frames before the closure are the same bytes");
  const at = tick => closed.rows.find(row => row.observation.tick === tick);
  assert.ok(at(CLOSE).events.some(event => event.type === "live_control" && event.reason === "lane_closures"));
  assert.ok(at(CLOSE).events.some(event => event.type === "lane_closed" && event.lane_id === lane), "closed in the frame of its control");
  assert.ok(at(CLOSE).observation.closed_lane_ids.includes(lane));
  assert.ok(at(REOPEN - 1).observation.closed_lane_ids.includes(lane));
  assert.ok(at(REOPEN).events.some(event => event.type === "lane_reopened" && event.lane_id === lane));
  assert.ok(!(at(REOPEN).observation.closed_lane_ids ?? []).includes(lane));
  assert.deepEqual(ids(closed.rows), ids(base.rows), "the package's own arrivals keep coming");
  assert.deepEqual(run(derived, changes).lines, closed.lines, "the record repeats the run");
});

test("place closures: opening a lane that is not closed is refused", { skip }, async () => {
  const { derived, lane } = await packages();
  const result = spawnSync(cli, [derived, "--stdin-actions"], { input: closureActions([{ tick: 2, open: [lane] }], 3) });
  assert.match(result.stderr.toString(), /lane is not closed/u);
});
