#include "lane_ends.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <set>
#include <unordered_map>
#include <unordered_set>

#include "js_math.h"

namespace junction::map {

namespace {

constexpr Body RIDER{1.8, 0.7};
constexpr double RIDER_EDGE_M = 0.1, RIDER_ROOM_M = 0.15;
constexpr double SWEEP_STEP_M = 0.1, CUT_STEP_M = 0.1, SWEEP_FINE_M = 0.001;
constexpr double STAND_CLEAR_M = 0.1, STAND_CLEAR_COST_M = 1, MIN_LANE_M = 0.1;
constexpr double TURN_STEP_M = 0.5, TURN_GRID_M = 2, TURN_CUT_M = 20;
constexpr double ZONE_RUN_M = 15, ZONE_STRAIGHT_M = 0.05;
constexpr double BODY_STEP_M = 0.5;

double reach_of(const Body& car) { return js::hypot(car.length, car.width); }

// ---- lines. The JavaScript keeps connectors and sweeps by the two arrays they were made from (WeakMap), and every cut makes a new array;
// so a line here is an object with a number of its own that owns what was made from it.

struct Pose { double x, y, c, s; };
class Poser;
struct Sweep {
    std::vector<Pose> boxes;
    std::shared_ptr<const Poser> poser;
    double aside = 0; // a rider's: metres to the right of the path
    std::vector<double> stations, moved;
    Body body = CAR;
    double min_x = 0, min_y = 0, max_x = 0, max_y = 0;
    double stride = 0, most_moved = 0;
    Pose pose(double station) const;
    std::shared_ptr<const Sweep> ridden; // the rider's along it, once asked for
};
struct SweepRow { double past; Body car; std::shared_ptr<Sweep> sweep; };
struct Between { // laneEndGeometry's row of one pair of lines
    std::optional<JunctionPath> junction;
    std::vector<SweepRow> swept;
};
struct Line {
    std::vector<Point> p;
    std::uint64_t number;
    std::array<std::unordered_map<std::uint64_t, Between>, 2> between; // by the number of the line it goes on into; one map for each geometry
    std::map<std::pair<bool, double>, std::shared_ptr<Line>> trimmed;
};
using LineRef = std::shared_ptr<Line>;
LineRef new_line(std::vector<Point> points) {
    static thread_local std::uint64_t count = 0;
    auto line = std::make_shared<Line>();
    line->p = std::move(points);
    line->number = ++count;
    return line;
}

double apart(const Point& p, const Point& q) { return js::hypot(p.x - q.x, p.y - q.y); }

// measure(): stations of the vertices.
std::vector<double> measured(const std::vector<Point>& path) {
    std::vector<double> sums;
    sums.reserve(path.size());
    for (std::size_t i = 0; i < path.size(); ++i) sums.push_back(i ? sums[i - 1] + apart(path[i], path[i - 1]) : 0);
    return sums;
}
double lane_length(const std::vector<Point>& path) {
    double sum = 0;
    for (std::size_t i = 1; i < path.size(); ++i) sum = sum + apart(path[i], path[i - 1]);
    return sum;
}

// cutEnd() on points; false: the path as it was.
bool cut_end(const std::vector<Point>& path, double metres, std::vector<Point>& out) {
    const auto sums = measured(path);
    const double end = sums.back() - metres;
    std::size_t i = 0;
    while (i < sums.size() && !(sums[i] >= end - 1e-9)) ++i;
    if (!(metres > 0) || i < 1 || i == sums.size()) return false;
    const double t = (end - sums[i - 1]) / (sums[i] - sums[i - 1]);
    out.assign(path.begin(), path.begin() + static_cast<std::ptrdiff_t>(i));
    const Point &a = path[i - 1], &b = path[i];
    out.push_back({a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t, -1});
    return true;
}
// The same line where nothing is cut from its end; from its start always a new one, as toReversed() makes.
LineRef cut_line(const LineRef& line, bool at_end, double metres) {
    std::vector<Point> out;
    if (at_end) return cut_end(line->p, metres, out) ? new_line(std::move(out)) : line;
    std::vector<Point> reversed(line->p.rbegin(), line->p.rend());
    if (!cut_end(reversed, metres, out)) return new_line(line->p);
    std::reverse(out.begin(), out.end());
    return new_line(std::move(out));
}

double turn(double a, double b) { return js::atan2(js::sin(b - a), js::cos(b - a)); }
double chord_of(const Point& p, const Point& q) { return js::atan2(q.y - p.y, q.x - p.x); }
// headingOf of the importer (heading() in site-osm.mjs): the chord at that end.
double heading_of(const std::vector<Point>& line, bool end) {
    return end ? chord_of(line[line.size() - 2], line.back()) : chord_of(line[0], line[1]);
}

// ---- poses along lane, connector, lane: posed()

class Poser {
public:
    Poser(const std::vector<Point>& a, const std::vector<Point>* path, const std::vector<Point>* b) {
        add(a, nullptr);
        if (path) {
            if (path->size() > 2) {
                const double ends[2] = {heading_of(a, true), heading_of(*b, false)};
                add(*path, ends);
            } else add(*path, nullptr);
        }
        if (b) add(*b, nullptr);
        ends.push_back(0);
        for (std::size_t i = 0; i < spans_.size(); ++i) {
            // measure([first start, ...ends]): the start of a later span counts as the end of the one before
            const Point& before = i ? spans_[i - 1].q : spans_[0].p;
            ends.push_back(ends[i] + apart(spans_[i].q, before));
        }
    }
    Pose operator()(double station) const {
        std::size_t i = 0;
        if (spans_.size() > 1) { // the first span whose end is not before the station, or the last
            const auto found = std::lower_bound(ends.begin() + 1, ends.begin() + static_cast<std::ptrdiff_t>(spans_.size()), station);
            i = static_cast<std::size_t>(found - ends.begin()) - 1;
        }
        const Span& span = spans_[i];
        const double n = ends[i + 1] - ends[i], t = station - ends[i];
        const double yaw = span.from + span.turn * js::max(0, js::min(1, t / n));
        return {span.p.x + (span.q.x - span.p.x) / n * t, span.p.y + (span.q.y - span.p.y) / n * t, js::cos(yaw), js::sin(yaw)};
    }
    std::vector<double> ends;

private:
    struct Span { Point p, q; double from, turn; };
    std::vector<Span> spans_;
    void add(const std::vector<Point>& line, const double* joins) {
        std::vector<double> yaws;
        for (std::size_t i = 1; i < line.size(); ++i) yaws.push_back(chord_of(line[i - 1], line[i]));
        const auto mean = [&](std::size_t i) { return yaws[i] + map::turn(yaws[i], yaws[i + 1]) / 2; };
        for (std::size_t i = 0; i < yaws.size(); ++i) {
            const double from = joins ? (i ? mean(i - 1) : joins[0]) : yaws[i], to = joins ? (i + 1 < yaws.size() ? mean(i) : joins[1]) : yaws[i];
            if (js::hypot(line[i + 1].x - line[i].x, line[i + 1].y - line[i].y) > 1e-6) spans_.push_back({line[i], line[i + 1], from, map::turn(from, to)});
        }
    }
};
Pose Sweep::pose(double station) const {
    Pose at = (*poser)(station);
    if (aside != 0) {
        const double x = at.x + at.s * aside, y = at.y - at.c * aside;
        at.x = x;
        at.y = y;
    }
    return at;
}

double separation(const Pose& a, const Pose& b, const Body& body, const Body& car) {
    const double dx = b.x - a.x, dy = b.y - a.y;
    const double along = js::abs(a.c * b.c + a.s * b.s), across = js::abs(a.c * b.s - a.s * b.c), l = car.length / 2, w = car.width / 2;
    const double L = body.length / 2, W = body.width / 2;
    return js::max(js::abs(dx * a.c + dy * a.s) - (l + L * along + W * across), js::abs(dy * a.c - dx * a.s) - (w + L * across + W * along),
        js::abs(dx * b.c + dy * b.s) - (L + l * along + w * across), js::abs(dy * b.c - dx * b.s) - (W + l * across + w * along));
}
double travel(const Pose& a, const Pose& b, double reach) {
    return js::hypot(b.x - a.x, b.y - a.y) + reach / 2 * js::acos(js::min(1, a.c * b.c + a.s * b.s));
}

void finish(Sweep& sweep, const Body& car) {
    const double reach = reach_of(car);
    sweep.min_x = sweep.min_y = js::INF;
    sweep.max_x = sweep.max_y = -js::INF;
    for (const double station : sweep.stations) {
        const Pose box = sweep.pose(station);
        sweep.min_x = js::min(sweep.min_x, box.x);
        sweep.min_y = js::min(sweep.min_y, box.y);
        sweep.max_x = js::max(sweep.max_x, box.x);
        sweep.max_y = js::max(sweep.max_y, box.y);
        const double moved = sweep.boxes.empty() ? 0 : travel(sweep.boxes.back(), box, reach);
        if (!sweep.boxes.empty()) sweep.stride = js::max(sweep.stride, js::hypot(box.x - sweep.boxes.back().x, box.y - sweep.boxes.back().y));
        sweep.most_moved = js::max(sweep.most_moved, moved);
        sweep.moved.push_back(moved);
        sweep.boxes.push_back(box);
    }
}
// sample()
std::shared_ptr<Sweep> sampled(const std::vector<Point>& a, const std::vector<Point>& path, const std::vector<Point>& b, double past, const Body& car) {
    auto sweep = std::make_shared<Sweep>();
    sweep->poser = std::make_shared<const Poser>(a, &path, &b);
    const double from = lane_length(a), first = from - car.length / 2, last = from + lane_length(path) + past;
    for (const double s : sweep->poser->ends) if (s > first && s < last) sweep->stations.push_back(s);
    for (double s = first; s <= last; s += SWEEP_STEP_M) sweep->stations.push_back(s);
    std::stable_sort(sweep->stations.begin(), sweep->stations.end());
    sweep->body = car;
    finish(*sweep, car);
    return sweep;
}
// ridden()
std::shared_ptr<const Sweep> ridden(const Sweep& by, double aside, const Body& car) {
    auto sweep = std::make_shared<Sweep>();
    sweep->poser = by.poser;
    sweep->aside = aside;
    sweep->stations = by.stations;
    sweep->body = RIDER;
    finish(*sweep, car);
    return sweep;
}

struct Standing { const Pose& stand; const Sweep& sweep; double room; const Body& car; double reach;
    double gap(const Pose& pose) const { return separation(stand, pose, sweep.body, car) - room; } };

bool grazes(const Standing& at, const Pose& a, double from, double gap_a, const Pose& b, double to, double gap_b, double moved) {
    if (gap_a + gap_b >= moved) return false;
    if (to - from <= SWEEP_FINE_M) return js::min(gap_a, gap_b) < SWEEP_FINE_M;
    const double middle = (from + to) / 2;
    const Pose m = at.sweep.pose(middle);
    const double gap = at.gap(m);
    return gap < 0 || grazes(at, a, from, gap_a, m, middle, gap, travel(a, m, at.reach)) || grazes(at, m, middle, gap, b, to, gap_b, travel(m, b, at.reach));
}

bool hits(const Pose& stand, const Sweep& sweep, double room, const Body& car) {
    const double across = reach_of(car), reach = across + room;
    if (!(stand.x > sweep.min_x - reach && stand.x < sweep.max_x + reach && stand.y > sweep.min_y - reach && stand.y < sweep.max_y + reach)) return false;
    const Standing at{stand, sweep, room, car, across};
    const double safe = across + (sweep.most_moved + room) + 1e-6, safe_square = safe * safe;
    std::size_t known = sweep.boxes.size();
    double gap = 0;
    for (std::size_t i = 1; i < sweep.boxes.size(); ++i) {
        const double moved = sweep.moved[i];
        const Pose& a = sweep.boxes[i - 1];
        const double off = js::square(stand.x - a.x) + js::square(stand.y - a.y);
        if (off >= js::square(across + (moved + room))) {
            if (off > safe_square) i += static_cast<std::size_t>(js::max(0, std::floor((std::sqrt(off) - safe) / (sweep.stride + 1e-9)) - 1));
            continue;
        }
        const double before = known == i - 1 ? gap : at.gap(a);
        gap = at.gap(sweep.boxes[i]);
        known = i;
        if (before < 0 || gap < 0 || grazes(at, a, sweep.stations[i - 1], before, sweep.boxes[i], sweep.stations[i], gap, moved)) return true;
    }
    return false;
}

// ---- the lanes as the passes move them

struct Lane {
    const LaneIn* in;
    int number;
    std::array<LineRef, 3> lines; // null: absent
    const std::vector<Point>& centre() const { return lines[0]->p; }
};

class Passes {
public:
    explicit Passes(const LaneEndsIn& in) : in_(in) {
        for (std::size_t i = 0; i < in.lanes.size(); ++i) {
            Lane lane{&in.lanes[i], static_cast<int>(i), {}};
            for (std::size_t side = 0; side < 3; ++side) if (side == 0 || !in.lanes[i].lines[side].empty()) lane.lines[side] = new_line(in.lanes[i].lines[side]);
            ends_.push_back(lane.centre().back());
            groups_[key_of(in.lanes[i])].push_back(static_cast<int>(i));
            lanes_.push_back(std::move(lane));
        }
        first_ = lanes_;
        for (const PairIn& pair : in.pairs) at_[pair.node].push_back(&pair);
        for (const JunctionIn& junction : in.junctions) junction_of_.emplace(junction.node, &junction);
        // `at` of moveLaneEnds: the nodes with a junction, in the order of the pairs
        for (const PairIn& pair : in.pairs) if (junction_of_.count(pair.node) && seen_.insert(pair.node).second) nodes_.push_back(pair.node);
        fitted_ = in.junctions.empty() ? 0 : 1;
    }

