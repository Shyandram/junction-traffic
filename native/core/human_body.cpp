#include "human_body.h"

#include <algorithm>
#include <cmath>
#include <limits>

namespace junction::bodies {
namespace {

constexpr double gravity = 9.81, degrees = 3.14159265358979323846 / 180;
constexpr double joint_damping = 1.5;    // N·m·s/rad of passive joint resistance, assumed
constexpr double push_out_speed = 0.5;   // m/s: an existing overlap is removed no faster than this, so it cannot launch a body; assumed
constexpr double grip_filter_s = 0.05;   // a grip breaks on its load averaged over about half a 0.1 s crash pulse, assumed
constexpr double limit_recovery = 2;     // rad/s: an existing excess beyond a joint range is taken back no faster than this, assumed
constexpr double grip_reach_m = 0.1;     // a hand this far from where it held is off the grip, assumed
constexpr double tyre_rolling = 0.015;   // free rolling resistance of a tyre contact, assumed
constexpr double tyre_lateral_mu = 0.8;  // dry mu_slide of the repo's road (crash-physics-specs.mjs)
// A motorcycle on its side on asphalt: reconstruction slide tests (e.g. Lambourn, SAE 910125) report about 0.3-0.7; the value is assumed.
constexpr double side_slide_mu = 0.5;

Vec add(Vec a, const Vec& b) { for (int i = 0; i < 3; ++i) a[i] += b[i]; return a; }
Vec sub(Vec a, const Vec& b) { for (int i = 0; i < 3; ++i) a[i] -= b[i]; return a; }
Vec mul(Vec a, double k) { for (int i = 0; i < 3; ++i) a[i] *= k; return a; }
double dot(const Vec& a, const Vec& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
Vec cross(const Vec& a, const Vec& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
double norm(const Vec& a) { return std::sqrt(dot(a, a)); }
Quat conjugate(const Quat& q) { return {q[0], -q[1], -q[2], -q[3]}; }
Quat product(const Quat& a, const Quat& b) {
    return {a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3], a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
        a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1], a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]};
}
void turn(Quat& q, const Vec& theta) {
    const auto d = product({0, theta[0], theta[1], theta[2]}, q);
    double square = 0;
    for (int i = 0; i < 4; ++i) { q[i] += d[i] / 2; square += q[i] * q[i]; }
    for (auto& c : q) c /= std::sqrt(square);
}
Vec inverse_inertia(const Rigid& b, const Vec& world) {
    auto local = rotate(conjugate(b.q), world);
    for (int i = 0; i < 3; ++i) local[i] *= b.inv_inertia[i];
    return rotate(b.q, local);
}
// Generalized inverse mass of a body for an impulse along the unit vector n at arm r.
double response(const Rigid& b, const Vec& r, const Vec& n) {
    const auto rn = cross(r, n);
    return b.inv_mass + dot(rn, inverse_inertia(b, rn));
}
void push(Rigid& b, const Vec& r, const Vec& p) {
    b.x = add(b.x, mul(p, b.inv_mass));
    turn(b.q, inverse_inertia(b, cross(r, p)));
}

using Previous = Pose;
// The same correction on the pose before the substep, so that it leaves no velocity behind.
void carry(Previous& prior, const Rigid& b, const Vec& r, const Vec& p) {
    prior.x = add(prior.x, mul(p, b.inv_mass));
    turn(prior.q, inverse_inertia(b, cross(r, p)));
}
Vec before_point(const Previous& p, const Vec& local) { return add(p.x, rotate(p.q, local)); }

struct Surface { double distance; Vec normal; };  // signed distance (negative inside) in the obstacle's frame

// Signed distance to a closed side outline [x, z] and its outward normal.
Surface outline(const std::vector<std::array<double, 2>>& profile, double scale, double x, double z) {
    double best = std::numeric_limits<double>::infinity(), cx = 0, cz = 0, ex = 0, ez = 0;
    bool inside = false;
    for (std::size_t i = 0, j = profile.size() - 1; i < profile.size(); j = i++) {
        const double ax = profile[j][0] * scale, az = profile[j][1], bx = profile[i][0] * scale, bz = profile[i][1];
        if ((az > z) != (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) inside = !inside;
        const double dx = bx - ax, dz = bz - az, t = std::clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz), 0.0, 1.0);
        const double d = std::hypot(x - ax - dx * t, z - az - dz * t);
        if (d < best) { best = d; cx = ax + dx * t; cz = az + dz * t; ex = dx; ez = dz; }
    }
    double nx = inside ? cx - x : x - cx, nz = inside ? cz - z : z - cz, len = std::hypot(nx, nz);
    if (len < 1e-9) { nx = ez; nz = -ex; len = std::hypot(nx, nz); }
    return {inside ? -best : best, {nx / len, 0, nz / len}};
}

// The outline extruded over the width. A point that came from beside the body stays on the side face.
Surface prism(const Vehicle& car, const Vec& local, const Vec& prior) {
    const double reach = car.profile.empty() ? 1 : -std::min_element(car.profile.begin(), car.profile.end(),
        [](const auto& a, const auto& b) { return a[0] < b[0]; })->at(0);
    auto side_view = outline(car.profile, car.length / reach, local[0] - car.length / 2, local[2]);
    // Nothing goes under the body: the wheels and skirts push it forward or back (the old ragdoll's rule). On a measured outline the
    // same for a sphere reaching the underside from below: pushed down instead, it is pressed between the car and the road, which gives
    // way to neither, and its joints are what yields (a chest folded 77 degrees past its range under a sedan).
    if ((side_view.distance < 0 || car.measured) && side_view.normal[2] < -0.2) side_view.normal = {local[0] >= 0 ? 1.0 : -1.0, 0, 0};
    const double across = std::abs(local[1]) - car.width / 2;
    const Vec side{0, local[1] < 0 ? -1.0 : 1.0, 0};
    if (side_view.distance > 0 && across > 0) {
        const double d = std::hypot(side_view.distance, across);
        return {d, add(mul(side_view.normal, side_view.distance / d), mul(side, across / d))};
    }
    if (std::abs(prior[1]) > car.width / 2 && side_view.distance <= 0) return {across, side};
    return across > side_view.distance ? Surface{across, side} : side_view;
}

