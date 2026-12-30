#include "place_open.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <fstream>
#include <map>
#include <optional>
#include <set>
#include <sstream>

#include "js_math.h"
#include "meso/sha256.h"

namespace junction::map::place {

const Value& at(const Value& object, std::string_view key) {
    const Value* value = object.object.find(key);
    if (!value) throw Refused("the stored place has no " + std::string(key));
    return *value;
}
bool truthy(const Value* value) {
    if (!value) return false;
    switch (value->kind) {
    case Value::Kind::Undefined:
    case Value::Kind::Null: return false;
    case Value::Kind::Boolean: return value->boolean;
    case Value::Kind::Number: return value->number != 0 && !std::isnan(value->number);
    case Value::Kind::String: return !value->string.empty();
    default: return true;
    }
}
std::string text_of(double value) { return std::isfinite(value) ? js::number_text(value) : "null"; }
std::string indented(std::string text, int depth) {
    std::string out;
    const std::string more(static_cast<std::size_t>(2 * depth), ' ');
    for (const char c : text) {
        out += c;
        if (c == '\n') out += more;
    }
    return out;
}

namespace {

using js::quoted;
constexpr const char* FORMAT = "junction-place-kit-v1";
constexpr double STEP_HZ = 10;
constexpr double LARGEST = 9007199254740991; // Number.MAX_SAFE_INTEGER

std::uint32_t mul(std::uint32_t a, std::uint32_t b) { return a * b; }
std::uint32_t next_random(std::uint32_t& state) { // mulberry32
    state += 0x6D2B79F5u;
    std::uint32_t t = mul(state ^ state >> 15, 1 | state);
    t ^= t + mul(t ^ t >> 7, 61 | t);
    return t ^ t >> 14;
}
std::uint32_t fnv(std::string_view text) { // FNV-1a by code points
    std::uint32_t value = 2166136261u;
    for (std::size_t i = 0; i < text.size();) {
        const auto lead = static_cast<unsigned char>(text[i++]);
        std::uint32_t point = lead < 0x80 ? lead : lead < 0xE0 ? lead & 0x1F : lead < 0xF0 ? lead & 0x0F : lead & 0x07;
        while (i < text.size() && (static_cast<unsigned char>(text[i]) & 0xC0) == 0x80) point = point << 6 | (static_cast<unsigned char>(text[i++]) & 0x3F);
        value = mul(value ^ point, 16777619u);
    }
    return value;
}
class Random {
public:
    explicit Random(std::uint32_t state) : state_(state) {}
    explicit Random(const std::string& name) : state_(fnv(name)) {}
    double operator()() { return next_random(state_) / 4294967296.0; }
private:
    std::uint32_t state_;
};
// `weighted` of site-demand.mjs: the place of the row drawn; `sum` is that of the weights, added up in their order.
template <typename Weight>
std::size_t weighted(Random& random, std::size_t count, double sum, const Weight& weight) {
    double left = random() * sum;
    for (std::size_t i = 0; i < count; ++i) if ((left -= weight(i)) < 0) return i;
    return count - 1;
}
std::size_t one_of(Random& random, std::size_t count) { return weighted(random, count, static_cast<double>(count), [](std::size_t) { return 1.0; }); }

std::string listed(const std::vector<std::string>& names) {
    std::string out;
    for (const std::string& name : names) out += (out.empty() ? "" : ", ") + name;
    return out;
}
std::vector<std::string> strings(const Value& value) {
    std::vector<std::string> out;
    for (const Value& item : value.array) out.push_back(item.string);
    return out;
}

struct Arrival {
    double tick;
    const char* type;
    const Value* lanes; // the ids of its way
    double desired;
    const std::vector<int>* moves = nullptr; // the stored movements of that way
    std::string id, variant;
};

// ---- the ways of the driven car: createLaneNetwork (research/road-map.mjs) and chooseRoute (port/place.mjs)

class Network {
public:
    explicit Network(const Value& in) : car_length_(at(in, "car_length_m").number), signals_(at(in, "signals").boolean) {
        for (const Value& row : at(in, "lanes").array) {
            const auto& cell = row.array;
            Lane lane{cell[0].string, cell[1].number != 0, cell[2].number, cell[3].string, cell[4].number != 0, number(cell[5]), number(cell[6]), {}, {}};
            for (const Value& to : cell[7].array) lane.next.push_back(static_cast<int>(to.number));
            for (const Value& joined : cell[8].array) lane.joined.push_back(joined.number != 0);
            at_[lane.id] = static_cast<int>(lanes_.size());
            lanes_.push_back(std::move(lane));
        }
        for (const std::string& id : strings(at(in, "entries"))) entries_.push_back(at_.at(id));
        for (const std::string& id : strings(at(in, "exits"))) exits_.push_back(at_.at(id));
        starts_.resize(lanes_.size());
        for (const Value& row : at(in, "rules").array) {
            Rule rule{at(row, "kind").string, {}};
            for (const Value& group : at(row, "groups").array) {
                rule.groups.emplace_back();
                for (const Value& lane : group.array) rule.groups.back().insert(static_cast<int>(lane.number));
            }
            for (const int lane : rule.groups.at(0)) starts_[static_cast<std::size_t>(lane)].push_back(static_cast<int>(rules_.size()));
            rules_.push_back(std::move(rule));
        }
    }

