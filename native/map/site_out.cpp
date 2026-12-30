// The result as a tree with shared parts, and the tree as numbers and texts.
#include "js_text.h"
#include "site_model.h"

namespace junction::map::site {

using Kind = Node::Kind;
namespace {
Value made(Kind kind) { auto node = std::make_shared<Node>(); node->kind = kind; return node; }
}
Value null() { return made(Kind::Null); }
Value boolean(bool value) { auto out = made(Kind::Boolean); out->boolean = value; return out; }
Value number(double value) { auto out = made(Kind::Number); out->number = value; return out; }
Value text(std::string value) { auto out = made(Kind::String); out->string = std::move(value); return out; }
Value array(std::vector<Value> items) { auto out = made(Kind::Array); out->items = std::move(items); return out; }
Value given(int index) { auto out = made(Kind::Given); out->number = index; return out; }
Value line(Line value) { auto out = made(Kind::Line); out->data = value; return out; }
Value texts(const std::vector<std::string>& rows) {
    std::vector<Value> items;
    items.reserve(rows.size());
    for (const auto& row : rows) items.push_back(text(row));
    return array(std::move(items));
}
Value ids(const std::vector<Id>& rows) {
    std::vector<Value> items;
    for (const Id row : rows) items.push_back(number(static_cast<double>(row)));
    return array(std::move(items));
}
void append(Fields& to, const Fields& more) {
    for (const auto& row : more) {
        bool had = false;
        for (auto& own : to) if (own.first == row.first) { own.second = row.second; had = true; break; }
        if (!had) to.push_back(row);
    }
}
Value object(Fields fields) {
    auto out = made(Kind::Object);
    for (auto& row : fields) if (row.second) out->fields.push_back(std::move(row));
    return out;
}
void set(const Value& object, const char* key, Value value) {
    for (auto& row : object->fields) if (row.first == key) { row.second = std::move(value); return; }
    object->fields.emplace_back(key, std::move(value));
}

namespace {
// 0 undefined, 1 null, 2 false, 3 true, 4 number, 5 text, 6 array of so many, 7 object of so many keys, 8 one that came before,
// 9 a point, 10 one of the caller's things
struct Writer {
    Wire wire;
    std::unordered_map<std::string, int> texts;
    std::unordered_map<const void*, int> seen; // arrays, objects and points, by the order they come in
    std::vector<const std::string*> order;
    int count = 0;

    void put(double value) { wire.numbers.push_back(value); }
    void word(const std::string& value) {
        const auto [at, fresh] = texts.emplace(value, static_cast<int>(texts.size()));
        if (fresh) order.push_back(&at->first);
        put(at->second);
    }
    bool again(const void* data) {
        const auto [at, fresh] = seen.emplace(data, count);
        if (fresh) { ++count; return false; }
        put(8);
        put(at->second);
        return true;
    }
    void point(Pt p) {
        if (again(p)) return;
        put(9);
        put(p->x);
        put(p->y);
        put(p->z);
    }
    void value(const Value& of) {
        if (!of) return put(0);
        switch (of->kind) {
            case Kind::Null: return put(1);
            case Kind::Boolean: return put(of->boolean ? 3 : 2);
            case Kind::Number: put(4); return put(of->number);
            case Kind::String: put(5); return word(of->string);
            case Kind::Given: put(10); return put(of->number);
            case Kind::Point: return point(static_cast<Pt>(of->data));
            case Kind::Line: {
                if (again(of->data)) return;
                const Points& points = *static_cast<Line>(of->data);
                put(6);
                put(static_cast<double>(points.size()));
                for (const Pt p : points) point(p);
                return;
            }
            case Kind::Array:
                if (again(of->data ? of->data : of.get())) return;
                put(6);
                put(static_cast<double>(of->items.size()));
                for (const Value& item : of->items) value(item);
                return;
            case Kind::Object:
                if (again(of.get())) return;
                put(7);
                put(static_cast<double>(of->fields.size()));
                for (const auto& row : of->fields) {
                    word(row.first);
                    value(row.second);
                }
        }
    }
};
} // namespace

Wire write(const Value& root) {
    Writer writer;
    writer.value(root);
    std::string& texts = writer.wire.texts;
    texts = "[";
    for (std::size_t i = 0; i < writer.order.size(); ++i) {
        if (i) texts += ',';
        texts += js::quoted(*writer.order[i]);
    }
    texts += ']';
    return std::move(writer.wire);
}

} // namespace junction::map::site
