"""Clip: open a real place (London Bloomsbury, OpenStreetMap data), run it, and close a lane from one moment of the run."""
from common import HowTo


class RealPlace(HowTo):
    STEPS = [
        ("01-home", "從起始頁開始", "按「直接開啟世界地圖」，或在右邊搜尋城市、路口", [("point", "worldMap")]),
        ("04-world", "挑一個地點", "在左邊清單點「倫敦 Bloomsbury」", [("point", "place")]),
        ("05-sheet", "看說明，再開啟", "確認地點和可模擬範圍，按「開啟」", [("point", "open")]),
        ("06-preview", "預覽，再執行", "先看道路和路線；沒問題就按「執行場景」", [("point", "run")]),
        ("09-replay", "自動播放", "跑完會自動播放；拖時間軸可以回到任何一刻", [("box", "scrubber")]),
        ("09b-lane", "從這一刻封閉車道", "點一條車道，在卡片按「從這一刻封閉」", [("pointer", "pick"), ("point", "close")]),
        ("09c-closed", "接著模擬", "要經過封閉車道的車停在入口前等；可重新開放，或回到原本的重播", [("box", "card"), ("hold", 0.6)]),
    ]
