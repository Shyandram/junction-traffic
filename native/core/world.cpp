#include "world.h"

#include "articulation_contact.h"
#include "body.h"
#include "components.h"
#include "spatial_vector.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <stdexcept>

namespace junction {
namespace {

constexpr double simultaneous = 2e-4;
constexpr int max_toi = 32;
constexpr double cell_size = 12;
constexpr double hitch_angle_tolerance = 1e-8;
constexpr double hitch_rate_tolerance = 1e-9;
constexpr int pedestrian = 5, motorcycle = 6, bicycle = 7;

spatial::Vector yaw_vector(double yaw, spatial::Vector local) {
    const double c = std::cos(yaw), s = std::sin(yaw);
    return {c * local[0] - s * local[1], s * local[0] + c * local[1], local[2]};
}

double hitch_angle_slop(double limit) {
    return std::min(hitch_angle_tolerance, limit * 0.01);
}

double rider_draw(std::uint32_t& state) {
    // Mulberry32, with an independent stream for each motorcycle crash.
    std::uint32_t draw = (state += 0x6d2b79f5U);
    draw = (draw ^ (draw >> 15)) * (draw | 1);
    draw ^= draw + (draw ^ (draw >> 7)) * (draw | 61);
    return (draw ^ (draw >> 14)) / 4294967296.0;
}

std::array<double, 2> tandem_tyre_impulses(std::array<double, 2> slip, std::array<double, 2> limit,
    std::array<double, 2> station, double lateral_mobility, double inverse_yaw_inertia) {
    const double first = lateral_mobility + station[0] * station[0] * inverse_yaw_inertia;
    const double second = lateral_mobility + station[1] * station[1] * inverse_yaw_inertia;
    const double shared = lateral_mobility + station[0] * station[1] * inverse_yaw_inertia;
    const double separation = station[0] - station[1];
    const double determinant = lateral_mobility * inverse_yaw_inertia * separation * separation;
    std::array<double, 2> result{};
    double work = 0;
    const auto consider = [&](double a, double b) {
        const double change = slip[0] * a + slip[1] * b + (first * a * a + 2 * shared * a * b + second * b * b) / 2;
        if (change < work) {
            work = change;
            result = {a, b};
        }
    };
    if (determinant > 0) {
        const double a = (shared * slip[1] - second * slip[0]) / determinant;
        const double b = (shared * slip[0] - first * slip[1]) / determinant;
        if (std::abs(a) <= limit[0] && std::abs(b) <= limit[1]) consider(a, b);
    }
    for (double sign : {-1.0, 1.0}) {
        const double a = sign * limit[0], b = sign * limit[1];
        consider(a, std::clamp(-(slip[1] + shared * a) / second, -limit[1], limit[1]));
        consider(std::clamp(-(slip[0] + shared * b) / first, -limit[0], limit[0]), b);
    }
    return result;
}

}  // namespace

SweepBody PhysicsWorld::Body::upright_sweep() const noexcept {
    const auto& s = state;
    const bool shortened = crush.applied();
    const auto offset = mass_center.x == 0 && mass_center.y == 0
        ? spatial::Vector{} : yaw_vector(s[Yaw], {mass_center.x, mass_center.y, 0});
    const double x = s[X] - offset[0], y = s[Y] - offset[1];
    const double vx = s[VX] + s[YawRate] * offset[1], vy = s[VY] - s[YawRate] * offset[0];
    if (curved_front) {
        return {x, y, s[Z], s[Yaw], vx, vy, s[VZ], s[YawRate], shell_length(), s[Width], s[Height],
            false, curved_front->outline.data(), curved_front->outline.size() / 2,
            curved_front->sweep_bands.empty() ? nullptr : &curved_front->sweep_bands};
    }
    return {x, y, s[Z], s[Yaw], vx, vy, s[VZ], s[YawRate], s[Length], s[Width], s[Height],
        shortened || s[Convex] != 0, shortened ? crush_outline.data() : nullptr, shortened ? 4U : 0U,
        localized_crush_bands.empty() ? nullptr : &localized_crush_bands,
        s[Static] && support ? support->tip_diameter.value_or(0) : 0};
}

bool PhysicsWorld::Body::has_spatial_roll() const noexcept {
    return trailer_roll && trailer_roll->spec().collision_floor.has_value();
}

bool PhysicsWorld::Body::has_spatial_pitch() const noexcept {
    return vertical_hitch && vertical_hitch->state.collision_floor.has_value();
}

bool PhysicsWorld::Body::supports_spatial_box() const noexcept {
    if (guardrail_roll || released_wheel || has_spatial_pole() || has_anchored_spatial_pole()) return true;
    return !spatial_box_excluded && shape.empty() && (!curved_front || requests_spatial_front() || has_profiled_sprung_chassis()) && !pole && !support &&
        !guardrail && !guardrail_curve && !guardrail_released && !ragdoll && !rider &&
        effect_kind < pedestrian && !(damage && damage->pedestrian) && (state[Convex] == 0 || crush.applied());
}

bool PhysicsWorld::Body::requests_spatial_front() const noexcept {
    return front_hull() || (!localized_spatial_crush.empty() &&
        (curved_front ? curved_front->use_spatial_hull : !crush.height_layers.empty()));
}

const SpatialFrontHull* PhysicsWorld::Body::front_hull() const noexcept {
    return curved_front && !curved_front->hull.points.empty() ? &curved_front->hull : nullptr;
}

SpatialContactShape PhysicsWorld::Body::spatial_box() const {
    if (released_wheel) return released_wheel->shape();
    if (has_spatial_pole()) return pole->spatial_shape();
    if (has_anchored_spatial_pole()) {
        auto shape = anchored_pole->spatial_shape();
        shape.fixed_pose = true;
        return shape;
    }
    if (guardrail_roll) {
        auto bounds = upright_sweep();
        bounds.length = 2 * guardrail_roll->radius;
        return {bounds, {}, {}, nullptr, {}, nullptr, {}, guardrail_roll->hulls.get(), &guardrail_roll->motion};
    }
    if (has_profiled_sprung_chassis()) return sprung_guardrail_chassis(*this);
    return {upright_sweep(), has_spatial_pitch() ? std::optional{vertical_hitch->state} : std::nullopt,
        has_spatial_roll() ? std::optional{trailer_roll->state()} : std::nullopt, nullptr, trailer_road_pitch, front_hull(),
        std::nullopt, localized_spatial_crush.empty() ? nullptr : &localized_spatial_crush};
}

void PhysicsWorld::exclude_spatial_box(std::size_t index) {
    bodies_[index].spatial_box_excluded = true;
}

SweepBody PhysicsWorld::Body::sweep(const ArticulationCab* cab) const noexcept {
    if (released_wheel) return released_wheel->envelope();
    if (guardrail_roll) return guardrail_roll->envelope();
    if (pole) return pole->footprint();
    if (has_anchored_spatial_pole()) return anchored_pole->footprint();
    const auto body = upright_sweep();
    if (has_spatial_pitch()) return tractor_pitch_footprint(body, vertical_hitch->state,
        -std::numeric_limits<double>::infinity(), std::numeric_limits<double>::infinity(), cab);
    if (trailer_road_pitch) return spatial_box_footprint(spatial_box(),
        -std::numeric_limits<double>::infinity(), std::numeric_limits<double>::infinity());
    return has_spatial_roll() ? trailer_roll_footprint(body, trailer_roll->state()) : body;
}

SweepBody PhysicsWorld::Body::sweep_along(const SweepBody& other, double horizon, const ArticulationCab* cab) const noexcept {
    if (released_wheel) return released_wheel->envelope();
    if (guardrail_roll) return guardrail_roll->envelope();
    if (pole) {
        const double padding = (pole->angular_sweep_speed() + std::abs(sweep().vz - other.vz)) * horizon;
        return pole->footprint(other.z - padding, other.z + other.height + padding);
    }
    const auto body = upright_sweep();
    if (has_spatial_pitch()) {
        const auto& pitch = vertical_hitch->state;
        const double padding = std::abs(body.vz + pitch.heave_rate - other.vz) * horizon;
        const double lower = other.z - padding, upper = other.z + other.height + padding;
        auto shape = tractor_pitch_footprint(body, pitch, lower, upper, cab);
        if (shape.height == 0) return shape;
        // The swept patch follows the instantaneous pitch velocity at the overlap height.
        const double z = (std::max(lower, shape.z) + std::min(upper, shape.z + shape.height)) / 2;
        const double rate = (body.z + pitch.heave + pitch.pitch_axis_height - z) * pitch.pitch_rate;
        shape.vx += rate * std::cos(body.yaw);
        shape.vy += rate * std::sin(body.yaw);
        return shape;
    }
    if (!has_spatial_roll()) return body;
    if (trailer_road_pitch) {
        const double rotation = std::abs(trailer_road_pitch->rate) * (body.length + body.height);
        const double padding = (std::abs(body.vz - other.vz) + rotation) * horizon;
        return spatial_box_footprint(spatial_box(), other.z - padding, other.z + other.height + padding);
    }
    const double padding = std::abs(body.vz - other.vz) * horizon;
    return trailer_roll_footprint(body, trailer_roll->state(), other.z - padding, other.z + other.height + padding);
}

void PhysicsWorld::set_permanent_crush(std::size_t index, const LongitudinalCrush& crush) {
    auto& body = bodies_[index];
    body.crush = crush;
    body.update_collision_outline();
}

void PhysicsWorld::Body::update_collision_outline() {
    const auto envelope = crush.envelope(state[Width]);
    localized_spatial_crush.clear();
    if (curved_front) {
        curved_front->outline = curved_front->geometry.outline(shell_length(), state[Width], envelope);
        curved_front->sweep_bands = front_sweep_bands(curved_front->geometry, curved_front->bands, shell_length(), state[Width], state[Height], crush);
        if (curved_front->use_spatial_hull) {
            localized_spatial_crush = make_spatial_crush(upright_sweep(), crush, &curved_front->geometry, &curved_front->bands);
            curved_front->hull = localized_spatial_crush.empty() ? make_spatial_front(upright_sweep(), curved_front->bands.size()) : SpatialFrontHull{};
        }
    } else if (crush.applied()) {
        crush_outline = envelope.outline(state[Length], state[Width]);
        localized_crush_bands = localized_box_bands(state[Length], state[Width], state[Height], crush);
        if (!localized_crush_bands.empty()) localized_spatial_crush = make_spatial_crush(upright_sweep(), crush);
    } else localized_crush_bands.clear();
    if (guardrail_vehicle_geometry && guardrail_vehicle_geometry->chassis_front_planform) refresh_guardrail_chassis_hull(*this);
}

LongitudinalCrush PhysicsWorld::permanent_crush(std::size_t index) const {
    return bodies_[index].crush;
}

ContactBody PhysicsWorld::Body::contact() const noexcept {
    const auto& s = state;
    ContactBody result{{s[X], s[Y]}, {s[VX], s[VY]}, s[YawRate], s[InvMass], s[InvInertia]};
    result.vertical_velocity = s[VZ];
    if (guardrail_roll || released_wheel) result.inverse_vertical_mass = s[InvMass];
    if (elevation_gradient) {
        result.vertical_velocity = 0;
        result.elevation_gradient = *elevation_gradient;
        result.elevation_yaw_arm = elevation_yaw_arm;
    }
    result.tilt_pivot = {s[X], s[Y]};
    if (trailer_roll) {
        result.roll_left = {-std::sin(s[Yaw]), std::cos(s[Yaw])};
        result.roll_axis_z = s[Z] + trailer_roll->contact_axis_height();
        result.roll_rate = trailer_roll->rate;
        result.inverse_roll_inertia = 1 / trailer_roll->inertia();
        const double offset = trailer_roll->contact_axis_lateral();
        result.tilt_pivot = {s[X] + offset * result.roll_left.x, s[Y] + offset * result.roll_left.y};
        if (trailer_road_pitch) {
            const auto& pitch = *trailer_road_pitch;
            const auto roll = trailer_roll->state();
            const auto axis = yaw_vector(s[Yaw], pitch.point(roll, {pitch.axle, offset, trailer_roll->contact_axis_height()}));
            result.tilt_pivot = {s[X] + axis[0], s[Y] + axis[1]};
            result.roll_axis_z = s[Z] + axis[2];
            const double c = std::cos(pitch.angle);
            result.roll_left = {result.roll_left.x * c, result.roll_left.y * c};
            result.roll_axis_vertical = std::sin(pitch.angle);
            result.guided_pitch_axis = yaw_vector(s[Yaw], {0, -1, 0});
            result.guided_pitch_gradient = pitch.rate_gradient;
            result.guided_pitch_yaw_arm = pitch.rate_yaw_arm;
            const auto origin = yaw_vector(s[Yaw], pitch.pivot(roll));
            result.guided_pitch_pivot = {s[X] + origin[0], s[Y] + origin[1], s[Z] + origin[2]};
            if (pitch.inverse_inertia) {
                result.inverse_vertical_mass = pitch.sprung_inverse_mass ? pitch.sprung_inverse_mass : s[InvMass];
                result.inverse_pitch_inertia = pitch.inverse_inertia;
                result.pitch_rate = pitch.rate;
            }
        }
    }
    if (has_spatial_pitch()) {
        const auto& pitch = vertical_hitch->state;
        // The same single angular DOF acts longitudinally on the tractor and laterally on the trailer.
        result.roll_left = {std::cos(s[Yaw]), std::sin(s[Yaw])};
        result.roll_axis_z = s[Z] + pitch.heave + pitch.pitch_axis_height;
        result.roll_rate = pitch.pitch_rate;
        result.inverse_roll_inertia = vertical_hitch->inverse_pitch_inertia();
        result.vertical_velocity += pitch.heave_rate;
        result.inverse_vertical_mass = vertical_hitch->inverse_heave_mass();
    }
    return result;
}

void PhysicsWorld::Body::apply(const ContactBody& result) noexcept {
    if (released_wheel) {
        released_wheel->motion.set_planar_velocity(result.velocity.x, result.velocity.y, result.yaw_rate);
        sync_released_wheel();
        return;
    }
    if (guardrail_roll) {
        guardrail_roll->motion.set_planar_velocity(result.velocity.x, result.velocity.y, result.yaw_rate);
        sync_guardrail_roll();
        return;
    }
    if (pole) {
        pole->set_planar_velocity(result.velocity.x, result.velocity.y, result.yaw_rate);
        sync_pole();
        return;
    }
    state[VX] = result.velocity.x;
    state[VY] = result.velocity.y;
    state[YawRate] = result.yaw_rate;
    if (trailer_road_pitch) {
        if (trailer_road_pitch->inverse_inertia) {
            trailer_road_pitch->rate = result.pitch_rate;
            state[VZ] = result.vertical_velocity;
        } else trailer_road_pitch->rate = trailer_road_pitch->rate_at(result.velocity, result.yaw_rate);
    }
    if (trailer_roll) trailer_roll->rate = result.roll_rate;
    if (has_spatial_pitch()) {
        vertical_hitch->state.pitch_rate = result.roll_rate;
        vertical_hitch->state.heave_rate = result.vertical_velocity - (elevation_gradient ? 0 : state[VZ]);
    }
    if (elevation_gradient) state[VZ] = elevation_gradient->x * state[VX] + elevation_gradient->y * state[VY] + elevation_yaw_arm * state[YawRate];
}

void PhysicsWorld::Body::sync_released_wheel() noexcept {
    const auto sweep = released_wheel->envelope();
    state[X] = sweep.x;
    state[Y] = sweep.y;
    state[Z] = sweep.z;
    state[Yaw] = sweep.yaw;
    state[VX] = sweep.vx;
    state[VY] = sweep.vy;
    state[VZ] = sweep.vz;
    state[YawRate] = sweep.yaw_rate;
}

void PhysicsWorld::Body::sync_pole() noexcept {
    const auto center = pole->center(), velocity = pole->velocity();
    std::copy(center.begin(), center.end(), state.begin() + X);
    std::copy(velocity.begin(), velocity.end(), state.begin() + VX);
    state[Yaw] = pole->yaw();
    state[YawRate] = pole->angular_velocity()[2];
    state[InvInertia] = pole->angular_inverse_mass_z();
}

void PhysicsWorld::Body::sync_guardrail_roll() noexcept {
    const auto& rigid = guardrail_roll->motion;
    const auto center = rigid.center(), velocity = rigid.velocity();
    std::copy(center.begin(), center.end(), state.begin() + X);
    std::copy(velocity.begin(), velocity.end(), state.begin() + VX);
    state[Yaw] = guardrail_roll->yaw();
    state[YawRate] = rigid.angular_velocity()[2];
    state[InvInertia] = rigid.angular_inverse_mass_z();
}

void PhysicsWorld::set_ids(const std::vector<std::u16string>& ids) {
    if (!finished_) throw std::invalid_argument("Cannot replace bodies during a rigid substep");
    reindex_campbell_contacts(ids);
    articulations_.clear();
    dynamic_guardrail_runs_.clear();
    guardrail_post_colliders_.clear();
    released_guardrail_spans_.clear();
    std::map<std::u16string, Body*> effects;
    auto old_bodies = std::move(bodies_);
    for (auto& body : old_bodies) if (body.ragdoll || body.rider) effects.emplace(body.id, &body);
    bodies_.resize(ids.size());
    for (std::size_t i = 0; i < ids.size(); ++i) {
        bodies_[i].id = ids[i];
        auto old = effects.find(ids[i]);
        if (old != effects.end()) {
            if (old->second->ragdoll) bodies_[i].state = old->second->state;
            bodies_[i].ragdoll = std::move(old->second->ragdoll);
            bodies_[i].rider = std::move(old->second->rider);
        }
    }
}

void PhysicsWorld::set_effect_kind(std::size_t index, int kind) {
    bodies_[index].effect_kind = kind;
}

void PhysicsWorld::set_front_landmarks(std::size_t index, const FrontLandmarks& landmarks, double length) {
    auto& body = bodies_[index];
    body.front_profile = ragdoll_front(body.effect_kind, landmarks, length);
    body.has_longitudinal_front = landmarks.longitudinal.has_value();
}

void PhysicsWorld::set_front_planform(std::size_t index, const FrontPlanform& geometry,
    const std::vector<FrontPlanformBand>& bands, bool spatial_hull) {
    auto& body = bodies_[index];
    if (!geometry.fits(body.state[Length], body.state[Width])) {
        throw std::invalid_argument("expected a positive corner width and setback below the vehicle half-width and half-length");
    }
    double lower = 0;
    for (const auto& band : bands) {
        if (!(band.upper_height > lower && band.upper_height <= body.state[Height]) ||
            !band.fits(body.state[Length], body.state[Width])) {
            throw std::invalid_argument("front height bands must be ordered and fit the vehicle dimensions");
        }
        if (!band.recess_fits(body.state[Length], body.state[Width]) || (spatial_hull && band.center_recess)) {
            throw std::invalid_argument("front recess must fit within the band; a convex spatial hull cannot retain it");
        }
        lower = band.upper_height;
    }
    body.curved_front = std::make_unique<Body::CurvedFront>(Body::CurvedFront{geometry, {}, bands, {}, spatial_hull, {}});
    body.update_collision_outline();
}

const std::vector<RagdollContact>* PhysicsWorld::ragdoll_front_contacts(std::size_t index) const {
    const auto& impact = bodies_[index].ragdoll;
    return impact && impact->spec.has_longitudinal_front ? &impact->contacts() : nullptr;
}

void PhysicsWorld::set_breakaway_support(std::size_t index, double remaining_work, double mass, double inertia,
    bool allow_fall, bool group_release, double damage_work_fraction, double compression_stiffness,
    std::optional<double> ground_z, std::optional<double> tip_diameter, std::shared_ptr<const WheelRoadSurface> fall_road,
    bool fall_spatial_contacts, const std::vector<PoleAttachmentMass>& attachments, std::optional<std::array<double, 2>> slipbase_size,
    const std::optional<PoleSlipbaseUpper>& upper_plate, const std::optional<PoleSlipbaseClamps>& slipbase_clamps,
    std::optional<ReleasedPoleContactSpec> released_contact, std::optional<PoleBendSpec> bend,
    std::optional<PoleGroundCompliance> ground_compliance) {
    bodies_[index].support = BreakawaySupport{remaining_work, 1 / mass, 1 / inertia, damage_work_fraction,
        allow_fall, group_release, compression_stiffness, ground_z, tip_diameter, std::move(fall_road), fall_spatial_contacts, attachments,
        slipbase_size, upper_plate, slipbase_clamps, released_contact, bend, ground_compliance};
}

std::optional<double> PhysicsWorld::breakaway_remaining_work(std::size_t index) const {
    const auto& body = bodies_[index];
    if (!body.support || body.support->damage_work_fraction <= 0) return std::nullopt;
    return body.support->remaining_work;
}

void PhysicsWorld::restore_pole_fall(std::size_t index, const PoleFall& fall) {
    auto& body = bodies_[index];
    body.pole = fall;
    body.sync_pole();
}

const PoleFall* PhysicsWorld::pole_fall(std::size_t index) const {
    const auto& pole = bodies_[index].pole;
    return pole ? &*pole : nullptr;
}

void PhysicsWorld::restore_anchored_pole(std::size_t index, const PoleFall& pole) {
    bodies_[index].anchored_pole = pole;
}

void PhysicsWorld::restore_released_guardrail_roll(std::size_t index, const ReleasedGuardrailRoll& motion) {
    auto& body = bodies_[index];
    body.guardrail_roll = motion;
    body.guardrail_released = true;
    body.sync_guardrail_roll();
}

const ReleasedGuardrailRoll* PhysicsWorld::released_guardrail_roll(std::size_t index) const {
    const auto& motion = bodies_[index].guardrail_roll;
    return motion ? &*motion : nullptr;
}

void PhysicsWorld::set_guardrail_material(std::size_t index, const CampbellMaterial& material) {
    bodies_[index].guardrail = material;
}

void PhysicsWorld::add_articulation(std::size_t tractor, std::size_t trailer, double tractor_hitch, double trailer_hitch,
    double axle, double cornering_stiffness, bool guided, double maximum_angle, std::optional<ArticulationCab> self_contact,
    bool spatial_external_contacts, bool spatial_road_contacts) {
    bodies_[tractor].articulation = articulations_.size();
    bodies_[trailer].articulation = articulations_.size();
    articulations_.push_back({{tractor, trailer}, tractor_hitch, trailer_hitch, axle, cornering_stiffness, guided,
        maximum_angle, 0, self_contact, spatial_external_contacts, spatial_road_contacts});
}

void PhysicsWorld::set_hitch_yaw_cushion(std::size_t tractor, const HitchYawCushion& cushion) {
    auto& joint = articulations_.at(bodies_.at(tractor).articulation.value());
    const double inverse_yaw_mass = bodies_[joint.pair.first].state[InvInertia] + bodies_[joint.pair.second].state[InvInertia];
    if (joint.pair.first != tractor || !cushion.valid(joint.maximum_angle, inverse_yaw_mass)) {
        throw std::invalid_argument("Invalid fifth-wheel yaw cushion or hard angle limit");
    }
    joint.yaw_cushion = cushion;
}

void PhysicsWorld::set_articulation_road_plane(std::size_t tractor, ArticulationRoadPlane plane) {
    auto& joint = articulations_.at(bodies_[tractor].articulation.value());
    if (joint.pair.first != tractor || !joint.spatial_road_contacts ||
        !std::all_of(plane.origin.begin(), plane.origin.end(), [](double value) { return std::isfinite(value); }) ||
        !std::isfinite(std::hypot(plane.gradient.x, plane.gradient.y))) {
        throw std::invalid_argument("A finite road plane requires an articulation with spatial road contacts");
    }
    joint.road_strip.reset();
    joint.road_step_spans.clear();
    auto& trailer = bodies_[joint.pair.second];
    trailer.trailer_road_pitch.reset();
    trailer.trailer_tandem.reset();
    trailer.unsprung_tandem.reset();
    joint.trailer_tandem.reset();
    initialize_articulation_road(joint, plane);
}

void PhysicsWorld::initialize_articulation_road(Articulation& joint, const ArticulationRoadPlane& plane) {
    joint.road_plane = plane;
    auto& rear = bodies_[joint.pair.second];
    if (rear.trailer_roll) {
        const double yaw = rear.state[Yaw];
        const double c = std::cos(yaw), s = std::sin(yaw);
        double across = -plane.gradient.x * s + plane.gradient.y * c;
        if (joint.road_strip) {
            const auto& strip = *joint.road_strip;
            const double x = rear.state[X] + joint.axle * c, y = rear.state[Y] + joint.axle * s;
            const double track = rear.trailer_roll->spec().track, half = track / 2;
            const auto height = [&](double offset) {
                const double side_x = x - offset * s, side_y = y + offset * c;
                return strip.plane_at(side_x, side_y).height(side_x, side_y);
            };
            if (joint.road_step_spans.empty()) across = (height(half) - height(-half)) / track;
            else {
                const auto gradient = strip.plane_at(x, y).gradient;
                across = -gradient.x * s + gradient.y * c;
            }
        }
        // The axle bank is the mapped reference for this traffic step. Rocking is
        // integrated relative to it, with the outside tyre constrained to the plane.
        rear.trailer_roll->set_road_bank(plane.from_boundaries || joint.road_strip ? std::atan(across) : 0);
        rear.trailer_roll->defer_ground_projection();
    }
    align_articulation_road(joint);
}

void PhysicsWorld::set_articulation_road_strip(std::size_t tractor, ArticulationRoadStrip strip, double tractor_front_axle,
    double tractor_rear_axle, bool trailer_pitch, std::optional<TrailerTandemSpec> tandem, std::optional<TrailerRoadPitch> previous_pitch,
    const std::optional<TrailerTandemState>& previous_tandem) {
    auto& joint = articulations_.at(bodies_[tractor].articulation.value());
    const auto& body = bodies_[tractor].state;
    if (joint.pair.first != tractor || !joint.spatial_road_contacts || !bodies_[tractor].vertical_hitch ||
        (trailer_pitch && joint.tandem_tyres) ||
        !bodies_[joint.pair.second].trailer_roll || strip.stations.size() < 2 ||
        !(std::abs(std::hypot(strip.forward.x, strip.forward.y) - 1) < 1e-8) ||
        !std::isfinite(strip.bank) || !std::isfinite(strip.origin[0]) || !std::isfinite(strip.origin[1]) ||
        !(strip.step_half_width >= 0 && std::isfinite(strip.step_half_width)) ||
        !(tractor_front_axle > 0 && tractor_rear_axle > 0 && std::isfinite(tractor_front_axle + tractor_rear_axle))) {
        throw std::invalid_argument("A road strip requires a longitudinal frame, at least two stations and positive axle offsets");
    }
    double previous = -std::numeric_limits<double>::infinity(), previous_height = 0;
    std::vector<std::size_t> steps;
    for (std::size_t i = 0; i < strip.stations.size(); ++i) {
        const auto [station, elevation] = strip.stations[i];
        const bool step = strip.step_half_width > 0 && station == previous && i >= 2 && i + 1 < strip.stations.size() &&
            strip.stations[i - 2][0] < station && strip.stations[i + 1][0] > station &&
            elevation != previous_height && std::isfinite(elevation - previous_height);
        if (!std::isfinite(station) || !std::isfinite(elevation) || (!step && (station <= previous ||
            (std::isfinite(previous) && !std::isfinite((elevation - previous_height) / (station - previous)))))) {
            throw std::invalid_argument("Road strip stations must be finite and ordered, with steps between positive spans");
        }
        if (step) steps.push_back(i - 1);
        previous = station;
        previous_height = elevation;
    }
    for (const auto& extent : strip.step_extents) {
        if (!std::binary_search(steps.begin(), steps.end(), extent.span) || !(extent.right < extent.left) ||
            !std::isfinite(extent.left - extent.right)) {
            throw std::invalid_argument("Road step extents require a vertical station and a finite lane width");
        }
    }
    joint.tractor_front_axle = std::min(tractor_front_axle, body[Length] / 2);
    joint.tractor_rear_axle = std::min(tractor_rear_axle, body[Length] / 2);
    auto& trailer = bodies_[joint.pair.second];
    if (tandem) {
        const double half = tandem->spacing / 2;
        const double preload = trailer.trailer_roll->axle_load() / (2 * tandem->axle_stiffness);
        if (!trailer_pitch || !(half > 0 && joint.axle - half >= -trailer.state[Length] / 2 &&
            joint.axle + half < joint.trailer_hitch && std::isfinite(tandem->axle_stiffness) &&
            preload > 0 && std::isfinite(4 * preload))) {
            throw std::invalid_argument("Tandem axles require trailer road pitch, finite axle stiffness and spacing within the trailer");
        }
        if (const auto& dynamics = tandem->dynamics) {
            if (!(dynamics->axle_damping >= 0 && std::isfinite(dynamics->axle_damping) && dynamics->pitch_inertia > 0 &&
                std::isfinite(dynamics->pitch_inertia) && std::isfinite(1 / dynamics->pitch_inertia) &&
                std::isfinite(tandem->axle_stiffness * trailer.state[Length] * trailer.state[Length] / dynamics->pitch_inertia)) ||
                !trailer.trailer_roll->spec().roll_coupled_hitch) {
                throw std::invalid_argument("Sprung tandem axles require finite damping, positive pitch inertia and a roll-coupled hitch");
            }
            if (dynamics->unsprung && (!dynamics->unsprung->valid(trailer.trailer_roll->axle_load()) ||
                !(2 * dynamics->unsprung->mass_per_axle * trailer.state[InvMass] < 1) ||
                2 * dynamics->unsprung->tyre_radius > tandem->spacing ||
                !std::isfinite((tandem->axle_stiffness + dynamics->axle_damping) / dynamics->unsprung->mass_per_axle))) {
                throw std::invalid_argument("Unsprung tandem axles require positive mass below the nominal axle load and finite tyre rates");
            }
            if (dynamics->unsprung && dynamics->unsprung->roll_inertia > 0) {
                const auto& axle = *dynamics->unsprung;
                const auto& roll = trailer.trailer_roll->spec();
                if (!std::isfinite((axle.tyre_stiffness + axle.tyre_damping + roll.stiffness + roll.damping) / axle.roll_inertia)) {
                    throw std::invalid_argument("Unsprung axle roll requires finite roll rates");
                }
            }
        }
    }
    const auto reference = strip.plane_at(body[X], body[Y]);
    joint.road_strip = std::move(strip);
    joint.road_step_spans = std::move(steps);
    joint.trailer_tandem = tandem;
    trailer.trailer_tandem.reset();
    trailer.unsprung_tandem.reset();
    trailer.trailer_road_pitch = trailer_pitch ? std::optional{TrailerRoadPitch{0, 0, joint.axle}} : std::nullopt;
    const auto unsprung = tandem && tandem->dynamics ? tandem->dynamics->unsprung : std::nullopt;
    const double unsprung_mass = unsprung ? 2 * unsprung->mass_per_axle : 0;
    const double sprung_mass = unsprung ? 1 / trailer.state[InvMass] - unsprung_mass : 0;
    const double center = unsprung ? -unsprung_mass * joint.axle / sprung_mass : 0;
    if (tandem && tandem->dynamics && previous_pitch && previous_pitch->inverse_inertia) {
        trailer.trailer_road_pitch = *previous_pitch;
        trailer.trailer_road_pitch->inverse_inertia = 1 / tandem->dynamics->pitch_inertia;
        trailer.trailer_road_pitch->sprung_inverse_mass = unsprung ? 1 / sprung_mass : 0;
        trailer.trailer_road_pitch->axle = center;
    }
    const double previous_world_roll = trailer.trailer_roll->state().angle;
    initialize_articulation_road(joint, reference);
    if (unsprung && unsprung->roll_inertia && previous_tandem && (*previous_tandem)[0].wheelset &&
        (*previous_tandem)[0].wheelset->roll && trailer.trailer_roll->state().phase == TrailerRollPhase::suspension) {
        trailer.trailer_roll->angle += previous_world_roll - trailer.trailer_roll->state().angle;
        align_articulation_road_strip(joint);
    }
    if (tandem && tandem->dynamics && !trailer.trailer_road_pitch->inverse_inertia) {
        const auto& roll = *trailer.trailer_roll;
        const auto initial = *trailer.trailer_road_pitch;
        const double height = roll.spec().center_of_mass_height.value_or(roll.spec().axis_height);
        const auto pivot = initial.pivot(roll.state());
        const double sine = std::sin(initial.angle), cosine = std::cos(initial.angle);
        trailer.state[Z] += (center - pivot[0]) * sine + (pivot[2] - height) * (1 - cosine);
        trailer.state[VZ] += ((center - pivot[0]) * cosine + (pivot[2] - height) * sine) * initial.rate;
        trailer.trailer_road_pitch = TrailerRoadPitch{initial.angle, initial.rate, center, {}, 0,
            1 / tandem->dynamics->pitch_inertia, height, unsprung ? 1 / sprung_mass : 0};
        align_articulation_road_strip(joint);
    }
    if (unsprung) {
        auto& states = trailer.unsprung_tandem.emplace();
        const auto pose = trailer.trailer_roll->state();
        if (unsprung->roll_inertia) for (std::size_t i = 0; i < states.size(); ++i) {
            const auto previous = previous_tandem ? (*previous_tandem)[i].wheelset : std::nullopt;
            states[i].roll = previous && previous->roll ? *previous->roll : AxleRollMotion{pose.axle_angle, 0};
        }
        const auto geometry = tandem_unsprung_geometry(joint, trailer.upright_sweep(), false);
        for (std::size_t i = 0; i < states.size(); ++i) {
            if (previous_tandem && (*previous_tandem)[i].wheelset) {
                states[i].elevation = (*previous_tandem)[i].wheelset->elevation;
                states[i].rate = (*previous_tandem)[i].wheelset->rate;
                continue;
            }
            const auto [a, b] = geometry[i].wheels;
            states[i].elevation = (a.road_height - a.height_offset + b.road_height - b.height_offset) / 2;
            states[i].rate = (a.road_rate - a.offset_rate + b.road_rate - b.offset_rate) / 2;
        }
    }
}

double PhysicsWorld::tractor_road_pitch(std::size_t tractor) const {
    const auto& vertical = bodies_[tractor].vertical_hitch;
    return vertical ? vertical->road_pitch() : 0;
}

std::optional<ArticulationStopState> PhysicsWorld::articulation_stop_state(std::size_t tractor) const {
    const auto joint_index = bodies_[tractor].articulation;
    if (!joint_index) return std::nullopt;
    const auto& joint = articulations_[*joint_index];
    if (!joint.maximum_angle) return std::nullopt;
    const double angle = articulation_angle(joint);
    ArticulationStopState stop{angle, joint.maximum_angle, joint.stop_impulse,
        std::abs(angle) >= joint.maximum_angle - hitch_angle_slop(joint.maximum_angle)};
    if (const auto& cushion = joint.yaw_cushion) {
        const double compression = std::max(0.0, std::abs(angle) - cushion->engagement_angle);
        const double rate = bodies_[joint.pair.second].state[YawRate] - bodies_[joint.pair.first].state[YawRate];
        const double moment = compression > 0 ? cushion->stiffness * compression +
            cushion->damping * std::max(0.0, std::copysign(1.0, angle) * rate) : 0.0;
        stop.cushion.emplace(ArticulationStopState::Cushion{cushion->engagement_angle, compression, moment,
            joint.yaw_cushion_totals.impulse, joint.yaw_cushion_totals.damping_work});
    }
    return stop;
}

void PhysicsWorld::set_trailer_roll(std::size_t trailer, const TrailerRollSpec& spec, double axle_load,
    const TrailerRollState& previous) {
    auto& body = bodies_[trailer];
    const bool road_contacts = body.articulation && articulations_[*body.articulation].spatial_road_contacts;
    body.trailer_roll.emplace(spec, axle_load, previous, body.state[Width], body.state[Height], road_contacts);
}

void PhysicsWorld::set_trailer_tandem_tyres(std::size_t trailer, TandemTyres tandem) {
    const auto& body = bodies_.at(trailer);
    auto& joint = articulations_.at(body.articulation.value());
    if (joint.pair.second != trailer || !body.trailer_roll || body.trailer_road_pitch ||
        !tandem.valid(joint.axle, -body.state[Length] / 2, joint.trailer_hitch)) {
        throw std::invalid_argument("Tandem tyres require trailer roll, no road pitch and two supported axle stations");
    }
    joint.tandem_tyres = tandem;
}

std::optional<TrailerRollState> PhysicsWorld::trailer_roll_state(std::size_t trailer) const {
    const auto& roll = bodies_[trailer].trailer_roll;
    return roll ? std::optional{roll->state()} : std::nullopt;
}

std::optional<TrailerRoadPitch> PhysicsWorld::trailer_pitch_state(std::size_t trailer) const {
    return bodies_[trailer].trailer_road_pitch;
}

std::optional<TrailerTandemState> PhysicsWorld::trailer_tandem_state(std::size_t trailer) const {
    const auto& body = bodies_[trailer];
    if (body.articulation) {
        const auto& joint = articulations_[*body.articulation];
        if (joint.pair.second == trailer && joint.tandem_tyres) {
            const auto& tandem = *joint.tandem_tyres;
            const auto [front, rear] = tandem.stations(joint.axle);
            const auto& s = body.state;
            const double c = std::cos(s[Yaw]), n = std::sin(s[Yaw]);
            const auto road_height = [&](double station) {
                const double x = s[X] + c * station, y = s[Y] + n * station;
                if (joint.road_strip) return joint.road_strip->plane_at(x, y).height(x, y);
                return joint.road_plane ? joint.road_plane->height(x, y) : s[Z];
            };
            return TrailerTandemState{{{front, road_height(front), 0, tandem.front_load_fraction},
                {rear, road_height(rear), 0, 1 - tandem.front_load_fraction}}};
        }
    }
    if (body.trailer_road_pitch && body.trailer_road_pitch->inverse_inertia) {
        const auto& joint = articulations_[*body.articulation];
        if (body.unsprung_tandem) {
            const auto& tandem = *joint.trailer_tandem;
            const auto& spec = *tandem.dynamics->unsprung;
            const double group_load = body.trailer_roll->axle_load();
            const auto geometry = tandem_unsprung_geometry(joint, body.upright_sweep());
            TrailerTandemState result;
            for (std::size_t i = 0; i < result.size(); ++i) {
                auto axle = (*body.unsprung_tandem)[i];
                if (axle.roll && body.trailer_roll->state().phase != TrailerRollPhase::suspension) {
                    const auto pose = body.trailer_roll->state();
                    axle.roll = AxleRollMotion{pose.axle_angle, pose.rate};
                }
                const auto& shape = geometry[i];
                axle.loads = shape.tyre_loads(axle.elevation, axle.rate, spec, group_load);
                axle.tread_offsets = shape.tread_offsets(axle.elevation, spec, group_load);
                axle.edge_reactions = {};
                axle.loaded_radius = spec.tyre_radius ? spec.tyre_radius - group_load / (2 * spec.tyre_stiffness) : 0;
                for (std::size_t side = 0; side < shape.wheels.size(); ++side) {
                    const auto& edge = shape.wheels[side].edge;
                    if (!edge) continue;
                    const double force = edge->load(spec, axle.rate);
                    if (force <= 0) continue;
                    axle.loads[side] += force * edge->normal[2];
                    axle.edge_reactions[side] = TrailerTandemAxle::Wheelset::EdgeReaction{edge->point, edge->normal, force};
                }
                const double travel = axle.elevation - shape.mount_height;
                axle.suspension_force = group_load / 2 - spec.mass_per_axle * 9.81 + tandem.axle_stiffness * travel +
                    tandem.dynamics->axle_damping * (axle.rate - shape.mount_rate);
                result[i] = {joint.axle + (i == 0 ? 1 : -1) * tandem.spacing / 2,
                    (shape.wheels[0].road_height + shape.wheels[1].road_height) / 2, travel,
                    (axle.loads[0] + axle.loads[1]) / group_load, axle};
            }
            return result;
        }
        const auto loads = tandem_axle_motion(joint, body.upright_sweep());
        return TrailerTandemState{loads[0].axle, loads[1].axle};
    }
    return body.trailer_tandem;
}

void PhysicsWorld::set_vertical_hitch(std::size_t tractor, const VerticalHitchSpec& spec,
    const TractorSuspensionState& previous) {
    auto& body = bodies_[tractor];
    const auto& joint = articulations_.at(body.articulation.value());
    auto suspension = previous;
    suspension.pitch_axis_height = bodies_[joint.pair.second].trailer_roll.value().spec().axis_height;
    suspension.collision_floor = spec.collision_floor;
    body.vertical_hitch.emplace(spec, 1 / body.state[InvMass], joint.tractor_hitch, suspension);
}

void PhysicsWorld::set_roll_hitch(std::size_t tractor, const RollHitchSpec& spec, const std::optional<TractorRollState>& previous) {
    auto& body = bodies_.at(tractor);
    auto& joint = articulations_.at(body.articulation.value());
    const auto& trailer_roll = bodies_[joint.pair.second].trailer_roll;
    if (joint.pair.first != tractor || !spec.valid() || !trailer_roll || !body.vehicle || body.has_guardrail_suspension()) {
        throw std::invalid_argument("Roll hitch requires trailer roll and a sprung tractor with its own roll suspension");
    }
    auto& vehicle = *body.vehicle;
    const auto& v = vehicle.spec;
    const double inverse_inertia = 1 / v.roll_inertia + 1 / trailer_roll->minimum_inertia();
    if (v.lean || !(v.roll_inertia > 0 && v.roll_stiffness > 0 && v.roll_damping >= 0 && v.track > 0 &&
        spec.tractor_axis_height < v.cg_height && v.cg_height <= body.state[Height] &&
        std::isfinite(v.roll_stiffness / v.roll_inertia) && std::isfinite(v.roll_damping / v.roll_inertia) &&
        std::isfinite(spec.damping * inverse_inertia) && spec.step_limit(*trailer_roll, v.roll_inertia) >= 1e-5)) {
        throw std::invalid_argument("Roll hitch needs a finite sprung roll response and a tractor roll axis below its center of mass");
    }
    joint.roll_hitch = spec;
    vehicle.hitch_roll_axis_height = spec.tractor_axis_height;
    if (previous) {
        vehicle.roll = previous->deflection;
        vehicle.roll_rate = previous->rate;
    }
}

double PhysicsWorld::tractor_road_bank(const Articulation& joint) const noexcept {
    const auto& s = bodies_[joint.pair.first].state;
    const auto plane = joint.road_strip ? std::optional{joint.road_strip->plane_at(s[X], s[Y])} : joint.road_plane;
    if (!plane || (!joint.road_strip && !plane->from_boundaries)) return 0;
    return std::atan(-std::sin(s[Yaw]) * plane->gradient.x + std::cos(s[Yaw]) * plane->gradient.y);
}

std::optional<TractorRollState> PhysicsWorld::tractor_roll_state(std::size_t tractor) const {
    const auto& body = bodies_.at(tractor);
    if (!body.vehicle || !body.vehicle->hitch_roll_axis_height) return std::nullopt;
    const auto& vehicle = *body.vehicle;
    const double bank = tractor_road_bank(articulations_[*body.articulation]);
    return TractorRollState{bank + vehicle.roll, vehicle.roll_rate, bank, *vehicle.hitch_roll_axis_height, vehicle.roll};
}

std::optional<TractorSuspensionState> PhysicsWorld::tractor_suspension_state(std::size_t tractor) const {
    const auto& vertical = bodies_[tractor].vertical_hitch;
    return vertical ? std::optional{vertical->state} : std::nullopt;
}

PinJoint PhysicsWorld::hitch(const Articulation& joint) const {
    const auto [a, b] = joint.pair;
    const double front = bodies_[a].state[Yaw], rear = bodies_[b].state[Yaw];
    const double c = std::cos(rear), s = std::sin(rear);
    const auto& vertical = bodies_[a].vertical_hitch;
    const double offset = vertical ? vertical->horizontal_offset() : joint.tractor_hitch;
    const double fx = std::cos(front), fy = std::sin(front);
    PinJoint pin{a, b, {offset * fx, offset * fy},
        {joint.trailer_hitch * c, joint.trailer_hitch * s}};
    if (vertical) {
        const double derivative = vertical->horizontal_derivative();
        pin.first_roll_arm = {derivative * fx, derivative * fy};
    }
    const auto& roll = bodies_[b].trailer_roll;
    if (roll && roll->spec().roll_coupled_hitch) {
        const auto state = roll->state();
        if (const auto& pitch = bodies_[b].trailer_road_pitch) {
            const auto local = pitch->point(state, {joint.trailer_hitch, state.axis_offset[0], state.axis_height + state.axis_offset[1]});
            const auto arm = yaw_vector(rear, local);
            pin.second_arm = {arm[0], arm[1]};
            const auto [lateral, height] = roll->axis_motion(true);
            const auto derivative = yaw_vector(rear, pitch->direction({0, lateral, height}));
            pin.second_roll_arm = {derivative[0], derivative[1]};
            const double pitch_lever = -(local[2] - pitch->pivot(state)[2]);
            pin.second_pitch_arm = {c * pitch_lever, s * pitch_lever};
        } else {
            const auto shift = state.axis_offset[0];
            pin.second_arm.x -= s * shift;
            pin.second_arm.y += c * shift;
            const auto derivative = roll->axis_motion()[0];
            pin.second_roll_arm = {-s * derivative, c * derivative};
        }
    }
    if (joint.maximum_angle) {
        const double angle = articulation_angle(joint);
        if (std::abs(angle) >= joint.maximum_angle - hitch_angle_slop(joint.maximum_angle)) pin.stop_side = angle < 0 ? -1 : 1;
    }
    return pin;
}

std::optional<ArticulationHitchState> PhysicsWorld::articulation_hitch(std::size_t tractor) const {
    const auto articulation = bodies_[tractor].articulation;
    if (!articulation) return std::nullopt;
    const auto& joint = articulations_[*articulation];
    const auto& front = bodies_[joint.pair.first].state;
    const auto& rear_body = bodies_[joint.pair.second];
    const auto& roll = rear_body.trailer_roll;
    if (!roll || (!roll->spec().roll_coupled_hitch && !joint.roll_hitch)) return std::nullopt;
    const auto& rear = rear_body.state;
    const auto pin = hitch(joint);
    const auto a = pin.first_arm, b = pin.second_arm, r = pin.second_roll_arm;
    const auto height = roll->spec().axis_height;
    const auto& vertical = bodies_[tractor].vertical_hitch;
    const double pitch_rate = vertical ? vertical->state.pitch_rate : 0;
    const auto gradient = joint.road_plane && !joint.road_strip ? joint.road_plane->gradient : PlaneVector{};
    const double trailer_grade = gradient.x * std::cos(rear[Yaw]) + gradient.y * std::sin(rear[Yaw]);
    const double trailer_pin_slope = -gradient.x * std::sin(rear[Yaw]) + gradient.y * std::cos(rear[Yaw]);
    const double road_lift = joint.road_strip ? joint.trailer_road_pin_lift : joint.trailer_hitch * trailer_grade;
    const double road_speed = joint.road_strip ? joint.trailer_road_pin_gradient.x * rear[VX] +
        joint.trailer_road_pin_gradient.y * rear[VY] + joint.trailer_road_pin_yaw_arm * rear[YawRate] :
        joint.trailer_hitch * trailer_pin_slope * rear[YawRate];
    const auto state = roll->state();
    double pin_height = height + (roll->spec().roll_coupled_hitch ? state.axis_offset[1] : 0) + road_lift;
    double pin_speed = (roll->spec().roll_coupled_hitch ? roll->rate * roll->axis_motion()[1] : 0) + road_speed;
    double trailer_pitch_rate = 0;
    if (const auto& pitch = rear_body.trailer_road_pitch) {
        const auto local = pitch->point(state, {joint.trailer_hitch, state.axis_offset[0], height + state.axis_offset[1]});
        pin_height = local[2];
        trailer_pitch_rate = pitch->rate;
        pin_speed = (local[0] - pitch->axle) * trailer_pitch_rate + std::cos(pitch->angle) * roll->rate * roll->axis_motion(true)[1];
    }
    ArticulationHitchState result{
        {front[X] + a.x, front[Y] + a.y, front[Z] + height + (vertical ? vertical->displacement() : 0)},
        {rear[X] + b.x, rear[Y] + b.y, rear[Z] + pin_height},
        {front[VX] - front[YawRate] * a.y + pitch_rate * pin.first_roll_arm.x,
            front[VY] + front[YawRate] * a.x + pitch_rate * pin.first_roll_arm.y, front[VZ] + (vertical ? vertical->speed() : 0)},
        {rear[VX] - rear[YawRate] * b.y + roll->rate * r.x + trailer_pitch_rate * pin.second_pitch_arm.x,
            rear[VY] + rear[YawRate] * b.x + roll->rate * r.y + trailer_pitch_rate * pin.second_pitch_arm.y, rear[VZ] + pin_speed},
        vertical ? std::optional{vertical->force(*roll)} : std::nullopt,
    };
    if (vertical && rear_body.trailer_road_pitch && rear_body.trailer_road_pitch->inverse_inertia) {
        const double displacement = result.trailer_point[2] - result.tractor_point[2];
        const double speed = result.trailer_velocity[2] - result.tractor_velocity[2];
        result.vertical_force = vertical->spec_.stiffness * displacement + vertical->spec_.damping * speed;
    }
    if (joint.roll_hitch) {
        const auto tractor_roll = *tractor_roll_state(tractor);
        const double twist = state.angle - tractor_roll.angle;
        result.roll_moment = joint.roll_hitch->torque(twist, state.rate - tractor_roll.rate);
        if (joint.roll_hitch->free_angle > 0) {
            result.roll_coupling = ArticulationHitchState::RollCoupling{joint.roll_hitch->free_angle,
                joint.roll_hitch->compression(twist), joint.roll_hitch->energy(twist)};
        }
    }
    return result;
}

double PhysicsWorld::articulation_angle(const Articulation& joint) const {
    const double angle = bodies_[joint.pair.second].state[Yaw] - bodies_[joint.pair.first].state[Yaw];
    return std::atan2(std::sin(angle), std::cos(angle));
}

double PhysicsWorld::next_articulation_stop() const {
    double earliest = std::numeric_limits<double>::infinity();
    for (const auto& joint : articulations_) {
        if (!joint.maximum_angle) continue;
        const double rate = bodies_[joint.pair.second].state[YawRate] - bodies_[joint.pair.first].state[YawRate];
        if (std::abs(rate) <= hitch_rate_tolerance) continue;
        const double direction = std::copysign(1.0, rate);
        const double angle = articulation_angle(joint);
        double remaining = joint.maximum_angle - direction * angle;
        if (joint.yaw_cushion) {
            const double onset = joint.yaw_cushion->engagement_angle - direction * angle;
            if (onset > hitch_angle_slop(joint.yaw_cushion->engagement_angle)) remaining = onset;
        }
        earliest = std::min(earliest, elapsed_ + std::max(0.0, remaining / std::abs(rate)));
    }
    return earliest;
}

void PhysicsWorld::advance_trailer_tyres(double dt) {
    for (const auto& joint : articulations_) {
        auto& trailer = bodies_[joint.pair.second];
        auto& s = trailer.state;
        const auto before = accounting_ ? measure(trailer) : Balance{};
        const double c = std::cos(s[Yaw]), n = std::sin(s[Yaw]);
        const double forward = c * s[VX] + n * s[VY];
        const double lateral = -n * s[VX] + c * s[VY] + joint.axle * s[YawRate];
        const double inverse_mass = s[InvMass] + joint.axle * joint.axle * s[InvInertia];
        double impulse;
        if (trailer.trailer_roll && trailer.trailer_roll->grounded()) {
            if (joint.spatial_road_contacts) continue;
            const double speed = std::hypot(s[VX], s[VY]);
            const double load = 9.81 / s[InvMass] * joint.trailer_hitch / (joint.trailer_hitch - joint.axle);
            const double deceleration = s[Slide] * load * s[InvMass];
            const double fraction = speed > 0 ? std::max(0.0, speed - deceleration * dt) / speed : 0;
            s[VX] *= fraction;
            s[VY] *= fraction;
            const double radius = std::hypot(s[Length], s[Width]) / 2;
            s[YawRate] = std::copysign(std::max(0.0, std::abs(s[YawRate]) - deceleration * dt / radius), s[YawRate]);
            if (accounting_) exchange(0, before, measure(trailer));
            continue;
        }
        if (trailer.trailer_roll) {
            auto& roll = *trailer.trailer_roll;
            const auto& spec = roll.spec();
            const double height = roll.tyre_lever(), half_track = spec.track / 2;
            const auto [left_load, right_load] = roll.state().wheel_loads;
            if (const auto axles = trailer_tandem_state(joint.pair.second)) {
                const auto& pitch = trailer.trailer_road_pitch;
                const double cosine = pitch ? std::cos(pitch->angle) : 1;
                std::array<double, 2> stations{}, slips{}, limits{};
                for (std::size_t i = 0; i < stations.size(); ++i) {
                    const auto& axle = (*axles)[i];
                    const auto offset = axle.wheelset ? roll.state().axle_offset : std::array{0.0, 0.0};
                    stations[i] = axle.station;
                    if (pitch) stations[i] = pitch->inverse_inertia ? pitch->point(roll.state(), {axle.station, offset[0], offset[1]})[0] :
                        pitch->axle + (axle.station - pitch->axle) * cosine;
                    slips[i] = -n * s[VX] + c * s[VY] + stations[i] * s[YawRate] + height * roll.rate;
                    const double left_slip = std::atan2(slips[i], std::max(0.1, std::abs(forward - half_track * s[YawRate])));
                    const double right_slip = std::atan2(slips[i], std::max(0.1, std::abs(forward + half_track * s[YawRate])));
                    // Each tandem axle has half of the original group's nominal tyre capacity.
                    const double fraction = 2 * axle.load_fraction;
                    const auto loads = axle.wheelset ? std::array{2 * axle.wheelset->loads[0], 2 * axle.wheelset->loads[1]} :
                        std::array{left_load * fraction, right_load * fraction};
                    const double force = roll.tyre_force(left_slip, joint.cornering_stiffness, s[Slide], loads[0]) +
                        roll.tyre_force(right_slip, joint.cornering_stiffness, s[Slide], loads[1]);
                    limits[i] = std::abs(force) * (dt / 2);
                }
                const double inertia = roll.inertia();
                const auto [a, b] = tandem_tyre_impulses(slips, limits, stations, s[InvMass] + height * height / inertia, s[InvInertia]);
                impulse = a + b;
                s[VX] -= n * impulse * s[InvMass];
                s[VY] += c * impulse * s[InvMass];
                s[YawRate] += (stations[0] * a + stations[1] * b) * s[InvInertia];
                roll.rate += impulse * height / inertia;
                if (accounting_) exchange(0, before, measure(trailer));
                continue;
            }
            const double patch_lateral = lateral + height * roll.rate;
            const double left_slip = std::atan2(patch_lateral, std::max(0.1, std::abs(forward - half_track * s[YawRate])));
            const double right_slip = std::atan2(patch_lateral, std::max(0.1, std::abs(forward + half_track * s[YawRate])));
            const double force = roll.tyre_force(left_slip, joint.cornering_stiffness, s[Slide], left_load) +
                roll.tyre_force(right_slip, joint.cornering_stiffness, s[Slide], right_load);
            const double limit = std::abs(force) * dt;
            const double inertia = roll.inertia();
            impulse = std::clamp(-patch_lateral / (inverse_mass + height * height / inertia), -limit, limit);
            roll.rate += impulse * height / inertia;
        } else {
            const double slip = std::atan2(lateral, std::max(0.1, std::abs(forward)));
            const double axle_load = 9.81 / s[InvMass] * joint.trailer_hitch / (joint.trailer_hitch - joint.axle);
            const double limit = std::min(std::abs(slip) * joint.cornering_stiffness, s[Slide] * axle_load) * dt;
            impulse = std::clamp(-lateral / inverse_mass, -limit, limit);
        }
        s[VX] -= n * impulse * s[InvMass];
        s[VY] += c * impulse * s[InvMass];
        s[YawRate] += joint.axle * impulse * s[InvInertia];
        if (accounting_) exchange(0, before, measure(trailer));
    }
}

void PhysicsWorld::project_articulations(bool prepare_contact) {
    for (auto& joint : articulations_) {
        auto& front = bodies_[joint.pair.first];
        auto& rear = bodies_[joint.pair.second];
        const auto proposal = joint.road_plane ? rear.trailer_roll : std::nullopt;
        const auto project_onto_road = [&] {
            if (proposal) *rear.trailer_roll = *proposal;
            align_articulation_road(joint);
        };
        if (rear.trailer_roll && rear.trailer_roll->grounded()) joint.guided = false;
        if (joint.road_plane) project_onto_road();
        else rear.state[Z] = front.state[Z];
        const double cushion_before = accounting_ ? hitch_yaw_cushion_energy(joint) : 0;
        const bool limited = joint.maximum_angle > 0;
        for (int iteration = 0; iteration < (limited ? 12 : 4); ++iteration) {
            const auto pin = hitch(joint);
            const auto& arm_a = pin.first_arm;
            const auto& arm_b = pin.second_arm;
            auto first = front.contact();
            const auto second = rear.contact();
            if (joint.guided) first.inverse_mass = first.inverse_inertia = 0;
            const PlaneVector error{(second.position.x - first.position.x) + (arm_b.x - arm_a.x),
                (second.position.y - first.position.y) + (arm_b.y - arm_a.y)};
            const double angle = limited ? articulation_angle(joint) : 0;
            if (std::hypot(error.x, error.y) < 1e-9 && std::abs(angle) <= joint.maximum_angle + hitch_angle_slop(joint.maximum_angle)) break;
            const auto correction = limited ? limited_pin_position(first, second, pin, error, angle, joint.maximum_angle) :
                PinCorrection{pin_impulse(first, second, arm_a, arm_b, error), 0};
            const auto impulse = correction.linear;
            front.state[X] -= impulse.x * first.inverse_mass;
            front.state[Y] -= impulse.y * first.inverse_mass;
            front.state[Yaw] -= (arm_a.x * impulse.y - arm_a.y * impulse.x) * first.inverse_inertia;
            rear.state[X] += impulse.x * second.inverse_mass;
            rear.state[Y] += impulse.y * second.inverse_mass;
            rear.state[Yaw] += (arm_b.x * impulse.y - arm_b.y * impulse.x) * second.inverse_inertia;
            if (correction.angular) {
                front.state[Yaw] -= correction.angular * first.inverse_inertia;
                rear.state[Yaw] += correction.angular * second.inverse_inertia;
            }
            if (joint.road_plane) project_onto_road();
        }
        if (accounting_ && joint.yaw_cushion) {
            const double cushion_after = hitch_yaw_cushion_energy(joint);
            if (cushion_after != cushion_before) exchange(0, {0, cushion_before}, {0, cushion_after});
        }
        if (rear.trailer_roll && rear.trailer_roll->grounded()) joint.guided = false;
        auto pin = hitch(joint);
        const bool defer = pin.stop_side && prepare_contact && (involved_[joint.pair.first] || involved_[joint.pair.second]);
        pin.first = 0;
        pin.second = 1;
        if (defer) pin.stop_side = 0;
        ContactBody bodies[]{front.contact(), rear.contact()};
        if (joint.guided) bodies[0].inverse_mass = bodies[0].inverse_inertia = 0;
        const auto front_before = accounting_ ? measure(front) : Balance{};
        const auto rear_before = accounting_ ? measure(rear) : Balance{};
        if (pin.stop_side) {
            double applied = 0;
            solve_pin_stop_velocity(bodies, pin, applied);
            joint.stop_impulse += applied;
        } else {
            solve_pin_velocity(bodies, pin);
        }
        front.apply(bodies[0]);
        rear.apply(bodies[1]);
        if (accounting_) {
            auto after = measure(front);
            const auto rear_after = measure(rear);
            auto before = front_before;
            for (std::size_t i = 0; i < after.size(); ++i) {
                after[i] += rear_after[i];
                before[i] += rear_before[i];
            }
            exchange(0, before, after);
        }
    }
}

void PhysicsWorld::align_articulation_road(Articulation& joint) {
    if (joint.road_strip) {
        align_articulation_road_strip(joint);
        return;
    }
    const auto& road = *joint.road_plane;
    auto& front = bodies_[joint.pair.first];
    auto& rear = bodies_[joint.pair.second];
    const auto slopes = [&](double yaw) {
        const double c = std::cos(yaw), s = std::sin(yaw);
        return PlaneVector{road.gradient.x * c + road.gradient.y * s, -road.gradient.x * s + road.gradient.y * c};
    };
    const auto [grade, across] = slopes(rear.state[Yaw]);
    if (rear.trailer_roll) rear.trailer_roll->set_road_slopes(grade, across, rear.state[Length]);
    const auto roll = rear.trailer_roll ? std::optional{rear.trailer_roll->state()} : std::nullopt;
    const auto [pivot, pivot_z] = roll && roll->phase != TrailerRollPhase::suspension ? roll->contact_pivot() : std::array{0.0, 0.0};
    const auto align = [&](Body& body, double height_offset, double yaw_arm) {
        auto& s = body.state;
        body.elevation_gradient = road.gradient;
        body.elevation_yaw_arm = yaw_arm;
        s[Z] = road.height(s[X], s[Y]) + height_offset;
        s[VZ] = road.gradient.x * s[VX] + road.gradient.y * s[VY] + yaw_arm * s[YawRate];
    };
    align(front, 0, 0);
    align(rear, across * pivot - pivot_z, -grade * pivot);
    if (front.vertical_hitch) {
        front.vertical_hitch->set_road_reference(std::atan(slopes(front.state[Yaw]).x),
            rear.state[Z] + joint.trailer_hitch * grade - front.state[Z],
            rear.state[VZ] + joint.trailer_hitch * across * rear.state[YawRate] - front.state[VZ]);
    }
}

void PhysicsWorld::align_articulation_road_strip(Articulation& joint) {
    auto& front = bodies_[joint.pair.first];
    auto& rear = bodies_[joint.pair.second];
    const auto& road = *joint.road_strip;
    using Support = ArticulationRoadSupport;
    const auto sample = [&](const SweepBody& body, double axle, double side) {
        const double c = std::cos(body.yaw), s = std::sin(body.yaw);
        return road.support(body, {axle * c - side * s, axle * s + side * c});
    };
    const auto align = [](Body& body, const Support& support, double offset) {
        auto& s = body.state;
        body.elevation_gradient = support.gradient;
        body.elevation_yaw_arm = support.yaw_arm;
        s[Z] = support.height - offset;
        s[VZ] = support.gradient.x * s[VX] + support.gradient.y * s[VY] + support.yaw_arm * s[YawRate];
    };
    const auto blend = [](const Support& from, const Support& to, double fraction) {
        const auto at = [&](double a, double b) { return a + (b - a) * fraction; };
        return Support{at(from.height, to.height),
            {at(from.gradient.x, to.gradient.x), at(from.gradient.y, to.gradient.y)}, at(from.yaw_arm, to.yaw_arm)};
    };
    const auto tractor = front.upright_sweep(), trailer = rear.upright_sweep();
    const auto steering_axle = sample(tractor, joint.tractor_front_axle, 0);
    const auto drive_axle = sample(tractor, -joint.tractor_rear_axle, 0);
    const double wheelbase = joint.tractor_front_axle + joint.tractor_rear_axle;
    align(front, blend(drive_axle, steering_axle, joint.tractor_rear_axle / wheelbase), 0);
    if (rear.trailer_road_pitch && rear.trailer_road_pitch->inverse_inertia) {
        rear.elevation_gradient.reset();
        rear.elevation_yaw_arm = 0;
        refresh_tandem_pin(joint, tractor, trailer);
        return;
    }

    const auto support_at = [&](const TrailerRollState& roll, double along) {
        if (roll.phase == TrailerRollPhase::suspension) {
            const double half_track = roll.axle_track / 2;
            return blend(sample(trailer, along, -half_track), sample(trailer, along, half_track), 0.5);
        }
        return sample(trailer, along, roll.contact_pivot()[0]);
    };
    const auto rear_support = [&](const TrailerRollState& roll) {
        const double height = roll.phase == TrailerRollPhase::suspension ? 0 : roll.contact_pivot()[1];
        if (auto& pitch = rear.trailer_road_pitch) {
            const double pivot = roll.contact_pivot()[0];
            const auto tyres = roll.phase == TrailerRollPhase::suspension ? std::array{-roll.axle_track / 2, roll.axle_track / 2} :
                std::array{pivot, pivot};
            if (joint.trailer_tandem) {
                const auto tandem = trailer_tandem_road_chord(road, trailer, joint.axle, joint.trailer_hitch, tyres,
                    *joint.trailer_tandem, rear.trailer_roll->axle_load());
                rear.trailer_tandem = tandem.axles;
                *pitch = tandem.support.pitch;
                align(rear, tandem.support.axle, height);
                return tandem.support.axle;
            }
            const auto chord = trailer_road_chord(road, trailer, joint.axle, joint.trailer_hitch, tyres);
            *pitch = chord.pitch;
            align(rear, chord.axle, height);
            return chord.axle;
        }
        const auto axle = support_at(roll, joint.axle);
        align(rear, axle, height);
        return axle;
    };
    auto& roll = *rear.trailer_roll;
    if (roll.state().phase != TrailerRollPhase::suspension) {
        roll.project_road_profile([&](const TrailerRollState& trial) {
            rear_support(trial);
            auto shape = rear.spatial_box();
            shape.roll = trial;
            const auto hit = spatial_box_road_witness(shape, road);
            return hit ? hit->depth : -1.0;
        });
    }
    const auto state = roll.state();
    const auto axle = rear_support(state);
    const double tractor_pitch = std::atan((steering_axle.height - drive_axle.height) / wheelbase);
    if (const auto& pitch = rear.trailer_road_pitch) {
        const auto local = pitch->point(state, {joint.trailer_hitch, state.axis_offset[0], state.axis_height + state.axis_offset[1]});
        const double scale = std::cos(pitch->angle);
        front.vertical_hitch->set_road_reference(tractor_pitch,
            rear.state[Z] + local[2] - state.axis_height - scale * state.axis_offset[1] - front.state[Z],
            rear.state[VZ] + (local[0] - pitch->axle) * pitch->rate - front.state[VZ], scale, true);
        return;
    }
    const auto pin = support_at(state, joint.trailer_hitch);
    joint.trailer_road_pin_lift = pin.height - axle.height;
    joint.trailer_road_pin_gradient = {pin.gradient.x - axle.gradient.x, pin.gradient.y - axle.gradient.y};
    joint.trailer_road_pin_yaw_arm = pin.yaw_arm - axle.yaw_arm;
    const double pin_speed = joint.trailer_road_pin_gradient.x * rear.state[VX] +
        joint.trailer_road_pin_gradient.y * rear.state[VY] + joint.trailer_road_pin_yaw_arm * rear.state[YawRate];
    front.vertical_hitch->set_road_reference(tractor_pitch,
        rear.state[Z] + joint.trailer_road_pin_lift - front.state[Z],
        rear.state[VZ] + pin_speed - front.state[VZ]);
}

std::array<TrailerTandemAxleMotion, 2> PhysicsWorld::tandem_axle_motion(const Articulation& joint, const SweepBody& trailer) const noexcept {
    const auto& body = bodies_[joint.pair.second];
    const auto& pitch = *body.trailer_road_pitch;
    const auto& roll = *body.trailer_roll;
    const auto support = roll.state();
    const auto& tandem = *joint.trailer_tandem;
    const double half = tandem.spacing / 2;
    return {trailer_tandem_axle_motion(*joint.road_strip, trailer, pitch, support, joint.axle + half, tandem, roll.axle_load()),
        trailer_tandem_axle_motion(*joint.road_strip, trailer, pitch, support, joint.axle - half, tandem, roll.axle_load())};
}

bool PhysicsWorld::has_tyre_step_edges(const Articulation& joint) noexcept {
    return !joint.road_step_spans.empty() && joint.trailer_tandem && joint.trailer_tandem->dynamics &&
        joint.trailer_tandem->dynamics->unsprung && joint.trailer_tandem->dynamics->unsprung->tyre_radius > 0;
}

std::array<TrailerAxleGeometry, 2> PhysicsWorld::tandem_unsprung_geometry(const Articulation& joint, const SweepBody& trailer,
    bool include_edges) const noexcept {
    const auto& body = bodies_[joint.pair.second];
    const auto& pitch = *body.trailer_road_pitch;
    const auto roll = body.trailer_roll->state();
    const double half = joint.trailer_tandem->spacing / 2;
    const auto at = [&](double station, std::size_t index) {
        std::optional<TrailerTyreEdges> edges;
        if (include_edges && has_tyre_step_edges(joint)) {
            const auto& spec = *joint.trailer_tandem->dynamics->unsprung;
            const double loaded = spec.tyre_radius - body.trailer_roll->axle_load() / (2 * spec.tyre_stiffness);
            edges.emplace(TrailerTyreEdges{joint.road_step_spans, spec.tyre_radius, loaded, (*body.unsprung_tandem)[index].elevation});
        }
        const auto axle_roll = roll.phase == TrailerRollPhase::suspension ? (*body.unsprung_tandem)[index].roll : std::nullopt;
        return trailer_unsprung_axle_geometry(*joint.road_strip, trailer, pitch, roll, station, edges, axle_roll);
    };
    return {at(joint.axle + half, 0), at(joint.axle - half, 1)};
}

double PhysicsWorld::kick_unsprung_tandem(const Articulation& joint, const SweepBody& trailer, double dt, std::array<double, 2>& wheel_loads) {
    auto& body = bodies_[joint.pair.second];
    auto& pitch = *body.trailer_road_pitch;
    auto& axles = *body.unsprung_tandem;
    const auto& tandem = *joint.trailer_tandem;
    const auto& spec = *tandem.dynamics->unsprung;
    const double group_load = body.trailer_roll->axle_load();
    const auto geometry = tandem_unsprung_geometry(joint, trailer);
    auto& chassis = *body.trailer_roll;
    const auto roll = chassis.state();
    const bool independent_roll = spec.roll_inertia && roll.phase == TrailerRollPhase::suspension;
    const auto pin = pitch.point(roll, {joint.trailer_hitch, roll.axis_offset[0], roll.axis_height + roll.axis_offset[1]});
    const double pin_load = 9.81 / body.state[InvMass] - group_load;
    const double spring_preload = group_load / 2 - spec.mass_per_axle * 9.81;
    const double heave_gravity = -2 * spring_preload * pitch.sprung_inverse_mass;
    const double pin_pitch = (pin[0] - pitch.axle) * pin_load * pitch.inverse_inertia;
    const double inverse_axle = 1 / spec.mass_per_axle, half = dt / 2;
    auto& s = body.state;
    enum { heave, pitch_rotation, front_elevation, rear_elevation, forward, lateral, yaw, chassis_roll, front_roll, rear_roll, degrees };
    const std::array velocities{s[VZ], pitch.rate, axles[0].rate, axles[1].rate, s[VX], s[VY], s[YawRate], chassis.rate,
        independent_roll ? axles[0].roll->rate : 0, independent_roll ? axles[1].roll->rate : 0};
    auto midpoint = velocities;
    std::array<double, degrees> acceleration{};
    double normal = 0;
    // At fixed geometry each suspension force acts oppositely on the axle
    // and the chassis. Re-evaluate unilateral tyre loads at the shared midpoint.
    for (int iteration = 0; iteration < 8; ++iteration) {
        acceleration = {heave_gravity, pin_pitch};
        wheel_loads = {};
        normal = 0;
        const PlaneVector velocity_change{midpoint[forward] - velocities[forward], midpoint[lateral] - velocities[lateral]};
        const double yaw_change = midpoint[yaw] - velocities[yaw];
        for (std::size_t i = 0; i < axles.size(); ++i) {
            const auto& wheelset = axles[i];
            const auto& shape = geometry[i];
            const auto elevation_index = front_elevation + i, roll_index = front_roll + i;
            const double roll_change = midpoint[roll_index] - velocities[roll_index];
            const double mount_rate = shape.mount_rate + (midpoint[heave] - velocities[heave]) +
                shape.pitch_arm * (midpoint[pitch_rotation] - velocities[pitch_rotation]);
            const double spring = spring_preload + tandem.axle_stiffness * (wheelset.elevation - shape.mount_height) +
                tandem.dynamics->axle_damping * (midpoint[elevation_index] - mount_rate);
            const auto tyre = shape.tyre_loads(wheelset.elevation, midpoint[elevation_index], spec, group_load, velocity_change, yaw_change, roll_change);
            double support = tyre[0] + tyre[1];
            double tyre_moment = 0;
            for (std::size_t side = 0; side < shape.wheels.size(); ++side) {
                const auto& wheel = shape.wheels[side];
                wheel_loads[side] += tyre[side];
                tyre_moment += tyre[side] * wheel.roll_arm;
                if (!wheel.edge) continue;
                const auto& edge = *wheel.edge;
                const double force = edge.load(spec, midpoint[elevation_index], velocity_change, yaw_change, roll_change);
                support += force * edge.normal[2];
                wheel_loads[side] += force * edge.normal[2];
                tyre_moment += force * spatial::dot(edge.normal, edge.roll_arm);
                acceleration[forward] += force * edge.normal[0] * s[InvMass];
                acceleration[lateral] += force * edge.normal[1] * s[InvMass];
                acceleration[yaw] += force * (edge.normal[0] * edge.yaw_arm.x + edge.normal[1] * edge.yaw_arm.y) * s[InvInertia];
            }
            normal += support;
            acceleration[heave] += spring * pitch.sprung_inverse_mass;
            acceleration[pitch_rotation] += spring * shape.pitch_arm * pitch.inverse_inertia;
            acceleration[elevation_index] = (support - spring) * inverse_axle - 9.81;
            if (independent_roll) {
                const double moment = (chassis.spec().stiffness * (roll.angle - wheelset.roll->angle) +
                    chassis.spec().damping * (midpoint[chassis_roll] - midpoint[roll_index])) / 2;
                acceleration[roll_index] = (tyre_moment + moment) / spec.roll_inertia;
                acceleration[chassis_roll] -= moment / chassis.inertia();
            }
        }
        for (std::size_t i = 0; i < midpoint.size(); ++i) midpoint[i] = velocities[i] + half * acceleration[i];
    }
    s[VZ] += dt * acceleration[heave];
    pitch.rate += dt * acceleration[pitch_rotation];
    for (std::size_t i = 0; i < axles.size(); ++i) axles[i].rate += dt * acceleration[front_elevation + i];
    if (independent_roll) {
        chassis.rate += dt * acceleration[chassis_roll];
        for (std::size_t i = 0; i < axles.size(); ++i) axles[i].roll->rate += dt * acceleration[front_roll + i];
    }
    if (has_tyre_step_edges(joint)) {
        s[VX] += dt * acceleration[forward];
        s[VY] += dt * acceleration[lateral];
        s[YawRate] += dt * acceleration[yaw];
    }
    return normal / group_load;
}

double PhysicsWorld::refresh_tandem_pin(const Articulation& joint, const SweepBody& tractor, const SweepBody& trailer) {
    const auto& rear = bodies_[joint.pair.second];
    const auto& pitch = *rear.trailer_road_pitch;
    const auto roll = rear.trailer_roll->state();
    auto& vertical = *bodies_[joint.pair.first].vertical_hitch;
    const auto& road = *joint.road_strip;
    const PlaneVector heading{std::cos(tractor.yaw), std::sin(tractor.yaw)};
    const auto steering = road.support(tractor, {joint.tractor_front_axle * heading.x, joint.tractor_front_axle * heading.y});
    const auto drive = road.support(tractor, {-joint.tractor_rear_axle * heading.x, -joint.tractor_rear_axle * heading.y});
    const double wheelbase = joint.tractor_front_axle + joint.tractor_rear_axle;
    const double fraction = joint.tractor_rear_axle / wheelbase;
    const double elevation = drive.height + fraction * (steering.height - drive.height);
    const auto road_speed = [&](const ArticulationRoadSupport& support) {
        return support.gradient.x * tractor.vx + support.gradient.y * tractor.vy + support.yaw_arm * tractor.yaw_rate;
    };
    const double vz = (1 - fraction) * road_speed(drive) + fraction * road_speed(steering);
    const double target = std::atan((steering.height - drive.height) / wheelbase);
    const auto pin = pitch.point(roll, {joint.trailer_hitch, roll.axis_offset[0], roll.axis_height + roll.axis_offset[1]});
    const double arm = pin[0] - pitch.axle;
    const double scale = std::cos(pitch.angle);
    vertical.set_road_reference(target, trailer.z + pin[2] - roll.axis_height - scale * roll.axis_offset[1] - elevation,
        trailer.vz + arm * pitch.rate - vz, scale, true);
    return arm;
}

void PhysicsWorld::advance_sprung_tandem(const Articulation& joint, double dt) {
    auto& front = bodies_[joint.pair.first];
    auto& rear = bodies_[joint.pair.second];
    auto& vertical = *front.vertical_hitch;
    auto& roll = *rear.trailer_roll;
    auto& pitch = *rear.trailer_road_pitch;
    auto& s = rear.state;
    const auto& tandem = *joint.trailer_tandem;
    const bool tyre_edges = has_tyre_step_edges(joint);
    const bool independent_roll = tandem.dynamics->unsprung && tandem.dynamics->unsprung->roll_inertia > 0;
    const double axle_load = roll.axle_load(), pin_load = 9.81 / s[InvMass] - axle_load;
    const double inverse_heave = pitch.sprung_inverse_mass ? pitch.sprung_inverse_mass : s[InvMass];
    const double reach = std::hypot(s[Length] / 2 + std::abs(pitch.axle), s[Height]);
    const double point_inverse = inverse_heave + reach * reach * pitch.inverse_inertia;
    double limit = std::min(vertical.step_limit(roll, point_inverse), 1 / (4 * std::sqrt(2 * tandem.axle_stiffness * point_inverse)));
    if (const auto& unsprung = tandem.dynamics->unsprung) {
        const double inverse_axle = 1 / unsprung->mass_per_axle;
        const double coupling = 2 * (point_inverse + inverse_axle);
        const double tyre_inverse = inverse_axle + (tyre_edges ? 2 * (inverse_axle + s[InvMass] + reach * reach * s[InvInertia]) : 0);
        const double frequency = std::sqrt(tandem.axle_stiffness * coupling + unsprung->tyre_stiffness * tyre_inverse);
        const double damping = tandem.dynamics->axle_damping * coupling + unsprung->tyre_damping * tyre_inverse;
        limit = std::min(limit, 1 / (8 * std::max(frequency, damping)));
        if (independent_roll) {
            const double roll_inverse = 1 / unsprung->roll_inertia + 1 / roll.spec().inertia;
            const double tyre_arm = roll.spec().track / 2 + unsprung->tyre_radius;
            const double tyre_roll_inverse = tyre_arm * tyre_arm / unsprung->roll_inertia;
            const double stiffness = roll.spec().stiffness * roll_inverse + unsprung->tyre_stiffness * tyre_roll_inverse;
            const double damping = roll.spec().damping * roll_inverse + unsprung->tyre_damping * tyre_roll_inverse;
            limit = std::min(limit, 1 / (8 * std::max(std::sqrt(stiffness), damping)));
        }
    }
    const auto steps = std::ceil(dt / limit);
    const double span = dt / steps, half = span / 2;
    // Sample the tractor at its corresponding time through the outer planar
    // drift. Tyre edges use the trailer's own drift between their force kicks.
    const auto at = [](SweepBody body, double offset) {
        body.x += offset * body.vx;
        body.y += offset * body.vy;
        body.yaw += offset * body.yaw_rate;
        return body;
    };
    const auto trailer_at = [&](double offset) { return at(rear.upright_sweep(), tyre_edges ? 0 : offset); };
    const auto pin_kick = [&](double offset) {
        const double arm = refresh_tandem_pin(joint, at(front.upright_sweep(), offset), trailer_at(offset));
        const VerticalHitch::TrailerResponse response{s[VZ], pitch.rate, inverse_heave, pitch.inverse_inertia, arm};
        vertical.kick(roll, half, &response);
    };
    std::array<double, 2> wheel_loads{};
    const auto ground_kick = [&](double offset) {
        if (rear.unsprung_tandem) return kick_unsprung_tandem(joint, trailer_at(offset), half, wheel_loads);
        const auto pose = roll.state();
        const double preload_arm = pitch.point(pose, {joint.trailer_hitch, pose.axis_offset[0], pose.axis_height + pose.axis_offset[1]})[0];
        const double gravity = -axle_load * s[InvMass];
        const double pitch_acceleration = pin_load * preload_arm * pitch.inverse_inertia;
        const auto [a, b] = tandem_axle_motion(joint, at(rear.upright_sweep(), offset));
        const double damping = tandem.dynamics->axle_damping, midpoint = half / 2;
        const auto demand = [&](const TrailerTandemAxleMotion& axle) {
            return tandem.axle_stiffness * axle.compression + damping *
                (axle.relative_speed - midpoint * (gravity + axle.pitch_arm * pitch_acceleration));
        };
        const auto weight = [&](double arm, double other) {
            return midpoint * damping * (s[InvMass] + arm * other * pitch.inverse_inertia);
        };
        const double aa = 1 + weight(a.pitch_arm, a.pitch_arm), bb = 1 + weight(b.pitch_arm, b.pitch_arm);
        const double ab = weight(a.pitch_arm, b.pitch_arm);
        const double fa = demand(a), fb = demand(b);
        double front_force = a.compression > 0 ? std::max(0.0, fa / aa) : 0;
        double rear_force = b.compression > 0 ? std::max(0.0, fb / bb) : 0;
        // Both dashpots act on the same heave and pitch rates. Solve their
        // midpoint loads together, then remove any wheel requiring tension.
        if (a.compression > 0 && b.compression > 0) {
            if (front_force > 0 && fb <= ab * front_force) rear_force = 0;
            else if (rear_force > 0 && fa <= ab * rear_force) front_force = 0;
            else if (front_force || rear_force) {
                const double determinant = aa * bb - ab * ab;
                front_force = std::max(0.0, (bb * fa - ab * fb) / determinant);
                rear_force = std::max(0.0, (aa * fb - ab * fa) / determinant);
            }
        }
        s[VZ] += half * (gravity + (front_force + rear_force) * s[InvMass]);
        pitch.rate += half * (pitch_acceleration + (a.pitch_arm * front_force + b.pitch_arm * rear_force) * pitch.inverse_inertia);
        return (front_force + rear_force) / axle_load;
    };
    for (double i = 0; i < steps; ++i) {
        const double start = i * span - dt, end = start + span;
        pin_kick(start);
        const double support_ratio = ground_kick(start);
        s[Z] += span * s[VZ];
        pitch.angle += span * pitch.rate;
        if (tyre_edges) {
            s[X] += span * s[VX];
            s[Y] += span * s[VY];
            s[Yaw] += span * s[YawRate];
        }
        const bool suspension = independent_roll && roll.state().phase == TrailerRollPhase::suspension;
        if (rear.unsprung_tandem) for (auto& axle : *rear.unsprung_tandem) {
            axle.elevation += span * axle.rate;
            if (suspension) axle.roll->angle += span * axle.roll->rate;
        }
        refresh_tandem_pin(joint, at(front.upright_sweep(), start + half), at(rear.upright_sweep(), tyre_edges ? -half : start + half));
        vertical.suspend(span);
        roll.advance(span, support_ratio, independent_roll ? std::optional{wheel_loads} : std::nullopt);
        if (independent_roll && (!suspension || roll.state().phase != TrailerRollPhase::suspension)) {
            const auto pose = roll.state();
            for (auto& axle : *rear.unsprung_tandem) axle.roll = AxleRollMotion{pose.axle_angle, pose.rate};
        }
        ground_kick(end);
        pin_kick(end);
    }
}

std::size_t PhysicsWorld::articulation_road_constraints(Articulation& joint, std::size_t road, std::array<GroupContact, 4>& contacts) {
    auto& front = bodies_[joint.pair.first];
    auto& rear = bodies_[joint.pair.second];
    if (!joint.spatial_road_contacts || !front.has_spatial_pitch() || !rear.has_spatial_roll()) return 0;
    const auto surface = joint.road_plane.value_or(ArticulationRoadPlane{{front.state[X], front.state[Y], front.state[Z]}});
    std::size_t count = 0;
    const auto append = [&](std::size_t index, Body& body) {
        std::array<SweepResult, 2> hits;
        const auto collect = [&] {
            return joint.road_strip ? spatial_box_road_contacts(body.spatial_box(), *joint.road_strip, hits) :
                spatial_box_road_contacts(body.spatial_box(), surface, hits);
        };
        auto found = collect();
        const bool sprung_tandem = body.trailer_road_pitch && body.trailer_road_pitch->inverse_inertia;
        if ((body.vertical_hitch || sprung_tandem) && found) {
            double depth = 0;
            for (std::size_t i = 0; i < found; ++i) depth = std::max(depth, hits[i].depth);
            if (depth > 0) {
                // Repair the normal position error without changing either velocity or horizontal hitch closure.
                const auto before = accounting_ ? measure(body) : Balance{};
                if (sprung_tandem) body.state[Z] += depth;
                else body.vertical_hitch->state.heave += depth;
                if (accounting_) exchange(0, before, measure(body));
                found = collect();
            }
        }
        for (std::size_t i = 0; i < found; ++i) {
            const auto& hit = hits[i];
            auto& contact = contacts[count++];
            contact = {road, index, {hit.x, hit.y}, hit.normal, 0, body.state[Slide]};
            contact.height = hit.z;
            contact.normal_z = hit.normal_z;
            contact.persistent = true;
        }
    };
    append(joint.pair.first, front);
    // The rocking geometry assumes the outside tyre pivot stays on the road.
    if (rear.trailer_roll->grounded() || (rear.trailer_road_pitch && rear.trailer_road_pitch->inverse_inertia)) {
        append(joint.pair.second, rear);
    }
    return count;
}

void PhysicsWorld::record_road_contact(const GroupContact& contact, double time, bool step_face) {
    if (contact.normal_impulse <= 1e-7) return;
    const std::array<double, 3> point{contact.point.x, contact.point.y, contact.height};
    const double closing = -contact.initial_normal_speed;
    const bool impact = closing >= resting_speed;
    // On the resting branch an ideal stationary road does no normal work. The
    // free gravity/suspension step builds inward velocity before we impose support.
    const double energy = impact ? contact.dissipated_energy : contact.dissipated_energy - contact.dissipated_normal_energy;
    auto& load = bodies_[contact.second].road_load;
    if (!load) load.emplace();
    const double total = load->normal_impulse + contact.normal_impulse;
    for (std::size_t axis = 0; axis < point.size(); ++axis) {
        load->point[axis] += (point[axis] - load->point[axis]) * (contact.normal_impulse / total);
    }
    load->normal_impulse = total;
    load->tangent_impulse += contact.tangent_impulse;
    load->energy += energy;
    if (impact) {
        load->impact_energy += energy;
        road_impacts_.push_back({contact.second, point, time, closing, std::hypot(closing, contact.initial_tangent_speed),
            contact.normal_impulse, contact.tangent_impulse, energy, {contact.normal.x, contact.normal.y, *contact.normal_z}, step_face});
    }
}

void PhysicsWorld::solve_articulation_road(double time, bool defer_involved) {
    for (auto& joint : articulations_) {
        if (!joint.spatial_road_contacts) continue;
        const auto [a, b] = joint.pair;
        if (defer_involved && (involved_[a] || involved_[b])) continue;
        if (!joint.road_step_spans.empty()) project_road_step_overlaps(joint);
        std::array<GroupContact, 4> contacts;
        const auto count = articulation_road_constraints(joint, 2, contacts);
        if (!count) continue;
        auto& front = bodies_[a];
        auto& rear = bodies_[b];
        ContactBody local[]{front.contact(), rear.contact(), {}};
        if (!joint.road_plane) local[2].vertical_velocity = front.state[VZ];
        bool closing = false;
        for (std::size_t i = 0; i < count; ++i) {
            auto& contact = contacts[i];
            contact.second = contact.second == a ? 0 : 1;
            const auto velocity = spatial_contact_velocity(local[contact.second], contact.point, contact.height);
            const double approach = velocity[0] * contact.normal.x + velocity[1] * contact.normal.y +
                (velocity[2] - local[2].vertical_velocity) * *contact.normal_z;
            closing |= approach < -1e-8;
        }
        if (!closing) continue;
        auto pin = hitch(joint);
        pin.first = 0;
        pin.second = 1;
        double stop_impulse = 0;
        solve_contact_group(local, contacts.data(), count, 4 * group_iterations, &pin, 1, &stop_impulse);
        front.apply(local[0]);
        rear.apply(local[1]);
        joint.stop_impulse += stop_impulse;
        joint.guided = false;
        rebuild_after_move_ = true;
        for (std::size_t i = 0; i < count; ++i) {
            auto& contact = contacts[i];
            contact.second = contact.second == 0 ? a : b;
            record_road_contact(contact, time);
        }
    }
}

void PhysicsWorld::clear_effects(std::size_t index) {
    bodies_[index].ragdoll.reset();
    bodies_[index].rider.reset();
}

void PhysicsWorld::start_pedestrian_impact(RagdollSpec spec) {
    pedestrian_impact_ = std::make_unique<PedestrianImpact>(std::move(spec));
}

std::vector<double> PhysicsWorld::advance_pedestrian_impact(double time, bool run, const double* points) {
    if (!pedestrian_impact_) throw std::invalid_argument("No pedestrian impact was configured");
    auto& impact = *pedestrian_impact_;
    if (points) impact.set_points(points);
    if (run) impact.run(time);
    else impact.step_to(time);
    std::vector<double> out;
    impact.append_state(out, true);
    return out;
}

std::vector<double> PhysicsWorld::ragdolls() const {
    std::vector<double> rows;
    for (std::size_t i = 0; i < bodies_.size(); ++i) {
        if (const auto* impact = bodies_[i].ragdoll.get()) {
            const auto& spec = impact->spec;
            rows.insert(rows.end(), {double(i), spec.height, spec.mass, spec.heading, spec.ground_z});
            impact->append_state(rows, false);
        }
    }
    return rows;
}

std::vector<double> PhysicsWorld::riders() const {
    std::vector<double> rows;
    for (std::size_t i = 0; i < bodies_.size(); ++i) {
        if (const auto* r = bodies_[i].rider.get()) {
            rows.insert(rows.end(), {double(i), double(r->outcome), double(r->phase), r->x, r->y, r->z,
                r->yaw, r->vx, r->vy, r->vz, r->pitch, r->roll, r->airtime});
        }
    }
    return rows;
}

void PhysicsWorld::set_shape(std::size_t index, SweepShape shape) {
    bodies_[index].shape = std::move(shape);
}

void PhysicsWorld::sync(const double* states) {
    for (auto& body : bodies_) {
        if (states[0] != 0) {
            if (body.ragdoll && (states[1 + Static] || !std::equal(states + 1, states + 1 + Length, body.state.begin()))) {
                body.ragdoll.reset();
            }
            std::copy_n(states + 1, body.state.size(), body.state.begin());
        }
        states += physics_body_stride;
    }
}

void PhysicsWorld::read(double* states) const {
    for (std::size_t i = 0; i < bodies_.size(); ++i) {
        const auto& body = bodies_[i];
        std::copy_n(body.state.data(), rigid_body_stride, states + 1);
        std::copy_n(body.state.data() + rigid_body_stride, body.state.size() - rigid_body_stride, states + 1 + rigid_body_stride);
        write_guardrail_span_section(i, states + 1);
        states += physics_body_stride;
    }
}

void PhysicsWorld::begin_step(double restitution, double friction, bool accounting, const double* rows, std::size_t count,
    const double* config, double clock_origin) {
    material_ = {restitution, friction};
    accounting_ = accounting;
    damage_enabled_ = config[0] != 0;
    deform_ = config[1] != 0;
    detach_ = config[2] != 0;
    time_ = config[3];
    clock_origin_ = clock_origin;
    origin_x_ = config[4];
    origin_y_ = config[5];
    materials_.clear();
    sustained_.clear();
    guardrail_joint_failures_.clear();
    guardrail_panel_folds_.clear();
    guardrail_post_failures_.clear();
    guardrail_post_cracks_.clear();
    guardrail_releases_.clear();
    guardrail_span_releases_.clear();
    for (std::size_t i = 0; i < count; ++i, rows += physics_material_stride) {
        Pair pair{static_cast<std::size_t>(rows[0]), static_cast<std::size_t>(rows[1])};
        if (pair.second < pair.first) std::swap(pair.first, pair.second);
        materials_[pair] = {rows[2], rows[3]};
    }
}

void PhysicsWorld::sync_vehicles(const double* rows) {
    for (auto& body : bodies_) {
        if (rows[0]) {
            if (!body.vehicle) body.vehicle = std::make_unique<VehicleState>();
            body.vehicle->sync(rows);
            body.vehicle->axle_suspension = body.guardrail_vehicle_geometry
                ? body.guardrail_vehicle_geometry->axle_suspension : std::nullopt;
            body.vehicle->heave = {};
            body.vehicle->wheel_assembly_mass = body.guardrail_vehicle_geometry && body.guardrail_vehicle_geometry->wheel_assembly
                ? body.guardrail_vehicle_geometry->wheel_assembly->mass : 0;
            body.vehicle->tyre_compliance = body.guardrail_vehicle_geometry && body.guardrail_vehicle_geometry->wheel_assembly
                ? body.guardrail_vehicle_geometry->wheel_assembly->tyre_compliance : std::nullopt;
            const auto* geometry = body.guardrail_vehicle_geometry ? &*body.guardrail_vehicle_geometry : nullptr;
            const auto* wheel = geometry && geometry->wheel_assembly ? &*geometry->wheel_assembly : nullptr;
            body.vehicle->four_corner_road_support = geometry && (geometry->released_beam_contacts || (wheel && wheel->unsprung_vertical));
            body.vehicle->unsprung_wheels.reset();
            body.vehicle->road_support_history.reset();
            if (wheel && wheel->unsprung_vertical) body.vehicle->unsprung_wheels.emplace();
            if (wheel && wheel->record_road_support) body.vehicle->road_support_history.emplace();
            body.vehicle->mass_center_x = body.mass_center.x;
            body.vehicle->mass_center_y = body.mass_center.y;
            initialize_guardrail_wheel_spin(body);
        } else {
            body.vehicle.reset();
        }
        if (body.guardrail_vehicle_geometry) refresh_guardrail_chassis_hull(body);
        rows += vehicle_input_stride;
    }
}

void PhysicsWorld::read_vehicles(double* rows) const {
    for (const auto& body : bodies_) {
        if (body.vehicle && body.vehicle->stepped) {
            const auto& data = body.vehicle->output;
            std::copy(data.begin(), data.end(), rows);
        } else rows[0] = 0;
        if (body.has_guardrail_suspension()) {
            const auto& v = *body.vehicle;
            // The contact solver may have moved the suspension after the last tyre evaluation.
            const double state[]{4, v.steer, v.alpha_front, v.alpha_rear,
                v.pitch, v.pitch_rate, v.roll, v.roll_rate, v.ax, v.ay};
            std::copy(std::begin(state), std::end(state), rows);
        } else if (body.vehicle && body.vehicle->hitch_roll_axis_height) {
            rows[6] = body.vehicle->roll;
            rows[7] = body.vehicle->roll_rate;
        }
        rows += vehicle_output_stride;
    }
}

void PhysicsWorld::set_vehicle_static_axle_loads(std::size_t index, std::optional<VehicleAxleLoads> loads) {
    auto& vehicle = bodies_.at(index).vehicle;
    if (!vehicle || (loads && !loads->valid())) {
        throw std::invalid_argument("Static axle loads require a vehicle and positive finite loads");
    }
    vehicle->static_axle_loads = loads;
    if (!loads) vehicle->drive_tandem.reset();
}

std::optional<VehicleAxleLoads> PhysicsWorld::vehicle_axle_loads(std::size_t index) const {
    const auto& vehicle = bodies_.at(index).vehicle;
    if (!vehicle) return std::nullopt;
    return vehicle->stepped ? std::optional{vehicle->axle_loads()} : vehicle->static_axle_loads;
}

void PhysicsWorld::set_vehicle_drive_tandem(std::size_t index, TandemTyres tyres, const std::optional<DriveAxles>& previous) {
    const auto& body = bodies_.at(index);
    const double half_length = body.state[Length] / 2;
    if (!body.vehicle || !body.vehicle->static_axle_loads || body.vehicle->spec.lean || body.vehicle->wheel_spin ||
        body.vehicle->four_corner_road_support || body.vehicle->wheel_assembly_mass > 0 ||
        !tyres.valid(-body.vehicle->spec.b, -half_length, std::min(half_length, body.vehicle->spec.a))) {
        throw std::invalid_argument("Drive tandem requires supported axle stations, static loads and grouped wheel support");
    }
    auto& vehicle = *body.vehicle;
    vehicle.drive_tandem = VehicleState::DriveTandem{tyres, previous ? std::array{(*previous)[0].slip, (*previous)[1].slip} :
        std::array{vehicle.alpha_rear, vehicle.alpha_rear}};
}

std::optional<DriveAxles> PhysicsWorld::vehicle_drive_axles(std::size_t index) const {
    const auto& vehicle = bodies_.at(index).vehicle;
    return vehicle ? vehicle->drive_axles() : std::nullopt;
}

bool PhysicsWorld::set_vehicle_faults(std::size_t index, const double* rows, std::size_t count) {
    auto* vehicle = bodies_[index].vehicle.get();
    if (!vehicle) return false;
    vehicle->set_faults(rows, count);
    return true;
}

bool PhysicsWorld::step_vehicle(double dt, double time, bool integrate) {
    if (bodies_.size() != 1 || !bodies_.front().vehicle) return false;
    auto& body = bodies_.front();
    if (dt != 0) body.vehicle->step(body.state.data(), dt, time, integrate);
    return true;
}

void PhysicsWorld::advance_dynamics(double dt, bool tyres, bool wreck_planar_speed, double wreck_brake) {
    for (std::size_t i = 0; i < bodies_.size(); ++i) {
        auto& body = bodies_[i];
        const auto& s = body.state;
        if (s[Static] != 0 || body.ragdoll || is_guardrail_span_follower(i)) continue;
        if (shares_campbell_body({i, i})) {
            if (body.has_guardrail_suspension()) {
                auto& v = *body.vehicle;
                const auto& spec = v.spec;
                if (v.has_corner_suspension()) {
                    const auto before = accounting_ ? measure(body) : Balance{};
                    v.kick_corner_suspension(dt, 0, 0);
                    if (accounting_) exchange(0, before, measure(body));
                } else {
                    if (v.axle_suspension) v.kick_axle_suspension(dt, 0);
                    else v.pitch_rate -= dt * (spec.pitch_stiffness * v.pitch + spec.pitch_damping * v.pitch_rate) / spec.pitch_inertia;
                    v.roll_rate -= dt * (spec.roll_stiffness * v.roll + spec.roll_damping * v.roll_rate) / spec.roll_inertia;
                }
            }
            continue;
        }
        if (body.articulation && articulations_[*body.articulation].guided) continue;
        if (body.pole || body.guardrail_roll || body.released_wheel) continue;  // Spatial ground impulses are applied while moving the body.
        if (body.support || body.guardrail_released) {
            const auto before = accounting_ ? measure(body) : Balance{};
            const double speed = std::hypot(s[VX], s[VY]);
            const double deceleration = s[Slide] * 9.81;
            const double scale = speed > 0 ? std::max(0.0, speed - deceleration * dt) / speed : 0.0;
            body.state[VX] *= scale;
            body.state[VY] *= scale;
            const double radius = std::hypot(s[Length], s[Width]) / 2;
            body.state[YawRate] = std::copysign(std::max(0.0, std::abs(s[YawRate]) - deceleration * dt / radius), s[YawRate]);
            if (accounting_) exchange(1, before, measure(body));
        } else if (s[Loose] != 0) {
            const auto before = accounting_ ? measure(body) : Balance{};
            double wheel[]{s[VX], s[VY], s[YawRate], std::cos(s[Yaw]), std::sin(s[Yaw]), s[Slide]};
            advance_loose_wheels(wheel, 1, dt, 9.81);
            body.state[VX] = wheel[0];
            body.state[VY] = wheel[1];
            body.state[YawRate] = wheel[2];
            if (accounting_) exchange(1, before, measure(body));
        } else if (tyres && dt != 0 && body.vehicle) {
            const auto before = accounting_ ? measure(body) : Balance{};
            const double pitch = body.vehicle->pitch, roll = body.vehicle->roll;
            const auto reaction = body.vertical_hitch ? body.vertical_hitch->axle_load_reaction() : std::nullopt;
            body.vehicle->step(body.state.data(), dt, time_, false, wreck_planar_speed, reaction, wreck_brake);
            if (body.has_guardrail_suspension()) {
                body.vehicle->pitch = pitch;
                body.vehicle->roll = roll;
            }
            if (accounting_) exchange(0, before, measure(body));
        } else if (body.vehicle && body.vehicle->axle_suspension) {
            if (body.vehicle->has_corner_suspension()) {
                const auto before = accounting_ ? measure(body) : Balance{};
                body.vehicle->kick_corner_suspension(dt, 0, 0);
                if (accounting_) exchange(0, before, measure(body));
            } else body.vehicle->kick_axle_suspension(dt, 0);
        }
    }
    for (auto& span : released_guardrail_spans_) {
        if (span.bending) project_flexible_guardrail_span(span, false);
    }
}

const std::vector<double>& PhysicsWorld::step_world(double dt, double substep, bool tyres, bool wreck_planar_speed, double wreck_brake) {
    road_impacts_.clear();
    for (auto& body : bodies_) {
        if (body.guardrail_vehicle_geometry) body.road_load.reset();
    }
    for (const auto& joint : articulations_) {
        if (!joint.spatial_road_contacts) continue;
        bodies_[joint.pair.first].road_load.reset();
        bodies_[joint.pair.second].road_load.reset();
    }
    bool released = false;
    for (std::size_t i = 0; !dynamic_guardrail_runs_.empty() && i < bodies_.size(); ++i) {
        released |= release_unsupported_guardrail(i, time_);
    }
    if (std::any_of(dynamic_guardrail_runs_.begin(), dynamic_guardrail_runs_.end(),
        [](const auto& run) { return run.spec.release_connected_spans; })) {
        update_guardrail_profiles();
        for (const auto& run : dynamic_guardrail_runs_) {
            for (const auto& span : unsupported_guardrail_spans(run)) {
                release_guardrail_span(span, time_);
                released = true;
            }
        }
    }
    if (released) rebuild_dynamic_guardrail_runs();
    update_guardrail_profiles();
    const double configured_steps = std::max(1.0, std::floor(dt / substep + 0.5));
    const bool compliant = campbell_material_ || std::any_of(bodies_.begin(), bodies_.end(), [](const Body& body) {
        return body.guardrail || (body.state[Static] && body.support && body.support->compression_stiffness > 0) ||
            (body.has_guardrail_suspension() && body.vehicle->axle_suspension && body.vehicle->wheel_assembly_mass > 0);
    });
    double max_step = compliant ? 0.0005 : 0.002;
    for (const auto& joint : articulations_) {
        if (joint.yaw_cushion) {
            const double inverse_yaw_mass = bodies_[joint.pair.first].state[InvInertia] + bodies_[joint.pair.second].state[InvInertia];
            max_step = std::min(max_step, joint.yaw_cushion->step_limit(inverse_yaw_mass));
        }
        if (!joint.roll_hitch) continue;
        max_step = std::min(max_step, joint.roll_hitch->step_limit(*bodies_[joint.pair.second].trailer_roll,
            bodies_[joint.pair.first].vehicle->spec.roll_inertia));
    }
    const bool moving_spatial = std::any_of(bodies_.begin(), bodies_.end(), [](const Body& body) {
        return (body.pole && body.pole->moving()) || (body.guardrail_roll && body.guardrail_roll->motion.moving()) ||
            (body.released_wheel && body.released_wheel->motion.moving());
    });
    const bool flexible_rail = std::any_of(released_guardrail_spans_.begin(), released_guardrail_spans_.end(),
        [](const auto& span) { return span.bending.has_value(); });
    const auto steps = static_cast<std::size_t>(compliant || !articulations_.empty() || moving_spatial || flexible_rail ?
        std::max(configured_steps, std::ceil(dt / max_step)) : configured_steps);
    const double h = dt / steps;
    step_output_.assign(5, 0);
    exchanged_.fill(false);
    exchanges_.fill({});
    for (std::size_t i = 0; i < steps; ++i) {
        step_output_[4] = time_;
        advance_dynamics(h, tyres, wreck_planar_speed, wreck_brake);
        if (!articulations_.empty()) {
            if (tyres) advance_trailer_tyres(h);
            project_articulations();
        }
        step_output_[0] = double(begin_substep(h));
        const auto& records = advance_substep();
        step_output_[1] += records[1];
        step_output_[2] += records[2];
        step_output_.insert(step_output_.end(), records.begin() + 3, records.end());
    }
    const auto& sustained = sustained_contacts();
    step_output_.insert(step_output_.end(), sustained.begin(), sustained.end());
    step_output_[3] = time_;
    for (std::size_t i = 0; i < exchanges_.size(); ++i) {
        if (!exchanged_[i]) continue;
        ContactRow event{7, double(i)};
        std::copy(exchanges_[i].begin(), exchanges_[i].end(), event.begin() + 2);
        step_output_.insert(step_output_.end(), event.begin(), event.end());
    }
    for (std::size_t i = 0; i < bodies_.size(); ++i) {
        auto* vehicle = bodies_[i].vehicle.get();
        if (!vehicle || vehicle->starts.empty()) continue;
        auto& starts = vehicle->starts;
        due_faults_.resize(starts.size());
        const double detected = time_ + 1e-9;
        const auto count = select_due_vehicle_faults(starts.data(), starts.size(), detected, due_faults_.data());
        for (std::size_t j = 0; j < count; ++j) {
            const auto fault = static_cast<std::size_t>(due_faults_[j]);
            starts[fault] = std::numeric_limits<double>::infinity();
            const ContactRow event{8, double(i), double(fault), detected};
            step_output_.insert(step_output_.end(), event.begin(), event.end());
        }
    }
    return step_output_;
}

PhysicsWorld::Material PhysicsWorld::material_for(Pair pair) const {
    if (pair.second < pair.first) std::swap(pair.first, pair.second);
    const auto found = materials_.find(pair);
    return found == materials_.end() ? material_ : found->second;
}

PhysicsWorld::Pair PhysicsWorld::ordered(Pair pair) const {
    if (bodies_[pair.second].id < bodies_[pair.first].id) std::swap(pair.first, pair.second);
    return pair;
}

std::size_t PhysicsWorld::begin_substep(double dt) {
    dt_ = dt;
    resolved_guardrail_post_impacts_.clear();
    resolved_guardrail_beam_impacts_.clear();
    elapsed_ = 0;
    iterations_ = 0;
    resweep_ = false;
    finished_ = false;
    guardrail_rigid_handoffs_.clear();
    candidates_.clear();
    return rebuild_candidates();
}

std::size_t PhysicsWorld::rebuild_candidates() {
    rebuild_after_move_ = false;
    std::vector<std::pair<Pair, std::optional<std::size_t>>> resolved;
    for (const auto& candidate : candidates_) if (candidate.resolved) resolved.emplace_back(candidate.pair, candidate.fixed_piece);
    candidates_.clear();
    hits_.clear();
    broad_phase_rows_.clear();
    const double remaining = dt_ - elapsed_;
    for (const auto& body : bodies_) {
        const auto& s = body.state;
        const auto shape = body.sweep();
        double bottom = shape.z, top = shape.z + shape.height;
        double rotation = body.pole ? body.pole->angular_sweep_speed() * remaining : 0;
        double radius = std::hypot(shape.length, shape.width) / 2;
        if (body.has_anchored_spatial_pole() || (body.pole && body.pole->has_attachment_mass())) {
            radius += std::hypot(shape.x - s[X], shape.y - s[Y]);
        }
        if (body.has_spatial_pole()) {
            const auto local = body.pole->spatial_shape().body;
            radius = std::max(radius, std::hypot(local.length, local.width, local.height) / 2);
            rotation += body.pole->spatial_gravity() * remaining * remaining / 2;
        }
        if (body.guardrail_roll) {
            radius = std::max(radius, body.guardrail_roll->radius);
            rotation += body.guardrail_roll->radius * spatial::norm(body.guardrail_roll->motion.angular_velocity()) * remaining;
        }
        if (body.released_wheel) {
            radius = std::max(radius, body.released_wheel->radius);
            rotation += body.released_wheel->motion.angular_sweep_speed() * remaining;
        }
        if (body.mass_center.x != 0 || body.mass_center.y != 0) {
            radius += std::hypot(body.mass_center.x, body.mass_center.y);
        }
        if (body.has_spatial_roll()) {
            const auto& roll = *body.trailer_roll;
            const auto& spec = roll.spec();
            const double reach = std::hypot(s[Width] / 2,
                std::max(std::abs(s[Height] - spec.axis_height), std::abs(*spec.collision_floor - spec.axis_height)));
            const double pivot_offset = spec.center_of_mass_height ? std::hypot(spec.track / 2, spec.axis_height) : 0;
            rotation += (reach + pivot_offset) * std::abs(roll.rate) * remaining;
            radius += std::hypot(shape.x - s[X], shape.y - s[Y]);
        }
        if (body.has_spatial_pitch()) {
            const auto& pitch = body.vertical_hitch->state;
            const double reach = std::hypot(s[Length] / 2,
                std::max(std::abs(s[Height] - pitch.pitch_axis_height), std::abs(*pitch.collision_floor - pitch.pitch_axis_height)));
            rotation += (reach * std::abs(pitch.pitch_rate) + std::abs(pitch.heave_rate)) * remaining;
            radius += std::hypot(shape.x - s[X], shape.y - s[Y]);
        }
        if (body.trailer_road_pitch) {
            const auto& pitch = *body.trailer_road_pitch;
            const double reach = std::hypot(s[Length] / 2 + std::abs(pitch.axle), s[Height]);
            rotation += reach * std::abs(pitch.rate) * remaining;
        }
        if (body.has_profiled_sprung_chassis()) {
            const auto contact = body.spatial_box();
            const auto bounds = spatial_box_footprint(contact, -std::numeric_limits<double>::infinity(),
                std::numeric_limits<double>::infinity());
            bottom = std::min(bottom, bounds.z);
            top = std::max(top, bounds.z + bounds.height);
            radius = std::max(radius, std::hypot(bounds.length, bounds.width) / 2 + std::hypot(bounds.x - s[X], bounds.y - s[Y]));
            const auto& pose = *contact.sprung_chassis;
            const double reach = std::hypot(body.shell_length() / 2 + std::abs(pose.mass_center.x),
                s[Width] / 2 + std::abs(pose.mass_center.y), std::max(pose.axis_height, s[Height] - pose.axis_height));
            rotation += (reach * (std::abs(pose.pitch_rate) + std::abs(pose.roll_rate)) + std::abs(pose.heave_rate)) * remaining;
        }
        if (body.guardrail_curve) radius = std::max(radius, body.guardrail_curve->radius);
        if (body.released_guardrail_section) {
            const auto [span, index] = *body.released_guardrail_section;
            radius = std::max(radius, released_guardrail_spans_[span].sections[index].radius);
        }
        radius = radius + std::hypot(s[VX], s[VY]) * remaining + 0.05 + rotation;
        const double height = body.has_profiled_sprung_chassis() ? top - bottom : shape.height;
        const double row[]{s[X], s[Y], bottom - rotation, height + 2 * rotation, s[VZ], radius, s[Static], s[Ignore]};
        broad_phase_rows_.insert(broad_phase_rows_.end(), std::begin(row), std::end(row));
    }
    collect_candidate_pairs(broad_phase_rows_.data(), bodies_.size(), cell_size, broad_phase_);
    const auto append = [&](Pair pair, const ArticulationCab* cab, bool spatial_external, std::optional<std::size_t> piece = std::nullopt) {
        const auto key = ordered(pair);
        const bool previous = std::any_of(resolved.begin(), resolved.end(), [&](const auto& entry) {
            // Once released, the free pole returns to a single compound sweep.
            return entry.first == pair && (!piece || entry.second == piece);
        });
        candidates_.push_back({pair, bodies_[key.first].id + u"|" + bodies_[key.second].id, previous, cab, spatial_external, piece});
        sweep_pair(candidates_.size() - 1);
    };
    const auto spatial_enabled = [&](const Body& body) {
        return body.has_profiled_sprung_chassis() || body.requests_spatial_front() || body.trailer_road_pitch.has_value() ||
            (body.articulation && articulations_[*body.articulation].spatial_external_contacts);
    };
    const auto& pairs = broad_phase_.pairs;
    for (std::size_t i = 0; i < pairs.size(); i += 3) {
        const Pair pair{pairs[i], pairs[i + 1]};
        if (pair.first == pair.second) continue;  // a hash collision of two cells pairs a long body with itself
        auto& a = bodies_[pair.first];
        auto& b = bodies_[pair.second];
        if (a.ragdoll || b.ragdoll || is_guardrail_span_follower(pair.first) || is_guardrail_span_follower(pair.second)) continue;
        if (a.articulation && a.articulation == b.articulation) continue;
        if (guardrail_beam_pair(a, b) || guardrail_beam_pair(b, a)) continue;
        const auto* flexible = flexible_guardrail_span(pair.first);
        if (flexible && flexible == flexible_guardrail_span(pair.second)) {
            const auto first = a.released_guardrail_section->second, second = b.released_guardrail_section->second;
            if (first + 1 == second || second + 1 == first) continue;
        }
        const bool vertical_crush_pair = (!a.localized_spatial_crush.empty() || !b.localized_spatial_crush.empty()) &&
            std::abs(a.state[VZ] - b.state[VZ]) > 1e-9;
        const bool spatial = (spatial_enabled(a) || spatial_enabled(b) || vertical_crush_pair || a.guardrail_roll || b.guardrail_roll ||
            a.released_wheel || b.released_wheel || a.has_spatial_pole() || b.has_spatial_pole() ||
            a.has_anchored_spatial_pole() || b.has_anchored_spatial_pole()) &&
            a.supports_spatial_box() && b.supports_spatial_box();
        Body* loose = a.state[Ignore] == pair.second ? &a : b.state[Ignore] == pair.first ? &b : nullptr;
        if (loose) {
            SweepResult overlap;
            if (spatial ? overlap_spatial_boxes(a.spatial_box(), b.spatial_box(), overlap) :
                overlap_shape(a.sweep(), a.shape, b.sweep(), b.shape, overlap)) continue;
            loose->state[Ignore] = -1;
        }
        const auto gate = pairs[i + 2];
        if (gate == 0) continue;
        if (gate == 2 && std::hypot(a.state[X] - b.state[X], a.state[Y] - b.state[Y]) >
            broad_phase_rows_[pair.first * broad_phase_input_stride + 5] + broad_phase_rows_[pair.second * broad_phase_input_stride + 5]) continue;
        const auto& pole = a.has_anchored_spatial_pole() ? a : b;
        const auto* pieces = spatial && !deform_ && pole.has_anchored_spatial_pole() && pole.support && pole.support->group_release &&
            pole.support->compression_stiffness > 0 ? pole.spatial_box().crush_pieces : nullptr;
        if (pieces) {
            for (std::size_t piece = 0; piece < pieces->size(); ++piece) append(pair, nullptr, true, piece);
        } else {
            append(pair, nullptr, spatial);
        }
    }
    for (const auto& joint : articulations_) {
        if (joint.self_contact) append(joint.pair, &*joint.self_contact, false);
    }
    return candidates_.size();
}

void PhysicsWorld::kick_roll_hitches(double dt) {
    for (const auto& joint : articulations_) {
        if (!joint.roll_hitch) continue;
        auto& front = bodies_[joint.pair.first];
        auto& rear = bodies_[joint.pair.second];
        auto& v = *front.vehicle;
        const auto tractor_before = accounting_ ? measure(front) : Balance{};
        const auto trailer_before = accounting_ ? measure(rear) : Balance{};
        joint.roll_hitch->kick(v.roll + tractor_road_bank(joint), v.roll_rate, v.spec.roll_inertia, *rear.trailer_roll, dt);
        if (accounting_) {
            exchange(0, tractor_before, measure(front));
            exchange(0, trailer_before, measure(rear));
        }
    }
}

double PhysicsWorld::hitch_yaw_cushion_energy(const Articulation& joint) const {
    if (!joint.yaw_cushion) return 0;
    const double compression = std::max(0.0, std::abs(articulation_angle(joint)) - joint.yaw_cushion->engagement_angle);
    return 0.5 * joint.yaw_cushion->stiffness * compression * compression;
}

void PhysicsWorld::kick_hitch_yaw_cushions(double dt) {
    for (auto& joint : articulations_) {
        if (!joint.yaw_cushion) continue;
        const double angle = articulation_angle(joint);
        if (std::abs(angle) <= joint.yaw_cushion->engagement_angle) continue;
        auto& front = bodies_[joint.pair.first];
        auto& rear = bodies_[joint.pair.second];
        ContactBody bodies[]{front.contact(), rear.contact()};
        if (joint.guided) bodies[0].inverse_mass = bodies[0].inverse_inertia = 0;
        auto pin = hitch(joint);
        pin.first = 0;
        pin.second = 1;
        const auto before_front = accounting_ ? measure(front) : Balance{};
        const auto before_rear = accounting_ ? measure(rear) : Balance{};
        const auto applied = apply_hitch_yaw_cushion(bodies, pin, *joint.yaw_cushion, angle, dt);
        front.apply(bodies[0]);
        rear.apply(bodies[1]);
        joint.yaw_cushion_totals.impulse += applied.impulse;
        joint.yaw_cushion_totals.damping_work += applied.damping_work;
        if (accounting_) {
            exchange(0, before_front, measure(front));
            exchange(0, before_rear, measure(rear));
        }
    }
}

void PhysicsWorld::move(double dt, bool prepare_contact) {
    if (dt <= 0) {
        if (dt == 0 && !campbell_contacts_.empty()) advance_campbell(0);
        return;
    }
    kick_roll_hitches(dt / 2);
    kick_hitch_yaw_cushions(dt / 2);
    const auto total_cushion_energy = [&] {
        double energy = 0;
        if (accounting_) for (const auto& joint : articulations_) energy += hitch_yaw_cushion_energy(joint);
        return energy;
    };
    const double cushion_before = total_cushion_energy();
    for (std::size_t i = 0; i < bodies_.size(); ++i) {
        if (is_guardrail_span_follower(i)) continue;
        auto& body = bodies_[i];
        const double prior_height = body.state[Z];
        if (body.rider) {
            const double peak = body.vehicle ? body.vehicle->env.peak : 0.9;
            step_rider(*body.rider, dt, rider_slide_mu * std::clamp(peak / 0.9, 0.12, 1.15));
        }
        if (body.ragdoll) {
            const auto before = accounting_ ? measure(body) : Balance{};
            auto& impact = *body.ragdoll;
            impact.step_to(impact.clock + dt);
            const auto center = impact.center(), velocity = impact.velocity();
            auto& state = body.state;
            state[X] = center[0];
            state[Y] = center[1];
            state[Z] = impact.base();
            state[Yaw] = impact.spec.heading;
            state[VX] = velocity[0];
            state[VY] = velocity[1];
            state[VZ] = velocity[2];
            state[YawRate] = 0;
            if (accounting_) exchange(3, before, measure(body));
        } else if (body.pole) {
            if (!body.pole->moving()) continue;
            const auto before = accounting_ ? measure(body) : Balance{};
            body.pole->advance(dt, clock_origin_ + time_ + elapsed_);
            body.sync_pole();
            if (accounting_) exchange(1, before, measure(body));
        } else if (body.guardrail_roll) {
            if (const auto* span = flexible_guardrail_span(i); span && span->bending->spatial) continue;
            if (!body.guardrail_roll->motion.moving()) continue;
            const auto before = accounting_ ? measure(body) : Balance{};
            body.guardrail_roll->motion.advance(dt);
            body.sync_guardrail_roll();
            if (accounting_) exchange(1, before, measure(body));
        } else if (body.released_wheel) {
            auto& motion = body.released_wheel->motion;
            if (!motion.moving()) continue;
            const auto before = accounting_ ? measure(body) : Balance{};
            motion.advance(dt, clock_origin_ + time_ + elapsed_);
            body.sync_released_wheel();
            if (accounting_) exchange(1, before, measure(body));
        } else if (body.state[Static] == 0 && !flexible_guardrail_span(i) &&
            !(body.unsprung_tandem && has_tyre_step_edges(articulations_[*body.articulation]))) {
            advance_rigid_bodies(body.state.data(), 1, dt);
        }
        if (body.has_guardrail_suspension() && body.state[Static] == 0) {
            const bool ledger = accounting_ && body.vehicle->axle_suspension;
            const auto before = ledger ? measure(body) : Balance{};
            body.vehicle->pitch += dt * body.vehicle->pitch_rate;
            body.vehicle->roll += dt * body.vehicle->roll_rate;
            body.vehicle->heave.displacement += dt * body.vehicle->heave.rate;
            body.vehicle->advance_unsprung_wheels(dt, clock_origin_ + time_ + elapsed_);
            if (ledger) exchange(0, before, measure(body));
        }
        if (body.vehicle && body.vehicle->hitch_roll_axis_height) {
            const auto& joint = articulations_[*body.articulation];
            auto& trailer = bodies_[joint.pair.second];
            const auto tractor_before = accounting_ ? measure(body) : Balance{};
            const auto trailer_before = accounting_ ? measure(trailer) : Balance{};
            const auto& s = body.state;
            const double lateral_acceleration = joint.guided ? (s[VX] * std::cos(s[Yaw]) + s[VY] * std::sin(s[Yaw])) * s[YawRate] : body.vehicle->ay;
            body.vehicle->advance_hitch_roll(dt, lateral_acceleration);
            if (accounting_) {
                exchange(0, tractor_before, measure(body));
                exchange(0, trailer_before, measure(trailer));
            }
        }
        if (body.trailer_roll) {
            if (body.trailer_road_pitch && body.trailer_road_pitch->inverse_inertia) {
                body.state[Z] = prior_height;
                continue;
            }
            auto before = accounting_ ? measure(body) : Balance{};
            auto* tractor = body.articulation ? &bodies_[articulations_[*body.articulation].pair.first] : nullptr;
            if (tractor && tractor->vertical_hitch) {
                if (accounting_) before[1] += tractor->vertical_hitch->tractor_energy();
                tractor->vertical_hitch->advance(*body.trailer_roll, dt);
            } else body.trailer_roll->advance(dt);
            if (accounting_) {
                auto after = measure(body);
                if (tractor && tractor->vertical_hitch) after[1] += tractor->vertical_hitch->tractor_energy();
                exchange(0, before, after);
            }
        }
    }
    for (const auto& joint : articulations_) {
        if (!joint.trailer_tandem || !joint.trailer_tandem->dynamics) continue;
        const auto& front = bodies_[joint.pair.first];
        const auto& rear = bodies_[joint.pair.second];
        auto before = accounting_ ? measure(rear) : Balance{};
        if (accounting_) before[1] += front.vertical_hitch->tractor_energy();
        advance_sprung_tandem(joint, dt);
        if (accounting_) {
            auto after = measure(rear);
            after[1] += front.vertical_hitch->tractor_energy();
            exchange(0, before, after);
        }
    }
    const double cushion_after = total_cushion_energy();
    if (cushion_after != cushion_before) exchange(0, {0, cushion_before}, {0, cushion_after});
    kick_roll_hitches(dt / 2);
    kick_hitch_yaw_cushions(dt / 2);
    if (!released_guardrail_spans_.empty()) advance_flexible_guardrail_spans(dt);
    if (!released_pole_contacts_.empty()) advance_released_pole_contacts(dt);
    if (!campbell_contacts_.empty()) {
        const auto first_new = released_pole_contacts_.size();
        advance_campbell(dt);
        if (released_pole_contacts_.size() > first_new) advance_released_pole_contacts(dt, first_new);
    }
    if (!dynamic_guardrail_runs_.empty()) advance_dynamic_guardrails(dt);
    if (!guardrail_post_colliders_.empty()) advance_guardrail_post_contacts(dt);
    solve_sprung_chassis_road(time_ + elapsed_ + dt, prepare_contact);
    if (!articulations_.empty()) {
        project_articulations(prepare_contact);
        solve_articulation_road(time_ + elapsed_ + dt, prepare_contact);
    }
}

void PhysicsWorld::sweep_pair(std::size_t index) {
    const auto& candidate = candidates_[index];
    const auto& a = bodies_[candidate.pair.first];
    const auto& b = bodies_[candidate.pair.second];
    if (a.ragdoll || b.ragdoll || is_campbell_pair(candidate.pair, candidate.fixed_piece)) return;
    SweepResult hit;
    const double horizon = dt_ - elapsed_ + simultaneous;
    if (candidate.spatial_external) {
        if (sweep_spatial_boxes(a.spatial_box(), b.spatial_box(), horizon, hit, candidate.fixed_piece) && (!candidate.resolved || hit.time > 1e-9)) {
            hits_.push_back({index, elapsed_ + hit.time, hit});
        }
        return;
    }
    if (candidate.cab && candidate.cab->spatial_normal) {
        const auto& joint = articulations_[*a.articulation];
        if (sweep_articulation_contact(articulation_geometry(joint), horizon, hit) && (!candidate.resolved || hit.time > 1e-9)) {
            hits_.push_back({index, elapsed_ + hit.time, hit});
        }
        return;
    }
    auto sweep_a = a.sweep_along(b.sweep(), horizon, candidate.cab), sweep_b = b.sweep_along(a.sweep(candidate.cab), horizon);
    double start = 0;
    if (a.has_spatial_pitch() || b.has_spatial_pitch()) {
        // The pitch solver works in millisecond substeps. Enter the vertical overlap directly
        // when heave brings a chassis into the obstacle slab between two horizontal sweeps.
        const auto entry = [](const SweepBody& lower, const SweepBody& upper) {
            const double closing = lower.vz - upper.vz;
            return closing > 0 ? (upper.z - lower.z - lower.height + 1e-9) / closing : std::numeric_limits<double>::infinity();
        };
        if (sweep_a.z + sweep_a.height <= sweep_b.z) start = entry(sweep_a, sweep_b);
        else if (sweep_b.z + sweep_b.height <= sweep_a.z) start = entry(sweep_b, sweep_a);
        if (start > horizon) return;
        for (auto* sweep : {&sweep_a, &sweep_b}) {
            sweep->x += sweep->vx * start;
            sweep->y += sweep->vy * start;
            sweep->z += sweep->vz * start;
            sweep->yaw += sweep->yaw_rate * start;
        }
    }
    if (!sweep_shape(sweep_a, a.shape, sweep_b, b.shape, horizon - start, hit)) return;
    hit.time += start;
    if ((!candidate.resolved || hit.time > 0) && refine_spatial_contact(a, b, hit, candidate.cab)) {
        hits_.push_back({index, elapsed_ + hit.time, hit});
    }
}

bool PhysicsWorld::refine_spatial_contact(const Body& a, const Body& b, SweepResult& hit, const ArticulationCab* cab) noexcept {
    if (!a.has_spatial_roll() && !b.has_spatial_roll() && !a.has_spatial_pitch() && !b.has_spatial_pitch()) return true;
    const auto heights_at = [&](const Body& body) {
        if (body.trailer_road_pitch) {
            const auto hull = spatial_box_footprint(body.spatial_box(), -std::numeric_limits<double>::infinity(),
                std::numeric_limits<double>::infinity(), hit.time);
            return std::array{hull.z, hull.z + hull.height};
        }
        if (body.has_spatial_pitch()) {
            auto pitch = body.vertical_hitch->state;
            pitch.pitch += pitch.pitch_rate * hit.time;
            pitch.heave += pitch.heave_rate * hit.time;
            const auto hull = tractor_pitch_footprint(body.upright_sweep(), pitch, -std::numeric_limits<double>::infinity(),
                std::numeric_limits<double>::infinity(), &body == &a ? cab : nullptr);
            const double z = hull.z + body.state[VZ] * hit.time;
            return std::array{z, z + hull.height};
        }
        auto hull = body.sweep();
        hull.z += hull.vz * hit.time;
        hull = sweep_band_at(hull, hit.z);
        return std::array{hull.z, hull.z + hull.height};
    };
    const auto fa = heights_at(a), fb = heights_at(b);
    const double lower = std::max(fa[0], fb[0]);
    const double upper = std::min(fa[1], fb[1]);
    if (upper < lower) return false;
    std::array<double, 2> heights{lower, upper};
    for (const Body* body : {&a, &b}) {
        std::optional<std::array<double, 2>> side;
        if (body->trailer_road_pitch) {
            side = spatial_box_heights_at(body->spatial_box(), hit.x, hit.y, hit.time, lower, upper);
        } else if (body->has_spatial_roll()) {
            side = trailer_roll_contact_heights(body->upright_sweep(), body->trailer_roll->state(), hit.x, hit.y, hit.time, lower, upper);
        } else if (body->has_spatial_pitch()) {
            side = tractor_pitch_contact_heights(body->upright_sweep(), body->vertical_hitch->state, hit.x, hit.y, hit.time,
                lower, upper, body == &a ? cab : nullptr);
        } else continue;
        if (!side) return false;
        heights[0] = std::max(heights[0], (*side)[0]);
        heights[1] = std::min(heights[1], (*side)[1]);
    }
    if (heights[1] < heights[0]) return false;
    hit.z = (heights[0] + heights[1]) / 2;
    return true;
}

void PhysicsWorld::sustain(Pair pair, const SweepResult& hit, double jn, double jt, double energy,
    std::optional<HorizontalContactWork> horizontal_work) {
    if (!(energy > 0)) return;
    pair = {guardrail_witness_section(pair.first, {hit.x, hit.y, hit.z}), guardrail_witness_section(pair.second, {hit.x, hit.y, hit.z})};
    auto& row = sustained_[ordered(pair)];
    const double width = std::max(row.hit.width, hit.width);
    row.hit = hit;
    row.hit.width = width;
    row.energy += energy;
    row.impulse += std::hypot(jn, jt);
    row.damage_energy += horizontal_work ? horizontal_work->energy : energy;
}

void PhysicsWorld::record(Pair pair, const SweepResult& hit, double jn, double jt, double closing, double energy, double relative,
    double release_work, double support_damage_work, std::optional<HorizontalContactWork> horizontal_work,
    std::optional<BreakawayTiming> breakaway_timing, double normal_energy) {
    if (!(jn > 0)) return;
    pair = {guardrail_witness_section(pair.first, {hit.x, hit.y, hit.z}), guardrail_witness_section(pair.second, {hit.x, hit.y, hit.z})};
    const bool released_pulse = breakaway_timing && breakaway_timing->peak_compression;
    const bool resting = closing < resting_speed && release_work == 0.0 && !released_pulse;
    if (resting) {
        sustain(pair, hit, jn, jt, energy, horizontal_work);
        if (!accounting_) return;
    }
    auto heading = hit.normal;
    const double horizontal = std::hypot(heading.x, heading.y);
    if (hit.normal_z && horizontal > 1e-9) heading = {heading.x / horizontal, heading.y / horizontal};
    ContactRow row{resting ? 1.0 : 0.0, double(pair.first), double(pair.second),
        time_ + (breakaway_timing ? breakaway_timing->offset : elapsed_),
        hit.x, hit.y, hit.z, hit.normal.x, hit.normal.y, hit.width, jn, jt, closing, energy, relative, double(contact_kind(pair, heading))};
    const auto articulation = bodies_[pair.first].articulation;
    const bool self = articulation && articulation == bodies_[pair.second].articulation;
    if (self) row[16] = physics_contact_articulation_self;
    if (hit.normal_z) {
        if (!self) {
            if (bodies_[pair.first].has_anchored_spatial_pole() || bodies_[pair.second].has_anchored_spatial_pole()) row[16] = physics_contact_anchored_pole;
            else if (bodies_[pair.first].has_spatial_pole() || bodies_[pair.second].has_spatial_pole()) row[16] = physics_contact_fallen_pole;
            else row[16] = physics_contact_spatial_box;
        }
        row[26] = *hit.normal_z;
        row[27] = 1;
    }
    if (release_work > 0) {
        row[15] = 0;  // object
        row[16] = physics_contact_breakaway;
        row[17] = release_work;
        if (breakaway_timing) row[18] = breakaway_timing->duration;
    } else if (released_pulse) {
        row[17] = breakaway_timing->duration;
        row[18] = *breakaway_timing->peak_compression;
        row[19] = breakaway_timing->residual_compression;
        row[21] = breakaway_timing->permanent_shortening[0];
        row[22] = breakaway_timing->permanent_shortening[1];
        row[24] = breakaway_timing->subsequent_pole_impact;
        row[28] = breakaway_timing->interrupted;
        if (breakaway_timing->last_load_time_s) {
            row[20] = *breakaway_timing->last_load_time_s;
            row[23] = 1;
        }
    }
    row[25] = support_damage_work;
    const double available = energy - release_work - support_damage_work;
    const double panel_work = !resting && hit.normal_z && normal_energy > 0 && available > 0 ?
        fold_released_guardrails(pair, hit, std::min(available, normal_energy)) : 0;
    if (!self && !resting && damage_enabled_ && (!horizontal_work || horizontal_work->energy > 0)) {
        const double damage_energy = horizontal_work ? horizontal_work->energy : available;
        impact_damage(row, pair, hit, panel_work > 0 ? std::max(0.0, damage_energy - panel_work) : damage_energy,
            horizontal_work ? horizontal_work->impulse : std::hypot(jn, jt), false);
    }
    output_.insert(output_.end(), row.begin(), row.end());
}

void PhysicsWorld::start_ragdoll(Pair pair, PlaneVector normal, double closing, PlaneVector first, PlaneVector second) {
    if (closing < resting_speed) return;
    if (bodies_[pair.first].effect_kind == pedestrian) {
        std::swap(pair.first, pair.second);
        std::swap(first, second);
        normal = {-normal.x, -normal.y};
    }
    const auto& vehicle = bodies_[pair.first];
    auto& person = bodies_[pair.second];
    if (person.effect_kind != pedestrian || person.ragdoll || person.state[Static] || vehicle.effect_kind < 0 || vehicle.effect_kind > 4) return;
    const auto& car = vehicle.state;
    const auto& ped = person.state;
    const double c = std::cos(car[Yaw]), s = std::sin(car[Yaw]);
    const double speed = first.x * c + first.y * s;
    if (normal.x * c + normal.y * s < 0.6 || speed < resting_speed || std::abs(car[Z] - ped[Z]) > 0.3 ||
        ped[Height] <= 0 || ped[InvMass] <= 0) return;
    const double dx = ped[X] - car[X], dy = ped[Y] - car[Y];
    const double lateral = -dx * s + dy * c;
    if (std::abs(lateral) > car[Width] / 2 + 0.14 * ped[Height] / 1.75) return;
    RagdollSpec spec;
    spec.profile = vehicle.front_profile.empty() ? ragdoll_front(vehicle.effect_kind) : vehicle.front_profile;
    if (vehicle.curved_front && !vehicle.curved_front->sweep_bands.empty()) {
        const auto body = vehicle.upright_sweep();
        const double center = car[Length] / 2 - vehicle.crush.front;
        spec.front = {car[X] + c * center, car[Y] + s * center};
        for (auto& [x, z] : spec.profile) {
            const auto* layer = front_band_at(body, car[Z] + z);
            const double reference = vehicle.has_longitudinal_front ? layer->front_x_at(0) : center;
            x += layer->front_x_at(lateral) - reference;
        }
    } else if (vehicle.curved_front) {
        const double front = FrontPlanform::front_x_at(vehicle.curved_front->outline, lateral);
        spec.front = {car[X] + c * front, car[Y] + s * front};
    } else {
        spec.front = {car[X] + c * car[Length] / 2, car[Y] + s * car[Length] / 2};
    }
    spec.has_longitudinal_front = vehicle.has_longitudinal_front;
    spec.heading = car[Yaw];
    spec.speed = speed;
    spec.width = car[Width];
    spec.origin = {ped[X], ped[Y], 0};
    spec.walk = {second.x, second.y, 0};
    spec.height = ped[Height];
    spec.mass = 1 / ped[InvMass];
    spec.ground_z = ped[Z];
    spec.ground_mu = std::min(0.6, ped[Slide]);
    spec.side_on = std::abs(std::cos(ped[Yaw] - car[Yaw])) < 0.6;
    spec.skip_approach = false;
    person.ragdoll = std::make_unique<PedestrianImpact>(std::move(spec));
}

void PhysicsWorld::start_rider(Body& bike, const Body& other, PlaneVector toward, double closing,
    PlaneVector before, PlaneVector after) {
    if (bike.effect_kind != motorcycle || bike.state[Static] || closing < resting_speed ||
        (bike.rider && bike.rider->phase != RiderPhase::Attached)) return;
    const double yaw = bike.state[Yaw];
    const double forward = std::cos(yaw) * toward.x + std::sin(yaw) * toward.y;
    const auto impact = forward > 0.6 ? RiderImpact::Front : forward < -0.6 ? RiderImpact::Rear : RiderImpact::Side;
    RiderOther kind = RiderOther::Vehicle;
    if (other.state[Static] || other.support) kind = RiderOther::Object;
    else if (other.effect_kind == pedestrian) kind = RiderOther::Pedestrian;
    else if (other.effect_kind == motorcycle || other.effect_kind == bicycle) kind = RiderOther::TwoWheeler;
    else if (other.effect_kind == 3 || other.effect_kind == 4 || other.state[Height] > 2.4) kind = RiderOther::Heavy;
    if (!bike.rider) bike.rider = std::make_unique<RiderState>();
    auto& person = *bike.rider;
    std::uint32_t random = 2166136261U;
    for (char16_t ch : bike.id) random = (random ^ ch) * 16777619U;
    random ^= ++person.crashes * 0x9e3779b1U;
    const auto outcome = choose_rider_outcome(closing, impact, kind, rider_draw(random));
    person.x = bike.state[X];
    person.y = bike.state[Y];
    person.ground_z = bike.state[Z];
    person.yaw = yaw;
    launch_rider(person, outcome, before, after, {-toward.x, -toward.y}, closing,
        {rider_draw(random), rider_draw(random), rider_draw(random)});
}

double PhysicsWorld::release_support(Pair pair, const SweepResult& hit, Material material, ContactResult& result) {
    auto& first = bodies_[pair.first];
    auto& second = bodies_[pair.second];
    const bool first_fixed = first.state[Static] && first.support.has_value();
    const bool second_fixed = second.state[Static] && second.support.has_value();
    if (first_fixed == second_fixed) return 0;
    auto& pole = first_fixed ? first : second;
    const auto support = *pole.support;
    const PlaneVector point{hit.x, hit.y};
    const auto anchored = solve_contact_impulse(first.contact(), second.contact(), point, hit.normal, 0, 0);
    // Inelastic normal compression against the anchored base gives the available work.
    const double available = 0.5 * anchored.normal_impulse * anchored.closing_speed;
    if (!(available > support.remaining_work)) return 0;
    // Remove the fracture work during compression, then complete the impact with both bodies free.
    const double fraction = support.remaining_work / available;
    const double brake = std::sqrt(1 - fraction);
    auto preload = solve_contact_impulse(first.contact(), second.contact(), point, hit.normal, -brake, 0);
    auto& freed = first_fixed ? preload.first : preload.second;
    freed.inverse_mass = support.inverse_mass;
    freed.inverse_inertia = support.inverse_inertia;
    activate_breakaway(pole, clock_origin_ + time_ + elapsed_);
    if (support.allow_fall) {
        result = solve_pole_contact(pair, preload.first, preload.second, hit, material);
    } else {
        result = solve_contact_impulse(preload.first, preload.second, point, hit.normal, material.restitution, material.friction);
    }
    result.normal_impulse += preload.normal_impulse;
    result.dissipated_energy += support.remaining_work;
    result.closing_speed = anchored.closing_speed;
    return support.remaining_work;
}

bool PhysicsWorld::solve_group(const std::vector<RoadStepHit>& steps) {
    const auto remaining = std::remove_if(group_.begin(), group_.end(), [&](const Hit& hit) {
        return solve_wheel_guardrail_beam(candidates_[hit.candidate].pair, hit.geometry);
    });
    if (remaining != group_.end()) {
        group_.erase(remaining, group_.end());
        involved_.assign(bodies_.size(), 0);
        for (const auto& hit : group_) {
            const auto& [a, b] = candidates_[hit.candidate].pair;
            involved_[a] = involved_[b] = 1;
        }
    }
    bool coupled = start_coupled_group();
    if (steps.empty()) coupled |= start_shared_pole_compression();
    if (group_.empty() && steps.empty()) return coupled;
    for (const auto& step : steps) involved_[step.body] = 1;
    const bool interrupted = !campbell_contacts_.empty() && interrupt_campbell_group();
    contact_pins_.clear();
    std::vector<SpatialPinJoint> guardrail_pins;
    for (auto& joint : articulations_) {
        const auto [a, b] = joint.pair;
        if (!involved_[a] && !involved_[b]) continue;
        joint.guided = false;
        involved_[a] = involved_[b] = 1;
        contact_pins_.push_back(hitch(joint));
    }
    for (const auto& span : released_guardrail_spans_) {
        if (!span.bending || std::none_of(span.sections.begin(), span.sections.end(),
            [&](const auto& section) { return involved_[section.index]; })) continue;
        for (const auto& section : span.sections) involved_[section.index] = 1;
        for (std::size_t i = 0; i + 1 < span.sections.size(); ++i) {
            if (span.bending->spatial) guardrail_pins.push_back(spatial_guardrail_pin(span, i));
            else contact_pins_.push_back(guardrail_span_pin(span, i));
        }
    }
    if (group_.size() == 1 && steps.empty() && guardrail_pins.empty() && !interrupted) {
        const auto& hit = group_.front();
        const auto pair = candidates_[hit.candidate].pair;
        const auto& a = bodies_[pair.first];
        const auto& b = bodies_[pair.second];
        if (!hit.settling && hit.geometry.normal_z && (a.has_spatial_pole() || b.has_spatial_pole() ||
                a.has_anchored_spatial_pole() || b.has_anchored_spatial_pole())) {
            const auto material = material_for(pair);
            if (start_subsequent_pole_contact(pair, hit.geometry, material)) return true;
            if (a.has_anchored_spatial_pole() || b.has_anchored_spatial_pole()) {
                const double relative = std::hypot(a.state[VX] - b.state[VX], a.state[VY] - b.state[VY]);
                if (start_breakaway_compression(pair, hit.geometry, relative, material)) return coupled;
            }
        }
    }
    const bool ordinary_pair = guardrail_pins.empty() && group_.size() == 1 && [&] {
        const auto& candidate = candidates_[group_.front().candidate];
        const auto pair = candidate.pair;
        if (candidate.spatial_external && (bodies_[pair.first].has_profiled_sprung_chassis() ||
            bodies_[pair.second].has_profiled_sprung_chassis() || bodies_[pair.first].has_spatial_pole() ||
            bodies_[pair.second].has_spatial_pole() || bodies_[pair.first].has_anchored_spatial_pole() ||
            bodies_[pair.second].has_anchored_spatial_pole())) return false;
        return !bodies_[pair.first].guardrail_roll && !bodies_[pair.second].guardrail_roll &&
            !bodies_[pair.first].released_wheel && !bodies_[pair.second].released_wheel;
    }();
    if (ordinary_pair && steps.empty() && contact_pins_.empty() && !interrupted) {
        const auto& hit = group_.front();
        if (!hit.settling && std::abs(hit.geometry.normal_z.value_or(0)) > 1e-9) {
            const auto pair = candidates_[hit.candidate].pair;
            const auto& a = bodies_[pair.first].state;
            const auto& b = bodies_[pair.second].state;
            if (start_campbell(pair, hit.geometry, std::hypot(a[VX] - b[VX], a[VY] - b[VY]))) return coupled;
        }
    }
    if (ordinary_pair && steps.empty() && contact_pins_.empty() && std::abs(group_.front().geometry.normal_z.value_or(0)) <= 1e-9) {
        const auto& hit = group_.front();
        const auto pair = candidates_[hit.candidate].pair;
        auto& a = bodies_[pair.first];
        auto& b = bodies_[pair.second];
        const auto [restitution, friction] = material_for(pair);
        const double relative = std::hypot(a.state[VX] - b.state[VX], a.state[VY] - b.state[VY]);
        if (!interrupted && !hit.settling && start_breakaway_compression(pair, hit.geometry, relative, {restitution, friction})) return coupled;
        if (!interrupted && start_campbell(pair, hit.geometry, relative)) return coupled;
        const auto first = a.contact(), second = b.contact();
        ContactResult result{};
        const double release_work = release_support(pair, hit.geometry, {restitution, friction}, result);
        if (release_work == 0) {
            result = a.pole || b.pole ? solve_pole_contact(pair, first, second, hit.geometry, {restitution, friction}) :
                solve_contact_impulse(first, second, {hit.geometry.x, hit.geometry.y}, hit.geometry.normal, restitution, friction);
        }
        a.apply(result.first);
        b.apply(result.second);
        const double support_damage = release_work == 0 ? damage_breakaway_support(pair, hit.geometry, result) : 0;
        if (result.normal_impulse > 0) {
            start_ragdoll(pair, hit.geometry.normal, result.closing_speed, first.velocity, second.velocity);
            const auto normal = hit.geometry.normal;
            start_rider(a, b, normal, result.closing_speed, first.velocity, result.first.velocity);
            start_rider(b, a, {-normal.x, -normal.y}, result.closing_speed, second.velocity, result.second.velocity);
        }
        record(pair, hit.geometry, result.normal_impulse, result.tangent_impulse, result.closing_speed,
            result.dissipated_energy, relative, release_work, support_damage);
        return coupled || release_work > 0;
    }

    contact_bodies_.resize(bodies_.size());
    constraints_.clear();
    relative_.clear();
    std::vector<std::size_t> sprung_bodies;
    const auto is_sprung = [&](std::size_t index) {
        return std::find(sprung_bodies.begin(), sprung_bodies.end(), index) != sprung_bodies.end();
    };
    for (const auto& hit : group_) {
        const auto& candidate = candidates_[hit.candidate];
        if (!candidate.spatial_external) continue;
        for (const auto index : {candidate.pair.first, candidate.pair.second}) {
            if (bodies_[index].has_profiled_sprung_chassis() && !is_sprung(index)) sprung_bodies.push_back(index);
        }
    }
    for (const auto& hit : group_) {
        const auto& candidate = candidates_[hit.candidate];
        const auto pair = candidate.pair;
        const auto& a = bodies_[pair.first];
        const auto& b = bodies_[pair.second];
        const auto [restitution, friction] = material_for(pair);
        contact_bodies_[pair.first] = is_sprung(pair.first) ? sprung_chassis_contact(a) : a.contact();
        contact_bodies_[pair.second] = is_sprung(pair.second) ? sprung_chassis_contact(b) : b.contact();
        constraints_.push_back({pair.first, pair.second, {hit.geometry.x, hit.geometry.y},
            hit.geometry.normal, hit.settling || candidate.cab ? 0.0 : restitution, friction});
        constraints_.back().persistent = hit.settling;
        constraints_.back().height = hit.geometry.z;
        constraints_.back().normal_z = hit.geometry.normal_z;
        const auto* first_span = flexible_guardrail_span(pair.first);
        const auto* second_span = flexible_guardrail_span(pair.second);
        if ((first_span && first_span->bending->spatial) || (second_span && second_span->bending->spatial)) {
            constraints_.back().normal_z = hit.geometry.normal_z.value_or(0);
        }
        if (hit.geometry.normal_z) {
            const auto point = constraints_.back().point;
            const auto speed = [&](const Body& body, std::size_t index) {
                return body.has_spatial_pole() ? body.pole->velocity_at({point.x, point.y, hit.geometry.z}) :
                    spatial_contact_velocity(contact_bodies_[index], point, hit.geometry.z);
            };
            const auto first = speed(a, pair.first), second = speed(b, pair.second);
            relative_.push_back(spatial::norm(spatial::sub(first, second)));
        } else if (candidate.cab) {
            const auto first = contact_point_velocity(contact_bodies_[pair.first], constraints_.back().point, hit.geometry.z);
            const auto second = contact_point_velocity(contact_bodies_[pair.second], constraints_.back().point, hit.geometry.z);
            relative_.push_back(std::hypot(first.x - second.x, first.y - second.y));
        } else relative_.push_back(std::hypot(a.state[VX] - b.state[VX], a.state[VY] - b.state[VY]));
    }
    for (const auto& joint : contact_pins_) {
        contact_bodies_[joint.first] = bodies_[joint.first].contact();
        contact_bodies_[joint.second] = bodies_[joint.second].contact();
    }
    std::vector<BreakawayPreload> preloads;
    const bool group_release = preload_breakaway_group(preloads);
    for (auto& constraint : constraints_) {
        const auto spatial = [](Body& body) -> PoleFall* {
            if (body.guardrail_roll) return &body.guardrail_roll->motion;
            if (body.released_wheel) return &body.released_wheel->motion;
            return body.pole && (body.has_spatial_pole() || (body.support && body.support->group_release)) ? &*body.pole : nullptr;
        };
        constraint.first_pole = spatial(bodies_[constraint.first]);
        constraint.second_pole = spatial(bodies_[constraint.second]);
    }
    const auto ordinary_contacts = constraints_.size();
    for (auto& joint : articulations_) {
        const auto [a, b] = joint.pair;
        if (!joint.spatial_road_contacts || (!involved_[a] && !involved_[b])) continue;
        std::array<GroupContact, 4> road;
        const auto count = articulation_road_constraints(joint, contact_bodies_.size(), road);
        if (!count) continue;
        // A static support is local to the constraint solver. Traffic actor indices stay intact.
        ContactBody support{};
        if (!joint.road_plane) support.vertical_velocity = bodies_[a].state[VZ];
        contact_bodies_.push_back(support);
        contact_bodies_[a].roll_axis_z = bodies_[a].contact().roll_axis_z;
        if (bodies_[b].trailer_road_pitch && bodies_[b].trailer_road_pitch->inverse_inertia) {
            const auto current = bodies_[b].contact();
            contact_bodies_[b].roll_axis_z = current.roll_axis_z;
            contact_bodies_[b].guided_pitch_pivot = current.guided_pitch_pivot;
        }
        constraints_.insert(constraints_.end(), road.begin(), road.begin() + count);
    }
    const auto first_road_step = constraints_.size();
    if (!steps.empty()) {
        const auto support = contact_bodies_.size();
        contact_bodies_.push_back({});
        for (const auto& step : steps) {
            const auto& hit = step.hit;
            auto& body = bodies_[step.body];
            if (body.released_wheel) contact_bodies_[step.body] = body.contact();
            auto& constraint = constraints_.emplace_back(GroupContact{support, step.body, {hit.x, hit.y}, hit.normal, 0, body.state[Slide]});
            constraint.height = hit.z;
            constraint.normal_z = hit.normal_z;
            constraint.persistent = true;
            if (body.released_wheel) constraint.second_pole = &body.released_wheel->motion;
        }
    }
    std::vector<double> stop_impulses;
    if (std::any_of(contact_pins_.begin(), contact_pins_.end(), [](const auto& pin) { return pin.stop_side != 0; })) {
        stop_impulses.resize(contact_pins_.size());
    }
    // Opposing contacts on a light, eccentric housing are strongly coupled after release.
    const bool coupled_pole_release = group_release && ordinary_contacts > 1 &&
        std::any_of(constraints_.begin(), constraints_.begin() + ordinary_contacts, [&](const auto& contact) {
            return (contact.first_pole && bodies_[contact.first].anchored_pole) ||
                (contact.second_pole && bodies_[contact.second].anchored_pole);
        });
    solve_contact_group(contact_bodies_.data(), constraints_.data(), constraints_.size(),
        contact_pins_.empty() && guardrail_pins.empty() && !coupled_pole_release ? group_iterations : 4 * group_iterations,
        contact_pins_.data(), contact_pins_.size(), stop_impulses.empty() ? nullptr : stop_impulses.data(),
        guardrail_pins.data(), guardrail_pins.size());
    for (std::size_t i = ordinary_contacts; i < constraints_.size(); ++i) record_road_contact(constraints_[i], time_ + elapsed_, i >= first_road_step);
    bool wheel_step = false;
    for (std::size_t index = 0; index < steps.size(); ++index) {
        const auto& step = steps[index];
        auto& body = bodies_[step.body];
        if (!body.released_wheel) continue;
        wheel_step = true;
        body.sync_released_wheel();
        if (accounting_) {
            const auto& contact = constraints_[first_road_step + index];
            const auto [x, y] = contact.spatial_horizontal_impulse;
            exchange(1, {}, {0, -contact.dissipated_energy, x, y,
                (contact.point.x - origin_x_) * y - (contact.point.y - origin_y_) * x});
        }
        if (step.hit.depth > 1e-7) {
            const auto before = accounting_ ? measure(body) : Balance{};
            const double depth = step.hit.depth + 1e-6;
            body.released_wheel->motion.translate_supported(
                {depth * step.hit.normal.x, depth * step.hit.normal.y, depth * step.hit.normal_z.value_or(0)}, true);
            body.sync_released_wheel();
            if (accounting_) exchange(0, before, measure(body));
        }
        contact_bodies_[step.body] = body.contact();
    }
    constraints_.resize(ordinary_contacts);
    const auto support_damage = damage_breakaway_group(preloads);
    for (std::size_t i = 0; i < stop_impulses.size(); ++i) {
        if (!contact_pins_[i].stop_side) continue;
        articulations_[*bodies_[contact_pins_[i].first].articulation].stop_impulse += stop_impulses[i];
    }
    for (const auto& constraint : constraints_) {
        if (constraint.active && constraint.normal_impulse > 0) {
            const Pair pair{constraint.first, constraint.second};
            auto& a = bodies_[pair.first];
            auto& b = bodies_[pair.second];
            const auto normal = constraint.normal;
            const double closing = -constraint.initial_normal_speed;
            const auto first = a.contact().velocity, second = b.contact().velocity;
            start_ragdoll(pair, normal, closing, first, second);
            start_rider(a, b, normal, closing, first, contact_bodies_[pair.first].velocity);
            start_rider(b, a, {-normal.x, -normal.y}, closing, second, contact_bodies_[pair.second].velocity);
        }
    }
    const auto apply = [&](std::size_t index) {
        if (is_sprung(index)) return;
        const auto* span = flexible_guardrail_span(index);
        if (bodies_[index].has_spatial_pole()) bodies_[index].sync_pole();
        else if (span && span->bending->spatial) bodies_[index].sync_guardrail_roll();
        else bodies_[index].apply(contact_bodies_[index]);
    };
    for (const auto& constraint : constraints_) {
        apply(constraint.first);
        apply(constraint.second);
    }
    for (const auto index : sprung_bodies) apply_sprung_chassis_contact(bodies_[index], contact_bodies_[index]);
    if (!guardrail_pins.empty()) for (const auto& span : released_guardrail_spans_) {
        if (!span.bending || !span.bending->spatial) continue;
        for (const auto& member : span.sections) {
            if (involved_[member.index]) bodies_[member.index].sync_guardrail_roll();
        }
    }
    for (const auto& joint : contact_pins_) {
        bodies_[joint.first].apply(contact_bodies_[joint.first]);
        bodies_[joint.second].apply(contact_bodies_[joint.second]);
    }
    for (std::size_t i = 0; i < group_.size(); ++i) {
        const auto& constraint = constraints_[i];
        const Pair pair{constraint.first, constraint.second};
        const BreakawayPreload preload = preloads.empty() ? BreakawayPreload{} : preloads[i];
        if (!constraint.active && preload.impulse <= 0) continue;
        if (group_[i].settling) {
            sustain(pair, group_[i].geometry, constraint.normal_impulse, constraint.tangent_impulse, constraint.dissipated_energy,
                constraint.horizontal_work);
            continue;
        }
        const double closing = preload.impulse > 0 ? preload.closing : -constraint.initial_normal_speed;
        record(pair, group_[i].geometry, preload.impulse + constraint.normal_impulse, constraint.tangent_impulse,
            closing, preload.work + constraint.dissipated_energy, relative_[i], preload.fracture,
            support_damage.empty() ? 0 : support_damage[i], constraint.horizontal_work, std::nullopt, constraint.dissipated_normal_energy);
    }
    return coupled || group_release || wheel_step || !contact_pins_.empty() || !guardrail_pins.empty();
}

ArticulationContactGeometry PhysicsWorld::articulation_geometry(const Articulation& joint) const {
    const auto& front = bodies_[joint.pair.first];
    const auto& rear = bodies_[joint.pair.second];
    return {front.upright_sweep(), rear.upright_sweep(), front.vertical_hitch->state, rear.trailer_roll->state(),
        *joint.self_contact, rear.trailer_road_pitch};
}

bool PhysicsWorld::articulation_overlap(const Articulation& joint, SweepResult& hit, double tolerance) const {
    const auto& cab = *joint.self_contact;
    if (cab.spatial_normal) return overlap_articulation_contact(articulation_geometry(joint), hit, tolerance);
    const auto& front = bodies_[joint.pair.first];
    const auto& rear = bodies_[joint.pair.second];
    const auto a = front.sweep_along(rear.sweep(), 0, &cab);
    const auto b = rear.sweep_along(front.sweep(&cab), 0);
    if (!overlap_shape(a, {}, b, {}, hit)) return false;
    shape_contact_point(a, {}, b, {}, hit);
    return refine_spatial_contact(front, rear, hit, &cab);
}

void PhysicsWorld::separate_articulation(Articulation& joint) {
    SweepResult hit;
    if (!articulation_overlap(joint, hit)) return;
    auto& front = bodies_[joint.pair.first];
    auto& rear = bodies_[joint.pair.second];
    auto pin = hitch(joint);
    pin.first = 0;
    pin.second = 1;
    ContactBody bodies[]{front.contact(), rear.contact()};
    GroupContact contact{0, 1, {hit.x, hit.y}, hit.normal, 0, material_.friction};
    contact.height = hit.z;
    contact.normal_z = hit.normal_z;
    double stop_impulse = 0;
    solve_contact_group(bodies, &contact, 1, 4 * group_iterations, &pin, 1, &stop_impulse);
    if (contact.normal_impulse > 0) {
        joint.stop_impulse += stop_impulse;
        joint.guided = false;
        front.apply(bodies[0]);
        rear.apply(bodies[1]);
        record(joint.pair, hit, contact.normal_impulse, contact.tangent_impulse, -contact.initial_normal_speed,
            contact.dissipated_energy, std::hypot(contact.initial_normal_speed, contact.initial_tangent_speed));
    }

    const double inverse_mass = front.state[InvMass] + rear.state[InvMass];
    if (inverse_mass <= 0) return;
    for (int iteration = 0; iteration < 8 && hit.depth > 0.0005; ++iteration) {
        if (hit.normal_z) {
            auto first = front.contact(), second = rear.contact();
            // Keep the trailer on its current suspension/road support during the position projection.
            second.inverse_roll_inertia = 0;
            GroupContact overlap{0, 1, {hit.x, hit.y}, hit.normal, 0, 0};
            overlap.height = hit.z;
            overlap.normal_z = hit.normal_z;
            const auto shift = spatial_pin_position(first, second, hitch(joint), overlap, hit.depth - 0.0001);
            const auto& [a, b] = shift;
            const double angular = std::max({std::abs(a.yaw_rate), std::abs(b.yaw_rate), std::abs(a.roll_rate), std::abs(b.pitch_rate)});
            const double vertical = std::max(std::abs(a.vertical_velocity), std::abs(b.vertical_velocity));
            const double scale = 1 / std::max({1.0, angular / 0.04, vertical / 0.04});
            if (angular < 1e-10 && vertical < 1e-10) break;
            joint.guided = false;
            front.state[Yaw] += scale * a.yaw_rate;
            rear.state[Yaw] += scale * b.yaw_rate;
            front.vertical_hitch->state.pitch += scale * a.roll_rate;
            front.vertical_hitch->state.heave += scale * a.vertical_velocity;
            if (rear.trailer_road_pitch && rear.trailer_road_pitch->inverse_inertia) {
                rear.state[Z] += scale * b.vertical_velocity;
                rear.trailer_road_pitch->angle += scale * b.pitch_rate;
            }
        } else {
            const auto before = hitch(joint);
            const double x = hit.x - front.state[X] - before.first_arm.x;
            const double y = hit.y - front.state[Y] - before.first_arm.y;
            const double derivative = x * hit.normal.y - y * hit.normal.x;
            if (std::abs(derivative) < 1e-5) break;
            double fold = std::clamp((hit.depth - 0.0001) / derivative, -0.08, 0.08);
            if (joint.maximum_angle) {
                const double angle = articulation_angle(joint);
                fold = std::clamp(angle + fold, -joint.maximum_angle, joint.maximum_angle) - angle;
            }
            if (!fold) break;
            const auto mobility = [](const Body& body, PlaneVector arm) {
                const auto& row = body.state;
                if (!row[InvMass] || !row[InvInertia]) return 0.0;
                return 1 / (1 / row[InvInertia] + (arm.x * arm.x + arm.y * arm.y) / row[InvMass]);
            };
            const double a = mobility(front, before.first_arm), b = mobility(rear, before.second_arm);
            if (!(a + b > 0)) break;
            joint.guided = false;
            front.state[Yaw] -= fold * a / (a + b);
            rear.state[Yaw] += fold * b / (a + b);
        }
        // Reclose the pin after finite changes in angle, preserving the horizontal center of mass.
        const auto after = hitch(joint);
        const double dx = after.first_arm.x - after.second_arm.x - (rear.state[X] - front.state[X]);
        const double dy = after.first_arm.y - after.second_arm.y - (rear.state[Y] - front.state[Y]);
        const double share = front.state[InvMass] / inverse_mass;
        front.state[X] -= dx * share;
        front.state[Y] -= dy * share;
        rear.state[X] += dx * (1 - share);
        rear.state[Y] += dy * (1 - share);
        if (!articulation_overlap(joint, hit)) break;
    }
}

void PhysicsWorld::project_spatial_overlap(Pair pair, SweepResult hit, std::optional<std::size_t> fixed_piece) {
    std::array<std::size_t, 4> indices{pair.first, pair.second};
    std::size_t count = 2;
    const auto find = [&](std::size_t body) {
        return static_cast<std::size_t>(std::find(indices.begin(), indices.begin() + count, body) - indices.begin());
    };
    std::array<std::size_t, 2> connections{};
    std::size_t connected = 0;
    for (const auto index : {pair.first, pair.second}) {
        const auto joint = bodies_[index].articulation;
        if (!joint || std::find(connections.begin(), connections.begin() + connected, *joint) != connections.begin() + connected) continue;
        connections[connected++] = *joint;
        const auto& link = articulations_[*joint];
        for (const auto body : {link.pair.first, link.pair.second}) {
            if (find(body) == count) indices[count++] = body;
        }
    }

    const auto prior_a = bodies_[pair.first].contact(), prior_b = bodies_[pair.second].contact();
    const auto witness = hit;
    bool moved = false;
    for (int iteration = 0; iteration < 8 && hit.depth > 0.0005; ++iteration) {
        std::array<ContactBody, 4> shift{};
        std::array<PinJoint, 2> pins{};
        for (std::size_t i = 0; i < count; ++i) {
            const auto& body = bodies_[indices[i]];
            shift[i] = body.has_profiled_sprung_chassis() ? sprung_chassis_contact(body) : body.contact();
            if (body.guardrail_roll || body.released_wheel) shift[i].inverse_inertia = 0;
            if (body.has_spatial_pole()) {
                shift[i].inverse_inertia = 0;
                const auto& clamps = body.pole->slipbase_clamp_history();
                // Envelope correction is numerical. A captured bolt only travels as the rigid pose evolves in time.
                if (clamps && clamps->engaged()) shift[i].inverse_mass = 0;
                shift[i].inverse_vertical_mass = shift[i].inverse_mass;
            }
            if (body.trailer_roll && body.trailer_roll->grounded()) shift[i].inverse_roll_inertia = 0;
        }
        for (std::size_t i = 0; i < connected; ++i) {
            pins[i] = hitch(articulations_[connections[i]]);
            pins[i].first = find(pins[i].first);
            pins[i].second = find(pins[i].second);
        }
        GroupContact contact{0, 1, {hit.x, hit.y}, hit.normal, 0, 0};
        contact.height = hit.z;
        contact.normal_z = hit.normal_z;
        spatial_contact_position(shift.data(), count, pins.data(), connected, contact, hit.depth - 0.0001);
        double largest = 0;
        for (std::size_t i = 0; i < count; ++i) {
            const auto& d = shift[i];
            largest = std::max({largest, std::hypot(d.velocity.x, d.velocity.y), std::abs(d.yaw_rate),
                std::abs(d.roll_rate), std::abs(d.vertical_velocity), std::abs(d.pitch_rate)});
        }
        if (largest < 1e-10) break;
        const double scale = std::min(1.0, 0.04 / largest);
        for (std::size_t i = 0; i < count; ++i) {
            auto& b = bodies_[indices[i]];
            const auto& d = shift[i];
            if (b.guardrail_roll) {
                b.guardrail_roll->motion.translate_supported({scale * d.velocity.x, scale * d.velocity.y, scale * d.vertical_velocity});
                b.sync_guardrail_roll();
                continue;
            }
            if (b.released_wheel) {
                b.released_wheel->motion.translate_supported({scale * d.velocity.x, scale * d.velocity.y, scale * d.vertical_velocity}, true);
                b.sync_released_wheel();
                continue;
            }
            if (b.has_spatial_pole()) {
                b.pole->translate_supported({scale * d.velocity.x, scale * d.velocity.y, scale * d.vertical_velocity}, true);
                b.sync_pole();
                continue;
            }
            b.state[X] += scale * d.velocity.x;
            b.state[Y] += scale * d.velocity.y;
            b.state[Yaw] += scale * d.yaw_rate;
            if (b.has_spatial_pitch()) {
                b.vertical_hitch->state.pitch += scale * d.roll_rate;
                b.vertical_hitch->state.heave += scale * d.vertical_velocity;
            }
            if (b.trailer_roll) b.trailer_roll->project_angle(scale * d.roll_rate);
            if (b.trailer_road_pitch && b.trailer_road_pitch->inverse_inertia) {
                b.state[Z] += scale * d.vertical_velocity;
                b.trailer_road_pitch->angle += scale * d.pitch_rate;
            }
            if (b.has_profiled_sprung_chassis()) {
                b.vehicle->pitch += scale * d.pitch_rate;
                b.vehicle->roll += scale * d.roll_rate;
                b.vehicle->heave.displacement += scale * d.vertical_velocity;
            }
        }
        for (std::size_t i = 0; i < connected; ++i) {
            auto& joint = articulations_[connections[i]];
            joint.guided = false;
            auto& a = bodies_[joint.pair.first].state;
            auto& b = bodies_[joint.pair.second].state;
            const auto pin = hitch(joint);
            const double dx = pin.first_arm.x - pin.second_arm.x - (b[X] - a[X]);
            const double dy = pin.first_arm.y - pin.second_arm.y - (b[Y] - a[Y]);
            const double mass = a[InvMass] + b[InvMass];
            if (!(mass > 0)) continue;
            const double share = a[InvMass] / mass;
            a[X] -= share * dx;
            a[Y] -= share * dy;
            b[X] += (1 - share) * dx;
            b[Y] += (1 - share) * dy;
        }
        moved = true;
        if (!overlap_spatial_boxes(bodies_[pair.first].spatial_box(), bodies_[pair.second].spatial_box(), hit, 0, fixed_piece)) break;
    }
    if (moved && accounting_) {
        const auto& a = bodies_[pair.first].state;
        const auto& b = bodies_[pair.second].state;
        const ContactRow row{2, double(pair.first), double(pair.second), 0, witness.x, witness.y, witness.z, witness.normal.x, witness.normal.y,
            witness.width, 0, 0, 0, 0, 0, prior_a.position.x, prior_a.position.y, a[X], a[Y], prior_b.position.x, prior_b.position.y, b[X], b[Y],
            prior_a.velocity.x, prior_a.velocity.y, prior_a.yaw_rate, prior_b.velocity.x, prior_b.velocity.y, prior_b.yaw_rate,
            prior_a.inverse_mass, prior_a.inverse_inertia, prior_b.inverse_mass, prior_b.inverse_inertia};
        output_.insert(output_.end(), row.begin(), row.end());
    }
}

void PhysicsWorld::separate_spatial_contacts() {
    group_.clear();
    for (std::size_t i = 0; i < candidates_.size(); ++i) {
        const auto& candidate = candidates_[i];
        if (!candidate.spatial_external || is_campbell_pair(candidate.pair, candidate.fixed_piece)) continue;
        const auto& [a, b] = candidate.pair;
        SweepResult hit;
        if (overlap_spatial_boxes(bodies_[a].spatial_box(), bodies_[b].spatial_box(), hit, 0, candidate.fixed_piece) && hit.depth > 1e-8) {
            group_.push_back({i, elapsed_, hit, candidate.resolved});
        }
    }
    if (group_.empty()) return;
    std::stable_sort(group_.begin(), group_.end(), [&](const Hit& a, const Hit& b) {
        return candidates_[a.candidate].key < candidates_[b.candidate].key;
    });
    involved_.assign(bodies_.size(), 0);
    for (const auto& hit : group_) {
        const auto& [a, b] = candidates_[hit.candidate].pair;
        involved_[a] = involved_[b] = 1;
    }
    solve_group();
    for (const auto& contact : group_) {
        const auto& candidate = candidates_[contact.candidate];
        const auto pair = candidate.pair;
        SweepResult hit;
        if (overlap_spatial_boxes(bodies_[pair.first].spatial_box(), bodies_[pair.second].spatial_box(), hit, 0, candidate.fixed_piece)) {
            project_spatial_overlap(pair, hit, candidate.fixed_piece);
        }
    }
}

void PhysicsWorld::separate() {
    bool spatial_external = false;
    for (const auto& candidate : candidates_) {
        const auto pair = candidate.pair;
        auto& a = bodies_[pair.first];
        auto& b = bodies_[pair.second];
        if (candidate.cab) {
            separate_articulation(articulations_[*a.articulation]);
            continue;
        }
        if (candidate.spatial_external) {
            spatial_external = true;
            continue;
        }
        if (a.ragdoll || b.ragdoll || is_campbell_pair(pair)) continue;
        SweepResult hit;
        const auto initial_a = a.sweep_along(b.sweep(), 0), initial_b = b.sweep_along(a.sweep(), 0);
        if (!overlap_shape(initial_a, a.shape, initial_b, b.shape, hit) || hit.depth < 0.005) continue;
        if (solve_wheel_guardrail_beam(pair, hit, true)) continue;
        if (a.has_spatial_roll() || b.has_spatial_roll() || a.has_spatial_pitch() || b.has_spatial_pitch()) {
            shape_contact_point(initial_a, a.shape, initial_b, b.shape, hit);
            if (!refine_spatial_contact(a, b, hit)) continue;
        }
        if (a.articulation) articulations_[*a.articulation].guided = false;
        if (b.articulation) articulations_[*b.articulation].guided = false;
        if (shares_campbell_body(pair)) interrupt_campbell(pair, dt_);
        const double total = a.state[InvMass] + b.state[InvMass];
        if (total <= 0) continue;
        const auto prior_a = a.contact(), prior_b = b.contact();
        const double correction = (hit.depth - 0.004) * 0.8;
        const auto [nx, ny] = hit.normal;
        a.state[X] -= nx * correction * a.state[InvMass] / total;
        a.state[Y] -= ny * correction * a.state[InvMass] / total;
        b.state[X] += nx * correction * b.state[InvMass] / total;
        b.state[Y] += ny * correction * b.state[InvMass] / total;
        if (a.pole) a.pole->set_planar_position(a.state[X], a.state[Y]);
        if (b.pole) b.pole->set_planar_position(b.state[X], b.state[Y]);
        if (a.guardrail_roll) a.guardrail_roll->motion.set_planar_position(a.state[X], a.state[Y]);
        if (b.guardrail_roll) b.guardrail_roll->motion.set_planar_position(b.state[X], b.state[Y]);
        if (a.released_wheel) a.released_wheel->motion.set_planar_position(a.state[X], a.state[Y]);
        if (b.released_wheel) b.released_wheel->motion.set_planar_position(b.state[X], b.state[Y]);
        const auto sweep_a = a.sweep_along(b.sweep(), 0), sweep_b = b.sweep_along(a.sweep(), 0);
        auto corrected = hit;
        shape_contact_point(sweep_a, a.shape, sweep_b, b.shape, corrected);
        if (refine_spatial_contact(a, b, corrected)) hit = corrected;
        const PlaneVector point{hit.x, hit.y};
        ContactResult result{};
        if (a.pole || b.pole || a.trailer_roll || b.trailer_roll || a.has_spatial_pitch() || b.has_spatial_pitch() ||
            normal_speed_at(sweep_a, sweep_b, point, hit.normal) < 0) {
            result = a.pole || b.pole || a.guardrail_roll || b.guardrail_roll || a.released_wheel || b.released_wheel ?
                solve_pole_contact(pair, a.contact(), b.contact(), hit, {0, material_.friction}) :
                solve_contact_impulse(a.contact(), b.contact(), point, hit.normal, 0, material_.friction, hit.z);
            a.apply(result.first);
            b.apply(result.second);
            sustain(pair, hit, result.normal_impulse, result.tangent_impulse, result.dissipated_energy);
        }
        if (accounting_) {
            const ContactRow row{2, double(pair.first), double(pair.second), 0, hit.x, hit.y, hit.z, nx, ny,
                hit.width, result.normal_impulse, result.tangent_impulse, 0, 0, 0,
                prior_a.position.x, prior_a.position.y, a.state[X], a.state[Y],
                prior_b.position.x, prior_b.position.y, b.state[X], b.state[Y],
                prior_a.velocity.x, prior_a.velocity.y, prior_a.yaw_rate,
                prior_b.velocity.x, prior_b.velocity.y, prior_b.yaw_rate,
                prior_a.inverse_mass, prior_a.inverse_inertia, prior_b.inverse_mass, prior_b.inverse_inertia};
            output_.insert(output_.end(), row.begin(), row.end());
        }
    }
    if (spatial_external) separate_spatial_contacts();
}

void PhysicsWorld::project_road_step_overlaps(const Articulation& joint) {
    const auto& road = *joint.road_strip;
    for (const auto span : joint.road_step_spans) {
        SweepResult deepest;
        deepest.depth = 0;
        for (const auto index : {joint.pair.first, joint.pair.second}) {
            const auto shape = bodies_[index].spatial_box();
            const auto& b = shape.body;
            if (std::abs(road.stations[span][0] - road.station(b.x, b.y)) > b.length + b.width + b.height) continue;
            SweepResult hit;
            if (overlap_articulation_step_face(shape, road, span, hit) && hit.depth > deepest.depth) deepest = hit;
        }
        if (deepest.depth <= 1e-7) continue;
        // Shift both halves together along the exposed face so position recovery
        // does not close the fifth-wheel gap by falsely lifting either chassis.
        const double displacement = deepest.depth + 1e-6;
        for (const auto index : {joint.pair.first, joint.pair.second}) {
            auto& body = bodies_[index];
            const auto before = accounting_ ? measure(body) : Balance{};
            body.state[X] += deepest.normal.x * displacement;
            body.state[Y] += deepest.normal.y * displacement;
            if (accounting_) exchange(0, before, measure(body));
        }
        rebuild_after_move_ = true;
    }
}

std::vector<PhysicsWorld::RoadStepHit> PhysicsWorld::sweep_road_steps(double horizon) const {
    std::vector<RoadStepHit> hits;
    const auto compare_face = [&](std::size_t index, const SpatialContactShape& shape,
        const ArticulationRoadStrip& road, std::size_t span, double along, double reach) {
        if (std::abs(road.stations[span][0] - along) > reach) return;
        const auto [right, left] = road.step_bounds(span);
        if (left <= right) return;
        SweepResult hit;
        if (sweep_articulation_step_face(shape, road, span, horizon, hit, bodies_[index].released_wheel.has_value())) {
            hits.push_back({index, span, &road, hit});
        }
    };
    for (const auto& joint : articulations_) {
        if (joint.road_step_spans.empty()) continue;
        const auto& road = *joint.road_strip;
        for (const auto index : {joint.pair.first, joint.pair.second}) {
            const auto& body = bodies_[index];
            const auto shape = body.spatial_box();
            const auto& b = shape.body;
            const double along = road.station(b.x, b.y);
            const double reach = b.length + b.width + b.height + std::hypot(b.vx, b.vy) * horizon;
            for (const auto span : joint.road_step_spans) {
                compare_face(index, shape, road, span, along, reach);
            }
        }
    }
    for (std::size_t index = 0; index < bodies_.size(); ++index) {
        const auto& wheel = bodies_[index].released_wheel;
        if (!wheel || !wheel->motion.moving()) continue;
        const auto shape = wheel->shape();
        const auto& b = shape.body;
        const double reach = wheel->radius + std::hypot(b.vx, b.vy) * horizon;
        if (const auto* mesh = wheel->motion.road_surface()) {
            for (const auto& step : mesh->steps()) compare_face(index, shape, step, 1, step.station(b.x, b.y), reach);
        } else if (const auto* road = wheel->motion.road_strip(); road && road->step_half_width > 0) {
            const double along = road->station(b.x, b.y);
            for (std::size_t span = 1; span + 2 < road->stations.size(); ++span) {
                if (road->vertical_span(span)) compare_face(index, shape, *road, span, along, reach);
            }
        }
    }
    return hits;
}

const std::vector<double>& PhysicsWorld::advance_substep() {
    output_.assign(3, 0);
    const auto touches_group = [&](Pair pair) { return involved_[pair.first] || involved_[pair.second]; };
    const bool sprung_tandem = std::any_of(articulations_.begin(), articulations_.end(), [](const auto& joint) {
        return joint.trailer_tandem && joint.trailer_tandem->dynamics;
    });
    while (!finished_) {
        if (resweep_) {
            hits_.erase(std::remove_if(hits_.begin(), hits_.end(), [&](const Hit& hit) {
                return touches_group(candidates_[hit.candidate].pair);
            }), hits_.end());
            for (std::size_t i = 0; i < candidates_.size(); ++i) {
                if (touches_group(candidates_[i].pair)) sweep_pair(i);
            }
            resweep_ = false;
        }
        double earliest = std::numeric_limits<double>::infinity();
        for (const auto& hit : hits_) earliest = std::min(earliest, hit.at);
        const auto post = iterations_ == max_toi ? std::nullopt :
            next_guardrail_post_impact(std::max(0.0, std::min(earliest, dt_) - elapsed_));
        if (post) earliest = elapsed_ + post->hit.time;
        const auto beam = iterations_ == max_toi ? std::nullopt :
            next_guardrail_beam_impact(std::max(0.0, std::min(earliest, dt_) - elapsed_));
        if (beam) earliest = elapsed_ + beam->hit.time;
        auto steps = iterations_ == max_toi ? std::vector<RoadStepHit>{} :
            sweep_road_steps(std::max(0.0, std::min(earliest + simultaneous, dt_) - elapsed_));
        for (const auto& step : steps) earliest = std::min(earliest, elapsed_ + step.hit.time);
        const double stop = next_articulation_stop();
        const double release = campbell_contacts_.empty() ? std::numeric_limits<double>::infinity() : next_campbell_release();
        double landing = std::numeric_limits<double>::infinity();
        for (const auto& body : bodies_) {
            if (body.vehicle && body.state[Static] == 0) landing = std::min(landing, body.vehicle->next_wheel_boundary());
        }
        landing = elapsed_ + std::max(1e-12, landing);
        // Refresh constant-velocity sweeps as suspension or released steel joints bend.
        double refresh_interval = sprung_tandem ? 0.004 : std::numeric_limits<double>::infinity();
        if (!released_pole_contacts_.empty()) refresh_interval = std::min(refresh_interval, 0.001);
        for (const auto& span : released_guardrail_spans_) {
            if (!span.bending || span.sections.size() < 2) continue;
            const auto& plasticity = span.bending->plasticity;
            refresh_interval = std::min(refresh_interval, plasticity && plasticity->fracture_work ? span.step_limit : 4 * span.step_limit);
        }
        const double refresh = elapsed_ + refresh_interval;
        const double rescan = std::min(refresh, landing);
        const double boundary = std::min({dt_, earliest, stop, release, rescan});
        const double support = next_dynamic_guardrail_failure(boundary - elapsed_);
        if (std::isfinite(support)) {
            move(support);
            elapsed_ += support;
            rebuild_candidates();
            continue;
        }
        if (rescan < std::min({dt_, earliest, stop, release})) {
            move(rescan - elapsed_);
            elapsed_ = rescan;
            rebuild_candidates();
            continue;
        }
        if (stop <= dt_ && stop < earliest && stop < release) {
            if (stop > elapsed_) move(stop - elapsed_);
            else project_articulations();
            elapsed_ = stop;
            rebuild_candidates();
            continue;
        }
        if (!campbell_contacts_.empty()) {
            if (release <= dt_ && release <= earliest) {
                move(release - elapsed_);
                elapsed_ = release;
                rebuild_candidates();
                continue;
            }
        }
        if (post && elapsed_ + post->hit.time <= earliest) {
            move(earliest - elapsed_);
            elapsed_ = earliest;
            if (!rebuild_after_move_) {
                solve_guardrail_post_impact(*post);
                ++iterations_;
                ++output_[1];
            }
            rebuild_candidates();
            continue;
        }
        if (beam && elapsed_ + beam->hit.time <= earliest) {
            move(earliest - elapsed_);
            elapsed_ = earliest;
            if (!rebuild_after_move_) {
                solve_guardrail_beam_impact(*beam);
                ++iterations_;
                ++output_[1];
            }
            rebuild_candidates();
            continue;
        }
        if (iterations_ == max_toi || earliest > dt_) {
            move(dt_ - elapsed_);
            elapsed_ = dt_;
            if (rebuild_after_move_) {
                rebuild_candidates();
            }
            separate();
            resolved_guardrail_beam_impacts_.clear();
            for (int pass = 0; pass < 16; ++pass) {
                const auto overlap = next_guardrail_beam_impact(0, true);
                if (!overlap) break;
                solve_guardrail_beam_impact(*overlap, true);
            }
            const auto span_count = released_guardrail_spans_.size();
            for (std::size_t index = 0; index < span_count; ++index) {
                if (!released_guardrail_spans_[index].bending) continue;
                project_flexible_guardrail_span(released_guardrail_spans_[index], true);
                const auto fragments = fracture_flexible_guardrail_span(index, time_ + elapsed_);
                refresh_flexible_guardrail_span(released_guardrail_spans_[index]);
                for (const auto fragment : fragments) refresh_flexible_guardrail_span(released_guardrail_spans_[fragment]);
            }
            solve_sprung_chassis_road(time_ + elapsed_);
            if (!articulations_.empty()) {
                project_articulations();
                solve_articulation_road(time_ + elapsed_);
            }
            finished_ = true;
            time_ += dt_;
            break;
        }
        group_.clear();
        involved_.assign(bodies_.size(), 0);
        steps.erase(std::remove_if(steps.begin(), steps.end(), [&](const RoadStepHit& step) {
            return elapsed_ + step.hit.time > earliest + simultaneous;
        }), steps.end());
        for (const auto& step : steps) involved_[step.body] = 1;
        for (const auto& hit : hits_) {
            if (hit.at > earliest + simultaneous) continue;
            auto& candidate = candidates_[hit.candidate];
            involved_[candidate.pair.first] = involved_[candidate.pair.second] = 1;
            group_.push_back(hit);
        }
        move(earliest - elapsed_, true);
        elapsed_ = earliest;
        if (rebuild_after_move_) {
            rebuild_candidates();
            continue;
        }
        steps.erase(std::remove_if(steps.begin(), steps.end(), [&](RoadStepHit& step) {
            const auto& body = bodies_[step.body];
            SweepResult overlap;
            if (!overlap_articulation_step_face(body.spatial_box(), *step.road, step.span, overlap, 0.0002, body.released_wheel.has_value())) return true;
            step.hit = overlap;
            return false;
        }), steps.end());
        auto kept = group_.begin();
        for (auto hit = group_.begin(); hit != group_.end(); ++hit) {
            const auto& candidate = candidates_[hit->candidate];
            if (candidate.spatial_external) {
                const auto& [a, b] = candidate.pair;
                if (!overlap_spatial_boxes(bodies_[a].spatial_box(), bodies_[b].spatial_box(), hit->geometry, 0.0002, candidate.fixed_piece)) continue;
            } else if (candidate.cab && candidate.cab->spatial_normal) {
                const auto& joint = articulations_[*bodies_[candidate.pair.first].articulation];
                if (!articulation_overlap(joint, hit->geometry, 0.0002)) continue;
            } else if (flexible_guardrail_span(candidate.pair.first) || flexible_guardrail_span(candidate.pair.second)) {
                const auto& a = bodies_[candidate.pair.first], &b = bodies_[candidate.pair.second];
                if (!sweep_shape(a.sweep(), a.shape, b.sweep(), b.shape, simultaneous, hit->geometry)) continue;
            }
            if (kept != hit) *kept = *hit;
            ++kept;
        }
        group_.erase(kept, group_.end());
        for (std::size_t index = 0; index < candidates_.size(); ++index) {
            const auto& candidate = candidates_[index];
            if ((!candidate.cab && !candidate.spatial_external) || is_campbell_pair(candidate.pair, candidate.fixed_piece) ||
                !touches_group(candidate.pair) || std::any_of(group_.begin(), group_.end(),
                [&](const Hit& hit) { return hit.candidate == index; })) continue;
            SweepResult overlap;
            const auto& [a, b] = candidate.pair;
            const bool touching = candidate.spatial_external ? overlap_spatial_boxes(bodies_[a].spatial_box(), bodies_[b].spatial_box(), overlap, 0, candidate.fixed_piece) :
                articulation_overlap(articulations_[*bodies_[a].articulation], overlap);
            if (touching) {
                group_.push_back({index, earliest, overlap, true});
            }
        }
        std::stable_sort(group_.begin(), group_.end(), [&](const Hit& a, const Hit& b) {
            return candidates_[a.candidate].key < candidates_[b.candidate].key;
        });
        for (const auto& hit : group_) candidates_[hit.candidate].resolved = true;
        ++iterations_;
        ++output_[1];
        if (group_.size() + steps.size() > 1) ++output_[2];
        const bool changed = solve_group(steps);
        solve_sprung_chassis_road(time_ + elapsed_);
        solve_articulation_road(time_ + elapsed_);
        if (changed || rebuild_after_move_) rebuild_candidates();
        else resweep_ = true;

    }
    output_[0] = finished_ ? 1 : 0;
    return output_;
}

const std::vector<double>& PhysicsWorld::sustained_contacts() {
    output_.clear();
    for (const auto& [pair, row] : sustained_) {
        const auto& hit = row.hit;
        ContactRow fields{6, double(pair.first), double(pair.second), 0, hit.x, hit.y, hit.z, 0, 0, hit.width,
            row.impulse, 0, 0, row.energy};
        const auto articulation = bodies_[pair.first].articulation;
        const bool self = articulation && articulation == bodies_[pair.second].articulation;
        if (damage_enabled_ && !self && row.damage_energy > 0) impact_damage(fields, pair, hit, row.damage_energy, 0, true);
        output_.insert(output_.end(), fields.begin(), fields.end());
    }
    return output_;
}

}  // namespace junction
