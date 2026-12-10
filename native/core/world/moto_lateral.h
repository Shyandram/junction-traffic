#pragma once

// v10 T1: default-on motorcycle side-by-side and lane filtering. Load-time derivation of filtering zones (docs/superpowers/specs/
// 2026-12-10-motorcycle-lateral-default-design.md sections 3.1 and 3.2). This file owns the scenario switch, the per-lane switch and the
// geometry of the derived zones; the behaviour that uses them (design D1 to D8) is T2 and lives in world.cpp and filtering.cpp.
//
// Every tolerance below is an [assumption] of the design (section 4) unless it names a source; none is fitted.

#include "world/route.h"

#include "filtering.h"

#include <cstddef>
#include <limits>
#include <functional>
#include <string>
#include <utility>
#include <vector>

namespace junction::world {

struct Scenario;
struct OccupancyIntervalInfo;

// closed_loop.motorcycle_lateral. Default: derive when the package has static motorcycle demand. Off: derive nothing (output identical to v0.9).
// On: derive whether or not the static demand has a motorcycle (external flow, scripted or streamed arrivals).
enum class MotoLateralMode { Default, Off, On };

struct MotoLateralTuning {
    double straight_tolerance_m = 0.05;     // horizontal distance of every inner vertex to the chord of a straight run
    double height_tolerance_m = 0.05;       // height of every vertex of a straight run relative to its first vertex (slope lanes get no zone)
    double min_run_m = 15.0;                // shortest zone: 4 m return margin + 9 m lookahead + 2 m usable
    double parallel_angle_rad = 0.017453292519943295;      // 1 degree: two lanes are parallel for a seam
    double spacing_tolerance_m = 0.10;      // seam spacing against the mean of the two lane widths
    double along_tolerance_m = 0.5;         // along-lane difference between equal stations of the two lanes of a seam
    double seam_height_tolerance_m = 0.30;  // height difference of the two lanes of a seam (research/corridor-filtering.mjs MARKING_ELEVATION_TOLERANCE_M)
    double neighbour_angle_rad = 0.17453292519943295;      // 10 degrees: a lane this close to parallel beside a lane counts as its neighbour
    double neighbour_slack_m = 0.5;         // a neighbour is at most half the two widths plus this away
    double open_end_distance_m = 0.5;       // a zone ending this close to the lane end, before a junction movement, is open-ended (design D4)
    double sample_step_m = 1.0;             // station step of the seam and neighbour scans
};

// One lane as the derivation sees it.
struct MotoLane {
    std::string id;
    std::vector<Vec3> centerline;
    bool has_width = false;
    double width_m = 0.0;
    bool allows_motorcycle = false;
    bool excluded = false;          // hand-written filtering, waiting area, merge zone, parking, closure, ...: the whole lane is left alone
    bool off = false;               // lane key "motorcycle_lateral": "off"
    bool ends_at_junction = false;  // every successor is a junction movement (and there is at least one)
    bool ends_route = false;        // v10 T2: no successor at all: the route ends at the lane end
};

struct MotoZone {
    int side = -1;                // -1 right, +1 left: the side the motorcycle moves to (FilteringInput::side)
    double start = 0.0, end = 0.0;  // lane stations
    double lane_width = 0.0;
    bool open_end = false;
    bool ends_route = false;      // v10 T2: the zone reaches the end of a lane that has no successor: the derivation gives it no end gate (FilteringInput::end = infinity)
    std::string seam_lane;        // empty: an edge zone; otherwise the same-direction neighbour sharing the lane line
    double across = 0.0;          // seam only: signed lateral distance to the neighbour's centre line (positive to the left); measured, not the mean width
    double adjacent_width = 0.0;
};

struct MotoLaneZones {
    std::string lane_id;
    std::vector<MotoZone> zones;  // priority order: right seam, left seam, right edge; at most one per side
};

struct MotoLateralReport {
    bool derived = false;                     // the derivation ran (mode and demand allowed it)
    std::size_t lanes = 0;
    std::size_t lanes_motorcycle = 0;         // lanes that allow motorcycles
    std::size_t lanes_motorcycle_width = 0;   // ... and carry width_m
    std::size_t lanes_straight = 0;           // ... and have a straight run of at least min_run_m
    std::size_t lanes_excluded = 0;           // motorcycle lanes with width left out by a hand-written zone, a special feature or the lane switch
    std::size_t lanes_usable = 0;             // straight, not excluded, and a straight run of at least min_run_m (lane-change zones do not cut it)
    std::size_t lanes_zoned = 0;              // lanes with at least one derived zone
    std::size_t edge_zones = 0;
    std::size_t seam_pairs = 0;
    double zone_length_m = 0.0;               // sum of the lengths of the derived zones (a seam counts once per lane)
};

// --- T2 behaviour helpers (design D1, D3, D5); the world hooks in world.cpp call these ---------------------------------------------------------

/** A follower slower than this stands still: a rider returning in front of it is no danger (D3). [assumption] */
constexpr double kStandingSpeed = 0.05;

/** D1: leader-class code written in the occupancy rows: 0 none, 1 car, 2 motorcycle, 3 bus/heavy/articulated, 4 bicycle. */
inline unsigned leader_class_code(const std::string& type) noexcept {
    if (type == "car") return 1;
    if (type == "motorcycle") return 2;
    if (type == "bus" || type == "heavy_vehicle" || type == "articulated_vehicle") return 3;
    return type == "bicycle" ? 4 : 0;
}
inline bool accepts_leader(std::uint32_t mask, unsigned code) noexcept { return code < 32 && ((mask >> code) & 1u) != 0; }

/**
 * D3: the return-to-centre check of research/corridor-filtering.mjs chooseFiltering (rearClearance / frontClearance) for the in-lane path, the same test
 * plan_seam_filter applies on a seam. A row that overlaps the rider's new lateral range but not the old one blocks the return when it is ahead and closer
 * than the rider's own stopping distance, or when it is a follower that could not stop behind the returning rider (its standing gap plus its braking distance, no time headway; a follower that stands still never blocks). `stopping(gap, speed, decel)` is the
 * caller's stopping-distance function. Rows whose lateral bounds are unknown count as overlapping.
 */
struct ReturnProbe {
    double old_offset, next_offset, half_width, rear, front, clearance;
    double own_gap, own_speed, own_braking;
};
bool return_blocked(const OccupancyIntervalInfo* rows, std::size_t count, const std::string& self, const ReturnProbe& probe,
    const std::function<double(double, double, double)>& stopping);

/**
 * D4: true when a row of `rows` lies in the rider's swept band: overlapping its length (plus `longitudinal_clearance`) and the lateral range [lower, upper]
 * (plus `clearance`). `only_code` (non-zero) keeps the rows of that leader class, `min_until` the rows reaching at least that station, `max_speed` the rows no faster than that. Used to tell a rider that
 * is held at the gate by another rider (a deadlock) from one held by a car that will pull away.
 */
bool swept_conflict(const OccupancyIntervalInfo* rows, std::size_t count, const std::string& self, double rear, double front, double lower, double upper,
    double clearance, double longitudinal_clearance, unsigned only_code = 0, double min_until = -std::numeric_limits<double>::infinity(),
    double max_speed = std::numeric_limits<double>::infinity());

/** D5: the zone used to ease a non-zero offset back to centre where no zone covers the rider (junction movement, a lane without a zone): open-ended, no start. */
FilteringInput ease_zone() noexcept;

/** Pure geometry. `lanes` are in package order; the result lists, in the same order, the lanes that got at least one zone. */
std::vector<MotoLaneZones> derive_moto_zones(const std::vector<MotoLane>& lanes, MotoLateralReport* report = nullptr,
    const MotoLateralTuning& tuning = {});

/** Longest straight run of a polyline as lane stations {start, end}; {0, 0} when there is none of at least `tuning.min_run_m`. Exposed for tests. */
std::pair<double, double> longest_straight_run(const std::vector<Vec3>& centerline, const MotoLateralTuning& tuning = {});

/**
 * Called at the end of load_scenario. Reads closed_loop.motorcycle_lateral and the lane keys, and (mode Default with static motorcycle demand, or mode On)
 * writes the derived zones into Scenario::lane_filtering / seam_filtering (and the *_second maps for a lane's other side). Throws on an invalid
 * switch value. With mode Off, or without motorcycle demand under Default, the scenario is left exactly as loaded.
 */
void apply_moto_lateral(Scenario& scenario);

}  // namespace junction::world
