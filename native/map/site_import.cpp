// importSiteOsm() of research/site-osm.mjs: the snapshot's roads as lanes, the junctions between them, and who gives way.
// Left to JavaScript: what walkers walk on (site-walkers.mjs) and then the lane-change zones, reviewed cross-sections, zebras named by
// the selection, turns mended after the fact, and the final check of the map.
#include <algorithm>
#include <cmath>

#include "js_text.h"
#include "lane_ends.h"
#include "site_model.h"

namespace junction::map::site {
namespace {

Value num(Id id) { return number(static_cast<double>(id)); }
bool marked(const Tags& tags, std::string_view key) { const auto* value = tags.get(key); return value && *value != "no"; }
bool freeway(const Tags& tags) { return tags.is("highway", "motorway") || tags.is("highway", "motorway_link"); }
bool freeway_or_trunk(const Tags& tags) { return freeway(tags) || tags.is("highway", "trunk") || tags.is("highway", "trunk_link"); }

// ---- site-lane-counts.mjs
struct Inferred { std::array<std::optional<int>, 2> lanes; std::vector<Id> from; std::optional<double> width; };

std::array<bool, 2> open_directions(const Tags& tags) {
    const auto* oneway = tags.get("oneway");
    const std::string_view value = oneway ? *oneway : tags.is("highway", "motorway") || tags.is("junction", "roundabout") || tags.is("junction", "circular") ? "yes" : "no";
    if (value == "yes" || value == "true" || value == "1") return {true, false};
    if (value == "-1") return {false, true};
    return {true, true};
}
std::optional<int> tagged_count(const Tags& tags, int direction) {
    const auto open = open_directions(tags);
    if (!open[static_cast<std::size_t>(direction)]) return std::nullopt;
    const char* keys[2]{"lanes:forward", "lanes:backward"};
    const auto own = lane_count(tags, keys[direction]), total = lane_count(tags, "lanes");
    if (own) return own;
    if (!total) return std::nullopt;
    if (open[0] != open[1]) return total;
    const auto other = lane_count(tags, keys[1 - direction]);
    const int rest = *total - lane_count(tags, "lanes:both_ways").value_or(0);
    return std::max(1, other ? rest - *other : static_cast<int>(std::floor(rest / 2.0)));
}

std::unordered_map<Id, Inferred> infer_lane_counts(const std::vector<const Way*>& ways, const Snapshot& map) {
    constexpr double STRAIGHT_RAD = js::PI / 6, LANE_MIN_M = 3;
    std::unordered_map<Id, std::vector<std::pair<const Way*, std::size_t>>> by_node;
    for (const Way* way : ways) for (std::size_t i = 0; i < way->nodes.size(); ++i) by_node[way->nodes[i]].emplace_back(way, i);
    const auto bearing = [&](Id from, Id to) {
        const MapNode *a = map.node(from), *b = map.node(to);
        return js::atan2(b->lat - a->lat, (b->lon - a->lon) * js::cos(a->lat * js::PI / 180));
    };
    const auto name_of_road = [](const Tags& tags) { const auto* name = tags.get("name"); if (!name) name = tags.get("ref"); return name ? *name : std::string_view{}; };
    struct Onward { const Way* other; bool forward; double angle; };
    const auto onward = [&](const Way* way, bool at_last) {
        require(way->nodes.size() >= 2, "a road of one node");
        const std::size_t last = way->nodes.size() - 1;
        const Id end = way->nodes[at_last ? last : 0];
        const double heading = bearing(way->nodes[at_last ? last - 1 : 1], end);
        std::optional<Onward> best;
        const std::string_view name = name_of_road(way->tags);
        for (const auto& [other, index] : by_node.at(end)) {
            if (other == way || *other->tags.get("highway") != *way->tags.get("highway")) continue;
            const std::string_view theirs = name_of_road(other->tags);
            if (!name.empty() && !theirs.empty() && name != theirs) continue;
            for (const int step : {-1, 1}) {
                if ((step < 0 && index == 0) || (step > 0 && index + 1 >= other->nodes.size())) continue;
                const Id next = other->nodes[step < 0 ? index - 1 : index + 1];
                if (next == end) continue;
                const double angle = std::fabs(wrap_angle(bearing(end, next) - heading));
                if (angle < STRAIGHT_RAD && (!best || angle < best->angle)) best = Onward{other, step == 1, angle};
            }
        }
        return best;
    };
    std::unordered_map<Id, Inferred> result;
    for (const Way* way : ways) {
        const Tags& tags = way->tags;
        if (tags.has("lanes") || tags.has("lanes:forward") || tags.has("lanes:backward") || tags.is("highway", "service")) continue;
        const auto open = open_directions(tags);
        std::array<std::optional<int>, 2> row;
        OrderedSet<Id> from;
        for (const bool at_last : {false, true}) {
            const auto found = onward(way, at_last);
            if (!found) continue;
            const int out = at_last ? 0 : 1, theirs = found->forward ? 0 : 1;
            for (const auto& [mine, other] : {std::pair<int, int>{out, theirs}, {1 - out, 1 - theirs}}) {
                const auto lanes = open[static_cast<std::size_t>(mine)] ? tagged_count(found->other->tags, other) : std::nullopt;
                if (!lanes) continue;
                auto& own = row[static_cast<std::size_t>(mine)];
                own = own ? std::min(*own, *lanes) : *lanes;
                from.add(found->other->id);
            }
        }
        const auto width = width_of(tags, true);
        const int ways_open = open[0] + open[1];
        const auto fitting = [&](double lane) { return static_cast<int>(js::max(1, std::floor(*width / lane / ways_open))); };
        Inferred inferred{{}, from.rows(), width};
        for (std::size_t direction = 0; direction < 2; ++direction) {
            if (!open[direction]) continue;
            int lanes = row[direction] ? *row[direction] : width ? fitting(LANE_WIDTH_M) : 1;
            if (width) lanes = std::min(lanes, fitting(LANE_MIN_M));
            if (lanes > 1) inferred.lanes[direction] = lanes;
        }
        if (inferred.lanes[0] || inferred.lanes[1]) result.emplace(way->id, std::move(inferred));
    }
    return result;
}

// ---- roadDefinition()
class Importer {
public:
    Importer(std::string_view source, std::string_view walk, std::string_view settings)
        : settings_(read_settings(settings)), map_(read_snapshot(source, true)), walk_(read_snapshot(walk.empty() ? source : walk, false)) {
        diagnose_ = [this](const char* level, const char* code, Fields detail) {
            Fields fields{{"level", text(level)}, {"code", text(code)}};
            append(fields, detail);
            told_.push_back(object(std::move(fields)));
        };
    }
    Value run();

private:
    Settings settings_;
    Snapshot map_, walk_;
    Store store_;
    std::vector<Value> told_;
    Diagnose diagnose_;
    const Diagnose silent_ = [](const char*, const char*, Fields) {};

    // the projection (geo-enu.mjs)
    std::array<double, 3> origin_{};
    double sin_lat_ = 0, cos_lat_ = 0, sin_lon_ = 0, cos_lon_ = 0;
    std::unordered_map<Id, Pt> flat_;
    static std::array<double, 3> ecef(double lat, double lon, double elevation) {
        constexpr double SEMIMAJOR = 6378137, FLATTENING = 1 / 298.257223563, SQUARED = FLATTENING * (2 - FLATTENING);
        const double sin_lat = js::sin(lat), radius = SEMIMAJOR / std::sqrt(1 - SQUARED * js::square(sin_lat)), horizontal = (radius + elevation) * js::cos(lat);
        return {horizontal * js::cos(lon), horizontal * js::sin(lon), (radius * (1 - SQUARED) + elevation) * sin_lat};
    }
    static bool valid(double lat, double lon) { return std::isfinite(lat) && std::fabs(lat) <= 90 && std::isfinite(lon) && std::fabs(lon) <= 180; }
    Pt project(double node_lat, double node_lon, std::optional<double> own) {
        constexpr double RAD = js::PI / 180;
        const double elevation = own.value_or(settings_.elevation);
        require(valid(node_lat, node_lon) && std::isfinite(elevation), "Invalid WGS84 point");
        const auto target = ecef(node_lat * RAD, node_lon * RAD, elevation);
        const double x = target[0] - origin_[0], y = target[1] - origin_[1], z = target[2] - origin_[2];
        return store_.point(-sin_lon_ * x + cos_lon_ * y, -sin_lat_ * cos_lon_ * x - sin_lat_ * sin_lon_ * y + cos_lat_ * z, cos_lat_ * cos_lon_ * x + cos_lat_ * sin_lon_ * y + sin_lat_ * z);
    }
    Pt at(Id id) {
        Pt& known = flat_[id];
        if (!known) { const MapNode* node = map_.node(id); known = project(node->lat, node->lon, node->elevation); }
        return known;
    }

