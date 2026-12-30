// What the car's driver can be told after a step, as numbers (port/observation.mjs and port/place-observation.mjs), and the arrays made
// of it (port/python/junction_gym/env.py). What only the JSON tells is worked out in reply.cpp.
#include "episode.h"

#include "js.h"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace junction::drive {
namespace {

constexpr double kAhead = 100;       // AHEAD_M, port/place-observation.mjs
constexpr double kPointStep = 5;     // ROUTE_POINT_STEP_M

bool any_of(const std::vector<std::string>& list, const std::string& id) { return std::find(list.begin(), list.end(), id) != list.end(); }

}  // namespace

void Episode::look() {
    look_objects();
    look_options();
    if (look_.ego && driven_.on_road) look_route();
    look_sides();

    result_.tick = tick_ - tick_base_;
    result_.world_tick = tick_;
    result_.ego_speed_xy[0] = look_.ego ? look_.ego->vx : 0;
    result_.ego_speed_xy[1] = look_.ego ? look_.ego->vy : 0;
    result_.cruise_speed_mps = look_.has_route ? place_.cruise.value_or(kNone) : kNone;
    const auto* row = applied_;
    result_.requested_speed_cap_mps = row && row->has_requested_speed_cap ? row->requested_speed_cap_mps : kNone;
    result_.requested_target_speed_mps = row && row->has_requested_target_speed ? row->requested_target_speed_mps : kNone;
    result_.requested_acceleration_mps2 = row && row->has_requested_acceleration ? row->requested_acceleration_mps2 : kNone;
    const bool sideways = row && row->requested_lateral_offset_m;
    result_.requested_lateral_offset_m = sideways ? *row->requested_lateral_offset_m + 0.0 : kNone;
    result_.lateral_offset_m = sideways ? row->lateral_offset_m + 0.0 : kNone;
    result_.lateral_rate_limited = sideways ? row->lateral_rate_limited : -1;
    std::copy(std::begin(pedals_), std::end(pedals_), result_.pedals);
    result_.incidents = 0;
    for (const Incident& one : incidents_) result_.incidents |= one.bit;
    result_.on_route = driven_.on_route;
    result_.has_ego = look_.ego != nullptr;
    result_.has_route = look_.has_route;
    std::copy(std::begin(look_.side), std::end(look_.side), result_.lane_side);
    result_.more = result_.end != JD_RUNNING || !own_events_.empty() || !incidents_.empty() || (row && row->has_lane_change_request);
    if (arrays_) write_arrays();
}

// Everyone within the radius, nearest first.
void Episode::look_objects() {
    const Body* ego = look_.ego;
    if (!ego) return;
    for (const Body& body : bodies_) {
        if (*body.id == *ego->id) continue;
        const double x = body.x - ego->x, y = body.y - ego->y, z = body.z - ego->z, distance = js::hypot({x, y, z});
        if (distance <= options_.radius_m) look_.objects.push_back({&body, distance, x, y, z, 0, 0, 0, 0});
    }
    std::stable_sort(look_.objects.begin(), look_.objects.end(),
        [](const Object& a, const Object& b) { return a.distance != b.distance ? a.distance < b.distance : *a.body->id < *b.body->id; });
    if (look_.objects.size() > static_cast<std::size_t>(options_.max_objects)) look_.objects.resize(options_.max_objects);

    // Into the car's frame: forward, left, up.
    const double cos = js::cos(ego->yaw), sin = js::sin(ego->yaw);
    for (Object& row : look_.objects) {
        const double x = row.x, y = row.y, vx = row.body->vx - ego->vx, vy = row.body->vy - ego->vy, turned = row.body->yaw - ego->yaw;
        row.x = cos * x + sin * y;
        row.y = -sin * x + cos * y;
        row.yaw = js::atan2(js::sin(turned), js::cos(turned));
        row.vx = cos * vx + sin * vy;
        row.vy = -sin * vx + cos * vy;
        row.vz = row.body->vz - ego->vz;
    }
    if (!place_.visibility) return;
    const Sight sight(place_.buildings ? &*place_.buildings : nullptr, *ego, bodies_);
    for (Object& row : look_.objects) {
        row.hidden_by = sight.hidden_by(*row.body);
        row.visible = !row.hidden_by;
    }
}

