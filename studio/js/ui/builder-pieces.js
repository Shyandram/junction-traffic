// UI-7 interchange pieces on the road builder canvas: the document edits, the plan-view geometry and the hit tests. No DOM.
// A piece is { id, template, params, anchor: { x, y, z, heading_rad }, demand_scale? } in the scenario file (studio/builder/scenario.mjs).
// The geometry of a piece in its own frame comes from the server (POST /studio-api/scenarios/pieces/preview, studio/builder/pieces.mjs); the
// editor only turns it by the anchor, so moving or turning a piece asks the server for nothing.
import { boundsOf, dist, projectOnPolyline } from "./builder-geom.js";
import { clone } from "./builder-model.js";

export const MAX_PIECES = 1; // studio/builder/scenario.mjs: lane ids of two pieces would collide
export const DEFAULT_ANCHOR = Object.freeze({ x: 0, y: 0, z: 0, heading_rad: 0 });
const fail = (doc, reason) => ({ ok: false, doc, reason });
const ok = (doc, extra = {}) => ({ ok: true, ...extra, doc });

export const pieceById = (doc, id) => (doc.pieces ?? []).find(piece => piece.id === id);

// Plain-words reasons for the tools that do not fit the document as it is (greyed out in the toolbar, said again when pressed).
export const TOOL_BLOCKERS = Object.freeze({
  piece_has_roads: "場景裡已經有一般道路。交流道目前要單獨使用，請開新場景。",
  piece_has_piece: "這個場景已經有一個交流道（目前一個場景只放一個）。",
  roads_have_piece: "場景裡已經有交流道。目前還不能在交流道旁邊接一般道路，請開新場景。",
});
const ROAD_TOOLS = new Set(["draw", "entry", "ego", "event"]); // the junction tool stays: it opens the signalised ends of a piece
// The reason a tool cannot be used on this document, or null.
export function toolBlocker(doc, tool) {
  const pieces = doc.pieces?.length ?? 0;
  if (tool === "piece") return doc.roads.length ? TOOL_BLOCKERS.piece_has_roads : pieces >= MAX_PIECES ? TOOL_BLOCKERS.piece_has_piece : null;
  if (ROAD_TOOLS.has(tool) && pieces) return TOOL_BLOCKERS.roads_have_piece;
  return null;
}

// ---- edits (document in, document out) ---------------------------------------------------------------------------------------------------

export function addPiece(doc, { template, x = 0, y = 0, heading_rad = 0 }) {
  if (typeof template !== "string" || !template) return fail(doc, "bad_template");
  const blocked = toolBlocker(doc, "piece");
  if (blocked) return fail(doc, doc.roads.length ? "piece_has_roads" : "piece_has_piece");
  const next = clone(doc);
  const used = new Set((next.pieces ?? []).map(piece => piece.id));
  let n = 1;
  while (used.has(`ic${n}`)) n++;
  const id = `ic${n}`;
  next.pieces = [...(next.pieces ?? []), { id, template, params: {}, anchor: { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, z: 0, heading_rad } }];
  return ok(next, { id });
}

export function removePiece(doc, id) {
  if (!pieceById(doc, id)) return fail(doc, "unknown_piece");
  const next = clone(doc);
  next.pieces = next.pieces.filter(piece => piece.id !== id);
  if (!next.pieces.length) delete next.pieces;
  return ok(next);
}

export function setPieceAnchor(doc, id, patch) {
  if (!pieceById(doc, id)) return fail(doc, "unknown_piece");
  for (const key of ["x", "y", "heading_rad"]) if (patch[key] !== undefined && !Number.isFinite(patch[key])) return fail(doc, "bad_number");
  const next = clone(doc);
  const piece = pieceById(next, id);
  for (const key of ["x", "y", "heading_rad"]) if (patch[key] !== undefined) piece.anchor[key] = key === "heading_rad" ? patch[key] : Math.round(patch[key] * 100) / 100;
  return ok(next);
}

// A value equal to the template's default removes the override, so the file lists only what the person changed.
export function setPieceParam(doc, id, key, value, defaultValue) {
  if (!pieceById(doc, id)) return fail(doc, "unknown_piece");
  if (!Number.isFinite(value)) return fail(doc, "bad_number");
  const next = clone(doc);
  const piece = pieceById(next, id);
  if (defaultValue !== undefined && Math.abs(value - defaultValue) <= 1e-9 * Math.max(1, Math.abs(defaultValue))) delete piece.params[key];
  else piece.params[key] = value;
  return ok(next);
}

// Several overrides at once (an edit of a signalised end writes the phase and the cycle together); `null` removes one.
export function setPieceParams(doc, id, patch) {
  if (!pieceById(doc, id)) return fail(doc, "unknown_piece");
  const next = clone(doc);
  const piece = pieceById(next, id);
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete piece.params[key];
    else if (Number.isFinite(value)) piece.params[key] = value;
    else return fail(doc, "bad_number");
  }
  return ok(next);
}

export function resetPieceParams(doc, id) {
  if (!pieceById(doc, id)) return fail(doc, "unknown_piece");
  const next = clone(doc);
  pieceById(next, id).params = {};
  return ok(next);
}

export function setPieceTemplate(doc, id, template) {
  if (!pieceById(doc, id)) return fail(doc, "unknown_piece");
  const next = clone(doc);
  const piece = pieceById(next, id);
  piece.template = template;
  piece.params = {}; // parameter keys differ between types
  return ok(next);
}