    Tags resolve_conditions(const Way* way) {
        const Tags& tags = way->tags;
        std::vector<std::pair<std::string_view, std::string_view>> found;
        for (const auto& row : tags.rows()) {
            constexpr std::string_view END = ":conditional";
            if (row.first.size() <= END.size() || row.first.substr(row.first.size() - END.size()) != END) continue;
            const std::string_view mode = row.first.substr(0, row.first.size() - END.size());
            std::string_view base = mode;
            for (const std::string_view direction : {std::string_view(":forward"), std::string_view(":backward")}) if (base.size() > direction.size() && base.substr(base.size() - direction.size()) == direction) { base.remove_suffix(direction.size()); break; }
            if (access_mode(base)) found.emplace_back(row.first, mode);
        }
        if (found.empty()) return tags;
        Tags resolved = tags;
        for (const auto& [key, mode] : found) {
            const std::string_view value = *tags.get(key);
            const auto parsed = parse_conditional_on(value, *settings_.clock);
            if (parsed) {
                const bool active = active_at(*settings_.clock, parsed->calendar);
                if (active) resolved.set(mode, *store_.list({parsed->value})->begin());
                diagnose_("information", "conditional_access_evaluated", {{"way_id", num(way->id)}, {"key", text(std::string(key))}, {"value", text(std::string(value))}, {"active", boolean(active)}});
                continue;
            }
            const auto says = [&](std::string_view word) { return value.find(word) != std::string_view::npos; };
            bool closes = mode.substr(0, 6) != "oneway" && !says("weight") && !says("length") && !says("height") && !says("width");
            if (closes) {
                const auto values = conditional_values(value);
                closes = std::any_of(values.begin(), values.end(), [](const std::string& rule) { return !public_access(rule); });
            }
            if (closes) resolved.set(mode, "no");
            diagnose_("approximation", "conditional_access_assumed", {{"way_id", num(way->id)}, {"key", text(std::string(key))}, {"value", text(std::string(value))}, {"closed", boolean(closes)}});
        }
        return resolved;
    }
    static bool access_mode(std::string_view mode) {
        for (const std::string_view own : {"access", "vehicle", "motor_vehicle", "motorcar", "motorcycle", "bus", "psv", "oneway"}) if (mode == own) return true;
        return false;
    }
    static bool access(const Tags& tags, std::string_view kind, const std::string& direction) {
        std::vector<std::string> modes;
        if (kind == "bus") modes = {"bus", "psv"};
        else modes = {kind == "car" ? "motorcar" : std::string(kind)};
        for (const char* mode : {"motor_vehicle", "vehicle", "access"}) modes.emplace_back(mode);
        for (const std::string& mode : modes) {
            const auto* value = tags.get(mode + ":" + direction);
            if (!value) value = tags.get(mode);
            if (value) return public_access(*value);
        }
        return true;
    }

    std::optional<std::vector<Types>> kept_lanes(const Tags& tags, Direction way, int count, Types allowed, bool both_ways, const std::function<void(const char*)>& report) {
        if (!count) return std::nullopt;
        const std::string direction = name_of(way);
        bool unplaced = false;
        std::vector<std::pair<std::string_view, std::optional<std::vector<std::string_view>>>> lists;
        for (const std::string_view mode : {"motorcar", "motorcycle", "bus", "psv", "motor_vehicle", "vehicle", "access"}) {
            const std::string name(mode);
            const auto* value = tags.get(name + ":lanes:" + direction);
            if (!value && !both_ways) value = tags.get(name + ":lanes");
            std::optional<std::vector<std::string_view>> list;
            if (value) list = split(*value, '|');
            const bool fits = list && static_cast<int>(list->size()) == count;
            if ((list && !fits) || (both_ways && tags.has(name + ":lanes"))) unplaced = true;
            lists.emplace_back(mode, fits ? std::move(list) : std::nullopt);
        }
        const auto cell = [&](std::initializer_list<std::string_view> modes, std::size_t index) -> std::string_view {
            for (const std::string_view mode : modes) for (const auto& [name, list] : lists) if (name == mode && list && !(*list)[index].empty()) return (*list)[index];
            return {};
        };
        const auto has = [](Types types, std::string_view type) { return std::find(types->begin(), types->end(), type) != types->end(); };
        std::vector<Types> lanes;
        for (std::size_t index = 0; index < static_cast<std::size_t>(count); ++index) {
            std::vector<std::string> open;
            for (const std::string& type : *allowed) {
                const std::string_view said = type == "bus" ? "yes" : cell({type == "car" ? std::string_view("motorcar") : std::string_view(type), "motor_vehicle", "vehicle", "access"}, index);
                if (said.empty() || public_access(said)) open.push_back(type);
            }
            const bool bus = public_access(cell({"bus", "psv"}, index));
            if (open.size() == allowed->size()) { lanes.push_back(allowed); continue; }
            if (bus && std::find(open.begin(), open.end(), "bus") == open.end()) open.emplace_back("bus");
            lanes.push_back(store_.list(std::move(open)));
        }
        const std::string_view* stated = nullptr;
        for (const std::string mode : {"psv", "bus"}) {
            const auto* value = tags.get("lanes:" + mode + ":" + direction);
            if (!value && !both_ways) value = tags.get("lanes:" + mode);
            if (value) { stated = value; break; }
        }
        if (stated && std::all_of(lanes.begin(), lanes.end(), [&](Types types) { return types == allowed; })) {
            const double number = js::to_number(*stated);
            std::vector<bool> sides;
            for (const std::string side : {"left", "right"}) if (tags.is("busway:" + side, "lane") || tags.is("cycleway:" + side, "share_busway")) sides.push_back((side == "left") == (way == FORWARD));
            if (sides.size() == 1 && number > 0) {
                for (int index = 0; index < count; ++index) if (sides[0] ? index < number : index >= count - number) lanes[static_cast<std::size_t>(index)] = store_.list({"bus"});
            } else unplaced = true;
        }
        if (has(allowed, "car") && std::none_of(lanes.begin(), lanes.end(), [&](Types types) { return has(types, "car"); })) unplaced = true;
        else if (std::any_of(lanes.begin(), lanes.end(), [&](Types types) { return types != allowed; })) return lanes;
        if (unplaced) report(name_of(way));
        return std::nullopt;
    }

    Road* road_definition(const Way* way, bool profiled, const Inferred* inferred) {
        if (!drive_road(way->tags) || way->tags.is("area", "yes") || way->tags.has("construction")) return nullptr;
        const Tags tags = settings_.clock ? resolve_conditions(way) : way->tags;
        const Value id = num(way->id);
        const std::string kind = marked(tags, "bridge") ? "bridge" : marked(tags, "tunnel") ? "tunnel" : "road";
        double layer = kind == "bridge" ? 1 : kind == "tunnel" ? -1 : 0;
        if (const auto* declared = tags.get("layer")) {
            const std::string_view digits = declared->substr(!declared->empty() && (*declared)[0] == '-');
            if (!digits.empty() && std::all_of(digits.begin(), digits.end(), [](char c) { return c >= '0' && c <= '9'; })) layer = js::to_number(*declared);
        }
        const auto total = lane_count(tags, "lanes");
        const auto* stated = tags.get("oneway");
        const std::string_view oneway = stated ? *stated : tags.is("highway", "motorway") || tags.is("junction", "roundabout") || tags.is("junction", "circular") ? "yes" : "no";
        const bool alternating = oneway == "alternating";
        const auto filled = [&](std::string_view key) { const auto* value = tags.get(key); return value && !value->empty(); };
        const bool shared_count = total == 1 && !filled("lanes:forward") && !filled("lanes:backward");
        const bool only_forward = oneway == "yes" || oneway == "true" || oneway == "1", only_backward = oneway == "-1";
        if (!only_forward && !only_backward && oneway != "no" && oneway != "false" && oneway != "0" && !(alternating && shared_count)) {
            diagnose_("blocking", "variable_oneway", {{"way_id", id}});
            return nullptr;
        }
        const bool both = !only_forward && !only_backward, single = both && shared_count;
        const int both_ways = lane_count(tags, "lanes:both_ways").value_or(0);
        auto forward = lane_count(tags, "lanes:forward"), backward = lane_count(tags, "lanes:backward");
        if (both) {
            if (!forward) forward = std::max(1, total && backward ? *total - both_ways - *backward : static_cast<int>(std::floor((total.value_or(0) - both_ways) / 2.0)));
            if (!backward) backward = std::max(1, total ? *total - both_ways - *forward : 1);
        } else {
            forward = only_forward ? forward ? *forward : total.value_or(1) : 0;
            backward = only_backward ? backward ? *backward : total.value_or(1) : 0;
        }
        if (inferred) {
            if (*forward && inferred->lanes[0]) forward = inferred->lanes[0];
            if (*backward && inferred->lanes[1]) backward = inferred->lanes[1];
        }
        const auto types_for = [&](const std::string& direction) {
            const std::string_view* bus = nullptr;
            for (const std::string& key : {"bus:" + direction, std::string("bus"), "psv:" + direction, std::string("psv")}) if (!bus) bus = tags.get(key);
            std::vector<std::string> types;
            if (tags.is("highway", "busway")) {
                if (!bus || public_access(*bus)) types.emplace_back("bus");
                return store_.list(std::move(types));
            }
            if (access(tags, "car", direction)) types.emplace_back("car");
            const auto* motorcycle = tags.get("motorcycle:" + direction);
            if (!motorcycle) motorcycle = tags.get("motorcycle");
            const std::string_view highway = *tags.get("highway");
            if (access(tags, "motorcycle", direction) && ((highway.substr(0, 8) != "motorway" && highway.substr(0, 5) != "trunk") || (motorcycle && public_access(*motorcycle)))) types.emplace_back("motorcycle");
            if (bus && access(tags, "bus", direction)) types.emplace_back("bus");
            return store_.list(std::move(types));
        };
        Road road{way, tags, kind, js::max(-5, js::min(5, layer)), {types_for("forward"), types_for("backward")}, {}, {*forward, *backward}, both, single, alternating, std::nullopt};
        if (tags.is("highway", "busway") && std::any_of(tags.rows().begin(), tags.rows().end(), [](const auto& row) {
                std::string_view key = row.first;
                for (const std::string_view direction : {std::string_view(":forward"), std::string_view(":backward")}) if (key.size() > direction.size() && key.substr(key.size() - direction.size()) == direction) { key.remove_suffix(direction.size()); break; }
                return (key == "motorcar" || key == "motorcycle" || key == "motor_vehicle" || key == "vehicle") && public_access(row.second); })) {
            diagnose_("blocking", "busway_mode_override_unresolved", {{"way_id", id}});
        }
        if (!settings_.clock && std::any_of(tags.rows().begin(), tags.rows().end(), [](const auto& row) {
                const std::size_t colon = row.first.find(':');
                return colon != std::string_view::npos && access_mode(row.first.substr(0, colon)) && row.first.size() >= colon + 1 + 11 && row.first.substr(row.first.size() - 11) == "conditional"; })) {
            diagnose_("blocking", "conditional_access_unresolved", {{"way_id", id}});
        }
        if (!(*forward && !road.allowed[0]->empty()) && !(*backward && !road.allowed[1]->empty())) return nullptr;
        if (!total || (both && *total > 2 && (!filled("lanes:forward") || !filled("lanes:backward")))) {
            Fields fields{{"way_id", id}, {"forward", number(*forward)}, {"backward", number(*backward)}};
            if (inferred) {
                fields.emplace_back("from_way_ids", ids(inferred->from));
                if (inferred->width && *inferred->width != 0) fields.emplace_back("width_m", number(*inferred->width));
            }
            diagnose_("approximation", "inferred_lane_counts", std::move(fields));
        }
        if (!profiled && !single && (kind != "road" || layer != 0)) diagnose_("approximation", "estimated_vertical_profile", {{"way_id", id}, {"road_class", text(kind)}, {"source_layer", number(layer)}});
        if (const auto speed = speed_of(tags); speed && *speed != 0 && *speed <= 50) road.speed = speed;
        if (!road.speed && freeway_or_trunk(tags)) {
            diagnose_("approximation", "freeway_speed_unsigned", {{"way_id", id}, {"assumed_kph", number(50)}, {"basis", text("道路交通安全規則第93條第1項第1款")}});
            road.speed = 50 / 3.6;
        }
        const std::function<void(const char*)> report = [&](const char* direction) { diagnose_("approximation", "bus_lane_unplaced", {{"way_id", id}, {"direction", text(direction)}}); };
        if (!tags.is("highway", "busway")) for (const Direction direction : DIRECTIONS) road.kept[direction] = kept_lanes(tags, direction, road.lanes[direction], road.allowed[direction], both, report);
        if (tags.is("busway:left", "opposite_lane") || tags.is("busway:right", "opposite_lane")) report("against");
        store_.roads.push_back(std::move(road));
        return &store_.roads.back();
    }
    static std::optional<double> speed_of(const Tags& tags) { // /^(\d+(?:\.\d+)?)(?:\s+(mph|km\/h))?$/
        const auto* value = tags.get("maxspeed");
        if (!value) return std::nullopt;
        std::size_t end = 0;
        const auto digits = [&] { const std::size_t from = end; while (end < value->size() && (*value)[end] >= '0' && (*value)[end] <= '9') ++end; return end > from; };
        if (!digits()) return std::nullopt;
        const std::size_t whole = end;
        if (end < value->size() && (*value)[end] == '.') { ++end; if (!digits()) end = whole; }
        const double number = js::to_number(value->substr(0, end));
        const std::string_view rest = value->substr(end), unit = trim(rest);
        if (rest.empty()) return number / 3.6;
        if (unit.size() == rest.size() || rest.substr(rest.size() - unit.size()) != unit) return std::nullopt;
        return unit == "mph" ? std::optional<double>(number * 0.44704) : unit == "km/h" ? std::optional<double>(number / 3.6) : std::nullopt;
    }

