#include "meso/meso_ltm.h"

#include <algorithm>
#include <cmath>
#include <set>
#include <stdexcept>

namespace junction::meso {

namespace {

[[noreturn]] void fail(const std::string& message) { throw std::runtime_error(message); }
void require(bool condition, const std::string& message) {
    if (!condition) fail(message);
}

// road-map.mjs isId: a string that is not blank after trim().
bool is_id(const std::string& value) {
    return std::any_of(value.begin(), value.end(), [](unsigned char c) {
        return !(c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\v' || c == '\f');
    });
}

bool is_hash(const std::string& value) {
    return value.size() == 64 && std::all_of(value.begin(), value.end(), [](char c) {
               return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
           });
}

bool positive(std::int64_t value) { return value > 0; }

std::string list_json(const std::vector<std::string>& ids) {
    std::string out = "[";
    for (std::size_t i = 0; i < ids.size(); ++i) {
        if (i) out += ",";
        out += js_string(ids[i]);
    }
    return out + "]";
}

std::string trip_json(const Trip& trip) {
    std::string out = "{\"id\":" + js_string(trip.id) + ",\"type\":" + js_string(trip.type);
    if (trip.has_request_tick) out += ",\"request_tick\":" + std::to_string(trip.request_tick);
    if (trip.has_route) out += ",\"route\":" + list_json(trip.route);
    if (trip.has_desired) out += ",\"desired_mps\":" + js_number(trip.desired_mps);
    return out + "}";
}

std::string optional_json(const std::optional<std::int64_t>& value) { return value ? std::to_string(*value) : "null"; }

std::string clock_json(std::int64_t value) { return value < 0 ? "null" : std::to_string(value); }

std::string descriptor_json(const SectionDescriptor& d) {
    std::string out = "{\"id\":" + js_string(d.id);
    if (d.list_form) {
        out += ",\"successor_ids\":" + list_json(d.successors);
    } else {
        out += ",\"successor_id\":" + (d.successors.empty() ? std::string("null") : js_string(d.successors[0]));
    }
    out += ",\"storage\":" + optional_json(d.storage);
    out += ",\"travel_ticks\":" + std::to_string(d.travel_ticks);
    out += ",\"headway_ticks\":" + std::to_string(d.headway_ticks);
    out += ",\"hole_ticks\":" + optional_json(d.hole_ticks);
    if (!d.turn_successors.empty()) {
        out += ",\"turn_successor_ids\":" + list_json(d.turn_successors);
        out += ",\"turn_headway_ticks\":" + std::to_string(d.turn_headway_ticks);
    }
    if (d.has_blocked_headway) out += ",\"blocked_headway_ticks\":" + optional_json(d.blocked_headway_ticks);
    if (d.fd_sha256) out += ",\"fd_sha256\":" + js_string(*d.fd_sha256);
    if (d.overtaking) out += ",\"overtaking\":true";
    if (d.has_basis) {
        out += ",\"length_m\":" + js_number(d.length_m) + ",\"v_f_mps\":" + js_number(d.v_f_mps) + ",\"dt_s\":" + js_number(d.dt_s);
    }
    return out;
}

// Reads a JSON number as a safe nonnegative integer; nullopt when it is anything else.
std::optional<std::int64_t> as_nonnegative(const Json* value) {
    if (!value || !value->is_number() || !is_integer(value->number) || value->number < 0 || value->number > 9007199254740991.0) {
        return std::nullopt;
    }
    return static_cast<std::int64_t>(value->number);
}

std::vector<std::string> string_list(const Json& value, bool& ok) {
    std::vector<std::string> out;
    ok = value.is_array();
    if (!ok) return out;
    for (const Json& item : value.items) {
        if (!item.is_string()) {
            ok = false;
            return {};
        }
        out.push_back(item.text);
    }
    return out;
}

TripPtr trip_from_json(const Json& value, const char* label) {
    require(value.is_object(), std::string("Missing or duplicate ") + label + " ID");
    const Json* id = value.find("id");
    require(id && id->is_string() && is_id(id->text), std::string("Missing or duplicate ") + label + " ID");
    auto trip = std::make_shared<Trip>();
    trip->id = id->text;
    const Json* type = value.find("type");
    require(type && type->is_string() && is_id(type->text), "Invalid meso arrival " + trip->id);
    trip->type = type->text;
    if (const Json* request = value.find("request_tick")) {
        const auto tick = as_nonnegative(request);
        require(tick.has_value(), "Invalid meso arrival " + trip->id);
        trip->has_request_tick = true;
        trip->request_tick = *tick;
    }
    if (const Json* route = value.find("route")) {
        bool ok = false;
        trip->route = string_list(*route, ok);
        require(ok, "Invalid meso route for arrival " + trip->id);
        trip->has_route = true;
    }
    if (const Json* desired = value.find("desired_mps")) {
        require(desired->is_number() && std::isfinite(desired->number) && desired->number > 0, "Invalid meso arrival " + trip->id);
        trip->has_desired = true;
        trip->desired_mps = desired->number;
    }
    return trip;
}

} // namespace

std::int64_t travel_ticks_for(const SectionDescriptor& d, bool has_desired, double desired_mps) {
    if (!has_desired || !d.has_basis) return d.travel_ticks;
    const double speed = std::min(d.v_f_mps, desired_mps);
    return std::max<std::int64_t>(1, static_cast<std::int64_t>(std::ceil(js_snap6(d.length_m / speed / d.dt_s))));
}

void validate_descriptor(const SectionDescriptor& d) {
    const std::string where = "Invalid meso section " + d.id;
    const auto finite_positive = [](double v) { return std::isfinite(v) && v > 0; };
    require(!d.has_basis || (finite_positive(d.length_m) && finite_positive(d.v_f_mps) && finite_positive(d.dt_s)),
            where + ": a travel basis needs positive length_m, v_f_mps and dt_s");
    require((!d.storage || positive(*d.storage)) && positive(d.travel_ticks) && positive(d.headway_ticks) &&
                (!d.hole_ticks || positive(*d.hole_ticks)),
            where);
    // An unbounded external source has no space to return (spec 6.5 entry_slots null).
    require(d.storage.has_value() || !d.hole_ticks.has_value(), where + ": an unbounded source has no holes");
    if (d.list_form) {
        require(!d.successors.empty() && std::all_of(d.successors.begin(), d.successors.end(), is_id) &&
                    std::set<std::string>(d.successors.begin(), d.successors.end()).size() == d.successors.size(),
                "Invalid meso successor list for section " + d.id);
    } else {
        require(d.successors.size() <= 1 && (d.successors.empty() || is_id(d.successors[0])),
                "Invalid meso successor for section " + d.id);
    }
    if (!d.turn_successors.empty()) {
        require(positive(d.turn_headway_ticks) &&
                    std::all_of(d.turn_successors.begin(), d.turn_successors.end(),
                                [&](const std::string& to) {
                                    return std::find(d.successors.begin(), d.successors.end(), to) != d.successors.end();
                                }),
                "Invalid meso turn headway for section " + d.id);
    }
    // R15: the capacity-drop hook, off (null or absent) by default.
    require(!d.has_blocked_headway || !d.blocked_headway_ticks || positive(*d.blocked_headway_ticks),
            "Invalid meso blocked headway for section " + d.id);
    require(!d.fd_sha256 || is_hash(*d.fd_sha256), "Invalid meso fd_sha256 for section " + d.id);
}

SectionDescriptor descriptor_from_json(const Json& row) {
    require(row.is_object(), "Missing or duplicate meso section ID");
    const Json* id = row.find("id");
    require(id && id->is_string() && is_id(id->text), "Missing or duplicate meso section ID");
    SectionDescriptor d;
    d.id = id->text;
    const std::string where = "Invalid meso section " + d.id;

    const Json* storage = row.find("storage");
    require(storage != nullptr, where);
    if (!storage->is_null()) {
        const auto value = as_nonnegative(storage);
        require(value.has_value(), where);
        d.storage = value;
    }
    for (auto [key, target] : {std::pair<const char*, std::int64_t*>{"travel_ticks", &d.travel_ticks},
                               std::pair<const char*, std::int64_t*>{"headway_ticks", &d.headway_ticks}}) {
        const auto value = as_nonnegative(row.find(key));
        require(value.has_value(), where);
        *target = *value;
    }
    const Json* hole = row.find("hole_ticks");
    require(hole != nullptr, where);
    if (!hole->is_null()) {
        const auto value = as_nonnegative(hole);
        require(value.has_value(), where);
        d.hole_ticks = value;
    }

    const Json* single = row.find("successor_id");
    const Json* list = row.find("successor_ids");
    require(!(single && list), "Invalid meso successor for section " + d.id + ": give successor_id or successor_ids, not both");
    if (list) {
        bool ok = false;
        d.successors = string_list(*list, ok);
        require(ok, "Invalid meso successor list for section " + d.id);
        d.list_form = true;
    } else if (single && !single->is_null()) {
        require(single->is_string(), "Invalid meso successor for section " + d.id);
        d.successors = {single->text};
    }

    const Json* turns = row.find("turn_successor_ids");
    const Json* turn_headway = row.find("turn_headway_ticks");
    require((turns == nullptr) == (turn_headway == nullptr), "Invalid meso turn headway for section " + d.id);
    if (turns) {
        bool ok = false;
        d.turn_successors = string_list(*turns, ok);
        const auto value = as_nonnegative(turn_headway);
        require(ok && !d.turn_successors.empty() && value.has_value(), "Invalid meso turn headway for section " + d.id);
        d.turn_headway_ticks = *value;
    }
    if (const Json* blocked = row.find("blocked_headway_ticks")) {
        d.has_blocked_headway = true;
        if (!blocked->is_null()) {
            const auto value = as_nonnegative(blocked);
            require(value.has_value(), "Invalid meso blocked headway for section " + d.id);
            d.blocked_headway_ticks = value;
        }
    }
    if (const Json* hash = row.find("fd_sha256")) {
        require(hash->is_string(), "Invalid meso fd_sha256 for section " + d.id);
        d.fd_sha256 = hash->text;
    }
    if (const Json* overtaking = row.find("overtaking")) {
        require(overtaking->is_bool(), "Invalid meso overtaking flag for section " + d.id);
        d.overtaking = overtaking->boolean;
    }
    const Json* length = row.find("length_m");
    const Json* v_f = row.find("v_f_mps");
    const Json* dt = row.find("dt_s");
    require((length != nullptr) == (v_f != nullptr) && (v_f != nullptr) == (dt != nullptr), "Invalid meso travel basis for section " + d.id);
    if (length) {
        require(length->is_number() && v_f->is_number() && dt->is_number(), "Invalid meso travel basis for section " + d.id);
        d.has_basis = true;
        d.length_m = length->number;
        d.v_f_mps = v_f->number;
        d.dt_s = dt->number;
    }
    validate_descriptor(d);
    return d;
}

MesoLtmNetwork::MesoLtmNetwork(const std::vector<SectionDescriptor>& sections, std::int64_t tick) {
    require(!sections.empty() && tick >= 0, "Expected meso sections and nonnegative tick");
    for (std::size_t i = 0; i < sections.size(); ++i) {
        require(is_id(sections[i].id) && index_.emplace(sections[i].id, i).second, "Missing or duplicate meso section ID");
    }
    for (const SectionDescriptor& d : sections) validate_descriptor(d);
    for (std::size_t i = 0; i < sections.size(); ++i) {
        Section section;
        section.d = sections[i];
        for (const std::string& to : section.d.successors) {
            const auto found = index_.find(to);
            require(found != index_.end() && found->second > i,
                    "Invalid meso successor for section " + section.d.id + ": expected a later section");
            section.successors.push_back(static_cast<int>(found->second));
        }
        for (const std::string& to : section.d.turn_successors) section.turns.push_back(static_cast<int>(index_.at(to)));
        sections_.push_back(std::move(section));
    }
    closed_.assign(sections_.size(), 0);
    last_grant_.assign(sections_.size(), -1);
    link_upstream();
    tick_ = tick;
}

// Approaches of every section, in list (topological) order: the round-robin order of spec 6.7.
void MesoLtmNetwork::link_upstream() {
    upstream_.assign(sections_.size(), {});
    for (std::size_t i = 0; i < sections_.size(); ++i) {
        for (const int to : sections_[i].successors) upstream_[static_cast<std::size_t>(to)].push_back(static_cast<int>(i));
    }
}

std::size_t MesoLtmNetwork::index_of(const std::string& id) const {
    const auto found = index_.find(id);
    if (found == index_.end()) fail("Unknown meso section " + id);
    return found->second;
}

std::vector<char> MesoLtmNetwork::flags(const std::vector<std::string>& ids, const char* message) const {
    std::vector<char> out(sections_.size(), 0);
    for (const std::string& id : ids) {
        const auto found = index_.find(id);
        require(found != index_.end(), message);
        out[found->second] = 1;
    }
    return out;
}

// A routed trip lists sections from its entry, each a successor of the previous, and leaves after the last one.
// An unrouted trip follows the single successor; it may not meet a diverge.
void MesoLtmNetwork::validate_route(const std::string& id, std::size_t entry, const Trip& trip) const {
    if (!trip.has_route) {
        for (const Section* section = &sections_[entry]; section;) {
            require(section->successors.size() <= 1, "Unrouted meso arrival " + id + " reaches the diverge at " + section->d.id);
            section = section->successors.empty() ? nullptr : &sections_[static_cast<std::size_t>(section->successors[0])];
        }
        return;
    }
    const std::string message = "Invalid meso route for arrival " + id;
    require(!trip.route.empty() && index_.count(trip.route[0]) && index_.at(trip.route[0]) == entry, message);
    for (std::size_t k = 0; k < trip.route.size(); ++k) {
        const auto found = index_.find(trip.route[k]);
        require(found != index_.end(), message);
        if (k > 0) {
            const Section& previous = sections_[index_.at(trip.route[k - 1])];
            require(std::find(previous.successors.begin(), previous.successors.end(), static_cast<int>(found->second)) !=
                        previous.successors.end(),
                    message);
        }
    }
}

TripPtr MesoLtmNetwork::resolve(const TripPtr& trip, std::size_t entry) const {
    validate_route(trip->id, entry, *trip);
    auto copy = std::make_shared<Trip>(*trip);
    copy->route_idx.clear();
    for (const std::string& hop : copy->route) copy->route_idx.push_back(static_cast<int>(index_.at(hop)));
    return copy;
}

// The next section of a queued row, or -1 when the trip leaves at this section.
int MesoLtmNetwork::next_hop(const Section& section, const Row& row) const {
    if (row.hop >= 0) {
        const std::size_t next = static_cast<std::size_t>(row.hop) + 1;
        return next < row.trip->route_idx.size() ? row.trip->route_idx[next] : -1;
    }
    return section.successors.empty() ? -1 : section.successors[0];
}

Observation MesoLtmNetwork::observe() const {
    Observation out;
    out.tick = tick_;
    for (std::size_t i = 0; i < sections_.size(); ++i) {
        const Section& section = sections_[i];
        SectionObservation row;
        row.id = section.d.id;
        row.storage = section.d.storage;
        row.travel_ticks = section.d.travel_ticks;
        row.headway_ticks = section.d.headway_ticks;
        row.hole_ticks = section.d.hole_ticks;
        row.occupancy = static_cast<std::int64_t>(section.queue.size());
        row.holes = static_cast<std::int64_t>(section.holes.size());
        row.pending = static_cast<std::int64_t>(section.pending.size());
        row.entry_closed = closed_[i] != 0;
        row.ready = !section.queue.empty() && section.queue.front().ready_tick <= tick_;
        // Spec 6.5: max(0, N_max - n_veh - n_space - waiting); a hole still travelling is not yet space upstream.
        if (!row.entry_closed && section.d.storage) {
            row.entry_slots = std::max<std::int64_t>(0, *section.d.storage - row.occupancy - row.holes - row.pending);
        } else if (row.entry_closed) {
            row.entry_slots = 0;
        }
        out.pending += row.pending;
        out.in_sections += row.occupancy;
        out.holes += row.holes;
        out.sections.push_back(std::move(row));
    }
    return out;
}

StepResult MesoLtmNetwork::step(const StepInput& input) {
    // Validate everything before any state changes (the JS step does the same).
    std::unordered_set<std::string> seen;
    for (const Arrival& arrival : input.arrivals) {
        require(arrival.trip && is_id(arrival.trip->id) && seen.insert(arrival.trip->id).second, "Missing or duplicate meso arrival ID");
    }
    for (const Arrival& arrival : input.arrivals) {
        require(is_id(arrival.trip->type) && (!arrival.trip->has_request_tick || arrival.trip->request_tick >= 0) &&
                    (!arrival.trip->has_desired || (std::isfinite(arrival.trip->desired_mps) && arrival.trip->desired_mps > 0)),
                "Invalid meso arrival " + arrival.trip->id);
    }
    for (const Arrival& arrival : input.arrivals) require(!ids_.count(arrival.trip->id), "Duplicate active meso ID " + arrival.trip->id);
    require(input.outlet_capacity >= 0, "Invalid meso outlet capacity or tick");
    const std::vector<char> closed = flags(input.closed_sections, "Unknown meso closed section");
    const std::vector<char> held = flags(input.held_exits, "Unknown meso held section");
    std::vector<std::pair<std::size_t, TripPtr>> accepted;
    for (const Arrival& arrival : input.arrivals) {
        const auto found = index_.find(arrival.entry_section_id);
        require(found != index_.end(), "Unknown meso entry section for arrival " + arrival.trip->id);
        accepted.emplace_back(found->second, resolve(arrival.trip, found->second));
    }

    for (auto& [entry, trip] : accepted) sections_[entry].pending.push_back(std::move(trip));
    closed_ = closed;
    closed_order_.clear();
    for (const std::string& id : input.closed_sections) {
        if (std::find(closed_order_.begin(), closed_order_.end(), id) == closed_order_.end()) closed_order_.push_back(id);
    }
    const std::int64_t tick = tick_ + 1;
    tick_ = tick;
    for (const std::string& id : seen) ids_.insert(id);

    StepResult result;
    result.tick = tick;
    std::vector<char> transferred(sections_.size(), 0);

    const auto can_receive = [&](const Section& section, std::size_t index) {
        const auto& d = section.d;
        return !closed_[index] &&
               (!d.storage || static_cast<std::int64_t>(section.queue.size() + section.holes.size()) < *d.storage) &&
               (section.last_entry < 0 || tick - section.last_entry >= d.headway_ticks);
    };
    const auto space_blocked = [&](const Section& section, std::size_t index) {
        return closed_[index] ||
               (section.d.storage && static_cast<std::int64_t>(section.queue.size() + section.holes.size()) >= *section.d.storage);
    };
    const auto headway_of = [&](const Section& section, int to) {
        if (section.d.has_blocked_headway && section.d.blocked_headway_ticks && section.blocked_since >= 0) {
            return *section.d.blocked_headway_ticks; // R15 hook
        }
        if (to >= 0 && std::find(section.turns.begin(), section.turns.end(), to) != section.turns.end()) {
            return section.d.turn_headway_ticks;
        }
        return section.d.headway_ticks;
    };
    const auto can_release = [&](const Section& section, std::size_t index, int to) {
        return !section.queue.empty() && section.queue.front().ready_tick <= tick && !held[index] &&
               (section.last_exit < 0 || tick - section.last_exit >= headway_of(section, to));
    };
    const auto release = [&](Section& section, std::size_t index) {
        Row row = std::move(section.queue.front());
        section.queue.pop_front();
        if (section.d.hole_ticks) section.holes.push_back(tick + *section.d.hole_ticks);
        section.last_exit = tick;
        section.blocked_since = -1;
        result.exits.push_back({row.trip, index});
        return row;
    };
    const auto enter = [&](Section& section, std::size_t index, TripPtr trip, int hop) {
        const std::int64_t ready = tick + travel_ticks_for(section.d, trip->has_desired, trip->desired_mps);
        if (section.d.overtaking) {
            // K-443a: keep the queue ordered by (ready_tick, id) so the front is always the earliest vehicle to leave.
            auto at = section.queue.end();
            while (at != section.queue.begin()) {
                const Row& before = *(at - 1);
                if (before.ready_tick < ready || (before.ready_tick == ready && before.trip->id < trip->id)) break;
                --at;
            }
            section.queue.insert(at, Row{std::move(trip), ready, hop});
        } else {
            section.queue.push_back({std::move(trip), ready, hop});
        }
        section.last_entry = tick;
        result.entered.push_back(index);
    };

    // 1. Holes that reached the upstream end are space again.
    for (Section& section : sections_) {
        while (!section.holes.empty() && section.holes.front() <= tick) section.holes.pop_front();
    }

    // 2. Exits, downstream first, so a departure can feed the section's own receiving in the same tick only through
    //    hole_ticks null (the holes-off arm, E-M3).
    for (std::size_t back = sections_.size(); back-- > 0;) {
        Section& section = sections_[back];
        if (!section.queue.empty() && next_hop(section, section.queue.front()) < 0 &&
            static_cast<std::int64_t>(result.departures.size()) < input.outlet_capacity && can_release(section, back, -1)) {
            Row row = release(section, back);
            ids_.erase(row.trip->id);
            result.departures.push_back(std::move(row.trip));
        }
        if (can_receive(section, back)) {
            const std::vector<int>& approaches = upstream_[back];
            const int count = static_cast<int>(approaches.size());
            int previous = -1;
            for (int k = 0; k < count; ++k) {
                if (approaches[static_cast<std::size_t>(k)] == last_grant_[back]) {
                    previous = k;
                    break;
                }
            }
            for (int offset = 1; offset <= count; ++offset) {
                const int approach_index = approaches[static_cast<std::size_t>((previous + offset) % count)];
                Section& approach = sections_[static_cast<std::size_t>(approach_index)];
                if (approach.queue.empty() || next_hop(approach, approach.queue.front()) != static_cast<int>(back) ||
                    !can_release(approach, static_cast<std::size_t>(approach_index), static_cast<int>(back))) {
                    continue;
                }
                Row row = release(approach, static_cast<std::size_t>(approach_index));
                const int hop = row.hop < 0 ? -1 : row.hop + 1;
                result.transfers.push_back({row.trip, static_cast<std::size_t>(approach_index), back});
                enter(section, back, std::move(row.trip), hop);
                if (last_grant_[back] < 0) grant_order_.push_back(static_cast<int>(back));
                last_grant_[back] = approach_index;
                transferred[back] = 1;
                break;
            }
        }
        // A lead that could go but finds its target closed or out of space, or the outlet used up, is blocked (R15 hook
        // state). Losing a merge slot to another approach, or the target's entry headway, is not a block.
        if (!section.queue.empty()) {
            const int to = next_hop(section, section.queue.front());
            if (can_release(section, back, to)) {
                const bool blocked = to < 0 ? static_cast<std::int64_t>(result.departures.size()) >= input.outlet_capacity
                                            : space_blocked(sections_[static_cast<std::size_t>(to)], static_cast<std::size_t>(to));
                if (blocked && section.blocked_since < 0) section.blocked_since = tick;
            }
        }
    }

    // 3. Entries: one pending trip per section that received no transfer this tick.
    for (std::size_t i = 0; i < sections_.size(); ++i) {
        Section& section = sections_[i];
        if (!section.pending.empty() && !transferred[i] && can_receive(section, i)) {
            TripPtr trip = std::move(section.pending.front());
            section.pending.pop_front();
            const int hop = trip->has_route ? 0 : -1;
            enter(section, i, std::move(trip), hop);
        }
    }
    return result;
}

std::string MesoLtmNetwork::checkpoint() const {
    std::string out = "{\"version\":2,\"model\":\"meso-ltm\",\"tick\":" + std::to_string(tick_) +
                      ",\"closed_sections\":" + list_json(closed_order_) + ",\"sections\":[";
    for (std::size_t i = 0; i < sections_.size(); ++i) {
        const Section& section = sections_[i];
        if (i) out += ",";
        out += descriptor_json(section.d) + ",\"queue\":[";
        for (std::size_t k = 0; k < section.queue.size(); ++k) {
            const Row& row = section.queue[k];
            if (k) out += ",";
            out += "{\"trip\":" + trip_json(*row.trip) + ",\"ready_tick\":" + std::to_string(row.ready_tick);
            if (row.hop >= 0) out += ",\"hop\":" + std::to_string(row.hop);
            out += "}";
        }
        out += "],\"holes\":[";
        for (std::size_t k = 0; k < section.holes.size(); ++k) out += (k ? "," : "") + std::to_string(section.holes[k]);
        out += "],\"last_exit_tick\":" + clock_json(section.last_exit) + ",\"last_entry_tick\":" + clock_json(section.last_entry) +
               ",\"blocked_since\":" + clock_json(section.blocked_since) + "}";
    }
    out += "],\"pending\":[";
    bool first = true;
    for (const Section& section : sections_) {
        for (const TripPtr& trip : section.pending) {
            std::string body = trip_json(*trip);
            body.pop_back();
            out += (first ? "" : ",") + body + ",\"entry_section_id\":" + js_string(section.d.id) + "}";
            first = false;
        }
    }
    out += "],\"last_grants\":{";
    for (std::size_t k = 0; k < grant_order_.size(); ++k) {
        const std::size_t receiver = static_cast<std::size_t>(grant_order_[k]);
        out += (k ? "," : "") + js_string(sections_[receiver].d.id) + ":" +
               js_string(sections_[static_cast<std::size_t>(last_grant_[receiver])].d.id);
    }
    return out + "}}";
}

MesoLtmNetwork MesoLtmNetwork::from_checkpoint(const Json& snapshot, bool migrated) {
    const std::string invalid = "Invalid meso checkpoint version, model or tick";
    require(snapshot.is_object(), invalid);
    const Json* version = snapshot.find("version");
    const Json* model = snapshot.find("model");
    const auto tick_value = as_nonnegative(snapshot.find("tick"));
    require(version && version->is_number() && version->number == 2 && model && model->is_string() && model->text == "meso-ltm" &&
                tick_value.has_value(),
            invalid);
    const std::int64_t tick = *tick_value;
    const Json* sections = snapshot.find("sections");
    require(sections && sections->is_array(), "Invalid meso checkpoint sections");
    std::vector<SectionDescriptor> descriptors;
    for (const Json& row : sections->items) descriptors.push_back(descriptor_from_json(row));
    MesoLtmNetwork restored(descriptors, tick);

    const Json* closed = snapshot.find("closed_sections");
    bool closed_ok = false;
    std::vector<std::string> closed_ids = closed ? string_list(*closed, closed_ok) : std::vector<std::string>{};
    require(closed_ok, "Invalid meso checkpoint closure");
    for (const std::string& id : closed_ids) require(restored.index_.count(id) > 0, "Invalid meso checkpoint closure");
    const Json* pending = snapshot.find("pending");
    const Json* last_grants = snapshot.find("last_grants");
    require(pending && pending->is_array() && last_grants && last_grants->is_object(), "Invalid meso checkpoint pending queue or grants");

    const auto at_or_before = [&](const Json* value, std::int64_t& out) {
        if (value && value->is_null()) {
            out = -1;
            return true;
        }
        const auto number = as_nonnegative(value);
        if (!number || *number > tick) return false;
        out = *number;
        return true;
    };

    std::unordered_set<std::string> trip_ids;
    const auto note_id = [&](const std::string& id) {
        require(trip_ids.insert(id).second, "Missing or duplicate meso arrival ID");
    };
    std::vector<std::pair<std::size_t, TripPtr>> queued_pending;
    for (const Json& item : pending->items) {
        TripPtr trip = trip_from_json(item, "meso arrival");
        note_id(trip->id);
        const Json* entry = item.find("entry_section_id");
        require(entry && entry->is_string() && restored.index_.count(entry->text), "Unknown meso entry section for arrival " + trip->id);
        queued_pending.emplace_back(restored.index_.at(entry->text), std::move(trip));
    }

    for (std::size_t s = 0; s < sections->items.size(); ++s) {
        const Json& row = sections->items[s];
        Section& section = restored.sections_[s];
        const Json* queue = row.find("queue");
        const Json* holes = row.find("holes");
        const bool arrays = queue && queue->is_array() && holes && holes->is_array();
        std::int64_t last_exit = -1, last_entry = -1, blocked = -1;
        require(arrays && at_or_before(row.find("last_exit_tick"), last_exit) && at_or_before(row.find("last_entry_tick"), last_entry) &&
                    at_or_before(row.find("blocked_since"), blocked),
                "Invalid meso checkpoint section clocks");
        require(section.d.hole_ticks.has_value() || holes->items.empty(), "Invalid meso checkpoint holes on a section without hole_ticks");
        std::int64_t previous_hole = tick;
        std::deque<std::int64_t> hole_ticks;
        for (const Json& hole : holes->items) {
            const auto value = as_nonnegative(&hole);
            require(value.has_value() && *value > previous_hole && *value <= tick + *section.d.hole_ticks, "Invalid meso checkpoint hole");
            previous_hole = *value;
            hole_ticks.push_back(*value);
        }
        require(migrated || !section.d.storage ||
                    static_cast<std::int64_t>(queue->items.size() + holes->items.size()) <= *section.d.storage,
                "Invalid meso checkpoint queue over storage");
        std::int64_t previous_ready = -1;
        const std::string* previous_id = nullptr;
        // T3: a FIFO queue that holds a speed-class vehicle is not monotone in ready_tick (a slow one may lead).
        bool speed_classes = false;
        for (const Json& item : queue->items) {
            const Json* t = item.is_object() ? item.find("trip") : nullptr;
            if (t && t->is_object() && t->find("desired_mps")) speed_classes = true;
        }
        std::deque<Row> rows;
        for (const Json& item : queue->items) {
            const Json* trip_json_value = item.is_object() ? item.find("trip") : nullptr;
            const auto ready = as_nonnegative(item.is_object() ? item.find("ready_tick") : nullptr);
            bool ordered = true, within = true;
            if (trip_json_value && trip_json_value->is_object() && ready.has_value()) {
                const Json* id_value = trip_json_value->find("id");
                const std::string* id = id_value && id_value->is_string() ? &id_value->text : nullptr;
                if (section.d.overtaking) {
                    ordered = *ready > previous_ready || (*ready == previous_ready && previous_id && id && *previous_id < *id);
                    previous_id = id;
                } else if (!speed_classes) {
                    ordered = migrated ? *ready >= previous_ready : *ready > previous_ready;
                }
                const Json* desired = trip_json_value->find("desired_mps");
                const bool has_desired = desired && desired->is_number() && desired->number > 0;
                within = *ready <= tick + travel_ticks_for(section.d, has_desired, has_desired ? desired->number : 0);
            }
            require(trip_json_value && trip_json_value->is_object() && ready.has_value() && ordered && within,
                    "Invalid meso checkpoint travel deadline");
            previous_ready = *ready;
            TripPtr trip = trip_from_json(*trip_json_value, "meso arrival");
            note_id(trip->id);
            int hop = -1;
            const Json* hop_value = item.find("hop");
            if (!trip->has_route) {
                require(hop_value == nullptr, "Invalid meso checkpoint hop on an unrouted trip");
            } else {
                const auto h = as_nonnegative(hop_value);
                require(h.has_value() && static_cast<std::size_t>(*h) < trip->route.size() && trip->route[static_cast<std::size_t>(*h)] == section.d.id,
                        "Invalid meso checkpoint hop");
                hop = static_cast<int>(*h);
            }
            TripPtr resolved;
            try {
                resolved = restored.resolve(trip, trip->has_route ? restored.index_.at(trip->route[0]) : s);
            } catch (const std::exception&) {
                fail("Invalid meso checkpoint route");
            }
            rows.push_back({std::move(resolved), *ready, hop});
        }
        section.queue = std::move(rows);
        section.holes = std::move(hole_ticks);
        section.last_exit = last_exit;
        section.last_entry = last_entry;
        section.blocked_since = blocked;
    }

    for (const auto& [receiver, previous] : last_grants->members) {
        const auto r = restored.index_.find(receiver);
        const Json& value = previous;
        const auto p = value.is_string() ? restored.index_.find(value.text) : restored.index_.end();
        require(r != restored.index_.end() && p != restored.index_.end() &&
                    std::find(restored.sections_[p->second].successors.begin(), restored.sections_[p->second].successors.end(),
                              static_cast<int>(r->second)) != restored.sections_[p->second].successors.end(),
                "Invalid meso checkpoint merge grant");
        if (restored.last_grant_[r->second] < 0) restored.grant_order_.push_back(static_cast<int>(r->second));
        restored.last_grant_[r->second] = static_cast<int>(p->second);
    }
    for (auto& [entry, trip] : queued_pending) {
        restored.validate_route(trip->id, entry, *trip);
        restored.sections_[entry].pending.push_back(restored.resolve(trip, entry));
    }
    restored.ids_ = trip_ids;
    restored.closed_order_.clear();
    for (const std::string& id : closed_ids) {
        if (std::find(restored.closed_order_.begin(), restored.closed_order_.end(), id) == restored.closed_order_.end()) {
            restored.closed_order_.push_back(id);
        }
        restored.closed_[restored.index_.at(id)] = 1;
    }
    return restored;
}

} // namespace junction::meso
