// Signal display rules from 道路交通標誌標線號誌設置規則 (K0040014, 2026-03-11),
// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040014&flno=<article>:
//   §199: signal housings and visors are dark green (深綠色). The regulation names the colour only; the hex value is a
//         rendering choice.
//   §231 ¶1(5): the pedestrian clearance interval shows a flashing green walking figure before red.
//   §233 ¶1(3): flashing is 50-60 flashes per minute with equal on and off time; 60 per minute (1 s period) is used,
//         the same period as the vehicle flashing states in renderer.js.
export const SIGNAL_HOUSING_COLOR = "#1f3d2c";

// Lamps of a pedestrian head for a walk group state. The sandbox engine's walk groups use "yellow" for the clearance
// interval (no new starts), which §231 displays as flashing green.
export function pedestrianLamps(state, timeNs) {
  if (state === "yellow") return { red: false, green: (timeNs / 1e9) % 1 < 0.5 };
  return { red: state === "red", green: state === "green" };
}
