#pragma once

#include "world/world.h"

namespace junction::world {

struct CapacityArrival {
    std::string id;
    int64_t tick;
    double desired;
    bool car;
};

class CapacityWorld {
public:
    CapacityWorld(int capacity, std::vector<CapacityArrival> arrivals);
    Observation observe() const;
    StepResult step(int64_t duration);

private:
    enum class Stage { approach, entering, waiting, exiting };
    struct Actor {
        CapacityArrival request;
        double x;
        double y;
        double yaw;
        double speed;
        Stage stage = Stage::approach;
        int slot = -1;
        std::string wait;
        bool committed = false;
        bool finished = false;
        double departure_y = 0;
        double progress = 0;
    };

    int capacity_;
    std::vector<CapacityArrival> arrivals_;
    int64_t tick_ = 0;
    std::size_t cursor_ = 0;
    std::array<std::deque<CapacityArrival>,2> pending_;
    std::vector<Actor> cars_;
    std::vector<Actor> riders_;
};

}  // namespace junction::world
