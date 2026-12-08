// Draws the road builder canvas (2D context). Reads the scene the controller exposes; changes nothing. Colours come from CSS
// variables (studio.css and builder.css) so the page theme stays in one place.
import { junctionCorners } from "./builder-corners.js";
import { offsetPolyline, sliceByS, polylineLength } from "./builder-geom.js";
import { junctionAt, nodeArms, roadHalfWidth, roadPoints } from "./builder-model.js";
import { drawMarkers, drawSpeedBands } from "./builder-render-extras.js";
import { drawPieces } from "./builder-render-pieces.js";
import { gridLines, scaleBar, worldToScreen } from "./builder-view.js";

const CONTROL_SHORT = { none: "", priority: "優先", yield: "讓", stop: "停", all_way_stop: "四向停", signal: "號誌" };

export function readColors(element) {
  const style = getComputedStyle(element);
  const get = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
  return { base: get("--bld-ground", "#182329"), grid: get("--line", "#34414d"), asphalt: get("--bld-asphalt", "#2f3a45"), kerb: get("--bld-kerb", "#7d8c98"),
    lane: get("--bld-lane", "#c9d3da"), centre: get("--orange", "#ffbc81"), ink: get("--ink", "#eff4f7"), muted: get("--muted", "#b6c2cc"), green: get("--green", "#86e3cd"),
    orange: get("--orange", "#ffbc81"), red: get("--red", "#ffad9d"), cyan: get("--cyan", "#89d9e7"), panel: get("--panel", "#171d23") };
}

const cornerCache = new WeakMap();
function cornersOf(doc) {
  if (!cornerCache.has(doc)) cornerCache.set(doc, new Map(doc.nodes.map(node => [node.id, junctionCorners(doc, node.id)])));
  return cornerCache.get(doc);
}

// Metres to leave unmarked at the end of a road that meets a junction (the width of the widest other road).
function setback(doc, road, node) {
  const arms = nodeArms(doc, node);
  if (arms.length < 3) return 0;
  const widest = Math.max(...arms.filter(arm => arm.road !== road.id).map(arm => roadHalfWidth(doc.roads.find(r => r.id === arm.road))));
  return widest + 1.5;
}

