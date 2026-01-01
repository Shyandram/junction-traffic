// Our meso engines on a junction-meso-case-v1 (spec §8.6): the old FIFO MesoNetwork and the LTM MesoLtmNetwork.
// Deterministic: arrivals are ordered by (tick, trip id), events by section topology (ruling F2, spec §6.7).
import { heldExits, validateMesoCase } from "./meso-case.mjs";
import { MesoLtmNetwork } from "./meso-ltm-network.mjs";
import { MesoNetwork } from "./meso-network.mjs";
import { fdSha256, ltmTicks, toTicks } from "./section-fd.mjs";

// Cases are single-class (spec §8.4 V1); MesoNetwork needs a type id on every arrival (ruling F14).
const TRIP_TYPE = "car";

function fail(message) {
  throw new Error(`meso case run: ${message}`);
}

// MesoNetwork routes by one successor per section, so a route through a diverge (or one that ends where the
// network continues) cannot be expressed.
function fifoReason(meso) {
  const used = new Set(meso.routes.flatMap((route) => route.sections));
  for (const section of meso.sections) {
    if (used.has(section.id) && section.successors.length >= 2) {
      return `MesoNetwork has one successor per section (research/meso-network.mjs:29-33); routes diverge at ${section.id}`;
    }
  }
  for (const route of meso.routes) {
    const last = meso.sections.find((section) => section.id === route.sections.at(-1));
    if (last.successors.length > 0) return `MesoNetwork has one successor per section (research/meso-network.mjs:29-33); route ${route.id} ends at ${last.id}, which continues`;
  }
  return null;
}

function caseTrips(meso, trips) {
  const source = trips ?? (meso.demand.kind === "trips" ? meso.demand.trips : fail("lift-generated demand needs explicit trips"));
  const routes = new Map(meso.routes.map((route) => [route.id, route]));
  const ids = new Set();
  return source.map((trip) => {
    // LIFT entries carry an integer vehicle_id (ruling F14).
    const id = trip.id ?? (trip.vehicle_id === undefined ? undefined : String(trip.vehicle_id));
    if (typeof id !== "string" || id.length === 0 || ids.has(id)) fail(`trip ids must be unique strings (${id})`);
    ids.add(id);
    if (!routes.has(trip.route_id)) fail(`trip ${id} names unknown route ${trip.route_id}`);
    if (!(Number.isFinite(trip.request_s) && trip.request_s >= 0)) fail(`trip ${id} request_s must be non-negative`);
    return { id, route_id: trip.route_id, request_s: trip.request_s };
  });
}

const sectionTicks = (section, dt) =>
  ltmTicks(section.fd, { length_m: section.length_m, storage_length_m: section.storage_length_m, lanes: section.lanes, dt_s: dt });

function fifoNetwork(meso) {
  return new MesoNetwork(meso.sections.map((section) => {
    const params = sectionTicks(section, meso.dt_s);
    // FIFO ignores hole_ticks; an external section has unbounded storage (LIFT link.py:54-55).
    return { id: section.id, storage: section.external ? Number.MAX_SAFE_INTEGER : params.storage, travel_ticks: params.travel_ticks,
      headway_ticks: params.headway_ticks, successor_id: section.successors[0] ?? null };
  }));
}

// Task 15 mapping: every successor, the turn headway 1/(turn capacity · lanes) on turn successors (LIFT model.py
// MIN_HEADWAY_TURN/lane_num), and an external source with unbounded storage and no holes (LIFT link.py:54-55, model.py
// creates holes on internal links only).
export function ltmDescriptors(input) {
  const meso = validateMesoCase(input);
  return meso.sections.map((section) => {
    const params = sectionTicks(section, meso.dt_s);
    const turns = section.turn_successors ?? [];
    return {
      id: section.id, ...(section.successors.length ? { successor_ids: section.successors } : { successor_id: null }),
      storage: section.external ? null : params.storage, travel_ticks: params.travel_ticks, headway_ticks: params.headway_ticks,
      hole_ticks: section.external ? null : params.hole_ticks,
      ...(turns.length ? { turn_successor_ids: turns,
        turn_headway_ticks: toTicks(1 / (section.turn_capacity_veh_per_s_lane * section.lanes), meso.dt_s) } : {}),
      fd_sha256: fdSha256(section.fd),
    };
  });
}

