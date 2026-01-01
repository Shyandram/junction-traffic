# 安坑南向實地模型與保留日驗證

此基準以國道 3 號南向 32K+190 測站的四車道通過量及車速當成已實現的入口條件，預測 32K+990 隧道內三車道測站。沿高公局中線投影的兩站距離約 797 公尺。測站原始座標距中線投影分別為 1.1 與 13.3 公尺。量測斷面由對應車道的模型位置建立，這兩個距離可用來核對測站對應是否合適。道路延伸至實測斷面下游，供觀測跨線事件。 [高公局路段線型資料](https://data.gov.tw/dataset/166264) · [測站位置](https://data.gov.tw/dataset/37661)

來源中線保留南向的方向，參考高程從國道百公尺里程樁投影及內插。隧道入口採高公局南向 32K+585。輔助車道收束點採 OpenStreetMap 的四變三車道節點，投影在 32K+190 測站下游約 19.2 公尺。模型採 3.5 公尺車道寬、14 公尺收束段、單車佔用的匯流保護與固定車道對應。車道中心線、現場標線和路面高程仍缺直接測量。目前以較新的中線圖資對照 2025 年車流，兩時點的道路細部狀態應以當時圖資再核對。入口匝道的圖資也已保存供後續建模及核對。 [高公局里程樁](https://data.gov.tw/dataset/95016) · [隧道里程](https://www.freeway.gov.tw/Print.aspx?cnid=1290) · [OpenStreetMap 授權](https://www.openstreetmap.org/copyright) · [圖資節錄與來源](../research/fixtures/ankeng-vd/field-map-source/README.md)

## 離線重跑

```powershell
node research/ankeng-vd-cli.mjs
node research/ankeng-vd-cli.mjs --export-holdout .\ankeng-study --window 0
node research/corridor-cli.mjs .\ankeng-study\manifest.json | node research/view-scene.mjs --tick 3600 --view oblique | Set-Content -Encoding utf8 .\ankeng-study.svg
node research/simulation-server.mjs --manifest .\ankeng-study\manifest.json
```

輸出分開保留參數候選、車道級誤差、每分鐘的下游比較及旅次守恆。匯出的場景附帶測站斷面與資料來源。合成的車輛抵達時刻在各車道的實測分鐘內等距分布，保留原始車種。大型及聯結車暫用小客車運動模型。資料中已通過入口的車輛若在模擬中開始排隊，報告會保留未入場數。設備占有率與完整匯流區起訖仍需要另外的觀測模型。

## 日期分割與結果

3 月 17 日使用四個連續有效分鐘。候選最低期望車速為 8、12、16 m/s，入口速度保持實測值。各段從空路網起跑，前兩分鐘暖機，只以後續分鐘的下游總通過量平均絕對誤差選參數，車速誤差用於打破平手。固定選到的 8 m/s 後，才計算 3 月 24 日的出口結果。該日按入口覆蓋得到 12 及 38 分鐘兩段，中間的 07:56 沒有量測。兩段各扣兩分鐘暖機。分段只根據 32K+190，當天的 ES 匝道設備缺測因此未用來排除下游試驗的分鐘。 [3 月 17 日節錄](../research/fixtures/ankeng-vd-calibration/sources.json) · [3 月 24 日節錄](../research/fixtures/ankeng-vd-holdout/sources.json)

| 結果 | 3 月 17 日選參數 | 3 月 24 日保留驗證 |
| --- | ---: | ---: |
| 有效配對分鐘 | 2 | 46 |
| 下游通過量平均絕對誤差（輛／分鐘） | 8.5 | 18.8 |
| 下游通過量平均偏差（輛／分鐘） | −8.5 | −18.5 |
| 下游車速平均絕對誤差（km/h） | 14.0 | 17.5 |
| 下游車速平均偏差（km/h） | −14.0 | −17.4 |

保留日兩段共輸入 3,881 筆旅次。截止時 2,768 筆已完成、215 輛仍在路上、898 輛在模型入口等待。承接收束車流的模型車道 2，每分鐘平均少通過 12.1 輛，約占整個下游斷面少估通過量的三分之二。訓練資料只有兩個可計分分鐘，模型也簡化了匯入時的車距接受與車種尺寸。這次驗證涵蓋已通過 32K+190 的流量如何穿越收束段和隧道。兩支上游入口匝道的需求、轉向與完整壅塞起訖尚待驗證。

以相同參數和 3 月 31 日的另一份獨立資料，另比較單車保護與同入口跟車。 [匯流規則對照](ankeng-merge-comparison.md)

後續模型已納入上游主線及兩支匝道，並以 4 月 7 日資料驗證兩個測站。 [三入口驗證](ankeng-ramp-validation.md)
