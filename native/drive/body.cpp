#include "body.h"

#include "js.h"

namespace junction::drive {

std::vector<Body> bodies_of(const world::Observation& observation) {
    std::vector<Body> out;
    out.reserve(observation.agents.size() + observation.physics_objects.size());
    // + 0.0: the frame has no negative zero.
    const auto place = [](Body& body, const world::Vec3& at, const world::Vec3& velocity, double yaw) {
        body.x = at[0] + 0.0, body.y = at[1] + 0.0, body.z = at[2] + 0.0, body.yaw = yaw + 0.0;
        body.vx = velocity[0] + 0.0, body.vy = velocity[1] + 0.0, body.vz = velocity[2] + 0.0;
        body.speed = js::hypot({body.vx, body.vy, body.vz});
    };
    for (std::size_t row = 0; row < observation.agents.size(); ++row) {
        const auto& agent = observation.agents[row];
        const auto& at = agent.pose.location;
        Body& body = out.emplace_back();
        body.id = &agent.id;
        body.type = agent.type.c_str();
        body.row = row;
        body.walker = agent.type == "pedestrian";
        if (!agent.wait_reason.empty()) body.wait = &agent.wait_reason;
        place(body, agent.pose.position_m, agent.pose.velocity_mps, agent.pose.yaw_rad);
        body.length = agent.length_m + 0.0;
        body.width = agent.width_m + 0.0;
        if (agent.has_height) body.height = agent.height_m + 0.0;
        if (agent.has_physics) {
            if (at.kind == world::SegmentLocation::Kind::Lane && !at.lane_id.empty()) body.lane = &at.lane_id;
            continue;
        }
        if (agent.lateral_offset_m) body.lateral = *agent.lateral_offset_m + 0.0;
        if (!agent.walk_link_id.empty()) continue;
        if (!agent.crosswalk_id.empty()) {
            body.crosswalk = &agent.crosswalk_id;
            continue;
        }
        body.s = agent.pose.s_m + 0.0;
        if (at.kind == world::SegmentLocation::Kind::Lane) body.lane = &at.lane_id;
        else if (at.kind == world::SegmentLocation::Kind::Movement) body.movement = &at.movement_id;
    }
    for (std::size_t row = 0; row < observation.physics_objects.size(); ++row) {
        const auto& object = observation.physics_objects[row];
        Body& body = out.emplace_back();
        body.id = &object.id;
        body.row = row;
        body.loose = true;
        place(body, object.position_m, object.velocity_mps, object.yaw_rad);
        body.length = object.length_m + 0.0;
        body.width = object.width_m + 0.0;
        body.height = object.height_m + 0.0;
    }
    return out;
}

}  // namespace junction::drive
