#pragma once

#include "world/driven_report.h"
#include "guardrail.h"
#include "roadside_projection.h"
#include "rollover.h"
#include "sweep.h"
#include "world/walker_priority.h"
#include "world/bare_junction.h"
#include "world/behaviour/start_response.h"
#include "world/behaviour/wreck_clearance.h"
#include "world/behaviour/yellow_decision.h"
#include "world/crash_physics.h"
#include "world/driven_control.h"
#include "world/lane_change.h"
#include "world/live_controls.h"
#include "world/profile.h"
#include "world/route.h"
#include "world/scenario.h"

#include <array>
#include <cstdint>
#include <deque>
#include <map>
#include <memory>
#include <set>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace junction::world {

struct WaitingAreaState {
    enum Stage { Entering, Waiting, ExitApproach, Leaving, Transferring };
    int area = -1;
    std::size_t slot = 0;
    double center = 0;
    double exit_line = 0;
    Stage stage = Entering;
    const WaitingSlot* geometry = nullptr;
    bool exit_was_non_green = false;
};

struct WaitingTransferState {
    const WaitingTransfer* spec = nullptr;
    Route next_route;
    WaitingAreaState next_box;
    double elapsed = 0;
    double clock_rate = 0;
};

struct VehicleFailure {
    std::string state;
    double cap = 0;
    std::string refuge;
    std::string pullover;
    std::optional<double> stop_front;
};

// --driven: why its arrival, due, is not on the road yet, and by whom where one can be named.
struct DrivenEntry {
    std::string reason;
    std::string vehicle_id;
    // Behind others (reason entry_queue, vehicle_id the first of them): what keeps that first one out.
    std::string first_reason;
    std::string first_vehicle_id;
};

struct Agent {
    int64_t last_congestion_reroute = -1;
    std::vector<TransitCall> transit_stops;
    std::size_t transit_index = 0;
    int64_t transit_ready = -1;
    std::string compliance_movement;
    std::optional<RedEntry> red_entry;
    std::string emergency_passage;
    std::string emergency_responder;
    std::optional<VehicleFailure> failure;
    double surface_grip = 1;
    std::optional<ParkingTrip> parking;
    std::optional<std::size_t> parking_exit;
    std::string response_role;
    std::string response_to;
    std::string id;
    std::string type;
    int64_t request_tick = 0;
    double cruise_mps = 0.0;
    VehicleProfile profile;
    Route route;
    double position = 0.0;
    double speed = 0.0;
    double lateral_offset_m = 0;
    double lateral_velocity_mps = 0;
    std::optional<LateralState> lateral;
    std::optional<FreePose> free_pose;  // --driven by its pedals (driven_control.h): this, not the route, is where it is
    std::optional<ReactionState> interaction_response;
    std::optional<SidestepState> sidestep;
    std::string filter_leader;
    bool seam_retreat = false;
    std::vector<std::string> road_incident_ids;
    std::string wait;
    // Whom that wait is for, where one can be named; read only for the --driven car's line.
    std::string wait_vehicle, wait_movement, wait_light;
    WaitingAreaState waiting_area;
    std::optional<WaitingTransferState> waiting_transfer;
    bool explicit_route = false;
    std::string waiting_queue_choice;
    std::string stopped_movement;
    // behaviour.left_wait: the box line (route position, so one box visit) this vehicle was sent to (still so when it crossed the
    // approach line), and the one whose light no longer holds it; dropped once past that line. -1: none.
    double left_sent = -1;
    double left_released = -1;
    int64_t stopped_ticks = 0;
    int64_t first_stop_tick = 0;
    bool longitudinal_started = false;
    bool boundary_held = false;
    std::string overrun_constraint;
    std::string infeasible_constraint;
    bool boundary_external = false;
    std::array<double, 2> contact_offset_m{};

    std::string destination;
    const DestinationGroup* destination_group = nullptr;
    std::string missed_exit_destination;
    std::shared_ptr<const RequiredTransferNode> required_transfer;
    bool has_lane_change = false;
    ActiveLaneChange lane_change;
    bool has_lane_change_intent = false;
    LaneChangeIntent lane_change_intent;
    bool has_last_lane_change = false;
    LastLaneChange last_lane_change;
    std::unordered_map<std::string, bool> marking_decisions;
};

struct DamageSnapshot {
    bool present = false;
    double front = 0.0;
    double rear = 0.0;
    double left = 0.0;
    double right = 0.0;
    double crush_front_m = 0.0;
    double crush_rear_m = 0.0;
    double crush_left_m = 0.0;
    double crush_right_m = 0.0;
    bool disabled = false;
    std::string severity = "none";
    double max_delta_v_mps = 0.0;
};

struct AgentSnapshot {
    std::string transit_stop;
    std::string transit_lane;
    int64_t transit_ready = -1;
    std::string behavior;
    std::string emergency_passage;
    std::string emergency_responder;
    std::optional<VehicleFailure> failure;
    std::string parking_facility;
    bool parking_inbound = false;
    std::vector<std::string> failed_components;
    std::string source_vehicle_id;
    std::optional<std::array<Vec3, 2>> body_bounds;
    LongitudinalCrush crush_geometry;
    std::string tow_vehicle_id;
    std::string response_role;
    std::string response_to;
    std::string id;
    std::string type;
    std::string variant;  // body type given by the package; empty: not said
    // Scenario::vehicle_lights: the movements the route takes within 150 m of the front bumper, and the lane an announced
    // lane change not yet begun is waiting to enter.
    std::vector<std::pair<std::string, double>> route_ahead;
    std::string lane_change_target;
    int64_t request_tick = 0;
    std::string wait_reason;
    double length_m = 0.0;
    double width_m = 0.0;
    bool has_height = false;
    double height_m = 0.0;
    Pose pose;
    std::optional<double> lateral_offset_m;
    std::string crosswalk_id;
    std::string walk_link_id;
    std::string refuge_id;
    std::string reserved_refuge_id;
    std::string waiting_refuge_id;
    std::string waiting_area_id;
    std::string waiting_area_channel_id;
    std::string waiting_area_stage;
    std::size_t waiting_slot = 0;
    std::string target_channel_id;
    std::size_t target_waiting_slot = 0;
    std::string roadside_stop_kind;