    JunctionPath path(int from, int to) { return junction(fitted_, *lane(from).lines[0], *lane(to).lines[0]); }

    LaneEndsOut run() {
        open_broken_turns();
        const auto folding = open_folded_turns();
        widen_turns(0);
        widen_turns(fitted_);
        clear_stop_positions();
        report_tight(fitted_);
        report_folded(folding);
        LaneEndsOut out;
        for (std::size_t i = 0; i < lanes_.size(); ++i) {
            std::array<LaneEndsOut::Line, 3> lines;
            for (std::size_t side = 0; side < 3; ++side) if (lanes_[i].lines[side] != first_[i].lines[side]) lines[side] = {true, lanes_[i].lines[side]->p};
            out.lanes.push_back(std::move(lines));
        }
        out.findings = std::move(findings_);
        std::unordered_map<std::uint64_t, std::vector<int>> by_line;
        for (const Lane& lane : lanes_) by_line[lane.lines[0]->number].push_back(lane.number);
        for (const Lane& lane : lanes_) for (const auto& [to, row] : lane.lines[0]->between[static_cast<std::size_t>(fitted_)]) {
            const auto found = by_line.find(to);
            if (row.junction && found != by_line.end()) for (const int other : found->second) out.kept.push_back({lane.number, other, *row.junction});
        }
        std::sort(out.kept.begin(), out.kept.end(), [](const KeptPath& a, const KeptPath& b) { return a.from != b.from ? a.from < b.from : a.to < b.to; });
        return out;
    }

private:
    const LaneEndsIn& in_;
    std::vector<Lane> lanes_, first_;
    std::vector<Point> ends_;
    std::map<std::pair<int, int>, std::vector<int>> groups_;
    std::unordered_map<int, std::vector<const PairIn*>> at_;
    std::unordered_map<int, const JunctionIn*> junction_of_;
    std::unordered_set<int> seen_;
    std::vector<int> nodes_;
    std::vector<Finding> findings_;
    int fitted_ = 0; // which geometry has the carriageways: `geometry`; 0 is `plain`

