# 將 SUMO Krauss 的前車煞車模型用於 Junction

SUMO 1.28.0 的 Krauss 跟車先估算前車立刻煞車後在離散時間步內還能行進的距離，再用「淨車距加上這段距離」求後車安全速度上限。後車需先預留車頭時距的行駛距離，再預留逐步減速的煞車距離。SUMO 還會處理緊急減速度、駕駛反應更新和隨機減速。 [Krauß 論文](https://sumo.dlr.de/pdf/KraussDiss.pdf) · [SUMO 1.28.0 跟車流程](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/cfmodels/MSCFModel_Krauss.cpp#L116-L163) · [SUMO 離散安全車速](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/cfmodels/MSCFModel.cpp#L789-L810)

Junction 依照煞停距離重新推導分段反解，提供確定性的 `closed_loop.following: "leader-braking-v1"`。`g` 為扣除最小間距後的淨車距，`B` 為以每步減速後的速度累加的煞車距離。後車速度 `u` 滿足 `τu + B(u, b後車) ≤ g + B(v前車, max(b前車, b後車))`。安坑每步 0.1 秒，車頭時距 `τ` 為 1 秒。模式使用每步開始時已有的前車狀態。紅燈、封路、合流保護及無以前車狀態解釋的掃掠空間，維持靜態停止約束。間距不足時仍受同一步位移上限約束。 [Junction 跟車實作](../research/corridor-leader-braking.mjs) · [Junction 共用運動核心](../research/corridor-world.mjs)

場景可用 `closed_loop.leader_headway_s` 設定式中的 `τ`，數值須有限且至少為一個模擬步，限 `leader-braking-v1` 使用。省略時取 1 秒與模擬步長中較大的值。場景套件會保留該值，停線、車身淨距及位移上限仍按核心規則檢查。這是安全速度公式的時間預留量。若需比較與實測的反應時序，可用 AMIT-SI 的半秒稽核。 [桃園實測比較](amit-calibration.md#跟車時間距試驗)

在前後車同速 14 m/s、減速能力相同的理論條件下，新跟車上限對應 14 公尺淨車距，原停止模型約需 25.9 公尺。低速時關係可能反轉。在 4 m/s 時，新模型預留 4 公尺，原模型約為 2.4 公尺。安坑有低速匝道排隊，因此需要同場比較通過量，也要檢查各合流處車頭時距。

SUMO 的匯流另用兩側預估抵達時間選擇讓行，提早控制後車的抵達速度，並受可煞停條件限制。跟車實驗固定匯流規則。預測式匯流另外以相同路網、旅次、測站與足跡條件比較。 [安坑預測式匯流](ankeng-predictive-zipper.md) · [SUMO 1.28.0 拉鍊式匯流](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/MSLink.cpp#L2104-L2250)

## 安坑配對結果

對照使用安坑 2025 年 4 月 14 日資料，暖機四分鐘。兩組的 3,855 筆旅次、入口實測速度、最低期望車速（14 m/s）、幾何與單車匯流保護相同，完整需求雜湊一致。兩站各有 47 個配對分鐘。SUMO 同場結果採用自己的跟車參數、進場條件和匯流策略，作為獨立參考。 [外部基準條件](ankeng-capacity-comparison.md)

| 指標 | Junction 原跟車 | Junction 前車煞停 | SUMO Krauss |
| --- | ---: | ---: | ---: |
| 匯流段流量平均絕對誤差（輛／分鐘） | 33.49 | 33.49 | 22.02 |
| 隧道流量平均絕對誤差（輛／分鐘） | 31.89 | 31.89 | 20.30 |
| 匯流段車速平均絕對誤差（km/h） | 15.95 | 16.55 | 10.31 |
| 隧道車速平均絕對誤差（km/h） | 9.24 | 9.13 | 8.39 |

新模式在兩站的流量誤差維持原值，入口待入場由 1,140 增為 1,172 輛。兩組各完成 2,157 筆旅次。四變三車道處各記錄 641 輛進入合流後車道，車頭時距中位數均為 4.4 秒。兩組各抽樣 30,600 幀，聯絡道接入點 50 公尺內均未檢出聯絡道與主線車輛重疊。這次數據支持把末端匯流控制及固定車道分配作為後續檢驗對象。前車煞停模式保留為場景選項。 [固定車道分配的實測限制](ankeng-capacity-comparison.md#限制定位)

## 離線重跑

```powershell
node research/ankeng-vd-cli.mjs --compare-following
node research/ankeng-vd-cli.mjs --compare-following --export-holdout .\ankeng-following --variant moving-leader-14
node research/corridor-cli.mjs .\ankeng-following\manifest.json
```

完整 306 項測試通過。測試涵蓋離散反解、穩定車距、紅燈約束與可重現性。另驗證匯出場景可由共用核心讀取並重播至第 1,200 步。
