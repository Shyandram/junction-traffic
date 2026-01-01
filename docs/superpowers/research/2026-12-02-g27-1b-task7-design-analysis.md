# H1｜Task 7 煞車、越線與車身接觸設計

分析基準為 4f40dce 的程式、f56ec1b 的 census-task-6.md 表 1、3–6，以及 progress.md 末段 1b-Y/Z/AA、SR-2。以下為實作地圖及 [推導]，不是新增規則的核准。Task 5 最終 Actions 46696782852 已過；Task 7 尚無實測。舊 plan:100–107、229–260、864–1042 是分類與測試來源。下文 W＝research/corridor-world.mjs，N＝native/core/longitudinal.cpp；其他 corridor-* 名稱位於 research/。行號對應上述版本，Task 6 落地後應以函式名定位。

## 判定時序

在同一次取樣保留每個限制的來源、實例、綁定項與幾何位置。跟車用的 room 扣靜止間距，碰撞用的 contactRoom 不扣。令 D＝max(0,v−cap·dt)·dt，僅當 D > contactRoom + 現行 tolerance 才有 R22；等號不觸發。未超越時仍須檢查 plannedSpeed·dt ≤ contactRoom+tolerance；只侵入靜止間距記 gap_intrusion。例：靜止車尾剩 2 m、靜止間距 2 m，當步走 0.5 m 只會侵入間距。前車移動時採公布型錄煞車能力（1b-Z），追車自身 cap 取當步抓地力。[推導] 規則線與車身同時出現時，不能由相同 wait_reason 或最小的舒適 room 猜接觸對象；保留實際越過的界線及車身 ID。兩個物件同時接觸的排序與歸屬如無既定規則須送簽。

## 表 1 的逐列落點

每列格式為「普查號｜JS／batch C++｜R22 界線 → 事件 → 接手」。距離以同一路徑上的界線減本車步首車頭；標為中心的欄位改用中心減中心。B＝車尾加 max(0,vL−bL·dt)·dt，靜物取當前後緣。G＝W:1027、1401 產生 gate，N:284–334 判 entry、owner、storage，W:1566–1573 解碼。L＝W:1288–1292、1694／N:226–269。J＝共用 JS 世界層，native 模式亦走該路徑。事件名在 plan 與 census 不同者以下列出別名供收斂；同一超越只發一次。表中「缺」指現行沒有越線後規則，保留事件與原有觀測，任何新行為另簽。

