// The JSON of a step, as port/protocol.mjs replies it with port/native-backend.mjs behind it: the same keys in the same order. Only made
// when asked for.
#include "episode.h"

#include "js.h"
#include "tree.h"

#include "world/stream.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <memory>
#include <set>

namespace junction::drive {
namespace {

constexpr double kAhead = 100;  // AHEAD_M, port/place-observation.mjs

// Fields of an agent beyond its pose (port/observation.mjs), and whether a driver can see them on another.
struct Detail { const char* key; bool seen; };
constexpr Detail kDetails[] = {{"lane_id", true}, {"movement_id", false}, {"from_lane_id", false}, {"to_lane_id", false}, {"s_m", true},
    {"lane_change", false}, {"wait_reason", false}, {"physics_state", false}, {"damage", false}, {"waiting_area_id", false},
    {"lateral_offset_m", true}, {"required_lane_change_zone_id", false}, {"vehicle_failure", false}};

// Strings are not copied, but those of a list: they must outlive the tree.
class Tree {
public:
    Tree(yyjson_mut_doc* doc, yyjson_mut_val* object) : doc_(doc), at_(object) {}
    yyjson_mut_val* value() const { return at_; }
    void put(const char* key, yyjson_mut_val* value) { yyjson_mut_obj_add_val(doc_, at_, key, value); }
    void number(const char* key, double value) { yyjson_mut_obj_add_real(doc_, at_, key, value); }
    void number_or_null(const char* key, double value) { std::isnan(value) ? null(key) : number(key, value); }
    void flag(const char* key, bool value) { yyjson_mut_obj_add_bool(doc_, at_, key, value); }
    void null(const char* key) { yyjson_mut_obj_add_null(doc_, at_, key); }
    void text(const char* key, const char* value) { yyjson_mut_obj_add_str(doc_, at_, key, value); }
    void text(const char* key, const std::string& value) { text(key, value.c_str()); }
    void text_or_null(const char* key, const char* value) { value ? text(key, value) : null(key); }
    void point(const char* key, std::initializer_list<double> values) {
        yyjson_mut_val* list = yyjson_mut_obj_add_arr(doc_, at_, key);
        for (const double value : values) yyjson_mut_arr_add_real(doc_, list, value);
    }
    template <typename List>
    void texts(const char* key, const List& values) {
        yyjson_mut_val* list = yyjson_mut_obj_add_arr(doc_, at_, key);
        for (const auto& value : values) yyjson_mut_arr_add_strcpy(doc_, list, value.c_str());
    }

private:
    yyjson_mut_doc* doc_;
    yyjson_mut_val* at_;
};

Tree object(yyjson_mut_doc* doc) { return {doc, yyjson_mut_obj(doc)}; }

void tell_body(yyjson_mut_doc* doc, Tree& out, const Body& body, yyjson_mut_val* item, bool all) {
    out.text("id", *body.id);
    out.text("type", body.type);
    out.number("length_m", body.length);
    out.number("width_m", body.width);
    if (!std::isnan(body.height)) out.number("height_m", body.height);
    out.point("position_m", {body.x, body.y, body.z});
    out.number("yaw_rad", body.yaw);
    out.point("velocity_mps", {body.vx, body.vy, body.vz});
    for (const auto& [key, seen] : kDetails) {
        if (!all && !seen) continue;
        yyjson_mut_val* value = yyjson_mut_obj_get(item, key);
        // A station along a join names no road without the join.
        if (!value || (!all && !body.lane && std::string_view(key) == "s_m")) continue;
        out.put(key, yyjson_mut_val_mut_copy(doc, value));
    }
}

// As the core writes a line, without the newline.
std::string written(const Doc& doc) {
    std::size_t size = 0;
    const std::unique_ptr<char, void (*)(void*)> text(yyjson_mut_write(doc.get(), YYJSON_WRITE_NOFLAG, &size), std::free);
    if (!text) throw std::runtime_error("a record of the core cannot be written as JSON");
    return std::string(text.get(), size);
}

// Where segment a-b crosses segment c-d, as the fraction along a-b, or NaN.
double crossing(const Point& a, const Point& b, const Point& c, const Point& d) {
    const double rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1], denominator = rx * sy - ry * sx;
    if (denominator == 0) return kNone;
    const double t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / denominator;
    const double u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / denominator;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : kNone;
}

}  // namespace

