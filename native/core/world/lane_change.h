#pragma once

#include "world/profile.h"
#include "world/route.h"

#include <array>
#include <cstdint>
#include <functional>
#include <limits>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace junction::world {

class MergeGuard;
struct WorldEvent;

struct DestinationGroup {
    std::string id;
    std::vector<std::string> lanes;
};

struct LaneChangeZoneInput {
    std::string id;
    std::string source_lane_id;
    std::string target_lane_id;
    std::string source;
    std::array<double, 2> source_s_m{};
    std::array<double, 2> target_s_m{};
    bool has_station_pairs = false;
    std::vector<std::array<double, 2>> station_pairs_m;
    // Driven car's zones only: the lanes the change may run on into after the source and target lanes (the intervals then count
    // along all of them).
    bool driven = false;  // a zone of --driven: it looks for who comes from behind on every way into the target lane
    std::vector<std::string> source_then, target_then;
    std::vector<std::string> allowed_types;
    std::string commitment_policy;
    std::string gap_policy;
    std::string trigger;
    double yield_decel_mps2 = 0.0;  // V-05 (freeway.h parse_yield_decel); 0 = none
    bool missed_exit_here = true;   // V-17: false where missed_exit_scope "exit-zones" is on and the row is not an exit zone (the continuation does not apply there)

    bool has_mobil = false;
    double mobil_politeness = 0.0;
    double mobil_threshold_mps2 = 0.0;
    double mobil_safe_deceleration_mps2 = 0.0;

    bool has_allow_overtaking_return = false;
    bool allow_overtaking_return = false;

    bool has_minimum_closing_speed = false;
    double minimum_closing_speed_mps = 0.0;

    bool has_maximum_lateral_speed = false;
    double maximum_lateral_speed_mps = 0.0;

    bool has_pace_lateral_entry = false;
    bool pace_lateral_entry = false;

    bool has_prohibited_crossing = false;
    int64_t crossing_seed = 0;
    double crossing_willingness_probability = 0.0;
    bool crossing_legacy_keys = false;  // closed_loop.stream_keys "pre-g27": the legacy [seed, zone, agent] key
    bool has_marking_fraction = false;
    double crossing_marking_fraction = 0.5;
};

struct LaneChangeRestrictionInput {
    std::string id;
    std::string zone_id;
    bool has_source_s = false;
    std::array<double, 2> source_s_m{};
    int64_t tick = 0;
    int64_t until_tick = 0;
    std::string source;
};

struct RestrictionEntry {
    std::string id;
    std::string zone_id;
    double from = 0.0;
    double to = 0.0;
    int64_t tick = 0;
    int64_t until_tick = 0;
};

struct ActiveRestrictions {
    std::vector<std::string> ordered_ids;
    std::unordered_map<std::string, const RestrictionEntry*> by_id;
    std::unordered_map<std::string, std::vector<const RestrictionEntry*>> by_zone;
};

struct MobilPolicy {
    double politeness = 0.0;
    double threshold = 0.0;
    double safety = 0.0;
};

struct ProhibitedCrossing {
    int64_t seed = 0;
    double willingness_probability = 0.0;
    double marking_fraction = 0.5;
    double progress_at_marking = 0.5;
    bool legacy_key = false;
};

struct CompiledLaneChangeZone {
    std::string id;
    std::string from;
    std::string to;
    std::string type;
    std::string commitment;
    bool keep_clear = false;
    std::string trigger;
    bool queue_bypass = false;
    bool has_min_closing_speed = false;
    double min_closing_speed = 0.0;
    bool has_max_lateral_speed = false;
    double max_lateral_speed = 0.0;
    bool pace_lateral_entry = false;
    bool relative_braking_gap = false;
    double yield_decel = 0.0;  // V-05: the deceleration a yielding follower is capped to (scenario parameter, no default)
    bool missed_exit_here = true;  // V-17: the missed-exit continuation applies at this required zone
    bool has_mobil = false;
    MobilPolicy mobil{};
    bool allow_overtaking_return = false;
    bool has_crossing = false;
    ProhibitedCrossing crossing{};

    double start = 0.0;
    double end = 0.0;
    const Segment* target_segment = nullptr;
    // Each segment of the target side and where it starts in the target route's stations: the target lane, the pieces the zone
    // runs on into, and, for --driven's zones, every way into the target lane (negative). Empty: the target lane only.
    std::vector<std::pair<const Segment*, double>> target_run;
    // A zone that runs on over more than one piece: the later segments of the source side in the zone's stations, and the
    // later target lanes. Empty otherwise.
    std::vector<std::pair<const Segment*, double>> source_run;
    std::vector<std::string> later_targets;
    bool driven = false;
    double target_start = 0.0;
    double target_end = 0.0;

    bool curved = false;
    double width = 0.0;
    Vec3 axis{};
    Vec3 lateral{};
    double shift = 0.0;
    double max_ratio = 1.0;
    double min_ratio = 1.0;
    bool has_compact_run = false;
    double compact_run = 0.0;
    double target_normal_rate = 0.0;
    std::vector<std::array<double, 2>> station_pairs;
    std::vector<double> pair_ratios;

