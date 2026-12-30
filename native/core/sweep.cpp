#include "sweep.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <utility>
#include <vector>

namespace junction {

namespace {

std::optional<std::array<double, 4>> face_of_span(double depth, double width,
    const std::optional<LongitudinalCrush::LateralSpan>& span) noexcept {
    const double half = width / 2;
    if (!(depth > 0 && half > 0) || !span) return std::nullopt;
    const double right = std::max(-half, (*span)[0]), left = std::min(half, (*span)[1]);
    constexpr double tolerance = 1e-9;
    if (!(left - right > tolerance) || left - right >= width - tolerance) return std::nullopt;
    const double ramp = std::min(depth, width / 4);
    return std::array<double, 4>{std::max(-half, right - ramp), right, left, std::min(half, left + ramp)};
}

double fraction_at(double y, const std::optional<std::array<double, 4>>& face) {
    if (!face) return 0;
    const auto [start, right, left, end] = *face;
    if (y < right) return std::clamp((y - start) / (right - start), 0.0, 1.0);
    if (y > left) return std::clamp((end - y) / (end - left), 0.0, 1.0);
    return 1;
}

double minimum_depth(const LongitudinalCrush::DepthProfile& profile) noexcept {
    const auto lowest = std::min_element(profile.begin(), profile.end(),
        [](const auto& a, const auto& b) { return a[1] < b[1]; });
    return (*lowest)[1];
}

}  // namespace

std::optional<std::array<double, 4>> LongitudinalCrush::local_face(bool forward, double width) const noexcept {
    const auto side = forward ? 0 : 1;
    if (!localized || !depth_profiles[side].empty()) return std::nullopt;
    return face_of_span(forward ? front : rear, width, contact_spans[side]);
}

bool LongitudinalCrush::has_local_face(bool forward, double width) const noexcept {
    const auto& profile = depth_profiles[forward ? 0 : 1];
    return localized && (profile.empty() ? local_face(forward, width).has_value() :
        (forward ? front : rear) > minimum_depth(profile));
}

double LongitudinalCrush::depth_at(bool forward, double width, double lateral) const noexcept {
    const double peak = forward ? front : rear;
    if (!localized) return peak;
    const auto& profile = depth_profiles[forward ? 0 : 1];
    if (profile.empty()) {
        const auto face = local_face(forward, width);
        return face ? peak * fraction_at(lateral, face) : peak;
    }
    const auto after = std::upper_bound(profile.begin(), profile.end(), lateral,
        [](double y, const auto& knot) { return y < knot[0]; });
    if (after == profile.begin()) return after->at(1);
    if (after == profile.end()) return profile.back()[1];
    const auto [y0, depth0] = *(after - 1);
    return depth0 + (lateral - y0) * ((*after)[1] - depth0) / ((*after)[0] - y0);
}

double LongitudinalCrush::peak_in_contact(bool forward, double width, const std::optional<LateralSpan>& span) const noexcept {
    const double peak = forward ? front : rear;
    if (!localized || !span || !face_of_span(1, width, span)) return peak;
    const double low = std::max(-width / 2, (*span)[0]), high = std::min(width / 2, (*span)[1]);
    double overlapping = std::max(depth_at(forward, width, low), depth_at(forward, width, high));
    const auto& profile = depth_profiles[forward ? 0 : 1];
    for (const auto& [y, depth] : profile) if (y > low && y < high) overlapping = std::max(overlapping, depth);
    if (const auto previous = local_face(forward, width)) {
        if ((*previous)[1] < high && (*previous)[2] > low) return peak;
    }
    return overlapping;
}

void LongitudinalCrush::add_shortening(bool forward, double width, const std::optional<LateralSpan>& span,
    double shortening, double limit, std::optional<double> transition_depth) {
    const auto side = forward ? 0 : 1;
    double& peak = forward ? front : rear;
    auto& combined_span = contact_spans[side];
    const bool first_hit = peak == 0;
    const auto previous = local_face(forward, width);
    const auto added = localized ? face_of_span(transition_depth.value_or(shortening), width, span) : std::nullopt;
    auto& profile = depth_profiles[side];
    if (localized && ((peak > 0 && (previous || added || !profile.empty())) || (added && transition_depth))) {
        std::vector<double> stations{-width / 2, width / 2};
        for (const auto& face : {previous, added}) if (face) stations.insert(stations.end(), face->begin(), face->end());
        for (const auto& knot : profile) stations.push_back(knot[0]);
        std::sort(stations.begin(), stations.end());
        stations.erase(std::unique(stations.begin(), stations.end()), stations.end());
        DepthProfile updated;
        const auto append = [&](double y, double depth) {
            if (updated.size() >= 2) {
                const auto [a, da] = updated[updated.size() - 2];
                const auto [b, db] = updated.back();
                const double on_line = da + (depth - da) * (b - a) / (y - a);
                if (std::abs(on_line - db) <= 1e-12) updated.pop_back();
            }
            updated.push_back({y, depth});
        };
        double last = 0;
        for (const double y : stations) {
            const double depth = depth_at(forward, width, y) + (added ? shortening * fraction_at(y, added) : shortening);
            if (!updated.empty() && ((last < limit && depth > limit) || (last > limit && depth < limit))) {
                const double edge = updated.back()[0];
                const double crossing = edge + (y - edge) * (limit - last) / (depth - last);
                if (crossing > edge && crossing < y) append(crossing, limit);
            }
            append(y, std::min(limit, depth));
            last = depth;
        }
        profile = std::move(updated);
        const auto largest = std::max_element(profile.begin(), profile.end(),
            [](const auto& a, const auto& b) { return a[1] < b[1]; });
        peak = (*largest)[1];
    } else {
        peak += shortening;
    }
    if (first_hit || !span) combined_span = span;
    else if (combined_span) {
        (*combined_span)[0] = std::min((*combined_span)[0], (*span)[0]);
        (*combined_span)[1] = std::max((*combined_span)[1], (*span)[1]);
    }
}

LongitudinalCrush LongitudinalCrush::envelope(double width) const noexcept {
    return {localized && !depth_profiles[0].empty() ? minimum_depth(depth_profiles[0]) : local_face(true, width) ? 0 : front,
        localized && !depth_profiles[1].empty() ? minimum_depth(depth_profiles[1]) : local_face(false, width) ? 0 : rear};
}

LongitudinalCrush LongitudinalCrush::full_height_profile() const {
    return {front, rear, contact_spans, localized, depth_profiles};
}

std::vector<LongitudinalCrush::HeightLayer> LongitudinalCrush::height_sections(double roof) const {
    std::vector<HeightLayer> sections;
    double lower = 0;
    for (const auto& layer : height_layers) {
        if (layer.lower >= roof) break;
        if (layer.lower > lower) sections.push_back({lower, layer.lower, full_height_profile()});
        lower = std::min(roof, layer.upper);
        sections.push_back({layer.lower, lower, layer.profile});
    }
    if (lower < roof) sections.push_back({lower, roof, full_height_profile()});
    return sections;
}

double LongitudinalCrush::peak_across_height(bool forward, double width, const std::optional<LateralSpan>& lateral,
    const std::optional<std::array<double, 2>>& height) const noexcept {
    double result = peak_in_contact(forward, width, lateral);
    for (const auto& layer : height_layers) {
        if (height && (layer.upper <= (*height)[0] || layer.lower >= (*height)[1])) continue;
        result = std::max(result, layer.profile.peak_in_contact(forward, width, lateral));
    }
    return result;
}

void LongitudinalCrush::add_height_shortening(bool forward, double width, const std::optional<LateralSpan>& lateral,
    const std::optional<std::array<double, 2>>& height, double shortening, double limit, std::optional<double> transition_depth) {
    if (!height) {
        add_shortening(forward, width, lateral, shortening, limit, transition_depth);
        for (auto& layer : height_layers) layer.profile.add_shortening(forward, width, lateral, shortening, limit, transition_depth);
        return;
    }
    std::vector<double> breaks{(*height)[0], (*height)[1]};
    for (const auto& layer : height_layers) {
        breaks.push_back(layer.lower);
        breaks.push_back(layer.upper);
    }
    std::sort(breaks.begin(), breaks.end());
    breaks.erase(std::unique(breaks.begin(), breaks.end(), [](double a, double b) { return b - a < 1e-8; }), breaks.end());
    std::vector<HeightLayer> updated;
    auto old = height_layers.begin();
    for (std::size_t i = 1; i < breaks.size(); ++i) {
        const double low = breaks[i - 1], high = breaks[i], middle = (low + high) / 2;
        while (old != height_layers.end() && old->upper <= middle) ++old;
        const bool retained = old != height_layers.end() && old->lower <= middle;
        const bool struck = middle >= (*height)[0] && middle < (*height)[1];
        if (!retained && !struck) continue;
        auto profile = retained ? old->profile : full_height_profile();
        if (struck) profile.add_shortening(forward, width, lateral, shortening, limit, transition_depth);
        updated.push_back({low, high, std::move(profile)});
    }
    height_layers = std::move(updated);
}

FrontPlanform::Outline FrontPlanform::outline(double length, double width, const LongitudinalCrush& crush,
    double nose_setback, double rear_setback) const noexcept {
    const double tail = -length / 2 + crush.rear, bumper = length / 2 - crush.front;
    const double available = bumper - tail;
    double front = bumper - std::min(nose_setback, available / 2), rear = tail;
    if (rear_setback > 0) {
        const double scale = std::clamp((available - 1e-6) / (nose_setback + rear_setback), 0.0, 1.0);
        front = bumper - scale * nose_setback;
        rear = tail + scale * rear_setback;
    }
    front -= front_inset + rear_outset;
    const double half = width / 2, shoulder = half - corner_width;
    const double setback = std::min(corner_setback, (front - rear) / 2);
    const double quarter_turn = std::acos(0.0);
    Outline points{};
    for (std::size_t i = 0; i <= corner_segments; ++i) {
        const double angle = quarter_turn * static_cast<double>(i) / corner_segments;
        const double x = front - setback * (1 - std::cos(angle));
        const double y = shoulder + corner_width * std::sin(angle);
        const std::size_t left = 2 * (corner_segments + 1 + i), right = 2 * (corner_segments - i);
        points[left] = points[right] = x;
        points[left + 1] = y;
        points[right + 1] = -y;
    }
    points[points.size() - 4] = points[points.size() - 2] = rear;
    points[points.size() - 3] = half;
    points.back() = -half;
    return points;
}

double FrontPlanform::front_x_at(const Outline& outline, double lateral) noexcept {
    const double y = std::abs(lateral);
    const std::size_t start = 2 * (corner_segments + 1), end = start + 2 * corner_segments;
    if (y <= outline[start + 1]) return outline[start];
    for (std::size_t i = start + 2; i <= end; i += 2) {
        if (y > outline[i + 1]) continue;
        const double f = (y - outline[i - 1]) / (outline[i + 1] - outline[i - 1]);
        return outline[i - 2] + f * (outline[i] - outline[i - 2]);
    }
    return outline[end];
}

double FrontSweepBand::front_x_at(double lateral) const noexcept {
    if (local_front_vertices) {
        const auto& edge = recessed_boundary;
        for (std::size_t i = 2; i < 2 * local_front_vertices; i += 2) {
            if (lateral > edge[i + 1]) continue;
            const double u = std::clamp((lateral - edge[i - 1]) / (edge[i + 1] - edge[i - 1]), 0.0, 1.0);
            return edge[i - 2] + u * (edge[i] - edge[i - 2]);
        }
        return edge[2 * local_front_vertices - 2];
    }
    if (recessed_boundary.empty()) return FrontPlanform::front_x_at(outline, lateral);
    // Read the ramp on the same side of the floor as the queried station.
    constexpr std::size_t ramps = 2 * (FrontPlanform::corner_segments + 1);
    const bool right = lateral < (recessed_boundary[ramps + 3] + recessed_boundary[ramps + 5]) / 2;
    const std::size_t inner = ramps + (right ? 2 : 4), mouth = ramps + (right ? 0 : 6);
    const double side = right ? -1 : 1;
    const double y = side * lateral;
    const double floor_y = side * recessed_boundary[inner + 1], lip_y = side * recessed_boundary[mouth + 1];
    if (y <= floor_y) return recessed_boundary[inner];
    if (y >= lip_y) return FrontPlanform::front_x_at(outline, lateral);
    const double weight = (y - floor_y) / (lip_y - floor_y);
    return recessed_boundary[inner] + weight * (recessed_boundary[mouth] - recessed_boundary[inner]);
}

namespace {

void cut_center_recess(FrontSweepBand& band, const FrontPlanformBand::CenterRecess& recess) {
    constexpr std::size_t left_start = 2 * (FrontPlanform::corner_segments + 1);
    const auto& outline = band.outline;
    const double front = outline[left_start], rear = outline[outline.size() - 4];
    const double inside = front - std::min(recess.depth, (front - rear) / 2);
    const double right_inner = recess.lateral_offset - recess.inner_half_width, left_inner = recess.lateral_offset + recess.inner_half_width;
    const double right_mouth = recess.lateral_offset - recess.mouth_half_width, left_mouth = recess.lateral_offset + recess.mouth_half_width;
    band.recessed_boundary.assign(outline.begin(), outline.begin() + left_start);
    band.recessed_boundary.insert(band.recessed_boundary.end(),
        {front, right_mouth, inside, right_inner, inside, left_inner, front, left_mouth});
    band.recessed_boundary.insert(band.recessed_boundary.end(), outline.begin() + left_start, outline.end());

    // Three convex pieces meet along lateral seams below the exposed ramp faces.
    SweepPiece center{{inside, right_inner, inside, left_inner, rear, left_inner, rear, right_inner}, {{0, 1}, {0, -1}}, true};
    SweepPiece left{{inside, left_inner, front, left_mouth}, {{0, -1}}, true};
    left.vertices.insert(left.vertices.end(), outline.begin() + left_start, outline.end() - 2);
    left.vertices.insert(left.vertices.end(), {rear, left_inner});
    SweepPiece right{{rear, right_inner}, {{0, 1}}, true};
    for (std::size_t i = outline.size() - 2; i > left_start; i -= 2) {
        right.vertices.insert(right.vertices.end(), {outline[i - 2], -outline[i - 1]});
    }
    right.vertices.insert(right.vertices.end(), {front, right_mouth, inside, right_inner});
    band.pieces.reserve(3);
    band.pieces.push_back(std::move(center));
    band.pieces.push_back(std::move(left));
    band.pieces.push_back(std::move(right));
}

template <class Front>
void localize_band(FrontSweepBand& band, std::vector<double> stations, double width, const LongitudinalCrush& crush,
    double rear, double rear_depth, double half_span, double length, Front front_at, bool from_skin = false, double front_inset = 0) {
    const auto front_face = crush.local_face(true, width), rear_face = crush.local_face(false, width);
    for (const auto& face : {front_face, rear_face}) {
        if (face) stations.insert(stations.end(), face->begin(), face->end());
    }
    for (const auto& profile : crush.depth_profiles) for (const auto& knot : profile) stations.push_back(knot[0]);
    if (half_span < width / 2) {
        // The damage retains its body-wide coordinates. Only intersections
        // within this section can move its top or bottom outline.
        stations.erase(std::remove_if(stations.begin(), stations.end(),
            [&](double station) { return std::abs(station) > half_span; }), stations.end());
        stations.insert(stations.end(), {-half_span, half_span});
    }
    std::sort(stations.begin(), stations.end());
    stations.erase(std::unique(stations.begin(), stations.end(),
        [](double a, double b) { return std::abs(a - b) < 1e-9; }), stations.end());
    const bool multi_front = !crush.depth_profiles[0].empty(), multi_rear = !crush.depth_profiles[1].empty();
    const double half_length = length / 2;
    const double front_end = half_length - front_inset;
    const auto add_clip_stations = [&](auto margin) {
        std::vector<double> intersections;
        for (std::size_t i = 1; i < stations.size(); ++i) {
            const double a = stations[i - 1], b = stations[i];
            const double ga = margin(a), gb = margin(b);
            if ((ga < 0 && gb > 0) || (ga > 0 && gb < 0)) intersections.push_back(a + (b - a) * ga / (ga - gb));
        }
        stations.insert(stations.end(), intersections.begin(), intersections.end());
        std::sort(stations.begin(), stations.end());
        stations.erase(std::unique(stations.begin(), stations.end(),
            [](double a, double b) { return std::abs(a - b) < 1e-9; }), stations.end());
    };
    if (multi_front && !from_skin) add_clip_stations([&](double y) { return front_at(y, 0) - front_end + crush.depth_at(true, width, y); });
    if (multi_rear && !from_skin) add_clip_stations([&](double y) { return crush.depth_at(false, width, y) - half_length - rear; });
    struct Section { double y, front, rear; };
    std::vector<Section> sections;
    sections.reserve(stations.size());
    for (double y : stations) {
        const double front_x = from_skin ? front_at(y, 0) - crush.depth_at(true, width, y) :
            multi_front ? std::min(front_at(y, 0), front_end - crush.depth_at(true, width, y)) :
            front_at(y, fraction_at(y, front_face));
        const double rear_x = from_skin ? rear + crush.depth_at(false, width, y) :
            multi_rear ? std::max(rear, -half_length + crush.depth_at(false, width, y)) :
            rear + fraction_at(y, rear_face) * rear_depth;
        sections.push_back({y, front_x, rear_x});
    }
    band.recessed_boundary.clear();
    for (const auto& s : sections) band.recessed_boundary.insert(band.recessed_boundary.end(), {s.front, s.y});
    for (auto s = sections.rbegin(); s != sections.rend(); ++s) {
        band.recessed_boundary.insert(band.recessed_boundary.end(), {s->rear, s->y});
    }
    band.local_front_vertices = sections.size();
    band.pieces.clear();
    std::size_t first = 0;
    const auto emit = [&](std::size_t last) {
        SweepPiece piece;
        piece.omit_swept_seams = true;
        if (first > 0) piece.seams.push_back({0, -1});
        if (last + 1 < sections.size()) piece.seams.push_back({0, 1});
        for (std::size_t i = first; i <= last; ++i) piece.vertices.insert(piece.vertices.end(), {sections[i].front, sections[i].y});
        for (std::size_t i = last + 1; i-- > first;) piece.vertices.insert(piece.vertices.end(), {sections[i].rear, sections[i].y});
        band.pieces.push_back(std::move(piece));
        first = last;
    };
    for (std::size_t i = 1; i + 1 < sections.size(); ++i) {
        const auto& p = sections[i - 1];
        const auto& c = sections[i];
        const auto& n = sections[i + 1];
        const double dy0 = c.y - p.y, dy1 = n.y - c.y;
        const double front_bend = (n.front - c.front) * dy0 - (c.front - p.front) * dy1;
        const double rear_bend = (n.rear - c.rear) * dy0 - (c.rear - p.rear) * dy1;
        if (front_bend > 1e-12 || rear_bend < -1e-12) emit(i);
    }
    emit(sections.size() - 1);
}

}  // namespace

std::vector<FrontSweepBand> front_sweep_bands(const FrontPlanform& base, const std::vector<FrontPlanformBand>& bands,
    double length, double width, double height, const LongitudinalCrush& crush) {
    std::vector<FrontSweepBand> result;
    if (!crush.height_layers.empty()) {
        auto authored = front_sweep_bands(base, bands, length, width, height, {});
        if (authored.empty()) authored.push_back({0, height, base.outline(length, width, {})});
        for (const auto& layer : crush.height_sections(height)) {
            for (const auto& skin : authored) {
                const double lower = std::max(skin.lower, layer.lower), upper = std::min(skin.upper, layer.upper);
                if (lower >= upper) continue;
                auto& band = result.emplace_back(skin);
                band.lower = lower;
                band.upper = upper;
                if (!layer.profile.applied()) continue;
                std::vector<double> stations;
                const auto add_stations = [&](const auto& edge) {
                    for (std::size_t i = 1; i + 4 < edge.size(); i += 2) stations.push_back(edge[i]);
                };
                if (skin.recessed_boundary.empty()) add_stations(skin.outline);
                else add_stations(skin.recessed_boundary);
                const double rear = skin.outline[skin.outline.size() - 4], half_width = skin.outline[skin.outline.size() - 3];
                localize_band(band, std::move(stations), width, layer.profile, rear, 0, half_width, length,
                    [&](double y, double) { return skin.front_x_at(y); }, true);
            }
        }
        return result;
    }
    const bool localized = crush.has_local_face(true, width) || crush.has_local_face(false, width);
    if (bands.empty() && !localized) return result;
    const auto envelope = crush.envelope(width);
    result.reserve(bands.size() + 1);
    const auto add_band = [&](double lower, double upper, const FrontPlanformBand& band) {
        const double section_width = band.width_at_band(width);
        result.push_back({lower, upper, band.corners.outline(length, section_width, envelope, band.nose_setback, band.rear_setback)});
        if (band.center_recess) cut_center_recess(result.back(), *band.center_recess);
        if (!localized) return;
        const auto base_band = result.back();
        FrontSweepBand full{lower, upper, band.corners.outline(length, section_width, crush, band.nose_setback, band.rear_setback)};
        if (band.center_recess) cut_center_recess(full, *band.center_recess);
        std::vector<double> stations;
        const auto add_stations = [&](const auto& edge) {
            for (std::size_t i = 1; i + 4 < edge.size(); i += 2) stations.push_back(edge[i]);
        };
        if (base_band.recessed_boundary.empty()) add_stations(base_band.outline);
        else add_stations(base_band.recessed_boundary);
        const auto front = [&](double y, double fraction) {
            const double original = base_band.front_x_at(y), contracted = full.front_x_at(y);
            // Moving the whole rear plane can shorten a rounded or recessed nose band
            // indirectly. Keep the unhit front fixed when only the rear has a local imprint.
            return original + fraction * (contracted - original);
        };
        const auto rear_edge = [](const FrontPlanform::Outline& outline) { return outline[outline.size() - 4]; };
        const double rear = rear_edge(base_band.outline);
        const double rear_depth = band.rear_setback > 0 ? rear_edge(full.outline) - rear : crush.rear;
        localize_band(result.back(), std::move(stations), width, crush, rear, rear_depth, section_width / 2, length, front,
            false, base.front_inset + base.rear_outset);
    };
    double lower = 0;
    for (const auto& band : bands) {
        const double upper = std::min(band.upper_height, height);
        if (upper > lower) add_band(lower, upper, band);
        lower = upper;
    }
    if (lower < height) add_band(lower, height, FrontPlanformBand{height, base});
    return result;
}

std::vector<FrontSweepBand> localized_box_bands(double length, double width, double height, const LongitudinalCrush& crush) {
    if (!crush.height_layers.empty()) {
        std::vector<FrontSweepBand> bands;
        for (const auto& [lower, upper, profile] : crush.height_sections(height)) {
            auto& band = bands.emplace_back(FrontSweepBand{lower, upper, {}});
            localize_band(band, {-width / 2, width / 2}, width, profile, -length / 2, 0, width / 2, length,
                [&](double, double) { return length / 2; }, true);
        }
        return bands;
    }
    if (!crush.has_local_face(true, width) && !crush.has_local_face(false, width)) return {};
    const auto envelope = crush.envelope(width);
    std::vector<FrontSweepBand> bands{{0, height, {}}};
    localize_band(bands.front(), {-width / 2, width / 2}, width, crush, -length / 2 + envelope.rear, crush.rear, width / 2, length,
        [&](double, double fraction) { return length / 2 - envelope.front - fraction * crush.front; });
    return bands;
}

namespace {

constexpr double epsilon = 1e-9;
constexpr double crush_band_seconds = 0.03;
constexpr double maximum_band = 0.6;
constexpr double infinity = std::numeric_limits<double>::infinity();

double dot(PlaneVector first, PlaneVector second) noexcept {
    return first.x * second.x + first.y * second.y;
}

PlaneVector difference(PlaneVector first, PlaneVector second) noexcept {
    return {first.x - second.x, first.y - second.y};
}

struct Range {
    double low = infinity;
    double high = -infinity;