    bool has_lane_change = false;
    LaneChangePoseInfo lane_change;
    std::string required_lane_change_zone_id;
    bool has_destination_group = false;
    std::string destination_group_id;
    std::string preferred_end_lane_id;
    std::string assigned_end_lane_id;

    bool has_physics = false;
    std::string physics_state;
    double pitch_rad = 0.0;
    double roll_rad = 0.0;
    double tyre_skid = 0.0;
    std::optional<VehicleHeave> suspension_heave;
    std::optional<GuardrailSuspensionGeometry> suspension_geometry;
    unsigned detached_wheel_mask = 0;
    double yaw_rate_rad_s = 0.0;
    std::vector<std::string> blocked_lane_ids;
    DamageSnapshot damage;
    std::optional<ArticulatedVehicle> articulation;
};

struct PhysicsObjectSnapshot {
    struct FallenPole {
        struct Bend {
            Vec3 point_m;
            double station_fraction, angle_rad, permanent_angle_rad, plastic_work_j;
        };
        struct GroundCompression {
            double compression_m, peak_compression_m, damping_work_j;
        };
        Vec3 tip_position_m;
        double ground_normal_impulse_ns;
        std::optional<double> base_ground_contact_s = std::nullopt;
        std::optional<double> tip_ground_contact_s = std::nullopt;
        std::optional<double> shaft_ground_contact_s = std::nullopt;
        std::optional<double> attachment_ground_contact_s = std::nullopt;
        std::optional<Vec3> center_of_mass_m = std::nullopt;
        std::optional<Vec3> angular_velocity_rad_s = std::nullopt;
        std::optional<double> first_slipbase_contact_s = std::nullopt;
        std::optional<double> last_slipbase_contact_s = std::nullopt;
        std::optional<double> slipbase_normal_impulse_ns = std::nullopt;
        std::optional<Bend> bend = std::nullopt;
        std::optional<GroundCompression> ground_compression = std::nullopt;
    };
    std::string id;
    std::string kind;
    std::string physics_state;
    Vec3 position_m{};
    Vec3 velocity_mps{};
    double yaw_rad = 0.0;
    double pitch_rad = 0.0;
    double roll_rad = 0.0;
    double length_m = 0.0;
    double width_m = 0.0;
    double height_m = 0.0;
    bool has_mass = false;
    double mass_kg = 0.0;
    std::optional<double> guardrail_deflection_m;
    std::optional<double> guardrail_plastic_offset_m;
    std::optional<GuardrailJointPlasticState> guardrail_next_joint_plastic;
    std::optional<GuardrailJointTensionState> guardrail_next_joint_tension;
    bool guardrail_released = false;
    std::string guardrail_span_id;
    std::shared_ptr<const GuardrailProfile> guardrail_profile;
    struct GuardrailRoll {
        Vec3 center, angular_velocity;
        double ground_normal_impulse;
        std::optional<double> first_ground_contact_s = std::nullopt;
    };
    std::optional<GuardrailRoll> guardrail_roll;
    struct WheelMotion {
        Vec3 center, angular_velocity;
        std::array<double, 4> orientation;
        double ground_normal_impulse;
        std::optional<double> first_ground_contact_s;
    };
    std::optional<WheelMotion> wheel_motion;
    struct GuardrailPost {
        struct CollisionGeometry {
            Vec3 base;
            double yaw, length, width, height;
            std::optional<PlaneVector> lean_xy_per_m = std::nullopt;
            std::optional<double> soil_pivot_depth = std::nullopt;
        };
        Vec3 anchor;
        bool failed, connector_failed, retains_support, stump_failed;
        std::optional<CollisionGeometry> collision_geometry = std::nullopt;
        std::optional<double> peak_deflection = std::nullopt;
        std::optional<GuardrailPostMotion> direct_motion = std::nullopt;
        std::optional<double> reference_height = std::nullopt;
        GuardrailPostCrackState cracks{};
    };
    std::optional<GuardrailPost> guardrail_post;
    std::optional<FallenPole> pole_fall;
    std::optional<double> tip_diameter_m;
    struct PoleHousing { Vec3 position_m, size_m; };
    std::vector<PoleHousing> pole_housings;
    struct PoleTube { Vec3 position_m, axis_m; double diameter_m; };
    std::vector<PoleTube> pole_tubes;
    std::optional<PoleSlipbase> pole_slipbase;
    std::optional<PoleSlipbaseUpper> pole_slipbase_upper_plate;
    std::optional<PoleSlipbaseClamps> pole_slipbase_clamps;
    std::optional<PoleSlipbaseClampHistory> slipbase_clamp_history;
    std::optional<ReleasedPoleContactState> pole_released_contact;
    std::optional<std::array<double, 4>> pole_orientation;
    struct PoleSupport { double initial_work_j, remaining_work_j; };
    std::optional<PoleSupport> pole_support;
    std::string source_agent_id;
    std::string source_component_id;
    std::vector<std::string> blocked_lane_ids;
};

struct PendingCount {
    std::string type;
    int64_t count = 0;
};

struct SignalStateSnapshot {
    std::string signal_group_id;
    std::string state = "unknown";
    bool has_interval = false;
    int64_t tick = 0;
    int64_t until_tick = 0;
    std::string source;
    std::string fault_id;
    std::string fail_safe_id;
    std::string commanded;
};

struct RoadIncidentRange {
    std::string lane;
    double from = 0;
    double until = 0;
};

struct RoadIncident {
    std::string id;
    std::string kind;
    std::string effect = "closed";
    std::vector<std::string> lanes;
    std::vector<RoadIncidentRange> ranges;
    double speed_limit = 0;
};

struct RefugeOccupancy {
    std::string id;
    int64_t capacity = 0;
    std::vector<std::string> reserved;
    std::vector<std::string> approaching;
    std::vector<std::string> waiting;
};

struct WaitingSlotSnapshot {
    std::size_t slot = 0;
    Vec3 position{};
    std::string channel;
    std::string agent;
    std::string stage;
};