Surface box_surface(const Box& box, const Vec& local, const Vec& prior) {
    Vec d{}, outside{};
    double deepest = -std::numeric_limits<double>::infinity(), gap = 0;
    int face = 2, entry = -1;
    for (int i = 0; i < 3; ++i) {
        d[i] = std::abs(local[i] - box.centre[i]) - box.half[i];
        if (d[i] > deepest) { deepest = d[i]; face = i; }
        outside[i] = d[i] > 0 ? std::copysign(d[i], local[i] - box.centre[i]) : 0;
        gap += outside[i] * outside[i];
        if (std::abs(prior[i] - box.centre[i]) > box.half[i]) entry = i;
    }
    if (gap > 0) return {std::sqrt(gap), mul(outside, 1 / std::sqrt(gap))};
    if (entry >= 0) face = entry;
    Vec normal{};
    normal[face] = (entry >= 0 ? prior[face] : local[face]) >= box.centre[face] ? 1 : -1;
    return {d[face], normal};
}

struct SegmentData { double mass, length, com, rx, ry, rz; };
// de Leva (1996), J. Biomechanics 29(9), Table 4, male: mass fraction, segment length (m), centre of mass from the proximal end
// (fraction of length) and radii of gyration about the sagittal (x), transverse (y) and longitudinal axes (fractions of length).
// Transcribed, not checked against the paper here; the fifteen masses sum to 1. The foot's long axis is local x, so its smallest radius is rx.
// Chest is UPT (from cervicale) plus MPT.
constexpr SegmentData lower_trunk{0.1117, 0.1457, 0.6115, 0.615, 0.551, 0.587}, upper_trunk{0.1596, 0.2421, 0.5066, 0.505, 0.320, 0.465},
    mid_trunk{0.1633, 0.2155, 0.4502, 0.482, 0.383, 0.468}, head{0.0694, 0.2429, 0.5002, 0.303, 0.315, 0.261},
    upper_arm{0.0271, 0.2817, 0.5772, 0.285, 0.269, 0.158}, forearm{0.0162, 0.2689, 0.4574, 0.276, 0.265, 0.121},
    hand{0.0061, 0.0862, 0.7900, 0.628, 0.513, 0.401}, thigh{0.1416, 0.4222, 0.4095, 0.329, 0.329, 0.149},
    shank{0.0433, 0.4340, 0.4459, 0.255, 0.249, 0.103}, foot{0.0137, 0.2581, 0.4415, 0.124, 0.245, 0.257};
constexpr double reference_height = 1.772;  // ankle 0.07 + shank + thigh + trunk (603.3 mm) + head
constexpr double ankle = 0.07, hip_half = 0.09, shoulder_half = 0.19, shoulder_drop = 0.04;  // joint offsets, assumed

Vec principal(const SegmentData& s, double mass, double length) {
    const double k = mass * length * length;
    return {k * s.rx * s.rx, k * s.ry * s.ry, k * s.rz * s.rz};
}

// Rotation taking the reference direction of a segment onto from->to.
Quat aim(const Vec& reference, const Vec& direction) {
    const auto u = mul(direction, 1 / norm(direction));
    const auto axis = cross(reference, u);
    Quat q{1 + dot(reference, u), axis[0], axis[1], axis[2]};
    double square = 0;
    for (const double c : q) square += c * c;
    if (square < 1e-12) return {0, 0, 1, 0};
    for (auto& c : q) c /= std::sqrt(square);
    return q;
}

// Joint positions of a posture in the person's own frame (x forward, y left, z above the soles).
struct Posture {
    Vec hip_mid, waist, neck, vertex;
    struct Side { Vec shoulder, elbow, wrist, fingers, hip, knee, ankle; } left, right;
};

