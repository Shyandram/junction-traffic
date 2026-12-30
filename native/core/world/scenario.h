#pragma once

#include "crossing_yield.h"
#include <memory>
#include "filtering.h"
#include "world/freeway.h"
#include "world/behaviour/wreck_clearance.h"
#include "world/crash_physics.h"
#include "world/pedestrian_crowd.h"
#include "world/pedestrian_yield.h"
#include "world/walker_priority.h"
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
#include "world/turn_speed.h"
#include "world/vehicle_variants.h"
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
    // red-green-cycle-v2: amber (or a walk group's clearance, when walk_clearance) after green, red with amber before it.
    bool timed = false, walk_clearance = false;
    int64_t yellow_ticks = 0, red_yellow_ticks = 0;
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
    bool take_turns = false;  // the importer's junctions: also see an approach across uncontrolled joins (OSM splits lanes at every node)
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
    bool lane_drop_turns = false;  // two lanes of one road going on as one: turns while both queue (art. 98 para. 1 item 4)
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

// behaviour.left_wait (設置規則 §184): a left turn's waiting box, in path metres past the movement's entry. With no through group it
// is behaviour.centre_wait (道路交通安全規則 §102): short of the centre, on the turner's own green, for a turn that gives way.
struct LeftBox {
    std::string through_group;  // drivers go in on this green
    double from = 0;            // no body behind this (past the near crosswalk)
    double line = 0;            // the box's own stop line
};

struct MovementPermit {
    int left_box = -1;
    std::optional<RightTurnOnRed> right_on_red;
    int rail = -1;
    std::optional<YieldRule> yield;
    std::size_t key = 0;
    std::string movement_id;
    std::string signal_group_id;
    std::string stop_line_id;
    std::vector<std::size_t> conflict_keys;
    std::vector<const Segment*> joins;  // the connectors of conflicting movements that end in the same lane as this one's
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
    // (movement permit, metres past the movement's entry at which a turning vehicle waits for walkers): walker_priority.h.
    std::vector<std::pair<std::size_t, double>> movement_waits;
    // A kerb queue at the start and the end (walker_footway.cpp): room along the kerb left and right of one walking on, room back,
    // and how far back from the path's end its first row stands (the kerb may be behind it).
    std::array<std::array<double, 4>, 2> kerb_room{{{2.4, 2.4, 2.4, 0}, {2.4, 2.4, 2.4, 0}}};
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
    VehicleVariants vehicle_variants;  // closed_loop.vehicle_variants; absent: every vehicle has its class's size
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
    bool entry_in_traffic = false;  // behaviour.entry "in-traffic-v1": a moving arrival can stop for its next junction and keeps off others' paths
    std::vector<LeftBox> left_boxes;  // behaviour.left_wait: Taiwan's left-turn waiting boxes
    bool demand_entry = false;
    bool oracle_entry = false;
    bool endpoint_admission = false;

    RoutingMode routing_mode = RoutingMode::LaneCount;
    LaneNetwork network;
    struct LaneRoadBoundaries {
        std::vector<Vec3> left, right;
    };
    std::unordered_map<std::string, LaneRoadBoundaries> crash_road_boundaries;
    std::shared_ptr<const WheelRoadSurface> wheel_road_surface;

    std::vector<SignalGroup> signal_groups;
    std::vector<SignalFault> signal_faults;
    std::vector<SignalFallback> signal_fallbacks;
    std::vector<RailCrossing> rail_crossings;
    std::unordered_map<std::string, std::vector<SignalInterval>> signal_intervals;
    std::unordered_map<std::string, SignalCycle> signal_cycles;
    std::vector<MovementPermit> permits;
    std::vector<UnsignalizedJunction> junctions;
    std::unordered_set<std::string> roundabout_lanes;
    // closed_loop.behaviour.short_link (wait-before-first-junction-v1): lanes between two junctions on which no car can wait clear.
    std::unordered_set<std::string> short_links;
    // closed_loop.behaviour.follow_in_junction: more than one vehicle of a movement in the junction, each with its own room beyond.
    bool follow_in_junction = false;
    std::unordered_map<std::string, double> follow_lengths;  // vehicle id -> length, the place held for it
    bool short_link_through = false;  // model "wait-unless-through-both-v1": the junction beyond the link is asked too
    // behaviour.yield_sight: a yield rule's look-ahead also crosses a junction by name that he neither stops nor gives way at.
    bool yield_sight_past_junctions = false;
    // behaviour.full_exit: a priority vehicle standing before a full exit is not on his way at a signalled movement (approved by
    // the user 2026-12-25), or without a light too (not approved).
    bool full_exit_at_lights = false, full_exit_unlit = false;
    // behaviour.yield_approach (not approved; no importer writes it): one who gives way at a sign, a merge or a minor road judges
    // the other's gap for when he reaches his line, so that he is refused while he can still stop there.
    bool yield_due_at_arrival = false;
    // closed_loop.behaviour.yield_at_crossing (crossing_yield.h); null when off.
    std::shared_ptr<CrossingGeometry> crossing;
    TurnSpeed turn_speed;  // closed_loop.behaviour.turn_speed; empty unless asked for
    bool has_yield_rules = false;
    struct LaneDrop { std::size_t through = 0, merging = 0; };  // permit keys
    std::vector<LaneDrop> lane_drops;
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
    // Display only (closed_loop.vehicle_lights or the CLI's --vehicle-lights): frames also say what a driver is about to do, so that
    // the Studio can show turn signals. Nothing in the world reads it.
    bool vehicle_lights = false;
    std::string driven_id;  // CLI --driven: the car whose route is reported after each frame (world/driven_report.h)
    std::unordered_map<std::string, std::size_t> permit_by_movement;

