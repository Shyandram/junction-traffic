#!/usr/bin/env python3
"""How long a real place takes to open and to step, and how many steps a second several processes make together.

    JUNCTION_CORE_CLI=<junction_core_cli> JUNCTION_NODE=<node 24> python3 port/measure/av_speed.py COMMAND ...

    places [--repeat 3] [--steps 600] [--level L0|pedals] [ID ...]   a fresh process per opening; one line per run
    scale ID [--processes 1,2,4] [--seconds 20] [--via node|python|direct] [--repeat 3]
    direct [--repeat 3] [--steps 600] [--level ...] [ID ...]    the same car through junction_drive.so (junction_gym/direct.py; needs numpy)
    threads ID [--threads 1,2,4] [--seconds 20]      that many cars in one process, stepped together on as many threads
    frame [--repeat 3] [--steps 600] [ID ...]        the whole frame asked of a direct drive after every step (step_ms is the asking alone)
    env [--repeat 3] [--steps 600] [ID ...]          JunctionEnv.step, behind Node and direct, with and without raw_obs
    memory [--repeat 3] [--steps 600] [--processes 1,8] [ID ...]   of that many environments at once: all processes together, by program
    resets [--steps 100] [ID ...]                    memory after so many resets of one environment, each with a seed of its own
    core ID                                          the core alone: writing its frames or not, and one step

Standard library only (junction_gym.client), but for direct, threads, frame, env, memory and resets. Prints JSON lines, the machine and its load
first. The car is left to the core (action null), or, on the pedals level, coasts. Linux.
"""
import argparse
import json
import multiprocessing
import os
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
from junction_gym.client import Client, JunctionPortError  # noqa: E402

HERE = Path(__file__).resolve().parent
NODE = os.environ.get("JUNCTION_NODE") or shutil.which("node")
HELPER = str(HERE / "av-speed.mjs")
SERVER = str(HERE.parent / "server.mjs")
SEED = 3
STEP_PARTS = ("core_ms", "parse_ms", "hash_ms", "observe_ms", "reply_ms", "node_ms")


def say(row):
    print(json.dumps(row), flush=True)


def machine():
    model = next((line.split(":")[1].strip() for line in open("/proc/cpuinfo") if line.startswith("model name")), None)
    memory = int(next(line for line in open("/proc/meminfo") if line.startswith("MemTotal")).split()[1]) / 1048576
    return {"cpu": model, "cpus": os.cpu_count(), "memory_gb": round(memory, 1), "load": os.getloadavg(),
            "python": sys.version.split()[0], "node": subprocess.check_output([NODE, "--version"], text=True).strip()}


def greeted(server):
    client = Client(NODE, server, timeout_s=900)
    client.request({"type": "hello", "protocol_version": "1.0"})
    return client


def all_places():
    client = greeted(SERVER)
    try:
        return client.request({"type": "describe"})["places"]
    finally:
        client.close()


class TimedServer:
    """`node av-speed.mjs --serve` behind the ordinary client, which starts `node <one path>`."""

    def __enter__(self):
        self.directory = tempfile.TemporaryDirectory()
        path = Path(self.directory.name) / "serve.mjs"
        path.write_text(f'process.argv = [process.argv[0], "", "--serve"];\nawait import({json.dumps(HELPER)});\n')
        self.client = Client(NODE, str(path), timeout_s=900)
        return self.client

    def __exit__(self, *_):
        self.client.close()
        self.directory.cleanup()


