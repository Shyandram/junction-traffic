#!/usr/bin/env python3
"""Render a short clip of a Junction export replayed in CARLA 0.9.15 (offline, one-way: CARLA never feeds back into Junction).

Usage (CARLA server already running; the client needs only `carla` and the standard library, ffmpeg is a separate program):
    python3 render_clip.py --dir EXPORT_DIR --spec clip.json --out OUT_DIR [--port 2000] [--ffmpeg PATH]
                           [--qa-frames N] [--max-frames N]

OUT_DIR gets `master.mkv` (near-lossless H.264 master, the camera frames piped straight to ffmpeg) and `qa-NNNN.png` stills when
--qa-frames is given. `encode_outputs` turns the master into the website files (.mp4 H.264, .webm VP9, .jpg poster).

The clip spec (JSON, every position in the Junction/OpenDRIVE ENU frame: x east, y north, z up, metres):
    { "fps": 25, "size": [1280, 720], "fov": 70, "start_s": 20, "duration_s": 24, "speed": 1.0, "weather": "ClearNoon" or {sun_altitude_angle: 50, ...}, "seed": 7, "camera_attributes": {"exposure_compensation": -0.5},
      "blueprints": {"heavy_vehicle": "vehicle.carlamotors.european_hgv"},
      "camera": [ {"t": 0, "pos": [x, y, z], "look": [x, y, z]}, {"t": 24, "pos": [...], "look": [...]} ] }
`t` is seconds of clip time; the camera moves between the keys with a smoothstep (a slow pan). Replay time is start_s + t * speed.
Between two exported ticks (0.1 s) the poses are interpolated linearly (yaw along the shortest arc), so 25 fps video is smooth; an
actor whose pose jumps more than JUMP_M between two ticks (teleport, lane change reset) is held, not interpolated.

Reproducibility: the world runs in synchronous mode at a fixed 1/fps step, the weather is a named preset, post-processing that is
time dependent (motion blur) is off, and the pedestrian seed is fixed. The same export, spec, CARLA build and GPU give the same frames.
"""
import argparse
import json
import math
import os
import queue
import subprocess
import sys

import carla

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import replay as R  # noqa: E402  (the bridge's own frame conversion and actor handling are reused, not copied)

JUMP_M = 5.0  # larger displacement between two ticks than this is a jump: hold the earlier pose
WARMUP_TICKS = 12  # lets mesh streaming and auto exposure settle before the first recorded frame


def smoothstep(u):
    u = min(1.0, max(0.0, u))
    return u * u * (3.0 - 2.0 * u)


def lerp(a, b, u):
    return a + (b - a) * u


def lerp_angle(a, b, u):
    """Linear interpolation of two angles in radians along the shortest arc."""
    d = (b - a + math.pi) % (2.0 * math.pi) - math.pi
    return a + d * u


def interpolate_row(ticks, time_s, dt_s):
    """The trajectory row at replay time `time_s`, from the two neighbouring exported ticks. Returns None past the end."""
    pos = time_s / dt_s
    i = int(math.floor(pos + 1e-9))
    if i < 0 or i >= len(ticks):
        return None
    u = pos - i
    row = ticks[i]
    if u < 1e-9 or i + 1 >= len(ticks):
        return row
    nxt = {a[0]: a for a in ticks[i + 1]["a"]}
    out = []
    for a in row["a"]:
        b = nxt.get(a[0])
        if b is None or math.hypot(b[1] - a[1], b[2] - a[2], b[3] - a[3]) > JUMP_M:
            out.append(list(a))
            continue
        out.append([a[0], lerp(a[1], b[1], u), lerp(a[2], b[2], u), lerp(a[3], b[3], u), lerp_angle(a[4], b[4], u),
                    lerp(a[5], b[5], u), lerp(a[6], b[6], u), lerp(a[7], b[7], u)])
    return {"tick": row["tick"], "time_s": time_s, "a": out}


def look_at_rotation(pos, look):
    """(pitch_deg, yaw_deg) of a CARLA camera at ENU `pos` that looks at ENU `look`. Positions go through the bridge's (x, -y, z)."""
    dx, dy, dz = look[0] - pos[0], -(look[1] - pos[1]), look[2] - pos[2]
    return math.degrees(math.atan2(dz, math.hypot(dx, dy))), math.degrees(math.atan2(dy, dx))


def camera_at(keys, t):
    """(pos, look) in ENU at clip time t: smoothstep between the two surrounding keys, clamped outside."""
    if t <= keys[0]["t"]:
        return keys[0]["pos"], keys[0]["look"]
    for a, b in zip(keys, keys[1:]):
        if t <= b["t"]:
            u = smoothstep((t - a["t"]) / (b["t"] - a["t"]))
            return [lerp(p, q, u) for p, q in zip(a["pos"], b["pos"])], [lerp(p, q, u) for p, q in zip(a["look"], b["look"])]
    return keys[-1]["pos"], keys[-1]["look"]