// signalRow: a light as the driver sees it, with its timing where the place gives that. Adds to `into` if given; null: no such light.
yyjson_mut_val* Episode::tell_signal(yyjson_mut_doc* doc, const std::string& group, yyjson_mut_val* into) const {
    const auto& signals = step_.observation.signals;
    const auto row = std::find_if(signals.begin(), signals.end(), [&](const auto& one) { return one.signal_group_id == group; });
    if (row == signals.end()) return into ? into : yyjson_mut_null(doc);
    Tree out(doc, into ? into : yyjson_mut_obj(doc));
    if (row->has_interval) out.text("signal_group_id", row->signal_group_id);
    out.text("state", row->state);
    if (!row->fault_id.empty()) out.text("fault_id", row->fault_id);
    if (!row->fail_safe_id.empty()) out.text("fail_safe_id", row->fail_safe_id);
    if (!row->commanded.empty()) out.text("commanded_state", row->commanded);
    if (place_.signal_timing && row->has_interval) {
        out.number("tick", double(row->tick));
        out.number("until_tick", double(row->until_tick));
        out.number("remaining_s", double(row->until_tick - step_.observation.tick) * place_.step_s);
        out.text("source", row->source);
    }
    return out.value();
}

yyjson_mut_val* Episode::tell_junction(yyjson_mut_doc* doc) const {
    if (!look_.junction) return yyjson_mut_null(doc);
    const Junction& junction = *look_.junction;
    const Movement& row = *junction.row;
    const auto& rest = look_.rest;
    // A car held where the lane beyond is shorter than itself waits for that junction too: what it gives way to there and whose
    // traffic comes into it are listed with this one.
    std::vector<const Movement*> both{&row};
    const auto next = std::find_if(rest.begin() + junction.piece + 1, rest.end(), [](const Piece& one) { return one.movement && one.row && one.row->junction; });
    if (next != rest.end() && next->start - rest[junction.piece].end < place_.car_length) both.push_back(next->row);
    std::set<std::string> listed, listing, watched;  // in JavaScript's order of texts
    for (const YieldRule& rule : place_.yields) {
        for (const Movement* mine : both) if (rule.movement == mine->id) listed.insert(rule.priority.begin(), rule.priority.end());
        if (std::find(rule.priority.begin(), rule.priority.end(), row.id) != rule.priority.end()) listing.insert(rule.movement);
    }
    // Whose traffic is listed: the movements to give way to and all that come into this junction from another lane.
    watched = listed;
    for (const Movement* mine : both) {
        for (const auto& other : place_.movements) if (other->node == mine->node && other->from != mine->from) watched.insert(other->id);
    }

    Tree out = object(doc);
    out.text("movement_id", row.id);
    if (row.node_json) out.put("node_id", yyjson_val_mut_copy(doc, row.node_json));
    out.text("turn", row.turn);
    out.number("distance_m", junction.distance);
    out.flag("inside", junction.inside);
    out.text("control", row.control);
    if (!row.rule.empty()) out.text("rule", row.rule);
    out.flag("must_stop", row.must_stop.has_value());
    if (row.unmarked >= 0) out.put("approaches", yyjson_val_mut_copy(doc, place_.unmarked[row.unmarked].approaches_json));
    // No list (null) is not the same as nobody: priority_basis says what decides instead.
    if (listed.empty()) out.null("give_way_to");
    else out.texts("give_way_to", listed);
    if (listing.empty()) out.null("given_way_by");
    else out.texts("given_way_by", listing);
    const std::string control = row.control;
    out.text("priority_basis", !listed.empty() ? "yield_rules" : control == "all_way_stop" ? "arrival_order" :
        control == "unsignalized" ? row.rule.c_str() : row.control);
    out.text_or_null("priority", junction.priority);
    out.text_or_null("basis", junction.basis);

    struct Coming { const Movement* on; const Body* body; const Lane* lane; double distance; int give_way; };  // give_way: 1, 0 or -1 unknown
    std::vector<Coming> traffic;
    for (const std::string& other : watched) {
        const Movement* path = place_.movement(other);
        if (!path) continue;
        // A driver knows the lane the other came by, not where it goes: it has priority if everything from that lane has.
        std::size_t from_there = 0, before = 0;
        for (const std::string& id : watched) {
            const Movement* one = place_.movement(id);
            if (place_.ground_truth ? id != other : !one || one->from != path->from) continue;
            ++from_there;
            before += listed.count(id);
        }
        const int give_way = listed.empty() ? -1 : before == from_there ? 1 : before ? -1 : 0;
        for (const Body& body : bodies_) {
            if (body.loose || body.walker || *body.id == *look_.ego->id) continue;
            const bool on = body.movement && *body.movement == other, waiting = !body.movement && body.lane && *body.lane == path->from->id;
            const double left = waiting ? js::max(0, path->from->length - body.s - body.length / 2) : 0;
            // A vehicle still on the approach may take another movement: movement_known false.
            if ((on || waiting) && left <= kAhead) traffic.push_back({on && place_.ground_truth ? path : nullptr, &body, path->from, left, give_way});
        }
    }
    // One row per vehicle, whichever of the lane's movements it may take.
    std::stable_sort(traffic.begin(), traffic.end(), [](const Coming& a, const Coming& b) { return (a.give_way == 1) < (b.give_way == 1); });
    std::vector<Coming> each;
    for (const Coming& one : traffic) {
        const auto same = std::find_if(each.begin(), each.end(), [&](const Coming& row_) { return *row_.body->id == *one.body->id; });
        if (same == each.end()) each.push_back(one);
        else *same = one;
    }
    std::stable_sort(each.begin(), each.end(),
        [](const Coming& a, const Coming& b) { return a.distance != b.distance ? a.distance < b.distance : *a.body->id < *b.body->id; });
    yyjson_mut_val* list = yyjson_mut_arr(doc);
    for (const Coming& one : each) {
        Tree item = object(doc);
        item.text_or_null("movement_id", one.on ? one.on->id.c_str() : nullptr);
        item.text("id", *one.body->id);
        item.text("lane_id", one.lane->id);
        item.number("distance_m", one.distance);
        item.number("speed_mps", one.body->speed);
        item.flag("movement_known", one.on != nullptr);
        if (one.give_way < 0) item.null("give_way");
        else item.flag("give_way", one.give_way == 1);
        yyjson_mut_arr_append(list, item.value());
    }
    out.put("traffic", list);
    return out.value();
}

