import { indexIds, isId, requireValid } from "./road-map.mjs";

export function compileLaneChangeRestrictions(rows, zones) {
  if (rows === undefined) return null;
  indexIds(rows, "lane-change restriction");
  if (!rows.length) return null;
  const schedules = rows.map(({ id, zone_id: zoneId, source_s_m, tick, until_tick: until, source }) => {
    const zone = zones.get(zoneId);
    requireValid(zone && isId(source), `Invalid lane-change restriction zone or provenance: ${id}`);
    const range = source_s_m === undefined ? [zone.start, zone.end] : source_s_m;
    requireValid(Array.isArray(range) && range.length === 2 && range.every(Number.isFinite) &&
      range[0] >= zone.start && range[1] <= zone.end && range[1] > range[0], `Invalid lane-change restriction stations: ${id}`);
    requireValid(Number.isSafeInteger(tick) && tick >= 0 && Number.isSafeInteger(until) && until > tick,
      `Invalid lane-change restriction ticks: ${id}`);
    return { id, zoneId, from: range[0], to: range[1], tick, until };
  }).sort((a, b) => a.id < b.id ? -1 : Number(a.id > b.id));

  let cached, cachedFrom, cachedUntil;
  function at(tick) {
    if (cached && tick >= cachedFrom && tick < cachedUntil) return cached;
    const byId = new Map(), byZone = new Map();
    let nextChange = Infinity;
    for (const row of schedules) {
      if (row.tick > tick) nextChange = Math.min(nextChange, row.tick);
      else if (row.until > tick) {
        nextChange = Math.min(nextChange, row.until);
        byId.set(row.id, row);
        if (!byZone.has(row.zoneId)) byZone.set(row.zoneId, []);
        byZone.get(row.zoneId).push(row);
      }
    }
    cachedFrom = tick;
    cachedUntil = nextChange;
    cached = { byId, byZone };
    return cached;
  }

  function emitChanges(before, after, events) {
    if (before === after) return;
    for (const [id, row] of before.byId) if (!after.byId.has(id)) {
      events.push({ type: "lane_change_restriction_released", restriction_id: id, zone_id: row.zoneId });
    }
    for (const [id, row] of after.byId) if (!before.byId.has(id)) {
      events.push({ type: "lane_change_restriction_activated", restriction_id: id, zone_id: row.zoneId });
    }
  }

  return { at, emitChanges };
}
