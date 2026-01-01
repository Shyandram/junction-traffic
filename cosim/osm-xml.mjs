// OSM JSON (API 0.6 map.json or Overpass `out body`) → OSM XML for netconvert.
// Only nodes, ways and relations are written; every tag is kept so netconvert
// sees the same lanes, oneway, maxspeed and traffic_signals as the core.

const escape = value => String(value).replace(/[&<>"']/g, character =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[character]);

const tags = element => Object.entries(element.tags ?? {})
  .map(([key, value]) => `    <tag k="${escape(key)}" v="${escape(value)}"/>`);

function open(name, attributes, children) {
  const text = Object.entries(attributes).filter(([, value]) => value !== undefined)
    .map(([key, value]) => ` ${key}="${escape(value)}"`).join("");
  return children.length ? [`  <${name}${text}>`, ...children, `  </${name}>`] : [`  <${name}${text}/>`];
}

export function osmJsonToXml(snapshot) {
  const elements = snapshot.elements;
  if (!Array.isArray(elements)) throw new Error("OSM snapshot has no elements array");
  const nodes = new Map();
  const ways = [];
  const relations = [];
  for (const element of elements) {
    if (element.type === "node") nodes.set(element.id, element);
    else if (element.type === "way") ways.push(element);
    else if (element.type === "relation") relations.push(element);
  }
  // Overpass `out geom` puts coordinates on the way instead of separate nodes.
  for (const way of ways) {
    way.geometry?.forEach((point, index) => {
      const id = way.nodes?.[index];
      if (id !== undefined && !nodes.has(id) && point) nodes.set(id, { type: "node", id, lat: point.lat, lon: point.lon });
    });
  }
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<osm version="0.6" generator="trafsim-cosim">'];
  const bounds = snapshot.bounds;
  if (bounds) lines.push(`  <bounds minlat="${bounds.minlat}" minlon="${bounds.minlon}" maxlat="${bounds.maxlat}" maxlon="${bounds.maxlon}"/>`);
  for (const node of [...nodes.values()].sort((a, b) => a.id - b.id)) {
    if (!Number.isFinite(node.lat) || !Number.isFinite(node.lon)) continue;
    lines.push(...open("node", { id: node.id, lat: node.lat, lon: node.lon, version: node.version ?? 1, visible: "true" }, tags(node)));
  }
  for (const way of ways) {
    const missing = (way.nodes ?? []).filter(id => !nodes.has(id));
    if (missing.length) throw new Error(`Way ${way.id} references ${missing.length} node(s) missing from the snapshot`);
    lines.push(...open("way", { id: way.id, version: way.version ?? 1, visible: "true" },
      [...way.nodes.map(id => `    <nd ref="${id}"/>`), ...tags(way)]));
  }
  for (const relation of relations) {
    lines.push(...open("relation", { id: relation.id, version: relation.version ?? 1, visible: "true" },
      [...(relation.members ?? []).map(member =>
        `    <member type="${escape(member.type)}" ref="${member.ref}" role="${escape(member.role ?? "")}"/>`), ...tags(relation)]));
  }
  lines.push("</osm>", "");
  return { xml: lines.join("\n"), nodes: nodes.size, ways: ways.length, relations: relations.length };
}
