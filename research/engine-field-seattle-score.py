"""Score paired, complete detector minutes for the I-5 closure development case."""

import argparse
from datetime import datetime
import json
from pathlib import Path
from statistics import mean


SITES = ("upstream", "downstream")


def score(rows, site, report_minute, reopen_minute):
    windows = {"before_report": rows[:report_minute], "report_to_open": rows[report_minute:reopen_minute],
               "after_open": rows[reopen_minute:]}
    scores = {}
    for name, window in windows.items():
        paired = [(field["volume"], sum(sim["detectors"][site]), field["mean_lane_occupancy_pct"],
                   mean(sim["occupancy_pct"][site])) for field, sim in window
                  if field["volume"] is not None and None not in sim["detectors"][site]]
        count = len(paired)
        result = {"paired_minutes": count, "expected_minutes": len(window)}
        if count:
            field_volume, sim_volume, field_occupancy, sim_occupancy = zip(*paired)
            result.update(field_veh_per_min=mean(field_volume), sim_veh_per_min=mean(sim_volume),
                          signed_vehicle_error=sum(sim_volume) - sum(field_volume),
                          count_error_pct=100 * abs(sum(sim_volume) - sum(field_volume)) / sum(field_volume) if sum(field_volume) else None,
                          minute_count_mae=mean(abs(a - b) for a, b in zip(field_volume, sim_volume, strict=True)),
                          field_occupancy_pct=mean(field_occupancy), sim_occupancy_pct=mean(sim_occupancy),
                          occupancy_mae_pp=mean(abs(a - b) for a, b in zip(field_occupancy, sim_occupancy, strict=True)))
        scores[name] = result
    return scores


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("observation", type=Path)
    parser.add_argument("demand", type=Path)
    parser.add_argument("simulation", type=Path, nargs="+")
    args = parser.parse_args()
    field = json.loads(args.observation.read_text())
    demand = json.loads(args.demand.read_text())
    clock = datetime.fromisoformat(field["stations"]["upstream"]["minutes"][0]["start"])
    boundary = lambda name: int((datetime.fromisoformat(field[name]) - clock).total_seconds() // 60)
    report_minute, reopen_minute = boundary("reported"), boundary("all_lanes_open")
    runs = []
    for path in args.simulation:
        simulated = json.loads(path.read_text())
        if simulated["demand_sha256"] != demand["demand_sha256"]:
            raise ValueError(f"Demand mismatch for {path.name}")
        rows = simulated["minutes"][demand["warmup_minutes"]:]
        if len(rows) != len(field["stations"]["upstream"]["minutes"]):
            raise ValueError(f"Minute coverage mismatch for {path.name}")
        metadata = {key: value for key, value in simulated.items() if key != "minutes"}
        runs.append({**metadata, "peak_stopped": max(row["peak_stopped"] for row in rows),
                     "peak_pending": max(row["peak_pending"] for row in rows),
                     "stations": {site: score(list(zip(field["stations"][site]["minutes"], rows, strict=True)),
                                              site, report_minute, reopen_minute) for site in SITES}})
    print(json.dumps({"incident_id": field["incident_id"], "partition": "development",
                      "closure_timing": {"hypothetical_start": field["reported"], "observed_reopen": field["all_lanes_open"]},
                      "demand_sha256": demand["demand_sha256"], "runs": runs}, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
