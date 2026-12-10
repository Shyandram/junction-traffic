#pragma once

#include "filtering.h"
#include "world/freeway.h"
#include "world/crash_physics.h"
#include "world/pedestrian_crowd.h"
#include "world/pedestrian_yield.h"
#include "world/long_run.h"
#include "world/live_controls.h"
#include "world/freeway_weave.h"
#include "world/interaction.h"
#include "world/lane_change.h"
#include "world/merge_arbiter.h"
#include "world/moto_lateral.h"
#include "world/profile.h"
#include "world/required_search.h"
#include "world/perception.h"
#include "world/route.h"
#include "world/weather.h"

#include <algorithm>
#include <cstdint>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

struct yyjson_doc;

namespace junction::world::behaviour { class BehaviourSet; class SignalStop; class StartResponseConfig; class YellowDecisionConfig; }

namespace junction::world {

enum class AdmissionMode {
    AdaptiveQueued,
    DemandSpeed,
    DemandSpeedAdaptive,
    FieldReplayOracle,
};

struct TransitStop {
    std::string id;
    std::string lane;
    double center;
    int64_t dwell;
};

struct TransitCall {
    const TransitStop* stop;
    double position;
};

struct ArrivalRequest;

struct ParkingTrip {
    std::size_t facility;
    int64_t dwell;
    int64_t release;
    std::shared_ptr<const ArrivalRequest> departure;
};

struct RedEntry {
    std::string movement;
    int64_t tick;
    int64_t until;
};

struct ArrivalRequest {
    std::vector<TransitCall> transit_stops;
    std::optional<RedEntry> red_entry;
    std::optional<ParkingTrip> parking;
    std::optional<std::size_t> parking_exit;
    std::string id;
    std::string type;
    int64_t tick = 0;
    std::string start_lane_id;
    std::string end_lane_id;
    double cruise_mps = 0.0;
    VehicleProfile profile;
    Route route;
    bool explicit_route = false;
    bool has_entry_front = false;
    double entry_front_m = 0.0;
    double entry_speed_mps = 0.0;
    const DestinationGroup* destination_group = nullptr;
    std::string missed_exit_destination;
    std::shared_ptr<const RequiredTransferNode> required_transfer;
    bool missed_at_entry = false;
    std::string response_role;
    std::string response_to;
    bool boundary_external = false;
};

struct SignalFault {
    std::string id;
    std::string group;
    std::string kind;
    std::string state;
    int64_t from;
    int64_t until;
};

struct SignalFallback {
    std::string id;
    std::map<std::string,std::string> displays;
    int64_t from;
    int64_t until;
    bool recovery;
};

struct SignalGroup {
    std::string id;
    std::vector<std::string> stop_line_ids;
    std::vector<std::string> movement_ids;
};

struct StopLine {
    std::string id;
    std::string lane_id;
    std::vector<Vec3> line_m;
};

// v0.9 T11: a map stop line with the last two points of its lane's centreline (the approach direction), read by closed_loop.behaviour.start_response.
struct StopSite {
    std::vector<Vec3> line_m;
    Vec3 lane_from{};
    Vec3 lane_to{};
};

struct SignalInterval {
    std::string signal_group_id;
    int64_t tick = 0;
    int64_t until_tick = 0;
    std::string state;
    std::string source;
};

struct SignalCycle {
    int64_t cycle_ticks;
    int64_t green_from_tick;
    int64_t green_until_tick;
    std::string source;
};

struct JunctionPriority {
    std::size_t permit_key;
    bool requires_stop;
};

struct UnsignalizedJunction {
    std::string id;
    double lookahead_m;
    double min_gap_s;
    std::vector<std::string> signals;
    double alternation_distance = 0;
    double alternation_speed = 0;
    int64_t alternation_minimum = 0;
};

struct WaitingSlot {
    double station = 0;
    Vec3 position{};
    double offset = 0;
};

struct WaitingArea {
    std::string id;
    std::string channel;
    std::string approach_lane;
    std::string holding_lane;
    std::string outlet_lane;
    std::string exit_movement;
    std::string exit_signal;
    std::string queue_choice_lane;
    std::vector<WaitingSlot> slots;
    std::size_t slot_offset = 0;
    bool requires_new_green = false;
};

struct WaitingTransfer {
    std::size_t source = 0;
    std::size_t target = 0;
    std::size_t source_slot = 0;
    std::size_t target_slot = 0;
    Vec3 start{};
    Vec3 forward{};
    double along = 0;
    double across = 0;
    double duration = 0;
};

struct PathSpan {
    std::size_t segment;
    double start;
    double end;
};

using ConflictingPaths = std::vector<std::vector<PathSpan>>;

struct LaneClosure {
    std::string lane;
    int64_t tick = 0;
    int64_t until_tick = 0;
};

struct SingleLaneSection {
    std::vector<std::string> response_roles;
    std::string id;
    std::string source;
    std::string joint_id;
    int joint_control = -1;
    std::array<int, 2> joint_side{-1, -1};
    std::vector<std::string> movements;
    double setback = 0;
    double lookahead = 25;
    double exit_clearance = 0;
    int64_t clearance_ticks = 0;
    int64_t max_convoy = 3;
    int uphill = -1;
};

struct JointSingleLaneControl {
    std::string id;
    std::array<std::vector<std::string>, 2> movements;
    std::array<double, 2> setback{};
    std::array<double, 2> clearance{};
    std::array<double, 2> lookahead{};
    int64_t clearance_ticks = 0;
    int64_t max_convoy = 3;
    int uphill = -1;
};

struct YieldRule {
    std::vector<std::size_t> priorities;
    double gap = 0;
    double lookahead = 0;
    std::string signal;
    bool roundabout = false;
    bool shoulder = false;
};

struct RailTrain {
    std::string id;
    int64_t warning;
    int64_t enter;
    int64_t exit;
    int64_t reopen;
};

struct RailCrossing {
    std::string id;
    double exit_buffer = 0;
    double approach_speed = std::numeric_limits<double>::infinity();
    std::vector<RailTrain> trains;
};

struct RightTurnOnRed {
    std::string id;
    bool permitted = false;
    std::vector<std::pair<int64_t,int64_t>> prohibited;
};

struct MovementPermit {
    std::optional<RightTurnOnRed> right_on_red;
    int rail = -1;
    std::optional<YieldRule> yield;
    std::size_t key = 0;
    std::string movement_id;
    std::string signal_group_id;
    std::string stop_line_id;
    std::vector<std::size_t> conflict_keys;
    std::string stop_control_id;
    double min_stop_s = 0;
    int all_way_stop = -1;
    double heading = 0;
    int waiting_area = -1;
    int single_lane = -1;
    int single_lane_side = -1;
    int junction = -1;
    int junction_approach = -1;
    std::vector<JunctionPriority> priorities;
    bool concurrent_followers = false;  // C-106 allow_concurrent_followers (world/concurrent_followers.h)
};

struct SeamFilteringZone {
    std::string adjacent_lane;
    Route adjacent_route;
    double shift = 0;
    double adjacent_width = 0;
};

struct RoadsideStop {
    std::string id;
    std::string type;
    std::string kind;
    VehicleProfile profile;
    Pose pose;
    double lateral_offset = 0;
    int64_t clear_tick = 0;
};

struct CrosswalkBand {
    std::size_t permit;
    double start;
    double end;
};

struct Crosswalk {
    std::string id;
    std::string signal;
    Vec3 start{};
    Vec3 end{};
    double length = 0;
    std::vector<std::size_t> whole_movements;
    std::vector<CrosswalkBand> bands;
    std::array<std::string, 2> endpoint_refuges;
};

struct PedestrianStage {
    std::optional<std::size_t> crossing;
    int direction = 1;
    Route sidewalk;
    std::string entry_refuge;
    std::string destination_refuge;
    std::string refuge_id;
};

struct PedestrianRequest {
    std::string id;
    bool itinerary = false;
    int64_t tick = 0;
    int64_t red_until = 0;
    double speed = 0;
    std::vector<PedestrianStage> stages;
};

bool valid_response_role(const std::string& role) noexcept;
bool emergency_response_role(const std::string& role) noexcept;

struct EmergencyDriver {
    int64_t reaction_ticks = 0;
    bool hearing = true;
    bool vision = true;
    bool complies = true;
};

struct EmergencyController {
    std::string id;
    std::vector<std::string> groups;
    int64_t yellow;
    int64_t clearance;
    int64_t recovery;
};

struct EmergencyResponse {
    bool preemption = false;
    bool all_way_priority = false;
    std::vector<EmergencyController> controllers;
    double auditory_range = 100;
    double visual_range = 65;
    EmergencyDriver fallback;
    std::unordered_map<std::string, EmergencyDriver> drivers;
};

struct ParkingFacility {
    std::string id;
    std::string entry;
    std::string exit;
    int64_t capacity;
    int64_t entry_gates;
    int64_t entry_time;
    int64_t exit_gates;
    int64_t exit_time;
};

struct ParkingStay {
    std::shared_ptr<const ArrivalRequest> request;
    int64_t ready;
    int64_t dwell = 0;
    int64_t release = 0;
};

struct EmergencyRefuge {
    std::string id;
    std::string entry;
    std::string lane;
    double stop_front;
};

struct EmergencyPassage {
    std::string id;
    std::string lane;
    std::string adjacent;
    double from;
    double until;
    double width;
    double offset;
    double station_shift;
};

struct StopCompliance {
    int64_t seed = 0;
    double approach = 0;
    double roll_speed = 0;
    bool all_way = false;
    std::unordered_map<std::string,double> probabilities;
};

struct CongestionRouting {
    int64_t interval;
    int64_t cooldown;
    double saving;
    double headway;
};

struct Scenario {
    std::optional<CongestionRouting> congestion_routing;
    std::unordered_map<std::string,TransitStop> transit_stops;
    std::optional<StopCompliance> stop_compliance;
    std::unordered_map<std::string,EmergencyPassage> emergency_passages;
    std::vector<EmergencyRefuge> refuges;
    std::vector<ParkingFacility> parking_facilities;
    std::vector<std::vector<ParkingStay>> initial_parking;
    std::string id;
    PerceptionConfig perception;
    std::optional<EmergencyResponse> emergency_response;
    std::shared_ptr<yyjson_doc> manifest_doc;
    std::shared_ptr<yyjson_doc> map_doc;
    std::shared_ptr<yyjson_doc> range_sensor_doc;
    std::shared_ptr<yyjson_doc> parking_doc;

