// The display has distance and steering, no gear or cadence. Assume a fixed development of
// 2.2 wheel rotations per crank turn. Never advance a pedal on a stationary or separated machine.
export const crank = [-0.032, 0, 0.302];
export const arm = 0.164;
export const metresPerTurn = 2 * Math.PI * 0.336 * 2.2;

const theta = distance => -2 * Math.PI * distance / metresPerTurn;

// Thigh and shank from human_body.cpp (the same reference adult as body-pose.js). Intersect
// circles at the hip and ankle, choosing the solution with the knee forward. Bind at zero roll.
export function legAt(side, distance, motorcycle = false) {
  const angle = theta(distance);
  const y = side * (motorcycle ? 0.186 : 0.138);
  const hip = [motorcycle ? -0.177 : -0.169, y, motorcycle ? 0.885 : 0.958];
  const foot = motorcycle ? [-0.016, y, 0.309] :
    [crank[0] + side * arm * Math.cos(angle), y, crank[2] + side * arm * Math.sin(angle)];
  const ankle = [foot[0] - 0.073, y, foot[2] + 0.085];
  const x = ankle[0] - hip[0], z = ankle[2] - hip[2], span = Math.hypot(x, z);
  const along = (0.4222 ** 2 - 0.434 ** 2 + span ** 2) / (2 * span);
  const out = Math.sqrt(0.4222 ** 2 - along ** 2);
  const knee = [hip[0] + (x * along - z * out) / span, y, hip[2] + (z * along + x * out) / span];
  return { hip, knee, ankle, foot };
}

// A rigid rotation in the chain plane taking the bind start to the new start.
// Three rows of four, identical to the renderer's joint palette.
function place(data, index, from, to, angle) {
  const c = Math.cos(angle), s = Math.sin(angle);
  data.set([c, 0, -s, to[0] - c * from[0] + s * from[2],
    0, 1, 0, to[1] - from[1], s, 0, c, to[2] - s * from[0] - c * from[2]], index);
}

const incline = (a, b) => Math.atan2(b[2] - a[2], b[0] - a[0]);
const legs = [-1, 1].map(side => ({ side, rest: legAt(side, 0) }));
export const legBone = side => side < 0 ? 1 : 5;
export const pedals = {
  count: 9, // 0 static, then crank, level pedal and shoe, thigh and calf for each side
  write(distance, data, offset = 0) {
    for (const { side, rest } of legs) {
      const at = offset + legBone(side) * 12;
      const { foot, hip, knee, ankle } = legAt(side, distance);
      place(data, at, crank, crank, theta(distance));
      place(data, at + 12, rest.foot, foot, 0);
      place(data, at + 24, rest.hip, hip, incline(hip, knee) - incline(rest.hip, rest.knee));
      place(data, at + 36, rest.knee, knee, incline(knee, ankle) - incline(rest.knee, rest.ankle));
    }
  },
};

export function drivetrain(b, rear, radius) {
  const [x, , z] = crank;
  b.rod([x, -0.078, z], [x, 0.078, z], 0.038, "frame");
  b.rod([x, -0.074, z], [x, -0.059, z], 0.094, "steel", 0, b.near ? 30 : 12);
  b.rod([rear, -0.063, radius], [rear, -0.075, radius], 0.049, "frame", 0, 12);
  for (const side of [-1, 1]) {
    b.rod([x, -0.068, z + side * 0.092], [rear, -0.068, radius + side * 0.048], 0.006, "frame");
    const { foot } = legAt(side, 0);
    b.bone = legBone(side);
    b.rod([x, side * 0.081, z], [foot[0], side * 0.081, foot[2]], 0.016, "bright");
    b.rod([foot[0], side * 0.081, foot[2]], foot, 0.011, "steel");
    b.bone++;
    b.block(foot, [0.085, 0.095, 0.02], "black");
    if (b.near) for (const k of [-1, 1]) b.block([foot[0] + k * 0.043, foot[1], foot[2]], [0.003, 0.064, 0.01], "amber");
    b.bone = 0;
  }
}
