#include "place.h"

#include "js.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <set>
#include <stdexcept>

namespace junction::drive {
namespace {

constexpr double kPi = 3.141592653589793;
constexpr double kTurnStraight = kPi / 6;  // ASSUMED in port/place-observation.mjs, as are the other figures here
constexpr double kTurnBack = 5 * kPi / 6;

yyjson_val* need(yyjson_val* object, const char* key) {
    yyjson_val* value = yyjson_obj_get(object, key);
    if (!value) throw std::runtime_error(std::string("Missing ") + key + " in the place's files");
    return value;
}

std::string text(yyjson_val* object, const char* key) {
    yyjson_val* value = need(object, key);
    if (!yyjson_is_str(value)) throw std::runtime_error(std::string("Expected a string for ") + key);
    return {yyjson_get_str(value), yyjson_get_len(value)};
}

double number(yyjson_val* object, const char* key) {
    yyjson_val* value = need(object, key);
    if (!yyjson_is_num(value)) throw std::runtime_error(std::string("Expected a number for ") + key);
    return yyjson_get_num(value);
}

bool flag(yyjson_val* object, const char* key) { return yyjson_is_true(need(object, key)); }

std::optional<double> number_if(yyjson_val* object, const char* key) {
    yyjson_val* value = yyjson_obj_get(object, key);
    return yyjson_is_num(value) ? std::optional(yyjson_get_num(value)) : std::nullopt;
}

std::string text_if(yyjson_val* object, const char* key) {
    const char* value = yyjson_get_str(yyjson_obj_get(object, key));
    return value ? value : "";
}

template <typename Use>
void each(yyjson_val* list, Use use) {
    std::size_t index, count;
    yyjson_val* row;
    yyjson_arr_foreach(list, index, count, row) use(row);
}

std::vector<std::string> texts(yyjson_val* list) {
    std::vector<std::string> out;
    each(list, [&](yyjson_val* row) { if (yyjson_is_str(row)) out.emplace_back(yyjson_get_str(row)); });
    return out;
}

Line line_of(yyjson_val* list) {
    Line out;
    each(list, [&](yyjson_val* row) {
        if (yyjson_arr_size(row) < 2) throw std::runtime_error("Expected points of two or three numbers in the place's files");
        out.push_back({yyjson_get_num(yyjson_arr_get(row, 0)), yyjson_get_num(yyjson_arr_get(row, 1))});
    });
    return out;
}

// Two values are the same where these texts are.
std::string identity(yyjson_val* object, const char* key) {
    yyjson_val* value = yyjson_obj_get(object, key);
    if (!value) return "";
    if (yyjson_is_str(value)) return std::string("s") + yyjson_get_str(value);
    std::string out = "v";
    if (yyjson_is_num(value)) js::append_number(out, yyjson_get_num(value));
    else out += yyjson_get_type_desc(value);
    return out;
}

bool truthy(yyjson_val* value) {
    if (!value || yyjson_is_null(value) || yyjson_is_false(value)) return false;
    if (yyjson_is_num(value)) return yyjson_get_num(value) != 0;
    return !yyjson_is_str(value) || yyjson_get_len(value) > 0;
}

bool holds(const std::vector<std::string>& list, const std::string& id) { return std::find(list.begin(), list.end(), id) != list.end(); }

// The speed limit of a lane and whether it is the map's own.
Limit limit_of(yyjson_val* lane) {
    const auto mapped = number_if(lane, "source_speed_mps"), own = number_if(lane, "speed_limit_mps");
    const double speed = own ? *own : mapped ? std::min(13.89, *mapped) : 11.11;
    const std::string highway = text_if(lane, "source_highway");
    const bool unsigned_road = (highway.rfind("motorway", 0) == 0 || highway.rfind("trunk", 0) == 0) && std::fabs(speed - 50 / 3.6) < 0.01;
    return {speed, mapped && std::fabs(speed - *mapped) < 0.01 && !unsigned_road ? "map" : "assumed"};
}

double heading(const Point& a, const Point& b) { return js::atan2(b[1] - a[1], b[0] - a[0]); }

const char* turn_of(const Movement& row) {
    const Line &from = row.from->line, &to = row.to->line;
    const double angle = heading(to[0], to[1]) - heading(from[from.size() - 2], from.back());
    const double turned = js::atan2(js::sin(angle), js::cos(angle));
    return std::fabs(turned) < kTurnStraight ? "straight" : std::fabs(turned) > kTurnBack ? "u_turn" : turned > 0 ? "left" : "right";
}

// The movements a car must stop before: stop signs, and at a junction of a rule that makes the lower road stop its movements that
// meet a higher one's.
void mark_stops(Place& place) {
    std::unordered_map<std::string, Movement*> by_id;
    std::unordered_map<std::string, std::vector<std::string>> conflicts;
    for (const auto& row : place.movements) by_id[row->id] = row.get();
    yyjson_val* root = place.map.root;
    each(yyjson_obj_get(root, "movements"), [&](yyjson_val* row) { conflicts[text(row, "id")] = texts(yyjson_obj_get(row, "conflict_movement_ids")); });
    each(yyjson_obj_get(root, "stop_controls"), [&](yyjson_val* row) {
        const auto found = by_id.find(text(row, "movement_id"));
        if (found != by_id.end()) found->second->must_stop = number_if(row, "min_stop_s").value_or(0);
    });
    for (const auto& junction : place.unmarked) {
        const bool taiwan = junction.rule == "tw_article_102";
        if (!taiwan && junction.rule != "stop_by_class") continue;
        struct Rank { std::size_t at; double rank; };
        const auto rank_of = [&](const Lane* lane) -> std::optional<Rank> {
            for (std::size_t at = 0; at < junction.approaches.size(); ++at) {
                const auto& row = junction.approaches[at];
                if (!holds(row.lanes, lane->id)) continue;
                const double lanes = static_cast<double>(row.lanes.size());
                return Rank{at, row.road_rank ? (taiwan ? *row.road_rank * 100 + lanes : *row.road_rank) : row.major ? double(*row.major) : lanes};
            }
            return std::nullopt;
        };
        std::vector<Movement*> members;
        for (const auto& id : junction.movements) if (const auto found = by_id.find(id); found != by_id.end()) members.push_back(found->second);
        for (Movement* a : members) {
            const auto mine = rank_of(a->from);
            for (const Movement* b : members) {
                const auto other = rank_of(b->from);
                if (!mine || !other || other->at == mine->at || !(mine->rank < other->rank)) continue;
                if (a->to != b->to && !holds(conflicts[a->id], b->id) && !holds(conflicts[b->id], a->id)) continue;
                if (!a->must_stop) a->must_stop = 0;
                break;
            }
        }
    }
}

void read_lanes(Place& place) {
    yyjson_val* root = place.map.root;
    std::unordered_map<std::string, std::set<std::string>> arms;  // node -> the other ends of the road pieces that meet there
    each(need(root, "lanes"), [&](yyjson_val* row) {
        auto lane = std::make_unique<Lane>();
        lane->id = text(row, "id");
        lane->line = line_of(need(row, "centerline_m"));
        if (lane->line.size() < 2) throw std::runtime_error("Lane " + lane->id + " has no line");
        lane->width = number_if(row, "width_m");
        lane->length = line_length(lane->line);
        lane->limit = limit_of(row);
        lane->way = identity(row, "source_way_id");
        lane->direction = identity(row, "source_direction");
        lane->start_node = identity(row, "source_start_node");
        lane->end_node = identity(row, "source_end_node");
        if (!lane->end_node.empty()) arms[lane->end_node].insert(lane->start_node);
        if (!lane->start_node.empty()) arms[lane->start_node].insert(lane->end_node);
        place.lane_by_id[lane->id] = lane.get();
        place.lanes.push_back(std::move(lane));
    });
    each(yyjson_obj_get(root, "stop_lines"), [&](yyjson_val* row) {
        place.stop_lines.push_back({text(row, "id")});
        const auto found = place.lane_by_id.find(text(row, "lane_id"));
        if (found == place.lane_by_id.end() || found->second->stop_line >= 0) return;
        const Line ends = line_of(need(row, "line_m"));
        if (ends.size() < 2) throw std::runtime_error("A stop line needs two points");
        Lane& lane = const_cast<Lane&>(*found->second);
        lane.stop_line = static_cast<int>(place.stop_lines.size()) - 1;
        lane.stop_line_at = project(lane.line, {(ends[0][0] + ends[1][0]) / 2, (ends[0][1] + ends[1][1]) / 2}).at;
    });
    each(yyjson_obj_get(root, "unsignalized_junctions"), [&](yyjson_val* row) {
        Unmarked junction;
        junction.rule = text_if(row, "rule");
        junction.approaches_json = yyjson_obj_get(row, "approaches");
        each(junction.approaches_json, [&](yyjson_val* item) {
            yyjson_val* priority = yyjson_obj_get(item, "road_priority");
            junction.approaches.push_back({texts(yyjson_obj_get(item, "lane_ids")), number_if(item, "road_rank"),
                priority ? std::optional(text_if(item, "road_priority") == "major") : std::nullopt});
        });
        each(yyjson_obj_get(row, "movements"), [&](yyjson_val* item) { junction.movements.push_back(text(item, "movement_id")); });
        place.unmarked.push_back(std::move(junction));
    });
    each(yyjson_obj_get(root, "yield_rules"), [&](yyjson_val* row) {
        place.yields.push_back({text(row, "movement_id"), texts(yyjson_obj_get(row, "priority_movement_ids")), truthy(yyjson_obj_get(row, "source_osm_sign"))});
    });

    std::unordered_map<std::string, std::string> group_of;
    std::set<std::string> all_way, stop, circular;
    each(yyjson_obj_get(root, "signal_groups"), [&](yyjson_val* row) {
        for (const auto& id : texts(yyjson_obj_get(row, "movement_ids"))) {
            group_of.emplace(id, text(row, "id"));
            if (text_if(row, "red_display") == "circular") circular.insert(id);
        }
    });
    each(yyjson_obj_get(root, "all_way_stops"), [&](yyjson_val* row) { for (const auto& id : texts(yyjson_obj_get(row, "movement_ids"))) all_way.insert(id); });
    each(yyjson_obj_get(root, "stop_controls"), [&](yyjson_val* row) { stop.insert(text(row, "movement_id")); });

    each(yyjson_obj_get(root, "movements"), [&](yyjson_val* row) {
        auto movement = std::make_unique<Movement>();
        movement->id = text(row, "id");
        movement->from = place.lane(text(row, "incoming_lane_id"));
        movement->to = place.lane(text(row, "outgoing_lane_id"));
        if (!movement->from || !movement->to) throw std::runtime_error("Movement " + movement->id + " joins no lanes of the map");
        movement->path = line_of(need(row, "path_m"));
        movement->speed = number_if(row, "speed_limit_mps");
        movement->node = identity(row, "source_node_id");
        movement->node_json = yyjson_obj_get(row, "source_node_id");
        for (std::size_t at = 0; at < place.unmarked.size() && movement->unmarked < 0; ++at) {
            if (holds(place.unmarked[at].movements, movement->id)) movement->unmarked = static_cast<int>(at);
        }
        if (const auto group = group_of.find(movement->id); group != group_of.end()) {
            movement->control = "signal";
            movement->group = group->second;
        } else if (all_way.count(movement->id)) {
            movement->control = "all_way_stop";
        } else if (stop.count(movement->id)) {
            movement->control = "stop";
        } else if (std::any_of(place.yields.begin(), place.yields.end(), [&](const auto& rule) { return rule.movement == movement->id; })) {
            movement->control = "yield";
        } else if (movement->unmarked >= 0) {
            movement->control = "unsignalized";
            movement->rule = place.unmarked[movement->unmarked].rule;
        }
        const auto met = arms.find(movement->from->end_node);
        // A join of one road with no rule is not a junction to a driver.
        movement->junction = std::string(movement->control) != "none" || (met != arms.end() && met->second.size() > 2);
        movement->turn = turn_of(*movement);
        place.movement_by_id[movement->id] = movement.get();
        place.movements.push_back(std::move(movement));
    });
    mark_stops(place);
    each(yyjson_obj_get(root, "right_turn_on_red"), [&](yyjson_val* row) {
        const std::string id = text(row, "movement_id");
        if (truthy(yyjson_obj_get(row, "regional_prohibition")) || !circular.count(id)) return;
        TurnOnRed turn{id, {}};
        each(yyjson_obj_get(row, "prohibited_intervals"), [&](yyjson_val* span) { turn.prohibited.push_back({number(span, "tick"), number(span, "until_tick")}); });
        place.on_red.push_back(std::move(turn));
    });
    if (yyjson_val* rows = yyjson_obj_get(root, "crosswalks"); yyjson_is_arr(rows)) {
        place.crosswalks.emplace();
        each(rows, [&](yyjson_val* row) {
            yyjson_val* group = yyjson_obj_get(row, "signal_group_id");
            place.crosswalks->push_back({text(row, "id"), line_of(need(row, "path_m")),
                group ? std::optional<std::string>(text_if(row, "signal_group_id")) : std::nullopt});
        });
    }
}

void read_zones(Place& place) {
    // To the driven car the zones made for it are lane-change zones like the map's own.
    for (const char* key : {"lane_change_zones", "driven_lane_change_zones"}) {
        each(yyjson_obj_get(place.map.root, key), [&](yyjson_val* row) {
            yyjson_val* span = need(row, "source_s_m");
            place.zones.push_back({text(row, "id"), text(row, "source_lane_id"), text(row, "target_lane_id"),
                yyjson_get_num(yyjson_arr_get(span, 0)), yyjson_get_num(yyjson_arr_get(span, 1)), texts(yyjson_obj_get(row, "target_then")), {}});
        });
    }
    std::size_t index, count;
    yyjson_val *key, *pieces;
    yyjson_obj_foreach(need(place.drive.root, "zone_pieces"), index, count, key, pieces) {
        const auto zone = std::find_if(place.zones.begin(), place.zones.end(), [&](const auto& row) { return row.id == yyjson_get_str(key); });
        if (zone == place.zones.end()) throw std::runtime_error("drive.json names a lane-change zone the map has not");
        std::size_t at, size;
        yyjson_val *name, *start;
        yyjson_obj_foreach(pieces, at, size, name, start) zone->later[yyjson_get_str(name)] = yyjson_get_num(start);
    }
}

std::map<std::string, std::string> words(yyjson_val* object) {
    std::map<std::string, std::string> out;
    std::size_t index, count;
    yyjson_val *key, *value;
    yyjson_obj_foreach(object, index, count, key, value) out[yyjson_get_str(key)] = yyjson_get_str(value) ? yyjson_get_str(value) : "";
    return out;
}

}  // namespace

Json read_json(const std::string& path) {
    yyjson_read_err error{};
    Json out;
    out.doc.reset(yyjson_read_file(path.c_str(), YYJSON_READ_NOFLAG, nullptr, &error), yyjson_doc_free);
    if (!out.doc) throw std::runtime_error("Cannot read " + path + ": " + (error.msg ? error.msg : "unknown error"));
    out.root = yyjson_doc_get_root(out.doc.get());
    if (!yyjson_is_obj(out.root)) throw std::runtime_error("Expected an object in " + path);
    return out;
}

const Lane* Place::lane(const std::string& id) const {
    const auto found = lane_by_id.find(id);
    return found == lane_by_id.end() ? nullptr : found->second;
}

const Movement* Place::movement(const std::string& id) const {
    const auto found = movement_by_id.find(id);
    return found == movement_by_id.end() ? nullptr : found->second;
}

Place read_place(const std::string& directory) {
    Place place;
    place.directory = directory;
    place.drive = read_json(directory + "/drive.json");
    yyjson_val* root = place.drive.root;
    if (text(root, "format") != "junction-drive-v1") throw std::runtime_error("Expected drive.json of format junction-drive-v1 in " + directory);
    place.map = read_json(directory + "/map.json");
    yyjson_val *ego = need(root, "ego"), *limits = need(root, "limits"), *tell = need(root, "tell");
    place.ego = text(ego, "id");
    place.entry_tick = yyjson_get_sint(need(ego, "entry_tick"));
    place.cruise = number_if(ego, "desired_mps");
    place.scenario_sha256 = text(root, "scenario_sha256");
    place.step_s = number(limits, "step_s");
    place.duration_ticks = yyjson_get_sint(need(limits, "duration_ticks"));
    place.entry_cap_ticks = yyjson_get_sint(need(limits, "entry_cap_ticks"));
    place.blocked_s = number(limits, "blocked_s");
    place.blocked_ticks = yyjson_get_sint(need(limits, "blocked_ticks"));
    if (!(place.step_s > 0) || place.blocked_ticks < 1 || place.duration_ticks < 1) throw std::runtime_error("Impossible limits in drive.json");
    place.car_length = number(root, "car_length_m");
    place.signal_timing = flag(tell, "signal_timing");
    place.visibility = flag(tell, "visibility");
    place.ground_truth = flag(tell, "ground_truth");
    if (yyjson_val* rows = yyjson_obj_get(root, "buildings"); yyjson_is_arr(rows)) {
        place.buildings.emplace();
        each(rows, [&](yyjson_val* row) {
            Building building{line_of(need(row, "ring")), number(row, "low"), number(row, "high"), {}};
            for (std::size_t at = 0; at < 4; ++at) building.box[at] = yyjson_get_num(yyjson_arr_get(need(row, "box"), at));
            place.buildings->push_back(std::move(building));
        });
    }
    place.wait_words = words(need(root, "wait_words"));
    place.light_words = words(need(root, "light_words"));
    read_lanes(place);
    read_zones(place);
    return place;
}

double line_length(const Line& line) {
    double sum = 0;
    for (std::size_t i = 1; i < line.size(); ++i) sum += js::hypot({line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]});
    return sum;
}

Point point_at(const Line& line, double at) {
    double run = 0;
    for (std::size_t i = 1; i < line.size(); ++i) {
        const auto &a = line[i - 1], &b = line[i];
        const double length = js::hypot({b[0] - a[0], b[1] - a[1]});
        if (run + length >= at && length != 0) {
            const double t = (at - run) / length;
            return {a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])};
        }
        run += length;
    }
    return line.back();
}

Projection project(const Line& line, const Point& p) {
    Projection best;
    double nearest = std::numeric_limits<double>::infinity(), run = 0;
    for (std::size_t i = 1; i < line.size(); ++i) {
        const auto [ax, ay] = line[i - 1];
        const double dx = line[i][0] - ax, dy = line[i][1] - ay, length = js::hypot({dx, dy});
        if (length == 0) continue;
        const double t = std::max(0.0, std::min(1.0, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (length * length)));
        const double distance = js::hypot({ax + t * dx - p[0], ay + t * dy - p[1]});
        if (distance < nearest) {
            nearest = distance;
            best = {run + t * length, (dx * (p[1] - ay) - dy * (p[0] - ax)) / length};
        }
        run += length;
    }
    return best;
}

}  // namespace junction::drive
