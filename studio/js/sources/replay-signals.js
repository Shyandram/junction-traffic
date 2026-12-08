// Protocol 1 uses full snapshots unless signals_delta is true. Null deletes a group.
export function replaySignals(observation, previous) {
  if (observation.signals_delta !== true) return observation.signals;
  if (!observation.signals) return previous;
  const signals = { ...previous, ...observation.signals };
  for (const [id, state] of Object.entries(observation.signals)) {
    if (state === null) delete signals[id];
  }
  return signals;
}
