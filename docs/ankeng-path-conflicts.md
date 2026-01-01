# 從 SUMO 動線衝突模型改進安坑收束段

SUMO 1.28.0 的 `foes` 表示可能互相干涉的動線，`response` 表示哪一方須讓行。車流即使通往不同出口，也可能出現在同一組衝突關係中。SUMO 會比較預計抵達和離開時間，並估算已進入衝突區的車身是否清空。接收空間不足時，它也會撤回尚未承諾的請求。 [SUMO 路網格式](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/docs/web/docs/Networks/SUMO_Road_Networks.md#L283-L319) · [動線時窗](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/MSLink.cpp#L1164-L1195) · [接收空間](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/MSVehicle.cpp#L5249-L5284)

安坑先前的 SUMO 匯出每個接線出口各建一個節點，並使用 4.5 公尺車身及預設碰撞設定。末端收束外側與中間車道到達不同節點，該外部報告可用來比較斷面流量。跨車道車身碰撞的比較由兩組 Junction 在相同幾何、原生車種和同一份需求下完成。 [SUMO 匯出方法](../research/ankeng-sumo.py) · [既有流量比較](ankeng-drop-hold.md)

## 實作

- 把外側收束與中間直行建成一組衝突動線。用允許車種的最大長寬加上四周 0.125 公尺，對兩條完整路徑的有向車身矩形做連續掃掠。中間車道的衝突區涵蓋接線前 5.87 公尺至接線後 16.53 公尺，外側涵蓋收束車道最後 5.04 公尺。車道里程指車身中心。逐類掃掠確認外側小型車與任何中間車種均無重疊，因此只有外側大型車及聯結車參與。區間完全由地圖與車身尺寸求得。 [掃掠程式](../research/ankeng-drop-foes.mjs)
- 每步先以同一份車流狀態估算雙方抵達和清空時間。預計互相干擾時，較早抵達的一側先行，抵達時間差在一步以內則採中間直行優先。兩側都有車輛在預測範圍內時，前方沒有足夠空間清空區間的車輛在入口等候。核心將讓行距離交給現有煞停模型。 [決策與煞停](../research/corridor-path-conflicts.mjs)
- 已進入的一側優先清空，保留每步實際掃過的區間以處理預測偏差。即使一輛車能在單步內越過整個區間，另一側當步仍不能占用。對側同時有車接近時，同側後車進入前仍須確認自己有清空空間。跨路徑占用由快照中的車輛位置重建。

`path_conflicts` 是可選的地圖資料。每一筆含唯一的 `id` 和 `paths`。`paths` 有兩組，第一組用於預測抵達時間近似相同的優先順序。每組由車道中心里程區間組成，區間記錄 `lane_id`、`start_s_m` 及 `end_s_m`。同一車道在一筆衝突內只出現一次。同側兩個里程區間在接線處相連時會合併。選填的 `vehicle_types` 按 `paths` 順序指定各側參與車種，省略時涵蓋所有車種。主動換道區可和衝突保護共存，條件是兩區的三維車身包絡分離。衝突車道的機車側向通行仍待車身聯合檢查。 [互通方式與配對試驗](ankeng-inward-transfer-chain.md)

## 安坑配對結果

2025 年 4 月 21 日的 51 分鐘資料共有 3,961 筆旅次，兩組都使用原生車種，完整需求雜湊相同。各檢查 30,600 個模擬快照，流量和車速扣除四分鐘暖機，留下 47 個配對分鐘。這一天先前已用於幾何診斷。 [資料來源與檔案雜湊](../research/fixtures/ankeng-vd-holdout-20250421/sources.json)

| 指標 | 相同地圖基準 | 加入動線衝突保護 |
| --- | ---: | ---: |
| 全走廊跨車道車身重疊對數 | 2 | 0 |
| 出現重疊的快照數 | 4 | 0 |
| 完成旅次 | 2,086 | 2,082 |
| 結束時等候入場／在途 | 1,368／507 | 1,372／507 |
| 匯流段平均流量（輛／分鐘） | 42.04 | 41.96 |
| 隧道平均流量（輛／分鐘） | 42.15 | 42.06 |
| 隧道車速 MAE（km/h） | 5.83 | 5.83 |

這次以約 0.2% 的隧道流量代價消除受檢車身重疊。改良組由正常的車速限制完成讓行，本保護的硬制動步數為 0，評分期間因本保護停等的車秒亦為 0。隧道實測為 76.72 輛／分鐘，同日先前的小型車代理 SUMO 參考為 55.36 輛／分鐘。車身碰撞、急煞與讓行頻率仍待逐車現地軌跡驗證。 [SUMO 斷面參考](ankeng-drop-hold.md)

378 項測試通過。合成情境驗證交換車輛更新順序、已進入車輛優先、出口塞住、同側後車續行空間、參與車種及精確快照重播。兩個封裝的旅次檔逐位元一致，地圖差異只有 `path_conflicts`。最後一版從匯出封裝離線重播至第 3,600 步。 [核心回歸測試](../research/corridor-path-conflicts.test.mjs)

## 離線重跑

```powershell
node research/ankeng-vd-cli.mjs --compare-path-conflicts
node research/ankeng-vd-cli.mjs --compare-path-conflicts --export-holdout .\ankeng-path-foes --variant cross-path-foes-14
node research/corridor-cli.mjs .\ankeng-path-foes\manifest.json
```

對照組使用 `--variant aligned-es-14`。兩組使用同樣的 ES 匝道線形、固定路徑與 15 公尺末段匯流保護。兩側的完整旅次雜湊、檢查畫面、車身重疊、保護制動、停等和實測斷面指標可在 JSON 報告內核對。
