// Checks of human_body.cpp. No argument: the pass/fail checks (exit 1 on a failure). "measure": figures and timing, old ragdoll beside new.
#include "../../human_body.h"
#include "../../ragdoll.h"
#include "../crash_bodies.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <sstream>

using namespace junction;
using bodies::Sim;
using bodies::Vec;

namespace {
int failures = 0;
void check(bool ok, const char* label, double value = 0) {
    failures += !ok;
    std::printf("%s %s (%.6g)\n", ok ? "ok  " : "FAIL", label, value);
}
constexpr double pi = 3.14159265358979323846;
const char* car_outline = nullptr;  // "outline <file>": the checks' car has this measured side outline instead of the generic front
void use_outline(bodies::Vehicle& v, const char* path);

bodies::Vehicle car(double x, double speed, double length = 4.63, double width = 1.78, double mass = 1275) {
    bodies::Vehicle v;
    v.id = "car";
    v.x = x;
    v.vx = speed;
    v.length = length;
    v.width = width;
    v.inv_mass = 1 / mass;
    v.inv_inertia = 12 / (mass * (length * length + width * width));
    for (const auto& p : ragdoll_front(0)) v.profile.push_back({p[0], p[1]});
    if (car_outline) use_outline(v, car_outline);
    return v;
}
// A car at the old cases' speed hits a person crossing from the side; it brakes at 7 m/s² from the contact.
Sim strike(double kmh, double facing = pi / 2) {
    Sim sim;
    sim.add_standing("p", 0, 0, facing, {0, 1.2, 0}, 1.75, 75, 0.6);
    sim.vehicles.push_back(car(-4.63 / 2 - 0.3, kmh / 3.6));
    return sim;
}
void drive(Sim& sim, double seconds) {
    for (int i = 0, n = int(std::lround(seconds / bodies::substep)); i < n; ++i) {
        for (auto& v : sim.vehicles) if (v.first_contact) {  // locked wheels: the whole planar motion brakes
            const double speed = std::hypot(v.vx, v.vy), k = speed > 0 ? std::max(0.0, speed - 7 * bodies::substep) / speed : 0;
            v.vx *= k;
            v.vy *= k;
            v.rate = std::abs(v.rate) > 2 * bodies::substep ? v.rate - std::copysign(2 * bodies::substep, v.rate) : 0;
        }
        sim.step();
    }
}
double lowest(const Sim& sim) {
    double low = 1e9;
    for (const auto& b : sim.bodies) if (b.boxes.empty()) for (const auto& s : b.spheres) low = std::min(low, b.point(s.at)[2] - s.radius - sim.ground_z);
    return low;
}
double highest(const Sim& sim) {
    double high = -1e9;
    for (const auto& b : sim.bodies) if (b.boxes.empty()) for (const auto& s : b.spheres) high = std::max(high, b.point(s.at)[2] + s.radius - sim.ground_z);
    return high;
}
double fastest(const Sim& sim) {
    double v = 0;
    for (const auto& b : sim.bodies) v = std::max(v, std::hypot(b.v[0], b.v[1], b.v[2]));
    return v;
}
double joint_gap(const Sim& sim) {
    double gap = 0;
    for (const auto& j : sim.joints) {
        const auto a = sim.bodies[j.parent].point(j.parent_at), b = sim.bodies[j.child].point(j.child_at);
        gap = std::max(gap, std::hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
    }
    return gap;
}
double roll_of(const Sim& sim, int bike) {
    const auto up = bodies::rotate(sim.bodies[bike].q, {0, 0, 1});
    return std::acos(std::clamp(up[2], -1.0, 1.0)) * 180 / pi;
}
int motorcycle(Sim& sim, double speed, double mass = 160) {
    return sim.add_motorcycle(0, 0, 0, {speed, 0, 0}, 0, mass, {18, 45, 40}, bodies::motorcycle_origin_to_cg, 0.65, 0.65);
}

void checks() {
    {
        Sim sim;  // free flight: no road, no vehicle
        sim.add_standing("p", 0, 0, 0.4, {3, -1, 2}, 1.75, 75, 0.6);
        for (auto& b : sim.bodies) b.ground = -1000;
        sim.ground_z = -1000;
        sim.humans[0].held = false;
        sim.bodies[bodies::Chest].w = {2, 3, 1};
        sim.bodies[bodies::ShankL].w = {0, 8, 0};
        const auto p0 = sim.momentum();
        const double e0 = sim.energy();
        for (int i = 0; i < 2000; ++i) sim.step();
        const auto p1 = sim.momentum();
        check(std::hypot(p1[0] - p0[0], p1[1] - p0[1]) < 0.5, "free flight keeps horizontal momentum, kg·m/s error", std::hypot(p1[0] - p0[0], p1[1] - p0[1]));
        check(std::abs(p1[2] - (p0[2] - 75 * 9.81)) < 0.5, "free flight vertical momentum follows gravity, kg·m/s error", p1[2] - p0[2] + 75 * 9.81);
        check(sim.energy() < e0 + 1, "free flight gains no energy, J", sim.energy() - e0);
        check(joint_gap(sim) < 0.01, "joints stay together, m", joint_gap(sim));
    }
    for (const double kmh : {15.0, 40.0, 60.0}) {
        auto sim = strike(kmh);
        const double m = 1275, v = kmh / 3.6;
        const double before = m * v + sim.momentum()[0];
        double energy = sim.energy() + 0.5 * m * v * v, worst = 0;
        for (int i = 0; i < 400; ++i) {
            sim.step();  // no braking: momentum and energy of the pair
            const auto& c = sim.vehicles[0];
            const double now = sim.energy() + 0.5 * m * (c.vx * c.vx + c.vy * c.vy);
            worst = std::max(worst, now - energy);
        }
        const double after = m * sim.vehicles[0].vx + sim.momentum()[0];
        std::printf("     impact %g km/h: horizontal momentum %.1f -> %.1f (road %.1f), car lost %.2f m/s\n", kmh, before, after, sim.ledger.ground[0], v - sim.vehicles[0].vx);
        check(std::abs(after - sim.ledger.ground[0] - before) < 0.01 * before, "impact momentum balances with the road impulse, fraction", (after - sim.ledger.ground[0] - before) / before);
        check(worst < 0.01 * 0.5 * m * v * v, "impact gains no energy, J", worst);
        check(sim.vehicles[0].vx < v, "the vehicle is pushed back");
        double awake_jitter = 0;
        for (int i = 0; i < 39600 && !sim.humans[0].asleep; ++i) {
            drive(sim, bodies::substep);
            if (sim.humans[0].quiet > 0) awake_jitter = std::max(awake_jitter, fastest(sim));
        }
        check(sim.humans[0].asleep, "put to rest at s", sim.clock);
        std::printf("     fastest part while counted quiet, before the freeze: %.4f m/s\n", awake_jitter);
        check(fastest(sim) < 0.05, "comes to rest, m/s", fastest(sim));
        const Vec rest = sim.bodies[0].x;
        double jitter = 0;  // net motion between output frames, 0.1 s apart: what a display can show
        std::vector<Vec> shown;
        for (const auto& body : sim.bodies) shown.push_back(body.x);
        for (int i = 1; i <= 2000; ++i) {  // one more second kept awake: what the solver itself does at rest
            sim.humans[0].asleep = false;
            sim.humans[0].quiet = 0;
            sim.step();
            if (i % 200) continue;
            for (std::size_t j = 0; j < sim.bodies.size(); ++j) {
                const auto& x = sim.bodies[j].x;
                jitter = std::max(jitter, std::hypot(x[0] - shown[j][0], x[1] - shown[j][1], x[2] - shown[j][2]) / 0.1);
                shown[j] = x;
            }
        }
        check(jitter < 0.05, "no visible jitter at rest over 1 s, m/s", jitter);
        check(std::hypot(sim.bodies[0].x[0] - rest[0], sim.bodies[0].x[1] - rest[1]) < 0.01, "no creep at rest, m", std::hypot(sim.bodies[0].x[0] - rest[0], sim.bodies[0].x[1] - rest[1]));
        check(lowest(sim) > -0.01, "nothing below the road at rest, m", lowest(sim));
        check(highest(sim) < 0.6, "lies on the road, top m", highest(sim));
        check(sim.overlap() < 0.01, "nothing inside the vehicle at rest, m", sim.overlap());
        const auto a = strike(kmh), b = strike(kmh);
        auto c = a, d = b;
        drive(c, 1);
        drive(d, 1);
        check(c.bodies[0].x == d.bodies[0].x && c.bodies[bodies::Head].q == d.bodies[bodies::Head].q, "deterministic");
    }
    {
        int awake = 0;
        double low = 0, inside = 0;
        for (int k = 2; k <= 14; ++k) for (const double facing : {pi / 2, 0.4, pi}) {
            auto sim = strike(5.0 * k, facing);
            for (int i = 0; i < 24000 && !sim.humans[0].asleep; ++i) drive(sim, bodies::substep);
            awake += !sim.humans[0].asleep;
            low = std::min(low, lowest(sim));
            inside = std::max(inside, sim.overlap());
        }
        check(awake == 0, "39 strikes from 10 to 70 km/h all come to rest within 12 s; still awake", awake);
        check(low > -0.01 && inside < 0.01, "none of them below the road or inside the car at rest, m", std::max(-low, inside));
    }
    {
        Sim sim;
        const int bike = motorcycle(sim, 0);
        for (int i = 0; i < 16000; ++i) sim.step();
        check(roll_of(sim, bike) > 60, "a motorcycle nobody holds falls by its off-centre weight, deg", roll_of(sim, bike));
        sim = Sim{};
        motorcycle(sim, 0);
        sim.wake(bike);
        sim.bodies[bike].w = {0.6, 0, 0};  // a push at standstill
        for (int i = 0; i < 8000; ++i) sim.step();
        check(roll_of(sim, bike) > 60, "a pushed motorcycle falls on its side, deg", roll_of(sim, bike));
        check(std::hypot(sim.bodies[bike].v[0], sim.bodies[bike].v[1], sim.bodies[bike].v[2]) < 0.05, "the fallen motorcycle rests", std::hypot(sim.bodies[bike].v[0], sim.bodies[bike].v[1]));
        double low = 1e9;
        for (const auto& s : sim.bodies[bike].spheres) low = std::min(low, sim.bodies[bike].point(s.at)[2] - s.radius);
        check(low > -0.01, "no motorcycle point below the road, m", low);
    }
    {
        Sim sim;
        const int bike = motorcycle(sim, 10);
        sim.bodies[bike].w = {0.8, 0, 0};
        const double e0 = sim.energy();
        for (int i = 0; i < 12000; ++i) sim.step();
        check(roll_of(sim, bike) > 60 && std::hypot(sim.bodies[bike].v[0], sim.bodies[bike].v[1]) < 0.05, "a motorcycle at speed falls, slides and stops, x m", sim.bodies[bike].x[0]);
        check(sim.energy() < e0, "the slide only loses energy, J", sim.energy() - e0);
    }
    for (const double delta_v : {0.5, 12.0}) {  // the motorcycle is stopped dead under its rider
        Sim sim;
        const int bike = motorcycle(sim, delta_v);
        sim.add_seated("r", bike, {delta_v, 0, 0}, 1.70, 70);
        for (int i = 0; i < 200; ++i) sim.step();
        const bool held_before = sim.grips[0].intact && sim.grips[1].intact;
        sim.bodies[bike].v = {0, 0, 0};
        for (int i = 0; i < 1200; ++i) sim.step();
        const bool held = sim.grips[0].intact || sim.grips[1].intact;
        check(held_before, "grips hold through the first 0.1 s");  // a limp body cannot sit for long: no muscles are modelled
        const double forward = sim.bodies[sim.humans[0].first].x[0] - sim.bodies[bike].x[0];
        std::printf("     stop from %g m/s: grips %s, pelvis %.2f m ahead of the motorcycle\n", delta_v, held ? "held" : "broken", forward);
        check(delta_v < 1 ? held : !held, delta_v < 1 ? "a walking-pace stop keeps the grip" : "a stop from 12 m/s breaks the grips");
        if (delta_v > 1) check(forward > 0.8, "the rider carries on over the bar, m", forward);
        for (int i = 0; i < 24000; ++i) sim.step();
        check(lowest(sim) > -0.01, "rider nothing below the road, m", lowest(sim));
        check(fastest(sim) < 0.05, "rider and motorcycle rest, m/s", fastest(sim));
        check(sim.overlap() < 0.02, "rider not inside the motorcycle at rest, m", sim.overlap());
    }
}

// The glue between the traffic step and the bodies: a car (listed after another on a deck 5 m up) runs into a motorcycle.
void glue(bool verbose) {
    CrashBodies all;
    const double dt = 0.1, car_mass = 1275, bike_mass = 160;
    double car_x = -3.3, car_v = 15, bike_x = 0, bike_v = 2, deck_x = 200;
    const auto vehicle = [&](const char* id, double x, double v, double z, double mass, double length, double width) {
        BodyVehicle out;
        out.id = id;
        out.x = x, out.z = z, out.end_x = x + v * dt, out.vx = v, out.before_vx = v;
        out.length = length, out.width = width, out.mass = mass, out.inertia = mass * (length * length + width * width) / 12;
        for (const auto& p : ragdoll_front(0)) out.profile.push_back({p[0], p[1]});
        return out;
    };
    double before = 0, ground = 0, settled_at = -1;
    bool struck = false;
    double highest_seen = 0, fastest_seen = 0;
    for (int step = 0; step < 300; ++step) {
        std::vector<BodyVehicle> vehicles{vehicle("deck", deck_x, 0, 5, 1275, 4.6, 1.8), vehicle("car", car_x, car_v, 0, car_mass, 4.63, 1.78),
            vehicle("moto", bike_x, bike_v, 0, bike_mass, 1.8, 0.7)};
        auto& car = vehicles[1];
        auto& bike = vehicles[2];
        bike.motorcycle = true;
        bike.spec_mass = 230, bike.cg_height = 0.55, bike.front_axle = bike.rear_axle = 0.65, bike.roll_inertia = 30, bike.pitch_inertia = 80;
        if (!struck) {
            const double gap = (bike_x + bike_v * dt - 0.9) - (car_x + car_v * dt + 2.315);
            if (gap < 0) {  // what the planar solver does: an inelastic impulse on the motorcycle without its rider
                const double j = (car_v - bike_v) / (1 / car_mass + 1 / bike_mass);
                before = car_mass * car_v + bike_mass * bike_v + CrashBodies::rider_mass_kg() * bike_v;
                car.vx = car_v - j / car_mass;
                bike.vx = bike_v + j / bike_mass;
                car.closing = bike.closing = car_v - bike_v;
                struck = true;
            }
        }
        std::vector<BodyPerson> nobody;
        std::vector<BodyContact> contacts;
        std::vector<BodyOutcome> outcomes;
        const double road = all.sim.ledger.ground[0];
        all.step(vehicles, nobody, dt, contacts, outcomes);
        ground += all.sim.ledger.ground[0] - road;
        const double next_car = car.vx + car.dvx;
        car_x += next_car * dt;
        car_v = std::max(0.0, next_car - (struck && all.sim.clock > 0.45 ? 7 * dt : 0));  // brakes after the balance is read
        if (bike.pose) bike_x = bike.pose->x, bike_v = bike.pose->vx;
        else bike_v = bike.vx + bike.dvx, bike_x += bike_v * dt;
        if (struck && step < 299 && before != 0) {
            // Car, motorcycle and rider against the road's impulse, over the first half second (before braking and resting contacts).
            const auto& sim = all.sim;
            if (!all.bikes.empty() && sim.clock > 0.29 && sim.clock < 0.31) {
                double rest_of_world = car_mass * next_car + (bike.pose ? sim.momentum()[0] : sim.momentum()[0] - sim.bodies[all.bikes[0].body].v[0] * bike_mass + bike_mass * bike_v);
                check(std::abs(rest_of_world - ground - before) < 0.02 * before, "car, motorcycle and rider keep their momentum, fraction", (rest_of_world - ground - before) / before);
            }
        }
        if (!all.bikes.empty()) {
            const auto& rider = all.sim.humans[all.bikes[0].rider];
            if (rider.asleep && settled_at < 0) settled_at = step * dt;
            for (std::size_t i = rider.first; i < rider.first + bodies::segment_count; ++i) {
                highest_seen = std::max(highest_seen, all.sim.bodies[i].x[2]);
                const auto& v = all.sim.bodies[i].v;
                fastest_seen = std::max(fastest_seen, std::hypot(v[0], v[1], v[2]));
            }
            if (verbose && step % 10 == 0) {
                std::size_t worst = rider.first;
                for (std::size_t i = rider.first; i < rider.first + bodies::segment_count; ++i) {
                    const auto &a = all.sim.bodies[i].v, &b = all.sim.bodies[worst].v;
                    if (std::hypot(a[0], a[1], a[2]) > std::hypot(b[0], b[1], b[2])) worst = i;
                }
                const auto& w = all.sim.bodies[worst];
                std::printf("     t %.1f part %zu v %.3f w %.3f quiet %.3f asleep %d at %.2f %.2f %.2f car %.2f %.2f bike %.2f\n", step * dt, worst - rider.first,
                    std::hypot(w.v[0], w.v[1], w.v[2]), std::hypot(w.w[0], w.w[1], w.w[2]), rider.quiet, int(rider.asleep), w.x[0], w.x[1], w.x[2], car_x, car_v, bike_x);
            }
        }
    }
    check(struck && !all.bikes.empty(), "the glue started the rider");
    const auto& rider = all.sim.humans[all.bikes[0].rider];
    check(highest_seen < 3 && fastest_seen < 25, "a rider struck at 15 m/s is not flung (highest part, m)", highest_seen);
    std::printf("     fastest rider part %.1f m/s\n", fastest_seen);
    check(settled_at >= 0 && settled_at < 15, "the rider settles within 15 s, s", settled_at);
    double low = 1e9;
    for (std::size_t i = rider.first; i < rider.first + bodies::segment_count; ++i)
        for (const auto& s : all.sim.bodies[i].spheres) low = std::min(low, all.sim.bodies[i].point(s.at)[2] - s.radius);
    check(low > -0.02 && low < 0.3, "the rider lies on his own road, not the deck's, m", low);
    check(all.sim.overlap() < 0.02, "rider not inside a vehicle at rest, m", all.sim.overlap());
    std::vector<BodyVehicle> none;
    std::vector<BodyPerson> walker(1);
    walker[0].id = "w", walker[0].x = 500, walker[0].vx = 1;
    std::vector<BodyContact> contacts;
    std::vector<BodyOutcome> outcomes;
    none.push_back(vehicle("near", 497, 0, 0, car_mass, 4.63, 1.78));
    all.step(none, walker, dt, contacts, outcomes);
    walker.clear();
    all.step(none, walker, dt, contacts, outcomes);
    check(all.sim.humans.empty() && all.persons.empty() && all.bikes.empty(), "bodies whose agents left are dropped");
}

// Scenes of the independent review of the first articulated-v1 build, each through CrashBodies::step as the traffic step calls it.
BodyVehicle planar(const char* id, double x, double v, bool motorcycle = false) {
    BodyVehicle out;
    out.id = id, out.motorcycle = motorcycle;
    out.x = x, out.end_x = x + v * 0.1, out.vx = out.before_vx = v;
    out.length = motorcycle ? 1.8 : 4.63, out.width = motorcycle ? 0.7 : 1.78, out.mass = motorcycle ? 160 : 1275;
    out.inertia = out.mass * (out.length * out.length + out.width * out.width) / 12;
    if (motorcycle) {
        out.spec_mass = 230, out.cg_height = 0.62, out.front_axle = out.rear_axle = 0.65, out.roll_inertia = 30, out.pitch_inertia = 80;
        out.profile = {{0, 0.2}, {0, 1.1}, {-1.8, 1.1}, {-1.8, 0.2}};
    } else {
        for (const auto& p : ragdoll_front(0)) out.profile.push_back({p[0], p[1]});
    }
    return out;
}
struct Run {
    CrashBodies all;
    std::vector<BodyContact> contacts;
    std::vector<BodyOutcome> outcomes;
    void step(std::vector<BodyVehicle>& vehicles, std::vector<BodyPerson>& people) { all.step(vehicles, people, 0.1, contacts, outcomes); }
    std::size_t riders() const {
        std::vector<BodyRow> down, thrown;
        all.rows(down, thrown);
        return thrown.size();
    }
    const BodyContact* contact(const char* person) const {
        for (const auto& c : contacts) if (c.person == person) return &c;
        return nullptr;
    }
};
BodyPerson walker(const char* id, double x, double y, double vx = 0) {
    BodyPerson p;
    p.id = id, p.x = x, p.y = y, p.vx = vx;
    return p;
}

void review() {
    std::vector<BodyPerson> nobody;
    {
        double first = 0, spread = 0;
        for (const double cg : {0.45, 0.55, 0.62, 0.70}) {
            Sim sim;
            const int bike = sim.add_motorcycle(0, 0, 0, {}, 0, 160, {18, 45, 40}, cg, 0.65, 0.65);
            sim.add_seated("r", bike, {}, 1.70, 70);
            const double z = sim.bodies[sim.humans[0].first].x[2];
            if (first == 0) first = z;
            spread = std::max(spread, std::abs(z - first));
            const auto& foot = sim.bodies[sim.humans[0].first + bodies::FootL];
            if (cg == 0.45) check(foot.inv_inertia[0] > foot.inv_inertia[1] && foot.inv_inertia[0] > foot.inv_inertia[2], "a foot turns most easily about its own long axis (x)");
        }
        check(spread < 0.005, "the seat is where it is whatever the motorcycle's centre of mass height, m", spread);
    }
    for (const double speed : {3.0, 8.0, 15.0}) {  // a touch at 0.3 m/s that changes no velocity
        Run run;
        double x = 0;
        bool down = false;
        for (int i = 0; i < 40; ++i) {
            std::vector<BodyVehicle> vehicles{planar("moto", x, speed, true)};
            if (i == 0) vehicles[0].closing = 0.3;
            run.step(vehicles, nobody);
            x += speed * 0.1;
            down |= vehicles[0].pose.has_value() || run.riders() > 0;
        }
        check(!down, "a light touch leaves the rider on an upright motorcycle, at m/s", speed);
        check(run.outcomes.size() == 1 && run.outcomes[0].outcome == "stayed", "and says so once", double(run.outcomes.size()));
    }
    {  // a gentle rear contact, then a hard one
        Run run;
        std::vector<BodyVehicle> vehicles{planar("moto", 0, 8, true)};
        vehicles[0].vx = 8.9, vehicles[0].closing = 1.0;
        run.step(vehicles, nobody);
        const double together = vehicles[0].vx + vehicles[0].dvx, expected = (160 * 8.9 + CrashBodies::rider_mass_kg() * 8) / (160 + CrashBodies::rider_mass_kg());
        check(run.riders() == 0 && std::abs(together - expected) < 1e-9, "a gentle hit leaves rider and motorcycle at their common velocity, m/s", together);
        for (int i = 0; i < 20; ++i) {
            vehicles = {planar("moto", 1 + i, together, true)};
            run.step(vehicles, nobody);
        }
        vehicles = {planar("moto", 21, together, true)};
        vehicles[0].vx = 20, vehicles[0].closing = 12;
        run.step(vehicles, nobody);
        check(run.all.bikes.size() == 1 && run.riders() == 0, "no rider row while he is still as seated");
        vehicles = {planar("moto", 22, 20, true)};
        run.step(vehicles, nobody);
        check(run.riders() == 1, "a later hard hit still throws that rider", double(run.riders()));
    }
    for (const bool in_line : {false, true}) {  // two pedestrians met by one car
        Run run;
        std::vector<BodyPerson> people{walker("p1", 100, in_line ? 0 : 0.4), walker("p2", in_line ? 105 : 100, in_line ? 0 : -0.4)};
        double x = 95;
        const double speed = in_line ? 9 : 12;
        for (int i = 0; i < 20; ++i) {
            std::vector<BodyVehicle> vehicles{planar("car", x, speed)};
            run.step(vehicles, people);
            x += speed * 0.1;
        }
        const auto *a = run.contact("p1"), *b = run.contact("p2");
        check(a && a->closing > 5 && a->impulse > 0, in_line ? "in line: first reported" : "side by side: first reported", a ? a->closing : -1);
        check(b && b->closing > 5 && b->impulse > 0, in_line ? "in line: second reported with its own speed" : "side by side: second reported with its own speed", b ? b->closing : -1);
        check(people[0].struck && people[1].struck, "both are taken over");
    }
    for (const double speed : {0.3, 1.2, 1.5}) {  // walking into a stopped car
        Run run;
        std::vector<BodyPerson> people{walker("p", 0, 0, speed)};
        for (int i = 0; i < 80; ++i) {
            std::vector<BodyVehicle> vehicles{planar("car", 3, 0)};
            run.step(vehicles, people);
        }
        check(!people[0].struck && run.contacts.empty(), "walking into a stopped car is no crash, at m/s", speed);
    }
    {  // a car passing at 5 m/s drifts towards a person's side: however slow the graze, a person taken over is a contact
        int taken = 0, silent = 0, negative = 0;
        for (const double drift : {0.02, 0.1}) for (int k = 0; k < 100; ++k) {  // 0.1 mm apart: every phase of first touch in a step
            Run run;
            std::vector<BodyPerson> people{walker("p", 0, 1.13 + 0.0001 * k + (drift > 0.05 ? 0.03 : 0))};
            for (int i = 0; i < 20; ++i) {
                std::vector<BodyVehicle> vehicles{planar("car", -1 + 0.5 * i, 5)};
                vehicles[0].y = drift * 0.1 * i, vehicles[0].end_y = drift * 0.1 * (i + 1), vehicles[0].vy = drift;
                run.step(vehicles, people);
            }
            taken += people[0].struck;
            silent += people[0].struck && !run.contact("p");
            for (const auto& c : run.contacts) negative += c.closing < 0;
        }
        check(taken > 0, "some grazes take the person over", taken);
        check(silent == 0 && negative == 0, "none of them without a contact (closing never negative)", silent + negative);
    }
    {  // a struck person who leaves the simulation while still moving
        Run run;
        std::vector<BodyPerson> people{walker("p", 0, 0)};
        double x = -3;
        for (int i = 0; i < 4; ++i) {
            std::vector<BodyVehicle> vehicles{planar("car", x, 9)};
            run.step(vehicles, people);
            x += 0.9;
        }
        std::vector<BodyPerson> gone;
        std::vector<BodyVehicle> none;
        run.step(none, gone);
        check(!run.all.live(), "nothing left to step once the person has left");
    }
    {  // walkers a car only passes are not kept
        Run run;
        std::vector<BodyPerson> people;
        for (int i = 0; i < 10; ++i) people.push_back(walker(("w" + std::to_string(i)).c_str(), 3.0 * i, 3));
        double x = -5;
        for (int i = 0; i < 60; ++i) {
            std::vector<BodyVehicle> vehicles{planar("car", x, 12)};
            run.step(vehicles, people);
            x += 1.2;
        }
        check(run.contacts.empty() && run.all.sim.humans.empty(), "bodies kept after a car has passed", double(run.all.sim.humans.size()));
    }
}

// "dump": sphere positions of bodies striking and falling on the shapes of research/corridor-crash-shapes.test.mjs, which compares them with
// the drawn meshes. A shape file has lines "length L", "profile x z", "sphere x y z r tyre", "box x0 x1 half z0 z1", "seat <9 points> lean".
bodies::VehicleShape read_shape(const char* path) {
    bodies::VehicleShape shape;
    std::ifstream in(path);
    for (std::string line; std::getline(in, line);) {
        std::istringstream row(line);
        std::string kind;
        double a, b, c, d, e;
        row >> kind;
        if (kind == "length") row >> shape.length;
        if (kind == "profile" && row >> a >> b) shape.profile.push_back({a, b});
        if (kind == "sphere" && row >> a >> b >> c >> d >> e) shape.spheres.push_back({{a, b, c}, d, -1, e != 0});
        if (kind == "box" && row >> a >> b >> c >> d >> e) shape.boxes.push_back({{(a + b) / 2, 0, (d + e) / 2}, {(b - a) / 2, c, (e - d) / 2}});
        if (kind == "seat") {
            bodies::VehicleShape::Seat seat;
            for (auto* p : {&seat.hips, &seat.grip, &seat.foot}) row >> (*p)[0] >> (*p)[1] >> (*p)[2];
            row >> seat.lean;
            shape.seat = seat;
        }
    }
    return shape;
}
void use_outline(bodies::Vehicle& v, const char* path) {
    const auto shape = read_shape(path);
    v.profile = shape.profile_at(v.length);
    v.measured = true;
}
// Wrap-around distance of a head contact along the outline, from the road below the bumper.
double wrap(const bodies::Vehicle& v, const Vec& at) {
    double reach = 0;
    for (const auto& p : v.profile) reach = std::max(reach, -p[0]);
    const double scale = v.length / reach, x = at[0] - v.length / 2, z = at[2];
    double total = v.profile[0][1], best = 1e9, along = 0;
    for (std::size_t i = 0; i + 1 < v.profile.size(); ++i) {
        const double ax = v.profile[i][0] * scale, az = v.profile[i][1], ex = v.profile[i + 1][0] * scale - ax, ez = v.profile[i + 1][1] - az;
        const double len = std::hypot(ex, ez), t = std::clamp(((x - ax) * ex + (z - az) * ez) / (len * len), 0.0, 1.0);
        const double d = std::hypot(x - ax - ex * t, z - az - ez * t);
        if (d < best) { best = d; along = total + len * t; }
        total += len;
    }
    return along;
}

void measure(const char* shape_file) {  // shape_file: the car's outline (the new body only), else the generic front
    std::printf("kmh | old: eta throw_m head_WAD head_s | new: eta throw_m head_WAD head_s rest_s | Searle low-high (mu 0.6)\n");
    for (const double kmh : {20.0, 30.0, 40.0, 50.0, 60.0}) {
        const double v = kmh / 3.6;
        RagdollSpec spec;
        spec.profile = ragdoll_front(0);
        spec.front = {-0.3, 0};
        spec.walk = {0, 1.2, 0};
        spec.speed = v;
        spec.width = 1.78;
        spec.skip_approach = false;
        PedestrianImpact old(std::move(spec));
        old.run(8);
        double contact = -1, head_time = -1, head_wrap = -1;
        for (const auto& c : old.contacts()) {
            if (contact < 0) contact = c.time;
            if (c.part == 4 && c.surface != RagdollSurface::Ground && head_time < 0) { head_time = c.time - contact; head_wrap = c.wrap; }
        }
        std::vector<double> state;
        old.append_state(state, false);
        const double old_eta = state[6] / v, old_throw = old.center()[0];

        auto sim = strike(kmh);
        if (shape_file) use_outline(sim.vehicles[0], shape_file);
        double peak = 0, rest = -1, quiet = 0;
        for (int i = 0; i < 24000; ++i) {
            drive(sim, bodies::substep);
            double px = 0;
            for (const auto& b : sim.bodies) px += b.v[0] / b.inv_mass;
            peak = std::max(peak, px / 75);
            quiet = fastest(sim) < 0.05 && sim.vehicles[0].vx < 0.05 ? quiet + bodies::substep : 0;
            if (quiet > 0.5) { rest = sim.clock; break; }
        }
        const auto& c = sim.vehicles[0];
        const double eta = peak / v, mu = 0.6;
        std::printf("%3g | %.2f %6.2f %5.2f %6.3f | %.2f %6.2f %5.2f %6.3f %5.2f | %.1f-%.1f   low %.3f top %.2f\n", kmh, old_eta, old_throw, head_wrap, head_time,
            eta, sim.bodies[0].x[0], c.head ? wrap(c, c.head->at) : -1.0, c.head ? c.head->time - *c.first_contact : -1.0, rest,
            (eta * v) * (eta * v) / (2 * mu * 9.81), v * v * (1 + mu * mu) / (2 * mu * 9.81), lowest(sim), highest(sim));
    }
    std::printf("time per 0.1 s traffic step (200 substeps), bodies standing then struck or lying:\n");
    for (const int count : {1, 10, 50}) {
        Sim sim;
        for (int i = 0; i < count; ++i) {
            sim.add_standing("p" + std::to_string(i), 3.0 * i, 0, 0, {0, 0, 0}, 1.75, 75, 0.6);
            sim.humans[i].held = false;
        }
        const auto start = std::chrono::steady_clock::now();
        for (int i = 0; i < 4000; ++i) sim.step();
        const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
        std::printf("  %2d bodies: %.3f ms per step\n", count, ms / 20);
    }
    std::printf("time per step through CrashBodies, n walkers beside n cars at 2 m/s, no contact:\n");
    for (const int n : {10, 50, 200}) {
        Run run;
        std::vector<BodyPerson> people;
        for (int i = 0; i < n; ++i) people.push_back(walker(("w" + std::to_string(i)).c_str(), 8.0 * i, 1.7));
        const auto start = std::chrono::steady_clock::now();
        for (int step = 0; step < 5; ++step) {
            std::vector<std::string> ids;
            std::vector<BodyVehicle> vehicles;
            for (int i = 0; i < n; ++i) ids.push_back("c" + std::to_string(i));
            for (int i = 0; i < n; ++i) vehicles.push_back(planar(ids[i].c_str(), 8.0 * i + 0.2 * step, 2));
            run.step(vehicles, people);
        }
        const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
        std::printf("  %3d walkers, %3d cars: %.2f ms per step (%zu bodies kept, %zu contacts)\n", n, n, ms / 5, run.all.sim.humans.size(), run.contacts.size());
    }
}
// One "S t cx cy yaw overlap_car overlap_machine" line per sample, then one "s x y z r" line per sphere of a person, in the car's frame.
void dump_spheres(const Sim& sim, const bodies::Vehicle& car, double t) {
    Sim cars = sim, machines = sim;
    for (auto& b : cars.bodies) b.boxes.clear();
    machines.vehicles.clear();
    std::printf("S %.4f %.5f %.5f %.5f %.5f %.5f\n", t, car.x, car.y, car.yaw, cars.overlap(), machines.overlap());
    const double c = std::cos(car.yaw), s = std::sin(car.yaw);
    for (const auto& human : sim.humans) {
        if (human.gone) continue;
        for (std::size_t i = 0; i < bodies::segment_count; ++i) for (const auto& ball : sim.bodies[human.first + i].spheres) {
            const auto p = sim.bodies[human.first + i].point(ball.at);
            const double dx = p[0] - car.x, dy = p[1] - car.y;
            std::printf("s %.5f %.5f %.5f %.4f\n", dx * c + dy * s, -dx * s + dy * c, p[2], ball.radius);
        }
    }
}
int dump(int argc, char** argv) {
    const std::string what = argv[2];
    const auto use = [](bodies::Vehicle& v, const char* path) {
        if (std::strcmp(path, "-")) use_outline(v, path);
    };
    if (what == "ped") {  // dump ped <km/h> <car shape | ->
        auto sim = strike(std::stod(argv[3]));
        use(sim.vehicles[0], argv[4]);
        for (int i = 0; i < 4000; ++i) {
            drive(sim, bodies::substep);
            if (i % 4 == 0) dump_spheres(sim, sim.vehicles[0], sim.clock);
        }
    } else if (what == "throw") {  // dump throw <m/s> <car shape | -> <moto shape | -> <moto length> <cg> <a> <b>
        const double speed = std::stod(argv[3]), length = std::stod(argv[6]), dt = 4 * bodies::substep;
        const auto shape = std::strcmp(argv[5], "-") ? std::optional<bodies::VehicleShape>(read_shape(argv[5])) : std::nullopt;
        const double m1 = 1275, m2 = 160, together = m1 * speed / (m1 + m2);  // the planar solver's plastic impact, restitution left out
        CrashBodies all;
        double car_x = -(4.63 + length) / 2, car_v = speed, bike_x = 0, bike_v = 0;
        for (int i = 0; i < 1500; ++i) {
            std::vector<BodyVehicle> vehicles{planar("car", car_x, car_v), planar("moto", bike_x, bike_v, true)};
            auto &car = vehicles[0], &bike = vehicles[1];
            car.end_x = car_x + car_v * dt, bike.end_x = bike_x + bike_v * dt;
            bike.length = length, bike.spec_mass = m2, bike.mass = m2, bike.cg_height = std::stod(argv[7]), bike.front_axle = std::stod(argv[8]), bike.rear_axle = std::stod(argv[9]);
            if (shape) bike.shape = &*shape;
            car.profile.clear();
            for (const auto& p : ragdoll_front(0)) car.profile.push_back({p[0], p[1]});
            bodies::Vehicle drawn;
            drawn.length = car.length, drawn.profile = car.profile;
            use(drawn, argv[4]);
            car.profile = drawn.profile;
            car.measured = drawn.measured;
            if (i == 0) bike.closing = speed, bike.vx = together, car.vx = together;
            std::vector<BodyPerson> nobody;
            std::vector<BodyContact> contacts;
            std::vector<BodyOutcome> outcomes;
            all.step(vehicles, nobody, dt, contacts, outcomes);
            const double braked = std::max(0.0, car.vx + car.dvx - 7 * dt);
            car_x = car.end_x, car_v = i == 0 ? together : braked;
            bike_x = bike.pose ? bike.pose->x : bike.end_x, bike_v = bike.pose ? bike.pose->vx : together;
            bodies::Vehicle at;
            at.x = car_x, at.y = 0;
            dump_spheres(all.sim, at, (i + 1) * dt);
        }
    } else if (what == "seat") {  // dump seat <moto shape | -> <length> <cg> <a> <b>: how deep the seated rider starts in the machine
        Sim sim;
        const auto shape = std::strcmp(argv[3], "-") ? std::optional<bodies::VehicleShape>(read_shape(argv[3])) : std::nullopt;
        const int bike = sim.add_motorcycle(0, 0, 0, {}, 0, 160, {18, 45, 40}, std::stod(argv[5]), std::stod(argv[6]), std::stod(argv[7]),
            shape ? &*shape : nullptr, shape ? std::stod(argv[4]) / shape->length : 1);
        sim.add_seated("r", bike, {}, 1.70, 70);
        std::printf("%.4f\n", sim.overlap());
        // Where the left hip, wrist and ankle start, from the machine's origin (x forward, y left, z up).
        for (const int child : {bodies::ThighL, bodies::HandL, bodies::FootL}) for (const auto& j : sim.joints) if (j.child == int(sim.humans[0].first) + child) {
            const auto p = sim.bodies[j.child].point(j.child_at);
            std::printf("%.4f %.4f %.4f\n", p[0], p[1], p[2]);
        }
    } else {  // dump fall <moto shape | -> <length> <cg> <a> <b> <m/s> <roll rate>
        Sim sim;
        const auto shape = std::strcmp(argv[3], "-") ? std::optional<bodies::VehicleShape>(read_shape(argv[3])) : std::nullopt;
        const double length = std::stod(argv[4]);
        const int bike = sim.add_motorcycle(0, 0, 0, {std::stod(argv[8]), 0, 0}, 0, 160, {18, 45, 40}, std::stod(argv[5]), std::stod(argv[6]), std::stod(argv[7]),
            shape ? &*shape : nullptr, shape ? length / shape->length : 1);
        sim.bodies[bike].w = {std::stod(argv[9]), 0, 0};
        double gain = 0, energy = sim.energy();
        int asleep_at = -1;
        for (int i = 0; i < 24000; ++i) {
            sim.step();
            const double now = sim.energy();
            gain = std::max(gain, now - energy);
            energy = now;
            if (asleep_at < 0 && sim.bodies[bike].asleep) asleep_at = i;
        }
        const auto& b = sim.bodies[bike];
        const auto origin = b.point({0, b.side, -b.cg});
        std::printf("pose %.5f %.5f %.5f %.6f %.6f %.6f %.6f\nrest_s %.3f gain_j %.4f\n", origin[0], origin[1], origin[2], b.q[0], b.q[1], b.q[2], b.q[3],
            asleep_at < 0 ? -1.0 : asleep_at * bodies::substep, gain);
    }
    return 0;
}
}  // namespace

int main(int argc, char** argv) {
    if (argc > 2 && !std::strcmp(argv[1], "dump")) return dump(argc, argv);
    if (argc > 2 && !std::strcmp(argv[1], "outline")) { car_outline = argv[2]; checks(); return failures ? 1 : 0; }
    if (argc > 1 && !std::strcmp(argv[1], "measure")) { measure(argc > 2 ? argv[2] : nullptr); return 0; }
    if (argc > 1 && !std::strcmp(argv[1], "glue")) { glue(true); return 0; }
    checks();
    glue(false);
    review();
    std::printf("%d failures\n", failures);
    return failures ? 1 : 0;
}