    double target_at(double station) const noexcept;
    double ratio_at(double station) const noexcept;
};

// The relative-braking-v1 gap (the physical lower bound of spec F-03) with the old 1.0 s follower response of the fixed rule (lane_change.cpp kGapSeconds).
double relative_braking_gap_m(double follower_speed, double follower_brake, double front_speed, double front_brake, double static_gap) noexcept;

struct RequiredTransferNode {
    const CompiledLaneChangeZone* zone = nullptr;
    Route route;
    double hold = 0.0;
    std::shared_ptr<const RequiredTransferNode> next;
    // V-02 (required_search.h): planned after ordinary successor lanes, so the vehicle waits until it is on zone->from, and hold is a
    // station of the route the vehicle drives when it reaches this node.
    bool after_successors = false;
};

// V-08, V-17: the vehicle (Agent or ArrivalRequest) has a missed-exit continuation that applies at its current required zone. With
// missed_exit_scope off every zone has missed_exit_here true, so this is "required transfer and a continuation".
template <class Vehicle>
inline bool missed_exit_applies(const Vehicle& vehicle) noexcept {
    return vehicle.required_transfer && !vehicle.missed_exit_destination.empty() &&
           (vehicle.required_transfer->zone == nullptr || vehicle.required_transfer->zone->missed_exit_here);
}

struct SpeedEnvelopeSection {
    double start = 0.0;
    double end = 0.0;
    double speed = 0.0;
};

struct ActiveLaneChange {
    const CompiledLaneChangeZone* zone = nullptr;
    Route route;
    double radius = 0.0;
    double distance = 0.0;
    double origin = 0.0;
    double source_offset = 0.0;
    std::string leader_id;
    std::string obstruction_id;
    bool policy = false;
    std::vector<SpeedEnvelopeSection> speed_envelope;
};

struct LaneChangeIntent {
    const CompiledLaneChangeZone* zone = nullptr;
    double recent = 0.0;
    std::string obstruction_id;
    bool announced = false;
    bool has_blocked = false;
    std::string blocked_key;
    bool has_approach_speed_limit = false;
    double approach_speed_limit = 0.0;
    // V-18: set for one step by plan() while a gap-seeking required transfer is to drop back; world.cpp motion_cap applies it. Cleared at the top of every plan().
    bool has_seek_cap = false;
    double seek_speed_cap = 0.0;
};

struct LastLaneChange {
    const CompiledLaneChangeZone* zone = nullptr;
    int64_t tick = 0;
    std::string leader_id;
};

struct LaneChangePoseInfo {
    std::string zone_id;
    std::string target_lane_id;
    double progress = 0.0;
};

struct OccupancyIntervalInfo {
    std::string id;
    double from = 0.0;
    double until = 0.0;
    bool has_kinematics = false;
    double speed_mps = 0.0;
    double braking_mps2 = 0.0;
    double gap_m = 0.0;
    double cruise_mps = 0.0;
    double acceleration_mps2 = 0.0;
    double comfort_braking_mps2 = 0.0;
    bool is_disabled_vehicle = false;
    bool is_road_object = false;
    bool is_roadside_stop = false;
    bool is_road_incident = false;
    double min_lateral = std::numeric_limits<double>::quiet_NaN();
    double max_lateral = std::numeric_limits<double>::quiet_NaN();
    // Speed toward the observer's lane centre (m/s, positive inward); 0 for a body that is not an intrusion candidate.
    double inward_speed_mps = 0.0;
    bool is_car = false;
    bool is_crosswalk_walker = false;
    // v10 D1: leader class (moto_lateral.h leader_class_code). Appended last on purpose: is_car above is what the old positional initialisers filled (see world.cpp).
    unsigned char leader_code = 0;
};

using SegmentIntervalsMap = std::unordered_map<std::size_t, std::vector<OccupancyIntervalInfo>>;

// V-14: free road ahead (`ahead`, to the nearest leader's rear less the gap), the control room (signals, merges) and that leader's kinematics.
struct ProgressProbe {
    double ahead = 0.0;
    double control = 0.0;
    bool leader_known = false;
    double leader_speed_mps = 0.0;
    double leader_braking_mps2 = 0.0;
};

struct LaneChangeCheckCallbacks {
    std::function<double(const std::string& id, double braking, double fallback)> response_buffer;
    std::function<bool(const std::string&)> lane_closed;
    std::function<double(const Route&, double front, double horizon, double center)> control_room;
    std::function<double(const Route&, const std::string& agent_id, double gap, double front, double horizon, double center)> progress_room;
    // V-14: the same query as progress_room, with its two parts kept apart and the nearest leader's kinematics. Set by the world; used only with required_room on.
    std::function<ProgressProbe(const Route&, const std::string& agent_id, double gap, double front, double horizon, double center)> progress_probe;
};

struct Agent;