    struct Drive { int start, end; std::vector<int> path; bool found; };

    Drive choose(const std::optional<std::string>& entry, const std::optional<std::string>& exit) const {
        const auto known = [&](const std::optional<std::string>& id) { const auto found = id ? at_.find(*id) : at_.end(); return found == at_.end() ? -1 : found->second; };
        const int from = known(entry), to = known(exit);
        if (from >= 0 && std::find(entries_.begin(), entries_.end(), from) == entries_.end()) {
            const std::string why = unusable(from);
            if (!why.empty()) throw Refused("entry " + *entry + " cannot be driven from: " + why + "; entries: " + listed(names(entries_)));
        }
        if (entry && from < 0) throw Refused(unknown("entry", *entry));
        if (exit && to < 0) throw Refused(unknown("exit", *exit));
        std::optional<Drive> best;
        bool best_crosses = false;
        double best_length = 0;
        const auto starts = entry ? std::vector<int>{from} : entries_, ends = exit ? std::vector<int>{to} : exits_;
        std::map<int, Search> searches;
        for (const bool same_way : {false, true}) {
            if (best) break;
            for (const int start : starts) {
                for (const int end : ends) {
                    if (start == end || (!same_way && (!entry || !exit) && lane(start).way == lane(end).way)) continue;
                    auto search = searches.find(start);
                    if (search == searches.end()) search = searches.emplace(start, search_from(start, -1)).first;
                    auto path = search->second.to(end);
                    if (path.empty()) continue;
                    bool crosses = false;
                    double length = 0;
                    for (std::size_t i = 0; i < path.size(); ++i) {
                        if (i) {
                            const Lane& before = lane(path[i - 1]);
                            for (std::size_t k = 0; k < before.next.size(); ++k) if (before.next[k] == path[i] && before.joined[k]) crosses = true;
                        }
                        length += lane(path[i]).length;
                    }
                    if (!best || crosses > best_crosses || (crosses == best_crosses && length > best_length)) {
                        best = Drive{start, end, std::move(path), true};
                        best_crosses = crosses;
                        best_length = length;
                    }
                }
            }
        }
        if (best) return *best;
        // The core decides whether the two are joined by a lane change.
        if (entry && exit) return {from, to, {from, to}, false};
        std::vector<int> reachable = entries_;
        if (entry) {
            const Search search = search_from(from, -1);
            reachable.clear();
            for (const int id : exits_) if (!search.to(id).empty()) reachable.push_back(id);
        }
        throw Refused("no car route for entry " + entry.value_or("(any)") + " and exit " + exit.value_or("(any)") + "; " +
            (entry ? "exits reachable from " + *entry + ": " : "entries: ") + listed(names(reachable)));
    }

    // Whether `end` is still reached from `start` when the lane `without` may not be driven again.
    bool reaches(int start, int end, int without) const { return !search_from(start, without).to(end).empty(); }

    double desired(const std::vector<int>& path) const { // routeDesiredMps
        const bool freeway = std::any_of(path.begin(), path.end(), [&](int id) { return lane(id).freeway; });
        double speed = freeway ? -js::INF : 13.89;
        for (const int id : path) speed = freeway ? js::max(speed, lane(id).limit) : js::min(speed, std::isnan(lane(id).speed) ? 11.11 : lane(id).speed);
        return speed;
    }
    const std::string& id(int index) const { return lane(index).id; }

private:
    struct Lane { std::string id; bool car; double length; std::string way; bool freeway; double limit, speed; std::vector<int> next; std::vector<bool> joined; };
    struct Rule { std::string kind; std::vector<std::set<int>> groups; };
    using Active = std::vector<std::pair<int, std::size_t>>; // a rule, and how many of its groups have been driven
    struct Entry { int lane; Active active; int parent; };
    struct Search {
        std::vector<Entry> queue;
        std::map<int, int> found; // lane -> the first entry that reached it
        std::vector<int> to(int end) const {
            std::vector<int> path;
            const auto first = found.find(end);
            for (int entry = first == found.end() ? -1 : first->second; entry >= 0; entry = queue[static_cast<std::size_t>(entry)].parent) path.push_back(queue[static_cast<std::size_t>(entry)].lane);
            std::reverse(path.begin(), path.end());
            return path;
        }
    };

