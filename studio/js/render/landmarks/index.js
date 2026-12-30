// Buildings with a model of their own: which one, and its numbers, come with the place (scenery/landmarks.js).
import { Shape } from "./shape.js";
import { church } from "./church.js";
import { clockTower } from "./clock-tower.js";
import { cornerStore } from "./corner-store.js";
import { fountain } from "./fountain.js";
import { gate } from "./gate.js";
import { kabukiTheatre } from "./kabuki-theatre.js";
import { latticeTower } from "./lattice-tower.js";
import { martialHall } from "./martial-hall.js";
import { station } from "./station.js";
import { temple } from "./temple.js";
import { templeHall } from "./temple-hall.js";
import { templePorch } from "./temple-porch.js";

const MODELS = { church, clock_tower: clockTower, corner_store: cornerStore, fountain, gate, kabuki_theatre: kabukiTheatre, lattice_tower: latticeTower, martial_hall: martialHall, station, temple, temple_hall: templeHall, temple_porch: templePorch };

// The outline seen from the front (front_bearing_deg, clockwise from north): its middle, the way along the front (to the right as one
// looks at it), and half its length and depth.
export function frameOf(ring, bearing) {
  const a = bearing * Math.PI / 180, n = [Math.sin(a), Math.cos(a)], u = [-n[1], n[0]];
  const range = way => { const along = ring.map(p => p[0] * way[0] + p[1] * way[1]); return [Math.min(...along), Math.max(...along)]; };
  const [s0, s1] = range(u), [o0, o1] = range(n), s = (s0 + s1) / 2, o = (o0 + o1) / 2;
  return { origin: [u[0] * s + n[0] * o, u[1] * s + n[1] * o], u, long: (s1 - s0) / 2, deep: (o1 - o0) / 2 };
}

const numbers = landmark => Object.fromEntries(Object.entries(landmark.dimensions).map(([name, { value }]) => [name, value]));
// A model that is only part of a building with a measured shape: which faces of that shape (points [x, y, z over the ground]) it
// stands for; null for every other building, whose model is the whole of it.
export function coveredFaces({ landmark, footprint }) {
  const covers = MODELS[landmark?.model]?.covers;
  return covers ? points => covers(points, numbers(landmark), { ring: footprint }) : null;
}

// Draws the building's own model on its outline; null where it has none. open: how high light passes under it.
export function drawLandmark(w, { landmark, variation, footprint }, ring, base) {
  if (landmark?.drawn_with) return { open: 0 }; // part of another one's model
  const model = MODELS[landmark?.model];
  if (!model) return null;
  const { origin, u, long, deep } = frameOf(ring, landmark.front_bearing_deg.value);
  const d = numbers(landmark);
  model(new Shape(w, { origin, u, base, seed: variation }), d, { long, deep, ring: footprint });
  w.face = null;
  return { open: d.open_below ?? 0 };
}