yyjson_mut_val* Episode::tell_lanes_beside(yyjson_mut_doc* doc) const {
    yyjson_mut_val* list = yyjson_mut_arr(doc);
    const Body& ego = *look_.ego;
    const Lane* lane = ego.lane ? place_.lane(*ego.lane) : nullptr;
    if (!lane || lane->way.empty()) return list;
    const Point middle = point_at(lane->line, lane->length / 2);
    struct Beside { const Lane* lane; double offset; };
    std::vector<Beside> beside;
    for (const auto& other : place_.lanes) {
        if (other.get() == lane || other->way != lane->way || other->direction != lane->direction || other->start_node != lane->start_node ||
            other->end_node != lane->end_node) continue;
        beside.push_back({other.get(), -project(other->line, middle).left});  // of my lane seen from the other: the other is on the far side
    }
    std::stable_sort(beside.begin(), beside.end(), [](const Beside& a, const Beside& b) { return std::fabs(a.offset) < std::fabs(b.offset); });
    for (const auto& [other, offset] : beside) {
        Tree row = object(doc);
        row.text("lane_id", other->id);
        row.text("side", offset > 0 ? "left" : "right");
        row.number("offset_m", std::fabs(offset));
        for (const Zone& zone : place_.zones) {
            if (zone.source_lane != lane->id || zone.target_lane != other->id) continue;
            row.text("zone_id", zone.id);
            row.point("change_from_s_m", {zone.from, zone.until});
            break;
        }
        // ASSUMED: lanes of one road section share their station, so the gap is the difference of s_m less the half lengths.
        const Body *leader = nullptr, *follower = nullptr;
        const auto gap = [&](const Body& body) { return std::fabs(body.s - ego.s) - (body.length + ego.length) / 2; };
        for (const Body& body : bodies_) {
            if (body.loose || !body.lane || *body.lane != other->id || *body.id == *ego.id) continue;
            if (body.s >= ego.s && (!leader || gap(body) < gap(*leader))) leader = &body;
            if (body.s < ego.s && (!follower || gap(body) < gap(*follower))) follower = &body;
        }
        for (const auto& [key, body] : {std::pair{"leader", leader}, std::pair{"follower", follower}}) {
            if (!body) {
                row.null(key);
                continue;
            }
            Tree item = object(doc);
            item.text("id", *body->id);
            item.number("gap_m", gap(*body));
            item.number("speed_mps", body->speed);
            row.put(key, item.value());
        }
        yyjson_mut_arr_append(list, row.value());
    }
    return list;
}

