// closed_loop.pedestrian_footway = { "version": "social-force-v1" }: walkers on footways keep off each other (the crowd's social
// force with the parameters of closed_loop.pedestrian_crowd, which it needs) and those waiting at a kerb stand in a queue beside
// the crosswalk's mouth, leaving it free for the people coming off. Absent by default, and then none of this runs.
// Register K-810..K-812: docs/superpowers/research/2026-12-10-v07-rules-register.md.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <unordered_map>
#include <vector>

#include "world/world.h"

namespace junction::world {

namespace {

constexpr double kTolerance = 1e-8;  // world.cpp
// [assumption] the queue at a kerb: three places each side of a mouth left 1.2 m wide, then the next row back.
constexpr double kMouthHalfM = 0.6, kPlaceM = 0.55, kRowM = 0.6;
constexpr int kPlacesPerSide = 3;
constexpr double kCellM = 2;  // no walker farther than this is felt: ped_a exp((0.6 - 2) / 0.08) < 1e-6 m/s2
// [assumption] a walker held below a fifth of its speed for 3 s (two meeting where there is no room to pass) turns its
// shoulder and squeezes by for 2 s: nobody stands for ever.
constexpr int kStuckTicks = 30, kSqueezeTicks = 20;

struct Body {
    double x = 0, y = 0;
};

std::int64_t cell(double x, double y) {
    return (static_cast<std::int64_t>(std::floor(x / kCellM)) << 32) ^ (static_cast<std::int64_t>(std::floor(y / kCellM)) & 0xffffffff);
}

}  // namespace

// Where the k-th walker waiting at one end of a crosswalk stands: metres along the kerb (left of one walking on is positive) and
// back from the path's end, within `room` = { left, right, back, first row }. Those beyond the last row stand in it again.
std::pair<double, double> World::kerb_place(std::size_t k, const std::array<double, 4>& room) {
    std::vector<double> row;
    for (int i = 0; i < kPlacesPerSide; ++i) {
        const double reach = kMouthHalfM + kPlaceM / 2 + kPlaceM * i;
        if (reach <= room[0]) row.push_back(reach);
        if (reach <= room[1]) row.push_back(-reach);
    }
    if (row.empty()) row.push_back(0);  // no footway beside the mouth: one column back from it
    const auto rows = static_cast<std::size_t>(room[2] / kRowM) + 1;
    return {row[k % row.size()], room[3] + kRowM * static_cast<double>(std::min(k / row.size(), rows - 1))};
}

Pose World::footway_pose(const Walker& walker) const {
    const auto& stage = walker.leg();
    Pose pose = pose_at(stage.sidewalk, walker.position, walker.speed);
    pose.position_m[0] -= walker.ell * std::sin(pose.yaw_rad);
    pose.position_m[1] += walker.ell * std::cos(pose.yaw_rad);
    return pose;
}

// Moves the footway walkers one step, each from the places all had at its start.
void World::footway_step(std::vector<Walker>& walkers) {
    const auto& config = scenario_->pedestrian_crowd;
    const double dt = scenario_->dt, contact = 2 * config.body_radius_m;
    std::vector<Body> bodies;
    std::unordered_map<std::int64_t, std::vector<std::size_t>> grid;
    const auto add = [&](double x, double y) {
        grid[cell(x, y)].push_back(bodies.size());
        bodies.push_back({x, y});
    };
    std::vector<Pose> poses;
    poses.reserve(walkers.size());
    for (const auto& walker : walkers) {
        poses.push_back(footway_pose(walker));
        add(poses.back().position_m[0], poses.back().position_m[1]);
    }
    // Those waiting at the kerbs take their places, first come first, and are in the way of those walking.
    for (std::size_t i = 0; i < crosswalk_state_.size(); ++i) {
        std::size_t count[2] = {0, 0};
        for (auto& walker : crosswalk_state_[i].pending) {
            const int direction = walker.leg().direction;
            std::tie(walker.queue_lateral, walker.queue_back) =
                kerb_place(count[direction > 0]++, scenario_->crosswalks[i].kerb_room[direction > 0 ? 0 : 1]);
            const Pose pose = kerb_pose(scenario_->crosswalks[i], walker);
            add(pose.position_m[0], pose.position_m[1]);
        }
    }
    for (std::size_t i = 0; i < walkers.size(); ++i) {
        auto& walker = walkers[i];
        if (walker.waits_for_refuge) continue;
        const Pose& pose = poses[i];
        const double tx = std::cos(pose.yaw_rad), ty = std::sin(pose.yaw_rad), v0 = walker.request->speed;
        double as = (v0 - walker.forward) / config.tau_s, al = -walker.sideways / config.tau_s;
        if (walker.squeeze > 0) {
            --walker.squeeze;
        } else {
            const double x = bodies[i].x, y = bodies[i].y;
            for (int dx = -1; dx <= 1; ++dx) {
                for (int dy = -1; dy <= 1; ++dy) {
                    const auto found = grid.find(cell(x + dx * kCellM, y + dy * kCellM));
                    if (found == grid.end()) continue;
                    for (const auto other : found->second) {
                        if (other == i) continue;
                        const double rx = x - bodies[other].x, ry = y - bodies[other].y;
                        const double ds = rx * tx + ry * ty, dl = -rx * ty + ry * tx, dist = std::hypot(ds, dl);
                        if (dist > kCellM) continue;
                        // As on the crosswalks (K-198): somebody straight ahead is passed on one side, never pushed back from only.
                        const double sign = dl > kTolerance ? 1 : -1;  // dead ahead: each steps to its right
                        const double dl_effective = sign * std::max(std::abs(dl), config.body_radius_m);
                        const double strength = config.ped_a * std::exp((contact - dist) / config.ped_b) / std::hypot(ds, dl_effective);
                        as += strength * ds;
                        al += strength * dl_effective;
                    }
                }
            }
        }
        // The line's free room beside it, from the importer (the kerb on one side, walls on the other).
        double left = 0.45, right = 0.45;  // [assumption] where the map does not say
        const auto room = scenario_->pedestrian_link_rooms.find(pose.location.lane_id);
        if (room != scenario_->pedestrian_link_rooms.end()) std::tie(left, right) = room->second;
        al += config.wall_a * (std::exp(-(right + config.body_radius_m + walker.ell) / config.wall_b) -
            std::exp(-(left + config.body_radius_m - walker.ell) / config.wall_b));
        // Never backwards, and no faster than on a crosswalk (K-195).
        walker.forward = std::clamp(walker.forward + as * dt, 0.0, 1.3 * v0);
        walker.sideways = std::clamp(walker.sideways + al * dt, -v0, v0);
        walker.ell = std::clamp(walker.ell + walker.sideways * dt, -right, left);
        walker.slow_ticks = walker.forward < v0 / 5 ? walker.slow_ticks + 1 : 0;
        if (walker.slow_ticks >= kStuckTicks) {
            walker.slow_ticks = 0;
            walker.squeeze = kSqueezeTicks;
        }
        const double from = walker.position;
        walker.position = std::min(walker.leg().sidewalk.length, from + walker.forward * dt);
        walker.speed = (walker.position - from) / dt;
    }
}

}  // namespace junction::world
