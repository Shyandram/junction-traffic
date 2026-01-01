import importlib.util
from pathlib import Path
import unittest
from xml.etree import ElementTree as ET


spec = importlib.util.spec_from_file_location("a05_sumo_crosswalk", Path(__file__).with_name("engine-field-a05-sumo-crosswalk.py"))
crossing = importlib.util.module_from_spec(spec)
spec.loader.exec_module(crossing)


class CompiledCrossingTest(unittest.TestCase):
    def verify(self, internal):
        network = ET.fromstring(f"""
            <net>
              <edge id="cross0a"><lane id="cross0a_0" shape="0,0 2,0"/></edge>
              <edge id="internal"><lane id="internal_0" shape="{internal}"/></edge>
              <edge id="cross0b"><lane id="cross0b_0" shape="4,2 5,2"/></edge>
              <connection from="cross0a" to="cross0b" via="internal_0"/>
            </net>
        """)
        crossing.verify_crossing_centerlines(
            network, {"cross0": ("cross0a", "cross0b")},
            {"cross0": [(0, 0), (3, 0), (4, 2), (5, 2)]})

    def test_junction_trimming_preserves_a_measured_corner_in_the_internal_link(self):
        self.verify("2,0 3,0 4,2")

    def test_compiler_cannot_smooth_away_a_measured_corner(self):
        with self.assertRaisesRegex(ValueError, "changed measured crossing centerline"):
            self.verify("2,0 4,2")

    def test_compiler_cannot_offset_the_internal_lane(self):
        with self.assertRaisesRegex(ValueError, "disconnected measured crossing path"):
            self.verify("2,0.5 3,0.5 4,2.5")


class OccupancyAttributionTest(unittest.TestCase):
    def test_equal_shared_counts_can_refer_to_different_observation_ticks(self):
        field = ({1, 5}, {"p": {1, 2}}, {"through": {1, 5}})
        model = ({3, 5}, {"p": {2, 3}}, {"right": {3, 5}})
        result = crossing.occupancy_attribution(field, model, 0.1, {"p"})
        self.assertEqual(result["field"]["shared_frames"], 1)
        self.assertEqual(result["model"], {"shared_frames": 1, "matching_field_frames": 0,
                                          "extra_frames": 1, "missing_frames": 1})
        self.assertEqual(result["only_model_pedestrians"]["shared_frames"], 0)
        self.assertEqual(result["only_model_vehicles"]["shared_frames"], 0)
        self.assertEqual(result["by_movement"]["right"]["model_shared_frames"], 1)
        self.assertAlmostEqual(result["pedestrian_entry_mae_s"], 0.1)


if __name__ == "__main__":
    unittest.main()