    static std::pair<int, int> key_of(const LaneIn& lane) { return {lane.segment, lane.direction}; }
    Lane& lane(int id) { return lanes_[static_cast<std::size_t>(id)]; }
    const std::vector<int>& group_of(int id) { return groups_.at(key_of(*lane(id).in)); }
    int road(int id) { return lane(id).in->segment; }

    double left(const Lane& lane) const {
        if (!lane.in->limit) return js::INF;
        const Point &now = lane.centre().back(), &then = ends_[static_cast<std::size_t>(lane.number)];
        return js::max(0, *lane.in->limit - js::hypot(now.x - then.x, now.y - then.y));
    }
    static double cut_room(const std::vector<Point>& path, bool start) {
        const double length = lane_length(path);
        const bool fitted = length >= CAR.length - 1e-6;
        return js::max(0, length - (start && fitted ? CAR.length + 1e-6 : MIN_LANE_M));
    }
    static void cut(Lane& lane, bool at_end, double metres) { for (LineRef& line : lane.lines) if (line) line = cut_line(line, at_end, metres); }

    // ---- laneEndGeometry, fitsAt and carriageway

    static bool on_road(const std::vector<RoadIn>& roads, double x, double y, double beyond) {
        for (const RoadIn& road : roads) {
            const double reach = road.half + beyond;
            for (std::size_t i = 1; i < road.points.size(); ++i) {
                const Flat &p = road.points[i - 1], &q = road.points[i];
                const double ux = q.x - p.x, uy = q.y - p.y, square = ux * ux + uy * uy;
                const double t = js::max(0, js::min(1, ((x - p.x) * ux + (y - p.y) * uy) / (square != 0 ? square : 1)));
                if (js::square(x - p.x - ux * t) + js::square(y - p.y - uy * t) <= reach * reach) return true;
            }
        }
        return false;
    }
    static bool drives(const std::vector<RoadIn>& roads, const std::vector<Pose>& stands, const std::vector<Flat>& points) {
        double due = 0;
        for (std::size_t i = 1; i < points.size(); ++i) {
            const Flat &p = points[i - 1], &q = points[i];
            const double along = js::hypot(q.x - p.x, q.y - p.y), c = (q.x - p.x) / along, s = (q.y - p.y) / along;
            for (; due <= along; due += BODY_STEP_M) {
                const Pose pose{p.x + c * due, p.y + s * due, c, s};
                if (!on_road(roads, pose.x, pose.y, 0)) return false;
                for (const auto& [ahead, aside] : {std::pair<double, double>{1, 1}, {1, -1}, {-1, 1}, {-1, -1}}) {
                    if (!on_road(roads, pose.x + ahead * c * CAR.length / 2 - aside * s * CAR.width / 2,
                            pose.y + ahead * s * CAR.length / 2 + aside * c * CAR.width / 2, CAR.width / 2)) return false;
                }
                for (const Pose& stand : stands) if (separation(stand, pose, CAR, CAR) < 0) return false;
            }
            due -= along;
        }
        return true;
    }
    Fits fits_at(const Line& a, const Line& b) {
        const Point &from = a.p.back(), &to = b.p[0];
        const double x = (from.x + to.x) / 2, y = (from.y + to.y) / 2;
        const JunctionIn* nearest = nullptr;
        double best = js::INF;
        for (const int node : nodes_) for (const Flat& p : junction_of_.at(node)->at) {
            const double d = js::square(p.x - x) + js::square(p.y - y);
            if (d < best) { nearest = junction_of_.at(node); best = d; }
        }
        if (!nearest) return {};
        // Lazily, as there: no lane moves while one path is made, so when it is worked out makes no difference.
        auto stands = std::make_shared<std::optional<std::vector<Pose>>>();
        const Point start = from;
        return [this, nearest, stands, start](const std::vector<Flat>& points) {
            if (!*stands) {
                std::vector<int> froms;
                std::unordered_set<int> had;
                for (const PairIn* pair : at_.at(nearest->node)) if (had.insert(pair->from).second) froms.push_back(pair->from);
                std::set<std::pair<int, int>> own;
                for (const int id : froms) {
                    const Point& end = lane(id).centre().back();
                    if (js::hypot(end.x - start.x, end.y - start.y) < 1) own.insert(key_of(*lane(id).in));
                }
                std::vector<Pose> cars;
                for (const int id : froms) {
                    if (own.count(key_of(*lane(id).in))) continue;
                    const auto& line = lane(id).centre();
                    const Point &p = line[line.size() - 2], &q = line.back();
                    const double along = js::hypot(q.x - p.x, q.y - p.y), c = (q.x - p.x) / along, s = (q.y - p.y) / along;
                    cars.push_back({q.x - c * CAR.length / 2, q.y - s * CAR.length / 2, c, s});
                }
                *stands = std::move(cars);
            }
            return drives(nearest->roads, **stands, points);
        };
    }
    static bool parted(const Line& a, const Line& b) { return js::hypot(b.p[0].x - a.p.back().x, b.p[0].y - a.p.back().y) > 1e-4; }
    const JunctionPath& junction(int geometry, Line& a, const Line& b) {
        Between& row = a.between[static_cast<std::size_t>(geometry)][b.number];
        if (!row.junction) row.junction = junction_path(a.p.back(), heading_of(a.p, true), b.p[0], heading_of(b.p, false), geometry ? fits_at(a, b) : Fits{});
        return *row.junction;
    }
    std::vector<Point> connector(int geometry, Line& a, const Line& b) {
        return parted(a, b) ? junction(geometry, a, b).path : std::vector<Point>{a.p.back(), b.p[0]};
    }
    Sweep& swept(int geometry, Line& a, const Line& b, double past, const Body& car) {
        for (const SweepRow& row : a.between[static_cast<std::size_t>(geometry)][b.number].swept) {
            if (row.past == past && row.car.length == car.length && row.car.width == car.width) return *row.sweep;
        }
        auto made = sampled(a.p, connector(geometry, a, b), b.p, past, car);
        auto& rows = a.between[static_cast<std::size_t>(geometry)][b.number].swept;
        rows.push_back({past, car, std::move(made)});
        return *rows.back().sweep;
    }
    bool tight(int geometry, Line& a, const Line& b) {
        if (!parted(a, b)) return false;
        const auto& radius = junction(geometry, a, b).min_radius_m;
        return radius && *radius < design_limit_m();
    }
    bool tried_tight(int geometry, const std::vector<Point>& a, const std::vector<Point>& b) {
        Line from{a, 0, {}, {}}, to{b, 0, {}, {}};
        return parted(from, to) && below_design_vehicle(a.back(), heading_of(a, true), b[0], heading_of(b, false), geometry ? fits_at(from, to) : Fits{});
    }

