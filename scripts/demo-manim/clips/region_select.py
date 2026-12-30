"""Clip: frame a region on the OpenStreetMap map and simulate it."""
from common import HowTo


class RegionSelect(HowTo):
    BADGE_TOP = 150  # clear of the controls in the top-left corner
    STEPS = [
        ("14-region-empty", "找到街區", "搜尋地點，或拖曳、縮放地圖，找到要模擬的街區", [("box", "search")]),
        ("15-region-results", "點一筆結果", "點搜尋結果，地圖會移過去", [("box", "results")]),
        ("16-region-box", "框出範圍", "按「框選」，在地圖上拖曳畫框；寬高要在 3 公里內", [("box", "traffic"), ("hold", 0.4)]),
        ("18-region-preview", "預覽路網", "先按「預覽路網」檢查道路；要改車流量就展開「交通設定」", [("point", "start")]),
        ("19-region-replay", "自動播放", "按「開始模擬」，跑完自動播放重播", []),
    ]
