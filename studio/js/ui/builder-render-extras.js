// Canvas drawing for what UI-4 adds: the ego, the placed events, and the speed colouring of a finished run. builder-render.js calls
// these; they only draw.
import { laneExtent, lanePolyline } from "./builder-lanes.js";
import { sliceByS, polylineLength } from "./builder-geom.js";
import { gradeCss } from "./builder-speeds.js";
import { roadById } from "./builder-model.js";
import { VEHICLES } from "../../builder/vehicles.mjs";
import { worldToScreen } from "./builder-view.js";

// Each lane of the drawing as a band in the colour of its grade (builder-speeds.js laneGrades), over the road surface.
export function drawSpeedBands(ctx, { doc, view, grades, report }) {
  ctx.save();
  ctx.lineCap = "butt";
  ctx.lineJoin = "round";
  for (const row of grades) {
    const road = roadById(doc, row.road);
    if (!road) continue;
    const full = lanePolyline(doc, road, row.direction, row.index);
    const [from, to] = laneExtent(report, road, row.direction, row.index, polylineLength(full));
    const part = sliceByS(full, from, to);
    if (part.length < 2) continue;
    ctx.strokeStyle = gradeCss(row.grade);
    ctx.lineWidth = Math.max(2, (road.lane_width_m ?? 3.25) * view.scale * 0.8);
    ctx.beginPath();
    part.forEach((p, i) => { const [x, y] = worldToScreen(view, p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.stroke();
  }
  ctx.restore();
}

export function drawMarkers(ctx, { doc, view, markers, colors, selection }) {
  const px = point => worldToScreen(view, point);
  ctx.save();
  ctx.font = "11px sans-serif";
  ctx.textAlign = "center";
  for (const marker of markers) {
    const selected = (marker.type === "ego" && selection?.type === "ego") || (marker.type === "event" && selection?.type === "event" && selection.id === marker.id);
    const [x, y] = px(marker.point);
    if (marker.kind === "closure") {
      ctx.setLineDash([8, 6]);
      ctx.strokeStyle = colors.red; ctx.lineWidth = selected ? 5 : 3; ctx.lineCap = "butt";
      ctx.beginPath();
      marker.span.forEach((p, i) => { const [sx, sy] = px(p); i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = colors.red;
      ctx.fillText("封閉", x, y - 8);
      continue;
    }
    if (marker.kind === "pedestrian") {
      const road = roadById(doc, doc.events.find(row => row.id === marker.id)?.road);
      const half = road ? Math.max(road.lanes.forward, road.lanes.backward) * (road.lane_width_m ?? 3.25) * view.scale : 12;
      ctx.save();
      ctx.translate(x, y); ctx.rotate(-marker.heading);
      ctx.strokeStyle = colors.ink; ctx.lineWidth = 2; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(0, -half); ctx.lineTo(0, half); ctx.stroke();
      ctx.restore();
      ctx.fillStyle = colors.orange; ctx.strokeStyle = selected ? colors.cyan : colors.base; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = colors.ink; ctx.fillText("行人", x, y - 11);
      continue;
    }
    // a vehicle: ego (car size, cyan) or a broken-down car (orange)
    const length = Math.max(14, VEHICLES.car.length_m * view.scale), width = Math.max(8, VEHICLES.car.width_m * view.scale);
    ctx.save();
    ctx.translate(x, y); ctx.rotate(-marker.heading);
    ctx.fillStyle = marker.kind === "ego" ? colors.cyan : colors.orange;
    ctx.strokeStyle = selected ? colors.ink : colors.base; ctx.lineWidth = selected ? 3 : 2;
    ctx.beginPath(); ctx.rect(-length / 2, -width / 2, length, width); ctx.fill(); ctx.stroke();
    ctx.fillStyle = colors.base;
    ctx.beginPath(); ctx.moveTo(length / 2 - 1, 0); ctx.lineTo(length / 2 - 7, -4); ctx.lineTo(length / 2 - 7, 4); ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.fillStyle = colors.ink;
    ctx.fillText(marker.kind === "ego" ? "主車" : "故障", x, y - width / 2 - 6);
  }
  ctx.restore();
}
