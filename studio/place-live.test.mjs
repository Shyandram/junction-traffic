// The server side of closing a lane at a real place (studio/place-live.mjs): a run's own package, a core session run on to the moment
// on screen, and a recorded change. Needs the CLI: skipped without JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { writeCorridorPackage } from "../research/corridor-package.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "../research/site-scenario.mjs";
import { createSessionManager } from "./core-session.mjs";
import { closureActions } from "./place-closures.mjs";
import { createPlaceLive, placePackage } from "./place-live.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const skip = cli ? false : "JUNCTION_CORE_CLI is not set";
const root = await mkdtemp(join(tmpdir(), "junction-place-live-"));
const manager = createSessionManager({ coreCli: cli ?? "missing" });
after(async () => { await manager.dispose?.(); await rm(root, { recursive: true, force: true }); });

const RUN = "site.jsonl", TICK = 300;
let directory = null;
async function runs() {
  if (directory) return directory;
  const bytes = await readFile(new URL("../research/fixtures/place-a05/osm.json", import.meta.url));
  const area = { origin: { lat: 25.006206, lon: 121.312167, elevation_m: 0 }, half_size_m: 150 };
  const settings = { trafficProfile: "mixed", vehiclesPerHour: 1800, durationSeconds: 600 };
  const scenario = createApproximateSiteScenario(planSiteScenario(bytes, area, settings), settings);
  directory = join(root, "runs");
  await mkdir(directory, { recursive: true });
  await writeCorridorPackage(scenario, join(directory, "site-package"));
  await writeFile(join(directory, "site-package", "studio-run.json"), JSON.stringify({ outputs: [{ path: `studio/runs/${RUN}` }] }));
  return directory;
}

async function finished(places, jobId) {
  for (;;) {
    const job = places.job(jobId);
    if (job.status !== "running") return job;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

test("place live: run on to a tick, close a lane, record it, and the record repeats the run", { skip }, async () => {
  const places = createPlaceLive({ runs: await runs(), manager });
  const job = await finished(places, places.start({ run: RUN, tick: TICK }).jobId);
  assert.equal(job.status, "done", job.error);
  assert.equal(job.opened.frame.observation.tick, TICK);
  const id = job.opened.id, lane = job.opened.frame.observation.agents[0].lane_id;
  places.change(id, { close: lane });
  assert.throws(() => places.change(id, { close: lane }), /已經封閉/u);
  const { frames } = await manager.step(id, { ticks: 5, action: {} });
  assert.ok(frames[0].observation.closed_lane_ids.includes(lane), "closed at the next tick");
  await places.flush();
  const pkg = join(await runs(), "site-package");
  const record = JSON.parse(await readFile(join(pkg, (await readdir(pkg)).find(name => name.startsWith("closures-"))), "utf8"));
  assert.deepEqual(record.changes, [{ tick: TICK + 1, close: [lane] }]);
  const again = spawnSync(cli, [join(pkg, "live"), "--stdin-actions", "--vehicle-lights"], { input: closureActions(record.changes, TICK + 5), maxBuffer: 1 << 30 });
  const rows = again.stdout.toString().trim().split("\n").map(line => JSON.parse(line)).filter(row => row.type === "frame");
  assert.deepEqual(rows.at(-1).observation, frames.at(-1).observation);
});

test("place live: a run that cannot be carried on says why", async () => {
  const empty = join(root, "old");
  await mkdir(join(empty, "old-package"), { recursive: true });
  await writeFile(join(empty, "old-package", "studio-run.json"), JSON.stringify({ outputs: [{ path: `studio/runs/${RUN}` }] }));
  await writeFile(join(empty, "old-package", "manifest.json"), JSON.stringify({ closed_loop: {} }));
  await writeFile(join(empty, "old-package", "actions.jsonl"), "{}\n");
  assert.match((await placePackage(empty, RUN)).reason, /舊格式/u);
  assert.match((await placePackage(empty, "other.jsonl")).reason, /找不到/u);
});
