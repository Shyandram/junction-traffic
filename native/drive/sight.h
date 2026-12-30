// Which objects the driver of one car could see: port/visibility.mjs, which says what is assumed.
#pragma once

#include "body.h"
#include "place.h"

#include <array>
#include <optional>
#include <string>
#include <vector>

namespace junction::drive {

class Sight {
public:
    // buildings: null where there is no data. `bodies`: all agents of the frame, who can stand in the way.
    Sight(const std::vector<Building>* buildings, const Body& ego, const std::vector<Body>& bodies);

    // What hides `object` from the driver: a vehicle's id, "building", or null when any point of it can be seen.
    const char* hidden_by(const Body& object) const;

private:
    struct Prism {
        const Body* body;
        std::array<Point, 4> ring;
        double low, high;
    };
    const std::vector<Building>* buildings_;
    double ground_;
    std::array<double, 3> eye_;
    std::vector<Prism> prisms_;
};

}  // namespace junction::drive