// The lane changes the map has open from where the car is.
void Episode::look_options() {
    const Body* ego = look_.ego;
    if (!controllable_) return;
    for (const Zone& zone : place_.zones) {
        if (ego->lane && zone.source_lane == *ego->lane && !(ego->s > zone.until)) look_.options.push_back({&zone, zone.from, zone.until, false, {}});
    }
    // A zone that started on an earlier piece is still open here, unless a zone of this lane makes the same change.
    const auto& at = step_.observation.agents[ego->row].pose.location;
    const std::string here = ego->lane ? *ego->lane : ego->movement ? *ego->movement : at.from_lane_id + ">" + at.to_lane_id;
    const std::size_t own = look_.options.size();
    for (const Zone& zone : place_.zones) {
        const auto later = zone.later.find(here);
        if (later == zone.later.end() || later->second + ego->s > zone.until) continue;
        if (std::any_of(look_.options.begin(), look_.options.begin() + own,
            [&](const LaneOption& mine) { return any_of(zone.target_then, mine.zone->target_lane); })) continue;
        look_.options.push_back({&zone, zone.from - later->second, zone.until - later->second, false, {}});
    }
    if (!driven_.on_road) return;
    // Which of them the core would take now, in its own words. One it does not name is not open to the car here; short of its first
    // station the core has not looked yet.
    for (LaneOption& option : look_.options) {
        const auto offer = std::find_if(driven_.offers.begin(), driven_.offers.end(), [&](const auto& row) { return row.zone_id == option.zone->id; });
        if (offer != driven_.offers.end()) {
            option.accepted = offer->accepted;
            option.refusal = offer->reason;
        } else {
            option.refusal = ego->s < option.from ? "outside_maneuver_window" : "unavailable_zone";
        }
    }
}

// The route as pieces in station order: the core's lanes and joins with where each starts and ends.
std::vector<Piece> Episode::pieces() const {
    std::vector<Piece> out;
    out.reserve(2 * driven_.lanes.size());
    double start = 0;
    const auto limit_of = [&](const std::string& id) {
        const Lane* lane = place_.lane(id);
        return lane ? lane->limit : Limit{};
    };
    for (std::size_t at = 0; at < driven_.lanes.size(); ++at) {
        const world::RouteTransition* step = at < driven_.steps.size() ? &driven_.steps[at] : nullptr;
        Piece& piece = out.emplace_back();
        const Lane* lane = place_.lane(driven_.lanes[at]);
        piece.lane = &driven_.lanes[at];
        piece.start = start;
        piece.end = step ? step->entry : driven_.route_length;
        piece.points = lane ? &lane->line : nullptr;
        piece.limit = limit_of(driven_.lanes[at]);
        if (!step) continue;
        Piece& join = out.emplace_back();
        join.join = true;
        join.movement = step->movement_id.empty() ? nullptr : &step->movement_id;
        join.row = place_.movement(step->movement_id);
        join.start = step->entry;
        join.end = step->exit;
        join.points = join.row ? &join.row->path : nullptr;
        join.limit = join.row && join.row->speed ? Limit{join.row->speed, "map"} : limit_of(step->next_lane);
        start = step->exit;
    }
    return out;
}