    int64_t step_ns = 0;
    int64_t duration_ticks = 0;
    double dt = 0.0;

    bool phase_1b = true;
    // v0.9 T2: closed_loop.stream_keys "pre-g27" (or behaviour_legacy "pre-g27") keeps the pre-v0.9 draw keys of the reaction traits, the
    // interaction draws and the prohibited-crossing draw, and leaves the `light` field off red_overrun. Absent: the g27-engine-streams-v1 keys.
    bool legacy_draws = false;
    InteractionConfig interaction;
    std::unordered_set<std::string> bare_junction_exits;
    std::unordered_set<std::string> controlled_junction_movements;
    bool use_merge_arbitration = false;
    std::vector<MergeArbitrationZone> arbitrated_zones;
    bool has_leader_braking = false;
    double leader_headway_s = -1.0;
    bool behaviour_library = false;  // closed_loop.behaviour_source = "library-v1" (V6-06): arrivals may carry a profile override
    // v0.9 T10: closed_loop.behaviour_set, a compiled parameter set; each arrival's class profile is replaced by per-vehicle draws. Null = absent.
    std::shared_ptr<const behaviour::BehaviourSet> behaviour_set;
    // v0.9 T11 (D28, D29): closed_loop.behaviour.signal_stop and closed_loop.behaviour.start_response. Null = absent (byte-identical output).
    // Either one keeps every vehicle on the scalar path (the batch path has neither the setback gate nor the start hold).
    std::shared_ptr<const behaviour::SignalStop> signal_stop;
    std::shared_ptr<const behaviour::StartResponseConfig> start_response;
    // v0.9 T12 (D24): closed_loop.behaviour.yellow_decision. Null = absent: yellow is red (N-022). Keeps vehicles on the scalar path.
    std::shared_ptr<const behaviour::YellowDecisionConfig> yellow_decision;
    std::unordered_map<std::string, StopSite> stop_sites;
    double low_speed_headway_s = 0;
    double full_headway_speed_mps = 0;

