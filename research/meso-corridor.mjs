import { indexIds, isId, isRecord, requireValid } from "./road-map.mjs";

const nonnegative = value => Number.isSafeInteger(value) && value >= 0;

function tripIds(trips) {
  const ids = indexIds(trips, "meso arrival");
  for (const trip of trips) requireValid(isId(trip.type) && (trip.request_tick === undefined || nonnegative(trip.request_tick)),
    `Invalid meso arrival ${trip.id}`);
  return ids;
}

export class MesoCorridor {
  #sections;
  #ids = new Set();
  #closed = new Set();
  #pending = [];
  #tick;

  constructor(sections, { tick = 0 } = {}) {
    const ids = indexIds(sections, "meso section");
    requireValid(ids.size > 0 && nonnegative(tick), "Expected meso sections and nonnegative tick");
    this.#tick = tick;
    this.#sections = sections.map(({ id, storage, travel_ticks, headway_ticks }) => {
      requireValid([storage, travel_ticks, headway_ticks].every(value => nonnegative(value) && value > 0), `Invalid meso section ${id}`);
      return { id, storage, travel_ticks, headway_ticks, queue: [], last_release_tick: null };
    });
  }

  observe() {
    const [first] = this.#sections;
    const sections = this.#sections.map(({ id, storage, travel_ticks, headway_ticks, queue }) => ({
      id, storage, travel_ticks, headway_ticks, occupancy: queue.length, entry_closed: this.#closed.has(id),
      ready: queue.length > 0 && queue[0].ready_tick <= this.#tick,
    }));
    return { tick: this.#tick, pending: this.#pending.length, in_sections: sections.reduce((sum, section) => sum + section.occupancy, 0),
      first_entry_slots: this.#closed.has(first.id) ? 0 : Math.max(0, first.storage - first.queue.length - this.#pending.length), sections };
  }

  step({ arrivals = [], outlet_capacity = 0, closed_sections = [] } = {}) {
    const ids = tripIds(arrivals);
    for (const id of ids) requireValid(!this.#ids.has(id), `Duplicate active meso ID ${id}`);
    const tick = this.#tick + 1;
    requireValid(nonnegative(outlet_capacity) && nonnegative(tick), "Invalid meso outlet capacity or tick");
    requireValid(Array.isArray(closed_sections) && closed_sections.every(id => this.#sections.some(section => section.id === id)),
      "Unknown meso closed section");
    requireValid(this.#sections.every(section => nonnegative(tick + section.travel_ticks)), "Meso travel deadline overflow");
    const pending = structuredClone(arrivals);
    const departures = [];
    this.#tick = tick;
    this.#closed = new Set(closed_sections);
    this.#pending.push(...pending);
    for (const id of ids) this.#ids.add(id);
    const canReceive = section => !this.#closed.has(section.id) && section.queue.length < section.storage;
    const enter = (section, trip) => section.queue.push({ trip, ready_tick: tick + section.travel_ticks });

    for (let at = this.#sections.length - 1; at >= 0; at--) {
      const section = this.#sections[at];
      const next = this.#sections[at + 1];
      const lead = section.queue[0];
      if (!lead || lead.ready_tick > tick ||
          (section.last_release_tick !== null && tick - section.last_release_tick < section.headway_ticks) ||
          (next ? !canReceive(next) : outlet_capacity === 0)) continue;
      section.queue.shift();
      section.last_release_tick = tick;
      if (next) enter(next, lead.trip);
      else {
        this.#ids.delete(lead.trip.id);
        departures.push(lead.trip);
      }
    }
    const [first] = this.#sections;
    if (this.#pending.length && canReceive(first)) enter(first, this.#pending.shift());
    return { tick, departures, observation: this.observe() };
  }

  checkpoint() {
    return structuredClone({ version: 1, tick: this.#tick, closed_sections: [...this.#closed], sections: this.#sections, pending: this.#pending });
  }

  static fromCheckpoint(snapshot, { migrated = false } = {}) {
    requireValid(isRecord(snapshot) && snapshot.version === 1, "Invalid meso checkpoint version");
    const { sections, pending, tick, closed_sections } = structuredClone(snapshot);
    const restored = new MesoCorridor(sections, { tick });
    requireValid(Array.isArray(closed_sections) && closed_sections.every(id => restored.#sections.some(section => section.id === id)) &&
      Array.isArray(pending), "Invalid meso checkpoint closure or pending queue");
    const trips = [...pending];
    for (const [at, { queue, last_release_tick }] of sections.entries()) {
      const section = restored.#sections[at];
      requireValid(Array.isArray(queue) && (migrated || queue.length <= section.storage) &&
        (last_release_tick === null || (nonnegative(last_release_tick) && last_release_tick <= tick)), "Invalid meso checkpoint queue");
      let previousReady = -1;
      for (const row of queue) {
        requireValid(isRecord(row) && nonnegative(row.ready_tick) && (migrated ? row.ready_tick >= previousReady : row.ready_tick > previousReady) &&
          row.ready_tick <= tick + section.travel_ticks, "Invalid meso checkpoint travel deadline");
        previousReady = row.ready_tick;
        trips.push(row.trip);
      }
      section.queue = queue;
      section.last_release_tick = last_release_tick;
    }
    restored.#ids = tripIds(trips);
    restored.#pending = pending;
    restored.#closed = new Set(closed_sections);
    return restored;
  }
}
