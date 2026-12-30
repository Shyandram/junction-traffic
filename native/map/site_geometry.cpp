// research/site-geometry.mjs, site-forks.mjs and site-road-heights.mjs.
#include <algorithm>
#include <cmath>

#include "js_text.h"
#include "site_model.h"

namespace junction::map::site {
namespace {

constexpr double EPS = 1e-7;
double at_axis(Pt p, int axis) { return axis == 0 ? p->x : axis == 1 ? p->y : p->z; }
Pt interpolate(Store& store, Pt a, Pt b, double fraction) {
    return store.point(a->x + (b->x - a->x) * fraction, a->y + (b->y - a->y) * fraction, a->z + (b->z - a->z) * fraction);
}

} // namespace

bool in_extent(Pt point, const Extent& bound) {
    return point->x >= bound.min[0] && point->x <= bound.max[0] && point->y >= bound.min[1] && point->y <= bound.max[1];
}

std::vector<std::vector<Vertex>> clip_road(Store& store, const std::vector<Vertex>& vertices, const Extent& bound) {
    std::vector<std::vector<Vertex>> pieces;
    std::vector<Vertex> piece;
    const auto finish = [&] { if (piece.size() >= 2) pieces.push_back(std::move(piece)); piece = {}; };
    for (std::size_t i = 1; i < vertices.size(); ++i) {
        const Vertex &first = vertices[i - 1], &last = vertices[i];
        double start = 0, end = 1;
        bool outside = false;
        for (int axis = 0; axis < 2 && !outside; ++axis) {
            const double a = at_axis(first.point, axis), delta = at_axis(last.point, axis) - a, low = bound.min[static_cast<std::size_t>(axis)], high = bound.max[static_cast<std::size_t>(axis)];
            if (std::fabs(delta) < EPS) { outside = a < low || a > high; continue; }
            const double left = (low - a) / delta, right = (high - a) / delta;
            start = js::max(start, js::min(left, right));
            end = js::min(end, js::max(left, right));
        }
        if (outside || !(end > start)) { finish(); continue; }
        if (apart(first.point, last.point) * (end - start) < EPS) continue;
        if (start > 0) finish();
        if (piece.empty()) piece.push_back(start == 0 ? first : Vertex{0, interpolate(store, first.point, last.point, start)});
        piece.push_back(end == 1 ? last : Vertex{0, interpolate(store, first.point, last.point, end)});
        if (end < 1) finish();
    }
    finish();
    return pieces;
}

double road_length(const Points& points) {
    double sum = 0;
    for (std::size_t i = 1; i < points.size(); ++i) sum = sum + apart(points[i - 1], points[i]);
    return sum;
}

Smoothed smooth_bends(Store& store, const Points& points, double least, double aside) {
    constexpr double BEND_RAD = 6 * js::PI / 180;
    Points road;
    for (std::size_t i = 0; i < points.size(); ++i) if (!i || apart(points[i - 1], points[i]) > 1e-3) road.push_back(points[i]);
    const std::size_t n = road.size();
    std::vector<double> turns(n, 0);
    for (std::size_t i = 1; i + 1 < n; ++i) turns[i] = wrap_angle(chord(road[i], road[i + 1]) - chord(road[i - 1], road[i]));
    Points out{road[0]};
    std::vector<double> tight;
    double along = 0;
    for (std::size_t i = 1; i + 1 < n; ++i) {
        const Pt p = road[i];
        const double turn = std::fabs(turns[i]);
        along += apart(road[i - 1], p);
        if (turn <= BEND_RAD) { out.push_back(p); continue; }
        const auto share = [&](std::size_t j) { return j == 0 || j == n - 1 ? 1 : 2; };
        const double room = js::min(apart(road[i - 1], p) / share(i - 1), apart(p, road[i + 1]) / share(i + 1));
        const double radius = js::min(room / js::tan(turn / 2), aside / (1 / js::cos(turn / 2) - 1));
        if (!(radius >= least)) { out.push_back(p); tight.push_back(along); continue; }
        const double tangent = radius * js::tan(turn / 2);
        const int steps = static_cast<int>(std::ceil(turn / BEND_RAD * 2));
        const Pt from = interpolate(store, p, road[i - 1], tangent / apart(p, road[i - 1])), to = interpolate(store, p, road[i + 1], tangent / apart(p, road[i + 1]));
        const double h = chord(from, p), sign = js::sign(turns[i]);
        for (int k = 0; k <= steps; ++k) {
            const double swept = turn * k / steps, length = 2 * radius * js::sin(swept / 2), heading = h + sign * swept / 2;
            const double z = from->z + (to->z - from->z) * k / steps;
            out.push_back(k == steps ? to : store.point(from->x + length * js::cos(heading), from->y + length * js::sin(heading), z));
        }
    }
    if (n > 1) out.push_back(road.back());
    const double gap = out.size() > n ? least * BEND_RAD / 2 : 1e-3;
    Points kept{out[0]};
    for (std::size_t i = 1; i + 1 < out.size(); ++i) if (apart(kept.back(), out[i]) > gap) kept.push_back(out[i]);
    if (out.size() > 1) {
        if (kept.size() > 1 && apart(kept.back(), out.back()) <= gap) kept.pop_back();
        kept.push_back(out.back());
    }
    return {store.line(std::move(kept)), std::move(tight)};
}

Points trim_road(Store& store, const Points& points, double start_m, double end_m) {
    Points result;
    const double limit = road_length(points) - end_m;
    double offset = 0;
    for (std::size_t i = 1; i < points.size(); ++i) {
        const Pt a = points[i - 1], b = points[i];
        const double length = apart(a, b);
        if (length < EPS) continue;
        const double start = js::max(start_m, offset), end = js::min(limit, offset + length);
        if (end - start > EPS) {
            if (result.empty()) result.push_back(interpolate(store, a, b, (start - offset) / length));
            result.push_back(interpolate(store, a, b, (end - offset) / length));
        }
        offset += length;
    }
    return result;
}

Line offset_road(Store& store, Line line, double offset, bool keep_vertices) {
    if (offset == 0) return line;
    const Points& points = *line;
    std::vector<std::array<double, 2>> normals;
    for (std::size_t i = 1; i < points.size(); ++i) {
        const double length = apart(points[i - 1], points[i]);
        normals.push_back({-(points[i]->y - points[i - 1]->y) / length, (points[i]->x - points[i - 1]->x) / length});
    }
    Points result;
    for (std::size_t i = 0; i < points.size(); ++i) {
        require(!normals.empty(), "a road of one point");
        const auto &after = normals[std::min(i, normals.size() - 1)], &before = normals[i ? i - 1 : 0];
        const double nx = before[0] + after[0], ny = before[1] + after[1], divisor = 1 + before[0] * after[0] + before[1] * after[1];
        const double dx = divisor > 0.5 ? nx / divisor : after[0], dy = divisor > 0.5 ? ny / divisor : after[1];
        const Pt p = points[i], moved = store.point(p->x + dx * offset, p->y + dy * offset, p->z);
        if (keep_vertices || result.empty() || apart(result.back(), moved) > EPS) result.push_back(moved);
    }
    return store.line(std::move(result));
}

// cutEnd() of site-stop-clearance.mjs
Line cut_end(Store& store, Line line, double metres) {
    const Points& path = *line;
    std::vector<double> sums;
    for (std::size_t i = 0; i < path.size(); ++i) sums.push_back(i ? sums[i - 1] + apart(path[i - 1], path[i]) : 0);
    const double end = sums.back() - metres;
    std::size_t i = 0;
    while (i < sums.size() && !(sums[i] >= end - 1e-9)) ++i;
    if (!(metres > 0) || i < 1 || i == sums.size()) return line;
    Points out(path.begin(), path.begin() + static_cast<std::ptrdiff_t>(i));
    out.push_back(interpolate(store, path[i - 1], path[i], (end - sums[i - 1]) / (sums[i] - sums[i - 1])));
    return store.line(std::move(out));
}

// ---- site-forks.mjs
namespace {

bool one_way(const Road* road) { return (road->lanes[0] > 0) != (road->lanes[1] > 0); }
bool enters(const Segment* segment, Id node) { return node == (segment->road->lanes[0] > 0 ? segment->last : segment->first); }
Points driven(const Segment* segment, Line points) { return segment->road->lanes[0] > 0 ? *points : reversed(*points); }
int lanes_of(const Segment* segment) { return segment->road->lanes[0] ? segment->road->lanes[0] : segment->road->lanes[1]; }
bool placed(const Road* road) {
    for (const auto& row : road->tags.rows()) if (row.first.substr(0, 9) == "placement") return true;
    return road->tags.is("junction", "roundabout") || road->tags.is("junction", "circular");
}

std::optional<std::vector<double>> fed(const Road* road, std::size_t branches) {
    const auto* tagged = road->tags.get("turn:lanes");
    const auto turns = split(tagged ? *tagged : std::string_view{}, '|');
    const int lanes = road->lanes[0] ? road->lanes[0] : road->lanes[1];
    std::vector<int> starts;
    for (std::size_t i = 0; i < turns.size(); ++i) if (i == 0 || turns[i] != turns[i - 1]) starts.push_back(static_cast<int>(i));
    if (static_cast<int>(turns.size()) != lanes || starts.size() != branches) return std::nullopt;
    std::vector<double> out;
    for (std::size_t i = 0; i < starts.size(); ++i) out.push_back((static_cast<double>(starts[i] + (i + 1 < starts.size() ? starts[i + 1] : lanes)) / 2 - static_cast<double>(lanes) / 2) * LANE_WIDTH_M);
    return out;
}

Points shifted(Store& store, const Points& points, double aside, double taper, double from) {
    constexpr double STEP_M = 2;
    std::vector<double> along{0};
    for (std::size_t i = 1; i < points.size(); ++i) along.push_back(along[i - 1] + apart(points[i - 1], points[i]));
    const double length = along.back();
    std::vector<double> stations = along;
    const auto clear_of = [&](double s, double by) { return std::all_of(along.begin(), along.end(), [&](double a) { return std::fabs(a - s) > by; }); };
    for (double s = STEP_M - js::mod(from, STEP_M); s < js::min(length, taper - from); s += STEP_M) if (clear_of(s, STEP_M / 4)) stations.push_back(s);
    if (taper - from > 0 && taper - from < length && clear_of(taper - from, 1e-3)) stations.push_back(taper - from);
    std::stable_sort(stations.begin(), stations.end());
    Points line;
    for (const double s : stations) {
        std::size_t i = 1;
        while (i < points.size() - 1 && along[i] < s) ++i;
        line.push_back(interpolate(store, points[i - 1], points[i], (s - along[i - 1]) / truthy(along[i] - along[i - 1], 1)));
    }
    Points out;
    for (std::size_t i = 0; i < line.size(); ++i) {
        const double s = from + stations[i];
        if (s >= taper) { out.push_back(line[i]); continue; }
        const Pt a = line[i ? i - 1 : 0], b = line[std::min(line.size() - 1, i + 1)];
        const double long_ = truthy(apart(a, b), 1), move = aside * (1 + js::cos(js::PI * s / taper)) / 2;
        out.push_back(store.point(line[i]->x + (b->y - a->y) / long_ * move, line[i]->y - (b->x - a->x) / long_ * move, line[i]->z));
    }
    return out;
}

} // namespace

void align_forks(Store& store, const std::vector<Segment*>& segments, const Snapshot& map) {
    constexpr double FORK_RAD = js::PI / 3, TAPER = 10, SHORTEST = 4;
    OrderedMap<Id, std::vector<Segment*>> arms;
    std::unordered_map<const Segment*, Line> lines; // as mapped
    for (Segment* segment : segments) {
        arms[segment->first].push_back(segment);
        if (segment->last != segment->first) arms[segment->last].push_back(segment);
        lines.emplace(segment, segment->points);
    }
    for (const auto& [node, here] : arms.rows()) {
        const MapNode* mapped = map.node(node);
        const auto* highway = mapped ? mapped->tags.get("highway") : nullptr;
        if (here.size() < 3 || (highway && !highway->empty()) ||
            std::any_of(here.begin(), here.end(), [](const Segment* s) { return !one_way(s->road) || placed(s->road) || s->first == s->last; })) continue;
        std::vector<Segment*> into, branches;
        for (Segment* segment : here) (enters(segment, node) ? into : branches).push_back(segment);
        if (into.size() != 1 || branches.size() < 2) continue;
        const double came = heading(driven(into[0], lines.at(into[0])), true);
        struct Leaving { Segment* segment; double angle; };
        std::vector<Leaving> leaving;
        for (Segment* segment : branches) leaving.push_back({segment, wrap_angle(heading(driven(segment, lines.at(segment)), false) - came)});
        std::stable_sort(leaving.begin(), leaving.end(), [](const Leaving& a, const Leaving& b) { return b.angle - a.angle < 0; });
        if (std::any_of(leaving.begin(), leaving.end(), [](const Leaving& row) { return std::fabs(row.angle) > FORK_RAD; })) continue;
        const auto groups = fed(into[0]->road, leaving.size());
        struct Move { std::vector<Segment*> chain; double aside, taper; };
        std::vector<Move> moves;
        for (std::size_t index = 0; index < leaving.size(); ++index) {
            Segment* segment = leaving[index].segment;
            const double aside = groups ? (*groups)[index] :
                std::max(0, lanes_of(into[0]) - lanes_of(segment)) * LANE_WIDTH_M * (static_cast<double>(index) / static_cast<double>(leaving.size() - 1) - 0.5);
            std::vector<Segment*> chain{segment};
            for (Segment* at = segment;;) {
                const Id end = at->road->lanes[0] > 0 ? at->last : at->first;
                std::vector<Segment*> next;
                if (const auto* others = arms.find(end)) for (Segment* other : *others) if (other != at) next.push_back(other);
                if (next.size() != 1 || std::find(chain.begin(), chain.end(), next[0]) != chain.end() || !one_way(next[0]->road) || placed(next[0]->road) || enters(next[0], end)) break;
                chain.push_back(at = next[0]);
            }
            double long_ = 0;
            for (const Segment* row : chain) long_ = long_ + road_length(*row->points);
            moves.push_back({chain, aside, js::min(std::fabs(aside) * TAPER, long_)});
        }
        if (std::any_of(moves.begin(), moves.end(), [](const Move& move) { return move.aside != 0 && move.taper < std::fabs(move.aside) * SHORTEST; })) continue;
        for (const Move& move : moves) {
            if (move.aside == 0) continue;
            double from = 0;
            for (Segment* segment : move.chain) {
                const double length = road_length(*segment->points);
                if (from >= move.taper) break;
                Points line = shifted(store, driven(segment, segment->points), move.aside, move.taper, from);
                if (!segment->mapped) segment->mapped = segment->points;
                segment->points = store.line(segment->road->lanes[0] > 0 ? std::move(line) : reversed(line));
                from += length;
            }
        }
    }
}

// ---- site-road-heights.mjs
namespace {

constexpr double CLEARANCE_M = 4.6, RIDER_CLEARANCE_M = 2.5, DECK_M = 1.4, RAMP_GRADE = 0.08, STEEPEST_GRADE = 0.12, LANDING_M = 15;
bool marked(const Tags& tags, std::string_view key) { const auto* value = tags.get(key); return value && *value != "no"; }
double layer_of(const Tags& tags) {
    if (const auto* layer = tags.get("layer")) {
        const std::string_view digits = layer->substr(!layer->empty() && (*layer)[0] == '-');
        if (!digits.empty() && std::all_of(digits.begin(), digits.end(), [](char c) { return c >= '0' && c <= '9'; })) return js::to_number(*layer);
    }
    return marked(tags, "bridge") ? 1 : marked(tags, "tunnel") ? -1 : 0;
}
double step_of(const Tags& tags) {
    const auto* height = tags.get("maxheight:physical");
    if (!height) height = tags.get("maxheight");
    const double mapped = height ? parse_float(*height) : js::NOT_A_NUMBER;
    const bool riders = tags.is("motorcycle", "yes") && (tags.is("vehicle", "no") || tags.is("motorcar", "no"));
    return DECK_M + (!marked(tags, "tunnel") ? CLEARANCE_M : mapped > 0 ? mapped : riders ? RIDER_CLEARANCE_M : CLEARANCE_M);
}
double height_of(const Tags& tags) { return std::fabs(layer_of(tags)) * step_of(tags); }
double side_of(const Tags& tags) {
    const bool roofed = tags.is("tunnel", "building_passage") || tags.is("tunnel", "avalanche_protector");
    return !(marked(tags, "bridge") || (marked(tags, "tunnel") && !roofed)) ? 0 : js::sign(layer_of(tags));
}
std::optional<double> cross_at(Pt a, Pt b, Pt c, Pt d) {
    const auto turn = [](Pt p, Pt q, Pt r) { return (q->x - p->x) * (r->y - p->y) - (q->y - p->y) * (r->x - p->x); };
    const double first = turn(c, d, a), last = turn(c, d, b);
    if (first * last < 0 && turn(a, b, c) * turn(a, b, d) < 0) return first / (first - last);
    return std::nullopt;
}
struct Pair {
    Id a, b;
    bool operator==(const Pair& other) const { return a == other.a && b == other.b; }
};
struct PairHash { std::size_t operator()(const Pair& pair) const { return std::hash<Id>()(pair.a) * 1000003u ^ std::hash<Id>()(pair.b); } };

} // namespace

RoadHeights road_heights(const std::vector<const Way*>& roads, const std::vector<const Way*>& others, const std::function<Pt(Id)>& point,
    const std::unordered_set<Id>& controls, const std::unordered_map<Id, double>& fixed, const std::vector<const Way*>& paths) {
    using Edges = std::unordered_map<Pair, std::vector<std::array<double, 2>>, PairHash>;
    const auto length = [&](Id a, Id b) { return apart(point(a), point(b)); };
    std::vector<const Way*> raised, obstacles;
    for (const Way* way : roads) if (side_of(way->tags) != 0) raised.push_back(way);
    obstacles = roads;
    obstacles.insert(obstacles.end(), others.begin(), others.end());
    struct Crossed { Id a, b; double at; };
    struct Chain { double sign; std::vector<const Way*> ways; OrderedSet<Id> nodes; std::vector<Crossed> crossings;
        bool includes(const Way* way) const { return std::find(ways.begin(), ways.end(), way) != ways.end(); } };
    std::vector<std::shared_ptr<Chain>> chains;
    std::unordered_map<Id, Chain*> chain_of;
    for (const Way* way : raised) {
        const double sign = side_of(way->tags);
        std::vector<std::shared_ptr<Chain>> joined;
        for (const auto& chain : chains) if (chain->sign == sign && std::any_of(way->nodes.begin(), way->nodes.end(), [&](Id id) { return chain->nodes.has(id); })) joined.push_back(chain);
        const auto chain = joined.empty() ? std::make_shared<Chain>(Chain{sign, {}, {}, {}}) : joined[0];
        if (joined.empty()) chains.push_back(chain);
        for (std::size_t i = 1; i < joined.size(); ++i) {
            chain->ways.insert(chain->ways.end(), joined[i]->ways.begin(), joined[i]->ways.end());
            for (const Id id : joined[i]->nodes.rows()) chain->nodes.add(id);
            chains.erase(std::find(chains.begin(), chains.end(), joined[i]));
        }
        chain->ways.push_back(way);
        for (const Id id : way->nodes) chain->nodes.add(id);
    }
    std::vector<const Way*> with_paths = obstacles;
    with_paths.insert(with_paths.end(), paths.begin(), paths.end());
    for (const auto& chain : chains) {
        for (const Way* way : chain->ways) for (std::size_t i = 1; i < way->nodes.size(); ++i) {
            const Id a = way->nodes[i - 1], b = way->nodes[i];
            for (const Way* other : chain->sign > 0 && way->tags.has("layer") ? with_paths : obstacles) {
                if (chain->includes(other) || std::any_of(other->nodes.begin(), other->nodes.end(), [&](Id id) { return std::find(way->nodes.begin(), way->nodes.end(), id) != way->nodes.end(); })) continue;
                const double layer = layer_of(other->tags);
                if (chain->sign > 0 ? layer < 0 || layer >= layer_of(way->tags) || side_of(other->tags) < 0 : layer <= layer_of(way->tags) || side_of(other->tags) < 0) continue;
                for (std::size_t j = 1; j < other->nodes.size(); ++j) {
                    if (const auto at = cross_at(point(a), point(b), point(other->nodes[j - 1]), point(other->nodes[j]))) chain->crossings.push_back({a, b, *at});
                }
            }
        }
        for (const Id id : chain->nodes.rows()) { const bool had = chain_of.count(id); chain_of[id] = had ? nullptr : chain.get(); }
    }
    const auto keeps = [](const Chain& chain) { return chain.sign < 0 || !chain.crossings.empty(); };
    std::unordered_set<Id> level;
    for (const Way* way : roads) if (side_of(way->tags) == 0) level.insert(way->nodes.begin(), way->nodes.end());
    for (const auto& [id, chain] : chain_of) if (!chain || !keeps(*chain)) level.insert(id);
    RoadHeights out;
    auto edges = std::make_shared<Edges>();
    struct Beside { Id to; const Way* way; };
    std::unordered_map<Id, std::vector<Beside>> beside;
    for (const Way* way : roads) for (std::size_t i = 1; i < way->nodes.size(); ++i) {
        beside[way->nodes[i - 1]].push_back({way->nodes[i], way});
        beside[way->nodes[i]].push_back({way->nodes[i - 1], way});
    }
    struct Step { Id a, b; const Way* way; double size; };
    struct Approach { Id id; std::vector<Step> path; double total; };
    const auto approach = [&](const Chain& chain, Id start, double need) {
        Approach found{start, {}, 0};
        Id at = start, before = 0;
        while (found.total < need) {
            const auto& ways = beside[at];
            if (at != start && (ways.size() != 2 || controls.count(at))) break;
            std::vector<Beside> step;
            for (const Beside& row : ways) if (row.to != before && !chain.includes(row.way)) step.push_back(row);
            if (step.size() != 1 || (at == start && ways.size() != 2) || side_of(step[0].way->tags) != 0 || fixed.count(step[0].to)) break;
            const double size = length(at, step[0].to);
            found.path.push_back({at, step[0].to, step[0].way, size});
            before = at;
            at = step[0].to;
            found.total = found.total + size;
        }
        return found;
    };
    const auto keep_level = [&](const Chain& chain, const char* why) {
        for (const Way* way : chain.ways) out.structures[way->id] = {0, 0, false, why};
        level.insert(chain.nodes.rows().begin(), chain.nodes.rows().end());
    };
    for (const auto& held : chains) {
        const Chain& chain = *held;
        if (!keeps(chain)) { keep_level(chain, "nothing_mapped_beneath"); continue; }
        const auto node_height = [&](Id id) {
            std::vector<const Way*> own;
            for (const Way* way : chain.ways) if (std::find(way->nodes.begin(), way->nodes.end(), id) != way->nodes.end()) own.push_back(way);
            double sum = 0;
            for (const Way* way : own) sum = sum + height_of(way->tags) / static_cast<double>(own.size());
            return sum;
        };
        double full = -js::INF;
        for (const Way* way : chain.ways) full = js::max(full, height_of(way->tags));
        struct Fitted { std::unordered_map<Id, double> far; double landing, grade; bool short_of, fits; };
        const auto fit = [&] {
            Fitted fitted{};
            auto& far = fitted.far;
            std::unordered_map<Id, std::vector<std::pair<Id, double>>> next;
            for (const Way* way : chain.ways) for (std::size_t i = 1; i < way->nodes.size(); ++i) {
                const Id a = way->nodes[i - 1], b = way->nodes[i];
                const double size = length(a, b);
                next[a].emplace_back(b, size);
                next[b].emplace_back(a, size);
            }
            std::vector<Id> open;
            for (const Id id : chain.nodes.rows()) if (level.count(id)) open.push_back(id);
            for (const Id id : open) far[id] = 0;
            const auto out_of = [&](Id id) { const auto at = far.find(id); return at == far.end() ? js::INF : at->second; };
            while (!open.empty()) {
                const Id from = open.back();
                open.pop_back();
                for (const auto& [to, size] : next[from]) if (far[from] + size < out_of(to)) { const double d = far[from] + size; far[to] = d; open.push_back(to); }
            }
            double reach;
            if (!chain.crossings.empty()) {
                reach = js::INF;
                for (const auto& [a, b, at] : chain.crossings) reach = js::min(reach, js::min(out_of(a) + at * length(a, b), out_of(b) + (1 - at) * length(a, b)));
            } else {
                reach = 0;
                for (const Way* way : chain.ways) for (std::size_t i = 1; i < way->nodes.size(); ++i) {
                    const Id a = way->nodes[i - 1], b = way->nodes[i];
                    const double middle = (out_of(a) + out_of(b) + length(a, b)) / 2;
                    if (std::isfinite(middle)) reach = js::max(reach, middle);
                }
            }
            const double room = !far.empty() ? reach : js::INF;
            fitted.landing = js::min(LANDING_M, 0.2 * room);
            fitted.grade = js::min(STEEPEST_GRADE, js::max(RAMP_GRADE, full / (room - fitted.landing)));
            fitted.short_of = !chain.crossings.empty() && fitted.grade * (room - fitted.landing) < full - 0.01;
            fitted.fits = RAMP_GRADE * (room - fitted.landing) >= full - 0.01;
            return fitted;
        };
        Fitted fitted = fit();
        if (chain.crossings.empty() && !fitted.fits) { keep_level(chain, "too_short_and_nothing_mapped_above"); continue; }
        if (chain.sign > 0 && fitted.short_of) {
            std::vector<Approach> found;
            for (const Id id : chain.nodes.rows()) {
                if (!level.count(id) || std::any_of(roads.begin(), roads.end(), [&](const Way* way) {
                        return !chain.includes(way) && side_of(way->tags) != 0 && std::find(way->nodes.begin(), way->nodes.end(), id) != way->nodes.end(); })) continue;
                Approach row = approach(chain, id, full / RAMP_GRADE + LANDING_M);
                if (row.total - LANDING_M >= full / STEEPEST_GRADE) found.push_back(std::move(row));
            }
            for (const Approach& row : found) level.erase(row.id);
            for (const Approach& row : found) {
                const double grade = js::max(RAMP_GRADE, full / (row.total - LANDING_M));
                const auto at = [&](double s) { return chain.sign * js::max(0, full - grade * s); };
                double done = 0;
                for (const Step& step : row.path) {
                    if (done < full / grade) out.approaches.insert(step.way->id);
                    const double head = full / grade - done;
                    if (head > 0.01 && head < step.size - 0.01) (*edges)[{step.a, step.b}] = {{head / step.size, 0}};
                    done += step.size;
                    if (at(done) != 0) out.heights[step.b] = at(done);
                }
            }
            if (!found.empty()) fitted = fit();
        }
        const auto& [far, landing, grade, short_of, fits] = fitted;
        (void)fits;
        const bool reached = !far.empty();
        const auto far_of = [&far = far](Id id) { const auto at = far.find(id); return at == far.end() ? js::INF : at->second; };
        const auto z = [&, landing = landing, grade = grade](double distance, double height) { return chain.sign * js::min(height, reached ? js::max(0, distance - landing) * grade : js::INF); };
        for (const Id id : chain.nodes.rows()) if (!level.count(id)) out.heights[id] = z(far_of(id), node_height(id));
        for (const Way* way : chain.ways) {
            out.structures[way->id] = {chain.sign * full, grade, short_of, nullptr};
            for (std::size_t i = 1; i < way->nodes.size(); ++i) {
                const Id a = way->nodes[i - 1], b = way->nodes[i];
                const double size = length(a, b), da = far_of(a), db = far_of(b);
                const auto height = [&](Id id) { return level.count(id) ? height_of(way->tags) : node_height(id); };
                const double ha = height(a), hb = height(b);
                std::vector<double> stations{(db + size - da) / 2};
                for (const auto& [start, way_] : {std::pair<double, double>{da, 1}, {db + size, -1}}) {
                    stations.push_back(way_ * (landing - start));
                    const double slope = way_ * grade - (hb - ha) / size;
                    if (slope != 0 && !std::isnan(slope)) stations.push_back((ha - (start - landing) * grade) / slope);
                }
                std::vector<double> inside;
                for (const double s : stations) if (s > 0.01 && s < size - 0.01 && std::find(inside.begin(), inside.end(), s) == inside.end()) inside.push_back(s);
                std::stable_sort(inside.begin(), inside.end());
                std::vector<std::array<double, 2>> extra;
                for (const double s : inside) extra.push_back({s / size, z(js::min(da + s, db + size - s), ha + (hb - ha) * s / size)});
                if (std::any_of(extra.begin(), extra.end(), [](const auto& row) { return std::fabs(row[1]) > 0; })) (*edges)[{a, b}] = std::move(extra);
            }
        }
    }
    out.between = [edges, fixed](Id a, Id b) -> std::vector<std::array<double, 2>> {
        if (fixed.count(a) || fixed.count(b)) return {};
        if (const auto at = edges->find({a, b}); at != edges->end()) return at->second;
        std::vector<std::array<double, 2>> back;
        if (const auto at = edges->find({b, a}); at != edges->end()) for (auto row = at->second.rbegin(); row != at->second.rend(); ++row) back.push_back({1 - (*row)[0], (*row)[1]});
        return back;
    };
    return out;
}

} // namespace junction::map::site
