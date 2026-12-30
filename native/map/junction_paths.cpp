#include "junction_paths.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <set>
#include <stdexcept>
#include <string>

#include "js_math.h"

namespace junction::map {

namespace {

constexpr double MAX_HEADING_STEP = 3 * js::PI / 180;
constexpr double MAX_CHORD_M = 1;
constexpr double MAX_CHORD_STEP = 2 * MAX_HEADING_STEP + 1e-9;
constexpr double STRAIGHT_RAD = 1e-3;
constexpr int BEZIER_SAMPLES = 400;
constexpr int MAX_BISECTIONS = 30;
constexpr double MIN_SEGMENT_M = 1e-6;
constexpr double TURN_RAD = 0.6;
constexpr double DUBINS_SWING = js::PI / 2;
constexpr std::array<double, 3> DUBINS_RADII{1.6, 1.25, 1};

double cross(double ax, double ay, double bx, double by) { return ax * by - ay * bx; }
double size_of(double angle) {
    const double size = js::abs(angle);
    return size < 3 && js::abs(size - MAX_HEADING_STEP) > 1e-9 ? size : js::abs(wrap(angle));
}

std::optional<double> fillet_radius(const Flat& a, double h0, const Flat& b, double h1, double turn) {
    const double det = js::sin(turn);
    if (js::abs(det) < 1e-6 || js::abs(turn) > js::PI - 1e-3) return std::nullopt;
    const double dx = b.x - a.x, dy = b.y - a.y;
    const double d0 = cross(dx, dy, js::cos(h1), js::sin(h1)) / det;
    const double d1 = cross(js::cos(h0), js::sin(h0), dx, dy) / det;
    if (!(d0 > 1e-6 && d1 > 1e-6)) return std::nullopt;
    return js::min(d0, d1) / js::tan(js::abs(turn) / 2);
}

// ---- filletConnector (freeway-interchange-geometry.mjs) for an arc without spirals, and the check that it closes (freeway-geometry.mjs)

constexpr double TAU = 2 * js::PI, GEOMETRY_EPSILON = 1e-9, CHORD_TOLERANCE_M = 0.05;
struct Element { double length, curvature; };

// Where the elements end: the last point of densifyAlignment(start, elements).
Flat closed_at(double x, double y, double heading, const std::vector<Element>& elements) {
    constexpr int n = 64; // SIMPSON_SUBINTERVALS
    for (const Element& e : elements) {
        const double k = e.curvature, most = js::max(js::abs(k), js::abs(k));
        const double spacing = most == 0 ? e.length : js::min(e.length, std::sqrt((8 * CHORD_TOLERANCE_M) / (most * (1 + most * 0))));
        const double steps = js::max(1, std::ceil(e.length / spacing));
        const auto heading_at = [&](double u) { return heading + k * u + ((k - k) * u * u) / (2 * e.length); };
        for (double i = 0; i < steps; i += 1) {
            const double ua = (i * e.length) / steps, ub = ((i + 1) * e.length) / steps, h = (ub - ua) / n;
            double c = 0, s = 0;
            for (int j = 0; j <= n; ++j) {
                const double th = heading_at(ua + j * h);
                const double w = j == 0 || j == n ? 1 : j % 2 == 1 ? 4 : 2;
                c += w * js::cos(th);
                s += w * js::sin(th);
            }
            x += (c * h) / 3;
            y += (s * h) / 3;
        }
        heading = heading_at(e.length);
    }
    return {x, y};
}

// a_m of filletConnector: the straight before the arc. Throws where the JavaScript does.
double fillet_lead(const Flat& start, double h0, const Flat& end, double h1, double radius, bool left) {
    if (!(std::isfinite(radius) && radius > 0)) throw std::runtime_error("connector radius_m must be positive and finite");
    const double sign = left ? 1 : -1, change = sign * (h1 - h0), angle = js::mod(js::mod(change, TAU) + TAU, TAU);
    const double sx = js::cos(h0), sy = js::sin(h0), ex = js::cos(h1), ey = js::sin(h1), det = cross(sx, sy, ex, ey);
    if (js::abs(det) <= GEOMETRY_EPSILON || angle < -GEOMETRY_EPSILON) throw std::runtime_error("connector lane-ends does not fit: parallel tangents");
    const double dx = end.x - start.x, dy = end.y - start.y, d0 = cross(dx, dy, ex, ey) / det, d1 = cross(sx, sy, dx, dy) / det;
    const double shift = 0 - radius * (1 - js::cos(0)), abscissa = 0 - radius * js::sin(0);
    const double tangent = (radius + shift) * js::tan(angle / 2) + abscissa, a = d0 - tangent, b = d1 - tangent;
    if (js::min(a, b) < -GEOMETRY_EPSILON) throw std::runtime_error("connector lane-ends does not fit: not enough road for its tangents");
    const double delta = sign * angle;
    std::vector<Element> elements;
    for (const Element& e : {Element{a, 0}, Element{radius * js::abs(delta) - 0, js::sign(delta) / radius}, Element{b, 0}}) {
        if (e.length > GEOMETRY_EPSILON) elements.push_back(e);
    }
    const Flat last = closed_at(start.x, start.y, h0, elements);
    if (js::hypot(last.x - end.x, last.y - end.y) > CHORD_TOLERANCE_M) throw std::runtime_error("internal: connector lane-ends does not close");
    return js::max(0, a);
}

struct Curve { std::vector<Flat> points; double radius; };

std::optional<Curve> fillet(const Flat& a, double h0, const Flat& b, double h1) {
    const double turn = wrap(h1 - h0);
    const auto found = fillet_radius(a, h0, b, h1, turn);
    if (!found) return std::nullopt;
    const double radius = *found, lead = fillet_lead(a, h0, b, h1, radius, turn > 0), sign = js::sign(turn);
    const Flat start{a.x + lead * js::cos(h0), a.y + lead * js::sin(h0)};
    const Flat centre{start.x - sign * radius * js::sin(h0), start.y + sign * radius * js::cos(h0)};
    const double steps = std::ceil(js::abs(turn) / MAX_HEADING_STEP);
    Curve curve{{a}, radius};
    for (double i = 0; i <= steps; ++i) {
        const double heading = h0 + turn * i / steps;
        curve.points.push_back({centre.x + sign * radius * js::sin(heading), centre.y - sign * radius * js::cos(heading)});
    }
    curve.points.push_back(b);
    return curve;
}

template <typename Points>
std::vector<double> chord_steps(const Points& points, double h0, double h1) {
    std::vector<double> steps;
    steps.reserve(points.size());
    double before = h0;
    for (std::size_t i = 1; i <= points.size(); ++i) {
        const double heading = i < points.size() ? js::atan2(points[i].y - points[i - 1].y, points[i].x - points[i - 1].x) : h1;
        steps.push_back(js::abs(wrap(heading - before)));
        before = heading;
    }
    return steps;
}

using Powers = std::array<double, 9>;
Powers powers_at(double t) {
    return {js::cube(1 - t), 3 * js::square(1 - t) * t, 3 * (1 - t) * js::square(t), js::cube(t),
        3 * js::square(1 - t), 6 * (1 - t) * t, 3 * js::square(t), 6 * (1 - t), 6 * t};
}
const std::vector<Powers>& sample_powers() {
    static const std::vector<Powers> rows = [] {
        std::vector<Powers> all;
        for (int i = 0; i <= BEZIER_SAMPLES; ++i) all.push_back(powers_at(static_cast<double>(i) / BEZIER_SAMPLES));
        return all;
    }();
    return rows;
}
const std::vector<int>& probes() {
    static const std::vector<int> order = [] {
        std::vector<int> all;
        std::set<int> had;
        for (const int step : {400, 200, 100, 50, 25, 5, 1}) for (int i = 0; i <= BEZIER_SAMPLES; i += step) if (had.insert(i).second) all.push_back(i);
        return all;
    }();
    return order;
}

// bezier(): with `below` only the radius is made, and as soon as it is under that.
class Bezier {
public:
    Bezier(const Flat& a, double h0, const Flat& b, double h1, double handles) : h0_(h0), h1_(h1) {
        const double handle = js::hypot(b.x - a.x, b.y - a.y) * handles / 3;
        x0 = a.x; y0 = a.y;
        x1 = a.x + handle * js::cos(h0); y1 = a.y + handle * js::sin(h0);
        x2 = b.x - handle * js::cos(h1); y2 = b.y - handle * js::sin(h1);
        x3 = b.x; y3 = b.y;
        x10 = x1 - x0; y10 = y1 - y0; x21 = x2 - x1; y21 = y2 - y1; x32 = x3 - x2; y32 = y3 - y2;
        xa = x2 - 2 * x1 + x0; ya = y2 - 2 * y1 + y0; xb = x3 - 2 * x2 + x1; yb = y3 - 2 * y2 + y1;
        heading_ = h0;
        previous_ = a;
    }