yyjson_mut_val* Episode::tell_crosswalks(yyjson_mut_doc* doc) const {
    if (!place_.crosswalks) return yyjson_mut_null(doc);  // not loaded, which is not: there are none
    const double front = look_.front;
    struct Ahead { const Crosswalk* walk; double at; };
    std::vector<Ahead> ahead;
    for (const Crosswalk& walk : *place_.crosswalks) {
        double first = kNone;
        for (const Piece& piece : look_.rest) {
            if (!std::isnan(first)) break;
            if (!piece.points || piece.end < front || piece.start > front + kAhead) continue;
            const Line& line = *piece.points;
            double run = 0;
            for (std::size_t i = 1; i < line.size() && std::isnan(first); ++i) {
                const double length = js::hypot({line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]});
                for (std::size_t j = 1; j < walk.path.size() && std::isnan(first); ++j) {
                    first = piece.start + run + crossing(line[i - 1], line[i], walk.path[j - 1], walk.path[j]) * length;
                }
                run += length;
            }
        }
        if (std::isnan(first) || first < front - 2 || first > front + kAhead) continue;
        ahead.push_back({&walk, std::max(0.0, first - front)});
    }
    std::stable_sort(ahead.begin(), ahead.end(), [](const Ahead& a, const Ahead& b) { return a.at < b.at; });
    std::optional<Sight> sight;
    if (place_.visibility) sight.emplace(place_.buildings ? &*place_.buildings : nullptr, *look_.ego, bodies_);
    yyjson_mut_val* list = yyjson_mut_arr(doc);
    for (const auto& [walk, at] : ahead) {
        Tree row = object(doc);
        row.text("id", walk->id);
        row.number("distance_m", at);
        if (walk->group) {
            row.text("signal_group_id", *walk->group);
            // The colour of no light but the one the car faces next.
            const bool faced = place_.ground_truth || (look_.lit && look_.lit->group == *walk->group);
            row.put("signal", faced ? tell_signal(doc, *walk->group, nullptr) : yyjson_mut_null(doc));
        }
        yyjson_mut_val* people = yyjson_mut_arr(doc);
        for (const Body& body : bodies_) {
            if (!body.crosswalk || *body.crosswalk != walk->id) continue;
            Tree person = object(doc);
            person.text("id", *body.id);
            person.point("position_m", {body.x, body.y, body.z});
            person.point("velocity_mps", {body.vx, body.vy, body.vz});
            if (sight) {
                const char* hidden_by = sight->hidden_by(body);
                person.flag("visible", !hidden_by);
                if (hidden_by) person.text("hidden_by", hidden_by);
            }
            yyjson_mut_arr_append(people, person.value());
        }
        row.put("pedestrians", people);
        yyjson_mut_arr_append(list, row.value());
    }
    return list;
}