export function setPieceDemandScale(doc, id, value) {
  if (!pieceById(doc, id)) return fail(doc, "unknown_piece");
  if (!(Number.isFinite(value) && value >= 0 && value <= 10)) return fail(doc, "bad_number");
  const next = clone(doc);
  const piece = pieceById(next, id);
  if (value === 1) delete piece.demand_scale; else piece.demand_scale = value;
  return ok(next);
}

// ---- geometry ------------------------------------------------------------------------------------------------------------------------------

export function toWorld(anchor, [px, py]) {
  const c = Math.cos(anchor.heading_rad ?? 0), s = Math.sin(anchor.heading_rad ?? 0);
  return [anchor.x + px * c - py * s, anchor.y + px * s + py * c];
}
export function toLocal(anchor, [wx, wy]) {
  const c = Math.cos(anchor.heading_rad ?? 0), s = Math.sin(anchor.heading_rad ?? 0), dx = wx - anchor.x, dy = wy - anchor.y;
  return [dx * c + dy * s, -dx * s + dy * c];
}

// Heights above this are drawn as the upper level of a stack (a bridge, a flyover): the freeway is at 0 and a crossing road one level up.
export const UPPER_LEVEL_M = 2;

// A preview (the server's answer) placed by an anchor: { lanes: [{ id, width_m, points, upper, z_max }], terminals: [{ id, x, y, z }], bounds }.
export function pieceShape(preview, anchor) {
  if (!preview?.ok) return null;
  const lanes = preview.lanes.map(lane => ({ id: lane.id, role: lane.role, width_m: lane.width_m, points: lane.points.map(point => toWorld(anchor, point)),
    z_max: Math.max(...lane.z), upper: Math.max(...lane.z) > UPPER_LEVEL_M }));
  const terminals = preview.terminals.filter(row => row.x !== null).map(row => { const [x, y] = toWorld(anchor, [row.x, row.y]); return { id: row.id, z: row.z, x, y }; });
  return { lanes, terminals, bounds: boundsOf(lanes.flatMap(lane => lane.points)) };
}

// What is under a world point: a signalised end (a junction), else a lane of a piece, else null. `pieces` = [{ id, shape }].
export function hitPiece(pieces, world, { scale, tolerancePx = 8 } = {}) {
  const tolerance = tolerancePx / scale;
  for (const { id, shape } of pieces) {
    if (!shape) continue;
    for (const terminal of shape.terminals) if (dist(world, [terminal.x, terminal.y]) <= tolerance * 1.6) return { type: "terminal", piece: id, id: terminal.id };
  }
  let best = null;
  for (const { id, shape } of pieces) {
    if (!shape) continue;
    for (const lane of shape.lanes) {
      const found = projectOnPolyline(world, lane.points);
      const edge = found.distance - lane.width_m / 2;
      if (edge <= tolerance && (!best || found.distance < best.distance)) best = { distance: found.distance, id };
    }
  }
  return best ? { type: "piece", id: best.id } : null;
}

export const pieceBounds = pieces => pieces.flatMap(({ shape }) => (shape ? [[shape.bounds.minX, shape.bounds.minY], [shape.bounds.maxX, shape.bounds.maxY]] : []));

// ---- preview cache -------------------------------------------------------------------------------------------------------------------------

const keyOf = piece => `${piece.template}|${JSON.stringify(Object.entries(piece.params ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)))}`;

// Previews by piece id. `fetchPreview({ template, params })` is the server call. A new answer replaces the last good one; a refusal is kept
// beside it (error) so the editor can say why and keep drawing the last good shape. onChange fires when something new is ready.
export function createPreviewCache({ fetchPreview, onChange = () => {}, delayMs = 250, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const rows = new Map(); // id -> { key, good, error, loading, timer }
  async function load(id, piece, key) {
    const row = rows.get(id);
    if (!row || row.key !== key) return;
    row.loading = true;
    let answer;
    try { answer = await fetchPreview({ template: piece.template, params: piece.params ?? {} }); } catch (error) { answer = { ok: false, error: `連不上服務：${error.message}` }; }
    const now = rows.get(id);
    if (!now || now.key !== key) return; // an edit came in meanwhile
    now.loading = false;
    if (answer.ok) { now.good = answer; now.error = null; } else now.error = answer.error ?? "無法產生這組參數";
    onChange(id);
  }
  return {
    // Call with the document's pieces after every change: asks for what is new and forgets pieces that are gone.
    sync(pieces = []) {
      const ids = new Set(pieces.map(piece => piece.id));
      for (const [id, row] of rows) if (!ids.has(id)) { clearTimer(row.timer); rows.delete(id); }
      for (const piece of pieces) {
        const key = keyOf(piece);
        const row = rows.get(piece.id);
        if (row?.key === key) continue;
        const next = row ?? { good: null, error: null, loading: false, timer: null };
        clearTimer(next.timer);
        next.key = key;
        next.loading = true;
        // the first look at a piece is asked for at once; later edits wait a moment so typing a number is one request
        next.timer = setTimer(() => load(piece.id, clone(piece), key), row ? delayMs : 0);
        rows.set(piece.id, next);
      }
    },
    get: id => rows.get(id) ?? null,
    preview: id => rows.get(id)?.good ?? null,
    shapes: doc => (doc.pieces ?? []).map(piece => ({ id: piece.id, shape: pieceShape(rows.get(piece.id)?.good, piece.anchor) })),
    pending: () => [...rows.values()].some(row => row.loading),
  };
}
