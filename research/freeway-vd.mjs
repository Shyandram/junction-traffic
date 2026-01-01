import { parseMapXml } from "./map-xml.mjs";

function scopedElement(element, namespaces = Object.create(null)) {
  let scope = namespaces;
  for (const [attribute, value] of Object.entries(element.attributes)) {
    if (attribute !== "xmlns" && !attribute.startsWith("xmlns:")) continue;
    if (scope === namespaces) scope = Object.create(namespaces);
    scope[attribute === "xmlns" ? "" : attribute.slice(6)] = value;
  }

  const colon = element.name.indexOf(":");
  const name = element.name.slice(colon + 1);
  const namespace = colon < 0 ? (scope[""] ?? "") : scope[element.name.slice(0, colon)];
  return { element, name, namespace, scope };
}

function children(parent, name) {
  const result = [];
  for (const element of parent?.element.children ?? []) {
    if (element.name.slice(element.name.indexOf(":") + 1) !== name) continue;
    const child = scopedElement(element, parent.scope);
    if (child.namespace === parent.namespace) result.push(child);
  }
  return result;
}

function child(parent, name) {
  return children(parent, name)[0];
}

function field(node, name) {
  return child(node, name)?.element.text.trim() || null;
}

function integer(value, min = 0) {
  if (value === null || !/^[+-]?\d+$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= min ? (number || 0) : null;
}

function decimal(value, min, max) {
  if (value === null || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return null;
  const number = Number(value);
  return number >= min && number <= max ? (number || 0) : null;
}

function parseList(xml, rootName, containerName) {
  const root = scopedElement(parseMapXml(xml));
  if (root.name !== rootName || root.namespace === undefined) {
    throw new SyntaxError(`Expected a ${rootName} XML document`);
  }
  const container = child(root, containerName);
  if (!container) throw new SyntaxError(`Missing ${containerName} in ${rootName} XML`);
  return { root, container };
}

/** Read MOTC v2 static VD metadata, with one row per detector and detection link. */
export function parseFreewayVdInventory(xml) {
  const { container } = parseList(xml, "VDList", "VDs");
  return children(container, "VD").flatMap((vd) => {
    const id = field(vd, "VDID");
    if (id === null) return [];

    const detector = {
      id,
      road_id: field(vd, "RoadID"),
      location_type: integer(field(vd, "LocationType")),
      location_mile: field(vd, "LocationMile"),
      position_lon: decimal(field(vd, "PositionLon"), -180, 180),
      position_lat: decimal(field(vd, "PositionLat"), -90, 90),
    };
    const modernLinks = child(vd, "DetectionLinks");
    const links = modernLinks ? children(modernLinks, "DetectionLink") : children(child(vd, "DectionLinks"), "DectionLink");
    return links.map((link) => ({
      ...detector,
      link_id: field(link, "LinkID"),
      road_direction: field(link, "RoadDirection"),
      lane_count: integer(field(link, "LaneNum")),
    }));
  });
}

function parseLane(lane, linkId) {
  const vehicles = child(lane, "Vehicles");
  return {
    id: integer(field(lane, "LaneID")),
    link_id: linkId,
    type: integer(field(lane, "LaneType")),
    speed_kph: integer(field(lane, "Speed")),
    occupancy_pct: decimal(field(lane, "Occupancy"), 0, 100),
    vehicle_classes: vehicles ? children(vehicles, "Vehicle").map((vehicle) => ({
      type: field(vehicle, "VehicleType"),
      count: integer(field(vehicle, "Volume")),
      speed_kph: integer(field(vehicle, "Speed")),
    })) : null,
  };
}

/** Read a MOTC v2 live VD snapshot while preserving the feed's timestamp offsets. */
export function parseFreewayVdLive(xml) {
  const { root, container } = parseList(xml, "VDLiveList", "VDLives");
  const detectors = children(container, "VDLive").flatMap((vd) => {
    const id = field(vd, "VDID");
    if (id === null) return [];

    const lanes = children(child(vd, "LinkFlows"), "LinkFlow").flatMap((link) => {
      const linkId = field(link, "LinkID");
      return children(child(link, "Lanes"), "Lane").map((lane) => parseLane(lane, linkId));
    });
    return [{ id, status: integer(field(vd, "Status") ?? field(vd, "status")), collected_at: field(vd, "DataCollectTime"), lanes }];
  });

  return { updated_at: field(root, "UpdateTime"), interval_s: integer(field(root, "UpdateInterval"), -1), detectors };
}