    static double number(const Value& value) { return value.kind == Value::Kind::Number ? value.number : js::NOT_A_NUMBER; }
    const Lane& lane(int index) const { return lanes_[static_cast<std::size_t>(index)]; }
    std::vector<std::string> names(const std::vector<int>& ids) const { std::vector<std::string> out; for (const int i : ids) out.push_back(id(i)); return out; }
    std::string unknown(const std::string& name, const std::string& id) const {
        return name + " " + id + " is not a lane of this place; entries: " + listed(names(entries_)) + "; exits: " + listed(names(exits_));
    }
    std::string unusable(int index) const {
        if (signals_ && lane(index).length < car_length_) return "it is shorter than the car";
        const Search search = search_from(index, -1);
        return std::any_of(exits_.begin(), exits_.end(), [&](int end) { return end != index && !search.to(end).empty(); }) ? "" : "no road out can be reached from it";
    }

    std::optional<Active> advance(const Active& active, int lane) const {
        Active next;
        for (const auto& [index, count] : active) {
            const Rule& rule = rules_[static_cast<std::size_t>(index)];
            const bool matches = rule.groups.at(count).count(lane) != 0;
            if ((rule.kind == "only" && !matches) || (rule.kind == "no" && matches && count == rule.groups.size() - 1)) return std::nullopt;
            if (matches && count + 1 < rule.groups.size()) next.emplace_back(index, count + 1);
        }
        for (const int rule : starts_[static_cast<std::size_t>(lane)]) next.emplace_back(rule, 1);
        return next;
    }
    Search search_from(int start, int without) const {
        Search out;
        if (!lane(start).car) return out;
        std::set<std::pair<int, Active>> seen;
        out.queue.push_back({start, *advance({}, start), -1});
        seen.insert({start, out.queue[0].active});
        for (std::size_t index = 0; index < out.queue.size(); ++index) {
            const int here = out.queue[index].lane;
            out.found.try_emplace(here, static_cast<int>(index));
            for (const int next : lane(here).next) {
                if (next == without || !lane(next).car) continue;
                auto active = advance(out.queue[index].active, next);
                if (!active || !seen.insert({next, *active}).second) continue;
                out.queue.push_back({next, std::move(*active), static_cast<int>(index)});
            }
        }
        return out;
    }

