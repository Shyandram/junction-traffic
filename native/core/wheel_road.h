#pragma once

#include "articulation_contact.h"

#include <memory>

namespace junction {

class WheelRoadSurface {
public:
    using Vector = std::array<double, 3>;
    struct Cut { Vector left, right; };
    struct Lane {
        std::size_t segment;
        std::vector<Cut> cuts;
    };
    explicit WheelRoadSurface(const std::vector<Lane>& lanes, std::optional<double> terrain = std::nullopt);
    const ArticulationRoadPlane* plane_at(double x, double y, double hub_z, std::size_t preferred_segment) const noexcept;
    const ArticulationRoadPlane* top_at(Vector point, Vector approach, double tolerance) const noexcept;
    void crossings(Vector first, Vector second, std::vector<double>& fractions) const;
    const std::vector<ArticulationRoadStrip>& steps() const noexcept { return steps_; }
    std::optional<double> terrain_height() const noexcept { return terrain_; }

private:
    struct Triangle {
        std::array<PlaneVector, 3> corners;
        std::array<double, 4> bounds;
        ArticulationRoadPlane plane;
        std::size_t segment, ordinal;
    };
    struct Node {
        std::array<double, 4> bounds;
        std::size_t first, count, right;
    };
    std::size_t partition(std::size_t first, std::size_t end);
    void select(std::size_t node, double x, double y, double hub_z, std::size_t preferred_segment,
        const Triangle*& match, double& height, const Vector* approach = nullptr, double tolerance = 0) const noexcept;
    void collect_crossings(std::size_t node, Vector first, Vector second, const std::array<double, 4>& bounds,
        std::vector<double>& fractions) const;
    std::vector<Triangle> triangles_;
    std::vector<Node> nodes_;
    std::vector<ArticulationRoadStrip> steps_;
    std::optional<double> terrain_;
};

struct WheelRoadLocation {
    std::shared_ptr<const WheelRoadSurface> surface;
    std::size_t segment;
};

}  // namespace junction