struct EmergencySignal {
    std::string agent_id;
    bool active = false;
    bool siren = false;
    bool lights = false;
};

struct ParkingSnapshot {
    std::string id;
    int64_t capacity;
    int64_t entering;
    int64_t parked;
    int64_t exiting;
    int64_t waiting;
};

struct SurfacePatch {
    std::string id;
    std::string kind;
    Vec3 min;
    Vec3 max;
    double grip;
};

struct RailSnapshot {
    std::string id;
    std::string phase;
    std::vector<std::string> trains;
};

struct EmergencySignalPhase {
    std::string id;
    std::string agent;
    std::string movement;
    std::string group;
    std::string phase;
    int64_t started = 0;
    std::map<std::string,std::string> displays;
};

struct Observation {
    std::vector<EmergencySignalPhase> emergency_priority;
    std::vector<SignalFault> signal_faults;
    std::vector<SignalFallback> signal_fallbacks;
    std::vector<RailSnapshot> rail_crossings;
    std::vector<SurfacePatch> surface_patches;
    std::vector<ParkingSnapshot> parking;
    bool has_range_measurements = false;
    bool has_driver_visibility = false;
    bool has_driver_responses = false;
    std::vector<RangeMeasurement> range_measurements;
    std::vector<VisibilitySample> driver_visibility;
    std::vector<DriverResponseSample> driver_responses;
    bool has_emergency_response = false;
    std::vector<EmergencySignal> emergency_signals;
    int64_t tick = 0;
    int64_t time_ns = 0;
    std::vector<SignalStateSnapshot> signals;
    bool has_lane_change_restrictions = false;
    std::vector<std::string> active_lane_change_restriction_ids;
    std::vector<AgentSnapshot> agents;
    std::vector<PhysicsObjectSnapshot> physics_objects;
    std::vector<CrashRiderRow> riders;      // V6-01 world-v1 only
    std::vector<CrashRagdollRow> ragdolls;  // V6-01 world-v1 only
    std::vector<RefugeOccupancy> refuge_occupancy;
    std::map<std::string, std::vector<WaitingSlotSnapshot>> waiting_areas;
    std::vector<PendingCount> pending;
    std::vector<std::string> closed_lane_ids;
    std::vector<RoadIncident> road_incidents;
    bool has_weather = false;
    std::vector<WeatherVolume> weather;
    AmbientWeather ambient_weather;
};

struct ExternalPhysicsContactDamage {
    bool present = false;
    std::string zone;
    double crush_m = 0.0;
    double energy_j = 0.0;
    double delta_v_mps = 0.0;
    bool disabled = false;
    bool has_newly_disabled = false;
    bool newly_disabled = false;
};

struct RecordedVehicleFault {
    std::string agent;
    std::string id;
    std::string component;
    std::string kind;
    std::string source;
    std::vector<std::string> sources;
    int64_t fault_time = 0;
    int64_t onset = 0;
    int64_t detected = 0;
};

struct WorldEvent {
    double route_saving_s = 0;
    std::optional<EmergencySignalPhase> emergency_priority;
    std::string transit_stop;
    int64_t transit_ready = -1;
    int64_t transit_dwell = 0;
    std::vector<std::string> remaining_transit_stops;
    int capacity_slot = -1;
    std::string compliance_decision;
    std::string route_from_lane_id;
    std::string route_destination_lane_id;
    std::string route_previous_next_lane_id;
    std::string route_next_lane_id;
    std::string emergency_passage;
    std::optional<SignalFault> signal_fault;
    std::string fail_safe_id;
    std::string fail_safe_phase;
    std::map<std::string,std::string> display_overrides;
    std::optional<VehicleFailure> failure;
    std::string rail_crossing;
    std::string rail_phase;
    std::string train_id;
    std::optional<SurfacePatch> surface_patch;
    std::optional<RecordedVehicleFault> recorded_fault;
    std::string parking_facility;
    std::string observer_id;
    std::string target_id;
    int64_t driver_notice_tick = -1;
    double driver_response_cap = 0;
    std::optional<EmergencySignal> emergency_signal;
    std::string emergency_agent_id;
    int64_t noticed_tick = -1;
    int64_t ready_tick = -1;
    bool heard = false;
    bool seen = false;
    bool complies = true;
    std::string type;
    std::string agent_id;
    std::string agent_type;
    std::string reason;
    std::string recovery_class;  // vehicle_cleared by closed_loop.wreck_clearance
    int64_t request_tick = 0;
    bool has_request_tick = false;
    bool boundary_external = false;

    std::string movement_id;
    std::string roadside_stop_kind;
    std::optional<RoadIncident> road_incident;
    std::vector<std::string> road_incident_ids;
    bool incident_updated = false;
    std::string crosswalk_id;
    std::string signal_state;
    std::string entry_source;
    std::vector<std::string> movement_ids;
    std::string section_id;
    std::string joint_control_id;
    std::string control_source;
    std::string waiting_area_id;
    std::size_t waiting_slot = 0;
    std::string channel_id;
    std::string previous_channel_id;
    std::string decision_lane_id;
    std::string target_channel_id;
    std::size_t target_waiting_slot = 0;
    std::string junction_id;
    std::vector<std::string> standoff_agent_ids;
    std::string stop_control_id;
    std::string all_way_stop_id;
    int64_t stopped_ticks = 0;
    std::string signal_group_id;
    std::string stop_line_id;

    bool has_location = false;
    SegmentLocation location;
    bool has_s_m = false;
    double s_m = 0.0;
    std::string lane_id;
    bool has_safety_brake = false;
    double speed_before_mps = 0.0;
    double braking_limit_mps2 = 0.0;
    double planned_travel_m = 0.0;
    double allowed_travel_m = 0.0;
    std::string overrun_source;
    std::string light;  // red_overrun only: the signal state at the moment (absent under stream_keys "pre-g27")
    std::string constraint_id;
    std::string other_id;
    std::string filter_agent_id;
    bool overrun_exogenous = false;
    bool overrun_physical = false;
    double contact_room_m = 0.0;
    std::optional<double> yield_gap_m, yield_gap_s, yield_required_gap_s, yield_required_decel_mps2;  // V7-02 events (K-276)

