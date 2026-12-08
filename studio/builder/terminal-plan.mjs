// Shared by the compiler side (pieces.mjs) and the editor (builder-piece-inspector.js): no imports, so the browser can load it.
// An edit of one signalised end ({ cycle_s?, offset_s?, phases: [{ green_s?, yellow_s?, all_red_s? }] }) as parameter overrides. The cycle is the
// sum of the phases (green, yellow and all-red), which is how every template fixture is built, so it follows the phases.
export function terminalPlanPatch(terminal, edit) {
  const patch = {};
  let cycle = 0;
  for (const phase of terminal.phases) {
    const change = edit.phases?.[phase.index] ?? {};
    for (const field of ["green_s", "yellow_s", "all_red_s"]) {
      const value = change[field] ?? phase[field];
      cycle += value;
      if (change[field] !== undefined && change[field] !== phase[field]) patch[phase.keys[field]] = change[field];
    }
  }
  if (cycle !== terminal.cycle_s || Object.keys(patch).length) patch[terminal.keys.cycle_s] = cycle;
  if (edit.offset_s !== undefined && edit.offset_s !== terminal.offset_s) patch[terminal.keys.offset_s] = edit.offset_s;
  return patch;
}

