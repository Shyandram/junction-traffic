#pragma once

#include "articulation_contact.h"
#include "broad_phase.h"
#include "sweep.h"
#include "components.h"
#include "guardrail.h"
#include "guardrail_dynamics.h"
#include "ragdoll.h"
#include "rider.h"
#include "rollover.h"
#include "trailer_roll.h"
#include "vehicle.h"

#include <memory>

#include <array>
#include <map>
#include <optional>
#include <string>
#include <vector>

namespace junction {

constexpr std::size_t physics_body_stride = 19;
constexpr std::size_t physics_material_stride = 4;
constexpr std::size_t physics_contact_stride = 41;
constexpr std::size_t physics_damage_input = 50;
constexpr double physics_contact_breakaway = 3;
constexpr double physics_contact_guardrail = 4;
constexpr double physics_contact_guardrail_interrupted = 5;
constexpr double physics_contact_coupled = 6;
constexpr double physics_contact_coupled_interrupted = 7;
constexpr double physics_contact_articulation_self = 8;
constexpr double physics_contact_spatial_box = 9;
constexpr double physics_contact_guardrail_post = 10;
constexpr double physics_contact_wheel_guardrail_beam = 11;
constexpr double physics_contact_released_guardrail_beam = 12;
constexpr double physics_contact_supported_guardrail_beam = 13;
constexpr double physics_contact_fallen_pole = 14;
constexpr double physics_contact_anchored_pole = 15;
constexpr double physics_guardrail_contact_start_row = 9;

// The world owns contact and damage state throughout the rigid substep.
class PhysicsWorld {
public:
    using ContactRow = std::array<double, physics_contact_stride>;

