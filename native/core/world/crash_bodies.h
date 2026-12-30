#pragma once

#include "../human_body.h"

#include <array>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <vector>

// closed_loop.crash_physics.bodies = "articulated-v1": the glue between one traffic step of crash_physics.cpp and human_body.cpp.
// Persons are not in the planar PhysicsWorld; a motorcycle stays in it, and once its rider has no control its pose comes from here.
namespace junction {

struct BodyVehicle {
    std::string id;
    bool motorcycle = false, fixed = false;
    double x = 0, y = 0, z = 0, yaw = 0;            // before the step
    double end_x = 0, end_y = 0, end_yaw = 0;       // after the planar step
    double vx = 0, vy = 0, rate = 0;                // planar velocity after its impulses
    double before_vx = 0, before_vy = 0;            // and before them: what a rider keeps
    double length = 4.6, width = 1.8, mass = 1275, inertia = 2000;
    std::vector<std::array<double, 2>> profile;
    const bodies::VehicleShape* shape = nullptr;    // a motorcycle drawn as a measured machine
    bool measured = false;                          // profile is the drawn car's outline
    std::optional<double> closing;                  // fastest planar contact of this step (m/s)
    double cg_height = 0, front_axle = 0, rear_axle = 0, roll_inertia = 0, pitch_inertia = 0, spec_mass = 0, ground_mu = 0.6;
    // Out: the velocity change from body contacts, and for a motorcycle without control the pose that replaces the planar one.
    double dvx = 0, dvy = 0, drate = 0;
    struct Pose { double x, y, z, yaw, pitch, roll, vx, vy, rate; bool moving; };
    std::optional<Pose> pose;
};

struct BodyPerson {
    std::string id;
    double x = 0, y = 0, z = 0, yaw = 0, vx = 0, vy = 0, height = 1.75, mass = 75, mu = 0.6;
    // Out
    bool struck = false, moving = false, changed = false;
    std::array<double, 3> min{}, max{};
};

struct BodyContact { std::string vehicle, person; double impulse, closing; };
struct BodyOutcome { std::string vehicle, outcome; std::array<double, 3> at; };
struct BodyRow {
    std::string id, source;  // source: the motorcycle of a rider
    bool settled = false;
    double height = 0, mass = 0, ground_z = 0;
    std::array<double, 3> position{}, velocity{};
    double yaw = 0;
    std::vector<std::array<double, 7>> segments;  // bodies::Segment order: x y z of the centre of mass, then w x y z
};

struct CrashBodies {
    bodies::Sim sim;
    struct Person { std::string id; std::size_t human; };
    struct Bike {
        std::string id;
        int body;
        std::size_t rider;
        bool reported = false, fresh = true;  // fresh: still the seated posture it was made with, so no rider row yet
        double vx = 0, vy = 0, rate = 0;  // the planar velocity written last step
        double ahead_x = 1, ahead_y = 0;             // heading when it was struck
    };
    std::vector<Person> persons;
    std::vector<Bike> bikes;
    std::set<std::pair<std::string, std::string>> touched;  // vehicle and person already reported as in contact
    // A person these bodies have taken over: the traffic core's box contacts with it say nothing more.
    bool down(const std::string& id) const;
    // A motorcycle's rider, by the computation above: knocked off (or falling), or ridden a crash contact out in the saddle. Neither =
    // no record: below contact_speed, a bicycle (no body here), or bodies off.
    bool fell(const std::string& id) const;
    bool seated(const std::string& id) const { return (last_contact.count(id) || unhurt.count(id)) && !fell(id); }
    // The planar solver gets a motorcycle without the rider's mass; step() puts it back (a kept rider) or simulates him.
    static double rider_mass_kg();
    std::map<std::string, std::string> outcomes;  // the last reported outcome by motorcycle id
    std::map<std::string, double> last_contact;  // by motorcycle id: the last contact its rider rode out
    std::set<std::string> unhurt;                // by motorcycle id: touched below a crash's closing speed
    double clock = 0;

    void step(std::vector<BodyVehicle>& vehicles, std::vector<BodyPerson>& people, double dt,
        std::vector<BodyContact>& contacts, std::vector<BodyOutcome>& outcomes);
    void rows(std::vector<BodyRow>& people, std::vector<BodyRow>& riders) const;
    bool live() const;
};

}  // namespace junction
