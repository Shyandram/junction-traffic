import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { cppBinary } from "./lab/execute.mjs";
import { validateResult } from "./lab/result.mjs";

const root = new URL("../", import.meta.url);
const runs = new URL("studio/runs/", root);
const fixture = new URL("research/fixtures/place-london-bloomsbury/osm.json", root);
const stub = `
  import assert from 'node:assert/strict';
  import { readFile } from 'node:fs/promises';
  const snapshot = await readFile(new URL(${JSON.stringify(fixture.href)}));
  const networkFetch = globalThis.fetch;
  let requestedSnapshot = false;
  globalThis.fetch = (url, options) => {
    if (url === 'https://maps.app.goo.gl/fixture') return Promise.resolve(new Response(null, {
      status: 302, headers: { location: 'https://www.google.com/maps/search/?api=1&query=51.5241,-0.1285' },
    }));
    if (url !== 'https://overpass-api.de/api/interpreter') return networkFetch(url, options);
    assert.equal(requestedSnapshot, false, 'reusing a local snapshot must not contact Overpass');
    requestedSnapshot = true;
    assert.equal(options.method, 'POST');
    assert.match(options.body.get('data'), /\\[bbox:51\\.52\\d+,-0\\.1\\d+,51\\.52\\d+,-0\\.1\\d+\\]/);
    return Promise.resolve(new Response(snapshot));
  };
`;

