// v0.12 protocol-1 observations, sampled with --record-stride 4.
// Events accumulate between samples. Count a passage once, at its event tick.
export function summarise(lines) {
  const frames = [];
  let peak = 0, through = 0, step, end, signals;
  for (const line of lines) {
    if (!line) continue;
    const item = JSON.parse(line);
    if (item.type === "scene") {
      step = item.manifest.step_ns / 1e9;
      end = step * item.manifest.duration_ticks;
      continue;
    }
    if (item.type !== "frame") continue;
    const { agents, tick } = item.observation;
    signals = item.observation.signals_delta ? {...signals, ...item.observation.signals} : item.observation.signals;
    let stopped = 0;
    const bodies = agents.filter(a => a.valid !== false).map(a => {
      const [x,y] = a.position_m;
      if (a.type !== "pedestrian" && Math.hypot(...a.velocity_mps) < 0.5) stopped++;
      return [a.id, a.type, x, y, a.yaw_rad, a.length_m, a.width_m];
    });
    through += item.events.filter(e => e.type === "signal_pass").length;
    peak = Math.max(peak, stopped);
    frames.push({time: tick * step, ns: signals.ns.state, ew: signals.ew.state, stopped, through, bodies});
  }
  if (!end || frames[0]?.time !== 0 || frames.at(-1)?.time !== end) throw Error("Incomplete run");
  return { frames, peak, through, end };
}
