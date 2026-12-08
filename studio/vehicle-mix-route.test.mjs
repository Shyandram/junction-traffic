import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { test } from "node:test";

const root = new URL("../", import.meta.url);

test("site preview states the motorcycle share, its source and the place record the import will carry", { timeout: 30_000 }, async t => {
  const child = spawn(process.execPath, ["studio/server.mjs", "--port", "0"], { cwd: root, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const exited = once(child, "exit");
  t.after(async () => { child.kill(); await exited; });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const [line] = await Promise.race([once(createInterface({ input: child.stdout }), "line"), exited.then(() => { throw new Error(stderr); })]);
  const base = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(base, line);
  const preview = async body => {
    const response = await fetch(`${base}/studio-api/site/preview`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  };
  const tokenOptions = data => JSON.parse(Buffer.from(data.previewToken.split(".")[0], "base64url")).options;

  const london = await preview({ site: "51.5238,-0.1295", half: 80, drivingSide: "left", trafficProfile: "mixed",
    osm: "research/fixtures/place-london-bloomsbury/osm.json" });
  assert.equal(london.traffic.motorcyclePercent, 1);
  assert.equal(london.traffic.motorcycleMix.text, "機車比例 1%（英國道路交通統計 2023，可修改）");
  assert.equal(tokenOptions(london).vehicleMixPlace, "place-london-bloomsbury");

  const zero = await preview({ site: "51.5238,-0.1295", half: 80, drivingSide: "left", motorcyclePercent: 0,
    osm: "research/fixtures/place-london-bloomsbury/osm.json" });
  assert.equal(zero.traffic.motorcyclePercent, 0);
  assert.equal(zero.traffic.motorcycleMix.text, "機車比例 0%（本次設定，不會有機車）");

  const taiwan = await preview({ site: "25.006206,121.312167", half: 150, osm: "research/fixtures/place-a05/osm.json" });
  assert.equal(taiwan.traffic.motorcyclePercent, undefined);
  assert.equal(taiwan.traffic.motorcycleMix.text, "機車比例約 33%（預設假設，台灣尚無可引用的車流比例，可修改）");
  assert.equal(tokenOptions(taiwan).vehicleMixPlace, "place-a05");
});
