// Small headless-Chromium driver over raw CDP, used by the demo recorder and the usability walkthrough.
// It starts its own Studio server and its own browser; it never touches port 4400.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { removeAtEnd, spawnGuarded, stopGuarded } from "./guarded-spawn.mjs";

export const root = resolve(new URL("..", import.meta.url).pathname);

async function chromePath() {
  if (process.env.CHROME && existsSync(process.env.CHROME)) return process.env.CHROME;
  const cache = join(homedir(), ".cache", "ms-playwright");
  const names = (await readdir(cache).catch(() => [])).filter(name => name.startsWith("chromium_headless_shell-")).sort().reverse();
  for (const name of names) {
    const path = join(cache, name, "chrome-headless-shell-linux64", "chrome-headless-shell");
    if (existsSync(path)) return path;
  }
  throw new Error("headless chromium not found");
}

// The limits only catch a page that hangs. A shared, busy machine is several times slower than an idle one.
const PATIENCE = 5;

export async function until(check, label, timeout = 15_000) {
  const deadline = Date.now() + timeout * PATIENCE;
  do {
    const value = await check();
    if (value) return value;
    await delay(80);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}

// options: { port, width, height, studioEnv, network } (network: true lets the page reach OpenStreetMap tiles; default is offline)
export async function launch(options = {}) {
  // angle: the WebGL backend; software by default, "vulkan" or "gl-egl" for a machine whose graphics card is to be used.
  // allow: other local addresses the page may reach.
  const { port = 4410, width = 1440, height = 900, studioEnv = {}, network = false, angle = "swiftshader", allow = [] } = options;
  const children = [];
  const spawnLogged = (file, args, env = {}) => {
    const child = spawnGuarded(file, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
    const logs = { stdout: "", stderr: "" };
    for (const stream of ["stdout", "stderr"]) child[stream].on("data", chunk => { logs[stream] += chunk; });
    children.push(child);
    removal.alsoStop(child);
    return { child, logs };
  };
  const scratch = await mkdtemp(join(tmpdir(), "junction-demo-"));
  const removal = removeAtEnd([scratch]); // the profile and all goes when this script ends
  const server = options.cameraOnly ? ["scripts/camera-files.mjs"] : ["studio/server.mjs", "--port", String(port)];
  const studio = spawnLogged(process.execPath, server, {
    JUNCTION_EXPERIMENTS_DIR: join(scratch, "experiments"), JUNCTION_SCENARIOS_DIR: join(scratch, "scenarios"), ...studioEnv,
  });
  const base = await until(() => {
    if (studio.child.exitCode !== null) throw new Error(`Studio exited: ${studio.logs.stderr}`);
    return studio.logs.stdout.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  }, "Studio HTTP");
  const profile = join(scratch, "profile");
  const browser = spawnLogged(await chromePath(), ["--headless=new", "--no-first-run", "--disable-background-networking", "--disable-sync",
    "--disable-default-apps", "--disable-extensions", "--no-proxy-server", "--password-store=basic", "--use-mock-keychain", "--no-sandbox",
    ...(network ? [] : ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"]), "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
    ...(angle === "swiftshader" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : [`--use-angle=${angle}`, "--ignore-gpu-blocklist", ...(angle === "vulkan" ? ["--enable-features=Vulkan"] : [])]), `--window-size=${width},${height}`, `--user-data-dir=${profile}`, "about:blank"]);
  const debugPort = await until(async () => {
    if (browser.child.exitCode !== null) throw new Error(`Chrome exited: ${browser.logs.stderr}`);
    return readFile(join(profile, "DevToolsActivePort"), "utf8").then(info => info.split(/\r?\n/)[0]).catch(() => null);
  }, "Chrome DevTools");
  const tabs = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then(response => response.json());
  const socket = new WebSocket(tabs.find(tab => tab.type === "page").webSocketDebuggerUrl);
  await new Promise((ok, fail) => { socket.addEventListener("open", ok, { once: true }); socket.addEventListener("error", fail, { once: true }); });
  const pending = new Map(), listeners = [], consoleErrors = [], exceptions = [];
  let commandId = 0;
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") consoleErrors.push(message.params.args.map(arg => arg.value ?? arg.description).join(" "));
    for (const listener of listeners) listener(message);
    const request = pending.get(message.id);
    if (!request) return;
    if (message.error) request.reject(new Error(message.error.message)); else request.resolve(message.result);
  });
  const send = (method, params = {}, timeoutMs = 20_000) => new Promise((ok, fail) => {
    const id = ++commandId;
    const timer = setTimeout(() => { pending.delete(id); fail(new Error(`Timed out: ${method}`)); }, timeoutMs * PATIENCE);
    pending.set(id, { resolve: value => { clearTimeout(timer); ok(value); }, reject: error => { clearTimeout(timer); fail(error); } });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (fn, ...args) => {
    const expression = typeof fn === "string" ? fn : `(${fn.toString()})(...${JSON.stringify(args)})`;
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const click = selector => evaluate(selector => {
    const element = document.querySelector(selector);
    if (!element || element.disabled || !element.getClientRects().length) throw new Error(`Unavailable control: ${selector}`);
    element.focus(); element.click();
  }, selector);
  // A real pointer click at the element centre (so hover, pointer events and canvases behave like a user).
  const pointer = async (x, y, type = "click") => {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  };
  const rect = selector => evaluate(selector => {
    const element = document.querySelector(selector);
    if (!element) return null;
    const box = element.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width, height: box.height, cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
  }, selector);
  const shot = async path => {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, Buffer.from(data, "base64"));
    return path;
  };
  await send("Runtime.enable"); await send("Page.enable"); await send("Log.enable");
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await send("Network.enable");
  if (!network) await send("Network.setBlockedURLs", { urls: ["https://*", "http://*"], urlPatterns: [base, ...allow].map(address => ({ urlPattern: `${address}/*`, block: false })) });
  const resize = (w, h) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const goto = async url => { await send("Page.navigate", { url: url ?? base }); await until(() => evaluate(() => document.readyState === "complete" && Boolean(document.querySelector("#hud")?.textContent.includes("fps"))), "Studio renderer", 30_000); };
  const close = async () => { try { socket.close(); } catch {} for (const child of children) stopGuarded(child); };
  return { base, send, evaluate, click, pointer, rect, shot, resize, goto, close, listeners, consoleErrors, exceptions, scratch, delay, until };
}