/** Compiled lane-change zones, geometry, restrictions, and planner matching research/corridor-lane-change.mjs. */
class LaneChangeSystem {
public:
    void build(
        std::vector<LaneChangeZoneInput> zone_inputs,
        std::vector<LaneChangeRestrictionInput> restriction_inputs,
        const LaneNetwork& network,
        const std::vector<LaneInput>& lanes,
        const std::vector<MovementInput>& movements,
        const std::vector<std::vector<Vec3>>& stop_line_geoms,
        const MergeGuard* merge_guard,
        bool class_lane_changes = false);  // closed_loop.freeway.class_lane_changes (V-01)
    // V-14 and V-16 (closed_loop.freeway required_room, required_distance), both default off. Call after build.
    void set_required_options(bool room_relative, bool distance_hold_run) noexcept {
        required_room_relative_ = room_relative;
        required_distance_hold_run_ = distance_hold_run;
    }

    void set_gap_seeking(bool on) noexcept { gap_seeking_ = on; }  // V-18 (closed_loop.freeway.gap_seeking), default off

    bool empty() const noexcept { return zones_.empty(); }
    bool knows(const std::string& id) const { return by_id_.count(id) > 0; }
    bool has_restrictions() const noexcept { return !restrictions_.empty(); }

    ActiveRestrictions restrictions_at(int64_t tick) const;
    static void emit_restriction_changes(
        const ActiveRestrictions& before,
        const ActiveRestrictions& after,
        std::vector<WorldEvent>& events);

    std::shared_ptr<const RequiredTransferNode> required_entry(
        const LaneNetwork& network,
        const std::string& start,
        const std::string& end,
        const VehicleProfile& profile,
        double cruise,
        bool has_entry_front,
        double entry_front,
        double dt,
        const std::function<bool(const Route&)>& route_allowed,
        const std::optional<std::string>& continuation) const;

    // For required_search.cpp (V-02): the window arithmetic of required_entry, the constants it uses, and the zones from a lane.
    struct RequiredWindow {
        double padding;
        double run;
        double hold;
    };
    static RequiredWindow required_window(
        const CompiledLaneChangeZone& zone, const VehicleProfile& profile, double cruise, double dt) noexcept;
    static double required_cooldown_s() noexcept;
    static std::size_t required_max_transfers() noexcept;
    const std::vector<const CompiledLaneChangeZone*>& zones_from(const std::string& lane) const;

    std::optional<Route> target_route(
        const CompiledLaneChangeZone& zone,
        const Agent& agent,
        const LaneNetwork& network) const;

    std::vector<const CompiledLaneChangeZone*> policy_zones(const Agent& agent) const;

    struct PolicyPlanResult {
        bool started = false;
        std::string defer_reason;
    };

    PolicyPlanResult plan_policy(
        Agent& agent,
        const std::string& requested_zone_id,
        const LaneNetwork& network,
        const SegmentIntervalsMap& occupied,
        const ActiveRestrictions& active_restrictions,
        int64_t tick,
        double dt,
        const LaneChangeCheckCallbacks& checks,
        std::vector<WorldEvent>& events) const;

    void plan(
        Agent& agent,
        const LaneNetwork& network,
        const SegmentIntervalsMap& occupied,
        const ActiveRestrictions& active_restrictions,
        int64_t tick,
        double dt,
        const LaneChangeCheckCallbacks& checks,
        std::vector<WorldEvent>& events) const;

    static double target_position(const ActiveLaneChange& change, double source_position) noexcept;
    static double speed_limit(const ActiveLaneChange* change, double position, double braking, double dt) noexcept;
    static void apply_pose(
        const Agent& agent,
        const Pose& source,
        Pose& out_pose,
        LaneChangePoseInfo& out_info,
        bool include_pitch = false);
    static void finish_step(
        Agent& agent,
        int64_t tick,
        std::vector<WorldEvent>& events,
        double previous_position);

private:
    bool class_lane_changes_ = false;
    bool required_room_relative_ = false;
    bool required_distance_hold_run_ = false;
    bool gap_seeking_ = false;
    std::vector<std::unique_ptr<CompiledLaneChangeZone>> zones_;
    std::unordered_map<std::string, std::vector<const CompiledLaneChangeZone*>> by_source_;
    std::vector<const CompiledLaneChangeZone*> chains_;  // the zones with a source_run
    std::unordered_map<std::string, const CompiledLaneChangeZone*> by_id_;
    std::vector<RestrictionEntry> restrictions_;

    bool plan_candidate(
        Agent& agent,
        const CompiledLaneChangeZone& zone,
        const OccupancyIntervalInfo* slower_leader,
        const OccupancyIntervalInfo* obstruction,
        const std::optional<Route>& policy_route,
        const LaneNetwork& network,
        const RoutePart& part,
        double local,
        const SegmentIntervalsMap& occupied,
        const ActiveRestrictions& active_restrictions,
        double dt,
        const LaneChangeCheckCallbacks& checks,
        std::vector<WorldEvent>& events) const;
};

std::optional<Route> find_destination_route(
    const LaneNetwork& network,
    const std::string& start,
    const std::string& preferred,
    const DestinationGroup* group,
    const std::string& agent_type,
    const std::unordered_set<std::string>* excluded_lanes,
    const std::function<bool(const Route&)>& validator = nullptr);

}  // namespace junction::world
