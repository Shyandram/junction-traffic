// C-MZ1 spec rev 4.1, 4.2 (Lemma L): a rollout-level probe of the leader bracket on the engine's own longitudinal step (advanceLongitudinalReference, rest snap on).
// Three leader trajectories lo <= mid <= hi (pointwise speeds, so pointwise positions) drive one follower each: the realised follower behind `mid` must lie in
// [lo^K, hi^K], the followers behind `lo` and `hi`. "engine" brackets use the engine step as is; "branch" brackets (rev 4.1) evaluate, at every step at which the lo
// leader is at exact rest, both the rest-snap branch (leader speed 0) and the no-snap branch (leader speed > 0), lo^K taking the lower next position and hi^K the higher.
// Half the trials put the follower centimetres behind a leader at or near rest (the rest-snap regime). Prints the worst violation of each bracket.
//   node research/corridor-merge-bracket-probe.mjs [seed] [trials]
import { advanceLongitudinalReference as advance } from "./corridor-longitudinal.mjs";
import { REST_SNAP_MPS } from "./corridor-leader-braking.mjs";

const DT = 0.1, CAPABILITY = 4, PREFERRED = 3, HEADWAY = 1.5, ACCELERATION = 2, CRUISE = 10, TOLERANCE = 1e-9, STEPS = 120;
let seed = Number(process.argv[2] ?? 1);
const trials = Number(process.argv[3] ?? 20000);
const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

function step(position, speed, leaderRear, leaderSpeed, branch, restPossible) {
  const room = Math.max(0, leaderRear - position);
  const go = leader => advance(speed, Math.min(CRUISE, speed + ACCELERATION * DT), room, room, CAPABILITY, PREFERRED, DT, TOLERANCE, Infinity, room, leader, CAPABILITY,
    HEADWAY, position, Infinity, REST_SNAP_MPS, 0, Infinity);
  const own = go(leaderSpeed);
  if (branch === "engine" || !restPossible) return own;
  const other = go(leaderSpeed === 0 ? Number.MIN_VALUE : 0);
  return (branch === "min") === (other.nextPosition < own.nextPosition) ? other : own;
}

const worst = { branchLo: 0, branchHi: 0, engineLo: 0, engineHi: 0 };
for (let trial = 0; trial < trials; trial++) {
  const near = trial % 2 === 0, speeds = [[], [], []];
  let speed = near ? 0 : random() * CRUISE;
  for (let k = 0; k < STEPS; k++) {
    speed = near ? (random() < 0.8 ? 0 : 0.05 * random()) : Math.max(0, Math.min(CRUISE, speed + (random() - 0.55) * 1.2));
    if (random() < 0.15) speed = 0;
    speeds[0].push(speed);
  }
  const extra = () => random() < 0.4 ? 0 : random() < 0.5 ? 1e-3 * random() : (near ? 0.05 : 2) * random();
  for (let k = 0; k < STEPS; k++) { speeds[1].push(speeds[0][k] + extra()); speeds[2].push(speeds[1][k] + extra()); }
  const gap = near ? random() * 0.5 : random() * 20, speed0 = near ? random() * 0.5 : random() * CRUISE;
  const roll = (branch, which) => {
    let position = 0, own = speed0, rear = gap;
    const positions = [];
    for (let k = 0; k < STEPS; k++) {
      const next = step(position, own, rear, speeds[which][k], branch, speeds[0][k] === 0);
      position = next.nextPosition; own = next.nextSpeed; rear += speeds[which][k] * DT;
      positions.push(position);
    }
    return positions;
  };
  const realised = roll("engine", 1), branchLo = roll("min", 0), branchHi = roll("max", 2), engineLo = roll("engine", 0), engineHi = roll("engine", 2);
  for (let k = 0; k < STEPS; k++) {
    worst.branchLo = Math.max(worst.branchLo, branchLo[k] - realised[k]);
    worst.branchHi = Math.max(worst.branchHi, realised[k] - branchHi[k]);
    worst.engineLo = Math.max(worst.engineLo, engineLo[k] - realised[k]);
    worst.engineHi = Math.max(worst.engineHi, realised[k] - engineHi[k]);
  }
}
const metres = value => `${value.toExponential(3)} m`;
console.log(`${trials} trials x ${STEPS} steps; branch bracket: below lo^K ${metres(worst.branchLo)}, above hi^K ${metres(worst.branchHi)}; ` +
  `engine-only bracket: below lo^K ${metres(worst.engineLo)}, above hi^K ${metres(worst.engineHi)}`);