export function drawBuilder(ctx, scene) {
  const { doc, view, colors, selection, hover, drawing, cursor, report } = scene;
  const px = point => worldToScreen(view, point);
  const path = points => { ctx.beginPath(); points.forEach((p, i) => { const [x, y] = px(p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); };
  ctx.save();
  ctx.fillStyle = colors.base;
  ctx.fillRect(0, 0, view.width, view.height);

  // grid
  const grid = gridLines(view);
  ctx.lineWidth = 1;
  for (const [lines, vertical] of [[grid.xs, true], [grid.ys, false]]) {
    for (const line of lines) {
      const [sx, sy] = vertical ? px([line.value, 0]) : px([0, line.value]);
      ctx.strokeStyle = colors.grid;
      ctx.globalAlpha = line.value === 0 ? 0.9 : line.major ? 0.55 : 0.28;
      ctx.beginPath();
      if (vertical) { ctx.moveTo(Math.round(sx) + 0.5, 0); ctx.lineTo(Math.round(sx) + 0.5, view.height); } else { ctx.moveTo(0, Math.round(sy) + 0.5); ctx.lineTo(view.width, Math.round(sy) + 0.5); }
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;

  // roads: kerb border first, then surface, so joins between roads stay open inside junctions
  ctx.lineJoin = "round";
  for (const pass of ["kerb", "surface"]) {
    for (const road of doc.roads) {
      const width = Math.max(2, 2 * roadHalfWidth(road) * view.scale);
      ctx.lineCap = "butt";
      ctx.lineWidth = pass === "kerb" ? width + 3 : width;
      ctx.strokeStyle = pass === "kerb" ? colors.kerb : colors.asphalt;
      path(roadPoints(doc, road));
      ctx.stroke();
    }
  }
  // rounded kerb corners
  for (const corners of cornersOf(doc).values()) {
    for (const corner of corners) {
      ctx.fillStyle = colors.asphalt;
      path([corner.corner, ...corner.arc]);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = colors.kerb;
      ctx.lineWidth = 1.5;
      path(corner.arc);
      ctx.stroke();
    }
  }
  // interchange pieces (UI-7)
  if (scene.pieces?.length) drawPieces(ctx, { pieces: scene.pieces, view, colors, selection, translucent: scene.translucent !== false });

  // lane markings
  ctx.lineWidth = 1;
  for (const road of doc.roads) {
    const points = roadPoints(doc, road);
    const total = polylineLength(points);
    const marked = sliceByS(points, setback(doc, road, road.from), total - setback(doc, road, road.to));
    if (marked.length < 2) continue;
    const w = road.lane_width_m ?? 3.25;
    const { forward, backward } = road.lanes;
    const lines = [];
    if (forward && backward) {
      lines.push({ d: 0.15, style: "centre" }, { d: -0.15, style: "centre" });
      for (let i = 1; i < forward; i++) lines.push({ d: -i * w, style: "dash" });
      for (let i = 1; i < backward; i++) lines.push({ d: i * w, style: "dash" });
    } else {
      const n = forward || backward;
      for (let i = 1; i < n; i++) lines.push({ d: (n / 2 - i) * w, style: "dash" });
    }
    for (const line of lines) {
      ctx.strokeStyle = line.style === "centre" ? colors.centre : colors.lane;
      ctx.globalAlpha = line.style === "centre" ? 0.9 : 0.55;
      ctx.setLineDash(line.style === "dash" ? [Math.max(4, 3 * view.scale), Math.max(4, 5 * view.scale)] : []);
      path(offsetPolyline(marked, line.d));
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  // speed colouring of a finished run (UI-4): one band per lane, over the surface and the lane marks
  if (scene.grades) drawSpeedBands(ctx, { doc, view, grades: scene.grades, report });

  // ego and placed events
  if (scene.markers?.length) drawMarkers(ctx, { doc, view, markers: scene.markers, colors, selection });

  // selection and hover outlines
  const outline = (roadId, color, widthPx) => {
    const road = doc.roads.find(row => row.id === roadId);
    if (!road) return;
    ctx.strokeStyle = color; ctx.lineWidth = widthPx; ctx.lineCap = "round";
    path(roadPoints(doc, road));
    ctx.stroke();
  };
  if (hover?.type === "road" && !(selection?.type === "road" && selection.id === hover.id)) { ctx.globalAlpha = 0.5; outline(hover.id, colors.cyan, 2); ctx.globalAlpha = 1; }
  if (selection?.type === "road") outline(selection.id, colors.cyan, 3);
  if (selection?.type === "via") outline(selection.road, colors.cyan, 2);

  // middle points of the selected road
  const viaRoad = selection?.type === "road" ? selection.id : selection?.type === "via" ? selection.road : null;
  for (const road of doc.roads.filter(row => row.id === viaRoad)) {
    for (const [index, point] of (road.via ?? []).entries()) {
      const [x, y] = px(point);
      ctx.fillStyle = selection.type === "via" && selection.index === index ? colors.cyan : colors.panel;
      ctx.strokeStyle = colors.cyan; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.rect(x - 4, y - 4, 8, 8); ctx.fill(); ctx.stroke();
    }
  }

  // entries
  for (const entry of doc.demand.entries) {
    const node = doc.nodes.find(row => row.id === entry.node);
    if (!node) continue;
    const [x, y] = px([node.x, node.y]);
    ctx.fillStyle = colors.green;
    ctx.beginPath(); ctx.moveTo(x, y - 9); ctx.lineTo(x + 8, y + 6); ctx.lineTo(x - 8, y + 6); ctx.closePath(); ctx.fill();
    ctx.font = "11px sans-serif"; ctx.textAlign = "center"; ctx.fillStyle = colors.green;
    ctx.fillText(`${entry.vehicles_per_hour}/h`, x, y - 14);
  }

  // nodes, with control labels and report flags
  const flagged = new Map();
  for (const issue of report?.issues ?? []) if (issue.node && issue.level !== "info") flagged.set(issue.node, flagged.get(issue.node) === "block" ? "block" : issue.level);
  for (const node of doc.nodes) {
    const [x, y] = px([node.x, node.y]);
    const selected = selection?.type === "node" && selection.id === node.id;
    const hovered = hover?.type === "node" && hover.id === node.id;
    const junction = node.kind === "junction";
    ctx.fillStyle = selected ? colors.cyan : colors.panel;
    ctx.strokeStyle = selected || hovered ? colors.cyan : colors.ink;
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, junction ? 6 : 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    if (flagged.has(node.id)) {
      ctx.strokeStyle = flagged.get(node.id) === "block" ? colors.red : colors.orange;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, 11, 0, Math.PI * 2); ctx.stroke();
    }
    const control = junctionAt(doc, node.id)?.control.type;
    if (junction && CONTROL_SHORT[control]) {
      ctx.font = "12px sans-serif"; ctx.textAlign = "center"; ctx.fillStyle = colors.orange;
      ctx.fillText(CONTROL_SHORT[control], x, y - 16);
    }
  }

  // corner handles of the selected junction
  if (selection?.type === "node") {
    for (const corner of cornersOf(doc).get(selection.id) ?? []) {
      const [hx, hy] = px(corner.handle);
      ctx.strokeStyle = colors.cyan; ctx.lineWidth = 2;
      path(corner.arc); ctx.stroke();
      ctx.fillStyle = colors.orange; ctx.strokeStyle = colors.base;
      ctx.beginPath(); ctx.moveTo(hx, hy - 7); ctx.lineTo(hx + 7, hy); ctx.lineTo(hx, hy + 7); ctx.lineTo(hx - 7, hy); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.font = "11px sans-serif"; ctx.textAlign = "left"; ctx.fillStyle = colors.ink;
      ctx.fillText(`R ${corner.radius} m${corner.explicit ? "" : "（假設）"}`, hx + 10, hy + 4);
    }
  }

  // drawing preview
  if (drawing?.picks.length) {
    const points = drawing.picks.map(pick => [pick.x, pick.y]);
    ctx.strokeStyle = colors.green; ctx.lineWidth = 2; ctx.setLineDash([]);
    path(points); ctx.stroke();
    if (cursor) { ctx.setLineDash([6, 5]); path([points.at(-1), [cursor.x, cursor.y]]); ctx.stroke(); ctx.setLineDash([]); }
    for (const point of points) { const [x, y] = px(point); ctx.fillStyle = colors.green; ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill(); }
  }
  if (cursor && scene.tool === "draw") {
    const [x, y] = px([cursor.x, cursor.y]);
    ctx.strokeStyle = cursor.kind === "node" ? colors.cyan : cursor.kind === "road" ? colors.orange : colors.green;
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, cursor.kind === "free" ? 3 : 9, 0, Math.PI * 2); ctx.stroke();
    if (scene.drawingInfo) {
      const { segment_m, total_m, azimuth_deg } = scene.drawingInfo;
      ctx.font = "12px sans-serif"; ctx.textAlign = "left"; ctx.fillStyle = colors.ink;
      ctx.fillText(`${segment_m.toFixed(1)} m・方位 ${azimuth_deg.toFixed(0)}°・全長 ${total_m.toFixed(1)} m`, x + 14, y - 12);
    }
  }

  // scale bar and zoom
  const bar = scaleBar(view, 140);
  const x0 = 16, y0 = view.height - 18;
  ctx.strokeStyle = colors.ink; ctx.fillStyle = colors.ink; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(x0, y0 - 5); ctx.lineTo(x0, y0); ctx.lineTo(x0 + bar.px, y0); ctx.lineTo(x0 + bar.px, y0 - 5); ctx.stroke();
  ctx.font = "12px sans-serif"; ctx.textAlign = "left";
  ctx.fillText(`${bar.text}（格線 ${grid.step} m）`, x0, y0 - 9);
  ctx.restore();
}
