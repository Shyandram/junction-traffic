import { requireValid } from "./road-map.mjs";

const types = ["car", "motorcycle"];
const windowKey = ({ red_start_tick, red_until_tick }) => `${red_start_tick}:${red_until_tick}`;
const crossed = sample => sample.outcome === "crossed_red";
const censored = sample => sample.outcome === "censored";

function matchStatus(field, simulation) {
  if (!field) return simulation ? "simulation_only_recorded" : "neither_recorded";
  if (!simulation) return "field_only_recorded";
  return windowKey(field) === windowKey(simulation) ? "same_window" : "different_window";
}

function pairedOutcomes(pairs) {
  const outcomes = { both_crossed: 0, field_only_crossed: 0, simulation_only_crossed: 0, neither_crossed: 0, censored_on_either_side: 0 };
  let fieldCrossed = 0, simulationCrossed = 0, fieldCensored = 0, simulationCensored = 0;
  for (const { field, simulation } of pairs) {
    const fieldYes = crossed(field), simulationYes = crossed(simulation);
    fieldCrossed += Number(fieldYes);
    simulationCrossed += Number(simulationYes);
    fieldCensored += Number(censored(field));
    simulationCensored += Number(censored(simulation));
    if (censored(field) || censored(simulation)) outcomes.censored_on_either_side++;
    else if (fieldYes && simulationYes) outcomes.both_crossed++;
    else if (fieldYes) outcomes.field_only_crossed++;
    else if (simulationYes) outcomes.simulation_only_crossed++;
    else outcomes.neither_crossed++;
  }
  const count = pairs.length;
  const bounds = (minimum, maximum) => count ? [minimum / count, maximum / count] : null;
  return { outcomes, complete_pairs: count - outcomes.censored_on_either_side,
    field_rate_bounds: bounds(fieldCrossed, fieldCrossed + fieldCensored),
    simulation_rate_bounds: bounds(simulationCrossed, simulationCrossed + simulationCensored),
    simulation_minus_field_bounds: bounds(simulationCrossed - fieldCrossed - fieldCensored,
      simulationCrossed + simulationCensored - fieldCrossed) };
}

function summarizeType(pairs) {
  const exposure = { upstream_trips: pairs.length, field_recorded: 0, simulation_recorded: 0, neither_recorded: 0,
    field_only_recorded: 0, simulation_only_recorded: 0, different_window: 0, same_window: 0 };
  for (const { field, simulation, status } of pairs) {
    if (field) exposure.field_recorded++;
    if (simulation) exposure.simulation_recorded++;
    exposure[status]++;
  }
  return { exposure, same_window: pairedOutcomes(pairs.filter(pair => pair.status === "same_window")) };
}

function summarizeWindows(pairs) {
  const windows = new Map();
  for (const pair of pairs) {
    for (const side of ["field", "simulation"]) {
      const sample = pair[side];
      if (!sample) continue;
      const key = windowKey(sample);
      if (!windows.has(key)) {
        const { red_start_tick, red_until_tick, red_onset_known } = sample;
        windows.set(key, { red_start_tick, red_until_tick, red_onset_known, by_type: Object.fromEntries(types.map(type => [type,
          { field_recorded: 0, simulation_recorded: 0, same_window: 0, field_crossed: 0, simulation_crossed: 0 }])) });
      }
      const counts = windows.get(key).by_type[pair.type];
      counts[`${side}_recorded`]++;
      if (crossed(sample)) counts[`${side}_crossed`]++;
      if (side === "field" && pair.status === "same_window") counts.same_window++;
    }
  }
  return [...windows.values()].sort((a, b) => a.red_start_tick - b.red_start_tick || a.red_until_tick - b.red_until_tick);
}

export function compareAmitRedExposurePairs(requests, fieldSamples, simulationSamples) {
  const observed = new Map(fieldSamples.map(row => [row.agent_id, row]));
  const modeled = new Map(simulationSamples.map(row => [row.agent_id, row]));
  const rows = requests.map(({ agent_id, type }) => {
    const field = observed.get(agent_id) ?? null;
    const simulation = modeled.get(agent_id) ?? null;
    requireValid((!field || field.type === type) && (!simulation || simulation.type === type),
      `AMIT red exposure vehicle type does not match upstream trip ${agent_id}`);
    return { agent_id, type, field, simulation, status: matchStatus(field, simulation) };
  });
  const pairs = rows.filter(row => row.status !== "neither_recorded");
  return { by_type: Object.fromEntries(types.map(type => [type, summarizeType(rows.filter(row => row.type === type))])),
    windows: summarizeWindows(pairs), pairs };
}

export function compareAmitCommonRedWindows(compliant, candidate) {
  const first = new Map(compliant.pairs.filter(row => row.status === "same_window").map(row => [row.agent_id, row]));
  const second = candidate.pairs.filter(row => row.status === "same_window");
  const shared = second.filter(row => {
    const reference = first.get(row.agent_id);
    return reference && reference.type === row.type && windowKey(reference.field) === windowKey(row.field);
  });
  return Object.fromEntries(types.map(type => {
    const together = shared.filter(row => row.type === type);
    const referenceStats = pairedOutcomes(together.map(row => first.get(row.agent_id)));
    return [type, { trips: together.length, field_rate_bounds: referenceStats.field_rate_bounds,
      compliant_only_pairs: compliant.by_type[type].exposure.same_window - together.length,
      candidate_only_pairs: candidate.by_type[type].exposure.same_window - together.length,
      compliant: referenceStats, candidate: pairedOutcomes(together) }];
  }));
}
