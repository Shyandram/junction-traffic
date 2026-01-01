#include "world/kinematics.h"

#include <algorithm>
#include <cmath>
#include <stdexcept>

namespace junction::world {
namespace {

constexpr double gravity = 9.81;
constexpr double probe_step = 0.5;
// Near-zero steering limits can imply a rollout many kilometres long. Bound
// the synchronous work even when the theoretical horizon is finite.
constexpr double max_recovery_steps = 10000;

double wrap(double angle) noexcept {
    return std::atan2(std::sin(angle), std::cos(angle));
}

double rear_speed(double speed, double path_curvature, double offset, double heading_error, double ratio) noexcept {
    const double top = std::abs(speed) * std::sqrt(1 + ratio * ratio);
    const double cos_heading = std::cos(heading_error);
    const double along = 1 - path_curvature * offset;
    if (cos_heading <= 0 || along <= 0) return std::copysign(top, speed);
    return std::clamp(speed * along / cos_heading, -top, top);
}

double curvature_limit(const KinGeometry& geom, double speed, double friction) noexcept {
    const double speed_squared = speed * speed;
    if (speed_squared == 0) return geom.kappa_max;
    double limit = std::min(geom.kappa_max, friction * gravity / speed_squared);
    if (geom.phi_max) {
        const double phi = *geom.phi_max;
        limit = std::min(limit, gravity * std::sin(phi) / (std::cos(phi) * speed_squared));
    }
    return limit;
}

// Find the first zero of c + b*s + a*s² over (0, limit].
std::optional<double> first_root(double a, double b, double c, double limit) noexcept {
    if (a == 0) {
        if (b == 0) return std::nullopt;
        const double root = -c / b;
        if (root > 0 && root <= limit) return root;
        return std::nullopt;
    }
    const double disc = b * b - 4 * a * c;
    if (disc < 0) return std::nullopt;
    const double q = -(b + (b >= 0 ? 1 : -1) * std::sqrt(disc)) / 2;
    if (q == 0) return std::nullopt;
    std::optional<double> first;
    for (const double root : {q / a, c / q}) {
        if (root > 0 && root <= limit && (!first || root < *first)) first = root;
    }
    return first;
}

KinPoint body_point(const KinState& state, double cos_yaw, double sin_yaw, double u, double w) noexcept {
    return {state.x + u * cos_yaw - w * sin_yaw, state.y + u * sin_yaw + w * cos_yaw};
}

}  // namespace

KinPath::KinPath(const std::vector<KinPoint>& points) {
    for (const auto& point : points) {
        if (!std::isfinite(point[0]) || !std::isfinite(point[1])) {
            throw std::invalid_argument("Rear-axle path points must be finite");
        }
    }
    for (std::size_t i = 1; i < points.size(); ++i) {
        const auto& start = points[i - 1];
        const double dx = points[i][0] - start[0], dy = points[i][1] - start[1];
        if (dx == 0 && dy == 0) continue;
        const double length_squared = dx * dx + dy * dy;
        const double end = length_ + std::hypot(dx, dy);
        if (length_squared == 0 || !std::isfinite(length_squared) || !std::isfinite(end) || end <= length_) {
            throw std::invalid_argument("Rear-axle path segment length is out of range");
        }
        segments_.push_back({start, {dx, dy}, length_, length_squared, std::atan2(dy, dx)});
        length_ = end;
    }
    if (segments_.empty()) throw std::invalid_argument("Rear-axle path requires two distinct points");
}

std::size_t KinPath::segment_at(double s) const noexcept {
    std::size_t low = 0, high = segments_.size() - 1;
    while (low < high) {
        const std::size_t mid = low + (high - low + 1) / 2;
        if (segments_[mid].s <= s) low = mid;
        else high = mid - 1;
    }
    return low;
}

KinPath::Pose KinPath::pose(double s) const noexcept {
    const double clamped = std::clamp(s, 0.0, length_);
    const auto index = segment_at(clamped);
    const auto& segment = segments_[index];
    const double end = index + 1 < segments_.size() ? segments_[index + 1].s : length_;
    const double t = (clamped - segment.s) / (end - segment.s);
    const double extra = s - clamped;
    return {{
        segment.start[0] + segment.delta[0] * t + std::cos(segment.yaw) * extra,
        segment.start[1] + segment.delta[1] * t + std::sin(segment.yaw) * extra,
    }, segment.yaw};
}

KinPath::Projection KinPath::project(double x, double y, double from, double to) const noexcept {
    const auto first = segment_at(from), last = segment_at(to);
    Projection best{};
    double best_distance = std::numeric_limits<double>::infinity();
    for (std::size_t i = first; i <= last; ++i) {
        const auto& segment = segments_[i];
        const auto [ax, ay] = segment.start;
        const auto [dx, dy] = segment.delta;
        const double raw = ((x - ax) * dx + (y - ay) * dy) / segment.length_squared;
        double t = raw;
        if (i > 0) t = std::max(0.0, t);
        if (i + 1 < segments_.size()) t = std::min(1.0, t);
        const double ex = x - (ax + dx * t), ey = y - (ay + dy * t);
        const double distance = ex * ex + ey * ey;
        if (distance < best_distance) {
            best_distance = distance;
            const double length = std::sqrt(segment.length_squared);
            best = {segment.s + t * length, (dx * (y - ay) - dy * (x - ax)) / length, segment.yaw, t != raw};
        }
    }
    return best;
}

double KinPath::signed_curvature(double s) const noexcept {
    const double a = segments_[segment_at(s - 3)].yaw;
    const double b = segments_[segment_at(s + 3)].yaw;
    return wrap(b - a) / 6;
}

bool KinPath::straight_window(double from, double to) const noexcept {
    const auto first = segment_at(from), last = segment_at(to);
    const double yaw = segments_[first].yaw;
    for (std::size_t i = first + 1; i <= last; ++i) {
        if (segments_[i].yaw != yaw) return false;
    }
    return true;
}

std::optional<KinGeometry> vehicle_geometry(const VehicleProfile& profile, double length, double width, double ratio) noexcept {
    if (!profile.rear_axle_donor || !std::isfinite(length) || length <= 0 ||
        !std::isfinite(width) || width <= 0 || !std::isfinite(ratio) || ratio < 0) {
        return std::nullopt;
    }
    const auto& donor = *profile.rear_axle_donor;
    const double scale = length / donor.length_m;
    const double wheelbase = donor.wheelbase_m * scale;
    const double front = donor.overhang_front_m * scale, rear = donor.overhang_rear_m * scale;
    const double steer = donor.max_steer_rad;
    return KinGeometry{length, width, wheelbase, front, rear, wheelbase + front, length / 2 - rear,
        donor.steer_rate_radps, std::sin(steer) / (std::cos(steer) * wheelbase), ratio, std::atan2(ratio, 1),
        profile.type == "motorcycle" ? std::optional<double>{0.6} : std::nullopt};
}

KinState create_kin_state(const KinGeometry& geom, const KinPath& path, double s, double d) noexcept {
    const auto [position, yaw] = path.pose(s);
    const double x = position[0] - std::sin(yaw) * d - geom.centre * std::cos(yaw);
    const double y = position[1] + std::cos(yaw) * d - geom.centre * std::sin(yaw);
    const auto rear = path.project(x, y, s - geom.length, s + geom.length);
    const bool straight = !rear.clamped && path.straight_window(std::min(rear.s, s), std::max(rear.s, s));
    return {x, y, yaw, 0, rear.s, straight ? d : rear.d, straight ? 0 : wrap(yaw - rear.yaw), s, d, 0};
}

KinState kin_step(KinState state, const KinGeometry& geom, const KinPath& path, const KinStepInput& input) noexcept {
    const double kappa_path = path.signed_curvature(state.s_r);
    state.v_r = rear_speed(input.average_speed, kappa_path, state.e_r, state.theta_e, geom.ratio);
    const double limit = curvature_limit(geom, state.v_r, input.friction);
    const double desired = std::clamp(input.desired_curvature, -limit, limit);
    const double l = geom.wheelbase;
    const double step = input.dt * geom.steer_rate * (1 + l * l * state.kappa * state.kappa) / l;
    state.kappa += std::clamp(desired - state.kappa, -step, step);
    state.kappa = std::clamp(state.kappa, -limit, limit);

    // Semi-implicit integration uses the updated heading for axle translation.
    state.theta += state.v_r * state.kappa * input.dt;
    const double cos_yaw = std::cos(state.theta), sin_yaw = std::sin(state.theta);
    state.x += state.v_r * cos_yaw * input.dt;
    state.y += state.v_r * sin_yaw * input.dt;
    const auto rear = path.project(state.x, state.y, state.s_r - geom.length, state.s_r + geom.length);
    state.s_r = rear.s;
    state.e_r = rear.d;
    state.theta_e = wrap(state.theta - rear.yaw);
    const auto centre = body_point(state, cos_yaw, sin_yaw, geom.centre, 0);
    const auto projected = path.project(centre[0], centre[1], state.s_r - geom.length, state.s_r + geom.length);
    state.s_out = projected.s;
    state.d_out = projected.d;
    return state;
}

std::array<KinPoint, 4> body_corners(const KinGeometry& geom, const KinState& state) noexcept {
    const double cos_yaw = std::cos(state.theta), sin_yaw = std::sin(state.theta);
    const double hw = geom.width / 2;
    return {{
        body_point(state, cos_yaw, sin_yaw, -geom.overhang_rear, -hw),
        body_point(state, cos_yaw, sin_yaw, geom.front, -hw),
        body_point(state, cos_yaw, sin_yaw, geom.front, hw),
        body_point(state, cos_yaw, sin_yaw, -geom.overhang_rear, hw),
    }};
}

OutlineRange outline_range(const KinGeometry& geom, const KinState& state, const KinPath& path) noexcept {
    const double from = state.s_r - geom.length, to = state.s_r + geom.length;
    constexpr double inf = std::numeric_limits<double>::infinity();
    OutlineRange range{inf, -inf, inf, -inf};
    const auto include = [&](const KinPoint& point) {
        const auto p = path.project(point[0], point[1], from, to);
        range.lo = std::min(range.lo, p.d);
        range.hi = std::max(range.hi, p.d);
        range.s_lo = std::min(range.s_lo, p.s);
        range.s_hi = std::max(range.s_hi, p.s);
    };
    for (const auto& corner : body_corners(geom, state)) include(corner);
    if (!path.straight_window(from, to)) {
        const double cos_yaw = std::cos(state.theta), sin_yaw = std::sin(state.theta), hw = geom.width / 2;
        const auto include_sides = [&](double u) {
            include(body_point(state, cos_yaw, sin_yaw, u, -hw));
            include(body_point(state, cos_yaw, sin_yaw, u, hw));
        };
        include_sides(0);
        for (double u = -geom.overhang_rear + probe_step; u < geom.front - 1e-9; u += probe_step) {
            include_sides(u);
        }
    }
    return range;
}

TrailingBound trailing_bound(const KinGeometry& geom, double psi0) noexcept {
    const double overhang = geom.overhang_rear;
    const double a = geom.width / 2 + 1 / geom.kappa_max;
    const double psi_star = std::atan2(overhang, a);
    if (psi0 >= psi_star) return {0, psi_star};
    const double sin0 = std::sin(psi0), cos0 = std::cos(psi0);
    if (psi_star <= geom.psi_cap) {
        const double q = overhang * cos0 - a * sin0;
        return {q * q / (std::sqrt(overhang * overhang + a * a) + overhang * sin0 + a * cos0), psi_star};
    }
    return {overhang * (std::sin(geom.psi_cap) - sin0) - a * (cos0 - std::cos(geom.psi_cap)), psi_star};
}

LeadingBound leading_bound_max(const KinGeometry& geom) noexcept {
    const double front = geom.front;
    const double a = geom.width / 2 + 1 / geom.kappa_max;
    const double psi = std::atan2(front, a);
    if (psi <= geom.psi_cap) return {front * front / (std::sqrt(front * front + a * a) + a), psi};
    const double cap = geom.psi_cap;
    return {front * std::sin(cap) - a * (1 - std::cos(cap)), cap};
}

RecoveryLanding recovery_landing(const RecoveryInput& input, const KinGeometry& geom) noexcept {
    double offset = input.offset, theta = input.heading_error, relative = input.curvature - input.feed_forward;
    if (theta == 0) return {offset, false, 0};
    const double limit = input.curvature_limit, speed = input.average_speed;
    if (speed == 0 || limit <= 0) return {offset, true, 0};

    const double direction = speed < 0 ? -1 : 1;
    const double target = -direction * std::copysign(limit, theta);
    const double l = geom.wheelbase, rate = geom.steer_rate, ratio = geom.ratio;
    const double sweep = (std::abs(relative) + limit) * std::abs(speed) * std::sqrt(1 + ratio * ratio) * l / rate;
    const double peak = std::abs(theta) + std::abs(relative) * sweep;
    const double horizon_steps = std::ceil((sweep + peak / limit) / probe_step) + 2;
    if (!std::isfinite(horizon_steps)) return {offset, true, 0};
    const auto steps = static_cast<std::size_t>(std::min(horizon_steps, max_recovery_steps));

    std::size_t pieces = 0;
    for (std::size_t step = 0; step < steps; ++step) {
        double remaining = probe_step;
        for (int piece = 0; piece < 3 && remaining > 0; ++piece) {
            const double kappa = relative + input.feed_forward;
            const double v_r = rear_speed(speed, input.path_curvature, offset, theta, ratio);
            const double rate_per_m = rate * (1 + l * l * kappa * kappa) / (l * std::abs(v_r));
            const double gap = target - relative;
            double length = remaining, slope = 0;
            bool saturates = false;
            if (gap != 0) {
                slope = std::copysign(rate_per_m, gap);
                const double reach = std::abs(gap) / rate_per_m;
                if (reach <= length) {
                    length = reach;
                    saturates = true;
                }
            }

            // Split pieces at curvature saturation and at zero heading error.
            const auto root = first_root(direction * slope / 2, direction * relative, theta, length);
            if (root) length = *root;
            const auto heading_at = [&](double distance) {
                return theta + direction * (relative * distance + slope * distance * distance / 2);
            };
            const double end = root ? 0 : heading_at(length);
            ++pieces;
            offset += direction * (length / 6) * (std::sin(theta) + 4 * std::sin(heading_at(length / 2)) + std::sin(end));
            if (root) return {offset, false, pieces};
            relative = saturates ? target : relative + slope * length;
            theta = end;
            remaining -= length;
        }
    }
    return {offset, true, pieces};
}

}  // namespace junction::world
