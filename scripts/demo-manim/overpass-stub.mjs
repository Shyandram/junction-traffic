// A tiny stand-in for an Overpass service, for recording the region-select clip without hitting the public servers.
// It answers every query with the elements of one local OpenStreetMap snapshot (an Overpass-style JSON file).
//   node scripts/demo-manim/overpass-stub.mjs <snapshot.json> [port]
// Then start Studio with JUNCTION_OVERPASS_URL=http://127.0.0.1:<port>/api/interpreter
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

const [file, port = "4412"] = process.argv.slice(2);
if (!file) throw new Error("usage: overpass-stub.mjs <snapshot.json> [port]");
const snapshot = JSON.parse(await readFile(file, "utf8"));
const body = JSON.stringify({ version: 0.6, generator: "overpass-stub", osm3s: snapshot.osm3s, elements: snapshot.elements });
createServer((request, response) => {
  request.resume();
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(body);
}).listen(Number(port), "127.0.0.1", () => console.log(`Overpass stub on http://127.0.0.1:${port}/api/interpreter`));