void build(Sim& sim, const Posture& p, double yaw, const Vec& origin, const Vec& velocity, double height, double mass) {
    const double s = height / reference_height;
    const Quat heading{std::cos(yaw / 2), 0, 0, std::sin(yaw / 2)};
    const std::size_t first = sim.bodies.size();
    const Vec up{0, 0, 1}, down{0, 0, -1}, fore{1, 0, 0};
    std::array<Vec, segment_count> centre{};
    std::array<Quat, segment_count> local{};
    const auto make = [&](int index, const Vec& from, const Vec& to, const Vec& reference, double com, double kilograms,
                          const Vec& inertia, std::vector<std::pair<double, double>> spheres) {
        Rigid b;
        local[index] = aim(reference, sub(to, from));
        centre[index] = add(from, mul(sub(to, from), com));
        b.q = product(heading, local[index]);
        b.x = add(origin, rotate(heading, centre[index]));
        b.v = velocity;
        b.ground = sim.ground_z;
        b.inv_mass = 1 / kilograms;
        for (int i = 0; i < 3; ++i) b.inv_inertia[i] = 1 / inertia[i];
        const double length = norm(sub(to, from));
        for (const auto& [at, radius] : spheres) b.spheres.push_back({mul(reference, (at - com) * length), radius * s, -1, false});
        sim.bodies.push_back(std::move(b));
    };
    const auto limb = [&](int index, const SegmentData& d, const Vec& from, const Vec& to, const Vec& reference, std::vector<std::pair<double, double>> spheres) {
        make(index, from, to, reference, d.com, d.mass * mass, principal(d, d.mass * mass, d.length * s), std::move(spheres));
    };
    // Contact sphere radii are the old ragdoll's segment radii (ragdoll.cpp) or assumed; positions are fractions along the segment.
    limb(Pelvis, lower_trunk, p.hip_mid, p.waist, up, {{0.1, 0.11}, {0.8, 0.11}});
    {
        const double up_m = upper_trunk.mass * mass, mid_m = mid_trunk.mass * mass, total = up_m + mid_m;
        const double up_l = upper_trunk.length * s, mid_l = mid_trunk.length * s, length = up_l + mid_l;
        const double at_up = mid_l + (1 - upper_trunk.com) * up_l, at_mid = (1 - mid_trunk.com) * mid_l;  // from the waist
        const double com = (up_m * at_up + mid_m * at_mid) / total;
        auto inertia = principal(upper_trunk, up_m, up_l);
        const auto lower = principal(mid_trunk, mid_m, mid_l);
        for (int i = 0; i < 3; ++i) inertia[i] += lower[i] + (i < 2 ? up_m * (at_up - com) * (at_up - com) + mid_m * (at_mid - com) * (at_mid - com) : 0);
        make(Chest, p.waist, p.neck, up, com / length, total, inertia, {{0.2, 0.12}, {0.55, 0.13}, {0.85, 0.12}});
    }
    make(Head, p.neck, p.vertex, up, 1 - head.com, head.mass * mass, principal(head, head.mass * mass, head.length * s), {{0.6, 0.095}, {0.2, 0.06}});
    const int arms[2][3]{{UpperArmL, ForearmL, HandL}, {UpperArmR, ForearmR, HandR}};
    const int legs[2][3]{{ThighL, ShankL, FootL}, {ThighR, ShankR, FootR}};
    // Bodies are appended in Segment order: the hands come last.
    for (int side = 0; side < 2; ++side) {
        const auto& l = side ? p.right : p.left;
        limb(arms[side][0], upper_arm, l.shoulder, l.elbow, down, {{0.15, 0.05}, {0.6, 0.045}, {1, 0.04}});
        limb(arms[side][1], forearm, l.elbow, l.wrist, down, {{0.5, 0.04}, {1, 0.03}});
    }
    for (int side = 0; side < 2; ++side) {
        const auto& l = side ? p.right : p.left;
        limb(legs[side][0], thigh, l.hip, l.knee, down, {{0.2, 0.08}, {0.6, 0.07}, {1, 0.06}});
        limb(legs[side][1], shank, l.knee, l.ankle, down, {{0.35, 0.055}, {0.7, 0.045}, {1, 0.045}});
        const Vec heel = add(l.ankle, {-0.06 * s, 0, -(ankle - 0.035) * s});
        limb(legs[side][2], foot, heel, add(heel, {foot.length * s, 0, 0}), fore, {{0.1, 0.035}, {0.9, 0.035}});
    }
    for (int side = 0; side < 2; ++side) {
        const auto& l = side ? p.right : p.left;
        limb(arms[side][2], hand, l.wrist, l.fingers, down, {{0.6, 0.035}});
    }
    // Anatomical ranges of motion after AAOS (1965), "Joint Motion", as commonly tabulated (transcribed, not checked here).
    // Components are the joint rotation from standing about x (side bend or abduction), y (flexion) and z (twist), degrees.
    const auto joint = [&](int parent, int child, const Vec& at, Vec low, Vec high) {
        const auto anchor = [&](int i) { return rotate(conjugate(local[i]), sub(at, centre[i])); };
        for (int i = 0; i < 3; ++i) { low[i] *= degrees; high[i] *= degrees; }
        sim.joints.push_back({int(first) + parent, int(first) + child, anchor(parent), anchor(child), low, high});
    };
    joint(Pelvis, Chest, p.waist, {-35, -25, -45}, {35, 80, 45});
    joint(Chest, Head, p.neck, {-45, -45, -60}, {45, 45, 60});
    for (int side = 0; side < 2; ++side) {
        const auto& l = side ? p.right : p.left;
        const double m = side ? -1 : 1;  // mirrored abduction
        const auto about_x = [&](double in, double out) { return std::array<double, 2>{std::min(in * m, out * m), std::max(in * m, out * m)}; };
        const auto shoulder = about_x(-30, 150), hip = about_x(-30, 45);
        joint(Chest, arms[side][0], l.shoulder, {shoulder[0], -170, -90}, {shoulder[1], 60, 90});
        joint(arms[side][0], arms[side][1], l.elbow, {-5, -150, -80}, {5, 0, 80});
        joint(arms[side][1], arms[side][2], l.wrist, {-25, -80, -10}, {25, 70, 10});
        joint(Pelvis, legs[side][0], l.hip, {hip[0], -120, -45}, {hip[1], 30, 45});
        joint(legs[side][0], legs[side][1], l.knee, {-5, 0, -10}, {5, 135, 10});
        joint(legs[side][1], legs[side][2], l.ankle, {-25, -20, -15}, {25, 50, 15});
    }
}

Posture standing(double height) {
    const double s = height / reference_height;
    const double knee = ankle + shank.length, hip = knee + thigh.length, waist = hip + lower_trunk.length,
        neck = waist + mid_trunk.length + upper_trunk.length, shoulder = neck - shoulder_drop;
    const auto at = [&](double x, double y, double z) { return Vec{x * s, y * s, z * s}; };
    const auto side = [&](double m) {
        const double y = m * shoulder_half, e = shoulder - upper_arm.length, w = e - forearm.length, h = m * hip_half;
        return Posture::Side{at(0, y, shoulder), at(0, y, e), at(0, y, w), at(0, y, w - hand.length), at(0, h, hip), at(0, h, knee), at(0, h, ankle)};
    };
    return {at(0, 0, hip), at(0, 0, waist), at(0, 0, neck), at(0, 0, neck + head.length), side(1), side(-1)};
}

// The far joint of a two-link chain from a to c, bent towards `bias`.
Vec bend(const Vec& a, Vec& c, double first, double second, const Vec& bias) {
    auto d = sub(c, a);
    double len = norm(d);
    const auto u = mul(d, 1 / len);
    len = std::min(len, (first + second) * 0.999);
    c = add(a, mul(u, len));
    const double along = (first * first - second * second + len * len) / (2 * len), off = std::sqrt(std::max(0.0, first * first - along * along));
    auto side = sub(bias, mul(u, dot(bias, u)));
    side = mul(side, 1 / norm(side));
    return add(add(a, mul(u, along)), mul(side, off));
}

// Scooter contact geometry, a generic 125 cc scooter (wheelbase 1.3 m, seat 0.76 m, bar 1.05 m and 0.69 m wide), assumed.
constexpr Vec bar_grip{0.40, 0.31, 1.05};
constexpr double cg_offset = 0.01;
constexpr double seat_top = 0.76, board_top = 0.34;

}  // namespace

