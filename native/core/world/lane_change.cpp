#include "world/lane_change.h"
#include "world/engine_streams.h"
#include "world/freeway_gap_seek.h"
#include "world/freeway.h"
#include "world/merge_guard.h"
#include "world/world.h"

#include "yyjson.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <optional>
#include <queue>
#include <set>
#include <stdexcept>
#include <unordered_set>

namespace junction::world {
namespace {

constexpr double kPi = 3.14159265358979323846;
constexpr double kEps = 1e-7;
constexpr double kIntentSeconds = 8.0;
constexpr double kSpeedDecaySeconds = 5.0;
constexpr double kGapSeconds = 1.0;
constexpr double kCooldownSeconds = 3.0;
constexpr std::size_t kSpeedEnvelopeSections = 16;
constexpr double kCurvedEnvelopeMarginM = 0.75;
constexpr double kRequiredHoldMarginM = 0.1;
constexpr std::size_t kMaxRequiredTransfers = 4;
constexpr double kQueueLeaderMaxSpeedMps = 2.0;
constexpr double kQueueLookaheadSeconds = 5.0;

constexpr double kPathMarginM = 2.75;
constexpr double kVerticalClearanceM = 4.0;
constexpr double kLocalDistanceM = 10.0;
constexpr double kEndpointAllowanceM = 0.75;
const double kMaxHeadingDiff = std::cos(8.0 * kPi / 180.0);
const double kCompactYawSlope = std::tan(kPi / 6.0);
constexpr double kQuinticMaxSlope = 1.875;

double dot3(const Vec3& a, const Vec3& b) noexcept {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

Vec3 minus3(const Vec3& a, const Vec3& b) noexcept {
    return {a[0] - b[0], a[1] - b[1], a[2] - b[2]};
}

Vec3 divided3(const Vec3& v, double d) noexcept {
    return {v[0] / d, v[1] / d, v[2] / d};
}

double norm3(const Vec3& v) noexcept {
    return std::hypot(v[0], v[1], v[2]);
}

double quintic(double p) noexcept {
    return p * p * p * (10.0 + p * (-15.0 + 6.0 * p));
}

double quintic_rate(double p) noexcept {
    const double q = 1.0 - p;
    return 30.0 * p * p * q * q;
}

double progress_for_lateral_fraction(double fraction) noexcept {
    double left = 0.0;
    double right = 1.0;
    for (int i = 0; i < 48; ++i) {
        const double mid = (left + right) * 0.5;
        if (quintic(mid) < fraction) left = mid;
        else right = mid;
    }
    return (left + right) * 0.5;
}

}  // namespace

namespace detail {

std::array<uint8_t, 32> sha256_bytes(const uint8_t* data, std::size_t len) noexcept {
    static constexpr uint32_t kK[64] = {
        0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
        0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
        0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
        0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
        0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
        0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
        0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
        0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u,
    };
    uint32_t h[8] = {
        0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au,
        0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u,
    };
    const auto rotr = [](uint32_t x, uint32_t n) noexcept { return (x >> n) | (x << (32u - n)); };
    const uint64_t bit_len = static_cast<uint64_t>(len) * 8ULL;
    const std::size_t padded_len = ((len + 9u + 63u) / 64u) * 64u;
    std::vector<uint8_t> buf(padded_len, 0u);
    if (len > 0) std::memcpy(buf.data(), data, len);
    buf[len] = 0x80u;
    for (int i = 0; i < 8; ++i) {
        buf[padded_len - 1 - static_cast<std::size_t>(i)] = static_cast<uint8_t>((bit_len >> (i * 8)) & 0xFFu);
    }

    for (std::size_t off = 0; off < padded_len; off += 64u) {
        uint32_t w[64]{};
        for (std::size_t i = 0; i < 16u; ++i) {
            const std::size_t p = off + i * 4u;
            w[i] = (uint32_t(buf[p]) << 24) | (uint32_t(buf[p + 1]) << 16) |
                   (uint32_t(buf[p + 2]) << 8) | uint32_t(buf[p + 3]);
        }
        for (std::size_t i = 16u; i < 64u; ++i) {
            const uint32_t s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
            const uint32_t s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16] + s0 + w[i - 7] + s1;
        }
        uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
        for (std::size_t i = 0; i < 64u; ++i) {
            const uint32_t S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            const uint32_t ch = (e & f) ^ ((~e) & g);
            const uint32_t temp1 = hh + S1 + ch + kK[i] + w[i];
            const uint32_t S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            const uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
            const uint32_t temp2 = S0 + maj;
            hh = g; g = f; f = e; e = d + temp1;
            d = c; c = b; b = a; a = temp1 + temp2;
        }
        h[0] += a; h[1] += b; h[2] += c; h[3] += d;
        h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
    }

    std::array<uint8_t, 32> out{};
    for (std::size_t i = 0; i < 8u; ++i) {
        out[i * 4 + 0] = static_cast<uint8_t>((h[i] >> 24) & 0xFFu);
        out[i * 4 + 1] = static_cast<uint8_t>((h[i] >> 16) & 0xFFu);
        out[i * 4 + 2] = static_cast<uint8_t>((h[i] >> 8) & 0xFFu);
        out[i * 4 + 3] = static_cast<uint8_t>(h[i] & 0xFFu);
    }
    return out;
}

}  // namespace detail

namespace {

bool willing_to_cross(const std::string& agent_id, const CompiledLaneChangeZone& zone) {
    if (!zone.has_crossing || zone.crossing.willingness_probability == 1.0) return true;
    if (zone.crossing.willingness_probability == 0.0) return false;
    if (!zone.crossing.legacy_key) {
        return engine_uniform(zone.crossing.seed, "engine.corridor.no_crossing_line", agent_id,
            {EventKeyPart::of_text(zone.id)}) < zone.crossing.willingness_probability;
    }
    yyjson_mut_doc* doc = yyjson_mut_doc_new(nullptr);
    yyjson_mut_val* arr = yyjson_mut_arr(doc);
    yyjson_mut_doc_set_root(doc, arr);
    yyjson_mut_arr_add_sint(doc, arr, zone.crossing.seed);
    yyjson_mut_arr_add_strcpy(doc, arr, zone.id.c_str());
    yyjson_mut_arr_add_strcpy(doc, arr, agent_id.c_str());
    std::size_t json_len = 0;
    char* json = yyjson_mut_write_opts(doc, YYJSON_WRITE_NOFLAG, nullptr, &json_len, nullptr);
    yyjson_mut_doc_free(doc);
    if (!json) {
        throw std::runtime_error("Failed to serialize prohibited crossing key");
    }
    const auto digest = detail::sha256_bytes(reinterpret_cast<const uint8_t*>(json), json_len);
    std::free(json);
    const uint64_t val =
        (uint64_t(digest[0]) << 40) | (uint64_t(digest[1]) << 32) | (uint64_t(digest[2]) << 24) |
        (uint64_t(digest[3]) << 16) | (uint64_t(digest[4]) << 8) | uint64_t(digest[5]);
    const double draw = static_cast<double>(val) / 281474976710656.0;
    return draw < zone.crossing.willingness_probability;
}

struct GeometryPath {
    std::string id;
    std::vector<Vec3> points;
};

struct IntervalPart {
    std::string lane;
    double start = 0.0;
    double end = 0.0;
    Route route;
};

// The spans of a route in its own stations: one segment for a lane, several where a zone runs on over more than one.
std::vector<Span> route_spans(const Route& route) {
    std::vector<Span> spans;
    for (const auto& part : route.parts) {
        for (Span span : part.segment->spans) {
            span.offset += part.offset;
            span.end += part.offset;
            spans.push_back(span);
        }
    }
    return spans;
}

bool intersects_interior(const Vec3& a, const Vec3& b, const std::array<std::array<double, 2>, 3>& limits) noexcept {
    double first = 0.0;
    double last = 1.0;
    for (std::size_t i = 0; i < 3; ++i) {
        const double min_v = limits[i][0];
        const double max_v = limits[i][1];
        const double change = b[i] - a[i];
        if (std::abs(change) <= kEps) {
            if (a[i] <= min_v + kEps || a[i] >= max_v - kEps) return false;
            continue;
        }
        const double t0 = (min_v - a[i]) / change;
        const double t1 = (max_v - a[i]) / change;
        first = std::max(first, std::min(t0, t1));
        last = std::min(last, std::max(t0, t1));
        if (last - first <= kEps) return false;
    }
    return true;
}

template <typename ProjectFn>
bool intersects_path(
    const std::vector<Vec3>& points,
    ProjectFn&& project,
    const std::array<std::array<double, 2>, 3>& limits) {
    if (points.size() < 2) return false;
    Vec3 prev = project(points[0]);
    for (std::size_t i = 1; i < points.size(); ++i) {
        const Vec3 next = project(points[i]);
        if (intersects_interior(prev, next, limits)) return true;
        prev = next;
    }
    return false;
}

Vec3 position_at(const Route& route, double station) {
    return pose_at(route, station, 0.0).position_m;
}

std::vector<Vec3> line_slice(const IntervalPart& part, double start, double end) {
    if (end <= start + kEps) return {};
    std::vector<Vec3> pts;
    pts.push_back(position_at(part.route, start));
    for (const auto& span : route_spans(part.route)) {
        if (span.offset > start && span.offset < end) {
            pts.push_back(span.start);
        }
    }
    pts.push_back(position_at(part.route, end));
    return pts;
}

struct OwnSlice {
    const IntervalPart* part;
    double start;
    double end;
};

void validate_clear_paths(
    const std::vector<GeometryPath>& other_paths,
    const std::vector<OwnSlice>& own,
    const Vec3& origin,
    const Vec3& axis,
    const Vec3& normal,
    const std::array<std::array<double, 2>, 3>& bounds,
    const std::string& id) {
    auto project = [&](const Vec3& point) -> Vec3 {
        const Vec3 offset = minus3(point, origin);
        const double forward = dot3(offset, axis);
        return {forward, dot3(offset, normal), offset[2] - forward * axis[2]};
    };
    std::vector<GeometryPath> paths = other_paths;
    for (const auto& entry : own) {
        auto before = line_slice(*entry.part, 0.0, std::max(0.0, entry.start));
        auto after = line_slice(*entry.part, std::min(entry.part->route.length, entry.end), entry.part->route.length);
        if (!before.empty()) paths.push_back(GeometryPath{entry.part->lane, std::move(before)});
        if (!after.empty()) paths.push_back(GeometryPath{entry.part->lane, std::move(after)});
    }
    for (const auto& path : paths) {
        if (intersects_path(path.points, project, bounds)) {
            throw std::runtime_error(path.id + " crosses lane-change interval: " + id);
        }
    }
}

IntervalPart make_interval_part(
    const std::string& lane,
    const std::array<double, 2>& bounds,
    const LaneNetwork& network,
    const std::string& id,
    const std::vector<std::string>& then = {}) {
    std::vector<std::string> lanes{lane};
    lanes.insert(lanes.end(), then.begin(), then.end());
    Route route = network.build_route(lanes);
    if (!std::isfinite(bounds[0]) || !std::isfinite(bounds[1]) ||
        bounds[0] < 0.0 || bounds[0] >= bounds[1] || bounds[1] > route.length) {
        throw std::runtime_error("Invalid lane-change interval: " + id);
    }
    return IntervalPart{lane, bounds[0], bounds[1], std::move(route)};
}

struct StraightAxis {
    Vec3 origin;
    Vec3 axis;
};

StraightAxis straight_axis(const IntervalPart& part, const std::string& id) {
    const Vec3 origin = position_at(part.route, part.start);
    const Vec3 axis = divided3(minus3(position_at(part.route, part.end), origin), part.end - part.start);
    if (std::abs(norm3(axis) - 1.0) > kEps || std::abs(axis[2]) > 0.15) {
        throw std::runtime_error("Expected straight aligned lane-change geometry: " + id);
    }
    for (const auto& span : route_spans(part.route)) {
        // v0.4 T10a: a window end within kEps of a vertex is that vertex (a 2500 m template puts it at 429.99999999999994, not 430).
        if (span.end <= part.start + kEps || span.offset >= part.end - kEps) continue;
        for (std::size_t i = 0; i < 3; ++i) {
            if (std::abs(span.direction[i] - axis[i]) > kEps) {
                throw std::runtime_error("Expected straight aligned lane-change geometry: " + id);
            }
        }
    }
    return {origin, axis};
}

void compile_straight(
    const IntervalPart& source,
    const IntervalPart& target,
    const std::vector<GeometryPath>& paths,
    bool compact,
    CompiledLaneChangeZone& zone) {
    const StraightAxis from = straight_axis(source, zone.id);
    const StraightAxis to = straight_axis(target, zone.id);
    const double shift = target.start - source.start;
    const Vec3 lateral = minus3(to.origin, from.origin);
    const double width = norm3(lateral);
    bool same_axis = true;
    for (std::size_t i = 0; i < 3; ++i) {
        if (std::abs(from.axis[i] - to.axis[i]) > kEps) same_axis = false;
    }
    if (std::abs(source.end + shift - target.end) > kEps || !same_axis ||
        std::abs(lateral[2]) > kEps || std::abs(dot3(lateral, from.axis)) > kEps ||
        width < 3.0 || width > 5.0) {
        throw std::runtime_error("Expected aligned adjacent lane-change intervals: " + zone.id);
    }
    std::vector<OwnSlice> own = {{&source, source.start, source.end}, {&target, target.start, target.end}};
    validate_clear_paths(
        paths, own, from.origin, from.axis, divided3(lateral, width),
        {{{0.0, source.end - source.start}, {-kPathMarginM, width + kPathMarginM}, {-kVerticalClearanceM, kVerticalClearanceM}}},
        zone.id);
    zone.curved = false;
    zone.width = width;
    zone.axis = from.axis;
    zone.lateral = lateral;
    zone.shift = shift;
    zone.min_ratio = 1.0;
    zone.max_ratio = 1.0;
    if (compact) {
        zone.has_compact_run = true;
        zone.compact_run = kQuinticMaxSlope * width / (kCompactYawSlope * std::hypot(from.axis[0], from.axis[1]));
        zone.target_normal_rate = 0.0;
    }
}

struct PiecewiseMap {
    std::vector<std::array<double, 2>> stations;
    int index = 0;
    std::vector<double> ratios;

