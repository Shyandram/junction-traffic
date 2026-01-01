# 台南 A01 的機車混流移植驗證

用台南新化忠孝路與中正路的四段 AMIT-SI 空拍，檢查高雄 A04 的引擎比較能否轉用。先依 A01 附件確認 A 進口及 C 出口各有兩條可接續直行的車道，再由四段背景圖與標線 CSV 讀取車道邊界。由行進方向左至右記錄中心分向線、同向車道分隔線及外側白線的比例。上游量測線沿 A04 口徑置於停止線上游 12 公尺。部分標線端點或路緣需從鄰近影像估計。A01 的行為參數在讀取比較結果前沿用原設定，汽車 13 m/s、機車 14 m/s、SUMO 種子 42 及子車道解析度 0.25 公尺。 [A01 原始附件](https://dataverse.lib.nycu.edu.tw/file.xhtml?fileId=8796&version=4.3) · [車道比例設定](../research/fixtures/amit-a01-through-bands.json) · [高雄的共用量測方法](amit-parallel-through.md#sumo-與-junction-的同批實測對照)

AMIT-SI 4.3 由 Wong 與 Kuo 發布，原始空拍來自交通部運輸研究所。A01 的 ZIP 取自 NYCU Dataverse，採 CC BY-NC 4.0。下載檔核得 SHA-256 `400140f37a39c9b7c5356e41d7b781e785e2b39845491c706defa92868a4f146`。錄影為 2023 年 7 月 4 日下午。 [資料集及條款](https://dataverse.lib.nycu.edu.tw/dataset.xhtml?persistentId=doi%3A10.57770%2F2SFJ2G)

## 跨場址對照

A01 四段有 220 輛汽車及 269 輛機車的直行需求。三組都在量測窗內記到 269 輛機車越過出口，空拍也是 269 輛。A01-03 有 15 輛、A01-04 有 2 輛機車由建立的車道帶外穿越上游量測線，三組同樣把它們指派到最近的可用車道。閉環模型省略左轉、右轉及其他方向車流。Junction 維持入口指派的動線，兩個 SUMO 模式可依自身規則變換車道。

| 路口 | 空拍 ≤0.5 秒 | Junction 雙通道 | SUMO 預設 | SUMO 子車道 |
| --- | ---: | ---: | ---: | ---: |
| 高雄 A04 三段 | 47.8%（182/381） | 17.2%（61/354） | 19.6%（75/382） | 32.9%（131/398） |
| 台南 A01 四段 | 19.3%（16/83） | 6.0%（7/116） | 13.5%（17/126） | 53.0%（70/132） |

分母為同一已知綠燈內的合格相鄰機車越線對。分子為兩個車頭越過停止線的時間差不超過 0.5 秒。A04 的子車道組比預設組接近空拍，A01 則由預設組在四段各自和合計都較接近。A01 的 70 對子車道短時距中有 68 對能在越線前的共用影格找到車身並排，空拍為 16 對中有 14 對。SUMO 子車道在 A01-03 記到一筆相鄰機車碰撞，重跑時同車、同一時刻出現。碰撞由 SUMO 記錄，兩車繼續行駛，無傳送。 [A01-01](../.verification/amit-sumo-cross-site-v1/pair-01/report.json) · [A01-02](../.verification/amit-sumo-cross-site-v1/pair-02/report.json) · [A01-03](../.verification/amit-sumo-cross-site-v1/pair-03/report.json) · [A01-04](../.verification/amit-sumo-cross-site-v1/pair-04/report.json) · [A01-03 執行記錄](../.verification/amit-sumo-cross-site-v1/pair-03/sublane.log)

以下各欄依序為空拍／Junction／SUMO 預設／SUMO 子車道。從預定上游到達計時包含車輛在模擬入口排隊等待的時間。空拍兩列均以實際上游通過時間起算，模擬需求時刻向上取整至資料時間步。

| 片段 | 實際上游線至停止線 P50（秒） | 預定上游到達至停止線 P50（秒） |
| --- | ---: | ---: |
| A01-01 | 3.84／9.67／2.16／2.03 | 3.84／9.67／8.97／8.35 |
| A01-02 | 3.59／33.82／2.19／16.46 | 3.59／33.82／32.06／30.23 |
| A01-03 | 4.60／23.77／1.93／2.42 | 4.60／28.27／25.28／22.96 |
| A01-04 | 5.35／26.24／1.90／6.51 | 5.35／27.65／24.67／22.47 |

計入等待後，子車道組與實測的差距在 A01、A04 各段均最小。A01-02 仍由實測 3.59 秒高估至 30.23 秒。SUMO 預設及子車道組分別有 101 及 71 輛機車晚於請求步進場，兩者都在片尾清空待入。以上時間會同時受入場、號誌遵守、起步與跟車影響，也受到未建模車流的限制。

## 計入入口等待的排隊對照

`--queue-audit` 在紅燈直接轉綠前最後一個共同時間步，統計車頭落在上游線與停止線間、速度不超過 0.5 m/s 的汽機車。最遠停等車尾到停止線的垂直距離作為觀測範圍內的深度。車尾碰到上游線時標記為截尾，車尾超出部分裁至上游線。單一引擎的 JSON 報告採與空拍成對未截尾的時點，本節的跨引擎長度比較採四組都未截尾的同一批時點。這個指標量的是可見停等車身，涵蓋單一動線群組及紅燈結束前的瞬間。空拍只納入已觀測同一軌跡通過上游線的 A→C 汽機車，原始軌跡整格缺測時保留缺測標記。 [量測程式](../research/amit-queue-audit.mjs) · [FHWA 號誌手冊的排隊量測](https://ops.fhwa.dot.gov/publications/fhwahop08024/chapter3.htm)

入口外等待按每步尚未獲准進場的車輛數計算，乘以步長後加總。Junction 用核心的待入車數，SUMO 用已到請求時刻且尚未在 FCD 出現的車輛。通過量與既有 SUMO 軌跡雜湊核對。入口外等待的車秒是模擬內部指標，沒有對應的現地等待車秒資料。

| 量測口徑 | 轉綠前配對樣本 | Junction 停等車數 MAE | SUMO 預設停等車數 MAE | SUMO 子車道停等車數 MAE |
| --- | ---: | ---: | ---: | ---: |
| 台南 A01，12 公尺 | 58 | 1.38 | 1.00 | 1.03 |
| 高雄 A04，12 公尺 | 23 | 4.13 | 6.91 | 4.70 |
| 高雄 A04，約 31–32 公尺 | 23 | 2.87 | 4.39 | 2.04 |

台南 12 公尺組的 58 個空拍時點有 33 個截尾。四組共同未截尾的 17 個時點內，車尾深度 MAE 依 Junction、SUMO 預設、SUMO 子車道為 3.44、2.51、2.33 公尺。高雄 12 公尺組有 15／23 個空拍樣本截尾，僅 1 個時點四組共同未截尾。沿用既有較上游的實測線後，配對時點仍為 23 個，空拍截尾降至 11 個，共同未截尾增至 6 個。樣本仍少，長度誤差只代表較短且有共同觀測的隊列。 [高雄較上游的量測線](../research/fixtures/amit-a04-dividers.json)

高雄 12 公尺組三個引擎的機車入口外等待，依上表順序為 6,050、9,294、5,985 車秒；較長組為 776、4,978、896 車秒。較長組的請求由新的上游斷面重新萃取，納入 738 筆旅次，12 公尺組是 746 筆。待入車秒下降反映較長的進口空間及不同的邊界輸入，路內停等仍須一起看。 [台南例](../.verification/amit-queue-comparison-v2/a01-02-sumo/report.json) · [高雄 12 公尺例](../.verification/amit-queue-comparison-v2/a04-02-sumo/report.json) · [高雄較長進口例](../.verification/amit-queue-comparison-v2/a04-02-long-sumo/report.json)

依下節原有指令，在 `amit-parallel-cli.mjs` 加 `--queue-audit`，`amit-sumo.mjs` 會讀取新增欄位並輸出每個時點、截尾、配對誤差和入口等待。高雄較長組另外加 `--divider-survey research/fixtures/amit-a04-dividers.json`。

固定車道後，Junction 加入既有起步反應，在台南與高雄兩地的首部機車越線時序都更接近空拍，從預定上游到達至停止線的整段用時則上升。 [逐綠燈的起步對照](amit-green-start-response.md#雙車道的跨場址起步對照)

## 固定紅燈傾向與黃燈續行設定的移植

按來源 AT 號誌和同一停止線對時，A01 實測機車 269 筆越線有 47 筆在紅燈、24 筆在黃燈。其中 44 筆紅燈越線在可知紅燈開始三秒後。汽車 220 筆中有 4 筆標記為紅燈。這些是軌跡和號誌的對時分類，現地適用路權及行為需逐案對回原始影像確認。

將原本的高雄紅燈傾向及黃燈續行試驗設定帶入台南，分別測試紅燈、黃燈及同時啟用。幾何、需求及剩餘模型設定共用。

| A01 四段機車越線 | 紅燈標記 | 黃燈標記 |
| --- | ---: | ---: |
| 空拍 | 47 | 24 |
| Junction 守規基準 | 0 | 0 |
| 固定紅燈傾向 | 22 | 0 |
| 固定黃燈續行 | 0 | 7 |
| 合併 | 26 | 7 |

合併設定把實際上游線到停止線的中位數往空拍方向移動，但在 A01-01 比空拍早，A01-02 和 04 仍分別為 18.07 及 18.81 秒。以同一輛機車及相同紅燈區間配對時，合併組的 139 組共同暴露有 1 組截尾，只有 7 組在空拍及模擬皆越線。這些試驗參數可供研究比較，現有證據不足以定為台灣通用設定。 [固定紅燈參數](../research/fixtures/amit-a04-red-entry-sensitivity.json) · [固定黃燈參數](../research/fixtures/amit-yellow-commitment.json) · [合併試驗原始報告](../.verification/amit-sumo-cross-site-v1/a01-fixed-signal-behaviors.json)

## 離線重跑

下載 A01 附件後將以下前綴指向解壓資料，並讓 `SUMO_HOME` 指向 1.28.0。每段 Junction 和 SUMO 比較各從原始資料重跑兩次。四段的比較報告含 FCD 雜湊都一致。合併號誌行為報告兩次也一致。

```powershell
node research/amit-parallel-cli.mjs .\A01\A01-01 --movement A:C --bands research/fixtures/amit-a01-through-bands.json --speeds-mps 13,14 --profile-source A03-01 --release 4.3 --export-parallel .\a01-01-core | Set-Content -Encoding utf8 .\a01-01-junction.json
node research/amit-sumo.mjs .\a01-01-core\manifest.json .\a01-01-junction.json .\a01-01-sumo
```

將四段前綴一起交給 `amit-parallel-cli.mjs`，加入各自的 `--red-entry-behavior`、`--yellow-commitment`，或兩者一起加入，便可重跑三個號誌行為試驗。使用原始場址資料與完整逐段報告可追查事件的分母、樣本截尾及到達燈色。
