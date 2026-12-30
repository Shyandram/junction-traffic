// Drives a place for a while with cameras on the car: how long pictures take, and some of them as PNG files to look at.
//   JUNCTION_CORE_CLI=<junction_core_cli> node port/camera/try.mjs --place place-a05 --cameras road,wide --steps 100 --out DIR
// The core drives the car itself. Prints one JSON line: machine-readable times in ms, one entry per core step (two instants).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { crc32, deflateSync } from "node:zlib";

import { NativeEpisode } from "../native-backend.mjs";
import { buildPlace } from "../place.mjs";
import { CameraClient } from "./client.mjs";

const { values } = parseArgs({ options: { place: { type: "string", default: "place-a05" }, traffic: { type: "string", default: "normal" },
  seed: { type: "string", default: "1" }, entry: { type: "string", default: "60" }, hour: { type: "string" }, cameras: { type: "string", default: "road" },
  size: { type: "string", default: "1344x760" }, steps: { type: "string", default: "50" }, every: { type: "string", default: "0" },
  out: { type: "string" }, angle: { type: "string", default: "vulkan" }, repeat: { type: "string", default: "1" } } });
const [width, height] = values.size.split("x").map(Number);
// The two front cameras openpilot is given (1344 x 760), 1.22 m up, looking straight ahead. [assumption] how far forward on the car.
const LENS = { road: 1141.5, wide: 425.25 }, mount = { forward_m: 0.6, up_m: 1.22 };
const cameras = values.cameras.split(",").map(name => ({ name, width, height, fx: LENS[name] * width / 1344, ...mount }));

function png(rgba, w, h) {
  const rows = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0, o = y * (w * 3 + 1) + 1, i = (h - 1 - y) * w * 4; x < w; x++, o += 3, i += 4) rgba.copy(rows, o, i, i + 3);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4), sum = Buffer.alloc(4);
    size.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows, { level: 6 })), chunk("IEND", Buffer.alloc(0))]);
}

const client = new CameraClient({ angle: values.angle });
const place = { id: values.place, seed: Number(values.seed), traffic: values.traffic, entry_time_s: Number(values.entry), duration_s: 900 };
const result = { place: values.place, traffic: values.traffic, size: values.size, cameras: cameras.map(camera => camera.name), runs: [] };
try {
  for (let run = 0; run < Number(values.repeat); run++) {
    const episode = new NativeEpisode({ backend: "cpp", build: buildPlace(place) });
    episode.reset();
    const started = performance.now();
    const opened = await client.open({ scene: episode.scene, place: { id: values.place }, cameras, ...(values.hour && { time_of_day_h: Number(values.hour) }) });
    const open_ms = performance.now() - started, first = performance.now();
    const save = ({ pictures }, name) => {
      if (!values.out) return;
      mkdirSync(values.out, { recursive: true });
      for (const { camera, time_ns, width: w, height: h, rgba } of pictures) writeFileSync(join(values.out, `${name}-${camera}-${(time_ns / 1e9).toFixed(2)}.png`), png(rgba, w, h));
    };
    const name = `${values.place}-${values.hour ?? "day"}`;
    const shot = await client.draw(episode.latest);
    const first_ms = performance.now() - first;
    save(shot, name);
    const core = [], page = [], all = [], agents = [];
    for (let step = 1; step <= Number(values.steps) && !episode.ended; step++) {
      const a = performance.now();
      episode.step(null);
      const b = performance.now();
      const drawn = await client.draw(episode.latest);
      core.push(b - a); page.push(drawn.draw_ms); all.push(performance.now() - b);
      agents.push(episode.latest.observation.agents.length);
      if (Number(values.every) && step % Number(values.every) === 0) save(drawn, name);
    }
    result.renderer = opened.renderer; result.missing = opened.missing;
    result.runs.push({ open_ms, open_page_ms: opened.open_ms, first_ms, agents, core, page, all, end: episode.endReason });
    episode.close();
  }
  console.log(JSON.stringify(result));
} finally { await client.close(); }
