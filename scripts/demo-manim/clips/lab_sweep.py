"""Clip: the lab runs a parameter sweep and plots the results."""
from common import HowTo


class LabSweep(HowTo):
    BADGE_TOP = 530  # clear of the controls in the top-left corner
    STEPS = [
        ("25-lab-design", "設計實驗", "在「實驗」分頁選目標，勾「掃描」填幾個值，再選種子次數", [("box", "param")]),
        ("26-lab-running", "依序執行", "按「開始實驗」，每組用不同種子重複跑；結果面板會顯示進度和圖表", [("box", "results")]),
        ("27-lab-results", "看圖表", "完成後有每組的平均與區間；點一列可看每次執行", [("box", "chart")]),
    ]
