// LIFT-style meso link-transmission model with travelling holes (spec §5.1 M-b, plan Tasks 11–12).
//
// Our own implementation from the spec and the papers; no LIFT code, config or output enters the repo (spec §3.5).
// Per vehicle and per section, in integer ticks:
// - Sending (Corthout 2012 eqs. A.1 and A.3): a trip can leave a section travel_ticks (L/v_f) after entering it, and
//   a section releases at most one trip per headway_ticks (1/C).
// - Receiving (eqs. A.2 and A.4): the space a leaving trip frees at the downstream end reaches the upstream end
//   hole_ticks (L/w) later, as a travelling hole (Ni, Kouvelas & Makridis 2026; spec §4.3). A section can receive
//   while n_veh + n_space < N_max, and at most one trip per headway_ticks.
// - Within a tick, exits come before entries (Ni et al. arXiv 2606.09282v2 Algorithm 1, spec §6.7). Ties resolve in
//   section topological order (downstream first for exits), then by round-robin grant among approaches, then FIFO.
// The external contract mirrors MesoNetwork (spec §6.5): step / observe / appendPath / checkpoint / fromCheckpoint.
import { isDeepStrictEqual } from "node:util";

import { indexIds, isId, isRecord, requireValid } from "./road-map.mjs";

const nonnegative = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => nonnegative(value) && value > 0;
const isHash = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

// Flat scalar descriptor keys (plan R12); anything else is dropped, as MesoNetwork drops unknown keys.
const DESCRIPTOR_KEYS = ["id", "successor_id", "successor_ids", "storage", "travel_ticks", "headway_ticks", "hole_ticks",
  "turn_successor_ids", "turn_headway_ticks", "blocked_headway_ticks", "fd_sha256"];

function tripIds(trips) {
  const ids = indexIds(trips, "meso arrival");
  for (const trip of trips) {
    requireValid(isId(trip.type) && (trip.request_tick === undefined || nonnegative(trip.request_tick)),
      `Invalid meso arrival ${trip.id}`);
  }
  return ids;
}

// Validates one descriptor and returns its normalised copy: exactly one successor form, single form defaulting to
// successor_id null; optional keys kept only when given.
function normaliseDescriptor(row) {
  const { id } = row;
  const descriptor = {};
  for (const key of DESCRIPTOR_KEYS) if (row[key] !== undefined) descriptor[key] = structuredClone(row[key]);
  const { storage, travel_ticks, headway_ticks, hole_ticks, successor_ids, turn_successor_ids, turn_headway_ticks,
    blocked_headway_ticks, fd_sha256 } = descriptor;
  requireValid((storage === null || positive(storage)) && positive(travel_ticks) && positive(headway_ticks) &&
    (hole_ticks === null || positive(hole_ticks)), `Invalid meso section ${id}`);
  // An unbounded external source has no space to return (spec §6.5 entry_slots null).
  requireValid(storage !== null || hole_ticks === null, `Invalid meso section ${id}: an unbounded source has no holes`);
  requireValid(!(descriptor.successor_id !== undefined && successor_ids !== undefined),
    `Invalid meso successor for section ${id}: give successor_id or successor_ids, not both`);
  if (successor_ids === undefined) descriptor.successor_id ??= null;
  requireValid(descriptor.successor_id === undefined || descriptor.successor_id === null || isId(descriptor.successor_id),
    `Invalid meso successor for section ${id}`);
  requireValid(successor_ids === undefined || (Array.isArray(successor_ids) && successor_ids.length > 0 &&
    successor_ids.every(isId) && new Set(successor_ids).size === successor_ids.length), `Invalid meso successor list for section ${id}`);
  const successors = successor_ids ?? (descriptor.successor_id === null ? [] : [descriptor.successor_id]);
  requireValid((turn_successor_ids === undefined) === (turn_headway_ticks === undefined) &&
    (turn_successor_ids === undefined || (Array.isArray(turn_successor_ids) && turn_successor_ids.length > 0 &&
      turn_successor_ids.every(to => successors.includes(to)) && positive(turn_headway_ticks))),
  `Invalid meso turn headway for section ${id}`);
  // R15: the capacity-drop hook, off (null or absent) by default.
  requireValid(blocked_headway_ticks === undefined || blocked_headway_ticks === null || positive(blocked_headway_ticks),
    `Invalid meso blocked headway for section ${id}`);
  requireValid(fd_sha256 === undefined || isHash(fd_sha256), `Invalid meso fd_sha256 for section ${id}`);
  return { descriptor, successors };
}

