import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, readdir, rm } from "node:fs/promises";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { marginBounds } from "../research/site-overpass.mjs";

const root = new URL("../", import.meta.url);
const runs = new URL("studio/runs/", root);
const osm = "research/fixtures/place-london-bloomsbury/osm.json";
const bounds = { minlat: 51.5235, minlon: -0.1296, maxlat: 51.5247, maxlon: -0.1274 };
const stub = `
  import assert from 'node:assert/strict';
  let geocodes = 0;
  globalThis.fetch = async (target, options) => {
    const url = new URL(target);
    assert.equal(options.headers['User-Agent'], 'junction-studio/1.0');
    if (url.origin === 'https://nominatim.openstreetmap.org') {
      assert.equal(url.pathname, '/search');
      assert.equal(url.searchParams.get('format'), 'jsonv2');
      assert.equal(url.searchParams.get('limit'), '8');
      if (++geocodes === 1) {
        assert.equal(url.searchParams.get('q'), 'London & Bloomsbury');
        return Response.json(Array.from({ length: 10 }, () => ({ lat: '51.5241', lon: '-0.1285',
          display_name: 'Bloomsbury, London', boundingbox: ['51.5235', '51.5247', '-0.1296', '-0.1274'] })));
      }
      assert.equal(url.searchParams.get('q'), 'Taipei');
      return new Response(null, { status: 503 });
    }
    assert.equal(url.href, 'https://overpass-api.de/api/interpreter');
    assert.equal(options.method, 'POST');
    // The download reaches 150 m past the rectangle, for the scenery (research/site-overpass.mjs).
    assert.ok(options.body.get('data').includes('[bbox:' + ${JSON.stringify(Object.values(marginBounds(bounds)).join(','))} + ']'));
    return Response.json({ elements: [] });
  };
`;

test("region endpoints rate-limit explicit search and import the same rectangle they preview", { timeout: 120_000 }, async t => {
  const child = spawn(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(stub)}`,
    "studio/server.mjs", "--port", "0"], { cwd: root, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, JUNCTION_CORE_CLI: "" } });
  const exited = once(child, "exit");
  const cleanup = [];
  const jobs = new Set();
  t.after(async () => {
    child.kill();
    await exited;
    for (const path of cleanup) await rm(path, { force: true, recursive: true });
    for (const file of await readdir(runs)) {
      if ([...jobs].some(id => file.includes(`-${id}-`))) await rm(new URL(file, runs), { force: true, recursive: true });
    }
  });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const [line] = await Promise.race([once(createInterface({ input: child.stdout }), "line"),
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
  async function importAndWait(body) {
    let job = await api("/site/import", body);
    const { id } = job;
    jobs.add(id);
    if (body.previewToken) cleanup.push(new URL(".", new URL(job.options.osm, root)));
    while (job.status === "running") {
      await delay(50);
      job = await api(`/jobs/${id}`);
    }
    assert.equal(job.status, "done", job.error);
    assert.equal(job.engine, "js");
    assert.equal(job.outputs.length, 1);
    const manifest = new URL(job.logs.find(line => line.startsWith("串流 ")).slice(3), root);
    const { map } = JSON.parse(await readFile(manifest, "utf8"));
    const data = JSON.parse(await readFile(new URL(map, manifest), "utf8"));
    assert.deepEqual(data.import_metadata.area.bounds, bounds);
    return job;
  }

  assert.ok((await api("/geocode", { q: " " }, 400)).error);
  const { results } = await api("/geocode", { q: " London & Bloomsbury " });
  assert.equal(results.length, 8);
  assert.deepEqual(results[0], { label: "Bloomsbury, London", lat: 51.5241, lon: -0.1285, bounds });
  assert.deepEqual((await api("/geocode", { q: "London & Bloomsbury" })).results, results);
  assert.ok((await api("/geocode", { q: "Taipei" }, 429)).error);

  const invalidBounds = [null, { ...bounds, minlat: "51.5235" }, { ...bounds, minlon: 179, maxlon: -179 },
    { ...bounds, minlat: 85, maxlat: 86 }, { ...bounds, minlat: bounds.maxlat },
    { ...bounds, maxlon: bounds.minlon + 0.05 }, { ...bounds, maxlat: bounds.minlat + 0.03 }];
  for (const invalid of invalidBounds) {
    await api("/site/preview", { bounds: invalid, osm }, 400);
    await api("/site/import", { bounds: invalid, osm }, 400);
    await api("/osm/fetch", { bounds: invalid }, 400);
  }
  const downloaded = await api("/osm/fetch", { bounds });
  cleanup.push(new URL(downloaded.path, root));
  assert.deepEqual(downloaded.bounds, bounds);

  await api("/site/preview", { bounds, osm, pedestrians: "crowds" }, 400);
  await api("/site/import", { bounds, osm, pedestrians: "crowds" }, 400);
  await api("/site/preview", { bounds, osm, pedestrians: "few", pedestrianRules: "other" }, 400);
  const walked = await api("/site/preview", { bounds, osm, drivingSide: "left", pedestrians: "few" });
  assert.ok(walked.diagnostics.some(issue => issue.code === "walkers_assumed_demand"), JSON.stringify(walked.diagnostics));
  const preview = await api("/site/preview", { bounds, osm, drivingSide: "left" });
  assert.equal(preview.canRun, true, JSON.stringify(preview.diagnostics));
  assert.deepEqual(preview.area.bounds, bounds);
  assert.ok(preview.previewToken);
  assert.ok(preview.roads.flat().every(([, north]) => Math.abs(north) < 72));
  const job = await importAndWait({ previewToken: preview.previewToken });
  const replay = await fetch(`${base}/studio-api/runs/${job.outputs[0]}`);
  assert.equal(replay.status, 200);
  assert.ok((await replay.text()).includes('"type":"frame"'));
  const direct = await importAndWait({ bounds, osm, drivingSide: "left" });
  assert.equal(direct.options.osm, osm);
  const large = await api("/site/preview", { bounds: { ...bounds, maxlat: bounds.minlat + 0.0269 }, osm });
  assert.ok(large.diagnostics.some(issue => issue.code === "snapshot_does_not_cover_selection"));

  await delay(1100);
  assert.ok((await api("/geocode", { q: "Taipei" }, 502)).error);
});