def measure_place(place, steps, level):
    """One opening in a process of its own, then up to `steps` steps."""
    load = os.getloadavg()[0]
    started = time.perf_counter()
    with TimedServer() as client:
        client.request({"type": "hello", "protocol_version": "1.0"})
        hello = time.perf_counter()
        row = {"place": place["id"], "traffic": place["traffic"], "seed": place["seed"], "level": level, "load": load}
        try:
            reply = client.request({"type": "reset", "place": place, "action_level": level})
        except JunctionPortError as error:  # the car did not get in, for one
            return {**row, "error": error.message, "after_s": time.perf_counter() - hello}
        opened = time.perf_counter()
        if reply["type"] == "error":
            return {**row, "error": reply["message"], "after_s": opened - hello}
        timing = reply["timing"]
        row.update(process_ms=(hello - started) * 1000, open_ms=(opened - hello) * 1000, open=timing,
                   warmup_ticks=reply["world_tick"])
        wall, parts, vehicles, peaks = [], {part: [] for part in STEP_PARTS}, [], [timing]
        while len(wall) < steps:
            before = time.perf_counter()
            try:
                answer = opened_or_error(client.request({"type": "step", "tick": reply["tick"] + 1, "action": None}))
            except RuntimeError as error:  # JunctionPortError is one too
                row["step_error"] = str(error)
                break
            reply = answer
            wall.append((time.perf_counter() - before) * 1000)
            for part in STEP_PARTS:
                parts[part].append(reply["timing"][part])
            vehicles.append(reply["timing"]["vehicles"])
            if "node_peak_mb" in reply["timing"]:
                peaks.append(reply["timing"])
            if reply["terminated"] or reply["truncated"]:
                row["end"] = reply["end_reason"]
                break
        if not wall:
            return row
        row.update(steps=len(wall), step_ms=statistics.mean(wall), step_ms_p50=statistics.median(wall),
                   step_ms_p95=sorted(wall)[int(len(wall) * 0.95)],
                   parts={part: statistics.mean(rows) for part, rows in parts.items() if rows},
                   vehicles=statistics.mean(vehicles) if vehicles else None, step_bytes=reply.get("timing", {}).get("bytes"),
                   node_peak_mb=max(row["node_peak_mb"] or 0 for row in peaks), core_peak_mb=max(row["core_peak_mb"] or 0 for row in peaks))
        return row


def opened_or_error(reply):
    if reply["type"] == "error":  # an answer like any other to the client; counted as a step it would be a very fast one
        raise RuntimeError(reply["message"])
    return reply


def python_driver(drive_through, place, seconds, gate, results):
    try:
        drive_through(place, seconds, gate, results)
    except Exception as error:  # noqa: BLE001 - the others must not wait for this one
        gate.abort()
        results.put({"error": f"{type(error).__name__}: {error}"})


def drive_through_python(place, seconds, gate, results):
    launched = time.time()
    client = greeted(SERVER)
    try:
        started = time.time()
        reply = opened_or_error(client.request({"type": "reset", "place": place}))
        opened = time.time() - started
        gate.wait()
        from_, done = time.time(), []
        while not reply.get("terminated") and not reply.get("truncated") and time.time() - from_ < seconds:
            reply = opened_or_error(client.request({"type": "step", "tick": reply["tick"] + 1, "action": None}))
            done.append(time.time() * 1000)
        results.put({"process_ms": (started - launched) * 1000, "open_ms": opened * 1000, "done": done})
    finally:
        client.close()


def drive_direct(place, seconds, gate, results):
    from junction_gym import direct
    started = time.time()
    drive, _ = open_direct(place, "L0")
    opened, nothing, done = time.time() - started, direct.Action(), []
    gate.wait()
    from_ = time.time()
    while not drive.result.end and time.time() - from_ < seconds:
        drive.step(nothing)
        done.append(time.time() * 1000)
    results.put({"open_ms": opened * 1000, "done": done})


def scale_python(place, count, seconds, drive_through=drive_through_python):
    gate, results = multiprocessing.Barrier(count), multiprocessing.Queue()
    workers = [multiprocessing.Process(target=python_driver, args=(drive_through, {**place, "seed": SEED + i}, seconds, gate, results))
               for i in range(count)]
    for worker in workers:
        worker.start()
    rows = [results.get(timeout=900) for _ in workers]
    for worker in workers:
        worker.join()
    errors = [row["error"] for row in rows if "error" in row]
    if errors:
        raise RuntimeError("; ".join(errors))
    return rows


def scale_node(place, count, seconds):
    workers = [subprocess.Popen([NODE, HELPER, "--drive", json.dumps({**place, "seed": SEED + i}), str(seconds)],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) for i in range(count)]
    opened = [json.loads(worker.stdout.readline())["open_ms"] for worker in workers]
    for worker in workers:
        worker.stdin.write("go\n")
        worker.stdin.flush()
    rows = [{**json.loads(worker.stdout.readline()), "open_ms": ms} for worker, ms in zip(workers, opened)]
    for worker in workers:
        worker.wait()
    return rows