def camera_transform(keys, t):
    pos, look = camera_at(keys, t)
    pitch, yaw = look_at_rotation(pos, look)
    return carla.Transform(carla.Location(x=pos[0], y=-pos[1], z=pos[2]), carla.Rotation(pitch=pitch, yaw=yaw, roll=0.0))


def load_spec(path):
    with open(path, encoding="utf-8") as f:
        spec = json.load(f)
    spec.setdefault("fps", 25)
    spec.setdefault("size", [1280, 720])
    spec.setdefault("fov", 70)
    spec.setdefault("start_s", 0.0)
    spec.setdefault("speed", 1.0)
    spec.setdefault("weather", "ClearNoon")
    spec.setdefault("seed", 7)
    if not spec.get("camera") or "duration_s" not in spec:
        raise SystemExit("the clip spec needs `camera` keys and `duration_s`")
    if spec["fps"] < 20 or spec["fps"] > 30:
        raise SystemExit("fps must be 20 to 30")
    return spec


def weather_parameters(weather):
    """A named CARLA preset (e.g. "ClearNoon") or a dict of carla.WeatherParameters fields."""
    if isinstance(weather, dict):
        return carla.WeatherParameters(**weather)
    return getattr(carla.WeatherParameters, weather)


def start_master(ffmpeg, path, size, fps):
    """ffmpeg reading raw BGRA frames from stdin into a near-lossless H.264 master (yuv444p keeps the colours; encoded smaller later)."""
    cmd = [ffmpeg, "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgra", "-s", "%dx%d" % tuple(size), "-r", str(fps), "-i", "-",
           "-c:v", "libx264", "-preset", "veryfast", "-crf", "8", "-pix_fmt", "yuv444p", path]
    return subprocess.Popen(cmd, stdin=subprocess.PIPE)


def render(args, spec):
    xodr, traj = R.load_export(args.dir)
    dt_s = float(traj["dt_s"])
    fps = spec["fps"]
    frames = int(round(spec["duration_s"] * fps))
    if args.max_frames:
        frames = min(frames, args.max_frames)
    os.makedirs(args.out, exist_ok=True)
    mapping = R.parse_mapping(args.blueprint)
    for key, value in (spec.get("blueprints") or {}).items():
        if not any(item.startswith(key + "=") for item in args.blueprint or []):
            mapping[key] = value  # the spec's choice, unless --blueprint overrides it on the command line

    client = carla.Client(args.host, args.port)
    client.set_timeout(args.timeout)
    world = client.generate_opendrive_world(xodr, R.opendrive_parameters(args))
    original = world.get_settings()
    replayer = camera = master = None
    try:
        settings = world.get_settings()
        settings.synchronous_mode = True
        settings.fixed_delta_seconds = 1.0 / fps
        world.apply_settings(settings)
        world.set_pedestrians_seed(int(spec["seed"]))
        world.set_weather(weather_parameters(spec["weather"]))
        library = world.get_blueprint_library()
        cam_bp = library.find("sensor.camera.rgb")
        cam_bp.set_attribute("image_size_x", str(spec["size"][0]))
        cam_bp.set_attribute("image_size_y", str(spec["size"][1]))
        cam_bp.set_attribute("fov", str(spec["fov"]))
        cam_bp.set_attribute("sensor_tick", "0.0")
        for key, value in (spec.get("camera_attributes") or {}).items():
            cam_bp.set_attribute(key, str(value))  # e.g. exposure_compensation
        if cam_bp.has_attribute("motion_blur_intensity"):
            cam_bp.set_attribute("motion_blur_intensity", "0.0")  # blur depends on the previous frame: keep every frame self-contained
        camera = world.spawn_actor(cam_bp, camera_transform(spec["camera"], 0.0))
        images = queue.Queue()
        camera.listen(images.put)
        replayer = Replayer(world, traj, mapping)
        first = interpolate_row(traj["ticks"], spec["start_s"], dt_s)
        if first is None:
            raise SystemExit("start_s is outside the replay")
        for _ in range(WARMUP_TICKS):
            replayer.apply_row(first)
            camera.set_transform(camera_transform(spec["camera"], 0.0))
            world.tick()
            drain(images)
        master = start_master(args.ffmpeg, os.path.join(args.out, "master.mkv"), spec["size"], fps)
        qa_at = set(int(frames * (k + 0.5) / args.qa_frames) for k in range(args.qa_frames)) if args.qa_frames else set()
        written = 0
        for i in range(frames):
            t = i / fps
            row = interpolate_row(traj["ticks"], spec["start_s"] + t * spec["speed"], dt_s)
            if row is None:
                break
            replayer.apply_row(row)
            camera.set_transform(camera_transform(spec["camera"], t))
            world.tick()
            image = images.get(timeout=60)
            master.stdin.write(bytes(image.raw_data))
            written += 1
            if i in qa_at:
                image.save_to_disk(os.path.join(args.out, "qa-%04d.png" % i))
        stats = dict(replayer.stats, frames=written, fps=fps, size=spec["size"])
        print(json.dumps(stats))
        return stats
    finally:
        if master is not None:
            master.stdin.close()
            master.wait()
        if camera is not None:
            camera.stop()
            camera.destroy()
        if replayer is not None:
            replayer.destroy_all()
        world.apply_settings(original)


