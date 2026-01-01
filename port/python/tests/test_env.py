"""junction_gym tests (plan Task 6). Plain test functions: they run under pytest, or directly with
``python3 -I port/python/tests/test_env.py`` when pytest is not installed."""
import json
import os
import shutil
import sys
import tempfile
import time
import warnings
from pathlib import Path

import numpy as np
from gymnasium.utils.env_checker import check_env

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import junction_gym  # noqa: E402
from junction_gym import Client, JunctionPortError  # noqa: E402
from junction_gym.env import EGO_FEATURES, FASTER, IDLE, LANE_LEFT, OBJECT_FEATURES, SLOWER  # noqa: E402

FIRST = "arterial-filtering/mixed-queued"
SPLITS = json.loads((Path(__file__).resolve().parents[2] / "suite" / "splits.json").read_text())


def node_path():
    """JUNCTION_NODE, else the repository's .junction-env Node above this checkout, else node on PATH."""
    if os.environ.get("JUNCTION_NODE"):
        return os.environ["JUNCTION_NODE"]
    for parent in Path(__file__).resolve().parents:
        candidate = parent / ".junction-env" / "node" / "bin" / "node"
        if candidate.exists():
            return str(candidate)
    return shutil.which("node")


def make(scenario=FIRST, **kwargs):
    return junction_gym.make(scenario, node=node_path(), **kwargs)


def test_check_env():
    env = make()
    try:
        check_env(env.unwrapped)
    finally:
        env.close()


def test_spaces_follow_the_feature_lists():
    env = make(max_objects=8)
    try:
        obs, info = env.reset(seed=7)
        assert obs["ego"].shape == (len(EGO_FEATURES),)
        assert obs["objects"].shape == (8, len(OBJECT_FEATURES))
        assert obs["objects_mask"].shape == (8,)
        assert env.observation_space.contains(obs)
        assert info["seed"] == 7 and info["tick"] == 0
        # The ego's yaw and size sit where EGO_FEATURES says.
        assert obs["ego"][EGO_FEATURES.index("length")] > 0
        assert obs["ego"][EGO_FEATURES.index("type_car")] == 1
    finally:
        env.close()


def test_same_seed_same_obs():
    actions = [(index * 3) % 5 for index in range(30)]
    envs = [make(), make()]
    try:
        traces = []
        for env in envs:
            obs, _ = env.reset(seed=7)
            trace = [obs]
            for action in actions:
                obs, _, terminated, truncated, info = env.step(action)
                trace.append(obs)
                assert not (terminated or truncated)
            while not (terminated or truncated):
                obs, _, terminated, truncated, info = env.step(IDLE)
            traces.append((trace, info["episode_hashes"]))
        (first, first_hashes), (second, second_hashes) = traces
        for a, b in zip(first, second, strict=True):
            for key in a:
                assert np.array_equal(a[key], b[key]), key
        assert first_hashes == second_hashes
        assert set(first_hashes) == {"scenario_sha256", "actions_sha256", "frames_sha256"}
    finally:
        for env in envs:
            env.close()


def test_server_death_raises():
    env = make()
    try:
        env.reset(seed=7)
        env.unwrapped.client.process.kill()
        started = time.monotonic()
        try:
            env.step(IDLE)
        except JunctionPortError as error:
            assert error.code in {"server_exited", "timeout"}, error.code
        else:
            raise AssertionError("step on a dead server did not raise")
        assert time.monotonic() - started < 30
        # The dead client is dropped, so the next reset spawns a new server.
        obs, info = env.reset(seed=7)
        assert info["tick"] == 0 and env.observation_space.contains(obs)
    finally:
        env.close()


def test_engine_error_keeps_the_client():
    # Ruling (Task 5 fix round 1): engine_error ends the episode, not the server. A stand-in server answers the first request
    # with a fatal engine_error and the second normally; the client raises once and stays usable.
    script = (
        "import { createInterface } from 'node:readline';\n"
        "let n = 0;\n"
        "createInterface({ input: process.stdin }).on('line', () => {\n"
        "  n += 1;\n"
        "  const reply = n === 1 ? { type: 'error', code: 'engine_error', message: 'ego did not enter', fatal: true, tick: 0 }\n"
        "    : { type: 'hello_ok' };\n"
        "  process.stdout.write(JSON.stringify(reply) + '\\n');\n"
        "});\n")
    with tempfile.TemporaryDirectory() as directory:
        server = Path(directory) / "fake-server.mjs"
        server.write_text(script)
        client = Client(node_path(), str(server), timeout_s=10)
        try:
            try:
                client.request({"type": "reset"})
            except JunctionPortError as error:
                assert error.code == "engine_error"
            else:
                raise AssertionError("engine_error did not raise")
            assert client.alive
            assert client.request({"type": "hello"})["type"] == "hello_ok"
        finally:
            client.close()


def test_non_json_reply_is_protocol_and_close_still_ends_the_server():
    # Final review fix 4: a stand-in server answers every line with non-JSON and keeps running after stdin closes. A reply
    # that is not JSON is a protocol failure (JunctionPortError, client no longer alive), and close() still closes stdin,
    # waits and kills the server, also when the garbage arrives as the reply to close itself.
    script = (
        "import { createInterface } from 'node:readline';\n"
        "createInterface({ input: process.stdin }).on('line', () => process.stdout.write('not json\\n'));\n"
        "setInterval(() => {}, 1000);\n")
    with tempfile.TemporaryDirectory() as directory:
        server = Path(directory) / "garbage-server.mjs"
        server.write_text(script)
        client = Client(node_path(), str(server), timeout_s=10)
        try:
            client.request({"type": "hello"})
        except JunctionPortError as error:
            assert error.code == "protocol", error.code
        else:
            raise AssertionError("a non-JSON reply did not raise")
        assert not client.alive
        started = time.monotonic()
        client.close(timeout_s=1)
        assert client.process.poll() is not None and client.process.stdin.closed
        assert time.monotonic() - started < 5
        # The garbage is the reply to close() itself: close must not raise and must still end the process.
        client = Client(node_path(), str(server), timeout_s=10)
        client.close(timeout_s=1)
        assert client.process.poll() is not None and client.process.stdin.closed


