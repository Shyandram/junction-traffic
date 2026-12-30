#include "world/moto_lateral.h"

#include "world/lane_change.h"
#include "world/scenario.h"

#include "yyjson.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <functional>
#include <initializer_list>
#include <limits>
#include <stdexcept>
#include <unordered_map>
#include <unordered_set>

namespace junction::world {
namespace {

constexpr double kInfinity = std::numeric_limits<double>::infinity();

// Defaults of a hand-written `filtering` block (scenario.cpp, parse_map: number_or(...) calls). Reused unchanged so a derived zone behaves like a
// hand-written one with no overrides (design section 4: no new constants for the zone itself).
constexpr double kReturnMargin = 4, kEdgeClearance = 0.1, kLateralClearance = 0.15, kLongitudinalClearance = 0.45,
    kMaxLateralSpeed = 0.8, kMaxFilterSpeed = 4, kLookahead = 9, kSpeedAdvantage = 0.5;

struct Poly {
    std::vector<Vec3> points;
    std::vector<double> station;  // cumulative 3D length, as make_segment() builds it (zero-length steps dropped)
    double length() const { return station.empty() ? 0.0 : station.back(); }
    bool usable() const { return points.size() >= 2 && length() > 0.0; }
};

Poly make_poly(const std::vector<Vec3>& centerline) {
    Poly poly;
    for (const auto& point : centerline) {
        if (poly.points.empty()) {
            poly.points.push_back(point);
            poly.station.push_back(0.0);
            continue;
        }
        const auto& last = poly.points.back();
        const double step = std::hypot(point[0] - last[0], point[1] - last[1], point[2] - last[2]);
        if (step == 0.0) continue;
        poly.points.push_back(point);
        poly.station.push_back(poly.station.back() + step);
    }
    return poly;
}

Vec3 point_at(const Poly& poly, double s) {
    if (s <= 0.0) return poly.points.front();
    if (s >= poly.length()) return poly.points.back();
    const auto upper = std::upper_bound(poly.station.begin(), poly.station.end(), s);
    const std::size_t index = static_cast<std::size_t>(upper - poly.station.begin());
    const std::size_t from = index - 1;
    const double span = poly.station[index] - poly.station[from];
    const double t = (s - poly.station[from]) / span;
    const auto& a = poly.points[from];
    const auto& b = poly.points[index];
    return {a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t};
}

struct Unit2 {
    double x = 0.0, y = 0.0;
};

Unit2 direction_xy(const Vec3& from, const Vec3& to) {
    const double length = std::hypot(to[0] - from[0], to[1] - from[1]);
    return length > 0.0 ? Unit2{(to[0] - from[0]) / length, (to[1] - from[1]) / length} : Unit2{};
}

struct Run {
    std::size_t first = 0, last = 0;  // vertex indices
    double start = 0.0, end = 0.0;    // stations
    Unit2 direction;
};

// Greedy split into maximal straight runs: [i, j] is straight when every inner vertex is within the horizontal tolerance of the chord and every
// vertex is within the height tolerance of the first one (design 3.2 step 1). The next run starts at the vertex where this one ended.
std::vector<Run> straight_runs(const Poly& poly, const MotoLateralTuning& tuning) {
    std::vector<Run> runs;
    const std::size_t count = poly.points.size();
    const auto straight = [&](std::size_t i, std::size_t j) {
        const auto& a = poly.points[i];
        const auto& b = poly.points[j];
        const double length = std::hypot(b[0] - a[0], b[1] - a[1]);
        if (length <= 0.0) return false;
        for (std::size_t k = i; k <= j; ++k) {
            if (std::abs(poly.points[k][2] - a[2]) > tuning.height_tolerance_m) return false;
            if (k == i || k == j) continue;
            const double across = ((b[0] - a[0]) * (poly.points[k][1] - a[1]) - (b[1] - a[1]) * (poly.points[k][0] - a[0])) / length;
            if (std::abs(across) > tuning.straight_tolerance_m) return false;
        }
        return true;
    };
    for (std::size_t i = 0; i + 1 < count;) {
        std::size_t j = i + 1;
        while (j + 1 < count && straight(i, j + 1)) ++j;
        if (straight(i, j)) runs.push_back(Run{i, j, poly.station[i], poly.station[j], direction_xy(poly.points[i], poly.points[j])});
        i = j;
    }
    return runs;
}

// The longest of the lane's runs (the first on ties), or nullptr.
const Run* longest_run(const std::vector<Run>& runs) {
    const Run* best = nullptr;
    for (const auto& run : runs) {
        if (!best || run.end - run.start > best->end - best->start + 1e-12) best = &run;
    }
    return best;
}

struct Box {
    double min_x = kInfinity, min_y = kInfinity, max_x = -kInfinity, max_y = -kInfinity;
    void add(double x, double y) {
        min_x = std::min(min_x, x);
        min_y = std::min(min_y, y);
        max_x = std::max(max_x, x);
        max_y = std::max(max_y, y);
    }
    bool near(const Box& other, double pad) const {
        return min_x - pad <= other.max_x && max_x + pad >= other.min_x && min_y - pad <= other.max_y && max_y + pad >= other.min_y;
    }
};

Box box_of(const Poly& poly) {
    Box box;
    for (const auto& point : poly.points) box.add(point[0], point[1]);
    return box;
}

struct Candidate {  // the lane's usable run: its longest straight run (lane-change zones do not cut it; design 11.2, D7 defers the lane change)
    double start = 0.0, end = 0.0;
    Unit2 direction;
};

struct SeamCandidate {
    std::size_t a = 0, b = 0;       // lane indices; a < b
    int side_of_b = 0;              // +1: lane b is on the left of lane a
    double start = 0.0, end = 0.0;
    double across_ab = 0.0, across_ba = 0.0;
    double error = 0.0;
};

double cross_xy(const Unit2& d, double x, double y) { return d.x * y - d.y * x; }

}  // namespace

std::pair<double, double> longest_straight_run(const std::vector<Vec3>& centerline, const MotoLateralTuning& tuning) {
    const Poly poly = make_poly(centerline);
    if (!poly.usable()) return {0.0, 0.0};
    const auto runs = straight_runs(poly, tuning);
    const Run* best = longest_run(runs);
    if (!best || best->end - best->start < tuning.min_run_m) return {0.0, 0.0};
    return {best->start, best->end};
}

std::vector<MotoLaneZones> derive_moto_zones(const std::vector<MotoLane>& lanes, MotoLateralReport* report, const MotoLateralTuning& tuning) {
    MotoLateralReport local;
    MotoLateralReport& tally = report ? *report : local;
    tally = MotoLateralReport{};
    tally.lanes = lanes.size();
    tally.derived = true;

    std::vector<Poly> polys;
    polys.reserve(lanes.size());
    std::vector<Box> boxes;
    boxes.reserve(lanes.size());
    for (const auto& lane : lanes) {
        polys.push_back(make_poly(lane.centerline));
        boxes.push_back(box_of(polys.back()));
    }

    // Usable run of every eligible lane: the longest straight run, at least min_run_m long.
    std::vector<Candidate> usable(lanes.size());
    std::vector<bool> has_usable(lanes.size(), false);
    for (std::size_t index = 0; index < lanes.size(); ++index) {
        const auto& lane = lanes[index];
        if (lane.allows_motorcycle) ++tally.lanes_motorcycle;
        if (!lane.allows_motorcycle || !lane.has_width || !(lane.width_m > 0.0) || !polys[index].usable()) continue;
        ++tally.lanes_motorcycle_width;
        const auto runs = straight_runs(polys[index], tuning);
        const Run* run = longest_run(runs);
        if (!run || run->end - run->start < tuning.min_run_m) continue;
        ++tally.lanes_straight;
        if (lane.excluded || lane.off) {
            ++tally.lanes_excluded;
            continue;
        }
        usable[index] = Candidate{run->start, run->end, run->direction};
        has_usable[index] = true;
        ++tally.lanes_usable;
    }

    // Seam candidates: every pair of usable lanes, matched at equal stations (the world maps a station of one lane onto the same station of the
    // other, so this is the geometry the existing seam code assumes; hand-written seams demand it to 1e-8, derived ones to the tuning tolerances).
    std::vector<SeamCandidate> seams;
    const double cos_parallel = std::cos(tuning.parallel_angle_rad);
    for (std::size_t a = 0; a < lanes.size(); ++a) {
        if (!has_usable[a]) continue;
        for (std::size_t b = a + 1; b < lanes.size(); ++b) {
            if (!has_usable[b] || !boxes[a].near(boxes[b], lanes[a].width_m + lanes[b].width_m + 2.0)) continue;
            const auto& ua = usable[a];
            const auto& ub = usable[b];
            if (ua.direction.x * ub.direction.x + ua.direction.y * ub.direction.y < cos_parallel) continue;
            const double lo = std::max(ua.start, ub.start), hi = std::min(ua.end, ub.end);
            if (hi - lo < tuning.min_run_m) continue;
            const double mean_width = (lanes[a].width_m + lanes[b].width_m) / 2;
            // Walk the shared stations and keep the longest stretch where the two lanes sit one mean width apart on the same side.
            struct Sample { bool pass; double across_ab, across_ba; };
            const auto sample = [&](double s) {
                const Vec3 pa = point_at(polys[a], s), pb = point_at(polys[b], s);
                const double dx = pb[0] - pa[0], dy = pb[1] - pa[1];
                const double along = ua.direction.x * dx + ua.direction.y * dy;
                const double across = cross_xy(ua.direction, dx, dy);
                const double back = cross_xy(ub.direction, -dx, -dy);
                const bool pass = std::abs(along) <= tuning.along_tolerance_m && std::abs(std::abs(across) - mean_width) <= tuning.spacing_tolerance_m &&
                    std::abs(pb[2] - pa[2]) <= tuning.seam_height_tolerance_m;
                return Sample{pass, across, back};
            };
            std::vector<double> stations;
            for (double s = lo; s < hi; s += tuning.sample_step_m) stations.push_back(s);
            stations.push_back(hi);
            double best_from = 0, best_to = 0;
            bool best_found = false;
            std::size_t run_begin = stations.size();
            int run_sign = 0;
            const auto close = [&](std::size_t end_index) {  // run covers stations[run_begin .. end_index - 1]
                if (run_begin < end_index && stations[end_index - 1] - stations[run_begin] >= tuning.min_run_m &&
                    (!best_found || stations[end_index - 1] - stations[run_begin] > best_to - best_from)) {
                    best_from = stations[run_begin];
                    best_to = stations[end_index - 1];
                    best_found = true;
                }
                run_begin = stations.size();
            };
            for (std::size_t k = 0; k < stations.size(); ++k) {
                const auto here = sample(stations[k]);
                const int sign = here.across_ab > 0 ? 1 : -1;
                if (!here.pass || (run_begin != stations.size() && sign != run_sign)) {
                    close(k);
                    if (!here.pass) continue;
                }
                if (run_begin == stations.size()) {
                    run_begin = k;
                    run_sign = sign;
                }
            }
            close(stations.size());
            if (!best_found) continue;
            // Measured spacing over the accepted stretch (the existing seam code also stores the measured value, not the mean width).
            double total_ab = 0, total_ba = 0, error = 0;
            std::size_t counted = 0;
            for (double s = best_from;; s += tuning.sample_step_m) {
                const double at = std::min(s, best_to);
                const auto here = sample(at);
                total_ab += here.across_ab;
                total_ba += here.across_ba;
                error += std::abs(std::abs(here.across_ab) - mean_width);
                ++counted;
                if (at >= best_to) break;
            }
            SeamCandidate candidate;
            candidate.a = a;
            candidate.b = b;
            candidate.start = best_from;
            candidate.end = best_to;
            candidate.across_ab = total_ab / static_cast<double>(counted);
            candidate.across_ba = total_ba / static_cast<double>(counted);
            candidate.side_of_b = candidate.across_ab > 0 ? 1 : -1;
            candidate.error = error / static_cast<double>(counted);
            seams.push_back(candidate);
        }
    }
    // Per lane and side, the candidate with the smallest spacing error (ties: the longer stretch, then package order); a seam needs both lanes to agree.
    constexpr std::size_t none = std::numeric_limits<std::size_t>::max();
    std::vector<std::array<std::size_t, 2>> best(lanes.size(), {none, none});  // [lane][0: right, 1: left]
    const auto better = [&](std::size_t candidate, std::size_t incumbent) {
        if (incumbent == none) return true;
        const auto& x = seams[candidate];
        const auto& y = seams[incumbent];
        if (std::abs(x.error - y.error) > 1e-12) return x.error < y.error;
        return x.end - x.start > y.end - y.start + 1e-12;
    };
    for (std::size_t index = 0; index < seams.size(); ++index) {
        const auto& seam = seams[index];
        const std::size_t a_slot = seam.side_of_b > 0 ? 1 : 0;  // lane a sees lane b on this side
        const std::size_t b_slot = 1 - a_slot;                  // lane b sees lane a on the other
        if (better(index, best[seam.a][a_slot])) best[seam.a][a_slot] = index;
        if (better(index, best[seam.b][b_slot])) best[seam.b][b_slot] = index;
    }
    std::vector<std::array<const SeamCandidate*, 2>> accepted(lanes.size(), {nullptr, nullptr});
    for (std::size_t index = 0; index < seams.size(); ++index) {
        const auto& seam = seams[index];
        const std::size_t a_slot = seam.side_of_b > 0 ? 1 : 0;
        const std::size_t b_slot = 1 - a_slot;
        if (best[seam.a][a_slot] == index && best[seam.b][b_slot] == index) {
            accepted[seam.a][a_slot] = &seam;
            accepted[seam.b][b_slot] = &seam;
            ++tally.seam_pairs;
        }
    }

    // Right edge: only where no same-direction lane sits beside on the right (any lane counts as a neighbour, whatever it allows).
    const double cos_neighbour = std::cos(tuning.neighbour_angle_rad);
    const auto right_edge = [&](std::size_t index) -> std::pair<double, double> {
        const auto& lane = lanes[index];
        const auto& use = usable[index];
        const Poly& poly = polys[index];
        std::vector<std::size_t> near;
        Box run_box;
        for (double s = use.start; s <= use.end; s += tuning.sample_step_m) {
            const Vec3 p = point_at(poly, s);
            run_box.add(p[0], p[1]);
        }
        for (std::size_t other = 0; other < lanes.size(); ++other) {
            if (other != index && polys[other].usable() && run_box.near(boxes[other], lane.width_m + 6.0)) near.push_back(other);
        }
        std::vector<double> stations;
        for (double s = use.start; s < use.end; s += tuning.sample_step_m) stations.push_back(s);
        stations.push_back(use.end);
        std::pair<double, double> best_piece{0.0, 0.0};
        std::size_t begin = stations.size();
        const auto close = [&](std::size_t end_index) {
            if (begin < end_index && stations[end_index - 1] - stations[begin] >= tuning.min_run_m &&
                stations[end_index - 1] - stations[begin] > best_piece.second - best_piece.first) {
                best_piece = {stations[begin], stations[end_index - 1]};
            }
            begin = stations.size();
        };
        for (std::size_t k = 0; k < stations.size(); ++k) {
            const Vec3 p = point_at(poly, stations[k]);
            bool neighbour = false;
            for (const std::size_t other : near) {
                const double other_width = lanes[other].has_width && lanes[other].width_m > 0 ? lanes[other].width_m : lane.width_m;
                const double lower = 0.5 * lane.width_m, upper = (lane.width_m + other_width) / 2 + tuning.neighbour_slack_m;
                const auto& op = polys[other].points;
                for (std::size_t seg = 0; seg + 1 < op.size() && !neighbour; ++seg) {
                    const double sx = op[seg + 1][0] - op[seg][0], sy = op[seg + 1][1] - op[seg][1];
                    const double seg_len2 = sx * sx + sy * sy;
                    if (seg_len2 <= 0.0) continue;
                    const double t = ((p[0] - op[seg][0]) * sx + (p[1] - op[seg][1]) * sy) / seg_len2;
                    if (t < 0.0 || t > 1.0) continue;
                    const double qx = op[seg][0] + sx * t, qy = op[seg][1] + sy * t, qz = op[seg][2] + (op[seg + 1][2] - op[seg][2]) * t;
                    const double lateral = cross_xy(use.direction, qx - p[0], qy - p[1]);
                    const double seg_len = std::sqrt(seg_len2);
                    const double dot = (sx * use.direction.x + sy * use.direction.y) / seg_len;
                    if (lateral < 0 && -lateral >= lower && -lateral <= upper && dot >= cos_neighbour &&
                        std::abs(qz - p[2]) <= 1.0) neighbour = true;
                }
                if (neighbour) break;
            }
            if (neighbour) close(k);
            else if (begin == stations.size()) begin = k;
        }
        close(stations.size());
        return best_piece;
    };

    std::vector<MotoLaneZones> result;
    for (std::size_t index = 0; index < lanes.size(); ++index) {
        if (!has_usable[index]) continue;
        const auto& lane = lanes[index];
        const double length = polys[index].length();
        const auto make = [&](int side, double start, double end, const SeamCandidate* seam, double across, std::size_t partner) {
            MotoZone zone;
            zone.side = side;
            zone.start = start;
            zone.end = end;
            zone.lane_width = lane.width_m;
            zone.open_end = lane.ends_at_junction && end >= length - tuning.open_end_distance_m;
            zone.ends_route = lane.ends_route && end >= length - tuning.open_end_distance_m;
            if (seam) {
                zone.seam_lane = lanes[partner].id;
                zone.across = across;
                zone.adjacent_width = lanes[partner].width_m;
            }
            return zone;
        };
        MotoLaneZones entry;
        entry.lane_id = lane.id;
        if (const auto* seam = accepted[index][0]) {  // right seam
            const bool is_a = seam->a == index;
            entry.zones.push_back(make(-1, seam->start, seam->end, seam, is_a ? seam->across_ab : seam->across_ba, is_a ? seam->b : seam->a));
        }
        if (const auto* seam = accepted[index][1]) {  // left seam
            const bool is_a = seam->a == index;
            entry.zones.push_back(make(1, seam->start, seam->end, seam, is_a ? seam->across_ab : seam->across_ba, is_a ? seam->b : seam->a));
        }
        if (!accepted[index][0]) {  // right edge
            const auto piece = right_edge(index);
            if (piece.second - piece.first >= tuning.min_run_m) {
                entry.zones.push_back(make(-1, piece.first, piece.second, nullptr, 0.0, 0));
                ++tally.edge_zones;
            }
        }
        if (entry.zones.empty()) continue;
        ++tally.lanes_zoned;
        for (const auto& zone : entry.zones) tally.zone_length_m += zone.end - zone.start;
        result.push_back(std::move(entry));
    }
    return result;
}

std::vector<MotoBeside> moto_beside_lanes(const std::vector<MotoLane>& lanes, const MotoLateralTuning& tuning) {
    std::vector<MotoBeside> found;
    std::vector<Poly> polys;
    std::vector<Box> boxes(lanes.size());
    polys.reserve(lanes.size());
    for (std::size_t index = 0; index < lanes.size(); ++index) {
        polys.push_back(make_poly(lanes[index].centerline));
        for (const auto& p : polys.back().points) boxes[index].add(p[0], p[1]);
    }
    const double cos_parallel = std::cos(tuning.parallel_angle_rad);
    const auto direction = [](const Poly& poly) {
        const Vec3 from = poly.points.front(), to = poly.points.back();
        const double x = to[0] - from[0], y = to[1] - from[1], n = std::hypot(x, y);
        return n > 0 ? Unit2{x / n, y / n} : Unit2{0.0, 0.0};
    };
    for (std::size_t a = 0; a < lanes.size(); ++a) {
        const auto& first = lanes[a];
        if (!first.allows_motorcycle || !first.has_width || !(first.width_m > 0.0) || !polys[a].usable()) continue;
        for (std::size_t b = a + 1; b < lanes.size(); ++b) {
            const auto& second = lanes[b];
            if (!second.allows_motorcycle || !second.has_width || !(second.width_m > 0.0) || !polys[b].usable() ||
                !boxes[a].near(boxes[b], first.width_m + second.width_m + 2.0)) continue;
            const Unit2 u = direction(polys[a]), v = direction(polys[b]);
            if (u.x * v.x + u.y * v.y < cos_parallel) continue;
            const double length = std::min(polys[a].length(), polys[b].length());
            const double mean_width = (first.width_m + second.width_m) / 2;
            double across = 0.0;
            bool beside = true;
            for (double s = 0.0; beside; s += tuning.sample_step_m) {
                const double at = std::min(s, length);
                const Vec3 pa = point_at(polys[a], at), pb = point_at(polys[b], at);
                const double dx = pb[0] - pa[0], dy = pb[1] - pa[1];
                const double side = cross_xy(u, dx, dy);
                beside = std::abs(u.x * dx + u.y * dy) <= tuning.along_tolerance_m &&
                    std::abs(std::abs(side) - mean_width) <= tuning.spacing_tolerance_m &&
                    std::abs(pb[2] - pa[2]) <= tuning.seam_height_tolerance_m;
                across = side;
                if (at >= length) break;
            }
            if (!beside) continue;
            found.push_back({first.id, second.id, across});
            found.push_back({second.id, first.id, cross_xy(v, -(point_at(polys[b], 0.0)[0] - point_at(polys[a], 0.0)[0]),
                -(point_at(polys[b], 0.0)[1] - point_at(polys[a], 0.0)[1]))});
        }
    }
    return found;
}

bool return_blocked(const OccupancyIntervalInfo* rows, std::size_t count, const std::string& self, const ReturnProbe& probe,
    const std::function<double(double, double, double)>& stopping) {
    constexpr double tolerance = 1e-8;
    const auto overlap = [&](const OccupancyIntervalInfo& row, double min, double max) {
        return !std::isfinite(row.min_lateral) || !std::isfinite(row.max_lateral) ||
            (row.min_lateral - probe.clearance < max - tolerance && row.max_lateral + probe.clearance > min + tolerance);
    };
    return std::any_of(rows, rows + count, [&](const OccupancyIntervalInfo& row) {
        if (row.id == self || overlap(row, probe.old_offset - probe.half_width, probe.old_offset + probe.half_width) ||
            !overlap(row, probe.next_offset - probe.half_width, probe.next_offset + probe.half_width)) return false;
        if (probe.abreast && row.from < probe.front && row.until > probe.rear) return true;
        if (row.from >= probe.front) return row.from - probe.front < stopping(probe.own_gap, probe.own_speed, probe.own_braking) - tolerance;
        return row.braking_mps2 > 0 && row.until <= probe.rear && row.speed_mps > kStandingSpeed &&
            probe.rear - row.until < row.gap_m + row.speed_mps * row.speed_mps / (2 * row.braking_mps2) - tolerance;
    });
}

FilteringInput ease_zone() noexcept {
    FilteringInput zone{};
    zone.start = -kInfinity;
    zone.end = kInfinity;
    zone.edge_clearance = kEdgeClearance;
    zone.lateral_clearance = kLateralClearance;
    zone.longitudinal_clearance = kLongitudinalClearance;
    zone.max_lateral_speed = kMaxLateralSpeed;
    zone.max_speed = kMaxFilterSpeed;
    zone.lookahead = kLookahead;
    zone.speed_advantage = kSpeedAdvantage;
    zone.derived = true;
    zone.open_end = true;
    return zone;
}

namespace {

std::string string_or_empty(yyjson_val* object, const char* key) {
    yyjson_val* value = yyjson_obj_get(object, key);
    return value && yyjson_is_str(value) ? std::string(yyjson_get_str(value), yyjson_get_len(value)) : std::string{};
}

void mark_ids(yyjson_val* array, std::unordered_set<std::string>& out) {
    if (!array || !yyjson_is_arr(array)) return;
    std::size_t i, n;
    yyjson_val* item;
    yyjson_arr_foreach(array, i, n, item) {
        if (yyjson_is_str(item)) out.emplace(yyjson_get_str(item), yyjson_get_len(item));
    }
}

void each_row(yyjson_val* array, const std::function<void(yyjson_val*)>& visit) {
    if (!array || !yyjson_is_arr(array)) return;
    std::size_t i, n;
    yyjson_val* row;
    yyjson_arr_foreach(array, i, n, row) {
        if (yyjson_is_obj(row)) visit(row);
    }
}

}  // namespace

void apply_moto_lateral(Scenario& scenario) {
    yyjson_val* manifest = yyjson_doc_get_root(scenario.manifest_doc.get());
    yyjson_val* closed_loop = yyjson_obj_get(manifest, "closed_loop");
    MotoLateralMode mode = MotoLateralMode::Default;
    if (yyjson_val* value = yyjson_obj_get(closed_loop, "motorcycle_lateral"); value && !yyjson_is_null(value)) {
        const std::string text = yyjson_is_str(value) ? std::string(yyjson_get_str(value), yyjson_get_len(value)) : std::string{};
        if (text == "default") mode = MotoLateralMode::Default;
        else if (text == "off") mode = MotoLateralMode::Off;
        else if (text == "on") mode = MotoLateralMode::On;
        else throw std::runtime_error("closed_loop.motorcycle_lateral must be default, off or on");
    }
    scenario.moto_lateral = mode;

    yyjson_val* map = yyjson_doc_get_root(scenario.map_doc.get());
    yyjson_val* lanes_array = yyjson_obj_get(map, "lanes");
    // The lane key is checked in every mode so a misspelt value never passes silently.
    std::unordered_set<std::string> lanes_off;
    each_row(lanes_array, [&](yyjson_val* row) {
        yyjson_val* value = yyjson_obj_get(row, "motorcycle_lateral");
        if (!value || yyjson_is_null(value)) return;
        const std::string text = yyjson_is_str(value) ? std::string(yyjson_get_str(value), yyjson_get_len(value)) : std::string{};
        if (text == "off") lanes_off.insert(string_or_empty(row, "id"));
        else if (text != "default") throw std::runtime_error("lane motorcycle_lateral must be default or off: " + string_or_empty(row, "id"));
    });

    const bool demand = std::any_of(scenario.requests.begin(), scenario.requests.end(), [](const auto& request) { return request.type == "motorcycle"; });
    if (mode == MotoLateralMode::Off || (mode == MotoLateralMode::Default && !demand)) return;

    // Whole-lane exclusions (design 3.2 step 4).
    std::unordered_set<std::string> excluded;
    for (const auto& [id, settings] : scenario.lane_filtering) excluded.insert(id);  // hand-written zones win, as does their seam partner
    for (const auto& [id, passage] : scenario.emergency_passages) {
        excluded.insert(id);
        if (!passage.adjacent.empty()) excluded.insert(passage.adjacent);
    }
    for (const auto& refuge : scenario.refuges) { excluded.insert(refuge.entry); excluded.insert(refuge.lane); }
    for (const auto& area : scenario.waiting_areas) {
        for (const auto* lane : {&area.approach_lane, &area.holding_lane, &area.queue_choice_lane}) {
            if (!lane->empty()) excluded.insert(*lane);
        }
    }
    for (const auto& facility : scenario.parking_facilities) { excluded.insert(facility.entry); excluded.insert(facility.exit); }
    for (const auto& closure : scenario.lane_closures) excluded.insert(closure.lane);
    for (const auto& [id, stop] : scenario.transit_stops) excluded.insert(stop.lane);
    each_row(yyjson_obj_get(map, "roadside_stops"), [&](yyjson_val* row) { excluded.insert(string_or_empty(row, "lane_id")); });
    each_row(yyjson_obj_get(map, "merge_zones"), [&](yyjson_val* row) {
        excluded.insert(string_or_empty(row, "target_lane_id"));
        mark_ids(yyjson_obj_get(row, "approach_lane_ids"), excluded);
    });
    // Single-lane sections are written over two junction movements; the lanes those movements join are left alone.
    std::unordered_set<std::string> single_movements;
    each_row(yyjson_obj_get(map, "single_lane_sections"), [&](yyjson_val* row) { mark_ids(yyjson_obj_get(row, "movement_ids"), single_movements); });
    std::unordered_set<std::string> movement_pairs;  // "incoming\0outgoing" of every movement
    each_row(yyjson_obj_get(map, "movements"), [&](yyjson_val* row) {
        const auto incoming = string_or_empty(row, "incoming_lane_id"), outgoing = string_or_empty(row, "outgoing_lane_id");
        movement_pairs.insert(incoming + '\0' + outgoing);
        if (single_movements.count(string_or_empty(row, "id"))) { excluded.insert(incoming); excluded.insert(outgoing); }
    });
    std::vector<MotoLane> lanes;
    each_row(lanes_array, [&](yyjson_val* row) {
        MotoLane lane;
        lane.id = string_or_empty(row, "id");
        yyjson_val* points = yyjson_obj_get(row, "centerline_m");
        std::size_t i, n;
        yyjson_val* point;
        yyjson_arr_foreach(points, i, n, point) {
            lane.centerline.push_back({yyjson_get_num(yyjson_arr_get(point, 0)), yyjson_get_num(yyjson_arr_get(point, 1)),
                yyjson_get_num(yyjson_arr_get(point, 2))});
        }
        if (yyjson_val* width = yyjson_obj_get(row, "width_m"); width && yyjson_is_num(width)) {
            lane.has_width = true;
            lane.width_m = yyjson_get_num(width);
        }
        std::unordered_set<std::string> types;
        mark_ids(yyjson_obj_get(row, "allowed_types"), types);
        lane.allows_motorcycle = types.count("motorcycle") > 0;
        yyjson_val* junction = yyjson_obj_get(row, "source_junction");  // roundabout and circular ring lanes are never derived
        lane.excluded = excluded.count(lane.id) > 0 || (junction && !yyjson_is_null(junction));
        lane.off = lanes_off.count(lane.id) > 0;
        std::unordered_set<std::string> successors;
        mark_ids(yyjson_obj_get(row, "successors"), successors);
        lane.ends_route = successors.empty();
        lane.ends_at_junction = !successors.empty() && std::all_of(successors.begin(), successors.end(),
            [&](const std::string& next) { return movement_pairs.count(lane.id + '\0' + next) > 0; });
        lanes.push_back(std::move(lane));
    });

    const auto zones = derive_moto_zones(lanes, &scenario.moto_report);
    for (const auto& pair : moto_beside_lanes(lanes)) {
        if (scenario.lane_filtering.count(pair.lane) || scenario.lane_filtering.count(pair.other)) continue;  // hand-written zones win
        const auto width = std::find_if(lanes.begin(), lanes.end(), [&](const MotoLane& lane) { return lane.id == pair.other; });
        scenario.moto_beside[pair.lane].push_back({pair.other, scenario.network.build_route({pair.other}), -pair.across, width->width_m});
    }
    const auto settings_of = [&](const MotoZone& zone) {
        FilteringInput settings{};
        settings.lane_width = zone.lane_width;
        settings.side = zone.side;
        settings.start = zone.start;
        settings.end = zone.ends_route ? kInfinity : zone.end;  // T2: a rider with an offset simply leaves at the end of a route
        settings.return_margin = kReturnMargin;
        settings.edge_clearance = kEdgeClearance;
        settings.lateral_clearance = kLateralClearance;
        settings.longitudinal_clearance = kLongitudinalClearance;
        settings.max_lateral_speed = kMaxLateralSpeed;
        settings.max_speed = kMaxFilterSpeed;
        settings.lookahead = kLookahead;
        settings.speed_advantage = kSpeedAdvantage;
        settings.derived = true;
        settings.open_end = zone.open_end;
        settings.leader_mask = leader_any_vehicle;
        return settings;
    };
    for (const auto& entry : zones) {
        for (std::size_t slot = 0; slot < entry.zones.size() && slot < 2; ++slot) {
            const auto& zone = entry.zones[slot];
            auto& filtering = slot == 0 ? scenario.lane_filtering : scenario.lane_filtering_second;
            filtering.emplace(entry.lane_id, settings_of(zone));
            if (zone.seam_lane.empty()) continue;
            auto& seams = slot == 0 ? scenario.seam_filtering : scenario.seam_filtering_second;
            seams.emplace(entry.lane_id, SeamFilteringZone{zone.seam_lane, scenario.network.build_route({zone.seam_lane}), -zone.across,
                zone.adjacent_width});
        }
    }
}

}  // namespace junction::world