    bool joined(int node) { // three roads or more
        std::set<int> roads;
        const auto found = at_.find(node);
        if (found != at_.end()) for (const PairIn* pair : found->second) { roads.insert(road(pair->from)); roads.insert(road(pair->to)); }
        return roads.size() > 2;
    }

    // ---- openBrokenTurns

    void open_broken_turns() {
        for (const PairIn& pair : in_.pairs) {
            Lane &from = lane(pair.from), &to = lane(pair.to);
            const auto &a = from.centre(), &b = to.centre();
            if (from.in->segment == to.in->segment || lane_length(a) >= CAR.length || !joined(from.in->start_node) || !joined(pair.node)) continue;
            const double h0 = heading_of(a, true);
            const Point p = a.back(), q = b[0];
            if (js::cos(heading_of(b, false) - h0) <= 0 || (q.x - p.x) * js::cos(h0) + (q.y - p.y) * js::sin(h0) > -1e-2) continue;
            double metres = js::INF;
            for (const int id : group_of(pair.from)) metres = js::min(metres, js::max(0, js::min(lane_length(lane(id).centre()) - MIN_LANE_M, left(lane(id)))));
            if (metres > 0) for (const int id : group_of(pair.from)) cut(lane(id), true, metres);
        }
    }

    // ---- openFoldedTurns

