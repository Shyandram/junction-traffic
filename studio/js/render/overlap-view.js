// Seeing through overlapping roads (G11). Pure functions: the renderer asks them for the camera test, the clipping
// height and the opacity of every upper deck; nothing here touches WebGL.
//
// A deck is a raised lane (or junction path) that passes over another road: scene-builder.js collects its mesh and
//   { id, center: polyline [x, y, z], width, zMin, zMax, under: [lane ids passed over] }.
// Three independent aids, only the first on by default:
//   auto (default on)  top-down view and a deck over another road: the deck's surface and the vehicles on it are drawn
//                      at DECK_OPACITY.
//   cut-away (off)     structures above a chosen height are not drawn (the renderer clips them with a plane at
//                      clipHeightZ()).
//   selection fade     (off) a selected vehicle or lane under a deck fades that deck to SELECTION_FADE_OPACITY.
import { nearestStation, poseAlong } from "./geometry.js";

// 假設 (no source): the orbit camera counts as top-down from this pitch (about 69 degrees above the horizon); the top
// camera's own pitch is 1.5 rad.
export const TOP_VIEW_PITCH_RAD = 1.2;
// 假設 (no source): fixed opacities, chosen so the road below still reads through the deck.
export const DECK_OPACITY = 0.45;
export const SELECTION_FADE_OPACITY = 0.2;
// Same clearance scene-builder's overpass test uses (a deck is "over" a road when at least this much higher).
export const DECK_CLEARANCE_M = 3;
// How far from the deck's height a point may be and still count as on it (m).
const ON_DECK_Z_M = 1.5;

export function isTopDown({ mode, pitch }) {
  return mode === "top" || (mode === "orbit" && pitch >= TOP_VIEW_PITCH_RAD);
}

// World z of the cutting plane for a cut-away height above ground (m); Infinity (nothing clipped) when off.
export function clipHeightZ(groundZ, cutawayM) {
  return Number.isFinite(cutawayM) ? groundZ + cutawayM : Infinity;
}

export const agentClipped = (z, clipZ) => z > clipZ;

// Upper end of the cut-away slider: the highest deck above ground, rounded up to a whole metre (0 with no deck).
export function cutawayMax(decks, groundZ) {
  if (!decks.length) return 0;
  return Math.max(1, Math.ceil(Math.max(...decks.map(item => item.zMax)) - groundZ));
}

function stationOf(deck, point) {
  const near = nearestStation(deck.center, point);
  return { near, z: poseAlong(deck.center, near.s).position[2] };
}

// Is the point on the deck's road surface (inside its width, near its height)?
export function onDeck(point, deck) {
  const { near, z } = stationOf(deck, point);
  return near.distance <= deck.width / 2 && Math.abs((point[2] ?? 0) - z) <= ON_DECK_Z_M;
}

// Decks that pass over the point (inside their width, higher than the point by the clearance or more).
export function decksAbovePoint(point, decks) {
  return decks.filter(deck => {
    const { near, z } = stationOf(deck, point);
    return near.distance <= deck.width / 2 && z - (point[2] ?? 0) > DECK_CLEARANCE_M;
  });
}

// Opacity of every deck for this frame: Map(deck id -> 0..1).
//   topDown       isTopDown() of the camera
//   auto          the default aid (true unless turned off)
//   selectionFade the opt-in aid, with selectedPoint [x, y, z] (a vehicle) and/or selectedLaneId
export function deckOpacities(decks, { topDown = false, auto = true, selectionFade = false, selectedPoint = null, selectedLaneId = null } = {}) {
  const result = new Map();
  const over = new Set();
  if (selectionFade) {
    if (selectedPoint) for (const deck of decksAbovePoint(selectedPoint, decks)) over.add(deck.id);
    if (selectedLaneId) for (const deck of decks) if (deck.under.includes(selectedLaneId)) over.add(deck.id);
  }
  for (const deck of decks) {
    let opacity = 1;
    if (auto && topDown && deck.under.length) opacity = DECK_OPACITY;
    if (over.has(deck.id)) opacity = Math.min(opacity, SELECTION_FADE_OPACITY);
    result.set(deck.id, opacity);
  }
  return result;
}