def drain(q):
    try:
        while True:
            q.get_nowait()
    except queue.Empty:
        pass


# Replayer is imported late so the pure helpers above can be tested with a fake carla module before replay.py is touched.
Replayer = R.Replayer


def encode_outputs(ffmpeg, master, stem, size, max_bytes=4 * 1024 * 1024, poster_at_s=None):
    """master.mkv -> stem.mp4 (H.264), stem.webm (VP9), stem.jpg (poster). Each video is re-encoded with a higher CRF until it fits."""
    sizes = {}
    for ext, codec, crfs in (("mp4", ["-c:v", "libx264", "-preset", "slow", "-threads", "6", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], (22, 25, 28, 31, 34)),
                             ("webm", ["-c:v", "libvpx-vp9", "-b:v", "0", "-row-mt", "1", "-deadline", "good", "-cpu-used", "2", "-threads", "6", "-pix_fmt", "yuv420p"], (32, 35, 38, 41, 44))):
        for crf in crfs:
            out = "%s.%s" % (stem, ext)
            subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-i", master, "-an", "-vf", "scale=%d:%d" % tuple(size), *codec, "-crf", str(crf), out], check=True)
            if os.path.getsize(out) <= max_bytes:
                sizes[ext] = {"bytes": os.path.getsize(out), "crf": crf}
                break
        else:
            raise SystemExit("%s.%s is still over %d bytes at the highest CRF" % (stem, ext, max_bytes))
    poster = ["-ss", "%.2f" % poster_at_s] if poster_at_s is not None else []
    subprocess.run([ffmpeg, "-y", "-loglevel", "error", *poster, "-i", master, "-frames:v", "1", "-q:v", "3", "-pix_fmt", "yuvj420p", "%s.jpg" % stem], check=True)
    sizes["jpg"] = {"bytes": os.path.getsize("%s.jpg" % stem)}
    return sizes


def parse_args(argv):
    p = argparse.ArgumentParser(description="Render a Junction export replayed in CARLA 0.9.15 to a video master")
    p.add_argument("--dir", required=True, help="export directory (map.xodr, trajectories.json)")
    p.add_argument("--spec", required=True, help="clip spec JSON (camera path, window, fps, size)")
    p.add_argument("--out", required=True, help="output directory (master.mkv, qa-*.png)")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=2000)
    p.add_argument("--timeout", type=float, default=120.0)
    p.add_argument("--ffmpeg", default="ffmpeg")
    p.add_argument("--qa-frames", type=int, default=0, help="also save this many evenly spread frames as PNG")
    p.add_argument("--max-frames", type=int, default=0, help="stop after this many frames (a quick look)")
    p.add_argument("--blueprint", action="append", help="override a mapping, e.g. car=vehicle.audi.tt (repeatable)")
    p.add_argument("--vertex-distance", type=float, default=2.0)
    p.add_argument("--max-road-length", type=float, default=50.0)
    p.add_argument("--wall-height", type=float, default=0.0, help="0 (default here): no curb walls in the picture")
    p.add_argument("--additional-width", type=float, default=0.6)
    p.add_argument("--encode", metavar="STEM", help="after rendering, encode master.mkv to STEM.mp4/.webm/.jpg (each under 4 MB)")
    return p.parse_args(argv)


def main(argv=None):
    args = parse_args(argv if argv is not None else sys.argv[1:])
    spec = load_spec(args.spec)
    stats = render(args, spec)
    if args.encode:
        stats["encoded"] = encode_outputs(args.ffmpeg, os.path.join(args.out, "master.mkv"), args.encode, spec["size"],
                                          poster_at_s=spec.get("poster_s"))
        print(json.dumps(stats["encoded"]))
    return stats


if __name__ == "__main__":
    main()