    std::optional<Curve> run(const double* below, bool cusps) {
        const auto& powers = sample_powers();
        if (below) {
            const double along = js::hypot(x3 - x0, y3 - y0);
            const auto ahead = [&](double x, double y) { return x * (x3 - x0) + y * (y3 - y0) > 1e-3 * along; };
            if (!cusps || (along > 0 && ahead(x10, y10) && ahead(x21, y21) && ahead(x32, y32))) {
                for (const int i : probes()) if (measure(powers[static_cast<std::size_t>(i)]) && 1 / curvature_ < *below) return Curve{{}, 1 / curvature_};
                curvature_ = 0;
            }
        }
        double from = tangent_of(powers[0]);
        if (!sample(0, powers[0], from)) return std::nullopt;
        for (int i = 1; i <= BEZIER_SAMPLES; ++i) {
            const Powers& p = powers[static_cast<std::size_t>(i)];
            const double to = tangent_of(p);
            if (!walk(static_cast<double>(i - 1) / BEZIER_SAMPLES, from, static_cast<double>(i) / BEZIER_SAMPLES, p, to, 0)) return std::nullopt;
            from = to;
        }
        kept_.push_back(1);
        std::vector<Flat> points;
        const auto vertices = [&] {
            points.clear();
            for (const double t : kept_) points.push_back(vertex_of(powers_at(t)));
        };
        for (int pass = 0; pass < MAX_BISECTIONS; ++pass) {
            std::set<int, std::greater<int>> wide; // taken from the far end
            vertices();
            const auto steps = chord_steps(points, h0_, h1_);
            const int last = static_cast<int>(kept_.size()) - 2;
            for (int i = 0; i < static_cast<int>(steps.size()); ++i) if (steps[static_cast<std::size_t>(i)] > MAX_CHORD_STEP) {
                wide.insert(std::max(0, i - 1));
                wide.insert(std::min(last, i));
            }
            if (wide.empty()) break;
            for (const int i : wide) {
                const auto at = static_cast<std::size_t>(i);
                const double middle = (kept_[at] + kept_[at + 1]) / 2;
                if (!measure(powers_at(middle))) return std::nullopt;
                kept_.insert(kept_.begin() + i + 1, middle);
            }
        }
        if (!(curvature_ > 0)) return std::nullopt;
        if (below) return Curve{{}, 1 / curvature_};
        vertices();
        return Curve{std::move(points), 1 / curvature_};
    }

private:
    double x0, y0, x1, y1, x2, y2, x3, y3, x10, y10, x21, y21, x32, y32, xa, ya, xb, yb;
    double h0_, h1_, curvature_ = 0, heading_;
    Flat previous_;
    std::vector<double> kept_{0};