    std::string zone_id;
    std::string source_lane_id;
    std::string target_lane_id;
    std::string approach_lane_id;
    std::string restriction_id;
    bool has_source_s = false;
    double source_s_m = 0.0;
    bool has_preview_source_s = false;
    double preview_source_s_m = 0.0;
    std::string trigger;
    // v0.9 T11: queue_start_position, queue_start_release and queue_start_wait (corridor-queue-start.mjs event fields)
    bool has_queue_start = false;
    std::string qs_base, qs_group, qs_leader_id;
    bool qs_has_leader = false;
    int64_t qs_green_tick = 0, qs_base_tick = 0, qs_ready_tick = 0, qs_delay_ticks = 0;
    int qs_position = 0;
    double qs_delay_s = 0.0;
    // v0.9 T12: yellow_decision (decision pass/stop, reason critical_time/not_stoppable) and yellow_commit_crossed (D24)
    bool has_yellow = false;
    double yd_speed_mps = 0.0, yd_distance_m = 0.0, yd_stop_distance_m = 0.0, yd_ttl_s = 0.0, yd_critical_s = 0.0;
    std::string lead_vehicle_id;
    std::string obstruction_id;
    std::string marking_crossing;
    std::string decision_source;
    std::string decision;
    std::string blocker_id;
    bool has_gap_info = false;
    double gap_m = 0.0;
    double required_gap_m = 0.0;
    std::vector<std::string> restriction_ids;
    bool has_speed_mps = false;
    double speed_mps = 0.0;
    bool has_transfer_distance = false;
    double transfer_distance_m = 0.0;
    std::string commitment_policy;
    bool has_max_lateral_speed = false;
    double maximum_lateral_speed_mps = 0.0;
    bool has_source_closing_speed = false;
    double source_closing_speed_mps = 0.0;
    bool has_lateral_entry = false;
    double max_entry_speed_mps = 0.0;
    bool pacing = false;
    bool has_position = false;
    Vec3 position_m{};
    bool has_marking_crossing_info = false;
    double marking_fraction = 0.0;
    double step_fraction = 0.0;
    std::string requested_exit_lane_id;
    std::string continuation_lane_id;
    std::string destination_group_id;
    std::string preferred_end_lane_id;
    std::string assigned_end_lane_id;
    std::string end_lane_id;

    // Physics / collision event fields
    std::vector<std::string> blocked_lane_ids;
    std::vector<std::string> swept_blocked_lane_ids;
    bool has_velocity = false;
    Vec3 velocity_mps{};
    std::string rider_outcome;  // V6-01 world-v1: rider_outcome events
    bool has_takeover = false;
    bool takeover = false;

    bool is_contact = false;
    bool no_consequence = false;  // closed_loop.contact_consequences "record_only": written as consequence "none"
    const char* contact_onset = nullptr;
    std::optional<IntrusionProjection> intrusion;
    std::array<std::string, 2> agent_ids;
    std::array<std::string, 2> contact_parts;
    std::string condition;
    double penetration_m = 0.0;
    double normal_speed_mps = 0.0;
    bool has_normal_xy = false;
    std::array<double, 2> normal_xy{};
    std::optional<Vec3> normal_xyz;
    std::string kind;
    int64_t contact_time_ns = 0;
    double relative_speed_mps = 0.0;
    bool has_closing_speed = false;
    double closing_speed_mps = 0.0;
    bool has_normal_impulse = false;
    double normal_impulse_ns = 0.0;
    bool has_tangent_impulse = false;
    double tangent_impulse_ns = 0.0;
    bool has_dissipated_energy = false;
    double dissipated_energy_j = 0.0;
    struct TyreContact {
        double interval_s, compression_m, predicted_compression_m, elastic_energy_change_j, bottoming_work_j;
    };
    std::optional<TyreContact> tyre_contact;
    std::string severity;
    std::string source;
    bool has_contact_damage = false;
    std::array<ExternalPhysicsContactDamage, 2> contact_damage{};
    struct ContactPulse {
        double duration_s, peak_compression_m;
        std::optional<double> residual_compression_m;
        std::optional<int64_t> last_load_time_ns = std::nullopt;
        bool subsequent_pole_impact = false;
        std::optional<double> tangent_friction_work_j = std::nullopt;
    };
    std::optional<ContactPulse> contact_pulse;
    std::optional<std::array<double, 2>> permanent_shortening_m;
    std::optional<double> breakaway_work_j;
    std::optional<double> breakaway_compression_s;
    std::optional<double> breakaway_support_damage_j;
    struct GuardrailDeflection {
        double duration_s, peak_deflection_m, working_width_m;
        std::optional<double> residual_deflection_m;
        double adjacent_stiffness_n_per_m = 0;
        std::size_t adjacent_sections = 0;
        std::optional<double> transferred_energy_j = std::nullopt;
        std::optional<double> plastic_work_j = std::nullopt;
        bool interrupted = false;
        std::optional<double> installation_peak_deflection_m = std::nullopt;
        std::optional<double> installation_working_width_m = std::nullopt;
        GuardrailTermination termination = GuardrailTermination::unspecified;
        double spring_energy_dissipated_j = 0;
    };
    std::optional<GuardrailDeflection> guardrail_deflection;
    struct GuardrailJointFailure {
        std::array<std::string, 2> section_ids;
        int64_t time_ns;
        double force_n, extension_m, stored_energy_j;
        std::optional<ReleasedGuardrailPlasticState> released_bend = std::nullopt;
        double fracture_work_j = 0;
        std::optional<SpatialGuardrailPlasticState> spatial_bend = std::nullopt;
    };
    std::optional<GuardrailJointFailure> guardrail_joint_failure;
    struct GuardrailPostFailure {
        int64_t time_ns;
        double force_n, deflection_m, stored_energy_j;
    };
    std::optional<GuardrailPostFailure> guardrail_post_failure;
    struct GuardrailPostCrack {
        int64_t time_ns;
        GuardrailPostAxis axis;
        double force_n, deflection_m;
    };
    std::optional<GuardrailPostCrack> guardrail_post_crack;
    struct GuardrailPostContact {
        double duration_s, peak_deflection_m, contact_height_m;
        std::optional<double> reference_height_m;
        std::optional<double> wheel_separation_work_j = std::nullopt;
    };
    std::optional<GuardrailPostContact> guardrail_post_contact;
    struct GuardrailRelease {
        int64_t time_ns;
        double released_support_energy_j;
        std::vector<std::string> section_ids{};
        std::optional<double> capture_loss_j = std::nullopt;
        std::optional<double> joint_capture_loss_j = std::nullopt;
    };
    std::optional<GuardrailRelease> guardrail_release;
    struct GuardrailPanelFoldEvent {
        int64_t time_ns;
        double work_j;
        GuardrailPanelFold fold;
    };
    std::optional<GuardrailPanelFoldEvent> guardrail_panel_fold;
    struct WheelAssemblyRelease {
        int64_t time_ns;
        std::string component_id;
        double mass_kg;
        std::optional<Vec3> center = std::nullopt;
        std::optional<Vec3> angular_velocity = std::nullopt;
    };
    std::optional<WheelAssemblyRelease> wheel_assembly_release;

