// Pointer and keyboard behaviour of the road builder canvas, with no DOM: the page forwards events (screen pixels relative to the
// canvas) and draws the state this object exposes. Every edit goes through the history (builder-history.js), so undo and redo cover it.
import { junctionCorners, radiusFromHandle } from "./builder-corners.js";
import { addVia, deleteSelection, describeRemoval, drawRoad, moveNode, moveVia, removeVia, setCornerRadius, setEntry } from "./builder-edit.js";
import { placeEgo, removeEgo } from "./builder-ego.js";
import { addEvent, moveEvent, removeEvent } from "./builder-events.js";
import { bearing, boundsOf, dist } from "./builder-geom.js";
import { locateLane } from "./builder-lanes.js";
import { markerAt } from "./builder-markers.js";
import { addPiece, hitPiece, pieceBounds, pieceById, removePiece, setPieceAnchor, toolBlocker } from "./builder-pieces.js";
import { drawingBounds, nodeArms, nodeById, nodeDegree, roadById, roadPoints } from "./builder-model.js";
import { hitTest, snapPoint, SNAP_PX } from "./builder-snap.js";
import { fitBounds, keyboardView, panBy, resizeView, screenToWorld, worldToScreen, zoomAt } from "./builder-view.js";

export const TOOLS = ["select", "draw", "junction", "delete", "entry", "ego", "event", "piece"];
export const EVENT_TOOL_KINDS = ["breakdown", "closure", "pedestrian"];
export const GRID_CHOICES = [0, 1, 5];

