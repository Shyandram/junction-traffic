import { once } from "node:events";
import { isDeepStrictEqual } from "node:util";

const SIGNAL_KEYFRAME_TICKS = 600;

export function sceneMessage(scenario) {
  const facilities = scenario.parking?.facilities;
  return {
    type: "scene", protocol_version: 1, manifest: scenario.manifest, map: scenario.map,
    ...(facilities?.length ? { parking_facilities: facilities } : {}),
    ...(scenario.range_sensors ? { range_sensors: scenario.range_sensors } : {}),
  };
}

export function initialFrame(observation, { done = false } = {}) {
  return { type: "frame", observation, events: [], applied_actions: {}, done,
    end_reason: done ? "duration_reached" : null };
}

export function frameMessage(result) {
  const { scene_update, ...frame } = result;
  return { type: "frame", ...frame };
}

async function send(record) {
  if (!process.stdout.write(JSON.stringify(record) + "\n")) await once(process.stdout, "drain");
}

function signalDeltaFrame(frame, previous) {
  const { signals, ...observation } = frame.observation;
  const changed = Object.entries(signals ?? {}).filter(([id, state]) =>
    !Object.hasOwn(previous, id) || !isDeepStrictEqual(previous[id], state));
  for (const id of Object.keys(previous)) {
    if (!Object.hasOwn(signals ?? {}, id)) changed.push([id, null]);
  }
  return { ...frame, observation: { ...observation, signals_delta: true,
    ...(changed.length > 0 && { signals: Object.fromEntries(changed) }) } };
}

// `onFrame` sees every simulation frame, including ticks omitted from sampled output.
export async function streamWorld(world, scenario, { observation: restored, scene, actions, onFrame, recordStride = 1 } = {}) {
  try {
    let observation = restored ?? await world.reset(scenario);
    let done = world.done === true;
    await send(scene ?? sceneMessage(scenario));
    const first = initialFrame(observation, { done });
    onFrame?.(first);
    await send(first);
    let previousSignals = observation.signals;
    let signalKeyframe = Math.floor(observation.tick / SIGNAL_KEYFRAME_TICKS);
    while (!done) {
      const action = actions && await actions(observation.tick);
      const result = await world.step(action);
      if (result.scene_update) await send(result.scene_update);
      const frame = frameMessage(result);
      onFrame?.(frame);
      if (result.done || result.scene_update || frame.events?.length || result.observation.tick % recordStride === 0) {
        const { signals, tick } = result.observation;
        const bucket = Math.floor(tick / SIGNAL_KEYFRAME_TICKS);
        const delta = !result.scene_update && bucket === signalKeyframe &&
          (Object.keys(signals ?? {}).length > 0 || Object.keys(previousSignals ?? {}).length > 0);
        await send(delta ? signalDeltaFrame(frame, previousSignals ?? {}) : frame);
        previousSignals = signals;
        signalKeyframe = bucket;
      }
      ({ observation, done } = result);
    }
  } finally {
    await world.close?.();
  }
}
