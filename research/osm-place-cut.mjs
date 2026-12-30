// Makes the committed snapshot of a place from a raw Overpass answer: contact tags out, the traffic area and the fetched box
// written in, and the place's own corrections put on (edits.json: every one names its source).
//   node research/osm-place-cut.mjs RAW FIXTURE_DIR minlat,minlon,maxlat,maxlon DRAWN_BOX
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { removeContactTags } from "./site-overpass.mjs";

// edits: [{ way_id, tags, from_node?, from_m?, new_way_id?, new_node_id?, node_tags? } or { node_id, tags?, to? }]. With from_node the way is cut there and the part after it,
// under new_way_id, takes the tags; with from_m as well, that many metres beyond the node, on the line to the next one. With node_tags the way
// is not cut: the new node carries them (a stop sign). { node_id, tags?, to? } corrects a node, to: its new
// [lat, lon]. A tag that is null is taken off.
const put = (row, tags) => { row.tags = Object.fromEntries(Object.entries({ ...row.tags, ...tags }).filter(([, value]) => value !== null)); };
export function applyEdits(elements, edits) {
  const nodes = new Map(elements.filter(row => row.type === "node").map(row => [row.id, row]));
  for (const { way_id, node_id, to, tags, node_tags, from_node, from_m, new_way_id, new_node_id } of edits) {
    if (node_id !== undefined) {
      if (!nodes.has(node_id)) throw new Error(`No node ${node_id} to correct`);
      if (tags) put(nodes.get(node_id), tags);
      if (to) [nodes.get(node_id).lat, nodes.get(node_id).lon] = to;
      continue;
    }
    const way = elements.find(row => row.type === "way" && row.id === way_id);
    if (!way) throw new Error(`No way ${way_id} to correct`);
    if (from_node === undefined) { put(way, tags); continue; }
    let at = way.nodes.indexOf(from_node);
    if (at >= 0 && from_m) {
      const [a, b] = [nodes.get(from_node), nodes.get(way.nodes[at + 1])], metres = 6371008.8 * Math.PI / 180;
      const share = b && from_m / Math.hypot((b.lat - a.lat) * metres, (b.lon - a.lon) * metres * Math.cos(a.lat * Math.PI / 180));
      if (!(share < 1)) throw new Error(`No ${from_m} m of way ${way_id} beyond node ${from_node}`);
      const middle = key => Number((a[key] + (b[key] - a[key]) * share).toFixed(7));
      const node = { type: "node", id: new_node_id, lat: middle("lat"), lon: middle("lon"), ...(node_tags && { tags: node_tags }) };
      elements.push(node);
      nodes.set(node.id, node);
      way.nodes.splice(++at, 0, new_node_id);
      if (node_tags) continue;
    }
    if (at <= 0 || at >= way.nodes.length - 1) throw new Error(`Way ${way_id} cannot be cut at node ${from_node}`);
    elements.push({ type: "way", id: new_way_id, nodes: way.nodes.slice(at), tags: way.tags });
    put(elements.at(-1), tags);
    way.nodes = way.nodes.slice(0, at + 1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [raw, directory, ...boxes] = process.argv.slice(2);
  const [bounds, drawn_bounds] = boxes.map(text => { const [minlat, minlon, maxlat, maxlon] = text.split(",").map(Number); return { minlat, minlon, maxlat, maxlon }; });
  const { version, osm3s, elements } = JSON.parse(readFileSync(raw, "utf8"));
  const removed = removeContactTags(elements), path = join(directory, "edits.json");
  const edits = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")).edits : [];
  applyEdits(elements, edits);
  const text = JSON.stringify({ version, osm3s, bounds, drawn_bounds, elements });
  writeFileSync(join(directory, "osm.json"), text);
  const count = type => elements.filter(row => row.type === type).length;
  console.log(JSON.stringify({ sha256: createHash("sha256").update(text).digest("hex"), nodes: count("node"), ways: count("way"),
    relations: count("relation"), removed_contact_tags: removed, edits: edits.length, bytes: Buffer.byteLength(text) }));
}
