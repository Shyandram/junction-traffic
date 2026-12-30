// Renders a replay in headless Studio (CPU WebGL) from a fixed orbit camera and writes numbered PNG frames.
//   node scripts/g8-render-replay.mjs --replay <replay.jsonl> --out <dir> --from <s> --to <s> [--step <s>] [--caption-origin <s>]
//     [--target x,y,z] [--distance m] [--yaw rad] [--pitch rad] [--size 1280x720] [--port 4411] [--title <text>]
// Times are replay seconds (the scrubber). The caption shows milliseconds since --caption-origin. Only a scratch Studio and
// browser are started; port 4400 is never touched.
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { launch, until } from "./demo-cdp.mjs";

const { values } = parseArgs({ options: {
  replay: { type: "string" }, out: { type: "string" }, from: { type: "string" }, to: { type: "string" }, step: { type: "string", default: "0.005" },
  "caption-origin": { type: "string", default: "0" }, target: { type: "string", default: "65,0,2" }, distance: { type: "string", default: "24" },
  yaw: { type: "string", default: "1.2" }, pitch: { type: "string", default: "0.3" }, size: { type: "string", default: "1280x720" },
  port: { type: "string", default: "4411" }, title: { type: "string", default: "" }, "speed-label": { type: "string", default: "" },
} });
for (const key of ["replay", "out", "from", "to"]) if (!values[key]) throw new Error(`--${key} is required`);
const [width, height] = values.size.split("x").map(Number);
const out = resolve(values.out);
await mkdir(out, { recursive: true });
const times = [];
for (let t = Number(values.from); t <= Number(values.to) + 1e-9; t += Number(values.step)) times.push(Math.round(t * 1e6) / 1e6);

const b = await launch({ port: Number(values.port), width, height });
const { send, evaluate, shot, delay } = b;
try {
  await b.goto();
  const { root } = await send("DOM.getDocument", { depth: 1 });
  const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector: "#fileInput" });
  await send("DOM.setFileInputFiles", { nodeId, files: [resolve(values.replay)] });
  await until(() => evaluate(() => document.querySelector("#sourceKind")?.textContent === "重播" && document.querySelector("#timeLabel").textContent.includes("/")),
    "replay opened", 120_000);
  // A quiet picture: no panels, HUD or help; only the 3D canvas filling the viewport plus our caption.
  await evaluate(({ title }) => {
    document.activeElement?.blur?.();
    const style = document.createElement("style");
    style.textContent = `
      body > header, #hud, .camera-bar, #helpCard, .timeline, #workspaceTransport, aside, nav, [role="tablist"], .toast { display: none !important; }
      #viewport { position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; }
      #view { width: 100vw !important; height: 100vh !important; }
      #g8caption { position: fixed; left: 24px; bottom: 56px; z-index: 99999; color: #fff; font: 600 22px/1.35 system-ui, sans-serif;
        text-shadow: 0 1px 3px #000, 0 0 8px #000; white-space: pre; }
      #g8title { position: fixed; left: 24px; top: 18px; z-index: 99999; color: #fff; font: 700 24px/1.3 system-ui, sans-serif; text-shadow: 0 1px 3px #000, 0 0 8px #000; }`;
    document.head.append(style);
    const caption = Object.assign(document.createElement("div"), { id: "g8caption" });
    const heading = Object.assign(document.createElement("div"), { id: "g8title", textContent: title });
    document.body.append(caption, heading);
    // The replay-mode note under the canvas is not part of the picture.
    for (const element of document.querySelectorAll("body *")) {
      if (element.children.length === 0 && element.textContent.startsWith("重播不能改規則")) element.style.display = "none";
    }
  }, { title: values.title });
  await evaluate(() => { document.querySelector("#playButton")?.getAttribute("aria-label") === "暫停" && document.querySelector("#playButton").click(); });
  await b.resize(width, height);
  const [tx, ty, tz] = values.target.split(",").map(Number);
  const setup = () => evaluate(({ tx, ty, tz, distance, yaw, pitch }) => {
    const camera = globalThis.junctionStudioProbe.camera();
    camera.setMode("orbit");
    camera.target = [tx, ty, tz]; camera.distance = distance; camera.yaw = yaw; camera.pitch = pitch;
  }, { tx, ty, tz, distance: Number(values.distance), yaw: Number(values.yaw), pitch: Number(values.pitch) });
  const origin = Number(values["caption-origin"]);
  let index = 0;
  for (const time of times) {
    await setup();
    await evaluate(({ time, text }) => {
      const scrubber = document.querySelector("#scrubber");
      scrubber.value = String(time);
      scrubber.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("#g8caption").textContent = text;
    }, { time, text: `${((time - origin) * 1000).toFixed(0).padStart(4)} ms${values["speed-label"] ? `\n${values["speed-label"]}` : ""}` });
    await delay(260); // two or three animation frames at CPU-WebGL speed
    await shot(`${out}/frame-${String(index++).padStart(4, "0")}.png`);
  }
  console.log(`wrote ${index} frames to ${out}`);
} finally {
  await b.close();
}
