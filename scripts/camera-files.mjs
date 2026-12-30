// Offline renderer checks only. Unlike Studio, this does not import the scenario builder or serve a simulation API.
import { readFile, realpath } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = await realpath(fileURLToPath(new URL("../", import.meta.url)));
const types = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json",
  ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".jmsh": "application/octet-stream", ".bin": "application/octet-stream" };
const serve = createServer(async (request, response) => {
  const path = request.url.split("?")[0];
  const reject = () => response.writeHead(404).end();
  if (request.method !== "GET" || !(path === "/camera.html" ||
      /^\/(js|sandbox|library|physics)\/([\w-]+\/)*[\w.-]+\.js$/.test(path) ||
      /^\/assets\/(street|textures|meshes)\/[\w-]+\.(png|webp|jpg|json|jmsh|bin)$/.test(path))) return reject();
  const file = join(root, /^\/(physics|library)\//.test(path) ? "" : "studio", path);
  try {
    if (await realpath(file) !== file) return reject();
    const bytes = await readFile(file);
    response.writeHead(200, { "Content-Type": types[extname(file)] }).end(bytes);
  } catch { reject(); }
});
serve.listen(0, "127.0.0.1", () => console.log("http://127.0.0.1:" + serve.address().port));
