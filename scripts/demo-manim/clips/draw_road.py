"""Clip: draw a crossing in the builder and simulate it."""
from common import HowTo


class DrawRoad(HowTo):
    BADGE_TOP = 170  # clear of the controls in the top-left corner
    STEPS = [
        ("20-builder-empty", "從空白畫布開始", "上方是工具：畫路、路口、入口。先選「畫路」", [("box", "draw"), ("point", "draw")]),
        ("21-builder-road", "畫路", "點擊加點，雙擊結束；靠近路邊會自動接成路口", []),
        ("22-builder-junction", "設定路口", "選「路口」再點路口，右邊把「路口管制」改成「號誌」", [("box", "junction")]),
        ("23-builder-ready", "放入口，再模擬", "用「入口」標出車從哪裡進來；檢查通過後按「模擬」", [("box", "entry"), ("point", "simulate")]),
        ("24-builder-replay", "回到 3D 看結果", "模擬完成會自動播放；「畫路」裡的「回到編輯」可繼續修改", [("box", "back")]),
    ]
