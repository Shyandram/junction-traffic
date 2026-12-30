// A camera fixed to a vehicle's body, for driving programs (port/camera/): no smoothing, no level horizon, a plain pinhole.
//
// A camera is { name, width, height, fx, fy, cx, cy, forward_m, left_m, up_m, yaw_rad, pitch_rad, roll_rad }.
// - The body origin is the vehicle's position_m: the middle of its box, on the road. Forward, left and up are the body's own
//   directions and turn with its yaw, pitch and roll.
// - The three angles turn the camera within the body: yaw to the left, pitch upwards, roll with the right side down.
// - Pixels are counted from the picture's upper left corner, so a picture 1928 wide spans 0 to 1928 and its middle is 964.
//   A program that counts pixel centres as whole numbers (OpenCV) has cx and cy smaller by 0.5.
import { vehiclePoint } from "./cockpit.js";
import { multiply, v3 } from "./math.js";

// Nothing nearer is drawn. The own vehicle is left out, so nothing has to be this close, and depth is finer than with less.
export const SENSOR_NEAR_M = 0.3;
// The focal length of the views people use, in a window 1080 lines high (camera.js MAP_FOV): the levels of detail are tuned to it.
const VIEW_FOCAL_PX = 540 / Math.tan(0.36);

const NUMBERS = ["width", "height", "fx", "fy", "cx", "cy", "forward_m", "left_m", "up_m", "yaw_rad", "pitch_rad", "roll_rad"];

// Fills in what may be left out (the middle of the picture, no turn, the middle of the vehicle) and refuses what cannot be drawn.
export function sensorSpec(spec) {
  const full = { cx: spec.width / 2, cy: spec.height / 2, fy: spec.fx, forward_m: 0, left_m: 0, yaw_rad: 0, pitch_rad: 0, roll_rad: 0, ...spec };
  if (typeof full.name !== "string" || !full.name) throw new Error("a camera needs a name");
  const unknown = Object.keys(full).filter(key => key !== "name" && !NUMBERS.includes(key));
  if (unknown.length) throw new Error(`camera ${full.name}: unknown field ${unknown.join(", ")}`);
  for (const key of NUMBERS) if (!Number.isFinite(full[key])) throw new Error(`camera ${full.name}: ${key} must be a number`);
  if (!(full.fx > 0 && full.fy > 0)) throw new Error(`camera ${full.name}: fx and fy must be positive`);
  for (const key of ["width", "height"]) if (!Number.isInteger(full[key]) || full[key] < 1 || full[key] > 4096) throw new Error(`camera ${full.name}: ${key} must be a whole number from 1 to 4096`);
  return full;
}

const turn = (angles, direction) => vehiclePoint({ ...angles, position_m: [0, 0, 0] }, direction);

// Column-major GL projection of a pinhole.
export function pinhole({ width, height, fx, fy, cx, cy }, near, far) {
  return new Float32Array([
    2 * fx / width, 0, 0, 0,
    0, 2 * fy / height, 0, 0,
    1 - 2 * cx / width, 2 * cy / height - 1, -(far + near) / (far - near), -1,
    0, 0, -2 * far * near / (far - near), 0,
  ]);
}

// Stands in for the Camera (camera.js) while the renderer draws one picture.
export class SensorCamera {
  constructor(spec, body, { sceneSize = 100, farthest = 0 } = {}) {
    this.mode = "sensor";
    this.spec = spec;
    this.body = body;         // the agent it is fixed to
    this.sceneSize = sceneSize;
    this.farthest = farthest;
    this.eye = vehiclePoint(body, [spec.forward_m, spec.left_m, spec.up_m]);
    const [back, right, up] = [[-1, 0, 0], [0, -1, 0], [0, 0, 1]].map(axis => turn(body, turn(spec, axis)));
    this.view = new Float32Array([
      right[0], up[0], back[0], 0,
      right[1], up[1], back[1], 0,
      right[2], up[2], back[2], 0,
      -v3.dot(right, this.eye), -v3.dot(up, this.eye), -v3.dot(back, this.eye), 1,
    ]);
    this.fov = 2 * Math.atan(spec.height / 2 / spec.fy);
    // A lens longer than the views' own: detail is drawn farther out by reach, and things are left out later by spread.
    this.reach = Math.max(1, spec.fy / VIEW_FOCAL_PX);
    this.spread = Math.max(1, Math.max(2 * spec.fx / spec.width, 2 * spec.fy / spec.height) * Math.tan(0.36));
  }

  update() {
    this.projection = pinhole(this.spec, SENSOR_NEAR_M, Math.max(600, this.sceneSize * 3, this.farthest));
    return this.viewProj = multiply(this.projection, this.view);
  }
}
