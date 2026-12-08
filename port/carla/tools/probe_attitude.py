#!/usr/bin/env python3
"""Checks the sign of pitch and roll that replay.py hands to CARLA 0.9.15 (README section 3 and 7), on an export made by make-slope-scene.mjs.

For each sampled tick and car it replays the real bridge path (Replayer.apply_row, one world.tick) and then measures, in CARLA's own terms:
  - actor.get_transform().rotation pitch/roll after the tick (what the server holds),
  - the world-space bounding-box corners (carla.BoundingBox.get_world_vertices): front minus rear height (> 0 = nose up) and CARLA +y side
    minus -y side height (CARLA +y is the vehicle's right for yaw 0, so > 0 = right side up),
  - the road: CARLA's own waypoint at the car (road height and the waypoint pitch along the travel direction).
Expected from the Junction pose (docs: pitch nose-up positive, roll right-side-down positive): up car front above rear, down car front below rear,
bank_right right side below left, bank_left right side above left.
Usage: python3 probe_attitude.py EXPORT_DIR PORT OUT_DIR   (prints one JSON object; saves side/rear screenshots to OUT_DIR)
"""
import json
import math
import os
import queue
import sys

import carla

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import replay as R  # noqa: E402

SAMPLE_TICKS = (2, 20, 45)


def corner_heights(actor):
    """(front - rear, right - left) mean corner heights from the world-space box, in the CARLA frame (+y is the car's right at yaw 0)."""
    tf = actor.get_transform()
    verts = actor.bounding_box.get_world_vertices(tf)
    inv = tf.get_inverse_matrix() if hasattr(tf, "get_inverse_matrix") else None
    fwd, rgt = tf.get_forward_vector(), tf.get_right_vector()
    cx, cy, cz = (sum(v.x for v in verts) / 8, sum(v.y for v in verts) / 8, sum(v.z for v in verts) / 8)
    front, rear, right, left = [], [], [], []
    for v in verts:
        along = (v.x - cx) * fwd.x + (v.y - cy) * fwd.y + (v.z - cz) * fwd.z
        across = (v.x - cx) * rgt.x + (v.y - cy) * rgt.y + (v.z - cz) * rgt.z
        (front if along > 0 else rear).append(v.z)
        (right if across > 0 else left).append(v.z)
    mean = lambda xs: sum(xs) / len(xs)
    return mean(front) - mean(rear), mean(right) - mean(left)


def main():
    directory, port, out = sys.argv[1], int(sys.argv[2]), sys.argv[3]
    os.makedirs(out, exist_ok=True)
    xodr, traj = R.load_export(directory)
    client = carla.Client("127.0.0.1", port)
    client.set_timeout(120)
    args = type("A", (), dict(vertex_distance=2.0, max_road_length=50.0, wall_height=0.0, additional_width=0.6))
    world = client.generate_opendrive_world(xodr, R.opendrive_parameters(args))
    cmap = world.get_map()
    settings = world.get_settings()
    settings.synchronous_mode = True
    settings.fixed_delta_seconds = 0.05
    world.apply_settings(settings)
    world.set_weather(carla.WeatherParameters(cloudiness=15, sun_altitude_angle=55, fog_density=0))
    cam_bp = world.get_blueprint_library().find("sensor.camera.rgb")
    cam_bp.set_attribute("image_size_x", "960")
    cam_bp.set_attribute("image_size_y", "540")
    cam_bp.set_attribute("fov", "60")
    camera = world.spawn_actor(cam_bp, carla.Transform())
    images = queue.Queue()
    camera.listen(images.put)
    replayer = R.Replayer(world, traj, R.parse_mapping(None), "none")
    rows = {row["tick"]: row for row in traj["ticks"]}
    samples = []
    try:
        for k in range(0, max(SAMPLE_TICKS) + 1):
            row = rows.get(k)
            if row is None:
                continue
            replayer.apply_row(row)
            camera.set_transform(carla.Transform(carla.Location(0, 50, 30), carla.Rotation(pitch=-30, yaw=-90)))
            world.tick()
            while not images.empty():
                images.get_nowait()
            if k not in SAMPLE_TICKS:
                continue
            jr = {a[0]: a for a in row["a"]}
            for aid, actor in sorted(replayer.actors.items()):
                tf = actor.get_transform()
                nose, side = corner_heights(actor)
                wp = cmap.get_waypoint(tf.location, project_to_road=True, lane_type=carla.LaneType.Any)
                a = jr[aid]
                samples.append({
                    "tick": k, "car": aid,
                    "junction_pitch_deg": round(math.degrees(a[6]), 3), "junction_roll_deg": round(math.degrees(a[7]), 3), "junction_yaw_deg": round(math.degrees(a[4]), 1),
                    "carla_pitch_deg": round(tf.rotation.pitch, 3), "carla_roll_deg": round(tf.rotation.roll, 3), "carla_yaw_deg": round(tf.rotation.yaw, 1),
                    "front_minus_rear_m": round(nose, 3), "right_minus_left_m": round(side, 3),
                    "car_z_m": round(tf.location.z, 3), "road_z_m": round(wp.transform.location.z, 3),
                    "waypoint_pitch_deg": round(wp.transform.rotation.pitch, 3), "waypoint_yaw_deg": round(wp.transform.rotation.yaw, 1),
                })
        # screenshots at the last sampled tick: side profile of the uphill/downhill pair and a view from behind the two banked cars
        up, down, br, bl = (replayer.actors[k].get_transform().location for k in ("up", "down", "bank_right", "bank_left"))
        shots = {"attitude-side.png": carla.Transform(carla.Location(up.x + 3, 14, up.z + 1.2), carla.Rotation(pitch=-2, yaw=-90)),
                 "attitude-roll.png": carla.Transform(carla.Location(br.x - 9, (br.y + bl.y) / 2, br.z + 2.2), carla.Rotation(pitch=-8, yaw=0))}
        for name, transform in shots.items():
            camera.set_transform(transform)
            for _ in range(3):
                world.tick()
            while not images.empty():
                image = images.get_nowait()
            image.save_to_disk(os.path.join(out, name))
        print(json.dumps({"samples": samples, "grade": 0.06, "grade_deg": round(math.degrees(math.atan(0.06)), 3)}))
    finally:
        camera.stop()
        camera.destroy()
        replayer.destroy_all()
        settings.synchronous_mode = False
        world.apply_settings(settings)


main()