void Episode::look_route() {
    const Body& ego = *look_.ego;
    look_.has_route = true;
    const double station = look_.station = driven_.station, front = look_.front = station + driven_.length / 2;
    std::vector<Piece>& rest = look_.rest = pieces();
    const auto current = std::find_if(rest.begin(), rest.end(), [&](const Piece& row) { return row.end >= station; });
    if (current != rest.end()) rest.erase(rest.begin(), current);
    if (rest.empty()) throw std::runtime_error("The car is on a route without lanes");
    if (driven_.on_route) look_junction();

    for (const Piece& piece : rest) {
        const Lane* lane = piece.lane ? place_.lane(*piece.lane) : nullptr;
        if (!lane || lane->stop_line < 0) continue;
        const double at = piece.start + lane->stop_line_at;
        if (at < front - 0.5) continue;
        look_.stop = Look::Stop{&place_.stop_lines[lane->stop_line], piece.lane, std::max(0.0, at - front)};
        break;
    }
    // The next light of the route, found from its own movement and not from the junction, which may be a nearer unlit one.
    for (const Piece& piece : rest) {
        if (!piece.movement || !piece.row || !(piece.end > station) || piece.row->group.empty()) continue;
        look_.lit = piece.row;
        look_.lit_distance = std::max(0.0, piece.start - front);
        break;
    }
    look_.limit = rest[0].limit;
    std::optional<double> limit = look_.limit.speed;
    for (std::size_t at = 1; at < rest.size() && !(rest[at].start - front > kAhead); ++at) {
        if (!rest[at].limit.speed || rest[at].limit.speed == limit) continue;
        limit = rest[at].limit.speed;
        look_.limits.push_back({std::max(0.0, rest[at].start - front), *limit});
    }

    for (const Body& body : bodies_) {
        if (body.loose || body.walker || *body.id == *ego.id || std::isnan(body.s)) continue;
        // One between two lanes without a movement (a lane change's join) has neither name, and the reference then takes the first
        // piece without a lane.
        const auto piece = std::find_if(rest.begin(), rest.end(), [&](const Piece& row) {
            if (body.movement) return row.movement && *row.movement == *body.movement;
            return body.lane ? row.lane && *row.lane == *body.lane : row.join;
        });
        if (piece == rest.end()) continue;
        const double at = piece->start + body.s, gap = at - body.length / 2 - front;
        if (at > station && (!look_.leader || gap < look_.leader_gap)) {
            look_.leader = &body;
            look_.leader_gap = gap;
        }
    }

    // The route ahead in the car's frame, from beside its middle; fewer points at the route's end.
    const double cos = js::cos(ego.yaw), sin = js::sin(ego.yaw);
    for (double at = station; at <= std::min(driven_.route_length, station + kAhead) + 1e-9; at += kPointStep) {
        auto piece = std::find_if(rest.begin(), rest.end(), [&](const Piece& row) { return row.end >= at - 1e-9 && row.points; });
        if (piece == rest.end()) {
            const auto last = std::find_if(rest.rbegin(), rest.rend(), [](const Piece& row) { return row.points != nullptr; });
            if (last == rest.rend()) break;
            piece = last.base() - 1;
        }
        const auto [x, y] = point_at(*piece->points, std::max(0.0, at - piece->start));
        const double dx = x - ego.x, dy = y - ego.y;
        look_.points.push_back({cos * dx + sin * dy, -sin * dx + cos * dy});
    }
}

