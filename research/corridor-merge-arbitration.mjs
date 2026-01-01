// G27 1b C-MZ1 MZ-6 Stage A: registers the C-MZ1 arbiter with the live world (plan docs/superpowers/plans/2026-12-03-c-mz1-mz6-integration-plan.md, rev 3).
// A world with closed_loop.merge_arbitration = "c-mz1" decides each step through this arbiter: the same session code as the prototype (corridor-merge-lookahead.mjs
// createArbiterSession), on a scene built from the world's own scenario (arbiterScene: the prepared map, plus the arbiter config's zone list). Importing this module
// is what enables the switch; the world refuses to step with the switch on until it is imported (an import cycle world <-> arbiter is avoided).
import { registerMergeArbiter } from "./corridor-world.mjs";
import { arbiterScene, createArbiterSession } from "./corridor-merge-lookahead.mjs";

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const scenes = new Map();

registerMergeArbiter({
  create({ effective, config, previous }) {
    const agents = [...previous].sort(byId);
    const corpusMap = { ...effective.map, merge_zones: config.zones };
    // the scene depends on the map, the zone list and the bodies present at the start (their routes); cached by that key
    const key = JSON.stringify([effective.map, config.zones, agents.map(agent => [agent.id, agent.lane_id])]);
    if (!scenes.has(key)) scenes.set(key, { id: `mz6:${scenes.size}`, scene: arbiterScene({ json: effective, corpusMap, vehicles: agents.map(agent => [agent.id, agent.lane_id]) }) });
    // A6: the routes a session learns (bodies spawned after its start) belong to that session and its forks, never to the cached scene
    const { id, scene } = scenes.get(key);
    return createArbiterSession({ id, scene: { ...scene, routes: new Map(scene.routes), learned: new Map(scene.learned) } }, { previous: agents });
  },
});
