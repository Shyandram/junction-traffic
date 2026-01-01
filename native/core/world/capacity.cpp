#include "world/capacity.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace junction::world {
namespace {
constexpr double dt = 0.1;
constexpr double pi = 3.14159265358979323846;
constexpr double inf = std::numeric_limits<double>::infinity();
constexpr double epsilon = 1e-8;
constexpr double slot_x = 7.5;
constexpr std::array<double,2> slot_y{4.1,1.3};
constexpr double start = -29;
constexpr double car_stop = -11.25;
constexpr double scooter_stop = -10.2;

struct Limits { double length,width,gap,acceleration,braking; };
constexpr Limits car{4.5,1.85,1.7,2.4,4}, scooter{1.9,0.7,0.7,3,3.5};

struct Indications { std::string ns,ew,walk; };
Indications signals(int64_t tick) {
    const auto phase = tick%300;
    return {phase < 108 ? "green" : phase < 130 ? "yellow" : "red",
        phase < 145 ? "red" : phase < 266 ? "green" : phase < 285 ? "yellow" : "red",
        phase >= 145 && phase < 269 ? "green" : "red"};
}

std::pair<double,double> advance(double position,double speed,const Limits& limits,double barrier,double cruise,double acceleration) {
    const double gap = std::max(0.0,barrier-position);
    const double braking_step = limits.braking*dt;
    const double slowest = std::max(0.0,speed-braking_step);
    if (gap <= epsilon && slowest == 0) return {position,0};
    const double safe = std::sqrt(braking_step*braking_step + 2*limits.braking*gap)-braking_step;
    const double next = std::max(slowest,std::min({cruise,safe,speed+acceleration*dt}));
    if (next*dt > gap+epsilon) throw std::runtime_error("Insufficient distance for capacity braking");
    return {position+std::min(gap,next*dt),next};
}

}  // namespace

CapacityWorld::CapacityWorld(int capacity,std::vector<CapacityArrival> arrivals)
    : capacity_(capacity),arrivals_(std::move(arrivals)) {}

Observation CapacityWorld::observe() const {
    Observation obs;
    obs.tick = tick_;
    obs.time_ns = tick_*100000000;
    const auto indication = signals(tick_);
    obs.signals = {{"ns",indication.ns,true,0,0,"synthetic-closed-loop"},
        {"ew",indication.ew,true,0,0,"synthetic-closed-loop"},{"ped-south",indication.walk,true,0,0,"synthetic-closed-loop"}};
    obs.pending = {{"car",static_cast<int64_t>(pending_[0].size())},{"motorcycle",static_cast<int64_t>(pending_[1].size())}};
    const auto append = [&](const auto& actors,const Limits& limits) {
        for (const auto& actor : actors) {
            auto& snap = obs.agents.emplace_back();
            snap.id = actor.request.id;
            snap.type = actor.request.car ? "car" : "motorcycle";
            snap.request_tick = actor.request.tick;
            snap.length_m = limits.length;
            snap.width_m = limits.width;
            snap.pose.position_m = {actor.x,actor.y,0};
            snap.pose.yaw_rad = actor.yaw;
            snap.pose.velocity_mps = {actor.speed*std::cos(actor.yaw),actor.speed*std::sin(actor.yaw),0};
            snap.wait_reason = actor.wait;
            snap.behavior = actor.stage == Stage::waiting ? "box_waiting" : actor.stage == Stage::entering ? "box_entering" :
                actor.stage == Stage::exiting ? "box_exiting" : "approach";
            if (actor.stage == Stage::waiting) {
                snap.waiting_area_id = "scooter-hook-box";
                snap.waiting_slot = static_cast<std::size_t>(actor.slot);
            }
            auto& lane = snap.pose.location.lane_id;
            if (actor.y <= -9) {
                lane = "northbound-in";
                snap.pose.s_m = actor.y+76;
            } else if (actor.request.car && actor.y >= 9) {
                lane = "northbound-out";
                snap.pose.s_m = actor.y-9;
            } else if (actor.stage == Stage::exiting && actor.x <= -9) {
                lane = "westbound-out";
                snap.pose.s_m = -actor.x-9;
            }
            if (!lane.empty()) snap.pose.location.kind = SegmentLocation::Kind::Lane;
        }
    };
    append(cars_,car);
    append(riders_,scooter);
    return obs;
}

