#include "world/turn_speed.h"

#include "yyjson.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>
#include <stdexcept>

namespace junction::world {

double turn_radius(const Segment& segment) noexcept {
    const std::size_t spans = segment.spans.size();
    if (spans == 0 || segment.vertex_yaw.size() != spans + 1) return segment.curve_radius;
    std::vector<double> at(spans + 1), yaw(spans + 1);
    yaw[0] = segment.vertex_yaw[0];
    for (std::size_t i = 0; i < spans; ++i) {
        at[i] = segment.spans[i].offset;
        at[i + 1] = segment.spans[i].end;
        yaw[i + 1] = yaw[i] + std::remainder(segment.vertex_yaw[i + 1] - segment.vertex_yaw[i], 2 * std::acos(-1.0));
    }
    if (std::abs(yaw.back() - yaw.front()) < kNotTurnRad) return std::numeric_limits<double>::infinity();
    // Heading at a station, held at the ends: the lanes before and after are taken as straight.
    const auto heading = [&](double s) {
        if (s <= at.front()) return yaw.front();
        if (s >= at.back()) return yaw.back();
        const std::size_t i = std::upper_bound(at.begin(), at.end(), s) - at.begin();
        return yaw[i - 1] + (yaw[i] - yaw[i - 1]) * (s - at[i - 1]) / (at[i] - at[i - 1]);
    };
    double turn = 0;
    for (const double s : at) {
        turn = std::max({turn, std::abs(heading(s + kTurnWindowM) - heading(s)), std::abs(heading(s) - heading(s - kTurnWindowM))});
    }
    return turn > 0 ? std::max(segment.curve_radius, kTurnWindowM / turn) : std::numeric_limits<double>::infinity();
}

namespace {

double held_on(const Segment& segment, double side, double offset) {
    // A body held towards the centre turns on a smaller radius, as for the grip bound.
    const bool inward = (offset > 0 && segment.curve_left) || (offset < 0 && segment.curve_right);
    return std::sqrt(side * std::max(segment.turn_radius - (inward ? std::abs(offset) : 0.0), segment.turn_radius / 4));
}

}  // namespace

TurnSpeed TurnSpeed::parse(yyjson_val* block) {
    const auto fail = [] { throw std::runtime_error("Invalid closed_loop.behaviour.turn_speed"); };
    yyjson_val* side = yyjson_obj_get(block, "side_mps2");
    if (!yyjson_is_obj(block) || yyjson_obj_size(block) != 2 || !yyjson_equals_str(yyjson_obj_get(block, "model"), "side-acceleration-v1") ||
        !yyjson_is_obj(side) || yyjson_obj_size(side) == 0) fail();
    TurnSpeed out;
    size_t index, count;
    yyjson_val *key, *value;
    yyjson_obj_foreach(side, index, count, key, value) {
        if (!yyjson_is_num(value) || !(yyjson_get_num(value) > 0)) fail();
        out.side_mps2.emplace(yyjson_get_str(key), yyjson_get_num(value));
    }
    return out;
}

double TurnSpeed::cap(const std::string& type, const Route& route, double rear, double front, double cruise, double braking, double dt,
                      double offset) const noexcept {
    double result = std::numeric_limits<double>::infinity();
    const auto found = side_mps2.find(type);
    if (found == side_mps2.end()) return result;
    const double step = braking * dt;
    const double horizon = cruise * dt + cruise * cruise / (2.0 * braking);
    visit_route_sections(route, rear, front + horizon, [&](const RoutePart& part) {
        const Segment& segment = *part.segment;
        if (segment.curve_radius <= 0) return;
        const double held = held_on(segment, found->second, offset);
        if (held >= cruise || std::min(part.end, part.offset + segment.length) <= rear || part.offset > front + horizon) return;
        const double gap = std::max(0.0, part.offset - front);
        const double approach = std::hypot(step, held, std::sqrt(2.0 * braking * gap)) - step;
        result = std::min(result, std::max(held, approach));
    });
    return result;
}

double TurnSpeed::eta(const std::string& type, const Route& route, double front, double length, double gap, double speed,
                      double cruise, double acceleration, double braking, double offset) const noexcept {
    const auto found = side_mps2.find(type);
    if (found == side_mps2.end()) return -1;
    struct Held { double from, to, mps; };  // where the front is while the body is on the curve, counted from where it is now
    std::vector<Held> limits;
    visit_route_sections(route, front - length, front + gap + cruise * cruise / (2.0 * braking), [&](const RoutePart& part) {
        const Segment& segment = *part.segment;
        if (segment.curve_radius <= 0) return;
        const double mps = held_on(segment, found->second, offset);
        const double from = part.offset - front, to = std::min(part.end, part.offset + segment.length) + length - front;
        if (mps < cruise && to > 0) limits.push_back({from, to, mps});
    });
    if (limits.empty()) return -1;
    double time = 0, v = speed;
    for (double x = 0; x < gap;) {
        const double step = std::min(1.0, gap - x);
        x += step;
        double ceiling = cruise;
        for (const Held& held : limits) {
            if (x < held.from) ceiling = std::min(ceiling, std::sqrt(held.mps * held.mps + 2.0 * braking * (held.from - x)));
            else if (x <= held.to) ceiling = std::min(ceiling, held.mps);
        }
        const double next = std::min(std::sqrt(v * v + 2.0 * acceleration * step),
                                     std::max(ceiling, std::sqrt(std::max(0.0, v * v - 2.0 * braking * step))));
        time += 2.0 * step / (v + next);
        v = next;
    }
    return time;
}

}  // namespace junction::world
