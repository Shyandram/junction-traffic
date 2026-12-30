#include "sight.h"

#include "js.h"

#include <algorithm>
#include <cmath>

namespace junction::drive {
namespace {

constexpr double kEyeHeight = 1.2, kAssumedHeight = 1.5;  // ASSUMED in port/visibility.mjs

using Point3 = std::array<double, 3>;

std::array<Point, 4> corners(const Body& body) {
    const double cos = js::cos(body.yaw), sin = js::sin(body.yaw), half = body.length / 2, side = body.width / 2;
    const auto at = [&](double f, double l) { return Point{body.x + f * cos - l * sin, body.y + f * sin + l * cos}; };
    return {at(half, side), at(-half, side), at(-half, -side), at(half, -side)};
}

// Does the sight line from a to b pass through the prism over `ring` between heights low and high?
template <typename Ring>
bool blocks(const Point3& a, const Point3& b, const Ring& ring, double low, double high, std::vector<double>& cuts) {
    cuts.clear();
    bool inside = false;
    const double px = a[0], py = a[1], dx = b[0] - a[0], dy = b[1] - a[1];
    for (std::size_t i = 0, j = ring.size() - 1; i < ring.size(); j = i++) {
        const auto [ax, ay] = ring[j];
        const auto [bx, by] = ring[i];
        if ((ay > py) != (by > py) && px < ax + (py - ay) / (by - ay) * (bx - ax)) inside = !inside;
        const double sx = bx - ax, sy = by - ay, denominator = dx * sy - dy * sx;
        if (denominator == 0) continue;
        const double t = ((ax - px) * sy - (ay - py) * sx) / denominator;
        const double u = ((ax - px) * dy - (ay - py) * dx) / denominator;
        if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push_back(t);
    }
    std::sort(cuts.begin(), cuts.end());
    const auto through = [&](double start, double end) {
        const double first = a[2] + (b[2] - a[2]) * start, last = a[2] + (b[2] - a[2]) * end;
        return std::max(first, last) > low && std::min(first, last) < high;
    };
    double from = 0;
    for (const double t : cuts) {
        if (inside && through(from, t)) return true;
        inside = !inside;
        from = t;
    }
    return inside && through(from, 1);
}

}  // namespace

Sight::Sight(const std::vector<Building>* buildings, const Body& ego, const std::vector<Body>& bodies)
    : buildings_(buildings), ground_(ego.z), eye_{ego.x, ego.y, ego.z + kEyeHeight - ego.z} {
    for (const auto& body : bodies) {
        if (body.loose || *body.id == *ego.id || !(body.length > 0) || !(body.width > 0)) continue;
        const double low = body.z - ground_;
        prisms_.push_back({&body, corners(body), low, low + (std::isnan(body.height) ? kAssumedHeight : body.height)});
    }
}

const char* Sight::hidden_by(const Body& object) const {
    const double base = object.z - ground_, top = base + (std::isnan(object.height) ? kAssumedHeight : object.height);
    const auto ends = corners(object);
    const std::array<Point, 5> points{{{object.x, object.y}, ends[0], ends[1], ends[2], ends[3]}};
    std::vector<double> cuts;
    const char* by = nullptr;
    for (const auto& [x, y] : points) {
        for (const double z : {(base + top) / 2, top}) {
            const Point3 point{x, y, z};
            const auto body = std::find_if(prisms_.begin(), prisms_.end(), [&](const Prism& row) {
                return *row.body->id != *object.id && blocks(eye_, point, row.ring, row.low, row.high, cuts);
            });
            if (body != prisms_.end()) {
                by = body->body->id->c_str();
                continue;
            }
            const bool built = buildings_ && std::any_of(buildings_->begin(), buildings_->end(), [&](const Building& row) {
                return !(std::max(eye_[0], x) < row.box[0] || std::min(eye_[0], x) > row.box[2] ||
                    std::max(eye_[1], y) < row.box[1] || std::min(eye_[1], y) > row.box[3]) &&
                    blocks(eye_, point, row.ring, row.low, row.high, cuts);
            });
            if (!built) return nullptr;
            by = "building";
        }
    }
    return by;
}

}  // namespace junction::drive