Vec rotate(const Quat& q, const Vec& v) {
    const Vec axis{q[1], q[2], q[3]};
    const auto twice = mul(cross(axis, v), 2);
    return add(add(v, mul(twice, q[0])), cross(axis, twice));
}
Vec Rigid::point(const Vec& local) const { return add(x, rotate(q, local)); }
Vec Rigid::point_velocity(const Vec& world) const { return add(v, cross(w, sub(world, x))); }

std::size_t Sim::add_standing(const std::string& id, double x, double y, double yaw, Vec velocity, double height, double mass, double ground_mu) {
    humans.push_back({id, bodies.size(), height, mass, ground_mu, true});
    build(*this, standing(height), yaw, {x, y, ground_z}, velocity, height, mass);
    return humans.size() - 1;
}

std::size_t Sim::add_seated(const std::string& id, int bike, Vec velocity, double height, double mass) {
    const double s = height / reference_height;
    const auto& frame = bodies[bike];
    const auto forward = rotate(frame.q, {1, 0, 0});
    const double yaw = std::atan2(forward[1], forward[0]);
    const auto* seat = frame.seat ? &*frame.seat : nullptr;
    const double lean = seat ? seat->lean : 10 * degrees;  // trunk lean of an upright scooter seat, assumed
    const auto at = [&](const Vec& from, double length) { return add(from, {std::sin(lean) * length * s, 0, std::cos(lean) * length * s}); };
    const Vec hips = seat ? seat->hips : Vec{-0.25, 0, seat_top + 0.11 * s};
    const Vec waist = at(hips, lower_trunk.length), neck = at(waist, mid_trunk.length + upper_trunk.length), vertex = at(neck, head.length);
    const auto side = [&](double m) {
        const Vec hip{hips[0], m * hip_half * s, hips[2]};
        Vec foot_at = seat ? Vec{seat->foot[0], m * seat->foot[1], seat->foot[2]} : Vec{0.30, m * 0.13, board_top + (ankle - 0.02) * s};
        const Vec knee = bend(hip, foot_at, thigh.length * s, shank.length * s, {0.3, m * 0.05, 1});
        const Vec shoulder{neck[0] - std::sin(lean) * shoulder_drop * s, m * shoulder_half * s, neck[2] - std::cos(lean) * shoulder_drop * s};
        Vec wrist = seat ? Vec{seat->grip[0], m * seat->grip[1], seat->grip[2]} : Vec{bar_grip[0] - hand.length * s * 0.7, m * bar_grip[1], bar_grip[2] + 0.02};
        const Vec elbow = bend(shoulder, wrist, upper_arm.length * s, forearm.length * s, {0, m * 0.3, -1});
        return Posture::Side{shoulder, elbow, wrist, add(wrist, {hand.length * s, 0, 0}), hip, knee, foot_at};
    };
    const Posture posture{hips, waist, neck, vertex, side(1), side(-1)};
    const Vec ground = sub(frame.x, rotate(frame.q, {0, -frame.side, frame.cg}));
    humans.push_back({id, bodies.size(), height, mass, 0.65, false});  // rider_slide_mu (rider.h)
    build(*this, posture, yaw, ground, velocity, height, mass);
    const auto first = humans.back().first;
    for (const int side_index : {0, 1}) {
        const int segment = int(first) + (side_index ? HandR : HandL);
        const auto held = bodies[segment].point(bodies[segment].spheres[0].at);
        const auto& b = bodies[bike];
        const auto d = sub(held, b.x);
        grips.push_back({segment, bodies[segment].spheres[0].at, bike,
            rotate({b.q[0], -b.q[1], -b.q[2], -b.q[3]}, d), hand_grip_n});
    }
    return humans.size() - 1;
}

std::vector<std::array<double, 2>> VehicleShape::profile_at(double at_length) const {
    auto out = profile;
    for (auto& p : out) p = {p[0] * at_length / length, p[1] * at_length / length};
    return out;
}

int Sim::add_motorcycle(double x, double y, double yaw, Vec velocity, double rate, double mass, const Vec& inertia, double cg_height,
    double front_axle, double rear_axle, const VehicleShape* shape, double scale) {
    Rigid b;
    b.q = {std::cos(yaw / 2), 0, 0, std::sin(yaw / 2)};
    const double cg = cg_height;
    b.x = {x, y, ground_z + cg};
    b.cg = cg;
    b.ground = ground_z;
    b.v = velocity;
    b.w = {0, 0, rate};
    b.inv_mass = 1 / mass;
    for (int i = 0; i < 3; ++i) b.inv_inertia[i] = 1 / inertia[i];
    // The exhaust and side stand put a scooter's centre of mass slightly off the tyre line (assumed 10 mm, to the right), so an unheld
    // motorcycle never balances exactly.
    const auto ball = [&](double px, double py, double pz, double radius, double mu, bool tyre) { b.spheres.push_back({{px, py + cg_offset, pz - cg}, radius, mu, tyre}); };
    if (shape && !shape->spheres.empty()) {  // the drawn machine: it lies on what is drawn
        drawn = true;
        // The same 10 mm off the line of the drawn tyres, which the mesh need not centre; the origin still starts at (x, y).
        double line = 0;
        int tyres = 0;
        for (const auto& s : shape->spheres) if (s.tyre) line += s.at[1] * scale, ++tyres;
        b.side = cg_offset - (tyres ? line / tyres : 0);
        b.x[0] += std::sin(yaw) * b.side;
        b.x[1] -= std::cos(yaw) * b.side;
        const auto placed = [&](double px, double py, double pz, double radius, double mu, bool tyre) { b.spheres.push_back({{px, py + b.side, pz - cg}, radius, mu, tyre}); };
        for (const auto& s : shape->spheres) placed(s.at[0] * scale, s.at[1] * scale, s.at[2] * scale, s.radius * scale, s.tyre ? tyre_lateral_mu : side_slide_mu, s.tyre);
        for (const auto& x : shape->boxes) {
            b.boxes.push_back({{x.centre[0] * scale, x.centre[1] * scale + b.side, x.centre[2] * scale - cg}, {x.half[0] * scale, x.half[1] * scale, x.half[2] * scale}});
        }
        for (const auto& s : b.spheres) b.reach = std::max(b.reach, norm(s.at));
        if (const auto& at = shape->seat) b.seat = VehicleShape::Seat{mul(at->hips, scale), mul(at->grip, scale), mul(at->foot, scale), at->lean};
        bodies.push_back(std::move(b));
        return int(bodies.size()) - 1;
    }
    ball(front_axle, 0, 0.06, 0.06, tyre_lateral_mu, true);
    ball(-rear_axle, 0, 0.06, 0.06, tyre_lateral_mu, true);
    for (const double m : {1.0, -1.0}) {
        ball(0.45, m * 0.325, 1.05, 0.02, side_slide_mu, false);  // bar ends
        ball(0.15, m * 0.22, 0.30, 0.03, side_slide_mu, false);   // board edges
        ball(-0.70, m * 0.15, 0.60, 0.04, side_slide_mu, false);  // rear body sides
        ball(0.55, m * 0.18, 0.60, 0.04, side_slide_mu, false);   // leg shield
    }
    ball(front_axle + 0.2, 0, 0.45, 0.06, side_slide_mu, false);
    ball(-rear_axle - 0.25, 0, 0.70, 0.05, side_slide_mu, false);
    const auto box = [&](double x0, double x1, double half, double z0, double z1) {
        b.boxes.push_back({{(x0 + x1) / 2, cg_offset, (z0 + z1) / 2 - cg}, {(x1 - x0) / 2, half, (z1 - z0) / 2}});
    };
    box(-0.75, 0.05, 0.16, 0.40, seat_top);   // seat and rear body
    box(0.05, 0.48, 0.20, 0.24, board_top);   // floorboard
    box(0.48, 0.62, 0.20, 0.30, 0.92);        // leg shield
    bodies.push_back(std::move(b));
    return int(bodies.size()) - 1;
}