// getReport() gives the newest compile report (lane trims turn a click on the road into a lane station; null is fine).
// getPieces() gives the placed shapes of the interchange pieces ([{ id, shape }], builder-pieces.js) for hit tests and fitting the view.
export function createController({ history, view, onChange = () => {}, getReport = () => null, getPieces = () => [] }) {
  const state = { tool: "select", selection: null, drawing: null, cursor: null, hover: null, gridM: 0, pendingDelete: null, message: "", view, eventKind: "breakdown", pieceType: "diamond" };
  let drag = null;
  const changed = () => onChange(state);
  const doc = () => history.doc;
  const world = screen => screenToWorld(state.view, [screen.x, screen.y]);
  const snap = (screen, extra = {}) => snapPoint(doc(), world(screen), { scale: state.view.scale, gridM: state.gridM, disabled: Boolean(screen.alt), ...extra });
  const say = text => { state.message = text; };

  function setSelection(selection) {
    state.selection = selection;
    state.pendingDelete = null;
  }

  function cornerHandleAt(screen) {
    const sel = state.selection;
    if (sel?.type !== "node") return null;
    for (const corner of junctionCorners(doc(), sel.id)) {
      const [hx, hy] = worldToScreen(state.view, corner.handle);
      if (Math.hypot(hx - screen.x, hy - screen.y) <= SNAP_PX + 2) return corner;
    }
    return null;
  }

  function finishDrawing() {
    const drawing = state.drawing;
    state.drawing = null;
    if (!drawing || drawing.picks.length < 2) return false;
    const result = history.execute("畫路", d => drawRoad(d, drawing.picks));
    history.seal();
    if (result.ok === false) { say(result.reason === "too_short" ? "道路太短（至少 1 m）" : "無法畫這條路"); return false; }
    const last = result.roads?.at(-1);
    if (last) setSelection({ type: "road", id: last });
    say("");
    return true;
  }

  // ---- ego and events -------------------------------------------------------------------------------------------
  const laneAt = screen => locateLane(doc(), world(screen), { scale: state.view.scale });
  const roadSpotAt = screen => { const hit = hitTest(doc(), world(screen), { scale: state.view.scale }); return hit?.type === "road" ? { road: hit.id, s_m: hit.s } : null; };

  function placeThing(screen) {
    if (state.tool === "ego") {
      const spot = laneAt(screen);
      if (!spot) { say("請點在車道上放置主車"); return; }
      const result = history.execute("放置主車", d => placeEgo(d, spot, { report: getReport() }));
      history.seal();
      if (result.ok === false) { say(result.reason === "no_destination" ? "這條車道前方沒有出口端點" : "無法在這裡放主車"); return; }
      say("");
      setSelection({ type: "ego" });
      drag = { kind: "marker", key: "ego" };
      return;
    }
    const kind = state.eventKind;
    const spot = kind === "pedestrian" ? roadSpotAt(screen) : laneAt(screen);
    if (!spot) { say(kind === "pedestrian" ? "請點在道路上放行人穿越" : "請點在車道上放置事件"); return; }
    const result = history.execute("放置事件", d => addEvent(d, kind, spot, { report: getReport() }));
    history.seal();
    if (result.ok === false) { say("無法在這裡放事件"); return; }
    say("");
    setSelection({ type: "event", id: result.id });
    drag = { kind: "marker", key: `event:${result.id}` };
  }

  function dragMarker(screen) {
    const key = drag.key;
    const isEvent = key.startsWith("event:");
    const event = isEvent ? doc().events.find(row => `event:${row.id}` === key) : null;
    if (isEvent && !event) return;
    const spot = event?.kind === "pedestrian" ? roadSpotAt(screen) : laneAt(screen);
    if (!spot) return;
    history.execute("移動", d => (isEvent ? moveEvent(d, event.id, spot, { report: getReport() }) : placeEgo(d, spot, { report: getReport() })), { merge: `marker:${key}` });
  }

  function requestDelete(selection) {
    if (!selection) return false;
    if (selection.type === "ego" || selection.type === "event") {
      history.execute(selection.type === "ego" ? "刪除主車" : "刪除事件", d => (selection.type === "ego" ? removeEgo(d) : removeEvent(d, selection.id)));
      history.seal();
      setSelection(null);
      return true;
    }
    if (selection.type === "piece") {
      history.execute("刪除交流道", d => removePiece(d, selection.id));
      history.seal();
      setSelection(null);
      return true;
    }
    if (selection.type === "terminal") { say("號誌路口是交流道的一部分，要刪除請選整個交流道"); return false; }
    if (selection.type === "via") {
      history.execute("刪除中間點", d => removeVia(d, selection.road, selection.index));
      history.seal();
      setSelection({ type: "road", id: selection.road });
      return true;
    }
    const target = selection.type === "road" ? { roads: [selection.id] } : { nodes: [selection.id] };
    const removed = describeRemoval(doc(), target);
    const extras = { entries: removed.entries, events: removed.events, ego: removed.ego, junctions: removed.junctions };
    if (extras.entries.length || extras.events.length || extras.ego) {
      state.pendingDelete = { target, removed, extras };
      say("");
      return false;
    }
    history.execute("刪除", d => deleteSelection(d, target));
    history.seal();
    setSelection(null);
    return true;
  }

  const api = {
    state,
    get doc() { return doc(); },
    get drawingInfo() {
      const drawing = state.drawing;
      if (!drawing?.picks.length || !state.cursor) return null;
      const from = drawing.picks.at(-1), to = [state.cursor.x, state.cursor.y];
      const total = drawing.picks.slice(1).reduce((sum, p, i) => sum + dist([drawing.picks[i].x, drawing.picks[i].y], [p.x, p.y]), 0) + dist([from.x, from.y], to);
      const azimuth = (((90 - bearing([from.x, from.y], to) * 180 / Math.PI) % 360) + 360) % 360;
      return { segment_m: dist([from.x, from.y], to), total_m: total, azimuth_deg: azimuth };
    },
    setTool(tool) {
      if (!TOOLS.includes(tool)) return;
      const blocked = toolBlocker(doc(), tool);
      if (blocked) { say(blocked); changed(); return; }
      state.tool = tool;
      state.drawing = null;
      state.pendingDelete = null;
      state.cursor = null;
      drag = null;
      say("");
      changed();
    },
    setPieceType(type) { if (typeof type === "string" && type) { state.pieceType = type; changed(); } },
    setEventKind(kind) { if (EVENT_TOOL_KINDS.includes(kind)) { state.eventKind = kind; changed(); } },
    setGrid(gridM) { state.gridM = GRID_CHOICES.includes(gridM) ? gridM : 0; changed(); },
    setView(next) { state.view = next; changed(); },
    resize(width, height) { state.view = resizeView(state.view, width, height); changed(); },
    fit() {
      const own = drawingBounds(doc());
      state.view = fitBounds(state.view, boundsOf([...(own ? [[own.minX, own.minY], [own.maxX, own.maxY]] : []), ...pieceBounds(getPieces())]));
      changed();
    },
    select(selection) { setSelection(selection); changed(); },
    // After undo, redo or loading: drop a selection whose object is gone.
    refresh() {
      const sel = state.selection;
      const alive = !sel || (sel.type === "ego" ? doc().ego : sel.type === "event" ? doc().events.some(row => row.id === sel.id)
        : sel.type === "piece" ? pieceById(doc(), sel.id) : sel.type === "terminal" ? pieceById(doc(), sel.piece)
        : sel.type === "node" ? nodeById(doc(), sel.id) : sel.type === "road" ? roadById(doc(), sel.id) : roadById(doc(), sel.road)?.via?.[sel.index]);
      if (!alive) state.selection = null;
      if (state.pendingDelete && !state.selection) state.pendingDelete = null;
      changed();
    },

    pointerDown(screen) {
      const button = screen.button ?? 0;
      state.hover = null;
      if (button === 1 || button === 2) { drag = { kind: "pan", last: [screen.x, screen.y] }; return; }
      if (button !== 0) return;
      if (state.tool === "draw") {
        const pick = snap(screen);
        const last = state.drawing?.picks.at(-1);
        if (last && Math.hypot(...[0, 1].map(i => worldToScreen(state.view, [last.x, last.y])[i] - [screen.x, screen.y][i])) < 3) { finishDrawing(); changed(); return; }
        state.drawing = { picks: [...(state.drawing?.picks ?? []), pick] };
        state.cursor = pick;
        // A click on a node or road that is not the first point joins the road there and ends it (a click on free ground continues).
        changed();
        return;
      }
      if (state.tool === "piece") {
        const spot = snap(screen);
        const result = history.execute("放置交流道", d => addPiece(d, { template: state.pieceType, x: spot.x, y: spot.y }));
        history.seal();
        if (result.ok === false) { say(toolBlocker(doc(), "piece") ?? "無法在這裡放交流道"); changed(); return; }
        say("");
        state.tool = "select";
        setSelection({ type: "piece", id: result.id });
        changed();
        return;
      }
      if (state.tool === "ego" || state.tool === "event") {
        // a click on one that is already there picks it up instead of adding another
        const existing = markerAt(doc(), getReport(), world(screen), { scale: state.view.scale });
        if (existing && existing.type === state.tool) { setSelection({ type: existing.type, ...(existing.id && { id: existing.id }) }); drag = { kind: "marker", key: existing.key }; } else placeThing(screen);
        changed();
        return;
      }
      const hit = hitTest(doc(), world(screen), { scale: state.view.scale });
      const pieceHit = hit ? null : hitPiece(getPieces(), world(screen), { scale: state.view.scale });
      const marker = hit?.type === "node" || hit?.type === "via" ? null : markerAt(doc(), getReport(), world(screen), { scale: state.view.scale });
      if (state.tool === "delete") {
        if (marker) { setSelection({ type: marker.type, ...(marker.id && { id: marker.id }) }); requestDelete(state.selection); changed(); return; }
        if (pieceHit) { setSelection(pieceHit.type === "terminal" ? { type: "piece", id: pieceHit.piece } : { type: "piece", id: pieceHit.id }); requestDelete(state.selection); changed(); return; }
        if (hit) { setSelection(hit.type === "node" ? { type: "node", id: hit.id } : hit.type === "via" ? { type: "via", road: hit.road, index: hit.index } : { type: "road", id: hit.id }); requestDelete(state.selection); }
        changed();
        return;
      }
      if (state.tool === "entry") {
        if (hit?.type === "node" && nodeById(doc(), hit.id).kind === "end") {
          if (!doc().demand.entries.some(entry => entry.node === hit.id)) history.execute("加入口", d => setEntry(d, hit.id, {}));
          history.seal();
          setSelection({ type: "node", id: hit.id });
        } else say("入口只能設在道路的端點");
        changed();
        return;
      }
      if (state.tool === "junction") {
        if (pieceHit?.type === "terminal") { setSelection({ type: "terminal", piece: pieceHit.piece, id: pieceHit.id }); changed(); return; }
        if (hit?.type === "node" && nodeDegree(doc(), hit.id) >= 2) setSelection({ type: "node", id: hit.id });
        else if (hit) say("請點選路口（兩條以上道路相接的節點）");
        changed();
        return;
      }
      // select tool
      const handle = cornerHandleAt(screen);
      if (marker && !handle) { setSelection({ type: marker.type, ...(marker.id && { id: marker.id }) }); drag = { kind: "marker", key: marker.key }; changed(); return; }
      if (handle) { drag = { kind: "corner", corner: handle, node: handle.node }; changed(); return; }
      if (!hit && pieceHit) {
        if (pieceHit.type === "terminal") { setSelection({ type: "terminal", piece: pieceHit.piece, id: pieceHit.id }); drag = null; }
        else {
          const piece = pieceById(doc(), pieceHit.id), at = world(screen);
          setSelection({ type: "piece", id: pieceHit.id });
          drag = { kind: "piece", id: pieceHit.id, grab: [at[0] - piece.anchor.x, at[1] - piece.anchor.y], moved: false };
        }
        changed();
        return;
      }
      if (!hit) { setSelection(null); drag = { kind: "pan", last: [screen.x, screen.y] }; changed(); return; }
      if (hit.type === "node") { setSelection({ type: "node", id: hit.id }); drag = { kind: "node", id: hit.id, moved: false }; }
      else if (hit.type === "via") { setSelection({ type: "via", road: hit.road, index: hit.index }); drag = { kind: "via", road: hit.road, index: hit.index }; }
      else setSelection({ type: "road", id: hit.id });
      changed();
    },

    pointerMove(screen) {
      if (drag?.kind === "pan") {
        state.view = panBy(state.view, screen.x - drag.last[0], screen.y - drag.last[1]);
        drag.last = [screen.x, screen.y];
        changed();
        return;
      }
      if (drag?.kind === "node") {
        const target = snap(screen, { ignoreNode: drag.id });
        drag.moved = true;
        drag.target = target;
        history.execute("移動節點", d => moveNode(d, drag.id, target.x, target.y), { merge: `node:${drag.id}` });
        changed();
        return;
      }
      if (drag?.kind === "piece") {
        const at = world(screen), grid = state.gridM;
        const place = value => (grid > 0 && !screen.alt ? Math.round(value / grid) * grid : value);
        drag.moved = true;
        history.execute("移動交流道", d => setPieceAnchor(d, drag.id, { x: place(at[0] - drag.grab[0]), y: place(at[1] - drag.grab[1]) }), { merge: `piece:${drag.id}` });
        changed();
        return;
      }
      if (drag?.kind === "marker") { dragMarker(screen); changed(); return; }
      if (drag?.kind === "via") {
        const target = snap(screen, { ignoreRoad: drag.road });
        history.execute("移動中間點", d => moveVia(d, drag.road, drag.index, target.x, target.y), { merge: `via:${drag.road}:${drag.index}` });
        changed();
        return;
      }
      if (drag?.kind === "corner") {
        const radius = radiusFromHandle(drag.corner, world(screen));
        const roads = drag.corner.roads;
        history.execute("調整圓角半徑", d => setCornerRadius(d, drag.node, radius, roads), { merge: `corner:${drag.node}:${drag.corner.key}` });
        drag.corner = junctionCorners(doc(), drag.node).find(corner => corner.key === drag.corner.key) ?? drag.corner;
        changed();
        return;
      }
      if (state.tool === "draw") { state.cursor = snap(screen); changed(); return; }
      state.hover = hitTest(doc(), world(screen), { scale: state.view.scale });
      changed();
    },

    pointerUp(screen) {
      const finished = drag;
      drag = null;
      if (finished?.kind === "node" && finished.moved) {
        // Dropped on another node: join them.
        const target = snap(screen, { ignoreNode: finished.id });
        if (target.kind === "node") {
          history.execute("合併節點", d => moveNode(d, finished.id, target.x, target.y, { into: target.nodeId }), { merge: `node:${finished.id}` });
          setSelection({ type: "node", id: target.nodeId });
        }
      }
      history.seal();
      changed();
    },

    doubleClick(screen) {
      if (state.tool !== "select") return;
      const hit = hitTest(doc(), world(screen), { scale: state.view.scale });
      if (hit?.type === "road") {
        const result = history.execute("加中間點", d => addVia(d, hit.id, hit.point));
        history.seal();
        if (result.ok !== false) setSelection({ type: "via", road: hit.id, index: result.index });
      } else if (hit?.type === "via") {
        history.execute("刪除中間點", d => removeVia(d, hit.road, hit.index));
        history.seal();
        setSelection({ type: "road", id: hit.road });
      }
      changed();
    },

    wheel(screen) {
      state.view = zoomAt(state.view, screen.deltaY < 0 ? 1.15 : 1 / 1.15, [screen.x, screen.y]);
      changed();
    },

    confirmDelete() {
      const pending = state.pendingDelete;
      if (!pending) return false;
      history.execute("刪除", d => deleteSelection(d, pending.target));
      history.seal();
      setSelection(null);
      changed();
      return true;
    },
    cancelDelete() { state.pendingDelete = null; changed(); },
    deleteSelected() { const ok = requestDelete(state.selection); changed(); return ok; },
    finishDrawing() { const ok = finishDrawing(); changed(); return ok; },

    // Keyboard: returns true when the key was used (the page then prevents the browser's own action).
    key(event) {
      const { key } = event;
      const lower = key.toLowerCase();
      if ((event.ctrl || event.meta) && lower === "z") { (event.shift ? history.redo() : history.undo()); api.refresh(); return true; }
      if ((event.ctrl || event.meta) && lower === "y") { history.redo(); api.refresh(); return true; }
      if (key === "Escape") {
        if (state.drawing) state.drawing = null;
        else if (state.pendingDelete) state.pendingDelete = null;
        else state.selection = null;
        drag = null;
        changed();
        return true;
      }
      if (key === "Enter" && state.drawing) { finishDrawing(); changed(); return true; }
      if ((key === "Delete" || key === "Backspace") && state.selection) { requestDelete(state.selection); changed(); return true; }
      if (key === "Tab") {
        const items = [...doc().nodes.map(node => ({ type: "node", id: node.id })), ...doc().roads.map(road => ({ type: "road", id: road.id })), ...(doc().pieces ?? []).map(piece => ({ type: "piece", id: piece.id }))];
        if (!items.length) return false;
        const at = items.findIndex(item => state.selection && item.type === state.selection.type && item.id === state.selection.id);
        setSelection(items[(at + (event.shift ? items.length - 1 : 1)) % items.length]);
        changed();
        return true;
      }
      const moved = keyboardView(state.view, key);
      if (moved) { state.view = moved; changed(); return true; }
      return false;
    },
  };
  return api;
}

// The selection as the inspector needs it.
export function selectionInfo(doc, selection) {
  if (!selection) return null;
  if (selection.type === "ego") return doc.ego ? { type: "ego", ego: doc.ego } : null;
  if (selection.type === "event") { const event = doc.events.find(row => row.id === selection.id); return event ? { type: "event", event } : null; }
  if (selection.type === "piece") { const piece = pieceById(doc, selection.id); return piece ? { type: "piece", piece } : null; }
  if (selection.type === "terminal") { const piece = pieceById(doc, selection.piece); return piece ? { type: "terminal", piece, terminal: selection.id } : null; }
  if (selection.type === "node") {
    const node = nodeById(doc, selection.id);
    return node ? { type: "node", node, degree: nodeDegree(doc, node.id), arms: nodeArms(doc, node.id) } : null;
  }
  const road = roadById(doc, selection.type === "via" ? selection.road : selection.id);
  return road ? { type: selection.type, road, points: roadPoints(doc, road) } : null;
}
