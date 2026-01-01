// LiveEvents excerpts and the day-exclusion rule (plan R10).
import { parseMapXml } from "./map-xml.mjs";
import { parseMileKm } from "./meso-data-vd.mjs";

const childOf = (element, name) => element?.children.find((child) => child.name === name);
const textOf = (element, name) => childOf(element, name)?.text.trim() ?? null;

function readEvent(element) {
  const road = childOf(childOf(element, "Location"), "FreeExpressHighway");
  return {
    id: textOf(element, "EventID"),
    title: textOf(element, "EventTitle") ?? "",
    road: textOf(road, "Road"),
    direction: textOf(road, "Direction"), // the section's direction; a nested <Ramp><Direction> is not read
    start_km: textOf(road, "StartKM"),
    end_km: textOf(road, "EndKM"),
    blocked_lanes: textOf(childOf(element, "Impact"), "BlockedLanes"),
  };
}

export function parseLiveEvents(xmlText) {
  const root = parseMapXml(xmlText);
  if (root.name !== "LiveEventList") throw new SyntaxError("Expected a LiveEventList XML document");
  return { updated_at: textOf(root, "UpdateTime"), events: (childOf(root, "LiveEvents")?.children ?? []).filter((e) => e.name === "LiveEvent").map(readEvent) };
}

const onCorridorRoad = (event, corridor) => event.road === corridor.road_name && corridor.event_directions.includes(event.direction);

// Keeps <LiveEvent> elements on the corridor's road and directions, with the whitespace convention of the VD excerpts.
export function excerptEvents(xmlText, corridor) {
  return xmlText.replace(/[ \t\r\n]*<LiveEvent>[\s\S]*?<\/LiveEvent>/g, (element) => {
    const [event] = parseLiveEvents(`<LiveEventList><LiveEvents>${element}</LiveEvents></LiveEventList>`).events;
    return onCorridorRoad(event, corridor) ? element : "";
  });
}

// BlockedLanes is a token list in the archive, not a number: values seen on 2026-11-22 include "-1", "0", "0,1",
// "0,1,RS", "RS", "LS" and "111111", so R10's "BlockedLanes > 0" cannot be applied literally.
// Ruling after the Tasks 8+9 review [假設, pending the TDX 即時路況資料標準 2.0 definition]: "-1" or empty means
// nothing is blocked; a shoulder-only value (RS, LS, or only those) does not block, since a shoulder event barely
// reduces mainline capacity; any travel-lane index (0 included) blocks; 111111, 255 and any other unknown token block
// (conservative). The "anything but -1 blocks" reading is kept alongside it for Task 10's sufficiency report.
const SHOULDERS = new Set(["RS", "LS"]);
export function blockedLaneTokens(value) {
  return String(value ?? "").split(",").map((t) => t.trim()).filter((t) => t !== "" && t !== "-1");
}
export const isBlocking = (event) => blockedLaneTokens(event.blocked_lanes).some((token) => !SHOULDERS.has(token));
export const isBlockingAnyToken = (event) => blockedLaneTokens(event.blocked_lanes).length > 0;

// An event on the corridor road and direction without StartKM or EndKM cannot be placed on the corridor.
const placeable = (event) => Boolean(event.start_km) && Boolean(event.end_km);

// KM overlap uses [min(start,end), max(start,end)], since StartKM can exceed EndKM.
function overlaps(event, corridor) {
  const a = parseMileKm(event.start_km);
  const b = parseMileKm(event.end_km);
  return Math.min(a, b) <= corridor.to_km && Math.max(a, b) >= corridor.from_km;
}

// One excerpt per sample file. R10: exclude on any overlapping blocking event (see isBlocking); weather minutes count
// the samples with an overlapping event whose EventTitle contains 天候, and never exclude by themselves. Corridor
// events without a KM are listed as unplaceable and do not exclude.
export function eventDay(excerpts, corridor) { // corridor added: the KM window is not in the excerpts
  const blocking = new Set();
  const blockingAnyToken = new Set();
  const unplaceable = new Set();
  let weather = 0;
  const sorted = (set) => [...set].sort();
  for (const xml of excerpts) {
    const onRoad = parseLiveEvents(xml).events.filter((event) => onCorridorRoad(event, corridor));
    for (const event of onRoad) if (!placeable(event)) unplaceable.add(event.id);
    const events = onRoad.filter((event) => placeable(event) && overlaps(event, corridor));
    for (const event of events) {
      if (isBlocking(event)) blocking.add(event.id);
      if (isBlockingAnyToken(event)) blockingAnyToken.add(event.id);
    }
    if (events.some((event) => event.title.includes("天候"))) weather++;
  }
  return {
    exclude: blocking.size > 0, blocking_event_ids: sorted(blocking), blocking_event_ids_any_token: sorted(blockingAnyToken),
    unplaceable_event_ids: sorted(unplaceable), weather_event_minutes: weather,
  };
}