def together(rows):
    """Steps a second of all processes over the time in which every one of them was stepping."""
    start, end = max(row["done"][0] for row in rows), min(row["done"][-1] for row in rows)
    steps = sum(sum(start < at <= end for at in row["done"]) for row in rows)
    return {"steps_per_s": steps / ((end - start) / 1000), "window_s": (end - start) / 1000}


def step_times(ms):
    return {"steps": len(ms), "step_ms": statistics.mean(ms), "step_ms_p50": statistics.median(ms), "step_ms_p95": sorted(ms)[int(len(ms) * 0.95)]}


def in_its_own_process(work, *args):
    """What `work` returns, from a fresh process, with that process's peak memory."""
    with multiprocessing.get_context("spawn").Pool(1) as pool:
        return pool.apply(with_peak, (work, *args))


def with_peak(work, *args):
    row = work(*args)
    peak = next(line for line in open("/proc/self/status") if line.startswith("VmHWM")).split()[1]
    return {**row, "process_peak_mb": round(int(peak) / 1024, 1)}


def open_direct(place, level, hashes=False):
    """A car at its entry, with its arrays, and the milliseconds of the three parts of opening."""
    from junction_gym import direct
    from junction_gym.env import JunctionEnv
    env = JunctionEnv(place=place)
    arrays = {name: space.sample() for name, space in env.observation_space.items()}
    packages, at = direct.Packages(NODE, 900), [time.perf_counter()]
    try:
        directory = packages.make(place)
        at.append(time.perf_counter())
        drive = direct.Drive(directory.name, pedals=level == "pedals", route_points=True, hashes=hashes)
        at.append(time.perf_counter())
        drive.reset(arrays)
        at.append(time.perf_counter())
    finally:
        packages.close()
    drive.directory = directory  # there as long as the drive
    return drive, dict(zip(("package_ms", "read_ms", "warmup_ms"), ((b - a) * 1000 for a, b in zip(at, at[1:]))))


def direct_steps(place, steps, level, told):
    """told: "arrays" alone, or also the "json" the server would send, parsed; "json_hashes" hashes the frames too, as the server does."""
    from junction_gym import direct
    drive, opening = open_direct(place, level, told == "json_hashes")
    ms, nothing = [], direct.Action()
    while len(ms) < steps and not drive.result.end:
        before = time.perf_counter()
        drive.step(nothing)
        if told != "arrays":
            json.loads(drive.reply())
        ms.append((time.perf_counter() - before) * 1000)
    drive.close()
    return {"open": opening, **step_times(ms)}


def frame_times(place, steps):
    """The whole frame asked for after every step: the text alone, and read by Python too."""
    from junction_gym import direct
    drive, _ = open_direct(place, "L0")
    text_ms, parsed_ms, sizes, agents = [], [], [], []
    while len(text_ms) < steps and not drive.result.end:
        drive.step(direct.Action())
        before = time.perf_counter()
        text = drive.frame()
        between = time.perf_counter()
        frame = json.loads(text)
        text_ms.append((between - before) * 1000)
        parsed_ms.append((time.perf_counter() - between) * 1000)
        sizes.append(len(text))
        agents.append(len(frame["observation"]["agents"]))
    drive.close()
    return {**step_times(text_ms), "then_parsed_ms": statistics.mean(parsed_ms), "bytes": statistics.mean(sizes), "agents": statistics.mean(agents)}


def env_steps(place, steps, options):
    from junction_gym.env import JunctionEnv
    env = JunctionEnv(place=place, action_mode="target_speed", **options)
    env.reset()
    ms, over = [], False
    while len(ms) < steps and not over:
        before = time.perf_counter()
        _, _, terminated, truncated, _ = env.step([40.0])
        ms.append((time.perf_counter() - before) * 1000)
        over = terminated or truncated
    env.close()
    return step_times(ms)


def thread_steps(place, count, seconds):
    from junction_gym import direct
    drives = [open_direct(place, "L0")[0] for _ in range(count)]  # all the same drive: as much work for each thread
    memory = int(open("/proc/self/statm").read().split()[1]) * 4096 / 1048576
    actions, done, started = [direct.Action()] * count, 0, time.perf_counter()
    while time.perf_counter() - started < seconds and not any(drive.result.end for drive in drives):
        failures = direct.step_many(drives, actions, count)
        assert not any(failures), failures
        done += count
    took = time.perf_counter() - started
    for drive in drives:
        drive.close()
    return {"steps": done, "steps_per_s": done / took, "window_s": took, "memory_mb": round(memory, 1)}