def test_unseeded_resets_draw_dev_seeds():
    # Ruling (spec §6.2: no tuning on test): reset(seed=None) draws from SPLITS.dev only.
    low, high = SPLITS["dev"]["seeds"]
    env = make()
    try:
        seeds = []
        for seed in (None, None, 3, None, None):
            _, info = env.reset(seed=seed)
            seeds.append(info["seed"])
        assert seeds[2] == 3
        assert all(low <= seed <= high for seed in seeds), seeds
    finally:
        env.close()


def test_test_split_seed_warns():
    low, _ = SPLITS["test"]["seeds"]
    env = make()
    try:
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            env.reset(seed=low)
            env.reset(seed=1)
        messages = [str(item.message) for item in caught if issubclass(item.category, UserWarning)]
        assert sum("test split" in message for message in messages) == 1, messages
    finally:
        env.close()


def test_discrete_faster_raises_cap():
    env = make()
    try:
        obs, _ = env.reset(seed=7)
        speed = float(np.hypot(*obs["ego"][[EGO_FEATURES.index("vx"), EGO_FEATURES.index("vy")]]))
        _, _, _, _, info = env.step(FASTER)
        first = info["applied"]["requested_speed_cap_mps"]
        assert abs(first - (speed + 1)) < 1e-6, (first, speed)
        _, _, _, _, info = env.step(FASTER)
        assert abs(info["applied"]["requested_speed_cap_mps"] - (first + 1)) < 1e-6
        _, _, _, _, info = env.step(IDLE)
        assert abs(info["applied"]["requested_speed_cap_mps"] - (first + 1)) < 1e-6, "IDLE keeps the held cap"
        _, _, _, _, info = env.step(SLOWER)
        assert abs(info["applied"]["requested_speed_cap_mps"] - first) < 1e-6
        # The cap never leaves [0, cruise_speed_mps]: 20 FASTERs end at the route's cruise speed.
        for _ in range(20):
            _, _, _, _, info = env.step(FASTER)
        assert info["applied"]["requested_speed_cap_mps"] == env.unwrapped.cruise_speed_mps
    finally:
        env.close()


def test_lane_action_without_options_is_idle_with_a_note():
    env = make()
    try:
        env.reset(seed=7)
        _, _, _, _, info = env.step(LANE_LEFT)
        assert "no lane_change_options" in info["action_note"]
        assert info["applied"]["lane_change_request"] is None
    finally:
        env.close()


def test_lane_right_requests_the_zone_on_the_right():
    # freeway/exit-queued: the ego starts on inner (y = 7) and zone out-1 targets middle, to its right (CONVERSION.md, F8).
    env = make("freeway/exit-queued")
    try:
        env.reset(seed=1)
        _, _, _, _, info = env.step(LANE_LEFT)
        assert "no lane_change_options to the left" in info["action_note"], info.get("action_note")
        env.reset(seed=1)
        _, _, _, _, info = env.step(junction_gym.env.LANE_RIGHT)
        assert info["applied"]["lane_change_request"]["zone_id"] == "out-1"
        assert "action_note" not in info
    finally:
        env.close()


def test_continuous_action_is_the_cap():
    env = make(action_mode="continuous")
    try:
        env.reset(seed=7)
        _, reward, _, _, info = env.step(np.array([2.5], dtype=np.float32))
        assert info["applied"]["requested_speed_cap_mps"] == 2.5
        assert reward == info["reward_terms"]["progress_m"]
    finally:
        env.close()


def test_long_corridor_steps():
    # AV P2 Task 9: the hybrid backend takes the discrete speed-cap actions. FASTER/IDLE send max_speed_mps (held cap).
    # A lane action finds no lane_change_options on the single-lane corridor and is sent as IDLE, so the client never
    # needs the hybrid's map_update to pick a lane-change zone (it reads the map only for lane_change_options).
    env = junction_gym.make("long-corridor/10km", node=node_path())
    try:
        obs, info = env.reset(seed=1)
        assert info["tick"] == 0 and info["world_tick"] > 0
        assert env.observation_space.contains(obs)
        for step in range(50):
            obs, _, terminated, truncated, info = env.step(FASTER if step % 2 == 0 else IDLE)
            assert not (terminated or truncated)
            assert env.observation_space.contains(obs)
            assert info["applied"]["requested_speed_cap_mps"] is not None
            assert info["applied"]["lane_change_request"] is None
        assert info["tick"] == 50
        assert info["applied"]["requested_speed_cap_mps"] == env.unwrapped.cruise_speed_mps
        _, _, _, _, info = env.step(LANE_LEFT)
        assert "no lane_change_options" in info["action_note"]
        assert info["applied"]["lane_change_request"] is None
        check_env(env.unwrapped)
    finally:
        env.close()


if __name__ == "__main__":
    failures = 0
    for name, function in list(globals().items()):
        if name.startswith("test_") and callable(function):
            started = time.monotonic()
            try:
                function()
                print(f"ok   {name} ({time.monotonic() - started:.2f} s)")
            except Exception as error:  # noqa: BLE001 - report every failing test
                failures += 1
                print(f"FAIL {name}: {type(error).__name__}: {error}")
    print(f"{failures} failed")
    sys.exit(1 if failures else 0)
