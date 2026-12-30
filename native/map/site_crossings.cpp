// research/site-crossings.mjs, what splits a road for walkers in site-walkers.mjs, and site-pedestrian-network.mjs.
#include <algorithm>
#include <cmath>

#include "js_text.h"
#include "site_model.h"

namespace junction::map::site {

const std::string_view* Walk::tag(Id id, std::string_view key) const {
    if (const auto* own = roads.node(id)) if (const auto* value = own->tags.get(key)) return value;
    const auto* other = walk.node(id);
    return other ? other->tags.get(key) : nullptr;
}

Walk read_walk(const Snapshot& roads, const Snapshot& walk, const std::vector<Road*>& driven, std::function<Pt(const MapNode&)> project) {
    Walk out{roads, walk, std::move(project), {}, {}};
    for (const Road* road : driven) {
        const OrderedSet<Id> nodes(road->way->nodes.begin(), road->way->nodes.end());
        for (const Id id : nodes.rows()) {
            auto& at = out.roads_at[id];
            if (at.empty()) out.order.push_back(id);
            at.push_back(road);
        }
    }
    return out;
}

namespace {

bool says(const std::string_view* value, std::initializer_list<std::string_view> words) {
    return value && std::find(words.begin(), words.end(), *value) != words.end();
}
using TagOf = std::function<const std::string_view*(std::string_view)>;
int kind_of(const std::vector<TagOf>& tags) {
    for (const auto& t : tags) if (says(t("crossing"), {"traffic_signals"}) || says(t("crossing:signals"), {"yes"})) return 2;
    if (!std::any_of(tags.begin(), tags.end(), [](const TagOf& t) {
            const auto* markings = t("crossing:markings");
            return says(t("crossing"), {"zebra", "marked", "uncontrolled"}) || (markings && !markings->empty() && *markings != "no"); })) return 0;
    const auto any = [&](std::string_view key, std::string_view word) { return std::any_of(tags.begin(), tags.end(), [&](const TagOf& t) { return says(t(key), {word}); }); };
    return any("highway", "traffic_signals") && !any("crossing", "uncontrolled") ? 2 : 1;
}
bool stops_before(int kind, const TagOf& tags) { return kind == 2 || (!says(tags("crossing"), {"unmarked"}) && !says(tags("crossing:markings"), {"no", "surface"})); }

} // namespace

Mapped mapped_crossings(Store& store, const Walk& walk, const std::vector<Road*>& driven, const Extent& bound) {
    constexpr double RING_CLEAR = 25;
    std::unordered_map<Id, Pt> flat;
    const auto at = [&](Id id) { // the points of one crossing are its own
        auto& known = flat[id];
        if (!known) known = walk.project(*walk.known(id));
        return known;
    };
    const auto tags_of = [&](Id id) -> TagOf { return [&walk, id](std::string_view key) { return walk.tag(id, key); }; };
    Mapped out;
    std::unordered_set<Id> claimed;
    std::vector<const Way*> ways;
    for (const Way& way : walk.walk.ways) if (way.has_nodes) ways.push_back(&way);
    std::stable_sort(ways.begin(), ways.end(), [](const Way* a, const Way* b) { return a->id < b->id; });
    for (const Way* way : ways) {
        const Tags& tags = way->tags;
        if (!says(tags.get("highway"), {"footway", "path", "cycleway"}) || (!tags.is("footway", "crossing") && !tags.is("cycleway", "crossing"))) continue;
        if (tags.is("foot", "no")) continue;
        const auto* layer = tags.get("layer");
        if (!std::all_of(way->nodes.begin(), way->nodes.end(), [&](Id id) { return walk.known(id) != nullptr; }) || (layer && !layer->empty() && *layer != "0")) continue;
        Points line;
        for (const Id id : way->nodes) line.push_back(at(id));
        if (std::none_of(line.begin(), line.end(), [&](Pt p) { return in_extent(p, bound); })) continue;
        Crossing crossing{};
        crossing.id = way->id;
        crossing.way = way;
        std::vector<TagOf> sets{[&tags](std::string_view key) { return tags.get(key); }};
        for (const Id id : way->nodes) if (walk.roads_at.count(id)) {
            crossing.shared.push_back(id);
            claimed.insert(id);
            sets.push_back(tags_of(id));
        }
        require(!line.empty(), "a crossing without nodes");
        crossing.line = store.line(std::move(line));
        crossing.kind = kind_of(sets);
        crossing.stops = stops_before(crossing.kind, sets[0]);
        out.mapped.push_back(std::move(crossing));
    }
    for (const Id id : walk.order) {
        const auto& own = walk.roads_at.at(id);
        if (claimed.count(id) || !says(walk.tag(id, "highway"), {"crossing"}) || own.size() != 1) continue;
        const auto& nodes = own[0]->way->nodes;
        const std::size_t i = static_cast<std::size_t>(std::find(nodes.begin(), nodes.end(), id) - nodes.begin());
        const Pt here = at(id);
        if (!in_extent(here, bound)) continue;
        const Pt before = at(nodes[i ? i - 1 : 0]), after = at(nodes[std::min(nodes.size() - 1, i + 1)]);
        const double length = apart(before, after);
        if (length == 0 || std::isnan(length)) continue;
        const double nx = -(after->y - before->y) / length, ny = (after->x - before->x) / length;
        const auto across = [&](double reach) {
            return store.line({store.point(here->x - nx * reach, here->y - ny * reach, 0), store.point(here->x + nx * reach, here->y + ny * reach, 0)});
        };
        Crossing crossing{};
        crossing.id = id;
        crossing.line = across(2);
        crossing.wide = across(20);
        crossing.road_way = own[0]->way->id;
        crossing.shared = {id};
        crossing.kind = kind_of({tags_of(id)});
        crossing.stops = stops_before(crossing.kind, tags_of(id));
        out.mapped.push_back(std::move(crossing));
    }
    std::unordered_map<Id, double> from_ring;
    std::vector<Id> open;
    for (const Road* road : driven) if (says(road->way->tags.get("junction"), {"roundabout", "circular"})) {
        for (const Id id : road->way->nodes) if (from_ring.emplace(id, 0).second) open.push_back(id);
    }
    const bool rings = !open.empty();
    while (!open.empty()) {
        const Id id = open.back();
        open.pop_back();
        const auto ways_at = walk.roads_at.find(id);
        require(ways_at != walk.roads_at.end(), "a ring node without a road");
        for (const Road* road : ways_at->second) {
            const auto& nodes = road->way->nodes;
            for (std::size_t i = 0; i < nodes.size(); ++i) {
                const Id next = nodes[i];
                if (((i == 0 || nodes[i - 1] != id) && (i + 1 >= nodes.size() || nodes[i + 1] != id)) || !walk.known(next)) continue;
                const double d = from_ring[id] + apart(at(id), at(next));
                const auto had = from_ring.find(next);
                if (d <= RING_CLEAR && d < (had == from_ring.end() ? js::INF : had->second)) { from_ring[next] = d; open.push_back(next); }
            }
        }
    }
    if (rings) for (const Crossing& crossing : out.mapped) {
        std::vector<Id> shared = crossing.shared;
        if (shared.empty()) {
            const P mid{(crossing.line->front()->x + crossing.line->back()->x) / 2, (crossing.line->front()->y + crossing.line->back()->y) / 2, 0};
            Id best = 0;
            for (const Id id : walk.order) if (walk.known(id) && (!best || apart(at(id), &mid) < apart(at(best), &mid))) best = id;
            require(best != 0, "no road by a crossing");
            shared.push_back(best);
        }
        if (std::any_of(shared.begin(), shared.end(), [&](Id id) { return from_ring.count(id) != 0; })) out.ringed.insert(&crossing);
    }
    return out;
}

// prepareSiteWalkers(): only which nodes split the road and which have a signal of their own; the rest is JavaScript's.
Walkers prepare_walkers(const Walk& walk, const Mapped& all, const Extent& bound, const Diagnose& diagnose) {
    constexpr double SPLIT_FROM = 25;
    Walkers out;
    std::vector<const Crossing*> bindable;
    for (const Crossing& crossing : all.mapped) {
        if (crossing.kind) bindable.push_back(&crossing);
        else diagnose("approximation", "walk_crossing_unmarked_unbound", {{"way_id", number(static_cast<double>(crossing.id))}});
    }
    std::unordered_map<Id, Pt> flat;
    const auto at = [&](Id id) { auto& known = flat[id]; if (!known) known = walk.project(*walk.known(id)); return known; };
    const auto roads_at = [&](Id id) -> std::size_t { const auto found = walk.roads_at.find(id); return found == walk.roads_at.end() ? 0 : found->second.size(); };
    const auto cut = [&](Id id) { return roads_at(id) > 1 || says(walk.tag(id, "highway"), {"traffic_signals", "stop", "give_way"}); };
    struct Run { double length; bool signal; };
    for (const Crossing* crossing : bindable) for (const Id id : crossing->shared) {
        const auto& nodes = walk.roads_at.at(id)[0]->way->nodes;
        const auto i = std::find(nodes.begin(), nodes.end(), id) - nodes.begin();
        const auto run = [&](std::ptrdiff_t step) {
            double length = 0;
            for (std::ptrdiff_t k = i; k + step >= 0 && k + step < static_cast<std::ptrdiff_t>(nodes.size()); k += step) {
                const Id here = nodes[static_cast<std::size_t>(k)], next = nodes[static_cast<std::size_t>(k + step)];
                if (!in_extent(at(next), bound)) break;
                length += apart(at(here), at(next));
                if (cut(next)) return Run{length, says(walk.tag(next, "highway"), {"traffic_signals"})};
            }
            return Run{length, false};
        };
        const Run back = run(-1), forward = run(1);
        if (all.ringed.count(crossing) || back.length <= SPLIT_FROM || forward.length <= SPLIT_FROM || !walk.roads.node(id)) continue;
        out.split.insert(id);
        if (crossing->kind == 2 && !says(walk.tag(id, "highway"), {"traffic_signals"}) && !back.signal && !forward.signal) out.controls[id] = crossing->id;
    }
    for (const Crossing* crossing : bindable) if (all.ringed.count(crossing)) {
        diagnose("approximation", "walk_crossing_unbound", {{"way_id", number(static_cast<double>(crossing->id))}, {"reason", text("roundabout_approach")}});
    }
    return out;
}

namespace {
struct Box { double x0 = js::INF, y0 = js::INF, x1 = -js::INF, y1 = -js::INF; };
Box box_of(const Points& line) { // a metre wider all round
    Box box;
    for (const Pt p : line) box = {js::min(box.x0, p->x - 1), js::min(box.y0, p->y - 1), js::max(box.x1, p->x + 1), js::max(box.y1, p->y + 1)};
    return box;
}
} // namespace

std::vector<double> crossing_stations(const Points& line, const Points& across, const Kerbs* kerbs) {
    constexpr double ACROSS_SIN = 0.5;
    std::vector<double> found;
    const Box box = box_of(across);
    double at = 0;
    for (std::size_t i = 1; i < line.size(); ++i) {
        const Pt a = line[i - 1], b = line[i];
        const double ux = b->x - a->x, uy = b->y - a->y, length = js::hypot(ux, uy);
        const bool clear = (a->x < box.x0 && b->x < box.x0) || (a->x > box.x1 && b->x > box.x1) || (a->y < box.y0 && b->y < box.y0) || (a->y > box.y1 && b->y > box.y1);
        const auto through = [&] {
            double least = js::INF, most = -js::INF;
            for (const Pt p : across) {
                const double side = (ux * (p->y - a->y) - uy * (p->x - a->x)) / length;
                least = js::min(least, side);
                most = js::max(most, side);
            }
            return least <= kerbs->right && most >= kerbs->left;
        };
        if (!clear) for (std::size_t j = 1; j < across.size(); ++j) {
            const Pt c = across[j - 1];
            const double vx = across[j]->x - c->x, vy = across[j]->y - c->y, k = ux * vy - uy * vx;
            if (k == 0 || std::isnan(k) || (std::fabs(k) <= ACROSS_SIN * length * js::hypot(vx, vy) && !(kerbs && through()))) continue;
            const double t = ((c->x - a->x) * vy - (c->y - a->y) * vx) / k, s = ((c->x - a->x) * uy - (c->y - a->y) * ux) / k;
            if (t >= 0 && t <= 1 && s >= 0 && s <= 1) found.push_back(at + t * length);
        }
        at += length;
    }
    return found;
}

namespace {
Kerbs road_kerbs(const Lane& lane, const std::vector<Lane*>& piece) {
    const Points& line = *lane.line;
    Kerbs out{js::INF, -js::INF};
    for (const Lane* other : piece) {
        const Points& points = *other->line;
        const Pt a = points[(points.size() - 1) >> 1], b = points[points.size() >> 1];
        const double px = (a->x + b->x) / 2, py = (a->y + b->y) / 2;
        double best = js::NOT_A_NUMBER, side = 0;
        for (std::size_t i = 1; i < line.size(); ++i) {
            const Pt c = line[i - 1];
            const double ux = line[i]->x - c->x, uy = line[i]->y - c->y, length = truthy(js::hypot(ux, uy), 1);
            const double t = js::max(0, js::min(1, ((px - c->x) * ux + (py - c->y) * uy) / (length * length)));
            const double away = js::hypot(px - c->x - ux * t, py - c->y - uy * t);
            if (i == 1 || away < best) { best = away; side = js::sign(ux * (py - c->y) - uy * (px - c->x)); }
        }
        for (const double offset : {side * best - other->width / 2, side * best + other->width / 2}) { out.right = js::min(out.right, offset); out.left = js::max(out.left, offset); }
    }
    return out;
}
double lane_length(Line line) { return road_length(*line); }
Line reversed_line(Store& store, Line line) { return store.line(reversed(*line)); }
} // namespace

int cut_crossing_ends(Store& store, std::deque<Lane>& lanes, const std::vector<const Crossing*>& crossings,
    const std::function<std::optional<EndRule>(const Lane&, bool tail)>& rule, const std::function<bool(const Lane&, Id way)>& covers,
    std::vector<ShortEnd>& short_ends, std::unordered_set<const Lane*>& governed) {
    constexpr double SHORT_LANE_M = 1, REACH = 8;
    OrderedMap<std::string, std::vector<Lane*>> groups, pieces;
    std::unordered_set<Id> starts, entered;
    for (Lane& lane : lanes) {
        groups[lane.segment_id + ":" + name_of(lane.direction)].push_back(&lane);
        pieces[lane.segment_id].push_back(&lane);
        starts.insert(lane.start);
        entered.insert(lane.end);
    }
    std::unordered_map<const Crossing*, Box> boxes;
    for (const Crossing* crossing : crossings) boxes.emplace(crossing, box_of(*crossing->reach()));
    int moved = 0;
    for (const auto& group_row : groups.rows()) {
        const auto& group = group_row.second;
        double head = 0, tail = 0, least = 0;
        bool ruled = false;
        for (Lane* lane : group) {
            if (lane->road->kind != "road") continue;
            const Points& line = *lane->line;
            const double length = road_length(line);
            const auto at_tail = rule(*lane, true), at_head = rule(*lane, false);
            if (!at_tail && !at_head) continue;
            const auto on = [&](Pt p, Pt q) { return store.point(p->x + (p->x - q->x) / apart(p, q) * REACH, p->y + (p->y - q->y) / apart(p, q) * REACH, 0); };
            Points longer{on(line[0], line[1])};
            longer.insert(longer.end(), line.begin(), line.end());
            longer.push_back(on(line.back(), line[line.size() - 2]));
            const Line long_ = store.line(std::move(longer));
            std::array<double, 3> off{};
            for (std::size_t i = 0; i < 3; ++i) off[i] = (i == 0 ? 0 : i == 1 ? -1 : 1) * (lane->width / 2 - 0.25);
            const Box own = box_of(*long_);
            const double by = std::fabs(lane->width);
            std::array<Line, 3> sides{};
            Kerbs kerbs{};
            for (const Crossing* crossing : crossings) {
                if (crossing->road_way && !covers(*lane, crossing->road_way)) continue;
                const Box& box = boxes.at(crossing);
                if (box.x0 > own.x1 + by || box.x1 < own.x0 - by || box.y0 > own.y1 + by || box.y1 < own.y0 - by) continue;
                if (!sides[0]) {
                    for (std::size_t i = 0; i < 3; ++i) sides[i] = off[i] != 0 ? offset_road(store, long_, off[i], true) : long_;
                    kerbs = road_kerbs(*lane, *pieces.find(lane->segment_id));
                }
                double first = js::INF, last = -js::INF;
                bool any = false;
                for (std::size_t i = 0; i < 3; ++i) {
                    const Kerbs moved_kerbs{kerbs.right - off[i], kerbs.left - off[i]};
                    for (const double s : crossing_stations(*sides[i], *crossing->reach(), &moved_kerbs)) {
                        any = true;
                        first = js::min(first, s - REACH);
                        last = js::max(last, s - REACH);
                    }
                }
                if (!any) continue;
                const bool tailward = at_tail && (!at_head || (at_head->join && !at_tail->path && length - first < CROSSING_REACH_M) || length - first <= first || length - first < at_tail->min);
                if (tailward) {
                    if (length - first < CROSSING_REACH_M && first - length < at_tail->min) {
                        ruled = true;
                        tail = js::max(tail, length - first + at_tail->normal);
                        if (!at_tail->path) least = js::max(least, length - first + at_tail->min);
                    }
                } else if (at_head && last < CROSSING_REACH_M && last > -at_head->min) head = js::max(head, last + at_head->min);
            }
        }
        if (ruled) governed.insert(group.begin(), group.end());
        if (head == 0 && tail == 0) continue;
        if (!entered.count(group[0]->start)) head = 0;
        if (!starts.count(group[0]->end)) tail = least = 0;
        const double keep = entered.count(group[0]->start) ? SHORT_LANE_M : ENTRY_LANE_M;
        for (Lane* lane : group) {
            const double length = lane_length(lane->line), room = js::max(0, length - keep), end = js::min(tail, room), start = js::min(head, room - end);
            if (least > end + 1e-6) short_ends.push_back({lane->segment_id, lane->direction, true, head + tail + CAR_LENGTH_M - length});
            if (head > start + 1e-6) short_ends.push_back({lane->segment_id, lane->direction, false, head + tail + CAR_LENGTH_M - length});
            if (!(end > 0 || start > 0)) continue;
            ++moved;
            lane->line = reversed_line(store, cut_end(store, reversed_line(store, cut_end(store, lane->line, end)), start));
        }
    }
    return moved;
}

bool join_short_pieces(Store& store, std::vector<Segment*>& segments, const std::function<bool(const Segment*)>& is_short, const std::function<bool(Id)>& free,
    const std::function<bool(const Segment*)>& held, const std::function<void(Segment* gone, Segment* kept, Id node, Id far)>& replaced) {
    const std::size_t before = segments.size();
    std::unordered_map<Id, std::vector<Segment*>> arms;
    for (Segment* piece : segments) { arms[piece->first].push_back(piece); arms[piece->last].push_back(piece); }
    std::unordered_map<const Road*, std::string> texts;
    const auto drive = [&](const Road* road) -> const std::string& {
        std::string& text = texts[road];
        if (text.empty()) {
            const auto quoted = [](const std::string_view* value) { return value ? js::quoted(*value) : std::string("null"); };
            text = road->kind + "," + js::number_text(road->layer);
            for (const Types types : road->allowed) { text += ",["; for (const auto& type : *types) text += type + ","; text += "]"; }
            text += "," + quoted(road->tags.get("highway")) + "," + quoted(road->tags.get("junction")) + "," + (road->speed ? js::number_text(*road->speed) : "null");
        }
        return text;
    };
    const auto arms_at = [&](Id id) -> const std::vector<Segment*>* { const auto at = arms.find(id); return at == arms.end() ? nullptr : &at->second; };
    for (bool joined = true; joined;) {
        joined = false;
        std::vector<Segment*> crumbs;
        for (Segment* piece : segments) if (is_short(piece)) crumbs.push_back(piece);
        for (Segment* crumb : crumbs) {
            struct Found { Id node; Segment* other; };
            std::vector<Found> found;
            for (const Id node : {crumb->first, crumb->last}) {
                const auto* here = arms_at(node);
                if (!here || here->size() != 2) continue;
                std::vector<Segment*> others;
                for (Segment* piece : *here) if (piece != crumb) others.push_back(piece);
                if (others.size() != 1 || !free(node)) continue;
                Segment* other = others[0];
                const bool flipped = (other->first == node) == (crumb->first == node);
                const auto &mine = crumb->road->lanes, &theirs = other->road->lanes;
                if (!(held(crumb) && held(other)) && !crumb->profile && !other->profile && other->first != other->last && drive(other->road) == drive(crumb->road) &&
                    theirs[0] == mine[flipped ? 1 : 0] && theirs[1] == mine[flipped ? 0 : 1]) found.push_back({node, other});
            }
            if (found.empty()) continue;
            const Found best = found.size() == 1 || road_length(*found[0].other->points) >= road_length(*found[1].other->points) ? found[0] : found[1];
            const Id node = best.node;
            Segment *kept = held(crumb) ? crumb : best.other, *gone = held(crumb) ? best.other : crumb;
            const Id far = gone->first == node ? gone->last : gone->first;
            if (far == (kept->first == node ? kept->last : kept->first)) continue;
            const Points tail = gone->first == node ? *gone->points : reversed(*gone->points);
            Points points;
            if (kept->last == node) {
                points = *kept->points;
                points.insert(points.end(), tail.begin() + 1, tail.end());
                kept->last = far;
            } else {
                points = reversed(tail);
                points.insert(points.end(), kept->points->begin() + 1, kept->points->end());
                kept->first = far;
            }
            kept->points = store.line(std::move(points));
            OrderedSet<Id> covers;
            for (const Segment* piece : {kept, gone}) {
                if (piece->covers) for (const Id way : piece->covers->rows()) covers.add(way);
                else covers.add(piece->road->way->id);
            }
            kept->covers = std::move(covers);
            segments.erase(std::find(segments.begin(), segments.end(), gone));
            arms.erase(node);
            for (Segment*& piece : arms.at(far)) if (piece == gone) piece = kept;
            replaced(gone, kept, node, far);
            joined = true;
            break;
        }
    }
    return segments.size() < before;
}

bool slide_cut(Store& store, const OrderedMap<Id, std::vector<Segment*>>& arms, Segment* piece, Id node, double by, const std::function<bool(Id)>& passable) {
    const auto directions = [](const Segment* segment, bool flipped) {
        const bool forward = segment->road->lanes[0] > 0, backward = segment->road->lanes[1] > 0;
        return flipped ? std::pair<bool, bool>{backward, forward} : std::pair<bool, bool>{forward, backward};
    };
    struct Link { Segment* segment; bool away; };
    std::vector<Link> chain;
    const auto want = directions(piece, piece->last == node);
    Id at = node;
    const Segment* from = piece;
    double total = 0;
    while (total < by + CAR_LENGTH_M) {
        const auto* here = arms.find(at);
        Segment* next = nullptr;
        if (here) for (Segment* segment : *here) if (segment != from) { next = segment; break; }
        if (!passable(at) || !here || here->size() != 2 || !next || next == piece || chain.size() > 5) return false;
        const bool away = next->first == at;
        if (next->road->kind != piece->road->kind || next->road->layer != piece->road->layer || next->profile || piece->profile || directions(next, away) != want) return false;
        chain.push_back({next, away});
        total += road_length(*next->points);
        from = next;
        at = away ? next->last : next->first;
    }
    std::vector<Points> parts;
    for (auto link = chain.rbegin(); link != chain.rend(); ++link) parts.push_back(link->away ? reversed(*link->segment->points) : *link->segment->points);
    parts.push_back(piece->first == node ? *piece->points : reversed(*piece->points));
    Points line;
    std::vector<double> ends{0};
    for (std::size_t i = 0; i < parts.size(); ++i) {
        line.insert(line.end(), parts[i].begin() + (i ? 1 : 0), parts[i].end());
        ends.push_back(ends.back() + road_length(parts[i]));
    }
    const double length = road_length(line), last = ends[chain.size()], kept = (last - by) / last;
    const auto cut = [&](double a, double b) { return trim_road(store, line, a, length - b); };
    for (std::size_t i = 0; i < chain.size(); ++i) {
        const Link& link = chain[chain.size() - 1 - i];
        const Points points = cut(ends[i] * kept, ends[i + 1] * kept);
        link.segment->points = store.line(link.away ? reversed(points) : points);
    }
    const Points grown = cut(last - by, length);
    piece->points = store.line(piece->first == node ? grown : reversed(grown));
    OrderedSet<Id> covers;
    covers.add(piece->road->way->id);
    for (const Link& link : chain) covers.add(link.segment->road->way->id);
    piece->covers = std::move(covers);
    return true;
}

// ---- site-pedestrian-network.mjs, and retainSafeSiteRefuges() of site-pedestrian-crossings.mjs

namespace {
struct Spot { double x, y, z; };
std::optional<std::array<Spot, 2>> at_refuge_height(Pt a, Pt b, double z) {
    constexpr double TOLERANCE = 0.5;
    const double dz = b->z - a->z;
    if (dz == 0) return std::fabs(a->z - z) <= TOLERANCE ? std::optional<std::array<Spot, 2>>({Spot{a->x, a->y, z}, Spot{b->x, b->y, z}}) : std::nullopt;
    const double low = (z - TOLERANCE - a->z) / dz, high = (z + TOLERANCE - a->z) / dz;
    const double first = js::max(0, js::min(low, high)), last = js::min(1, js::max(low, high));
    if (!(first <= last)) return std::nullopt;
    const auto spot = [&](double t) { return Spot{a->x + t * (b->x - a->x), a->y + t * (b->y - a->y), z}; };
    return std::array<Spot, 2>{spot(first), spot(last)};
}
double to_segment(const Spot& p, const Spot& a, const Spot& b) {
    const double dx = b.x - a.x, dy = b.y - a.y, squared = dx * dx + dy * dy;
    const double t = squared == 0 ? 0 : js::min(1, js::max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / squared));
    return js::hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
bool intersects_at_grade(const Spot& a, const Spot& b, const Spot& c, const Spot& d) {
    constexpr double TOLERANCE = 1e-8;
    const double ux = b.x - a.x, uy = b.y - a.y, vx = d.x - c.x, vy = d.y - c.y, determinant = ux * vy - uy * vx;
    if (std::fabs(determinant) <= TOLERANCE) return false;
    const double sx = c.x - a.x, sy = c.y - a.y, t = (sx * vy - sy * vx) / determinant, s = (sx * uy - sy * ux) / determinant;
    return t >= -TOLERANCE && t <= 1 + TOLERANCE && s >= -TOLERANCE && s <= 1 + TOLERANCE && std::fabs(a.z + t * (b.z - a.z) - c.z - s * (d.z - c.z)) <= 0.5;
}
bool blocks_footway(const Tags& tags) {
    if (const auto* foot = tags.get("foot")) return !public_access(*foot);
    if (const auto* access = tags.get("access"); access && !public_access(*access)) return true;
    const auto* barrier = tags.get("barrier");
    return barrier && !(*barrier == "kerb" && says(tags.get("kerb"), {"flush", "lowered"}));
}
} // namespace

Value pedestrian_network(Store& store, const Snapshot& map, const std::unordered_set<Id>& road_nodes, const std::function<Pt(Id)>& project,
    const Extent& bound, const Topology& topology, const Network& network, const Diagnose& diagnose, const Diagnose& later) {
    struct Stand { std::string id; Pt at; Value value; };
    struct Link { std::string from, to, refuge; Id way; Value value; };
    std::vector<Stand> nodes;
    std::vector<Link> links;
    std::unordered_map<std::string, std::size_t> recorded;
    const auto way_id = [](const Way* way) { return number(static_cast<double>(way->id)); };
    for (const Way* way : map.sorted) {
        const Tags& tags = way->tags;
        if (!tags.is("highway", "footway") && !tags.is("highway", "pedestrian")) continue;
        require(way->has_nodes && way->nodes.size() >= 2 && std::all_of(way->nodes.begin(), way->nodes.end(), [&](Id id) { return map.node(id) != nullptr; }), "a footway without its nodes");
        std::vector<Vertex> vertices;
        for (const Id id : way->nodes) { const Pt p = project(id); vertices.push_back({id, store.point(p->x, p->y, 0)}); }
        if (clip_road(store, vertices, bound).empty()) continue;
        const auto* crossing = tags.get("crossing");
        if (tags.is("footway", "crossing") || (crossing && *crossing != "no")) {
            diagnose("approximation", "osm_pedestrian_crossing_unbound", {{"way_id", way_id(way)}});
            continue;
        }
        const auto* oneway = tags.get("oneway:foot");
        if (!oneway) oneway = tags.get("oneway");
        const std::string_view direction = oneway ? *oneway : std::string_view("no");
        const auto differs = [&](std::string_view key, std::string_view word) { const auto* value = tags.get(key); return value && *value != word; };
        if (tags.is("area", "yes") || tags.has("construction") || differs("layer", "0") || differs("level", "0") || differs("bridge", "no") || differs("tunnel", "no") ||
            (direction != "yes" && direction != "no" && direction != "-1") || tags.has("foot:conditional") || tags.has("access:conditional") || tags.has("oneway:foot:conditional")) {
            diagnose("approximation", "osm_pedestrian_way_unsupported", {{"way_id", way_id(way)}});
            continue;
        }
        const auto* foot = tags.get("foot");
        if (!foot) foot = tags.get("access");
        if (foot && !public_access(*foot)) continue;
        for (std::size_t index = 1; index < vertices.size(); ++index) {
            const auto pieces = clip_road(store, {vertices[index - 1], vertices[index]}, bound);
            if (pieces.empty()) continue;
            const auto& piece = pieces[0];
            if (std::any_of(piece.begin(), piece.end(), [&](const Vertex& v) { return v.id && (road_nodes.count(v.id) || map.node(v.id)->tags.is("highway", "crossing")); })) {
                diagnose("approximation", "osm_pedestrian_road_connection_unbound", {{"way_id", way_id(way)}, {"segment_index", number(static_cast<double>(index - 1))}});
                continue;
            }
            if (std::any_of(piece.begin(), piece.end(), [&](const Vertex& v) { return v.id && blocks_footway(map.node(v.id)->tags); })) continue;
            const std::string key = "osm-walk:" + std::to_string(way->id) + ":" + std::to_string(index - 1);
            std::array<std::string, 2> ends;
            for (std::size_t side = 0; side < 2; ++side) {
                const Vertex& v = piece[side];
                ends[side] = v.id ? "osm-walk:" + std::to_string(v.id) : key + ":boundary:" + std::to_string(side);
                if (!recorded.emplace(ends[side], nodes.size()).second) continue;
                auto position = std::make_shared<Node>();
                position->kind = Node::Kind::Point;
                position->data = v.point;
                nodes.push_back({ends[side], v.point, object({{"id", text(ends[side])}, {"position_m", position}, {"source_osm_node_id", v.id ? number(static_cast<double>(v.id)) : nullptr}})});
            }
            const std::string refuge = tags.is("footway", "traffic_island") ? "osm-refuge:" + std::to_string(way->id) : "";
            const auto link = [&](const char* name, const std::string& from, const std::string& to) {
                links.push_back({from, to, refuge, way->id, object({{"id", text(key + name)}, {"from_node_id", text(from)}, {"to_node_id", text(to)},
                    {"source_osm_way_id", way_id(way)}, {"refuge_id", refuge.empty() ? nullptr : text(refuge)}})});
            };
            if (direction != "-1") link(":forward", ends[0], ends[1]);
            if (direction != "yes") link(":reverse", ends[1], ends[0]);
        }
    }
    if (links.empty()) return nullptr;
    // the refuges a vehicle would run over
    std::unordered_set<std::string> unsafe, checked;
    struct Envelope { Line path; double width; };
    std::vector<Envelope> envelopes;
    if (std::any_of(links.begin(), links.end(), [](const Link& link) { return !link.refuge.empty(); })) {
        for (const Lane& lane : topology.lanes) envelopes.push_back({lane.line, lane.width});
        for (const Movement& move : network.movements) envelopes.push_back({move.path, js::max(move.from->width, move.to->width)});
    }
    for (const Link& link : links) {
        if (link.refuge.empty()) continue;
        const std::string key = link.refuge + "\n" + std::min(link.from, link.to) + "\n" + std::max(link.from, link.to);
        if (checked.count(key) || unsafe.count(link.refuge)) continue;
        checked.insert(key);
        const Pt a = nodes[recorded.at(link.from)].at, b = nodes[recorded.at(link.to)].at;
        const Spot from{a->x, a->y, a->z}, to{b->x, b->y, b->z};
        const bool hit = std::any_of(envelopes.begin(), envelopes.end(), [&](const Envelope& own) {
            for (std::size_t i = 1; i < own.path->size(); ++i) {
                const auto segment = at_refuge_height((*own.path)[i - 1], (*own.path)[i], from.z);
                if (!segment) continue;
                const auto& [c, d] = *segment;
                if (intersects_at_grade(from, to, c, d) || js::min(to_segment(from, c, d), to_segment(to, c, d), to_segment(c, from, to), to_segment(d, from, to)) <= own.width / 2 + 0.25) return true;
            }
            return false;
        });
        if (hit) {
            unsafe.insert(link.refuge);
            later("approximation", "osm_pedestrian_refuge_in_motor_envelope", {{"way_id", number(static_cast<double>(link.way))}});
        }
    }
    std::vector<Value> kept_nodes, kept_links;
    std::unordered_set<std::string> used;
    for (const Link& link : links) if (!unsafe.count(link.refuge) || link.refuge.empty()) {
        kept_links.push_back(link.value);
        used.insert(link.from);
        used.insert(link.to);
    }
    if (kept_links.empty()) return nullptr;
    for (const Stand& stand : nodes) if (unsafe.empty() || used.count(stand.id)) kept_nodes.push_back(stand.value);
    return object({{"nodes", array(std::move(kept_nodes))}, {"links", array(std::move(kept_links))}});
}

} // namespace junction::map::site
