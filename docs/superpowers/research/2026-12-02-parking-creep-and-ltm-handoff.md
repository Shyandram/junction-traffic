# H3｜入口排隊爬行與 LTM 微觀視窗無法移動

兩個現象都因切換跟車模型而顯現，作用的位置不同。停車場的瓶頸是閘門服務率，爬行會讓「已停住」的計數漏掉等待車；LTM 則是上游放車與下游真正准入之間存在 pending 狀態，而移窗無法接收這種狀態。本分析讀取 f56ec1b 程式、既有合成案例的診斷與 Actions 紀錄，未重跑長模擬。

## 1b-W｜有隊伍，車輛仍在移動

- **需求與服務。** 每 40 tick 有一輛入場車，dt=0.1 s，即每 4 s 一輛。每個閘門服務 120 tick。兩個閘門理想平均每 6 s 收一輛（600 輛/h），低於入場需求 900 輛/h；三個閘門的名目能力為 900 輛/h。這是平均能力，並非兩閘門嚴格每隔 6 s 交替。程式以 entering 陣列佔用服務位置，到 ready tick 才移出。見 research/corridor-parking-experiment.mjs:5–10、45–52、78–88，corridor-parking.mjs:63–76。
- **同樣需求，不同速度軌跡。** Diag K（Actions 46692736158）在 off 下每 500 tick 抽樣，雙閘門的入口道入場車從 13 到 50 輛；這是入口車數，未要求低速。普查記載此段每個取樣時點均無車低於 0.5 m/s。另有逐 tick 的 peak_public_queue（wait_reason=queue）：off 為 0，pre-g27 雙閘門為 9，三閘門兩組皆 0。抽樣不足以聲稱每輛車在每個 tick 都快於 0.5 m/s。見 census-task-5.md:428–449，corridor-parking-experiment.mjs:137–145，scratch diag-1b-t5.test.mjs:33–50。
- **速度如何維持。** [推導] 每放走一車約騰出 6.3 m，以 6 s 的平均服務間隔換算，佇列前進約 1.05 m/s。off 的 leaderBrakingSpeed 使用前車的速度與煞距；最後貼近至靜止的機制只在前車速度恰為零、間距速度約束低於 restSnapMps 等條件下介入。前車再度移動，後車就可能在尚未貼停前恢復跟進。這與診斷的低速爬行相容。沒有逐 tick 綁定項，不能據此認定每一次爬行都由同一限制造成。見 corridor-leader-braking.mjs:23、corridor-longitudinal.mjs:25–42。
- **判讀與設計。** 需求超過服務能力足以解釋隊伍成長；「慢行是否失真」則需要相同入口佈局、服務節奏的獨立停走軌跡。現有 1b-W 已保留「完全停住」指標並用低於 2 m/s 的入場車另量慢排，2 m/s 僅是報表定義。建議保留兩者，另以既有軌跡量每車零速停留時間、連續慢行時間，以及距前次放行的時間；兩／三閘分開。候選行為方案是加入可辨識的起步反應或停走遲滯，須先證明前車已停夠久而後車仍錯誤前進，再送簽。延長模擬只會看到需求結束後排空，直接改服務率則改變了研究問題。見 corridor-parking.test.mjs:161–193。

## 1b-X｜能交出去，不等於能進入下一段

下表直接核對 Actions 46695996449 的 suite-js.tap:24–25（本機 .verification/ci-1b-diagM4/suite-js/），與 scratch diag-1b-t5.test.mjs:196–230 的採樣方法。此處「視窗」指哪幾個路段由微觀引擎模擬；模擬時鐘一直前進。