    void set_ids(const std::vector<std::u16string>& ids);
    void sync(const double* states);
    void read(double* states) const;
    void set_campbell_material(const CampbellMaterial& material, bool coupled = false, bool permanent_crush = false,
        const std::map<std::u16string, std::array<double, 2>>& face_stiffness = {},
        std::optional<CampbellWidthScaling> width_scaling = std::nullopt, bool localized_crush = false,
        bool profiled_faces = false, bool height_local_crush = false, double contact_friction = 0, bool moving_crush = false) {
        campbell_material_ = material;
        coupled_campbell_ = coupled;
        permanent_campbell_crush_ = permanent_crush;
        localized_campbell_crush_ = localized_crush;
        profiled_campbell_faces_ = profiled_faces;
        height_local_campbell_crush_ = height_local_crush;
        moving_campbell_crush_ = moving_crush;
        permanent_crush_face_stiffness_ = face_stiffness;
        campbell_width_scaling_ = width_scaling;
        campbell_friction_ = contact_friction;
    }
    void set_permanent_crush(std::size_t index, const LongitudinalCrush& crush);
    LongitudinalCrush permanent_crush(std::size_t index) const;
    void copy_campbell_contacts(const PhysicsWorld& other);
    std::vector<std::size_t> active_campbell_bodies() const;
    void set_effect_kind(std::size_t index, int kind);
    void exclude_spatial_box(std::size_t index);
    void set_front_landmarks(std::size_t index, const FrontLandmarks& landmarks, double length);
    void set_front_planform(std::size_t index, const FrontPlanform& geometry, const std::vector<FrontPlanformBand>& bands = {},
        bool spatial_hull = false);
    void set_breakaway_support(std::size_t index, double remaining_work, double mass, double inertia, bool allow_fall,
        bool group_release = false, double damage_work_fraction = 0, double compression_stiffness = 0,
        std::optional<double> ground_z = std::nullopt, std::optional<double> tip_diameter = std::nullopt,
        std::shared_ptr<const WheelRoadSurface> fall_road = {}, bool fall_spatial_contacts = false,
        const std::vector<PoleAttachmentMass>& attachments = {}, std::optional<std::array<double, 2>> slipbase_size = std::nullopt,
        const std::optional<PoleSlipbaseUpper>& upper_plate = std::nullopt, const std::optional<PoleSlipbaseClamps>& slipbase_clamps = std::nullopt,
        std::optional<ReleasedPoleContactSpec> released_contact = std::nullopt, std::optional<PoleBendSpec> bend = std::nullopt,
        std::optional<PoleGroundCompliance> ground_compliance = std::nullopt);
    std::optional<double> breakaway_remaining_work(std::size_t index) const;
    void restore_pole_fall(std::size_t index, const PoleFall& fall);
    void restore_anchored_pole(std::size_t index, const PoleFall& pole);
    const PoleFall* pole_fall(std::size_t index) const;
    std::optional<ReleasedPoleContactState> released_pole_contact(std::size_t index) const;
    void set_guardrail_material(std::size_t index, const CampbellMaterial& material);
    void set_guardrail_post(std::size_t index, GuardrailPostSpec spec, PlaneVector anchor,
        double installation_z = 0, double installation_yaw = 0, bool failed = false, bool connector_failed = false,
        bool stump_failed = false, double peak_deflection = 0, GuardrailPostMotion direct_motion = {},
        std::optional<double> installed_panel_depth = std::nullopt, GuardrailPostCrackState cracks = {});
    double guardrail_post_peak_deflection(std::size_t index) const;
    std::optional<GuardrailPostMotion> guardrail_post_direct_motion(std::size_t index) const;
    void set_guardrail_vehicle_geometry(std::size_t index, GuardrailVehicleGeometry geometry);
    void restore_guardrail_heave(std::size_t index, VehicleHeave state);
    std::optional<VehicleHeave> guardrail_heave(std::size_t index) const;
    void restore_guardrail_wheels(std::size_t index, GuardrailWheelState state);
    std::optional<GuardrailWheelState> guardrail_wheels(std::size_t index) const;
    std::optional<GuardrailSuspensionGeometry> guardrail_suspension_geometry(std::size_t index) const;
    SweepBody guardrail_vehicle_shell(std::size_t index) const;
    void set_guardrail_loose_wheel(std::size_t index);
    void restore_released_wheel(std::size_t index, const ReleasedWheel& motion);
    void set_wheel_release_road(std::size_t index, WheelRoadLocation road);
    const ReleasedWheel* released_wheel(std::size_t index) const;
    void link_guardrail_sections(std::size_t first, std::size_t second, double stiffness, double failure_force,
        std::optional<PlaneVector> run_along = {});
    struct GuardrailMount {
        std::size_t section;
        PlaneVector anchor;
        double plastic_offset = 0;
        bool moving = false;
        bool post_failed = false;
        GuardrailJointPlasticState next_joint_plastic{};
    };
    void set_guardrail_dynamics(std::vector<GuardrailMount> mounts, PlaneVector across, GuardrailDynamicsSpec spec,
        std::shared_ptr<const WheelRoadSurface> released_road = nullptr);
    const GuardrailProfile* guardrail_profile(std::size_t index) const;
    std::optional<PlaneVector> guardrail_velocity(std::size_t index) const;
    std::optional<PlaneVector> guardrail_plastic_offset(std::size_t index) const;
    std::optional<GuardrailJointPlasticState> guardrail_next_joint_plastic(std::size_t index) const;
    std::optional<GuardrailJointTensionState> guardrail_next_joint_tension(std::size_t index) const;
    void restore_released_guardrail(std::size_t index);
    void restore_released_guardrail_roll(std::size_t index, const ReleasedGuardrailRoll& motion);
    const ReleasedGuardrailRoll* released_guardrail_roll(std::size_t index) const;
    void restore_released_guardrail_span_roll(const std::vector<std::size_t>& sections, const ReleasedGuardrailRoll& motion);
    const ReleasedGuardrailRoll* released_guardrail_span_roll(std::size_t index) const;
    void restore_released_guardrail_profile(std::size_t index, GuardrailProfile profile);
    void restore_released_guardrail_span(const std::vector<std::size_t>& sections, std::vector<GuardrailProfile> profiles,
        std::optional<ReleasedGuardrailBending> bending = std::nullopt);
    std::optional<std::size_t> released_guardrail_span_root(std::size_t section) const;
    struct GuardrailRelease {
        std::size_t section;
        std::array<double, 3> position, velocity;
        double time, support_energy;
        std::optional<PlaneVector> plastic_offset;
        std::optional<std::size_t> span_root = std::nullopt;
    };
    struct GuardrailSpanRelease {
        std::vector<std::size_t> sections;
        std::array<double, 3> position, velocity;
        double time, support_energy, capture_loss;
        std::optional<double> joint_capture_loss = std::nullopt;
    };
    const std::vector<GuardrailRelease>& guardrail_releases() const { return guardrail_releases_; }
    const std::vector<GuardrailSpanRelease>& guardrail_span_releases() const { return guardrail_span_releases_; }
    struct GuardrailPanelFoldEvent {
        std::size_t section;
        std::array<double, 3> at;
        double time, work;
        GuardrailPanelFold fold;
    };
    const std::vector<GuardrailPanelFoldEvent>& guardrail_panel_folds() const { return guardrail_panel_folds_; }
    struct GuardrailJointFailure {
        std::array<std::size_t, 2> sections;
        std::array<double, 3> position;
        double time, force, extension, stored_energy;
        std::optional<ReleasedGuardrailPlasticState> released_bend = std::nullopt;
        double fracture_work = 0;
        std::optional<SpatialGuardrailPlasticState> spatial_bend = std::nullopt;
        bool axial = false;
    };
    const std::vector<GuardrailJointFailure>& guardrail_joint_failures() const { return guardrail_joint_failures_; }
    struct GuardrailPostFailure {
        std::size_t section;
        std::array<double, 3> position;
        double time, force, deflection, stored_energy;
        bool connector = false;
    };
    const std::vector<GuardrailPostFailure>& guardrail_post_failures() const { return guardrail_post_failures_; }
    struct GuardrailPostCrack {
        std::size_t section;
        std::array<double, 3> position;
        GuardrailPostAxis axis;
        double time, deflection, force;
    };
    const std::vector<GuardrailPostCrack>& guardrail_post_cracks() const { return guardrail_post_cracks_; }
    void add_articulation(std::size_t tractor, std::size_t trailer, double tractor_hitch, double trailer_hitch,
        double axle, double cornering_stiffness, bool guided, double maximum_angle = 0,
        std::optional<ArticulationCab> self_contact = std::nullopt, bool spatial_external_contacts = false,
        bool spatial_road_contacts = false);
    void set_hitch_yaw_cushion(std::size_t tractor, const HitchYawCushion& cushion);
    void set_articulation_road_plane(std::size_t tractor, ArticulationRoadPlane plane);
    void set_articulation_road_strip(std::size_t tractor, ArticulationRoadStrip strip, double tractor_front_axle,
        double tractor_rear_axle, bool trailer_pitch = false, std::optional<TrailerTandemSpec> tandem = std::nullopt,
        std::optional<TrailerRoadPitch> previous_pitch = std::nullopt,
        const std::optional<TrailerTandemState>& previous_tandem = std::nullopt);
    double tractor_road_pitch(std::size_t tractor) const;
    struct RoadImpact {
        std::size_t body;
        std::array<double, 3> point;
        double time, closing, relative, normal_impulse, tangent_impulse, energy;
        std::array<double, 3> normal;
        bool step_face = false;
    };
    const std::vector<RoadImpact>& road_impacts() const noexcept { return road_impacts_; }
    const std::optional<RoadContactLoad>& road_load(std::size_t body) const noexcept { return bodies_[body].road_load; }
    std::optional<ArticulationStopState> articulation_stop_state(std::size_t tractor) const;
    void set_trailer_roll(std::size_t trailer, const TrailerRollSpec& spec, double axle_load, const TrailerRollState& previous);
    void set_trailer_tandem_tyres(std::size_t trailer, TandemTyres tandem);
    std::optional<TrailerRollState> trailer_roll_state(std::size_t trailer) const;
    std::optional<TrailerRoadPitch> trailer_pitch_state(std::size_t trailer) const;
    std::optional<TrailerTandemState> trailer_tandem_state(std::size_t trailer) const;
    void set_vertical_hitch(std::size_t tractor, const VerticalHitchSpec& spec, const TractorSuspensionState& previous);
    void set_roll_hitch(std::size_t tractor, const RollHitchSpec& spec, const std::optional<TractorRollState>& previous = std::nullopt);
    std::optional<TractorRollState> tractor_roll_state(std::size_t tractor) const;
    std::optional<TractorSuspensionState> tractor_suspension_state(std::size_t tractor) const;
    std::optional<ArticulationHitchState> articulation_hitch(std::size_t tractor) const;
    void clear_effects(std::size_t index);
    void start_pedestrian_impact(RagdollSpec spec);
    std::vector<double> advance_pedestrian_impact(double time, bool run, const double* points);
    std::vector<double> ragdolls() const;
    const std::vector<RagdollContact>* ragdoll_front_contacts(std::size_t index) const;
    std::vector<double> riders() const;
    void set_shape(std::size_t index, SweepShape shape);
    void set_damage(std::size_t index, const double* data, std::size_t length);
    const std::vector<double>& damage_changes();
    std::size_t size() const noexcept { return bodies_.size(); }
    const std::u16string& body_id(std::size_t index) const noexcept { return bodies_[index].id; }

