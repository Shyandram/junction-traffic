// The snapshot and the settings read from JSON: snapshotObjects() of research/site-osm.mjs.
#include <algorithm>
#include <cmath>

#include "js_text.h"
#include "site_model.h"
#include "../core/third_party/yyjson/yyjson.h"

namespace junction::map::site {
namespace {

std::shared_ptr<yyjson_doc> parsed(std::string_view json) {
    std::shared_ptr<yyjson_doc> doc(yyjson_read(json.data(), json.size(), YYJSON_READ_NOFLAG), [](yyjson_doc* read) { yyjson_doc_free(read); });
    require(doc != nullptr, "JSON");
    return doc;
}
std::string_view view(yyjson_val* value) { return {yyjson_get_str(value), yyjson_get_len(value)}; }
// JSON.parse keeps the last of a key given twice
yyjson_val* field(yyjson_val* object, const char* name) {
    yyjson_val *found = nullptr, *key, *value;
    std::size_t index, count;
    const std::string_view wanted(name);
    yyjson_obj_foreach(object, index, count, key, value) if (view(key) == wanted) found = value;
    return found;
}
Id whole(yyjson_val* value) {
    require(value && yyjson_is_num(value), "an id that is no number");
    const double number = yyjson_get_num(value);
    require(number == std::floor(number) && std::fabs(number) <= 9007199254740991.0 && number > 0, "an id that is no whole number");
    return static_cast<Id>(number);
}
double number_or(yyjson_val* value, double other) { return value && yyjson_is_num(value) ? yyjson_get_num(value) : other; }

Tags read_tags(yyjson_val* object) {
    Tags tags;
    if (!object) return tags;
    require(yyjson_is_obj(object), "tags that are no object");
    std::size_t index, count;
    yyjson_val *key, *value;
    yyjson_obj_foreach(object, index, count, key, value) {
        require(yyjson_is_str(value), "a tag that is no text");
        require(!js::is_index(view(key)), "a tag named by a number");
        tags.set(view(key), view(value));
    }
    return tags;
}

} // namespace

void Tags::set(std::string_view key, std::string_view value) {
    for (auto& row : rows_) if (row.first == key) { row.second = value; return; }
    rows_.emplace_back(key, value);
}
const std::string_view* Tags::get(std::string_view key) const {
    for (const auto& row : rows_) if (row.first == key) return &row.second;
    return nullptr;
}

Snapshot read_snapshot(std::string_view json, bool strict) {
    Snapshot out;
    const auto doc = parsed(json);
    out.held = doc;
    yyjson_val* root = yyjson_doc_get_root(doc.get());
    require(yyjson_is_obj(root), "a snapshot that is no object");
    yyjson_val* elements = field(root, "elements");
    require(elements && yyjson_is_arr(elements), "a snapshot without elements");
    if (strict) {
        yyjson_val* version = field(root, "version");
        require(version && (yyjson_is_num(version) ? yyjson_get_num(version) : yyjson_is_str(version) ? js::to_number(view(version)) : 0) == 0.6 &&
            yyjson_arr_size(elements) <= 200'000, "Expected a bounded OSM API 0.6 JSON snapshot");
        require(!field(root, "remark"), "a snapshot with a remark");
    }
    if (yyjson_val* bounds = field(root, "bounds")) {
        const auto side = [&](const char* name) { yyjson_val* value = field(bounds, name); require(value && yyjson_is_num(value), "bounds"); return yyjson_get_num(value); };
        require(yyjson_is_obj(bounds), "bounds");
        out.bounds = Bounds{side("minlat"), side("minlon"), side("maxlat"), side("maxlon")};
        require(out.bounds->minlat < out.bounds->maxlat && out.bounds->minlon < out.bounds->maxlon, "bounds");
    }
    std::unordered_set<Id> relations;
    std::size_t index, count;
    yyjson_val* row;
    yyjson_arr_foreach(elements, index, count, row) {
        require(yyjson_is_obj(row), "an element that is no object");
        yyjson_val *type = field(row, "type"), *tags = field(row, "tags"), *nodes = field(row, "nodes");
        require(type && yyjson_is_str(type), "an element without a type");
        const std::string_view kind = view(type);
        if (!strict && kind != "node" && kind != "way") continue;
        const Id id = whole(field(row, "id"));
        if (kind == "node") {
            MapNode node{id, number_or(field(row, "lat"), js::NOT_A_NUMBER), number_or(field(row, "lon"), js::NOT_A_NUMBER), std::nullopt, read_tags(tags), tags != nullptr};
            if (yyjson_val* elevation = field(row, "elevation_m"); elevation && !yyjson_is_null(elevation)) node.elevation = number_or(elevation, js::NOT_A_NUMBER);
            out.nodes.push_back(std::move(node));
            const MapNode* made = &out.nodes.back();
            if (strict) require(out.node_at.emplace(id, made).second, "a node twice");
            // the walking snapshot: a later one with tags stands for an earlier one
            else if (!out.node_at.count(id) || made->tagged) out.node_at[id] = made;
        } else if (kind == "way") {
            Way way{id, {}, false, read_tags(tags)};
            if (nodes && yyjson_is_arr(nodes)) {
                way.has_nodes = true;
                way.nodes.reserve(yyjson_arr_size(nodes));
                std::size_t at, size;
                yyjson_val* node;
                yyjson_arr_foreach(nodes, at, size, node) way.nodes.push_back(whole(node));
            } else require(!nodes, "nodes that are no list");
            if (!strict && !way.has_nodes) continue;
            out.ways.push_back(std::move(way));
            if (strict) require(out.way_at.emplace(id, &out.ways.back()).second, "a way twice");
        } else {
            require(kind == "relation" && relations.insert(id).second, "an element of another type, or twice");
            Relation relation{id, read_tags(tags), {}, false};
            const auto* named = relation.tags.get("type");
            yyjson_val* members = field(row, "members");
            // only turn restrictions are read
            if (named && named->substr(0, 11) == "restriction") {
                require(members && yyjson_is_arr(members), "a restriction without members");
                relation.has_members = true;
                std::size_t at, size;
                yyjson_val* member;
                yyjson_arr_foreach(members, at, size, member) {
                    require(yyjson_is_obj(member), "a member that is no object");
                    yyjson_val *of = field(member, "type"), *role = field(member, "role");
                    relation.members.push_back({of && yyjson_is_str(of) ? view(of) : "", role && yyjson_is_str(role) ? view(role) : "", whole(field(member, "ref"))});
                }
            }
            out.relations.push_back(std::move(relation));
        }
    }
    for (const Way& way : out.ways) out.sorted.push_back(&way);
    std::stable_sort(out.sorted.begin(), out.sorted.end(), [](const Way* a, const Way* b) { return a->id < b->id; });
    for (const Relation& relation : out.relations) out.relations_sorted.push_back(&relation);
    std::stable_sort(out.relations_sorted.begin(), out.relations_sorted.end(), [](const Relation* a, const Relation* b) { return a->id < b->id; });
    return out;
}

Settings read_settings(std::string_view json) {
    const auto doc = parsed(json);
    yyjson_val* root = yyjson_doc_get_root(doc.get());
    const auto need = [&](yyjson_val* object, const char* name) { yyjson_val* value = field(object, name); require(value && yyjson_is_num(value), name); return yyjson_get_num(value); };
    const auto on = [&](const char* name) { return yyjson_is_true(field(root, name)); };
    const auto given = [&](const char* name) { yyjson_val* value = field(root, name); return value && !yyjson_is_null(value) ? value : nullptr; };
    Settings out{};
    out.lat = need(root, "lat");
    out.lon = need(root, "lon");
    out.elevation = need(root, "elevation_m");
    if (yyjson_val* half = given("half_size_m")) out.half_size = yyjson_get_num(half);
    if (yyjson_val* bounds = given("bounds")) out.bounds = Bounds{need(bounds, "minlat"), need(bounds, "minlon"), need(bounds, "maxlat"), need(bounds, "maxlon")};
    require(out.bounds || out.half_size, "an area without a size");
    out.left_hand = on("left_hand");
    out.walking = on("walking");
    out.infer_lanes = on("infer_lanes");
    out.tunnels = on("tunnels");
    out.signed_turn_yields = on("signed_turn_yields");
    out.lane_drop_turns = on("lane_drop_turns");
    out.ring_drop_outer = on("ring_drop_outer");
    if (yyjson_val* country = given("country")) out.country = std::string(view(country));
    out.crossing_half = need(root, "crossing_half_m");
    out.stop_gap_min = need(root, "stop_gap_min_m");
    out.stop_gap = need(root, "stop_gap_m");
    out.stop_at_give_way = on("stop_at_give_way");
    out.lane_drop_country = on("lane_drop_country");
    if (yyjson_val* law = given("priority_law")) out.priority_law = std::string(view(law));
    yyjson_val* by_class = given("priority_by_class");
    require(by_class && yyjson_is_str(by_class), "priority_by_class");
    out.priority_by_class = std::string(view(by_class));
    if (yyjson_val* classes = given("class_radius")) {
        std::size_t index, count;
        yyjson_val *key, *value;
        yyjson_obj_foreach(classes, index, count, key, value) out.class_radius.emplace_back(std::string(view(key)), yyjson_get_num(value));
    }
    if (yyjson_val* clock = given("clock")) out.clock = Clock{static_cast<int>(need(clock, "month")), static_cast<int>(need(clock, "weekday")), need(clock, "minute")};
    if (yyjson_val* profiles = given("profiles")) {
        std::size_t index, count;
        yyjson_val* row;
        yyjson_arr_foreach(profiles, index, count, row) {
            Profile profile{whole(field(row, "way")), {}, static_cast<int>(need(row, "sources"))};
            yyjson_val* anchors = field(row, "anchors");
            for (std::size_t i = 0; i + 1 < yyjson_arr_size(anchors); i += 2) profile.anchors.emplace_back(whole(yyjson_arr_get(anchors, i)), yyjson_get_num(yyjson_arr_get(anchors, i + 1)));
            out.profiles.push_back(std::move(profile));
        }
    }
    return out;
}

} // namespace junction::map::site
