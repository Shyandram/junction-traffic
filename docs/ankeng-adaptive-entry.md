# 安坑排隊車輛的入場速度

SUMO 1.28.0 把請求速度與安全入場檢查分開。`departSpeed="max"` 可依前車、前方路段與控制條件降低入場速度，數字形式的 `departSpeed` 則有自己的插入規則。安坑既有的外部基準對每輛車傳入數字速度，下表以此作為獨立參考。 [SUMO 1.28.0 入場速度選項](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/MSLane.cpp#L576-L631) · [SUMO 入場檢查](https://sumo.dlr.de/docs/Simulation/VehicleInsertion.html) · [安坑外部基準](ankeng-capacity-comparison.md)

Junction 據此獨立實作 `closed_loop.admission: "adaptive-queued-v1"`。旅次通過原有入口排隊與車身間距檢查後，若曾等待且含正的入口速度，就以原始輸入為上限，依前方車身、匯流保護、當步控制、出口及入口當地抓地力求得可行速度。若最近限制前的可用距離為 `d`，則選擇滿足 `vΔt + v²/(2b) ≤ d` 的最大允許速度，其中 `b` 是當前抓地力下的煞車能力。讓行、交叉衝突、行人穿越及外部接收出口都預留煞停距離，因為優先車可能同一步進場，接收額度也可能在下個步長改變。輸入為零時保留零速入場。準時入場沿用既有處理。這估計的是模型邊界入場時的速度，逐分鐘測站資料沒有等候車的逐車軌跡可供驗證。

## 可重跑對照

以 2025 年 4 月 21 日安坑的 51 分鐘資料，扣除四分鐘暖機。兩組 Junction 固定相同的旅次、路線、測站、最小巡航速度 14 m/s、車種代理及 15 公尺末端匯流保護。SUMO 對照使用自己的入場檢查、Krauss 跟車與拉鍊式匯流。 [量測與保護線條件](ankeng-drop-hold.md)

| 指標 | Junction 原入場 | Junction 自適應入場 | SUMO 1.28.0 |
| --- | ---: | ---: | ---: |
| 等候後以非零速度入場（輛） | 0 | 537 | — |
| 截止完成旅次／仍在入口等候（輛） | 2,173／1,238 | 2,173／1,238 | — |
| 末端匯流車頭時距中位數（秒） | 4.40 | 4.40 | — |
| 匯流段流量 MAE（輛／分鐘） | 33.23 | 33.23 | 22.30 |
| 隧道流量 MAE（輛／分鐘） | 32.77 | 32.77 | 21.70 |
| 隧道平均流量（輛／分鐘，實測 76.72） | 43.96 | 43.96 | 55.36 |
| 匯流段／隧道車速 MAE（km/h） | 13.21／5.85 | 13.21／5.85 | 8.26／5.81 |

兩組各使用 3,961 筆請求及 47 個配對分鐘。兩組各掃描 30,600 步，在聯絡道接點和末端匯流的受檢區內未發現跨車道車身重疊。全廊檢查在匯流後內側兩車道仍各有四組重疊，兩組數量相同。新模式改變了等候車輛進入模擬範圍時的速度，兩站逐分鐘彙總、末端匯流服務和需求守恆結果一致。這次實驗保留為選項。

```powershell
node research/ankeng-vd-cli.mjs --compare-admission
node research/ankeng-vd-cli.mjs --compare-admission --export-holdout .\ankeng-adaptive --variant adaptive-entry-14
node research/corridor-cli.mjs .\ankeng-adaptive\manifest.json
```

兩個封裝場景的地圖與旅次檔均逐位元相同，均已由共用引擎讀取並離線重播至第 1,800 步。核心測試涵蓋固定入場位置、等候順序、封路、低抓地力、同一步出現的優先車輛、外部出口限流和序列化後繼續步進。

## LC2013 的策略換道

SUMO 的 LC2013 依照路徑後續可用車道、剩餘距離與近期車速判斷是否需要提早換道，再另外檢查目標車道前後車的安全間距。Junction 現有安坑場景把換道位置限制在固定的匯流接線。移植時，先建立有標線依據的可跨越區間和雙車道對應里程，依剩餘距離產生換道意圖，通過前後間距、煞車以及掃掠足跡檢查才執行。原有端點匯流處理抵達區間末端仍無安全空檔的車輛。 [LC2013 策略判斷](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/lcmodels/MSLCM_LC2013.cpp#L1180-L1272) · [SUMO 換道執行檢查](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/MSLaneChanger.cpp#L1047-L1089) · [Junction 車道分配設計](ankeng-lane-distribution-design.md)

運研所的 2019 年安坑空拍在加速車道前 200 公尺及末端前 100 公尺觀察到換道集中，可用分方向、每 50 公尺的換道次數檢查發生位置。2025 年逐分鐘斷面資料用於評估車道流量比例，同年的標線、可跨越範圍及換道頻率仍需要對應資料。 [運研所實地調查，第 4.3 節](https://www.iot.gov.tw/uploads/asset/data/661a1b4e367376304acd5b67/%E9%AB%98%E9%80%9F%E5%85%AC%E8%B7%AF%E5%8C%9D%E9%81%93%E5%8C%AF%E6%B5%81%E5%8D%80%E8%BB%8A%E6%B5%81%E7%89%B9%E6%80%A7%E4%B9%8B%E7%A0%94%E7%A9%B6.pdf#page=19)