    void begin_step(double restitution, double friction, bool accounting, const double* overrides, std::size_t count,
        const double* config, double clock_origin = 0);
    void sync_vehicles(const double* rows);
    void read_vehicles(double* rows) const;
    void set_vehicle_static_axle_loads(std::size_t index, std::optional<VehicleAxleLoads> loads);
    std::optional<VehicleAxleLoads> vehicle_axle_loads(std::size_t index) const;
    void set_vehicle_drive_tandem(std::size_t index, TandemTyres tyres, const std::optional<DriveAxles>& previous = std::nullopt);
    std::optional<DriveAxles> vehicle_drive_axles(std::size_t index) const;
    bool set_vehicle_faults(std::size_t index, const double* rows, std::size_t count);
    bool step_vehicle(double dt, double time, bool integrate);
    const std::vector<double>& step_world(double dt, double substep, bool tyres, bool wreck_planar_speed = false, double wreck_brake = 0.35);

private:
    static constexpr double resting_speed = 0.25;
    static constexpr int group_iterations = 200;
    enum Field { X, Y, Z, Yaw, VX, VY, VZ, YawRate, Length, Width, Height, InvMass, InvInertia, Static,
        Ignore, Loose, Slide, Convex };
    using Pair = std::pair<std::size_t, std::size_t>;
    struct Material { double restitution, friction; };
    struct Articulation {
        Pair pair;
        double tractor_hitch, trailer_hitch, axle, cornering_stiffness;
        bool guided;
        double maximum_angle, stop_impulse = 0;
        std::optional<ArticulationCab> self_contact = std::nullopt;
        bool spatial_external_contacts = false;
        bool spatial_road_contacts = false;
        std::optional<ArticulationRoadPlane> road_plane = std::nullopt;
        std::optional<ArticulationRoadStrip> road_strip = std::nullopt;
        double tractor_front_axle = 0, tractor_rear_axle = 0;
        double trailer_road_pin_lift = 0, trailer_road_pin_yaw_arm = 0;
        PlaneVector trailer_road_pin_gradient{};
        std::optional<TrailerTandemSpec> trailer_tandem = std::nullopt;
        std::vector<std::size_t> road_step_spans{};
        std::optional<TandemTyres> tandem_tyres = std::nullopt;
        std::optional<RollHitchSpec> roll_hitch = std::nullopt;
        std::optional<HitchYawCushion> yaw_cushion = std::nullopt;
        CompressionCushionImpulse yaw_cushion_totals{};
    };
    struct BreakawaySupport {
        double remaining_work, inverse_mass, inverse_inertia, damage_work_fraction;
        bool allow_fall, group_release;
        double compression_stiffness;
        std::optional<double> ground_z;
        std::optional<double> tip_diameter;
        std::shared_ptr<const WheelRoadSurface> fall_road;
        bool fall_spatial_contacts;
        std::vector<PoleAttachmentMass> attachments;
        std::optional<std::array<double, 2>> slipbase_size;
        std::optional<PoleSlipbaseUpper> upper_plate;
        std::optional<PoleSlipbaseClamps> slipbase_clamps;
        std::optional<ReleasedPoleContactSpec> released_contact;
        std::optional<PoleBendSpec> bend;
        std::optional<PoleGroundCompliance> ground_compliance;
    };
    struct GuardrailLink { std::size_t section; double stiffness, failure_force; };
    struct GuardrailPost {
        GuardrailPostSpec spec;
        PlaneVector anchor;
        std::optional<GuardrailPostCurve> scaled_rail_curve = std::nullopt;
        double rail_height_ratio = 1;
        const GuardrailPostCurve* rail_curve() const noexcept {
            if (scaled_rail_curve) return &*scaled_rail_curve;
            return spec.force_displacement_curve ? &*spec.force_displacement_curve : nullptr;
        }
        double rail_stiffness() const noexcept {
            return scaled_rail_curve ? scaled_rail_curve->unloading_stiffness() : spec.stiffness;
        }
    };
    struct GuardrailPostCollider {
        std::size_t section;
        SweepBody shape;
        double stump_height;
        std::optional<double> stump_failure_work;
        std::optional<GuardrailPostMotion> direct_motion;
        std::optional<double> direct_start_time = std::nullopt;
        std::optional<double> reference_height = std::nullopt;
        std::optional<double> soil_pivot_depth = std::nullopt;
        double load_scale(double height) const noexcept;
        SweepBody current_shape(std::optional<double> height = std::nullopt) const noexcept;
        SpatialContactShape spatial_shape() const noexcept;
        PlaneVector pivot_load(const SweepResult& hit) const noexcept;
    };
    struct GuardrailCurve {
        PlaneVector along;
        std::optional<std::size_t> previous, next;
        GuardrailProfile profile;
        double radius = 0;
    };
    struct DynamicGuardrailRun {
        std::vector<GuardrailMount> mounts;
        PlaneVector across;
        GuardrailDynamicsSpec spec;
        std::shared_ptr<const WheelRoadSurface> released_road;

