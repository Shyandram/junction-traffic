// One car driven at a real place: port/native-backend.mjs with the core in this process. A step leaves the world, what the car did
// (result), and what its driver can be told (look); the arrays and the JSON are written from those.
#pragma once

#include "body.h"
#include "junction_drive.h"
#include "place.h"
#include "sha256.h"
#include "sight.h"

#include "world/scenario.h"
#include "world/world.h"

#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <vector>

namespace junction::drive {

struct DriveError : std::runtime_error {
    DriveError(std::string code_, const std::string& message) : std::runtime_error(message), code(std::move(code_)) {}
    std::string code;
};

struct DocFree {
    void operator()(yyjson_mut_doc* doc) const noexcept { yyjson_mut_doc_free(doc); }
};
using Doc = std::unique_ptr<yyjson_mut_doc, DocFree>;

// The core's report of the car after a step (world/driven_report.h).
struct Driven {
    bool on_road = false;
    world::DrivenEntry entry;
    std::string wait, wait_vehicle, wait_movement, wait_light;
    double station = 0, length = 0, route_length = 0;
    bool on_route = true;
    double steer = 0;
    std::vector<world::DrivenOffer> offers;
    std::vector<std::string> lanes;
    std::vector<world::RouteTransition> steps;
};

struct Incident {
    const char* type;
    int32_t bit;
    // A collision:
    std::vector<std::string> others;
    std::string kind, severity;
    // The others: at which movement, and how fast.
    std::string movement;
    double speed = kNone;  // relative for a collision
    std::string reason;
    double beyond = 0;  // off_road
};

struct LaneOption {
    const Zone* zone;
    double from, until;  // in the stations of where the car is
    bool accepted = false;
    std::string refusal;
};

// One lane or movement of the route, with where it starts and ends along it.
struct Piece {
    const std::string* lane = nullptr;
    const std::string* movement = nullptr;  // null when it is empty, as JavaScript reads it
    bool join = false;                      // between two lanes, with or without a movement
    double start = 0, end = 0;
    const Line* points = nullptr;
    Limit limit;
    const Movement* row = nullptr;
};

struct Object {
    const Body* body;
    double distance, x, y, z, yaw, vx, vy, vz;
    bool visible = true;
    const char* hidden_by = nullptr;
};

struct Junction {
    const Movement* row;
    std::size_t piece;  // in Look::rest
    double distance;
    bool inside;
    const char* priority = nullptr;
    const char* basis = nullptr;
};

struct Look {
    const Body* ego = nullptr;
    std::vector<Object> objects;
    bool has_route = false;  // the car is on the road and the core says where
    double station = 0, front = 0;
    std::vector<Piece> rest;  // of the route, from where the car is
    std::optional<Junction> junction;
    struct Stop { const StopLine* line; const std::string* lane; double distance; };
    std::optional<Stop> stop;
    const Movement* lit = nullptr;  // the movement of the next light
    double lit_distance = 0;
    Limit limit;
    struct Ahead { double distance, speed; };
    std::vector<Ahead> limits;
    const Body* leader = nullptr;
    double leader_gap = 0;
    std::vector<Point> points;
    std::vector<LaneOption> options;
    int side[2] = {JD_NO_OPTIONS, JD_NO_OPTIONS};
    const Zone* side_zone[2] = {nullptr, nullptr};
};

class Episode {
public:
    Episode(const std::string& directory, const jd_options& options);

    void reset(const jd_arrays* arrays);
    // A refused action changes nothing.
    void step(const jd_action& action);
    const jd_result& result() const { return result_; }
    // The last step, or the reset before the first, as the port's server replies it.
    const std::string& reply(bool with_obs);
    // The scene record, and the frame the world stands at, as the core writes them.
    const std::string& scene();
    const std::string& frame();

private:
    struct Asked {  // a checked action
        jd_action action{};
        const Zone* zone = nullptr;
    };
    Asked check(const jd_action& action) const;
    void advance(const Asked* asked);
    void read_driven();
    void hash_step(const Asked* asked);
    void end(int32_t reason, std::string detail);
    std::string tracker_reason() const;
    std::string wait_text(const std::string& reason, const std::string& vehicle, bool unseen, const std::string& light) const;

    double refresh_ego(bool exited, double gained);
    void judge(const Driven& before, const std::vector<world::SignalStateSnapshot>& signals, int64_t tick);
    double off_road(double x, double y) const;

    void look();
    void look_objects();
    void look_route();
    void look_junction();
    void look_options();
    void look_sides();
    std::vector<Piece> pieces() const;
    void write_arrays() const;

    // reply.cpp:
    yyjson_mut_val* tell_observation(yyjson_mut_doc* doc, yyjson_mut_val* frame) const;
    yyjson_mut_val* tell_route(yyjson_mut_doc* doc, yyjson_mut_val* frame_ego) const;
    yyjson_mut_val* tell_junction(yyjson_mut_doc* doc) const;
    yyjson_mut_val* tell_lanes_beside(yyjson_mut_doc* doc) const;
    yyjson_mut_val* tell_crosswalks(yyjson_mut_doc* doc) const;
    yyjson_mut_val* tell_signal(yyjson_mut_doc* doc, const std::string& group, yyjson_mut_val* into) const;
    yyjson_mut_val* tell_incidents(yyjson_mut_doc* doc) const;

    Place place_;
    jd_options options_;
    std::optional<jd_arrays> arrays_;

    // Made anew by every reset: the core changes parts of its scenario as it runs.
    std::unique_ptr<world::Scenario> scenario_;
    std::unique_ptr<world::World> world_;
    world::StepResult step_;
    std::vector<Body> bodies_;
    const world::AppliedActionEntry* applied_ = nullptr;
    Doc events_;
    std::vector<yyjson_mut_val*> own_events_;  // those that name the car
    Driven driven_;
    std::vector<world::DrivenPermit> permits_;
    std::vector<std::string> permits_for_;  // the movements they are of

    int64_t tick_ = 0, tick_base_ = 0;
    bool started_ = false, stepped_ = false;
    std::optional<Sha256> frames_hash_, actions_hash_;

    // The car, as port/suite/run.mjs follows it.
    int64_t spawn_tick_ = -1, stopped_ticks_ = 0;
    struct Last {
        std::string lane, wait;
        double s, x, y, z, speed;
    };
    std::optional<Last> last_;

    bool controllable_ = false;  // it was there after the last step
    double progress_ = 0;
    std::vector<double> progress_by_tick_;
    double pedals_[3] = {0, 0, 0};
    double off_now_ = 0, off_distance_ = 0, off_duration_ = 0;
    std::vector<std::string> touching_;
    std::unordered_map<std::string, int64_t> stood_;  // movement -> ticks stood before its line
    bool was_off_ = false;
    std::vector<Incident> incidents_;
    std::string end_detail_;

    Look look_;
    jd_result result_{};
    std::string reply_, record_;
};

}  // namespace junction::drive