const emptyState = () => ({ queue: [], holes: [], last_exit_tick: null, last_entry_tick: null, blocked_since: null });

export class MesoLtmNetwork {
  #sections = new Map(); // id → { descriptor, successors, turns, queue, holes, last_exit_tick, last_entry_tick, blocked_since }
  #upstream = new Map();
  #closed = new Set();
  #pending = new Map();
  #lastGrants = new Map();
  #ids = new Set();
  #tick;

  constructor(sections, { tick = 0 } = {}) {
    const ids = indexIds(sections, "meso section");
    requireValid(ids.size > 0 && nonnegative(tick), "Expected meso sections and nonnegative tick");
    const built = sections.map(normaliseDescriptor);
    const positions = new Map(sections.map(({ id }, index) => [id, index]));
    for (const [index, { descriptor, successors }] of built.entries()) {
      requireValid(successors.every(to => positions.get(to) > index),
        `Invalid meso successor for section ${descriptor.id}: expected a later section`);
    }
    for (const { descriptor, successors } of built) {
      this.#sections.set(descriptor.id, { descriptor, successors, turns: new Set(descriptor.turn_successor_ids ?? []), ...emptyState() });
      this.#upstream.set(descriptor.id, []);
      this.#pending.set(descriptor.id, []);
    }
    this.#linkUpstream();
    this.#tick = tick;
  }

  // Approaches of every section, in list (topological) order: the round-robin order of spec §6.7.
  #linkUpstream() {
    for (const list of this.#upstream.values()) list.length = 0;
    for (const section of this.#sections.values()) {
      for (const to of section.successors) this.#upstream.get(to).push(section);
    }
  }

  #validateClosures(closed, message) {
    requireValid(Array.isArray(closed), message);
    for (const id of closed) requireValid(this.#sections.has(id), message);
  }

  // A routed trip lists sections from its entry, each a successor of the previous, and leaves after the last one.
  // An unrouted trip follows the single successor; it may not meet a diverge.
  #validateRoute(id, entry, route) {
    if (route === undefined) {
      for (let section = this.#sections.get(entry); section; section = this.#sections.get(section.successors[0])) {
        requireValid(section.successors.length <= 1, `Unrouted meso arrival ${id} reaches the diverge at ${section.descriptor.id}`);
      }
      return;
    }
    requireValid(Array.isArray(route) && route.length > 0 && route[0] === entry && route.every(hop => this.#sections.has(hop)) &&
      route.every((hop, k) => k === 0 || this.#sections.get(route[k - 1]).successors.includes(hop)), `Invalid meso route for arrival ${id}`);
  }

  #validateEntries(arrivals) {
    for (const { id, entry_section_id, route } of arrivals) {
      requireValid(this.#sections.has(entry_section_id), `Unknown meso entry section for arrival ${id}`);
      this.#validateRoute(id, entry_section_id, route);
    }
  }

  #appendArrivals(arrivals) {
    for (const { entry_section_id, ...trip } of arrivals) this.#pending.get(entry_section_id).push(trip);
  }

  // The next section of a queued row, or null when the trip leaves at this section.
  #nextHop(section, row) {
    if (row.hop !== undefined) return row.trip.route[row.hop + 1] ?? null;
    return section.successors[0] ?? null;
  }

