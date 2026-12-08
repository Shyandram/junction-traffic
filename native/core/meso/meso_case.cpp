#include "meso/meso_case.h"

#include <algorithm>
#include <cmath>
#include <map>
#include <set>
#include <stdexcept>
#include <unordered_map>

#include "meso/sha256.h"

namespace junction::meso {

namespace {

[[noreturn]] void fail_case(const std::string& message) { throw std::runtime_error("Invalid meso case: " + message); }
[[noreturn]] void fail_run(const std::string& message) { throw std::runtime_error("meso case run: " + message); }

bool is_positive(const Json* v) { return v && v->is_number() && std::isfinite(v->number) && v->number > 0; }
bool is_nonnegative(const Json* v) { return v && v->is_number() && std::isfinite(v->number) && v->number >= 0; }
bool is_case_id(const Json* v) { return v && v->is_string() && !v->text.empty(); }

void only_keys(const Json& object, const std::set<std::string>& allowed, const std::string& where) {
    for (const auto& [key, value] : object.members) {
        (void)value;
        if (!allowed.count(key)) fail_case(where + " has unknown key " + key);
    }
}

FdSpec parse_fd(const Json* fd, const std::string& where) {
    const auto fd_fail = [&](const std::string& message) { fail_case(where + ": Invalid fd: " + message); };
    if (!fd || !fd->is_object()) fd_fail("expected an object");
    const std::set<std::string> keys = {"v_f_mps", "w_mps", "k_j_veh_per_m_lane", "capacity_veh_per_s_lane", "source", "shape"};
    for (const auto& [key, value] : fd->members) {
        (void)value;
        if (!keys.count(key)) fd_fail("unknown key " + key);
    }
    FdSpec out;
    const std::pair<const char*, double*> numbers[] = {{"v_f_mps", &out.v_f_mps},
                                                       {"w_mps", &out.w_mps},
                                                       {"k_j_veh_per_m_lane", &out.k_j_veh_per_m_lane},
                                                       {"capacity_veh_per_s_lane", &out.capacity_veh_per_s_lane}};
    for (const auto& [name, target] : numbers) {
        const Json* value = fd->find(name);
        if (!is_positive(value)) fd_fail(std::string(name) + " must be positive and finite");
        *target = value->number;
    }
    const Json* source = fd->find("source");
    if (!source || !source->is_string() || source->text.empty()) fd_fail("source must be a non-empty string");
    out.source = source->text;
    const double apex = (out.v_f_mps * out.w_mps * out.k_j_veh_per_m_lane) / (out.v_f_mps + out.w_mps);
    out.shape = std::fabs(out.capacity_veh_per_s_lane - apex) <= 1e-12 ? "triangular"
                : out.capacity_veh_per_s_lane < apex                    ? "trapezoid"
                                                                        : "over-apex";
    return out;
}

// sha256 of canonicalJson(sectionFd(fd)): keys sorted, numbers as JSON.stringify prints them.
std::string fd_sha256(const FdSpec& fd) {
    const std::string text = "{\"capacity_veh_per_s_lane\":" + js_number(fd.capacity_veh_per_s_lane) +
                             ",\"k_j_veh_per_m_lane\":" + js_number(fd.k_j_veh_per_m_lane) + ",\"shape\":" + js_string(fd.shape) +
                             ",\"source\":" + js_string(fd.source) + ",\"v_f_mps\":" + js_number(fd.v_f_mps) +
                             ",\"w_mps\":" + js_number(fd.w_mps) + "}";
    return sha256_hex(text);
}

} // namespace

MesoCase parse_case(const Json& raw) {
    if (!raw.is_object()) fail_case("expected an object");
    only_keys(raw, {"schema", "id", "source", "dt_s", "duration_s", "vehicle_length_m", "sections", "routes", "signals", "demand", "measurement"}, "case");
    const Json* schema = raw.find("schema");
    if (!schema || !schema->is_string() || schema->text != "junction-meso-case-v1") fail_case("schema must be junction-meso-case-v1");
    MesoCase out;
    const Json* id = raw.find("id");
    if (!is_case_id(id)) fail_case("id must be a non-empty string");
    out.id = id->text;

    const Json* source = raw.find("source");
    if (!source || !source->is_object()) fail_case("source must be an object");
    only_keys(*source, {"kind", "commit", "notes", "green_origin"}, "source");
    const Json* kind = source->find("kind");
    if (!kind || !kind->is_string() || !(kind->text == "sumo-meso-cases" || kind->text == "lift-config" || kind->text == "synthetic")) {
        fail_case("source.kind " + (kind && kind->is_string() ? kind->text : std::string("undefined")) + " is not one of sumo-meso-cases, lift-config, synthetic");
    }
    if (const Json* origin = source->find("green_origin")) {
        if (!origin->is_string() || !(origin->text == "inclusive" || origin->text == "half-open")) {
            fail_case("source.green_origin must be one of inclusive, half-open");
        }
    }
    if (const Json* commit = source->find("commit")) {
        if (!is_case_id(commit)) fail_case("source.commit must be a non-empty string");
    }
    if (const Json* notes = source->find("notes")) {
        if (!notes->is_array() || !std::all_of(notes->items.begin(), notes->items.end(), [](const Json& n) { return n.is_string(); })) {
            fail_case("source.notes must be strings");
        }
    }

    for (const char* key : {"dt_s", "duration_s", "vehicle_length_m"}) {
        if (!is_positive(raw.find(key))) fail_case(std::string(key) + " must be positive");
    }
    out.dt_s = raw.find("dt_s")->number;
    out.duration_s = raw.find("duration_s")->number;
    out.vehicle_length_m = raw.find("vehicle_length_m")->number;

    // Sections.
    const Json* sections = raw.find("sections");
    if (!sections || !sections->is_array() || sections->items.empty()) fail_case("sections must be a non-empty array");
    std::map<std::string, std::size_t> position;
    for (std::size_t index = 0; index < sections->items.size(); ++index) {
        const Json& section = sections->items[index];
        const Json* sid = section.is_object() ? section.find("id") : nullptr;
        if (!is_case_id(sid)) fail_case("section " + std::to_string(index) + " needs a string id");
        if (position.count(sid->text)) fail_case("duplicate section " + sid->text);
        position[sid->text] = index;
    }
    for (std::size_t index = 0; index < sections->items.size(); ++index) {
        const Json& section = sections->items[index];
        CaseSection row;
        row.id = section.find("id")->text;
        const std::string where = "section " + row.id;
        only_keys(section, {"id", "length_m", "storage_length_m", "lanes", "external", "successors", "turn_successors", "turn_capacity_veh_per_s_lane", "overtaking", "fd"}, where);
        if (!is_positive(section.find("length_m"))) fail_case(where + " length_m must be positive");
        row.length_m = section.find("length_m")->number;
        if (const Json* storage = section.find("storage_length_m")) {
            if (!(is_positive(storage) && storage->number <= row.length_m)) fail_case(where + " storage_length_m must be positive and at most length_m");
            row.storage_length_m = storage->number;
        }
        const Json* lanes = section.find("lanes");
        if (!lanes || !lanes->is_number() || !is_integer(lanes->number) || lanes->number <= 0) fail_case(where + " lanes must be a positive integer");
        row.lanes = static_cast<int>(lanes->number);
        const Json* external = section.find("external");
        if (!external || !external->is_bool()) fail_case(where + " external must be a boolean");
        row.external = external->boolean;
        const Json* successors = section.find("successors");
        if (!successors || !successors->is_array()) fail_case(where + " successors must be an array");
        std::set<std::string> seen;
        for (const Json& next : successors->items) {
            if (!next.is_string() || !position.count(next.text)) fail_case(where + " names unknown successor " + (next.is_string() ? next.text : std::string("?")));
            if (position[next.text] <= index) fail_case(where + " lists successor " + next.text + " before it; sections must be in topological order");
            if (!seen.insert(next.text).second) fail_case(where + " repeats successor " + next.text);
            row.successors.push_back(next.text);
        }
        if (const Json* turns = section.find("turn_successors")) {
            if (!turns->is_array()) fail_case(where + " turn_successors must be an array");
            for (const Json& next : turns->items) {
                if (!next.is_string() || !seen.count(next.text)) fail_case(where + " turn successor " + (next.is_string() ? next.text : std::string("?")) + " is not a successor");
                row.turn_successors.push_back(next.text);
            }
            if (!turns->items.empty() && !section.find("turn_capacity_veh_per_s_lane")) fail_case(where + " has turn successors and no turn capacity");
        }
        if (const Json* cap = section.find("turn_capacity_veh_per_s_lane")) {
            if (!is_positive(cap)) fail_case(where + " turn_capacity_veh_per_s_lane must be positive");
            row.turn_capacity_veh_per_s_lane = cap->number;
        }
        if (const Json* overtaking = section.find("overtaking")) {
            if (!overtaking->is_bool()) fail_case(where + " overtaking must be a boolean");
            row.overtaking = overtaking->boolean;
            if (row.overtaking && row.lanes < 2) fail_case(where + " overtaking requires lanes >= 2");
        }
        row.fd = parse_fd(section.find("fd"), where);
        out.sections.push_back(std::move(row));
    }

    // Routes.
    const Json* routes = raw.find("routes");
    if (!routes || !routes->is_array() || routes->items.empty()) fail_case("routes must be a non-empty array");
    std::set<std::string> route_ids;
    for (const Json& route : routes->items) {
        const Json* rid = route.is_object() ? route.find("id") : nullptr;
        if (!is_case_id(rid)) fail_case("every route needs a string id");
        only_keys(route, {"id", "sections"}, "route " + rid->text);
        if (!route_ids.insert(rid->text).second) fail_case("duplicate route " + rid->text);
        const Json* hops = route.find("sections");
        if (!hops || !hops->is_array() || hops->items.empty()) fail_case("route " + rid->text + " needs sections");
        CaseRoute row;
        row.id = rid->text;
        for (std::size_t k = 0; k < hops->items.size(); ++k) {
            const Json& hop = hops->items[k];
            if (!hop.is_string() || !position.count(hop.text)) fail_case("route " + rid->text + " names unknown section " + (hop.is_string() ? hop.text : std::string("?")));
            if (k > 0) {
                const auto& previous = out.sections[position[hops->items[k - 1].text]];
                if (std::find(previous.successors.begin(), previous.successors.end(), hop.text) == previous.successors.end()) {
                    fail_case("route " + rid->text + " goes " + hops->items[k - 1].text + " → " + hop.text + ", which is not a successor edge");
                }
            }
            row.sections.push_back(hop.text);
        }
        out.routes.push_back(std::move(row));
    }

    // Signals.
    const Json* signals = raw.find("signals");
    if (!signals || !signals->is_array()) fail_case("signals must be an array");
    std::set<std::string> signalled;
    for (const Json& signal : signals->items) {
        if (!signal.is_object()) fail_case("every signal must be an object");
        const Json* sid = signal.find("section_id");
        const std::string name = sid && sid->is_string() ? sid->text : "undefined";
        only_keys(signal, {"section_id", "cycle_s", "green_s", "start_in_cycle_s"}, "signal " + name);
        if (!sid || !sid->is_string() || !position.count(sid->text)) fail_case("signal on unknown section " + name);
        if (!signalled.insert(sid->text).second) fail_case("two signals on section " + sid->text);
        const Json* cycle = signal.find("cycle_s");
        const Json* green = signal.find("green_s");
        const Json* start = signal.find("start_in_cycle_s");
        if (!is_positive(cycle)) fail_case("signal " + name + " cycle_s must be positive");
        if (!(is_nonnegative(green) && green->number <= cycle->number)) fail_case("signal " + name + " green_s must lie in [0, cycle_s]");
        if (!(is_nonnegative(start) && start->number < cycle->number)) fail_case("signal " + name + " start_in_cycle_s must lie in [0, cycle_s)");
        out.signals.push_back({sid->text, cycle->number, green->number, start->number});
    }

    // Demand.
    const Json* demand = raw.find("demand");
    if (!demand || !demand->is_object()) fail_case("demand must be an object");
    const Json* demand_kind = demand->find("kind");
    if (demand_kind && demand_kind->is_string() && demand_kind->text == "trips") {
        only_keys(*demand, {"kind", "trips"}, "demand");
        const Json* trips = demand->find("trips");
        if (!trips || !trips->is_array()) fail_case("demand.trips must be an array");
        std::set<std::string> trip_ids;
        for (const Json& trip : trips->items) {
            const Json* tid = trip.is_object() ? trip.find("id") : nullptr;
            if (!is_case_id(tid)) fail_case("every trip needs a string id");
            only_keys(trip, {"id", "route_id", "request_s", "desired_mps"}, "trip " + tid->text);
            if (!trip_ids.insert(tid->text).second) fail_case("duplicate trip " + tid->text);
            const Json* rid = trip.find("route_id");
            if (!rid || !rid->is_string() || !route_ids.count(rid->text)) fail_case("trip " + tid->text + " names unknown route " + (rid && rid->is_string() ? rid->text : std::string("undefined")));
            if (!is_nonnegative(trip.find("request_s"))) fail_case("trip " + tid->text + " request_s must be non-negative");
            CaseTrip row{tid->text, rid->text, trip.find("request_s")->number};
            if (const Json* desired = trip.find("desired_mps")) {
                if (!is_positive(desired)) fail_case("trip " + tid->text + " desired_mps must be positive");
                row.has_desired = true;
                row.desired_mps = desired->number;
                out.speed_classes = true;
            }
            out.trips.push_back(std::move(row));
        }
    } else if (demand_kind && demand_kind->is_string() && demand_kind->text == "lift-generated") {
        out.lift_generated = true; // validated by the JS side; the C++ runner needs explicit trips
    } else {
        fail_case("demand.kind " + (demand_kind && demand_kind->is_string() ? demand_kind->text : std::string("undefined")) + " is not trips or lift-generated");
    }

    // Measurement.
    const Json* measurement = raw.find("measurement");
    if (!measurement || !measurement->is_object()) fail_case("measurement must be an object");
    only_keys(*measurement, {"bin_s", "aggregate_s"}, "measurement");
    const Json* bin = measurement->find("bin_s");
    if (!bin || !bin->is_number() || bin->number != 60) fail_case("measurement.bin_s must be 60");
    const Json* aggregate = measurement->find("aggregate_s");
    if (!(is_positive(aggregate) && is_integer(aggregate->number / 60))) fail_case("measurement.aggregate_s must be a positive multiple of 60");
    out.bin_s = bin->number;
    out.aggregate_s = aggregate->number;
    return out;
}

std::int64_t to_ticks(double seconds, double dt_s) {
    const double ticks = std::ceil(js_snap6(seconds / dt_s));
    if (!std::isfinite(ticks) || ticks <= 0) {
        throw std::runtime_error("Invalid tick conversion: " + js_number(seconds) + " s at dt " + js_number(dt_s) + " s");
    }
    return static_cast<std::int64_t>(ticks);
}

std::vector<SectionDescriptor> ltm_descriptors(const MesoCase& meso, bool holes_off) {
    std::vector<SectionDescriptor> out;
    for (const CaseSection& section : meso.sections) {
        const FdSpec& fd = section.fd;
        const double storage_length = section.storage_length_m.value_or(section.length_m);
        SectionDescriptor d;
        d.id = section.id;
        const std::int64_t storage = static_cast<std::int64_t>(std::floor(fd.k_j_veh_per_m_lane * storage_length * section.lanes + 1e-9));
        d.travel_ticks = to_ticks(section.length_m / fd.v_f_mps, meso.dt_s);
        d.headway_ticks = to_ticks(1 / (fd.capacity_veh_per_s_lane * section.lanes), meso.dt_s);
        const std::int64_t hole_ticks = to_ticks(section.length_m / fd.w_mps, meso.dt_s);
        if (!section.successors.empty()) {
            d.list_form = true;
            d.successors = section.successors;
        }
        d.overtaking = section.overtaking;
        // K-443b, c: the travel basis exists only when some trip has a desired speed, and never on an external source.
        if (meso.speed_classes && !section.external) {
            d.has_basis = true;
            d.length_m = section.length_m;
            d.v_f_mps = fd.v_f_mps;
            d.dt_s = meso.dt_s;
        }
        if (!section.external) {
            d.storage = storage;
            if (!holes_off) d.hole_ticks = hole_ticks;
        }
        if (!section.turn_successors.empty()) {
            d.turn_successors = section.turn_successors;
            d.turn_headway_ticks = to_ticks(1 / (*section.turn_capacity_veh_per_s_lane * section.lanes), meso.dt_s);
        }
        d.fd_sha256 = fd_sha256(fd);
        out.push_back(std::move(d));
    }
    return out;
}

namespace {

struct HeldSignal {
    std::string section_id;
    std::int64_t start = 0, cycle = 0, green = 0;
};

} // namespace

RunOutput run_case(const MesoCase& meso, const RunOptions& options) {
    if (meso.lift_generated) fail_run("lift-generated demand needs explicit trips");
    const double dt = meso.dt_s;
    const std::int64_t ticks = static_cast<std::int64_t>(js_round(meso.duration_s / dt));
    const std::int64_t per_bin = static_cast<std::int64_t>(js_round(meso.bin_s / dt));
    if (per_bin < 1) fail_run("measurement bin is shorter than one tick");
    const std::int64_t bins = (ticks + per_bin - 1) / per_bin;

    MesoLtmNetwork network(ltm_descriptors(meso, options.holes_off));
    std::unordered_map<std::string, const CaseRoute*> routes;
    for (const CaseRoute& route : meso.routes) routes[route.id] = &route;

    std::vector<HeldSignal> held_signals;
    for (const CaseSignal& signal : meso.signals) {
        held_signals.push_back({signal.section_id, static_cast<std::int64_t>(js_round(signal.start_in_cycle_s / dt)),
                                static_cast<std::int64_t>(js_round(signal.cycle_s / dt)), static_cast<std::int64_t>(js_round(signal.green_s / dt))});
    }
    // heldExits lists sections in section order.
    std::vector<std::size_t> signal_order(held_signals.size());
    for (std::size_t i = 0; i < signal_order.size(); ++i) signal_order[i] = i;
    std::stable_sort(signal_order.begin(), signal_order.end(), [&](std::size_t a, std::size_t b) {
        return network.index_of(held_signals[a].section_id) < network.index_of(held_signals[b].section_id);
    });

    struct Record {
        std::int64_t tick = 0;
        bool departed = false;
        double exit_s = 0;
    };
    std::vector<Record> records(meso.trips.size());
    std::vector<std::size_t> order(meso.trips.size());
    for (std::size_t i = 0; i < order.size(); ++i) {
        order[i] = i;
        const CaseTrip& trip = meso.trips[i];
        if (!routes.count(trip.route_id)) fail_run("trip " + trip.id + " names unknown route " + trip.route_id);
        records[i].tick = std::max<std::int64_t>(1, static_cast<std::int64_t>(js_round(trip.request_s / dt)));
    }
    std::stable_sort(order.begin(), order.end(), [&](std::size_t a, std::size_t b) {
        if (records[a].tick != records[b].tick) return records[a].tick < records[b].tick;
        return meso.trips[a].id < meso.trips[b].id;
    });
    std::unordered_map<std::string, std::size_t> by_id;
    for (std::size_t i = 0; i < meso.trips.size(); ++i) by_id[meso.trips[i].id] = i;

    const std::size_t count = meso.sections.size();
    std::vector<int> measured_slot(count, -1);
    std::vector<std::size_t> measured;
    for (std::size_t i = 0; i < count; ++i) {
        if (!meso.sections[i].external) {
            measured_slot[i] = static_cast<int>(measured.size());
            measured.push_back(i);
        }
    }
    std::vector<std::vector<std::int64_t>> occupancy(measured.size(), std::vector<std::int64_t>(static_cast<std::size_t>(bins), 0));
    std::vector<std::vector<std::int64_t>> exits(measured.size(), std::vector<std::int64_t>(static_cast<std::size_t>(bins), 0));

    RunOutput out;
    std::vector<std::int32_t> trace_occupancy, trace_holes, trace_exits, trace_entries;
    std::int64_t requested = 0, departed = 0;
    std::size_t next = 0;
    for (std::int64_t tick = 1; tick <= ticks; ++tick) {
        StepInput input;
        input.outlet_capacity = 9007199254740991LL; // Number.MAX_SAFE_INTEGER
        while (next < order.size() && records[order[next]].tick == tick) {
            const CaseTrip& trip = meso.trips[order[next]];
            auto row = std::make_shared<Trip>();
            row->id = trip.id;
            row->type = "car";
            row->has_request_tick = true;
            row->request_tick = tick;
            row->has_route = true;
            row->route = routes.at(trip.route_id)->sections;
            row->has_desired = trip.has_desired;
            row->desired_mps = trip.desired_mps;
            input.arrivals.push_back({row, row->route.front()});
            ++next;
        }
        requested += static_cast<std::int64_t>(input.arrivals.size());
        for (const Closure& closure : options.closures) {
            if (tick >= closure.from_tick && tick <= closure.to_tick) input.closed_sections.push_back(closure.section_id);
        }
        for (const std::size_t s : signal_order) {
            const HeldSignal& signal = held_signals[s];
            if ((signal.start + tick) % signal.cycle > signal.green) input.held_exits.push_back(signal.section_id);
        }
        const StepResult frame = network.step(input);
        const std::int64_t bin = tick < ticks ? tick / per_bin : -1;
        if (bin >= 0) {
            for (const ExitEvent& event : frame.exits) {
                if (measured_slot[event.section] >= 0) ++exits[static_cast<std::size_t>(measured_slot[event.section])][static_cast<std::size_t>(bin)];
            }
        }
        for (const TripPtr& trip : frame.departures) {
            Record& record = records[by_id.at(trip->id)];
            record.exit_s = js_snap6(static_cast<double>(tick) * dt);
            record.departed = true;
            ++departed;
        }
        std::int64_t pending = 0, in_sections = 0;
        for (std::size_t i = 0; i < count; ++i) {
            pending += network.pending_size(i);
            in_sections += network.queue_size(i);
        }
        if (requested != pending + in_sections + departed) {
            throw std::runtime_error("meso case conservation violated at tick " + std::to_string(tick)); // report, never repair
        }
        if (bin >= 0) {
            for (std::size_t k = 0; k < measured.size(); ++k) {
                occupancy[k][static_cast<std::size_t>(bin)] += network.queue_size(measured[k]);
            }
        }
        if (options.trace) {
            const std::size_t base = trace_occupancy.size();
            for (std::size_t i = 0; i < count; ++i) {
                trace_occupancy.push_back(static_cast<std::int32_t>(network.queue_size(i)));
                trace_holes.push_back(static_cast<std::int32_t>(network.hole_count(i)));
            }
            trace_exits.resize(base + count, 0);
            trace_entries.resize(base + count, 0);
            for (const ExitEvent& event : frame.exits) ++trace_exits[base + event.section];
            for (const std::size_t entered : frame.entered) ++trace_entries[base + entered];
        }
        if (tick == options.checkpoint_at) out.checkpoint = network.checkpoint();
        if (tick == options.roundtrip_at) {
            const Json snapshot = parse_json(network.checkpoint());
            network = MesoLtmNetwork::from_checkpoint(snapshot);
        }
    }

    // Output: the shape of runMesoCase (series, trips, ticks) plus the ledger count and a digest of the rest.
    const auto width = [&](std::int64_t bin) { return std::min(ticks, (bin + 1) * per_bin) - bin * per_bin; };
    std::string body = "{\"schema\":\"junction-meso-run-v1\",\"series\":{\"bin_s\":" + js_number(meso.bin_s) + ",\"sections\":{";
    for (std::size_t k = 0; k < measured.size(); ++k) {
        if (k) body += ",";
        body += js_string(meso.sections[measured[k]].id) + ":{\"mean_vehicles\":[";
        for (std::int64_t b = 0; b < bins; ++b) {
            if (b) body += ",";
            body += js_number(static_cast<double>(occupancy[k][static_cast<std::size_t>(b)]) / static_cast<double>(width(b)));
        }
        body += "],\"exits\":[";
        for (std::int64_t b = 0; b < bins; ++b) body += (b ? "," : "") + std::to_string(exits[k][static_cast<std::size_t>(b)]);
        body += "]}";
    }
    body += "}},\"trips\":[";
    for (std::size_t i = 0; i < meso.trips.size(); ++i) {
        const CaseTrip& trip = meso.trips[i];
        body += std::string(i ? "," : "") + "{\"id\":" + js_string(trip.id) + ",\"route_id\":" + js_string(trip.route_id) +
                ",\"request_s\":" + js_number(trip.request_s) + ",\"exit_s\":" + (records[i].departed ? js_number(records[i].exit_s) : "null") + "}";
    }
    body += "],\"ticks\":" + std::to_string(ticks) + ",\"conservation_violations\":0";
    out.json = body + ",\"sha256\":\"" + sha256_hex(body + "}") + "\"}";

    if (options.trace) {
        const auto matrix = [&](const std::vector<std::int32_t>& data) {
            std::string text = "[";
            for (std::int64_t t = 0; t < ticks; ++t) {
                text += t ? ",[" : "[";
                for (std::size_t i = 0; i < count; ++i) text += (i ? "," : "") + std::to_string(data[static_cast<std::size_t>(t) * count + i]);
                text += "]";
            }
            return text + "]";
        };
        std::string trace = "{\"dt_s\":" + js_number(dt) + ",\"ticks\":" + std::to_string(ticks) + ",\"sections\":[";
        for (std::size_t i = 0; i < count; ++i) trace += (i ? "," : "") + js_string(meso.sections[i].id);
        trace += "],\"occupancy\":" + matrix(trace_occupancy) + ",\"holes\":" + matrix(trace_holes) + ",\"exits\":" + matrix(trace_exits) +
                 ",\"entries\":" + matrix(trace_entries) + "}";
        out.trace = std::move(trace);
    }
    return out;
}

} // namespace junction::meso
