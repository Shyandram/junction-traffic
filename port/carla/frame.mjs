// Coordinate frames.
//   Junction replay + exported .xodr : ENU, right-handed, x east, y north, z up, yaw (= OpenDRIVE hdg) counter-clockwise from +x, radians.
//   CARLA (Unreal Engine)            : left-handed, x forward/east, y right, z up, Rotation(pitch, yaw, roll) in degrees,
//                                      yaw positive clockwise seen from above (turns +x toward +y).
// CARLA's OpenDRIVE reader applies "Unreal's Y axis hack" (carla LibCarla/source/carla/road/Lane.cpp, Lane::ComputeTransform, tag 0.9.15):
//   location.y *= -1; tangent *= -1
// so a point (x, y, z) of the .xodr appears at CARLA location (x, -y, z), and OpenDRIVE heading h appears as yaw = -degrees(h).
// The same mapping is applied to actor poses so vehicles stay on the lanes CARLA builds from the file.
// pitch (nose up positive) and roll (right side down positive) are passed through unchanged. Checked in CARLA 0.9.15 on 2026-12-09 on a 6 % grade
// and with +-8 deg of roll (README section 7): CARLA pitch + is nose up, CARLA roll + is right side down, so no sign change is needed.

const wrapDeg = d => { let x = ((d + 180) % 360 + 360) % 360 - 180; return x === -180 ? 180 : x; };

export function toCarlaLocation([x, y, z = 0]) { return { x, y: -y, z }; }
export function toCarlaYawDeg(yawRad) { const d = -yawRad * 180 / Math.PI; return wrapDeg(d) + 0; }
export function toCarlaTransform({ x, y, z = 0, yaw = 0, pitch = 0, roll = 0 }) {
  return { location: toCarlaLocation([x, y, z]), rotation: { pitch: pitch * 180 / Math.PI, yaw: toCarlaYawDeg(yaw), roll: roll * 180 / Math.PI } };
}
// inverse, for tests
export function fromCarlaTransform({ location, rotation }) {
  return { x: location.x, y: -location.y, z: location.z, yaw: wrapDeg(-rotation.yaw) * Math.PI / 180 };
}