    std::size_t span_at(double station) const noexcept {
        std::size_t low = 0;
        std::size_t high = stations.size() - 2;
        while (low < high) {
            const std::size_t mid = (low + high) / 2;
            if (station < stations[mid + 1][static_cast<std::size_t>(index)]) high = mid;
            else low = mid + 1;
        }
        return low;
    }

    double station_at(double station) const noexcept {
        const std::size_t i = span_at(station);
        const std::size_t idx = static_cast<std::size_t>(index);
        return stations[i][1 - idx] + (station - stations[i][idx]) * ratios[i];
    }

    double ratio_at(double station) const noexcept {
        return ratios[span_at(station)];
    }
};

PiecewiseMap make_piecewise_map(const std::vector<std::array<double, 2>>& pairs, int index) {
    PiecewiseMap m;
    m.stations = pairs;
    m.index = index;
    m.ratios.reserve(pairs.size() - 1);
    const std::size_t idx = static_cast<std::size_t>(index);
    for (std::size_t i = 1; i < pairs.size(); ++i) {
        m.ratios.push_back((pairs[i][1 - idx] - pairs[i - 1][1 - idx]) / (pairs[i][idx] - pairs[i - 1][idx]));
    }
    return m;
}

double compact_run_in_cell(
    const Vec3& axis,
    const Vec3& other_axis,
    const Vec3& across,
    const std::array<Vec3, 2>& offsets,
    double ratio) noexcept {
    const double source_forward = std::hypot(axis[0], axis[1]);
    const Vec3 along{axis[0] / source_forward, axis[1] / source_forward, 0.0};
    const double target_forward = ratio * dot3(other_axis, along);
    const double target_side = ratio * std::abs(dot3(other_axis, across));
    const double slack = std::min(source_forward * kCompactYawSlope, target_forward * kCompactYawSlope - target_side);
    double transition = 0.0;
    for (const Vec3& offset : offsets) {
        transition = std::max(transition,
            std::abs(dot3(offset, across)) + kCompactYawSlope * std::abs(dot3(offset, along)));
    }
    return slack > 0.0 ? kQuinticMaxSlope * transition / slack : std::numeric_limits<double>::infinity();
}

void compile_curved(
    const IntervalPart& source,
    const IntervalPart& target,
    const std::vector<GeometryPath>& paths,
    const std::vector<std::array<double, 2>>& pairs,
    bool compact,
    CompiledLaneChangeZone& zone) {
    if (pairs.size() < 2) {
        throw std::runtime_error("Invalid lane-change station pairs: " + zone.id);
    }
    for (std::size_t i = 0; i < pairs.size(); ++i) {
        if (!std::isfinite(pairs[i][0]) || !std::isfinite(pairs[i][1]) ||
            (i > 0 && (pairs[i][0] <= pairs[i - 1][0] + kEps || pairs[i][1] <= pairs[i - 1][1] + kEps))) {
            throw std::runtime_error("Invalid lane-change station pairs: " + zone.id);
        }
    }
    if (pairs.front()[0] != source.start || pairs.front()[1] != target.start ||
        pairs.back()[0] != source.end || pairs.back()[1] != target.end) {
        throw std::runtime_error("Lane-change station pairs must match both interval endpoints: " + zone.id);
    }
    const PiecewiseMap forward = make_piecewise_map(pairs, 0);
    const PiecewiseMap backward = make_piecewise_map(pairs, 1);
    double min_ratio = std::numeric_limits<double>::infinity();
    double max_ratio = 0.0;
    for (const double r : forward.ratios) {
        min_ratio = std::min(min_ratio, r);
        max_ratio = std::max(max_ratio, r);
    }
    if (min_ratio < 0.85 || max_ratio > 1.15) {
        throw std::runtime_error("Invalid lane-change station pairs scale: " + zone.id);
    }

    std::vector<double> breaks;
    auto add_break = [&](double s) {
        if (s > source.start + kEps && s < source.end - kEps) breaks.push_back(s);
    };
    for (const auto& pair : pairs) add_break(pair[0]);
    for (const auto& span : route_spans(source.route)) add_break(span.offset);
    for (const auto& span : route_spans(target.route)) add_break(backward.station_at(span.offset));
    std::sort(breaks.begin(), breaks.end());
    std::vector<double> stations{source.start};
    for (const double value : breaks) {
        if (value > stations.back() + kEps) stations.push_back(value);
    }
    stations.push_back(source.end);

    struct Cell {
        double end;
        Vec3 axis;
        Vec3 other_axis;
    };
    std::vector<Cell> cells;
    auto validate_nearby = [&](double current, const Vec3& dir, bool is_other) {
        for (std::size_t i = cells.size(); i > 0; --i) {
            const Cell& cell = cells[i - 1];
            if (cell.end < current - kLocalDistanceM) break;
            const Vec3& ref = is_other ? cell.other_axis : cell.axis;
            if (dot3(ref, dir) < kMaxHeadingDiff) {
                throw std::runtime_error("Excess curvature near lane-change station: " + zone.id);
            }
        }
    };

    double side = 0.0;
    bool has_side = false;
    double width = 0.0;
    double compact_run = 0.0;
    double target_normal_rate = 0.0;

    for (std::size_t i = 1; i < stations.size(); ++i) {
        const double start = stations[i - 1];
        const double end = stations[i];
        const double t_start = forward.station_at(start);
        const double t_end = forward.station_at(end);
        const Vec3 from = position_at(source.route, start);
        const Vec3 to = position_at(source.route, end);
        const Vec3 t_from = position_at(target.route, t_start);
        const Vec3 t_to = position_at(target.route, t_end);
        const Vec3 axis = pose_at(source.route, (start + end) * 0.5, 1.0).velocity_mps;
        const Vec3 other_axis = pose_at(target.route, (t_start + t_end) * 0.5, 1.0).velocity_mps;
        if (dot3(axis, other_axis) < kMaxHeadingDiff || std::abs(axis[2]) > 0.15 || std::abs(other_axis[2]) > 0.15) {
            throw std::runtime_error("Incompatible lane-change station headings: " + zone.id);
        }
        validate_nearby(start, axis, false);
        validate_nearby(start, other_axis, true);
        cells.push_back(Cell{end, axis, other_axis});

        const Vec3 across = divided3({-axis[1], axis[0], 0.0}, std::hypot(axis[0], axis[1]));
        const std::array<Vec3, 2> offsets = {minus3(t_from, from), minus3(t_to, to)};
        if (!has_side) {
            const double d = dot3(offsets[0], across);
            side = d > 0.0 ? 1.0 : (d < 0.0 ? -1.0 : 0.0);
            has_side = true;
        }
        const Vec3 normal{across[0] * side, across[1] * side, across[2] * side};
        const std::array<double, 2> widths = {dot3(offsets[0], normal), dot3(offsets[1], normal)};
        const std::array<double, 2> seps = {
            std::hypot(offsets[0][0], offsets[0][1]),
            std::hypot(offsets[1][0], offsets[1][1]),
        };
        for (std::size_t j = 0; j < 2; ++j) {
            if (widths[j] <= 0.0 || seps[j] < 3.0 - kEps || seps[j] > 5.0 + kEps ||
                std::abs(offsets[j][2]) > 0.25 + kEps ||
                std::abs(dot3(offsets[j], axis)) > 0.5 + kEps ||
                std::abs(dot3(offsets[j], other_axis)) > 0.5 + kEps) {
                throw std::runtime_error("Expected aligned adjacent lane-change stations: " + zone.id);
            }
        }
        width = std::max({width, seps[0], seps[1]});
        if (compact) {
            const double ratio = forward.ratio_at((start + end) * 0.5);
            compact_run = std::max(compact_run, compact_run_in_cell(axis, other_axis, across, offsets, ratio));
            target_normal_rate = std::max(target_normal_rate, ratio * std::abs(dot3(other_axis, across)));
        }
        const std::array<double, 4> fwd = {
            0.0,
            end - start,
            dot3(minus3(t_from, from), axis),
            dot3(minus3(t_to, from), axis),
        };
        const double fwd_min = *std::min_element(fwd.begin(), fwd.end());
        const double fwd_max = *std::max_element(fwd.begin(), fwd.end());
        const double w_max = std::max(widths[0], widths[1]);
        std::vector<OwnSlice> own = {
            {&source, std::max(source.start - kEndpointAllowanceM, start - kLocalDistanceM),
                std::min(source.end + kEndpointAllowanceM, end + kLocalDistanceM)},
            {&target, std::max(target.start - kEndpointAllowanceM, t_start - kLocalDistanceM),
                std::min(target.end + kEndpointAllowanceM, t_end + kLocalDistanceM)},
        };
        validate_clear_paths(
            paths, own, from, axis, normal,
            {{{fwd_min, fwd_max}, {-kPathMarginM, w_max + kPathMarginM}, {-kVerticalClearanceM - 0.25, kVerticalClearanceM + 0.25}}},
            zone.id);
    }

    zone.curved = true;
    zone.width = width;
    zone.min_ratio = min_ratio;
    zone.max_ratio = max_ratio;
    zone.station_pairs = pairs;
    zone.pair_ratios = forward.ratios;
    if (compact) {
        zone.has_compact_run = true;
        zone.compact_run = compact_run;
        zone.target_normal_rate = target_normal_rate;
    }
}

struct ChangeEnvelope {
    double radius;
    double padding;
};

ChangeEnvelope change_envelope(const CompiledLaneChangeZone& zone, const VehicleProfile& profile) noexcept {
    const double radius = std::hypot(profile.length_m, profile.width_m) * 0.5 + (zone.curved ? kCurvedEnvelopeMarginM : 0.0);
    return {radius, std::max(radius, radius / zone.min_ratio)};
}

bool reverses_transfer(const CompiledLaneChangeZone& candidate, const CompiledLaneChangeZone* previous) noexcept {
    return previous && previous->from == candidate.to && previous->to == candidate.from &&
           candidate.end > previous->target_start && candidate.start < previous->target_end;
}

bool overtaking_return_clear(
    const Agent& agent,
    const CompiledLaneChangeZone& zone,
    double local,
    const SegmentIntervalsMap& occupied) {
    if (!agent.has_last_lane_change || agent.last_lane_change.leader_id.empty() ||
        !reverses_transfer(zone, agent.last_lane_change.zone)) {
        return false;
    }
    const double rear = zone.target_at(local) - agent.profile.length_m * 0.5;
    auto it = occupied.find(zone.target_segment->key);
    if (it == occupied.end()) return false;
    bool found = false;
    for (const auto& row : it->second) {
        if (row.id != agent.last_lane_change.leader_id) continue;
        found = true;
        if (rear < row.until + agent.profile.gap_m - kEps) return false;
    }
    return found;
}

const OccupancyIntervalInfo* nearest_roadside_stop(
    const std::vector<OccupancyIntervalInfo>& rows, const CompiledLaneChangeZone& zone,
    const std::string& agent_id, double local) noexcept {
    const double first = std::max(local, zone.start);
    const OccupancyIntervalInfo* nearest = nullptr;
    for (const auto& row : rows) {
        if (row.is_roadside_stop && row.id != agent_id && row.until > first + kEps &&
            row.from <= zone.end + kEps && (!nearest || row.from < nearest->from)) {
            nearest = &row;
        }
    }
    return nearest;
}

const OccupancyIntervalInfo* nearest_leader(
    const std::vector<OccupancyIntervalInfo>& rows, double position, const std::string& agent_id) noexcept {
    const OccupancyIntervalInfo* nearest = nullptr;
    for (const auto& row : rows) {
        if (row.id != agent_id && (row.from + row.until) * 0.5 >= position &&
            (!nearest || row.from < nearest->from)) {
            nearest = &row;
        }
    }
    return nearest;
}

const OccupancyIntervalInfo* nearest_follower(
    const std::vector<OccupancyIntervalInfo>& rows, double position, const std::string& agent_id) noexcept {
    const OccupancyIntervalInfo* nearest = nullptr;
    for (const auto& row : rows) {
        if (row.id != agent_id && (row.from + row.until) * 0.5 < position &&
            (!nearest || row.until > nearest->until)) {
            nearest = &row;
        }
    }
    return nearest;
}

struct MobilDriver {
    double from;
    double until;
    double speed_mps;
    double cruise_mps;
    double gap_m;
    double acceleration_mps2;
    double comfort_braking_mps2;
};

double idm_acceleration(const MobilDriver& driver, const OccupancyIntervalInfo* lead) noexcept {
    const double speed = driver.speed_mps;
    const double r = speed / driver.cruise_mps;
    const double free = 1.0 - r * r * r * r;
    if (!lead) return driver.acceleration_mps2 * free;
    const double closing = speed - (lead->has_kinematics ? lead->speed_mps : 0.0);
    const double comfort = driver.comfort_braking_mps2;
    const double desired = driver.gap_m + std::max(0.0,
        speed + speed * closing / (2.0 * std::sqrt(driver.acceleration_mps2 * comfort)));
    const double gap = std::max(0.05, lead->from - driver.until);
    const double ratio = desired / gap;
    return driver.acceleration_mps2 * (free - ratio * ratio);
}

bool can_predict_mobil(const OccupancyIntervalInfo* row) noexcept {
    return row && row->has_kinematics && row->cruise_mps > 0.0 &&
           row->acceleration_mps2 > 0.0 && row->comfort_braking_mps2 > 0.0;
}

bool mobil_permits(
    const MobilDriver& ego,
    const MobilDriver& shifted,
    const OccupancyIntervalInfo* source_lead,
    const OccupancyIntervalInfo* source_behind,
    const OccupancyIntervalInfo* target_lead,
    const OccupancyIntervalInfo* target_behind,
    const MobilPolicy& policy) noexcept {
    auto to_driver = [](const OccupancyIntervalInfo& row) -> MobilDriver {
        return {row.from, row.until, row.speed_mps, row.cruise_mps, row.gap_m,
                row.acceleration_mps2, row.comfort_braking_mps2};
    };
    const OccupancyIntervalInfo shifted_info{
        "", shifted.from, shifted.until, true, shifted.speed_mps, 0.0, shifted.gap_m,
        shifted.cruise_mps, shifted.acceleration_mps2, shifted.comfort_braking_mps2};
    const OccupancyIntervalInfo ego_info{
        "", ego.from, ego.until, true, ego.speed_mps, 0.0, ego.gap_m,
        ego.cruise_mps, ego.acceleration_mps2, ego.comfort_braking_mps2};
    const double target_after = can_predict_mobil(target_behind)
        ? idm_acceleration(to_driver(*target_behind), &shifted_info)
        : 0.0;
    if (target_after < -policy.safety) return false;
    const double target_change = can_predict_mobil(target_behind)
        ? target_after - idm_acceleration(to_driver(*target_behind), target_lead)
        : 0.0;
    const double source_change = can_predict_mobil(source_behind)
        ? idm_acceleration(to_driver(*source_behind), source_lead) -
          idm_acceleration(to_driver(*source_behind), &ego_info)
        : 0.0;
    const double gain = idm_acceleration(shifted, target_lead) - idm_acceleration(ego, source_lead);
    return gain + policy.politeness * (source_change + target_change) > policy.threshold;
}

const OccupancyIntervalInfo* beneficial_leader(
    const Agent& agent,
    const CompiledLaneChangeZone& zone,
    double center,
    const std::vector<OccupancyIntervalInfo>& source_rows,
    const std::vector<OccupancyIntervalInfo>& target_rows,
    double sight_speed) noexcept {
    const OccupancyIntervalInfo* leader = nearest_leader(source_rows, center, agent.id);
    const double lookahead = zone.queue_bypass ? kQueueLookaheadSeconds : 3.0;
    if (!leader || !leader->has_kinematics || leader->speed_mps > agent.cruise_mps - 1.0 ||
        (zone.queue_bypass && (!std::isfinite(leader->braking_mps2) || leader->speed_mps > kQueueLeaderMaxSpeedMps)) ||
        (zone.has_min_closing_speed && agent.speed - leader->speed_mps < zone.min_closing_speed) ||
        leader->from - center - agent.profile.length_m * 0.5 > std::max(8.0, sight_speed * lookahead)) {
        return nullptr;
    }
    const double target_center = zone.target_at(center);
    const OccupancyIntervalInfo* target = nearest_leader(target_rows, target_center, agent.id);
    if (zone.has_mobil) {
        const double half = agent.profile.length_m * 0.5;
        auto vehicle_at = [&](double local, double ratio) -> MobilDriver {
            return {local - half, local + half, agent.speed * ratio, agent.cruise_mps, agent.profile.gap_m,
                    agent.profile.acceleration_mps2, std::min(2.0, agent.profile.braking_mps2)};
        };
        return mobil_permits(
            vehicle_at(center, 1.0),
            vehicle_at(target_center, zone.max_ratio),
            leader,
            nearest_follower(source_rows, center, agent.id),
            target,
            nearest_follower(target_rows, target_center, agent.id),
            zone.mobil) ? leader : nullptr;
    }
    const double source_room = leader->from - center + 2.0 * leader->speed_mps;
    const double target_room = !target
        ? std::numeric_limits<double>::infinity()
        : (target->from - target_center + 2.0 * target->speed_mps) / zone.max_ratio;
    return target_room > source_room + agent.profile.length_m ? leader : nullptr;
}

double braking_travel(double speed, double brake, double time) noexcept {
    const double elapsed = std::min(time, speed / brake);
    return elapsed * (speed - brake * elapsed * 0.5);
}

double relative_braking_gap(
    double follower_speed, double follower_brake, double front_speed, double front_brake, double static_gap, double response_s) noexcept {
    const double front_stop = front_speed / front_brake;
    const double follower_stop = response_s + follower_speed / follower_brake;
    auto closure_at = [&](double time) noexcept {
        return follower_speed * std::min(time, response_s) +
               braking_travel(follower_speed, follower_brake, std::max(0.0, time - response_s)) -
               braking_travel(front_speed, front_brake, time);
    };
    double closure = std::max({0.0, closure_at(response_s), closure_at(front_stop), closure_at(follower_stop)});
    if (follower_brake > front_brake) {
        const double equal_speed_at =
            (follower_speed + follower_brake * response_s - front_speed) / (follower_brake - front_brake);
        if (equal_speed_at > response_s && equal_speed_at < std::min(front_stop, follower_stop)) {
            closure = std::max(closure, closure_at(equal_speed_at));
        }
    }
    return static_gap + closure;
}

struct BlockerInfo {
    std::string reason;
    std::string blocker_id;
    double gap_m = 0.0;
    double required_gap_m = 0.0;
    bool has_gaps = false;
    std::vector<std::string> restriction_ids;
    bool has_lateral_entry = false;
    double speed_mps = 0.0;
    double max_entry_speed_mps = 0.0;
    bool pacing = false;
};

bool target_gap(
    const Agent& agent,
    const Route& route,
    double position,
    double radius,
    const SegmentIntervalsMap& occupied,
    double braking,
    double target_speed,
    const CompiledLaneChangeZone& zone,
    double dt,
    const LaneChangeCheckCallbacks& checks,
    BlockerInfo& out_blocker) {
    // Who is on the target side: on its lane, or, for a zone over several pieces, on any of them, one row a vehicle in the
    // target route's stations.
    std::vector<OccupancyIntervalInfo> run_rows;
    for (const auto& [segment, offset] : zone.target_run) {
        const auto found = occupied.find(segment->key);
        if (found == occupied.end()) continue;
        for (OccupancyIntervalInfo row : found->second) {
            row.from += offset;
            row.until += offset;
            const auto same = std::find_if(run_rows.begin(), run_rows.end(),
                [&](const OccupancyIntervalInfo& other) { return other.id == row.id; });
            if (same == run_rows.end()) {
                run_rows.push_back(std::move(row));
            } else {
                same->from = std::min(same->from, row.from);
                same->until = std::max(same->until, row.until);
            }
        }
    }
    const std::vector<OccupancyIntervalInfo>* rows = &run_rows;
    if (zone.target_run.empty()) {
        const auto seg_it = occupied.find(route.parts[0].segment->key);
        if (seg_it == occupied.end()) return false;
        rows = &seg_it->second;
    }
    const auto buffer = [&](const std::string& id, double b) {
        return checks.response_buffer ? checks.response_buffer(id, b, kGapSeconds) : kGapSeconds;
    };
    auto need = [](double speed, double b, double gap, double response_s) noexcept {
        return std::max(gap, speed * response_s + speed * speed / (2.0 * b));
    };
    const double front_buffer = buffer(agent.id, braking);
    const double required_front = need(target_speed, braking, agent.profile.gap_m, front_buffer);
    for (const auto& row : *rows) {
        if (row.id == agent.id) continue;
        const double center = (row.from + row.until) * 0.5;
        const bool leader = center >= position;
        const double gap = leader ? row.from - position - radius : position - radius - row.until;
        const bool use_relative = zone.relative_braking_gap && row.has_kinematics &&
                                  row.speed_mps > kEps && std::isfinite(row.braking_mps2) && row.braking_mps2 > 0.0;
        const double row_brake = (!leader || use_relative) && row.has_kinematics ? row.braking_mps2 : 0.0;
        double required = use_relative
            ? (leader
                ? relative_braking_gap(target_speed, braking * zone.min_ratio, row.speed_mps, row_brake, agent.profile.gap_m, front_buffer)
                : relative_braking_gap(row.speed_mps, row_brake, agent.speed * zone.min_ratio, braking * zone.max_ratio, row.gap_m, buffer(row.id, row_brake)))
            : (leader ? required_front : need(row.speed_mps, row_brake, row.gap_m, buffer(row.id, row_brake)));
        if (zone.allow_overtaking_return && !leader && row.has_kinematics &&
            std::isfinite(row.gap_m) && std::isfinite(row.speed_mps)) {
            required = std::max(required, row.gap_m + (row.speed_mps + row.acceleration_mps2 * dt) * dt);
        }
        if (gap < required - kEps) {
            out_blocker.reason = leader ? "target_leader" : "target_follower";
            out_blocker.blocker_id = row.id;
            out_blocker.has_gaps = true;
            out_blocker.gap_m = gap;
            out_blocker.required_gap_m = required;
            return true;
        }
    }
    return false;
}

// V-18 (docs/superpowers/research/2026-12-08-v04-gap-seeking.md section 2.2): does the agent's best candidate gap, by time to accept under this very
// target_gap rule, ask it to drop back? The target-lane rows are advanced at their current speeds; the agent's speed is set for the test and restored.
bool gap_seek_decelerates(
    Agent& agent, const Route& route, double target, double radius, const SegmentIntervalsMap& occupied, const CompiledLaneChangeZone& zone,
    double dt, const LaneChangeCheckCallbacks& checks, double window_m) {
    const auto found = occupied.find(route.parts[0].segment->key);
    if (found == occupied.end()) return false;
    const std::vector<OccupancyIntervalInfo>& base = found->second;
    SegmentIntervalsMap moved;
    std::vector<OccupancyIntervalInfo>& rows = moved[found->first] = base;
    const double real_speed = agent.speed;
    const double braking = agent.profile.braking_mps2;
    BlockerInfo ignored;
    const GapSeekAccepts accepts = [&](double progress, double speed, double elapsed) {
        for (std::size_t i = 0; i < rows.size(); ++i) {
            rows[i].from = base[i].from + base[i].speed_mps * elapsed;
            rows[i].until = base[i].until + base[i].speed_mps * elapsed;
        }
        agent.speed = speed;
        const bool blocked = target_gap(agent, route, target + progress, radius, moved, braking, speed * zone.max_ratio, zone, dt, checks, ignored);
        agent.speed = real_speed;
        return !blocked;
    };
    GapSeekParams params;
    params.speed = real_speed;
    params.cruise = agent.cruise_mps;
    params.acceleration = agent.profile.acceleration_mps2;
    params.deceleration = std::min(2.0, braking);
    params.dt = dt;
    params.horizon_s = kIntentSeconds;
    params.window_m = window_m;
    return choose_gap_seek(params, accepts) == GapSeekChoice::Decelerate;
}

std::vector<SpeedEnvelopeSection> compile_speed_envelope(const CompiledLaneChangeZone& zone, double distance) {
    std::vector<SpeedEnvelopeSection> out;
    out.reserve(kSpeedEnvelopeSections);
    for (std::size_t i = 0; i < kSpeedEnvelopeSections; ++i) {
        const double left = static_cast<double>(i) / static_cast<double>(kSpeedEnvelopeSections);
        const double right = static_cast<double>(i + 1) / static_cast<double>(kSpeedEnvelopeSections);
        const double steepest = std::max(left, std::min(0.5, right));
        const double gradient =
            zone.target_normal_rate * quintic(right) + zone.width * quintic_rate(steepest) / distance;
        out.push_back(SpeedEnvelopeSection{
            left * distance, right * distance, zone.max_lateral_speed / gradient
        });
    }
    return out;
}

double braking_approach_limit(double speed, double room, double braking, double dt) noexcept {
    if (room <= 0.0) return speed;
    const double brake_step = braking * dt;
    return std::max(speed, std::sqrt(brake_step * brake_step + speed * speed + 2.0 * braking * room) - brake_step);
}

void fill_trigger_details(WorldEvent& ev, const CompiledLaneChangeZone& zone, const std::string& leader_id,
    const std::string& obstruction_id) {
    if (!obstruction_id.empty()) {
        ev.trigger = zone.trigger;
        ev.obstruction_id = obstruction_id;
        return;
    }
    if (leader_id.empty()) return;
    ev.trigger = zone.trigger;
    ev.lead_vehicle_id = leader_id;
    if (zone.has_crossing) {
        ev.marking_crossing = "prohibited";
    }
}

}  // namespace

double relative_braking_gap_m(double follower_speed, double follower_brake, double front_speed, double front_brake, double static_gap) noexcept {
    return relative_braking_gap(follower_speed, follower_brake, front_speed, front_brake, static_gap, kGapSeconds);
}

double CompiledLaneChangeZone::target_at(double station) const noexcept {
    if (!curved) return station + shift;
    std::size_t low = 0;
    std::size_t high = station_pairs.size() - 2;
    while (low < high) {
        const std::size_t mid = (low + high) / 2;
        if (station < station_pairs[mid + 1][0]) high = mid;
        else low = mid + 1;
    }
    return station_pairs[low][1] + (station - station_pairs[low][0]) * pair_ratios[low];
}

double CompiledLaneChangeZone::ratio_at(double station) const noexcept {
    if (!curved) return 1.0;
    std::size_t low = 0;
    std::size_t high = station_pairs.size() - 2;
    while (low < high) {
        const std::size_t mid = (low + high) / 2;
        if (station < station_pairs[mid + 1][0]) high = mid;
        else low = mid + 1;
    }
    return pair_ratios[low];
}

std::optional<Route> find_destination_route(
    const LaneNetwork& network,
    const std::string& start,
    const std::string& preferred,
    const DestinationGroup* group,
    const std::string& agent_type,
    const std::unordered_set<std::string>* excluded_lanes,
    const std::function<bool(const Route&)>& validator) {
    std::vector<std::string> ends;
    ends.push_back(preferred);
    if (group) {
        for (const auto& lane : group->lanes) {
            if (lane != preferred) ends.push_back(lane);
        }
    }
    for (const auto& end : ends) {
        if (excluded_lanes && excluded_lanes->count(end) > 0) continue;
        auto lane_ids = network.find_route(start, end, agent_type, excluded_lanes);
        if (!lane_ids) continue;
        Route candidate = network.build_route(*lane_ids);
        if (!validator || validator(candidate)) return candidate;
    }
    return std::nullopt;
}

void LaneChangeSystem::build(
    std::vector<LaneChangeZoneInput> zone_inputs,
    std::vector<LaneChangeRestrictionInput> restriction_inputs,
    const LaneNetwork& network,
    const std::vector<LaneInput>& lanes,
    const std::vector<MovementInput>& movements,
    const std::vector<std::vector<Vec3>>& stop_line_geoms,
    const MergeGuard* merge_guard,
    bool class_lane_changes) {
    class_lane_changes_ = class_lane_changes;
    zones_.clear();
    by_source_.clear();
    chains_.clear();
    by_id_.clear();
    restrictions_.clear();

    if (zone_inputs.empty()) {
        if (!restriction_inputs.empty()) {
            throw std::runtime_error("Invalid lane-change restriction zone or provenance: " + restriction_inputs[0].id);
        }
        return;
    }

    std::unordered_map<std::string, const LaneInput*> lane_map;
    lane_map.reserve(lanes.size());
    for (const auto& lane : lanes) lane_map.emplace(lane.id, &lane);

    std::vector<GeometryPath> controls;
    for (const auto& mov : movements) {
        controls.push_back(GeometryPath{mov.id, mov.path_m});
    }
    for (std::size_t i = 0; i < stop_line_geoms.size(); ++i) {
        controls.push_back(GeometryPath{"stop_line_" + std::to_string(i), stop_line_geoms[i]});
    }

    std::unordered_map<std::string, std::set<std::string>> ways_into;  // lane -> the lanes that lead into it
    for (const auto& lane : lanes) {
        for (const auto& next : lane.successors) ways_into[next].insert(lane.id);
    }

    for (const auto& row : zone_inputs) {
        auto from_it = lane_map.find(row.source_lane_id);
        auto to_it = lane_map.find(row.target_lane_id);
        if (by_id_.count(row.id) > 0 || from_it == lane_map.end() || to_it == lane_map.end() ||
            row.source_lane_id == row.target_lane_id) {
            throw std::runtime_error("Invalid lane-change zone or lane IDs");
        }
        if (row.source.empty()) {
            throw std::runtime_error("Missing lane-change marking provenance: " + row.id);
        }
        const bool compact = row.commitment_policy == "compact-keep-clear-v1";
        const bool queue_bypass = row.trigger == "stopped-queue";
        const bool keep_clear = row.commitment_policy == "keep-clear-v1" || compact || queue_bypass;
        if (!row.gap_policy.empty() && row.gap_policy != "relative-braking-v1") {
            throw std::runtime_error("Invalid lane-change gap policy: " + row.id);
        }
        if (!row.commitment_policy.empty()) {
            const bool valid_commit =
                (!queue_bypass && row.commitment_policy == "progress-v1") ||
                (keep_clear && (row.trigger.empty() || row.trigger == "slower-leader")) ||
                (queue_bypass && row.commitment_policy == "keep-clear-v1");
            if (!valid_commit) {
                throw std::runtime_error("Invalid lane-change commitment policy: " + row.id);
            }
        }
        if (!row.trigger.empty() && row.trigger != "roadside-stop" &&
            row.trigger != "slower-leader" && !queue_bypass) {
            throw std::runtime_error("Invalid lane-change trigger: " + row.id);
        }
        if (row.has_mobil && row.trigger != "slower-leader") {
            throw std::runtime_error("MOBIL requires a slower-leader lane-change zone: " + row.id);
        }
        if (row.has_mobil) {
            if (!std::isfinite(row.mobil_politeness) || row.mobil_politeness < 0.0 || row.mobil_politeness > 1.0 ||
                !std::isfinite(row.mobil_threshold_mps2) || row.mobil_threshold_mps2 < 0.0 ||
                !std::isfinite(row.mobil_safe_deceleration_mps2) || row.mobil_safe_deceleration_mps2 <= 0.0) {
                throw std::runtime_error("Invalid MOBIL policy: " + row.id);
            }
        }
        if (row.has_allow_overtaking_return && row.trigger != "slower-leader") {
            throw std::runtime_error("Overtaking return requires a slower-leader lane-change zone: " + row.id);
        }
        if (row.allowed_types.size() != 1) {
            throw std::runtime_error("Invalid lane-change vehicle class: " + row.id);
        }
        const std::string& type = row.allowed_types[0];
        if (((type != "car" && !(class_lane_changes_ && freeway_transfer_class(type))) &&
             !(row.trigger == "slower-leader" && type == "motorcycle")) ||
            from_it->second->allowed_types.count(type) == 0 ||
            to_it->second->allowed_types.count(type) == 0) {
            throw std::runtime_error("Invalid lane-change vehicle class: " + row.id);
        }
        if (row.has_minimum_closing_speed &&
            (row.trigger != "slower-leader" || !std::isfinite(row.minimum_closing_speed_mps) ||
             row.minimum_closing_speed_mps < 0.0)) {
            throw std::runtime_error("Invalid minimum closing speed: " + row.id);
        }
        if (row.has_maximum_lateral_speed &&
            (!compact || !std::isfinite(row.maximum_lateral_speed_mps) || row.maximum_lateral_speed_mps <= 0.0)) {
            throw std::runtime_error("Invalid maximum lateral speed for compact lane change: " + row.id);
        }
        if (row.has_pace_lateral_entry && !row.has_maximum_lateral_speed) {
            throw std::runtime_error("Invalid lateral entry pacing: " + row.id);
        }
        if (row.has_prohibited_crossing) {
            if (row.trigger != "slower-leader" ||
                !std::isfinite(row.crossing_willingness_probability) ||
                row.crossing_willingness_probability < 0.0 || row.crossing_willingness_probability > 1.0) {
                throw std::runtime_error("Invalid prohibited crossing: " + row.id);
            }
        }

        double marking_fraction = 0.5;
        if (row.has_prohibited_crossing) {
            if (row.has_marking_fraction) {
                marking_fraction = row.crossing_marking_fraction;
            } else if (from_it->second->has_width && to_it->second->has_width &&
                       from_it->second->width_m > 0.0 && to_it->second->width_m > 0.0) {
                marking_fraction = from_it->second->width_m / (from_it->second->width_m + to_it->second->width_m);
            }
            if (!std::isfinite(marking_fraction) || marking_fraction <= 0.0 || marking_fraction >= 1.0) {
                throw std::runtime_error("Invalid prohibited crossing fraction: " + row.id);
            }
        }

        // The lanes of the zone itself, and the joints between them, do not cross it.
        std::unordered_set<std::string> own{row.source_lane_id, row.target_lane_id};
        own.insert(row.source_then.begin(), row.source_then.end());
        own.insert(row.target_then.begin(), row.target_then.end());
        std::unordered_set<std::string> joints;
        for (const auto& mov : movements) {
            if (own.count(mov.incoming_lane_id) && own.count(mov.outgoing_lane_id)) joints.insert(mov.id);
        }
        std::vector<GeometryPath> other_paths;
        for (const auto& lane : lanes) {
            if (!own.count(lane.id)) other_paths.push_back(GeometryPath{lane.id, lane.centerline_m});
        }
        for (const auto& control : controls) {
            if (!joints.count(control.id)) other_paths.push_back(control);
        }

        auto zone = std::make_unique<CompiledLaneChangeZone>();
        zone->id = row.id;
        zone->from = row.source_lane_id;
        zone->to = row.target_lane_id;
        zone->type = type;
        zone->commitment = queue_bypass ? "keep-clear-v1" : row.commitment_policy;
        zone->keep_clear = keep_clear;
        zone->trigger = row.trigger;
        zone->queue_bypass = queue_bypass;
        zone->has_min_closing_speed = row.has_minimum_closing_speed;
        zone->min_closing_speed = row.minimum_closing_speed_mps;
        zone->has_max_lateral_speed = row.has_maximum_lateral_speed;
        zone->max_lateral_speed = row.maximum_lateral_speed_mps;
        zone->pace_lateral_entry = row.has_pace_lateral_entry && row.pace_lateral_entry;
        zone->relative_braking_gap = row.gap_policy == "relative-braking-v1";
        zone->yield_decel = row.yield_decel_mps2;
        zone->missed_exit_here = row.missed_exit_here;
        zone->has_mobil = row.has_mobil;
        zone->mobil = MobilPolicy{row.mobil_politeness, row.mobil_threshold_mps2, row.mobil_safe_deceleration_mps2};
        zone->allow_overtaking_return = row.has_allow_overtaking_return && row.allow_overtaking_return;
        zone->has_crossing = row.has_prohibited_crossing;
        if (zone->has_crossing) {
            zone->crossing = ProhibitedCrossing{
                row.crossing_seed,
                row.crossing_willingness_probability,
                marking_fraction,
                progress_for_lateral_fraction(marking_fraction),
                row.crossing_legacy_keys,
            };
        }

        const IntervalPart src_part = make_interval_part(row.source_lane_id, row.source_s_m, network, row.id, row.source_then);
        const IntervalPart tgt_part = make_interval_part(row.target_lane_id, row.target_s_m, network, row.id, row.target_then);
        if (!row.has_station_pairs) {
            compile_straight(src_part, tgt_part, other_paths, compact, *zone);
        } else {
            compile_curved(src_part, tgt_part, other_paths, row.station_pairs_m, compact, *zone);
        }
        if (compact && (!zone->has_compact_run || !std::isfinite(zone->compact_run))) {
            throw std::runtime_error("No feasible compact lane-change heading: " + row.id);
        }

        if (merge_guard) {
            if (merge_guard->touches_approach(row.source_lane_id, src_part.route.length, src_part.end) ||
                merge_guard->touches_target(row.source_lane_id, src_part.start) ||
                merge_guard->touches_approach(row.target_lane_id, tgt_part.route.length, tgt_part.end) ||
                merge_guard->touches_target(row.target_lane_id, tgt_part.start)) {
                throw std::runtime_error("Lane-change interval intersects a merge guard: " + row.id);
            }
        }

        auto& alts = by_source_[row.source_lane_id];
        for (const auto* existing : alts) {
            if (existing->type == type && existing->to == row.target_lane_id &&
                !(src_part.end <= existing->start || src_part.start >= existing->end)) {
                throw std::runtime_error("Overlapping outward lane-change intervals: " + row.id);
            }
        }

        zone->start = src_part.start;
        zone->end = src_part.end;
        zone->target_segment = tgt_part.route.parts[0].segment;
        zone->target_start = tgt_part.start;
        zone->target_end = tgt_part.end;
        zone->driven = row.driven;
        if (!row.source_then.empty()) {
            for (const auto& part : src_part.route.parts) {
                if (part.offset > 0.0) zone->source_run.emplace_back(part.segment, part.offset);
            }
            zone->later_targets = row.target_then;
        }
        if (row.driven || !row.target_then.empty()) {
            for (const auto& part : tgt_part.route.parts) zone->target_run.emplace_back(part.segment, part.offset);
        }
        if (row.driven) {
            // Every way into the target lane, as far back as the map goes, each segment at its shortest distance: a car far enough
            // back passes the gap rule, so no distance bounds the look.
            std::unordered_set<const Segment*> seen;
            for (const auto& [segment, offset] : zone->target_run) seen.insert(segment);
            std::priority_queue<std::pair<double, std::string>> open;  // (station of the lane's start, lane): nearest first
            open.emplace(0.0, row.target_lane_id);
            std::unordered_set<std::string> done;
            while (!open.empty()) {
                const auto [start, lane] = open.top();
                open.pop();
                if (!done.insert(lane).second) continue;
                const auto found = ways_into.find(lane);
                if (found == ways_into.end()) continue;
                for (const auto& from : found->second) {
                    const Route back = network.build_route({from, lane});
                    const double origin = start - back.parts.back().offset;
                    for (std::size_t i = back.parts.size() - 1; i-- > 0;) {
                        if (seen.insert(back.parts[i].segment).second) {
                            zone->target_run.emplace_back(back.parts[i].segment, origin + back.parts[i].offset);
                        }
                    }
                    open.emplace(origin, from);
                }
            }
        }

        const CompiledLaneChangeZone* ptr = zone.get();
        by_id_.emplace(ptr->id, ptr);
        alts.push_back(ptr);
        if (!ptr->source_run.empty()) chains_.push_back(ptr);
        std::sort(alts.begin(), alts.end(), [](const CompiledLaneChangeZone* a, const CompiledLaneChangeZone* b) {
            if (a->start != b->start) return a->start < b->start;
            return a->id < b->id;
        });
        zones_.push_back(std::move(zone));
    }

    for (const auto& r : restriction_inputs) {
        auto z_it = by_id_.find(r.zone_id);
        if (z_it == by_id_.end() || r.source.empty()) {
            throw std::runtime_error("Invalid lane-change restriction zone or provenance: " + r.id);
        }
        const CompiledLaneChangeZone* z = z_it->second;
        const double from = r.has_source_s ? r.source_s_m[0] : z->start;
        const double to = r.has_source_s ? r.source_s_m[1] : z->end;
        if (!std::isfinite(from) || !std::isfinite(to) || from < z->start || to > z->end || to <= from) {
            throw std::runtime_error("Invalid lane-change restriction stations: " + r.id);
        }
        if (r.tick < 0 || r.until_tick <= r.tick) {
            throw std::runtime_error("Invalid lane-change restriction ticks: " + r.id);
        }
        restrictions_.push_back(RestrictionEntry{r.id, r.zone_id, from, to, r.tick, r.until_tick});
    }
    std::sort(restrictions_.begin(), restrictions_.end(),
        [](const RestrictionEntry& a, const RestrictionEntry& b) { return a.id < b.id; });
}

ActiveRestrictions LaneChangeSystem::restrictions_at(int64_t tick) const {
    ActiveRestrictions out;
    for (const auto& row : restrictions_) {
        if (row.tick <= tick && row.until_tick > tick) {
            out.ordered_ids.push_back(row.id);
            out.by_id.emplace(row.id, &row);
            out.by_zone[row.zone_id].push_back(&row);
        }
    }
    return out;
}

void LaneChangeSystem::emit_restriction_changes(
    const ActiveRestrictions& before,
    const ActiveRestrictions& after,
    std::vector<WorldEvent>& events) {
    for (const auto& id : before.ordered_ids) {
        if (after.by_id.count(id) == 0) {
            WorldEvent ev;
            ev.type = "lane_change_restriction_released";
            ev.restriction_id = id;
            ev.zone_id = before.by_id.at(id)->zone_id;
            events.push_back(std::move(ev));
        }
    }
    for (const auto& id : after.ordered_ids) {
        if (before.by_id.count(id) == 0) {
            WorldEvent ev;
            ev.type = "lane_change_restriction_activated";
            ev.restriction_id = id;
            ev.zone_id = after.by_id.at(id)->zone_id;
            events.push_back(std::move(ev));
        }
    }
}

std::shared_ptr<const RequiredTransferNode> LaneChangeSystem::required_entry(
    const LaneNetwork& network,
    const std::string& start,
    const std::string& end,
    const VehicleProfile& profile,
    double cruise,
    bool has_entry_front,
    double entry_front,
    double dt,
    const std::function<bool(const Route&)>& route_allowed,
    const std::optional<std::string>& continuation) const {
    const double initial_center = (has_entry_front ? entry_front : profile.length_m) - profile.length_m * 0.5;
    auto connect = [&](const std::string& lane, const std::string& dest,
                       const std::unordered_set<std::string>& excluded) -> std::optional<Route> {
        auto ids = network.find_route(lane, dest, profile.type, &excluded);
        if (!ids) return std::nullopt;
        Route r = network.build_route(*ids);
        if (!route_allowed(r)) return std::nullopt;
        return r;
    };

    struct Preceding {
        const CompiledLaneChangeZone* zone;
        Route route;
        double hold;
    };
    struct Stage {
        std::string lane;
        double center;
        std::unordered_set<std::string> visited;
        std::vector<Preceding> preceding;
    };

    std::vector<Stage> stages;
    stages.push_back(Stage{start, initial_center, {start}, {}});

    for (std::size_t idx = 0; idx < stages.size(); ++idx) {
        const Stage stage = stages[idx];
        auto z_it = by_source_.find(stage.lane);
        if (z_it == by_source_.end()) continue;
        for (const CompiledLaneChangeZone* zone : z_it->second) {
            if (zone->type != profile.type || !zone->trigger.empty() || stage.visited.count(zone->to) > 0) continue;
            const auto env = change_envelope(*zone, profile);
            const double run = zone->has_compact_run ? zone->compact_run : zone->width * 8.0;
            const double hold = zone->end - env.padding - run - cruise * dt - kRequiredHoldMarginM;
            const double enter_at = std::max(stage.center, zone->start + env.padding);
            if (hold < enter_at) continue;
            auto route = connect(zone->to, end, stage.visited);
            if (route) {
                auto head = std::make_shared<RequiredTransferNode>(
                    RequiredTransferNode{zone, std::move(*route), hold, nullptr});
                for (std::size_t p = stage.preceding.size(); p > 0; --p) {
                    const auto& prior = stage.preceding[p - 1];
                    head = std::make_shared<RequiredTransferNode>(
                        RequiredTransferNode{prior.zone, prior.route, prior.hold, head});
                }
                return head;
            }
            if (stage.preceding.size() + 1 >= kMaxRequiredTransfers) continue;
            std::optional<Route> onward;
            if (!continuation.has_value()) {
                onward = network.build_route({zone->to});
            } else {
                onward = connect(zone->to, *continuation, stage.visited);
            }
            if (!onward || !route_allowed(*onward)) continue;
            const double after_run = zone->target_at(enter_at + run);
            Stage next_stage;
            next_stage.lane = zone->to;
            next_stage.center = after_run + cruise * kCooldownSeconds;
            next_stage.visited = stage.visited;
            next_stage.visited.insert(zone->to);
            next_stage.preceding = stage.preceding;
            next_stage.preceding.push_back(Preceding{zone, std::move(*onward), hold});
            stages.push_back(std::move(next_stage));
        }
    }
    return nullptr;
}

LaneChangeSystem::RequiredWindow LaneChangeSystem::required_window(
    const CompiledLaneChangeZone& zone, const VehicleProfile& profile, double cruise, double dt) noexcept {
    const auto env = change_envelope(zone, profile);
    const double run = zone.has_compact_run ? zone.compact_run : zone.width * 8.0;
    return {env.padding, run, zone.end - env.padding - run - cruise * dt - kRequiredHoldMarginM};
}

double LaneChangeSystem::required_cooldown_s() noexcept { return kCooldownSeconds; }

std::size_t LaneChangeSystem::required_max_transfers() noexcept { return kMaxRequiredTransfers; }

const std::vector<const CompiledLaneChangeZone*>& LaneChangeSystem::zones_from(const std::string& lane) const {
    static const std::vector<const CompiledLaneChangeZone*> kNone;
    const auto it = by_source_.find(lane);
    return it == by_source_.end() ? kNone : it->second;
}

std::optional<Route> LaneChangeSystem::target_route(
    const CompiledLaneChangeZone& zone,
    const Agent& agent,
    const LaneNetwork& network) const {
    if (agent.required_transfer) {
        return agent.required_transfer->route;
    }
    const std::unordered_set<std::string> excluded{zone.from};
    return find_destination_route(
        network, zone.to, agent.destination, agent.destination_group, agent.type, &excluded);
}

// Where `position` of a route part is in the stations of a zone that runs on over several pieces, past the first of them.
static std::optional<double> later_station(const CompiledLaneChangeZone& zone, const RoutePart& part, double local) noexcept {
    for (const auto& [segment, offset] : zone.source_run) {
        if (segment == part.segment) return offset + local;
    }
    return std::nullopt;
}

std::vector<const CompiledLaneChangeZone*> LaneChangeSystem::policy_zones(const Agent& agent) const {
    std::vector<const CompiledLaneChangeZone*> result;
    if (agent.has_lane_change) return result;
    const RoutePart& part = route_part_at(agent.route, agent.position);
    const double local = agent.position - part.offset;
    const bool on_lane = part.segment->location.kind == SegmentLocation::Kind::Lane;
    const auto* last = agent.has_last_lane_change ? agent.last_lane_change.zone : nullptr;
    if (on_lane) {
        const std::string& source_lane = part.segment->location.lane_id;
        if (agent.required_transfer) {
            const CompiledLaneChangeZone* z = agent.required_transfer->zone;
            if (z->from == source_lane && z->trigger.empty() && z->type == agent.type && local < z->end && !reverses_transfer(*z, last)) {
                result.push_back(z);
            }
            return result;
        }
        const auto it = by_source_.find(source_lane);
        if (it != by_source_.end()) {
            for (const CompiledLaneChangeZone* z : it->second) {
                if (z->from == source_lane && z->trigger.empty() && z->type == agent.type && local < z->end && !reverses_transfer(*z, last)) {
                    result.push_back(z);
                }
            }
        }
    }
    if (agent.required_transfer) return result;
    // A zone that started on an earlier piece is still open here, unless a zone of this lane makes the same change.
    const std::size_t own = result.size();
    for (const CompiledLaneChangeZone* z : chains_) {
        const auto station = later_station(*z, part, local);
        if (!station || !z->trigger.empty() || z->type != agent.type || *station >= z->end || reverses_transfer(*z, last)) continue;
        const bool covered = std::any_of(result.begin(), result.begin() + static_cast<std::ptrdiff_t>(own), [&](const CompiledLaneChangeZone* mine) {
            return std::find(z->later_targets.begin(), z->later_targets.end(), mine->to) != z->later_targets.end();
        });
        if (!covered) result.push_back(z);
    }
    return result;
}

LaneChangeSystem::PolicyPlanResult LaneChangeSystem::plan_policy(
    Agent& agent,
    const std::string& requested_zone_id,
    const LaneNetwork& network,
    const SegmentIntervalsMap& occupied,
    const ActiveRestrictions& active_restrictions,
    int64_t tick,
    double dt,
    const LaneChangeCheckCallbacks& checks,
    std::vector<WorldEvent>& events) const {
    const CompiledLaneChangeZone* zone = nullptr;
    for (const CompiledLaneChangeZone* candidate : policy_zones(agent)) {
        if (candidate->id == requested_zone_id) {
            zone = candidate;
            break;
        }
    }
    if (!zone) return {false, "unavailable_zone"};
    if (missed_exit_applies(agent) && agent.position > agent.required_transfer->hold) {
        return {false, "outside_maneuver_window"};
    }
    if (agent.has_last_lane_change &&
        static_cast<double>(tick - agent.last_lane_change.tick) * dt < kCooldownSeconds) {
        return {false, "lane_change_cooldown"};
    }
    std::optional<Route> route = target_route(*zone, agent, network);
    if (!route) return {false, "target_route_unavailable"};
    RoutePart part = route_part_at(agent.route, agent.position);
    double local = agent.position - part.offset;
    if (const auto station = later_station(*zone, part, local)) {
        local = *station;
        part.offset = agent.position - local;
    }
    std::vector<WorldEvent> proposal_events;
    Agent proposal = agent;
    const bool started = plan_candidate(
        proposal, *zone, nullptr, nullptr, route, network, part, local,
        occupied, active_restrictions, dt, checks, proposal_events);
    if (!started) {
        // Before the broken line, or (for --driven's zones) past the last station a change still fits from.
        std::string reason = zone->driven && local >= zone->start + change_envelope(*zone, agent.profile).padding
            ? "no_room_left" : "outside_maneuver_window";
        for (const auto& ev : proposal_events) {
            if (ev.type == "lane_change_blocked" && !ev.reason.empty()) {
                reason = ev.reason;
                break;
            }
        }
        return {false, reason};
    }
    agent = std::move(proposal);
    events.insert(events.end(), std::make_move_iterator(proposal_events.begin()),
                  std::make_move_iterator(proposal_events.end()));
    return {true, {}};
}

void LaneChangeSystem::plan(
    Agent& agent,
    const LaneNetwork& network,
    const SegmentIntervalsMap& occupied,
    const ActiveRestrictions& active_restrictions,
    int64_t tick,
    double dt,
    const LaneChangeCheckCallbacks& checks,
    std::vector<WorldEvent>& events) const {
    if (agent.has_lane_change_intent) {
        agent.lane_change_intent.has_approach_speed_limit = false;
        agent.lane_change_intent.has_seek_cap = false;
    }
    if ((agent.type != "car" && agent.type != "motorcycle" && !(class_lane_changes_ && freeway_transfer_class(agent.type))) ||
        agent.has_lane_change) return;
    if (missed_exit_applies(agent) && agent.position > agent.required_transfer->hold) {
        WorldEvent ev;
        ev.type = "missed_exit";
        ev.agent_id = agent.id;
        ev.requested_exit_lane_id = agent.destination;
        ev.continuation_lane_id = agent.missed_exit_destination;
        ev.zone_id = agent.required_transfer->zone->id;
        events.push_back(std::move(ev));
        agent.required_transfer.reset();
        agent.has_lane_change_intent = false;
        return;
    }
    if (agent.has_last_lane_change &&
        static_cast<double>(tick - agent.last_lane_change.tick) * dt < kCooldownSeconds) {
        return;
    }
    const RoutePart& part = route_part_at(agent.route, agent.position);
    const double local = agent.position - part.offset;
    if (part.segment->location.kind != SegmentLocation::Kind::Lane) return;
    const std::string& source_lane = part.segment->location.lane_id;

    std::vector<const CompiledLaneChangeZone*> options;
    // V-02: a transfer planned after successor lanes waits until the vehicle is on its source lane.
    if (agent.required_transfer && agent.required_transfer->after_successors &&
        agent.required_transfer->zone->from != source_lane) return;
    if (agent.required_transfer) {
        options.push_back(agent.required_transfer->zone);
    } else {
        auto it = by_source_.find(source_lane);
        if (it == by_source_.end()) return;
        options = it->second;
    }
    if (options.empty() || (!agent.required_transfer && !agent.destination_group && agent.destination == source_lane)) {
        return;
    }

    static const std::vector<OccupancyIntervalInfo> kEmptyRows;
    auto seg_it = occupied.find(part.segment->key);
    const auto& source_rows = seg_it == occupied.end() ? kEmptyRows : seg_it->second;

    bool has_fallback = false;
    Agent fallback_agent;
    std::vector<WorldEvent> fallback_events;

    for (const CompiledLaneChangeZone* zone : options) {
        if (zone->type != agent.type || local >= zone->end) continue;
        const CompiledLaneChangeZone* prev_zone = agent.has_last_lane_change ? agent.last_lane_change.zone : nullptr;
        if (zone->allow_overtaking_return
                ? !overtaking_return_clear(agent, *zone, local, occupied)
                : reverses_transfer(*zone, prev_zone)) {
            continue;
        }
        const OccupancyIntervalInfo* obstruction = nullptr;
        if (zone->trigger == "roadside-stop") {
            if (agent.parking) continue;
            obstruction = nearest_roadside_stop(source_rows, *zone, agent.id, local);
            if (!obstruction) continue;
        }

        const OccupancyIntervalInfo* slower_leader = nullptr;
        if (zone->trigger == "slower-leader" || zone->queue_bypass) {
            const double recent = (zone->pace_lateral_entry && agent.has_lane_change_intent &&
                                   agent.lane_change_intent.zone == zone)
                ? agent.lane_change_intent.recent * std::exp(-dt / kSpeedDecaySeconds)
                : agent.speed;
            auto tgt_it = occupied.find(zone->target_segment->key);
            const auto& target_rows = tgt_it == occupied.end() ? kEmptyRows : tgt_it->second;
            slower_leader = beneficial_leader(agent, *zone, local, source_rows, target_rows, std::max(recent, agent.speed));
            if (!slower_leader) continue;
            if (zone->has_crossing) {
                bool wants = false;
                auto md_it = agent.marking_decisions.find(zone->id);
                if (md_it != agent.marking_decisions.end()) {
                    wants = md_it->second;
                } else {
                    wants = willing_to_cross(agent.id, *zone);
                    if (local >= zone->start - kEps) {
                        agent.marking_decisions.emplace(zone->id, wants);
                        WorldEvent ev;
                        ev.type = "lane_marking_decision";
                        ev.agent_id = agent.id;
                        ev.agent_type = agent.type;
                        ev.zone_id = zone->id;
                        ev.source_lane_id = zone->from;
                        ev.target_lane_id = zone->to;
                        ev.has_source_s = true;
                        ev.source_s_m = local;
                        ev.lead_vehicle_id = slower_leader->id;
                        ev.decision = wants ? "attempt_crossing" : "respect_marking";
                        events.push_back(std::move(ev));
                    }
                }
                if (!wants) continue;
            }
        }

        std::vector<WorldEvent> proposal_events;
        Agent proposal = agent;
        const bool started = plan_candidate(
            proposal, *zone, slower_leader, obstruction, std::nullopt, network, part, local,
            occupied, active_restrictions, dt, checks, proposal_events);
        if (started) {
            agent = std::move(proposal);
            events.insert(events.end(), std::make_move_iterator(proposal_events.begin()),
                          std::make_move_iterator(proposal_events.end()));
            return;
        }
        if (!has_fallback || (!fallback_agent.lane_change_intent.announced && proposal.lane_change_intent.announced)) {
            has_fallback = true;
            fallback_agent = std::move(proposal);
            fallback_events = std::move(proposal_events);
        }
    }

    if (has_fallback) {
        fallback_agent.marking_decisions = std::move(agent.marking_decisions);
        agent = std::move(fallback_agent);
        events.insert(events.end(), std::make_move_iterator(fallback_events.begin()),
                      std::make_move_iterator(fallback_events.end()));
        return;
    }
    if (agent.has_lane_change_intent && !agent.lane_change_intent.zone->trigger.empty()) {
        agent.has_lane_change_intent = false;
    }
}

bool LaneChangeSystem::plan_candidate(
    Agent& agent,
    const CompiledLaneChangeZone& zone,
    const OccupancyIntervalInfo* slower_leader,
    const OccupancyIntervalInfo* obstruction,
    const std::optional<Route>& policy_route,
    const LaneNetwork& network,
    const RoutePart& part,
    double local,
    const SegmentIntervalsMap& occupied,
    const ActiveRestrictions& active_restrictions,
    double dt,
    const LaneChangeCheckCallbacks& checks,
    std::vector<WorldEvent>& events) const {
    const std::string obstruction_id = obstruction ? obstruction->id : std::string{};
    const LaneChangeIntent* history = agent.has_lane_change_intent && agent.lane_change_intent.zone == &zone &&
        agent.lane_change_intent.obstruction_id == obstruction_id ? &agent.lane_change_intent : nullptr;
    const double recent = std::max(agent.speed, (history ? history->recent : 0.0) * std::exp(-dt / kSpeedDecaySeconds));

    LaneChangeIntent intent;
    intent.zone = &zone;
    intent.recent = recent;
    intent.obstruction_id = obstruction_id;
    intent.announced = history ? history->announced : false;
    intent.has_blocked = history ? history->has_blocked : false;
    intent.blocked_key = history ? history->blocked_key : std::string{};
    agent.has_lane_change_intent = true;
    agent.lane_change_intent = intent;

    const ChangeEnvelope env = change_envelope(zone, agent.profile);
    double distance = zone.has_compact_run
        ? std::max(zone.compact_run, recent * 2.0)
        : (zone.trigger == "slower-leader"
            ? std::max(zone.width * 5.0, recent * 2.5)
            : std::max(zone.width * 8.0, recent * 3.0));
    const double step_room = agent.cruise_mps * dt;
    const double approach = std::max(0.0, zone.start + env.padding - local);
    if (approach > 0.0 && (!zone.pace_lateral_entry || approach > agent.cruise_mps * kIntentSeconds)) {
        return false;
    }
    const double candidate_s = local + approach;
    const double origin = agent.position + approach;
    // The vehicle still occupies the source lane until the whole lateral transfer is complete.
    const double source_end = obstruction ? std::min(zone.end, obstruction->from - agent.profile.gap_m) : zone.end;
    const double remaining = source_end - candidate_s - env.padding - step_room;
    // V-16 (required_distance "hold-run-v1"): a required transfer may start while the zone still holds the run its hold is derived from
    // (width x 8, required_window), over the zone length left if that is shorter than the attempt distance.
    if (required_distance_hold_run_ && agent.required_transfer != nullptr && !zone.has_compact_run && zone.trigger != "slower-leader") {
        distance = std::max(zone.width * 8.0, std::min(distance, remaining));
    }
    if ((!obstruction && remaining < distance) ||
        (!policy_route && !slower_leader && !intent.announced &&
         remaining > distance + recent * kIntentSeconds + env.radius)) {
        return false;
    }

    std::optional<Route> route = policy_route ? policy_route : target_route(zone, agent, network);
    if (!route) return false;

    const std::string leader_id = slower_leader ? slower_leader->id : std::string{};
    auto make_details_event = [&](const std::string& type) {
        WorldEvent ev;
        ev.type = type;
        ev.agent_id = agent.id;
        ev.zone_id = zone.id;
        ev.source_lane_id = zone.from;
        ev.target_lane_id = zone.to;
        ev.has_source_s = true;
        ev.source_s_m = local;
        if (approach > 0.0) {
            ev.has_preview_source_s = true;
            ev.preview_source_s_m = candidate_s;
        }
        fill_trigger_details(ev, zone, leader_id, obstruction_id);
        if (policy_route) {
            ev.decision_source = "external_policy";
        }
        return ev;
    };

    BlockerInfo blocker;
    bool has_blocker = false;
    const double target = zone.target_at(candidate_s);

    std::vector<const RestrictionEntry*> restricted;
    auto r_it = active_restrictions.by_zone.find(zone.id);
    if (r_it != active_restrictions.by_zone.end()) {
        for (const auto* row : r_it->second) {
            if (row->to > candidate_s - env.padding + kEps &&
                row->from < candidate_s + distance + env.padding + step_room - kEps) {
                restricted.push_back(row);
            }
        }
    }

    if (remaining < distance) {
        has_blocker = true;
        blocker.reason = "source_obstruction";
        blocker.blocker_id = obstruction_id;
        blocker.has_gaps = true;
        blocker.gap_m = std::max(0.0, remaining);
        blocker.required_gap_m = distance;
    } else if (obstruction && (checks.lane_closed(zone.to) || checks.lane_closed(zone.from))) {
        has_blocker = true;
        blocker.reason = "target_closed";
    } else if (!restricted.empty()) {
        has_blocker = true;
        blocker.reason = "temporary_marking";
        for (const auto* row : restricted) blocker.restriction_ids.push_back(row->id);
    } else {
        const double target_speed = agent.speed * zone.max_ratio;
        const double braking = agent.profile.braking_mps2;
        const double buffer = checks.response_buffer ? checks.response_buffer(agent.id, braking, 0) : 0;
        const double stopping_dist = target_speed * dt + (target_speed * target_speed) / (2.0 * braking) + target_speed * buffer;
        const double target_room = checks.control_room(*route, target + env.radius, stopping_dist, target);
        if (target_room < stopping_dist) {
            has_blocker = true;
            blocker.reason = "target_control";
            blocker.has_gaps = true;
            blocker.gap_m = target_room;
            blocker.required_gap_m = stopping_dist;
        } else {
            has_blocker = target_gap(
                agent, *route, target, env.radius, occupied, braking, target_speed, zone, dt, checks, blocker);
        }
    }

    if (!has_blocker && !zone.keep_clear && slower_leader && slower_leader->has_kinematics &&
        slower_leader->speed_mps <= kEps &&
        slower_leader->from - local - env.padding - agent.profile.gap_m < distance) {
        has_blocker = true;
        blocker.reason = "source_progress";
        blocker.blocker_id = slower_leader->id;
        blocker.has_gaps = true;
        blocker.gap_m = std::max(0.0, slower_leader->from - local - env.padding - agent.profile.gap_m);
        blocker.required_gap_m = distance;
    }

    if (!has_blocker &&
        (policy_route.has_value() || zone.keep_clear || zone.commitment == "progress-v1" ||
         slower_leader != nullptr || agent.required_transfer != nullptr)) {
        const bool keep_clear = policy_route.has_value() || zone.keep_clear || agent.required_transfer != nullptr;
        const double required = keep_clear ? distance + step_room : agent.profile.length_m;
        // V-14 (required_room "relative-braking-v1"): for a required transfer the free road ahead need only cover the closure of a moving leader
        // (never more than `required`); no leader, a stopped leader and a control limit keep the fixed room.
        const bool relative_room = required_room_relative_ && agent.required_transfer != nullptr && checks.progress_probe;
        const auto relative_short = [&](const Route& r, double front, double need_room, double center, double ego_speed) {
            const ProgressProbe probe = checks.progress_probe(r, agent.id, agent.profile.gap_m, front, need_room, center);
            double need_ahead = need_room;
            if (probe.leader_known && probe.leader_speed_mps > kEps && std::isfinite(probe.leader_braking_mps2) && probe.leader_braking_mps2 > 0.0) {
                const double buffer = checks.response_buffer ? checks.response_buffer(agent.id, agent.profile.braking_mps2, kGapSeconds) : kGapSeconds;
                need_ahead = std::min(need_room, relative_braking_gap(
                    ego_speed, agent.profile.braking_mps2, probe.leader_speed_mps, probe.leader_braking_mps2, 0.0, buffer));
            }
            return probe.ahead < need_ahead - kEps || probe.control < need_room - kEps;
        };
        const double source_room = checks.progress_room(
            agent.route, agent.id, agent.profile.gap_m, origin + env.radius, required, origin);
        if (relative_room ? relative_short(agent.route, origin + env.radius, required, origin, agent.speed) : source_room < required - kEps) {
            has_blocker = true;
            blocker.reason = keep_clear ? "source_clearance" : "source_progress";
            blocker.has_gaps = true;
            blocker.gap_m = source_room;
            blocker.required_gap_m = required;
        } else {
            const double target_required = required * zone.max_ratio;
            const double clear = checks.progress_room(
                *route, agent.id, agent.profile.gap_m, target + env.radius, target_required, target);
            if (relative_room ? relative_short(*route, target + env.radius, target_required, target, agent.speed * zone.max_ratio) : clear < target_required - kEps) {
                has_blocker = true;
                blocker.reason = keep_clear ? "target_clearance" : "target_progress";
                blocker.has_gaps = true;
                blocker.gap_m = clear;
                blocker.required_gap_m = target_required;
            }
        }
    }

    // V-18 (gap_seeking "target-gap-v1"): a required transfer blocked by the gap rule drops back (capped at the comfortable deceleration) when that is the
    // candidate gap accepted soonest. Nothing else changes: car following and the other caps still apply by min().
    if (gap_seeking_ && has_blocker && agent.required_transfer != nullptr && (blocker.reason == "target_leader" || blocker.reason == "target_follower") &&
        gap_seek_decelerates(agent, *route, target, env.radius, occupied, zone, dt, checks, remaining - distance)) {
        agent.lane_change_intent.has_seek_cap = true;
        agent.lane_change_intent.seek_speed_cap = std::max(0.0, agent.speed - std::min(2.0, agent.profile.braking_mps2) * dt);
    }

    ActiveLaneChange change;
    change.zone = &zone;
    change.route = std::move(*route);
    change.radius = env.radius;
    change.distance = distance;
    change.origin = origin;
    change.source_offset = part.offset;
    change.leader_id = leader_id;
    change.obstruction_id = obstruction_id;
    change.policy = policy_route.has_value();

    if (!has_blocker && zone.has_max_lateral_speed) {
        change.speed_envelope = compile_speed_envelope(zone, distance);
        const double braking = agent.profile.braking_mps2;
        const double max_entry_speed = speed_limit(&change, origin, braking, dt) + braking * dt;
        const double approach_speed = braking_approach_limit(max_entry_speed, approach, braking, dt);
        const double free_speed = approach > 0.0
            ? std::min(agent.cruise_mps, agent.speed + agent.profile.acceleration_mps2 * dt)
            : agent.speed;
        if (free_speed > approach_speed + kEps) {
            has_blocker = true;
            blocker.reason = "lateral_speed_entry";
            blocker.has_lateral_entry = true;
            blocker.speed_mps = agent.speed;
            blocker.max_entry_speed_mps = max_entry_speed;
            if (zone.pace_lateral_entry) {
                agent.lane_change_intent.has_approach_speed_limit = true;
                agent.lane_change_intent.approach_speed_limit = approach_speed;
                blocker.pacing = true;
            }
        }
    }

    if (approach > 0.0 && !(has_blocker && blocker.pacing)) {
        return false;
    }

    if (!agent.lane_change_intent.announced) {
        events.push_back(make_details_event("lane_change_intent"));
    }
    agent.lane_change_intent.announced = true;

    if (has_blocker) {
        std::string key = blocker.reason + '\0' + blocker.blocker_id;
        for (const auto& rid : blocker.restriction_ids) {
            key += '\0';
            key += rid;
        }
        if (!agent.lane_change_intent.has_blocked || agent.lane_change_intent.blocked_key != key) {
            WorldEvent ev = make_details_event("lane_change_blocked");
            ev.reason = blocker.reason;
            ev.blocker_id = blocker.blocker_id;
            ev.has_gap_info = blocker.has_gaps;
            ev.gap_m = blocker.gap_m;
            ev.required_gap_m = blocker.required_gap_m;
            ev.restriction_ids = blocker.restriction_ids;
            ev.has_lateral_entry = blocker.has_lateral_entry;
            ev.speed_mps = blocker.speed_mps;
            ev.max_entry_speed_mps = blocker.max_entry_speed_mps;
            ev.pacing = blocker.pacing;
            events.push_back(std::move(ev));
        }
        agent.lane_change_intent.has_blocked = true;
        agent.lane_change_intent.blocked_key = std::move(key);
        return false;
    }

    WorldEvent ev = make_details_event("lane_change_start");
    ev.has_speed_mps = true;
    ev.speed_mps = agent.speed;
    if (zone.keep_clear) {
        ev.commitment_policy = zone.commitment;
        ev.has_transfer_distance = true;
        ev.transfer_distance_m = distance;
    }
    if (!change.speed_envelope.empty()) {
        ev.has_max_lateral_speed = true;
        ev.maximum_lateral_speed_mps = zone.max_lateral_speed;
    }
    if (zone.has_min_closing_speed && slower_leader) {
        ev.has_source_closing_speed = true;
        ev.source_closing_speed_mps = agent.speed - slower_leader->speed_mps;
    }
    events.push_back(std::move(ev));

    agent.has_lane_change = true;
    agent.lane_change = std::move(change);
    return true;
}

double LaneChangeSystem::target_position(const ActiveLaneChange& change, double source_position) noexcept {
    return change.zone->target_at(source_position - change.source_offset);
}

double LaneChangeSystem::speed_limit(
    const ActiveLaneChange* change, double position, double braking, double dt) noexcept {
    if (!change || change->speed_envelope.empty()) {
        return std::numeric_limits<double>::infinity();
    }
    const double s = position - change->origin;
    double limit = std::numeric_limits<double>::infinity();
    for (const auto& sec : change->speed_envelope) {
        if (s >= sec.end) continue;
        const double room = sec.start - s;
        limit = std::min(limit, braking_approach_limit(sec.speed, room, braking, dt));
    }
    return limit;
}

void LaneChangeSystem::apply_pose(
    const Agent& agent,
    const Pose& source,
    Pose& out_pose,
    LaneChangePoseInfo& out_info,
    bool include_pitch) {
    const ActiveLaneChange& lc = agent.lane_change;
    const CompiledLaneChangeZone& zone = *lc.zone;
    const double p = std::max(0.0, std::min(1.0, (agent.position - lc.origin) / lc.distance));
    const double fraction = quintic(p);
    const double slope = quintic_rate(p) / lc.distance;
    Vec3 displacement = zone.lateral;
    Vec3 direction{};
    if (zone.curved) {
        const double target_s = target_position(lc, agent.position);
        const Pose target = pose_at(lc.route, target_s, zone.ratio_at(agent.position - lc.source_offset));
        const Vec3 source_tangent = pose_at(agent.route, agent.position, 1.0).velocity_mps;
        displacement = minus3(target.position_m, source.position_m);
        for (std::size_t i = 0; i < 3; ++i) {
            direction[i] = (1.0 - fraction) * source_tangent[i] + fraction * target.velocity_mps[i] +
                           slope * displacement[i];
        }
    } else {
        for (std::size_t i = 0; i < 3; ++i) {
            direction[i] = zone.axis[i] + slope * displacement[i];
        }
    }
    out_pose = source;
    for (std::size_t i = 0; i < 3; ++i) {
        out_pose.position_m[i] = source.position_m[i] + fraction * displacement[i];
        out_pose.velocity_mps[i] = direction[i] * agent.speed;
    }
    out_pose.yaw_rad = std::atan2(direction[1], direction[0]);
    if (include_pitch) {
        out_pose.pitch_rad = std::atan2(direction[2], std::hypot(direction[0], direction[1]));
    }
    out_info = LaneChangePoseInfo{zone.id, zone.to, p};
}

void LaneChangeSystem::finish_step(
    Agent& agent,
    int64_t tick,
    std::vector<WorldEvent>& events,
    double previous_position) {
    if (!agent.has_lane_change) return;
    const ActiveLaneChange& lc = agent.lane_change;
    const CompiledLaneChangeZone& zone = *lc.zone;

    if (zone.has_crossing) {
        const double position = lc.origin + zone.crossing.progress_at_marking * lc.distance;
        if (previous_position < position && agent.position >= position) {
            Agent tmp = agent;
            tmp.position = position;
            tmp.speed = 0.0;
            Pose pose;
            LaneChangePoseInfo info;
            apply_pose(tmp, pose_at(agent.route, position, 0.0), pose, info, false);

            WorldEvent ev;
            ev.type = "lane_marking_crossed";
            ev.agent_id = agent.id;
            ev.agent_type = agent.type;
            ev.zone_id = zone.id;
            ev.source_lane_id = zone.from;
            ev.target_lane_id = zone.to;
            ev.has_source_s = true;
            ev.source_s_m = position - lc.source_offset;
            ev.has_position = true;
            ev.position_m = pose.position_m;
            ev.has_marking_crossing_info = true;
            ev.marking_fraction = zone.crossing.marking_fraction;
            ev.step_fraction = (position - previous_position) / (agent.position - previous_position);
            fill_trigger_details(ev, zone, lc.leader_id, lc.obstruction_id);
            events.push_back(std::move(ev));
        }
    }

    if (agent.position < lc.origin + lc.distance) return;

    const double local = agent.position - lc.source_offset;
    const double next_position = target_position(lc, agent.position);
    const double next_speed = agent.speed * zone.ratio_at(local);
    const std::string leader_id = lc.leader_id;
    const std::string obstruction_id = lc.obstruction_id;
    const bool was_policy = lc.policy;
    Route next_route = lc.route;

    agent.route = std::move(next_route);
    agent.position = next_position;
    std::string landed = zone.to;
    if (!zone.later_targets.empty()) {
        const RoutePart& part = route_part_at(agent.route, agent.position);
        if (part.segment->location.kind == SegmentLocation::Kind::Lane) landed = part.segment->location.lane_id;
    }
    agent.speed = next_speed;
    agent.has_lane_change = false;
    agent.lane_change = ActiveLaneChange{};
    agent.has_lane_change_intent = false;
    agent.lane_change_intent = LaneChangeIntent{};
    if (agent.required_transfer) {
        agent.required_transfer = agent.required_transfer->next;
    }
    agent.has_last_lane_change = true;
    agent.last_lane_change = LastLaneChange{&zone, tick + 1, leader_id};

    WorldEvent end_ev;
    end_ev.type = "lane_change_end";
    end_ev.agent_id = agent.id;
    end_ev.zone_id = zone.id;
    end_ev.source_lane_id = zone.from;
    end_ev.target_lane_id = landed;
    end_ev.has_source_s = true;
    end_ev.source_s_m = local;
    if (agent.destination_group) {
        end_ev.destination_group_id = agent.destination_group->id;
        end_ev.preferred_end_lane_id = agent.destination;
        end_ev.assigned_end_lane_id = agent.route.lane_ids.back();
    }
    fill_trigger_details(end_ev, zone, leader_id, obstruction_id);
    if (was_policy) {
        end_ev.decision_source = "external_policy";
    }
    events.push_back(std::move(end_ev));

    WorldEvent enter_ev;
    enter_ev.type = "lane_enter";
    enter_ev.agent_id = agent.id;
    enter_ev.has_location = true;
    enter_ev.location.kind = SegmentLocation::Kind::Lane;
    enter_ev.location.lane_id = landed;
    events.push_back(std::move(enter_ev));
}

}  // namespace junction::world
