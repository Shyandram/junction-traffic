#!/usr/bin/env python3
"""Replay a Junction export (map.xodr + trajectories.json) in CARLA 0.9.15.

Usage on the CARLA host (server already running):
    python3 replay.py --dir EXPORT_DIR [--host 127.0.0.1] [--port 2000] [--follow first|ID|none]
                      [--record NAME] [--realtime] [--max-ticks N] [--blueprint TYPE=BLUEPRINT_ID ...]

Only the standard library and the `carla` Python package are used. Actors are teleported every tick (set_transform) with physics
off, so the replay is exactly the exported trajectory; nothing is simulated by CARLA.

Frame: the export is ENU (right-handed, y north, yaw counter-clockwise). CARLA is Unreal's left-handed frame, and its OpenDRIVE reader
flips y and yaw ("Unreal's Y axis hack", LibCarla/source/carla/road/Lane.cpp), so  location = (x, -y, z)  and  yaw_deg = -degrees(yaw).
"""
import argparse
import json
import math
import os
import sys
import time

import carla

# Junction agent type -> CARLA blueprint id. Blueprint ids are from https://carla.readthedocs.io/en/0.9.15/catalogue_vehicles/ and
# the pedestrian id from https://carla.readthedocs.io/en/0.9.15/python_api/ (walker.pedestrian.0001). Override with --blueprint.
BLUEPRINTS = {
    "car": "vehicle.tesla.model3",
    "motorcycle": "vehicle.kawasaki.ninja",
    "bicycle": "vehicle.diamondback.century",
    "bus": "vehicle.mitsubishi.fusorosa",
    "heavy_vehicle": "vehicle.carlamotors.carlacola",
    "articulated_vehicle": "vehicle.carlamotors.european_hgv",
    "pedestrian": "walker.pedestrian.0001",
}
PARK_Z_M = -500.0  # actors are spawned this far below the map first (no overlap with anything), then moved; physics is off
MAX_PHYSICS_DT_S = 0.1  # CARLA docs: physics cannot run properly above 0.1 s; harmless here (physics off) but warned


def wrap_deg(d):
    x = (d + 180.0) % 360.0 - 180.0
    return 180.0 if x == -180.0 else x


def to_carla_transform(x, y, z, yaw_rad, pitch_rad=0.0, roll_rad=0.0, lift=0.0):
    """ENU pose (as in map.xodr and trajectories.json) -> carla.Transform."""
    return carla.Transform(
        carla.Location(x=x, y=-y, z=z + lift),
        carla.Rotation(pitch=math.degrees(pitch_rad), yaw=wrap_deg(-math.degrees(yaw_rad)), roll=math.degrees(roll_rad)),
    )


def ground_lift(actor):
    """Metres to raise an actor so the bottom of its bounding box sits on the exported z (Junction z is the ground under the agent).

    CARLA vehicles have their origin at the bottom of the box (box.location.z == box.extent.z, lift 0), but walkers have it in the middle
    of the body (box.location.z == 0): without the lift a walker sinks to the waist into the road. Measured in CARLA 0.9.15, see README section 7."""
    box = getattr(actor, "bounding_box", None)
    if box is None:
        return 0.0
    return max(0.0, float(box.extent.z) - float(box.location.z))


def load_export(directory):
    with open(os.path.join(directory, "map.xodr"), encoding="utf-8") as f:
        xodr = f.read()
    with open(os.path.join(directory, "trajectories.json"), encoding="utf-8") as f:
        traj = json.load(f)
    if traj.get("format") != "junction-carla-trajectories-v1":
        raise SystemExit("trajectories.json is not a junction-carla-trajectories-v1 file")
    return xodr, traj


def pick_blueprint(library, type_name, mapping):
    wanted = mapping.get(type_name)
    if wanted is None:
        return None
    try:
        return library.find(wanted)  # BlueprintLibrary.find raises when the id does not exist
    except (IndexError, RuntimeError):
        pass
    matches = library.filter(wanted)
    return matches[0] if len(matches) else None


def follow(world, loc, yaw_deg, back=12.0, up=5.0):
    """Spectator chase camera in the CARLA frame (yaw turns +x toward +y)."""
    rad = math.radians(yaw_deg)
    spectator = world.get_spectator()
    spectator.set_transform(carla.Transform(
        carla.Location(x=loc.x - back * math.cos(rad), y=loc.y - back * math.sin(rad), z=loc.z + up),
        carla.Rotation(pitch=-15.0, yaw=yaw_deg, roll=0.0)))


