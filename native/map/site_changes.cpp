// Where a car may change lanes, from the change: tags of the map: research/site-lane-changes.mjs, with the straight interval of
// corridor-lane-change-geometry.mjs and the lines of route-geometry.mjs.
#include <algorithm>
#include <cmath>
#include <stdexcept>

#include "js_text.h"
#include "site_model.h"

namespace junction::map::site {
namespace {

constexpr double END_MARGIN_M = 5, MIN_CAR_WINDOW_M = 3 * 8 + 5, EPS = 1e-7, PATH_MARGIN_M = 2.75, VERTICAL_CLEARANCE_M = 4;
using Vector = std::array<double, 3>;
using Limits = std::array<std::array<double, 2>, 3>;

struct Refused : std::runtime_error { using std::runtime_error::runtime_error; };
void valid(bool condition, const std::string& why) { if (!condition) throw Refused(why); }

double dot(const Vector& a, const Vector& b) { return 0 + a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
Vector minus(const Vector& a, const Vector& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
Vector divided(const Vector& a, double by) { return {a[0] / by, a[1] / by, a[2] / by}; }
Vector at_point(Pt p) { return {p->x, p->y, p->z}; }

struct Span { Vector start, direction; double offset, end; };
struct Path { std::string id; std::vector<Vector> points; std::array<double, 4> box; };

struct Track { // a lane as a route of one part
    std::vector<Span> spans;
    double length = 0;
    explicit Track(const Points& points) {
        for (std::size_t i = 1; i < points.size(); ++i) {
            const Vector start = at_point(points[i - 1]), delta = minus(at_point(points[i]), start);
            const double distance = js::hypot(delta[0], delta[1], delta[2]);
            if (distance == 0) continue;
            const double end = length + distance;
            require(std::isfinite(end) && end > length, "a lane without a length");
            spans.push_back({start, divided(delta, distance), length, end});
            length = end;
        }
    }
    Vector position(double station) const {
        std::size_t low = 0, high = spans.size() - 1;
        while (low < high) {
            const std::size_t middle = (low + high) / 2;
            if (station < spans[middle].end) high = middle;
            else low = middle + 1;
        }
        const Span& span = spans[low];
        const double along = station - span.offset;
        return {span.start[0] + span.direction[0] * along, span.start[1] + span.direction[1] * along, span.start[2] + span.direction[2] * along};
    }
    std::vector<Vector> slice(double start, double end) const {
        if (end <= start + EPS) return {};
        std::vector<Vector> out{position(start)};
        for (const Span& span : spans) if (span.offset > start && span.offset < end) out.push_back(span.start);
        out.push_back(position(end));
        return out;
    }
};

bool intersects_interior(const Vector& a, const Vector& b, const Limits& limits) {
    double first = 0, last = 1;
    for (std::size_t i = 0; i < 3; ++i) {
        const auto [min, max] = limits[i];
        const double change = b[i] - a[i];
        if (std::fabs(change) <= EPS) {
            if (a[i] <= min + EPS || a[i] >= max - EPS) return false;
            continue;
        }
        const double t0 = (min - a[i]) / change, t1 = (max - a[i]) / change;
        first = js::max(first, js::min(t0, t1));
        last = js::min(last, js::max(t0, t1));
        if (last - first <= EPS) return false;
    }
    return true;
}

struct Axis { Vector origin, axis; };
Axis straight_axis(const Track& track, double start, double end, const std::string& id) {
    const Vector origin = track.position(start), axis = divided(minus(track.position(end), origin), end - start);
    valid(std::fabs(js::hypot(axis[0], axis[1], axis[2]) - 1) <= EPS && std::fabs(axis[2]) <= 0.15 && std::all_of(track.spans.begin(), track.spans.end(), [&](const Span& span) {
        return span.end <= start || span.offset >= end ||
            (std::fabs(span.direction[0] - axis[0]) <= EPS && std::fabs(span.direction[1] - axis[1]) <= EPS && std::fabs(span.direction[2] - axis[2]) <= EPS);
    }), "Expected straight aligned lane-change geometry: " + id);
    return {origin, axis};
}

// compileStraight() of two lanes from START to `end` on both -> the distance between them
double straight_width(const std::string& id, const Lane& source, const Track& from_track, const Lane& target, const Track& to_track, double end, const std::vector<Path>& lanes, const std::vector<Path>& controls) {
    const double start = END_MARGIN_M;
    const Axis from = straight_axis(from_track, start, end, id), to = straight_axis(to_track, start, end, id);
    const Vector lateral = minus(to.origin, from.origin);
    const double width = js::hypot(lateral[0], lateral[1], lateral[2]);
    valid(std::fabs(from.axis[0] - to.axis[0]) <= EPS && std::fabs(from.axis[1] - to.axis[1]) <= EPS && std::fabs(from.axis[2] - to.axis[2]) <= EPS && std::fabs(lateral[2]) <= EPS &&
        std::fabs(dot(lateral, from.axis)) <= EPS && width >= 3 && width <= 5, "Expected aligned adjacent lane-change intervals: " + id);
    const Vector& origin = from.origin;
    const Vector normal = divided(lateral, width);
    const Limits bounds{{{0, end - start}, {-PATH_MARGIN_M, width + PATH_MARGIN_M}, {-VERTICAL_CLEARANCE_M, VERTICAL_CLEARANCE_M}}};
    double sum = 0;
    for (const auto& row : bounds) for (const double value : row) sum = sum + std::fabs(value);
    const double reach = 1 + 1.2 * sum;
    const auto project = [&](const Vector& point) {
        const Vector offset = minus(point, origin);
        const double forward = dot(offset, from.axis);
        return Vector{forward, dot(offset, normal), offset[2] - forward * from.axis[2]};
    };
    const auto clear = [&](const std::string& path, const std::vector<Vector>& points) {
        Vector previous = project(points[0]);
        for (std::size_t i = 1; i < points.size(); ++i) {
            const Vector next = project(points[i]);
            valid(!intersects_interior(previous, next, bounds), path + " crosses lane-change interval: " + id);
            previous = next;
        }
    };
    for (const auto* rows : {&lanes, &controls}) for (const Path& path : *rows) {
        if (rows == &lanes && (path.id == source.id || path.id == target.id)) continue;
        const auto& [x0, y0, x1, y1] = path.box;
        if (x0 > origin[0] + reach || x1 < origin[0] - reach || y0 > origin[1] + reach || y1 < origin[1] - reach) continue;
        clear(path.id, path.points);
    }
    for (const auto& [lane, track] : {std::pair<const Lane*, const Track*>{&source, &from_track}, {&target, &to_track}}) {
        for (const auto& points : {track->slice(0, js::max(0, start)), track->slice(js::min(track->length, end), track->length)}) if (!points.empty()) clear(lane->id, points);
    }
    return width;
}

Path path_of(std::string id, std::vector<Vector> points) {
    std::array<double, 4> box{js::INF, js::INF, -js::INF, -js::INF};
    for (const Vector& p : points) box = {js::min(box[0], p[0]), js::min(box[1], p[1]), js::max(box[2], p[0]), js::max(box[3], p[1])};
    return {std::move(id), std::move(points), box};
}
Path path_of(std::string id, const Points& points) {
    std::vector<Vector> out;
    for (const Pt p : points) out.push_back(at_point(p));
    return path_of(std::move(id), std::move(out));
}

bool change_tag(std::string_view key) { return key == "change" || key.substr(0, 7) == "change:"; }

struct Permission { std::string key, value; std::vector<std::vector<int>> moves; };
std::optional<Permission> permissions(const Road* road, Direction direction, int count, const Diagnose& diagnose) {
    const std::string way = name_of(direction);
    const Fields detail{{"way_id", number(static_cast<double>(road->way->id))}, {"direction", text(way)}};
    const auto unresolved = [&](Fields more) { Fields fields = detail; append(fields, more); diagnose("approximation", "osm_lane_change_tag_unresolved", std::move(fields)); };
    std::vector<std::string> unsupported;
    for (const auto& row : road->tags.rows()) if (change_tag(row.first)) {
        bool known = false;
        for (const std::string_view key : {"change", "change:forward", "change:backward", "change:lanes", "change:lanes:forward", "change:lanes:backward"}) known = known || row.first == key;
        if (!known) unsupported.emplace_back(row.first);
    }
    if (!unsupported.empty() || (road->both_ways && road->tags.has("change:lanes"))) {
        unresolved({{"keys", texts(!unsupported.empty() ? unsupported : std::vector<std::string>{"change:lanes"})}});
        return std::nullopt;
    }
    Permission out;
    for (const std::string& key : {"change:lanes:" + way, std::string(road->both_ways ? "" : "change:lanes"), "change:" + way, std::string("change")}) {
        if (!key.empty() && road->tags.has(key)) { out.key = key; break; }
    }
    if (out.key.empty()) return std::nullopt;
    out.value = std::string(*road->tags.get(out.key));
    const auto values = out.key.substr(0, 12) == "change:lanes" ? split(out.value, '|') : std::vector<std::string_view>(static_cast<std::size_t>(count), out.value);
    bool known = static_cast<int>(values.size()) == count;
    for (const std::string_view value : values) {
        if (value == "yes") out.moves.push_back({-1, 1});
        else if (value == "no") out.moves.push_back({});
        else if (value == "not_left" || value == "only_right") out.moves.push_back({1});
        else if (value == "not_right" || value == "only_left") out.moves.push_back({-1});
        else known = false;
    }
    if (!known) {
        unresolved({{"key", text(out.key)}, {"value", text(out.value)}, {"lane_count", number(count)}});
        return std::nullopt;
    }
    return out;
}

} // namespace

std::vector<Value> lane_changes(const Topology& topology, const Network& network, const std::vector<Road*>& roads, const std::vector<Value>& route_restrictions, const Diagnose& diagnose) {
    std::unordered_set<Id> tagged;
    for (const Road* road : roads) if (std::any_of(road->tags.rows().begin(), road->tags.rows().end(), [](const auto& row) { return change_tag(row.first); })) tagged.insert(road->way->id);
    std::vector<Value> out;
    if (tagged.empty()) return out;
    OrderedMap<std::string, std::vector<const Lane*>> groups;
    std::vector<Path> lanes, controls;
    for (const Lane& lane : topology.lanes) {
        lanes.push_back(path_of(lane.id, *lane.line));
        if (tagged.count(lane.way)) groups[lane.segment_id + ":" + name_of(lane.direction)].push_back(&lane);
    }
    for (const Movement& movement : network.movements) controls.push_back(path_of(movement.id, *movement.path));
    for (const Value& row : network.stop_lines) {
        std::vector<Vector> points;
        for (const Value& p : row->fields[2].second->items) points.push_back({p->items[0]->number, p->items[1]->number, p->items[2]->number});
        controls.push_back(path_of(row->fields[0].second->string, std::move(points)));
    }
    struct Zone { Value value; std::string id, from, to; };
    std::vector<Zone> zones;
    std::unordered_map<std::string, std::optional<Permission>> known;
    for (const auto& group : groups.rows()) {
        const auto& rows = group.second;
        const Lane& first = *rows[0];
        const std::string way = std::to_string(first.way), key = way + ":" + name_of(first.direction);
        auto found = known.find(key);
        if (found == known.end()) found = known.emplace(key, permissions(first.road, first.direction, first.count, diagnose)).first;
        if (!found->second) continue;
        const Permission& permission = *found->second;
        for (const Lane* from : rows) {
            if (!from->allows("car")) continue;
            for (const int move : permission.moves[static_cast<std::size_t>(from->place)]) {
                const auto to = std::find_if(rows.begin(), rows.end(), [&](const Lane* lane) { return lane->place == from->place + move; });
                if (to == rows.end() || !(*to)->allows("car")) continue;
                const Lane& target = **to;
                const Track source_track(*from->line), target_track(*target.line);
                const double end = js::min(source_track.length, target_track.length) - END_MARGIN_M;
                const std::string id = "change:" + from->id + ":" + std::to_string(target.place);
                try {
                    valid(end - END_MARGIN_M >= MIN_CAR_WINDOW_M, "Insufficient lane-change window before the segment boundary");
                    const double width = straight_width(id, *from, source_track, target, target_track, end, lanes, controls);
                    valid(end - END_MARGIN_M >= width * 8 + 5, "Insufficient usable distance for a complete car lane change");
                } catch (const Refused& why) {
                    diagnose("approximation", "osm_lane_change_window_unresolved", {{"way_id", number(static_cast<double>(first.way))}, {"direction", text(name_of(first.direction))},
                        {"from_lane_id", text(from->id)}, {"to_lane_id", text(target.id)}, {"reason", text(why.what())}});
                    continue;
                }
                const auto window = [&] { return array({number(END_MARGIN_M), number(end)}); };
                zones.push_back({object({{"id", text(id)}, {"source_lane_id", text(from->id)}, {"target_lane_id", text(target.id)}, {"source_s_m", window()}, {"target_s_m", window()},
                    {"allowed_types", texts({"car"})}, {"source", text("OpenStreetMap way " + way + " " + permission.key)},
                    {"source_osm_change", object({{"way_id", number(static_cast<double>(first.way))}, {"key", text(permission.key)}, {"value", text(permission.value)}})}}), id, from->id, target.id});
            }
        }
    }
    std::unordered_set<std::string> affected;
    for (const Value& rule : route_restrictions) for (const auto& field : rule->fields) if (field.first == "lane_groups") {
        for (const Value& group : field.second->items) for (const Value& lane : group->items) affected.insert(lane->string);
    }
    for (const Zone& zone : zones) {
        if (!affected.count(zone.from) && !affected.count(zone.to)) out.push_back(zone.value);
        else diagnose("approximation", "lane_change_with_route_restriction_omitted", {{"zone_id", text(zone.id)}});
    }
    return out;
}

} // namespace junction::map::site
