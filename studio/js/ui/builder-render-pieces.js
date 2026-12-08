// Draws interchange pieces on the road builder canvas (UI-7): each lane as a band along its centre line, lower levels first, so a
// crossing road shows over the freeway. With `translucent` the upper level is drawn see-through, the plan-view counterpart of the
// 3D view's cut-away (UI-6), so the lanes under a flyover stay visible. Read-only.
import { worldToScreen } from "./builder-view.js";

export const UPPER_ALPHA = 0.5;

// scene.pieces: [{ id, label, shape, fail }]  shape from builder-pieces.js pieceShape; fail = number of standards rows that fail
export function drawPieces(ctx, { pieces, view, colors, selection, translucent = true, selectedTerminal = null }) {
  const px = point => worldToScreen(view, point);
  const path = points => { ctx.beginPath(); points.forEach((p, i) => { const [x, y] = px(p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); };
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "butt";
  for (const piece of pieces) {
    if (!piece.shape) continue;
    const lanes = [...piece.shape.lanes].sort((a, b) => a.z_max - b.z_max);
    for (const pass of ["kerb", "surface"]) {
      for (const lane of lanes) {
        const width = Math.max(2, lane.width_m * view.scale);
        ctx.globalAlpha = lane.upper && translucent ? UPPER_ALPHA : 1;
        ctx.lineWidth = pass === "kerb" ? width + 2 : width;
        ctx.strokeStyle = pass === "kerb" ? (lane.upper ? colors.orange : colors.kerb) : colors.asphalt;
        path(lane.points);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    // lane centre lines, thin
    ctx.lineWidth = 1;
    for (const lane of lanes) {
      ctx.globalAlpha = lane.upper && translucent ? 0.35 : 0.5;
      ctx.strokeStyle = colors.lane;
      ctx.setLineDash([6, 8]);
      path(lane.points);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    const box = piece.shape.bounds;
    const [x0, y0] = px([box.minX, box.maxY]), [x1, y1] = px([box.maxX, box.minY]);
    const selected = selection?.type === "piece" && selection.id === piece.id;
    if (selected || piece.fail) {
      ctx.strokeStyle = piece.fail ? colors.red : colors.cyan;
      ctx.lineWidth = selected ? 3 : 2;
      ctx.setLineDash(selected ? [] : [8, 6]);
      ctx.strokeRect(x0 - 6, y0 - 6, x1 - x0 + 12, y1 - y0 + 12);
      ctx.setLineDash([]);
    }
    ctx.font = "12px sans-serif";
    ctx.textAlign = "left";
    ctx.fillStyle = colors.ink;
    ctx.fillText(piece.label, Math.max(4, x0), Math.max(14, y0 - 26));
    if (piece.fail) { ctx.fillStyle = colors.red; ctx.fillText(`${piece.fail} 項不合規範`, Math.max(4, x0), Math.max(28, y0 - 11)); }
    // signalised ends: they are junctions the person can open
    for (const terminal of piece.shape.terminals) {
      const [x, y] = px([terminal.x, terminal.y]);
      const chosen = (selection?.type === "terminal" && selection.piece === piece.id && selection.id === terminal.id) || selectedTerminal === terminal.id;
      ctx.fillStyle = chosen ? colors.cyan : colors.panel;
      ctx.strokeStyle = chosen ? colors.cyan : colors.orange;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = colors.orange; ctx.textAlign = "center";
      ctx.fillText("號誌", x, y - 12);
    }
  }
  ctx.restore();
}
