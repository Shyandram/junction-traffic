"""Pair a reported FT-AED incident with the two bracketing I-24 westbound detectors."""

import argparse
from calendar import monthrange
from collections import defaultdict
import csv
from datetime import datetime, timedelta
import json
import math
from pathlib import Path
from statistics import median


def read_event(directory, event_id):
    updates = set()
    for path in directory.glob("*.csv"):
        with path.open() as stream:
            for row in csv.DictReader(stream, delimiter=";"):
                if row["event_id"] == event_id and row["classification"] == "incident":
                    time = datetime.fromisoformat(row["event_update_time"])
                    updates.add((time, float(row["milemarker"]), row["event_update_type"]))
    starts = [row for row in updates if row[2] == "new"]
    closes = [row for row in updates if row[2] == "closed"]
    if len(starts) != 1 or len(closes) != 1:
        raise ValueError("Expected one distinct new timestamp and one distinct closed timestamp")
    (announced, mile, _), (closed, close_mile, _) = starts[0], closes[0]
    if announced >= closed or any(station != mile for _, station, _ in updates) or close_mile != mile:
        raise ValueError("The incident changed location or did not close after its first report")
    return announced, closed, mile


def read_observations(path, ranges):
    # The release is 30-second radar observations arranged as four lanes per CSV row.
    site_data = defaultdict(dict)
    flagged = defaultdict(set)
    with path.open() as stream:
        for row in csv.DictReader(stream):
            time = int(row["unix_time"])
            if not any(start <= time < end for start, end in ranges):
                continue
            mile = float(row["milemarker"])
            if int(row["human_label"]) or int(row["crash_record"]):
                flagged[mile].add(time)
            if time in site_data[mile]:
                raise ValueError(f"Duplicate radar timestamp at mile {mile}")
            values = [(float(row[f"lane{i}_volume"]), float(row[f"lane{i}_speed"])) for i in range(1, 5)]
            if any(not math.isfinite(value) or value < 0 for lane in values for value in lane):
                continue
            site_data[mile][time] = values
    return site_data, flagged


def interval(observations, start, end):
    minutes = []
    for time in range(start, end - 59, 60):
        rows = [observations.get(time), observations.get(time + 30)]
        if any(row is None for row in rows):
            minutes.append({"time_unix": time, "volume": None, "speed_mph": None})
            continue
        lanes = list(zip(*rows, strict=True))
        volumes = [sum(v for v, _ in lane) for lane in lanes]
        volume = sum(volumes)
        weighted_speed = sum(v * speed for lane in lanes for v, speed in lane)
        minutes.append({"time_unix": time, "volume": volume, "speed_mph": weighted_speed / volume if volume else None,
                        "volume_by_lane": volumes,
                        "speed_mph_by_lane": [sum(v * speed for v, speed in lane) / n if n else None
                                              for lane, n in zip(lanes, volumes, strict=True)]})
    return minutes


def summarize(minutes):
    covered = [row for row in minutes if row["volume"] is not None]
    volume = sum(row["volume"] for row in covered)
    speed = sum(row["volume"] * row["speed_mph"] for row in covered if row["speed_mph"] is not None)
    return {"expected_minutes": len(minutes), "observed_minutes": len(covered), "volume": volume,
            "volume_weighted_speed_mph": speed / volume if volume else None}


def recovery(minutes, threshold):
    for i in range(len(minutes) - 2):
        if all(row["speed_mph"] is not None and row["speed_mph"] >= threshold for row in minutes[i:i + 3]):
            return minutes[i]["time_unix"]
    return None


def nearby_events(directory, low_mile, high_mile):
    updates = defaultdict(list)
    for path in directory.glob("*.csv"):
        with path.open() as stream:
            for row in csv.DictReader(stream, delimiter=";"):
                if low_mile <= float(row["milemarker"]) <= high_mile:
                    updates[row["event_id"]].append(datetime.fromisoformat(row["event_update_time"]).timestamp())
    return [(event, min(times), max(times)) for event, times in updates.items()]


def lane_summary(minutes):
    result = []
    for lane in range(4):
        volume = sum(row["volume_by_lane"][lane] for row in minutes)
        weighted = sum(row["volume_by_lane"][lane] * row["speed_mph_by_lane"][lane]
                       for row in minutes if row["speed_mph_by_lane"][lane] is not None)
        result.append({"volume_per_minute": volume / len(minutes), "speed_mph": weighted / volume if volume else None})
    return result


def compare_reference_days(field, refs):
    reference = {}
    for metric in field:
        values = [row[metric] for row in refs if row[metric] is not None]
        reference[metric] = {"days": len(values), "median": median(values), "range": [min(values), max(values)]} if values else None
    return {"field": field, "control": reference}