    AdmissionMode admission_mode = AdmissionMode::AdaptiveQueued;
    bool adaptive_entry = false;
    bool demand_entry = false;
    bool oracle_entry = false;
    bool endpoint_admission = false;

    RoutingMode routing_mode = RoutingMode::LaneCount;
    LaneNetwork network;

    std::vector<SignalGroup> signal_groups;
    std::vector<SignalFault> signal_faults;
    std::vector<SignalFallback> signal_fallbacks;
    std::vector<RailCrossing> rail_crossings;
    std::unordered_map<std::string, std::vector<SignalInterval>> signal_intervals;
    std::unordered_map<std::string, SignalCycle> signal_cycles;
    std::vector<MovementPermit> permits;
    std::vector<UnsignalizedJunction> junctions;
    std::unordered_set<std::string> roundabout_lanes;
    bool has_yield_rules = false;
    bool has_right_on_red = false;
    std::vector<std::string> all_way_stops;
    std::vector<WaitingArea> waiting_areas;
    std::vector<WaitingTransfer> waiting_transfers;
    std::vector<LaneClosure> lane_closures;
    std::vector<ConflictingPaths> path_conflicts;
    std::vector<SingleLaneSection> single_lanes;
    std::vector<JointSingleLaneControl> joint_single_lanes;
    std::unordered_set<std::string> joint_internal_lanes;
    std::vector<RoadsideStop> roadside_stops;
    std::vector<Crosswalk> crosswalks;
    std::vector<PedestrianRequest> pedestrians;
    LaneNetwork pedestrian_network;
    std::unordered_map<std::string, std::string> pedestrian_link_refuges;
    std::vector<std::pair<std::string, int64_t>> pedestrian_refuges;
    bool has_weather = false;
    Weather weather;
    std::unordered_map<std::string, std::size_t> permit_by_movement;

