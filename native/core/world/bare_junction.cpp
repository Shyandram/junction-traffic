#include "world/bare_junction.h"

#include "longitudinal.h"
#include "world/world.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <string_view>

namespace junction::world {
namespace {

constexpr double tolerance = 1e-8;
constexpr double infinity = std::numeric_limits<double>::infinity();
constexpr double clearance_sample_m = 0.25;
constexpr double strip_sample_m = 0.25;
constexpr double pass_sample_m = 0.25;
constexpr int pass_steps = 600;

struct Row {
    const Agent* agent;
    std::string_view approach;
    const RoutePart* lane;
    double entry;
    double distance;
    double clearance;
    double braking;
    double reach;
};

struct Group {
    std::vector<Row> approaching;
    std::vector<Row> occupants;
};

struct Footprint {
    double x, y, ux, uy, half_length, half_width, radius;

    double extent(double nx, double ny) const {
        return half_length * std::abs(nx * ux + ny * uy) + half_width * std::abs(ny * ux - nx * uy);
    }
};

std::vector<Footprint> sweep(const Agent& agent, double from, double to) {
    std::vector<Footprint> result;
    // Include both spans at an exact corner, even when the centre does not move.
    for (const auto& part : agent.route.parts) {
        if (part.end < from) continue;
        if (part.offset > to) break;
        for (const auto& span : part.segment->spans) {
            const double start = std::max(from, part.offset + span.offset);
            const double end = std::min(to, part.offset + span.end);
            if (end < start) continue;
            const auto& [dx, dy, dz] = span.direction;
            const double middle = (start + end) / 2 - part.offset - span.offset;
            const double yaw = std::atan2(dy, dx);
            const double length = (agent.profile.length_m + (end - start) * std::hypot(dx, dy)) / 2;
            const double width = agent.profile.width_m / 2;
            result.push_back({span.start[0] + middle * dx, span.start[1] + middle * dy,
                std::cos(yaw), std::sin(yaw), length, width, std::hypot(length, width)});
        }
    }
    return result;
}

bool overlaps(const std::vector<Footprint>& first, const std::vector<Footprint>& second) {
    for (const auto& a : first) {
        for (const auto& b : second) {
            const double dx = b.x - a.x, dy = b.y - a.y, radius = a.radius + b.radius;
            if (dx * dx + dy * dy >= radius * radius) continue;
            const auto axis = [&](double nx, double ny) {
                return std::abs(dx * nx + dy * ny) < a.extent(nx, ny) + b.extent(nx, ny) - tolerance;
            };
            if (axis(a.ux, a.uy) && axis(-a.uy, a.ux) && axis(b.ux, b.uy) && axis(-b.uy, b.ux)) return true;
        }
    }
    return false;
}

double seam_of(const Route& route, const RouteTransition& transition) {
    if (transition.movement_id.empty()) return transition.entry;
    for (const auto& part : route.parts) {
        if (part.offset >= transition.entry - tolerance && part.segment->location.lane_id == transition.next_lane) {
            return part.offset;
        }
    }
    return transition.entry;
}

bool request_order(const Row* a, const Row* b) {
    return std::tie(a->agent->request_tick, a->agent->id) < std::tie(b->agent->request_tick, b->agent->id);
}

bool ahead_on_strip(const Row* a, const Row* b) {
    const double first = std::round(a->distance / tolerance), second = std::round(b->distance / tolerance);
    return first < second || (first == second && request_order(a, b));
}

double hold_end(const Row& row, const Row& other) {
    return std::min(other.agent->route.length,
        other.entry + other.agent->profile.length_m / 2 + row.agent->profile.gap_m);
}

double search_clear_back(const Row& row, const Row& other, double from, double until) {
    if (from > until || (from == until && until == hold_end(row, other))) return 0;
    const auto path = sweep(*other.agent, std::max(0.0, std::min(from, until)), until);
    const double half = row.agent->profile.length_m / 2;
    const auto hits = [&](double back) {
        const double center = row.entry - back - half;
        return center >= 0 && overlaps(sweep(*row.agent, center, center), path);
    };
    if (!hits(0)) return 0;
    // Find the first clear sample upstream so an earlier overlap (e.g. a diverge) does not set this line.
    const double top = std::max(0.0, row.entry - half);
    double clear = infinity;
    for (double back = clearance_sample_m; back < top + clearance_sample_m; back += clearance_sample_m) {
        if (!hits(std::min(back, top))) {
            clear = std::min(back, top);
            break;
        }
    }
    const auto zone = [&](double back) { return back < clear && hits(back); };
    double low = 0, high = std::max(0.0, row.entry - row.lane->offset);
    if (zone(high)) {
        low = high;
        high = std::max(high, top);
    }
    if (zone(high)) return high;
    for (int i = 0; i < 40; ++i) {
        const double middle = (low + high) / 2;
        if (zone(middle)) low = middle;
        else high = middle;
    }
    return high;
}

double shared_length(const Row& row, const Row& other, double reach) {
    const auto inside = [&](double back) {
        const auto point = pose_at(row.agent->route, std::max(0.0, row.entry - back), 0).position_m;
        for (const auto& part : other.agent->route.parts) {
            if (part.offset >= other.entry - tolerance) break;
            for (const auto& span : part.segment->spans) {
                const double dx = span.direction[0] * (span.end - span.offset);
                const double dy = span.direction[1] * (span.end - span.offset);
                const double x = point[0] - span.start[0], y = point[1] - span.start[1];
                const double length = dx * dx + dy * dy;
                const double t = length > 0 ? std::clamp((x * dx + y * dy) / length, 0.0, 1.0) : 0;
                if (std::hypot(x - t * dx, y - t * dy) < reach) return true;
            }
        }
        return false;
    };
    if (!inside(0)) return 0;
    double shared = 0, back = strip_sample_m;
    for (; back < row.entry && inside(back); back += strip_sample_m) shared = back;
    if (back >= row.entry && inside(row.entry)) return row.entry;
    double high = std::min(back, row.entry);
    for (int i = 0; i < 40 && high - shared > tolerance; ++i) {
        const double middle = (shared + high) / 2;
        if (inside(middle)) shared = middle;
        else high = middle;
    }
    return shared;
}

struct Pass {
    enum Result { Blocked, Clear, ShortStop } result = Blocked;
    double stop = 0;
    int held = 0;
};

}  // namespace

struct BareJunction::Planner {
    BareJunction& state;
    const std::vector<Agent>& agents;
    double dt;
    const std::function<double(const Agent&)>& braking_for;
    const std::function<std::optional<BareJunctionLeader>(const Agent&, double)>& leader_of;
    BareJunctionDecision decision;
    decltype(standoffs_) standoffs;
    const std::set<std::pair<std::string, std::string>>& unseen;