        std::optional<GuardrailTensionLink> tension_link(std::size_t i) const noexcept {
            if (!spec.supported_joint_tension || i + 1 >= mounts.size()) return std::nullopt;
            const auto& a = mounts[i].anchor;
            const auto& b = mounts[i + 1].anchor;
            const double x = a.x - b.x, y = a.y - b.y;
            return GuardrailTensionLink{*spec.supported_joint_tension, {across.y * x - across.x * y, across.x * x + across.y * y}};
        }
    };
    struct ReleasedGuardrailSpan {
        struct Section {
            std::size_t index;
            PlaneVector offset;
            double z, yaw, length, width, height, inverse_mass, inverse_inertia;
            GuardrailProfile local_profile;
            mutable GuardrailProfile world_profile;
            double radius = 0;
        };
        std::vector<Section> sections;
        bool isolated_section = false;
        std::optional<ReleasedGuardrailBending> bending = std::nullopt;
        double step_limit = 0.004;
    };
    struct Damage {
        std::array<std::array<double, 3>, 4> stiffness{};
        std::array<double, 4> crush{}, energy{}, width_energy{}, pressure{};
        double delta_v = 0, max_delta_v = 0, impacts = 0;
        bool enabled = false, pedestrian = false, disabled = false, bent = false;
        std::array<double, 3> wheel_part{};
        double mass = 0, inertia = 0, a = 0, b = 0, track = 0, max_steer = 0;
        bool lean = false;
        unsigned detached = 0;
        double length = 0, width = 0, version = 0;
        bool structural = false, geometry_changed = false, parts_changed = false, changed = false;
        std::array<std::vector<double>, 4> stations;
        std::array<double, structural_component_size> parts{};
    };
    struct Body {
        struct CurvedFront {
            FrontPlanform geometry;
            FrontPlanform::Outline outline;
            std::vector<FrontPlanformBand> bands;
            std::vector<FrontSweepBand> sweep_bands;
            bool use_spatial_hull;
            SpatialFrontHull hull;
        };
        std::u16string id;
        std::array<double, physics_body_stride - 1> state{};
        SweepShape shape;
        LongitudinalCrush crush;
        std::array<double, 8> crush_outline{};
        std::vector<FrontSweepBand> localized_crush_bands;
        SpatialHullPieces localized_spatial_crush;
        std::unique_ptr<CurvedFront> curved_front;
        // Length of the collision shell: the box, plus any rear outset mirrored at both ends.
        double shell_length() const noexcept { return curved_front ? curved_front->geometry.shell_length(state[Length]) : state[Length]; }
        std::unique_ptr<Damage> damage;
        std::unique_ptr<VehicleState> vehicle;
        int effect_kind = -1; // Front profile index, or a special body kind.
        std::optional<std::size_t> articulation;
        std::optional<TrailerRoll> trailer_roll;
        std::optional<TrailerRoadPitch> trailer_road_pitch;
        std::optional<TrailerTandemState> trailer_tandem;
        std::optional<std::array<TrailerTandemAxle::Wheelset, 2>> unsprung_tandem;
        std::optional<VerticalHitch> vertical_hitch;
        std::optional<RoadContactLoad> road_load;
        std::optional<PlaneVector> elevation_gradient;
        double elevation_yaw_arm = 0;
        FrontProfile front_profile;
        bool has_longitudinal_front = false;
        std::optional<BreakawaySupport> support;
        std::optional<PoleFall> anchored_pole;
        std::optional<PoleFall> pole;
        std::optional<CampbellMaterial> guardrail;
        std::optional<GuardrailPost> guardrail_post;
        double guardrail_post_peak = 0;
        GuardrailPostCrackState guardrail_post_cracks{};
        std::optional<GuardrailVehicleGeometry> guardrail_vehicle_geometry;
        std::optional<SpatialFrontHull> guardrail_chassis_hull;
        SpatialHullPieces profiled_guardrail_chassis;
        mutable std::optional<SpatialFrontHull> guardrail_tyre_hull;
        mutable std::optional<std::array<SpatialFrontHull, 4>> compressed_tyre_hulls;
        // Offset from the vehicle's geometric center to its remaining center of mass, in body coordinates.
        PlaneVector mass_center{};
        bool guardrail_loose_wheel = false;
        std::optional<ReleasedWheel> released_wheel;
        std::optional<WheelRoadLocation> wheel_release_road;
        std::vector<GuardrailLink> guardrail_links;
        std::optional<GuardrailCurve> guardrail_curve;
        mutable std::optional<GuardrailProfile> straight_panel_profile;
        std::optional<std::size_t> dynamic_guardrail_run;
        std::optional<std::pair<std::size_t, std::size_t>> released_guardrail_section;
        bool guardrail_post_failed = false, guardrail_post_connector_failed = false, guardrail_released = false;
        std::optional<ReleasedGuardrailRoll> guardrail_roll;
        bool spatial_box_excluded = false;
        std::unique_ptr<PedestrianImpact> ragdoll;
        std::unique_ptr<RiderState> rider;