    struct Folding { std::vector<const PairIn*> turns; std::unordered_set<int> entered; };
    double spare(const Folding& state, int id, int node) {
        const auto& line = lane(id).centre();
        return joined(node) ? js::max(0, lane_length(line) - CAR.length - 1e-6) : cut_room(line, !state.entered.count(id));
    }
    LineRef trimmed(const Folding& state, const PairIn& row, bool at_end, double d) {
        const int id = at_end ? row.from : row.to;
        Lane& of = lane(id);
        if (d == 0) return of.lines[0];
        const double metres = js::min(d, spare(state, id, row.node), at_end ? left(of) : js::INF);
        // -0 and 0 are one key there too (`${metres}`)
        auto& made = of.lines[0]->trimmed[{at_end, metres == 0 ? 0 : metres}];
        if (!made) made = cut_line(of.lines[0], at_end, metres);
        return made;
    }
    static bool backwards(const std::vector<Point>& a, const std::vector<Point>& b) {
        const double h0 = heading_of(a, true), h1 = heading_of(b, false), dx = b[0].x - a.back().x, dy = b[0].y - a.back().y;
        return js::hypot(dx, dy) > 1e-4 && js::cos(h1 - h0) > 0 && dx * js::cos(h0) + dy * js::sin(h0) < 0 && dx * js::cos(h1) + dy * js::sin(h1) < 0;
    }
    std::vector<const PairIn*> reverse_of(const PairIn& pair) {
        std::vector<const PairIn*> rows;
        for (const PairIn* row : at_.at(pair.node)) if (road(row->from) == road(pair.to) && road(row->to) == road(pair.from)) rows.push_back(row);
        return rows;
    }
    bool clear(const Folding& state, const PairIn& pair, const std::vector<const PairIn*>& reverse, double d) {
        const LineRef a = trimmed(state, pair, true, d), b = trimmed(state, pair, false, d);
        if (backwards(a->p, b->p)) return false;
        for (const PairIn* row : reverse) {
            const LineRef from = trimmed(state, *row, true, d), to = trimmed(state, *row, false, d);
            const Sweep& theirs = swept(0, *from, *to, CAR.length / 2, CAR);
            const Sweep& mine = swept(0, *a, *b, CAR.length / 2, CAR);
            for (const Pose& one : mine.boxes) if (hits(one, theirs, 0, CAR)) return false;
        }
        return true;
    }
    Folding open_folded_turns() {
        Folding state;
        for (const PairIn& pair : in_.pairs) {
            state.entered.insert(pair.to);
            if (road(pair.from) != road(pair.to)) state.turns.push_back(&pair);
        }
        for (const PairIn* pair : state.turns) {
            const auto reverse = reverse_of(*pair);
            if (clear(state, *pair, reverse, 0)) continue;
            std::vector<std::pair<int, bool>> ends; // lane, at its end; in the order they are first set
            const auto end_of = [&](int id, bool at_end) { if (std::find(ends.begin(), ends.end(), std::pair{id, at_end}) == ends.end()) ends.emplace_back(id, at_end); };
            const auto both = [&](const PairIn& row) {
                for (const int id : group_of(row.from)) end_of(id, true);
                for (const int id : group_of(row.to)) end_of(id, false);
            };
            both(*pair);
            for (const PairIn* row : reverse) both(*row);
            double most = -js::INF;
            for (const auto& [id, at_end] : ends) most = js::max(most, spare(state, id, pair->node));
            most = js::min(CAR.length, most);
            double d = CUT_STEP_M;
            while (d < most + CUT_STEP_M && !clear(state, *pair, reverse, d)) d = js::round((d + CUT_STEP_M) * 10) / 10;
            if (d >= most + CUT_STEP_M) continue;
            for (const auto& [id, at_end] : ends) {
                Lane& of = lane(id);
                cut(of, at_end, js::min(d, spare(state, id, pair->node), at_end ? left(of) : js::INF));
            }
        }
        return state;
    }
    void report_folded(const Folding& state) {
        Finding found{"junction_path_folded", {}, {}};
        for (const PairIn* pair : state.turns) {
            if (!clear(state, *pair, joined(pair->node) ? std::vector<const PairIn*>{} : reverse_of(*pair), 0)) found.rows.push_back(static_cast<int>(pair - in_.pairs.data()));
        }
        if (!found.rows.empty()) findings_.push_back(std::move(found));
    }