    double car_length_;
    bool signals_;
    std::vector<Lane> lanes_;
    std::unordered_map<std::string, int> at_;
    std::vector<int> entries_, exits_;
    std::vector<Rule> rules_;
    std::vector<std::vector<int>> starts_;
};

// ---- the traffic

// drawDemand (research/site-demand.mjs)
std::vector<Arrival> draw_demand(const Value& demand, const std::vector<std::array<std::vector<int>, 2>>& moves, const std::string& seed, double ticks) {
    std::vector<Arrival> out;
    const auto& routes = at(demand, "routes").array;
    for (const Value& entry : at(demand, "entries").array) {
        const std::string& key = at(entry, "key").string;
        const double vph = at(entry, "vph").number, percent = at(entry, "percent").number;
        const auto& choices = at(entry, "choices").array;
        const auto& open = at(entry, "open").array;
        std::vector<double> weights;
        double sum = 0, open_sum = 0;
        for (const Value& choice : choices) { weights.push_back(at(choice, "weight").number); sum += weights.back(); }
        for (const Value& row : open) open_sum += row.array[1].number;
        Random random(seed + ":" + key), again(seed + ":ban:" + key);
        for (double seconds = 0;;) {
            seconds -= js::log(1 - random()) * 3600 / vph;
            const double tick = js::max(1, std::ceil(seconds * 10));
            if (tick > ticks) break;
            const Value* choice = &choices[weighted(random, choices.size(), sum, [&](std::size_t i) { return weights[i]; })];
            if (at(*choice, "barred").boolean) {
                choice = &choices[static_cast<std::size_t>(open[weighted(again, open.size(), open_sum, [&](std::size_t i) { return open[i].array[1].number; })].array[0].number)];
            }
            const auto& starts = at(*choice, "starts").array;
            const auto& ways = starts[one_of(random, starts.size())].array;
            const auto number = static_cast<std::size_t>(ways[one_of(random, ways.size())].number);
            const Value& route = routes[number];
            const Value& motorcycle = at(route, "motorcycle");
            const bool rider = random() * 100 < percent && truthy(&motorcycle);
            out.push_back({tick, rider ? "motorcycle" : "car", rider ? &motorcycle : &at(route, "car"), at(route, "desired_mps").number, &moves[number][rider], {}, {}});
        }
    }
    std::stable_sort(out.begin(), out.end(), [](const Arrival& a, const Arrival& b) { return a.tick < b.tick; });
    return out;
}

// bodyVariant (research/vehicle-bodies.mjs)
std::string body_variant(const Value& shares, const std::string& type, const std::string& id) {
    const Value* fits = shares.object.find(type);
    if (!fits) return {};
    double sum = 0;
    for (const Value& row : fits->array) sum += row.array[1].number;
    double left = static_cast<double>(fnv("body:" + id) % 1000) / 1000 * sum;
    for (const Value& row : fits->array) if ((left -= row.array[1].number) < 0) return row.array[0].string;
    return fits->array.back().array[0].string;
}

std::string arrival_text(const Arrival& row, bool moving) {
    std::string out = "  {\n    \"id\": " + quoted(row.id) + ",\n    \"tick\": " + text_of(row.tick) + ",\n    \"type\": \"" + row.type + "\",\n    \"start_lane_id\": " +
        quoted(row.lanes->array.front().string) + ",\n    \"end_lane_id\": " + quoted(row.lanes->array.back().string) + ",\n    \"desired_mps\": " + text_of(row.desired);
    if (moving) out += ",\n    \"entry_speed_mps\": " + text_of(row.desired);
    out += ",\n    \"route_lane_ids\": [";
    for (const Value& id : row.lanes->array) out += (out.back() == '[' ? "\n      " : ",\n      ") + quoted(id.string);
    out += "\n    ]";
    if (!row.variant.empty()) out += ",\n    \"variant\": " + quoted(row.variant);
    return out + "\n  }";
}

// siteWalkerTrips (research/site-walkers.mjs)
std::string walker_trips(const Value& in, double seed, double ticks) {
    struct Terminal { const Value *id; std::string part; double x, y; };
    std::vector<Terminal> all;
    for (const Value& row : at(in, "terminals").array) all.push_back({&row.array[0], js::stringify(row.array[1]), row.array[2].array[0].number, row.array[2].array[1].number});
    std::map<std::string, std::vector<const Terminal*>> parts;
    for (const Terminal& row : all) parts[row.part].push_back(&row);
    const auto others = [&](const Terminal& from) {
        std::vector<const Terminal*> out;
        for (const Terminal* to : parts[from.part]) if (js::hypot(to->x - from.x, to->y - from.y) >= 15) out.push_back(to); // MIN_TRIP_M
        return out;
    };
    std::vector<const Terminal*> starts;
    for (const Terminal& row : all) if (!others(row).empty()) starts.push_back(&row);
    const double count = starts.empty() ? 0 : js::round(at(in, "rate").number * at(in, "scale").number * ticks / STEP_HZ / 3600);
    Random random(static_cast<std::uint32_t>(js::to_int32(seed)) ^ 0x9e3779b9u);
    struct Trip { double tick, speed; const Terminal *from, *to; };
    std::vector<Trip> trips;
    const auto pick = [&](const std::vector<const Terminal*>& rows) { return rows[static_cast<std::size_t>(std::floor(random() * static_cast<double>(rows.size())))]; };
    const auto& speed = at(in, "speed").array;
    for (double i = 0; i < count; ++i) {
        const Terminal* from = pick(starts);
        const Terminal* to = pick(others(*from));
        const double tick = 1 + std::floor(random() * ticks);
        trips.push_back({tick, js::round((speed[0].number + speed[1].number * random()) * 1000) / 1000, from, to});
    }
    std::stable_sort(trips.begin(), trips.end(), [](const Trip& a, const Trip& b) { return a.tick < b.tick; });
    std::string out = "[";
    for (std::size_t i = 0; i < trips.size(); ++i) {
        out += std::string(i ? "," : "") + "\n  {\n    \"id\": \"walker-" + std::to_string(i + 1) + "\",\n    \"tick\": " + text_of(trips[i].tick) + ",\n    \"origin_node_id\": " + js::stringify(*trips[i].from->id) +
            ",\n    \"destination_node_id\": " + js::stringify(*trips[i].to->id) + ",\n    \"speed_mps\": " + text_of(trips[i].speed) + "\n  }";
    }
    return out + (trips.empty() ? "]\n" : "\n]\n");
}

const Value* named(const Value& spec, std::string_view key) {
    const Value* value = spec.object.find(key);
    return value && value->kind != Value::Kind::Undefined ? value : nullptr;
}
std::optional<std::string> lane_name(const Value& spec, std::string_view key) {
    const Value* value = named(spec, key);
    if (!value) return std::nullopt;
    return value->kind == Value::Kind::String ? value->string : js::stringify(*value);
}

} // namespace

// ---- the stored place

Kit::Kit(std::string bytes) : bytes_(std::move(bytes)) {
    const std::size_t line = bytes_.find('\n'), space = bytes_.find(' ');
    if (line == std::string::npos || space > line || bytes_.compare(0, space, FORMAT) != 0) {
        throw Refused("it is not a stored place of this version (" + std::string(FORMAT) + ")");
    }
    const std::string hash = bytes_.substr(space + 1, line - space - 1);
    bytes_.erase(0, line + 1);
    if (meso::sha256_hex(bytes_) != hash) throw Refused("it is damaged or not whole");
    const std::size_t end = bytes_.find('\n');
    if (end == std::string::npos) throw Refused("it is not whole");
    head_ = js::parse(std::string_view(bytes_).substr(0, end));
    texts_from_ = end + 1;
}

std::string_view Kit::text(const Value& name) const {
    const auto& place = at(at(head_, "texts"), name.string).array;
    return std::string_view(bytes_).substr(texts_from_ + static_cast<std::size_t>(place[0].number), static_cast<std::size_t>(place[1].number));
}

void Kit::require_current(const std::string& root) const {
    std::vector<std::string> changed;
    for (const auto& [name, hash] : at(head_, "program").object.rows()) {
        std::ifstream file(root + "/" + name, std::ios::binary);
        std::string own;
        if (file) { std::ostringstream all; all << file.rdbuf(); own = meso::sha256_hex(all.str()); }
        if (own != hash.string) changed.push_back(name); // null, that is "", where there was no such file
    }
    if (changed.empty()) return;
    const std::size_t more = changed.size() > 3 ? changed.size() - 3 : 0;
    changed.resize(changed.size() - more);
    throw Refused("it is old: made by another version of the program or of the place (" + listed(changed) + (more ? " and " + std::to_string(more) + " more" : "") + " not the same under " + root + ")");
}

std::string make_command(const std::string& path, const Value& spec) {
    Value place = Value::new_object();
    static const std::set<std::string> chosen{"seed", "entry", "exit", "entry_time_s", "signal_timing", "visibility", "ground_truth", "range_sensors"};
    for (const auto& [key, value] : spec.object.rows()) if (!chosen.count(key)) place.object.set(key, value);
    return "node port/place-kit.mjs '" + js::stringify(place) + "' " + path;
}

void Kit::require_place(const Value& spec) const {
    if (spec.kind != Value::Kind::Object) throw Refused("place must be an object");
    const auto fields = strings(at(head_, "fields"));
    for (const auto& [key, value] : spec.object.rows()) if (std::find(fields.begin(), fields.end(), key) == fields.end()) throw Refused("unknown place field " + key);
    const Value &defaults = at(head_, "defaults"), &held = at(head_, "place");
    for (const char* key : {"id", "area", "traffic", "pedestrians", "duration_s"}) {
        const auto told = [&](const Value& row) { const Value* value = named(row, key); if (!value) value = named(defaults, key); return value ? js::stringify(*value) : std::string("nothing"); };
        if (told(spec) != told(held)) throw Refused(std::string("it holds ") + key + " " + told(held) + ", not " + told(spec));
    }
}

std::vector<std::pair<std::string, std::string>> Kit::open(const Value& spec) const {
    require_place(spec);
    const Value &defaults = at(head_, "defaults"), &held = at(head_, "place");
    const Value* seeded = named(spec, "seed");
    if (!seeded) seeded = &at(defaults, "seed");
    const double seed = seeded->number;
    if (seeded->kind != Value::Kind::Number || seed < 0 || seed > LARGEST || std::floor(seed) != seed) {
        throw Refused("place.seed must be a whole number >= 0, got " + (seeded->kind == Value::Kind::String ? seeded->string : js::stringify(*seeded)));
    }
    const std::string seed_text = js::number_text(seed);

    // The traffic: createApproximateSiteScenario (research/site-scenario.mjs), what of it the seed decides.
    const Value* demand = head_.object.find("demand");
    const Value* trips = head_.object.find("trips");
    std::vector<Arrival> arrivals;
    double duration = 0, count = 0;
    std::optional<double> configured;
    std::vector<const Value*> routes;
    std::vector<double> flows; // PCU an hour of each stored movement
    if (demand) {
        duration = at(head_, "duration_ticks").number;
        std::unordered_map<std::string, int> moves;
        for (const Value& row : at(at(head_, "signals"), "movements").array) moves.emplace(row.array[0].string, static_cast<int>(moves.size()));
        std::vector<std::array<std::vector<int>, 2>> ways;
        for (const Value& route : at(*demand, "routes").array) {
            ways.emplace_back();
            for (const int type : {0, 1}) {
                const auto& ids = at(route, type ? "motorcycle" : "car").array;
                for (std::size_t i = 1; i < ids.size(); ++i) {
                    const auto found = moves.find("join:" + ids[i - 1].string + ">" + ids[i].string);
                    if (found != moves.end()) ways.back()[static_cast<std::size_t>(type)].push_back(found->second);
                }
            }
        }
        arrivals = draw_demand(*demand, ways, seed_text, duration);
        count = static_cast<double>(arrivals.size());
        flows.assign(moves.size(), 0); // signalsFor
        const double motorcycle = at(at(at(head_, "signals"), "figures"), "motorcycle_pcu").number;
        for (const Arrival& row : arrivals) for (const int move : *row.moves) {
            flows[static_cast<std::size_t>(move)] += (row.type[0] == 'm' ? motorcycle : 1) * 3600 * STEP_HZ / duration;
        }
        for (Arrival& row : arrivals) row.moves = nullptr; // the ways end with this block
    } else {
        // trafficForPlan: a batch of trips
        const auto& candidates = at(*trips, "routes").array;
        count = at(*trips, "trips").number;
        const auto& spacing = at(*trips, "spacing").array;
        const auto offset = static_cast<std::size_t>(std::fmod(seed, static_cast<double>(candidates.size())));
        for (std::size_t i = 0; i < candidates.size() && static_cast<double>(i) < count; ++i) routes.push_back(&candidates[(i + offset) % candidates.size()]);
        const Value* percent = trips->object.find("motorcycle_percent");
        auto rng = static_cast<std::uint32_t>(std::fmod(seed, 4294967296.0));
        double tick = 10;
        for (std::size_t i = 0; static_cast<double>(i) < count; ++i) {
            rng = mul(rng, 1664525u) + 1013904223u;
            tick += spacing[0].number + static_cast<double>(rng % static_cast<std::uint32_t>(spacing[1].number));
            const Value& route = *routes[i % routes.size()];
            const bool rider = percent ? static_cast<double>(rng >> 16) * 100 < percent->number * 65536 : (rng >> 16) % 3 == 2;
            const char* type = at(route, "motorcycle_allowed").boolean && rider ? "motorcycle" : "car";
            arrivals.push_back({tick, type, &at(at(route, "lane_ids_by_type"), type), at(route, "desired_mps").number, nullptr, {}, {}});
        }
        const double drain = at(*trips, "drain").number;
        if (const Value* seconds = named(held, "duration_s")) configured = seconds->number * STEP_HZ;
        else if (at(*trips, "region").boolean) configured = js::min(30 * 60 * STEP_HZ, tick + js::max(5 * 60 * STEP_HZ, drain));
        if (configured && *configured < tick) {
            throw Refused("Simulation duration must be at least " + text_of(std::ceil(tick / STEP_HZ)) + " seconds to include the demand and incident window");
        }
        duration = configured ? *configured : tick + js::max(1800, drain);
        if (duration > at(*trips, "longest").number) throw Refused("the run is longer than the stored place knows its timed turn rules for");
    }
    const Value& bodies = at(head_, "bodies");
    const bool physics = at(bodies, "physics").boolean;
    for (std::size_t i = 0; i < arrivals.size(); ++i) {
        arrivals[i].id = "site-trip-" + std::to_string(i + 1);
        if (physics) arrivals[i].variant = body_variant(at(bodies, "shares"), arrivals[i].type, arrivals[i].id);
    }
    std::optional<Signals> signals;
    if (demand) signals = make_signals(at(head_, "signals"), flows);

    // The driven car.
    const Value& limits = at(head_, "limits");
    const double step_s = at(limits, "step_s").number;
    const Value* entry_time = named(spec, "entry_time_s");
    if (!entry_time || entry_time->kind == Value::Kind::Null) entry_time = &at(head_, "entry_time_s");
    if (entry_time->kind != Value::Kind::Number || entry_time->number < 0) throw Refused("place.entry_time_s must be a number >= 0");
    const double entry_tick = js::max(1, js::round(entry_time->number / step_s));
    if (!(entry_tick < duration)) {
        throw Refused("place.entry_time_s " + text_of(entry_time->number) + " is not inside the run of " + text_of(duration * step_s) + " s");
    }
    const Network network(at(head_, "network"));
    const auto drive = network.choose(lane_name(spec, "entry"), lane_name(spec, "exit"));
    const std::string ego = at(head_, "ego").string, ego_variant = physics ? body_variant(at(bodies, "shares"), "car", ego) : "";
    const double desired = network.desired(drive.path);
    std::vector<const Value*> zones;
    for (const Value& zone : at(head_, "zones").array) {
        if (network.reaches(static_cast<int>(at(zone, "to").number), drive.end, static_cast<int>(at(zone, "from").number))) zones.push_back(&zone);
    }

    // map.json, and the same map as a reset tells it
    const auto zone_list = [&](const char* text_name, const char* before, const char* between) {
        std::string out;
        for (const Value* zone : zones) { out += out.empty() ? before : between; out += text(at(*zone, text_name)); }
        return out;
    };
    std::string map = "{", told = "{";
    const auto add = [&](const std::string& key, std::string_view value) { map += map.size() > 1 ? ",\n  " : "\n  "; map += quoted(key) + ": "; map += value; };
    const auto flowing = [&](const std::string& key) -> const Value& {
        if (!signals) throw Refused("the stored place does not hold the map's " + key);
        return key == "yield_rules" ? signals->yield_rules : key == "signal_groups" ? signals->signal_groups : signals->import_metadata;
    };
    bool rules_written = false;
    for (const Value& row : at(head_, "map").array) {
        const std::string& key = at(row, "key").string;
        if (const Value* stored = row.object.find("text")) { add(key, text(*stored)); continue; }
        if (key == "route_restrictions") { // packageMap: a rule by the clock, as long as the run
            Value rules = Value::new_array();
            for (Value rule : at(head_, "timed_rules").array) {
                if (rule.object.erase("timed")) {
                    Value within = Value::new_array();
                    for (Value span : at(rule, "active_ticks").array) {
                        if (at(span, "tick").number >= duration) continue;
                        span.object.set("until_tick", js::min(at(span, "until_tick").number, duration));
                        within.array.push_back(std::move(span));
                    }
                    if (within.array.empty()) continue;
                    rule.object.set("active_ticks", std::move(within));
                }
                rules.array.push_back(std::move(rule));
            }
            add(key, indented(js::stringify(rules, 2), 1));
            continue;
        }
        rules_written = rules_written || key == "yield_rules";
        add(key, indented(js::stringify(flowing(key), 2), 1));
    }
    if (signals && !rules_written && signals->yield_rules.kind != Value::Kind::Undefined) add("yield_rules", indented(js::stringify(signals->yield_rules, 2), 1));
    if (!zones.empty()) add("driven_lane_change_zones", "[\n    " + zone_list("text", "", ",\n    ") + "\n  ]");
    map += "\n}\n";
    const auto tell = [&](const std::string& key, std::string_view value) { if (told.size() > 1) told += ','; told += quoted(key) + ":"; told += value; };
    for (const Value& row : at(head_, "told").array) {
        const std::string& key = at(row, "key").string;
        if (const Value* stored = row.object.find("text")) tell(key, text(*stored));
        else if (key == "lane_change_zones") {
            if (!at(head_, "has_told_zones").boolean && zones.empty()) continue;
            const std::string own(text(at(head_, "told_zones")));
            tell(key, "[" + own + zone_list("told", own.empty() ? "" : ",", ",") + "]");
        } else if (signals && (key == "yield_rules" || key == "signal_groups")) {
            const Value& value = flowing(key);
            if (value.kind != Value::Kind::Undefined) tell(key, js::stringify(value));
        }
    }
    told += "}";

    std::string traffic = "[";
    const auto put_row = [&](const std::string& row) { traffic += (traffic.size() > 1 ? ",\n" : "\n") + row; };
    std::string own_row = "  {\n    \"id\": " + quoted(ego) + ",\n    \"tick\": " + text_of(entry_tick) + ",\n    \"type\": \"car\",\n    \"start_lane_id\": " + quoted(network.id(drive.start)) +
        ",\n    \"end_lane_id\": " + quoted(network.id(drive.end)) + ",\n    \"desired_mps\": " + text_of(desired) + (ego_variant.empty() ? "" : ",\n    \"variant\": " + quoted(ego_variant)) + "\n  }";
    bool entered = false;
    if (!at(head_, "empty").boolean) for (const Arrival& row : arrivals) {
        if (!entered && row.tick > entry_tick) { put_row(own_row); entered = true; }
        put_row(arrival_text(row, demand != nullptr));
    }
    if (!entered) put_row(own_row);
    traffic += "\n]\n";

    // The manifest, and the scenario's name in it: a hash of what the scenario is made of.
    Value manifest = at(head_, "manifest"), overrides = at(head_, "overrides");
    Value& generation = *manifest.object.find("generation");
    if (configured) for (Value* row : {&generation, &overrides}) if (row->object.find("duration_seconds")) row->object.set("duration_seconds", *configured / STEP_HZ);
    std::string key = "[";
    for (const Value& row : at(head_, "key").array) {
        if (key.size() > 1) key += ",";
        if (row.kind == Value::Kind::Array) key += row.array[0].string;
        else if (row.string == "seed") key += seed_text;
        else if (row.string == "trips") key += text_of(count);
        else if (row.string == "overrides") key += js::stringify(overrides);
        else {
            key += "{\"traffic_profile\":" + js::stringify(at(generation, "traffic_profile")) + ",\"routes\":[";
            for (std::size_t i = 0; i < routes.size(); ++i) key += (i ? "," : "") + js::stringify(at(*routes[i], "lane_ids_by_type"));
            key += "]}";
        }
    }
    manifest.object.set("scenario_id", "osm-" + meso::sha256_hex(key + "]").substr(0, 16));
    manifest.object.set("duration_ticks", duration);
    generation.object.set("seed", seed);
    generation.object.set("trips", count);
    if (trips) {
        Value rotated = Value::new_array();
        for (const Value* route : routes) rotated.array.push_back(*route);
        generation.object.set("routes", std::move(rotated));
    }
    Value& loop = *manifest.object.find("closed_loop");
    if (Value* wrecks = loop.object.find("wreck_clearance")) wrecks->object.set("seed", seed);
    if (physics) { // vehicleBodies
        std::vector<std::string> used;
        for (const Arrival& row : arrivals) if (!row.variant.empty()) used.push_back(row.variant);
        std::sort(used.begin(), used.end(), [](const std::string& a, const std::string& b) { return js::before(a, b); });
        used.erase(std::unique(used.begin(), used.end()), used.end());
        if (!ego_variant.empty()) used.push_back(ego_variant);
        Value& shapes = *loop.object.find("crash_physics")->object.find("vehicle_bodies");
        for (const std::string& variant : used) shapes.object.set(variant, at(at(bodies, "shapes"), variant));
    }
    std::string sensors;
    if (const Value* asked = named(spec, "range_sensors")) {
        if (asked->kind != Value::Kind::Array || asked->array.empty()) throw Refused("place.range_sensors must be a non-empty array");
        Value rows = Value::new_array();
        for (Value row : asked->array) {
            Value mount = Value::new_object();
            if (const Value* own = row.object.find("mount"); own && own->kind == Value::Kind::Object) mount = *own;
            mount.object.set("agent_id", ego);
            row.object.set("mount", std::move(mount));
            rows.array.push_back(std::move(row));
        }
        Value document = Value::new_object();
        document.object.set("sensors", std::move(rows));
        sensors = js::stringify(document, 2) + "\n";
        loop.object.set("range_sensors", "range_sensors.json");
    }

    std::vector<std::pair<std::string, std::string>> files;
    for (const Value& row : at(head_, "files").array) {
        const std::string& name = row.string;
        if (name == "map.json") files.emplace_back(name, std::move(map));
        else if (name == "arrivals.json") files.emplace_back(name, std::move(traffic));
        else if (name == "signals.json") files.emplace_back(name, signals ? std::move(signals->cycles) : std::string(text(at(head_, "signals_text"))));
        else if (name == "pedestrians.json") files.emplace_back(name, walker_trips(at(head_, "walkers"), seed, duration));
        else if (name == "manifest.json") {
            if (!sensors.empty()) files.emplace_back("range_sensors.json", std::move(sensors));
            files.emplace_back(name, js::stringify(manifest, 2) + "\n");
        } else throw Refused("the stored place holds a file this program does not make: " + name);
    }
    std::string all;
    for (const auto& [name, content] : files) { all += name; all += '\0'; all += content; }
    const std::string hash = meso::sha256_hex(all);
    all = {};

    // writeDrivePackage (port/drive-package.mjs)
    const auto stated = [&](const char* name) { const Value* value = named(spec, name); if (!value) value = named(defaults, name); return value ? js::stringify(*value) : std::string("null"); };
    const auto is_true = [&](const char* name) { const Value* value = named(spec, name); return value && value->kind == Value::Kind::Boolean && value->boolean; };
    files.emplace_back("reset.json", "{\"scenario_sha256\":\"" + hash + "\",\"place\":{\"id\":" + stated("id") + ",\"seed\":" + seed_text + ",\"traffic\":" + stated("traffic") + ",\"pedestrians\":" + stated("pedestrians") +
        ",\"entry_lane_id\":" + quoted(network.id(drive.start)) + ",\"exit_lane_id\":" + quoted(network.id(drive.end)) + ",\"step_s\":" + text_of(step_s) + ",\"duration_ticks\":" + text_of(duration) + "},\"map\":" + told + "}");
    Value pieces = at(head_, "zone_pieces");
    for (const Value* zone : zones) if (const Value* rows = zone->object.find("pieces")) pieces.object.set(at(*zone, "id").string, *rows);
    std::string drive_text = "{\"format\":\"junction-drive-v1\",\"scenario_sha256\":\"" + hash + "\",\"ego\":{\"id\":" + quoted(ego) + ",\"entry_tick\":" + text_of(entry_tick) + ",\"desired_mps\":" + text_of(desired) +
        "},\"limits\":{\"step_s\":" + text_of(step_s) + ",\"duration_ticks\":" + text_of(duration) + ",\"entry_cap_ticks\":" + text_of(at(limits, "entry_cap_ticks").number) + ",\"blocked_s\":" +
        text_of(at(limits, "blocked_s").number) + ",\"blocked_ticks\":" + text_of(at(limits, "blocked_ticks").number) + "},\"tell\":{";
    for (const char* name : {"signal_timing", "visibility", "ground_truth"}) drive_text += std::string(name[0] == 's' ? "\"" : ",\"") + name + "\":" + (is_true(name) ? "true" : "false");
    drive_text += "},\"car_length_m\":" + text_of(at(at(head_, "network"), "car_length_m").number) + ",\"zone_pieces\":" + js::stringify(pieces) + ",\"buildings\":";
    drive_text += is_true("visibility") ? text(at(head_, "buildings")) : std::string_view("null");
    drive_text += ",\"wait_words\":";
    drive_text += text(at(head_, "wait_words"));
    drive_text += ",\"light_words\":";
    drive_text += text(at(head_, "light_words"));
    files.emplace_back("drive.json", drive_text + "}");

    std::string prepared = "{\"format\":\"junction-prepared-v1\",\"place\":" + js::stringify(spec) + ",\"defaults\":" + js::stringify(defaults) + ",\"program\":" + js::stringify(at(head_, "program")) + ",\"files\":{";
    for (std::size_t i = 0; i < files.size(); ++i) prepared += std::string(i ? "," : "") + quoted(files[i].first) + ":\"" + meso::sha256_hex(files[i].second) + "\"";
    std::vector<std::pair<std::string, std::string>> out;
    out.reserve(files.size() + 2);
    out.emplace_back("", hash);
    out.emplace_back("prepared.json", prepared + "}}");
    for (auto& row : files) out.push_back(std::move(row));
    return out;
}

} // namespace junction::map::place
