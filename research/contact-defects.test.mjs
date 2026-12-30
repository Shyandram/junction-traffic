import assert from "node:assert/strict";
import test from "node:test";

import { contactLog, contactSetting, sumContacts } from "./contact-defects.mjs";

test("contacts are counted per encounter, pair type and place, wrecks and unfinished vehicles beside them", () => {
  const log = contactLog(0.1, 4);
  const agents = [{ id: "a", type: "car", lane_id: "w" }, { id: "b", type: "motorcycle", lane_id: "w" }, { id: "c", type: "car" }];
  const contact = (tick, ids, lane_id) => ({ observation: { tick, agents }, events: [{ type: "contact", agent_ids: ids, ...(lane_id && { lane_id }) }] });
  log.observe({ observation: { tick: 1, agents }, events: agents.map(a => ({ type: "spawn", agent_id: a.id })) });
  log.observe(contact(10, ["a", "b"], "w"));
  log.observe(contact(15, ["b", "a"], "w"));  // the same encounter
  log.observe(contact(40, ["a", "b"], "w"));  // apart for more than a second
  log.observe(contact(41, ["c", "d"]));
  log.observe({ observation: { tick: 50, agents }, events: [{ type: "vehicle_disabled", agent_id: "c" }, { type: "despawn", agent_id: "a" }] });
  const result = log.result();
  assert.deepEqual(result, { events: 4, encounters: 3, by_pair: { "car|motorcycle": 2, "car|other": 1 }, by_place: { w: 2, junction: 1 },
    wrecked_vehicles: 1, completed: 1, on_road_at_end: 2, never_spawned: 1 });
  assert.equal(sumContacts([result, result]).by_pair["car|motorcycle"], 4);
});

test("the setting is added to crash-free packages only, and physics restores the earlier behaviour", () => {
  assert.deepEqual(contactSetting({}, {}), { contact_consequences: "record_only" });
  assert.deepEqual(contactSetting({ crash_physics: {} }, {}), {});
  assert.deepEqual(contactSetting({}, { JUNCTION_CONTACT_CONSEQUENCES: "physics" }), {});
});