    std::string object_id;
    std::string physics_state;

    int64_t decision_tick = 0;
    int64_t tick = 0;
};

struct AppliedActionEntry {
    std::string agent_id;
    double speed_mps = 0.0;
    double acceleration_mps2 = 0.0;
    bool has_lane_change_request = false;
    std::string lane_change_request_zone_id;
    std::string lane_change_request_status;
    std::string lane_change_request_reason;
    bool has_requested_speed_cap = false;
    double requested_speed_cap_mps = 0.0;
    std::optional<double> arbiter_speed_cap_mps;
    bool has_requested_acceleration = false;
    double requested_acceleration_mps2 = 0.0;
    bool has_requested_target_speed = false;
    double requested_target_speed_mps = 0.0;
    std::string reason;
    std::optional<double> requested_lateral_offset_m;
    double lateral_offset_m = 0;
    bool lateral_rate_limited = false;
    bool interaction_scalar = false;
};

struct ExternalArrivalInput {
    std::vector<std::string> transit_stops;
    std::optional<RedEntry> red_entry;
    std::string response_role;
    std::string response_to;
    std::string id;
    std::string type;
    bool has_tick = false;
    int64_t tick = 0;
    bool has_original_request_tick = false;
    int64_t original_request_tick = 0;
    std::string start_lane_id;
    std::string end_lane_id;
    std::vector<std::string> route_lane_ids;
    double desired_mps = 0.0;
    bool has_entry_front = false;
    double entry_front_s_m = 0.0;
    double entry_speed_mps = 0.0;
    bool has_length = false;
    double length_m = 0.0;
    bool has_width = false;
    double width_m = 0.0;
    bool has_height = false;
    double height_m = 0.0;
    std::string missed_exit_end_lane_id;
    std::string variant;  // the body type, as in Scenario::body_variants
};

struct ReceivingGroupInput {
    std::string id;
    int64_t slots = 0;
    std::vector<std::string> agent_ids;
};

struct ExternalPhysicsPoseInput {
    std::optional<std::vector<std::string>> failed_components;
    std::string tow_vehicle_id;
    std::string agent_id;
    Vec3 position_m{};
    double yaw_rad = 0.0;
    double pitch_rad = 0.0;
    double roll_rad = 0.0;
    bool has_velocity = false;
    Vec3 velocity_mps{};
    bool has_yaw_rate = false;
    double yaw_rate_rad_s = 0.0;
    bool has_damage = false;
    bool damage_disabled = false;
    double front = 0.0;
    double rear = 0.0;
    double left = 0.0;
    double right = 0.0;
    bool has_crush = false;
    double crush_front = 0.0;
    double crush_rear = 0.0;
    double crush_left = 0.0;
    double crush_right = 0.0;
    std::string severity;
    double max_delta_v_mps = 0.0;
};

struct ExternalPhysicsContactInput {
    std::array<std::string, 2> agent_ids;
    Vec3 position_m{};
    int64_t contact_time_ns = 0;
    std::string kind;
    double relative_speed_mps = 0.0;
    bool has_normal = false;
    std::array<double, 2> normal_xy{};
    std::string severity;
    bool has_closing_speed = false;
    double closing_speed_mps = 0.0;
    bool has_normal_impulse = false;
    double normal_impulse_ns = 0.0;
    bool has_tangent_impulse = false;
    double tangent_impulse_ns = 0.0;
    bool has_dissipated_energy = false;
    double dissipated_energy_j = 0.0;
    bool has_damage = false;
    std::array<ExternalPhysicsContactDamage, 2> damage{};
};

struct ExternalPhysicsObjectInput {
    std::string id;
    std::string kind;
    std::string physics_state;
    Vec3 position_m{};
    Vec3 velocity_mps{};
    double yaw_rad = 0.0;
    double pitch_rad = 0.0;
    double roll_rad = 0.0;
    double length_m = 0.0;
    double width_m = 0.0;
    double height_m = 0.0;
    bool has_mass = false;
    double mass_kg = 0.0;
    std::string source_agent_id;
    std::string source_component_id;
};

struct ExternalPhysicsReturnInput {
    std::string agent_id;
    std::string lane_id;
    double s_m = 0.0;
};

struct ExternalPedestrianInput {
    std::string id;
    std::string source_vehicle_id;
    std::string source_edge_id;
    Vec3 position{};
    Vec3 velocity{};
    double yaw = 0;
    double pitch = 0;
    double roll = 0;
    bool moving = false;
    std::optional<std::array<Vec3, 2>> bounds;
};

struct ExternalPhysicsInput {
    std::vector<SurfacePatch> surface_patches;
    std::vector<std::string> cleared_surface_patches;
    std::vector<RecordedVehicleFault> recorded_faults;
    std::vector<ExternalPedestrianInput> pedestrians;
    std::vector<std::string> cleared_pedestrians;
    bool present = false;
    std::string contact_time_basis = "prior-step";
    std::vector<RoadIncident> road_incidents;
    std::vector<std::string> cleared_road_incidents;
    std::vector<ExternalPhysicsPoseInput> moving;
    std::vector<ExternalPhysicsPoseInput> disabled;
    std::vector<std::string> cleared;
    std::vector<ExternalPhysicsContactInput> contacts;
    std::vector<ExternalPhysicsObjectInput> objects;
    std::vector<std::string> cleared_objects;
    std::vector<ExternalPhysicsReturnInput> returned;
};

