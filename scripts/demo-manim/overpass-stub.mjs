// A tiny stand-in for an Overpass service, for recording the region-select clip without hitting the public servers.
// It answers every query with the elements of local OpenStreetMap snapshots (Overpass-style JSON files, merged).
//   node scripts/demo-manim/overpass-stub.mjs <snapshot.json>[,<more.json>] [port]
// Then start Studio with JUNCTION_OVERPASS_URL=http://127.0.0.1:<port>/api/interpreter
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

const [file, port = "4412"] = process.argv.slice(2);
if (!file) throw new Error("usage: overpass-stub.mjs <snapshot.json> [port]");
const snapshots = await Promise.all(file.split(",").map(async path => JSON.parse(await readFile(path, "utf8"))));
const elements = [...new Map(snapshots.flatMap(row => row.elements).map(element => [`${element.type}/${element.id}`, element])).values()];
const body = JSON.stringify({ version: 0.6, generator: "overpass-stub", osm3s: snapshots[0].osm3s, elements });
createServer((request, response) => {
  request.resume();
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(body);
}).listen(Number(port), "127.0.0.1", () => console.log(`Overpass stub on http://127.0.0.1:${port}/api/interpreter`));
