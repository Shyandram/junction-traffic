#include "world/route.h"
#include "world/turn_speed.h"
#include "world/profile.h"

#include <algorithm>
#include <cmath>
#include <deque>
#include <limits>
#include <map>
#include <queue>
#include <stdexcept>

namespace junction::world {
namespace {

constexpr double kSeamToleranceM = 0.05;
constexpr double kDefaultFreeFlowMps = 50.0 / 3.6;

double vec_distance(const Vec3& a, const Vec3& b) noexcept {
    return std::hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

bool is_finite_vec3(const Vec3& v) noexcept {
    return std::isfinite(v[0]) && std::isfinite(v[1]) && std::isfinite(v[2]);
}

void validate_polyline(const std::vector<Vec3>& points, const std::string& label) {
    if (points.size() < 2 || !is_finite_vec3(points.front())) {
        throw std::runtime_error(label);
    }
    for (std::size_t i = 1; i < points.size(); ++i) {
        if (!is_finite_vec3(points[i])) throw std::runtime_error(label);
        const double len = vec_distance(points[i - 1], points[i]);
        if (!std::isfinite(len) || len <= 0.0) throw std::runtime_error(label);
    }
}

double polyline_length(const std::vector<Vec3>& points) noexcept {
    double total = 0.0;
    for (std::size_t i = 1; i < points.size(); ++i) {
        total += vec_distance(points[i - 1], points[i]);
    }
    return total;
}

std::unique_ptr<Segment> make_segment(
    std::size_t key,
    const std::vector<Vec3>& points,
    SegmentLocation location,
    bool has_speed_limit,
    double speed_limit_mps) {
    auto seg = std::make_unique<Segment>();
    seg->key = key;
    seg->location = std::move(location);
    seg->has_speed_limit = has_speed_limit;
    seg->speed_limit_mps = speed_limit_mps;
    double length = 0.0;
    for (std::size_t i = 1; i < points.size(); ++i) {
        const Vec3& start = points[i - 1];
        const Vec3 delta{
            points[i][0] - start[0],
            points[i][1] - start[1],
            points[i][2] - start[2],
        };
        const double dist = std::hypot(delta[0], delta[1], delta[2]);
        if (dist == 0.0) continue;
        const double end = length + dist;
        if (!std::isfinite(end) || end <= length) {
            throw std::runtime_error("Invalid route path length");
        }
        seg->spans.push_back(Span{start, {delta[0] / dist, delta[1] / dist, delta[2] / dist}, length, end});
        length = end;
    }
    seg->length = length;
    return seg;
}

constexpr double kPi = 3.14159265358979323846;
// Ground per station of a body offset towards the centre of a turn never drops below this: an offset at or beyond the radius
// has no physical meaning, this only keeps the station advance finite. [numerical guard]
constexpr double kMinGroundPerStation = 0.25;

double wrap_angle(double angle) noexcept { return std::remainder(angle, 2 * kPi); }

std::optional<double> heading_of(const std::vector<Vec3>& points, bool at_end) {
    for (std::size_t n = 1; n < points.size(); ++n) {
        const std::size_t i = at_end ? points.size() - n : n;
        const double dx = points[i][0] - points[i - 1][0], dy = points[i][1] - points[i - 1][1];
        if (dx != 0 || dy != 0) return std::atan2(dy, dx);
    }
    return std::nullopt;
}

// Vertex headings of a tangent-continuous path: the lane headings at its ends, the mean of the two chords inside it.
void set_curve(Segment& segment, double radius, double entry_yaw, double exit_yaw) {
    const auto yaw = [](const Span& span) { return std::atan2(span.direction[1], span.direction[0]); };
    auto& headings = segment.vertex_yaw;
    headings.reserve(segment.spans.size() + 1);
    headings.push_back(entry_yaw);
    for (std::size_t i = 1; i < segment.spans.size(); ++i) {
        const double before = yaw(segment.spans[i - 1]);
        headings.push_back(before + wrap_angle(yaw(segment.spans[i]) - before) / 2);
    }
    headings.push_back(exit_yaw);
    segment.curve_radius = radius;
    for (std::size_t i = 0; i < segment.spans.size(); ++i) {
        const double turn = wrap_angle(headings[i + 1] - headings[i]);
        if (turn > 0) segment.curve_left = true;
        if (turn < 0) segment.curve_right = true;
    }
    segment.turn_radius = turn_radius(segment);
}


double ground_per_station(const Segment& segment, std::size_t index, double offset) noexcept {
    if (segment.vertex_yaw.empty()) return 1.0;
    const Span& span = segment.spans[index];
    const double limit = 1.0 / segment.curve_radius;
    const double curvature = std::clamp(
        wrap_angle(segment.vertex_yaw[index + 1] - segment.vertex_yaw[index]) / (span.end - span.offset), -limit, limit);
    return std::max(kMinGroundPerStation, 1.0 - curvature * offset);
}

// Calls visit(station length, ground per station) for the pieces of the route ahead of `from` until it returns false.
template <typename Visit>
void visit_ground(const Route& route, double from, double offset, Visit visit) noexcept {
    for (const auto& part : route.parts) {
        if (part.end <= from) continue;
        const auto& segment = *part.segment;
        if (segment.vertex_yaw.empty()) {
            if (!visit(part.end - std::max(from, part.offset), 1.0)) return;
            continue;
        }
        for (std::size_t i = 0; i < segment.spans.size(); ++i) {
            const double start = part.offset + segment.spans[i].offset, end = part.offset + segment.spans[i].end;
            if (end <= from) continue;
            if (!visit(end - std::max(from, start), ground_per_station(segment, i, offset))) return;
        }
    }
}

std::size_t span_index_at(const std::vector<Span>& spans, double distance) noexcept {
    std::size_t low = 0;
    std::size_t high = spans.size() - 1;
    while (low < high) {
        const std::size_t mid = low + (high - low) / 2;
        if (distance < spans[mid].end) high = mid;
        else low = mid + 1;
    }
    return low;
}

bool applies_to(const TurnRestriction& rule, const std::string& type) {
    return (rule.applies_to.empty() || rule.applies_to.count(type)) && !rule.exceptions.count(type);
}

}  // namespace

namespace {

// For Segment::apart_from: station s runs along `path` and on into `then`, its exit lane; `other` leaves the same point. Plan view.
Segment::Apart apart_profile(const Segment& path, const Segment& then, const Segment& other) {
    const auto samples = static_cast<std::size_t>((path.length + then.length) / return_step_m) + 1;
    Segment::Apart out{std::vector<double>(samples), std::vector<double>(samples)};
    for (std::size_t k = 0; k < samples; ++k) {
        double s = k * return_step_m;
        const Segment& on = s > path.length ? then : path;
        if (s > path.length) s -= path.length;
        std::size_t i = 0;
        while (i + 1 < on.spans.size() && on.spans[i].end <= s) ++i;
        const Span& at = on.spans[i];
        const double along = std::clamp(s - at.offset, 0.0, at.end - at.offset);
        const double x = at.start[0] + at.direction[0] * along, y = at.start[1] + at.direction[1] * along;
        double away = std::numeric_limits<double>::infinity();
        for (const Span& span : other.spans) {
            const double dx = span.direction[0], dy = span.direction[1], n = dx * dx + dy * dy;
            const double t = n > 0 ? std::clamp(((x - span.start[0]) * dx + (y - span.start[1]) * dy) / n, 0.0, span.end - span.offset) : 0.0;
            away = std::min(away, std::hypot(x - span.start[0] - t * dx, y - span.start[1] - t * dy));
        }
        out.nearest[k] = away;
        out.furthest[k] = k ? std::max(out.furthest[k - 1], away) : away;
    }
    for (std::size_t k = samples; k-- > 1;) out.nearest[k - 1] = std::min(out.nearest[k - 1], out.nearest[k]);
    return out;
}

}  // namespace

void LaneNetwork::build(std::vector<LaneInput> lanes, std::vector<MovementInput> movements, RoutingMode routing,
                        std::vector<TurnRestriction> restrictions, const std::vector<VehicleProfile>& class_sizes) {
    routing_ = routing;
    turn_restrictions_ = std::move(restrictions);
    scheduled_turn_indices_.clear();
    static_turn_starts_.clear();
    for (std::size_t i = 0; i < turn_restrictions_.size(); ++i) {
        const auto& rule = turn_restrictions_[i];
        if (rule.windows.empty()) {
            for (const auto& lane : rule.lane_groups.front()) static_turn_starts_[lane].push_back(i);
        } else {
            scheduled_turn_indices_.push_back(i);
        }
    }
    lanes_.clear();
    projection_segments_.clear();
    std::size_t next_segment_key = 0;
    const bool weighted = routing_ != RoutingMode::LaneCount;
    const auto max_type_width = [&class_sizes](const std::unordered_set<std::string>& types) {
        double w = 0.0;
        for (const auto& p : class_sizes) {
            if (types.count(p.type) > 0) w = std::max(w, p.width_m);
        }
        return w;
    };

    for (auto& lane : lanes) {
        validate_polyline(lane.centerline_m, "Invalid centerline: " + lane.id);
        std::unordered_set<std::string> succ_seen;
        for (const auto& s : lane.successors) {
            if (!succ_seen.insert(s).second) {
                throw std::runtime_error("Duplicate successor lane: " + lane.id);
            }
        }
        if (lane.has_speed_limit && (!std::isfinite(lane.speed_limit_mps) || lane.speed_limit_mps <= 0.0)) {
            throw std::runtime_error("Invalid lane speed limit: " + lane.id);
        }
        LaneNode node;
        SegmentLocation loc;
        loc.kind = SegmentLocation::Kind::Lane;
        loc.lane_id = lane.id;
        node.segment = make_segment(next_segment_key++, lane.centerline_m, std::move(loc), false, 0.0);
        if (weighted) {
            const double len = polyline_length(lane.centerline_m);
            node.speed = lane.has_speed_limit ? lane.speed_limit_mps : kDefaultFreeFlowMps;
            node.cost = routing_ == RoutingMode::Distance ? len : len / node.speed;
        }
        std::string id = lane.id;
        node.input = std::move(lane);
        const double max_w = max_type_width(node.input.allowed_types);
        const double hw = std::max(node.input.has_width ? node.input.width_m : 0.0, max_w) * 0.5;
        if (hw > 0.0) {
            projection_segments_.push_back(SegmentProjectionInfo{node.segment.get(), hw});
        }
        lanes_.emplace(std::move(id), std::move(node));
    }

    for (const auto& [id, node] : lanes_) {
        for (const auto& succ : node.input.successors) {
            if (lanes_.find(succ) == lanes_.end()) {
                throw std::runtime_error("Unknown successor lane: " + succ);
            }
        }
    }

    std::unordered_map<std::string, const MovementInput*> movement_by_pair;
    for (const auto& movement : movements) {
        auto in_it = lanes_.find(movement.incoming_lane_id);
        auto out_it = lanes_.find(movement.outgoing_lane_id);
        if (in_it == lanes_.end() || out_it == lanes_.end()) {
            throw std::runtime_error("Unknown movement lane in movement: " + movement.id);
        }
        const auto& succs = in_it->second.input.successors;
        if (std::find(succs.begin(), succs.end(), movement.outgoing_lane_id) == succs.end()) {
            throw std::runtime_error("Undeclared successor for movement: " + movement.id);
        }
        validate_polyline(movement.path_m, "Invalid movement path: " + movement.id);
        if (vec_distance(in_it->second.input.centerline_m.back(), movement.path_m.front()) > kSeamToleranceM ||
            vec_distance(movement.path_m.back(), out_it->second.input.centerline_m.front()) > kSeamToleranceM) {
            throw std::runtime_error("Disconnected movement path: " + movement.id);
        }
        if (movement.has_speed_limit &&
            (!std::isfinite(movement.speed_limit_mps) || movement.speed_limit_mps <= 0.0)) {
            throw std::runtime_error("Invalid movement speed limit: " + movement.id);
        }
        const std::string pair_key = movement.incoming_lane_id + '\0' + movement.outgoing_lane_id;
        if (!movement_by_pair.emplace(pair_key, &movement).second) {
            throw std::runtime_error("Ambiguous movement: " + movement.incoming_lane_id + " -> " + movement.outgoing_lane_id);
        }
    }

    for (auto& [id, from_node] : lanes_) {
        for (const auto& succ : from_node.input.successors) {
            const auto& to_node = lanes_.at(succ);
            const std::string pair_key = id + '\0' + succ;
            auto m_it = movement_by_pair.find(pair_key);
            const MovementInput* movement = m_it == movement_by_pair.end() ? nullptr : m_it->second;
            if (!movement) {
                if (vec_distance(from_node.input.centerline_m.back(), to_node.input.centerline_m.front()) > kSeamToleranceM) {
                    throw std::runtime_error("Disconnected lane seam: " + id + " -> " + succ);
                }
            }
            std::vector<Vec3> pts;
            pts.push_back(from_node.input.centerline_m.back());
            if (movement) {
                pts.insert(pts.end(), movement->path_m.begin(), movement->path_m.end());
            }
            pts.push_back(to_node.input.centerline_m.front());

            SegmentLocation loc;
            if (movement) {
                loc.kind = SegmentLocation::Kind::Movement;
                loc.movement_id = movement->id;
            } else {
                loc.kind = SegmentLocation::Kind::Connector;
                loc.from_lane_id = id;
                loc.to_lane_id = succ;
            }
            auto seg = make_segment(
                next_segment_key++,
                pts,
                std::move(loc),
                movement && movement->has_speed_limit,
                movement ? movement->speed_limit_mps : 0.0);
            if (movement && movement->curve_min_radius_m > 0.0 && !seg->spans.empty()) {
                const auto entry = heading_of(from_node.input.centerline_m, true);
                const auto exit = heading_of(to_node.input.centerline_m, false);
                if (entry && exit) set_curve(*seg, movement->curve_min_radius_m, *entry, *exit);
            }
            if (seg->has_speed_limit && seg->length <= 0.0) {
                throw std::runtime_error("Movement speed limit requires a nonzero path: " + movement->id);
            }
            if (weighted && movement) {
                const double len = polyline_length(movement->path_m);
                const double spd = movement->has_speed_limit
                    ? movement->speed_limit_mps
                    : std::min(from_node.speed, to_node.speed);
                from_node.link_costs[succ] = routing_ == RoutingMode::Distance ? len : len / spd;
            }
            std::unordered_set<std::string> shared_types;
            for (const auto& t : from_node.input.allowed_types) {
                if (to_node.input.allowed_types.count(t) > 0) shared_types.insert(t);
            }
            const double link_hw = max_type_width(shared_types) * 0.5;
            if (link_hw > 0.0 && seg->length > 0.0) {
                projection_segments_.push_back(SegmentProjectionInfo{seg.get(), link_hw});
            }
            from_node.links.emplace(succ, std::move(seg));
        }
    }
    for (auto& [id, node] : lanes_) {
        for (auto& [to, path] : node.links) {
            for (const auto& [other_to, other] : node.links) {
                if (path == other || (path->curve_radius <= 0 && other->curve_radius <= 0)) continue;
                path->apart_from.emplace(other.get(), apart_profile(*path, *lanes_.at(to).segment, *other));
            }
        }
    }
}

void LaneNetwork::set_lane_types(const std::string& id, std::unordered_set<std::string> types) {
    lanes_.at(id).input.allowed_types = std::move(types);
}

bool LaneNetwork::has_lane(const std::string& id) const {
    return lanes_.find(id) != lanes_.end();
}

double LaneNetwork::lane_length(const std::string& id) const {
    return lanes_.at(id).segment->length;
}

std::optional<double> LaneNetwork::lane_width(const std::string& id) const {
    const auto& node = lanes_.at(id);
    if (!node.input.has_width) return std::nullopt;
    return node.input.width_m;
}

const Segment* LaneNetwork::lane_segment(const std::string& id) const {
    return lanes_.at(id).segment.get();
}

std::optional<std::vector<std::string>> LaneNetwork::find_route(
    const std::string& start_id,
    const std::string& end_id,
    const std::string& agent_type,
    const std::unordered_set<std::string>* excluded_lanes,
    const std::vector<std::string>& prefix_lanes,
    const std::unordered_map<std::string, double>* delays) const {
    auto start_it = lanes_.find(start_id);
    if (start_it == lanes_.end()) throw std::runtime_error("Unknown route start: " + start_id);
    auto end_it = lanes_.find(end_id);
    if (end_it == lanes_.end()) throw std::runtime_error("Unknown route end: " + end_id);

    if (start_it->second.input.allowed_types.count(agent_type) == 0 ||
        end_it->second.input.allowed_types.count(agent_type) == 0) {
        return std::nullopt;
    }

    if (routing_ == RoutingMode::LaneCount && static_turn_starts_.empty()) {
        std::deque<std::string> queue;
        std::unordered_map<std::string, std::string> previous;
        queue.push_back(start_id);
        previous.emplace(start_id, std::string{});
        while (!queue.empty()) {
            std::string current = std::move(queue.front());
            queue.pop_front();
            if (current == end_id) {
                std::vector<std::string> route;
                for (std::string cur = end_id; !cur.empty(); cur = previous.at(cur)) {
                    route.push_back(cur);
                }
                std::reverse(route.begin(), route.end());
                return route;
            }
            for (const auto& next : lanes_.at(current).input.successors) {
                if (previous.find(next) != previous.end()) continue;
                if (excluded_lanes && excluded_lanes->count(next) > 0) continue;
                if (lanes_.at(next).input.allowed_types.count(agent_type) == 0) continue;
                previous.emplace(next, current);
                queue.push_back(next);
            }
        }
        return std::nullopt;
    }

    TurnProgress initial;
    if (!static_turn_starts_.empty()) {
        auto prefix = prefix_lanes;
        prefix.push_back(start_id);
        auto progress = route_state(prefix, agent_type);
        if (!progress) return std::nullopt;
        initial = std::move(*progress);
    }

    // A via-way restriction can make two routes to the same lane legally different.
    using State = std::pair<std::string, TurnProgress>;
    struct Label {
        State state;
        std::size_t parent;
    };
    const auto no_parent = std::numeric_limits<std::size_t>::max();
    std::vector<Label> labels{{{start_id, std::move(initial)}, no_parent}};
    std::map<State, std::size_t> best{{labels.front().state, 0}};
    using QueueEntry = std::pair<double, std::size_t>;
    std::priority_queue<QueueEntry, std::vector<QueueEntry>, std::greater<QueueEntry>> queue;
    queue.emplace(0.0, 0);
    std::vector<double> costs{0.0};

    while (!queue.empty()) {
        const auto [cost, index] = queue.top();
        queue.pop();
        const auto [lane, progress] = labels[index].state;
        if (index != best.at(labels[index].state)) continue;
        if (lane == end_id) {
            std::vector<std::string> route;
            for (auto current = index; current != no_parent; current = labels[current].parent) {
                route.push_back(labels[current].state.first);
            }
            std::reverse(route.begin(), route.end());
            return route;
        }
        const auto& from_node = lanes_.at(lane);
        for (const auto& next : from_node.input.successors) {
            if (excluded_lanes && excluded_lanes->count(next) > 0) continue;
            const auto& to_node = lanes_.at(next);
            if (to_node.input.allowed_types.count(agent_type) == 0) continue;
            auto next_progress = progress;
            if (!advance_static_turns(next_progress, next, agent_type)) continue;
            const auto link = from_node.link_costs.find(next);
            const double link_cost = link == from_node.link_costs.end() ? 0.0 : link->second;
            double queue_delay = 0.0;
            if (delays) {
                const auto delay = delays->find(next);
                if (delay != delays->end()) queue_delay = delay->second;
            }
            const double total = routing_ == RoutingMode::LaneCount ? cost + 1.0 : cost + to_node.cost + link_cost + queue_delay;
            State state{next, std::move(next_progress)};
            const auto prior = best.find(state);
            if (prior != best.end() && total >= costs[prior->second]) continue;
            const auto next_index = labels.size();
            best[state] = next_index;
            labels.push_back({std::move(state), index});
            costs.push_back(total);
            queue.emplace(total, next_index);
        }
    }
    return std::nullopt;
}

double LaneNetwork::route_cost(const std::vector<std::string>& lanes,
    const std::unordered_map<std::string,double>& delays) const {
    double total = 0;
    for (std::size_t i = 1; i < lanes.size(); ++i) {
        const auto& from = lanes_.at(lanes[i-1]);
        const auto& to = lanes_.at(lanes[i]);
        const auto link = from.link_costs.find(lanes[i]);
        const auto delay = delays.find(lanes[i]);
        total += to.cost + (link == from.link_costs.end() ? 0 : link->second) + (delay == delays.end() ? 0 : delay->second);
    }
    return total;
}

bool LaneNetwork::turn_restricted(const RouteTransition& transition, const std::string& agent_type, int64_t tick) const {
    for (const auto index : transition.scheduled_turns) {
        const auto& rule = turn_restrictions_[index];
        if (!applies_to(rule, agent_type)) continue;
        const auto window = std::lower_bound(rule.windows.begin(), rule.windows.end(), tick,
            [](const TurnWindow& row, int64_t t) { return row.until_tick <= t; });
        if (window != rule.windows.end() && window->tick <= tick) return true;
    }
    return false;
}

bool LaneNetwork::advance_static_turns(TurnProgress& progress, const std::string& lane, const std::string& type) const {
    std::size_t kept = 0;
    for (const auto& [index, group] : progress) {
        const auto& rule = turn_restrictions_[index];
        const bool matches = rule.lane_groups[group].count(lane) > 0;
        const bool last = group + 1 == rule.lane_groups.size();
        if ((rule.only && !matches) || (!rule.only && matches && last)) return false;
        if (matches && !last) progress[kept++] = {index, group + 1};
    }
    progress.resize(kept);
    const auto starts = static_turn_starts_.find(lane);
    if (starts != static_turn_starts_.end()) {
        for (const auto index : starts->second) {
            if (applies_to(turn_restrictions_[index], type)) progress.emplace_back(index, 1);
        }
    }
    return true;
}

std::optional<LaneNetwork::TurnProgress> LaneNetwork::route_state(
    const std::vector<std::string>& lane_ids, const std::string& type) const {
    if (lane_ids.empty()) return std::nullopt;
    TurnProgress progress;
    const LaneNode* previous = nullptr;
    for (const auto& lane : lane_ids) {
        const auto found = lanes_.find(lane);
        if (found == lanes_.end() || !found->second.input.allowed_types.count(type) ||
            (previous && !previous->links.count(lane)) || !advance_static_turns(progress, lane, type)) return std::nullopt;
        previous = &found->second;
    }
    return progress;
}

bool LaneNetwork::allows_route(const std::vector<std::string>& lane_ids, const std::string& type) const {
    return route_state(lane_ids, type).has_value();
}

Route LaneNetwork::build_route(const std::vector<std::string>& lane_ids) const {
    Route route;
    route.lane_ids = lane_ids;
    auto append = [&](const Segment* segment) {
        if (segment->length == 0.0) return;
        const double end = route.length + segment->length;
        if (!std::isfinite(end) || end <= route.length) {
            throw std::runtime_error("Invalid corridor route length");
        }
        route.parts.push_back(RoutePart{segment, route.length, end});
        if (segment->has_speed_limit) route.has_movement_speed_limits = true;
        if (!segment->vertex_yaw.empty()) {
            route.has_curves = true;
            route.has_movement_speed_limits = true;  // the curve's grip limit goes through the same lookahead
        }
        route.length = end;
    };
    for (std::size_t i = 0; i < lane_ids.size(); ++i) {
        const auto& id = lane_ids[i];
        const auto& node = lanes_.at(id);
        if (i > 0) {
            const auto& prev_node = lanes_.at(lane_ids[i - 1]);
            const Segment* connector = prev_node.links.at(id).get();
            const double entry = route.length;
            append(connector);
            route.transitions.push_back(RouteTransition{
                id,
                entry,
                route.length,
                connector->location.kind == SegmentLocation::Kind::Movement ? connector->location.movement_id : std::string{},
                {},
            });
        }
        append(node.segment.get());
    }

    // A via-way restriction depends on the lane sequence that led to the turn.
    for (const auto r : scheduled_turn_indices_) {
        const auto& rule = turn_restrictions_[r];
        for (std::size_t start = 0; start + 1 < lane_ids.size(); ++start) {
            if (!rule.lane_groups.front().count(lane_ids[start])) continue;
            for (std::size_t group = 1; group < rule.lane_groups.size() && start + group < lane_ids.size(); ++group) {
                const auto lane = start + group;
                const bool matches = rule.lane_groups[group].count(lane_ids[lane]) > 0;
                if ((rule.only && !matches) || (!rule.only && matches && group + 1 == rule.lane_groups.size())) {
                    route.transitions[lane - 1].scheduled_turns.push_back(r);
                }
                if (!matches) break;
            }
        }
    }
    return route;
}

const RoutePart& route_part_at(const Route& route, double position) {
    std::size_t low = 0;
    std::size_t high = route.parts.size() - 1;
    while (low < high) {
        const std::size_t mid = low + (high - low) / 2;
        if (position < route.parts[mid].end) high = mid;
        else low = mid + 1;
    }
    return route.parts[low];
}

Pose pose_at(const Route& route, double position, double speed, bool include_pitch) {
    const RoutePart& part = route_part_at(route, position);
    const double along = position - part.offset;
    const auto& spans = part.segment->spans;
    const auto index = span_index_at(spans, along);
    const Span& span = spans[index];
    const double delta = along - span.offset;
    Pose pose;
    pose.location = part.segment->location;
    pose.s_m = along;
    pose.position_m = {
        span.start[0] + span.direction[0] * delta,
        span.start[1] + span.direction[1] * delta,
        span.start[2] + span.direction[2] * delta,
    };
    const auto horizontal = [](const Vec3& direction) { return direction[0] != 0 || direction[1] != 0; };
    const Vec3* heading = &span.direction;
    if (!horizontal(*heading)) {
        // A vertical road segment has no azimuth. Carry the approach heading
        // across it (or use the departure heading at the start of a path).
        for (std::size_t i = index; i > 0 && !horizontal(*heading); --i) heading = &spans[i - 1].direction;
        for (std::size_t i = index + 1; i < spans.size() && !horizontal(*heading); ++i) heading = &spans[i].direction;
    }
    pose.yaw_rad = std::atan2((*heading)[1], (*heading)[0]);
    const auto& headings = part.segment->vertex_yaw;
    if (!headings.empty()) {
        const double fraction = std::clamp(delta / (span.end - span.offset), 0.0, 1.0);
        pose.yaw_rad = wrap_angle(headings[index] + wrap_angle(headings[index + 1] - headings[index]) * fraction);
    }
    if (include_pitch) {
        pose.pitch_rad = std::atan2(span.direction[2], std::hypot(span.direction[0], span.direction[1]));
    }
    pose.velocity_mps = {
        span.direction[0] * speed,
        span.direction[1] * speed,
        span.direction[2] * speed,
    };
    if (!headings.empty()) {
        const double level = std::hypot(span.direction[0], span.direction[1]) * speed;
        pose.velocity_mps[0] = std::cos(pose.yaw_rad) * level;
        pose.velocity_mps[1] = std::sin(pose.yaw_rad) * level;
    }
    return pose;
}

double ground_between(const Route& route, double from, double to, double offset) noexcept {
    if (!(to > from)) return to - from;
    double left = to - from, ground = 0;
    visit_ground(route, from, offset, [&](double length, double ratio) {
        const double used = std::min(length, left);
        ground += used * ratio;
        left -= used;
        return left > 0;
    });
    return ground + std::max(0.0, left);
}

double station_after(const Route& route, double from, double ground, double offset) noexcept {
    if (!(ground > 0)) return from + ground;
    double left = ground, station = from;
    visit_ground(route, from, offset, [&](double length, double ratio) {
        const double used = std::min(length * ratio, left);
        station += used / ratio;
        left -= used;
        return left > 0;
    });
    return station + std::max(0.0, left);
}

}  // namespace junction::world
