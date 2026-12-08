"""Runs replay.main() against fake_carla and prints the recorded calls as JSON (used by replay.test.mjs)."""
import json
import os
import sys

here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, here)
import fake_carla  # noqa: E402

sys.modules["carla"] = fake_carla
import replay  # noqa: E402

stats = replay.main(sys.argv[1:])
print("RESULT " + json.dumps({"stats": stats, "log": fake_carla.LOG}))
