// The text rules of the tags: conditional access and turns (research/site-turn-calendar.mjs), counts and widths.
#include <algorithm>
#include <cmath>

#include "js_text.h"
#include "site_model.h"

namespace junction::map::site {
namespace {

// The length of the white space (`\s`) at `at`, or 0.
std::size_t space_at(std::string_view text, std::size_t at) {
    if (at >= text.size()) return 0;
    const auto byte = [&](std::size_t i) { return i < text.size() ? static_cast<unsigned char>(text[i]) : 0u; };
    const unsigned c = byte(at);
    if (c == ' ' || (c >= 9 && c <= 13)) return 1;
    if (c == 0xC2 && byte(at + 1) == 0xA0) return 2;
    const unsigned code = (c & 0xF) << 12 | (byte(at + 1) & 0x3F) << 6 | (byte(at + 2) & 0x3F);
    if (c >= 0xE0 && c < 0xF0 && (code == 0x1680 || (code >= 0x2000 && code <= 0x200A) || code == 0x2028 || code == 0x2029 || code == 0x202F ||
        code == 0x205F || code == 0x3000 || code == 0xFEFF)) return 3;
    return 0;
}
void skip(std::string_view text, std::size_t& at) { while (const std::size_t n = space_at(text, at)) at += n; }
bool digit(char c) { return c >= '0' && c <= '9'; }
bool digits(std::string_view text) { return !text.empty() && std::all_of(text.begin(), text.end(), digit); }
std::string_view word_at(std::string_view text, std::size_t& at) { // [a-z_]*
    const std::size_t from = at;
    while (at < text.size() && ((text[at] >= 'a' && text[at] <= 'z') || text[at] == '_')) ++at;
    return text.substr(from, at - from);
}

constexpr std::string_view WEEKDAYS[]{"Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"};
constexpr std::string_view MONTHS[]{"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
constexpr int ALL_DAYS = 127, MINUTES_PER_DAY = 1440;
template <std::size_t N>
int named_at(const std::string_view (&names)[N], std::string_view text, std::size_t& at) { // which name stands there, or -1
    for (std::size_t i = 0; i < N; ++i) if (text.substr(at, names[i].size()) == names[i]) { at += names[i].size(); return static_cast<int>(i); }
    return -1;
}

std::optional<std::vector<CalendarRow>> time_ranges(std::optional<std::string_view> text, int mask) {
    if (!text || text->empty() || *text == "24/7") return std::vector<CalendarRow>{{mask, 0, MINUTES_PER_DAY}};
    std::vector<CalendarRow> ranges;
    for (std::string_view term : split(*text, ',')) {
        term = trim(term);
        const auto clock = [&](std::size_t& at) -> int {
            if (at + 5 > term.size() || !digit(term[at]) || !digit(term[at + 1]) || term[at + 2] != ':' || term[at + 3] < '0' || term[at + 3] > '5' || !digit(term[at + 4])) return -1;
            const int minutes = ((term[at] - '0') * 10 + term[at + 1] - '0') * 60 + (term[at + 3] - '0') * 10 + term[at + 4] - '0';
            at += 5;
            return minutes;
        };
        std::size_t at = 0;
        const int from = clock(at);
        if (from < 0) return std::nullopt;
        skip(term, at);
        if (at >= term.size() || term[at] != '-') return std::nullopt;
        skip(term, ++at);
        const int until = clock(at);
        if (until < 0 || at != term.size()) return std::nullopt;
        if (from >= MINUTES_PER_DAY || until > MINUTES_PER_DAY || from == until) return std::nullopt;
        if (from < until) ranges.push_back({mask, from, until});
        else {
            ranges.push_back({mask, from, MINUTES_PER_DAY});
            if (until > 0) ranges.push_back({(mask << 1 & ALL_DAYS) | (mask >> 6), 0, until});
        }
    }
    return ranges;
}

// `Mo-Fr, Su 07:00-09:00`: the days and what follows them; false where the text does not begin with days.
std::optional<std::vector<CalendarRow>> term_ranges(std::string_view pattern) {
    std::size_t at = 0;
    int mask = 0, from = named_at(WEEKDAYS, pattern, at);
    if (from < 0) return time_ranges(pattern, ALL_DAYS);
    for (;;) {
        int to = from;
        std::size_t next = at;
        skip(pattern, next);
        if (next < pattern.size() && pattern[next] == '-') {
            skip(pattern, ++next);
            if (const int day = named_at(WEEKDAYS, pattern, next); day >= 0) { to = day; at = next; }
        }
        for (int day = from;; day = (day + 1) % 7) {
            mask |= 1 << day;
            if (day == to) break;
        }
        next = at;
        skip(pattern, next);
        if (next >= pattern.size() || pattern[next] != ',') break;
        skip(pattern, ++next);
        from = named_at(WEEKDAYS, pattern, next);
        if (from < 0) break;
        at = next;
    }
    if (at == pattern.size()) return time_ranges(std::nullopt, mask);
    std::size_t rest = at;
    skip(pattern, rest);
    if (rest == at) return std::nullopt; // what follows is neither days nor times
    return time_ranges(pattern.substr(rest), mask);
}

} // namespace

std::vector<std::string_view> split(std::string_view text, char by) {
    std::vector<std::string_view> parts;
    for (std::size_t from = 0;;) {
        const std::size_t to = text.find(by, from);
        parts.push_back(text.substr(from, to == std::string_view::npos ? to : to - from));
        if (to == std::string_view::npos) return parts;
        from = to + 1;
    }
}
std::string_view trim(std::string_view text) {
    std::size_t from = 0, to = text.size();
    skip(text, from);
    for (bool cut = true; cut && to > from;) {
        cut = false;
        for (std::size_t n = 1; n <= 3 && n <= to - from; ++n) if (space_at(text, to - n) == n) { to -= n; cut = true; break; }
    }
    return text.substr(from, to - from);
}
double parse_float(std::string_view text) {
    text = trim(text);
    std::size_t at = 0;
    if (at < text.size() && (text[at] == '+' || text[at] == '-')) ++at;
    if (text.substr(at, 8) == "Infinity") return text[0] == '-' ? -js::INF : js::INF;
    const std::size_t from = at;
    while (at < text.size() && digit(text[at])) ++at;
    std::size_t count = at - from;
    if (at < text.size() && text[at] == '.') {
        std::size_t next = at + 1;
        while (next < text.size() && digit(text[next])) ++next;
        count += next - at - 1;
        if (count) at = next;
    }
    if (!count) return js::NOT_A_NUMBER;
    if (at < text.size() && (text[at] == 'e' || text[at] == 'E')) {
        std::size_t next = at + 1;
        if (next < text.size() && (text[next] == '+' || text[next] == '-')) ++next;
        if (next < text.size() && digit(text[next])) {
            while (next < text.size() && digit(text[next])) ++next;
            at = next;
        }
    }
    return js::to_number(text.substr(0, at));
}

bool public_access(std::string_view value) { return value == "yes" || value == "designated" || value == "permissive" || value == "official"; }
bool drive_road(const Tags& tags) {
    static const std::unordered_set<std::string_view> roads{"motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link", "secondary",
        "secondary_link", "tertiary", "tertiary_link", "unclassified", "residential", "living_street", "service", "busway"};
    const auto* highway = tags.get("highway");
    return highway && roads.count(*highway);
}
bool priority_sign(const Tags* tags) { return tags && (tags->is("highway", "stop") || tags->is("highway", "give_way")); }

std::optional<int> lane_count(const Tags& tags, std::string_view key) {
    const auto* value = tags.get(key);
    if (!value || !digits(*value) || (*value)[0] == '0' || value->size() > 2) return std::nullopt;
    const int count = static_cast<int>(js::to_number(*value));
    return count <= 12 ? std::optional<int>(count) : std::nullopt;
}
// for_lanes: /^\d+(\.\d+)?( ?m)?$/ (site-lane-counts.mjs); else /^(\d+(?:\.\d+)?)\s*m?$/ (site-single-lane.mjs)
std::optional<double> width_of(const Tags& tags, bool for_lanes) {
    const auto* found = tags.get("width");
    if (!found) return std::nullopt;
    const std::string_view text = *found;
    std::size_t at = 0;
    while (at < text.size() && digit(text[at])) ++at;
    if (!at) return std::nullopt;
    if (at + 1 < text.size() && text[at] == '.' && digit(text[at + 1])) for (++at; at < text.size() && digit(text[at]);) ++at;
    const double value = js::to_number(text.substr(0, at));
    std::string_view rest = text.substr(at);
    if (for_lanes) return rest.empty() || rest == "m" || rest == " m" ? std::optional<double>(value) : std::nullopt;
    std::size_t skipped = 0;
    skip(rest, skipped);
    rest = rest.substr(skipped);
    return rest.empty() || rest == "m" ? std::optional<double>(value) : std::nullopt;
}

std::optional<Conditional> parse_conditional_turn(std::string_view text) {
    const std::string_view trimmed = trim(text);
    if (trimmed.empty() || trimmed.back() == ';') return std::nullopt;
    Conditional out;
    bool had = false;
    for (std::size_t at = 0; at < text.size();) {
        skip(text, at);
        const std::string_view rule = word_at(text, at);
        if (rule.empty()) return std::nullopt;
        skip(text, at);
        if (at >= text.size() || text[at] != '@') return std::nullopt;
        skip(text, ++at);
        std::string_view terms;
        if (at < text.size() && text[at] == '(') {
            const std::size_t end = text.find_first_of("()", at + 1);
            if (end == std::string_view::npos || text[end] != ')') return std::nullopt;
            terms = text.substr(at + 1, end - at - 1);
            at = end + 1;
        } else {
            const std::size_t end = std::min(text.find_first_of("();", at), text.size());
            if (end == at) return std::nullopt;
            terms = text.substr(at, end - at);
            at = end;
        }
        skip(text, at);
        if (at < text.size() && text[at++] != ';') return std::nullopt;
        if (had && out.value != rule) return std::nullopt;
        had = true;
        out.value = rule;
        for (std::string_view term : split(terms, ';')) {
            const std::string_view pattern = trim(term);
            if (pattern.empty()) return std::nullopt;
            const auto ranges = term_ranges(pattern);
            if (!ranges) return std::nullopt;
            out.calendar.insert(out.calendar.end(), ranges->begin(), ranges->end());
        }
    }
    return out;
}

std::optional<Conditional> parse_conditional_on(std::string_view text, const Clock& clock) {
    if (auto plain = parse_conditional_turn(text)) return plain;
    std::size_t at = 0;
    skip(text, at);
    const std::string rule(word_at(text, at));
    if (rule.empty()) return std::nullopt;
    skip(text, at);
    if (at >= text.size() || text[at] != '@') return std::nullopt;
    skip(text, ++at);
    if (at >= text.size() || text[at] != '(') return std::nullopt;
    const std::size_t end = text.find_first_of("()", at + 1);
    if (end == std::string_view::npos || text[end] != ')') return std::nullopt;
    const std::string_view inside = text.substr(at + 1, end - at - 1);
    at = end + 1;
    skip(text, at);
    if (at != text.size()) return std::nullopt;
    std::vector<std::string> kept;
    for (std::string_view term : split(inside, ';')) {
        std::string_view days = trim(term);
        std::size_t next = 0;
        if (const int from = named_at(MONTHS, days, next); from >= 0) {
            int to = from;
            std::size_t more = next;
            skip(days, more);
            if (more < days.size() && days[more] == '-') {
                skip(days, ++more);
                if (const int month = named_at(MONTHS, days, more); month >= 0) { to = month; next = more; }
            }
            std::size_t blank = next;
            skip(days, blank);
            std::optional<std::size_t> rest;
            if (blank < days.size() && days[blank] == ':') {
                std::size_t after = blank + 1;
                skip(days, after);
                if (after > blank + 1) rest = after;
            }
            if (!rest && blank > next) rest = blank;
            if (rest) {
                if (from <= to ? clock.month < from || clock.month > to : clock.month < from && clock.month > to) continue;
                days = days.substr(*rest);
            }
        }
        // .replace(/\s*,\s*PH\b|\bPH\s*,\s*/g, "")
        const auto wordy = [&](std::size_t i) { const char c = i < days.size() ? days[i] : ' '; return digit(c) || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_'; };
        std::string out;
        for (std::size_t i = 0; i < days.size();) {
            std::size_t j = i;
            skip(days, j);
            if (j < days.size() && days[j] == ',') {
                skip(days, ++j);
                if (days.substr(j, 2) == "PH" && !wordy(j + 2)) { i = j + 2; continue; }
            }
            if (days.substr(i, 2) == "PH" && (i == 0 || !wordy(i - 1))) {
                j = i + 2;
                skip(days, j);
                if (j < days.size() && days[j] == ',') { skip(days, ++j); i = j; continue; }
            }
            out += days[i++];
        }
        kept.push_back(out);
    }
    if (kept.empty()) return Conditional{rule, {}};
    std::string again = rule + " @ (";
    for (std::size_t i = 0; i < kept.size(); ++i) again += (i ? "; " : "") + kept[i];
    return parse_conditional_turn(again + ")");
}

bool active_at(const Clock& clock, const std::vector<CalendarRow>& calendar) {
    for (const auto& row : calendar) if ((row.weekdays & 1 << clock.weekday) && row.from <= clock.minute && clock.minute < row.until) return true;
    return false;
}

std::vector<std::string> conditional_values(std::string_view text) {
    std::vector<std::string> found;
    for (std::size_t from = 0; from <= text.size();) {
        if (from != 0 && (from >= text.size() || text[from] != ';')) { ++from; continue; }
        // at 0 the empty start is tried first, then a semicolon there
        bool matched = false;
        for (std::size_t at : {from, from + 1}) {
            if (at == from ? from != 0 : from >= text.size() || text[from] != ';') continue;
            skip(text, at);
            const std::string_view rule = word_at(text, at);
            skip(text, at);
            if (rule.empty() || at >= text.size() || text[at] != '@') continue;
            found.emplace_back(rule);
            from = at + 1;
            matched = true;
            break;
        }
        if (!matched) ++from;
        else if (from == 0) break;
    }
    return found;
}
std::optional<std::string> first_condition(std::string_view text) {
    std::size_t at = 0;
    skip(text, at);
    const std::string_view rule = word_at(text, at);
    skip(text, at);
    if (rule.empty() || at >= text.size() || text[at] != '@') return std::nullopt;
    return std::string(rule);
}

} // namespace junction::map::site
