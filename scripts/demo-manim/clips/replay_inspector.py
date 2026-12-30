"""Clip: replay, the floating card of a vehicle and of a junction, and camera views."""
from common import HowTo


class ReplayInspector(HowTo):
    STEPS = [
        ("09r-replay", "播放與時間軸", "空白鍵播放或暫停；拖時間軸回到任何一刻", [("box", "scrubber"), ("box", "rate")]),
        ("10-inspector", "點一台車", "點畫面中的車，小卡片顯示它的速度、位置和狀態", [("pointer", "pick"), ("box", "selected")]),
        ("11-camera-follow", "切換視角：跟隨", "「跟隨」會跟著選取的車", [("point", "button")]),
        ("11-camera-top", "切換視角：俯視", "「俯視」從上往下看全場", [("point", "button")]),
        ("13-junction", "看路口", "點路口或停止線，卡片顯示號誌和控制方式", [("box", "card"), ("hold", 0.6)]),
    ]