yyjson_mut_val* Episode::tell_route(yyjson_mut_doc* doc, yyjson_mut_val* frame_ego) const {
    if (!look_.has_route) return yyjson_mut_null(doc);
    Tree out = object(doc);
    yyjson_mut_val* ids = yyjson_mut_arr(doc);
    for (const Piece& piece : look_.rest) if (piece.lane) yyjson_mut_arr_add_str(doc, ids, piece.lane->c_str());
    out.put("route_lane_ids", ids);
    out.text("destination_lane_id", driven_.lanes.back());
    const Junction* junction = look_.junction ? &*look_.junction : nullptr;
    out.text_or_null("next_movement_id", junction ? junction->row->id.c_str() : nullptr);
    out.number_or_null("distance_to_movement_m", junction ? junction->distance : kNone);
    out.text_or_null("next_signal_group_id", look_.lit ? look_.lit->group.c_str() : nullptr);
    yyjson_mut_val* options = yyjson_mut_arr(doc);
    for (const LaneOption& option : look_.options) {
        Tree row = object(doc);
        row.text("zone_id", option.zone->id);
        row.text("target_lane_id", option.zone->target_lane);
        row.point("source_s_m", {option.from, option.until});
        row.flag("accepted", option.accepted);
        if (!option.accepted) row.text("refusal", option.refusal);
        yyjson_mut_arr_append(options, row.value());
    }
    out.put("lane_change_options", options);
    out.number_or_null("cruise_speed_mps", place_.cruise.value_or(kNone));
    out.number("route_s_m", look_.station);
    out.number("remaining_route_m", std::max(0.0, driven_.route_length - look_.station));
    if (look_.stop) {
        Tree stop = object(doc);
        stop.text("stop_line_id", look_.stop->line->id);
        stop.text("lane_id", *look_.stop->lane);
        stop.number("distance_m", look_.stop->distance);
        out.put("stop_line", stop.value());
    } else {
        out.null("stop_line");
    }
    if (look_.lit) {
        Tree light = object(doc);
        light.text("movement_id", look_.lit->id);
        light.number("distance_m", look_.lit_distance);
        out.put("signal", tell_signal(doc, look_.lit->group, light.value()));
    } else {
        out.null("signal");
    }
    out.null("countdown_shown_s");  // no data says which signals show one
    out.put("junction", tell_junction(doc));
    out.number_or_null("speed_limit_mps", look_.limit.speed.value_or(kNone));
    out.text_or_null("speed_limit_basis", look_.limit.basis);
    yyjson_mut_val* limits = yyjson_mut_arr(doc);
    for (const auto& [distance, speed] : look_.limits) {
        Tree row = object(doc);
        row.number("distance_m", distance);
        row.number("speed_limit_mps", speed);
        yyjson_mut_arr_append(limits, row.value());
    }
    out.put("speed_limits_ahead", limits);
    out.put("lanes_beside", tell_lanes_beside(doc));
    if (look_.leader) {
        Tree leader = object(doc);
        leader.text("id", *look_.leader->id);
        leader.number("gap_m", look_.leader_gap);
        leader.number("speed_mps", look_.leader->speed);
        out.put("leader", leader.value());
    } else {
        out.null("leader");
    }
    out.number("around_m", kAhead);
    out.put("crosswalks", tell_crosswalks(doc));
    yyjson_mut_val* wait = yyjson_mut_obj_get(frame_ego, "wait_reason");
    out.put("wait_reason", wait ? yyjson_mut_val_mut_copy(doc, wait) : yyjson_mut_null(doc));
    if (options_.route_points) {
        yyjson_mut_val* points = yyjson_mut_arr(doc);
        for (const auto& [x, y] : look_.points) {
            yyjson_mut_val* point = yyjson_mut_arr_add_arr(doc, points);
            yyjson_mut_arr_add_real(doc, point, x);
            yyjson_mut_arr_add_real(doc, point, y);
        }
        out.put("points_ahead_m", points);
    }
    // Whom the car waits for. A vehicle the driver cannot see is not named.
    if (driven_.wait.empty()) {
        out.null("waiting_for");
    } else {
        const bool seen = !driven_.wait_vehicle.empty() && (place_.ground_truth || std::any_of(look_.objects.begin(), look_.objects.end(),
            [&](const Object& row) { return *row.body->id == driven_.wait_vehicle && row.visible; }));
        const bool unseen = !driven_.wait_vehicle.empty() && !seen;
        Tree wait_for = object(doc);
        wait_for.text("reason", driven_.wait);
        if (seen) wait_for.text("vehicle_id", driven_.wait_vehicle);
        if (unseen) wait_for.flag("unseen_vehicle", true);
        if (!driven_.wait_movement.empty()) wait_for.text("movement_id", driven_.wait_movement);
        if (!driven_.wait_light.empty()) wait_for.text("light", driven_.wait_light);
        const std::string words = wait_text(driven_.wait, seen ? driven_.wait_vehicle : std::string(), unseen, driven_.wait_light);
        wait_for.put("text", yyjson_mut_strcpy(doc, words.c_str()));
        out.put("waiting_for", wait_for.value());
    }
    return out.value();
}