    // These memo tables only live for the step. Geometry-only lines and strips persist across steps.
    std::map<std::tuple<std::string_view, double, std::string_view, double, double, double>, double> clear_backs;
    std::map<std::pair<std::string_view, std::string_view>, Pass> passes;

    static Path path_key(const Row& row, double from, double until) {
        Path key;
        for (const auto& part : row.agent->route.parts) {
            if (part.end > from && part.offset < until) key.push_back(part.segment->key);
        }
        return key;
    }

    double clear_back(const Row& row, const Row& other, double from, double until) {
        const auto key = std::tuple<std::string_view, double, std::string_view, double, double, double>{
            row.agent->id, row.entry, other.agent->id, other.entry, from, until};
        auto [it, fresh] = clear_backs.try_emplace(key);
        if (fresh) it->second = search_clear_back(row, other, from, until);
        return it->second;
    }

    double clear_back(const Row& row, const Row& other) {
        return clear_back(row, other, other.agent->position, hold_end(row, other));
    }

    double static_back(const Row& row, const Row& other) {
        const auto& a = row.agent->profile;
        const auto& b = other.agent->profile;
        const double from = other.lane->offset, until = hold_end(row, other);
        const auto key = std::tuple{path_key(row, 0, row.entry), path_key(other, from, until),
            other.entry - from, until - from, a.length_m, a.width_m, a.gap_m, b.length_m, b.width_m};
        auto [it, fresh] = state.static_backs_.try_emplace(key);
        if (fresh) it->second = clear_back(row, other, from, until);
        return it->second;
    }

    double strip(const Row& row, const Row& other) {
        const double reach = (row.agent->profile.width_m + other.agent->profile.width_m) / 2;
        const auto key = std::tuple{path_key(row, 0, row.entry), path_key(other, 0, other.entry), reach};
        auto [it, fresh] = state.shared_strips_.try_emplace(key);
        if (fresh) it->second = shared_length(row, other, reach);
        return it->second;
    }

    bool shares(const Row& row, const Row& other) {
        return row.lane && other.lane && std::min(strip(row, other), strip(other, row)) >=
            std::min(row.agent->profile.length_m, other.agent->profile.length_m);
    }