    void include(double value) noexcept {
        if (value < low) low = value;
        if (value > high) high = value;
    }
};

struct Frame {
    PlaneVector center{};
    double size = 0;
    std::vector<PlaneVector> vertices;
    std::vector<PlaneVector> axes;
};

struct AxisGap {
    double gap = -infinity;
    PlaneVector normal{1.0, 0.0};
};

SweepBody advance(SweepBody body, double time) noexcept {
    if (time != 0.0) {
        body.x += body.vx * time;
        body.y += body.vy * time;
        body.z += body.vz * time;
        body.yaw += body.yaw_rate * time;
    }
    return body;
}

double vertical_overlap(const SweepBody& first, const SweepBody& second) noexcept {
    return std::min(first.z + first.height, second.z + second.height) - std::max(first.z, second.z);
}

SweepBody in_band(SweepBody body, const FrontSweepBand& band) noexcept {
    body.z += band.lower;
    body.height = band.upper - band.lower;
    if (band.recessed_boundary.empty()) {
        body.outline = band.outline.data();
        body.vertex_count = band.outline.size() / 2;
    } else {
        body.outline = band.recessed_boundary.data();
        body.vertex_count = band.recessed_boundary.size() / 2;
    }
    body.front_bands = nullptr;
    return body;
}

bool round_pole(const SweepBody& body) noexcept {
    return body.upright_pole_tip_diameter > 0 && body.upright_pole_tip_diameter <= body.width &&
        body.length == body.width && body.height > 0 && body.vertex_count == 0;
}

double pole_taper(const SweepBody& body) noexcept {
    return round_pole(body) && body.height > 0 ? (body.width - body.upright_pole_tip_diameter) / (2 * body.height) : 0;
}

double contact_height(const SweepBody& a, const SweepBody& b) noexcept {
    return (std::max(a.z, b.z) + std::min(a.z + a.height, b.z + b.height)) / 2;
}

void update_frame(const SweepBody& body, const SweepBody& other, Frame& frame) {
    const double c = std::cos(body.yaw);
    const double s = std::sin(body.yaw);
    frame.center = {body.x, body.y};
    frame.vertices.clear();
    frame.axes.clear();
    const bool round = round_pole(body);
    if (!round && body.vertex_count == 0) {
        const double hx = body.length / 2.0;
        const double hy = body.width / 2.0;
        const double ax = hx * c, ay = hx * s, bx = -hy * s, by = hy * c;
        frame.vertices = {{body.x + ax - bx, body.y + ay - by}, {body.x + ax + bx, body.y + ay + by},
            {body.x - ax + bx, body.y - ay + by}, {body.x - ax - bx, body.y - ay - by}};
        frame.axes = {{c, s}, {-s, c}};
        return;
    }

    if (round) {
        static const auto ring = [] {
            std::array<PlaneVector, 32> points{};
            const double step = 2 * std::acos(-1.0) / points.size();
            for (std::size_t i = 0; i < points.size(); ++i) points[i] = {std::cos(step * i), std::sin(step * i)};
            return points;
        }();
        // A narrowing shaft has its greatest radius at the bottom of the shared height interval.
        const double height = std::clamp(other.z - body.z, 0.0, body.height);
        const double radius = body.width / 2 - height * pole_taper(body);
        for (const auto vertex : ring) frame.vertices.push_back({body.x + radius * vertex.x, body.y + radius * vertex.y});
    } else {
        PlaneVector total{};
        for (std::size_t index = 0; index < body.vertex_count; ++index) {
            const double lx = body.outline[2 * index], ly = body.outline[2 * index + 1];
            const PlaneVector point{body.x + lx * c - ly * s, body.y + lx * s + ly * c};
            frame.vertices.push_back(point);
            total.x += point.x;
            total.y += point.y;
        }
        if (body.use_outline_centroid) {
            const double count = static_cast<double>(frame.vertices.size());
            frame.center = {total.x / count, total.y / count};
        }
    }
    for (std::size_t index = 0; index < frame.vertices.size(); ++index) {
        const auto edge = difference(frame.vertices[(index + 1) % frame.vertices.size()], frame.vertices[index]);
        const double length = std::hypot(edge.x, edge.y);
        if (length < epsilon) continue;
        const PlaneVector axis{edge.y / length, -edge.x / length};
        if (std::none_of(frame.axes.begin(), frame.axes.end(), [axis](PlaneVector existing) {
            return std::abs(dot(existing, axis)) > 1.0 - 1e-12;
        })) {
            frame.axes.push_back(axis);
        }
    }
}

Range project(const Frame& frame, PlaneVector axis) noexcept {
    Range out;
    for (const auto vertex : frame.vertices) out.include(dot(vertex, axis));
    return out;
}

AxisGap axis_gap(const Frame& first, const Frame& second, PlaneVector axis) noexcept {
    const auto normal = dot(difference(second.center, first.center), axis) < 0.0 ? PlaneVector{-axis.x, -axis.y} : axis;
    return {project(second, normal).low - project(first, normal).high, normal};
}

AxisGap gap(const Frame& first, const Frame& second) noexcept {
    AxisGap worst;
    for (const auto* frame : {&first, &second}) {
        for (const auto axis : frame->axes) {
            const auto candidate = axis_gap(first, second, axis);
            if (candidate.gap > worst.gap) worst = candidate;
        }
    }
    return worst;
}

Range support_span(const Frame& frame, PlaneVector normal, PlaneVector tangent, double side, double band = 0.0,
    bool clip_edges = false) noexcept {
    const PlaneVector direction{normal.x * side, normal.y * side};
    const double extreme = project(frame, direction).high;
    const double threshold = std::max(1e-6 * frame.size, band);
    Range out;
    for (const auto vertex : frame.vertices) {
        if (extreme - dot(vertex, direction) <= threshold) out.include(dot(vertex, tangent));
    }
    if (clip_edges && band > 0) {
        auto prior = frame.vertices.back();
        double before = extreme - dot(prior, direction) - threshold;
        for (const auto point : frame.vertices) {
            const double after = extreme - dot(point, direction) - threshold;
            if ((before < 0 && after > 0) || (before > 0 && after < 0)) {
                const double fraction = before / (before - after);
                out.include(dot(prior, tangent) + fraction * dot(difference(point, prior), tangent));
            }
            prior = point;
            before = after;
        }
    }
    return out;
}

PlaneVector point_velocity(const SweepBody& body, PlaneVector point) noexcept {
    const double rx = point.x - body.x;
    const double ry = point.y - body.y;
    return {body.vx - body.yaw_rate * ry, body.vy + body.yaw_rate * rx};
}

bool supports_separating(const SweepBody& a, const SweepBody& b, const Frame& first, const Frame& second, PlaneVector normal) noexcept {
    const PlaneVector tangent{-normal.y, normal.x};
    const auto first_span = support_span(first, normal, tangent, 1.0);
    const auto second_span = support_span(second, normal, tangent, -1.0);
    const auto speed = [normal, tangent](const SweepBody& body, double along) {
        return body.vx * normal.x + body.vy * normal.y -
            body.yaw_rate * (along - dot({body.x, body.y}, tangent));
    };
    return std::min(speed(b, second_span.low), speed(b, second_span.high)) -
        std::max(speed(a, first_span.low), speed(a, first_span.high)) > epsilon;
}

bool opening_axis(const SweepBody& a, const SweepBody& b, const Frame& first, const Frame& second) noexcept {
    for (const auto* frame : {&first, &second}) {
        for (const auto axis : frame->axes) {
            const auto candidate = axis_gap(first, second, axis);
            if (candidate.gap >= -1e-4 && supports_separating(a, b, first, second, candidate.normal)) return true;
        }
    }
    return false;
}

bool closing_contact(const SweepBody& a, const SweepBody& b, const Frame& first, const Frame& second,
    PlaneVector normal, double band, PlaneVector& point, double& width) noexcept {
    const PlaneVector tangent{-normal.y, normal.x};
    const double plane = (project(first, normal).high + project(second, normal).low) / 2.0;
    const auto first_span = support_span(first, normal, tangent, 1.0, band);
    const auto second_span = support_span(second, normal, tangent, -1.0, band);
    double low = std::max(first_span.low, second_span.low);
    double high = std::min(first_span.high, second_span.high);
    const bool overlapping = low <= high;
    if (!overlapping) low = high = (low + high) / 2.0;
    width = std::max(0.0, high - low);

    const auto closes_at = [&](double along) {
        const PlaneVector candidate{plane * normal.x + along * tangent.x, plane * normal.y + along * tangent.y};
        if (!(dot(difference(point_velocity(b, candidate), point_velocity(a, candidate)), normal) < -epsilon)) return false;
        point = candidate;
        return true;
    };
    return closes_at((low + high) / 2.0) || (overlapping && (closes_at(low) || closes_at(high)));
}

}  // namespace

const FrontSweepBand* front_band_at(const SweepBody& body, double height) noexcept {
    if (!body.front_bands || body.front_bands->empty()) return nullptr;
    const auto& bands = *body.front_bands;
    const auto it = std::find_if(bands.begin(), bands.end(), [&](const FrontSweepBand& band) {
        return height - body.z < band.upper;
    });
    return it == bands.end() ? &bands.back() : &*it;
}

SweepBody sweep_band_at(SweepBody body, double height) noexcept {
    const auto* band = front_band_at(body, height);
    return band ? in_band(body, *band) : body;
}

namespace {

bool sweep_primitive(const SweepBody& a, const SweepBody& b, double horizon, double tolerance, bool exact_patch, SweepResult& result) {
    Frame first, second;
    first.size = std::hypot(a.length, a.width);
    second.size = std::hypot(b.length, b.width);
    const PlaneVector relative{b.vx - a.vx, b.vy - a.vy};
    const double bound = std::hypot(relative.x, relative.y) + std::abs(a.yaw_rate) * (first.size / 2.0) +
        std::abs(b.yaw_rate) * (second.size / 2.0) + (pole_taper(a) + pole_taper(b)) * std::abs(a.vz - b.vz);
    double time = 0.0;
    for (int iteration = 0; iteration < 200; ++iteration) {
        const auto pa = advance(a, time);
        const auto pb = advance(b, time);
        if (vertical_overlap(pa, pb) <= 0.0) {
            if (a.vz == b.vz) return false;
            if (round_pole(a) || round_pole(b)) {
                const bool first_below = pa.z + pa.height <= pb.z;
                const auto& lower = first_below ? pa : pb;
                const auto& upper = first_below ? pb : pa;
                const double closing = lower.vz - upper.vz;
                if (closing <= 0) return false;
                time += (upper.z - (lower.z + lower.height) + epsilon) / closing;
            } else time += 0.01;
            if (time > horizon) return false;
            continue;
        }
        update_frame(pa, pb, first);
        update_frame(pb, pa, second);
        const auto g = gap(first, second);
        if (g.gap <= tolerance) {
            const double closing = std::max(0.0, -dot(relative, g.normal));
            PlaneVector point{};
            double width = 0.0;
            const double band = exact_patch ? 0 : std::min(maximum_band, crush_band_seconds * closing);
            const bool closes = closing_contact(pa, pb, first, second, g.normal, band, point, width);
            const bool opens = (a.yaw_rate != 0.0 || b.yaw_rate != 0.0) && opening_axis(pa, pb, first, second);
            if (closes && !opens) {
                result = {time, g.normal, point.x, point.y, contact_height(pa, pb), width, std::max(0.0, -g.gap)};
                return true;
            }
            time += std::max(tolerance * 4.0, 1e-4) / std::max(bound, 1e-3);
        } else {
            if (bound <= epsilon) return false;
            time += g.gap / bound;
        }
        if (time > horizon) return false;
    }
    return false;
}

SweepBody in_piece(SweepBody body, const SweepPiece& piece, bool compound) noexcept {
    body.outline = piece.vertices.data();
    body.vertex_count = piece.vertices.size() / 2;
    body.use_outline_centroid = body.use_outline_centroid || compound;
    return body;
}

template <class Visit>
void each_piece_pair(SweepBody a, const SweepShape& shape_a, SweepBody b, const SweepShape& shape_b, Visit visit) {
    const auto visit_band = [](SweepBody body, const FrontSweepBand* band, const SweepPiece* outer, auto emit) {
        if (band) body = in_band(body, *band);
        if (band && !band->pieces.empty()) {
            for (const auto& piece : band->pieces) emit(in_piece(body, piece, true), &piece);
        } else {
            emit(body, outer);
        }
    };
    const auto visit_bands = [&](SweepBody first, SweepBody second, const SweepPiece* outer_a, const SweepPiece* outer_b) {
        const auto count = [](const auto* bands) { return bands ? bands->size() : 1U; };
        for (std::size_t ia = 0; ia < count(first.front_bands); ++ia) {
            const auto* band_a = first.front_bands ? &(*first.front_bands)[ia] : nullptr;
            for (std::size_t ib = 0; ib < count(second.front_bands); ++ib) {
                const auto* band_b = second.front_bands ? &(*second.front_bands)[ib] : nullptr;
                visit_band(first, band_a, outer_a, [&](const SweepBody& from, const SweepPiece* first_piece) {
                    visit_band(second, band_b, outer_b, [&](const SweepBody& to, const SweepPiece* second_piece) {
                        visit(from, to, first_piece, second_piece);
                    });
                });
            }
        }
    };
    for (std::size_t i = 0; i < std::max<std::size_t>(1, shape_a.size()); ++i) {
        const auto* first = shape_a.empty() ? nullptr : &shape_a[i];
        for (std::size_t j = 0; j < std::max<std::size_t>(1, shape_b.size()); ++j) {
            const auto* second = shape_b.empty() ? nullptr : &shape_b[j];
            visit_bands(first ? in_piece(a, *first, shape_a.size() > 1) : a,
                second ? in_piece(b, *second, shape_b.size() > 1) : b, first, second);
        }
    }
}

bool on_seam(const SweepBody& body, const SweepPiece* piece, PlaneVector normal) {
    if (!piece || piece->seams.empty()) return false;
    const double c = std::cos(body.yaw), s = std::sin(body.yaw);
    for (const auto local : piece->seams) {
        if (dot({local.x * c - local.y * s, local.x * s + local.y * c}, normal) > 1.0 - epsilon) return true;
    }
    return false;
}

bool has_center_recess(const SweepBody& body) {
    return body.front_bands && std::any_of(body.front_bands->begin(), body.front_bands->end(),
        [](const FrontSweepBand& band) { return !band.pieces.empty(); });
}

void merge_recess_contacts(SweepResult& result, const std::vector<SweepResult>& hits) {
    const PlaneVector tangent{-result.normal.y, result.normal.x};
    std::vector<Range> intervals;
    for (const auto& hit : hits) {
        if (std::abs(hit.time - result.time) > 1e-7 || std::abs(hit.z - result.z) > 1e-9 ||
            dot(hit.normal, result.normal) < 1 - 1e-9) continue;
        const double center = dot({hit.x, hit.y}, tangent);
        intervals.push_back({center - hit.width / 2, center + hit.width / 2});
    }
    if (intervals.size() < 2) return;
    std::sort(intervals.begin(), intervals.end(), [](Range a, Range b) { return a.low < b.low; });
    Range joined = intervals.front();
    double width = 0, moment = 0;
    const auto add_patch = [&](Range patch) {
        const double span = patch.high - patch.low;
        width += span;
        moment += span * (patch.low + patch.high) / 2;
    };
    for (const auto interval : intervals) {
        if (interval.low <= joined.high) joined.high = std::max(joined.high, interval.high);
        else {
            add_patch(joined);
            joined = interval;
        }
    }
    add_patch(joined);
    const double center = width > epsilon ? moment / width : (intervals.front().low + joined.high) / 2;
    const double shift = center - dot({result.x, result.y}, tangent);
    result.x += shift * tangent.x;
    result.y += shift * tangent.y;
    result.width = width;
}

}  // namespace

bool sweep_convex(const SweepBody& a, const SweepBody& b, double horizon, double tolerance, SweepResult& result) {
    if (a.front_bands || b.front_bands) return sweep_shape(a, {}, b, {}, horizon, result);
    return sweep_primitive(a, b, horizon, tolerance, false, result);
}

double normal_speed_at(const SweepBody& a, const SweepBody& b, PlaneVector point, PlaneVector normal) noexcept {
    return dot(difference(point_velocity(b, point), point_velocity(a, point)), normal);
}

bool sweep_shape(const SweepBody& a, const SweepShape& shape_a, const SweepBody& b, const SweepShape& shape_b,
    double horizon, SweepResult& result) {
    if (a.vz == b.vz && vertical_overlap(a, b) <= 0) return false;
    const bool profiled = a.front_bands || b.front_bands;
    const bool compound = !profiled && (shape_a.size() > 1 || shape_b.size() > 1);
    const bool recessed = has_center_recess(a) || has_center_recess(b);
    std::vector<SweepResult> hits;
    bool found = false;
    double winning_height = 0;
    each_piece_pair(a, shape_a, b, shape_b, [&](const auto& first, const auto& second, const SweepPiece* i, const SweepPiece* j) {
        double start = 0;
        if (profiled && vertical_overlap(first, second) <= 0) {
            // Enter the overlapping height interval directly, even inside a short physics substep.
            const bool first_below = first.z + first.height <= second.z;
            const auto& lower = first_below ? first : second;
            const auto& upper = first_below ? second : first;
            const double closing = lower.vz - upper.vz;
            if (closing <= 0) return;
            start = (upper.z - (lower.z + lower.height) + epsilon) / closing;
            if (start > horizon) return;
        }
        SweepResult hit;
        if (!sweep_primitive(advance(first, start), advance(second, start), horizon - start, 1e-6, recessed, hit)) return;
        hit.time += start;
        if ((i && i->omit_swept_seams && on_seam(advance(first, hit.time), i, hit.normal)) ||
            (j && j->omit_swept_seams && on_seam(advance(second, hit.time), j, {-hit.normal.x, -hit.normal.y}))) return;
        if (compound) hits.push_back(hit);
        else if (profiled) {
            if (recessed) hits.push_back(hit);
            const double height = vertical_overlap(advance(first, hit.time), advance(second, hit.time));
            if (!found || hit.time < result.time || (hit.time == result.time && height > winning_height)) {
                result = hit;
                winning_height = height;
            }
        } else result = hit;
        found = true;
    });
    if (found && recessed) merge_recess_contacts(result, hits);
    if (!found || !compound) return found;

    constexpr double simultaneous = 1e-4;
    double earliest = infinity;
    for (const auto& hit : hits) earliest = std::min(earliest, hit.time);
    double fastest = -infinity;
    for (const auto& hit : hits) {
        if (hit.time > earliest + simultaneous) continue;
        const double closing = -normal_speed_at(advance(a, hit.time), advance(b, hit.time), {hit.x, hit.y}, hit.normal);
        if (closing > fastest) {
            fastest = closing;
            result = hit;
        }
    }
    if (fastest == -infinity) return false;
    const PlaneVector tangent{-result.normal.y, result.normal.x};
    const double window = std::max(simultaneous,
        std::min(maximum_band, crush_band_seconds * fastest) / std::max(fastest, epsilon));
    Range span;
    for (const auto& hit : hits) {
        if (hit.time > earliest + window || dot(hit.normal, result.normal) < 1.0 - 1e-6) continue;
        const double center = dot({hit.x, hit.y}, tangent);
        span.include(center - hit.width / 2);
        span.include(center + hit.width / 2);
    }
    const double shift = (span.low + span.high) / 2 - dot({result.x, result.y}, tangent);
    const double width = span.high - span.low;
    if (std::abs(shift) >= 1e-12 || std::abs(width - result.width) >= 1e-12) {
        result.x += shift * tangent.x;
        result.y += shift * tangent.y;
        result.width = width;
    }
    return true;
}

bool overlap_shape(const SweepBody& a, const SweepShape& shape_a, const SweepBody& b, const SweepShape& shape_b,
    SweepResult& result) {
    if (vertical_overlap(a, b) <= 0) return false;
    result = {};
    Frame first, second;
    each_piece_pair(a, shape_a, b, shape_b, [&](const auto& pa, const auto& pb, const SweepPiece* i, const SweepPiece* j) {
        if (vertical_overlap(pa, pb) <= 0) return;
        update_frame(pa, pb, first);
        update_frame(pb, pa, second);
        AxisGap any{-infinity, {}}, external{-infinity, {}};
        for (const auto* frame : {&first, &second}) {
            for (const auto axis : frame->axes) {
                const auto row = axis_gap(first, second, axis);
                if (row.gap >= 0) return;
                if (-row.gap < -any.gap - epsilon) any = row;
                if (on_seam(pa, i, row.normal) || on_seam(pb, j, {-row.normal.x, -row.normal.y})) continue;
                if (-row.gap < -external.gap - epsilon) external = row;
            }
        }
        const auto best = external.gap == -infinity ? any : external;
        if (std::isfinite(best.gap) && -best.gap > result.depth) {
            result.depth = -best.gap;
            result.normal = best.normal;
            if (a.front_bands || b.front_bands || round_pole(pa) || round_pole(pb)) result.z = contact_height(pa, pb);
        }
    });
    return result.depth > 0;
}

void shape_contact_point(const SweepBody& a, const SweepShape& shape_a, const SweepBody& b, const SweepShape& shape_b,
    SweepResult& result, double support_depth) {
    Frame first, second;
    first.size = std::hypot(a.length, a.width);
    second.size = std::hypot(b.length, b.width);
    double closest = infinity;
    const bool profiled = a.front_bands || b.front_bands;
    const double original_height = result.z;
    bool matched_height = false;
    each_piece_pair(a, shape_a, b, shape_b, [&](const auto& pa, const auto& pb, auto, auto) {
        const double lower = std::max(pa.z, pb.z), upper = std::min(pa.z + pa.height, pb.z + pb.height);
        if (profiled && upper <= lower) return;
        const bool matches = profiled && original_height >= lower && original_height <= upper;
        if (matched_height && !matches) return;
        update_frame(pa, pb, first);
        update_frame(pb, pa, second);
        const double distance = gap(first, second).gap;
        if (matches == matched_height && distance >= closest) return;
        matched_height = matches;
        closest = distance;
        const auto normal = result.normal;
        const PlaneVector tangent{-normal.y, normal.x};
        const double plane = (project(first, normal).high + project(second, normal).low) / 2;
        const auto span_a = support_span(first, normal, tangent, 1, support_depth, true);
        const auto span_b = support_span(second, normal, tangent, -1, support_depth, true);
        const double low = std::max(span_a.low, span_b.low), high = std::min(span_a.high, span_b.high);
        const double along = (low + high) / 2;
        result.x = plane * normal.x + along * tangent.x;
        result.y = plane * normal.y + along * tangent.y;
        result.z = profiled && matches ? original_height : (lower + upper) / 2;
        result.width = std::max(0.0, high - low);
    });
}

}  // namespace junction