def compare_lane_windows(data, periods, offsets):
    observed = {name: interval(data, start, end) for name, (start, end) in periods.items()}
    controls = [{name: interval(data, start + offset, end + offset)
                 for name, (start, end) in periods.items()} for offset in offsets]
    rows = []
    for minute in observed["after"]:
        offset = minute["time_unix"] - periods["after"][0]
        values = [control["after"][offset // 60]["speed_mph"] for control in controls]
        rows.append({**minute, "control_median_speed_mph": median(values) if values and None not in values else None})
    returned = None
    for i in range(len(rows) - 2):
        if all(row["speed_mph"] is not None and row["control_median_speed_mph"] is not None and
               row["speed_mph"] >= 0.9 * row["control_median_speed_mph"] for row in rows[i:i + 3]):
            returned = rows[i]["time_unix"]
            break
    by_period = {}
    for name, minutes in observed.items():
        if not minutes or any(row["volume"] is None for row in minutes):
            continue
        field = lane_summary(minutes)
        refs = [lane_summary(control[name]) for control in controls]
        actual = summarize(minutes)
        reference = [summarize(control[name]) for control in controls]
        station = compare_reference_days(
            {"volume_per_minute": actual["volume"] / len(minutes), "speed_mph": actual["volume_weighted_speed_mph"]},
            [{"volume_per_minute": row["volume"] / len(minutes), "speed_mph": row["volume_weighted_speed_mph"]} for row in reference])
        by_period[name] = {"minutes": len(minutes), "station": station,
                           "lanes": [{"lane": i + 1, **compare_reference_days(lane, [ref[i] for ref in refs])}
                                     for i, lane in enumerate(field)]}
    return {"by_period": by_period, "first_three_post_close_minutes_within_90pct_control_speed_unix": returned,
            "post_close_minutes": rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("detectors", type=Path)
    parser.add_argument("events", type=Path)
    parser.add_argument("event_id")
    parser.add_argument("--matched-days", action="store_true", help="Compare same-weekday windows from the October release")
    args = parser.parse_args()
    reported, closed, mile = read_event(args.events, args.event_id)
    # Exclude both minutes touched by the administrative transition from the interval averages.
    first_report_minute = math.floor(reported.timestamp() / 60) * 60
    first_event_minute = math.ceil(reported.timestamp() / 60) * 60
    last_event_boundary = math.floor(closed.timestamp() / 60) * 60
    first_closed_minute = math.ceil(closed.timestamp() / 60) * 60
    start = first_report_minute - 20 * 60
    end = first_closed_minute + 20 * 60
    days = [reported.replace(day=day) for day in range(1, monthrange(reported.year, reported.month)[1] + 1)
            if args.matched_days and (day - reported.day) % 7 == 0 and day != reported.day]
    offsets = {day.date().isoformat(): int((day - reported) / timedelta(seconds=1)) for day in days}
    data, flagged = read_observations(args.detectors, [(start, end)] +
                                     [(start + offset, end + offset) for offset in offsets.values()])
    present = [key for key, rows in data.items() if any(start <= time < end for time in rows)]
    upstream = min((key for key in present if key > mile), default=None)
    downstream = max((key for key in present if key < mile), default=None)
    if upstream is None or downstream is None:
        raise ValueError("The incident has no detector on one side in westbound coverage")
    stations = {}
    match_info = {}
    if args.matched_days:
        vicinity = (downstream - 1, upstream + 1)
        reports = nearby_events(args.events, *vicinity)
        accepted = []
        for day, offset in offsets.items():
            lo, hi = start + offset, end + offset
            if any(tick not in data[key] for key in (upstream, downstream) for tick in range(lo, hi, 30)):
                match_info[day] = "missing_detector_data"
            elif any(begin < hi and finish >= lo for _, begin, finish in reports):
                match_info[day] = "nearby_event_log"
            elif any(lo <= tick < hi for key, ticks in flagged.items()
                     if vicinity[0] <= key <= vicinity[1] for tick in ticks):
                match_info[day] = "nearby_dataset_label"
            else:
                match_info[day] = "included"
                accepted.append(offset)
        periods = {"before": (start, first_report_minute), "during": (first_event_minute, last_event_boundary),
                   "after": (first_closed_minute, end)}
    for role, key in [("upstream", upstream), ("downstream", downstream)]:
        before = interval(data[key], start, first_report_minute)
        during = interval(data[key], first_event_minute, last_event_boundary)
        after = interval(data[key], first_closed_minute, end)
        baseline = summarize(before)
        reference = baseline["volume_weighted_speed_mph"]
        threshold = reference * 0.9 if reference is not None and baseline["observed_minutes"] == len(before) else None
        returned = recovery(after, threshold) if threshold is not None else None
        stations[role] = {"milemarker": key, "before": baseline, "during": summarize(during), "after": summarize(after),
                          "recovery_proxy_speed_mph": threshold,
                          "first_three_minutes_after_close_above_proxy_unix": returned,
                          "seconds_after_report_closed": returned - closed.timestamp() if returned is not None else None}
        if args.matched_days:
            stations[role]["matched_days"] = compare_lane_windows(data[key], periods, accepted)
    print(json.dumps({"event_id": args.event_id, "event_milemarker": mile, "first_report": reported.isoformat(),
                      "administrative_close": closed.isoformat(), "lane_reopen_time": None,
                      **({"control_days": match_info} if args.matched_days else {}), "stations": stations}, indent=2))


if __name__ == "__main__":
    main()
