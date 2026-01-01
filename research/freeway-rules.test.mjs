// Task 5 (G12 F0): the six rule switches. Expected values come from the plan's R2 table and R5, never from the module under test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FREEWAY_RULE_DEFAULTS, resolveFreewayRules } from './freeway-rules.mjs';

test('defaults are the R2 table', () => {
  assert.deepEqual(FREEWAY_RULE_DEFAULTS, {
    lane_permissions: 'off',
    lane_change_prohibitions: 'off',
    acceleration_lane: 'end-merge',
    weave_connection: 'single',
    class_speed_limits: 'off',
    overtake_right: 'allowed'
  });
  assert.ok(Object.isFrozen(FREEWAY_RULE_DEFAULTS));
  for (const input of [undefined, null, {}]) {
    const r = resolveFreewayRules(input);
    assert.deepEqual(r, FREEWAY_RULE_DEFAULTS);
    assert.ok(Object.isFrozen(r));
  }
});

test('a partial input keeps the other defaults, and every R2 value is accepted', () => {
  const r = resolveFreewayRules({ lane_permissions: 'static', weave_connection: 'sumo-two-lane' });
  assert.equal(r.lane_permissions, 'static');
  assert.equal(r.weave_connection, 'sumo-two-lane');
  assert.equal(r.acceleration_lane, 'end-merge');
  const all = resolveFreewayRules({ lane_permissions: 'static', lane_change_prohibitions: 'static', acceleration_lane: 'dead-end', weave_connection: 'sumo-two-lane', class_speed_limits: 'map', overtake_right: 'allowed' });
  assert.deepEqual(Object.keys(all), Object.keys(FREEWAY_RULE_DEFAULTS));
  assert.ok(Object.isFrozen(all));
  assert.equal(resolveFreewayRules({ overtake_right: 'allowed' }).overtake_right, 'allowed');
});

test('unknown rule keys and values are rejected naming the valid values', () => {
  assert.throws(() => resolveFreewayRules({ lane_permission: 'static' }), /^Error: Unknown freeway rule: lane_permission$/);
  assert.throws(() => resolveFreewayRules({ lane_permissions: 'on' }), /^Error: Invalid lane_permissions: on; expected one of off, static$/);
  assert.throws(() => resolveFreewayRules({ acceleration_lane: true }), /Invalid acceleration_lane: true; expected one of end-merge, dead-end/);
  assert.throws(() => resolveFreewayRules({ class_speed_limits: undefined }), /Invalid class_speed_limits: undefined; expected one of off, map/);
  assert.throws(() => resolveFreewayRules('static'), /rules must be an object/);
  assert.throws(() => resolveFreewayRules([]), /rules must be an object/);
});

test('overtake_right prohibited is rejected with the D75 message', () => {
  assert.throws(() => resolveFreewayRules({ overtake_right: 'prohibited' }), { message: 'overtake_right: prohibited lands with D75 (phase 4); F0 supports allowed only' });
  assert.throws(() => resolveFreewayRules({ overtake_right: 'sometimes' }), /Invalid overtake_right: sometimes; expected one of allowed, prohibited/);
});
