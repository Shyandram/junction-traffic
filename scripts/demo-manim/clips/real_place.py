"""Clip: open a real place (Oxford, OpenStreetMap data) and run it."""
from common import HowTo


class RealPlace(HowTo):
    STEPS = [
        ("01-home", "從起始頁開始", "按「直接開啟世界地圖」，或在右邊搜尋城市、路口", [("box", "search"), ("point", "worldMap")]),
        ("04-world", "挑一個地點", "在左邊清單點「牛津 The Plain 圓環」", [("point", "firstPlace")]),
        ("05-sheet", "看說明，再開啟", "確認地點和可模擬範圍，按「開啟」", [("box", "sheet"), ("point", "open")]),
        ("06-preview", "預覽，再執行", "先看道路和路線；沒問題就按「執行場景」", [("box", "next"), ("point", "run")]),
        ("09-replay", "自動播放", "跑完會自動播放；拖時間軸可以回到任何一刻", [("box", "scrubber"), ("box", "play")]),
    ]
