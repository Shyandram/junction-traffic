// What a reader is told instead of a program's id: what the thing is and where it is. One helper for every list, card,
// message and label; the id stays on hover, for looking it up.
import { junctionTitle, laneName } from "../place-junctions.js";
import { variantLabel } from "../render/models.js";

const KINDS = { car: "Car", motorcycle: "Motorcycle", bicycle: "Bicycle", pedestrian: "Pedestrian", heavy_vehicle: "Truck", bus: "Bus",
  articulated_vehicle: "Articulated truck", obstacle: "Obstacle" };
// An id: a word joined on by ":", ">" or "-" to more, or the driven car's own.
const ID = /(?<![\w.\/])(?:(?:object:)?[A-Za-z][A-Za-z_]*(?:[-:>][\w>]+)+|ego(?![\w-]))/gu;

export function colorWord(hex) {
  const rgb = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/iu.exec(hex ?? "");
  if (!rgb) return "";
  const [r, g, b] = rgb.slice(1).map(v => parseInt(v, 16));
  const high = Math.max(r, g, b), low = Math.min(r, g, b);
  if (high - low < 30) return high > 200 ? "White" : high > 160 ? "Silver" : high > 80 ? "Grey" : "Black";
  const hue = 60 * (high === r ? ((g - b) / (high - low) + 6) % 6 : high === g ? (b - r) / (high - low) + 2 : (r - g) / (high - low) + 4);
  return hue < 15 || hue >= 330 ? "Red" : hue < 38 ? (high > 170 ? "Orange" : "Brown") : hue < 70 ? (high > 210 ? "Yellow" : "Gold")
    : hue < 170 ? "Green" : hue < 260 ? "Blue" : "Purple";
}

// The rows of a lane picker. names: id → name, as the preview gives them.
export function laneChoices(ids, names = {}) {
  const word = id => names[id] ?? "Unnamed lane";
  return ids.map(id => {
    const alike = ids.filter(other => word(other) === word(id));
    return { value: id, text: alike.length > 1 ? `${word(id)}（${alike.indexOf(id) + 1}）` : word(id), title: id };
  });
}

// What a vehicle does at a movement, by the angles the driving panel's answer uses (port/place-observation.mjs).
const STRAIGHT_RAD = Math.PI / 6, BACK_RAD = 5 * Math.PI / 6;
const DOES = { through: "Straight", left: "Left", right: "Right", uturn: "U-turn" };
function turnOf(movement, from, to) {
  if (DOES[movement.turn]) return movement.turn;
  const a = from?.centerline_m?.slice(-2), b = to?.centerline_m?.slice(0, 2);
  if (a?.length !== 2 || b?.length !== 2) return null;
  const heading = ([p, q]) => Math.atan2(q[1] - p[1], q[0] - p[0]);
  const angle = Math.atan2(Math.sin(heading(b) - heading(a)), Math.cos(heading(b) - heading(a)));
  return Math.abs(angle) < STRAIGHT_RAD ? "through" : Math.abs(angle) > BACK_RAD ? "uturn" : angle > 0 ? "left" : "right";
}