    // ---- widenTurns

    std::vector<const PairIn*> car_turns_;
    std::unordered_set<int> rings_;
    bool u_turns(const PairIn& pair) {
        return road(pair.from) == road(pair.to) || js::abs(turn(heading_of(lane(pair.from).centre(), true), heading_of(lane(pair.to).centre(), false))) > U_TURN_RAD;
    }
    double room(int id) {
        double least = TURN_CUT_M;
        for (const int other : group_of(id)) least = js::min(least, js::max(0, lane_length(lane(other).centre()) - CAR.length - 1e-6));
        return least;
    }
    double approach_room(int id) {
        if (lane(id).in->ruled) return 0;
        double least = room(id);
        for (const int other : group_of(id)) least = js::min(least, left(lane(other)));
        return least;
    }
    std::optional<std::array<double, 2>> least_cut(int geometry, const PairIn& pair, const std::array<double, 2>& most) {
        const auto &a = lane(pair.from).centre(), &b = lane(pair.to).centre();
        const std::vector<Point> reversed(b.rbegin(), b.rend());
        std::map<double, std::vector<Point>> starts, ends; // the same few cuts are tried in many combinations
        const auto opens = [&](double back, double on) {
            auto [end, new_end] = ends.try_emplace(back);
            if (new_end && !cut_end(a, back, end->second)) end->second = a;
            auto [start, new_start] = starts.try_emplace(on);
            if (new_start) {
                if (!cut_end(reversed, on, start->second)) start->second = reversed;
                std::reverse(start->second.begin(), start->second.end());
            }
            return !tried_tight(geometry, end->second, start->second);
        };
        const auto coarse = [](double longest) {
            std::vector<double> grid;
            const double count = std::ceil(longest / TURN_GRID_M);
            for (double i = 0; i < count; ++i) grid.push_back(i * TURN_GRID_M);
            grid.push_back(longest);
            return grid;
        };
        const auto worth = [&] {
            const auto ons = coarse(most[1]);
            for (const double back : coarse(most[0])) for (const double on : ons) if (opens(back, on)) return true;
            return false;
        };
        if (!worth()) return std::nullopt;
        for (double sum = TURN_STEP_M; sum <= most[0] + most[1] + TURN_STEP_M - 1e-9; sum += TURN_STEP_M) {
            for (double back = 0; back <= js::min(sum, most[0] + TURN_STEP_M - 1e-9); back += TURN_STEP_M) {
                const std::array<double, 2> cuts{js::min(back, most[0]), js::min(sum - back, most[1])};
                if (opens(cuts[0], cuts[1])) return cuts;
            }
        }
        return std::nullopt;
    }
    void widen_turns(int geometry) {
        car_turns_.clear();
        rings_.clear();
        for (const PairIn& pair : in_.pairs) {
            if (lane(pair.from).in->car && lane(pair.to).in->car) car_turns_.push_back(&pair);
            if (lane(pair.from).in->ring || lane(pair.to).in->ring) rings_.insert(pair.node);
        }
        bool moved = true;
        for (int round = 0; moved && round < 4; ++round) {
            moved = false;
            for (const PairIn* pair : car_turns_) {
                if (u_turns(*pair) || rings_.count(pair->node) || !tight(geometry, *lane(pair->from).lines[0], *lane(pair->to).lines[0])) continue;
                const auto found = least_cut(geometry, *pair, {approach_room(pair->from), room(pair->to)});
                if (!found) continue;
                if ((*found)[0] > 0) for (const int id : group_of(pair->from)) cut(lane(id), true, (*found)[0]);
                if ((*found)[1] > 0) for (const int id : group_of(pair->to)) cut(lane(id), false, (*found)[1]);
                moved = true;
            }
        }
    }
    void report_tight(int geometry) {
        Finding found{"junction_turn_below_design_vehicle", {}, {}};
        std::vector<const PairIn*> still;
        for (const PairIn* pair : car_turns_) if (tight(geometry, *lane(pair->from).lines[0], *lane(pair->to).lines[0])) still.push_back(pair);
        if (still.empty()) return;
        for (const PairIn* pair : still) {
            found.rows.push_back(static_cast<int>(pair - in_.pairs.data()));
            const char* why = "no_room";
            if (u_turns(*pair)) why = "u_turn";
            else if (rings_.count(pair->node)) why = "roundabout";
            else if (approach_room(pair->from) < room(pair->from) && least_cut(geometry, *pair, {room(pair->from), room(pair->to)})) why = "stop_line";
            else if (room(pair->from) < TURN_STEP_M && room(pair->to) < TURN_STEP_M) why = "short_lanes";
            found.reasons.emplace_back(why);
        }
        findings_.push_back(std::move(found));
    }