        bool guardrail_support_lost() const noexcept {
            return guardrail_post_connector_failed ||
                (guardrail_post_failed && (!guardrail_post || !guardrail_post->spec.fractured_stiffness));
        }
        const GuardrailPost* attached_guardrail_post() const noexcept {
            return guardrail_post && !guardrail_support_lost() ? &*guardrail_post : nullptr;
        }
        double guardrail_post_stiffness() const noexcept {
            const auto* post = attached_guardrail_post();
            if (!post) return 0;
            return guardrail_post_failed ? *post->spec.fractured_stiffness : post->rail_stiffness();
        }
        SweepBody upright_sweep() const noexcept;
        SweepBody sweep(const ArticulationCab* cab = nullptr) const noexcept;
        void update_collision_outline();
        SweepBody sweep_along(const SweepBody& other, double horizon, const ArticulationCab* cab = nullptr) const noexcept;
        bool has_spatial_roll() const noexcept;
        bool has_spatial_pitch() const noexcept;
        bool has_spatial_pole() const noexcept { return pole && pole->spatial_contacts(); }
        bool has_anchored_spatial_pole() const noexcept { return state[Static] && anchored_pole.has_value(); }
        bool has_guardrail_suspension() const noexcept {
            return vehicle && guardrail_vehicle_geometry && guardrail_vehicle_geometry->chassis_follow_suspension;
        }
        bool has_profiled_sprung_chassis() const noexcept {
            return has_guardrail_suspension() && !articulation && !profiled_guardrail_chassis.empty();
        }
        bool supports_spatial_box() const noexcept;
        bool requests_spatial_front() const noexcept;
        const SpatialFrontHull* front_hull() const noexcept;
        SpatialContactShape spatial_box() const;
        ContactBody contact() const noexcept;
        void apply(const ContactBody& result) noexcept;
        void sync_pole() noexcept;
        void sync_guardrail_roll() noexcept;
        void sync_released_wheel() noexcept;
    };
    struct Candidate {
        Pair pair;
        std::u16string key;
        bool resolved = false;
        const ArticulationCab* cab = nullptr;
        bool spatial_external = false;
        std::optional<std::size_t> fixed_piece = std::nullopt;
    };
    struct Hit {
        std::size_t candidate;
        double at;
        SweepResult geometry;
        bool settling = false;
    };
    struct GuardrailPostImpact {
        Pair pair;  // Fixed post, then moving vehicle.
        unsigned part;
        SweepResult hit;
    };
    struct ActiveGuardrailPostContact {
        GuardrailPostImpact impact;
        std::array<std::u16string, 2> ids;
        PlaneVector witness;
        double compression, advance, impulse, dissipation, closing, relative;
        double peak_deflection = 0;
        std::optional<double> loose_wheel_height_offset = std::nullopt;
        std::optional<std::array<double, 3>> post_local_normal = std::nullopt;
        double tyre_height_offset = 0;
        std::array<double, 3> spatial_impulse{};
    };
    struct RoadStepHit {
        std::size_t body, span;
        const ArticulationRoadStrip* road;
        SweepResult hit;
    };
    struct Sustained {
        SweepResult hit{};
        double energy = 0;
        double impulse = 0;
        double damage_energy = 0;
    };
    struct GuardrailFollower {
        std::size_t index;
        std::u16string id;
        PlaneVector origin;
        double ratio;
    };
    struct GuardrailContact {
        struct FailureLimit {
            std::u16string section;
            std::optional<std::u16string> neighbor;
            double center_deflection, failure_force, extension;
            bool connector = false;
            std::optional<double> stored_energy = std::nullopt;
            bool axial = false;
        };
        struct DynamicPulse {
            GuardrailDynamicContact contact;
            std::optional<std::u16string> neighbor;
            double impulse = 0, peak = 0, dissipated = 0, work = 0;
            std::optional<double> plastic_work_j = std::nullopt;
            double installation_origin_offset = 0;
            double installation_peak = 0, installation_working_width = 0;
            std::optional<PlaneVector> vehicle_contact_point = std::nullopt;
            GuardrailTermination termination = GuardrailTermination::unspecified;
            double edge_spring_loss = 0;
            double tangent_impulse = 0;
        };
        std::size_t side;
        PlaneVector origin, outward;
        double working_width;
        double adjacent_stiffness = 0;
        std::vector<GuardrailFollower> followers;
        std::size_t linked_count = 0;
        bool connection_lost = false;
        double motion_per_compression = 1;
        std::vector<FailureLimit> failures;
        std::optional<double> failure_age;
        std::optional<DynamicPulse> dynamic = std::nullopt;
    };
    struct CoupledContact {
        double compression = 0, peak = 0, residual = 0;
        double impulse = 0, work = 0;
        bool released = false;
        std::array<double, 3> spatial_impulse{};
        std::array<double, 3> tangent_impulse{};
        double tangent_work = 0;
    };
    struct CampbellFace {
        PlaneVector local_tangent;
        double right, left, lower, upper;
    };
    struct ReleasedPoleContact {
        Pair pair;
        std::array<std::u16string, 2> ids;
        SweepResult hit;
        ReleasedPoleContactSpec spec;
        Material material;
        std::size_t pole_side;
        ReleasedPoleContactState state;
        double closing, relative;
        double tangent_impulse = 0, dissipated = 0;
        std::array<double, 2> plastic_normal_depth{};
        // Height-banded crush only: recession of the plane this contact has pushed into each end, once started.
        std::array<std::optional<double>, 2> face_plane{};
        std::optional<std::size_t> pole_piece = std::nullopt;
        bool integrate_release_remainder = false;
    };
    struct ActiveCampbell {
        struct PoleCompression {
            std::size_t side;
            double end_age;
            double stiffness;
            Material material;
            bool fractures;
            std::optional<ContactBody> spatial_response = std::nullopt;
            bool shared = false;
            std::optional<ContactBody> hitch_response = std::nullopt;
        };
        Pair pair;
        std::array<std::u16string, 2> ids;
        SweepResult hit;
        CampbellContact pulse;
        double mass, closing, relative;
        std::array<double, 2> arms;
        double age = 0;
        std::optional<GuardrailContact> rail;
        std::optional<CoupledContact> coupled;
        std::array<double, 2> face_alignment{};
        std::array<double, 2> permanent_shortening{};
        std::optional<PoleCompression> pole_compression = std::nullopt;
        std::optional<CampbellMaterial> width_scaled_material = std::nullopt;
        LongitudinalCrush::LateralSpans initial_contact_spans{};
        std::array<std::optional<std::array<double, 2>>, 2> initial_contact_heights{};
        struct CrushPatch {
            LongitudinalCrush::LateralSpans lateral, height;
            double shortening;
            double distance(const CrushPatch& other) const noexcept;
        };
        std::vector<CrushPatch> crush_path{};
        std::array<std::optional<CampbellFace>, 2> profiled_faces{};
        std::optional<SpatialContactFace> spatial_face = std::nullopt;
        std::size_t spatial_face_owner = 0;
        bool spatial_dynamics = false;
        bool articulated = false;

