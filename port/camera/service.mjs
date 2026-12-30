// Cameras for a driving program: the core's frames go in, bare pictures come out. One browser without a window draws them on the
// graphics card with the project's own view of the place (studio/js/camera-page.js).
//
//   node port/camera/service.mjs [--angle vulkan|gl-egl|swiftshader]
//
// stdin, one JSON object a line, answered in order:
//   { "type": "open", "scene": <the core's scene record>, "place": { "id" }, "cameras": [...], "time_of_day_h": 13 }
//     -> { "type": "opened", "renderer", "missing", "open_ms" }
//   { "type": "frame", "frame": <the core's frame record> }
//     -> { "type": "pictures", "pictures": [{ "camera", "time_ns", "width", "height" }], "draw_ms", "bytes": N } and then N bytes:
//        the pictures one after the other, 4 bytes a pixel (red, green, blue, 255), the LOWEST row first.
//   An "error" answer has a message; the service goes on. It ends with its stdin.
// The first frame gives one instant, every later one two: halfway since the last frame, and the frame (camera-instants.js).
// Drawing without a graphics card is refused unless --angle swiftshader asks for it: it is a hundred times slower.
import { once } from "node:events";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

import { launch } from "../../scripts/demo-cdp.mjs";
import { softwareRenderer } from "../../studio/js/ui/view-look.js";

const { angle } = parseArgs({ options: { angle: { type: "string", default: "vulkan" } } }).values;
const say = message => process.stdout.write(`${JSON.stringify(message)}\n`);

// The page posts a frame's pictures here, and they go on to stdout as they come.
let posted = false;
const pictures = createServer(async (request, response) => {
  const about = JSON.parse(decodeURIComponent(request.url.slice(request.url.indexOf("?") + 1)));
  posted = true;
  say({ type: "pictures", ...about, bytes: Number(request.headers["content-length"] ?? 0) });
  for await (const part of request) if (!process.stdout.write(part)) await once(process.stdout, "drain");
  response.end();
});
await new Promise(done => pictures.listen(0, "127.0.0.1", done));
const address = `http://127.0.0.1:${pictures.address().port}`;

let browser = null;
async function startBrowser() {
  const started = await launch({ port: 0, width: 64, height: 64, angle, allow: [address] });
  try {
    await started.send("Page.navigate", { url: `${started.base}/camera.html` });
    await started.until(() => started.evaluate(() => Boolean(globalThis.cameraPage)), "the camera page", 30_000);
    const name = await started.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl2"), info = gl?.getExtension("WEBGL_debug_renderer_info");
      return gl ? gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : "none";
    });
    // The browser is no longer asked about its requests: it would send every picture a second time over that channel. Names of other
    // machines still lead nowhere (demo-cdp.mjs), and the page asks for nothing but its own files.
    await started.send("Network.disable");
    if (angle !== "swiftshader" && (name === "none" || softwareRenderer(name))) throw new Error(`the browser found no graphics card (it draws with: ${name})`);
    return started;
  } catch (error) {
    await started.close();
    throw error;
  }
}

async function answer(line) {
  posted = false;
  const { type, ...message } = JSON.parse(line);
  if (type === "open") {
    browser ??= await startBrowser();
    // Opening a place can take longer than one question to the browser may: it is started, and then asked about.
    await browser.evaluate(text => {
      const opening = globalThis.opening = {};
      globalThis.cameraPage.open(JSON.parse(text)).then(done => { opening.done = done; }, error => { opening.error = String(error?.message ?? error); });
    }, JSON.stringify(message));
    const { done, error } = await browser.until(() => browser.evaluate(() => (globalThis.opening.done || globalThis.opening.error) && globalThis.opening), "the place", 300_000);
    if (error) throw new Error(error);
    say({ type: "opened", ...done });
  } else if (type === "frame") {
    if (!browser) throw new Error("frame before open");
    await browser.evaluate((text, to) => globalThis.cameraPage.draw(text, to), JSON.stringify(message.frame), address);
  } else throw new Error(`unknown message type ${type}`);
}

let gone = false;
process.stdout.on("error", () => { gone = true; });
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (gone) break;
  if (line.trim()) await answer(line).catch(error => {
    // Pictures half sent cannot be told from the next answer.
    if (posted) { process.stderr.write(`${error.stack}\n`); process.exit(1); }
    say({ type: "error", message: String(error?.message ?? error) });
  });
}
await browser?.close();
process.exit(0);