|列|JS／C++|R22 目標 → 事件 → 接手|
|---|---|---|
|1.1|L|在路車 B → queue_overrun → 外因雙車用 Y|
|1.2|L|事故 interval.from → road_incident_overrun → exposure、C-58|
|1.3|L，roadside-stops:221|行人 B → pedestrian_overrun → predictObstacleTakeovers|
|1.4|L|物件 B → object_overrun → 同上|
|1.5|L|故障車 B → stalled_vehicle_overrun（普查 disabled_vehicle_overrun）→ 已注入的物件走物理，仍屬 corridor agent 則依 Y|
|1.6|L|停止物 B → roadside_stop_overrun → 物理 actor 接手；純地圖停靠物缺|
|1.7a|W:916／G|排程封閉入口 → closure_overrun（線）→ lane_closed/reopened 只通知，闖入處置缺|
|1.7b|W:916,1996／G|事故封閉入口 → closure_overrun（區域）→ 既有事故暴露|
|1.8|W:917／G|行穿線入口 → pedestrian_crossing_overrun → 缺；行人車身另見 1.3|
|1.9|W:918／G|禁轉入口 → turn_restriction_overrun → 缺|
|1.10|W:922／G|封閉平交道入口 → rail_overrun → rail_crossing_enter/train_conflict|
|1.11|W:923／G|預告號誌線 → rail_pre_signal_overrun → rail_crossing_enter|
|1.12|W:925／G|緊急讓行入口 → emergency_yield_overrun → 只有 request/released，闖入處置缺|
|1.13|W:931,938／G|紅線 → red_overrun → signal_pass；非預定闖紅的 violation 接線缺。黃燈見下|
|1.14|W:1004–1026／G|退縮停線 → 同 1.13；退縮線與真正穿越入口分別記位|
|1.15|W:932／G|待轉入口 → waiting_area_stop_overrun → 缺|
|1.16|W:1044／G|待轉區滿的入口 → waiting_area_full_overrun → 缺|
|1.17|W:1045／G|單線入口 → single_lane_control_overrun → singleLane.commit/enter|
|1.18|W:988／G|entry−setback → single_lane_yield_overrun → 實際進入時 single_lane_enter|
|1.19|W:988／G|同上 → single_lane_control_overrun → 同上|
|1.20|W:944／G|停牌線 → stop_sign_overrun → stop_sign_pass/violation|
|1.21|W:944／G|路口停線 → junction_stop_overrun → junction_pass|
|1.22|W:944／G|紅燈右轉停線 → right_turn_on_red_stop_overrun → signal_pass|
|1.23|W:947／G|全向停線 → all_way_stop_overrun → stop_sign_pass 帶 all-way ID|
|1.24|W:1051／G|admission 衝突入口 → conflict_overrun → 缺|
|1.25|W:977／G|輪放入口 → junction_alternation_overrun → junction_pass|
|1.26|W:970,980／G|讓行線 → yield_overrun → yield_pass|
|1.27|W:1061／G|owner 衝突入口 → conflict_overrun → 缺；進區碰車另判|
|1.28|W:1070／G|permit 衝突入口 → conflict_overrun → 同上|
|1.29|W:1075／G|待轉盒內排隊者 B → waiting_area_blocked_overrun → Y|
|1.30|W:825,839–884／N:290|儲車規則入口 → downstream_queue_overrun → 缺|
|1.31|W:848–860／N:293–311|保留空間入口 → 同 1.30|
|1.32|W:864／N:312|接收道太短的入口 → 同 1.30|
|1.33|W:866,884／N:313|接收道車身 B（換算到本車路徑）→ downstream_queue_overrun → Y；內生接觸列 T3|
|1.34|W:1715／J|停車段末中心 limit → parking_gate_overrun → W:1747 限位，設施越界處置缺|
|1.35|W:1718，filtering:147／J|機車帶末端 → filter_merge_overrun → filter_end|
|1.36|W:1723／N:338|道路終點中心 limit → boundary_overrun（普查 boundary_queue_overrun）→ limitFrozen 或合法離場|
|1.37|W:1713／N:370–381|匯流區起點 → merge_overrun → U9 轉移保留|
|1.38|W:1712／N:370–381|匯流規則線 → merge_overrun → U9；有實體時另驗車身接觸|
|1.39|W:1697–1706／J|目標道 B、控制線、終點或 path 線依最緊項 → lane_change_target_overrun → Y 或原項接手|
|1.40|W:1714／N:345–361|路徑區起點 → path_overrun → U9；實體接觸依表 6|
|1.41|W:1143,1724／J|requiredTransfer.hold → required_lane_change_overrun → missedExitDestination/missed_exit|
|1.42|W:1717／N:383|避難停線或段末中心（stopFront−half）→ vehicle_failure_overrun → finishVehicleFailureStop|
|1.43|W:1725，transit:46／J|站位 → transit_stop_overrun → 缺|
|1.44|W:1695，emergency-passage:408／J|機車淨空的約束車身 B → seam_clearance_overrun → seam_filter_retreat；實體外因接觸用 Y|
|1.45|W:1696，emergency-passage:404／J|通道段末 → passage_clearance_overrun → 缺；若實際限制為車身，按 SR-2 另判|
|1.46|W:1721，waiting-areas:365,381／J|槽位中心−本車中心 → waiting_area_stop_overrun → 缺，越線不代表已停妥|
|1.47|waiting-areas:367／J|當前待綠位置，距離 0 → waiting_area_next_green_overrun → 缺|
|1.48|W:1027，waiting-areas:361–382／J|出口線上求 gate → 繼承 1.7–1.33 的來源與接手；假想車頭不觸發 yellow_go|
|1.49|W:1566–1572／N:211–214,467–472|BoundaryHold → 1.36|
|1.50|同上|BoundaryExit → 合法出口，無 R22／無越線事件|
|1.51|同上|GateHold → 1.7–1.29，需攜帶 gate 實例|
|1.52|同上|DownstreamHold → 1.30–1.33，需攜帶綁定項|
|1.53|同上|ConflictHold → 1.27/1.28|
|1.54|同上|PathHold → 1.40|
|1.55|同上|MergeQueue → 1.38|
|1.56|同上|MergeYield → 1.37|
|1.57|同上|ZipperPace → 原 zipper_pace，無 R22|
|1.58|同上|FailureHold → 1.42|
|1.59|同上|StartHeld → 從靜止等待，無 R22|

## 表 3 的逐列轉換

「無」表示該站點本身不量 R22、也不合成越線事件；下一個正常行車步仍用表 1。凡 J 都是 JS 共用分派，不需在 native 核心另建世界狀態。