yyjson_mut_val* Episode::tell_observation(yyjson_mut_doc* doc, yyjson_mut_val* frame) const {
    yyjson_mut_val* core = yyjson_mut_obj_get(frame, "observation");
    std::vector<yyjson_mut_val*> agents, loose;
    std::size_t index, count;
    yyjson_mut_val* item;
    yyjson_mut_arr_foreach(yyjson_mut_obj_get(core, "agents"), index, count, item) agents.push_back(item);
    yyjson_mut_arr_foreach(yyjson_mut_obj_get(core, "physics_objects"), index, count, item) loose.push_back(item);
    const bool all = place_.ground_truth;
    const Body* me = look_.ego;
    yyjson_mut_val* frame_ego = me ? agents[me->row] : nullptr;

    Tree out = object(doc);
    if (me) {
        Tree ego = object(doc);
        tell_body(doc, ego, *me, frame_ego, true);
        if (std::isnan(me->lateral)) ego.number("lateral_offset_m", 0);
        ego.number("heading_rad", me->yaw);
        ego.number("speed_mps", me->speed);
        ego.number_or_null("acceleration_mps2", applied_ ? applied_->acceleration_mps2 + 0.0 : kNone);
        ego.null("yaw_rate_rps");  // the core reports none
        ego.number_or_null("route_s_m", look_.has_route ? look_.station : controllable_ ? progress_ : kNone);
        ego.number_or_null("remaining_route_m", look_.has_route ? std::max(0.0, driven_.route_length - look_.station) : kNone);
        if (options_.pedals) {
            ego.number("steer_rad", driven_.steer);
            ego.flag("on_route", driven_.on_route);
            Tree off = object(doc);
            off.number("beyond_edge_m", off_now_);
            off.number("distance_m", off_distance_);
            off.number("duration_s", off_duration_);
            ego.put("off_road", off.value());
        }
        out.put("ego", ego.value());
    } else {
        out.null("ego");
    }

    yyjson_mut_val* objects = yyjson_mut_arr(doc);
    for (const Object& row : look_.objects) {
        Tree one = object(doc);
        tell_body(doc, one, *row.body, row.body->loose ? loose[row.body->row] : agents[row.body->row], all);
        one.number("distance_m", row.distance);
        Tree relative = object(doc);
        relative.point("position_m", {row.x, row.y, row.z});
        relative.number("yaw_rad", row.yaw);
        relative.point("velocity_mps", {row.vx, row.vy, row.vz});
        one.put("relative", relative.value());
        if (place_.visibility) {
            one.flag("visible", row.visible);
            if (!row.visible) one.text("hidden_by", row.hidden_by);
        }
        yyjson_mut_arr_append(objects, one.value());
    }
    out.put("objects", objects);
    out.put("route", tell_route(doc, frame_ego));

    // The colour of no light but the one the car faces next.
    const std::string* faced = look_.lit ? &look_.lit->group : nullptr;
    Tree signals = object(doc);
    for (const auto& row : step_.observation.signals) {
        if (all || (faced && row.signal_group_id == *faced)) signals.put(row.signal_group_id.c_str(), tell_signal(doc, row.signal_group_id, nullptr));
    }
    out.put("signals", signals.value());
    if (yyjson_mut_val* faults = yyjson_mut_obj_get(core, "signal_faults")) {
        yyjson_mut_val* rows = yyjson_mut_arr(doc);
        yyjson_mut_arr_foreach(faults, index, count, item) {
            if (all) {
                yyjson_mut_arr_append(rows, yyjson_mut_val_mut_copy(doc, item));
                continue;
            }
            if (!faced || !is(item, "signal_group_id", *faced)) continue;
            yyjson_mut_val* row = yyjson_mut_val_mut_copy(doc, item);
            yyjson_mut_val *tick = yyjson_mut_obj_remove_key(row, "tick"), *until = yyjson_mut_obj_remove_key(row, "until_tick");
            if (place_.signal_timing) {
                if (tick) yyjson_mut_obj_add_val(doc, row, "tick", tick);
                if (until) yyjson_mut_obj_add_val(doc, row, "until_tick", until);
            }
            yyjson_mut_arr_append(rows, row);
        }
        out.put("signal_faults", rows);
    }
    if (yyjson_mut_val* told = yyjson_mut_obj_get(core, "weather")) {
        Tree weather = object(doc);
        yyjson_mut_val *ambient = yyjson_mut_obj_get(told, "ambient"), *volumes = yyjson_mut_obj_get(told, "volumes");
        weather.put("ambient", ambient ? yyjson_mut_val_mut_copy(doc, ambient) : yyjson_mut_null(doc));
        weather.put("volumes", volumes ? yyjson_mut_val_mut_copy(doc, volumes) : yyjson_mut_arr(doc));
        out.put("weather", weather.value());
    } else {
        out.null("weather");
    }
    if (yyjson_mut_val* scans = yyjson_mut_obj_get(core, "range_measurements")) {
        yyjson_mut_val* rows = yyjson_mut_arr(doc);
        yyjson_mut_arr_foreach(scans, index, count, item) {
            if (is(item, "mount_agent_id", place_.ego)) yyjson_mut_arr_append(rows, yyjson_mut_val_mut_copy(doc, item));
        }
        out.put("range_measurements", rows);
    }
    if (me && place_.visibility) {
        Tree visibility = object(doc);
        visibility.text("model", "line-of-sight-v1");
        if (place_.buildings) visibility.number("buildings", double(place_.buildings->size()));
        else visibility.text("buildings", "no_data");
        out.put("visibility", visibility.value());
    }
    return out.value();
}