StepResult CapacityWorld::step(int64_t duration) {
    const int64_t phase = tick_%300;
    const auto indication = signals(tick_);
    const bool green = indication.ns == "green";
    StepResult result;
    auto& events = result.events;
    const auto emit = [&](const char* kind,const CapacityArrival& request) -> WorldEvent& {
        auto& event = events.emplace_back();
        event.type = kind;
        event.agent_id = request.id;
        event.agent_type = request.car ? "car" : "motorcycle";
        return event;
    };
    const auto box_event = [&](const char* kind,const Actor& actor,const char* signal = "") {
        auto& event = emit(kind,actor.request);
        event.agent_type.clear();
        event.capacity_slot = actor.slot;
        event.signal_group_id = signal;
        if (event.type == "box_enter") {
            event.request_tick = actor.request.tick;
            event.has_request_tick = true;
        }
    };
    const auto used = [&](const Actor& actor,double speed) {
        AppliedActionEntry entry;
        entry.agent_id = actor.request.id;
        entry.speed_mps = speed;
        entry.acceleration_mps2 = (speed-actor.speed)/dt;
        result.applied_actions.push_back(std::move(entry));
    };

    std::optional<Actor> leader;
    for (auto& actor : cars_) {
        const auto before = actor;
        const double follow = leader ? leader->y-car.length-car.gap : inf;
        actor.committed |= green && phase <= 78 && actor.y >= car_stop-3 && follow >= car_stop+0.5;
        const double signal = actor.committed ? inf : car_stop;
        const double free = 1-std::pow(actor.speed/actor.request.desired,4);
        double acceleration = car.acceleration*free;
        if (leader) {
            const double gap = std::max(0.05,leader->y-actor.y-car.length);
            const double closing = actor.speed-leader->speed;
            const double desired = car.gap+std::max(0.0,actor.speed*1.2 +
                actor.speed*closing/(2*std::sqrt(car.acceleration*car.braking)));
            acceleration = car.acceleration*(free-(desired/gap)*(desired/gap));
        }
        std::tie(actor.y,actor.speed) = advance(actor.y,actor.speed,car,std::min(follow,signal),actor.request.desired,acceleration);
        actor.wait.clear();
        if (actor.speed == 0) {
            if (follow < signal) actor.wait = "queue";
            else if (!actor.committed) actor.wait = green ? "entry_clearance" : "entry_signal";
        }
        used(before,actor.speed);
        leader = before;
    }

    const auto entering = std::find_if(riders_.begin(),riders_.end(),[](const auto& a){ return a.stage == Stage::entering; });
    const auto head = std::find_if(riders_.begin(),riders_.end(),[](const auto& a){ return a.stage == Stage::approach; });
    auto release = riders_.end();
    if (indication.ew == "green" && phase <= 230 &&
        std::none_of(riders_.begin(),riders_.end(),[](const auto& a){ return a.stage == Stage::exiting; })) {
        for (auto it = riders_.begin(); it != riders_.end(); ++it) {
            if (it->stage == Stage::waiting && (release == riders_.end() || it->slot < release->slot)) release = it;
        }
    }
    int next_slot = -1;
    for (int slot = 0; slot < capacity_; ++slot) {
        if (std::none_of(riders_.begin(),riders_.end(),[&](const auto& a){ return a.slot == slot; })) {
            next_slot = slot;
            break;
        }
    }
    leader = entering == riders_.end() ? std::nullopt : std::optional<Actor>(*entering);
    for (auto it = riders_.begin(); it != riders_.end(); ++it) {
        auto& actor = *it;
        const auto before = actor;
        if (it == release) {
            box_event("box_release",actor,"ew");
            actor.stage = Stage::exiting;
            actor.departure_y = actor.y;
            actor.progress = 0;
        }
        if (actor.stage == Stage::exiting) {
            constexpr double radius = 1.8;
            const double straight = 5.4-actor.departure_y;
            const double curve_end = straight+radius*pi/2;
            const double length = curve_end+slot_x-radius+20;
            std::tie(actor.progress,actor.speed) = advance(actor.progress,actor.speed,scooter,length,
                actor.progress >= curve_end ? 7.8 : 3.8,scooter.acceleration);
            if (actor.slot >= 0 && actor.progress >= curve_end) {
                box_event("box_clear",actor);
                actor.slot = -1;
            }
            if (actor.progress < straight) actor.y = actor.departure_y+actor.progress;
            else {
                const double curve = actor.progress-straight;
                const double angle = std::min(pi/2,curve/radius);
                actor.x = slot_x-radius+radius*std::cos(angle)-std::max(0.0,curve-radius*pi/2);
                actor.y = 5.4+radius*std::sin(angle);
                actor.yaw = pi/2+angle;
            }
            actor.finished = actor.progress >= length-epsilon;
        } else if (actor.stage != Stage::waiting) {
            const bool can_enter = green && phase <= 83;
            const double clearance = leader ? leader->y-scooter.length-scooter.gap : inf;
            if (actor.stage == Stage::approach) {
                leader = before;
                if (it == head && entering == riders_.end() && next_slot >= 0 && can_enter && actor.y >= scooter_stop-epsilon) {
                    actor.slot = next_slot;
                    box_event("box_reserved",actor,"ns");
                    actor.stage = Stage::entering;
                    actor.wait.clear();
                }
            }
            if (actor.stage == Stage::entering) {
                std::tie(actor.y,actor.speed) = advance(actor.y,actor.speed,scooter,slot_y[actor.slot],
                    actor.request.desired,scooter.acceleration);
                if (actor.y >= slot_y[actor.slot]-epsilon) {
                    box_event("box_enter",actor);
                    actor.speed = 0;
                    actor.stage = Stage::waiting;
                }
            } else {
                std::tie(actor.y,actor.speed) = advance(actor.y,actor.speed,scooter,std::min(scooter_stop,clearance),
                    actor.request.desired,scooter.acceleration);
                actor.wait.clear();
                if (actor.speed == 0) {
                    actor.wait = it != head || clearance < scooter_stop ? "queue" :
                        !can_enter ? (green ? "entry_clearance" : "entry_signal") : (next_slot < 0 ? "capacity" : "entry_busy");
                }
            }
        }
        used(before,actor.speed);
    }
    ++tick_;
    const auto remove = [&](auto& actors) {
        const auto last = std::remove_if(actors.begin(),actors.end(),[&](const auto& actor){
            if (!actor.finished && (!actor.request.car || actor.y < 43)) return false;
            emit("despawn",actor.request).reason = "route_completed";
            return true;
        });
        actors.erase(last,actors.end());
    };
    remove(cars_);
    remove(riders_);
    while (cursor_ < arrivals_.size() && arrivals_[cursor_].tick <= tick_) {
        const auto& request = arrivals_[cursor_++];
        emit("arrival_requested",request);
        pending_[request.car ? 0 : 1].push_back(request);
    }
    const auto admit = [&](std::size_t index,auto& actors,const Limits& limits,double x) {
        auto& queue = pending_[index];
        if (queue.empty()) return;
        double room = inf;
        for (const auto& actor : actors) {
            if (actor.stage != Stage::exiting) room = std::min(room,actor.y-start-limits.length-limits.gap);
        }
        if (room < 0) return;
        const auto request = std::move(queue.front());
        queue.pop_front();
        actors.push_back({request,x,start,pi/2,std::min(4.0,std::sqrt(2*limits.braking*room)),
            Stage::approach,-1,{},false,false,0,0});
        auto& event = emit("spawn",request);
        event.request_tick = request.tick;
        event.has_request_tick = true;
    };
    admit(0,cars_,car,2.2);
    admit(1,riders_,scooter,slot_x);
    for (auto& event : events) {
        event.decision_tick = tick_-1;
        event.tick = tick_;
    }
    result.observation = observe();
    result.done = tick_ == duration;
    if (result.done) result.end_reason = "duration_reached";
    return result;
}

}  // namespace junction::world
