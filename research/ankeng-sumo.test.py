import importlib.util
from collections import defaultdict
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from xml.etree import ElementTree as ET


spec = importlib.util.spec_from_file_location("ankeng_sumo", Path(__file__).with_name("ankeng-sumo.py"))
ankeng_sumo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ankeng_sumo)


class DemandTest(unittest.TestCase):
    def test_vehicles_keep_their_dimensions_class_and_requested_state(self):
        with TemporaryDirectory() as folder:
            directory = Path(folder)
            arrivals = [
                {"id": kind, "tick": i + 1, "type": kind, "start_lane_id": "in", "end_lane_id": "out",
                 "desired_mps": 14, "entry_speed_mps": 5, "vd_origin": {"detector_id": "mainline-inlet"},
                 **({"entry_front_s_m": 19} if kind == "articulated_vehicle" else {})}
                for i, kind in enumerate(("car", "heavy_vehicle", "articulated_vehicle"))
            ]
            ankeng_sumo.write_demand(directory, arrivals, {"in": "out"}, 600)
            root = ET.parse(directory / "demand.rou.xml").getroot()
            types = {row.get("id"): row.attrib for row in root.findall("vType")}
            expected = [("passenger", "4.63", "1.78", "4.63"), ("truck", "11.105", "2.5", "11.105"),
                        ("trailer", "16.5", "2.55", "19")]
            for index, (row, (expected_class, length, width, position)) in enumerate(
                zip(root.findall("vehicle"), expected, strict=True), start=1
            ):
                vehicle_type = types[row.get("type")]
                self.assertEqual(vehicle_type["vClass"], expected_class)
                self.assertEqual(vehicle_type["length"], length)
                self.assertEqual(vehicle_type["width"], width)
                self.assertEqual(vehicle_type["maxSpeed"], "14")
                self.assertEqual(row.get("depart"), f"0.{index}")
                self.assertEqual(row.get("departPos"), position)
                self.assertEqual(row.get("departSpeed"), "5")
            ankeng_sumo.write_demand(directory, arrivals, {"in": "out"}, 600, adaptive_entry_speed=True)
            for baseline, adaptive in zip(root.findall("vehicle"),
                                          ET.parse(directory / "demand.rou.xml").getroot().findall("vehicle"), strict=True):
                self.assertEqual(adaptive.attrib, {**baseline.attrib, "departSpeed": "max"})

    def test_vtype_overrides_reach_only_the_named_classes_and_default_to_nothing(self):
        arrivals = [
            {"id": kind, "tick": i + 1, "type": kind, "start_lane_id": "in", "end_lane_id": "out",
             "desired_mps": 14, "entry_speed_mps": 5, "vd_origin": {"detector_id": "mainline-inlet"}}
            for i, kind in enumerate(("car", "heavy_vehicle"))
        ]
        with TemporaryDirectory() as folder:
            directory = Path(folder)
            ankeng_sumo.write_demand(directory, arrivals, {"in": "out"}, 600)
            plain = (directory / "demand.rou.xml").read_bytes()
            ankeng_sumo.write_demand(directory, arrivals, {"in": "out"}, 600, vtype_overrides={})
            self.assertEqual((directory / "demand.rou.xml").read_bytes(), plain)
            ankeng_sumo.write_demand(directory, arrivals, {"in": "out"}, 600,
                                     vtype_overrides={"all": {"jmStoplineGap": "0"}, "car": {"tau": "1.25", "minGap": "2"}})
            types = {row.get("vClass"): row.attrib for row in ET.parse(directory / "demand.rou.xml").getroot().findall("vType")}
            self.assertEqual((types["passenger"]["tau"], types["passenger"]["minGap"], types["passenger"]["jmStoplineGap"]), ("1.25", "2", "0"))
            self.assertNotIn("tau", types["truck"])
            self.assertEqual(types["truck"]["jmStoplineGap"], "0")
            self.assertEqual(types["passenger"]["length"], "4.63")
        for bad in ({"motorcycle": {"tau": "1"}}, {"car": {"maxSpeed": "50"}}, {"car": {"tau": 1.0}}, ["car"]):
            with self.assertRaises(ValueError):
                ankeng_sumo.checked_vtype_overrides(bad)

    def test_depart_pos_is_exact_for_sumos_insertion_check(self):
        # Ruling T12-b: SUMO 1.28.0 recomputes a vehicle's front as (pos - length) + length, so a departPos whose round trip
        # loses an ulp hides a co-located vehicle from the insertion check. Reference values from research/amit-sumo.mjs
        # sumoDepartPos (String() of its result).
        for position, lengths, expected in [(12.63, [4.63], "12.629999999999999"), (12.6301, [4.63], "12.630099999999999"),
                                            (12.999990000778007, [4.63], "12.999990000778006"),
                                            (16.5, [4.63, 11.105, 16.5], "16.5"), (19, [16.5], "19"), (4.63, [4.63], "4.63")]:
            self.assertEqual(repr(float(ankeng_sumo.sumo_depart_pos(position, lengths))), repr(float(expected)))
        for bad in [(0, [4.63]), (float("nan"), [4.63]), (12, []), (12, [0])]:
            with self.assertRaisesRegex(ValueError, "departPos"):
                ankeng_sumo.sumo_depart_pos(*bad)
        with TemporaryDirectory() as folder:
            directory = Path(folder)
            # The handoff (research/ankeng-sumo-handoff.mjs) can set any entry_front_s_m; 12.63 m written as "12.63"
            # parses to a car position whose round trip at 4.63 m loses an ulp.
            arrivals = [{"id": f"c{i}", "tick": 1, "type": "car", "start_lane_id": "in", "end_lane_id": "out",
                         "desired_mps": 14, "entry_speed_mps": 0, "vd_origin": {"detector_id": "mainline-inlet"},
                         "entry_front_s_m": front} for i, front in enumerate((12.63, 13.25, 4.63))]
            ankeng_sumo.write_demand(directory, arrivals, {"in": "out"}, 600)
            written = [row.get("departPos") for row in ET.parse(directory / "demand.rou.xml").getroot().findall("vehicle")]
            self.assertEqual(written, ["12.629999999999999", "13.25", "4.63"])
            for text in written:
                p = float(text)
                self.assertGreaterEqual((p - 4.63) + 4.63, p)

    def test_merge_section_source_is_scoped_to_the_cut_study(self):
        with TemporaryDirectory() as folder:
            directory = Path(folder)
            arrivals = [{"id": "cut", "tick": 1, "type": "car", "start_lane_id": "in", "end_lane_id": "out",
                         "desired_mps": 14, "entry_speed_mps": 5, "vd_origin": {"detector_id": "merge-section"}}]
            with self.assertRaisesRegex(ValueError, "Unknown demand source"):
                ankeng_sumo.write_demand(directory, arrivals, {"in": "out"}, 600)
            origins = ankeng_sumo.write_demand(directory, arrivals, {"in": "out"}, 600,
                                               demand_sources=("merge-section",))
            self.assertEqual(origins, {"v0": ("merge-section", "in")})

    def test_tunnel_cap_applies_only_to_selected_lanes_and_never_raises_the_limit(self):
        with TemporaryDirectory() as folder:
            directory = Path(folder)
            lanes = {
                "upstream": {"centerline_m": [[0, 0, 0], [10, 0, 0]], "width_m": 3.5, "successors": ["tunnel"]},
                "tunnel": {"centerline_m": [[10, 0, 0], [20, 0, 0]], "width_m": 3.5, "successors": []},
                "slow-tunnel": {"centerline_m": [[10, 4, 0], [20, 4, 0]], "width_m": 3.5, "successors": [],
                                "speed_limit_mps": 11},
            }
            ankeng_sumo.plain_network(directory, lanes, 25, {"car"},
                                      tunnel_lanes={"tunnel", "slow-tunnel"}, tunnel_speed_cap=12.5)
            edges = ET.parse(directory / "network.edg.xml").getroot()
            self.assertEqual({edge.get("id"): edge.get("speed") for edge in edges},
                             {"upstream": "25", "tunnel": "12.5", "slow-tunnel": "11"})

    def test_handoff_station_uses_three_dimensional_lane_distance(self):
        points = [(0, 0, 0), (0, 0, 0), (12, 0, 5), (22, 0, 5)]
        self.assertEqual(ankeng_sumo.point_at_station(points, 15), (14, 0, 5))
        with self.assertRaisesRegex(ValueError, "beyond"):
            ankeng_sumo.point_at_station(points, 24)

    def test_handoff_records_do_not_change_outcome_scope(self):
        with TemporaryDirectory() as folder:
            directory = Path(folder)
            (directory / "crossings.xml").write_text(
                '<events><instantOut id="merge" time="2" state="enter" speed="10" vehID="v0"/>'
                '<instantOut id="handoff" time="3" state="enter" speed="20" vehID="v0"/></events>',
                encoding="utf-8",
            )
            detectors = {"merge": {"detector_id": "merge-section"},
                         "handoff": {"detector_id": ankeng_sumo.POST_DROP}}
            window = {"first_label_utc": "2025-04-27T23:44:00Z", "minutes": 1, "start_minute_index": 7}
            outcomes = ankeng_sumo.outcome_series(directory, detectors, 60, window, 0)
            handoff = ankeng_sumo.outcome_series(directory, detectors, 60, window, 0, (ankeng_sumo.POST_DROP,))
            self.assertEqual([row["detector_id"] for row in outcomes], list(ankeng_sumo.OUTCOMES))
            self.assertEqual([row["simulated"]["volume"] for row in outcomes], [1, 0])
            self.assertEqual(handoff[0]["simulated"], {"volume": 1, "speed_kph": 72})
            two_minutes = {**window, "minutes": 2}
            passages = defaultdict(set)
            scored = ankeng_sumo.outcome_series(directory, detectors, 120, two_minutes, 1, passages=passages)
            self.assertEqual([row["simulated"]["volume"] for row in scored], [0, 0])
            self.assertEqual(dict(passages), {"merge-section": {"v0"}})


if __name__ == "__main__":
    unittest.main()