void Sim::step(double h) {
    clock += h;
    for (const auto& car : vehicles) drawn |= car.measured;
    std::vector<int> person_of(bodies.size(), -1);
    for (std::size_t h_ = 0; h_ < humans.size(); ++h_) for (std::size_t i = 0; i < segment_count; ++i) person_of[humans[h_].first + i] = int(h_);
    std::vector<Previous> prior;
    prior.reserve(bodies.size());
    std::vector<char> frozen(bodies.size(), 0);
    for (const auto& person : humans) {
        if (person.held || person.asleep || person.gone) for (std::size_t i = 0; i < segment_count; ++i) frozen[person.first + i] = 1;
    }
    for (std::size_t i = 0; i < bodies.size(); ++i) frozen[i] |= bodies[i].asleep;
    for (std::size_t i = 0; i < bodies.size(); ++i) {
        auto& b = bodies[i];
        prior.push_back({b.x, b.q});
        if (!frozen[i] && b.inv_mass > 0) {
            b.v[2] -= gravity * h;
            auto local = rotate(conjugate(b.q), b.w);  // gyroscopic term
            Vec momentum{local[0] / b.inv_inertia[0], local[1] / b.inv_inertia[1], local[2] / b.inv_inertia[2]};
            const auto torque = cross(local, momentum);
            for (int k = 0; k < 3; ++k) local[k] -= h * torque[k] * b.inv_inertia[k];
            b.w = rotate(b.q, local);
            turn(b.q, mul(b.w, h));
        }
        const auto* person = person_of[i] < 0 ? nullptr : &humans[person_of[i]];
        if (!b.asleep && !(person && (person->asleep || person->gone))) b.x = add(b.x, mul(b.v, h));
    }
    std::vector<std::array<double, 3>> cars;  // vehicle pose before this substep: x, y, yaw
    for (const auto& car : vehicles) cars.push_back({car.x, car.y, car.yaw});
    std::vector<std::size_t> carriers;  // the bodies others can rest on
    for (std::size_t i = 0; i < bodies.size(); ++i) if (!bodies[i].boxes.empty()) carriers.push_back(i);
    for (auto& car : vehicles) { car.x += car.vx * h; car.y += car.vy * h; car.yaw += car.rate * h; }

    // Contacts against a vehicle release a held person before the joints are solved.
    const auto in_frame = [](double x, double y, double z, double yaw, const Vec& p) {
        const double c = std::cos(yaw), s = std::sin(yaw), dx = p[0] - x, dy = p[1] - y;
        return Vec{dx * c + dy * s, -dx * s + dy * c, p[2] - z};
    };
    const auto vehicle_local = [&](const Vehicle& car, const Vec& p) { return in_frame(car.x, car.y, car.z, car.yaw, p); };
    const auto owner = [&](std::size_t body) -> Human* { return person_of[body] < 0 ? nullptr : &humans[person_of[body]]; };
    const auto release = [&](std::size_t body) {
        wake(body);
        const auto* person = owner(body);
        if (!person) frozen[body] = 0;
        else for (std::size_t i = 0; i < segment_count; ++i) frozen[person->first + i] = 0;
    };

    for (auto& j : joints) {
        if (frozen[j.parent]) continue;
        auto &a = bodies[j.parent], &b = bodies[j.child];
        const auto beyond = [&](const Quat& relative) {  // the rotation (parent frame) from the nearest pose in range to this one
            const auto log = [](Quat q) {
                if (q[0] < 0) for (auto& c : q) c = -c;
                const Vec axis{q[1], q[2], q[3]};
                const double len = norm(axis);
                return len < 1e-12 ? Vec{} : mul(axis, 2 * std::atan2(len, q[0]) / len);
            };
            auto held = log(relative);
            bool inside = true;
            for (int k = 0; k < 3; ++k) { const double r = std::clamp(held[k], j.low[k], j.high[k]); inside &= r == held[k]; held[k] = r; }
            if (inside) return Vec{};
            const double angle = norm(held);
            Quat target{std::cos(angle / 2), 0, 0, 0};
            for (int k = 0; k < 3 && angle > 1e-12; ++k) target[k + 1] = held[k] / angle * std::sin(angle / 2);
            return log(product(relative, conjugate(target)));
        };
        const auto excess = beyond(product(conjugate(a.q), b.q));
        const double theta = norm(excess);
        if (theta < 1e-9) continue;
        // Only what this substep added becomes velocity; an older excess is taken back slowly and without one.
        const double added = std::max(0.0, theta - norm(beyond(product(conjugate(prior[j.parent].q), prior[j.child].q))));
        const auto n = rotate(a.q, mul(excess, 1 / theta));
        const auto ia = inverse_inertia(a, n), ib = inverse_inertia(b, n);
        // With the drawn shapes it is motion like any other instead. Kept out of the motion it is out of road friction's sight, and
        // against a standing car the body was walked over the road at 0.13 m/s for 47 s. Kept to those shapes, so that every other run
        // stays as it was.
        const double total = std::min(theta, added + limit_recovery * h), lambda = total / (dot(n, ia) + dot(n, ib)),
            quiet = drawn ? 0 : std::max(0.0, total - added) / (dot(n, ia) + dot(n, ib));
        turn(a.q, mul(ia, lambda));
        turn(b.q, mul(ib, -lambda));
        turn(prior[j.parent].q, mul(ia, quiet));
        turn(prior[j.child].q, mul(ib, -quiet));
    }
    for (int pass = 0; pass < 4; ++pass) {
        for (const auto& j : joints) {
            if (frozen[j.parent]) continue;
            auto &a = bodies[j.parent], &b = bodies[j.child];
            const auto ra = rotate(a.q, j.parent_at), rb = rotate(b.q, j.child_at);
            const auto gap = sub(add(b.x, rb), add(a.x, ra));
            const double len = norm(gap);
            if (len < 1e-10) continue;
            const auto n = mul(gap, 1 / len);
            const auto p = mul(n, len / (response(a, ra, n) + response(b, rb, n)));
            push(a, ra, p);
            push(b, rb, mul(p, -1));
        }
    }
    for (auto& g : grips) {
        if (!g.intact || frozen[g.body]) continue;
        auto &a = bodies[g.body], &bike = bodies[g.bike];
        const auto ra = rotate(a.q, g.local), rb = rotate(bike.q, g.anchor);
        const auto gap = sub(add(bike.x, rb), add(a.x, ra));
        const double len = norm(gap);
        double force = 0;
        if (len > 1e-10) {
            const auto n = mul(gap, 1 / len);
            const double demand = len / (response(a, ra, n) + response(bike, rb, n));
            // A hand never pulls with more than it can hold: an unbounded correction would fling the body.
            const double lambda = std::min(demand, g.limit * h * h);
            push(a, ra, mul(n, lambda));
            push(bike, rb, mul(n, -lambda));
            force = demand / (h * h);
        }
        g.load += (force - g.load) * std::min(1.0, h / grip_filter_s);
        if (g.load > g.limit || len > grip_reach_m) g.intact = false;
    }

    // Bodies against vehicles and against motorcycles, both sides giving way.
    for (std::size_t i = 0; i < bodies.size(); ++i) {
        if (const auto* person = owner(i); person && person->gone) continue;
        for (const auto& sphere : bodies[i].spheres) {
            // A motorcycle against a road vehicle belongs to the traffic core's planar solver (both sides' impulse), not to this one.
            const int who = person_of[i];
            const auto* list = who >= 0 && std::size_t(who) < near.size() ? &near[who] : nullptr;
            for (std::size_t k = 0; k < (bodies[i].boxes.empty() ? list ? list->size() : vehicles.size() : 0); ++k) {
                const std::size_t c = list ? std::size_t((*list)[k]) : k;
                auto& car = vehicles[c];
                if (car.profile.empty()) continue;
                const auto p = bodies[i].point(sphere.at);
                if (std::hypot(p[0] - car.x, p[1] - car.y) > car.length / 2 + car.width / 2 + sphere.radius + 0.1) continue;
                const auto old = before_point(prior[i], sphere.at);
                const auto surface = prism(car, vehicle_local(car, p), in_frame(cars[c][0], cars[c][1], car.z, cars[c][2], old));
                double depth = sphere.radius - surface.distance;
                if (depth <= 0) continue;
                if (frozen[i]) {  // a car all but standing wakes no body at rest and takes over nobody walking: no balance is modelled
                    if (std::hypot(car.vx, car.vy) < 0.25) continue;
                    release(i);
                }
                const double co = std::cos(car.yaw), si = std::sin(car.yaw);
                const Vec n{surface.normal[0] * co - surface.normal[1] * si, surface.normal[0] * si + surface.normal[1] * co, surface.normal[2]};
                const auto contact = sub(p, mul(n, sphere.radius));
                const Vec arm{contact[0] - car.x, contact[1] - car.y, 0};
                const auto surface_velocity = add({car.vx, car.vy, 0}, cross({0, 0, car.rate}, arm));
                const auto slip = sub(sub(p, old), mul(surface_velocity, h));
                const double approach = -dot(slip, n);
                depth = std::min(depth, std::max(0.0, approach) + push_out_speed * h);
                const double quiet = std::max(0.0, depth - std::max(0.0, approach));
                auto& b = bodies[i];
                const auto r = sub(contact, b.x);
                const auto car_response = [&](const Vec& d) {
                    const double z = cross(arm, d)[2];
                    return car.inv_mass * (d[0] * d[0] + d[1] * d[1]) + car.inv_inertia * z * z;
                };
                const double lambda = depth / (response(b, r, n) + car_response(n));
                auto impulse = mul(n, (lambda - quiet / (response(b, r, n) + car_response(n))) / h);
                const auto tangent = sub(slip, mul(n, -approach));
                const double length = norm(tangent);
                if (length > 1e-12) {
                    const auto t = mul(tangent, -1 / length);
                    const double friction = std::min(length / (response(b, r, t) + car_response(t)), vehicle_mu * lambda);
                    impulse = add(impulse, mul(t, friction / h));
                }
                const auto applied = mul(add(impulse, mul(n, quiet / (response(b, r, n) + car_response(n)) / h)), h);  // positions
                car.closing = std::max(car.closing, approach / h);
                if (const auto* person = owner(i); person && i == person->first + Head && !car.head) {
                    car.head = Vehicle::Head{clock, vehicle_local(car, contact)};
                }
                if (!car.first_contact) car.first_contact = clock;
                car.impulse += dot(impulse, n);
                if (owner(i)) touch(int(c), -1, std::size_t(person_of[i]), dot(impulse, n), approach / h);
                ledger.vehicle = add(ledger.vehicle, impulse);
                car.reaction = sub(car.reaction, impulse);
                push(b, r, applied);
                carry(prior[i], b, r, mul(n, quiet / (response(b, r, n) + car_response(n))));
                car.x -= car.inv_mass * applied[0];
                car.y -= car.inv_mass * applied[1];
                car.yaw -= car.inv_inertia * cross(arm, applied)[2];
                car.vx -= car.inv_mass * impulse[0];
                car.vy -= car.inv_mass * impulse[1];
                car.rate -= car.inv_inertia * cross(arm, impulse)[2];
            }
            for (const std::size_t k : carriers) {
                auto& bike = bodies[k];
                if (k == i || frozen[k]) continue;
                auto& b = bodies[i];
                if (!b.boxes.empty()) continue;  // motorcycle against motorcycle belongs to the traffic solver
                const auto p = b.point(sphere.at);
                if (norm(sub(p, bike.x)) > 1.6) continue;
                const auto old = before_point(prior[i], sphere.at);
                const auto local = rotate(conjugate(bike.q), sub(p, bike.x));
                const auto was = rotate(conjugate(prior[k].q), sub(old, prior[k].x));
                for (const auto& box : bike.boxes) {
                    const auto surface = box_surface(box, local, was);
                    double depth = sphere.radius - surface.distance;
                    if (depth <= 0 || (bodies[i].inv_mass == 0)) continue;
                    if (frozen[i]) {
                        if (norm(bike.v) < 0.25) continue;
                        release(i);
                    }
                    const auto n = rotate(bike.q, surface.normal);
                    const auto contact = sub(p, mul(n, sphere.radius));
                    const auto ra = sub(contact, b.x), rb = sub(contact, bike.x);
                    const auto carried = bike.point(rotate(conjugate(bike.q), rb));
                    const auto carried_before = before_point(prior[k], rotate(conjugate(bike.q), rb));
                    const auto slip = sub(sub(p, old), sub(carried, carried_before));
                    const double approach = -dot(slip, n);
                    depth = std::min(depth, std::max(0.0, approach) + push_out_speed * h);
                    const double quiet = std::max(0.0, depth - std::max(0.0, approach)) / (response(b, ra, n) + response(bike, rb, n));
                    const double lambda = depth / (response(b, ra, n) + response(bike, rb, n));
                    auto applied = mul(n, lambda);
                    const auto tangent = sub(slip, mul(n, -approach));
                    if (const double length = norm(tangent); length > 1e-12) {
                        const auto t = mul(tangent, -1 / length);
                        applied = add(applied, mul(t, std::min(length / (response(b, ra, t) + response(bike, rb, t)), vehicle_mu * lambda)));
                    }
                    if (owner(i)) touch(-1, int(k), std::size_t(person_of[i]), (lambda - quiet) / h, approach / h);
                    push(b, ra, applied);
                    push(bike, rb, mul(applied, -1));
                    carry(prior[i], b, ra, mul(n, quiet));
                    carry(prior[k], bike, rb, mul(n, -quiet));
                    break;
                }
            }
            // The road, a plane at ground_z.
            auto& b = bodies[i];
            if (frozen[i] || b.inv_mass == 0) continue;
            const auto p = b.point(sphere.at);
            const double depth = b.ground + sphere.radius - p[2];
            if (depth <= 0) continue;
            const Vec n{0, 0, 1}, contact{p[0], p[1], b.ground};
            const auto r = sub(contact, b.x);
            const auto local = rotate(conjugate(b.q), r);
            const auto slip = sub(b.point(local), before_point(prior[i], local));
            const double lambda = depth / response(b, r, n);
            push(b, r, mul(n, lambda));
            // An overlap the body did not move into this substep is taken back without velocity.
            const double sunk = std::max(0.0, depth - std::max(0.0, before_point(prior[i], sphere.at)[2] - p[2]) - gravity * h * h);
            if (sunk > 0) carry(prior[i], b, r, mul(n, sunk / response(b, r, n)));
            ledger.ground[2] += lambda / h;
            ledger.ground_normal += lambda / h;
            const auto rub = [&](Vec t, double amount, double mu) {  // Coulomb friction along the unit vector t against `amount` of slip
                if (std::abs(amount) < 1e-12) return;
                if (amount > 0) t = mul(t, -1);
                const auto arm = sub(contact, b.x);
                const double friction = std::min(std::abs(amount) / response(b, arm, t), mu * lambda);
                push(b, arm, mul(t, friction));
                ledger.ground = add(ledger.ground, mul(t, friction / h));
            };
            const auto* person = owner(i);
            const double mu = sphere.mu >= 0 ? sphere.mu : person->ground_mu;
            if (sphere.tyre) {
                auto axle = rotate(b.q, {1, 0, 0});
                axle[2] = 0;
                const double len = norm(axle);
                if (len < 1e-9) continue;
                const auto along = mul(axle, 1 / len);
                const Vec across{-along[1], along[0], 0};
                rub(across, dot(slip, across), mu);
                rub(along, dot(slip, along), tyre_rolling);
            } else {
                const Vec flat{slip[0], slip[1], 0};
                if (const double len = norm(flat); len > 1e-12) rub(mul(flat, 1 / len), len, mu);
            }
        }
    }

    for (std::size_t i = 0; i < bodies.size(); ++i) {
        auto& b = bodies[i];
        if (frozen[i] || b.inv_mass == 0) continue;
        b.v = mul(sub(b.x, prior[i].x), 1 / h);
        const auto d = product(b.q, conjugate(prior[i].q));
        b.w = mul({d[1], d[2], d[3]}, (d[0] < 0 ? -2 : 2) / h);
    }
    for (const auto& j : joints) {
        if (frozen[j.parent]) continue;
        auto &a = bodies[j.parent], &b = bodies[j.child];
        const auto relative = sub(b.w, a.w);
        const double speed = norm(relative);
        if (speed < 1e-9) continue;
        const auto n = mul(relative, 1 / speed);
        const auto ia = inverse_inertia(a, n), ib = inverse_inertia(b, n);
        const double total = dot(n, ia) + dot(n, ib), impulse = speed * std::min(1.0, joint_damping * h * total) / total;
        a.w = add(a.w, mul(ia, impulse));
        b.w = sub(b.w, mul(ib, impulse));
    }
    const auto still = [&](const Rigid& b, const Pose& mark) {  // a turn counts at b.reach from the centre
        const double cosine = std::abs(b.q[0] * mark.q[0] + b.q[1] * mark.q[1] + b.q[2] * mark.q[2] + b.q[3] * mark.q[3]);
        const double turned = 2 * std::acos(std::min(1.0, cosine));
        return norm(sub(b.x, mark.x)) < rest_speed * rest_after_s && turned * b.reach < rest_speed * rest_after_s;
    };
    for (auto& person : humans) {
        if (person.held || person.asleep || person.gone) continue;
        bool quiet = true;
        for (std::size_t i = 0; i < segment_count && person.quiet > 0; ++i) quiet &= still(bodies[person.first + i], person.mark[i]);
        if (!quiet || person.quiet == 0) for (std::size_t i = 0; i < segment_count; ++i) person.mark[i] = {bodies[person.first + i].x, bodies[person.first + i].q};
        person.quiet = quiet ? person.quiet + h : 0;
        if (person.quiet < rest_after_s) continue;
        person.asleep = true;
        for (std::size_t i = 0; i < segment_count; ++i) bodies[person.first + i].v = bodies[person.first + i].w = {};
    }
    for (const std::size_t i : carriers) {
        auto& b = bodies[i];
        if (b.asleep || b.inv_mass == 0) continue;
        const bool down = rotate(b.q, {0, 0, 1})[2] < 0.5;  // a motorcycle still near upright is never at rest by itself
        const bool quiet = down && (b.quiet == 0 || still(b, b.mark));
        if (!quiet || b.quiet == 0) b.mark = {b.x, b.q};
        b.quiet = quiet ? b.quiet + h : 0;
        if (b.quiet >= rest_after_s) { b.asleep = true; b.v = b.w = {}; }
    }
}

