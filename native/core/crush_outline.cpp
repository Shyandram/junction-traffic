#include "damage.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <optional>
#include <utility>

namespace junction {
namespace {

using Point = CrushPoint;
using Polygon = CrushPolygon;
constexpr double exact_depth = 1e-7;
constexpr double max_merge_depth = 0.02;
constexpr std::size_t target_pieces = 16;

double snap(double position) noexcept {
    // Math.round rounds ties toward positive infinity and retains the sign of zero.
    const double scaled = position * 1e9;
    const double lower = std::floor(scaled);
    const double rounded = scaled - lower >= 0.5 ? lower + 1 : lower;
    return rounded == 0 ? std::copysign(0.0, scaled) : rounded / 1e9;
}

double cross(const Point& origin, const Point& a, const Point& b) noexcept {
    return (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x);
}

double area(const Polygon& polygon) noexcept {
    double total = 0;
    for (std::size_t i = 0; i < polygon.size(); ++i) {
        total += cross({0, 0}, polygon[i], polygon[(i + 1) % polygon.size()]);
    }
    return total / 2;
}

struct ClippingLine {
    double xa, xb;
    bool keep_right;

    double measure(const Point& point, double ya, double yb) const noexcept {
        const double x = xa + (xb - xa) * (point.y - ya) / (yb - ya);
        return keep_right ? point.x - x : x - point.x;
    }
};

Polygon clip(const Polygon& polygon, const ClippingLine& line, double ya, double yb) {
    Polygon out;
    out.reserve(polygon.size() + 1);
    for (std::size_t i = 0; i < polygon.size(); ++i) {
        const Point p = polygon[i], q = polygon[(i + 1) % polygon.size()];
        const double fp = line.measure(p, ya, yb), fq = line.measure(q, ya, yb);
        if (fp >= 0) out.push_back(p);
        if ((fp >= 0) != (fq >= 0)) {
            const double t = fp / (fp - fq);
            out.push_back({p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t});
        }
    }
    return out;
}

Polygon snap_and_dedupe(Polygon polygon) {
    for (Point& point : polygon) point = {snap(point.x), snap(point.y)};
    Polygon out;
    out.reserve(polygon.size());
    for (std::size_t i = 0; i < polygon.size(); ++i) {
        const Point p = polygon[i], q = polygon[(i + 1) % polygon.size()];
        if (std::abs(p.x - q.x) > 1e-7 || std::abs(p.y - q.y) > 1e-7) out.push_back(p);
    }
    return out;
}

struct EndPoint {
    std::size_t index;
    bool crossing;

    double at(const CrushFace& face, double level) const noexcept {
        const double x = face.position(index);
        if (!crossing) return x;
        const double c = face.crush(index);
        return x + (level - c) / (face.crush(index + 1) - c) * (face.position(index + 1) - x);
    }
};

using ClippingLines = std::vector<ClippingLine>;

std::vector<ClippingLines> side_rows(const CrushFace& face, bool left, double hx, double hy, double ya, double yb) {
    const double ym = (ya + yb) / 2;
    const auto level = [left, hy](double y) { return left ? hy - y : hy + y; };
    const double middle_level = level(ym);
    std::vector<ClippingLines> rows;
    const auto add = [&](EndPoint start, EndPoint end) {
        ClippingLines lines;
        if (start.crossing || face.position(start.index) > -hx) {
            lines.push_back({start.at(face, level(ya)), start.at(face, level(yb)), true});
        }
        if (end.crossing || face.position(end.index) < hx) {
            lines.push_back({end.at(face, level(ya)), end.at(face, level(yb)), false});
        }
        rows.push_back(std::move(lines));
    };

    EndPoint start{0, false};
    bool open = face.crush(0) <= middle_level;
    for (std::size_t i = 0; i < face.count - 1; ++i) {
        const bool next = face.crush(i + 1) <= middle_level;
        if (open && !next) add(start, {i, true});
        else if (!open && next) start = {i, true};
        open = next;
    }
    if (open) add(start, {face.count - 1, false});
    return rows;
}

struct Slab {
    double ya, yb;
    std::vector<Polygon> rows;
};

double min_x(const Polygon& polygon) noexcept {
    return std::min_element(polygon.begin(), polygon.end(), [](const Point& a, const Point& b) {
        return a.x < b.x;
    })->x;
}

Polygon convex_hull(const Polygon& lower_piece, const Polygon& upper_piece) {
    Polygon points = lower_piece;
    points.insert(points.end(), upper_piece.begin(), upper_piece.end());
    std::stable_sort(points.begin(), points.end(), [](const Point& a, const Point& b) {
        return a.x == b.x ? a.y < b.y : a.x < b.x;
    });
    Polygon lower, upper;
    const auto append = [](Polygon& chain, const Point& point) {
        while (chain.size() >= 2 && cross(chain[chain.size() - 2], chain.back(), point) <= 1e-12) chain.pop_back();
        chain.push_back(point);
    };
    for (const Point& p : points) append(lower, p);
    for (auto it = points.rbegin(); it != points.rend(); ++it) append(upper, *it);
    lower.pop_back();
    upper.pop_back();
    lower.insert(lower.end(), upper.begin(), upper.end());
    return lower;
}

struct Span {
    double lo = std::numeric_limits<double>::infinity();
    double hi = -std::numeric_limits<double>::infinity();

