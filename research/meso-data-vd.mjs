// VD inventory and VDLive selection and excerpts for the N3S corridor (plan Task 8, R11).

// VD.xml writes `31+100`, LiveEvents `33K+500`, ETag.xml `0k+500`.
export function parseMileKm(text) {
  const match = /^(\d+)[Kk]?\+(\d{1,3})$/.exec(String(text).trim());
  if (!match) throw new Error(`unreadable mileage ${text}`);
  return Number(match[1]) + Number(match[2]) / 1000;
}

// R11 roles (ruling after the Tasks 8+9 review) [推導]: mainline = the VD id has `-M-` or `-N-` AND the link id's
// seventh character (index 6) is "0"; `-I-` (入口) and `-O-` (出口) are ramps; `-A-` stations are connectors.
// Cross-tab of the 2025-04-28 inventory (VD_0000, 37 stations in N3 S 24–45): all 20 `-M-`/`-N-` stations have link
// digit 0, and all 13 `-I-`/`-O-` and 4 `-A-` stations have link digit 1. Any disagreement throws.
function r11Role({ id, link_id: linkId }) {
  const mainlineId = /-[MN]-/.test(id);
  const mainlineLink = String(linkId)[6] === "0";
  if (mainlineId !== mainlineLink) throw new Error(`R11: ${id} and link ${linkId} disagree on mainline`);
  if (mainlineId) return "mainline";
  if (/-[IO]-/.test(id)) return "ramp";
  if (/-A-/.test(id)) return "connector";
  throw new Error(`R11: ${id} has no mainline, ramp or connector token`);
}

// Select by road, direction and LocationMile, not by ID pattern (plan Task 8); roles are assigned inside the window.
export function selectCorridorDetectors(inventoryRows, corridor) {
  return inventoryRows
    .filter((row) => row.road_id === corridor.road_id && row.road_direction === corridor.direction)
    .map((row) => ({ id: row.id, link_id: row.link_id, lanes: row.lane_count, km: parseMileKm(row.location_mile) }))
    .filter((row) => row.km >= corridor.from_km && row.km <= corridor.to_km)
    .map((row) => ({ ...row, role: r11Role(row) }))
    .sort((a, b) => a.km - b.km || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// Drops the non-selected elements together with the whitespace run before each, so every kept byte is a byte of
// the source in the same order (the wugu-vd fixture convention).
function excerptElements(xmlText, tag, keep) {
  const pattern = new RegExp(`[ \\t\\r\\n]*<${tag}>[\\s\\S]*?</${tag}>`, "g");
  return xmlText.replace(pattern, (element) => {
    const id = /<VDID>([^<]*)<\/VDID>/.exec(element)?.[1];
    if (id === undefined) throw new Error(`excerpt: <${tag}> without VDID`);
    return keep.has(id.trim()) ? element : "";
  });
}

export const excerptVdLive = (xmlText, ids) => excerptElements(xmlText, "VDLive", new Set(ids));
export const excerptVdInventory = (xmlText, ids) => excerptElements(xmlText, "VD", new Set(ids));
