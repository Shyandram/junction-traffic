const stages = ["inlet", "merge", "outlet"];
const gapKeys = ["gap_at_inlet", "gap_added_to_merge", "gap_added_to_outlet", "gap_at_outlet"];

export function summarizeStationFlowBudget(inputRows, eligibleMinuteIndexes) {
  const minutes = inputRows.map(row => {
    const { field, simulated } = row;
    const paired = (eligibleMinuteIndexes?.has(row.minute_index) ?? true) &&
      stages.every(stage => Number.isSafeInteger(field[stage]) && Number.isSafeInteger(simulated[stage]));
    const inletGap = field.inlet - simulated.inlet;
    const mergeGap = field.merge - simulated.merge;
    const outletGap = field.outlet - simulated.outlet;
    return { ...row, paired, gap_at_inlet: paired ? inletGap : null,
      gap_added_to_merge: paired ? mergeGap - inletGap : null,
      gap_added_to_outlet: paired ? outletGap - mergeGap : null, gap_at_outlet: paired ? outletGap : null };
  });
  const paired = minutes.filter(row => row.paired);
  const sum = select => paired.reduce((total, row) => total + select(row), 0);
  const stageTotals = side => Object.fromEntries(stages.map(stage => [stage, sum(row => row[side][stage])]));
  const totals = paired.length ? {
    requested: sum(row => row.requested), admitted: sum(row => row.admitted),
    field: stageTotals("field"), simulated: stageTotals("simulated"),
    ...Object.fromEntries(gapKeys.map(key => [key, sum(row => row[key])])),
  } : null;
  return { paired_minutes: paired.length, excluded_minutes: minutes.length - paired.length, totals, minutes };
}