    void add(double x) noexcept {
        lo = std::min(lo, x);
        hi = std::max(hi, x);
    }
};

std::optional<Span> edge_at(const Polygon& polygon, double y) noexcept {
    Span span;
    std::size_t count = 0;
    for (const Point& point : polygon) {
        if (std::abs(point.y - y) < 1e-9) {
            span.add(point.x);
            ++count;
        }
    }
    if (count < 2) return std::nullopt;
    return span;
}

Span section_at(const Polygon& polygon, double y) noexcept {
    Span span;
    for (std::size_t i = 0; i < polygon.size(); ++i) {
        const Point p = polygon[i], q = polygon[(i + 1) % polygon.size()];
        if (y < std::min(p.y, q.y) - 1e-12 || y > std::max(p.y, q.y) + 1e-12) continue;
        if (std::abs(q.y - p.y) < 1e-12) {
            span.add(p.x);
            span.add(q.x);
        } else {
            span.add(p.x + (q.x - p.x) * (y - p.y) / (q.y - p.y));
        }
    }
    return span;
}

double added_depth(const Polygon& hull, const std::vector<const Polygon*>& parts, const Polygon& upper) {
    std::vector<double> levels;
    const auto add_levels = [&levels](const Polygon& polygon) {
        for (const Point& p : polygon) levels.push_back(p.y);
    };
    add_levels(hull);
    for (const Polygon* part : parts) add_levels(*part);
    add_levels(upper);
    std::sort(levels.begin(), levels.end());
    levels.erase(std::unique(levels.begin(), levels.end()), levels.end());
    double worst = 0;
    for (double y : levels) {
        const Span outside = section_at(hull, y);
        Span inside = section_at(upper, y);
        for (const Polygon* part : parts) {
            const Span row = section_at(*part, y);
            inside.lo = std::min(inside.lo, row.lo);
            inside.hi = std::max(inside.hi, row.hi);
        }
        if (outside.lo <= outside.hi && inside.lo <= inside.hi) {
            worst = std::max({worst, inside.lo - outside.lo, outside.hi - inside.hi});
        }
    }
    return worst;
}

struct Piece {
    Polygon polygon;
    std::vector<const Polygon*> parts;
    double area;
    std::optional<Span> top;
};

std::vector<Polygon> merge_slabs(const std::vector<Slab>& slabs, double depth) {
    std::vector<Polygon> done;
    std::vector<Piece> open;
    for (const Slab& slab : slabs) {
        std::vector<Piece> next;
        next.reserve(slab.rows.size());
        for (const Polygon& row : slab.rows) {
            const auto bottom = edge_at(row, slab.ya);
            const double row_area = area(row);
            bool merged = false;
            if (bottom) {
                for (Piece& candidate : open) {
                    if (!candidate.top || std::abs(candidate.top->lo - bottom->lo) > 1e-9 ||
                        std::abs(candidate.top->hi - bottom->hi) > 1e-9) continue;
                    auto hull = convex_hull(candidate.polygon, row);
                    const double added = area(hull) - candidate.area - row_area;
                    const auto bounds = std::minmax_element(hull.begin(), hull.end(), [](const Point& a, const Point& b) {
                        return a.y < b.y;
                    });
                    if (added > depth * (bounds.second->y - bounds.first->y) + 1e-12) continue;
                    if (added > 1e-12 && added_depth(hull, candidate.parts, row) > depth) continue;
                    candidate.polygon = std::move(hull);
                    candidate.parts.push_back(&row);
                    candidate.area += row_area;
                    next.push_back(std::move(candidate));
                    candidate.polygon.clear();
                    candidate.top.reset();
                    merged = true;
                    break;
                }
            }
            if (!merged) next.push_back({row, {&row}, row_area, std::nullopt});
            next.back().top = edge_at(next.back().polygon, slab.yb);
        }
        for (Piece& piece : open) {
            if (!piece.polygon.empty()) done.push_back(std::move(piece.polygon));
        }
        open = std::move(next);
    }
    for (Piece& piece : open) done.push_back(std::move(piece.polygon));
    return done;
}

}  // namespace

std::vector<CrushPolygon> reconstruct_crushed_outline(const std::array<CrushFace, crush_face_count>& faces,
    double length, double width) {
    const double hx = length / 2, hy = width / 2;
    const auto& front = faces[0];
    const auto& rear = faces[1];
    const auto& left = faces[2];
    const auto& right = faces[3];
    std::array<bool, crush_face_count> crushed{};
    bool deformed = false;
    std::vector<double> levels{-hy, 0, hy};
    for (std::size_t i = 0; i < faces.size(); ++i) {
        for (std::size_t j = 0; j < faces[i].count; ++j) {
            const double depth = faces[i].crush(j);
            if (depth != 0) deformed = true;
            if (depth > 0) crushed[i] = true;
            if (i < 2) levels.push_back(faces[i].position(j));
            else if (depth > 0) levels.push_back(i == 2 ? hy - depth : -(hy - depth));
        }
    }
    if (!deformed) return {};
    levels.erase(std::remove_if(levels.begin(), levels.end(), [hy](double y) { return y < -hy || y > hy; }), levels.end());
    for (double& y : levels) {
        y = snap(y);
        if (y == 0) y = 0.0; // JavaScript Set canonicalizes signed zero.
    }
    std::sort(levels.begin(), levels.end());
    levels.erase(std::unique(levels.begin(), levels.end()), levels.end());

    std::vector<Slab> slabs;
    const auto front_x = [&](double y) { return hx - front.at(y); };
    const auto rear_x = [&](double y) { return -hx + rear.at(y); };
    for (std::size_t i = 1; i < levels.size(); ++i) {
        const double ya = levels[i - 1], yb = levels[i];
        if (yb - ya < 1e-9) continue;
        Slab slab{ya, yb, {}};
        const auto left_rows = side_rows(left, true, hx, hy, ya, yb);
        const auto right_rows = side_rows(right, false, hx, hy, ya, yb);
        ClippingLines ends;
        if (crushed[0]) ends.push_back({front_x(ya), front_x(yb), false});
        if (crushed[1]) ends.push_back({rear_x(ya), rear_x(yb), true});
        const auto& end_lines = ends;
        for (const auto& left_lines : left_rows) {
            for (const auto& right_lines : right_rows) {
                Polygon polygon{{-hx, ya}, {hx, ya}, {hx, yb}, {-hx, yb}};
                for (const auto* lines : {&left_lines, &right_lines, &end_lines}) {
                    for (const ClippingLine& line : *lines) polygon = clip(polygon, line, ya, yb);
                }
                polygon = snap_and_dedupe(std::move(polygon));
                if (polygon.size() >= 3 && area(polygon) > 1e-9) slab.rows.push_back(std::move(polygon));
            }
        }
        std::stable_sort(slab.rows.begin(), slab.rows.end(), [](const Polygon& a, const Polygon& b) {
            return min_x(a) < min_x(b);
        });
        slabs.push_back(std::move(slab));
    }

    auto pieces = merge_slabs(slabs, exact_depth);
    for (double depth : {max_merge_depth / 4, max_merge_depth / 2, max_merge_depth}) {
        if (pieces.size() <= target_pieces) break;
        auto coarser = merge_slabs(slabs, depth);
        if (coarser.size() < pieces.size()) pieces = std::move(coarser);
    }
    if (pieces.empty()) {
        constexpr double radius = 0.005;
        const double x = std::max(-hx, std::min(hx, (front_x(0) + rear_x(0)) / 2));
        pieces.push_back({{x - radius, -radius}, {x + radius, -radius}, {x + radius, radius}, {x - radius, radius}});
    }
    return pieces;
}

}  // namespace junction