    Flat vertex_of(const Powers& p) const {
        return {p[0] * x0 + p[1] * x1 + p[2] * x2 + p[3] * x3, p[0] * y0 + p[1] * y1 + p[2] * y2 + p[3] * y3};
    }
    double tangent_of(const Powers& p) const {
        return js::atan2(p[4] * y10 + p[5] * y21 + p[6] * y32, p[4] * x10 + p[5] * x21 + p[6] * x32);
    }
    bool measure(const Powers& p) {
        const double dx = p[4] * x10 + p[5] * x21 + p[6] * x32, dy = p[4] * y10 + p[5] * y21 + p[6] * y32, speed = js::hypot(dx, dy);
        if (speed < 1e-6) return false;
        const double bend = js::abs(cross(dx, dy, p[7] * xa + p[8] * xb, p[7] * ya + p[8] * yb));
        if (!(bend / (speed * speed * speed) < curvature_ * (1 - 1e-9))) curvature_ = js::max(curvature_, bend / js::cube(speed));
        return true;
    }
    bool sample(double t, const Powers& p, double tangent) {
        if (!measure(p)) return false;
        if (t < 1) {
            const Flat point = vertex_of(p);
            if (js::hypot(point.x - previous_.x, point.y - previous_.y) >= MAX_CHORD_M || size_of(tangent - heading_) >= MAX_HEADING_STEP) {
                kept_.push_back(t);
                previous_ = point;
                heading_ = tangent;
            }
        }
        return true;
    }
    bool walk(double t0, double from, double t1, const Powers& p, double to, int depth) {
        if (depth < MAX_BISECTIONS && size_of(to - from) > MAX_HEADING_STEP) {
            const double middle = (t0 + t1) / 2;
            const Powers q = powers_at(middle);
            const double between = tangent_of(q);
            return walk(t0, from, middle, q, between, depth + 1) && walk(middle, between, t1, p, to, depth + 1);
        }
        return sample(t1, p, to);
    }
};

std::optional<Curve> u_turn(const Flat& a, double h0, const Flat& b, double h1, const double* below) {
    const double ahead = (b.x - a.x) * js::cos(h0) + (b.y - a.y) * js::sin(h0);
    const Flat from = ahead > 0 ? Flat{a.x + ahead * js::cos(h0), a.y + ahead * js::sin(h0)} : a;
    const Flat to = ahead < 0 ? Flat{b.x + ahead * js::cos(h1), b.y + ahead * js::sin(h1)} : b;
    auto turn = Bezier(from, h0, to, h1, 2).run(below, true);
    if (!turn || below) return turn;
    if (ahead > 0) turn->points.insert(turn->points.begin(), a);
    if (ahead < 0) turn->points.push_back(b);
    return turn;
}

std::vector<Flat> distinct(const std::vector<Flat>& all) {
    const Flat end = all.back();
    const auto apart = [](const Flat& p, const Flat& q) { return js::hypot(p.x - q.x, p.y - q.y) > MIN_SEGMENT_M; };
    std::vector<Flat> points{all[0]};
    for (std::size_t i = 1; i + 1 < all.size(); ++i) if (apart(all[i], points.back()) && apart(all[i], end)) points.push_back(all[i]);
    points.push_back(end);
    return points;
}

double counter_turn(const std::vector<Flat>& path, double h0, double h1) {
    const double net = wrap(h1 - h0);
    if (js::abs(net) <= TURN_RAD) return 0;
    double sum = 0, before = h0;
    for (std::size_t i = 1; i <= path.size(); ++i) {
        const double heading = i < path.size() ? js::atan2(path[i].y - path[i - 1].y, path[i].x - path[i - 1].x) : h1;
        sum = sum + js::max(0, -js::sign(net) * wrap(heading - before));
        before = heading;
    }
    return sum;
}

template <typename Points>
std::optional<double> kink(const Points& path, double h0, double h1) {
    double step = -js::INF;
    for (const double one : chord_steps(path, h0, h1)) step = js::max(step, one);
    return step > MAX_CHORD_STEP ? std::optional<double>(step) : std::nullopt;
}

struct Dubins {
    double length;
    std::array<std::array<double, 2>, 3> parts; // [side, amount]
};
std::vector<Dubins> dubins(const Flat& a, double h0, const Flat& b, double h1, double radius) {
    const auto mod = [](double angle) {
        const double m = angle - 2 * js::PI * std::floor(angle / (2 * js::PI));
        return m > 2 * js::PI - 1e-6 ? 0 : m;
    };
    const double dx = b.x - a.x, dy = b.y - a.y, d = js::hypot(dx, dy) / radius, line = js::atan2(dy, dx);
    const double alpha = mod(h0 - line), beta = mod(h1 - line);
    const double sa = js::sin(alpha), ca = js::cos(alpha), sb = js::sin(beta), cb = js::cos(beta), cab = js::cos(alpha - beta);
    std::vector<Dubins> found;
    const auto add = [&](double first, double last, double squared, const auto& angles) {
        if (!(squared >= 0)) return;
        const double straight = std::sqrt(squared);
        const std::array<double, 2> pair = angles(straight);
        const double t = mod(pair[0]), q = mod(pair[1]);
        if (t + q <= js::abs(wrap(h1 - h0)) + DUBINS_SWING + 1e-6) found.push_back({(t + straight + q) * radius, {{{first, t}, {0, straight}, {last, q}}}});
    };
    using Pair = std::array<double, 2>;
    add(1, 1, 2 + d * d - 2 * cab + 2 * d * (sa - sb), [&](double) { const double k = js::atan2(cb - ca, d + sa - sb); return Pair{k - alpha, beta - k}; });
    add(-1, -1, 2 + d * d - 2 * cab + 2 * d * (sb - sa), [&](double) { const double k = js::atan2(ca - cb, d - sa + sb); return Pair{alpha - k, k - beta}; });
    add(1, -1, d * d - 2 + 2 * cab + 2 * d * (sa + sb), [&](double p) { const double k = js::atan2(-ca - cb, d + sa + sb) - js::atan2(-2, p); return Pair{k - alpha, k - beta}; });
    add(-1, 1, d * d - 2 + 2 * cab - 2 * d * (sa + sb), [&](double p) { const double k = js::atan2(ca + cb, d - sa - sb) - js::atan2(2, p); return Pair{alpha - k, beta - k}; });
    std::stable_sort(found.begin(), found.end(), [](const Dubins& x, const Dubins& y) { return x.length - y.length < 0; });
    return found;
}
std::vector<Flat> traced(const Dubins& way, const Flat& a, double h0, const Flat& b, double radius) {
    double x = a.x, y = a.y, heading = h0;
    std::vector<Flat> points{{x, y}};
    for (const auto& [side, amount] : way.parts) {
        const double steps = std::ceil(side != 0 ? amount / MAX_HEADING_STEP : amount * radius / MAX_CHORD_M);
        for (double i = 0; i < steps; ++i) {
            const double turn = side * amount / steps;
            const double chord = side != 0 ? 2 * radius * js::sin(amount / steps / 2) : amount * radius / steps;
            x += chord * js::cos(heading + turn / 2);
            y += chord * js::sin(heading + turn / 2);
            heading += turn;
            points.push_back({x, y});
        }
    }
    points.back() = b;
    return points;
}

bool straight_on(const Point& a, double h0, const Point& b, double h1) {
    const double chord = js::atan2(b.y - a.y, b.x - a.x);
    return js::abs(wrap(h0 - chord)) < STRAIGHT_RAD && js::abs(wrap(h1 - chord)) < STRAIGHT_RAD;
}

} // namespace

double wrap(double angle) { return js::atan2(js::sin(angle), js::cos(angle)); }

double car_turn_m() {
    static const double metres = js::hypot(std::sqrt(js::square(21 * 0.3048) - js::square(11 * 0.3048)), 4.5 * 0.3048);
    return metres;
}
double design_limit_m() { return car_turn_m() - 1e-3; }

bool below_design_vehicle(const Point& p, double h0, const Point& q, double h1, const Fits& fits) {
    if (straight_on(p, h0, q, h1)) return false;
    const Flat a{p.x, p.y}, b{q.x, q.y};
    const double limit = design_limit_m();
    std::optional<double> radius;
    if (js::abs(wrap(h1 - h0)) > U_TURN_RAD) {
        if (const auto turn = u_turn(a, h0, b, h1, &limit)) radius = turn->radius;
    } else {
        const auto arc = fillet_radius(a, h0, b, h1, wrap(h1 - h0));
        if (arc && *arc >= limit) return false;
        if (const auto curve = Bezier(a, h0, b, h1, 1).run(&limit, !arc)) radius = curve->radius;
        else radius = arc;
    }
    if (!radius || *radius >= limit) return false;
    if (fits) for (const double times : DUBINS_RADII) {
        const double wide = times * car_turn_m();
        for (const Dubins& way : dubins(a, h0, b, h1, wide)) if (fits(traced(way, a, h0, b, wide))) return false;
    }
    return true;
}

JunctionPath junction_path(const Point& p, double h0, const Point& q, double h1, const Fits& fits) {
    if (straight_on(p, h0, q, h1)) return {{p, q}, std::nullopt, std::nullopt};
    const Flat a{p.x, p.y}, b{q.x, q.y};
    std::optional<Curve> best;
    const auto offer = [&](std::optional<Curve> next) { if (next && (!best || next->radius > best->radius)) best = std::move(next); };
    if (js::abs(wrap(h1 - h0)) > U_TURN_RAD) offer(u_turn(a, h0, b, h1, nullptr));
    else {
        offer(fillet(a, h0, b, h1));
        offer(Bezier(a, h0, b, h1, 1).run(nullptr, true));
    }
    if (fits && !(best && best->radius >= design_limit_m())) {
        std::optional<Curve> chosen;
        double chosen_against = 0;
        for (const double times : DUBINS_RADII) {
            const double wide = times * car_turn_m();
            bool enough = false;
            for (const Dubins& way : dubins(a, h0, b, h1, wide)) {
                auto points = traced(way, a, h0, b, wide);
                if (!fits(points)) continue;
                const double against = counter_turn(points, h0, h1);
                if (!chosen || against < chosen_against - 1e-6) {
                    chosen = Curve{std::move(points), wide};
                    chosen_against = against;
                }
                if (against <= MAX_CHORD_STEP) { enough = true; break; }
            }
            if (enough) break;
        }
        if (chosen) best = std::move(chosen);
    }
    if (!best) {
        std::vector<Point> path{p, q};
        const auto turned = kink(path, h0, h1);
        return {std::move(path), std::nullopt, turned};
    }
    const auto points = distinct(best->points);
    std::vector<double> stations{0};
    for (std::size_t i = 1; i < points.size(); ++i) stations.push_back(stations[i - 1] + js::hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
    std::vector<Point> path;
    for (std::size_t i = 0; i < points.size(); ++i) {
        if (i == 0) path.push_back(p);
        else if (i + 1 == points.size()) path.push_back(q);
        else path.push_back({points[i].x, points[i].y, p.z + (q.z - p.z) * stations[i] / stations.back(), -1});
    }
    const auto turned = kink(path, h0, h1);
    return {std::move(path), best->radius, turned};
}

} // namespace junction::map