        bool has_profiled_face() const noexcept { return profiled_faces[0] || profiled_faces[1] || spatial_face; }
        Pair pole_and_vehicle() const noexcept {
            return pole_compression->side == 0 ? pair : Pair{pair.second, pair.first};
        }

        bool involves(std::size_t index) const;
        double release_age() const noexcept {
            if (pole_compression) return pole_compression->end_age;
            return rail ? rail->failure_age.value_or(pulse.duration()) : pulse.duration();
        }
        CompliantContactSample sample(double time) const noexcept {
            if (pole_compression && !pole_compression->fractures) {
                return sample_compliant_contact(mass, closing, pole_compression->stiffness, pole_compression->material.restitution, time);
            }
            return pulse.at(time);
        }
        double normal_work(double time) const noexcept {
            const double remaining = sample(time).closing;
            return std::max(0.0, (0.5 * mass * (closing - remaining)) * (closing + remaining));
        }
    };

    using Balance = std::array<double, 5>;
    Balance measure(const Body& body) const;
    void exchange(int kind, const Balance& before, const Balance& after);
    void impact_damage(ContactRow& row, Pair pair, const SweepResult& hit, double energy, double impulse, bool sustained);
    std::optional<double> project_profiled_overlap(Pair pair, bool profiled = false);
    void structural_damage(std::size_t index, int zone, double lx, double ly, double width, double energy, double time);
    void detach_wheel(std::size_t index, unsigned wheel, double time);
    std::optional<std::array<double, wheel_split_size>> guardrail_wheel_split(const Body& body, unsigned wheel) const noexcept;
    void separate_guardrail_wheel(std::size_t index, unsigned wheel, double time, double remaining_step = 0);
    void publish_detached_wheel(std::size_t index, unsigned wheel, double time, double mass,
        Body loose, const Balance& prior, bool guardrail_release = false);
    int contact_kind(Pair pair, PlaneVector normal) const;
    void advance_dynamics(double dt, bool tyres, bool wreck_planar_speed, double wreck_brake);
    void kick_roll_hitches(double dt);
    void kick_hitch_yaw_cushions(double dt);
    double hitch_yaw_cushion_energy(const Articulation& joint) const;
    double tractor_road_bank(const Articulation& joint) const noexcept;
    PinJoint hitch(const Articulation& joint) const;
    double articulation_angle(const Articulation& joint) const;
    double next_articulation_stop() const;
    void advance_trailer_tyres(double dt);
    void project_articulations(bool prepare_contact = false);
    void initialize_articulation_road(Articulation& joint, const ArticulationRoadPlane& plane);
    void align_articulation_road(Articulation& joint);
    void align_articulation_road_strip(Articulation& joint);
    std::array<TrailerTandemAxleMotion, 2> tandem_axle_motion(const Articulation& joint, const SweepBody& trailer) const noexcept;
    static bool has_tyre_step_edges(const Articulation& joint) noexcept;
    std::array<TrailerAxleGeometry, 2> tandem_unsprung_geometry(const Articulation& joint, const SweepBody& trailer,
        bool include_edges = true) const noexcept;
    double kick_unsprung_tandem(const Articulation& joint, const SweepBody& trailer, double dt, std::array<double, 2>& wheel_loads);
    double refresh_tandem_pin(const Articulation& joint, const SweepBody& tractor, const SweepBody& trailer);
    void advance_sprung_tandem(const Articulation& joint, double dt);
    std::size_t articulation_road_constraints(Articulation& joint, std::size_t road, std::array<GroupContact, 4>& contacts);
    void record_road_contact(const GroupContact& contact, double time, bool step_face = false);
    std::vector<RoadStepHit> sweep_road_steps(double horizon) const;
    void project_road_step_overlaps(const Articulation& joint);
    void solve_articulation_road(double time, bool defer_involved = false);
    void solve_sprung_chassis_road(double time, bool defer_involved = false);
    std::size_t begin_substep(double dt);
    std::size_t rebuild_candidates();
    const std::vector<double>& advance_substep();
    const std::vector<double>& sustained_contacts();
    void move(double dt, bool prepare_contact = false);
    void sweep_pair(std::size_t index);
    static bool refine_spatial_contact(const Body& a, const Body& b, SweepResult& hit, const ArticulationCab* cab = nullptr) noexcept;
    ArticulationContactGeometry articulation_geometry(const Articulation& joint) const;
    bool articulation_overlap(const Articulation& joint, SweepResult& hit, double tolerance = 0) const;
    void separate_articulation(Articulation& joint);
    void separate_spatial_contacts();
    void project_spatial_overlap(Pair pair, SweepResult hit, std::optional<std::size_t> fixed_piece = std::nullopt);
    bool solve_group(const std::vector<RoadStepHit>& steps = {});
    double release_support(Pair pair, const SweepResult& hit, Material material, ContactResult& result);
    static void activate_breakaway(Body& pole, double time);
    std::optional<std::size_t> damageable_breakaway_support(Pair pair) const;
    static double consume_breakaway_damage(BreakawaySupport& support, double dissipated_normal_work);
    double damage_breakaway_support(Pair pair, const SweepResult& hit, const ContactResult& result);
    struct BreakawayPreload { double impulse = 0, work = 0, fracture = 0, closing = 0; };
    bool preload_breakaway_group(std::vector<BreakawayPreload>& preloads);
    std::vector<double> damage_breakaway_group(const std::vector<BreakawayPreload>& preloads);
    ContactResult solve_pole_contact(Pair pair, ContactBody first, ContactBody second, const SweepResult& hit, Material material);
    bool start_campbell(Pair pair, const SweepResult& hit, double relative, bool coupled = false);
    bool start_breakaway_compression(Pair pair, const SweepResult& hit, double relative, Material material, bool shared = false);
    bool start_subsequent_pole_contact(Pair pair, const SweepResult& hit, Material material);
    void begin_released_pole_contact(Pair pair, std::size_t pole_side, const SweepResult& hit, double relative,
        Material material, const ReleasedPoleContactSpec& spec, double start_time, double closing);
    bool start_shared_pole_compression();
    std::optional<std::size_t> pole_compression_joint(const ActiveCampbell& contact) const;
    std::optional<PinJoint> pole_compression_pin(std::size_t body, std::size_t local_body, std::size_t local_mate) const;
    std::map<std::size_t, std::vector<std::size_t>> shared_pole_contacts() const;
    double next_shared_pole_release(double horizon) const;
    void finish_shared_poles(double offset);
    void advance_spatial_pole_compression(const ActiveCampbell& contact, double drift, double impulse);
    void restore_spatial_pole_clearance(const ActiveCampbell& contact);
    bool retains_spatial_pole_piece(const ActiveCampbell& contact) const;
    void release_spatial_poles(const std::vector<const ActiveCampbell*>& contacts, double offset);
    void advance_released_pole_contacts(double dt, std::optional<std::size_t> first_new = std::nullopt);
    void finish_coupled_poles(const std::vector<ActiveCampbell*>& contacts, double offset, double remaining);
    void finish_breakaway_compression(const ActiveCampbell& contact, const SweepResult& hit, double offset);
    std::array<double, 2> finish_anchored_pole_friction(const ActiveCampbell& contact, const SweepResult& hit, double normal_impulse);
    bool collect_guardrail_support(std::size_t index, GuardrailContact& rail) const;
    bool start_dynamic_guardrail(Pair pair, const SweepResult& hit, double relative, std::size_t side);
    bool solve_wheel_guardrail_beam(Pair pair, const SweepResult& hit, bool project_overlap = false);
    struct GuardrailLoad {
        std::size_t first, second;
        double fraction, slope;
        bool outside;
    };
    GuardrailLoad moving_guardrail_load(const DynamicGuardrailRun& run, PlaneVector point,
        double prediction_time = 0, double surface_side = 0) const;
    std::optional<PlaneVector> moving_guardrail_witness(const DynamicGuardrailRun& run, SweepBody vehicle, PlaneVector previous,
        double side, double height, double prediction_time) const;
    bool advance_dynamic_guardrails(double dt, bool preview = false);
    double next_dynamic_guardrail_failure(double horizon);
    bool release_unsupported_guardrail(std::size_t index, double time);
    bool release_guardrail_section(std::size_t index, double time, std::optional<std::size_t> span_root);
    std::vector<std::vector<std::size_t>> unsupported_guardrail_spans(const DynamicGuardrailRun& run) const;
    void release_guardrail_span(const std::vector<std::size_t>& sections, double time);
    double bind_guardrail_span(const std::vector<std::size_t>& sections, std::vector<GuardrailProfile> profiles, bool isolated_section = false);
    void bind_flexible_guardrail_span(const std::vector<std::size_t>& sections, std::vector<GuardrailProfile> profiles,
        ReleasedGuardrailBending bending, std::shared_ptr<const WheelRoadSurface> road = nullptr);
    const ReleasedGuardrailSpan* flexible_guardrail_span(std::size_t section) const;
    PinJoint guardrail_span_pin(const ReleasedGuardrailSpan& span, std::size_t seam) const;
    std::array<std::array<double, 3>, 2> spatial_guardrail_anchors(const ReleasedGuardrailSpan& span, std::size_t seam) const;
    SpatialPinJoint spatial_guardrail_pin(const ReleasedGuardrailSpan& span, std::size_t seam);
    void project_spatial_guardrail_span(ReleasedGuardrailSpan& span, bool position);
    void advance_spatial_guardrail_span(std::size_t span, double dt);
    void refresh_flexible_guardrail_span(ReleasedGuardrailSpan& span);
    void project_flexible_guardrail_span(ReleasedGuardrailSpan& span, bool position);
    std::vector<std::size_t> fracture_flexible_guardrail_span(std::size_t span, double time);
    void advance_flexible_guardrail_spans(double dt);
    bool is_guardrail_span_follower(std::size_t section) const;
    void write_guardrail_span_section(std::size_t section, double* state) const;
    const GuardrailProfile* detached_guardrail_profile(std::size_t section) const;
    std::size_t guardrail_witness_section(std::size_t index, std::array<double, 3> point) const;
    double fold_released_guardrails(Pair pair, const SweepResult& hit, double work);
    void rebuild_dynamic_guardrail_runs();
    void add_guardrail_post_limit(const Body& section, double ratio, GuardrailContact& rail) const;
    void update_guardrail_profiles();
    void update_guardrail_profile(std::size_t index);
    void fail_guardrail_supports(const std::vector<GuardrailContact::FailureLimit>& failures, double time);
    std::optional<GuardrailPostImpact> next_guardrail_post_impact(double horizon) const;
    void solve_guardrail_post_impact(const GuardrailPostImpact& impact);
    bool start_guardrail_post_contact(const GuardrailPostImpact& impact, const GuardrailPostCollider& post);
    void advance_guardrail_post_contacts(double dt);
    void update_attached_post_motion(std::size_t index);
    void mark_guardrail_post_crack(std::size_t index, GuardrailPostAxis axis, const GuardrailDynamicStep::PostCrack& crack,
        double start_time, const std::array<double, 3>& position);
    static void refresh_guardrail_chassis_hull(Body& vehicle);
    static void initialize_guardrail_wheel_spin(Body& body);
    static SpatialContactShape sprung_guardrail_chassis(const Body& vehicle);
    static ContactBody sprung_chassis_contact(const Body& vehicle, double pose_offset = 0) noexcept;
    void apply_sprung_chassis_contact(Body& vehicle, const ContactBody& solved);
    bool guardrail_beam_pair(const Body& beam, const Body& vehicle) const noexcept;
    SpatialContactShape supported_guardrail_beam(const Body& beam, PlaneVector at, SpatialHullPieces& pieces) const;
    std::optional<GuardrailSuspensionGeometry::TreadPatch> guardrail_tread_patch(const Body& vehicle,
        const SpatialContactShape& wheel, double maximum_compression) const;
    static SpatialContactShape guardrail_beam_vehicle_part(const Body& vehicle, unsigned part, bool solid_tread = false);
    std::optional<GuardrailPostImpact> next_guardrail_beam_impact(double horizon, bool overlap = false) const;
    void solve_guardrail_beam_impact(const GuardrailPostImpact& impact, bool overlap = false);
    void solve_released_wheel_beam(const GuardrailPostImpact& impact, bool separate);
    std::pair<std::optional<std::size_t>, double> guardrail_neighbor_weight(const Body& section, PlaneVector point) const;
    double guardrail_contact_participation(const Body& section, const GuardrailContact& rail, PlaneVector point) const;
    bool start_coupled_group();
    bool interrupt_campbell_group();
    void advance_campbell(double dt);
    ContactBody campbell_contact_body(std::size_t index, double pose_offset = 0) const;
    std::optional<SpatialFaceGeometry> campbell_spatial_geometry(const ActiveCampbell& contact, double pose_offset = 0) const;
    void advance_coupled(double dt);
    void project_coupled_release();
    void mark_coupled_component(std::vector<unsigned char>& selected) const;
    void interrupt_campbell(Pair pair, double offset);
    void finish_campbell(ActiveCampbell& contact, double offset, bool interrupted);
    void sample_crush_path(ActiveCampbell& contact, double shortening, double compression, double pose_offset) const;
    void commit_permanent_crush(ActiveCampbell& contact);
    double next_campbell_release() const;
    static std::optional<CampbellFace> find_campbell_face(const SweepBody& body, const SweepBody& other,
        const SweepResult& hit, PlaneVector outward);
    bool tracks_campbell_face(const ActiveCampbell& contact) const noexcept;
    bool retains_campbell_faces(const ActiveCampbell& contact, double time = 0) const;
    bool shares_campbell_body(Pair pair) const;
    bool is_campbell_pair(Pair pair, std::optional<std::size_t> fixed_piece = std::nullopt) const;
    void reindex_campbell_contacts(const std::vector<std::u16string>& ids);
    void start_rider(Body& bike, const Body& other, PlaneVector toward, double closing, PlaneVector before, PlaneVector after);
    void start_ragdoll(Pair pair, PlaneVector normal, double closing, PlaneVector first, PlaneVector second);
    void separate();
    void sustain(Pair pair, const SweepResult& hit, double jn, double jt, double energy,
        std::optional<HorizontalContactWork> horizontal_work = std::nullopt);
    struct BreakawayTiming {
        double offset, duration;
        std::optional<double> peak_compression = std::nullopt;
        bool interrupted = false;
        std::optional<double> last_load_time_s = std::nullopt;
        std::array<double, 2> permanent_shortening{};
        double residual_compression = 0;
        bool subsequent_pole_impact = false;
    };
    void record(Pair pair, const SweepResult& hit, double jn, double jt, double closing, double energy, double relative,
        double release_work = 0, double support_damage_work = 0, std::optional<HorizontalContactWork> horizontal_work = std::nullopt,
        std::optional<BreakawayTiming> breakaway_timing = std::nullopt, double normal_energy = 0);
    Material material_for(Pair pair) const;
    Pair ordered(Pair pair) const;

