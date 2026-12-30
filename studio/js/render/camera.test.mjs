// The follow camera stands where it can see the car: in front of walls, under roofs (camera-clear.js).
import assert from "node:assert/strict";
import test from "node:test";
import { Camera } from "./camera.js";
import { cameraObstacles } from "./camera-clear.js";

const car = (z = 0, x = 0) => ({ id: "ego", position_m: [x, 0, z], yaw_rad: 0, length_m: 4.5 });
const box = (x0, x1, height, extra = {}) => ({ footprint: [[x0, -20], [x1, -20], [x1, 20], [x0, 20]], height, min_height: 0, ...extra });
const looking = (obstacles, agent = car(), frames = 120) => {
  const camera = new Camera();
  camera.setMode("follow"); camera.obstacles = obstacles;
  const eyes = [];
  for (let i = 0; i < frames; i++) { camera.update(1280, 720, agent, 1 / 30); eyes.push([...camera.eye]); }
  return { eye: eyes.at(-1), eyes, camera };
};
const open = () => looking(cameraObstacles()).eye;
const inside = ([x, , z], [x0, x1, height]) => x > x0 && x < x1 && z < height;

test("with nothing behind the car the follow eye is where it was", () => {
  const [x, y, z] = open();
  assert(Math.abs(x + 15.25) < 0.01 && Math.abs(y) < 0.01 && Math.abs(z - (15.25 * Math.tan(0.2) + 1.2)) < 0.01, `${x} ${y} ${z}`);
});

test("a house behind: the eye comes in front of its wall, not through it, and no nearer than 6 m", () => {
  const { eye } = looking(cameraObstacles({ buildings: [box(-30, -10, 12)] }));
  assert(eye[0] > -10 && eye[0] <= -6, `${eye}`);
});

test("a house too near behind: the eye goes above the car, out of the wall", () => {
  const { eye } = looking(cameraObstacles({ buildings: [box(-30, -3, 9)] }));
  assert(!inside(eye, [-30, -3, 9]) && eye[2] > 8, `${eye}`);
});

test("a low wall the sight line passes over does not move the eye; a part raised over the road does not either", () => {
  assert.deepEqual(looking(cameraObstacles({ buildings: [box(-13, -12, 1)] })).eye, open());
  assert.deepEqual(looking(cameraObstacles({ buildings: [box(-30, -10, 20, { min_height: 8 })] })).eye, open());
});

test("in a tunnel the eye stays under the ceiling, behind the car", () => {
  const tunnel = { points: [[-60, 0, -6], [60, 0, -6]], width: 3.5, clearance: 4.5 };
  const camera = looking(cameraObstacles({ covered: [tunnel], groundZ: 0 }), car(-6)), { eye } = camera;
  assert(eye[2] < -6 + 4.3 && eye[2] > -6 + 2 && eye[0] < -6, `${eye}`);
});

test("under a deck the eye stays below it", () => {
  const deck = { center: [[0, -40, 4], [0, 40, 4]], width: 60 };
  const { eye } = looking(cameraObstacles({ decks: [deck] }), car(0));
  assert(eye[2] < 3, `${eye}`);
});

test("the eye moves to its new place without a jump", () => {
  const camera = looking(cameraObstacles()).camera;
  camera.obstacles = cameraObstacles({ buildings: [box(-30, -10, 12)] });
  let from = [...camera.eye];
  for (let i = 0; i < 30; i++) { camera.update(1280, 720, car(), 1 / 30); assert(Math.hypot(camera.eye[0] - from[0], camera.eye[2] - from[2]) < 3, `step ${i}`); from = [...camera.eye]; }
  assert(camera.eye[0] > -10);
});

test("in a way through a building the eye does not climb into or over it", () => {
  const house = { footprint: [[-30, -4], [8, -4], [8, 4], [-30, 4]], height: 12, min_height: 0 };
  const wall = { footprint: [[-34, -4], [-3, -4], [-3, -2], [-34, -2]], height: 3, min_height: 0 };
  const { eye } = looking(cameraObstacles({ buildings: [house] }));
  assert(eye[2] <= 3.5 && eye[0] <= -6, `${eye}`);
  assert(looking(cameraObstacles({ buildings: [house, wall] })).eye[2] <= 3.5);
});

test("driving out of a tunnel the eye lowers and keeps its distance", () => {
  const tunnel = { points: [[-60, 0, 0], [0, 0, 0]], width: 7 };
  const { eye } = looking(cameraObstacles({ covered: [tunnel] }), car(0, 8));
  assert(Math.abs(eye[0] - (8 - 15.25)) < 0.01 && eye[2] > 1.5, `${eye}`);
});

test("under an arch the eye stays below the arch where the lane is, not below its crown", () => {
  // A 7 m carriageway's shell: radius 4.8, crown 4.28 up; at 4 m off the middle it is 2.46 up.
  const tunnel = { points: [[-60, -4, 0], [60, -4, 0]], width: 7 };
  const { eye } = looking(cameraObstacles({ covered: [tunnel] }));
  assert(eye[2] < 2.46, `${eye}`);
});

test("a mapped way through two adjoining buildings is open to the eye", () => {
  const block = (x0, x1) => ({ footprint: [[x0, -5], [x1, -5], [x1, 5], [x0, 5]], height: 10, min_height: 0 });
  const passages = [{ line: [[-30, 0], [10, 0]], half: 2, height: 4.5 }];
  const { eye } = looking(cameraObstacles({ buildings: [block(-30, -4), block(-4, 8)], passages }));
  assert(Math.abs(eye[0] + 15.25) < 0.01 && eye[2] < 4.5, `${eye}`);
});