// map: the scene's; colorOf(agent): the paint it is drawn in, or null where colours mean something else.
export function makeNames({ map = null, colorOf = () => null } = {}) {
  const byId = rows => new Map((rows ?? []).map(row => [row.id, row]));
  const lanes = byId(map?.lanes), movements = byId(map?.movements), junctions = byId(map?.unsignalized_junctions),
    groups = byId(map?.signal_groups), lines = byId(map?.stop_lines), crosswalks = byId(map?.crosswalks);
  const seen = new Map();

  const street = laneId => lanes.get(laneId)?.source_name ?? null;
  const streetOr = laneId => street(laneId) ?? "Unnamed street";
  const crossing = laneIds => {
    const named = [...new Set(laneIds.map(street).filter(Boolean))];
    return named.length ? junctionTitle({ approaches: named.map(name => ({ name })) }) : null;
  };
  const lanesOf = movementIds => (movementIds ?? []).flatMap(id => {
    const row = movements.get(id);
    return row ? [row.incoming_lane_id, row.outgoing_lane_id] : [];
  });

  function agentName(agent) {
    if (agent.id === "ego") return "Your vehicle";
    const kind = variantLabel(agent.variant) ?? KINDS[agent.type] ?? "Vehicle";
    return agent.type === "pedestrian" ? kind : [colorWord(colorOf(agent)), kind].filter(Boolean).join(" ");
  }

  function movementName(movement) {
    const from = streetOr(movement.incoming_lane_id), to = streetOr(movement.outgoing_lane_id);
    const turn = turnOf(movement, lanes.get(movement.incoming_lane_id), lanes.get(movement.outgoing_lane_id));
    if (!turn) return `From ${from} to ${to}`;
    if (from !== to) return `${DOES[turn]} from ${from} to ${to}`;
    return turn === "through" ? `Straight along ${from}` : `${DOES[turn]} on ${from}`;
  }

  function of(id) {
    if (typeof id !== "string") return null;
    const key = id.replace(/^object:/u, "");
    if (key === "ego") return "Your vehicle";
    if (seen.has(key)) return agentName(seen.get(key));
    if (lanes.has(key)) return (map?.import_metadata && laneName(map, key)) || (street(key) ? `${street(key)} lane` : "Unnamed lane");
    const movement = movements.get(key);
    if (movement) return movementName(movement);
    if (junctions.has(key)) return crossing(junctions.get(key).approaches.flatMap(row => row.lane_ids ?? [])) ?? "Junction";
    if (groups.has(key)) return `${streetOr(lanesOf(groups.get(key).movement_ids)[0])} signal`;
    if (lines.has(key)) return `${streetOr(lines.get(key).lane_id)} stop line`;
    if (crosswalks.has(key)) {
      const at = [...new Set(lanesOf(crosswalks.get(key).conflict_movement_ids).map(street).filter(Boolean))];
      return at.length ? `${at.join("／")} crosswalk` : "Crosswalk";
    }
    // Ids of a kind that is known but of a thing that is not (it left before it was seen, or the map has no row for it).
    const kind = [[/^(priority|signal|all-way|junction)[:-]/u, "Junction"], [/^phase:/u, "Signal"], [/^stop:/u, "Stop line"], [/^join:/u, "Movement"],
      [/^osm:/u, "Lane"], [/^walk-crossing:/u, "Crosswalk"], [/^walker-/u, "Pedestrian"], [/^(site-trip|trip|flow)-/u, "Vehicle"]]
      .find(([pattern]) => pattern.test(key));
    return kind ? kind[1] : null;
  }

  return {
    see(agents) {
      for (const agent of agents ?? []) if (agent?.id !== undefined) seen.set(String(agent.id), { ...seen.get(String(agent.id)), ...agent });
    },
    of,
    call: (id, word) => (of(id) === null || /^(Junction|Lane)$/u.test(of(id)) ? word : of(id)),
    // A card's title, rows and notes in words. A row that only gives a number for looking up goes to the details, which keep ids.
    card(content) {
      const say = text => (typeof text === "string" ? text.replace(ID, id => of(id) ?? id).replace(/^(Junction|Lane|Signal|路口|車道|號誌) (?=.*\1)/u, "") : text);
      const lookup = content.rows.filter(([name]) => ["ID", "Group", "Position"].includes(name));
      return { ...content, title: say(content.title), rows: content.rows.filter(row => !lookup.includes(row)).map(([name, value, ...rest]) => [name, say(value), ...rest]),
        ...(content.footnotes && { footnotes: content.footnotes.map(say) }),
        ...((content.details || lookup.length) && { details: [...(content.details ?? []), ...lookup.map(([name, value]) => [name, value])] }) };
    },
    plain: text => (typeof text === "string" ? text.replace(ID, id => of(id) ?? id) : text),
  };
}
