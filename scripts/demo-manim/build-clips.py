#!/usr/bin/env python3
"""Render the Manim clips and encode them for the Studio start page.

  python3 scripts/demo-manim/build-clips.py --out studio/media-private [--only real-place,lab-sweep] [--shots <dir>]

Uses the Manim environment named by JUNCTION_MANIM_PYTHON and its ffmpeg (VP9 WebM plays in Chromium without plugins; Playwright's
ffmpeg is a stripped build and cannot be used). Writes <out>/<id>.webm, <out>/<id>.jpg (poster), <out>/clips.json and prints sizes and durations.
The how-to clips picture third-party meshes and textures that are approved for this repository only: they go to studio/media-private/,
which the public export leaves out and the Studio serves over studio/media/. A new clips.json there starts from studio/media/clips.json.
Run it under the heavy lock and thermal-run; the capture script (capture.mjs) produces the screenshots first.
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
MANIM_PYTHON = os.environ.get("JUNCTION_MANIM_PYTHON", os.path.expanduser("~/.cache/talk-slides/manim-env/bin/python"))
MANIM_FFMPEG = os.environ.get("JUNCTION_MANIM_FFMPEG", os.path.expanduser("~/.cache/talk-slides/manim-env/bin/ffmpeg"))
FFMPEG = os.environ.get("JUNCTION_FFMPEG", str(Path.home() / ".cache/ms-playwright/ffmpeg-1011/ffmpeg-linux"))

# Where in each clip the poster (the picture on the start page before play) is taken, as a share of its length; default 0.55.
POSTER_AT = {"draw-road": 0.92, "lab-sweep": 0.86}

# id, source file, scene class, title, one-line caption, group
CLIPS = [
    ("real-place", "real_place.py", "RealPlace", "開啟真實地點並執行", "從起始頁開啟倫敦的街區、執行，再從某一刻封閉一條車道。", "howto"),
    ("region-select", "region_select.py", "RegionSelect", "框選地圖", "在 OpenStreetMap 地圖上框出一片街區，預覽後開始模擬。", "howto"),
    ("draw-road", "draw_road.py", "DrawRoad", "自己畫路", "在畫布上畫出十字路口、設號誌和入口，按「模擬」。", "howto"),
    ("custom-traffic", "custom_traffic.py", "CustomTraffic", "自訂車流", "真實地點在執行前改車流量和機車比例。", "howto"),
    ("replay-inspector", "replay_inspector.py", "ReplayInspector", "重播、卡片與視角", "拖時間軸、點車和路口看卡片、切換視角。", "howto"),
    ("lab-sweep", "lab_sweep.py", "LabSweep", "實驗：參數掃描", "在「實驗」分頁掃描一個參數，看每組的平均與區間。", "howto"),
    ("explain-pipeline", "pipeline.py", "Pipeline", "原理：從地圖到重播", "道路、車道、車輛行為，最後錄成可回看的重播。", "explainer"),
    ("explain-scales", "scale_layers.py", "ScaleLayers", "原理：三種尺度", "微觀、中觀、巨觀各自算什麼，哪些已連接、哪些還沒。", "explainer"),
]


def run(cmd, **kw):
    print("+", " ".join(map(str, cmd)), flush=True)
    return subprocess.run(cmd, check=True, **kw)


def duration(path):
    out = subprocess.run([MANIM_FFMPEG, "-i", str(path)], capture_output=True, text=True).stderr
    for line in out.splitlines():
        if "Duration:" in line:
            h, m, s = line.split("Duration:")[1].split(",")[0].strip().split(":")
            return int(h) * 3600 + int(m) * 60 + float(s)
    return 0.0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True)
    parser.add_argument("--only")
    parser.add_argument("--shots", default=str(HERE / "shots"))
    parser.add_argument("--crf", default="38")
    parser.add_argument("--mp4-crf", default="30")
    parser.add_argument("--public", action="store_true", help="allow writing how-to clips into studio/media, which the public site publishes")
    args = parser.parse_args()
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    only = set(args.only.split(",")) if args.only else None
    published = HERE.parents[1] / "studio" / "media"
    howto = [c[0] for c in CLIPS if c[5] == "howto" and (only is None or c[0] in only)]
    if out == published and howto and not args.public:
        parser.error(f"{', '.join(howto)}: record into studio/media-private, or pass --public for pictures that may be published")
    env = {**os.environ, "JUNCTION_SHOTS": str(Path(args.shots).resolve()), "PYTHONPATH": f"{HERE}:{HERE / 'clips'}"}
    # One thread for the maths libraries: on a loaded shared host their spinning worker threads hung a render at no CPU use.
    for name in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
        env.setdefault(name, "1")
    manifest_path = out / "clips.json"
    seed = manifest_path if manifest_path.exists() else published / "clips.json"
    manifest = json.loads(seed.read_text(encoding="utf-8")) if seed.exists() else {"clips": []}
    known = {clip["id"]: clip for clip in manifest["clips"]}
    with tempfile.TemporaryDirectory(prefix="junction-manim-") as media:
        for clip_id, source, scene, title, caption, group in CLIPS:
            if only and clip_id not in only:
                continue
            run([MANIM_PYTHON, "-m", "manim", "render", "--resolution", "1280,720", "--frame_rate", "15", "--media_dir", media,
                 "--disable_caching", "-v", "WARNING", str(HERE / "clips" / source), scene], env=env, cwd=HERE)
            produced = next(Path(media).rglob(f"{scene}.mp4"))
            print("rendered", produced, produced.exists(), produced.stat().st_size if produced.exists() else -1, flush=True)
            webm = out / f"{clip_id}.webm"
            # VP9 WebM plays in Chromium without plugins; the H.264 MP4 below is for the static public page.
            run([MANIM_FFMPEG, "-y", "-v", "error", "-i", str(produced), "-an", "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", args.crf,
                 "-deadline", "good", "-cpu-used", "4", "-row-mt", "0", "-g", "60", "-pix_fmt", "yuv420p", str(webm)])
            mp4 = out / f"{clip_id}.mp4"  # H.264 for the static public page (Studio itself plays the WebM)
            run([MANIM_FFMPEG, "-y", "-v", "error", "-i", str(produced), "-an", "-c:v", "libx264", "-preset", "slow", "-crf", args.mp4_crf,
                 "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(mp4)])
            seconds = duration(webm)
            poster = out / f"{clip_id}.jpg"
            run([MANIM_FFMPEG, "-y", "-v", "error", "-ss", str(min(seconds * POSTER_AT.get(clip_id, 0.55), seconds - 0.5)), "-i", str(mp4), "-frames:v", "1",
                 "-vf", "scale=640:-2", "-q:v", "5", str(poster)])
            size = webm.stat().st_size
            print(f"{clip_id}: {seconds:.1f} s, webm {size / 1048576:.2f} MB, mp4 {mp4.stat().st_size / 1048576:.2f} MB", flush=True)
            known[clip_id] = {"id": clip_id, "title": title, "caption": caption, "group": group, "file": f"media/{clip_id}.webm",
                              "poster": f"media/{clip_id}.jpg", "type": "video/webm", "mp4": f"media/{clip_id}.mp4", "seconds": round(seconds),
                              "bytes": size, "mp4_bytes": mp4.stat().st_size}
    # the entries made here keep the order of CLIPS; others (the CARLA clips) follow as they were
    ids = [c[0] for c in CLIPS]
    ordered = [known[i] for i in ids if i in known] + [clip for clip in manifest["clips"] if clip["id"] not in ids]
    manifest_path.write_text(json.dumps({"clips": ordered}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    total = sum(c["bytes"] + c.get("mp4_bytes", 0) for c in ordered)
    print(f"total {total / 1048576:.2f} MB in {len(ordered)} clips")
    return 0


if __name__ == "__main__":
    sys.exit(main())