    bool can_stop(double distance, double speed, double braking) const {
        return std::max(0.0, speed - braking * dt) <= stationary_safe_speed(distance, braking, dt, tolerance) + tolerance;
    }

    void cap(const Row& row, double room) {
        const double speed = stationary_safe_speed(std::max(0.0, room), row.braking, dt, tolerance);
        auto [it, fresh] = decision.caps.try_emplace(row.agent->id, speed);
        if (!fresh) it->second = std::min(it->second, speed);
    }

    void follow(const Row& row, const Row& ahead) {
        const double spacing = row.distance - (ahead.distance + ahead.agent->profile.length_m) - row.agent->profile.gap_m;
        const double room = spacing >= -tolerance
            ? spacing + ahead.agent->speed * ahead.agent->speed / (2 * ahead.braking)
            : row.distance - strip(row, ahead);
        cap(row, room);
    }

    Pass predict_pass(const Row& row, const Row& other) {
        const auto clear_of = [&](const Row& body) {
            return body.entry + body.agent->profile.length_m / 2 + row.agent->profile.gap_m;
        };
        const auto body_at = [](const Row& body, double from, double to) {
            const auto& agent = *body.agent;
            return sweep(agent, std::min(from, agent.route.length), std::min(to, agent.route.length));
        };
        const auto& priority = *other.agent;
        const double cruise = priority.cruise_mps, half = priority.profile.length_m / 2;
        const double gap = priority.profile.gap_m, acceleration = priority.profile.acceleration_mps2;
        const double horizon = clear_of(other) - priority.position + cruise * cruise / (2 * other.braking) + 2 * cruise * dt + gap;
        const auto lead = leader_of(priority, horizon);
        const auto leader = lead ? std::find_if(agents.begin(), agents.end(),
            [&](const auto& agent) { return agent.id == lead->id; }) : agents.end();
        const double leader_braking = leader == agents.end() ? infinity : braking_for(*leader);
        const double leader_profile_braking = leader == agents.end() ? 0 : leader->profile.braking_mps2;
        double leader_rear = lead ? priority.position + half + lead->rear_gap : infinity;
        double leader_speed = leader == agents.end() ? 0 : leader->speed;
        double yielder = row.agent->position, yielder_speed = row.agent->speed;
        double released = priority.position, released_speed = priority.speed;
        double slow = released, slow_speed = released_speed;

        // Compare the braking yielder to the whole band between free travel and travel behind a braking leader.
        for (int step = 1; step <= pass_steps; ++step) {
            yielder_speed = std::max(0.0, yielder_speed - row.braking * dt);
            released_speed = std::min(cruise, released_speed + acceleration * dt);
            if (lead) {
                const double room = std::max(0.0, leader_rear - gap - (slow + half));
                const double following = lead->headway > 0 ? leader_braking_speed(room, leader_speed,
                    std::max(std::isfinite(leader_braking) ? leader_braking : 0, leader_profile_braking),
                    lead->preferred_braking, dt, lead->headway) : infinity;
                const double safe = stationary_safe_speed(room, lead->preferred_braking, dt, tolerance);
                slow_speed = std::min(std::min(cruise, slow_speed + acceleration * dt),
                    std::max({0.0, slow_speed - other.braking * dt, std::min(safe, following)}));
                leader_speed = std::isfinite(leader_braking) ? std::max(0.0, leader_speed - leader_braking * dt) : 0;
                leader_rear += leader_speed * dt;
            } else {
                slow_speed = released_speed;
            }

            const double next_yielder = yielder + yielder_speed * dt;
            const double next_released = released + released_speed * dt;
            const double next_slow = slow + slow_speed * dt;
            const int samples = std::max(1, static_cast<int>(
                std::ceil(std::max(next_yielder - yielder, next_released - released) / pass_sample_m)));
            for (int part = 1; part <= samples; ++part) {
                const double at = yielder + (next_yielder - yielder) * part / samples;
                const double low = slow + (next_slow - slow) * part / samples;
                const double high = released + (next_released - released) * part / samples;
                if (overlaps(body_at(row, at, at), body_at(other, low, high))) return {};
            }
            const bool frozen = yielder_speed <= tolerance && slow_speed <= tolerance &&
                leader_speed <= tolerance && next_slow == slow;
            yielder = next_yielder;
            released = next_released;
            slow = next_slow;
            if (slow < clear_of(other)) {
                if (frozen) return {};
                continue;
            }
            if (yielder >= clear_of(row)) return {Pass::Clear};
            if (yielder_speed <= tolerance) {
                const double front = yielder + row.agent->profile.length_m / 2;
                if (front > row.entry + tolerance || row.entry - front >= static_back(row, other) - tolerance) {
                    return {Pass::Clear};
                }
                return {Pass::ShortStop, yielder, step};
            }
        }
        return {};
    }

