import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { writeCorridorPackage } from "../research/corridor-package.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "../research/site-scenario.mjs";
import { selectSiteBounds } from "../research/site-selection.mjs";

const root = new URL("../", import.meta.url);
const runs = new URL("studio/runs/", root);
const fixture = new URL("fixtures/", import.meta.url);

test("Hsinchu region previews with its scheduled turn restriction", { timeout: 600_000 }, async t => {
  await mkdir(new URL("osm/", runs), { recursive: true });
  const directory = await mkdtemp(fileURLToPath(new URL("osm/hsinchu-calendar-", runs)));
  const osm = directory + "/osm.json";
  const bytes = await readFile(new URL("hsinchu-station-800x600.json", fixture));
  await writeFile(osm, bytes);
  const bounds = JSON.parse(await readFile(new URL("hsinchu-bounds.json", fixture)));
  const server = spawn(process.execPath, ["studio/server.mjs", "--port", process.env.JUNCTION_REGION_TEST_PORT ?? "0"],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  const exited = once(server, "exit");
  t.after(async () => {
    server.kill();
    await exited;
    await rm(directory, { recursive: true, force: true });
  });
  let stderr = "";
  server.stderr.on("data", chunk => { stderr += chunk; });
  const [line] = await Promise.race([once(createInterface({ input: server.stdout }), "line"),
    exited.then(() => { throw new Error(stderr); })]);
  const base = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(base, line);

  async function api(path, body, status = 200) {
    const response = await fetch(`${base}/studio-api${path}`, body === undefined ? {} : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }

  const input = { bounds, osm, trafficProfile: "mixed", startTime: "2026-12-07T08:00", timeZone: "Asia/Taipei" };
  const preview = await api("/site/preview", input);
  assert.equal(preview.canRun, true, JSON.stringify(preview.diagnostics.filter(row => row.level === "blocking")));
  assert.ok(preview.previewToken);
  const clock = { start_time: "2026-12-07T00:00:00.000Z", time_zone: "Asia/Taipei" };
  assert.deepEqual(preview.turnCalendar, clock);
  assert.equal(preview.routes.length, 6);
  // Vehicles queue through whole signal cycles, so the default run is the drive-and-drain time capped at 30 minutes.
  assert.equal(preview.traffic.durationSeconds, 1800);
  const longer = await api("/site/preview", { ...input, durationSeconds: 900 });
  assert.equal(longer.traffic.durationSeconds, 900);
  assert.ok(longer.previewToken);
  const short = await api("/site/preview", { ...input, durationSeconds: 100 });
  assert.equal(short.canRun, false);
  assert.ok(short.diagnostics.some(row => row.code === "duration_too_short" && row.min_duration_seconds === 127));
  const missing = await api("/site/preview", { bounds, osm });
  assert.equal(missing.canRun, true, JSON.stringify(missing.diagnostics.filter(row => row.level === "blocking")));
  assert.ok(missing.diagnostics.some(row => row.code === "start_time_assumed" && row.time_zone === "Asia/Taipei"));

  await api("/site/preview", { ...input, timeZone: "Unknown/Zone" }, 400);
  await api("/site/preview", { ...input, startTime: "2026-03-29T01:30", timeZone: "Europe/London" }, 400);

  const fold = await api("/site/preview", { ...input, startTime: "2026-10-25T01:30", timeZone: "Europe/London" });
  assert.deepEqual(fold.turnCalendar, { start_time: "2026-10-25T00:30:00.000Z", time_zone: "Europe/London" });

  const snapshot = JSON.parse(bytes);
  const restriction = snapshot.elements.find(row => row.type === "relation" && row.id === 20180421);
  restriction.tags["restriction:conditional"] = "no_u_turn @ (Mo-Fr; PH off)";
  await writeFile(osm, JSON.stringify(snapshot));
  const fallback = await api("/site/preview", input);
  assert.equal(fallback.canRun, true, JSON.stringify(fallback.diagnostics.filter(row => row.level === "blocking")));
  assert.ok(fallback.diagnostics.some(row =>
    row.code === "turn_condition_always_active" && row.level === "approximation" && row.relation_id === 20180421));
});

test("Hsinchu side-road queues clear without a junction contact", { skip: !process.env.JUNCTION_CORE_CLI }, async t => {
  await mkdir(runs, { recursive: true });
  const directory = await mkdtemp(fileURLToPath(new URL("hsinchu-clearance-", runs)));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const [bytes, bounds] = await Promise.all([
    readFile(new URL("hsinchu-station-800x600.json", fixture)),
    readFile(new URL("hsinchu-bounds.json", fixture), "utf8").then(JSON.parse),
  ]);
  const plan = planSiteScenario(bytes, selectSiteBounds(bounds).area, {
    trafficProfile: "mixed",
    turnCalendar: { start_time: "2026-12-07T08:00:00+08:00", time_zone: "Asia/Taipei" },
  });
  const scenario = createApproximateSiteScenario(plan, { durationSeconds: 1500 });
  const manifest = await writeCorridorPackage(scenario, directory + "/package");
  const core = spawn(process.env.JUNCTION_CORE_CLI, [manifest, "--record-stride", "25"], { cwd: root });
  const exited = once(core, "close");
  let stderr = "";
  core.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const contacts = [], completed = [];
  for await (const line of createInterface({ input: core.stdout, crlfDelay: Infinity })) {
    const row = JSON.parse(line);
    for (const event of row.events ?? []) {
      if (event.type === "contact") contacts.push(event.agent_ids);
      if (event.type === "despawn" && event.reason === "route_completed") completed.push(event.agent_id);
    }
  }
  assert.equal((await exited)[0], 0, stderr);
  assert.deepEqual(contacts, []);
  assert.deepEqual(completed.toSorted(), scenario.arrivals.map(row => row.id).sort());
});
