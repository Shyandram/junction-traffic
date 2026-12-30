#pragma once

#include "trailer_roll.h"

#include <vector>

namespace junction {

struct ArticulationRoadPlane {
    std::array<double, 3> origin;
    PlaneVector gradient{};
    bool from_boundaries = false;

    double height(double x, double y) const noexcept {
        return origin[2] + gradient.x * (x - origin[0]) + gradient.y * (y - origin[1]);
    }
};

struct ArticulationRoadSupport {
    double height;
    PlaneVector gradient;
    double yaw_arm;
};

struct ArticulationRoadStrip {
    std::array<double, 2> origin;
    PlaneVector forward;
    double bank = 0;
    bool from_boundaries = false;
    // Station (horizontal metres from origin) and deck elevation at each grade break.
    std::vector<std::array<double, 2>> stations;
    // A repeated interior station describes a vertical face spanning this lane.
    double step_half_width = 0;
    struct StepExtent { std::size_t span; double right, left; };
    std::vector<StepExtent> step_extents{};

    bool vertical_span(std::size_t span) const noexcept { return stations[span][0] == stations[span + 1][0]; }
    std::array<double, 2> step_bounds(std::size_t span) const noexcept;
    double station(double x, double y) const noexcept;
    std::size_t span_at(double station) const noexcept;
    std::size_t motion_span_at(double station, double station_speed) const noexcept;
    ArticulationRoadPlane plane(std::size_t span) const noexcept;
    ArticulationRoadPlane plane_at(double x, double y) const noexcept { return plane(span_at(station(x, y))); }
    // The arm and extra speed are in world axes. Include extra speed when selecting the span the reference is entering.
    ArticulationRoadSupport support(const SweepBody& body, PlaneVector arm, PlaneVector extra_speed = {}) const noexcept;
};

struct TrailerRoadChord {
    ArticulationRoadSupport axle;
    TrailerRoadPitch pitch;
};

struct TrailerUnsprungSpec {
    double mass_per_axle, tyre_stiffness, tyre_damping;
    double tyre_radius = 0;
    double roll_inertia = 0;
    bool valid(double axle_group_load) const noexcept;
};

struct AxleRollMotion {
    double angle, rate;
};

struct TrailerTandemDynamics {
    double axle_damping, pitch_inertia;
    std::optional<TrailerUnsprungSpec> unsprung = std::nullopt;
};

struct TrailerTandemSpec {
    double spacing, axle_stiffness;
    std::optional<TrailerTandemDynamics> dynamics = std::nullopt;
};

struct TrailerTandemAxle {
    double station = 0, road_height = 0, suspension_offset = 0, load_fraction = 0;
    struct Wheelset {
        double elevation = 0, rate = 0;
        std::array<double, 2> loads{};
        double suspension_force = 0;
        std::array<double, 2> tread_offsets{};
        struct EdgeReaction {
            std::array<double, 3> point, normal;
            double force;
        };
        std::array<std::optional<EdgeReaction>, 2> edge_reactions{};
        double loaded_radius = 0;
        std::optional<AxleRollMotion> roll = std::nullopt;
    };
    std::optional<Wheelset> wheelset = std::nullopt;
};
using TrailerTandemState = std::array<TrailerTandemAxle, 2>;

struct TrailerTandemChord {
    TrailerRoadChord support;
    TrailerTandemState axles;
};

// The two lateral support offsets are the tyre pair during suspension or the same outside tyre during lift.
TrailerRoadChord trailer_road_chord(const ArticulationRoadStrip& road, const SweepBody& trailer, double axle,
    double hitch, std::array<double, 2> support_offsets) noexcept;
TrailerTandemChord trailer_tandem_road_chord(const ArticulationRoadStrip& road, const SweepBody& trailer, double axle,
    double hitch, std::array<double, 2> support_offsets, const TrailerTandemSpec& tandem, double axle_load) noexcept;

struct TrailerTandemAxleMotion {
    TrailerTandemAxle axle;
    double compression, relative_speed, pitch_arm, normal;
};
TrailerTandemAxleMotion trailer_tandem_axle_motion(const ArticulationRoadStrip& road, const SweepBody& trailer,
    const TrailerRoadPitch& pitch, const TrailerRollState& roll, double station, const TrailerTandemSpec& tandem,
    double nominal_axle_group_load) noexcept;

struct TrailerAxleGeometry {
    double pitch_arm, mount_height, mount_rate;
    struct Edge {
        std::array<double, 3> point, normal, hub_velocity;
        PlaneVector yaw_arm;
        double compression;
        std::array<double, 3> roll_arm{};