    void decide(const std::string& exit, const Group& group) {
        std::vector<const Row*> contenders, free;
        for (const auto& row : group.approaching) {
            if (!row.lane) continue;
            double back = row.agent->profile.gap_m;
            for (const auto& other : group.approaching) {
                if (other.lane && other.approach != row.approach) back = std::max(back, static_back(row, other));
            }
            for (const auto& other : group.occupants) {
                if (other.lane && other.approach != row.approach && other.clearance < row.agent->profile.gap_m - tolerance) {
                    back = std::max({back, static_back(row, other), clear_back(row, other)});
                }
            }
            if (row.distance <= row.reach + back) contenders.push_back(&row);
        }

        for (const auto* row : contenders) {
            for (const auto* other : contenders) {
                if (other->approach != row->approach && shares(*row, *other) && ahead_on_strip(other, row)) follow(*row, *other);
            }
            bool held = false;
            double back = -infinity;
            for (const auto& other : group.occupants) {
                if (other.approach == row->approach) continue;
                const bool shared = shares(*row, other);
                if (shared) follow(*row, other);
                const double gap = row->agent->profile.gap_m;
                if (other.clearance >= gap - tolerance &&
                    clear_back(*row, other, other.agent->position, other.agent->position) <= tolerance) continue;
                held = true;
                if (!shared) back = std::max({back, gap - std::max(0.0, other.clearance),
                    clear_back(*row, other), other.lane ? static_back(*row, other) : 0});
            }
            if (!held) free.push_back(row);
            if (std::isfinite(back) && can_stop(row->distance, row->agent->speed, row->braking)) cap(*row, row->distance - back);
        }
        if (free.empty() || std::all_of(free.begin(), free.end(),
            [&](auto row) { return row->approach == free.front()->approach; })) return;

        const bool in_line = std::all_of(free.begin(), free.end(), [&](const Row* row) {
            return std::all_of(free.begin(), free.end(), [&](const Row* other) {
                return row->approach == other->approach || shares(*row, *other);
            });
        });
        if (in_line) {
            const auto* priority = *std::min_element(free.begin(), free.end(), ahead_on_strip);
            decision.sweeps.emplace_back(priority->agent, priority->entry);
            return;
        }

        // Verify every opposed pair before releasing an approach. A short stop is safe only if
        // later bodies can still stop clear when the released body finishes holding the junction.
        passes.clear();
        const auto verified = [&](std::string_view approach) {
            for (const auto* row : free) {
                if (row->approach == approach) continue;
                for (const auto* other : free) {
                    if (other->approach != approach || shares(*row, *other)) continue;
                    const double line = row->distance - std::max(clear_back(*row, *other), static_back(*row, *other));
                    if (line >= -tolerance && can_stop(std::max(0.0, line), row->agent->speed, row->braking)) continue;
                    auto [it, fresh] = passes.try_emplace({row->agent->id, other->agent->id});
                    if (fresh) it->second = predict_pass(*row, *other);
                    const auto& pass = it->second;
                    if (pass.result == Pass::Blocked) return false;
                    if (pass.result == Pass::Clear) continue;
                    const double back = clear_back(*other, *row, pass.stop, pass.stop);
                    for (const auto& later : group.approaching) {
                        if (later.approach == approach && std::find(free.begin(), free.end(), &later) == free.end() &&
                            !can_stop(later.distance - later.agent->cruise_mps * pass.held * dt - back,
                                later.agent->cruise_mps, later.braking)) return false;
                    }
                }
            }
            return true;
        };
        const Row* priority = nullptr;
        std::map<std::string_view, bool> orders;
        for (const auto* row : free) {
            auto [it, fresh] = orders.try_emplace(row->approach, false);
            if (fresh) it->second = verified(row->approach);
            if (it->second && (!priority || request_order(row, priority))) priority = row;
        }
        if (priority) {
            for (const auto* row : free) {
                if (row->approach == priority->approach || shares(*row, *priority)) continue;
                cap(*row, row->distance - std::max({row->agent->profile.gap_m,
                    clear_back(*row, *priority), static_back(*row, *priority)}));
            }
            decision.sweeps.emplace_back(priority->agent, priority->entry);
            return;
        }

        // With no verified order, brake everyone. Release one only when the others stand
        // and its entire path to clearance misses every body at its current position.
        const auto still = [](const Row* row) { return row->agent->speed <= tolerance; };
        const Row* released = nullptr;
        for (const auto* row : free) {
            if (released && !request_order(row, released)) continue;
            if (!std::all_of(free.begin(), free.end(), [&](auto other) { return other == row || still(other); })) continue;
            const auto& agent = *row->agent;
            const auto path = sweep(agent, agent.position, hold_end(*row, *row));
            const auto clear_of = [&](const Row& other) {
                const auto& body = *other.agent;
                return &body == &agent || unseen.count({agent.id, body.id}) || !overlaps(path, sweep(body, body.position, body.position));
            };
            if (std::all_of(contenders.begin(), contenders.end(), [&](auto other) { return clear_of(*other); }) &&
                std::all_of(group.occupants.begin(), group.occupants.end(), clear_of)) released = row;
        }
        for (const auto* row : free) if (row != released) cap(*row, 0);
        if (released) {
            decision.sweeps.emplace_back(released->agent, released->entry);
        } else if (std::all_of(free.begin(), free.end(), still)) {
            std::vector<std::string> ids;
            for (const auto* row : free) ids.push_back(row->agent->id);
            std::sort(ids.begin(), ids.end());
            standoffs.emplace(exit, std::move(ids));
        }
    }
};

BareJunctionDecision BareJunction::plan(const Scenario& scenario, const std::vector<Agent>& agents,
    const std::unordered_set<std::string>& closed, const std::function<double(const Agent&)>& braking_for,
    const std::function<std::optional<BareJunctionLeader>(const Agent&, double)>& leader_of,
    std::vector<WorldEvent>& events, const std::set<std::pair<std::string, std::string>>& unseen) {
    Planner planner{*this, agents, scenario.dt, braking_for, leader_of, {}, {}, unseen, {}, {}};
    std::unordered_map<std::string_view, std::size_t> indices;
    std::vector<std::pair<std::string, Group>> groups;
    for (const auto& agent : agents) {
        if (agent.has_lane_change || agent.waiting_transfer) continue;
        const auto& route = agent.route;
        const double half = agent.profile.length_m / 2, front = agent.position + half, rear = agent.position - half;
        const double next = std::min(agent.cruise_mps, agent.speed + agent.profile.acceleration_mps2 * scenario.dt);
        const double braking = braking_for(agent);
        const double reach = 2 * next * scenario.dt + next * next / (2 * braking);
        for (std::size_t i = 0; i < route.transitions.size(); ++i) {
            const auto& transition = route.transitions[i];
            if (!scenario.bare_junction_exits.count(transition.next_lane) ||
                scenario.controlled_junction_movements.count(transition.movement_id)) continue;
            const auto& approach = route.lane_ids[i];
            const double entry = seam_of(route, transition);
            const bool occupant = front > entry + tolerance;
            if (!occupant && (!agent.road_incident_ids.empty() || closed.count(transition.next_lane) ||
                (agent.failure && (agent.failure->cap <= tolerance ||
                    agent.failure->stop_front.value_or(route.length) <= transition.entry + tolerance)))) break;

            const auto lane = std::find_if(route.parts.begin(), route.parts.end(), [&](const auto& part) {
                return part.segment->location.lane_id == approach && part.end >= transition.entry - tolerance;
            });
            auto [it, fresh] = indices.try_emplace(transition.next_lane, groups.size());
            if (fresh) groups.emplace_back(transition.next_lane, Group{});
            auto& group = groups[it->second].second;
            auto& rows = occupant ? group.occupants : group.approaching;
            rows.push_back({&agent, approach, lane == route.parts.end() ? nullptr : &*lane, entry,
                occupant ? entry - agent.position - half : std::max(0.0, entry - front), rear - entry, braking, reach});
            if (!occupant) break;
        }
    }
    for (const auto& [exit, group] : groups) planner.decide(exit, group);
    for (const auto& [exit, ids] : planner.standoffs) {
        if (standoffs_.count({exit, ids})) continue;
        WorldEvent event;
        event.type = "merge_standoff";
        event.lane_id = exit;
        event.standoff_agent_ids = ids;
        events.push_back(std::move(event));
    }
    standoffs_ = std::move(planner.standoffs);
    return std::move(planner.decision);
}

}  // namespace junction::world
