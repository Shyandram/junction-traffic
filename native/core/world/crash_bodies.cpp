#include "world/crash_bodies.h"

#include <algorithm>
#include <cmath>

namespace junction {
namespace {

using bodies::Vec;
constexpr double walking_speed = 1.4;  // m/s: below this a rider has no control of the motorcycle once it is struck (assumed)
constexpr double contact_speed = 0.25;  // PhysicsWorld::resting_speed: a slower touch is not a crash
constexpr double rider_mass = 70, rider_height = 1.70;  // assumed; the motorcycle preset mass includes the rider
// A rider keeps the motorcycle when both hands can bring the two to their common velocity within the crash pulse (assumed 0.1 s, grip
// strength in human_body.h): no limp body can be simulated sitting, so until then he is part of it. Seat friction is left out (assumed).
constexpr double crash_pulse_s = 0.1;
constexpr double episode_gap_s = 1.0;  // contacts closer together than this are one crash: "stayed" is said once (assumed)
constexpr double off_seat_m = 1.5;     // at rest within this of the motorcycle the rider fell with it (assumed)

constexpr double walker_reach_m = 1.0;  // a standing body's half span and the play of one step, beyond the vehicle's outline (assumed)
constexpr double body_reach_m = 2.0;    // the same for a body lying or flying: its length from the pelvis (assumed)

// Whether the vehicle's box can come within `margin` of a point moving at (ux, uy) during this step: both ends of the path the point
// describes in the vehicle's frame, boxed, against the grown outline. Errs on the side of yes.
bool reaches(const BodyVehicle& v, double px, double py, double ux, double uy, double dt, double margin) {
    double low[2]{1e18, 1e18}, high[2]{-1e18, -1e18};
    for (const bool end : {false, true}) {
        const double yaw = end ? v.end_yaw : v.yaw, c = std::cos(yaw), s = std::sin(yaw);
        const double dx = px + (end ? ux * dt - v.end_x : -v.x), dy = py + (end ? uy * dt - v.end_y : -v.y);
        const double local[2]{dx * c + dy * s, -dx * s + dy * c};
        for (int k = 0; k < 2; ++k) { low[k] = std::min(low[k], local[k]); high[k] = std::max(high[k], local[k]); }
    }
    const double half[2]{v.length / 2 + margin, v.width / 2 + margin};
    return low[0] <= half[0] && high[0] >= -half[0] && low[1] <= half[1] && high[1] >= -half[1];
}

double wrap(double a) { return std::remainder(a, 6.283185307179586); }

}  // namespace

void CrashBodies::step(std::vector<BodyVehicle>& vehicles, std::vector<BodyPerson>& people, double dt,
    std::vector<BodyContact>& contacts, std::vector<BodyOutcome>& outcomes) {
    const int substeps = std::max(1, int(std::ceil(dt / bodies::substep - 1e-9)));
    const double h = dt / substeps;
    for (auto& bike : bikes) bike.fresh = false;
    // Walkers nobody has touched are rebuilt every step, and only where a vehicle can reach them: a body costs nothing otherwise. What
    // this step's inputs no longer hold has left the simulation: a body must not go on unseen and be struck.
    for (const auto& person : persons) {
        auto& human = sim.humans[person.human];
        human.gone = human.held || std::none_of(people.begin(), people.end(), [&](const BodyPerson& p) { return p.id == person.id; });
    }
    std::vector<char> drop(sim.bodies.size(), 0);
    for (const auto& bike : bikes) {
        if (std::any_of(vehicles.begin(), vehicles.end(), [&](const BodyVehicle& v) { return v.id == bike.id; })) continue;
        sim.humans[bike.rider].gone = true;
        drop[bike.body] = 1;
    }
    {
        std::vector<int> human_to;
        int kept = 0;
        for (const auto& human : sim.humans) human_to.push_back(human.gone ? -1 : kept++);
        const auto body_to = sim.compact(drop);
        persons.erase(std::remove_if(persons.begin(), persons.end(), [&](const Person& p) { return human_to[p.human] < 0; }), persons.end());
        for (auto& p : persons) p.human = std::size_t(human_to[p.human]);
        bikes.erase(std::remove_if(bikes.begin(), bikes.end(), [&](const Bike& b) { return body_to[b.body] < 0; }), bikes.end());
        for (auto& bike : bikes) { bike.body = body_to[bike.body]; bike.rider = std::size_t(human_to[bike.rider]); }
    }
    for (auto& p : people) {
        if (std::any_of(persons.begin(), persons.end(), [&](const Person& q) { return q.id == p.id; })) continue;
        if (std::none_of(vehicles.begin(), vehicles.end(), [&](const BodyVehicle& v) { return reaches(v, p.x, p.y, p.vx, p.vy, dt, walker_reach_m); })) continue;
        sim.ground_z = p.z;
        persons.push_back({p.id, sim.add_standing(p.id, p.x, p.y, p.yaw, {p.vx, p.vy, 0}, p.height, p.mass, p.mu)});
    }

    sim.vehicles.clear();
    std::vector<std::size_t> slot;
    for (std::size_t i = 0; i < vehicles.size(); ++i) {
        auto& v = vehicles[i];
        const auto bike = std::find_if(bikes.begin(), bikes.end(), [&](const Bike& b) { return b.id == v.id; });
        if (bike != bikes.end()) {
            auto& body = sim.bodies[bike->body];
            // A planar impulse (another vehicle) moves the fallen motorcycle; without one the planar solver's own motion is dropped.
            if (v.closing) {
                sim.wake(bike->body);
                body.v[0] += v.vx - bike->vx;
                body.v[1] += v.vy - bike->vy;
                body.w[2] += v.rate - bike->rate;
            }
            continue;
        }
        bodies::Vehicle car;
        car.id = v.id;
        car.x = v.x;
        car.y = v.y;
        car.z = v.z;
        car.yaw = v.yaw;
        car.vx = (v.end_x - v.x) / dt;
        car.vy = (v.end_y - v.y) / dt;
        car.rate = wrap(v.end_yaw - v.yaw) / dt;
        car.length = v.length;
        car.width = v.width;
        car.inv_mass = v.fixed ? 0 : 1 / v.mass;
        car.inv_inertia = v.fixed ? 0 : 1 / v.inertia;
        car.profile = v.profile;
        car.measured = v.measured;
        sim.vehicles.push_back(std::move(car));
        slot.push_back(i);
    }
    // Each body against the vehicles it can reach, and only those vehicles in the solver; their order is kept.
    double fastest = 0;
    for (const auto& car : sim.vehicles) fastest = std::max(fastest, std::hypot(car.vx, car.vy));
    sim.near.assign(sim.humans.size(), {});
    std::vector<int> used(sim.vehicles.size(), -1);
    for (std::size_t h_ = 0; h_ < sim.humans.size(); ++h_) {
        const auto& pelvis = sim.bodies[sim.humans[h_].first];
        const double margin = sim.humans[h_].held ? walker_reach_m : body_reach_m + fastest * dt;
        for (std::size_t c = 0; c < sim.vehicles.size(); ++c) {
            if (!reaches(vehicles[slot[c]], pelvis.x[0], pelvis.x[1], pelvis.v[0], pelvis.v[1], dt, margin)) continue;
            sim.near[h_].push_back(int(c));
            used[c] = 0;
        }
    }
    {
        std::size_t kept = 0;
        for (std::size_t c = 0; c < sim.vehicles.size(); ++c) {
            if (used[c] < 0) continue;
            used[c] = int(kept);
            if (kept != c) { sim.vehicles[kept] = std::move(sim.vehicles[c]); slot[kept] = slot[c]; }
            ++kept;
        }
        sim.vehicles.resize(kept);
        slot.resize(kept);
        for (auto& list : sim.near) for (auto& c : list) c = used[c];
    }
    const auto start = sim.vehicles;
    sim.touches.clear();
    std::vector<char> was_held;  // walkers as the step begins: the touch that takes one over is a contact however slow
    for (const auto& human : sim.humans) was_held.push_back(human.held);
    const bool awake = std::any_of(sim.humans.begin(), sim.humans.end(), [](const auto& p) { return !p.gone && !p.asleep; }) ||
        std::any_of(bikes.begin(), bikes.end(), [&](const Bike& b) { return !sim.bodies[b.body].asleep; }) ||
        std::any_of(sim.vehicles.begin(), sim.vehicles.end(), [](const auto& v) { return std::hypot(v.vx, v.vy) >= 0.25; });
    if (awake) for (int i = 0; i < substeps; ++i) sim.step(h);
    clock += dt;
    for (std::size_t c = 0; c < sim.vehicles.size(); ++c) {
        const auto& car = sim.vehicles[c];
        auto& v = vehicles[slot[c]];
        v.dvx = car.vx - start[c].vx;
        v.dvy = car.vy - start[c].vy;
        v.drate = car.rate - start[c].rate;
    }
    for (const auto& t : sim.touches) {
        if (t.closing < contact_speed && !was_held[t.human]) continue;
        const auto person = std::find_if(persons.begin(), persons.end(), [&](const Person& q) { return q.human == t.human; });
        if (person == persons.end()) continue;  // a thrown rider
        std::string striker;
        if (t.vehicle >= 0) striker = sim.vehicles[t.vehicle].id;
        else for (const auto& bike : bikes) if (bike.body == t.carrier) striker = bike.id;
        if (touched.insert({striker, person->id}).second) contacts.push_back({striker, person->id, t.impulse, std::max(0.0, t.first >= contact_speed ? t.first : t.closing)});
    }

    // A motorcycle in a contact either keeps its rider, and the two go on at their common velocity, or leaves the traffic core's
    // upright model here with him as a body of his own.
    for (auto& v : vehicles) {
        if (!v.motorcycle || v.fixed || std::any_of(bikes.begin(), bikes.end(), [&](const Bike& b) { return b.id == v.id; })) continue;
        const bool by_body = std::any_of(contacts.begin(), contacts.end(), [&](const BodyContact& c) { return c.vehicle == v.id; });
        if (!by_body && !v.closing && std::hypot(v.dvx, v.dvy) <= 1e-6) continue;
        const double mass = v.mass, after_x = v.vx + v.dvx, after_y = v.vy + v.dvy;
        const bool crash = by_body || (v.closing && *v.closing >= contact_speed);
        const double load = mass * rider_mass / (mass + rider_mass) * std::hypot(after_x - v.before_vx, after_y - v.before_vy) / crash_pulse_s;
        if (load <= 2 * bodies::hand_grip_n && !(crash && std::hypot(after_x, after_y) < walking_speed)) {
            v.dvx = (mass * after_x + rider_mass * v.before_vx) / (mass + rider_mass) - v.vx;
            v.dvy = (mass * after_y + rider_mass * v.before_vy) / (mass + rider_mass) - v.vy;
            if (!crash) {
                if (v.closing) unhurt.insert(v.id);  // touched, too slowly to be a crash: he is still on it
                continue;
            }
            const auto last = last_contact.find(v.id);
            if (last == last_contact.end() || clock - last->second > episode_gap_s) outcomes.push_back({v.id, "stayed", {v.end_x, v.end_y, v.z + 0.87}});
            last_contact[v.id] = clock;
            continue;
        }
        const double k = v.spec_mass > 0 ? mass / v.spec_mass : 1;
        const double cg = v.cg_height > 0.1 ? v.cg_height : bodies::motorcycle_origin_to_cg;
        const Vec inertia{v.roll_inertia > 0 ? v.roll_inertia * k : mass * 0.11, v.pitch_inertia > 0 ? v.pitch_inertia * k : mass * 0.28,
            v.spec_mass > 0 ? v.inertia * k : mass * 0.25};
        sim.ground_z = v.z;
        const int body = sim.add_motorcycle(v.end_x, v.end_y, v.end_yaw, {after_x, after_y, 0}, v.rate + v.drate, mass, inertia, cg,
            v.front_axle > 0 ? v.front_axle : v.length * 0.35, v.rear_axle > 0 ? v.rear_axle : v.length * 0.35,
            v.shape, v.shape ? v.length / v.shape->length : 1);
        const auto rider = sim.add_seated(v.id + "-rider", body, {v.before_vx, v.before_vy, 0}, rider_height, rider_mass);
        sim.humans[rider].ground_mu = 0.65;  // rider_slide_mu (rider.h)
        bikes.push_back({v.id, body, rider, false, true, v.vx, v.vy, v.rate, std::cos(v.yaw), std::sin(v.yaw)});
    }

    for (auto& bike : bikes) {
        const auto& body = sim.bodies[bike.body];
        const auto& rider = sim.humans[bike.rider];
        if (bike.reported || rider.gone || !rider.asleep) continue;  // what happened is read from where the two came to rest
        bike.reported = true;
        const auto pelvis = sim.bodies[rider.first].x;
        const double dx = pelvis[0] - body.x[0], dy = pelvis[1] - body.x[1];
        const double along = dx * bike.ahead_x + dy * bike.ahead_y, across = std::abs(-dx * bike.ahead_y + dy * bike.ahead_x);
        const std::string outcome = std::hypot(dx, dy) < off_seat_m ? "fell_with_bike" : -along > across ? "left_behind" : along > across ? "thrown_over" : "thrown_aside";
        outcomes.push_back({bike.id, outcome, pelvis});
        this->outcomes[bike.id] = outcome;
    }
    for (auto& v : vehicles) {
        const auto bike = std::find_if(bikes.begin(), bikes.end(), [&](const Bike& b) { return b.id == v.id; });
        if (bike == bikes.end()) continue;
        const auto& body = sim.bodies[bike->body];
        bike->vx = v.vx + v.dvx;
        bike->vy = v.vy + v.dvy;
        bike->rate = v.rate + v.drate;
        const Vec origin = body.point({0, body.side, -body.cg});
        const auto f = bodies::rotate(body.q, {1, 0, 0}), l = bodies::rotate(body.q, {0, 1, 0}), u = bodies::rotate(body.q, {0, 0, 1});
        v.pose = BodyVehicle::Pose{origin[0], origin[1], std::max(body.ground, origin[2]), std::atan2(f[1], f[0]),
            std::asin(std::clamp(f[2], -1.0, 1.0)), std::atan2(l[2], u[2]), body.v[0], body.v[1], body.w[2], !body.asleep};
        bike->vx = body.v[0];
        bike->vy = body.v[1];
        bike->rate = body.w[2];
    }

    for (auto& p : people) {
        const auto person = std::find_if(persons.begin(), persons.end(), [&](const Person& q) { return q.id == p.id; });
        if (person == persons.end() || sim.humans[person->human].held) {  // still walking
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            continue;
        }
        const auto& human = sim.humans[person->human];
        p.changed = true;
        p.struck = !human.held;  // whoever or whatever took the person over, the traffic core must hand them on
        const auto& pelvis = sim.bodies[human.first];
        Vec momentum{};
        p.min = {1e18, 1e18, 1e18};
        p.max = {-1e18, -1e18, -1e18};
        for (std::size_t i = 0; i < bodies::segment_count; ++i) {
            const auto& b = sim.bodies[human.first + i];
            for (int k = 0; k < 3; ++k) momentum[k] += b.v[k] / b.inv_mass / human.mass;
            for (const auto& s : b.spheres) {
                const auto at = b.point(s.at);
                for (int k = 0; k < 3; ++k) { p.min[k] = std::min(p.min[k], at[k] - s.radius); p.max[k] = std::max(p.max[k], at[k] + s.radius); }
            }
        }
        p.x = pelvis.x[0];
        p.y = pelvis.x[1];
        p.vx = momentum[0];
        p.vy = momentum[1];
        p.moving = !human.asleep;
    }
}

void CrashBodies::rows(std::vector<BodyRow>& people, std::vector<BodyRow>& riders) const {
    const auto row = [&](const bodies::Human& human) {
        BodyRow out;
        out.id = human.id;
        out.settled = human.asleep;
        out.height = human.height;
        out.mass = human.mass;
        out.ground_z = sim.bodies[human.first].ground;
        // One row per segment in bodies::Segment order: the joint it hangs from (world) and its orientation. The pelvis, the
        // root, is given at the midpoint between the hips.
        for (std::size_t i = 0; i < bodies::segment_count; ++i) {
            const auto& b = sim.bodies[human.first + i];
            Vec at{};
            for (const auto& j : sim.joints) {
                if (i && j.child == int(human.first + i)) at = b.point(j.child_at);
                if (!i && j.parent == int(human.first) && (j.child == int(human.first + bodies::ThighL) || j.child == int(human.first + bodies::ThighR))) {
                    const auto hip = b.point(j.parent_at);
                    for (int k = 0; k < 3; ++k) at[k] += hip[k] / 2;
                }
            }
            out.segments.push_back({at[0], at[1], at[2], b.q[0], b.q[1], b.q[2], b.q[3]});
        }
        const auto& pelvis = sim.bodies[human.first];
        out.position = pelvis.x;
        out.velocity = pelvis.v;
        const auto f = bodies::rotate(pelvis.q, {1, 0, 0});
        out.yaw = std::atan2(f[1], f[0]);
        return out;
    };
    for (const auto& person : persons) {
        const auto& human = sim.humans[person.human];
        if (!human.held && !human.gone) people.push_back(row(human));
    }
    for (const auto& bike : bikes) {
        const auto& human = sim.humans[bike.rider];
        if (human.gone || bike.fresh) continue;
        auto out = row(human);
        out.source = bike.id;
        riders.push_back(std::move(out));
    }
}

double CrashBodies::rider_mass_kg() { return rider_mass; }

bool CrashBodies::fell(const std::string& id) const {
    return outcomes.count(id) || std::any_of(bikes.begin(), bikes.end(), [&](const Bike& b) { return b.id == id; });
}

bool CrashBodies::down(const std::string& id) const {
    return std::any_of(persons.begin(), persons.end(), [&](const Person& p) { return p.id == id && !sim.humans[p.human].held; });
}

bool CrashBodies::live() const {
    for (const auto& person : persons) if (const auto& h = sim.humans[person.human]; !h.gone && !h.held && !h.asleep) return true;
    for (const auto& bike : bikes) {
        const auto& human = sim.humans[bike.rider];
        if ((!human.gone && !human.asleep) || !sim.bodies[bike.body].asleep) return true;
    }
    return false;
}

}  // namespace junction