|tick|trip-0-11 與區段狀態|可判讀的結果|
|---|---|---|
|1400、2480|1400 時 off 比舊組超前 9.3 m（266.6 對 257.3），速度 12.3 對 11.9 m/s。2480 時 off 在上游段 394.8 m，舊組 352.8 m。|跟車差異使兩組在封閉開始時位在交接線的不同側。|
|約 2489–2490|2490 的 off 已是 chunk 2 的 pending，request_tick 仍是 213；該段 last_entry_tick=2489，headway=19。|2489 是該段上次准入時刻；不能據此說該車在 2489 已准入。它最早可用的下一個名目時刻為 2508，落在封閉期間。|
|2500–4650|封閉排程為 [2500,4650)。2500 的微觀觀測已列封閉，2510 的 LTM 取樣也已列封閉。2740 時該段 queue=3、holes=8、storage=50，off 的該車仍 pending。|有儲車空間仍可因封閉而禁止入場。2750 要把 chunk 2 劃進微觀視窗，因此 backlog guard 拒絕。|
|2750、4000、5200|原請求依次為 −1、−3、−2；off 第一個移動沒完成，後兩個能成功。pre-g27 在 2740 位於上游 397.8 m，速度 0；移窗後等 closure。4020 的採樣已在 **chunk 1** 的 meso 隊列。|不是全部移窗都失效。後續請求會取代待執行的目標；4020 不表示原車已通過當時封閉的 chunk 2。|
|4660–5240|4660 已開放且 last_entry_tick=4651，該車仍 pending；5200、5220 仍 pending，最近准入 tick 分別為 5183、5202。5240 在 chunk 2 的 queue，last_entry_tick=5240。|開放後持續有車入場。程式讓區段轉入先於 pending，同一 tick 只准一個來源，pending 亦按 FIFO。M4 未列每名競爭者，無法把這 590 tick 全歸因於某一條隊伍。|

**交接機制。** exploration-corridor.mjs:379–410 先推進下游，再以 entry_slots 給微觀 receiving_slots。微觀車跨界後從 micro 移出，經 handoff 在下一步送往 meso.pending。meso-ltm-network.mjs:171–179 的 entry_slots 扣現有車、holes 及 waiting；真正可入場另外要求 tick−last_entry_tick ≥ headway_ticks、入口開放且有容量（:207–210、278–284）。因此空間可用不代表已預約下一個入場時刻。排隊等待本身符合兩層目前的規則。

**視窗拒絕的精確位置。** exploration-window.mjs:106–112 遇到「pending 的入口在新微觀窗內且不是 feeder」就 return null。此例沒有 feeder，chunk 2 正好在目標窗內。M2 已證明大部分同窗取樣可重建 queue 與 holes；個別取樣另有車跨界，無法解釋連續 40 次拒絕。第一次請求持續被擋，直至新請求覆寫（exploration-corridor.mjs:332–348、370–375）。這是跨尺度所有權的表達限制；早到和封閉把它顯露出來。不能直接刪 guard：內部入口待入車的路徑、排隊順序和准入時鐘都要有接手者。

### 供簽核的兩個修正方向

|方案|能解決的情形|代價與需驗證之處|
|---|---|---|
|A．微觀出口取得下一步 meso 的實際准入保留後才移交|可阻止「剛交出便遇封閉或尚在 headway」的新 pending；車仍由 micro 表示，閉道時可以停在上游。建議先做單一接口的可行性對照。|須把下一 tick 的 closure、headway、holes、FIFO 與其他 transfer 競爭一起納入，防止一個 slot 雙重承諾。只偷看下一時刻或只減一個 nominal slot 不夠。既有 checkpoint 中的 pending 與其他 pending 來源仍需處理。|
|B．移窗時把 pending 搬成「保留原入口的待入車」|可處理既有 backlog，包含還原與直接進入內部入口的需求，對窗口移動較完整。|需要內部入口的所有權、FIFO 次序、原 request_tick、最早可進 tick、區段時鐘與容量語意；不能當成已在微觀路面的車，也不能當作新需求。跨後端 checkpoint 及反向移窗成本較高。|

[建議] 先用 A 與現況做合成對照，另保留一個「一開始 checkpoint 已有 pending」案例以決定是否需要 B。驗證封閉前一 tick、重開第一個可授權 tick、有競爭 transfer、窗口連續改目標；逐 tick 核對每個 ID 恰有一個所有者、原 request_tick、流量守恆、holes/時距與後續重播一致。現有守恆與唯一性斷言在 exploration-ltm-window.test.mjs:113–125。試驗上的延後移窗可觀察，但不能解決持續需求的 backlog，1b-X 已知失敗仍照登記處理。