|列|JS／C++|接觸距離、事件與動作|
|---|---|---|
|3.1|W:3118–3123／J|已發生區域重疊，依 AA 停住，roadIncidentContact 豁免；每次新暴露記一次外因碰撞。Y 所生事故沿用同一接觸識別，避免重算。|
|3.2|waiting-transfer:219–228／J|無，waitingTransfer 的路徑時鐘豁免；blocked 中途減速另見下方歧異|
|3.3|W:3129／J|無，同一 transferCap 驅動時鐘，套 3.2|
|3.4|W:1551,1747，longitudinal:42／N:107–109|中心到 limit；遇 1.36 記 boundary_overrun，限位期間才用 limitFrozen|
|3.5|W:3115，physics-return:154／J|無，physics_return 所有權交回，physicsHandover|
|3.6|W:2677／J|無，交給物理時移除 corridor agent，physicsHandover|
|3.7|W:1762–1763／N:392–394|無，只有原速為零能 StartHeld；沿用 queue-start:51|
|3.8|W:3148,3153／J|無，boundary_transfer 或 despawn 消耗所有權|
|3.9|W:2284–2380,2415／J|無，spawn 初始化；外部入場之後面對的實體另走表 1|
|3.10|W:1945,2115,2174／J|匯入本身豁免；外因重疊以車身界面定位，後續走 Y 或相應限制|
|3.11|lane-change:587–600／J|無，finishLaneChange 重映射位置，以 laneChangeEnd 豁免|
|3.12|W:779,809,2797／J|無，route_changed／vehicle_reentry 後更換路徑|
|3.13|W:3180／J|無，parking.advance 消耗／新納入；換段以 routeChanged 或 admission 處理|
|3.14|longitudinal:30–41／N:93–109|Task 5 最後一段貼近停止本已守住能力，不新增事件或豁免|
|3.15|W:1690／N 的 free-speed 計算|速度上限先經能力下界，無獨立 R22 事件|
|3.16|W:1573,1752–1753，longitudinal:41–42／N:105–109|off 移除 room/dt 速度與位置雙重截斷，使用表 1 的 contactRoom、事件與接手；pre-g27 沿原路|

## 雙車接觸如何成為事故

1. [推導] 將 R22 的保守預測和實際接觸位置分開保存。分段或換道要把兩車投影到共用車道的局部 s 座標。若僅過保守預測車尾、實際前車仍向前，應保留預測事件；是否已可建事故不可任憑兩後端各自猜測，建議以實際掃掠接觸為建事故條件，送簽確認。外因接觸時依 Y 把後車前緣停在前車後緣，與碰撞前的能力煞車分開記錄。
2. N 回傳來源、目標、接觸位置與越線標記，W:1566–1573 的批次消費者及 W:1752 的 scalar 路徑都交同一個 JS 世界層提交。以兩個穩定 ID 的無序對、首次接觸 tick 和世界內命名空間產生可重播的 incident_id；同一 tick 按穩定鍵排序，先確定接觸姿態，再一次套用事件，避免批次順序改變結果。不額外抽亂數。
3. 現有入口為 corridor-physics-feed.mjs:388–389 → corridor-road-incidents.mjs:28–75 的 prepareRoadIncidents。可用現有 kind=obstruction、effect=closed；欄位白名單不接受 vehicle_ids。lane_ranges 必須有正長度，且每車道只能有一筆；零長度接觸點會被拒絕。僅整道封閉會進 byLane，局部範圍進 occupied。W:703–717 只在有正長度重疊時認定 exposure。[建議待簽] 事故事件保留精確接觸點，封閉範圍取碰撞車身當下在各車道的占用，清理沿用 cleared_road_incidents；這會影響鄰車與通行，勿自行選固定半徑。
4. W:2758–2762 更新暴露，W:3118–3123 處理 C-58。第一次接觸當步就定位；事故於共同提交點更新，下次建立占用索引時可見。R24 依 (agent, constraint instance) 的上升沿發一次，失去 binding 或停車結束；事故本身以無序對去重。後車已停時，同一對隔步持續貼合不重建，第三輛新車有獨立 episode。區域新增而引起第三車的暴露另記。物理 audit 與事件取聯集。不要把同一對車再以事故區 pseudo-pair 重複計數。
5. 清除入口確實存在（incident-recovery-demo:37–44），單獨 applied 不保證自動派遣拖車。[最小介面，待簽] 共用內部 contact→incident adapter 同時保留 incident_id 與兩車 ID，供既有救援控制器定位、派勤、拖離與清除；對照無派遣與已派遣場景，不自行指定服務時間。先查清作業完成事件及誰負責 clearance 才可宣稱全流程接通。
6. W:2139、2203 在普通與 exact restore 都先驗 footprint；W:2079、2223 初始化或替換事故狀態。舊 plan Step 3e 與 census 表 5.5 對「匯入重疊是否仍 throw」文字相衝。依 Y 建議 off 僅將可辨識雙車接觸轉事故，原格式、ID、範圍檢查仍保留，legacy 原錯誤不變。exact checkpoint 要能還原事故範圍、開放的 episode/去重鍵與待提交接觸，否則重播會遺失封閉或重發事故。版本相容（舊檔預設空）或明確拒絕不支援的遷移，兩種供簽核。測試切在接觸前、後及清除後，核對連續／還原後事件序列。