void Sim::touch(int vehicle, int carrier, std::size_t human, double impulse, double closing) {
    auto at = std::find_if(touches.begin(), touches.end(), [&](const Touch& t) { return t.vehicle == vehicle && t.carrier == carrier && t.human == human; });
    if (at == touches.end()) at = touches.insert(at, {vehicle, carrier, human, 0, closing, closing});
    at->impulse += impulse;
    at->closing = std::max(at->closing, closing);
}

void Sim::wake(std::size_t body) {
    for (auto& person : humans) {
        if (body < person.first || body >= person.first + segment_count) continue;
        person.held = person.asleep = false;
        person.quiet = 0;
        return;
    }
    bodies[body].asleep = false;
    bodies[body].quiet = 0;
}

std::vector<int> Sim::compact(std::vector<char> drop) {
    drop.resize(bodies.size(), 0);
    for (const auto& person : humans) if (person.gone) for (std::size_t i = 0; i < segment_count; ++i) drop[person.first + i] = 1;
    std::vector<int> to(bodies.size(), -1);
    std::size_t kept = 0;
    for (std::size_t i = 0; i < bodies.size(); ++i) {
        if (drop[i]) continue;
        if (kept != i) bodies[kept] = std::move(bodies[i]);
        to[i] = int(kept++);
    }
    bodies.resize(kept);
    joints.erase(std::remove_if(joints.begin(), joints.end(), [&](const Joint& j) { return to[j.parent] < 0; }), joints.end());
    for (auto& j : joints) { j.parent = to[j.parent]; j.child = to[j.child]; }
    grips.erase(std::remove_if(grips.begin(), grips.end(), [&](const Grip& g) { return to[g.body] < 0 || to[g.bike] < 0; }), grips.end());
    for (auto& g : grips) { g.body = to[g.body]; g.bike = to[g.bike]; }
    humans.erase(std::remove_if(humans.begin(), humans.end(), [](const Human& p) { return p.gone; }), humans.end());
    for (auto& person : humans) person.first = std::size_t(to[person.first]);
    return to;
}