    std::unordered_map<std::string, FilteringInput> lane_filtering;
    std::unordered_map<std::string, SeamFilteringZone> seam_filtering;
    // v10 T1 (design D8, "one zone per side"): a lane carries at most one zone per side. lane_filtering / seam_filtering hold the first zone in
    // priority order (right seam, left seam, right edge) and are what world.cpp reads today; the *_second maps hold the lane's other side, filled only
    // by the derivation (a hand-written lane has one zone). T2 wires the second maps into the world; until then they are inert.
    std::unordered_map<std::string, FilteringInput> lane_filtering_second;
    std::unordered_map<std::string, SeamFilteringZone> seam_filtering_second;
    // Lanes side by side by lane id, however short (a piece between a stop line and a crossing road is too short for a zone). A
    // rider that brings its offset onto one reaches into the next lane and takes its place there too (world.cpp reserve_seam_filter).
    std::unordered_map<std::string, std::vector<SeamFilteringZone>> moto_beside;
    // Lanes nothing leads into that start at one spot and part (a road and its link cut by the area's edge): lane id -> the others, each
    // with what to add to a station on this lane to have it on the other (world.cpp reserve_entry_fork).
    std::unordered_map<std::string, std::vector<std::pair<std::string, double>>> entry_forks;
    // closed_loop.abreast_turn.clearance_m, NOT SIGNED OFF, absent = no such rule (world.cpp reserve_abreast).
    std::optional<double> abreast_clearance_m;
    bool abreast_turning_yields = false;  // closed_loop.abreast_turn.model turning-yields-to-straight-v1
    bool abreast_swept = false;           // the same, behind-yields-swept-v1 (world.cpp swept_holds)
    MotoLateralMode moto_lateral = MotoLateralMode::Default;  // closed_loop.motorcycle_lateral (design 3.1)
    MotoLateralReport moto_report;                            // coverage of the derivation; diagnostics only, never streamed
    std::unordered_map<std::string, double> posted_limits;
    // closed_loop.freeway (default absent, every switch off). lane id -> type -> cap; type -> posted limits with the caps applied.
    FreewaySwitches freeway;
    LongRunSwitches long_run;  // closed_loop.long_run (W-01); default absent, every switch off
    LiveConfig live;  // closed_loop.live_controls (v0.8); default absent: the step action key "controls" is refused
    CrashPhysicsConfig crash_physics;  // closed_loop.crash_physics (V6-01); default absent: the legacy post-crash path
    std::map<std::string, std::string> body_variants;  // arrival `variant` by vehicle id: the body type it is drawn and struck as; no part in traffic
    bool touch_moving_only = false;  // closed_loop.touch_separation = "moving-only" (V7-03): the end-of-tick separation never displaces an agent that was still
    int64_t minor_contact_after_ticks = 0;  // closed_loop.minor_contact_clearance.after_ticks; 0 = absent, wrecks stay for ever
    std::optional<behaviour::WreckClearanceConfig> wreck_clearance;  // closed_loop.wreck_clearance; absent: wrecks stay (behaviour/wreck_clearance.h)
    bool contact_record_only = false;  // closed_loop.contact_consequences = "record_only" (user 2026-12-23, RULES.md 7): a contact is written once per encounter and changes nothing
    CrowdConfig pedestrian_crowd;  // closed_loop.pedestrian_crowd (V7-01); default absent: the legacy single-walker crosswalk path
    PriorityConfig pedestrian_give_way, pedestrian_turn_yield;  // closed_loop, walker_priority.h; default absent
    bool pedestrian_footway = false;  // closed_loop.pedestrian_footway, walker_footway.cpp; default absent
    std::unordered_map<std::string, std::pair<double, double>> pedestrian_link_rooms;  // link -> free room left and right of its line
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
    // map.json driven_lane_change_zones: asked for by the car of driven_id only, never planned for anyone (port/driven-zones.mjs).
    std::shared_ptr<const LaneChangeSystem> driven_lane_changes;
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
