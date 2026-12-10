// v10 fix: event counts, unfinished trips and contacts of the synthetic scenes S1 (red), S2 (flow), D8 (seam), D6 (scripted), default against off.
//   node research/v10/moto-scene-counts.mjs   (JUNCTION_CORE_CLI)
import { redQueue, flowStraight, scriptedLateral, seamBothSides, runScene, unfinished } from "./moto-scenes.mjs";

const scenes = { S1: redQueue, S2: flowStraight, D8: seamBothSides, D6: scriptedLateral };
for (const [name, make] of Object.entries(scenes)) {
  for (const off of [false, true]) {
    const result = runScene(make(), { off });
    const keep = Object.fromEntries(Object.entries(result.counts).filter(([type]) => /filter|seam|contact|overrun|touch|stalled/.test(type)));
    console.log(JSON.stringify({ scene: name, mode: off ? "off" : "default", unfinished: result.arrivals ? unfinished(result).length : null, events: keep }));
  }
}