## U3、U9、黃燈的落點

- U3 在 step 步首對每一車的下一個未穿越 movement 取同進口、本車頭至 entry 間的前車，逐輛加 length+gap；排除自己與已計入 signal_owners reserved_length 的 ID。只在 JS 算一次。W:839–884 的 followerExitMovement 及一般 receivingEnd 兩條支線都要用；N:289–313 以相同欄值、相同加法次序與 tolerance 判定。不能增加實體長度或把 reserve 算入接觸距離。三車／兩空位、跨接縫 owner、並排不同 movement 是三個辨識案例。
- U9 的第一個問題是「越過保留線」，第二個才是「掃到實體」。merge-guard:462–480 與 N:404 對已確認的越線授予保留；path-conflicts:262–280 與 N:419 轉移 path side。空區只有越線與原有讓行；區內有實體則查車身及 onset。模型內生碰撞必須顯性列 T3。未涉及越線的所有權矛盾保留原 invariant。批次內後車需要看見當步前車已取得的保留，僅在 JS 事後改 event 不足。兩車同刻進區，建議先沿既有處理順序並以對調輸入的測例揭露歧義；若需新增路權排序則送簽。
- R25 在 W:991–1026、1027、1401 的真實接近路徑用當步能力與 canStopBefore 算黃燈；停不住就 yellow_go，每車／movement／黃燈一次。假想入場與待轉出口檢查不觸發。提前煞車採多步安全速度，R22 仍只檢當步越界。

## 預期測試變動與移交

|分類|預測及判讀|
|---|---|
|T1 外部固定值|依賴縱向軌跡的第三方快照可能移動，例如換道場景的固定到達 tick。先證明直接原因是縱向步進且原功能通過，再照 plan:100 辦理；G15 釘 legacy 的 run record 預期逐位元相同。|
|T2 本次改動的固定值|corridor-native-core.test.mjs:223,279,371、corridor-merge-guard.test.mjs:87 直接要求 safety_brake；舊案例保留，off 雙生案例檢查型別、onset、次數。黃燈、注入封閉、U9 與 C-58 各核對實際接手，不以「沒有舊事件」代替驗證。|
|T3 語意退步|模型切入或跨 movement 填滿後出現碰撞、控制失去服務、同 seed 分歧、JS／native 逐格不同、legacy 任一軌跡改動，都應定位首個不同步；不得改斷言吸收。沿用已登記已知失敗的獨立分類。|

Actions 驗證建議：先跑單步容差上下界、moving leader、黃燈三路、兩個 U9 空區／占用區、restore/contact/clear；再四組合做全套與 R17，off 帶 JUNCTION_G27_INVARIANTS=throw。原生 job stride、result flag、缺 ABI 的 fail-fast 和舊 15 參數 binding 也需測。從批次旗標反推 contact ID 會丟失同距候選；至少帶回 winning operand、實例 ID 與實際 contactRoom。任何缺接手列只登記待簽核。plan:1009 左右的 C-58 漸停已被 AA 取代；表 3.2/3.3 的時鐘豁免與舊計畫中途按能力減速是不同問題，建議請主控明定是否仍要改時鐘速度，勿擴大豁免到一般行車。

拖吊接線例見 corridor-towing-demo.mjs:26–34、corridor-towing.test.mjs:23–47：傷車先由 physics.disabled 登錄，拖車以 response_to 指向車輛，再用 physics.moving 的 tow_vehicle_id 形成 vehicle_tow_attached。作業中禁止提早 cleared；車輛移出後的 cleared 與道路事故 cleared_road_incidents 是兩個不同 ID 空間。建議控制器持有兩者的對應；事故 applied 單獨不足以重播整段救援。