    std::unordered_map<std::string, FilteringInput> lane_filtering;
    std::unordered_map<std::string, SeamFilteringZone> seam_filtering;
    // v10 T1 (design D8, "one zone per side"): a lane carries at most one zone per side. lane_filtering / seam_filtering hold the first zone in
    // priority order (right seam, left seam, right edge) and are what world.cpp reads today; the *_second maps hold the lane's other side, filled only
    // by the derivation (a hand-written lane has one zone). T2 wires the second maps into the world; until then they are inert.
    std::unordered_map<std::string, FilteringInput> lane_filtering_second;
    std::unordered_map<std::string, SeamFilteringZone> seam_filtering_second;
    MotoLateralMode moto_lateral = MotoLateralMode::Default;  // closed_loop.motorcycle_lateral (design 3.1)
    MotoLateralReport moto_report;                            // coverage of the derivation; diagnostics only, never streamed
    std::unordered_map<std::string, double> posted_limits;
    // closed_loop.freeway (default absent, every switch off). lane id -> type -> cap; type -> posted limits with the caps applied.
    FreewaySwitches freeway;
    LongRunSwitches long_run;  // closed_loop.long_run (W-01); default absent, every switch off
    LiveConfig live;  // closed_loop.live_controls (v0.8); default absent: the step action key "controls" is refused
    CrashPhysicsConfig crash_physics;  // closed_loop.crash_physics (V6-01); default absent: the legacy post-crash path
    bool touch_moving_only = false;  // closed_loop.touch_separation = "moving-only" (V7-03): the end-of-tick separation never displaces an agent that was still
    CrowdConfig pedestrian_crowd;  // closed_loop.pedestrian_crowd (V7-01); default absent: the legacy single-walker crosswalk path
    YieldConfig pedestrian_yield;  // closed_loop.pedestrian_yield (V7-02); default absent: walkers step off whenever the legacy gates allow
    WeavePriority weave;  // V-07: built from the lane-change zones when closed_loop.freeway.weave_priority is on
    std::unordered_map<std::string, std::unordered_map<std::string, double>> lane_class_limits;
    std::unordered_map<std::string, std::unordered_map<std::string, double>> posted_limits_by_type;
    bool any_posted_limits() const noexcept { return !posted_limits.empty() || !posted_limits_by_type.empty(); }
    const std::unordered_map<std::string, double>& posted_for(const std::string& type) const {
        const auto found = posted_limits_by_type.find(type);
        return found == posted_limits_by_type.end() ? posted_limits : found->second;
    }
    std::vector<std::string> pending_types;
    std::vector<ArrivalRequest> requests;

    bool external_flow = false;
    bool synchronous_boundary = false;
    std::vector<std::string> external_signal_group_ids;

    std::vector<std::unique_ptr<DestinationGroup>> destination_groups;
    std::unordered_map<std::string, const DestinationGroup*> destination_group_by_id;
    std::shared_ptr<const MergeGuard> merge_guard;
    std::shared_ptr<const LaneChangeSystem> lane_changes;
    // closed_loop.required_successor_transfer_routes (V-02): default absent. The planner caches searches and counts the scenario budget,
    // so it is mutable through the const Scenario that resolve_arrival_route receives.
    SuccessorOption successor_option;
    std::shared_ptr<SuccessorPlanner> successor_planner;
};

/**
 * Load and validate a corridor scenario package from a package directory or manifest.json path.
 * Throws std::runtime_error on invalid schema, missing files, or features outside Slice 3.
 */
Scenario load_scenario(const std::string& path_or_dir);
void resolve_transit_stops(const Scenario& scenario, ArrivalRequest& request, const std::vector<std::string>& stops);
Weather parse_weather_json(const std::string& text);  // a weather.json document; throws on an invalid one
void resolve_arrival_route(const Scenario& scenario, ArrivalRequest& request, const std::vector<std::string>& explicit_route = {});

// v0.9 T12 (D32): the arrival's cruise speed becomes desired_mps x the vehicle's desired-speed factor (closed_loop.behaviour_set), never below the
// speed it enters with (an arrival must not start above its own desired speed). Without a factor nothing changes.
inline void apply_desired_speed_factor(ArrivalRequest& request) {
    if (request.profile.desired_speed_factor > 0) request.cruise_mps = std::max(request.cruise_mps * request.profile.desired_speed_factor, request.entry_speed_mps);
}

}  // namespace junction::world