        double load(const TrailerUnsprungSpec& spec, double axle_rate, PlaneVector velocity_change = {}, double yaw_change = 0,
            double roll_change = 0) const noexcept;
    };
    struct Wheel {
        double road_height, road_rate, height_offset, offset_rate;
        PlaneVector road_gradient{};
        double road_yaw_arm = 0;
        std::optional<Edge> edge = std::nullopt;
        double roll_arm = 0, compression_roll_arm = 0;
    };
    std::array<Wheel, 2> wheels;

    std::array<double, 2> tyre_loads(double elevation, double rate, const TrailerUnsprungSpec& spec,
        double axle_group_load, PlaneVector velocity_change = {}, double yaw_change = 0, double roll_change = 0) const noexcept;
    std::array<double, 2> tread_offsets(double elevation, const TrailerUnsprungSpec& spec, double axle_group_load) const noexcept;
};
struct TrailerTyreEdges {
    const std::vector<std::size_t>& spans;
    double radius, loaded_radius, axle_elevation;
};
TrailerAxleGeometry trailer_unsprung_axle_geometry(const ArticulationRoadStrip& road, const SweepBody& trailer,
    const TrailerRoadPitch& pitch, const TrailerRollState& roll, double station,
    std::optional<TrailerTyreEdges> edges = std::nullopt, std::optional<AxleRollMotion> axle_roll = std::nullopt) noexcept;

struct RoadContactLoad {
    std::array<double, 3> point{};
    double normal_impulse = 0, tangent_impulse = 0, energy = 0, impact_energy = 0;
};

struct SpatialFrontHull {
    std::vector<std::array<double, 3>> points;
    std::vector<std::array<double, 3>> face_normals;
    std::vector<std::array<double, 3>> edge_directions;
};

struct SpatialHullPiece {
    SpatialFrontHull hull;
    std::array<bool, 2> lateral_seams{};
    std::array<bool, 2> vertical_seams{};
};
using SpatialHullPieces = std::vector<SpatialHullPiece>;

SpatialFrontHull make_spatial_front(const SweepBody& body, std::size_t declared_bands);
SpatialFrontHull make_spatial_hull(const std::vector<std::array<double, 3>>& samples);
SpatialHullPieces make_spatial_crush(const SweepBody& body, const LongitudinalCrush& crush,
    const FrontPlanform* front = nullptr, const std::vector<FrontPlanformBand>* bands = nullptr);
SpatialFrontHull make_sprung_chassis_hull(double front, double rear, double width, double height,
    std::array<double, 2> clearances);
SpatialHullPieces make_profiled_sprung_chassis(const SweepBody& body, const SpatialFrontHull* loft,
    const SpatialHullPieces* localized, double floor_at_origin, double floor_grade);

struct SprungChassisPose {
    double pitch, roll, pitch_rate, roll_rate;
    double axis_height, collision_floor, longitudinal_center;
    double heave = 0, heave_rate = 0;
    PlaneVector mass_center{};
};

// Pitch in this geometry is positive nose-up. Roll is about the pitched forward axis.
std::array<std::array<double, 3>, 3> sprung_chassis_axes(double yaw, double pitch, double roll) noexcept;

struct SpatialTiltPivot {
    std::array<double, 3> position;
    PlaneVector lean, lean_rate;