struct StepActions {
    std::vector<LiveControl> controls;  // v0.8: applied at the boundary before this step (closed_loop.live_controls)
    std::vector<std::string> retire;  // W-01: agent ids removed this step (closed_loop.long_run.retire)
    std::map<std::string, double> vehicle_failures;
    std::vector<std::string> vehicle_repairs;
    std::vector<ExternalPedestrianInput> pedestrian_incidents;
    std::vector<EmergencySignal> emergency_signals;
    bool has_target_tick = false;
    int64_t target_tick = 0;
    std::vector<ExternalArrivalInput> arrivals;
    bool has_receiving_slots = false;
    int64_t receiving_slots = 0;
    bool has_receiving_groups = false;
    std::vector<ReceivingGroupInput> receiving_groups;
    std::unordered_map<std::string, std::string> signals;
    std::unordered_map<std::string, double> speed_caps;
    std::unordered_map<std::string, double> accelerations;
    std::unordered_map<std::string, double> target_speeds;
    std::unordered_map<std::string, std::string> lane_change_requests;
    std::unordered_map<std::string, double> lateral_targets;
    std::unordered_map<std::string, DrivenControl> driven_controls;
    ExternalPhysicsInput physics;
};

struct BoundaryRequestedEntry {
    std::string id;
    std::string status;
};

struct BoundaryExitedEntry {
    std::string id;
    int64_t tick = 0;
    std::string lane_id;
    double s_m = 0.0;
    double speed_mps = 0.0;
    Vec3 position_m{};
};

struct BoundaryRemovedEntry {
    std::string id;
    int64_t tick = 0;
    std::string reason;
};

struct BoundaryResult {
    bool active = false;
    std::vector<BoundaryRequestedEntry> requested;
    std::vector<std::string> entered;
    std::vector<BoundaryExitedEntry> exited;
    std::vector<BoundaryRemovedEntry> removed;
};

struct StepResult {
    Observation observation;
    std::vector<WorldEvent> events;
    std::vector<AppliedActionEntry> applied_actions;
    BoundaryResult boundary;
    bool done = false;
    std::string end_reason;
};

/** Corridor world simulator with signals, lane changes, exclusive merges, synchronous boundary & collisions (Slice 4). */
struct FlowVehicle {
    ExternalArrivalInput request;
    std::string lane;
    double station = 0;
    double speed = 0;
    std::string wait;
};

struct FlowCheckpoint {
    int64_t tick = 0;
    std::vector<FlowVehicle> active;
    std::vector<ExternalArrivalInput> pending;
};

// One lane drop's turns: whether both lanes queue, when each last let one through, and who was at its front. [0] the lane that
// goes on, [1] the one that gives way.
struct LaneDropState {
    bool alternating = false;
    int64_t last[2] = {-1, -1};
    std::string head[2];
};

class World {
public:
    Observation reset(const Scenario& scenario);
    Observation restore_flow(const Scenario& scenario, const FlowCheckpoint& flow);
    FlowCheckpoint checkpoint_flow() const;
    StepResult step();
    StepResult step(const StepActions& actions);
    Observation observe() const;
    World fork() const;

    bool done() const noexcept { return scenario_ != nullptr && tick_ >= scenario_->duration_ticks; }
    int64_t tick() const noexcept { return tick_; }

private:
    friend struct DrivenReport;  // --driven: reads that vehicle's route; filters who may steer (gate)
    friend struct LiveControls;  // v0.8: live controls edit the arrival process and retire vehicles
    std::optional<DrivenBody> driven_body_;  // the --driven car's own vehicle, from its first driven_control
    std::vector<DrivenOffer> driven_offers_;  // --driven: which of its lane changes this tick would take
    DrivenEntry driven_entry_;
    LiveState live_;
    friend struct CrashPhysics;  // V6-01: the world-v1 adapter reads and writes the physics actors and objects
    CrashState crash_;
    World fork_for_lookahead() const;
    void retire(const std::vector<std::string>& ids, std::vector<WorldEvent>& events);  // W-01
    MergeArbiter::Verification verify_merge_plan(const MergeArbitrationZone& zone,
        const MergeArbiter::Locks& locks, const StepActions& actions, int& budget, bool revalidate) const;
    bool merge_held_rest(const MergeArbitrationZone& zone, const StepActions& actions) const;

    MergeArbiter merge_arbiter_;
    BareJunction bare_junction_;
    bool replay_merge_plan_ = false;
    std::unordered_map<std::string, double> merge_speed_levels_;
    struct SingleLaneState {
        int permission = -1;
        int last_served = -1;
        int64_t committed = 0;
        bool occupied = false;
        double last_clear = -1;
        std::array<double, 2> ready_since{-1, -1};
    };
    std::unordered_map<std::size_t,int64_t> junction_last_pass_;
    std::vector<bool> junction_alternating_;
    std::vector<LaneDropState> lane_drop_states_;
    std::vector<SingleLaneState> single_lane_state_;
    std::vector<SingleLaneState> joint_single_lane_state_;

    struct ArrivalQueue {
        std::vector<const ArrivalRequest*> requests;
        std::size_t head = 0;
    };

    struct ProjectedRoadInterval {
        std::size_t seg_key = 0;
        double from = 0.0;
        double until = 0.0;
        double min_lateral = 0.0;
        double max_lateral = 0.0;
    };

    struct DamageState {
        double front = 0.0;
        double rear = 0.0;
        double left = 0.0;
        double right = 0.0;
        double crush_front = 0.0;
        double crush_rear = 0.0;
        double crush_left = 0.0;
        double crush_right = 0.0;
        double energy_front = 0.0;
        double energy_rear = 0.0;
        double energy_left = 0.0;
        double energy_right = 0.0;
        double width_energy_front = 0.0;
        double width_energy_rear = 0.0;
        double width_energy_left = 0.0;
        double width_energy_right = 0.0;
        double max_delta_v_mps = 0.0;
        int64_t impacts = 0;
        bool disabled = false;
        std::string severity = "none";
    };

