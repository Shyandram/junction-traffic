"""Export minute-resolved observations around selected WITS I-5 collisions."""

import argparse
from collections import defaultdict
import csv
from datetime import date, datetime, time, timedelta
from io import TextIOWrapper
import json
from pathlib import Path
from statistics import mean
from subprocess import PIPE, Popen
from zipfile import ZipFile
from zoneinfo import ZoneInfo


# Nearby bracketing mainline cabinets in the released inventory.
CASES = {
    "175376": ("005es16640", "005es16583"),
    "175830": ("005es16640", "005es16704"),
    "175848": ("005es16802", "005es16831"),
}
ZONE = ZoneInfo("America/Los_Angeles")
INCIDENT_ARCHIVE = "Seattle_Incidents.zip"
INCIDENT_MEMBER = "WARoadIncidents/WitsIncidents.csv"
SCANS_PER_SAMPLE = 60 * 20
ROANOKE_RAMPS = {
    "roanoke_onramp_candidate": 1183,
    "upstream_exit_1": 1184,
    "upstream_exit_2": 1185,
    "downstream_onramp_candidate": 1204,
}


def rows(archive, member):
    with archive.open(member) as raw, TextIOWrapper(raw, encoding="cp1252") as stream:
        yield from csv.DictReader(stream)


def read_incident(directory, incident_id):
    with ZipFile(directory / INCIDENT_ARCHIVE) as archive:
        incident, = (row for row in rows(archive, INCIDENT_MEMBER)
                     if row["IncidentId"] == incident_id)
    if incident["StateRouteId"] != "005" or incident["Blocking"] != "Blocking":
        raise ValueError(f"Expected a blocking I-5 event for {incident_id}")
    day = date.fromisoformat(incident["Date"])
    timestamps = {name: datetime.combine(day, time.fromisoformat(incident[field]), ZONE)
                  for name, field in (("reported", "NotifiedTime"), ("response_arrived", "ArriveTime"),
                                      ("all_lanes_open", "AllLanesOpenTime"), ("scene_clear", "ClearTime"))}
    if list(timestamps.values()) != sorted(timestamps.values()):
        raise ValueError("Incident timestamps are out of order")
    return incident, timestamps


def read_stations(directory, incident_id, incident):
    cabinets = dict(zip(("upstream", "downstream"), CASES[incident_id]))
    direction = incident["Direction"][0]
    incident_mile = float(incident["Milepost"])
    with ZipFile(directory / "CabinetsInfo_and_LoopsInfo.zip") as archive:
        locations = {row["WSDOTCAB"]: row for row in rows(archive, "CabinetsInfo.csv")}
        lanes = defaultdict(dict)
        for row in rows(archive, "LoopsInfo.csv"):
            if (row["WSDOTCAB"] in cabinets.values() and row["DIRECTION"] == direction
                    and row["Type"].strip() == row["LOOPTYPE"].strip() == "main"):
                station = lanes[row["WSDOTCAB"]]
                lane = int(row["LANE"])
                if lane in station:
                    raise ValueError(f"Duplicate {row['WSDOTCAB']} lane {lane}")
                station[lane] = {"loop_id": int(row["LOOPID"]), "hov": row["isHOV"] == "1"}
    stations = {role: {"cabinet": cabinet, "milepost": float(locations[cabinet]["MILEPOST"]),
                       "lane_loops": dict(sorted(lanes[cabinet].items()))}
                for role, cabinet in cabinets.items()}
    mileposts = [stations["upstream"]["milepost"], incident_mile, stations["downstream"]["milepost"]]
    if direction == "S":
        mileposts.reverse()
    if not all(station["lane_loops"] for station in stations.values()) or not mileposts[0] < mileposts[1] < mileposts[2]:
        raise ValueError("Invalid bracketing detector inventory")
    return stations


def observe(archive_path, loop_ids, start, end):
    if start.date() != end.date() or start.second or end.second:
        raise ValueError("This observation window must use whole minutes on one local date")
    # Stream the archived daily file and only parse rows for the selected loops and time window.
    result = {}
    day = start.strftime("%Y%m%d").encode()
    lo, hi = (value.strftime("%H%M%S").encode() for value in (start, end))
    ids = {str(loop).encode() for loop in loop_ids}
    # The publisher uses Deflate64 for the detector archive.
    command = ["unzip", "-p", str(archive_path.resolve()), f"WSDOT_20Sec-{start.date()}.csv"]
    with Popen(command, stdout=PIPE) as process:
        stream = process.stdout
        if stream.readline().strip() != b"LOOPID,HHMMSS,YYYYMMDD,has_data,scan_count,flag,volume":
            raise ValueError("Unexpected loop file schema")
        for line in stream:
            loop, _, rest = line.partition(b",")
            if loop not in ids:
                continue
            stamp, observed_day, present, scans, flag, volume = rest.strip().split(b",")
            if not lo <= stamp < hi:
                continue
            key = (int(loop), stamp)
            if observed_day != day or key in result:
                raise ValueError("Wrong date or duplicate sample in loop file")
            if present == b"1" and flag == b"0" and 0 <= int(scans) <= SCANS_PER_SAMPLE and int(volume) >= 0:
                result[key] = (int(volume), int(scans))
            else:
                result[key] = None
        if process.wait():
            raise ValueError(f"Cannot read the daily detector file for {start.date()}")
    return result