    std::array<std::array<double, 3>, 3> axes(double yaw, double time = 0) const noexcept;
    std::array<double, 3> angular_velocity(double time = 0) const noexcept;
    std::array<double, 3> velocity_at(const std::array<double, 3>& point) const noexcept;
};

struct SpatialContactShape {
    SweepBody body;
    std::optional<TractorSuspensionState> pitch = std::nullopt;
    std::optional<TrailerRollState> roll = std::nullopt;
    const ArticulationCab* cab = nullptr;
    std::optional<TrailerRoadPitch> trailer_pitch = std::nullopt;
    const SpatialFrontHull* front_hull = nullptr;
    std::optional<SprungChassisPose> sprung_chassis = std::nullopt;
    const SpatialHullPieces* crush_pieces = nullptr;
    const PoleFall* free_body = nullptr;
    bool fixed_pose = false;
    std::optional<SpatialTiltPivot> tilt_pivot = std::nullopt;
};

struct SpatialContactFace {
    std::array<double, 3> normal, across, along;
    double plane;
    std::vector<std::vector<std::array<double, 3>>> patches;
    std::vector<std::array<double, 3>> incident_feature;
    std::array<double, 3> incident_witness;
};

struct SpatialFaceGeometry {
    std::array<double, 3> normal, point;
    double gap;
};

std::optional<SpatialContactFace> spatial_contact_face(const SpatialContactShape& owner, const SpatialContactShape& incident,
    std::array<double, 3> outward, std::array<double, 3> witness);
bool retains_spatial_contact_face(const SpatialContactFace& face, const SpatialContactShape& owner,
    const SpatialContactShape& incident, double time);
std::optional<SpatialFaceGeometry> spatial_face_geometry(const SpatialContactFace& face, const SpatialContactShape& owner,
    const SpatialContactShape& incident, double time = 0);
std::optional<std::array<double, 3>> spatial_contact_local_point(const SpatialContactShape& shape,
    std::array<double, 3> world_point);
// Bounds, as {minimum, maximum} per axis in the frame of `frame`, of the part of each convex piece of `other`
// that lies between the two heights of that frame. Pieces outside the slab are left out. A selected piece
// index restricts the result to that piece.
std::vector<std::array<std::array<double, 2>, 3>> spatial_piece_bounds(const SpatialContactShape& frame,
    const SpatialContactShape& other, std::array<double, 2> heights, std::optional<std::size_t> selected = std::nullopt);
struct SpatialFaceFootprint {
    std::array<std::array<double, 2>, 2> lateral, height;
};
SpatialFaceFootprint spatial_face_footprint(const SpatialContactFace& face, const SpatialContactShape& owner,
    const SpatialContactShape& incident, double time = 0);

struct ArticulationContactGeometry {
    SweepBody tractor, trailer;
    TractorSuspensionState pitch;
    TrailerRollState roll;
    ArticulationCab cab;
    std::optional<TrailerRoadPitch> trailer_pitch = std::nullopt;
};

bool sweep_articulation_contact(const ArticulationContactGeometry& geometry, double horizon, SweepResult& hit);
bool overlap_articulation_contact(const ArticulationContactGeometry& geometry, SweepResult& hit, double tolerance = 0);
bool sweep_spatial_boxes(const SpatialContactShape& first, const SpatialContactShape& second, double horizon, SweepResult& hit,
    std::optional<std::size_t> fixed_piece = std::nullopt);
bool overlap_spatial_boxes(const SpatialContactShape& first, const SpatialContactShape& second, SweepResult& hit, double tolerance = 0,
    std::optional<std::size_t> fixed_piece = std::nullopt);
bool sweep_articulation_step_face(const SpatialContactShape& shape, const ArticulationRoadStrip& road, std::size_t span,
    double horizon, SweepResult& hit, bool allow_edge = false);
bool overlap_articulation_step_face(const SpatialContactShape& shape, const ArticulationRoadStrip& road, std::size_t span,
    SweepResult& hit, double tolerance = 0, bool allow_edge = false);
SweepBody spatial_box_footprint(const SpatialContactShape& shape, double lower, double upper, double time = 0);
std::optional<std::array<double, 2>> spatial_box_heights_at(const SpatialContactShape& shape, double x, double y, double time,
    double lower, double upper);
std::size_t sprung_chassis_flat_road_contacts(const SpatialContactShape& shape, double road_z, std::array<SweepResult, 8>& hits);
// A flat tractor can bear weight at both ends. A rocking trailer bears on a longitudinal edge.
std::size_t spatial_box_road_contacts(const SpatialContactShape& shape, const ArticulationRoadPlane& road, std::array<SweepResult, 2>& hits);
// A signed witness is also useful while finding the first constrained roll angle.
std::optional<SweepResult> spatial_box_road_witness(const SpatialContactShape& shape, const ArticulationRoadStrip& road);
std::size_t spatial_box_road_contacts(const SpatialContactShape& shape, const ArticulationRoadStrip& road, std::array<SweepResult, 2>& hits);

}  // namespace junction