double Sim::overlap() const {
    double deepest = 0;
    for (const auto& person : humans) {
        if (person.gone) continue;
        for (std::size_t i = 0; i < segment_count; ++i) {
            for (const auto& sphere : bodies[person.first + i].spheres) {
                const auto p = bodies[person.first + i].point(sphere.at);
                for (const auto& car : vehicles) {
                    if (car.profile.empty()) continue;
                    const double c = std::cos(car.yaw), s = std::sin(car.yaw), dx = p[0] - car.x, dy = p[1] - car.y;
                    const Vec local{dx * c + dy * s, -dx * s + dy * c, p[2] - car.z};
                    deepest = std::max(deepest, sphere.radius - prism(car, local, local).distance);
                }
                for (const auto& bike : bodies) {
                    const auto local = rotate(conjugate(bike.q), sub(p, bike.x));
                    for (const auto& box : bike.boxes) deepest = std::max(deepest, sphere.radius - box_surface(box, local, local).distance);
                }
            }
        }
    }
    return deepest;
}

Vec Sim::momentum() const {
    Vec total{};
    for (const auto& b : bodies) total = add(total, mul(b.v, 1 / b.inv_mass));
    return total;
}

double Sim::energy() const {
    double total = 0;
    for (const auto& b : bodies) {
        const auto local = rotate(conjugate(b.q), b.w);
        total += (0.5 * dot(b.v, b.v) + gravity * (b.x[2] - ground_z)) / b.inv_mass;
        for (int i = 0; i < 3; ++i) total += 0.5 * local[i] * local[i] / b.inv_inertia[i];
    }
    return total;
}

}  // namespace junction::bodies