    // ---- riderEdges and clearStopPositions

    static bool zoned_to_its_end(const std::vector<Point>& line) {
        const Point& end = line.back();
        std::size_t first = line.size() - 1;
        const auto straight = [&] {
            const Point& q = line[first - 1];
            double along = js::hypot(end.x - q.x, end.y - q.y);
            if (along == 0) along = 1;
            for (std::size_t i = first; i + 1 < line.size(); ++i) {
                if (!(js::abs((end.x - q.x) * (line[i].y - q.y) - (end.y - q.y) * (line[i].x - q.x)) / along <= ZONE_STRAIGHT_M)) return false;
            }
            return true;
        };
        while (first > 0 && straight()) --first;
        return js::hypot(end.x - line[first].x, end.y - line[first].y) >= ZONE_RUN_M;
    }
    double rider_edge(Lane& of) {
        const auto& line = of.centre();
        const Point &p = line[line.size() - 2], &q = line.back();
        double along = js::hypot(q.x - p.x, q.y - p.y);
        if (along == 0) along = 1;
        const double rx = (q.y - p.y) / along, ry = -(q.x - p.x) / along, width = of.in->width;
        bool beside = false;
        for (const int id : group_of(of.number)) {
            const Point& end = lane(id).centre().back();
            if (id != of.number && js::hypot(end.x - q.x, end.y - q.y) < 2 * width && (end.x - q.x) * rx + (end.y - q.y) * ry > 0.5 * width) { beside = true; break; }
        }
        return js::max(0, of.in->motorcycle && !beside && zoned_to_its_end(line) ? width / 2 - RIDER_EDGE_M - RIDER.width / 2 : 0);
    }