    const char* coverage(const Extent&);
    void vertical_profiles();
    std::unordered_map<Id, const Heights*> profiles_;
    std::unordered_map<Id, double> shared_heights_;
    std::unordered_set<Id> profiled_;

    std::vector<Vertex> elevation_vertices(const std::vector<Vertex>& vertices, double ride_z, const std::unordered_map<Id, double>& heights, bool profiled, const RoadHeights& automatic);
    void define_segments(const std::vector<Road*>& roads, const Extent& bound, const std::unordered_set<Id>& splitting, const RoadHeights& automatic, const std::vector<const Crossing*>& stopping, double clear);
    Topology travel_lanes(const std::vector<Segment*>& all, const Clusters& clusters, bool tunnels);
    double carriageway_split(Id id, const std::vector<Segment*>& arms);
    std::vector<Road*> roads_, shared_roads_;
    std::vector<Segment*> segments_;
};

const char* Importer::coverage(const Extent&) {
    if (!map_.bounds) return "unknown";
    const Bounds& own = *map_.bounds;
    if (settings_.bounds) {
        const Bounds& want = *settings_.bounds;
        return own.minlat <= want.minlat && own.maxlat >= want.maxlat && own.minlon <= want.minlon && own.maxlon >= want.maxlon ? "covered" : "partial";
    }
    const double size = *settings_.half_size;
    const double west = project(settings_.lat, own.minlon, std::nullopt)->x, east = project(settings_.lat, own.maxlon, std::nullopt)->x;
    const double south = project(own.minlat, settings_.lon, std::nullopt)->y, north = project(own.maxlat, settings_.lon, std::nullopt)->y;
    return west <= -size && east >= size && south <= -size && north >= size ? "covered" : "partial";
}

// compileSiteVerticalProfiles()
void Importer::vertical_profiles() {
    for (const Profile& record : settings_.profiles) {
        const auto& nodes = map_.way(record.way)->nodes;
        std::unordered_map<Id, int> index_by_node;
        for (std::size_t i = 0; i < nodes.size(); ++i) index_by_node[nodes[i]] = static_cast<int>(i);
        std::vector<int> indices;
        for (const auto& anchor : record.anchors) { const auto found = index_by_node.find(anchor.first); indices.push_back(found == index_by_node.end() ? -1 : found->second); }
        bool ordered = index_by_node.size() == nodes.size() && !indices.empty() && indices.front() == 0 && indices.back() == static_cast<int>(nodes.size()) - 1;
        for (std::size_t i = 1; i < indices.size(); ++i) ordered = ordered && indices[i] > indices[i - 1];
        require(ordered, "anchors that do not span their way");
        std::vector<double> station{0};
        for (std::size_t i = 1; i < nodes.size(); ++i) station.push_back(station.back() + apart(at(nodes[i - 1]), at(nodes[i])));
        store_.heights.push_back({{}, record.sources});
        Heights& heights = store_.heights.back();
        for (std::size_t i = 1; i < indices.size(); ++i) {
            const auto first = static_cast<std::size_t>(indices[i - 1]), last = static_cast<std::size_t>(indices[i]);
            const double length = station[last] - station[first], start = record.anchors[i - 1].second, end = record.anchors[i].second;
            require(length > 0, "anchors in one place");
            for (std::size_t j = first; j <= last; ++j) {
                const double z = j == last ? end : start + (end - start) * (station[j] - station[first]) / length;
                const double established = shared_heights_.emplace(nodes[j], z).first->second;
                require(std::isfinite(z) && std::fabs(established - z) <= 1e-6, "elevations that differ at a node");
                heights.heights[nodes[j]] = established;
            }
        }
        profiles_[record.way] = &heights;
    }
}

std::vector<Vertex> Importer::elevation_vertices(const std::vector<Vertex>& vertices, double ride_z, const std::unordered_map<Id, double>& heights, bool profiled, const RoadHeights& automatic) {
    std::vector<Vertex> result;
    for (std::size_t index = 0; index < vertices.size(); ++index) {
        const Vertex& vertex = vertices[index];
        const auto own = heights.find(vertex.id);
        double z = 0;
        if (own != heights.end()) z = own->second;
        else if (const auto found = automatic.heights.find(vertex.id); found != automatic.heights.end()) z = found->second;
        const Pt point = store_.point(vertex.point->x, vertex.point->y, z);
        if (!result.empty()) {
            const Pt previous = result.back().point;
            const double length = js::hypot(point->x - previous->x, point->y - previous->y);
            if (length < 0.0001) continue;
            const auto add = [&](double fraction, double height) { result.push_back({0, store_.point(previous->x + (point->x - previous->x) * fraction, previous->y + (point->y - previous->y) * fraction, height)}); };
            const Id from = vertices[index - 1].id;
            if (profiled) {
            } else if (heights.count(from) || heights.count(vertex.id)) {
                if (length > 25 && (point->z != ride_z || previous->z != ride_z)) {
                    const double ramp = js::min(30 / length, 0.45);
                    for (const double fraction : {ramp, 1 - ramp}) add(fraction, ride_z);
                }
            } else for (const auto& [fraction, height] : automatic.between(from, vertex.id)) add(fraction, height);
        }
        result.push_back({vertex.id, point});
    }
    return result;
}

void Importer::define_segments(const std::vector<Road*>& roads, const Extent& bound, const std::unordered_set<Id>& splitting, const RoadHeights& automatic, const std::vector<const Crossing*>& stopping, double clear) {
    std::unordered_map<Id, int> shares;
    for (const Road* road : roads) { const OrderedSet<Id> nodes(road->way->nodes.begin(), road->way->nodes.end()); for (const Id id : nodes.rows()) ++shares[id]; }
    struct Span { const Road* road; const Heights* profile; std::vector<Vertex> geometry; std::size_t first; Extent extent; bool reaches; std::array<Id, 2> ends; };
    std::deque<Span> raws;
    std::unordered_map<Id, int> ending;
    const auto held = [&](Id id, std::initializer_list<std::string_view> words) {
        const MapNode* node = map_.node(id);
        const auto* highway = node ? node->tags.get("highway") : nullptr;
        return highway && std::find(words.begin(), words.end(), *highway) != words.end();
    };
    for (const Road* road : roads) {
        const auto& nodes = road->way->nodes;
        const auto profile_at = profiles_.find(road->way->id);
        const Heights* profile = profile_at == profiles_.end() ? nullptr : profile_at->second;
        std::unordered_set<Id> seen, repeated;
        for (const Id id : nodes) if (!seen.insert(id).second) repeated.insert(id);
        std::size_t first = 0;
        for (std::size_t end = 1; end < nodes.size(); ++end) {
            const Id id = nodes[end];
            if (end != nodes.size() - 1 && shares.at(id) < 2 && !repeated.count(id) && !splitting.count(id) && !held(id, {"traffic_signals", "stop", "give_way"})) continue;
            std::vector<Vertex> raw;
            for (std::size_t i = first; i <= end; ++i) raw.push_back({nodes[i], at(nodes[i])});
            const auto structure = automatic.structures.find(road->way->id);
            Span span{road, profile, elevation_vertices(raw, structure == automatic.structures.end() || structure->second.level ? 0 : structure->second.z, profile ? profile->heights : shared_heights_, profile != nullptr, automatic),
                first, bound, false, {nodes[first], id}};
            // reachPast()
            const auto junction = [&](Id node) { return held(node, {"traffic_signals", "stop"}) || (settings_.stop_at_give_way && shares.at(node) > 1); };
            Points points;
            for (const Vertex& vertex : span.geometry) points.push_back(vertex.point);
            const double along = road_length(points);
            double out = 0;
            for (const Crossing* row : stopping) {
                if (row->road_way && row->road_way != road->way->id) continue;
                for (const double s : crossing_stations(points, *row->reach())) {
                    double at = 0;
                    std::size_t i = 1;
                    while (i < points.size() - 1 && at + apart(points[i - 1], points[i]) < s) { at += apart(points[i - 1], points[i]); ++i; }
                    const double t = (s - at) / truthy(apart(points[i - 1], points[i]), 1);
                    const double x = points[i - 1]->x + (points[i]->x - points[i - 1]->x) * t, y = points[i - 1]->y + (points[i]->y - points[i - 1]->y) * t;
                    const double beyond = js::max(bound.min[0] - x, x - bound.max[0], bound.min[1] - y, y - bound.max[1]);
                    if (!(beyond > 0)) continue;
                    const double from_end[2]{s, along - s};
                    for (std::size_t k = 0; k < 2; ++k) if (from_end[k] < CROSSING_REACH_M && junction(span.ends[k]) && in_extent(k ? points.back() : points.front(), bound)) { out = js::max(out, beyond); break; }
                }
            }
            if (out != 0) {
                span.reaches = true;
                span.extent = {{bound.min[0] - out - clear - ENTRY_LANE_M, bound.min[1] - out - clear - ENTRY_LANE_M}, {bound.max[0] + out + clear + ENTRY_LANE_M, bound.max[1] + out + clear + ENTRY_LANE_M}};
            }
            for (const Id node : span.ends) ++ending[node];
            raws.push_back(std::move(span));
            first = end;
        }
    }
    for (Span& span : raws) if (span.reaches) for (std::size_t k = 0; k < 2; ++k) {
        const Id node = span.ends[k];
        if (ending.at(node) > 1 || in_extent(at(node), bound)) continue;
        const double z = (k ? span.geometry.back() : span.geometry.front()).point->z;
        // The line, outwards from the node, of the one drivable way not selected itself that starts or ends here.
        std::vector<const Way*> next;
        for (const Way& way : map_.ways) if (drive_road(way.tags) && (way.nodes.front() == node || way.nodes.back() == node) &&
            std::none_of(roads_.begin(), roads_.end(), [&](const Road* road) { return road->way == &way; })) next.push_back(&way);
        if (next.size() != 1 || !std::all_of(next[0]->nodes.begin(), next[0]->nodes.end(), [&](Id id) { return map_.node(id) != nullptr; })) continue;
        std::vector<Id> nodes = next[0]->nodes;
        if (nodes.front() != node) std::reverse(nodes.begin(), nodes.end());
        std::vector<Vertex> on;
        for (std::size_t i = 1; i < nodes.size(); ++i) on.push_back({0, store_.point(at(nodes[i])->x, at(nodes[i])->y, z)});
        if (!k) std::reverse(on.begin(), on.end());
        span.geometry.insert(k ? span.geometry.end() : span.geometry.begin(), on.begin(), on.end());
    }
    for (const Span& span : raws) {
        const auto pieces = clip_road(store_, span.geometry, span.extent);
        for (std::size_t index = 0; index < pieces.size(); ++index) {
            const auto& piece = pieces[index];
            const std::string key = "osm:" + std::to_string(span.road->way->id) + ":" + std::to_string(span.first) + ":" + std::to_string(index);
            Points points;
            for (const Vertex& vertex : piece) points.push_back(vertex.point);
            if (road_length(points) < 0.02) continue;
            Segment segment{key, span.road, store_.line(std::move(points)), span.profile, piece.front().id ? piece.front().id : store_.end(key + ":a"), piece.back().id ? piece.back().id : store_.end(key + ":b"), std::nullopt};
            store_.segments.push_back(std::move(segment));
            segments_.push_back(&store_.segments.back());
        }
    }
}

double road_half_width(const Road* road) { return std::max(road->lanes[0], road->lanes[1]) * LANE_WIDTH_M * (road->both_ways ? 1 : 0.5); }

double Importer::carriageway_split(Id id, const std::vector<Segment*>& arms) {
    std::vector<const Segment*> two, ones;
    for (const Segment* arm : arms) (arm->road->both_ways ? two : ones).push_back(arm);
    const MapNode* node = map_.node(id);
    const auto* highway = node ? node->tags.get("highway") : nullptr;
    if (arms.size() != 3 || two.size() != 1 || (highway && !highway->empty())) return 0;
    const auto out = [&](const Segment* arm) { return arm->first == id ? *arm->points : reversed(*arm->points); };
    const double on = heading(out(two[0]), false) + js::PI;
    const Segment *a = ones[0], *b = ones[1];
    const auto leaves = [&](const Segment* arm) { return arm->road->lanes[arm->first == id ? 0 : 1] > 0; };
    const Points line_a = out(a), line_b = out(b);
    constexpr double SQRT1_2 = 0.7071067811865476;
    if (leaves(a) == leaves(b) || js::cos(heading(line_a, false) - on) < SQRT1_2 || js::cos(heading(line_b, false) - on) < SQRT1_2) return 0;
    const auto along = [](const Points& points, double s) {
        for (std::size_t i = 1; i < points.size(); ++i) {
            const Pt p = points[i - 1], q = points[i];
            const double length = apart(p, q);
            if (s <= length) return std::array<double, 2>{p->x + (q->x - p->x) * s / length, p->y + (q->y - p->y) * s / length};
            s -= length;
        }
        return std::array<double, 2>{points.back()->x, points.back()->y};
    };
    double wide = 0;
    for (const Segment* arm : {a, b}) wide = wide + std::max(arm->road->lanes[0], arm->road->lanes[1]) * LANE_WIDTH_M / 2;
    wide = wide + 1;
    const double end = js::min(road_length(*a->points), road_length(*b->points));
    double s = 0.5;
    while (s < end) {
        const auto p = along(line_a, s), q = along(line_b, s);
        if (js::hypot(p[0] - q[0], p[1] - q[1]) >= wide) break;
        s += 0.5;
    }
    return s;
}

Topology Importer::travel_lanes(const std::vector<Segment*>& all, const Clusters& clusters, bool tunnels) {
    Topology out;
    std::vector<Segment*> segments;
    for (Segment* segment : all) if (!clusters.inside.count(segment)) segments.push_back(segment);
    const auto junction_at = [&](Id id) { const auto found = clusters.junction_of.find(id); return found == clusters.junction_of.end() ? id : found->second; };
    for (Segment* segment : segments) {
        const Id first = junction_at(segment->first), last = junction_at(segment->last);
        out.arms[first].push_back(segment);
        if (last != first) out.arms[last].push_back(segment);
    }
    const bool left_hand = settings_.left_hand;
    for (Segment* segment : segments) {
        const Road* road = segment->road;
        const double length = road_length(*segment->points);
        const auto trim_at = [&](Id id) -> double {
            const Junction* junction = clusters.of(id);
            if (junction && junction->stops.has(id)) return js::min(length * 0.23, 0.5);
            const auto& arms = junction ? *clusters.arms.find(id) : *out.arms.find(id);
            if (arms.size() < 2) return 0;
            const double split = !road->both_ways && !junction ? carriageway_split(id, arms) : 0;
            if (split > 5) return js::min(length * 0.45, split);
            if (directed_signal(id, arms, map_)) return js::min(length * 0.23, 0.5);
            const MapNode* node = map_.node(id);
            double setback = arms.size() == 2 && priority_sign(node ? &node->tags : nullptr) ? 0.5 : 5;
            if (arms.size() > 2 && std::all_of(arms.begin(), arms.end(), [](const Segment* arm) { return arm->road->kind == "road"; })) {
                for (const Segment* arm : arms) if (arm->road != road) setback = js::max(setback, road_half_width(arm->road) + LANE_WIDTH_M / 2);
            }
            return js::min(length * 0.23, setback);
        };
        const double from = trim_at(segment->first), to = trim_at(segment->last);
        const Line center = store_.line(trim_road(store_, *segment->points, from, to));
        const bool cover = tunnels && road->kind == "tunnel";
        double right = js::INF, left = -js::INF;
        for (const Direction direction : DIRECTIONS) {
            const bool forward = direction == FORWARD;
            const Id start = junction_at(forward ? segment->first : segment->last), finish = junction_at(forward ? segment->last : segment->first);
            const int count = road->lanes[direction];
            if (road->allowed[direction]->empty()) continue;
            for (int index = 0; index < count; ++index) {
                const int median = left_hand ? count - 1 - index : index;
                const double pitch = road->both_ways ? (left_hand ? median + 0.5 : -(median + 0.5)) : (count - 1) / 2.0 - index;
                const double offset = pitch * LANE_WIDTH_M;
                const Line line = offset_road(store_, forward ? center : store_.line(reversed(*center)), offset);
                if (line->size() < 2) continue;
                if (cover) {
                    const double own = forward ? offset : -offset;
                    right = js::min(right, own - LANE_WIDTH_M / 2);
                    left = js::max(left, own + LANE_WIDTH_M / 2);
                }
                const auto& kept = road->kept[direction];
                Lane lane{static_cast<int>(out.lanes.size()), segment->key + ":" + name_of(direction) + ":" + std::to_string(index), line, kept ? (*kept)[static_cast<std::size_t>(index)] : road->allowed[direction],
                    {}, LANE_WIDTH_M, segment, segment->key, road, road->way->id, direction, index, count, start, finish, nullptr, {}, false, std::nullopt};
                out.lanes.push_back(std::move(lane));
                Lane* made = &out.lanes.back();
                out.incoming[finish].push_back(made);
                out.outgoing[start].push_back(made);
            }
        }
        if (cover && right < left) out.tunnels.push_back(object({{"id", text(segment->key)}, {"source_way_id", num(road->way->id)},
            {"right_edge_m", line(offset_road(store_, segment->points, right, true))}, {"left_edge_m", line(offset_road(store_, segment->points, left, true))}}));
    }
    return out;
}

struct JunctionRoads { std::vector<std::array<double, 2>> at; struct Row { std::vector<Flat> points; double half; std::vector<double> headings; }; std::vector<Row> roads; };

std::vector<JunctionRoads::Row> junction_roads(const std::vector<Segment*>& segments, const std::function<bool(Id)>& member) {
    constexpr double REACH_M = 30;
    std::vector<JunctionRoads::Row> out;
    for (const Segment* segment : segments) {
        if (!member(segment->first) && !member(segment->last)) continue;
        JunctionRoads::Row row{{}, road_half_width(segment->road), {}};
        for (const Pt p : *segment->points) row.points.push_back({p->x, p->y});
        for (const bool end : {false, true}) {
            if (!member(end ? segment->last : segment->first)) continue;
            const std::size_t n = row.points.size();
            const Flat p = end ? row.points[n - 2] : row.points[1], q = end ? row.points[n - 1] : row.points[0];
            const double length = truthy(js::hypot(q.x - p.x, q.y - p.y), 1);
            const Flat on{q.x + (q.x - p.x) / length * REACH_M, q.y + (q.y - p.y) / length * REACH_M};
            row.headings.push_back(js::atan2(q.y - p.y, q.x - p.x));
            row.points.insert(end ? row.points.end() : row.points.begin(), on);
        }
        out.push_back(std::move(row));
    }
    return out;
}

double to_cross_road(const Points& line, const std::vector<JunctionRoads::Row>& roads) {
    const Pt p = line[line.size() - 2], q = line.back();
    const double h = js::atan2(q->y - p->y, q->x - p->x), c = js::cos(h), s = js::sin(h);
    std::vector<const JunctionRoads::Row*> across;
    for (const auto& road : roads) if (std::any_of(road.headings.begin(), road.headings.end(), [&](double other) { return std::fabs(js::sin(other - h)) > 0.5; })) across.push_back(&road);
    for (double d = 0; d <= 3 * STOP_LINE_MAX_M; d += 0.25) {
        const double x = q->x + c * d, y = q->y + s * d;
        for (const auto* road : across) for (std::size_t i = 1; i < road->points.size(); ++i) {
            const Flat &a = road->points[i - 1], &b = road->points[i];
            const double ux = b.x - a.x, uy = b.y - a.y, t = js::max(0, js::min(1, ((x - a.x) * ux + (y - a.y) * uy) / truthy(ux * ux + uy * uy, 1)));
            if (js::hypot(x - a.x - ux * t, y - a.y - uy * t) <= road->half) return d;
        }
    }
    return js::INF;
}

Value lane_value(const Store& store, const Lane& lane, bool speeds) {
    static const std::array<Value, 2> ways{text("forward"), text("backward")};
    const Tags& tags = lane.road->tags;
    std::vector<std::string> successors;
    for (const Lane* next : lane.successors) successors.push_back(next->id);
    const auto* name = tags.get("name");
    return object({{"id", text(lane.id)}, {"centerline_m", line(lane.line)}, {"allowed_types", nullptr}, {"successors", texts(successors)}, {"width_m", number(lane.width)}, {"road_class", text(lane.road->kind)},
        {"source_way_id", num(lane.way)}, {"source_direction", ways[lane.direction]}, {"source_segment_id", text(lane.segment_id)}, {"source_lane_index", number(lane.place)}, {"source_lane_count", number(lane.count)},
        {"source_start_node", store.id(lane.start)}, {"source_end_node", store.id(lane.end)}, {"source_name", name ? text(std::string(*name)) : null()}, {"source_highway", text(std::string(*tags.get("highway")))},
        {"source_speed_mps", lane.road->speed ? number(*lane.road->speed) : null()}, {"vertical_profile_source_ids", lane.segment->profile ? given(lane.segment->profile->sources) : nullptr},
        {"source_junction", lane.round() ? text(std::string(*tags.get("junction"))) : nullptr}, {"source_osm_turn", lane.turn}, {"speed_limit_mps", speeds && lane.limit ? number(*lane.limit) : nullptr}});
}

} // namespace

Value Importer::run() {
    constexpr double RAD = js::PI / 180;
    require(valid(settings_.lat, settings_.lon) && std::isfinite(settings_.elevation), "Invalid WGS84 origin");
    const double lat = settings_.lat * RAD, lon = settings_.lon * RAD;
    origin_ = ecef(lat, lon, settings_.elevation);
    sin_lat_ = js::sin(lat);
    cos_lat_ = js::cos(lat);
    sin_lon_ = js::sin(lon);
    cos_lon_ = js::cos(lon);
    Extent bound{};
    if (settings_.bounds) {
        const Bounds& own = *settings_.bounds;
        bound = {{project(settings_.lat, own.minlon, std::nullopt)->x, project(own.minlat, settings_.lon, std::nullopt)->y}, {project(settings_.lat, own.maxlon, std::nullopt)->x, project(own.maxlat, settings_.lon, std::nullopt)->y}};
    } else bound = {{-*settings_.half_size, -*settings_.half_size}, {*settings_.half_size, *settings_.half_size}};
    const std::string covered = coverage(bound);
    if (covered == "partial") diagnose_("blocking", "snapshot_does_not_cover_selection", {});
    if (covered == "unknown") diagnose_("approximation", "snapshot_coverage_unverified", {});
    const auto complete = [&](const Way* way) { return way->has_nodes && std::all_of(way->nodes.begin(), way->nodes.end(), [&](Id id) { return map_.node(id) != nullptr; }); };
    for (const Profile& profile : settings_.profiles) { const Way* way = map_.way(profile.way); require(way && drive_road(way->tags), "a profile of an unknown road"); profiled_.insert(profile.way); }
    std::unordered_map<Id, Inferred> counts;
    if (settings_.infer_lanes) {
        std::vector<const Way*> drivable;
        for (const Way* way : map_.sorted) if (drive_road(way->tags) && complete(way)) drivable.push_back(way);
        counts = infer_lane_counts(drivable, map_);
    }
    std::unordered_map<Id, Pt> projected; // the nodes of every drivable way
    for (const Way* way : map_.sorted) {
        if (!drive_road(way->tags)) continue;
        require(way->nodes.size() >= 2 && complete(way), "Missing geometry in an OSM way");
        std::vector<Vertex> vertices;
        for (const Id id : way->nodes) { projected.emplace(id, at(id)); vertices.push_back({id, at(id)}); }
        if (clip_road(store_, vertices, bound).empty()) continue;
        const auto inferred = counts.find(way->id);
        if (Road* road = road_definition(way, profiled_.count(way->id) != 0, inferred == counts.end() ? nullptr : &inferred->second)) (road->shared_single ? shared_roads_ : roads_).push_back(road);
    }
    vertical_profiles();
    if (!profiles_.empty()) for (const Road* road : roads_) {
        if (!profiles_.count(road->way->id) && std::any_of(road->way->nodes.begin(), road->way->nodes.end(), [&](Id id) { return shared_heights_.count(id) && in_extent(at(id), bound); })) {
            diagnose_("approximation", "unprofiled_road_tied_to_vertical_profile", {{"way_id", num(road->way->id)}});
        }
    }
    std::vector<const Way*> driven, rails, paths;
    std::unordered_set<Id> level_nodes;
    for (const Way* way : map_.sorted) {
        if (!complete(way)) continue;
        const auto *railway = way->tags.get("railway"), *highway = way->tags.get("highway");
        if (drive_road(way->tags)) driven.push_back(way);
        else if (highway && !highway->empty() && !marked(way->tags, "tunnel")) paths.push_back(way);
        if (railway && !railway->empty() && !marked(way->tags, "tunnel")) rails.push_back(way);
        for (const Id id : way->nodes) {
            const Tags& tags = map_.node(id)->tags;
            if (tags.is("highway", "traffic_signals") || tags.is("highway", "stop") || tags.is("highway", "give_way") || tags.is("highway", "crossing")) level_nodes.insert(id);
        }
    }
    const RoadHeights automatic = road_heights(driven, rails, [this](Id id) { return at(id); }, level_nodes, shared_heights_, paths);
    for (const Road* road : roads_) if (road->layer != 0 && road->kind == "road" && !profiles_.count(road->way->id)) {
        diagnose_("approximation", "layer_without_structure_kept_level", {{"way_id", num(road->way->id)}, {"source_layer", number(road->layer)}});
    }
    for (const Road* road : roads_) if (automatic.approaches.count(road->way->id)) diagnose_("approximation", "ramp_on_approach_assumed", {{"way_id", num(road->way->id)}});
    for (const auto* rows : {&roads_, &shared_roads_}) for (const Road* road : *rows) {
        const auto found = automatic.structures.find(road->way->id);
        if (found == automatic.structures.end() || profiles_.count(road->way->id)) continue;
        const auto& structure = found->second;
        if (structure.level) diagnose_("approximation", "structure_kept_level", {{"way_id", num(road->way->id)}, {"reason", text(structure.level)}});
        else if (structure.grade > 0.0801 || structure.short_of) diagnose_("approximation", "ramp_steeper_than_recommended",
            {{"way_id", num(road->way->id)}, {"grade", number(js::round(structure.grade * 1000) / 1000)}, {"clearance", structure.short_of ? text("short_at_a_crossing") : nullptr}});
    }
    const Walk walk = read_walk(map_, walk_, roads_, [this](const MapNode& node) { const Pt p = project(node.lat, node.lon, node.elevation); return p; });
    Walkers walkers;
    if (settings_.walking) walkers = prepare_walkers(walk, mapped_crossings(store_, walk, roads_, bound), bound, diagnose_);
    const Extent wider{{bound.min[0] - CROSSING_REACH_M, bound.min[1] - CROSSING_REACH_M}, {bound.max[0] + CROSSING_REACH_M, bound.max[1] + CROSSING_REACH_M}};
    const Mapped crossings = mapped_crossings(store_, walk, roads_, wider);
    std::vector<const Crossing*> stopping;
    for (const Crossing& row : crossings.mapped) if (row.stops && !crossings.ringed.count(&row)) stopping.push_back(&row);
    constexpr double LINE_HALF_M = 0.2;
    const double clear_min = settings_.crossing_half + LINE_HALF_M + settings_.stop_gap_min, clear = settings_.crossing_half + LINE_HALF_M + settings_.stop_gap;
    define_segments(roads_, bound, walkers.split, automatic, stopping, clear);
    align_forks(store_, segments_, map_);
    std::unordered_set<Id> road_ids, segment_nodes;
    for (const Road* road : roads_) road_ids.insert(road->way->id);
    for (const Segment* segment : segments_) { segment_nodes.insert(segment->first); segment_nodes.insert(segment->last); }
    const Restrictions early = restrictions_for(map_, segment_nodes, road_ids, silent_);
    std::unordered_set<Id> held_nodes;
    for (const TurnRule& rule : early.qualified) held_nodes.insert(rule.node);
    ClusterOptions options;
    for (const TurnRule& rule : early.via) {
        std::vector<Id> nodes;
        for (std::size_t i = 1; i + 1 < rule.ways.size(); ++i) if (const Way* way = map_.way(rule.ways[i])) nodes.insert(nodes.end(), way->nodes.begin(), way->nodes.end());
        options.via.push_back(std::move(nodes));
    }
    const auto covers = [](const Segment* segment, Id way) { return segment->covers ? segment->covers->has(way) : way == segment->road->way->id; };
    options.crossing_from = [&](const Segment* segment, Id node) {
        const Points line = segment->first == node ? *segment->points : reversed(*segment->points);
        double nearest = js::INF;
        for (const Crossing* row : stopping) if (!row->road_way || covers(segment, row->road_way)) for (const double s : crossing_stations(line, *row->reach())) nearest = js::min(nearest, s);
        return nearest;
    };
    options.room = CAR_LENGTH_M + clear_min;
    {
        const Clusters free = signal_clusters(segments_, map_, options, silent_);
        for (const TurnRule& rule : early.qualified) {
            const Junction* junction = free.of(rule.node);
            if (!junction || rule_across(rule, *junction, free, early.by_node).empty()) options.held.insert(rule.node);
        }
    }
    Clusters clusters = signal_clusters(segments_, map_, options, diagnose_);
    const auto passable = [&](Id id) {
        const MapNode* node = map_.node(id);
        return !(node && (node->tags.is("highway", "traffic_signals") || node->tags.is("highway", "stop") || node->tags.is("highway", "give_way"))) && !held_nodes.count(id) &&
            !walkers.controls.count(id) && !clusters.junction_of.count(id) && !walkers.split.count(id);
    };
    std::unordered_set<Id> restricted, held;
    for (const Relation& relation : map_.relations) {
        const auto* type = relation.tags.get("type");
        if (!type || type->substr(0, 11) != "restriction") continue;
        for (const Member& member : relation.members) {
            if (member.type == "node") restricted.insert(member.ref);
            if (member.type == "way") if (const Way* way = map_.way(member.ref)) held.insert(way->nodes.begin(), way->nodes.end());
        }
    }
    for (;;) {
        std::unordered_set<std::string> crumbs;
        { const Topology laid = travel_lanes(segments_, clusters, false); for (const Lane& lane : laid.lanes) if (road_length(*lane.line) < CAR_LENGTH_M) crumbs.insert(lane.segment_id); }
        if (!join_short_pieces(store_, segments_, [&](const Segment* piece) { return crumbs.count(piece->key) != 0; },
                [&](Id id) {
                    const MapNode* node = map_.node(id);
                    const auto empty = [&](std::string_view key) { const auto* value = node->tags.get(key); return !value || value->empty(); };
                    return node && passable(id) && empty("highway") && empty("barrier") && !restricted.count(id) && !held.count(id);
                },
                [&](const Segment* piece) { return clusters.junction_of.count(piece->first) || clusters.junction_of.count(piece->last); },
                [&](Segment* gone, Segment* kept, Id node, Id far) {
                    if (auto* arms = clusters.arms.find(far)) for (Segment*& piece : *arms) if (piece == gone) piece = kept;
                    if (auto* arms = clusters.arms.find(node)) arms->clear();
                })) break;
    }
    std::vector<Value> bent;
    for (Segment* segment : segments_) {
        auto smoothed = smooth_bends(store_, *segment->points, car_turn_m() + road_half_width(segment->road) - LANE_WIDTH_M / 2, (LANE_WIDTH_M - CAR_WIDTH_M) / 2);
        segment->points = smoothed.points;
        if (smoothed.tight.empty()) continue;
        std::vector<Value> metres;
        for (const double m : smoothed.tight) metres.push_back(number(js::round(m * 10) / 10));
        bent.push_back(object({{"way_id", num(segment->road->way->id)}, {"at_m", array(std::move(metres))}}));
    }
    if (!bent.empty()) diagnose_("approximation", "road_bend_below_design_vehicle", {{"ways", array(std::move(bent))}});
    Topology topology;
    int crossing_ends = 0;
    std::unordered_set<const Lane*> ruled, give_way;
    const auto held_by = [&](const Lane& lane, bool tail) { // 0 nothing, 1 priority, 2 a stop
        const Id id = tail ? lane.end : lane.start;
        const MapNode* node = map_.node(id);
        if (clusters.at(id) || (node && (node->tags.is("highway", "traffic_signals") || node->tags.is("highway", "stop"))) || walkers.controls.count(id)) return 2;
        const auto* arms = topology.arms_at(id);
        return (arms && arms->size() > 2) || (node && node->tags.is("highway", "give_way")) ? 1 : 0;
    };
    for (int pass = 0;; ++pass) {
        topology = travel_lanes(segments_, clusters, settings_.tunnels);
        std::vector<ShortEnd> short_ends;
        ruled.clear();
        constexpr double BEYOND_EXIT_M = 3.2;
        crossing_ends = cut_crossing_ends(store_, topology.lanes, stopping, [&](const Lane& lane, bool tail) -> std::optional<EndRule> {
            const int holds = held_by(lane, tail);
            if (!tail) return holds || settings_.walking ? std::optional<EndRule>({BEYOND_EXIT_M, BEYOND_EXIT_M, true, !holds && passable(lane.start)}) : std::nullopt;
            if (holds == 2 || (holds == 1 && settings_.stop_at_give_way)) return EndRule{clear_min, clear};
            return settings_.walking ? std::optional<EndRule>({BEYOND_EXIT_M, BEYOND_EXIT_M, true, false}) : std::nullopt;
        }, [&](const Lane& lane, Id way) { return covers(lane.segment, way); }, short_ends, ruled);
        OrderedMap<std::string, std::vector<const ShortEnd*>> groups;
        for (const ShortEnd& row : short_ends) groups[row.segment + ((row.direction == FORWARD) == row.tail ? ":true" : ":false")].push_back(&row);
        bool moved = false;
        for (const auto& group : groups.rows()) {
            const auto& rows = group.second;
            if (std::none_of(rows.begin(), rows.end(), [](const ShortEnd* row) { return row->tail; })) continue;
            Segment* segment = *std::find_if(segments_.begin(), segments_.end(), [&](const Segment* own) { return own->key == rows[0]->segment; });
            const Id node = (rows[0]->direction == FORWARD) == rows[0]->tail ? segment->first : segment->last;
            double by = -js::INF;
            for (const ShortEnd* row : rows) by = js::max(by, row->by);
            moved = (pass < 2 && slide_cut(store_, topology.arms, segment, node, by, passable)) || moved;
        }
        if (moved) continue;
        for (const Lane& lane : topology.lanes) {
            if (!settings_.stop_at_give_way && held_by(lane, true) == 1) ruled.insert(&lane);
            const MapNode* node = map_.node(lane.end);
            if (node && node->tags.is("highway", "give_way")) give_way.insert(&lane);
        }
        break;
    }
    std::unordered_set<Id> within;
    const auto add_within = [&](Id id) { if (map_.node(id) && in_extent(at(id), bound)) within.insert(id); };
    for (const auto& row : topology.incoming.rows()) add_within(row.first);
    for (const auto& row : topology.outgoing.rows()) add_within(row.first);
    for (const auto& row : clusters.junction_of) add_within(row.first);
    const Restrictions restrictions = restrictions_for(map_, within, road_ids, diagnose_);

    // the first pass: which lanes join which, and where a stop line is
    Network first = connect(store_, topology, map_, restrictions.by_node, silent_, settings_, walkers.controls, clusters,
        [&](const Lane& a, const Lane& b, Line& path, std::optional<double>&, std::optional<double>&) { path = store_.line({a.line->back(), b.line->front()}); }, {false, false, false, true});
    struct PairRow { Id node; const Lane *from, *to; };
    std::vector<PairRow> pairs;
    for (const Movement& row : first.movements) {
        const auto& arms = *topology.arms_at(row.node);
        if (!std::all_of(arms.begin(), arms.end(), [](const Segment* arm) { return freeway(arm->road->tags); })) pairs.push_back({row.node, row.from, row.to});
    }
    for (Lane& lane : topology.lanes) { lane.successors.clear(); lane.turn = nullptr; lane.turn_marks.clear(); }
    std::unordered_set<const Lane*> painted(first.stopped.begin(), first.stopped.end());
    painted.insert(give_way.begin(), give_way.end());
    std::vector<const Lane*> lined;
    for (const Lane& lane : topology.lanes) if (painted.count(&lane) && !ruled.count(&lane)) lined.push_back(&lane);
    OrderedMap<Id, JunctionRoads> junctions;
    const auto add_junction = [&](Id node) {
        if (junctions.has(node)) return;
        JunctionRoads row;
        const Junction* merged = clusters.at(node);
        const std::vector<Id> members = merged ? merged->nodes.rows() : std::vector<Id>{node};
        for (const Id id : members) if (projected.count(id)) row.at.push_back({at(id)->x, at(id)->y});
        row.roads = junction_roads(segments_, [&](Id id) { return merged ? merged->nodes.has(id) : id == node; });
        junctions.set(node, std::move(row));
    };
    for (const PairRow& pair : pairs) add_junction(pair.node);
    for (const Lane* lane : lined) add_junction(lane->end);
    std::unordered_map<const Lane*, double> limits;
    std::vector<std::string> beyond;
    for (const Lane* lane : lined) {
        const double d = to_cross_road(*lane->line, junctions.find(lane->end)->roads);
        if (d == js::INF) continue;
        limits[lane] = js::max(0, STOP_LINE_MAX_M - d);
        if (d > STOP_LINE_MAX_M) beyond.push_back(lane->id);
    }
    if (!beyond.empty()) diagnose_("approximation", "stop_line_beyond_limit", {{"lane_ids", texts(beyond)}});
    std::vector<double> laid;
    for (const Lane& lane : topology.lanes) laid.push_back(road_length(*lane.line));

    // moveLaneEnds(), in lane_ends.cpp
    std::unordered_map<std::string, int> segment_numbers;
    std::unordered_map<Id, int> node_numbers;
    const auto number_of_node = [&](Id id) { return node_numbers.emplace(id, static_cast<int>(node_numbers.size())).first->second; };
    const auto line_in = [](Line line) {
        std::vector<Point> out;
        for (std::size_t i = 0; i < line->size(); ++i) out.push_back({(*line)[i]->x, (*line)[i]->y, (*line)[i]->z, static_cast<int>(i)});
        return out;
    };
    LaneEndsIn ends;
    for (const Lane& lane : topology.lanes) {
        LaneIn row;
        row.lines[0] = line_in(lane.line);
        row.width = lane.width;
        row.segment = segment_numbers.emplace(lane.segment_id, static_cast<int>(segment_numbers.size())).first->second;
        row.direction = lane.direction;
        row.start_node = number_of_node(lane.start);
        row.car = lane.allows("car");
        row.motorcycle = lane.allows("motorcycle");
        row.ring = lane.round();
        row.ruled = ruled.count(&lane) != 0;
        if (const auto limit = limits.find(&lane); limit != limits.end()) row.limit = limit->second;
        ends.lanes.push_back(std::move(row));
    }
    for (const PairRow& pair : pairs) ends.pairs.push_back({number_of_node(pair.node), pair.from->index, pair.to->index});
    for (const auto& [node, row] : junctions.rows()) {
        JunctionIn junction{number_of_node(node), {}, {}};
        for (const auto& p : row.at) junction.at.push_back({p[0], p[1]});
        for (const auto& road : row.roads) junction.roads.push_back({road.points, road.half});
        ends.junctions.push_back(std::move(junction));
    }
    const LaneEndsOut moved = move_lane_ends(ends);
    for (Lane& lane : topology.lanes) {
        const auto& changed = moved.lanes[static_cast<std::size_t>(lane.index)][0];
        if (!changed.changed) continue;
        Points points;
        for (const Point& p : changed.points) points.push_back(p.source >= 0 ? (*lane.line)[static_cast<std::size_t>(p.source)] : store_.point(p.x, p.y, p.z));
        lane.line = store_.line(std::move(points));
    }
    for (const Finding& finding : moved.findings) {
        Fields fields;
        const bool turns = finding.code == "junction_path_folded" || finding.code == "junction_turn_below_design_vehicle";
        if (finding.code == "junction_turn_below_design_vehicle") fields.emplace_back("minimum_m", number(js::round(car_turn_m() * 100) / 100));
        std::vector<std::string> names;
        for (const int row : finding.rows) names.push_back(turns ? join_id(*pairs[static_cast<std::size_t>(row)].from, *pairs[static_cast<std::size_t>(row)].to) : topology.lanes[static_cast<std::size_t>(row)].id);
        fields.emplace_back(turns ? "movement_ids" : "lane_ids", texts(names));
        if (finding.code == "junction_turn_below_design_vehicle") fields.emplace_back("reasons", texts(finding.reasons));
        diagnose_("approximation", finding.code.c_str(), std::move(fields));
    }
    std::vector<Line> lines_then;
    for (const Lane& lane : topology.lanes) lines_then.push_back(lane.line);

    // reachEntries()
    std::unordered_set<const Lane*> entered;
    for (const PairRow& pair : pairs) entered.insert(pair.to);
    struct Entry { const Lane* lane; double by; };
    std::vector<Entry> entries;
    for (const Lane& lane : topology.lanes) if (!entered.count(&lane)) if (const double by = laid[static_cast<std::size_t>(lane.index)] - road_length(*lane.line); by > 0.01) entries.push_back({&lane, by});
    std::stable_sort(entries.begin(), entries.end(), [](const Entry& a, const Entry& b) { return b.by < a.by; });
    std::unordered_set<std::string> done;
    for (const Entry& entry : entries) {
        const Lane& lane = *entry.lane;
        const bool backward = lane.direction == BACKWARD;
        if (!done.insert(lane.segment_id + (backward ? ":-1" : ":0")).second) continue;
        const Points& own = *lane.segment->points;
        const Pt p = backward ? own.back() : own.front();
        const auto& nodes = lane.road->way->nodes;
        for (std::size_t i = 0; i + 1 < nodes.size(); ++i) {
            const Pt a = at(nodes[i]), b = at(nodes[i + 1]);
            const double ux = b->x - a->x, uy = b->y - a->y, along = ((p->x - a->x) * ux + (p->y - a->y) * uy) / truthy(ux * ux + uy * uy, 1);
            if (along <= 0 || along >= 1 || js::hypot(a->x + ux * along - p->x, a->y + uy * along - p->y) > 0.01) continue;
            const Pt outer = backward ? b : a;
            const double room = js::hypot(outer->x - p->x, outer->y - p->y), step = js::min(entry.by, room);
            if (room < 0.01 || in_extent(outer, bound)) break;
            const double dx = (outer->x - p->x) / room * step, dy = (outer->y - p->y) / room * step;
            for (Lane& row : topology.lanes) if (row.segment_id == lane.segment_id) {
                const bool start = row.direction == lane.direction;
                Points points = *row.line;
                Pt& end = start ? points.front() : points.back();
                end = store_.point(end->x + dx, end->y + dy, end->z);
                row.line = store_.line(std::move(points));
            }
            break;
        }
    }
    for (Lane& lane : topology.lanes) for (const bool end : {false, true}) {
        const Points& own = *lane.line;
        const std::size_t n = own.size(), last = end ? n - 1 : 0, next = end ? n - 2 : 1;
        if (n > 2 && js::hypot(own[last]->x - own[next]->x, own[last]->y - own[next]->y) < 0.1) {
            Points points = own;
            points.erase(points.begin() + static_cast<std::ptrdiff_t>(next));
            lane.line = store_.line(std::move(points));
        }
    }

    // the connectors: those the passes kept for lines that are still the same, the others made from the lanes as they now are
    std::unordered_map<std::uint64_t, JunctionPath> paths_kept;
    const auto pair_key = [](int from, int to) { return static_cast<std::uint64_t>(static_cast<std::uint32_t>(from)) << 32 | static_cast<std::uint32_t>(to); };
    const auto as_before = [&](int lane) { return topology.lanes[static_cast<std::size_t>(lane)].line == lines_then[static_cast<std::size_t>(lane)]; };
    for (const KeptPath& row : moved.kept) if (as_before(row.from) && as_before(row.to)) paths_kept.emplace(pair_key(row.from, row.to), row.path);
    for (Lane& lane : topology.lanes) ends.lanes[static_cast<std::size_t>(lane.index)].lines[0] = line_in(lane.line);
    const auto made_new = connector(ends);
    std::unordered_map<std::uint64_t, Line> path_lines;
    const Connector geometry = [&](const Lane& a, const Lane& b, Line& path, std::optional<double>& radius, std::optional<double>& kink) {
        const std::uint64_t key = pair_key(a.index, b.index);
        auto found = paths_kept.find(key);
        if (found == paths_kept.end()) found = paths_kept.emplace(key, made_new(a.index, b.index)).first;
        const JunctionPath& made = found->second;
        Line& line = path_lines[key];
        if (!line) {
            Points points{a.line->back()};
            for (std::size_t i = 1; i + 1 < made.path.size(); ++i) points.push_back(store_.point(made.path[i].x, made.path[i].y, made.path[i].z));
            points.push_back(b.line->front());
            line = store_.line(std::move(points));
        }
        path = line;
        radius = made.min_radius_m;
        kink = made.kink_rad;
    };
    Network network = connect(store_, topology, map_, restrictions.by_node, diagnose_, settings_, walkers.controls, clusters, geometry,
        {settings_.signed_turn_yields, settings_.lane_drop_turns, settings_.ring_drop_outer, false});
    const std::vector<Value> sections = connect_shared_roads(store_, shared_roads_, map_, projected, bound, topology, network, profiles_, diagnose_);
    Value walked;
    if (!settings_.walking) {
        std::unordered_set<Id> road_nodes, connected;
        for (const Movement& move : network.movements) for (const auto& field : move.shared) if (field.first == "source_osm_way_id") connected.insert(static_cast<Id>(field.second->number));
        for (const Road* road : roads_) road_nodes.insert(road->way->nodes.begin(), road->way->nodes.end());
        for (const Road* road : shared_roads_) if (connected.count(road->way->id)) road_nodes.insert(road->way->nodes.begin(), road->way->nodes.end());
        walked = pedestrian_network(store_, map_, road_nodes, [this](Id id) { return at(id); }, bound, topology, network, diagnose_, diagnose_);
    }
    const std::size_t before_people = told_.size();
    std::vector<Value> route_restrictions;
    for (const auto* rules : {&restrictions.qualified, &restrictions.via}) for (const TurnRule& rule : *rules) {
        std::vector<Value> compiled;
        bool unresolved = false;
        const Value id = num(rule.id);
        const auto entry = [&](const std::string& name, const char* kind, const std::vector<std::string>& from, const std::vector<std::string>& to) {
            Fields fields{{"id", text(name)}, {"source_relation_id", id}, {"kind", text(kind)}, {"lane_groups", array({texts(from), texts(to)})}};
            append(fields, rule.scope);
            compiled.push_back(object(std::move(fields)));
        };
        const std::string name = "osm-restriction:" + std::to_string(rule.id);
        const Junction* junction = rule.node ? clusters.of(rule.node) : nullptr;
        if (!rule.node) {
            const auto made = via_restriction(rule, map_, topology.lanes, within, clusters);
            if (!made) unresolved = true;
            else if (*made) compiled.push_back(*made);
        } else if (junction) {
            const auto rows = rule_across(rule, *junction, clusters, restrictions.by_node);
            unresolved = rows.empty();
            for (std::size_t index = 0; index < rows.size(); ++index) {
                const auto lanes_of = [&](Id way, Direction travel, bool at_end, OrderedSet<std::string>& to) {
                    for (const Lane& lane : topology.lanes) if (lane.way == way && lane.direction == travel && (at_end ? lane.end : lane.start) == junction->id) to.add(lane.id);
                };
                OrderedSet<std::string> from, to;
                lanes_of(rows[index].segment->road->way->id, rows[index].direction, true, from);
                for (const Exit& exit : rows[index].exits) lanes_of(exit.segment->road->way->id, exit.direction, false, to);
                if (from.size() && to.size()) entry(name + (index ? ":" + std::to_string(index + 1) : ""), "no", from.rows(), to.rows());
                else unresolved = true;
            }
        } else {
            std::vector<std::string> from, to;
            std::unordered_set<const Lane*> targets;
            bool joins = false;
            if (const auto* rows = topology.outgoing.find(rule.node)) for (const Lane* lane : *rows) if (lane->way == rule.to) { to.push_back(lane->id); targets.insert(lane); }
            if (const auto* rows = topology.incoming.find(rule.node)) for (const Lane* lane : *rows) if (lane->way == rule.from) {
                from.push_back(lane->id);
                joins = joins || std::any_of(lane->successors.begin(), lane->successors.end(), [&](const Lane* next) { return targets.count(next) != 0; });
            }
            if (from.empty() || to.empty() || (rule.only && !joins)) unresolved = true;
            else entry(name, rule.only ? "only" : "no", from, to);
        }
        if (unresolved) diagnose_("blocking", "turn_restriction_unresolved", {{"relation_id", id}, {"reason", text("unresolved_lanes")}});
        if (!compiled.empty() && rule.always) diagnose_("approximation", "turn_condition_always_active", {{"relation_id", id}});
        route_restrictions.insert(route_restrictions.end(), compiled.begin(), compiled.end());
    }
    if (topology.lanes.empty()) diagnose_("blocking", "no_routable_roads_in_selection", {});
    diagnose_("approximation", "unverified_widths_lane_connections_and_road_elevation", {});
    const bool speeds = std::any_of(topology.lanes.begin(), topology.lanes.end(), [](const Lane& lane) { return freeway_or_trunk(lane.road->tags); });
    if (speeds) for (Lane& lane : topology.lanes) lane.limit = freeway_or_trunk(lane.road->tags) ? *lane.road->speed : js::min(13.89, lane.road->speed.value_or(11.11));

    // where to change lanes; with a pedestrian level only once JavaScript has added the walkers' stop lines
    std::vector<Value> zones, zone_told;
    if (!settings_.walking) {
        std::swap(told_, zone_told);
        zones = lane_changes(topology, network, roads_, route_restrictions, diagnose_);
        std::swap(told_, zone_told);
    }

    // the result; one array of vehicle types stands for all the lanes that share it
    std::unordered_map<Types, Value> types;
    std::vector<Value> lanes, movements, tagged;
    for (const Lane& lane : topology.lanes) {
        Value row = lane_value(store_, lane, speeds);
        Value& allowed = types[lane.types];
        if (!allowed) allowed = texts(*lane.types);
        for (auto it = row->fields.begin(); it != row->fields.end(); ++it) if (it->first == "successors") { row->fields.insert(it, {"allowed_types", allowed}); break; }
        lanes.push_back(std::move(row));
    }
    for (const Movement& move : network.movements) {
        Fields fields{{"id", text(move.id)}, {"incoming_lane_id", text(move.from->id)}, {"outgoing_lane_id", text(move.to->id)}, {"path_m", line(move.path)}};
        if (move.shared.empty()) {
            fields.emplace_back("source_node_id", store_.id(move.node));
            if (move.radius) fields.emplace_back("curve_min_radius_m", number(*move.radius));
            if (move.conflicts) fields.emplace_back("conflict_movement_ids", texts(*move.conflicts));
        } else append(fields, move.shared);
        movements.push_back(object(std::move(fields)));
    }
    const auto listed = [](std::vector<Value> rows) { return rows.empty() ? nullptr : array(std::move(rows)); };
    std::vector<Value> roads;
    if (settings_.walking) for (const Road* road : roads_) roads.push_back(num(road->way->id));
    if (settings_.walking) for (const Road* road : roads_) if (std::any_of(road->tags.rows().begin(), road->tags.rows().end(), [](const auto& row) { return row.first == "change" || row.first.substr(0, 7) == "change:"; })) {
        // what site-lane-changes.mjs reads of a road
        Fields tags;
        for (const auto& row : road->tags.rows()) tags.emplace_back(std::string(row.first), text(std::string(row.second)));
        tagged.push_back(object({{"tags", object(std::move(tags))}, {"bidirectional", boolean(road->both_ways)}, {"way", object({{"id", num(road->way->id)}})}}));
    }
    return object({{"coverage", text(covered)}, {"lanes", array(std::move(lanes))},
        {"network", object({{"movements", array(std::move(movements))}, {"stop_lines", array(std::move(network.stop_lines))}, {"signal_groups", array(std::move(network.signal_groups))}, {"yield_rules", listed(std::move(network.yields))},
            {"stop_controls", listed(std::move(network.stop_controls))}, {"all_way_stops", listed(std::move(network.all_way_stops))}, {"unsignalized_junctions", listed(std::move(network.unsignalized))}})},
        {"sections", array(sections)}, {"route_restrictions", array(std::move(route_restrictions))}, {"pedestrian_network", walked}, {"diagnostics", array(told_)}, {"before_people", number(static_cast<double>(before_people))},
        {"crossing_ends", number(crossing_ends)}, {"tunnels", array(topology.tunnels)}, {"roads", array(std::move(roads))}, {"change_roads", array(std::move(tagged))},
        {"change_zones", settings_.walking ? nullptr : object({{"zones", array(std::move(zones))}, {"diagnostics", array(std::move(zone_told))}})}});
}

Wire import_site(std::string_view source, std::string_view walk, std::string_view settings) {
    Importer importer(source, walk, settings); // the result points into it
    return write(importer.run());
}

} // namespace junction::map::site
