# 安坑四變三車道的匯流保護線

前兩次安坑實驗分別改動跟車或放行順序，末端匯流的車頭時距中位數均為 4.4 秒。本次單獨測試控制保護區開始位置的上游保護距離，兩組均用單車占用、原跟車及 14 m/s 最低期望車速。 [跟車對照](ankeng-moving-leader.md) · [預測匯流對照](ankeng-predictive-zipper.md)

## 幾何選擇

取 Junction 內部的小客車模型（長 4.5、寬 1.85 公尺），將矩形邊界向外擴 0.125 公尺。車身沿每條直線段平移形成一個有向矩形，再檢查兩股車流的掃掠矩形是否相交。兩股輪流檢查，一側車頭保持在保護線之前，另一側可沿整條進入及匯出路徑行進。另測試先行車車尾已通過出口 4 公尺時與接續進車的間距。6、7 及 8 公尺因兩股都有重疊而排除，9 公尺是通過的最小整公尺值。選擇規則與幾何結果均在使用 4 月 21 日提取的流量及車速評分之前確定。 [幾何檢查實作](../research/ankeng-drop-hold.mjs)

這是模型中心線和設定車身的平面檢查。大型車在現有模型仍用小客車尺寸代理，實地標線、車身姿態及測繪誤差需要另外驗證。Junction 的 0.1 秒實跑檢查分別計數末端合流和上游聯絡道接入點 50 公尺內的跨車道車身重疊。

## 獨立日配對

資料採 2025 年 4 月 21 日臺灣時間 07:44–08:34 的 51 個分鐘標籤。六條入口車道連續有資料，扣四分鐘暖機後，兩站各有 47 個配對分鐘。兩組的旅次、路徑、實測初速、車種、測站幾何及其餘匯流區保持一致，僅將四變三處的上游保護距離由 15 改為 9 公尺。SUMO 1.28.0 的 Krauss 跟車作為外部參考，使用同日相同需求及測站，並由 SUMO 自身的網路規則處理匯流。 [4 月 21 日資料來源及原始雜湊](../research/fixtures/ankeng-vd-holdout-20250421/sources.json)

| 模型 | 匯流段平均流量（輛／分鐘） | 隧道平均流量（輛／分鐘） | 匯流段流量 MAE | 隧道流量 MAE |
| --- | ---: | ---: | ---: | ---: |
| 實測 | 77.09 | 76.72 | — | — |
| Junction，15 公尺 | 43.85 | 43.96 | 33.23 | 32.77 |
| Junction，9 公尺 | 46.04 | 46.13 | 31.04 | 30.60 |
| SUMO Krauss | 55.00 | 55.36 | 22.30 | 21.70 |

9 公尺設定使匯流車頭時距中位數由 4.4 降為 3.8 秒，末端匯流通過量由 641 增為 742 輛，停等由 3,268.7 降為 2,854.5 車秒。3,961 筆需求全部守恆，截止完成數由 2,173 增至 2,280，待入場車數由 1,238 降到 1,171。隧道平均流量增加約 4.9%，仍少於實測約 40%。

匯流段車速 MAE 由 13.21 變為 13.19 km/h，隧道由 5.85 變為 5.86 km/h。SUMO 兩站車速 MAE 為 8.26 與 5.81 km/h。兩組 Junction 各檢查 30,600 幀，兩個受檢區域都未檢出跨車道車身重疊。9 公尺保留為本場景選項。兩條內側隧道車道的實測數合計仍比固定路徑分派的旅次上限多 1,152 輛，換道、起始在途車和測站對應仍需驗證。 [車道分配研究設計](ankeng-lane-distribution-design.md)

## 離線重跑

```powershell
node research/ankeng-vd-cli.mjs --compare-drop-hold
node research/ankeng-vd-cli.mjs --compare-drop-hold --export-holdout .\ankeng-drop-9 --variant geometry-hold-14
node research/ankeng-vd-cli.mjs --compare-drop-hold --export-holdout .\ankeng-drop-15 --variant exclusive-14
python research/ankeng-sumo.py .\ankeng-drop-15 .\ankeng-sumo-apr21
node research/ankeng-vd-cli.mjs --score-sumo .\ankeng-sumo-apr21\report.json
```

使用 `corridor-cli.mjs` 讀取任一匯出的 `manifest.json` 可重播共用核心的輸出。JSON 報告保留兩組的完整需求雜湊、測站流量與車速、各匯流點服務、旅次守恆及兩處足跡檢查。

完整 316 項測試通過。兩種 Junction 場景的需求檔逐位元相同，地圖的唯一差異是末端保護距離。9 公尺場景從匯出資料實際重播至第 1,800 步。