def minute_rows(station, observations, start, count):
    for offset in range(count):
        minute = start + timedelta(minutes=offset)
        stamps = [(minute + timedelta(seconds=seconds)).strftime("%H%M%S").encode()
                  for seconds in (0, 20, 40)]
        by_lane = {}
        for lane, detector in station["lane_loops"].items():
            loop = detector["loop_id"]
            values = [observations.get((loop, stamp)) for stamp in stamps]
            valid = [value for value in values if value is not None]
            by_lane[lane] = {"valid_samples": len(valid), "volume": None, "occupancy_pct": None}
            if len(valid) == len(stamps):
                volumes, scans = zip(*valid)
                by_lane[lane].update(volume=sum(volumes), occupancy_pct=100 * sum(scans) / (SCANS_PER_SAMPLE * len(stamps)))
        volumes = [lane["volume"] for lane in by_lane.values()]
        occupancy = [lane["occupancy_pct"] for lane in by_lane.values()]
        yield {"start": minute.isoformat(), "lanes": by_lane,
               "volume": sum(volumes) if None not in volumes else None,
               "mean_lane_occupancy_pct": sum(occupancy) / len(occupancy) if None not in occupancy else None}


def station_minutes(detector_zip, stations, start, end):
    loop_ids = {row["loop_id"] for station in stations.values() for row in station["lane_loops"].values()}
    observations = observe(detector_zip, loop_ids, start, end)
    count = (end - start) // timedelta(minutes=1)
    return {role: {**station, "minutes": list(minute_rows(station, observations, start, count))}
            for role, station in stations.items()}


def nearby_incidents(directory, incident, stations, start, end):
    low, high = sorted(stations[role]["milepost"] for role in ("upstream", "downstream"))
    nearby = []
    with ZipFile(directory / INCIDENT_ARCHIVE) as archive:
        for row in rows(archive, INCIDENT_MEMBER):
            if (row["Date"] != start.date().isoformat()
                    or row["Direction"] != incident["Direction"] or row["StateRouteId"] != "005"
                    or not low - 1 <= float(row["Milepost"]) <= high + 1):
                continue
            begin = time.fromisoformat(row["NotifiedTime"])
            finish = time.fromisoformat(row["ClearTime"]) if row["ClearTime"] else None
            if begin < end.time() and (finish is None or finish < begin or finish >= start.time()):
                nearby.append(row["IncidentId"])
    return sorted(nearby)


def matched_summary(event_minutes, control_minutes, times):
    boundaries = [times[name].isoformat() for name in ("reported", "all_lanes_open")]
    names = ("before_report", "report_to_open", "after_open")
    pairs_by_period = {name: [] for name in names}
    for event, control in zip(event_minutes, control_minutes, strict=True):
        if event["start"][11:] != control["start"][11:]:
            raise ValueError("Mismatched time of day in control minutes")
        period = sum(event["start"] >= boundary for boundary in boundaries)
        pairs_by_period[names[period]].append((event, control))
    summary = {}
    for name, pairs in pairs_by_period.items():
        valid = [(a, b) for a, b in pairs if a["volume"] is not None and b["volume"] is not None]
        result = {"paired_minutes": len(valid), "expected_minutes": len(pairs)}
        for i, label in enumerate(("event", "control")):
            result[label] = {key: mean(pair[i][key] for pair in valid) if valid else None
                             for key in ("volume", "mean_lane_occupancy_pct")}
        summary[name] = result
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("detector_zip", type=Path)
    parser.add_argument("incident_id", choices=CASES)
    parser.add_argument("--prior-week-zip", type=Path, help="Detector archive containing the preceding same weekday")
    args = parser.parse_args()
    incident, times = read_incident(args.directory, args.incident_id)
    stations = read_stations(args.directory, args.incident_id, incident)
    if args.incident_id == "175848":
        stations.update({role: {"cabinet": ("005es16831" if loop == 1204 else "005es16802"),
                                "lane_loops": {1: {"loop_id": loop, "hov": False}}}
                         for role, loop in ROANOKE_RAMPS.items()})
    start = times["reported"] - timedelta(minutes=20)
    end = times["all_lanes_open"] + timedelta(minutes=20)
    report = {"incident_id": args.incident_id, "road": "I-5", "direction": incident["Direction"].lower(),
              "milepost": float(incident["Milepost"]), "reported_closure": incident["PrimaryLaneClosureType"],
              "secondary_reported_closure": incident["SecondaryLaneClosureType"] or None, "actual_lane_block_start": None,
              **{name: value.isoformat() for name, value in times.items()},
              "stations": station_minutes(args.detector_zip, stations, start, end)}
    if args.prior_week_zip:
        control_start, control_end = start - timedelta(days=7), end - timedelta(days=7)
        nearby = nearby_incidents(args.directory, incident, stations, control_start, control_end)
        report["prior_week"] = {"start": control_start.isoformat(), "end": control_end.isoformat(),
                                "nearby_reported_incidents": nearby,
                                "stations": None if nearby else station_minutes(
                                    args.prior_week_zip, stations, control_start, control_end)}
        if not nearby:
            control_stations = report["prior_week"]["stations"]
            for role, station in report["stations"].items():
                station["matched_summary"] = matched_summary(station["minutes"], control_stations[role]["minutes"], times)
    print(json.dumps(report, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
