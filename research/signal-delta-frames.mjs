// Test helper: expand protocol-1 `signals_delta` frames from the corridor CLI stream (world-stream.mjs) back to full per-frame signals, so a test
// compares semantics (the signal state at each tick) and not the stream's delta encoding. A delta frame moves `signals` to the end of the observation;
// the expanded frame puts the full `signals` back where full snapshots carry it, so serialised bytes match the in-process trace.
import { replaySignals } from "../studio/js/sources/replay-signals.js";

/** Expands every delta frame in a list of parsed stream records (scene, frame ...); a scene record resets the signal state. Returns new records. */
export function expandSignalDeltas(records) {
  let signals;
  let order;
  return records.map(record => {
    if (record?.type === "scene") { signals = undefined; return record; }
    const { observation } = record ?? {};
    if (record?.type !== "frame" || !observation) return record;
    if (observation.signals_delta !== true) {
      signals = observation.signals;
      if (signals !== undefined && !order) order = Object.keys(observation);
      return record;
    }
    signals = replaySignals(observation, signals);
    const { signals_delta, signals: _delta, ...rest } = observation;
    const keys = Object.keys(rest);
    const at = order ? keys.indexOf(order[order.indexOf("signals") - 1]) + 1 : keys.length;
    const entries = Object.entries(rest);
    entries.splice(at, 0, ["signals", signals ?? {}]);
    return { ...record, observation: Object.fromEntries(entries) };
  });
}