def tree_memory(root):
    """MB of a process and everything it started, by program: resident, and proportional (a page shared by n processes counts 1/n in each)."""
    parents = {}
    for stat in Path("/proc").glob("[0-9]*/stat"):
        try:
            parents[int(stat.parent.name)] = int(stat.read_text().rsplit(")", 1)[1].split()[1])
        except OSError:  # gone meanwhile
            pass
    tree, rows = [root], {"processes": 0, "rss_mb": 0, "pss_mb": 0}
    for pid in tree:
        tree += [child for child, parent in parents.items() if parent == pid]
        try:
            program = Path(os.readlink(f"/proc/{pid}/exe")).name
            sizes = dict(line.split()[:2] for line in open(f"/proc/{pid}/smaps_rollup") if line.startswith(("Rss:", "Pss:")))
        except OSError:
            continue
        rows["processes"] += 1
        rows["rss_mb"] += int(sizes["Rss:"]) / 1024
        rows["pss_mb"] += int(sizes["Pss:"]) / 1024
        rows[program] = rows.get(program, 0) + int(sizes["Pss:"]) / 1024
    return rows


def drive_at_once(place, count, how, steps, opened):
    import numpy as np
    from gymnasium.vector import AsyncVectorEnv
    from junction_gym.env import JunctionEnv
    from junction_gym.vector import DirectVectorEnv
    options = {"action_mode": "target_speed", "raw_obs": False}
    places = [{**place, "seed": SEED + at} for at in range(count)]
    if count == 1:
        env, action = JunctionEnv(place=places[0], direct=how != "node", **options), [40.0]
    elif how == "direct, threads":
        env, action = DirectVectorEnv(places, **options), np.full((count, 1), 40, dtype=np.float32)
    else:
        env = AsyncVectorEnv([lambda place=place: JunctionEnv(place=place, direct=how != "node", **options) for place in places])
        action = np.full((count, 1), 40, dtype=np.float32)
    env.reset()
    opened.set()
    for _ in range(steps):
        if count == 1 and any(env.step(action)[2:4]):
            break
        elif count > 1:
            env.step(action)
    env.close()


def memory_at_once(place, count, how, steps):
    """The most that is seen, looking every 0.1 s: over the whole run, and while stepping."""
    context = multiprocessing.get_context("spawn")
    opened = context.Event()
    worker = context.Process(target=drive_at_once, args=(place, count, how, steps, opened))
    worker.start()
    whole, stepping = [], []
    while worker.is_alive():
        row = tree_memory(worker.pid)
        whole.append(row)
        if opened.is_set():
            stepping.append(row)
        time.sleep(0.1)
    if worker.exitcode:
        raise RuntimeError(f"{how}: exit {worker.exitcode}")

    def most(rows):
        return {name: round(max(row.get(name, 0) for row in rows), 1) for name in sorted(set().union(*rows))}
    return {"peak": most(whole), "stepping": most(stepping)}