    std::vector<Body> bodies_;
    std::vector<Articulation> articulations_;
    std::vector<RoadImpact> road_impacts_;
    std::optional<CampbellMaterial> campbell_material_;
    std::optional<CampbellWidthScaling> campbell_width_scaling_;
    double campbell_friction_ = 0;
    bool coupled_campbell_ = false, rebuild_after_move_ = false;
    std::vector<GuardrailJointFailure> guardrail_joint_failures_;
    std::vector<GuardrailPanelFoldEvent> guardrail_panel_folds_;
    std::vector<GuardrailPostFailure> guardrail_post_failures_;
    std::vector<GuardrailPostCrack> guardrail_post_cracks_;
    std::vector<GuardrailPostCollider> guardrail_post_colliders_;
    std::vector<ActiveGuardrailPostContact> guardrail_post_contacts_;
    std::vector<ReleasedPoleContact> released_pole_contacts_;
    std::vector<std::pair<Pair, unsigned>> resolved_guardrail_post_impacts_;
    std::vector<std::pair<Pair, unsigned>> resolved_guardrail_beam_impacts_;
    std::vector<GuardrailRelease> guardrail_releases_;
    std::vector<GuardrailSpanRelease> guardrail_span_releases_;
    std::vector<ReleasedGuardrailSpan> released_guardrail_spans_;
    std::vector<DynamicGuardrailRun> dynamic_guardrail_runs_;
    std::vector<Pair> guardrail_rigid_handoffs_;
    bool permanent_campbell_crush_ = false;
    bool localized_campbell_crush_ = false;
    bool height_local_campbell_crush_ = false;
    bool moving_campbell_crush_ = false;
    bool profiled_campbell_faces_ = false;
    std::map<std::u16string, std::array<double, 2>> permanent_crush_face_stiffness_;
    std::vector<ActiveCampbell> campbell_contacts_;
    std::unique_ptr<PedestrianImpact> pedestrian_impact_;
    Material material_{};
    bool accounting_ = false, damage_enabled_ = false, deform_ = true, detach_ = true;
    double time_ = 0, origin_x_ = 0, origin_y_ = 0, clock_origin_ = 0;
    std::vector<double> changes_, step_output_;
    std::array<Balance, 4> exchanges_{};
    std::array<bool, 4> exchanged_{};
    std::vector<double> due_faults_;
    std::map<Pair, Material> materials_;
    std::map<Pair, Sustained> sustained_;
    std::vector<double> broad_phase_rows_;
    BroadPhaseScratch broad_phase_;
    std::vector<Candidate> candidates_;
    std::vector<Hit> hits_, group_;
    std::vector<unsigned char> involved_;
    std::vector<ContactBody> contact_bodies_;
    std::vector<GroupContact> constraints_;
    std::vector<PinJoint> contact_pins_;
    std::vector<double> relative_;
    std::vector<double> output_;
    double dt_ = 0;
    double elapsed_ = 0;
    int iterations_ = 0;
    bool resweep_ = false;
    bool finished_ = true;
};

}  // namespace junction
