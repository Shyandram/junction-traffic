#include "world/pedestrian_crowd.h"

#include "world/world.h"
#include "yyjson.h"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <tuple>

namespace junction::world {
namespace {

constexpr const char* kVersion = "social-force-v1";

[[noreturn]] void fail(const std::string& message) { throw std::runtime_error("closed_loop.pedestrian_crowd: " + message); }

}  // namespace

CrowdConfig parse_pedestrian_crowd(yyjson_val* block) {
    if (!yyjson_is_obj(block)) fail("expected object");
    CrowdConfig config;
    config.present = true;
    struct Key {
        const char* name;
        double* slot;
        bool positive;  // strictly positive (a time or a length) rather than non-negative (a strength)
    };
    const Key keys[] = {{"tau_s", &config.tau_s, true}, {"ped_a", &config.ped_a, false}, {"ped_b", &config.ped_b, true},
        {"wall_a", &config.wall_a, false}, {"wall_b", &config.wall_b, true}, {"veh_a", &config.veh_a, false},
        {"veh_b", &config.veh_b, true}, {"body_radius_m", &config.body_radius_m, true}};
    bool has_version = false;
    std::size_t idx = 0, max = 0;
    yyjson_val* key = nullptr;
    yyjson_val* val = nullptr;
    yyjson_obj_foreach(block, idx, max, key, val) {
        const std::string name(yyjson_get_str(key), yyjson_get_len(key));
        if (name == "version") {
            if (!yyjson_is_str(val) || std::string(yyjson_get_str(val), yyjson_get_len(val)) != kVersion) fail("unsupported version");
            has_version = true;
            continue;
        }
        bool known = false;
        for (const auto& entry : keys) known |= name == entry.name;
        if (!known) fail("unsupported " + name);
    }
    if (!has_version) fail("missing version");
    for (const auto& entry : keys) {
        yyjson_val* value = yyjson_obj_get(block, entry.name);
        if (!value) fail(std::string("missing parameter ") + entry.name);
        if (!yyjson_is_num(value) || !std::isfinite(yyjson_get_num(value))) fail(std::string(entry.name) + " must be a finite number");
        const double number = yyjson_get_num(value);
        if (entry.positive ? !(number > 0) : !(number >= 0)) fail(std::string(entry.name) + " out of range");
        *entry.slot = number;
    }
    return config;
}

void PedestrianCrowd::reset(const CrowdConfig& config, std::size_t crossings) {
    config_ = config;
    walkers_.assign(config.present ? crossings : 0, {});
}

bool PedestrianCrowd::any() const noexcept {
    for (const auto& list : walkers_) {
        if (!list.empty()) return true;
    }
    return false;
}

bool PedestrianCrowd::occupies(std::size_t crossing) const { return crossing < walkers_.size() && !walkers_[crossing].empty(); }

namespace {

// Constants of world.cpp (kTolerance :32, kWalkerSize :33, kWalkerHeight :34) and the register (K-194, K-195, K-132).
constexpr double kTolerance = 1e-8;
constexpr double kWalkerSize = 0.5;
constexpr double kWalkerHeight = 1.5;
constexpr double kHalfBody = kWalkerSize / 2;
constexpr double kSpeedCapFactor = 1.3;  // K-195
constexpr double kWalkableHalfWidthM = 1.5 + 1.5;  // K-194: marking half width + K-132 reach

// The crossing's frame: s along start -> end, ell along the left normal (-ty, tx) of that direction.
struct Frame {
    double x0, y0, z0, tx, ty, length;
    explicit Frame(const Crosswalk& crossing)
        : x0(crossing.start[0]), y0(crossing.start[1]), z0(crossing.start[2]), length(crossing.length) {
        tx = (crossing.end[0] - crossing.start[0]) / crossing.length;
        ty = (crossing.end[1] - crossing.start[1]) / crossing.length;
    }
    double x(double s, double ell) const { return x0 + s * tx - ell * ty; }
    double y(double s, double ell) const { return y0 + s * ty + ell * tx; }
    double s_of(double wx, double wy) const { return (wx - x0) * tx + (wy - y0) * ty; }
    double ell_of(double wx, double wy) const { return -(wx - x0) * ty + (wy - y0) * tx; }
    double yaw(int direction) const { return std::atan2(direction * ty, direction * tx); }
};

struct Vec2 {
    double s = 0, l = 0;
};

WorldEvent& add_event(std::vector<WorldEvent>& events, const char* type, const PedestrianRequest& request, const Crosswalk& crossing) {
    WorldEvent event;
    event.type = type;
    event.agent_id = request.id;
    event.agent_type = "pedestrian";
    event.crosswalk_id = crossing.id;
    events.push_back(std::move(event));
    return events.back();
}

// Conflict band [start, end] in the walker's own coordinate u (distance from its entry end).
std::pair<double, double> band_range(const Crosswalk& crossing, const CrosswalkBand& band, int direction) {
    return direction == 1 ? std::make_pair(band.start, band.end) : std::make_pair(crossing.length - band.end, crossing.length - band.start);
}

bool intersects(double from, double to, double start, double end) {
    return to + kHalfBody > start + kTolerance && from - kHalfBody < end - kTolerance;
}

// The same protection as the legacy protect_bands: permits whose band the body touches between u = from and u = to are blocked.
void protect_bands(const CrowdStep& step, CrowdWalker& walker, double from, double to, std::unordered_set<std::size_t>& blocked,
    std::vector<WorldEvent>& events) {
    const auto& crossing = *step.crossing;
    std::vector<std::string> movements;
    for (const auto& band : crossing.bands) {
        const auto [start, end] = band_range(crossing, band, walker.direction);
        if (!intersects(from, to, start, end)) continue;
        blocked.insert(band.permit);
        if (walker.report_red_entry) movements.push_back(step.scenario->permits[band.permit].movement_id);
    }
    if (movements.empty()) return;
    auto& event = add_event(events, "pedestrian_conflict_entry", *walker.request, crossing);
    event.movement_ids = std::move(movements);
    event.signal_group_id = crossing.signal;
    event.signal_state = *step.signal_state;
    walker.report_red_entry = false;
}

bool segment_hits_box(Vec2 from, Vec2 to, double lo_s, double hi_s, double lo_l, double hi_l) {
    constexpr double shrink = 1e-6;  // boundary contact is not an intersection
    double t0 = 0, t1 = 1;
    const double p[2] = {from.s, from.l}, d[2] = {to.s - from.s, to.l - from.l};
    const double lo[2] = {lo_s + shrink, lo_l + shrink}, hi[2] = {hi_s - shrink, hi_l - shrink};
    for (int axis = 0; axis < 2; ++axis) {
        if (std::abs(d[axis]) < 1e-12) {
            if (p[axis] <= lo[axis] || p[axis] >= hi[axis]) return false;
            continue;
        }
        double a = (lo[axis] - p[axis]) / d[axis], b = (hi[axis] - p[axis]) / d[axis];
        if (a > b) std::swap(a, b);
        t0 = std::max(t0, a);
        t1 = std::min(t1, b);
    }
    return t1 - t0 > 1e-9;
}

}  // namespace

bool PedestrianCrowd::can_enter(const CrowdStep& step, const PedestrianRequest& request, std::size_t stage, double back, double left) const {
    const auto& crossing = *step.crossing;
    const int direction = request.stages[stage].direction;
    const std::string& signal = *step.signal_state;
    if (!(crossing.signal.empty() || signal == "green" || (signal == "red" && step.next_tick < request.red_until))) return false;
    for (const auto movement : crossing.whole_movements) {
        if (step.vehicle_reserved(movement)) return false;
    }
    for (const auto& band : crossing.bands) {
        const auto [start, end] = band_range(crossing, band, direction);
        if (step.vehicle_reserved(band.permit) && intersects(0, 0, start, end)) return false;
    }
    const double entry = direction == 1 ? -back : crossing.length + back;  // K-196: the entry point is clear
    for (const auto& other : walkers_[step.index]) {
        if (std::hypot(other.s - entry, other.ell - direction * left) < 2 * config_.body_radius_m) return false;
    }
    return true;
}

void PedestrianCrowd::admit(const CrowdStep& step, const PedestrianRequest& request, std::size_t stage,
    std::unordered_set<std::size_t>& blocked, std::vector<WorldEvent>& events, double back, double left) {
    const auto& crossing = *step.crossing;
    CrowdWalker walker;
    walker.request = &request;
    walker.stage = stage;
    walker.direction = request.stages[stage].direction;
    walker.s = walker.prev_s = walker.direction == 1 ? -back : crossing.length + back;  // K-197: at rest, on the centre line or in its queue place
    walker.ell = walker.prev_ell = walker.direction * left;
    walker.along = -back;
    walker.report_red_entry = *step.signal_state == "red";
    blocked.insert(crossing.whole_movements.begin(), crossing.whole_movements.end());
    add_event(events, request.itinerary ? "pedestrian_crosswalk_enter" : "spawn", request, crossing);
    if (walker.report_red_entry) {
        auto& event = add_event(events, "pedestrian_signal_violation", request, crossing);
        event.signal_group_id = crossing.signal;
        event.signal_state = *step.signal_state;
    }
    protect_bands(step, walker, 0, 0, blocked, events);
    walkers_[step.index].push_back(walker);
}

Pose PedestrianCrowd::pose(const Crosswalk& crossing, const CrowdWalker& walker, bool previous) const {
    const Frame frame(crossing);
    const double s = previous ? walker.prev_s : walker.s, ell = previous ? walker.prev_ell : walker.ell;
    Pose pose;
    pose.position_m = {frame.x(s, ell), frame.y(s, ell), frame.z0};
    pose.yaw_rad = frame.yaw(walker.direction);
    pose.velocity_mps = {walker.rs * frame.tx - walker.rell * frame.ty, walker.rs * frame.ty + walker.rell * frame.tx, 0};
    return pose;
}

std::vector<CrowdWalker> PedestrianCrowd::advance(const CrowdStep& step, std::unordered_set<std::size_t>& blocked, std::vector<WorldEvent>& events) {
    auto& list = walkers_[step.index];
    std::vector<CrowdWalker> finished;
    if (list.empty()) return finished;
    const auto& crossing = *step.crossing;
    const Frame frame(crossing);
    const double dt = step.dt, radius = config_.body_radius_m;
    const double wall = kWalkableHalfWidthM, center_limit = wall - radius;
    // Processing and summation order do not depend on admission order: by id.
    std::vector<std::size_t> order(list.size());
    for (std::size_t i = 0; i < order.size(); ++i) order[i] = i;
    std::sort(order.begin(), order.end(), [&](std::size_t a, std::size_t b) { return list[a].request->id < list[b].request->id; });
    const std::vector<CrowdWalker> before = list;  // every walker reads the positions at the start of the step

    // The vehicles in the crossing's frame (axis-aligned boxes of their corners), for the detour (K-199).
    struct FrameBox {
        const CrowdObstacle* obstacle;
        double lo_s, hi_s, lo_l, hi_l;
    };
    std::vector<FrameBox> boxes;
    if (step.obstacles) {
        for (const auto& obstacle : *step.obstacles) {
            FrameBox box{&obstacle, 1e300, -1e300, 1e300, -1e300};
            const double c = std::cos(obstacle.yaw), sn = std::sin(obstacle.yaw);
            for (const double a : {-0.5, 0.5}) {
                for (const double b : {-0.5, 0.5}) {
                    const double wx = obstacle.x + a * obstacle.length * c - b * obstacle.width * sn;
                    const double wy = obstacle.y + a * obstacle.length * sn + b * obstacle.width * c;
                    const double s = frame.s_of(wx, wy), l = frame.ell_of(wx, wy);
                    box.lo_s = std::min(box.lo_s, s);
                    box.hi_s = std::max(box.hi_s, s);
                    box.lo_l = std::min(box.lo_l, l);
                    box.hi_l = std::max(box.hi_l, l);
                }
            }
            boxes.push_back(box);
        }
    }
    const auto touches = [&](double s, double ell, int direction) {
        return step.hits_vehicle && step.hits_vehicle(frame.x(s, ell), frame.y(s, ell), frame.z0, frame.yaw(direction));
    };
    // The largest fraction of the segment from -> to whose points keep clear of the vehicle bodies (the legacy walker_body_limit search).
    const auto free_fraction = [&](Vec2 from, Vec2 to, int direction) {
        if (touches(from.s, from.l, direction)) return 0.0;
        const auto at = [&](double t) { return Vec2{from.s + (to.s - from.s) * t, from.l + (to.l - from.l) * t}; };
        constexpr int samples = 10;
        double low = 0;
        for (int sample = 1; sample <= samples; ++sample) {
            double high = static_cast<double>(sample) / samples;
            if (!touches(at(high).s, at(high).l, direction)) {
                low = high;
                continue;
            }
            for (int iteration = 0; iteration < 40; ++iteration) {
                const double middle = (low + high) / 2;
                if (touches(at(middle).s, at(middle).l, direction)) high = middle;
                else low = middle;
            }
            return low;
        }
        return 1.0;
    };

    static const std::vector<CrowdObstacle> no_vehicles;
    const auto& vehicles = step.obstacles ? *step.obstacles : no_vehicles;
    std::vector<Vec2> next(list.size());
    std::vector<Vec2> velocity(list.size());
    for (const auto index : order) {
        const auto& me = before[index];
        const double v0 = me.request->speed;
        const double exit_s = me.direction == 1 ? crossing.length : 0;
        // The target: the far side on the centre line (K-197), or the corner beside a vehicle in the way (K-199).
        Vec2 goal{exit_s, 0};
        const FrameBox* in_way = nullptr;
        double nearest = 2;
        for (const auto& box : boxes) {
            if (!segment_hits_box({me.s, me.ell}, goal, box.lo_s - radius, box.hi_s + radius, box.lo_l - radius, box.hi_l + radius)) continue;
            const double entry_s = me.direction == 1 ? box.lo_s - radius : box.hi_s + radius;
            const double t = (entry_s - me.s) / (goal.s - me.s);
            const double key = std::max(0.0, t);
            if (key < nearest - 1e-12 || (std::abs(key - nearest) <= 1e-12 && in_way && *box.obstacle->id < *in_way->obstacle->id)) {
                nearest = key;
                in_way = &box;
            }
        }
        if (in_way) {
            const double high_edge = in_way->hi_l + radius, low_edge = in_way->lo_l - radius;
            const bool high_ok = high_edge <= center_limit + kTolerance, low_ok = low_edge >= -center_limit - kTolerance;
            if (high_ok || low_ok) {
                bool use_high = high_ok;
                if (high_ok && low_ok) {
                    const double to_high = std::abs(me.ell - high_edge), to_low = std::abs(me.ell - low_edge);
                    use_high = std::abs(to_high - to_low) > kTolerance ? to_high < to_low : me.request->id < *in_way->obstacle->id;  // K-198 tie
                }
                const double edge = use_high ? high_edge : low_edge;
                const bool beside = use_high ? me.ell >= edge - kTolerance : me.ell <= edge + kTolerance;
                const double near_s = me.direction == 1 ? in_way->lo_s - radius : in_way->hi_s + radius;
                const double far_s = me.direction == 1 ? in_way->hi_s + radius : in_way->lo_s - radius;
                goal = {beside ? far_s : near_s, edge};
            }
        }
        double gs = goal.s - me.s, gl = goal.l - me.ell;
        const double gd = std::hypot(gs, gl);
        if (gd > 1e-9) {
            gs /= gd;
            gl /= gd;
        } else {
            gs = me.direction;
            gl = 0;
        }
        Vec2 a{(v0 * gs - me.vs) / config_.tau_s, (v0 * gl - me.vell) / config_.tau_s};
        for (const auto other_index : order) {  // walker-walker (K-125, K-126, K-198)
            if (other_index == index) continue;
            const auto& other = before[other_index];
            const double ds = me.s - other.s, dl = me.ell - other.ell, dist = std::hypot(ds, dl);
            const double sign = dl > kTolerance ? 1 : dl < -kTolerance ? -1 : (me.request->id < other.request->id ? 1 : -1);
            const double dl_eff = sign * std::max(std::abs(dl), radius);
            const double norm = std::hypot(ds, dl_eff);
            const double strength = config_.ped_a * std::exp((2 * radius - dist) / config_.ped_b);
            a.s += strength * ds / norm;
            a.l += strength * dl_eff / norm;
        }
        a.l += config_.wall_a * (std::exp(-(wall - me.ell) / config_.wall_b) - std::exp(-(wall + me.ell) / config_.wall_b));  // K-127, K-128
        const double wx = frame.x(me.s, me.ell), wy = frame.y(me.s, me.ell);
        const double vx = me.vs * frame.tx - me.vell * frame.ty, vy = me.vs * frame.ty + me.vell * frame.tx;
        for (const auto& obstacle : vehicles) {  // vehicles (K-135 to K-137)
            const double rx = wx - obstacle.x, ry = wy - obstacle.y, dist = std::hypot(rx, ry);
            if (dist < 1e-9) continue;
            const double nx = rx / dist, ny = ry / dist;
            if (vx * nx + vy * ny >= 0) continue;  // only while moving toward the vehicle
            const double phi = std::atan2(ry, rx) - obstacle.yaw, half_l = obstacle.length / 2, half_w = obstacle.width / 2;
            const double reach = half_l * half_w / std::hypot(half_w * std::cos(phi), half_l * std::sin(phi));
            const double strength = config_.veh_a * std::exp((reach - dist) / config_.veh_b);
            a.s += strength * (nx * frame.tx + ny * frame.ty);
            a.l += strength * (-nx * frame.ty + ny * frame.tx);
        }
        Vec2 v{me.vs + a.s * dt, me.vell + a.l * dt};
        const double speed = std::hypot(v.s, v.l), cap = kSpeedCapFactor * v0;  // K-195
        if (speed > cap) {
            v.s *= cap / speed;
            v.l *= cap / speed;
        }
        velocity[index] = v;
        next[index] = {me.s + v.s * dt, me.ell + v.l * dt};
    }

    std::vector<std::size_t> done;
    for (const auto index : order) {
        auto& walker = list[index];
        const auto& me = before[index];
        const int direction = me.direction;
        Vec2 to = next[index];
        to.l = std::max(-center_limit, std::min(center_limit, to.l));
        // The walker's own coordinate u runs from its entry end; a conflict band occupied by a vehicle holds it back (legacy rule).
        const double from_u = direction == 1 ? me.s : crossing.length - me.s;
        double to_u = std::max(std::min(0.0, from_u), std::min(crossing.length, direction == 1 ? to.s : crossing.length - to.s));
        for (const auto& band : crossing.bands) {
            const auto [start, end] = band_range(crossing, band, direction);
            if (step.vehicle_reserved(band.permit) && from_u + kHalfBody <= start + kTolerance && intersects(from_u, to_u, start, end)) {
                to_u = std::min(to_u, std::max(from_u, start - kHalfBody));
            }
        }
        to.s = direction == 1 ? to_u : crossing.length - to_u;
        // Vehicle bodies at the start of the step: stop short of them, then slide along the body (sideways first).
        Vec2 at{me.s, me.ell};
        const double whole = free_fraction(at, to, direction);
        const Vec2 wanted = to;
        at = {me.s + (to.s - me.s) * whole, me.ell + (to.l - me.ell) * whole};
        if (whole < 1) {
            const Vec2 side{at.s, wanted.l};
            const double t_side = free_fraction(at, side, direction);
            at = {at.s, at.l + (side.l - at.l) * t_side};
            const Vec2 onward{wanted.s, at.l};
            const double t_onward = free_fraction(at, onward, direction);
            at = {at.s + (onward.s - at.s) * t_onward, at.l};
        }
        walker.prev_s = me.s;
        walker.prev_ell = me.ell;
        walker.s = at.s;
        walker.ell = at.l;
        walker.vs = velocity[index].s;
        walker.vell = velocity[index].l;
        walker.rs = (at.s - me.s) / dt;
        walker.rell = (at.l - me.ell) / dt;
        const double u = direction == 1 ? at.s : crossing.length - at.s;
        walker.along = u;
        walker.speed = (u - from_u) / dt;
        blocked.insert(crossing.whole_movements.begin(), crossing.whole_movements.end());
        protect_bands(step, walker, from_u, u, blocked, events);
        if (u >= crossing.length - kTolerance) {
            if (walker.request->itinerary) add_event(events, "pedestrian_crosswalk_exit", *walker.request, crossing);
            else add_event(events, "despawn", *walker.request, crossing).reason = "crosswalk_cleared";
            finished.push_back(walker);
            done.push_back(index);
        }
    }
    std::sort(done.begin(), done.end());
    for (auto i = done.rbegin(); i != done.rend(); ++i) list.erase(list.begin() + static_cast<std::ptrdiff_t>(*i));
    return finished;
}

// The crowd's replacement for the one-walker block of World::advance_crosswalks. The pending queue stays the legacy World member (the
// observation, the external pedestrians and the itinerary stages keep reading it); the walkers on the crossing live in the crowd.
void World::step_crowd_crossing(std::size_t index, int64_t next_tick, const std::string& signal_state,
    const std::unordered_map<std::size_t, std::unordered_set<std::string>>& reservations, const std::vector<CrowdObstacle>& obstacles,
    const std::function<bool(double, double, double, double)>& hits_vehicle, std::unordered_set<std::size_t>& blocked,
    std::vector<Walker>& finished, std::vector<WorldEvent>& events) {
    CrowdStep step;
    step.index = index;
    step.scenario = scenario_;
    step.crossing = &scenario_->crosswalks[index];
    step.next_tick = next_tick;
    step.dt = scenario_->dt;
    step.signal_state = &signal_state;
    step.obstacles = &obstacles;
    step.hits_vehicle = hits_vehicle;
    // walker_priority.cpp: where one of the two rules holds vehicles one by one, a vehicle held for the walkers does not count as
    // reserving the crosswalk, and the walkers no longer close the movements' entries as a whole.
    const auto& crossing = *step.crossing;
    const bool priority = crossing.signal.empty() ? scenario_->pedestrian_give_way.present
        : scenario_->pedestrian_turn_yield.present && !crossing.movement_waits.empty();
    step.vehicle_reserved = [&](std::size_t key) {
        const auto found = reservations.find(key);
        if (found == reservations.end()) return false;
        if (!priority) return !found->second.empty();
        const auto held = priority_.held.find(index);
        return std::any_of(found->second.begin(), found->second.end(), [&](const auto& agent) {
            return held == priority_.held.end() || !held->second.count(agent);
        });
    };
    std::unordered_set<std::size_t> unused;
    auto& closed = priority ? unused : blocked;
    for (const auto& done : crowd_.advance(step, closed, events)) finished.push_back(Walker{done.request, done.stage});
    // Admission order does not depend on arrival order: request tick, then id.
    auto& pending = crosswalk_state_[index].pending;
    std::stable_sort(pending.begin(), pending.end(), [](const Walker& a, const Walker& b) {
        return std::tie(a.request->tick, a.request->id) < std::tie(b.request->tick, b.request->id);
    });
    std::vector<double> hazards;
    if (priority) {
        const bool waiting = std::any_of(pending.begin(), pending.end(), [&](const Walker& walker) {
            return (crossing.signal.empty() || signal_state == "green" || (signal_state == "red" && next_tick < walker.request->red_until)) &&
                has_refuge_space(walker.request->id, walker.leg().entry_refuge) && has_refuge_space(walker.request->id, walker.leg().destination_refuge);
        });
        hazards = priority_update(index, !crowd_.walkers(index).empty(), waiting);
    }
    const double start_up = crossing.signal.empty() ? scenario_->pedestrian_give_way.start_up_s : scenario_->pedestrian_turn_yield.start_up_s;
    for (auto walker = pending.begin(); walker != pending.end();) {
        const auto& stage = walker->leg();
        const auto& id = walker->request->id;
        // From the queue place itself (walker_footway.cpp), so that nothing has to catch up: kerb_pose's place.
        const double back = scenario_->pedestrian_footway ? std::max(walker->queue_back, crossing.kerb_room[stage.direction > 0 ? 0 : 1][3]) : 0;
        if (!has_refuge_space(id, stage.entry_refuge) || !has_refuge_space(id, stage.destination_refuge) ||
            !crowd_.can_enter(step, *walker->request, walker->stage, back, walker->queue_lateral) || yield_holds(index, *walker, next_tick, events)) {  // V7-02
            ++walker;
            continue;
        }
        const double needed = (crossing.length + back) / walker->request->speed + start_up;  // critical gap (HCM 2010: L / Sp + ts)
        if (std::any_of(hazards.begin(), hazards.end(), [&](double arrives_s) { return arrives_s < needed; })) {
            if (priority_.waited.insert(id + "#" + std::to_string(walker->stage)).second) {
                pedestrian_event("pedestrian_wait_vehicle", *walker, events);
            }
            ++walker;
            continue;
        }
        yield_admitted(index, *walker, events);
        reserve_refuge(id, stage.destination_refuge);
        crowd_.admit(step, *walker->request, walker->stage, closed, events, back, walker->queue_lateral);
        walker = pending.erase(walker);
    }
}

}  // namespace junction::world