def memory_over_resets(place, count, direct):
    from junction_gym.env import JunctionEnv
    env, rows, refused = JunctionEnv(place=place, direct=direct, action_mode="target_speed"), {}, 0
    for at in range(1, count + 1):
        try:
            env.reset(seed=at)
            for _ in range(20):
                if any(env.step([40.0])[2:4]):
                    break
        except JunctionPortError:  # the car did not get in
            refused += 1
        if at in (1, 5, 10) or at % max(count // 5, 1) == 0:
            rows[at] = {name: round(size, 1) for name, size in tree_memory(os.getpid()).items()}
    env.close()
    return {"refused": refused, "after_resets": rows}


def core_alone(place):
    """The core without Node. For a run of 60 s after the warm-up: with every frame written to /dev/null, and with only those that
    have an event in them (the core always writes these), so the difference is a little less than all the writing. Then the package
    of `places`, as the port runs it but with every tick sent at once: what one step costs over the 60 s after the warm-up."""
    cli, out = os.environ["JUNCTION_CORE_CLI"], {"place": place["id"]}

    def seconds(arguments, ticks=0):
        with tempfile.TemporaryFile() as lines:
            lines.write(b"".join(b'{"target_tick":%d}\n' % (tick + 1) for tick in range(ticks)))
            lines.seek(0)
            started = time.perf_counter()
            subprocess.run([cli, *arguments], stdin=lines, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return time.perf_counter() - started

    def package(spec, directory):
        subprocess.check_output([NODE, HELPER, "--package", json.dumps(spec), directory])
        return directory

    with tempfile.TemporaryDirectory() as directory:
        package({**place, "duration_s": 60}, directory)
        out["all_frames_s"] = seconds([directory])
        out["event_frames_s"] = seconds([directory, "--record-stride", "1000000"])
    with tempfile.TemporaryDirectory() as directory:
        driven = [package(place, directory), "--stdin-actions", "--driven", "ego"]
        out["load_s"], warm, all_ = (seconds(driven, ticks) for ticks in (0, 1800, 2400))
        out.update(warmup_s=warm - out["load_s"], step_ms=(all_ - warm) / 600 * 1000)
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=("places", "scale", "direct", "threads", "frame", "env", "memory", "resets", "core"))
    parser.add_argument("ids", nargs="*")
    parser.add_argument("--repeat", type=int, default=3)
    parser.add_argument("--steps", type=int, default=600)
    parser.add_argument("--level", default="L0")
    parser.add_argument("--processes", default="1,2,4")
    parser.add_argument("--threads", default="1,2,4")
    parser.add_argument("--seconds", type=float, default=20)
    parser.add_argument("--via", choices=("node", "python", "direct"), default="python")
    args = parser.parse_intermixed_args()  # places may follow the options; parse_args takes that only from Python 3.13 on
    say({"machine": machine()})
    places = [{**place, "seed": SEED} for place in all_places() if not args.ids or place["id"] in args.ids]
    for repeat in range(args.repeat):
        for place in places:
            if args.command == "places":
                say({"repeat": repeat, **measure_place(place, args.steps, args.level)})
            elif args.command == "direct":
                for told in ("arrays", "json", "json_hashes"):
                    load = os.getloadavg()[0]
                    say({"repeat": repeat, "place": place["id"], "level": args.level, "via": "direct", "told": told, "load": load,
                         **in_its_own_process(direct_steps, place, args.steps, args.level, told)})
            elif args.command == "frame":
                say({"repeat": repeat, "place": place["id"], "load": os.getloadavg()[0], **in_its_own_process(frame_times, place, args.steps)})
            elif args.command == "env":
                for options in ({}, {"raw_obs": False}, {"direct": True}, {"direct": True, "raw_obs": False}):
                    load = os.getloadavg()[0]
                    say({"repeat": repeat, "place": place["id"], "env": options, "load": load, **in_its_own_process(env_steps, place, args.steps, options)})
            elif args.command == "threads":
                for count in map(int, args.threads.split(",")):
                    load = os.getloadavg()[0]
                    say({"repeat": repeat, "place": place["id"], "threads": count, "load": load,
                         **in_its_own_process(thread_steps, place, count, args.seconds)})
            elif args.command == "memory":
                for count in map(int, args.processes.split(",")):
                    for how in ("node", "direct") if count == 1 else ("node", "direct, processes", "direct, threads"):
                        say({"repeat": repeat, "place": place["id"], "environments": count, "how": how, **memory_at_once(place, count, how, args.steps)})
            elif args.command == "resets":
                for direct in (True, False):
                    say({"repeat": repeat, "place": place["id"], "direct": direct, **in_its_own_process(memory_over_resets, place, args.steps, direct)})
            elif args.command == "core":
                say({"repeat": repeat, **core_alone(place)})
            else:
                for count in map(int, args.processes.split(",")):
                    load = os.getloadavg()[0]
                    rows = scale_node(place, count, args.seconds) if args.via == "node" else scale_python(
                        place, count, args.seconds, drive_direct if args.via == "direct" else drive_through_python)
                    say({"repeat": repeat, "place": place["id"], "via": args.via, "processes": count, **together(rows), "load": load,
                         "process_ms": [round(row["process_ms"]) for row in rows if "process_ms" in row],
                         "open_ms": [round(row["open_ms"]) for row in rows], "steps": [len(row["done"]) for row in rows]})


if __name__ == "__main__":
    main()
