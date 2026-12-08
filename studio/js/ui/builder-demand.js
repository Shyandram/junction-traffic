// Demand of one entry as the form edits it (design 4.5): vehicle mix (car, motorcycle, heavy vehicle), destination ratios per other
// end node, and time segments that scale the flow. Edit functions take a document and return a new one, like builder-edit.js.
import { VEHICLE_TYPES } from "../../builder/vehicles.mjs";
import { clone, nodeById, normalize } from "./builder-model.js";

export const DEMAND_TYPES = Object.freeze(["car", "motorcycle", "heavy_vehicle"]);
export const DEMAND_LABELS = Object.freeze({ car: "汽車", motorcycle: "機車", heavy_vehicle: "大型車" });
export const MAX_FLOW_FACTOR = 20;

const fail = (doc, reason) => ({ ok: false, doc, reason });
const done = doc => ({ ok: true, ...normalize(doc) });
const finite = value => typeof value === "number" && Number.isFinite(value);
export const entryOf = (doc, node) => doc.demand.entries.find(entry => entry.node === node);

export function mixShares(entry) {
  const mix = entry.mix ?? { car: 1 };
  const total = Object.values(mix).reduce((sum, weight) => sum + (weight > 0 ? weight : 0), 0);
  return Object.fromEntries(Object.entries(mix).map(([type, weight]) => [type, total > 0 && weight > 0 ? weight / total : 0]));
}

export const destinationCandidates = (doc, node) => doc.nodes.filter(row => row.kind === "end" && row.id !== node).map(row => row.id);

// What the inspector shows for an entry: weights as the user typed them, shares as the compiler will use them.
export function entryForm(doc, node) {
  const entry = entryOf(doc, node);
  if (!entry) return null;
  const shares = mixShares(entry);
  const total = entry.destinations ? Object.values(entry.destinations).reduce((a, b) => a + b, 0) : 0;
  return {
    vehicles_per_hour: entry.vehicles_per_hour,
    mix: DEMAND_TYPES.map(type => ({ type, weight: entry.mix?.[type] ?? 0, share: shares[type] ?? 0 })),
    // types in the file that the form has no row for stay in the mix; they are listed so the shares add up to 100 %
    otherTypes: Object.keys(entry.mix ?? {}).filter(type => !DEMAND_TYPES.includes(type) && entry.mix[type] > 0),
    destinations: destinationCandidates(doc, node).map(id => ({ node: id, weight: entry.destinations?.[id] ?? null, share: total > 0 && entry.destinations?.[id] > 0 ? entry.destinations[id] / total : null })),
    profile: (entry.profile ?? []).map(row => ({ ...row })),
  };
}

function withEntry(doc, node, change) {
  if (!entryOf(doc, node)) return fail(doc, "no_entry");
  const next = clone(doc);
  const result = change(entryOf(next, node), next);
  return result === false ? fail(doc, "bad_number") : done(next);
}

// `mix` gives the weights of the types in the form; types in the file that the form has no row for are kept as they are.
export function setEntryMix(doc, node, mix) {
  if (!Object.entries(mix).every(([type, weight]) => VEHICLE_TYPES.includes(type) && finite(weight) && weight >= 0)) return fail(doc, "bad_mix");
  return withEntry(doc, node, entry => {
    const kept = Object.fromEntries(Object.entries(entry.mix ?? {}).filter(([type]) => !DEMAND_TYPES.includes(type) && !(type in mix)));
    const merged = Object.fromEntries(Object.entries({ ...kept, ...mix }).filter(([, weight]) => weight > 0));
    if (!(Object.values(merged).reduce((a, b) => a + b, 0) > 0)) return false;
    entry.mix = merged;
    return true;
  });
}

// null, or ratios that are all zero, mean "no table": the compiler splits traffic evenly over the reachable exits.
export function setEntryDestinations(doc, node, destinations) {
  if (destinations !== null && !Object.entries(destinations).every(([id, weight]) => finite(weight) && weight >= 0 && nodeById(doc, id)?.kind === "end" && id !== node)) return fail(doc, "bad_destination");
  return withEntry(doc, node, entry => {
    const kept = destinations && Object.fromEntries(Object.entries(destinations).filter(([, weight]) => weight > 0));
    if (kept && Object.keys(kept).length) entry.destinations = kept; else delete entry.destinations;
    return true;
  });
}

export function setEntryProfile(doc, node, profile) {
  const ok = profile === null || (Array.isArray(profile) && profile.every(row => finite(row?.from_s) && finite(row.until_s) && row.from_s >= 0 && row.until_s > row.from_s
    && finite(row.factor) && row.factor >= 0 && row.factor <= MAX_FLOW_FACTOR));
  if (!ok) return fail(doc, "bad_profile");
  const sorted = (profile ?? []).toSorted((a, b) => a.from_s - b.from_s);
  if (sorted.some((row, i) => i && row.from_s < sorted[i - 1].until_s)) return fail(doc, "overlap");
  return withEntry(doc, node, entry => {
    if (sorted.length) entry.profile = sorted.map(row => ({ from_s: row.from_s, until_s: row.until_s, factor: row.factor })); else delete entry.profile;
    return true;
  });
}