export function runMesoCase(input, { model, trips } = {}) {
  if (model !== "fifo" && model !== "ltm") fail(`unknown model ${model}`);
  const meso = validateMesoCase(input);
  const reason = model === "fifo" ? fifoReason(meso) : null;
  if (reason) return { expressible: false, reason };

  const dt = meso.dt_s;
  const ticks = Math.round(meso.duration_s / dt);
  const ticksPerBin = Math.round(meso.measurement.bin_s / dt);
  const bins = Math.ceil(ticks / ticksPerBin);
  const network = model === "fifo" ? fifoNetwork(meso) : new MesoLtmNetwork(ltmDescriptors(meso));

  const routes = new Map(meso.routes.map((route) => [route.id, route.sections]));
  const entry = new Map(meso.routes.map((route) => [route.id, route.sections[0]]));
  const records = caseTrips(meso, trips).map((trip) => ({ ...trip, tick: Math.max(1, Math.round(trip.request_s / dt)), exit_s: null }));
  const byId = new Map(records.map((record) => [record.id, record]));
  const arrivals = new Map();
  for (const record of [...records].sort((a, b) => a.tick - b.tick || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (!arrivals.has(record.tick)) arrivals.set(record.tick, []);
    // The LTM routes every trip (diverges, and routes that end where the network continues); FIFO has one successor.
    arrivals.get(record.tick).push({ id: record.id, type: TRIP_TYPE, request_tick: record.tick, entry_section_id: entry.get(record.route_id),
      ...(model === "ltm" ? { route: routes.get(record.route_id) } : {}) });
  }

  const measured = meso.sections.filter((section) => !section.external);
  const series = Object.fromEntries(measured.map((section) => [section.id, { occupancy: new Array(bins).fill(0), exits: new Array(bins).fill(0) }]));
  const where = new Map();
  let requested = 0;
  let departed = 0;
  for (let tick = 1; tick <= ticks; tick++) {
    const batch = arrivals.get(tick) ?? [];
    requested += batch.length;
    const frame = network.step({ arrivals: batch, outlet_capacity: Number.MAX_SAFE_INTEGER, held_exits: heldExits(meso, tick) });
    // Half-open bins [k·bin, (k+1)·bin): events at t = duration_s are not binned, as in the LIFT harness.
    const bin = tick < ticks ? Math.floor(tick / ticksPerBin) : -1;
    if (model === "ltm") {
      // Every release, transfer or departure, names its section.
      for (const { section_id } of frame.exits) if (bin >= 0 && series[section_id]) series[section_id].exits[bin]++;
    } else {
      for (const { trip, from_section_id, to_section_id } of frame.transfers) {
        where.set(trip.id, to_section_id);
        if (bin >= 0 && series[from_section_id]) series[from_section_id].exits[bin]++;
      }
    }
    for (const trip of frame.departures) {
      const record = byId.get(trip.id);
      if (model === "fifo") {
        const section = where.get(trip.id) ?? entry.get(record.route_id);
        if (bin >= 0 && series[section]) series[section].exits[bin]++;
      }
      record.exit_s = Number((tick * dt).toFixed(6));
      departed++;
    }
    const { pending, in_sections, sections } = frame.observation;
    if (requested !== pending + in_sections + departed) throw new Error(`meso case conservation violated at tick ${tick}`); // spec §6.4: report, never repair
    if (bin >= 0) for (const row of sections) if (series[row.id]) series[row.id].occupancy[bin] += row.occupancy;
  }

  const width = (bin) => Math.min(ticks, (bin + 1) * ticksPerBin) - bin * ticksPerBin;
  return {
    expressible: true,
    series: { bin_s: meso.measurement.bin_s, sections: Object.fromEntries(Object.entries(series).map(([id, row]) => [id, {
      mean_vehicles: row.occupancy.map((sum, bin) => sum / width(bin)), exits: row.exits,
    }])) },
    trips: records.map(({ id, route_id, request_s, exit_s }) => ({ id, route_id, request_s, exit_s })),
    ticks,
  };
}