// The next junction, and whether the car gives way there by the core's own lists.
void Episode::look_junction() {
    const auto& rest = look_.rest;
    const auto piece = std::find_if(rest.begin(), rest.end(),
        [&](const Piece& row) { return row.movement && row.row && row.end > look_.station && row.row->junction; });
    if (piece == rest.end()) return;
    const Movement& row = *piece->row;
    Junction junction{&row, static_cast<std::size_t>(piece - rest.begin()), std::max(0.0, piece->start - look_.front), look_.front > piece->start};
    const auto permit = std::find_if(permits_.begin(), permits_.end(), [&](const auto& one) { return one.movement_id == row.id; });
    if (permit != permits_.end()) {
        const std::string control = row.control;
        const bool stops = control == "stop" || control == "all_way_stop", yields = stops || !permit->yields_to.empty();
        const bool has = !yields && (control == "signal" || !permit->yielded_to_by.empty());
        junction.priority = yields ? "yields" : has ? "has" : "unknown";
        // The basis is that of the list that decided the answer: whom he gives way to, or who gives way to him.
        const auto& deciding = yields ? permit->yields_to : permit->yielded_to_by;
        const bool posted = std::any_of(place_.yields.begin(), place_.yields.end(), [&](const YieldRule& rule) {
            return rule.sign && (yields ? rule.movement == row.id : has && any_of(rule.priority, row.id) && any_of(deciding, rule.movement));
        });
        const auto rank_of = [&](const Movement* movement) -> std::optional<double> {
            if (!movement || row.unmarked < 0) return std::nullopt;
            for (const auto& approach : place_.unmarked[row.unmarked].approaches) if (any_of(approach.lanes, movement->from->id)) return approach.road_rank;
            return std::nullopt;
        };
        const bool ranked = std::any_of(deciding.begin(), deciding.end(), [&](const std::string& id) {
            const auto rank = rank_of(place_.movement(id));
            return rank && rank != rank_of(&row);
        });
        junction.basis = control == "signal" ? "signal" : stops || posted ? "sign" : ranked ? "road_rank" : "core_rule";
    }
    look_.junction = junction;
}

// JunctionEnv._lane_option: the change the core would take now to the nearest lane on each side. In Python, so with the C library's sin
// and cos; they and hypot only choose between lanes here.
void Episode::look_sides() {
    if (!look_.has_route || std::none_of(look_.options.begin(), look_.options.end(), [](const LaneOption& row) { return row.accepted; })) return;
    const Body& ego = *look_.ego;
    double best[2] = {INFINITY, INFINITY};
    look_.side[0] = look_.side[1] = JD_NONE_TO_THAT_SIDE;
    for (const LaneOption& option : look_.options) {
        const Lane* lane = option.accepted ? place_.lane(option.zone->target_lane) : nullptr;
        if (!lane) continue;
        Point nearest{};
        double distance = INFINITY;
        for (std::size_t i = 1; i < lane->line.size(); ++i) {
            const auto [ax, ay] = lane->line[i - 1];
            const double dx = lane->line[i][0] - ax, dy = lane->line[i][1] - ay, square = dx * dx + dy * dy;
            const double t = square == 0 ? 0 : std::max(0.0, std::min(1.0, ((ego.x - ax) * dx + (ego.y - ay) * dy) / square));
            const Point at{ax + t * dx, ay + t * dy};
            const double away = std::hypot(at[0] - ego.x, at[1] - ego.y);
            if (away < distance) distance = away, nearest = at;
        }
        const double left = -std::sin(ego.yaw) * (nearest[0] - ego.x) + std::cos(ego.yaw) * (nearest[1] - ego.y);
        if (left == 0) continue;
        const int side = left > 0 ? 0 : 1;
        const Zone*& zone = look_.side_zone[side];
        if (std::fabs(left) < best[side] || (std::fabs(left) == best[side] && option.zone->id < zone->id)) {
            best[side] = std::fabs(left);
            zone = option.zone;
            look_.side[side] = JD_LANE_OPEN;
        }
    }
}

