"""Clip: change the traffic of a map scene (flow and motorcycle share) before running it."""
from common import HowTo


class CustomTraffic(HowTo):
    STEPS = [
        ("06b-preview", "預覽畫面", "真實地點的車流在執行前設定：按「調整車流與設定」", [("point", "adjust")]),
        ("07-traffic-form", "填車流", "填「每小時抵達車輛」和「機車比例」；留空就照「車流量」的預設", [("box", "flow"), ("box", "motorcycle")]),
        ("07b-traffic-ready", "更新預覽，再執行", "按「預覽場景」更新，再按「執行場景」", [("point", "run")]),
        ("08-custom-replay", "看結果", "重播是錄好的結果；要換車流就回來重新設定、重新執行", [("box", "time")]),
    ]