    void clear_stop_positions() {
        const Body car = in_.standing;
        const int geometry = fitted_;
        std::vector<LineRef> original;
        std::vector<double> spare, edges;
        for (Lane& of : lanes_) {
            original.push_back(of.lines[0]);
            spare.push_back(left(of));
            edges.push_back(rider_edge(of));
        }
        const auto index = [](int id) { return static_cast<std::size_t>(id); };
        std::vector<std::vector<const PairIn*>> into(lanes_.size()), from(lanes_.size());
        using Key = std::pair<int, int>;
        std::vector<std::pair<Key, std::vector<int>>> approaches; // in the order of the pairs
        std::unordered_set<int> had;
        for (const PairIn& pair : in_.pairs) {
            into[index(pair.to)].push_back(&pair);
            from[index(pair.from)].push_back(&pair);
            if (!had.insert(pair.from).second) continue;
            const Key key = key_of(*lane(pair.from).in);
            auto row = std::find_if(approaches.begin(), approaches.end(), [&](const auto& one) { return one.first == key; });
            if (row == approaches.end()) row = approaches.insert(approaches.end(), {key, {}});
            row->second.push_back(pair.from);
        }
        const auto approach = [&](int id) { return key_of(*lane(id).in); };
        std::vector<std::pair<Key, double>> cuts; // in the order they are first set
        const auto cut_of = [&](const Key& key) { return std::find_if(cuts.begin(), cuts.end(), [&](const auto& one) { return one.first == key; }); };
        const auto swept_by = [&](const PairIn& pair) -> Sweep& { return swept(geometry, *lane(pair.from).lines[0], *lane(pair.to).lines[0], car.length, car); };
        const auto rider_of = [&](const PairIn& pair) -> const Sweep& {
            Sweep& sweep = swept_by(pair);
            if (!sweep.ridden) sweep.ridden = ridden(sweep, edges[index(pair.from)], car);
            return *sweep.ridden;
        };
        const auto standing = [&](int id, double cut) {
            std::vector<Point> trimmed;
            const std::vector<Point>& whole = original[index(id)]->p;
            const std::vector<Point>& line = cut_end(whole, cut, trimmed) ? trimmed : whole;
            std::vector<Pose> poses;
            for (const PairIn* pair : into[index(id)]) {
                const auto path = connector(geometry, *lane(pair->from).lines[0], *lane(pair->to).lines[0]);
                const Poser pose(lane(pair->from).centre(), &path, &line);
                poses.push_back(pose(pose.ends.back() - car.length / 2));
            }
            if (poses.empty()) {
                const Poser pose(line, nullptr, nullptr);
                poses.push_back(pose(pose.ends.back() - car.length / 2));
            }
            return poses;
        };
        using Pairs = std::vector<const PairIn*>;
        const auto meets = [&](const std::vector<Pose>& boxes, const Pairs& others, double room = 0) {
            for (const PairIn* pair : others) for (const Pose& stand : boxes) if (hits(stand, swept_by(*pair), room, car)) return true;
            return false;
        };
        const auto met = [&](const std::vector<Pose>& boxes, const Pairs& others, double room) {
            for (const PairIn* pair : others) if (edges[index(pair->from)] > 0) for (const Pose& stand : boxes) if (hits(stand, rider_of(*pair), room, car)) return true;
            return false;
        };
        const auto tenth = [](double cut) { return js::round((cut + CUT_STEP_M) * 10) / 10; };
        std::vector<int> unclear, unridden;
        bool moved = true;
        for (int round = 0; moved && round < 10; ++round) {
            moved = false;
            unclear.clear();
            unridden.clear();
            for (const auto& [key, ids] : approaches) {
                const auto before = cut_of(key);
                const double have = before == cuts.end() ? 0 : before->second;
                double room = js::INF;
                for (const int id : ids) room = js::min(room, js::min(cut_room(original[index(id)]->p, into[index(id)].empty()), spare[index(id)]));
                double want = have;
                for (const int id : ids) {
                    const Pairs& mine = from[index(id)];
                    const int node = mine[0]->node;
                    std::set<Key> exits, own{key};
                    for (const PairIn* pair : mine) exits.insert(approach(pair->to));
                    if (exits.size() <= 1) own.insert(exits.begin(), exits.end());
                    std::vector<int> nodes{node};
                    for (const PairIn* pair : mine) {
                        const Pairs& next = from[index(pair->to)];
                        if (!next.empty() && std::find(nodes.begin(), nodes.end(), next[0]->node) == nodes.end()) nodes.push_back(next[0]->node);
                    }
                    Pairs others;
                    for (const int next : nodes) for (const PairIn* pair : at_.at(next)) if (!own.count(approach(pair->from))) others.push_back(pair);
                    if (!meets(standing(id, have), others, STAND_CLEAR_M) && !met(standing(id, have), others, RIDER_ROOM_M)) continue;
                    const int start = lane(id).in->start_node;
                    std::set<Key> feeding;
                    for (const PairIn* pair : into[index(id)]) feeding.insert(approach(pair->from));
                    Pairs behind;
                    if (start != node) if (const auto found = at_.find(start); found != at_.end()) for (const PairIn* pair : found->second) {
                        if (pair->to != id && !feeding.count(approach(pair->from))) behind.push_back(pair);
                    }
                    const auto clear_at = [&](double spared) -> std::optional<double> {
                        double cut = have;
                        do cut = tenth(cut); while (cut <= room && meets(standing(id, cut), others, spared));
                        if (cut <= room && !meets(standing(id, cut), behind)) return cut;
                        return std::nullopt;
                    };
                    const bool near = meets(standing(id, have), others, STAND_CLEAR_M);
                    const std::optional<double> least = meets(standing(id, have), others) ? clear_at(0) : std::optional<double>(have);
                    const std::optional<double> spared = near ? clear_at(STAND_CLEAR_M) : std::optional<double>(have);
                    // without `least` the comparison there is with NaN: false
                    std::optional<double> cut = spared && least && *spared - *least <= STAND_CLEAR_COST_M + 1e-9 ? spared : least;
                    if (cut && met(standing(id, *cut), others, RIDER_ROOM_M)) {
                        double back = *cut;
                        do back = tenth(back); while (back <= room && (met(standing(id, back), others, RIDER_ROOM_M) || meets(standing(id, back), others)));
                        if (back <= room && !meets(standing(id, back), behind)) cut = back;
                        else unridden.push_back(id);
                    }
                    if (!cut) unclear.push_back(id);
                    else want = js::max(want, *cut);
                }
                if (want > have) {
                    const auto row = cut_of(key);
                    if (row == cuts.end()) cuts.emplace_back(key, want);
                    else row->second = want;
                    for (const int id : ids) lane(id).lines[0] = cut_line(original[index(id)], true, want);
                    moved = true;
                }
            }
        }
        if (!unclear.empty()) findings_.push_back({"stop_position_not_clear", unclear, {}});
        if (!unridden.empty()) findings_.push_back({"stop_position_not_clear_of_riders", unridden, {}});
        for (const auto& [key, metres] : cuts) for (const auto& row : approaches) if (row.first == key) for (const int id : row.second) {
            for (std::size_t side = 1; side < 3; ++side) if (lane(id).lines[side]) lane(id).lines[side] = cut_line(lane(id).lines[side], true, metres);
        }
    }
};

} // namespace

LaneEndsOut move_lane_ends(const LaneEndsIn& in) { return Passes(in).run(); }
std::function<JunctionPath(int, int)> connector(const LaneEndsIn& in) {
    return [passes = std::make_shared<Passes>(in)](int from, int to) { return passes->path(from, to); };
}

} // namespace junction::map
