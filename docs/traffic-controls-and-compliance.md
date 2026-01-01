# Junction 交通號誌、標線與遵守程度

本研究保留實際控制設備、適用法域與版本、代理可以辨認的資訊，以及最後動作。相同路型可更換號誌、標線或行為參數，分別量出對通過順序、流量和近衝突的影響。 [跨法域交通研究](international-traffic-research.md) · [現有保護號誌實作](scenario-step-v0.md#車道封閉與保護號誌)

## STOP 與讓行的閉環對照

台灣的停車再開標誌要求駕駛停車觀察，確認安全後再開。停止線約束車身前懸。Junction 以離散時間核對完全停止，再用同一核心的讓行與衝突預留判定放行。示例設定的 0.6 秒是可調模擬條件。 [停車再開標誌](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040014&flno=58) · [停止線](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040014&flno=170)

`node research/corridor-stop-demo.mjs` 固定兩條交叉動線、三筆到達與相同路權，比較單純讓行及 STOP 加讓行。兩組都先放行幹道車，再放行兩輛支線車。加 STOP 後兩輛支線車各記錄六個完整停住步。後到且沒有幹道車阻擋的支線車，進入連接段由 28.4 秒延至 31.6 秒。兩組皆完成三筆旅次，所掃描的車身外框零重疊。真實停車秒數及未完全停車率需現地觀測。 [地圖與事件契約](scenario-step-v0.md#stop-與讓行)

## 需讓行綠燈與 SUMO 交換

SUMO 的 `g` 表示綠燈可通行但須讓優先衝突流，`G` 則表示具有優先權。核心以 `permissive_green` 表示前者。群組須為每個行向定義 `when_signal: "permissive_green"` 的 `yield_rules`，並列出優先行向、時間間隙及預看距離。缺少規則時，場景載入或同步指令會拒絕該狀態。規則只在需讓行綠燈作用，實際占用的衝突區在其他時相仍保留互斥。已停在紅燈的優先流不會觸發預判讓行。重播事件以 `signal_pass.signal_state` 保留該狀態，停止線觀測也可單獨計數。 [SUMO 號誌定義](https://eclipse.dev/sumo/docs/Simulation/Traffic_Lights.html#signal_state_definitions) · [同步輸入欄位](synchronous-boundary.md)

```powershell
node research/corridor-permissive-green-demo.mjs
node research/corridor-permissive-green-demo.mjs --export .\permissive-green
node research/corridor-cli.mjs .\permissive-green\manifest.json
```

以相同兩筆需求比較，支線在一般綠燈於 1.2 秒先通過，需讓行綠燈下先讓主線機車於 3.9 秒通過，再於 5.5 秒進入。當主線暫時為紅燈，支線同樣在 1.2 秒先行。一般綠燈組為辨識優先規則效果所設的合成反事實。資料涵蓋行向讓行與軌跡事件，尚未校準 SUMO 的接近速度與間隙參數。

## 四向 STOP 與閃光運轉

四向 STOP 範例採用先停穩先行、同時停穩讓右。四個方向彼此等待時，按固定車輛 ID 解除等待。當最早停住的車遇到出口阻塞時，仍有空間的進口可先通過。加州可作通行順序的法域對照。台灣現行無號誌路口優先順序另考慮幹支道、車道數與行向，應依實地標誌及路權資料建立。 [加州 DMV 路權手冊](https://www.dmv.ca.gov/portal/handbook/california-driver-handbook/laws-and-rules-of-the-road/) · [台灣道路交通安全規則第 102 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040013&flno=102)

`node research/corridor-all-way-demo.mjs --stress` 各跑 20 分鐘。先後到達、四向同時停妥及兩向同時停妥分別完成 200、200、100 筆旅次，三組共 500 筆。每種條件的 50 批通過順序一致。反轉地圖與需求宣告順序後，將同幀代理及事件按 ID 排序的軌跡雜湊相同。受檢影格無車身外框重疊。兩向同時停妥案例為西向來源先行、北向來源等候。範例僅含直行車流。 [重跑與匯出](../research/corridor-all-way-demo.mjs)

台灣閃黃要求減速小心通過，閃紅要求停車並讓幹線道。`node research/corridor-flashing-demo.mjs` 用相同六筆需求對照平時運轉及閃光切換。閃光組支線車在 25.9 秒停妥，幹線車在 26.1 秒以 5 m/s 通過，支線車於 29.1 秒通過。由閃光恢復的一段先全紅三秒，等候車於 63.1 秒通過。兩組全數完成，受檢影格無外框重疊。範例的時窗與警示速度是合成條件。 [閃光燈義第 211 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040014&flno=211) · [運轉切換第 231 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040014&flno=231)

## 台灣無號誌與整組熄燈

已設定幹支道時，支線先停並讓幹線。場景沒有幹支道標示時，依進口車道數排序。車道數相同且行向有衝突時，轉彎讓直行，其次讓右方來車。對向左右轉匯入同一車道時，在同路權條件下右轉讓左轉。車道數應包括進入路口的快慢車道、轉向車道、車種專用道、機車優先道及調撥車道。 [道路交通安全規則第 102 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040013&flno=102)

模型以一個完整的模擬步驗證幹支道或車道數順位較低者停妥，再檢查優先來車時間。轉向及讓右有臨近的優先來車時會減速讓行，若需等在界限則驗證全停。無號誌模式一次保留整個路口給一輛車，等車尾清空，缺乏下游空間的優先來車暫不進場。彼此讓右卡成環且都已停住時，以需求時間和車輛 ID 選一輛先行。未知或只有部分車用號誌熄滅時，受其控制的車道仍停等，已知正常的號誌照原表示運作。 [場景及事件欄位](scenario-step-v0.md#stop-與讓行)

`node research/corridor-taiwan-junction-demo.mjs --stress` 比較相同需求的號誌正常運作與完全熄燈後恢復。每組 20 分鐘有 72 筆需求且全數完成。熄燈組有 36 筆通過適用無號誌路權，其中 24 筆支線通過前完全停住。第一輪熄燈時，幹線車於 25.8 秒通過，遇到它的支線車於 27.3 秒通過。兩組各檢查 12,000 個影格的跨車道及行向車身外框，均未檢出重疊。

| 進口 | 正常號誌平均需求至出口 | 熄燈後恢復平均需求至出口 |
| --- | ---: | ---: |
| 西側幹線 | 17.30 秒 | 11.87 秒 |
| 南側支線 | 27.57 秒 | 16.57 秒 |

供給、時相和到達時機皆是合成設定。這組數據代表低流量、固定路型與指定時窗的對照。現場交通指揮和通報延遲仍待建模。 [重跑與匯出](../research/corridor-taiwan-junction-demo.mjs)

## 單組號誌故障與復歸

場景可用 `closed_loop.signal_faults` 指向 JSON 時窗檔。每筆填 `id`、既有的 `signal_group_id`、`kind`、`tick` 和 `until_tick`。`kind` 可為 `dark`、`stuck_red` 或 `stuck_green`。同一群組使用互不重疊的半開時窗 `[tick, until_tick)`，不同群組可同時故障。指令來源可以是本機號誌計畫或同步輸入。故障中 `observation.signals` 保存實際顯示，`observation.signal_faults` 另記指令與顯示。開始和清除分別發出 `signal_fault_started`、`signal_fault_cleared`。故障中跨線的事件可用 `signal_fault_id` 與 `commanded_signal_state` 核對兩者的差異。

故障結束時，燈號取當時的控制指令。接續全紅或閃燈可由場景另排號誌計畫。只有部分群組熄燈時，其管制進路停等，其餘群組照顯示行駛。已設定台灣無號誌路權的路口，全部群組熄燈才會啟用路權規則。卡綠可能讓衝突方向同時顯示綠燈，範例在地圖宣告兩動線互相衝突，由核心的車身清空檢查決定放行。每筆故障作用為一個號誌群組。群組中多盞實體燈具各自故障，以及駕駛是否看見故障燈號，仍需獨立建模。

五組取相同六筆旅次、相同地圖與控制指令，故障時窗設為第 18.0 到 45.0 秒。下表是同一對幹線與支線來車的車頭過線時間。

| 顯示條件 | 幹線車（秒） | 支線車（秒） |
| --- | ---: | ---: |
| 正常運轉 | 40.1 | 24.6 |
| 幹線熄燈 | 45.1 | 24.6 |
| 幹線卡紅 | 45.1 | 24.6 |
| 幹線卡綠 | 27.1 | 24.6 |
| 所有群組熄燈 | 25.8 | 27.3 |

卡綠組的幹線車在指令為紅、顯示為綠時越線，先前共記錄六個車輛步因動線衝突等待。所有組均完成六筆旅次，受檢影格未發現跨車道或跨動線車身重疊。這組合成場景可驗證故障紀錄、路權和復歸順序，實際等待與冒險闖入頻率仍需現地資料。

```powershell
node research/corridor-signal-fault-demo.mjs
node research/corridor-signal-fault-demo.mjs --case stuck-green --export .\signal-fault
node research/corridor-cli.mjs .\signal-fault\manifest.json
```

其他匯出案例為 `normal`、`dark`、`stuck-red`、`all-dark`。

### 獨立保護輸出與全紅復歸

`map.signal_fail_safes[]` 定義一組共用保護輸出的號誌。每筆用 `id` 辨識，`fallback_displays` 以群組 ID 對應 `off`、`red`、`flashing_red` 或 `flashing_yellow`。每個群組最多屬於一組保護輸出。`detection_ticks` 是連續故障達到保護輸出的步數，`recovery_all_red_ticks` 是全部故障清除後的全紅步數，至少一個步長。獨立保護輸出的概念參考機箱可透過獨立迴路切換閃燈的設備設計。本試驗的燈色組合、偵測時間與復歸時間是可調的合成條件。 [Oregon DOT 號誌手冊 9.1](https://www.oregon.gov/odot/Engineering/Documents_TrafficStandards/Traffic-Signal-Policy-Guidelines.pdf)

保護輸出由故障排程及偵測延遲推算。多筆重疊或首尾連續的故障延長同一故障期，比偵測延遲短的單獨故障不觸發保護。所有故障清除後才開始復歸全紅。全紅期間再次故障時，立即回到保護輸出，下一次清除後重新計滿全紅時間。獨立輸出的假設包含能隔離卡綠的原燈路；目前的模擬以場景設定故障起點，沒有建模電氣量測、零件失效概率或人工復歸作業。

`signal_fail_safe_phase` 記錄 `fallback`、`recovery_all_red`、`normal` 三種階段。前兩種也見於 `observation.signal_fail_safes[]`，含 `fail_safe_id`、`phase` 和實際顯示的 `display_overrides`。故障群組的 `fault_displayed_state` 保留未接管時的故障燈色，`displayed_state` 則是路上實際顯示。受接管的群組同時在 `observation.signals` 提供 `commanded_state`；相關通過事件可用 `signal_fail_safe_id` 辨識。路口已進入車輛仍保有原動線的占用，復歸全紅只停止新車跨入。

三組比較共用七筆旅次及第 18.0 至 45.0 秒的幹線卡綠。兩種保護組均在第 20.0 秒切換，45.0 至 48.0 秒全紅。復歸時抵達的幹線車，在未啟用保護組於 45.4 秒過線，兩種保護組均於 48.1 秒過線。

| 處置 | 故障期幹線車越線（秒） | 故障期支線車越線（秒） | 復歸車越線（秒） |
| --- | ---: | ---: | ---: |
| 卡綠持續 | 27.1 | 24.6 | 45.4 |
| 獨立切斷輸出 → 全紅 | 25.8 | 27.3 | 48.1 |
| 獨立閃黃／閃紅 → 全紅 | 26.1 | 29.1 | 48.1 |

三組均完成七筆旅次，受檢影格未發現跨道或跨動線車身重疊。這組對照量測的是合成場景的通行與復歸順序，實際偵測和恢復延遲仍待比對機箱或道路記錄。

```powershell
node research/corridor-signal-fault-demo.mjs --compare-recovery
node research/corridor-signal-fault-demo.mjs --case flash-recovery --export .\signal-recovery
node research/corridor-cli.mjs .\signal-recovery\manifest.json
```

另可匯出 `unmanaged-recovery` 和 `cutoff-recovery`。

## 紅燈初期的行人進入

用相同三輛車和兩位行人比較守規組及紅燈初期嘗試組。行人號誌在第 20.0 秒轉紅，地面車輛號誌在第 20.5 秒轉綠。兩位行人同在第 20.1 秒請求，僅嘗試組的一位在第 20.1 至 21.1 秒之間可嘗試紅燈進入。從路緣到第一個衝突區間採相同幾何。 `pedestrian_signal_violation` 記離開路緣；`pedestrian_conflict_entry` 記身體第一次進入衝突區間。先行車仍占用動線時，行人可走至區間邊緣，在邊緣暫停後續行。

| 量測 | 守規組 | 紅燈嘗試組 |
| --- | ---: | ---: |
| 指定行人離開路緣（秒） | 39.9 | 20.1 |
| 指定行人首次進入衝突區間的事件 | — | 23.8 秒，紅燈 |
| 同一佇列守規行人離開路緣（秒） | 35.1 | 35.1 |
| 地面先行車越線（秒） | 20.8 | 20.8 |
| 地面後車越線（秒） | 24.5 | 25.2 |
| 地面後車因行穿線停等（秒） | 0 | 0.2 |
| 上層橋面車離場（秒） | 32.6 | 32.6 |

兩組均完成五筆旅次。行人進入車流衝突區間時，核心將該動線保留給行人，地面後車在穿越組降至零速。受檢斷面影格沒有車輛與行人車身重疊。場景用已指定的紅燈進入時窗，保留核心的碰撞互斥，可比較停讓與接近時序。紅燈違規率、視線遮蔽下的偵測與反應，以及碰撞結果仍需各自的現地或物理驗證。

```powershell
node research/corridor-red-pedestrian-demo.mjs
node research/corridor-red-pedestrian-demo.mjs --case early-red --export .\red-pedestrian
node research/corridor-cli.mjs .\red-pedestrian\manifest.json
```

可用 `--case compliant` 匯出守規組。兩組共用相同的地圖、號誌計畫和車輛需求，行人檔只有 `red_entry_until_tick` 這個實驗設定不同。

## 紅燈初期的汽機車越線

車輛需求或同步 `arrivals` 可用 `red_entry` 指定 `movement_id`、`tick` 和 `until_tick`。動線必須在該車的規劃路徑上且有號誌。時窗為半開區間，按 `decision_tick` 與實際顯示紅燈判定。符合時窗只略過該車的紅燈停止條件，路權、動線互斥、行人占用、封路、列車警示和接收空間照常檢查。車頭真正越線時才記 `vehicle_signal_violation`，同一步的 `signal_pass` 也會標示 `signal_state: "red"`。時窗內若始終受阻，車輛等下一次合法放行。

合成配對使用相同三筆旅次。機車燈號在第 20.0 秒轉紅，支線在 20.2 秒轉綠。僅實驗組的機車可在第 20.0 至 26.0 秒的決策步嘗試紅燈進入。

| 車頭越線時間 | 守規組 | 紅燈嘗試組 |
| --- | ---: | ---: |
| 支線先行車 | 20.4 秒 | 20.4 秒 |
| 機車 | 35.1 秒，綠燈 | 23.7 秒，紅燈 |
| 支線後車 | 25.1 秒 | 26.9 秒 |

機車先因衝突動線占用等候 2.6 秒，通過後，支線後車因機車占用等候 1.2 秒。兩組皆完成三筆旅次，各 600 個受檢影格未發現車身重疊。另以行穿線占用和列車警示持續到時窗結束的案例驗證：兩種條件皆能阻止紅燈越線。這些是固定時窗與核心保護下的車流反應。要估計實際違規率、視距不足下的反應及撞擊，需結合現地觀測與物理場景。

```powershell
node research/corridor-red-vehicle-demo.mjs
node research/corridor-red-vehicle-demo.mjs --case early-red --export .\red-vehicle
node research/corridor-cli.mjs .\red-vehicle\manifest.json
```

可用 `--case compliant` 匯出守規組。兩組地圖、號誌計畫和到達需求相同，需求檔只差指定機車的 `red_entry` 設定。

### 壅塞時交互放行

台灣第 102 條規定無號誌路口壅塞時，車輛在停止線前暫停並交互輪流通過。場景以 `congestion_alternation` 啟用模型。預設要有兩個互相衝突的進口，各自出現至少兩輛車，且車頭在停止線前 18 公尺內、速度不超過 1 m/s。啟動後，有衝突的兩側仍有車在範圍內便持續運作，允許下一輛排隊車向前補位。每輛車在停止界限完成全停，依可通行進口上次通過的時間，優先讓最久未通過的進口。以車頭實際跨線更新順序，出口受阻的進口可暫時跳過。上述數值是可校正的模型門檻。 [道路交通安全規則第 102 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040013&flno=102)

合成 T 字路口有雙向幹線直行、支線左轉與一處共用出口。相同的 296 筆汽機車需求在前 8 分鐘送入，持續運行 20 分鐘。兩組均完成 296 筆，各 12,000 幀的跨車道及行向外框檢查均未檢出重疊。

| 進口 | 前 8 分鐘通過（固定／交互） | 需求至跨線 P95（固定／交互） |
| --- | ---: | ---: |
| 西側幹線 | 66／34 | 233.8／663.9 秒 |
| 東側幹線 | 65／64 | 234.6／249.0 秒 |
| 北側支線 | 0／30 | 724.8／662.8 秒 |

支線首車從第 727.1 秒提早到第 45.5 秒通過，前 8 分鐘總通過量從 131 變為 128。西側幹線與支線共用出口，等待因此有明顯轉移。需求至跨線包含進場行駛和車道外的等待，P95 用已跨線車輛的第 95 百分位次序統計。試跑總數只反映這組合成路型、到達率與路口一次一車的設定。

現地對照可用同步俯視軌跡，在每次路口清空時辨識有雙側隊列、下游可用且兩側皆可通過的機會，量出其中由上次未通過進口接續的比例。分車種、行向和地點保留通過數、停妥率、遮擋比例與排隊分布。容量手冊表 14.5 的支道左轉臨界間距代表值為機車 3.9 秒、小型車 4.7 秒，可用於間距接受的獨立參考。模型目前的 3 秒是下一輛優先車抵達的預測門檻，實地比較前需對齊兩種時間的觀測位置與定義。 [運研所公路容量手冊](https://thcs.iot.gov.tw/DownLoad/HandBook/CH14.pdf) · [台灣無號誌路口軌跡實測研究](https://www.iot.gov.tw/zh_tw/archive/dissertation/dlist/-72376)

```powershell
node research/corridor-junction-congestion-demo.mjs
node research/corridor-junction-congestion-demo.mjs --case alternating --export .\demo-congestion
node research/corridor-cli.mjs .\demo-congestion\manifest.json
```

### 從軌跡度量交互放行

`junction-alternation-cli.mjs` 對重播和閉環使用相同的時空判定。資料需提供車身中心、航向、尺寸、速度及進口車道。綁定指定停止線、各進口的單一行向與預期出口，以及可由影像核對的路口矩形。由相鄰有效影格的車頭位置估計越線，並用車身外框判斷路口及出口起點的占用。各區使用高程容許值，橋面和地面可分開。 [範例綁定](../research/fixtures/synthetic-t-junction-observation.json)

- `observed_passages` 記錄有相鄰座標可判定的越線，另報進口與車種。各軌跡、各進口最多計一次。
- `contested_passages` 只取越線前一幀路口已清空、越線車是車列最前方且至少一個衝突進口也有待行車列的通過。相關出口均須通過幾何空間檢查。預設車列範圍 18 公尺，車頭須距停止線 6 公尺內，車列須含至少一輛不超過 1 m/s 的車。出口起算 5 公尺內以車道或指定寬度檢查。
- `eligible_decisions` 再要求上一筆通過的進口可辨識，而且仍有車可用路口。通過車同時面對不同進口時，前一進口須與該行向有衝突。交替率為 `alternated / eligible_decisions`。各種排除原因、缺測和可觀測的競爭影格數均另列。影格數適合檢視暴露長度，每次完成的放行才計為一筆決策。
- 同一取樣區間有多筆越線時，順序列為不確定。無效軌跡、近場軌跡斷點及 `unobserved_intervals` 指定的遮擋會清掉上一筆已知放行。已知號誌路口只評估車用號誌都明確熄滅的區間。手動遮擋使用半開的 `tick`、`until_tick`。

| 同一 T 字路口的 20 分鐘試跑 | 固定優先 | 交互放行 |
| --- | ---: | ---: |
| 軌跡辨識越線 | 296 | 296 |
| 可辨識競爭通過 | 98 | 169 |
| 其中支線通過 | 0 | 84 |
| 上一進口同樣可用的決策 | 0 | 70 |
| 交替率 | 無有效分母 | 70／70 |

這 70 筆均為小客車。合成場景包含機車，仍須分車種驗證才可估機車的交替率。兩組均使用相同綁定，統計從位置和速度推算。固定優先組在有競爭的通過前一幀，上一筆通過的進口均未同時達到待行及出口門檻，因此沒有交替率分母。

運研所先導報告以俯視軌跡評估無號誌路口的減速、停讓與衝突，其指標有各自的速度門檻與事件定義。政府公開資源為報告 PDF，可核對分類及方法。交替率仍需包含完整進口和出口範圍的同步軌跡，並先人工核對車頭位置、缺測及合法行向。 [運研所先導計畫](https://data.gov.tw/en/datasets/176234) · [台灣無號誌路口軌跡實測研究](https://www.iot.gov.tw/zh_tw/archive/dissertation/dlist/-72376)

```powershell
node research/junction-alternation-cli.mjs --demo --summary
node research/junction-alternation-cli.mjs --closed-loop .\demo-congestion\manifest.json research/fixtures/synthetic-t-junction-observation.json
node research/junction-alternation-cli.mjs .\field\manifest.json .\field\junction-binding.json
```

## 號誌類型

| 類型 | 台灣語意及變因 | Junction 場景 |
| --- | --- | --- |
| **圓燈、箭頭和轉向控制** | 在其他標誌標線的條件下解讀圓形綠燈。轉向綠箭頭可與圓形紅燈同亮，只放行其指定轉向。圓形黃燈警告紅燈即將開始。兩色行車號誌有閃光綠燈的過渡 | 同一進口的直行、左轉、右轉須分別得到許可。比較專用轉向、綠燈下須讓對向與行人的轉向、早開遲閉，以及全紅清空。 [第 206、212–214 條](https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=K0040014) |
| **行人專用、早開及穿越警示** | 行人穩定綠燈放行。行人閃綠警告未進入者避免跨入，已進入者儘速通過或在交通島停留。行穿道雙閃黃為車輛減速及遇行人穿越時停讓；另有觸動、倒數、語音與導引設施 | 以行人進入、已在穿越區和清空分開計時。測行人早開、轉向車同放、交通島分段、對角線專用時相與按鈕請求。 [第 194、207、210、222 條](https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=K0040014) |
| **特種閃光及故障處置** | 閃紅要求先停、讓幹線道車再行。閃黃要求減速注意。交通指揮人員與燈號並用時以指揮為準。無號誌或號誌故障且無人指揮，適用該路口的幹支道及其他優先規則 | 同一鄉間路口比較平常運轉、主線閃黃／支線閃紅、實際熄燈、指揮接管和攝影機讀值缺失。缺測保留未知與時間區間。 [設置規則第 205、211、224 條](https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=K0040014) · [安全規則第 102 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040013&flno=102) |
| **車道管制與匝道儀控** | 道路上方綠色向下箭頭表示可行駛，閃綠及斜向黃箭頭引導即將封閉時的變換車道，紅叉禁止駛入。匝道儀控控制車輛加入主線 | 隧道或高架可將即將關閉、換道方向、禁止入場、解除依序建模。匝道另外量放行車數、入口待車、主線間隙與回堵。 [第 194、208 條](https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=K0040014) |
| **平交道與大眾捷運聲光** | 平交道交替雙閃紅要求禁止進入並清空已在內的人車。大眾捷運聲光號誌依設備發出停讓提示 | 以鐵路或輕軌占用、遮斷設備、路側等候區及相鄰號誌做交叉測試；先驗證下游空間，不讓新車阻塞清空路徑。 [第 194、209 條](https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=K0040014) |

控制器需獨立記錄定時、感應、交通調整、行人觸動、幹道協調及故障切換。固定計畫保存週期、相位、時差、黃燈與全紅。感應控制再加偵測區、請求、延長、最小與最大放行及派送延遲。控制器識別、燈頭、燈面、管制行向及車種由不同欄位表示。同一個時刻可有多個燈面同時顯示。真實熄燈是設備狀態，影片遮擋或偵測不到是觀測品質。 [設置規則第 194、205、212、215–219 條](https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=K0040014)

## 標線與標誌的聯動

| 家族 | 例子 | 模擬所需資料 |
| --- | --- | --- |
| **縱向與分道** | 行車分向線、車道線、快慢車道分隔、雙黃分向限制、禁止超車或變換車道 | 記錄線型、顏色、左右側車道、可跨越方向、可適用車種與里程起訖。雙黃分向限制與同向禁止換道各作合成案例。 [第 164–167、180–183-1 條](https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=K0040014) |
| **停讓、穿越及禁止阻塞** | 停止線、讓路線、網狀線、枕木紋／斑馬紋／對角行穿線、自行車穿越道 | 停止界限、全車停留區、路口範圍和衝突穿越區分別保存。台灣現行第 173 條列出網狀線設置條件，設有行車管制號誌的路口不予劃設。實地圖資可保留觀察到的設備和來源。 [第 170–173、185–186-1 條](https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=K0040014) |
| **路權與動線** | 指向箭頭、導引線、車道縮減、專用與優先車道、機慢車停等區與兩段式待轉區 | 專用與優先車道保存各自適用條件。機慢車停等區對應紅燈停等，兩段式待轉區要另存進入方向、停等空間及第二次放行；一般汽車左彎待轉區也有獨立設施。 [第 174–174-2、184、191 條](https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=K0040014) · [安全規則第 99 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040013&flno=99) |
| **路緣、警告與施工** | 紅黃路緣線、速限標字、通學區、視距警示、臨時導引和舊線殘留 | 保存日期、時段、附牌、路側活動與施工切換。將有效管制和可見油漆分開，保留磨耗、遮蔽和濕夜反光的觀測值。 [設置規則第 163-1、168、169、179 條](https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=K0040014) · [FHWA 濕天候標線試驗](https://www.fhwa.dot.gov/hfl/partnerships/all_weather_pavement/hif13004/chap00.cfm) |

各項設備保存法域、版本、幾何、有效時間和受管制的車種與行向。警告、指示、禁制及現場可見度有各自欄位。其他法域可使用同一格式，閃光圖樣的語意由當地規則解讀。例如美國行人混合號誌會隨行人觸動在熄燈、黃燈和恆亮或交替閃紅之間切換。 [FHWA MUTCD 第 4J 章](https://mutcd.fhwa.dot.gov/pdfs/11th_Editionr1/part4r1.pdf)

## 從法定動作到實際遵守

1. **判定適用規則。** 以設備、行向、時段、車種、指揮或轉向例外，取得現時所許可的動作和讓行條件。動作輸出含規則 ID、來源版本及觸發條件。
2. **建模代理收到的訊息。** 保存首次可見、辨認與反應時間。遮擋、夜間、濕滑、標線磨耗、相鄰燈頭與工程改道可造成辨認延遲或誤認。有相應資料時，分別校正辨認與已辨認之後的動作。
3. **抽樣決策。** 先用完全遵守的參考代理，再依車種、相位剩餘時間、接近速度、停止線距離、前後車及待轉區占用校正停止、續行、讓行和越線機率。同一旅次的反應傾向保留，並在接近或相位轉換時作一次條件決策。等待中重新判斷可用事件或以時間為單位的風險率，避免改變步進頻率就改變違規率。初版可比較分層次數與簡單的邏輯斯模型，有跨地點及足夠樣本再估隨機效應。
4. **記錄意圖、護盾與實際動作。** 紀錄代理原欲續行或等待、受限或被護盾攔截的原因，以及最後是否越線或進入衝突區。研究樣本同時保留未實現的違規意圖和實際事件；計算觀測違規頻率時以實際動作為分子。實際越線時間從車頭越過有效界限推算；影格間發生而無法判斷相位先後時標為不確定。

| 事件 | 分子／暴露分母 | 需另外保留 |
| --- | --- | --- |
| 黃燈停止或續行 | 停止或續行輛數／黃燈初亮時位在指定接近區且可觀測的車輛 | 當時速度、距停止線、相位長與前後車。分別量靠舒適制動可停、可通過，以及兩者皆困難的區間 |
| 紅燈越線、闖入或右轉 | 各類事件數／遇上同類禁止行向且有有效觀測的抵達旅次 | 首次越過停止線、實際進入路口、紅燈中侵占穿越區及已准入後才繼續清空各有事件。台灣交通部函釋也區分越線與闖紅燈的認定情境。 [交通部函釋](https://motclaw.motc.gov.tw/webMotcLaw2018/SLaw/Print?soid=4246) · [處罰條例第 53 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040012&flno=53) |
| 閃紅或「停」的停讓 | 未完全停止數／需停且在控制界限前可觀測的車輛；另量停車後未讓行／有優先來車互動 | 停穩、滑行、先停再讓是不同結果。實地低速容許值依相機精度設定，需報門檻 |
| 逆向越線及禁止變換、占用 | 違反所適用標線的車道轉移／可觀測的相關路段旅次；禁止區停留／可觀測的接近機會 | 車種、受管制方向、可看到的線況及相鄰設備。分開報車身短暫跨線、完整轉移和停留 |
| 行人早進、闖入或車輛未讓 | 行人紅燈開始穿越／有效遇紅燈的行人；車輛未讓／有效且應讓行的車人相遇 | 行人開始、已進入、到達中途安全島和清空分開。車輛停讓按穿越區及車人是否同時接近判斷 |

警方通報事件還受取締範圍、採證與分類影響。通報總量適合檢查事件種類或歷史變化，遵守率用同期影片或軌跡補足未違規的機會分母。按地點、攝影時段或號誌週期分群估計區間，報告缺測與遮擋，並保留站點作外部驗證。 [交通問題與實務驗證](traffic-problem-validation.md)

### STOP 與閃紅的滑行越線對照

`closed_loop.stop_compliance` 可設定 `seed`、`approach_m`、`max_roll_speed_mps` 和 `rolling_willingness_by_type`。車輛進入接近範圍時，以同一旅次 ID 和種子取樣一次意圖。選擇滑行的車輛仍須在越線步降到上限，並通過行人、主道優先、衝突占用及下游檢查。在停止線前實際停車後沿用一般停等程序。一般 STOP 與閃紅可使用這組設定，四向 STOP 另以 `allow_all_way: true` 啟用。

同需求包括六輛汽車、六輛機車遇到支線停讓，另有一輛主線車和一位行人。每組 14 趟全數完成，逐幀檢查無車身重疊。混合組將汽車和機車的滑行意圖機率分別設為 0.35、0.75，越線速度上限是 1.5 m/s。

| 合成條件 | 滑行意圖 | 實際滑行越線 | 被交叉車流或行人攔下 |
| --- | ---: | ---: | ---: |
| STOP 全守規 | 0 | 0 | 0 |
| STOP 混合 | 8 | 6 | 2 |
| STOP 全選擇滑行 | 12 | 10 | 2 |
| 閃紅全守規 | 0 | 0 | 0 |
| 閃紅混合 | 8 | 6 | 2 |

`stop_sign_compliance_decision`、`stop_sign_roll_blocked` 和 `stop_sign_violation` 分別記錄意圖、阻擋與實際越線。通過事件保留 `entry_source: "rolling_stop"`，閃紅另附號誌群組。表中的比例與速度是合成條件，實地遵守率、安全接受間距及車種差異列為 **[現地保留]**。 [合成回歸](../research/corridor-stop-compliance.test.mjs)

```powershell
node research/corridor-stop-compliance-demo.mjs
node research/corridor-stop-compliance-demo.mjs --case signed-mixed --export .\stop-compliance
node research/corridor-cli.mjs .\stop-compliance\manifest.json
```

### 四向 STOP 的滑行越線對照

啟用四向模式後，每步仍只允許一輛車取得進口通行。已停妥且能通過的車優先。可能滑行的車須能在越線步降到設定速度，並等衝突區與下游有空間。越線與阻擋事件附 `all_way_stop_id`。

| 合成條件 | 滑行意圖 | 實際滑行越線 | 完全停車 |
| --- | ---: | ---: | ---: |
| 全守規 | 0 | 0 | 6 |
| 車種混合 | 4 | 2 | 4 |
| 全選擇滑行 | 6 | 2 | 4 |

三組各完成六輛車與一名行人的行程，步間掃掠無重疊。全選擇滑行組中，行人占用時擋下一輛有滑行意圖的車，該車停妥後才通過。 [合成回歸](../research/corridor-stop-compliance.test.mjs)

```powershell
node research/corridor-stop-compliance-demo.mjs --case all-way-rolling --export .\all-way-compliance
node research/corridor-cli.mjs .\all-way-compliance\manifest.json
```

### 實線遵守與施工禁跨

用相同 15 趟需求比較全守規、車種混合、全有跨越意圖及施工禁跨。七輛探針遇到同道慢車，其中一組另有鄰道快速後車。兩車道每道寬 3.5 公尺，案例將標線放在中間。混合組的汽車和機車意圖機率分別為 0.35 和 0.75，屬合成輸入。

| 合成條件 | 嘗試意圖 | 車身中心實際越線 | 完成轉移 |
| --- | ---: | ---: | ---: |
| 全守規 | 0 | 0 | 0 |
| 車種混合 | 4 | 4 | 4 |
| 全有意圖 | 7 | 6 | 6 |
| 施工禁跨 | 7 | 0 | 0 |

混合組越線包含 1 輛汽車及 3 輛機車。全有意圖組仍會因鄰道後車及可前進距離不足而等候，施工禁跨攔下全部新換道。四組皆完成需求，逐幀及換道步間檢查無重疊。越線指模擬中車身中心越過設定界線，首次車身邊緣越線須另外量測。實際遵守率與區段標線位置列為 **[現地保留]**。 [核心標線設定](corridor-strategic-lane-change.md#機車主動換道)

```powershell
node research/corridor-marking-compliance-demo.mjs
node research/corridor-marking-compliance-demo.mjs --case mixed --export .\marking-compliance
node research/corridor-cli.mjs .\marking-compliance\manifest.json
```

## 首批研究對照

| 原始研究 | 可在 Junction 重現的問題與限制 |
| --- | --- |
| **李庭緯（2021），台灣黃燈續行** | 表 5.1.1 的 514 輛續行樣本中，93 輛在紅燈初亮仍位於停止線上游並被研究歸為闖紅燈（約 18%）。可對照綠轉黃的接近速度、停止線距離、相位長與跨線時間。這是續行車樣本中的比率，另需收集已停的車輛以估一般停／行機率。 [原始論文](https://www.iot.gov.tw/uploads/asset/data/66fd111a08577718c2cfadf1/%E8%99%9F%E8%AA%8C%E9%BB%83%E7%87%88%E4%B8%8B%E7%BA%8C%E8%A1%8C%E6%B1%BA%E7%AD%96%E5%88%86%E6%9E%90.pdf) |
| **Gates 等（2007），黃燈猶豫區** | 六個美國路口的影像按到達時間比較先停及後續行車。重現「同一車速下只改距離」及「同一距離下只改車種、鄰車」的對照。反應與減速度分位數僅供方法與先驗範圍，需用台灣汽機車校正。 [原始研究](https://doi.org/10.3141/2030-05) |
| **Pai 與 Jou（2014），桃園自行車過路口** | 原研究以影像分群直接闖入、停或減速後伺機通過、等待放行。模擬可同時保存先停再越線、直接越線和等待綠燈。車種適用性限於所觀測的自行車及當地路口。 [原始研究](https://www.sciencedirect.com/science/article/pii/S0001457513003618) |
| **台灣機車停等區觀測** | 以影片核對停等區與停止線占用、其他車種侵入及綠燈起步交織。區內按車種、到達先後、預計轉向及可用面積記錄，與兩段式待轉分開。 [原始論文](https://ir.lib.nycu.edu.tw/bitstream/11536/50042/1/250301.pdf) |
| **FHWA 行人早開與保護左轉評估** | 原研究使用實務前後事故資料及經驗貝氏比較。Junction 先固定需求、路口及穿越線，改動行人早開與左轉時相，對照同類車人相遇、等候與近衝突。事故效果另依長期觀測驗證。 [原始報告](https://highways.dot.gov/sites/fhwa.dot.gov/files/FHWA-HRT-18-044.pdf) |

首批實作驗收可從「圓紅搭轉向綠箭頭」、「黃燈車頭尚未越線與車尾已在清空」、「閃紅支道遇閃黃主道」、以及「機慢車停等區與兩段式待轉區」四組開始。先用固定的合成軌跡核對每次決策與計數。實測可用相位同步的地點比較雨天、路型、車種與等待長度，避免將不同場景的遵守差異直接歸因於單一設備。 [天候與可見度驗證](weather-visibility-validation.md)

## 已可執行的停止線觀測

離線計數器使用同一套核心地圖、號誌時間軸和軌跡格式。用一般重播套件可計數同意使用的實測軌跡，也可在相同幾何與相位下跑走廊閉環。每個進口需明確指派車道、停止線、唯一的控制群組，以及以公尺表示的接近範圍。例如可為內建合成重播的東向進口建立下列 `approach-bindings.json`。

```json
[
  {
    "lane_id": "eastbound-in",
    "stop_line_id": "stop-eastbound",
    "signal_group_id": "ew",
    "approach_distance_m": 15
  }
]
```

```powershell
node research/signal-compliance-cli.mjs manifest.json approach-bindings.json
node research/signal-compliance-cli.mjs --closed-loop corridor-manifest.json approach-bindings.json
```

- `approach_arrivals` 是進入指定接近區的計數，`stop_line_crossings` 是車頭越過該段停止線的計數，均按紅、黃、綠或未知分列。若該進口有閃光時段，會另外分列 `flashing_red` 及 `flashing_yellow`。每一軌跡、每一進口量一次觀測通過。紅燈時才進入接近區的車，後來可在綠燈越線。
- `first_red.exposed` 計入紅燈期間已在接近區的軌跡，也包括相鄰兩次穩定紅燈觀測間確認通過接近區並越線的軌跡。可確認在該次紅燈越線或觀測到紅燈結束仍留在線前者計入 `observable`，缺測和截尾另列 `unobservable`。計算條件比例時用 `crossed_red / observable`，同時報可觀測比例。無有效分母就留空。
- 事件保存前後觀測步、適用相位、相位來源及可估計的時間。處於燈號轉換、缺少樣本或高度不一致的事件以不確定性保留。判定使用有限停止線、方向、依局部坡面推算的車頭中點與設定的高度容許值。建議先以手動標註檢查起點範圍、相位同步和三維定位。

目前計數支援汽車及機車、單一圓燈群組控制同一進口的所有行向，輸出用於研究觀測。差異化箭頭、多次循環通過、執法分類、行人規則與可校正的遵守行為仍待擴充。

### 紅燈期間淨空後嘗試越線

走廊場景可選用 `closed_loop.red_entry_behavior`，以 `seed` 和車輛 ID 指派固定的嘗試傾向。`willingness_by_type` 的設定值是該車種取得嘗試傾向的比例，介於 0 至 1。隨機指派與車輛更新順序獨立。`min_red_s` 設定紅燈起始後的最短時間，`clear_s` 設定連續可前進的秒數，`approach_m` 限定停止線前的適用區域。規則只在連續黃燈或綠燈轉紅、且可在時間表確認起點的固定相位生效。外部燈號覆寫、單組故障與保護接管不符合此版本的判定條件。

核心用路徑上的車距與既有閘門，判定車頭到停止線後方 1 公尺的空間。每步重新檢查，若空間不足便重新計算連續淨空時間。達門檻時，既有紅燈越線條件可接受當步候選。封路、行人與平交道占用、交叉動線互斥、跟車、下游接收限制仍參與同一步決策。成功越線的 `vehicle_signal_violation` 帶 `red_entry_source: "behavior"`。適用的軌跡與條件仍需獨立場址驗證。 [高雄配對設定與結果](amit-cross-site.md#淨空後紅燈越線的閉環對照)

也可用 `attempt_rate_per_s_by_type`，為每個車種指定非負的每秒嘗試率。每車每次紅燈從種子、車輛、號誌、行向和紅燈時序取得一個可重播的指數分布門檻。通過距離、紅燈時間與連續淨空門檻後，才累加可嘗試的秒數。路徑再次受阻時停止累加，重新滿足連續淨空門檻後續計。同一設定只接受一種抽樣方式。成功越線仍取決於上述保護，以及核心實際推進到停止線的時刻。 [實測估計與異地比較](amit-cross-site.md#按淨空時間估計紅燈越線率)

### 黃燈初亮的止行判斷

`closed_loop.yellow_commitment` 可選用 `reaction_s`、`comfortable_deceleration_mps2` 和 `max_red_carry_s`。以已知綠轉黃的第一個樣點為決策時刻。舒適煞停距離是反應期間的行駛距離加上煞車距離 `v² / (2a)`。可用減速度 `a` 取車種煞車上限與設定舒適減速度的較小值，再乘上當步抓地係數。若停止線比這個距離更近，且按目前車速可在已知黃燈及設定的有限續行窗內越線，車輛可以續行。反應時間用於此決策，個別煞車和加速度仍由核心在每一步求出。 [FHWA 猶豫區研究](https://www.fhwa.dot.gov/publications/research/operations/ITS/06108/04.cfm) · [李庭緯，號誌黃燈下續行決策分析](https://www.iot.gov.tw/zh_tw/archive/dissertation/dlist/-82602932)

每步都檢查前車、行人、封路與交叉動線。任一條件阻斷後取消續行。預設在黃燈初亮後抵達的車依一般號誌停等。續行越線的 `signal_pass` 附 `entry_source: "yellow_commitment"` 與實際決策時的燈色。如果越線時已轉紅，同步發出 `vehicle_signal_violation`，其 `red_entry_source` 為 `yellow_commitment`。這個選項可在合成場景改變黃燈長度並保留不同決策的輸出。 [桃園與高雄比較](amit-cross-site.md#黃燈續行與早紅越線)

選填 `evaluate_on_entry: true` 時，提供車頭入場里程與正速度、並在請求步準時入場的車，也可用當下姿態和剩餘黃燈時間作同一判斷。相鄰的同色黃燈區間視為一段。車輛需符合原煞停條件，入場時須通過對前車、封路、衝突動線和下游空間的檢查。排隊延後放行的請求適用原本的入場規則。實際越線可在 `signal_pass.yellow_decision_origin` 辨識為 `boundary_entry`。 [桃園與高雄對照](amit-cross-site.md#黃燈入場與排隊對紅燈暴露的影響)

### 閃紅停車觀測

`first_flashing_red` 觀測每輛車在各進口遇到的第一個閃紅時段。閃紅越線前，如果有連續兩幀顯示車頭距線不超過 2 公尺，且車速皆不超過 0.2 m/s，計入 `stop_observed`。可用進口綁定的 `flashing_red_stop_distance_m` 和 `flashing_red_stop_speed_mps` 依軌跡定位及速度精度調整門檻。預設距離同時受接近區長度限制。

有從進入接近區或閃紅起始開始的連續觀測，且沒有達到低速門檻的樣本，計入 `no_stop_observed`。孤立的低速影格、跨相位越線與無法補足的觀測缺口列為 `unobservable`。觀測到相位結束仍停留在線前的軌跡另列 `stayed_upstream`。比較時同時報 `no_stop_observed / observable_crossings` 及可納入分母的軌跡數。這個取樣規則可能漏掉影格間的短停，並且只量停車，讓行優先車的判定需另一項指標。

合成閉環對照中，閃光組兩筆支線通過都量到停車，一筆幹線通過分類為閃黃。穩定運轉組使用相同六筆需求，六筆均在綠燈越線。這可核對觀測器與核心輸出，實際閃紅未停比例需要相位同步的現地資料。 [閉環及重播指令](../research/signal-compliance-cli.mjs) · [兩組對照](../research/corridor-flashing-demo.mjs)

```powershell
node research/corridor-flashing-demo.mjs --case flashing --export .\flashing
node research/corridor-flashing-demo.mjs --case steady --export .\steady
@'
[
  {"lane_id":"west","stop_line_id":"major-line","signal_group_id":"major-signal","approach_distance_m":30},
  {"lane_id":"south","stop_line_id":"minor-line","signal_group_id":"minor-signal","approach_distance_m":30}
]
'@ | Set-Content -Encoding utf8 .\flashing-bindings.json
node research/signal-compliance-cli.mjs --closed-loop .\flashing\manifest.json .\flashing-bindings.json
node research/signal-compliance-cli.mjs --closed-loop .\steady\manifest.json .\flashing-bindings.json
```

## 從人行道接入行穿線

步行旅次沿人行道到路緣時加入既有行穿線佇列。紅燈或衝突動線尚有車身時，行人停留在路緣。通過後從另一側繼續沿人行道，抵達目的地才離場。兩處行穿線的測試涵蓋紅燈、已入場車、反向穿越及外部物理接管。單獨的汽機車配對測試保留同一車流，加入步行旅次後，先行汽車在兩組皆於 6.2 秒進入動線。行人於 8.1 秒開始穿越、12.1 秒清空，後方機車由對照組的 9.0 秒改為 12.9 秒進入。

下列合成場景的步行需求在 20.1 秒出發，於 35.1 秒進入行穿線，39.8 秒離開行穿線，41.8 秒到達目的地。既有核心以行穿線內的車流衝突帶決定何時放行車輛。這組數字檢查同一套車流、號誌和場景輸出的時序。桃園 A05 的選址匯入另有青溪三路無號誌及朝陽街有號誌的案例。 [朝陽街重跑](map-site-generation.md#朝陽街號誌斑馬線)

```powershell
node research/corridor-red-pedestrian-demo.mjs --case itinerary --export .\walking-itinerary
node research/corridor-cli.mjs .\walking-itinerary\manifest.json
node --test --test-name-pattern 'one pedestrian itinerary|routed pedestrian' research/corridor-crossings.test.mjs research/corridor-crosswalk-weather.test.mjs
```
