"""Clip: replay, inspector and camera views."""
from common import HowTo


class ReplayInspector(HowTo):
    STEPS = [
        ("09-replay", "播放與時間軸", "空白鍵播放或暫停；拖時間軸回到任何一刻；倍速在左下", [("box", "scrubber"), ("box", "rate")]),
        ("10-inspector", "點一台車", "點畫面中的車，右側「檢查器」顯示它的速度、位置和狀態", [("pointer", "pick"), ("box", "selected")]),
        ("11-camera-follow", "切換視角：跟隨", "「跟隨」會跟著選取的車", [("point", "button")]),
        ("11-camera-top", "切換視角：俯視", "「俯視」從上往下看全場", [("point", "button")]),
        ("11-camera-ego", "切換視角：第一人稱", "「第一人稱」坐在車裡看", [("point", "button")]),
        ("12-timeline", "事件標記", "時間軸上的小菱形是碰撞、閃車等事件，點一下就跳過去", [("box", "markers")]),
        ("13-sidebar-closed", "要大一點的畫面", "按「場景與設定」或「檢查器」可以收合側欄，會被記住", [("point", "open")]),
    ]
