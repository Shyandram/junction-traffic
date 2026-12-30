// The path of a junction movement: research/site-junction-paths.mjs, function for function. The reasons are told there; here only what differs.
#pragma once

#include <functional>
#include <optional>
#include <vector>

namespace junction::map {

struct Point {
    double x = 0, y = 0, z = 0;
    int source = -1; // which point of the caller's this is; -1 for one made here
};
struct Flat { double x, y; };

double wrap(double angle);
double car_turn_m();       // CAR_TURN_M
double design_limit_m();   // DESIGN_LIMIT_M
inline constexpr double U_TURN_RAD = 2.5;

// fits(points) of junctionPath
using Fits = std::function<bool(const std::vector<Flat>&)>;

struct JunctionPath {
    std::vector<Point> path;
    std::optional<double> min_radius_m; // absent: null
    std::optional<double> kink_rad;     // absent: undefined
};
// `fits` may be empty: then it is not given.
JunctionPath junction_path(const Point& a, double h0, const Point& b, double h1, const Fits& fits);
bool below_design_vehicle(const Point& a, double h0, const Point& b, double h1, const Fits& fits);

} // namespace junction::map
