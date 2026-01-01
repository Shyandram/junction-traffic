#include "world/merge_arbiter.h"
#include "world/world.h"

#include <algorithm>
#include <cmath>
#include <functional>
#include <limits>
#include <map>
#include <tuple>

namespace junction::world {
namespace {

constexpr double kTolerance = 1e-8;
// Keep a held box clear of the continuous contact solver's 1 um tolerance,
// including shallow approach angles.
constexpr double kYieldLineMarginM = 1e-4;
constexpr double kInfinity = std::numeric_limits<double>::infinity();
constexpr std::size_t kStateBudget = 1'000'000;

struct Box {
    double x, y, ux, uy, half_length, half_width;
};

bool touches(const Box& a, const Box& b) {
    const auto separates = [&](double x, double y) {
        const auto extent = [&](const Box& box) {
            return box.half_length * std::abs(x * box.ux + y * box.uy) +
                   box.half_width * std::abs(y * box.ux - x * box.uy);
        };
        return std::abs(x * (b.x - a.x) + y * (b.y - a.y)) > extent(a) + extent(b) + kTolerance;
    };
    return !separates(a.ux, a.uy) && !separates(-a.uy, a.ux) &&
           !separates(b.ux, b.uy) && !separates(-b.uy, b.ux);
}

std::vector<Box> swept_boxes(const Route& route, double from, double to, const VehicleProfile& shape) {
    std::vector<Box> boxes;
    if (to < from) return boxes;
    visit_route_sections(route, from, to, [&](const RoutePart& part) {
        for (const auto& span : part.segment->spans) {
            const double start = part.offset + span.offset;
            const double low = std::max(from, start);
            const double high = std::min(to, part.offset + span.end);
            if (low > high) continue;
            const double mid = (low + high) / 2.0 - start;
            const double dx = span.direction[0], dy = span.direction[1];
            const double norm = std::hypot(dx, dy);
            boxes.push_back({span.start[0] + dx * mid, span.start[1] + dy * mid,
                norm == 0 ? 1 : dx / norm, norm == 0 ? 0 : dy / norm,
                (shape.length_m + (high - low) * norm) / 2.0, shape.width_m / 2.0});
        }
    });
    return boxes;
}

bool sweeps_touch(const std::vector<Box>& a, const std::vector<Box>& b) {
    for (const auto& first : a) {
        for (const auto& second : b) {
            if (touches(first, second)) return true;
        }
    }
    return false;
}

double clearance_line(const Route& route, const VehicleProfile& shape, double start, double limit,
                      const std::vector<Box>& forbidden) {
    const double half = shape.length_m / 2.0;
    if (sweeps_touch(swept_boxes(route, start, start, shape), forbidden)) return -kInfinity;
    for (double from = start; from < limit;) {
        const double to = std::min(from + half, limit);
        if (sweeps_touch(swept_boxes(route, from, to, shape), forbidden)) {
            double clear = from, hit = to;
            for (int i = 0; i < 40; ++i) {
                const double mid = (clear + hit) / 2.0;
                if (sweeps_touch(swept_boxes(route, from, mid, shape), forbidden)) hit = mid;
                else clear = mid;
            }
            return clear + half;
        }
        from = to;
    }
    return limit + half;
}

const RoutePart* lane_part(const Route& route, const std::string& lane) {
    for (const auto& part : route.parts) {
        if (part.segment->location.kind == SegmentLocation::Kind::Lane &&
            part.segment->location.lane_id == lane) return &part;
    }
    return nullptr;
}

double free_speed(double speed, double dt, const VehicleProfile& shape) {
    // C-MZ1's live coordinator ranks arrivals with its reference car rollout.
    return std::min(std::max(speed, 10.0), speed + shape.acceleration_mps2 * dt);
}

double safe_speed(double distance, double braking, double dt, double tolerance = kTolerance) {
    const double step = braking * dt;
    return distance <= tolerance ? 0.0 : std::sqrt(step * step + 2.0 * braking * distance) - step;
}

bool reachable(double front, double speed, double line, double braking, double dt) {
    return line >= front - kTolerance &&
        std::max(0.0, speed - braking * dt) <= safe_speed(line - front, braking, dt) + kTolerance;
}

struct Body {
    const Agent* agent;
    std::size_t approach;
    double front, local_front, seam, sigma, braking;
    std::size_t arrival;
    double line;
    bool committed = false;
    bool passage_lock = false;
    bool yield_lock = false;
};

std::size_t arrival_step(const Agent& agent, double front, double seam, double dt, const VehicleProfile& shape) {
    double speed = agent.speed;
    for (std::size_t step = 0; step <= 100'000; ++step) {
        if (front >= seam) return step;
        speed = free_speed(speed, dt, shape);
        front += speed * dt;
    }
    return std::numeric_limits<std::size_t>::max();
}

auto priority(const Body& body) {
    return std::tie(body.arrival, body.agent->request_tick, body.agent->id);
}

bool earlier(const Body& a, const Body& b) {
    if (a.passage_lock != b.passage_lock) return a.passage_lock;
    return priority(a) < priority(b);
}

struct Choice {
    std::size_t index;
    bool yields;
};

std::vector<Choice> tier_one(const std::vector<Body>& bodies,
                             const std::vector<std::vector<std::size_t>>& queues) {
    const std::size_t approaches = queues.size();
    std::size_t states = approaches + 1;
    std::vector<std::size_t> stride;
    for (const auto& queue : queues) {
        stride.push_back(states);
        if (states > kStateBudget / (queue.size() + 1)) return {};
        states *= queue.size() + 1;
    }

    std::vector<int> memo(states, -2);
    std::vector<std::size_t> count(approaches);
    const auto yields = [&](std::size_t side, std::size_t last, std::size_t depth) {
        return side != last && count[side] != depth;
    };
    std::function<bool(std::size_t, std::size_t, std::size_t)> choose =
        [&](std::size_t key, std::size_t last, std::size_t depth) {
        if (depth == bodies.size()) return true;
        key += last;
        if (memo[key] != -2) return memo[key] >= 0;
        std::vector<std::size_t> heads;
        for (std::size_t side = 0; side < approaches; ++side) {
            if (count[side] < queues[side].size()) heads.push_back(queues[side][count[side]]);
        }
        std::sort(heads.begin(), heads.end(), [&](auto a, auto b) { return earlier(bodies[a], bodies[b]); });
        for (const auto index : heads) {
            const auto& row = bodies[index];
            const auto side = row.approach;
            const bool yield = yields(side, last, depth);
            if ((yield && row.committed) || (!yield && row.yield_lock)) continue;
            ++count[side];
            const bool feasible = choose(key - last + stride[side], side, depth + 1);
            --count[side];
            if (feasible) {
                memo[key] = static_cast<int>(index);
                return true;
            }
        }
        memo[key] = -1;
        return false;
    };
    if (!choose(0, approaches, 0)) return {};
    std::vector<Choice> plan;
    std::size_t key = 0, last = approaches;
    while (plan.size() < bodies.size()) {
        const auto index = static_cast<std::size_t>(memo[key + last]);
        const auto side = bodies[index].approach;
        plan.push_back({index, yields(side, last, plan.size())});
        ++count[side];
        key += stride[side];
        last = side;
    }
    return plan;
}

}  // namespace

std::vector<MergeArbitrationZone> compile_merge_arbitration(
    const std::vector<MergeZoneInput>& zones, const LaneNetwork& network, const std::vector<LaneInput>& lanes) {
    const auto& shape = *find_corridor_profile("car");
    const double half = shape.length_m / 2.0;
    std::vector<MergeArbitrationZone> compiled;
    for (const auto& zone : zones) {
        MergeArbitrationZone entry{zone, {}};
        std::map<std::string, Route> routes;
        for (const auto& approach : zone.approach_lane_ids) {
            routes.emplace(approach, network.build_route({approach, zone.target_lane_id}));
        }
        for (const auto& [id, route] : routes) {
            const double seam = route.transitions.front().entry;
            std::vector<Box> forbidden;
            for (const auto& [other, path] : routes) {
                if (id == other) continue;
                const double other_seam = path.transitions.front().entry;
                const double end = std::min(path.length,
                    other_seam + std::max(shape.gap_m, zone.outlet_clearance_m) + half);
                const bool split = std::any_of(lanes.begin(), lanes.end(), [&](const auto& lane) {
                    const auto& next = lane.successors;
                    return std::find(next.begin(), next.end(), id) != next.end() &&
                           std::find(next.begin(), next.end(), other) != next.end();
                });
                double from = 0.0;
                if (split) {
                    const auto envelope = swept_boxes(route, 0.0, seam, shape);
                    for (double at = half; at < other_seam; at += half) {
                        if (!sweeps_touch(swept_boxes(path, at, std::min(at + half, other_seam), shape), envelope)) {
                            from = at;
                            break;
                        }
                    }
                }
                const auto boxes = swept_boxes(path, from, end, shape);
                forbidden.insert(forbidden.end(), boxes.begin(), boxes.end());
            }
            entry.safe_lines.emplace(id, clearance_line(route, shape, half, route.length - half, forbidden) - kYieldLineMarginM);
        }
        compiled.push_back(std::move(entry));
    }
    return compiled;
}

void MergeArbiter::install(const std::string& target, const Locks& locks, Verification result) {
    locks_[target] = locks;
    verified_[target] = result;
}

std::unordered_map<std::string, double> MergeArbiter::caps(
    const std::vector<MergeArbitrationZone>& zones, const std::vector<Agent>& agents, double dt,
    int64_t tick, const Verify& verify) {
    members_.clear();
    std::unordered_map<std::string, double> result;
    const auto& shape = *find_corridor_profile("car");
    const double half = shape.length_m / 2.0;
    std::unordered_map<std::string, const Agent*> by_id;
    for (const auto& agent : agents) by_id.emplace(agent.id, &agent);
    for (const auto& config : zones) {
        const auto& zone = config.zone;
        auto& locks = locks_[zone.target_lane_id];
        const auto cleared = [&](const std::string& id) {
            const auto found = by_id.find(id);
            if (found == by_id.end()) return true;
            const auto& agent = *found->second;
            const auto* out = lane_part(agent.route, zone.target_lane_id);
            return !out || agent.position - half >= out->offset + shape.gap_m - kTolerance;
        };
        std::vector<Body> bodies;
        std::vector<std::vector<std::size_t>> queues(zone.approach_lane_ids.size());
        for (const auto& agent : agents) {
            const auto* out = lane_part(agent.route, zone.target_lane_id);
            const double front = agent.position + half;
            if (!out || agent.position - half >= out->offset + shape.gap_m) continue;
            for (std::size_t side = 0; side < queues.size(); ++side) {
                const auto& approach = zone.approach_lane_ids[side];
                const auto* in = lane_part(agent.route, approach);
                if (!in || in->end > out->offset + kTolerance || front < in->offset) continue;
                const double sigma = in->offset + config.safe_lines.at(approach);
                const double braking = std::min(shape.braking_mps2, agent.profile.braking_mps2);
                const double next = free_speed(agent.speed, dt, shape);
                if (front <= out->offset - zone.hold_distance_m &&
                    reachable(front + next * dt, next, sigma, braking, dt)) break;
                queues[side].push_back(bodies.size());
                bodies.push_back({&agent, side, front, front - in->offset, out->offset, sigma, braking,
                    arrival_step(agent, front, out->offset, dt, shape), sigma});
                break;
            }
        }
        std::unordered_map<std::string, Lock> active;
        for (const auto& body : bodies) {
            const auto found = locks.find(body.agent->id);
            if (found != locks.end() && (found->second.predecessors.empty() ||
                !std::all_of(found->second.predecessors.begin(), found->second.predecessors.end(), cleared))) {
                active.emplace(*found);
            }
        }
        auto committed_plan = verified_.find(zone.target_lane_id);
        if (committed_plan != verified_.end()) {
            const bool newcomer = std::any_of(bodies.begin(), bodies.end(),
                [&](const auto& body) { return locks.count(body.agent->id) == 0; });
            const auto& result = committed_plan->second;
            const bool endpoint_reached = verify && tick >= result.end_tick;
            if (newcomer || active.empty() || (endpoint_reached &&
                (result.endpoint == Endpoint::Clear || verify(config, locks, true).endpoint == Endpoint::Unknown))) {
                verified_.erase(committed_plan);
                committed_plan = verified_.end();
            }
        }
        if (std::count_if(queues.begin(), queues.end(), [](const auto& q) { return !q.empty(); }) < 2 &&
            committed_plan == verified_.end()) {
            locks = std::move(active);
            continue;
        }
        for (const auto& body : bodies) members_.insert(body.agent->id);
        for (auto& queue : queues) {
            std::sort(queue.begin(), queue.end(), [&](auto a, auto b) {
                if (bodies[a].local_front != bodies[b].local_front) return bodies[a].local_front > bodies[b].local_front;
                return bodies[a].agent->id < bodies[b].agent->id;
            });
            std::size_t arrival = 0;
            for (const auto index : queue) {
                arrival = std::max(arrival, bodies[index].arrival);
                bodies[index].arrival = arrival;
            }
        }
        const auto prepare = [&](bool use_locks) {
            for (const auto& queue : queues) {
                bool committed = false;
                for (auto i = queue.rbegin(); i != queue.rend(); ++i) {
                    auto& row = bodies[*i];
                    const auto lock = use_locks ? active.find(row.agent->id) : active.end();
                    row.passage_lock = lock != active.end() && lock->second.predecessors.empty();
                    row.yield_lock = lock != active.end() && !row.passage_lock;
                    row.line = row.yield_lock ? std::min(row.sigma, lock->second.line) : row.sigma;
                    committed |= !reachable(row.front, row.agent->speed, row.line, row.braking, dt) ||
                                 (row.yield_lock && lock->second.brake);
                    row.committed = committed;
                }
            }
        };
        if (committed_plan == verified_.end()) {
            prepare(true);
            auto plan = tier_one(bodies, queues);
            if (plan.empty() && !active.empty()) {
                prepare(false);
                plan = tier_one(bodies, queues);
            }
            if (plan.empty() && verify) {
                // Enumerate FIFO interleavings, allowing passage even when a different
                // approach precedes this body. The shadow decides whether it is safe.
                Locks candidate;
                std::vector<const Body*> placed;
                std::vector<std::size_t> offsets(queues.size());
                std::size_t tried = 0;
                constexpr std::size_t candidate_budget = 32;
                std::function<bool()> search = [&] {
                    if (tried >= candidate_budget) return false;
                    if (placed.size() == bodies.size()) {
                        ++tried;
                        const auto endpoint = verify(config, candidate, false);
                        if (endpoint.endpoint == Endpoint::Unknown) return false;
                        install(zone.target_lane_id, candidate, endpoint);
                        return true;
                    }
                    std::vector<std::size_t> heads;
                    for (std::size_t side = 0; side < queues.size(); ++side) {
                        if (offsets[side] < queues[side].size()) heads.push_back(queues[side][offsets[side]]);
                    }
                    std::sort(heads.begin(), heads.end(), [&](auto a, auto b) { return earlier(bodies[a], bodies[b]); });
                    for (const auto index : heads) {
                        const auto& body = bodies[index];
                        Lock yielding{false, body.sigma, {}};
                        for (const auto* other : placed) {
                            if (other->approach != body.approach) yielding.predecessors.push_back(other->agent->id);
                        }
                        ++offsets[body.approach];
                        placed.push_back(&body);
                        const auto try_lock = [&](const Lock& lock) {
                            candidate[body.agent->id] = lock;
                            return search();
                        };
                        yielding.brake = !reachable(body.front, body.agent->speed, body.sigma, body.braking, dt);
                        if ((!yielding.predecessors.empty() && try_lock(yielding)) ||
                            try_lock(Lock{})) return true;
                        candidate.erase(body.agent->id);
                        placed.pop_back();
                        --offsets[body.approach];
                        if (tried >= candidate_budget) break;
                    }
                    return false;
                };
                if (bodies.size() <= 12) search();
            }
            if (verified_.count(zone.target_lane_id) == 0) {
                locks.clear();
                if (plan.empty()) {
                    // JS unknownShape: keep existing yield locks. Otherwise yield to earlier cross-approach
                    // bodies, braking at capability when sigma is unreachable.
                    prepare(true);
                    for (const auto& body : bodies) {
                        const auto found = active.find(body.agent->id);
                        if (body.yield_lock) {
                            locks.emplace(*found);
                            continue;
                        }
                        Lock lock{!reachable(body.front, body.agent->speed, body.sigma, body.braking, dt), body.sigma, {}};
                        for (const auto& other : bodies) {
                            if (other.approach != body.approach && earlier(other, body)) {
                                lock.predecessors.push_back(other.agent->id);
                            }
                        }
                        if (lock.predecessors.empty()) lock.brake = false;
                        locks.emplace(body.agent->id, std::move(lock));
                    }
                } else {
                    std::vector<std::size_t> placed;
                    for (const auto choice : plan) {
                        const auto& body = bodies[choice.index];
                        Lock lock{false, body.line, {}};
                        if (choice.yields) {
                            for (const auto index : placed) {
                                if (bodies[index].approach != body.approach) lock.predecessors.push_back(bodies[index].agent->id);
                            }
                        }
                        locks.emplace(body.agent->id, std::move(lock));
                        placed.push_back(choice.index);
                    }
                }
            }
        }
        for (const auto& body : bodies) {
            const auto found = locks.find(body.agent->id);
            if (found == locks.end()) continue;
            const auto& lock = found->second;
            if (lock.predecessors.empty() || body.agent->position >= body.seam ||
                std::all_of(lock.predecessors.begin(), lock.predecessors.end(), cleared)) continue;
            const double cap = lock.brake ? 0.0 : safe_speed(lock.line - body.front, body.braking, dt, 1e-9);
            auto [it, inserted] = result.emplace(body.agent->id, cap);
            if (!inserted) it->second = std::min(cap, it->second);
        }
    }
    return result;
}

}  // namespace junction::world