yyjson_mut_val* Episode::tell_incidents(yyjson_mut_doc* doc) const {
    yyjson_mut_val* list = yyjson_mut_arr(doc);
    for (const Incident& one : incidents_) {
        Tree row = object(doc);
        row.text("type", one.type);
        if (one.bit == JD_COLLISION) {
            row.texts("other_ids", one.others);
            if (!one.kind.empty()) row.text("kind", one.kind);
            if (!one.severity.empty()) row.text("severity", one.severity);
            row.number_or_null("relative_speed_mps", one.speed);
        } else if (one.bit == JD_OFF_ROAD) {
            row.number("beyond_edge_m", one.beyond);
        } else {
            row.text_or_null("movement_id", one.movement.empty() ? nullptr : one.movement.c_str());
            row.number_or_null("speed_mps", one.speed);
            if (!one.reason.empty()) row.text("reason", one.reason);
        }
        yyjson_mut_arr_append(list, row.value());
    }
    return list;
}

const std::string& Episode::reply(bool with_obs) {
    if (!started_) throw DriveError("protocol", "no step to tell of before reset");
    const Doc holder(yyjson_mut_doc_new(nullptr));
    yyjson_mut_doc* doc = holder.get();
    const Doc frame(with_obs ? world::frame_document(step_) : nullptr);
    Tree out = object(doc);
    out.number("tick", double(result_.tick));
    if (!stepped_) out.number("time_ns", 0);
    out.number("world_tick", double(tick_));
    if (!stepped_) out.text("scenario_sha256", place_.scenario_sha256);
    if (with_obs) out.put("obs", tell_observation(doc, yyjson_mut_doc_get_root(frame.get())));
    std::string frames, actions;
    if (stepped_) {
        Tree applied = object(doc);
        applied.number_or_null("requested_speed_cap_mps", result_.requested_speed_cap_mps);
        if (applied_ && applied_->has_lane_change_request) {
            Tree request = object(doc);
            request.text("zone_id", applied_->lane_change_request_zone_id);
            request.text("status", applied_->lane_change_request_status);
            if (!applied_->lane_change_request_reason.empty()) request.text("reason", applied_->lane_change_request_reason);
            applied.put("lane_change_request", request.value());
        } else {
            applied.null("lane_change_request");
        }
        applied.number_or_null("requested_target_speed_mps", result_.requested_target_speed_mps);
        applied.number_or_null("requested_acceleration_mps2", result_.requested_acceleration_mps2);
        applied.number_or_null("requested_lateral_offset_m", result_.requested_lateral_offset_m);
        applied.number_or_null("lateral_offset_m", result_.lateral_offset_m);
        if (result_.lateral_rate_limited < 0) applied.null("lateral_rate_limited");
        else applied.flag("lateral_rate_limited", result_.lateral_rate_limited);
        if (options_.pedals) {
            applied.number("steer_rad", pedals_[0]);
            applied.number("throttle", pedals_[1]);
            applied.number("brake", pedals_[2]);
        }
        out.put("applied", applied.value());
        out.put("rejected", yyjson_mut_arr(doc));
        out.null("shield");
        yyjson_mut_val* events = yyjson_mut_arr(doc);
        for (yyjson_mut_val* event : own_events_) yyjson_mut_arr_append(events, yyjson_mut_val_mut_copy(doc, event));
        out.put("events", events);
        Tree reward = object(doc);
        reward.number("progress_m", result_.progress_m);
        out.put("reward_terms", reward.value());
        static constexpr const char* kEnds[] = {nullptr, "goal_reached", "ego_collision", "ego_blocked", "time_limit", "scenario_ended", "engine_error"};
        out.flag("terminated", result_.end == JD_GOAL_REACHED || result_.end == JD_EGO_COLLISION);
        out.flag("truncated", result_.end == JD_EGO_BLOCKED || result_.end == JD_TIME_LIMIT || result_.end == JD_SCENARIO_ENDED);
        out.text_or_null("end_reason", kEnds[result_.end]);
        out.text_or_null("end_detail", end_detail_.empty() ? nullptr : end_detail_.c_str());
        out.null("map_update");
        out.put("incidents", tell_incidents(doc));
        std::vector<std::string> judged{"collision", "off_road"};
        if (driven_.on_route) judged.insert(judged.end(), {"red_light", "stop_sign"});
        if (driven_.on_route && options_.pedals) judged.push_back("right_of_way");
        yyjson_mut_val* kinds = yyjson_mut_arr(doc);
        for (const auto& kind : judged) yyjson_mut_arr_add_strcpy(doc, kinds, kind.c_str());
        out.put("judged", kinds);
        if (result_.end != JD_RUNNING && frames_hash_) {
            frames = frames_hash_->hex();
            actions = actions_hash_->hex();
            Tree hashes = object(doc);
            hashes.text("scenario_sha256", place_.scenario_sha256);
            hashes.text("actions_sha256", actions);
            hashes.text("frames_sha256", frames);
            out.put("episode_hashes", hashes.value());
        }
    }
    reply_.clear();
    js::append_json(reply_, out.value());
    return reply_;
}

const std::string& Episode::scene() {
    if (!started_) throw DriveError("protocol", "no scene to tell of before reset");
    record_ = written(Doc(world::scene_document(*scenario_)));
    return record_;
}

const std::string& Episode::frame() {
    if (!started_ || result_.end == JD_ENGINE_ERROR) throw DriveError("protocol", "no frame to tell of before reset, or after the core stopped");
    record_ = written(Doc(world::frame_document(step_)));
    return record_;
}

}  // namespace junction::drive