class Replayer:
    """Puts the actors of one trajectory row into a CARLA world (shared by replay.py and tools/render_clip.py).

    Actors spawn once in a private slot far below the map, get physics off, and are teleported with set_transform; an actor that is
    absent from a row is destroyed. The caller ticks the world."""

    def __init__(self, world, traj, mapping, follow_mode="first"):
        self.world, self.traj, self.mapping, self.follow_mode = world, traj, mapping, follow_mode
        self.library = world.get_blueprint_library()
        self.actors = {}
        self.lifts = {}  # actor id -> metres to raise the pose so the blueprint's box bottom sits on the exported z
        self.follow_id = None
        self.skipped_types = set()
        self.stats = {"ticks": 0, "spawned": 0, "spawn_failed": 0, "no_blueprint": 0, "destroyed": 0}

    def apply_row(self, row):
        stats, actors, traj = self.stats, self.actors, self.traj
        present = set()
        for aid, x, y, z, yaw, speed, pitch, roll in row["a"]:
            present.add(aid)
            info = traj["actors"][aid]
            if aid not in actors:
                if info["type"] in self.skipped_types:
                    continue
                bp = pick_blueprint(self.library, info["type"], self.mapping)
                if bp is None:
                    self.skipped_types.add(info["type"])
                    stats["no_blueprint"] += 1
                    print("warning: no blueprint for type %s" % info["type"], file=sys.stderr)
                    continue
                # Spawn in a private slot far below the map, where try_spawn_actor's overlap check cannot hit another actor
                # (queued vehicles are closer than CARLA's blueprint boxes allow), then set_transform puts it on its pose.
                # A failed spawn is retried on the next tick instead of dropping the actor for the whole replay.
                slot = len(actors) + stats["spawn_failed"]
                parked = carla.Transform(carla.Location(x=float(slot % 100) * 20.0, y=float(slot // 100) * 20.0, z=PARK_Z_M),
                                         to_carla_transform(x, y, z, yaw, pitch, roll).rotation)
                actor = self.world.try_spawn_actor(bp, parked)
                if actor is None:
                    stats["spawn_failed"] += 1
                    continue
                actor.set_simulate_physics(False)
                actors[aid] = actor
                self.lifts[aid] = ground_lift(actor)
                stats["spawned"] += 1
            actor = actors.get(aid)
            if actor is None:
                continue
            tf = to_carla_transform(x, y, z, yaw, pitch, roll, self.lifts.get(aid, 0.0))
            actor.set_transform(tf)
            if self.follow_id is None and self.follow_mode == "first":
                self.follow_id = aid
            if self.follow_mode not in ("none", "first") and aid == self.follow_mode:
                self.follow_id = aid
            if aid == self.follow_id:
                follow(self.world, tf.location, tf.rotation.yaw)
        for aid in [k for k, v in actors.items() if k not in present]:
            actor = actors.pop(aid)
            if actor is not None:
                actor.destroy()
                stats["destroyed"] += 1

    def destroy_all(self):
        for actor in self.actors.values():
            if actor is not None:
                actor.destroy()
        self.actors.clear()


def parse_mapping(items):
    mapping = dict(BLUEPRINTS)
    for item in items or []:
        key, _, value = item.partition("=")
        if not value:
            raise SystemExit("--blueprint expects TYPE=BLUEPRINT_ID")
        mapping[key] = value
    return mapping


def opendrive_parameters(args):
    return carla.OpendriveGenerationParameters(
        vertex_distance=args.vertex_distance, max_road_length=args.max_road_length, wall_height=args.wall_height,
        additional_width=args.additional_width, smooth_junctions=True, enable_mesh_visibility=True, enable_pedestrian_navigation=False)


def run(args):
    xodr, traj = load_export(args.dir)
    dt = float(traj["dt_s"]) / args.speed_factor
    if dt > MAX_PHYSICS_DT_S:
        print("warning: dt %.3f s is above CARLA's 0.1 s physics limit; physics is off so the replay is still exact" % dt, file=sys.stderr)
    mapping = parse_mapping(args.blueprint)

    client = carla.Client(args.host, args.port)
    client.set_timeout(args.timeout)
    world = client.generate_opendrive_world(xodr, opendrive_parameters(args))
    original = world.get_settings()
    recording = False
    replayer = None
    try:
        settings = world.get_settings()
        settings.synchronous_mode = True
        settings.fixed_delta_seconds = dt
        world.apply_settings(settings)
        if args.record:
            client.start_recorder(args.record, True)
            recording = True
        replayer = Replayer(world, traj, mapping, args.follow)
        ticks = traj["ticks"][: args.max_ticks] if args.max_ticks else traj["ticks"]
        for row in ticks:
            replayer.apply_row(row)
            started = time.monotonic()
            world.tick()
            replayer.stats["ticks"] += 1
            if args.realtime:
                remaining = dt - (time.monotonic() - started)
                if remaining > 0:
                    time.sleep(remaining)
        print(json.dumps(replayer.stats))
        return replayer.stats
    finally:
        if recording:
            client.stop_recorder()
        if replayer is not None:
            replayer.destroy_all()
        world.apply_settings(original)


def parse_args(argv):
    p = argparse.ArgumentParser(description="Replay a Junction export in CARLA 0.9.15")
    p.add_argument("--dir", required=True, help="export directory (map.xodr, trajectories.json)")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=2000)
    p.add_argument("--timeout", type=float, default=60.0, help="client timeout in seconds; building the road mesh can take a while")
    p.add_argument("--follow", default="first", help="'first' (default), 'none', or an actor id from trajectories.json")
    p.add_argument("--record", help="CARLA recorder file name (client.start_recorder); a bare name is saved under the server user's ~/.config/Epic/CarlaUE4/Saved/ (packaged CARLA)")
    p.add_argument("--realtime", action="store_true", help="sleep so one tick takes dt wall seconds (otherwise as fast as the server renders)")
    p.add_argument("--speed-factor", type=float, default=1.0, help="divide dt by this (2.0 = double speed)")
    p.add_argument("--max-ticks", type=int, default=0, help="stop after this many ticks (0 = all)")
    p.add_argument("--blueprint", action="append", help="override a mapping, e.g. car=vehicle.audi.tt (repeatable)")
    p.add_argument("--vertex-distance", type=float, default=2.0)
    p.add_argument("--max-road-length", type=float, default=50.0)
    p.add_argument("--wall-height", type=float, default=1.0)
    p.add_argument("--additional-width", type=float, default=0.6)
    return p.parse_args(argv)


def main(argv=None):
    return run(parse_args(argv if argv is not None else sys.argv[1:]))


if __name__ == "__main__":
    main()