test("one map import validates input and publishes a replay with its OSM source and driving side", { timeout: 150_000 }, async t => {
  const child = spawn(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(stub)}`,
    "studio/server.mjs", "--port", "0"], { cwd: root, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const exited = once(child, "exit");
  const jobIds = new Set();
  const snapshots = new Set();
  const pinnedInputs = new Set();
  t.after(async () => {
    child.kill();
    await exited;
    for (const path of snapshots) await rm(new URL(path, root), { force: true });
    for (const path of pinnedInputs) await rm(new URL(path, root), { force: true, recursive: true });
    for (const item of await readdir(runs, { withFileTypes: true }).catch(() => [])) {
      if ([...jobIds].some(id => item.name.includes(`-${id}-`))) {
        await rm(new URL(encodeURIComponent(item.name), runs), { force: true, recursive: item.isDirectory() });
      }
    }
  });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const logger = createInterface({ input: child.stdout });
  const [line] = await Promise.race([once(logger, "line"), exited.then(() => { throw new Error(stderr); })]);
  const base = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(base, line);
  const api = (route, body) => fetch(`${base}/studio-api${route}`, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  async function importAndWait(body) {
    const response = await api("/site/import", body);
    let job = await response.json();
    assert.equal(response.status, 200, JSON.stringify(job));
    assert.match(job.id, /^job-[\da-f-]{36}$/);
    jobIds.add(job.id);
    if (body.previewToken) {
      pinnedInputs.add(new URL(".", new URL(job.options.osm, root)).href);
    } else if (!body.osm) {
      assert.match(job.options.osm, /^studio\/runs\/osm\/[\d_.a-f-]+m-[\da-f-]{36}\.json$/);
      snapshots.add(job.options.osm);
    }
    for (let retry = 0; job.status === "running" && retry < 150; retry++) {
      await delay(100);
      job = await (await api(`/jobs/${job.id}`)).json();
    }
    assert.equal(job.status, "done", job.logs?.join("\n"));
    assert.equal(job.outputs.length, 1);
    return job;
  }
  function manifestUrl(job) {
    const line = job.logs.find(line => line.startsWith("串流 "));
    return new URL(line.slice(3).replaceAll("\\", "/"), root);
  }
  for (const body of [{}, { site: "51.5241,-0.1285", half: 1501 }, { site: "51.5241,-0.1285", drivingSide: "auto" }]) {
    assert.equal((await api("/site/import", body)).status, 400);
  }
  const limit = await api("/site/preview", { site: "51.5241,-0.1285", half: 1500,
    osm: "research/fixtures/place-london-bloomsbury/osm.json" });
  assert.equal(limit.status, 200);
  assert.equal((await limit.json()).area.half_size_m, 1500);
  for (const invalid of [{ trafficProfile: "unknown" }, { seed: -1 }, { trips: 0 }, { vehiclesPerHour: 119 },
    { motorcyclePercent: 101 }, { clearanceSeconds: 20 }]) {
    assert.equal((await api("/site/import", { site: "51.5241,-0.1285", ...invalid })).status, 400);
  }
  // No side given, or "": the place's own, and the run is left to resolve it the same way. An explicit side wins.
  const london = { site: "51.5241,-0.1285", half: 80, osm: "research/fixtures/place-london-bloomsbury/osm.json" };
  for (const [given, side] of [[{}, "left"], [{ drivingSide: "" }, "left"], [{ drivingSide: "right" }, "right"]]) {
    const body = await (await api("/site/preview", { ...london, ...given })).json();
    assert.equal(body.drivingSide, side);
    assert.equal(body.diagnostics.some(row => row.code === "driving_side_from_location"), !given.drivingSide);
  }
  const located = await importAndWait(london);
  assert.equal(located.options.drivingSide, undefined);
  assert.equal(JSON.parse(await readFile(manifestUrl(located), "utf8")).generation.driving_side, "left");
  const shortLink = "https://maps.app.goo.gl/fixture";
  const downloadedResponse = await api("/site/preview", { site: shortLink, half: 80, drivingSide: "left" });
  const downloaded = await downloadedResponse.json();
  assert.equal(downloadedResponse.status, 200, JSON.stringify(downloaded));
  assert.equal(downloaded.canRun, true);
  assert.match(downloaded.snapshot.path, /^studio\/runs\/osm\/[\d_.a-f-]+m-[\da-f-]{36}\.json$/);
  snapshots.add(downloaded.snapshot.path);
  assert.equal(downloaded.traffic.trips, 12);
  assert.equal(downloaded.routes.length, 1);
  assert.ok(downloaded.routes[0].path_m.length >= 2);
  assert.ok(downloaded.overview.roads.length > 0);
  assert.ok(downloaded.overview.bounds);
  const savedSnapshot = await (await api("/site/preview", { osm: downloaded.snapshot.path, half: 80, drivingSide: "left" })).json();
  assert.deepEqual(savedSnapshot.area, downloaded.area);
  assert.equal(savedSnapshot.snapshot.sha256, downloaded.snapshot.sha256);
  // Pressing the run button again while that scene is being made starts nothing more (a script once did it several
  // times a second and filled the disk): the same job answers.
  const pressed = await Promise.all([1, 2, 3].map(() => api("/site/import", { previewToken: downloaded.previewToken })));
  const started = [];
  for (const response of pressed) started.push((await response.json()).id);
  started.forEach(id => jobIds.add(id));
  assert.deepEqual(new Set(started).size, 1, `one job for one preview, not ${started.join(" ")}`);
  const job = await importAndWait({ previewToken: downloaded.previewToken });
  assert.equal(job.entry, "package-site");
  const replay = await api(`/runs/${job.outputs[0]}`);
  assert.equal(replay.status, 200);
  const replayText = await replay.text();
  const frames = replayText.trim().split("\n");
  assert.ok(frames.length > 1);
  // Every published replay gets a junction-result-v1 record next to it.
  const result = JSON.parse(await readFile(new URL(job.outputs[0].replace(/\.jsonl$/, ".result.json"), runs), "utf8"));
  assert.deepEqual(validateResult(result), []);
  assert.equal(result.run_id, job.outputs[0].replace(/\.jsonl$/, ""));
  assert.equal(result.target.entry, "package-site");
  assert.match(result.target.part, /^package-site-/);
  assert.equal(result.outputs[0].path, `studio/runs/${job.outputs[0]}`);
  assert.equal(result.outputs[0].sha256, createHash("sha256").update(replayText).digest("hex"));
  assert.equal(result.provenance.command[0], "node");
  assert.equal(result.provenance.command[1], "research/site-scenario-cli.mjs");
  assert.ok(result.provenance.command.includes("--output"), JSON.stringify(result.provenance.command));
  const binary = cppBinary();
  assert.equal(result.provenance.engine, binary ? "cpp" : "js");
  assert.deepEqual(result.provenance.replay_command,
    [...(binary ? [binary] : ["node", "research/corridor-cli.mjs"]), fileURLToPath(manifestUrl(job)), ...(binary ? ["--vehicle-lights"] : [])]);
  // parameters are the values used (defaults included); requested_parameters is what was submitted.
  assert.deepEqual(result.requested_parameters, job.options);
  assert.equal(result.seed, 42);
  assert.equal(result.parameters.seed, 42);
  assert.equal(result.parameters.submittedSite, undefined);
  assert.ok(result.metrics.length > 0);
  const snapshot = JSON.parse(await readFile(new URL(job.options.osm, root), "utf8"));
  assert.equal(snapshot.source.license, "ODbL-1.0");
  assert.match(snapshot.source.raw_sha256, /^[a-f\d]{64}$/);
  const manifest = JSON.parse(await readFile(manifestUrl(job), "utf8"));
  assert.equal(manifest.generation.driving_side, "left");
  assert.equal(manifest.source.upstream_sha256, snapshot.source.raw_sha256);
  assert.equal(manifest.generation.model_status, "approximate-synthetic-controls");
  const record = JSON.parse(await readFile(new URL("studio-run.json", manifestUrl(job)), "utf8"));
  assert.equal(record.input.text, shortLink);
  assert.equal(record.input.parsed.input, "google-pin");
  assert.deepEqual(record.input.parsed.origin, { lat: 51.5241, lon: -0.1285 });
  assert.equal(record.snapshot.sha256, downloaded.snapshot.sha256);
  assert.deepEqual(manifest.source, downloaded.source);
  const status = await (await api("/status")).json();
  assert.equal(status.runs.find(run => run.name === job.outputs[0])?.osm, job.options.osm);

  const local = await importAndWait({
    site: "51.5241,-0.1285", half: 80, drivingSide: "left", osm: "research/fixtures/place-london-bloomsbury/osm.json",
    trafficProfile: "closure", seed: 43,
  });
  assert.equal(local.options.sourceRecord, "research/fixtures/place-london-bloomsbury/sources.json");
  const variant = JSON.parse(await readFile(manifestUrl(local), "utf8"));
  assert.equal(variant.generation.traffic_profile, "closure");
  assert.equal(variant.generation.seed, 43);
  assert.equal(variant.generation.trips, 24);
  assert(variant.generation.routes.length > 1);
  const closures = JSON.parse(await readFile(new URL(variant.closed_loop.closures, manifestUrl(local)), "utf8"));
  assert.deepEqual(closures, [variant.generation.closure]);

  const crashInput = { site: "51.5241,-0.1285", half: 80, drivingSide: "left",
    osm: "research/fixtures/place-london-bloomsbury/osm.json", trafficProfile: "crash", seed: 43, trips: 8,
    vehiclesPerHour: 1200, motorcyclePercent: 0, clearanceSeconds: 20 };
  const crashPreview = await (await api("/site/preview", crashInput)).json();
  assert.equal(crashPreview.canRun, true, JSON.stringify(crashPreview.diagnostics));
  assert.equal(crashPreview.sourceRecord.path, "research/fixtures/place-london-bloomsbury/sources.json");
  assert.ok(crashPreview.crash.lane_id);
  // The picker lists lanes by name, so the preview carries the names of those it offers.
  assert.match(crashPreview.crash_lane_names[crashPreview.crash.lane_id], /車道/u);
  assert.equal((await api("/site/import", { previewToken: crashPreview.previewToken, seed: 44 })).status, 409);
  const outside = await (await api("/site/preview", { ...crashInput, site: "51.525,-0.1285" })).json();
  assert.equal(outside.canRun, false);
  assert.ok(outside.diagnostics.some(row => row.code === "snapshot_does_not_cover_selection"));
  assert.ok(outside.overview.bounds);
  assert.equal(outside.previewToken, undefined);
  const alternate = crashPreview.crash_lanes.find(lane => lane !== crashPreview.crash.lane_id);
  assert.ok(alternate);
  const crashControls = { ...crashInput, crashLaneId: alternate, crashKmh: 18 };
  const selectedCrash = await (await api("/site/preview", crashControls)).json();
  assert.equal(selectedCrash.canRun, true, JSON.stringify(selectedCrash.diagnostics));
  assert.equal(selectedCrash.crash.lane_id, alternate);
  assert.equal(selectedCrash.crash.rear_initial_kmh, 18);
  assert.equal((await api("/site/import", { previewToken: selectedCrash.previewToken, crashKmh: 20 })).status, 409);
  const crash = await importAndWait({ previewToken: selectedCrash.previewToken });
  const crashRecord = JSON.parse(await readFile(new URL("studio-run.json", manifestUrl(crash)), "utf8"));
  assert.equal(crashRecord.settings.traffic_profile, "crash");
  assert.equal(crashRecord.settings.trips, 8);
  assert.equal(crashRecord.settings.vehicles_per_hour, 1200);
  assert.equal(crashRecord.settings.motorcycle_percent, 0);
  assert.equal(crashRecord.settings.clearance_seconds, 20);
  assert.equal(crashRecord.settings.crash_lane_id, alternate);
  assert.equal(crashRecord.settings.crash_kmh, 18);
  assert.equal(crashRecord.settings.crash.lane_id, alternate);
  assert.equal(crashRecord.source_record.sha256, crashPreview.sourceRecord.sha256);
  const crashManifest = JSON.parse(await readFile(manifestUrl(crash), "utf8"));
  assert.deepEqual(crashManifest.generation.routes.map(route => route.lane_ids), crashPreview.routes.map(route => route.lane_ids));
  assert.match(crashRecord.replay_command, /--actions .*actions\.jsonl/);
  const crashRun = await api(`/runs/${crash.outputs[0]}`);
  const crashFrames = (await crashRun.text()).trim().split("\n").map(JSON.parse);
  const crashEvents = crashFrames.flatMap(row => row.events ?? []);
  assert(crashEvents.some(row => row.type === "contact" && row.agent_ids.includes("site-crash-rear")));
  // the two scripted vehicles; a light contact in the background traffic leaves by closed_loop.minor_contact_clearance, with a reason
  assert.deepEqual(crashEvents.filter(row => row.type === "vehicle_cleared" && !row.reason).map(row => row.agent_id).sort(), ["site-crash-lead", "site-crash-rear"]);
  const pinned = await (await api("/site/preview", { ...crashControls, osm: crash.options.osm })).json();
  assert.equal(pinned.canRun, true);
  assert.deepEqual(pinned.routes, crashPreview.routes);
  assert.equal(pinned.sourceRecord.sha256, crashPreview.sourceRecord.sha256);
  const pinnedSource = new URL(crash.options.sourceRecord, root);
  const originalSourceRecord = await readFile(pinnedSource, "utf8");
  await writeFile(pinnedSource, originalSourceRecord + "\n");
  assert.equal((await api("/site/import", { previewToken: pinned.previewToken })).status, 409);
  await writeFile(pinnedSource, originalSourceRecord);

  // Translate the same test geometry across the equator to exercise argv from a negative latitude.
  const shift = 2 * 51.5241;
  const south = `studio/runs/osm/test-south-${randomUUID()}.json`;
  snapshots.add(south);
  snapshot.bounds.minlat -= shift;
  snapshot.bounds.maxlat -= shift;
  for (const element of snapshot.elements) if (element.type === "node") element.lat -= shift;
  await writeFile(new URL(south, root), JSON.stringify(snapshot));
  const site = "-51.5241,-0.1285";
  const selected = await (await api("/site/preview", { site, half: 80, drivingSide: "left", osm: south })).json();
  assert.equal(selected.canRun, true);
  await writeFile(new URL(south, root), JSON.stringify(snapshot, null, 2));
  assert.equal((await api("/site/import", { previewToken: selected.previewToken })).status, 409);
  const southern = await importAndWait({ site, half: 80, drivingSide: "left", osm: south });
  const southernRecord = JSON.parse(await readFile(new URL("studio-run.json", manifestUrl(southern)), "utf8"));
  assert.deepEqual(southernRecord.command.slice(-2), ["--", site]);
  assert.ok(southernRecord.command.includes("--output"));

  const curved = `studio/runs/osm/test-curved-${randomUUID()}.json`;
  snapshots.add(curved);
  await writeFile(new URL(curved, root), JSON.stringify({ version: 0.6,
    bounds: { minlat: -0.001, maxlat: 0.001, minlon: -0.001, maxlon: 0.001 },
    elements: [...Array.from({ length: 6 }, (_, index) => ({ type: "node", id: index + 1,
      lat: index % 2 * 0.00004, lon: (index - 2.5) * 0.00009 })),
    { type: "way", id: 7, nodes: [1, 2, 3, 4, 5, 6], tags: { highway: "residential", oneway: "yes" } }],
  }));
  const noCrash = await (await api("/site/preview", { site: "0,0", osm: curved, half: 50, trafficProfile: "crash" })).json();
  assert.equal(noCrash.canRun, false);
  assert.equal(noCrash.routes.length, 1);
  assert.ok(noCrash.diagnostics.some(row => row.code === "no_crash_placement" && row.level === "blocking"));
  const cli = JSON.parse(execFileSync(process.execPath, ["research/site-scenario-cli.mjs", "0,0", "--osm", curved,
    "--half-size", "50", "--traffic-profile", "crash"], { cwd: root, encoding: "utf8" }));
  assert.equal(cli.can_export_approximate, false);
  assert.deepEqual(cli.diagnostics, noCrash.diagnostics);
});