// The arrays of JunctionEnv at a real place, all of them every time.
void Episode::write_arrays() const {
    static constexpr const char* kTypes[] = {"car", "motorcycle", "bicycle", "heavy_vehicle", "articulated_vehicle", "pedestrian", "rider", "object"};
    static constexpr const char* kLights[] = {"red", "yellow", "green", "flashing_red", "flashing_yellow"};
    static constexpr const char* kControls[] = {"signal", "stop", "all_way_stop", "yield", "unsignalized", "none"};
    static constexpr const char* kTurns[] = {"straight", "left", "right", "u_turn"};
    constexpr std::size_t kRow = 15, kPoints = 21;
    const jd_arrays& out = *arrays_;
    const auto clear = [](auto* at, std::size_t size) { std::fill(at, at + size, 0); };
    // + 0.0: JSON, which Python's arrays are made from otherwise, has no negative zero.
    const auto put = [](float*& at, double value) { *at++ = static_cast<float>(value + 0.0); };
    const auto one_hot = [&](float*& at, const auto& names, const char* name) { for (const char* one : names) put(at, name && std::strcmp(one, name) == 0); };
    const std::size_t rows = out.objects_rows;
    clear(out.ego, kRow);
    clear(out.objects, rows * kRow);
    clear(out.objects_mask, rows);
    clear(out.objects_visible, rows);
    clear(out.route, 2 * kPoints);
    clear(out.route_mask, kPoints);
    clear(out.stop_line, 2);
    clear(out.light, 7);
    clear(out.speed_limit, 6);
    clear(out.leader, 3);
    clear(out.junction, 16);
    clear(out.lane_change, 2);
    clear(out.own, 5);

    const Body* ego = look_.ego;
    if (!ego) return;
    float* at = out.ego;
    for (const double value : {ego->x, ego->y, ego->vx, ego->vy, ego->length, ego->width, ego->yaw}) put(at, value);
    one_hot(at, kTypes, ego->type);
    std::size_t count = 0;
    for (const Object& row : look_.objects) {
        if (count == rows) break;
        if (out.omit_unseen && !row.visible) continue;
        at = out.objects + count * kRow;
        for (const double value : {row.x, row.y, row.vx, row.vy, row.body->length, row.body->width, row.yaw}) put(at, value);
        one_hot(at, kTypes, row.body->type);
        out.objects_mask[count] = 1;
        out.objects_visible[count] = row.visible;
        ++count;
    }
    at = out.own;
    for (const double value : {ego->speed, driven_.steer, std::isnan(ego->lateral) ? 0 : ego->lateral, double(driven_.on_route), off_now_}) put(at, value);
    if (!look_.has_route) return;

    for (std::size_t i = 0; i < std::min(kPoints, look_.points.size()); ++i) {
        at = out.route + 2 * i;
        put(at, look_.points[i][0]);
        put(at, look_.points[i][1]);
        out.route_mask[i] = 1;
    }
    if (look_.stop) {
        at = out.stop_line;
        put(at, 1);
        put(at, look_.stop->distance);
    }
    if (look_.lit) {
        at = out.light;
        put(at, 1);
        put(at, look_.lit_distance);
        const char* state = nullptr;
        for (const auto& row : step_.observation.signals) if (row.signal_group_id == look_.lit->group) state = row.state.c_str();
        if (state && std::strcmp(state, "red_yellow") == 0) state = "red";
        one_hot(at, kLights, state);
    }
    if (look_.limit.speed) {
        at = out.speed_limit;
        put(at, 1);
        put(at, *look_.limit.speed);
        put(at, std::strcmp(look_.limit.basis, "map") == 0);
        if (!look_.limits.empty()) {
            put(at, 1);
            put(at, look_.limits[0].distance);
            put(at, look_.limits[0].speed);
        }
    }
    // The vehicle ahead is found in the whole frame: it is told here only if the driver can see it.
    if (look_.leader && (!place_.visibility || std::any_of(look_.objects.begin(), look_.objects.end(),
        [&](const Object& row) { return *row.body->id == *look_.leader->id && row.visible; }))) {
        at = out.leader;
        put(at, 1);
        put(at, look_.leader_gap);
        put(at, look_.leader->speed);
    }
    if (look_.junction) {
        const Junction& junction = *look_.junction;
        at = out.junction;
        put(at, 1);
        put(at, junction.distance);
        put(at, junction.inside);
        one_hot(at, kControls, junction.row->control);
        one_hot(at, kTurns, junction.row->turn);
        put(at, junction.priority && std::strcmp(junction.priority, "yields") == 0);
        put(at, junction.priority && std::strcmp(junction.priority, "has") == 0);
        put(at, junction.row->must_stop.has_value());
    }
    for (int side = 0; side < 2; ++side) out.lane_change[side] = look_.side[side] == JD_LANE_OPEN;
}

}  // namespace junction::drive
