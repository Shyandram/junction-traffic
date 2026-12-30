#include "world/live_controls.h"

#include "world/world.h"

#include "yyjson.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <set>
#include <stdexcept>
#include <unordered_set>

namespace junction::world {

namespace {

constexpr const char* kVersion = "v08-live-1";
const std::set<std::string> kTypes = {"car", "motorcycle", "heavy_vehicle"};
const std::set<std::string> kSignalStates = {"red", "red_yellow", "yellow", "green", "off"};

std::string str(yyjson_val* v) { return std::string(yyjson_get_str(v), yyjson_get_len(v)); }

[[noreturn]] void fail(const std::string& where, const std::string& what) { throw std::runtime_error(where + ": " + what); }

double number(yyjson_val* v, const std::string& where) {
    if (!yyjson_is_num(v) || !std::isfinite(yyjson_get_num(v))) fail(where, "expected a finite number");
    return yyjson_get_num(v);
}

std::string text(yyjson_val* obj, const char* key, const std::string& where) {
    yyjson_val* v = yyjson_obj_get(obj, key);
    if (!yyjson_is_str(v) || yyjson_get_len(v) == 0) fail(where, std::string("expected a string for ") + key);
    return str(v);
}

std::vector<std::string> id_list(yyjson_val* v, const std::string& where) {
    if (!yyjson_is_arr(v)) fail(where, "expected an array of lane ids");
    std::vector<std::string> out;
    std::size_t i, n;
    yyjson_val* row;
    yyjson_arr_foreach(v, i, n, row) {
        if (!yyjson_is_str(row) || yyjson_get_len(row) == 0) fail(where, "expected an array of lane ids");
        out.push_back(str(row));
    }
    return out;
}

std::map<std::string, double> number_map(yyjson_val* v, const std::string& where) {
    if (!yyjson_is_obj(v)) fail(where, "expected an object");
    std::map<std::string, double> out;
    std::size_t i, n;
    yyjson_val *key, *val;
    yyjson_obj_foreach(v, i, n, key, val) out.emplace(str(key), number(val, where + "." + str(key)));
    return out;
}

// splitmix64: a counter-based generator, so the same (seed, rebuild, stream) always gives the same draws on every platform.
struct Draw {
    uint64_t state;
    static uint64_t mix(uint64_t z) {
        z += 0x9e3779b97f4a7c15ULL;
        z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
        z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
        return z ^ (z >> 31);
    }
    Draw(uint64_t seed, uint64_t rebuild, uint64_t stream) : state(mix(mix(mix(seed) ^ (rebuild + 0x1234567ULL)) ^ (stream + 0x7654321ULL))) {}
    double next() {  // uniform in [0, 1)
        state = mix(state);
        return static_cast<double>(state >> 11) * (1.0 / 9007199254740992.0);
    }
};

std::string serial_text(std::size_t serial) {
    std::string s = std::to_string(serial);
    return s.size() >= 4 ? s : std::string(4 - s.size(), '0') + s;
}

}  // namespace

LiveConfig parse_live_config(yyjson_val* block) {
    const std::string where = "closed_loop.live_controls";
    if (!yyjson_is_obj(block)) fail(where, "expected object");
    LiveConfig config;
    config.present = true;
    bool versioned = false;
    std::size_t i, n;
    yyjson_val *key, *val;
    yyjson_obj_foreach(block, i, n, key, val) {
        const std::string k = str(key);
        if (k == "version") {
            if (!yyjson_is_str(val) || str(val) != kVersion) fail(where, "unsupported version");
            versioned = true;
        } else if (k == "seed") {
            const double s = number(val, where + ".seed");
            if (s != std::floor(s) || s < 0 || s > 9007199254740991.0) fail(where, "seed must be a safe non-negative integer");
            config.seed = static_cast<int64_t>(s);
        } else if (k == "weights") {
            config.weights = number_map(val, where + ".weights");
        } else if (k == "streams") {
            if (!yyjson_is_arr(val)) fail(where, "streams must be an array");
            std::size_t si, sn;
            yyjson_val* row;
            yyjson_arr_foreach(val, si, sn, row) {
                if (!yyjson_is_obj(row)) fail(where, "stream must be an object");
                LiveStream stream;
                stream.id = text(row, "id", where + ".streams");
                stream.prefix = text(row, "prefix", where + ".streams");
                stream.rate_vph = number(yyjson_obj_get(row, "rate_vph"), where + ".streams." + stream.id + ".rate_vph");
                if (stream.rate_vph < 0) fail(where, "rate_vph must not be negative");
                stream.min_headway_s = number(yyjson_obj_get(row, "min_headway_s"), where + ".streams." + stream.id + ".min_headway_s");
                if (!(stream.min_headway_s > 0)) fail(where, "min_headway_s must be positive");
                yyjson_val* options = yyjson_obj_get(row, "options");
                if (!yyjson_is_arr(options) || yyjson_arr_size(options) == 0) fail(where, "stream " + stream.id + " needs options");
                std::size_t oi, on;
                yyjson_val* option;
                yyjson_arr_foreach(options, oi, on, option) {
                    if (!yyjson_is_obj(option)) fail(where, "option must be an object");
                    LiveOption o;
                    o.start_lane_id = text(option, "start_lane_id", where);
                    o.end_lane_id = text(option, "end_lane_id", where);
                    if (yyjson_val* group = yyjson_obj_get(option, "destination_group_id"); group && !yyjson_is_null(group)) o.destination_group_id = text(option, "destination_group_id", where);
                    o.lanes = id_list(yyjson_obj_get(option, "lanes"), where + ".options.lanes");
                    o.desired_mps = number(yyjson_obj_get(option, "desired_mps"), where + ".options.desired_mps");
                    if (!(o.desired_mps > 0)) fail(where, "desired_mps must be positive");
                    stream.options.push_back(std::move(o));
                }
                config.streams.push_back(std::move(stream));
            }
        } else {
            fail(where, "unsupported " + k);
        }
    }
    if (!versioned) fail(where, "version is required");
    std::set<std::string> ids;
    for (const auto& s : config.streams) if (!ids.insert(s.id).second) fail(where, "duplicate stream " + s.id);
    double total = 0;
    for (const auto& [type, weight] : config.weights) {
        if (!kTypes.count(type) || weight < 0) fail(where, "weights need car, motorcycle, heavy_vehicle and no negative value");
        total += weight;
    }
    if (!(total > 0)) fail(where, "weights must sum above zero");
    return config;
}

std::vector<LiveControl> parse_live_controls(yyjson_val* rows) {
    if (!yyjson_is_arr(rows)) fail("controls", "expected an array");
    std::vector<LiveControl> out;
    std::size_t i, n;
    yyjson_val* row;
    yyjson_arr_foreach(rows, i, n, row) {
        if (!yyjson_is_obj(row)) fail("controls", "expected an object per control");
        const std::string kind = text(row, "kind", "controls");
        const std::string where = "controls." + kind;
        LiveControl control;
        std::set<std::string> allowed = {"kind"};
        if (kind == "demand") {
            control.kind = LiveControl::Kind::Demand;
            allowed.insert({"rates", "weights"});
            if (auto* v = yyjson_obj_get(row, "rates")) control.rates = number_map(v, where + ".rates");
            if (auto* v = yyjson_obj_get(row, "weights")) control.weights = number_map(v, where + ".weights");
            for (const auto& [id, rate] : control.rates) if (rate < 0) fail(where, "a rate must not be negative: " + id);
            if (!control.weights.empty()) {
                double total = 0;
                for (const auto& [type, weight] : control.weights) {
                    if (!kTypes.count(type) || weight < 0) fail(where, "weights need car, motorcycle, heavy_vehicle and no negative value");
                    total += weight;
                }
                if (!(total > 0)) fail(where, "weights must sum above zero");
            }
        } else if (kind == "weather") {
            control.kind = LiveControl::Kind::Weather;
            allowed.insert("ambient");
            yyjson_val* v = yyjson_obj_get(row, "ambient");
            if (!yyjson_is_obj(v) || yyjson_obj_size(v) == 0) fail(where, "ambient must be a non-empty object");
            std::size_t len = 0;
            char* written = yyjson_val_write(v, YYJSON_WRITE_NOFLAG, &len);
            if (!written) fail(where, "cannot read ambient");
            control.ambient_json.assign(written, len);
            std::free(written);
        } else if (kind == "signals") {
            control.kind = LiveControl::Kind::Signals;
            allowed.insert("programs");
            yyjson_val* v = yyjson_obj_get(row, "programs");
            if (!yyjson_is_obj(v) || yyjson_obj_size(v) == 0) fail(where, "programs must be a non-empty object");
            std::size_t gi, gn;
            yyjson_val *gk, *gv;
            yyjson_obj_foreach(v, gi, gn, gk, gv) {
                if (!yyjson_is_obj(gv)) fail(where, "a program must be an object");
                LiveProgram program;
                program.offset_s = yyjson_obj_get(gv, "offset_s") ? number(yyjson_obj_get(gv, "offset_s"), where + ".offset_s") : 0.0;
                yyjson_val* cycle = yyjson_obj_get(gv, "cycle");
                if (!yyjson_is_arr(cycle) || yyjson_arr_size(cycle) == 0) fail(where, "a program needs a cycle");
                std::size_t ci, cn;
                yyjson_val* step;
                yyjson_arr_foreach(cycle, ci, cn, step) {
                    if (!yyjson_is_arr(step) || yyjson_arr_size(step) != 2 || !yyjson_is_str(yyjson_arr_get(step, 0))) fail(where, "a cycle step is [state, seconds]");
                    const std::string state = str(yyjson_arr_get(step, 0));
                    const double seconds = number(yyjson_arr_get(step, 1), where + ".cycle");
                    if (!kSignalStates.count(state) || !(seconds > 0)) fail(where, "a cycle step needs red, red_yellow, yellow, green or off and a positive length");
                    program.cycle.emplace_back(state, seconds);
                }
                control.programs.emplace(str(gk), std::move(program));
            }
        } else if (kind == "speed_limits") {
            control.kind = LiveControl::Kind::SpeedLimits;
            allowed.insert("limits");
            control.limits = number_map(yyjson_obj_get(row, "limits"), where + ".limits");
            if (control.limits.empty()) fail(where, "limits must not be empty");
            for (const auto& [lane, limit] : control.limits) if (!(limit > 0)) fail(where, "a limit must be positive: " + lane);
        } else if (kind == "lane_types") {
            control.kind = LiveControl::Kind::LaneTypes;
            allowed.insert("types");
            yyjson_val* v = yyjson_obj_get(row, "types");
            if (!yyjson_is_obj(v) || yyjson_obj_size(v) == 0) fail(where, "types must be a non-empty object");
            std::size_t ti, tn;
            yyjson_val *tk, *tv;
            yyjson_obj_foreach(v, ti, tn, tk, tv) {
                auto list = id_list(tv, where + ".types");
                if (list.empty()) fail(where, "a lane needs at least one vehicle type");
                for (const auto& type : list) if (!kTypes.count(type)) fail(where, "unknown vehicle type " + type);
                control.types.emplace(str(tk), std::move(list));
            }
        } else if (kind == "lane_closures") {
            control.kind = LiveControl::Kind::LaneClosures;
            allowed.insert({"close", "open"});
            if (auto* v = yyjson_obj_get(row, "close")) control.close = id_list(v, where + ".close");
            if (auto* v = yyjson_obj_get(row, "open")) control.open = id_list(v, where + ".open");
            if (control.close.empty() && control.open.empty()) fail(where, "close or open must name a lane");
        } else if (kind == "clear_traffic") {
            control.kind = LiveControl::Kind::ClearTraffic;
        } else {
            fail("controls", "unknown kind " + kind);
        }
        std::size_t ki, kn;
        yyjson_val *key, *val;
        yyjson_obj_foreach(row, ki, kn, key, val) {
            if (!allowed.count(str(key))) fail(where, "unsupported " + str(key));
        }
        out.push_back(std::move(control));
    }
    return out;
}

namespace {

double desired_speed(const Scenario& scenario, const LiveOption& option) {
    double limit = 0;
    bool found = false;
    for (const auto& lane : option.lanes) {
        const auto it = scenario.posted_limits.find(lane);
        if (it == scenario.posted_limits.end()) continue;
        limit = found ? std::min(limit, it->second) : it->second;
        found = true;
    }
    return found ? limit : option.desired_mps;
}

// A routed request for (stream, option, type), or null when the type has no route there (the exporter's "no route for that type").
std::shared_ptr<const ArrivalRequest> template_for(LiveState& live, const Scenario& scenario, std::size_t stream, std::size_t option, const std::string& type) {
    auto& cache = live.templates;
    const auto key = std::make_tuple(stream, option, type);
    if (const auto it = cache.find(key); it != cache.end()) return it->second;
    const LiveOption& spec = scenario.live.streams[stream].options[option];
    std::shared_ptr<const ArrivalRequest> result;
    try {
        const VehicleProfile* profile = find_corridor_profile(type);
        if (!profile) throw std::runtime_error("type");
        ArrivalRequest req;
        req.id = "live-template";
        req.type = type;
        req.profile = *profile;
        req.cruise_mps = desired_speed(scenario, spec);
        req.tick = 1;
        req.start_lane_id = spec.start_lane_id;
        req.end_lane_id = spec.end_lane_id;
        if (!spec.destination_group_id.empty()) {
            const auto group = scenario.destination_group_by_id.find(spec.destination_group_id);
            if (group == scenario.destination_group_by_id.end() ||
                std::find(group->second->lanes.begin(), group->second->lanes.end(), req.end_lane_id) == group->second->lanes.end()) {
                throw std::runtime_error("destination group");
            }
            req.destination_group = group->second;
        }
        resolve_arrival_route(scenario, req, {});
        result = std::make_shared<const ArrivalRequest>(std::move(req));
    } catch (const std::runtime_error&) {
        result = nullptr;
    }
    cache.emplace(key, result);
    return result;
}

// Draws the future arrivals from `tick` on, one renewal process per stream: a gap of min_headway_s plus an exponential gap of mean
// 1 / rate (the exporter's process, sandbox-package.mjs buildArrivals), then a vehicle type by weight, then one of the routes that type can use.
void rebuild(LiveState& live, Scenario& scenario, int64_t tick) {
    const LiveConfig& config = scenario.live;
    live.rebuilds += 1;
    live.rows.clear();
    live.next = 0;
    std::vector<std::pair<std::string, double>> weights(live.weights.begin(), live.weights.end());  // sorted by type name
    double total = 0;
    for (const auto& item : weights) total += item.second;
    for (std::size_t s = 0; s < config.streams.size(); ++s) {
        const LiveStream& stream = config.streams[s];
        const auto rate_it = live.rates.find(stream.id);
        const double rate = (rate_it == live.rates.end() ? stream.rate_vph : rate_it->second) / 3600.0;
        if (!(rate > 0)) continue;
        Draw draw(static_cast<uint64_t>(config.seed), static_cast<uint64_t>(live.rebuilds), s);
        double t = static_cast<double>(tick - 1) * scenario.dt;
        std::size_t serial = 0;
        while (true) {
            t += stream.min_headway_s - std::log(1.0 - draw.next()) / rate;
            const int64_t at = std::max<int64_t>(tick, std::llround(t / scenario.dt));
            if (at > scenario.duration_ticks) break;
            double x = draw.next() * total;
            std::string type = weights.back().first;
            for (const auto& [name, weight] : weights) {
                if (weight <= 0) continue;
                if (x < weight) { type = name; break; }
                x -= weight;
            }
            std::vector<std::size_t> usable;
            for (std::size_t o = 0; o < stream.options.size(); ++o) if (template_for(live, scenario, s, o, type)) usable.push_back(o);
            if (usable.empty()) continue;
            const std::size_t pick = std::min(usable.size() - 1, static_cast<std::size_t>(std::floor(draw.next() * static_cast<double>(usable.size()))));
            serial += 1;
            live.rows.push_back({at, s, usable[pick], serial, type});
        }
    }
    std::stable_sort(live.rows.begin(), live.rows.end(), [](const LiveRow& a, const LiveRow& b) {
        return a.tick != b.tick ? a.tick < b.tick : a.stream != b.stream ? a.stream < b.stream : a.serial < b.serial; });
}

void apply_signals(Scenario& scenario, int64_t tick, const std::map<std::string, LiveProgram>& programs) {
    for (const auto& [group, program] : programs) {
        const bool known = scenario.signal_intervals.count(group) ||
            std::any_of(scenario.signal_groups.begin(), scenario.signal_groups.end(), [&](const SignalGroup& g) { return g.id == group; });
        if (!known || scenario.signal_cycles.count(group)) throw std::runtime_error("controls.signals: unknown or cycle-driven signal group " + group);
        double total = 0;
        for (const auto& step : program.cycle) total += step.second;
        auto& rows = scenario.signal_intervals[group];
        rows.erase(std::remove_if(rows.begin(), rows.end(), [&](const SignalInterval& r) { return r.tick >= tick; }), rows.end());
        if (!rows.empty() && rows.back().until_tick > tick) rows.back().until_tick = tick;
        const auto state_at = [&](int64_t t) -> const std::string& {
            double u = std::fmod(static_cast<double>(t - tick) * scenario.dt + program.offset_s + 1e-9, total);
            if (u < 0) u += total;
            for (const auto& [state, length] : program.cycle) {
                if (u < length) return state;
                u -= length;
            }
            return program.cycle.back().first;
        };
        const int64_t last = scenario.duration_ticks + 1;
        int64_t from = tick;
        const std::string* state = &state_at(tick);
        for (int64_t t = tick + 1; t <= last; ++t) {
            const std::string* next = t == last ? nullptr : &state_at(t);
            if (next == nullptr || *next != *state) {
                rows.push_back({group, from, t, *state, "live-control"});
                from = t;
                state = next;
            }
        }
    }
}

void apply_weather(Scenario& scenario, int64_t tick, const std::string& ambient_json) {
    const std::string config = "{\"ambient\":[{\"tick\":" + std::to_string(tick) + ",\"until_tick\":" +
        std::to_string(scenario.duration_ticks + 1) + "," + ambient_json.substr(1) + "]}";
    Weather parsed = parse_weather_json(config);
    auto& periods = scenario.weather.periods;
    std::vector<AmbientWeatherPeriod> kept;
    for (auto& period : periods) {
        if (period.tick >= tick) continue;
        period.until_tick = std::min(period.until_tick, tick);
        kept.push_back(std::move(period));
    }
    kept.push_back(std::move(parsed.periods.front()));
    periods = std::move(kept);
    scenario.has_weather = true;
}

}  // namespace

void LiveControls::apply(World& world, int64_t tick, const std::vector<LiveControl>& controls, std::vector<WorldEvent>& events) {
    // The CLI loads the package into a non-const Scenario and only the live-controls path edits it (see cli/main.cpp).
    if (world.replay_merge_plan_) throw std::logic_error("controls: live controls must not run on a lookahead fork");
    Scenario& scenario = const_cast<Scenario&>(*world.scenario_);
    if (!scenario.live.present) throw std::runtime_error("controls: closed_loop.live_controls is off");
    LiveState& live = world.live_;
    if (!live.active) {
        for (const auto& stream : scenario.live.streams) live.rates[stream.id] = stream.rate_vph;
        live.weights = scenario.live.weights;
    }
    bool arrivals = false;
    static const char* const kNames[] = {"demand", "weather", "signals", "speed_limits", "lane_types", "clear_traffic", "lane_closures"};
    for (const auto& control : controls) {
        WorldEvent noted;  // one event per applied control, so a log shows each ran exactly once
        noted.type = "live_control";
        noted.reason = kNames[static_cast<int>(control.kind)];
        events.push_back(std::move(noted));
        switch (control.kind) {
        case LiveControl::Kind::Demand:
            for (const auto& [id, rate] : control.rates) {
                if (!live.rates.count(id)) throw std::runtime_error("controls.demand: unknown stream " + id);
                live.rates[id] = rate;
            }
            if (!control.weights.empty()) {
                live.weights.clear();
                for (const auto& type : kTypes) {
                    const auto it = control.weights.find(type);
                    live.weights[type] = it == control.weights.end() ? 0.0 : it->second;
                }
            }
            arrivals = true;
            break;
        case LiveControl::Kind::Weather:
            apply_weather(scenario, tick, control.ambient_json);
            break;
        case LiveControl::Kind::Signals:
            apply_signals(scenario, tick, control.programs);
            break;
        case LiveControl::Kind::SpeedLimits:
            if (!scenario.lane_class_limits.empty()) throw std::runtime_error("controls.speed_limits: class speed limits are not supported");
            for (const auto& [lane, limit] : control.limits) {
                if (!scenario.network.has_lane(lane)) throw std::runtime_error("controls.speed_limits: unknown lane " + lane);
                scenario.posted_limits[lane] = limit;
            }
            arrivals = true;  // the desired speed of later arrivals follows the limit
            break;
        case LiveControl::Kind::LaneTypes:
            for (const auto& [lane, types] : control.types) {
                if (!scenario.network.has_lane(lane)) throw std::runtime_error("controls.lane_types: unknown lane " + lane);
                scenario.network.set_lane_types(lane, std::unordered_set<std::string>(types.begin(), types.end()));
            }
            live.templates.clear();
            arrivals = true;
            break;
        case LiveControl::Kind::LaneClosures: {
            // The step that produces frame `tick` reads closures with `from <= tick - 1 < until` (world.cpp).
            auto& rows = scenario.lane_closures;
            const auto active = [&](const std::string& lane) {
                return std::any_of(rows.begin(), rows.end(), [&](const LaneClosure& r) { return r.lane == lane && r.tick < tick && tick - 1 < r.until_tick; });
            };
            for (const auto& lane : control.open) {
                if (!active(lane)) throw std::runtime_error("controls.lane_closures: lane is not closed " + lane);
                for (auto& row : rows) if (row.lane == lane && row.until_tick > tick - 1) row.until_tick = tick - 1;
            }
            for (const auto& lane : control.close) {
                if (!scenario.network.has_lane(lane)) throw std::runtime_error("controls.lane_closures: unknown lane " + lane);
                if (active(lane)) throw std::runtime_error("controls.lane_closures: lane is already closed " + lane);
                LaneClosure closure;
                closure.lane = lane;
                closure.tick = tick - 1;
                closure.until_tick = scenario.duration_ticks + 1;
                rows.push_back(std::move(closure));
            }
            break;
        }
        case LiveControl::Kind::ClearTraffic: {
            std::unordered_set<std::string> owned;
            for (const auto& actor : world.physics_actors_) owned.insert(actor.id);
            std::vector<std::string> ids;
            for (const auto& agent : world.agents_) if (!owned.count(agent.id)) ids.push_back(agent.id);
            if (!ids.empty()) world.retire(ids, events);
            break;
        }
        }
    }
    if (arrivals) {
        if (!live.active) {
            live.active = true;
            world.cursor_ = scenario.requests.size();  // the package's remaining arrivals give way to the live process
        }
        rebuild(live, scenario, tick);
    }
}

void LiveControls::release(World& world, int64_t tick, std::vector<WorldEvent>& events) {
    LiveState& live = world.live_;
    const Scenario& scenario = *world.scenario_;
    while (live.next < live.rows.size() && live.rows[live.next].tick <= tick) {
        const LiveRow row = live.rows[live.next++];
        const auto base = template_for(live, scenario, row.stream, row.option, row.type);
        if (!base) continue;
        ArrivalRequest request = *base;
        request.id = "live" + std::to_string(live.rebuilds) + "-" + scenario.live.streams[row.stream].prefix + "-" + serial_text(row.serial);
        request.tick = tick;
        request.cruise_mps = desired_speed(scenario, scenario.live.streams[row.stream].options[row.option]);
        world.reserved_ids_.insert(request.id);
        world.dynamic_requests_.push_back(std::move(request));
        world.queue_arrival(world.dynamic_requests_.back(), events);
    }
}

}  // namespace junction::world