    struct PhysicsActor {
        std::vector<std::string> failed_components;
        std::string source_vehicle_id;
        std::optional<std::array<Vec3, 2>> body_bounds;
        LongitudinalCrush permanent_crush;
        std::string response_role;
        std::string response_to;
        std::string tow_vehicle_id;
        std::string id;
        std::string type;
        int64_t request_tick = 0;
        VehicleProfile profile;
        double cruise_mps = 0.0;
        std::string destination;
        const DestinationGroup* destination_group = nullptr;
        Route route;
        bool has_trip = false;
        bool boundary_external = false;

        Vec3 position_m{};
        double yaw_rad = 0.0;
        double pitch_rad = 0.0;
        double roll_rad = 0.0;
        double tyre_skid = 0.0;  // articulated-v1 only; written when above zero
        std::optional<VehicleHeave> suspension_heave;
        std::optional<GuardrailSuspensionGeometry> suspension_geometry;
        GuardrailWheelState guardrail_wheels;
        Vec3 velocity_mps{};
        double yaw_rate_rad_s = 0.0;
        double mass_kg = 1275.0;
        double inertia_kg_m2 = 2500.0;

        bool internal_physics = false;
        bool moving = true;
        bool takeover_pending = false;
        DamageState damage;
        // closed_loop.minor_contact_clearance: when it last came to rest (-1 while moving) and its accident (1-based; 0 = none)
        int64_t stopped_tick = -1;
        std::size_t accident = 0;
        behaviour::WreckRecord lone;       // closed_loop.wreck_clearance: of a wreck no contact made part of an accident
        bool awaits_recovery = false;      // at rest, and only recovery will take it away
        std::array<std::vector<double>, 4> crush_faces;
        std::vector<std::string> blocked_lane_ids;
        std::vector<ProjectedRoadInterval> occupied;
    };

    struct PhysicsObject {
        std::string id;
        std::string kind;
        bool moving = false;
        Vec3 position_m{};
        Vec3 velocity_mps{};
        double yaw_rad = 0.0;
        double pitch_rad = 0.0;
        double roll_rad = 0.0;
        double length_m = 1.0;
        double width_m = 1.0;
        double height_m = 1.0;
        bool has_mass = false;
        double mass_kg = 0.0;
        bool loose_wheel = false, ignores_wheel_source = false;
        std::optional<ReleasedWheel> released_wheel;
        bool pole_released = false;
        std::optional<PoleFall> anchored_pole;
        std::optional<PoleFall> pole_fall;
        std::optional<ReleasedPoleContactState> pole_released_contact;
        std::optional<double> pole_remaining_work_j;
        double inertia_kg_m2 = 0.0;
        double yaw_rate_rad_s = 0.0;
        std::optional<Vec3> guardrail_origin;
        std::optional<PlaneVector> guardrail_plastic_offset;
        std::optional<GuardrailJointPlasticState> guardrail_next_joint_plastic;
        std::optional<GuardrailJointTensionState> guardrail_next_joint_tension;
        double guardrail_post_peak_deflection = 0;
        GuardrailPostMotion guardrail_post_direct_motion{};
        GuardrailPostCrackState guardrail_post_cracks{};
        double guardrail_installation_yaw = 0;
        bool guardrail_post_failed = false;
        bool guardrail_post_connector_failed = false;
        bool guardrail_stump_failed = false;
        bool guardrail_released = false;
        std::string guardrail_span_id;
        std::shared_ptr<const GuardrailProfile> guardrail_profile;
        std::optional<ReleasedGuardrailRoll> guardrail_roll;
        std::shared_ptr<const ReleasedGuardrailRoll> guardrail_span_roll;
        std::string source_agent_id;
        std::string source_component_id;
        std::vector<std::string> blocked_lane_ids;
        std::vector<ProjectedRoadInterval> occupied;
    };

    const Scenario* scenario_ = nullptr;
    int64_t tick_ = 0;
    std::size_t cursor_ = 0;
    std::vector<std::string> queue_order_;
    std::unordered_map<std::string, ArrivalQueue> queues_;
    std::unordered_map<std::string, int64_t> pending_;
    std::unordered_map<std::string, SignalStateSnapshot> signal_states_;
    behaviour::StartState start_state_;  // v0.9 T11: the green-light start response (closed_loop.behaviour.start_response)
    behaviour::YellowState yellow_state_;  // v0.9 T12: the yellow-light decision (closed_loop.behaviour.yellow_decision)
    ActiveRestrictions active_restrictions_;
    mutable Perception perception_;
    struct ParkingQueues {
        std::vector<ParkingStay> entering;
        std::vector<ParkingStay> parked;
        std::vector<ParkingStay> exiting;
    };
    std::vector<ParkingQueues> parking_;
    std::vector<Agent> agents_;
    std::map<std::string, EmergencySignal> emergency_signals_;
    std::vector<EmergencySignalPhase> emergency_priority_;
    void apply_emergency_signals(int64_t tick);
    struct Warning {
        int64_t noticed_tick;
        bool ready;
    };
    std::map<std::pair<std::string, std::string>, Warning> emergency_warnings_;
    void advance_emergency(const StepActions& actions, const std::vector<ArrivalRequest>& incoming,
        int64_t tick, std::vector<WorldEvent>& events);

