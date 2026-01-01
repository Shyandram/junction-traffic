#pragma once

// closed_loop.freeway: the v0.4 (G12) freeway switches. The block is absent by default and every switch is off by default, so a
// package without it keeps its bytes. Plan docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md Task 4; rules register V-01, V-09, V-10.

#include "world/route.h"

#include <string>
#include <unordered_map>

struct yyjson_val;

namespace junction::world {

struct FreewaySwitches {
    bool present = false;              // the closed_loop.freeway block exists
    bool class_speed_limits = false;   // V-09: lane field speed_limit_by_type_mps caps by vehicle type
    bool class_lane_changes = false;   // V-01: bus, heavy_vehicle and articulated_vehicle use the car required-transfer path
    bool cooperative_yield = false;    // V-05: freeway_weave.h compute_yield_caps; needs yield_decel_mps2 on a lane_change_zones row
    bool weave_priority = false;       // V-07: freeway_weave.h WeavePriority
    bool required_room_relative = false;     // V-14: required_room "relative-braking-v1": keep-clear room of a required transfer follows the closing speed of a moving leader
    bool missed_exit_exit_zones = false;     // V-17: missed_exit_scope "exit-zones": the missed-exit continuation applies only at required zones whose row is marked required_role "exit"
    bool gap_seeking = false;                // V-18: gap_seeking "target-gap-v1": a required transfer blocked by the gap rule slows (bounded) toward the gap it would be accepted in soonest
    bool required_distance_hold_run = false; // V-16: required_distance "hold-run-v1": the attempt distance of a required transfer is capped at the zone length still ahead, down to the hold run
};

// Throws std::runtime_error "closed_loop.freeway: unsupported <key>" for an unknown key or version.
FreewaySwitches parse_freeway(yyjson_val* block);

// Zone row field yield_decel_mps2 (V-05): 0 when absent. Throws if the key is present without cooperative_yield, or is not a finite number above 0.
double parse_yield_decel(yyjson_val* zone_val, const std::string& zone_id, const FreewaySwitches& freeway);
// Zone row field required_role (V-17): true for "exit". Throws if present without closed_loop.freeway.missed_exit_scope, or if it holds another value.
bool parse_exit_zone(yyjson_val* zone_val, const std::string& zone_id, const FreewaySwitches& freeway);
// missed_exit_scope with no zone row marked required_role "exit" is refused (a switch that would do nothing).
void check_exit_zones(const FreewaySwitches& freeway, bool any_zone_is_exit);
// cooperative_yield with no zone row carrying yield_decel_mps2 is refused (a switch that would do nothing).
void check_yield_zones(const FreewaySwitches& freeway, bool any_zone_has_yield);

// Vehicle types that may plan and run a lane change when class_lane_changes is on (register V-01).
bool freeway_transfer_class(const std::string& type) noexcept;

// Lane field speed_limit_by_type_mps: { "<type>": number }. Throws if the switch is off or a value is not a finite positive number.
std::unordered_map<std::string, double> parse_class_limits(
    yyjson_val* lane_val, const std::string& lane_id, const FreewaySwitches& freeway);

// Per-type posted-limit maps: posted_limits plus the by-type caps, for each type that has at least one by-type entry.
using PostedLimits = std::unordered_map<std::string, double>;
std::unordered_map<std::string, PostedLimits> build_class_posted_limits(
    const std::unordered_map<std::string, std::unordered_map<std::string, double>>& lane_class_limits,
    const PostedLimits& posted_limits);

// V-10 load check: a start lane that forbids the vehicle type is refused with the lane id (not silently re-laned).
void check_start_lane_allows(const LaneNetwork& network, const std::string& lane_id, const std::string& type, const std::string& vehicle_id);

}  // namespace junction::world