  // Same contract and errors as MesoNetwork.appendPath: a single path continues an existing outlet. Traffic, holes,
  // headways and grants already in the network are kept; unrouted trips at the old outlet now continue onto the path.
  appendPath(outletId, sections) {
    const outlet = this.#sections.get(outletId);
    requireValid(outlet !== undefined && outlet.successors.length === 0, "Expected an existing meso outlet section");

    const extension = new MesoLtmNetwork(sections, { tick: this.#tick });
    const path = [...extension.#sections.values()];
    for (const [index, section] of path.entries()) {
      const { id } = section.descriptor;
      requireValid(!this.#sections.has(id), `Duplicate meso section ${id}`);
      const next = path[index + 1]?.descriptor.id;
      requireValid(isDeepStrictEqual(section.successors, next === undefined ? [] : [next]), `Invalid meso path successor for section ${id}`);
    }

    for (const section of path) {
      this.#sections.set(section.descriptor.id, section);
      this.#upstream.set(section.descriptor.id, []);
      this.#pending.set(section.descriptor.id, []);
    }
    outlet.descriptor.successor_id = path[0].descriptor.id;
    outlet.successors = [path[0].descriptor.id];
    this.#linkUpstream();
    return this.observe();
  }

  observe() {
    let pending = 0;
    let in_sections = 0;
    let holes = 0;
    const slots = [];
    const sections = [];
    for (const section of this.#sections.values()) {
      const { id, storage, travel_ticks, headway_ticks, hole_ticks } = section.descriptor;
      const entry_closed = this.#closed.has(id);
      const waiting = this.#pending.get(id).length;
      const occupancy = section.queue.length;
      pending += waiting;
      in_sections += occupancy;
      holes += section.holes.length;
      // Spec §6.5: max(0, N_max − n_veh − n_space − waiting); a hole still travelling is not yet space upstream.
      slots.push([id, entry_closed ? 0 : storage === null ? null : Math.max(0, storage - occupancy - section.holes.length - waiting)]);
      sections.push({ id, storage, travel_ticks, headway_ticks, hole_ticks, occupancy, holes: section.holes.length, entry_closed,
        ready: occupancy > 0 && section.queue[0].ready_tick <= this.#tick });
    }
    return { tick: this.#tick, pending, in_sections, holes, first_entry_slots: slots[0][1], entry_slots: Object.fromEntries(slots), sections };
  }

  // held_exits (plan ruling R2): sections that release nothing this tick, e.g. a red signal. Per-step input only.
  step({ arrivals = [], outlet_capacity = 0, closed_sections = [], held_exits = [] } = {}) {
    const ids = tripIds(arrivals);
    for (const id of ids) requireValid(!this.#ids.has(id), `Duplicate active meso ID ${id}`);
    const tick = this.#tick + 1;
    requireValid(nonnegative(outlet_capacity) && nonnegative(tick), "Invalid meso outlet capacity or tick");
    this.#validateClosures(closed_sections, "Unknown meso closed section");
    this.#validateClosures(held_exits, "Unknown meso held section");
    this.#validateEntries(arrivals);
    requireValid([...this.#sections.values()].every(({ descriptor }) => nonnegative(tick + descriptor.travel_ticks) &&
      nonnegative(tick + (descriptor.hole_ticks ?? 0))), "Meso travel deadline overflow");

    this.#appendArrivals(structuredClone(arrivals));
    this.#closed = new Set(closed_sections);
    this.#tick = tick;
    for (const id of ids) this.#ids.add(id);

    const departures = [];
    const transfers = [];
    const exits = [];
    const transferred = new Set();
    const held = new Set(held_exits);
    const canReceive = section => {
      const { id, storage, headway_ticks } = section.descriptor;
      return !this.#closed.has(id) && (storage === null || section.queue.length + section.holes.length < storage) &&
        (section.last_entry_tick === null || tick - section.last_entry_tick >= headway_ticks);
    };
    const spaceBlocked = section => {
      const { id, storage } = section.descriptor;
      return this.#closed.has(id) || (storage !== null && section.queue.length + section.holes.length >= storage);
    };
    const headwayOf = (section, to) => {
      const { blocked_headway_ticks, turn_headway_ticks, headway_ticks } = section.descriptor;
      if (blocked_headway_ticks != null && section.blocked_since !== null) return blocked_headway_ticks; // R15 hook
      return to !== null && section.turns.has(to) ? turn_headway_ticks : headway_ticks;
    };
    const canRelease = (section, to) => section.queue.length > 0 && section.queue[0].ready_tick <= tick && !held.has(section.descriptor.id) &&
      (section.last_exit_tick === null || tick - section.last_exit_tick >= headwayOf(section, to));
    const release = section => {
      const row = section.queue.shift();
      if (section.descriptor.hole_ticks !== null) section.holes.push(tick + section.descriptor.hole_ticks);
      section.last_exit_tick = tick;
      section.blocked_since = null;
      exits.push({ trip_id: row.trip.id, section_id: section.descriptor.id });
      return row;
    };
    const enter = (section, trip, hop) => {
      section.queue.push({ trip, ready_tick: tick + section.descriptor.travel_ticks, ...(hop === undefined ? {} : { hop }) });
      section.last_entry_tick = tick;
    };

    // 1. Holes that reached the upstream end are space again.
    for (const section of this.#sections.values()) {
      while (section.holes.length && section.holes[0] <= tick) section.holes.shift();
    }

    // 2. Exits, downstream first, so a departure can feed the section's own receiving in the same tick only through
    //    hole_ticks null (the holes-off arm, E-M3).
    for (const section of [...this.#sections.values()].reverse()) {
      const id = section.descriptor.id;
      const lead = section.queue[0];
      if (lead && this.#nextHop(section, lead) === null && departures.length < outlet_capacity && canRelease(section, null)) {
        const { trip } = release(section);
        this.#ids.delete(trip.id);
        departures.push(trip);
      }
      if (canReceive(section)) {
        const approaches = this.#upstream.get(id);
        const previous = approaches.findIndex(approach => approach.descriptor.id === this.#lastGrants.get(id));
        for (let offset = 1; offset <= approaches.length; offset++) {
          const approach = approaches[(previous + offset) % approaches.length];
          const head = approach.queue[0];
          if (!head || this.#nextHop(approach, head) !== id || !canRelease(approach, id)) continue;
          const row = release(approach);
          enter(section, row.trip, row.hop === undefined ? undefined : row.hop + 1);
          transfers.push({ trip: structuredClone(row.trip), from_section_id: approach.descriptor.id, to_section_id: id });
          this.#lastGrants.set(id, approach.descriptor.id);
          transferred.add(id);
          break;
        }
      }
      // A lead that could go but finds its target closed or out of space, or the outlet used up, is blocked (R15 hook
      // state). Losing a merge slot to another approach, or the target's entry headway, is not a block (ruling after
      // the Tasks 11+12 review).
      const head = section.queue[0];
      if (head) {
        const to = this.#nextHop(section, head);
        if (canRelease(section, to) && (to === null ? departures.length >= outlet_capacity : spaceBlocked(this.#sections.get(to)))) {
          section.blocked_since ??= tick;
        }
      }
    }

    // 3. Entries: one pending trip per section that received no transfer this tick.
    for (const section of this.#sections.values()) {
      const waiting = this.#pending.get(section.descriptor.id);
      if (waiting.length && !transferred.has(section.descriptor.id) && canReceive(section)) {
        const trip = waiting.shift();
        enter(section, trip, trip.route === undefined ? undefined : 0);
      }
    }
    return { tick, departures, transfers, exits, observation: this.observe() };
  }

  // Checkpoint v2 (spec §6.5, plan R12): the descriptor's flat scalars plus queue, holes and the headway and blocked
  // clocks. queue, pending and last_grants keep the v1 shapes, so verifySavedTrips and repartitionWindow read them.
  checkpoint() {
    const pending = [];
    for (const [entry_section_id, waiting] of this.#pending) {
      for (const trip of waiting) pending.push({ ...trip, entry_section_id });
    }
    const sections = [...this.#sections.values()].map(({ descriptor, queue, holes, last_exit_tick, last_entry_tick, blocked_since }) =>
      ({ ...descriptor, queue, holes, last_exit_tick, last_entry_tick, blocked_since }));
    return structuredClone({ version: 2, model: "meso-ltm", tick: this.#tick, closed_sections: [...this.#closed], sections, pending,
      last_grants: Object.fromEntries(this.#lastGrants) });
  }

  // v1's queue-order rules (MesoNetwork.fromCheckpoint), plus: holes strictly ascending, each in (tick, tick + hole_ticks];
  // none when hole_ticks is null; queue + holes ≤ storage unless migrated (a window move may overfill, as in v1).
  static fromCheckpoint(snapshot, { migrated = false } = {}) {
    requireValid(isRecord(snapshot) && snapshot.version === 2 && snapshot.model === "meso-ltm" && nonnegative(snapshot.tick),
      "Invalid meso checkpoint version, model or tick");
    const { sections, pending, tick, closed_sections, last_grants } = structuredClone(snapshot);
    requireValid(Array.isArray(sections), "Invalid meso checkpoint sections");
    const restored = new MesoLtmNetwork(sections, { tick });
    restored.#validateClosures(closed_sections, "Invalid meso checkpoint closure");
    requireValid(Array.isArray(pending) && isRecord(last_grants), "Invalid meso checkpoint pending queue or grants");

    const atOrBefore = value => value === null || (nonnegative(value) && value <= tick);
    const trips = [...pending];
    const states = [];
    for (const { id, queue, holes, last_exit_tick, last_entry_tick, blocked_since } of sections) {
      const section = restored.#sections.get(id);
      const { storage, travel_ticks, hole_ticks } = section.descriptor;
      requireValid(Array.isArray(queue) && Array.isArray(holes) && [last_exit_tick, last_entry_tick, blocked_since].every(atOrBefore),
        "Invalid meso checkpoint section clocks");
      requireValid(hole_ticks !== null || holes.length === 0, "Invalid meso checkpoint holes on a section without hole_ticks");
      let previousHole = tick;
      for (const hole of holes) {
        requireValid(Number.isSafeInteger(hole) && hole > previousHole && hole <= tick + hole_ticks, "Invalid meso checkpoint hole");
        previousHole = hole;
      }
      requireValid(migrated || storage === null || queue.length + holes.length <= storage, "Invalid meso checkpoint queue over storage");
      let previousReady = -1;
      for (const row of queue) {
        requireValid(isRecord(row) && isRecord(row.trip) && nonnegative(row.ready_tick) &&
          (migrated ? row.ready_tick >= previousReady : row.ready_tick > previousReady) &&
          row.ready_tick <= tick + travel_ticks, "Invalid meso checkpoint travel deadline");
        previousReady = row.ready_tick;
        const { route } = row.trip;
        if (route === undefined) {
          requireValid(row.hop === undefined, "Invalid meso checkpoint hop on an unrouted trip");
        } else {
          requireValid(Number.isSafeInteger(row.hop) && row.hop >= 0 && Array.isArray(route) && route[row.hop] === id,
            "Invalid meso checkpoint hop");
        }
        try {
          restored.#validateRoute(row.trip.id, route === undefined ? id : route[0], route);
        } catch {
          requireValid(false, "Invalid meso checkpoint route");
        }
        trips.push(row.trip);
      }
      states.push([section, { queue, holes, last_exit_tick, last_entry_tick, blocked_since }]);
    }
    for (const [receiver, previous] of Object.entries(last_grants)) {
      requireValid(restored.#sections.get(previous)?.successors.includes(receiver), "Invalid meso checkpoint merge grant");
    }
    restored.#ids = tripIds(trips);
    restored.#validateEntries(pending);

    for (const [section, state] of states) Object.assign(section, state);
    for (const [receiver, previous] of Object.entries(last_grants)) restored.#lastGrants.set(receiver, previous);
    restored.#appendArrivals(pending);
    restored.#closed = new Set(closed_sections);
    return restored;
  }
}