    std::unordered_set<std::string> reserved_ids_;
    std::map<std::string, std::string> external_variants_;  // body types of vehicles sent in while running
    const std::string* body_variant(const std::string& id) const;  // null: none given
    std::deque<ArrivalRequest> dynamic_requests_;
    std::vector<PhysicsActor> physics_actors_;
    std::vector<PhysicsObject> physics_objects_;
    std::map<std::array<std::string, 2>, int> tolerated_touch_streaks_;
    std::set<std::string> contacted_ids_;           // vehicles some contact event has named
    std::map<std::string, WorldEvent> meetings_;    // first meeting of a vehicle taken from traffic on it
    // closed_loop.minor_contact_clearance: what is known of each accident outlives the parties taken away from it (by anyone)
    struct Accident { bool stays = false; int64_t last_stop = 0; std::set<std::string> unproven; behaviour::WreckRecord recovery; };
    std::vector<Accident> accidents_;
    std::unordered_set<std::string> self_cleared_;  // taken off the road by the core: a feed clearance that comes later is a no-op
    struct OpenContact {
        int64_t last;          // last tick the pair touched
        std::string follower;  // the one behind at the first touch; empty head-on
        bool in_line;          // one behind the other: the follower also waits
    };
    std::map<std::array<std::string, 2>, OpenContact> open_contacts_;  // closed_loop.contact_consequences "record_only"
    struct Walker {
        const PedestrianRequest* request = nullptr;
        std::size_t stage = 0;
        double position = 0;
        double speed = 0;
        bool report_red_entry = false;
        bool waits_for_refuge = false;
        // walker_footway.cpp: beside the footway line, the integrated velocity, and the place in the queue at a kerb.
        double ell = 0, forward = 0, sideways = 0, queue_lateral = 0, queue_back = 0;
        int slow_ticks = 0, squeeze = 0;
        const PedestrianStage& leg() const { return request->stages[stage]; }
    };
    struct CrosswalkState {
        std::deque<Walker> pending;
        Walker walker;
    };
    std::vector<CrosswalkState> crosswalk_state_;
    PedestrianCrowd crowd_;  // closed_loop.pedestrian_crowd (V7-01): owns the walkers on a crosswalk when on; otherwise unused
    PedestrianYield yield_;  // closed_loop.pedestrian_yield (V7-02): when a walker steps off, and which cars are recorded as yielding
    WalkerPriority priority_;  // closed_loop.pedestrian_give_way / pedestrian_turn_yield
    std::vector<Walker> sidewalk_walkers_;
    // pedestrian_footway only: where each walker was last shown (observe_pedestrians).
    struct Shown {
        int64_t tick = 0;
        double x = 0, y = 0;
    };
    mutable std::unordered_map<std::string, Shown> shown_;
    std::deque<const PedestrianRequest*> pending_itineraries_;
    std::unordered_map<std::string, std::string> pedestrian_refuge_reservations_;
    std::size_t pedestrian_cursor_ = 0;
    std::map<std::string, RoadIncident> road_incidents_;
    std::map<std::string, SurfacePatch> surface_patches_;
    std::vector<std::string> closed_lane_ids_;
    std::vector<std::vector<ProjectedRoadInterval>> roadside_occupancy_;
    std::vector<double> proj_spans_;
    std::vector<double> proj_segments_;
    std::vector<const Segment*> proj_seg_ptrs_;

    std::unordered_set<std::size_t> advance_crosswalks(int64_t next_tick,
        const std::unordered_map<std::size_t, std::unordered_set<std::string>>& reservations, std::vector<WorldEvent>& events);
    // pedestrian_crowd.cpp: the crowd's replacement for the one-walker block of advance_crosswalks (called only when the crowd is on).
    void step_crowd_crossing(std::size_t index, int64_t next_tick, const std::string& signal_state,
        const std::unordered_map<std::size_t, std::unordered_set<std::string>>& reservations, const std::vector<CrowdObstacle>& obstacles,
        const std::function<bool(double, double, double, double)>& hits_vehicle, std::unordered_set<std::size_t>& blocked,
        std::vector<Walker>& finished, std::vector<WorldEvent>& events);
    // pedestrian_yield.cpp (V7-02); every entry returns at once when the switch is off.
    std::vector<YieldVehicle> yield_candidates(std::size_t crossing) const;
    bool yield_holds(std::size_t crossing, const Walker& walker, int64_t next_tick, std::vector<WorldEvent>& events);
    void yield_admitted(std::size_t crossing, const Walker& walker, std::vector<WorldEvent>& events);
    void yield_step(std::vector<WorldEvent>& events);
    std::vector<double> priority_update(std::size_t crossing, bool on_crossing, bool waiting);  // walker_priority.cpp
    static std::pair<double, double> kerb_place(std::size_t k, const std::array<double, 4>& room);  // walker_footway.cpp
    Pose footway_pose(const Walker& walker) const;
    Pose kerb_pose(const Crosswalk& crossing, const Walker& walker) const;  // world.cpp
    void footway_step(std::vector<Walker>& walkers);
    bool has_refuge_space(const std::string& pedestrian, const std::string& refuge) const;
    void reserve_refuge(const std::string& pedestrian, const std::string& refuge);
    void begin_pedestrian_stage(Walker walker, std::vector<WorldEvent>& events);
    WorldEvent& pedestrian_event(const char* type, const Walker& walker, std::vector<WorldEvent>& events) const;
    void observe_pedestrians(Observation& obs) const;
    void advance_external_pedestrians(const StepActions& actions, int64_t tick, std::vector<WorldEvent>& events);
    void build_projection_tables();
    void project_box(
        const Vec3& pos, double yaw, double length, double width, double height,
        std::vector<ProjectedRoadInterval>& out_occupied,
        std::vector<std::string>& out_lanes) const;
    std::vector<RoadsideProjection> project_swept_box(
        const Vec3& from_pos, double from_yaw,
        const Vec3& to_pos, double to_yaw,
        double length, double width, double height) const;
    std::vector<std::string> project_swept_lanes(
        const Vec3& from_pos, double from_yaw,
        const Vec3& to_pos, double to_yaw,
        double length, double width, double height,
        std::vector<ProjectedRoadInterval>* intervals = nullptr) const;
    void refresh_signals(const std::unordered_map<std::string, std::string>* external_overrides = nullptr);
    std::unordered_map<std::string, SignalStateSnapshot> signals_at(
        int64_t tick, const std::unordered_map<std::string, std::string>* external_overrides) const;  // v0.9 T11
    void queue_arrival(const ArrivalRequest& request, std::vector<WorldEvent>& events);
    ArrivalRequest prepare_external_arrival(const ExternalArrivalInput& in, int64_t tick) const;
};

}  // namespace junction::world
