# 事故處置、單線雙向輪放與高速公路路肩

事故處置可用同一份同步記錄串起通報、封閉、救援車入場、現場指揮、清障及重開。場景也可在處置中回報救援車碰撞與再次封閉。研究時分記事故開始、封路、先遣車抵達、每條車道重開、最後應勤人員離場及流量恢復。這些時間的差值各自回答不同的交通問題。 [FHWA 事故管理時序](https://ops.fhwa.dot.gov/publications/fhwahop15007/chapter1.htm)

橋面範例另用同一批旅次和無事故基準比較首車通過、上游隊列和累計離場量的追平時刻。 [清障後的車流恢復](road-incident-feed.md#清障後的車流恢復)

## 特殊車輛與二次事故

可於任意步用同步 `arrivals` 指定 `response_role`。既有角色有 `police`、`ambulance`、`fire_engine`、`tow_truck`、`road_maintenance` 和 `incident_command`，一般路網選配亦接受 `engineering_rescue` 及 `hazmat_response`。選填 `response_to` 保存任務事件 ID，可連到事故、清障或勤務記錄。車體仍用原生車種，入場可給實際車長、車寬和車高。角色隨車輛在進場、通過、物理接管與離場時保留。有控制員的單線通道可選擇救援優先；一般路網另有選配的警示與避讓模型。 [同步欄位](synchronous-boundary.md#緊急任務與避讓)

合成案例中，山崩通報與警示錐封閉區一同生效。警車到達獨立的勤務入口後，下一步解除封閉，由指揮員規則控制單線雙向。消防車、救護車與拖吊車使用同一個共享通道。二次事故組於 5.9 秒回報拖吊車在狹路撞及外物，維持占用至 12.9 秒清除。這個事故接觸及清除時刻由情境指定。

| 量測 | 正常處置 | 拖吊車二次事故 |
| --- | ---: | ---: |
| 首次開放輪放 | 1.9 秒 | 1.9 秒 |
| 救護車進入共享通道 | 12.5 秒 | 19.6 秒 |
| 救護車出場 | 26.8 秒 | 33.9 秒 |
| 消防車出場 | 29.2 秒 | 36.3 秒 |
| 下層道路一般車出場 | 14.2 秒 | 14.2 秒 |

兩端在事故拖吊車占用時均無新車進入。清除後再等車尾及額外清空時間。兩組各 701 幀，分別重播兩次得到相同輸出。現階段警示錐以道路管制區表示，部署人員行走、錐體三維可見性及掛接受力仍待驗收。

### 單線通道的救援優先

在 `flagger` 或 `portable_signal` 的 `single_lane_sections[]` 填寫 `response_priority_roles`，可選 `police`、`ambulance` 或 `fire_engine`。有列入的來車仍須能抵達入口、接收車道未封閉且可容納整車。對向救援車可進入放行考量時，現行車隊停止新增入場，越過控制線的車先清空，然後等待設定的清空時間。兩端都有符合條件的救援車時沿用輪替順序。

可把 `yield_setback_m` 設在入口漸變段前。越過控制線就保留漸變段，並計入批次上限。到達共享路段才記 `single_lane_enter`。出口清空距離應涵蓋仍可能與對向交疊的路段。影格 `priority_response` 保存目前選中的救援來車。每次改變會發出 `single_lane_response_priority`，清除時將 `agent_id` 與 `movement_id` 設為空值。救援選擇與實際放行分別用這個事件和 `single_lane_phase` 核對。

| 合成案例 | 救護車進入共用段（秒） | 救護車離場（秒） | 一般後車離場（秒） |
| --- | ---: | ---: | ---: |
| 一般輪放 | 15.5 | 28.2 | 17.6 |
| 救護車優先 | 13.6 | 26.3 | 36.9 |
| 救護車出口暫時封閉 | 18.7 | 31.4 | 17.6 |
| 救護車優先且拖吊車二次事故 | 15.4 | 28.1 | 38.7 |

二次事故組從 5.5 秒占道至 12.5 秒，救護車在拖吊車清除並等待控制區清空後才進入。四組下層道路均於 14.2 秒離場，上層車身的逐步快照沒有檢出重疊。這些結果使用合成需求、指定的事故時間和清障時間，可用於稽核優先順序與管制時序。救援效益仍需實際勤務與一般車流資料驗證。

```powershell
node research/corridor-rescue-priority-demo.mjs
node research/corridor-rescue-priority-demo.mjs --variant second-crash --export .\rescue-priority
node research/corridor-cli.mjs .\rescue-priority\manifest.json --actions .\rescue-priority\actions.jsonl
```

### 緊急車輛避讓待實現清單

| 項目 | 已通過的合成範圍 | 待補 |
| --- | --- | --- |
| 緊急任務與個別察覺 | 同車一般勤務／緊急出勤，警鳴、警示燈、延遲、結束任務及不遵從。 | 其他法域、一般勤務禮讓、遮蔽下警鳴傳播與駕駛注意時窗。 |
| 一般路段主動讓道 | 直線靠右、相鄰線兩側避讓、條件式換道、單道緩彎，以及各自測繪的相鄰髮夾彎。 | 不規則超高、聲音傳播及路肩連續性。 |
| 路口讓行與恢復 | 可保留衝突入口、切換場景號誌，或在全向 STOP 路口讓已完成停等的救援車優先。已驗收行人、慢速車尾清空與下游空間限制。 | 其他無號誌優先規則、外部號誌控制交接及多路口救援勤務。 |
| 例外情境與觀測 | 合成阻礙清除後恢復、不同道路層級與多種可重播案例。 | 大型路網勤務、隧道與高速公路無足夠讓車空間、救援途中二次事故與多次接管的組合。 |
| **[現地保留]** | 以合成參數驗證時序、占用和重跑。 | 勤務時序、現地讓路分布、速度和急煞／接觸頻率。 |

臺灣首批避讓按任務狀態、警示和道路可通行空間判斷。一般勤務、校車禮讓及拖吊作業各自適用其情境規則。 [《道路交通安全規則》第 93 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040013&flno=93) · [第 101 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040013&flno=101)

### 一般道路的緊急車輛合成驗收

以同一批合成來車比較一般勤務、寬道路、窄道路、車道線兩側避讓、臨時障礙與紅燈路口。寬 4.6 公尺的單道及已配置的車道線組可越過前車，寬 3.2 公尺且空間不足的組別維持排隊。外側物件未清除時保留安全間距。已在路口的車輛和行人清空後，具資格的救護車可通過原本為紅燈的方向，記錄為 `emergency_priority`，衝突入口的保留在救護車尾離開後解除。

`map.emergency_passages` 每筆含 `id`、`mode`、`responder_lane_id`、`source_s_m`。`mode` 為 `same-lane` 或 `lane-line`，沿車道線行駛須另給 `adjacent_lane_id`。側向占用沿用車身外框和掃掠，車道線組會將橫跨的部分投影至鄰道。直線可使用經場景確認的同向平行道路和坡度。兩條彎道須同向且共享車道邊界。可用配對折點，或以 `surveyed_seam_tolerance_m` 設定測繪線形的接縫容差。

Studio 可從「核心 → 道路事件 → 一般道路緊急車避讓」生成套件。

```powershell
node research/corridor-emergency-demo.mjs
node research/corridor-emergency-demo.mjs --condition lane-line --export .\emergency-passage
node research/corridor-cli.mjs .\emergency-passage\manifest.json --actions .\emergency-passage\actions.jsonl
```

#### 緩彎避讓、回正與障礙

單車道緩彎用折線相鄰段的共同側移接合，保持車心位置跨折點連續，並增大前後及側向預留範圍。預留量按車身尺寸和附近折線方向差計算。預檢會拒絕與同一高度的穿越線、行人動線或其他道路接線相交的配置，動態占用也涵蓋折點外側的空間。範圍目前為縱向一致的單車道，每個折點方向變化最多 0.12 弧度，整條轉向變化最多 0.85 弧度。同道的機車側移或換道區須另用其他場景配置。

半徑 320 公尺的合成曲線中，寬 5.4 公尺、有警示且無障礙時，第 110 步完成超越。受阻組於第 130 步移除物體，第 159 步完成超越。關閉警示及寬 3.2 公尺的組別均未超越，任務結束後回正。四組同需求，逐影格及步間審計未檢出碰撞重疊。每步 0.1 秒。 [配置、折點連續性與重播回歸](../research/corridor-emergency-passage.test.mjs) · [合成對照](../research/corridor-emergency-demo.test.mjs)

```powershell
node research/corridor-emergency-demo.mjs --condition curve-wide
node research/corridor-emergency-demo.mjs --condition curve-blocked --export .\emergency-curve
node research/corridor-cli.mjs .\emergency-curve\manifest.json --actions .\emergency-curve\actions.jsonl
```

#### 相鄰彎道的跨線避讓

相鄰彎道配對每段方向及接合位置，並使用同一水平投影轉換兩道里程。車身角點及步間掃掠都以各自車道座標保守留位。警示停止後出現並排行車時，車輛先保持側距，後方車減速拉開縱向空間後再回正。預檢仍拒絕與同層接線、行穿線或其他道路重疊的配置。

四組使用相同四車需求、3.8 公尺車道及 58 公尺半徑。無警示時未超越。暢通組於 9.6 秒在彎內超越。障礙於 10.0 秒清除時，救護車累計等候 2.5 秒，17.7 秒完成超越。障礙於 13.0 秒才清除時，救護車累計等候 5.5 秒，最後一次通行優先指令在 20.9 秒。21.0 秒警示結束後，各車按當時相對位置和掃掠空間回正，救護車於 22.5 秒在彎外完全越過前車。四組皆未檢出逐幀或步間重疊，高架車無側移。折點方向差上限為 0.12 弧度。 [相鄰彎道及同步重播測試](../research/corridor-emergency-demo.test.mjs)

### 有坡度的複合彎跨線避讓

相鄰線以相同平面方位、配對折點高度和橫向接縫建立共用投影。即使內外側線的坡度與實際里程不同，仍可在同一橫向切面比較車身占用。當方位偏離起始水平軸超過 0.85 弧度時，改用沿彎道的橫切面，並預檢車身掃掠可及範圍內各段是否重疊。輸入可以有不同數量的共線採樣點，轉折與橫切面仍須能配對。 [投影與車身外框](../research/corridor-emergency-curve.mjs)

180 度髮夾彎情境使用 58 公尺半徑與兩條 4.8 公尺車道。救護車因鄰道障礙停等 40 步，障礙第 100 步清除，救護車於第 180 步在彎內完成超越。280 步內未檢出掃掠重疊，高架車保持原路線，場景結束時各車已回正。 [髮夾彎場景](../research/corridor-emergency-demo.mjs)

同需求對照使用 4.3 公尺車道及最高約 5.5% 的縱坡。無警示組沒有超越，暢通組於 9.6 秒在彎內超越。鄰道障礙於 10 秒清除時，救護車等候 1.7 秒，於 16.6 秒完成超越。三組均無步間重疊，高架車也沒有側移。 [合成回歸](../research/corridor-emergency-demo.test.mjs)

```powershell
node research/corridor-emergency-demo.mjs --condition curve-line-compound-blocked
node research/corridor-emergency-demo.mjs --condition curve-line-hairpin-blocked
```

### 不同折點的測繪車道

當同向相鄰車道有各自的測繪折點，可用 `surveyed_seam_tolerance_m` 指定 0 至 0.25 公尺的接縫容差。有共用水平軸時，核心在兩道折點分出的切面檢查鄰道覆蓋、接縫偏差及高程差（最多 0.05 公尺）。缺少共用軸的髮夾彎會沿兩條線的各段建立局部座標，連續檢查道路接縫及高程。跨線時把來源車道的掃掠與鄰道各段相交，再換成保守的里程和側距範圍。兩條原始線形都保留。

80 公尺半徑的場景為兩道採用不同折點角度，鄰道另有 0.075 公尺的最大橫向偏移。第 100 步清除鄰道障礙後，救護車於第 160 步在彎內超越。58 公尺半徑、180 度的測繪髮夾彎也使用不同折點和相同的測繪偏移。救護車等候 40 步，於第 180 步在彎內超越。兩組均跑完 280 步，沒有車身掃掠重疊。髮夾彎鄰道局部高程偏差 0.09 公尺時，接縫預檢會拒絕。 [場景](../research/corridor-emergency-demo.mjs)

```powershell
node research/corridor-emergency-demo.mjs --condition curve-line-surveyed-blocked
```

```powershell
node research/corridor-emergency-demo.mjs --condition curve-line-blocked --export .\emergency-curve-line
node research/corridor-cli.mjs .\emergency-curve-line\manifest.json --actions .\emergency-curve-line\actions.jsonl
```

#### 號誌優先與全紅清空

使用同一批車輛、行人與勤務需求，舊有路權優先組依場景規則允許救護車在第 82 步通過紅燈。啟用實際號誌優先後，第 8 步開始黃燈、第 12 步進入全紅。等行人和衝突動線清空後，第 82 步切換救護車方向為綠燈，救護車在第 83 步通過。第 115 步進入退場黃燈、第 119 步進入全紅，第 124 步恢復正在運行的一般時相。每步 0.1 秒。兩組對向車均於第 6 步及第 161 步越線，280 個影格及掃掠審計均未檢出車身重疊。另以兩輛走衝突動線的救援車驗收依序取得綠燈，兩次放行之間有全紅及清空。 [合成回歸](../research/corridor-emergency-integration.test.mjs)

```powershell
node research/corridor-emergency-demo.mjs --condition signal-priority --export .\emergency-signal
node research/corridor-cli.mjs .\emergency-signal\manifest.json --actions .\emergency-signal\actions.jsonl
```

可用 `signal-priority-legacy` 匯出同需求對照。Studio 可在「一般道路緊急車避讓」選擇兩組。控制器需由場景明確管理整組衝突動線及行人燈，時相參數標為 **[現地保留]**。 [控制器契約](synchronous-boundary.md#緊急任務與避讓)

#### 全向 STOP 路口的救援優先

在合成全向 STOP 路口開啟優先後，已在路口的車仍於第 6 步通過。下游有空間、車身及行人清空後，救護車由第 121 步提前到第 84 步，原本排在前面的普通車從第 84 步移到第 121 步。每步 0.1 秒，兩組三趟皆完成，路口無號誌，逐幀和步間審計均無車身重疊。救護車關閉任一警示、任務取消或出口無接收空間時，普通車可依原順序通過。 [合成驗收](../research/corridor-emergency-all-way.test.mjs)

```powershell
node research/corridor-emergency-demo.mjs --condition all-way-ordinary
node research/corridor-emergency-demo.mjs --condition all-way-priority --export .\emergency-all-way
node research/corridor-cli.mjs .\emergency-all-way\manifest.json --actions .\emergency-all-way\actions.jsonl
```

### 連環追撞、後車急煞與救援通道

同一合成事故各跑兩組。物理解算器產生 2、5 或 7 車的追撞接觸、車身形變、逐輪力與停穩姿態，交通核心接著處理後車減速。救護車在首撞後從專用路肩進場，拖吊車晚 2 秒出發。路肩受阻組在進場路線加入有實體占用的障礙。兩組的旅次、車種和追撞物理紀錄一致。事故通報、救援任務和清場沿用同一事件 ID。

| 追撞規模 | 前／後跟車首次急煞（模擬秒） | 救護車抵達，通暢／受阻（秒） | 主線重開，通暢／受阻（秒） |
| --- | ---: | ---: | ---: |
| 2 輛 | 9.5／12.2 | 9.1／21.4 | 22.0／32.2 |
| 5 輛 | 8.9／11.6 | 9.2／21.5 | 22.1／32.3 |
| 7 輛 | 10.4／12.7 | 9.3／21.6 | 22.2／32.4 |

急煞門檻為 3 m/s²。拖吊須等事故車停穩、救護車抵達後的情境準備時間及拖吊車停妥。保留隊尾事故車的原 ID，沿指定軌跡移至場外，其他車由情境在該次清場時移除。跟車旅次都在重開後完成，鄰道及高架離場時刻相同。事故車以外的組合在逐幀和步間審計中無車身重疊，需求逐步守恆。拖吊軌跡用於檢查占道與交接，吊具受力、人員佈設和多台拖車的作業時間另待建模。 [合成回歸與重播](../research/corridor-pileup-response.test.mjs)

```powershell
node research/corridor-pileup-response.mjs
node research/corridor-pileup-response.mjs --vehicles 7 --condition blocked-access --export .\pileup-response
node research/corridor-cli.mjs .\pileup-response\manifest.json --actions .\pileup-response\actions.jsonl
```

### 處置人員與拖吊造成的二次急煞

沿用 2、5、7 輛連環追撞的接觸、救護車抵達和拖吊掛接時序，在救援路肩外側增設一條 3.2 公尺寬的通行車道。各規模的三組共用兩輛以 12 m/s 進場的探針車、同一人員需求及同一清場時刻。路外組在通行道外進行兩項作業。人員占道組只把行人工作位置移入通行道。拖吊穿越組只把拖吊車和其載荷的終點移至通行道另一側的場外空間。

行人以原 ID 從路外短步道轉入 `physics.pedestrians`。人員、拖吊車及載荷的當步外框或步間掃掠投影到通行道時算一個占用步。以探針車每步實際減速度達 3 m/s² 計入急煞，每步為 0.1 秒。探針車由核心依占用減速，情境沒有向探針車送出限速命令。

| 情況 | 通行道占用 | 對應探針車急煞步數 | 最大減速度 | 最低速度 | 較路外組晚離場 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 路外處置與拖吊 | 0 秒 | 0 | 0 m/s² | 12 m/s | 0 秒 |
| 人員占道 | 3.8 秒 | 30 | 4.00 m/s² | 0.004 m/s | 4.3 秒 |
| 拖吊穿越 | 2.2 秒 | 11 | 3.19 m/s² | 7.42 m/s | 0.7 秒 |

三種規模得到相同的步數與延遲。各組逐步核對人車需求，救護車、主線兩輛跟車、鄰道及高架離場時間一致。兩輛探針車均未觸發 `safety_brake` 的行程截停。未記錄二次接觸，針對人員、拖吊車與探針車的步間名義車身外框審計也未檢出重疊。兩個占道組各匯出 2 輛追撞套件，以標準 CLI 重播兩次，各 501 幀逐位元組一致。人員和拖吊採指定軌跡，表中數字適用於這組速度、進場時間和幾何。 [合成回歸與匯出驗證](../research/corridor-response-exposure.test.mjs)

```powershell
node research/corridor-response-exposure.mjs
node research/corridor-response-exposure.mjs --vehicles 2 --condition crew-exposed --export .\crew-exposure
node research/corridor-response-exposure.mjs --vehicles 2 --condition tow-exposed --export .\tow-exposure
node research/corridor-cli.mjs .\tow-exposure\manifest.json --actions .\tow-exposure\actions.jsonl
```

### 拖吊期間的占道和重開

停穩事故車可由 `physics.moving[]` 回報 `tow_vehicle_id`，同一步須提供已出現且角色為 `tow_truck` 的拖吊車姿態。兩車沿用原 ID，各自的車身及掃掠都參與占道。後續移車可省略重複的拖吊關係，每步仍須提供兩車姿態。若途中失敗，可用 `disabled` 放下事故車，解除連結並保留新位置的占用。拖吊組進入清除流程前，其車身須全數離開所占道路及行向區間。事件 `vehicle_tow_attached` 和 `vehicle_tow_released` 保存接管和脫離。

合成驗證在第 9.0 秒接管，兩車的外框於第 12.2 秒清空主線，移至場外後第 19.0 秒移除。相對於固定占道至第 19.0 秒，主線後車早 7.9 秒出場。高架前後皆 19.6 秒出場。匯出後重播兩次各 501 幀相同。合成移車的路徑由外部輸入提供，拖吊力、吊具掛接及車輛固定仍由物理端驗收。 [FHWA 清障及恢復量測](https://ops.fhwa.dot.gov/publications/fhwahop13044/app_a.htm)

## 輪放欄位

地圖可用 `single_lane_sections` 定義固定的共享通道。每筆有一個 `id` 及一對 `movement_ids`。兩行向使用相同的三維折線且順序相反，各有不同的入口和出口車道。可透過既有道路事故、號誌及封路控制兩端的可用性，封閉解除後仍保留共享通道的雙向互斥。設計場景時須把交會區及匯入漸變段納入控制範圍，或在出口留適當的清空距離。

- `max_convoy_vehicles` 預設 3。當另一側也有可進場的車時，該方向達批次上限後等車隊清空，再切換方向。對向無可放行需求時可讓原方向續行。
- `approach_distance_m` 預設 25。僅考慮能到達入口且出口存量足以接納整輛車的來車。
- `exit_clearance_m` 及 `clearance_ticks` 預設 0。第一個欄位要求車尾繼續離開出口指定距離，第二個欄位從確認清空後計算額外保留的步數。範例分別採 5 公尺與 3 步。
- `control_source` 可為 `flagger` 或 `portable_signal`。兩者使用同一個占用控制，保留來源供視覺與研究端顯示。

`observation.single_lane_sections` 提供各組當步允許的行向，`permitted_movement_id: null` 表示暫無放行。可用 `single_lane_phase` 回溯方向變更，以 `single_lane_enter` 取得實際跨入、車輛角色及批次內順序。等候中的車可出現 `wait_reason: "single_lane_control"`。蘇花在邊坡施工及部分管制場景有單線雙向機動管制，場景的批次、放行及清空參數須依實地觀測另校正。 [公路局蘇花路廊管制](https://thbu4.thb.gov.tw/News_Content_table.aspx?n=5066&s=306311) · [FHWA 單線雙向臨時交通管理](https://highways.dot.gov/media/111821)

### 無指揮窄路會車

`control_source: "uncontrolled"` 描述兩端有等待空間的共用窄路。配置正的 `yield_setback_m`，從共用動線入口往回量，將停讓點放在交會漸變段前。`exit_clearance_m` 須涵蓋出口尚未能與對向車安全並列的範圍。雙方都能前進時，先比較進入可通行判斷範圍的時間，再比較預估到達停讓點的時間。通道開始占用後，有對向車等候時先讓已進入的車隊清空。停等以 `single_lane_yield` 表示。公開的 `permitted_movement_id` 是核心對占用的判斷，場景沒有實體號誌。若事故車留在入口收窄段或出口清空區，對向仍要等待。 [台灣交會規則](https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=K0040013) · [英國窄路會車規則](https://www.gov.uk/guidance/the-highway-code/general-rules-techniques-and-advice-for-all-drivers-and-riders-103-to-158#rule-155)

```powershell
node research/corridor-narrow-road-demo.mjs
node research/corridor-narrow-road-demo.mjs --variant meeting --export .\narrow-meeting
node research/corridor-cli.mjs .\narrow-meeting\manifest.json
```

52 公尺的合成窄路以相同車輛、幾何和速度比較錯開進場與同時對遇。較遠方車輛的旅次由 15.2 秒增加到 24.1 秒，其中停等 5.5 秒，兩組逐幀車身外框都無重疊。

### 中途避車灣

兩個相鄰共用路段可用方向分開的灣內路徑連接。車進窄路前，核心檢查下游灣內有空間容納整車，且車尾能離開前段的清空區。可用距離以灣內下一個停讓點為界，車輛不會借用下一段單線的空間來清空前一段。此條件會依實際車長判定。障礙物占用灣的一側時，該方向的車在窄路外等待，另一方向可使用未受阻的路徑。 [英國窄路與避車灣規則](https://www.gov.uk/guidance/the-highway-code/general-rules-techniques-and-advice-for-all-drivers-and-riders-103-to-158#rule-155)

```powershell
node research/corridor-passing-bay-demo.mjs
node research/corridor-passing-bay-demo.mjs --variant blocked --export .\passing-bay
node research/corridor-cli.mjs .\passing-bay\manifest.json
```

合成場景的兩段窄路各 52 公尺，灣長 55 公尺。空灣時兩車可同時在灣內交會，皆於 33.7 秒離場。一側受阻並在 24.0 秒清除時，受影響的車於 31.0 秒才進入第一段，61.7 秒離場。另一方向仍於 33.7 秒離場。兩組逐幀核對行車及障礙車外框，皆無重疊。較短的 33 公尺灣也驗證了小客車可通過而 16.5 公尺聯結車須停在入口的情形。

此案例適用於有方向分隔空間且可向前進出的避車灣。兩個窄段可選擇整段共同放行。單側袋形避車灣、必要時倒車及遮蔽下的對向可見性仍需另外建模。A05 兩條共用單車道仍缺現地寬度及停讓位置。

### 陡窄坡路的上坡優先

台灣《道路交通安全規則》第 100 條規定陡窄坡路會車時，下坡車應讓上坡車。下坡車已行至坡道中途且上坡車仍在坡下時，先讓下坡車清空。地圖可在無指揮的 `single_lane_sections` 選填 `priority_rule: "uphill"`。建模者指定適用路段，核心從三維路徑高程判斷上坡方向，並在 `observation.single_lane_sections[].priority_movement_id` 公布該行向。平路及有坡頂的雙斜向區間會拒絕這項配置，坡頂前後可按現地停讓空間個別建模。 [台灣道路交通安全規則第 100 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040013&flno=100)

上坡車在可視決策範圍內且具備下游空間時，會優先取得尚空的窄段。只要已有車跨過停讓點占用收窄段，對向仍要等到清空。此邊界讓已通行車輛能前進離開，模型沒有要求它倒車。優先設定僅影響方向選擇，測試中的坡度不會自行改變引擎牽引或制動能力。

```powershell
node research/corridor-narrow-road-demo.mjs
node research/corridor-narrow-road-demo.mjs --variant slope-uphill --export .\uphill
node research/corridor-cli.mjs .\uphill\manifest.json
```

相同 12% 合成坡路上，未設定優先時，較近的下坡車先入，較遠的上坡車旅次需 24.2 秒。啟用上坡優先後，上坡車改為先入，旅次為 15.2 秒，下坡車旅次由 14.1 秒增至 25.3 秒。若下坡車已在坡上，上坡車在坡下等它清空後進入。三組抽樣車身外框都沒有重疊。時間來自固定 0.1 秒步長和合成進場條件。

### 無指揮窄路的救援車優先

無指揮窄路可透過 `response_priority_roles` 開啟指定救援車種的優先。救援車須在執勤中同時開啟警示燈與警笛。相向車中有資格進入窄路的駕駛都已察覺並完成反應時，救援車可優先取得下一次通行。既有停讓點、對向車尾清空、行人、事故封閉和下游空間仍限制放行。這項合成決策沿用 `emergency_response` 的逐車感知和反應時間。`single_lane_response_priority` 用 `priority_basis: "driver_yield"` 和 `yielding_agent_ids` 記錄參與者，`single_lane_enter` 記錄實際進入時間。

同一 52 公尺、3% 坡度的合成窄路固定一輛上坡客車和一輛下坡救護車。及時讓行時，救護車提早 10.4 秒離場，客車晚 9.7 秒。六組均完成兩趟，步間車身無重疊。表中的警示與坡度屬合成條件，實地察覺、讓行比例和適用路段列為 **[現地保留]**。

| 條件 | 進入順序 | 救護車離場 |
| --- | --- | ---: |
| 無警示、未察覺、遲至客車進入後警示、僅警笛 | 客車、救護車 | 25.1 秒 |
| 即時警示且駕駛讓行 | 救護車、客車 | 14.7 秒 |
| 即時警示且救護車出口暫閉 | 客車、救護車 | 27.9 秒 |

```powershell
node research/corridor-narrow-rescue-demo.mjs
node research/corridor-narrow-rescue-demo.mjs --variant warned --export .\narrow-rescue
node research/corridor-cli.mjs .\narrow-rescue\manifest.json --actions .\narrow-rescue\actions.jsonl
```

### 相接窄段的整段放行

將相接的無指揮窄段設為相同的 `joint_control_id`，兩端交由同一個放行控制器。兩條行向須依相反順序通過同一組窄段。中間連接車道只供穿越，各段使用相同的救援車種設定，適用於短避車灣內無法停妥車輛的情境。

控制器檢查最末段的出口空間及整段封閉情形。車頭越過外側停讓線後，車輛保留通行資格，直到車尾清出最後一段的出口緩衝。方向切換沿用各段最長的清空間隔。救援車的優先仍依警示察覺、駕駛反應及既有車輛清空。原生模式使用 C++ 仲裁放行方向，逐段進入事件和觀測都附 `joint_control_id`。

20 公尺中間連接段的情境跑完 1,000 步。先進入的客車清空後，救護車在第 260 步進入，接著對向等候車在第 490 步進入。三車都離場，重播的掃掠檢查無重疊。

```powershell
node research/corridor-narrow-rescue-demo.mjs --variant joint-rescue
node research/corridor-narrow-rescue-demo.mjs --variant joint-rescue --export .\narrow-rescue-joint
```

## 高速公路路肩與緊急停車灣對照

共用核心已有主線、匝道、隧道及匯流的封閉與實測對照。首個路肩案例固定兩條主線、路肩和外側緊急停車灣。四個故障組使用同一停妥里程與清除時刻，拖吊車由路肩進場。當故障車車身完全離開主線時，主線車流維持原通過時間。若車體侵入外側主線，或停在拖吊車使用的路肩，分別產生不同的阻塞。

| 故障車停妥位置 | 外側主線來車延遲 | 路肩拖吊車延遲 |
| --- | ---: | ---: |
| 外側主線 | 25.0 秒 | 0 |
| 作用範圍全在路肩 | 0 | 18.2 秒 |
| 路肩且車身侵入主線約 0.28 公尺 | 25.0 秒 | 18.2 秒 |
| 緊急停車灣 | 0 | 0 |

各組內側主線車均在 13.7 秒出場。侵入組及停車灣組各離線重播 651 幀，兩次輸出完全相同。案例以物理端回報的停妥位置計算占用。道路尺寸為合成設定。 [安坑主線分流實測對照](ankeng-lane-distribution-results.md)

### 路肩停車、加速與匯入

同一台車從 3.6 公尺寬的主線沿指定動線駛入 2.8 公尺寬的路肩。路肩限速 9 m/s，第一段末端停滿 3 秒後，車輛在 93 公尺的加速段內由靜止升至 18 m/s。核心在匯入段入口依主線車的預估抵達時間讓行，案例使用 120 公尺前視與 4 秒間距門檻。兩組的故障車路徑、核心規則和時間步完全相同，有來車組在 18.4 秒加入一輛主線車。

| 時序 | 主線無來車 | 主線有來車 |
| --- | ---: | ---: |
| 駛入路肩 | 6.9 秒 | 6.9 秒 |
| 首次停妥 | 14.3 秒 | 14.3 秒 |
| 停滿 3 秒 | 17.3 秒 | 17.3 秒 |
| 主線車進入合流段 | — | 29.2 秒 |
| 復行車進入匯入段 | 26.5 秒 | 33.4 秒 |
| 復行車離開走廊 | 36.3 秒 | 45.8 秒 |

主線有來車時，復行車因讓行完全停住 2.5 秒，加計減速、等待與重新起步後，晚 6.9 秒進入匯入段。兩組的 31 個靜止取樣都確認車身全在路肩內。車身掃掠分別檢查 361 和 456 個步間區間，均無重疊或無法判定的區間。兩組離線各重播兩次，651 幀及場景訊息均逐位元組一致。故障車進入路肩的決策由對照場景指定，停車、跟車和匯入由核心逐步求解。行駛中故障觸發改道、橋隧路肩不足、避車灣或拖救判斷，以及現地接受間距仍待驗證。

另將 `busy` 案例的主線車入場步從 95 到 290 每隔 5 步測一次，其餘相同。40 組的復行車進入匯入段時刻介於 26.5 至 34.5 秒，兩輛車均完成旅次，復行車的步間車身掃掠均無重疊或無法判定的區間。

```powershell
node research/corridor-shoulder-reentry.mjs
node research/corridor-shoulder-reentry.mjs --variant busy --export .\shoulder-reentry
node research/corridor-cli.mjs .\shoulder-reentry\manifest.json --actions .\shoulder-reentry\actions.jsonl
```

### 故障觸發的停靠選擇

`map.emergency_pullovers` 每項提供 `id`、`entry_lane_id`、`refuge_lane_id` 和 `stop_front_s_m`。避車路段必須是進場車道的有向後繼，提供寬度與車種權限。停車里程以避車路段起點至車頭計算，車身須能完整留在路段內，車尾須退出合流保護區。行駛中收到 `vehicle_failures` 時，核心檢查車身尺寸、已封閉的路段、已占用或分配的停車位置、可用煞停距離及是否已進入原定動線。可用的候選中選擇沿路距離最近者。無候選或移動上限為 0 時，核心沿原路徑減速並保留停住車身的占用，等待物理端接管。

四組均使用相同主線需求和原始主線路徑。有故障的三組均在 2.0 秒輸入 8 m/s 的剩餘移動上限。停妥、跟車與通過由核心逐步求解。

| 情況 | 故障車停妥 | 後車離場 |
| --- | --- | --- |
| 無故障 | — | 29.9 秒 |
| 可達路肩 | 16.1 秒，路肩 | 28.0 秒 |
| 可達避車灣 | 14.2 秒，避車灣 | 28.0 秒 |
| 無可用停靠點 | 6.4 秒，主線動線 | 65 秒結束時仍在等候 |

無停靠點組的後車有 54.8 秒處於排隊停止狀態。四組均核對需求守恆與車身掃掠，沒有檢出重疊或無法判定的區間。每組離線重播兩次，651 幀及場景訊息逐位元組一致。這四組驗證已配置的直接後繼避車動線。 [共用步進介面](synchronous-boundary.md)

```powershell
node research/corridor-pullover-demo.mjs
node research/corridor-pullover-demo.mjs --variant bay --export .\fault-pullover
node research/corridor-cli.mjs .\fault-pullover\manifest.json --actions .\fault-pullover\actions.jsonl
```

### 故障後跨車道避車

故障當下找不到直達的避車點時，汽車可沿地圖既有的普通換道區搜尋最多四段可行轉移，再接至有寬度和停車里程的避車帶。規劃檢查第一個可用窗的煞停距離、各車道寬度與後繼路線。執行時沿用換道冷卻、前後車間距、來源與目標車道的通行空間、封閉及臨時標線檢查。已有換道動作時，保留原車身掃掠。停住後連續等待 5 秒仍無法接近預定避車帶，且目前沒有進行中的橫向轉移時，保留停妥占用並等待救援。5 秒是此版模型參數。

五組使用同一條合成三車道快速道路、兩段依序允許的換道區，以及 8 m/s 的故障速度上限。故障在 1.0 秒注入。晚發現組的車輛入場位置已接近換道區下游，其餘各組同起點。

| 條件 | 已完成換道 | 回報停妥 | 最終位置 |
| --- | --- | ---: | --- |
| 路徑開放 | 6.7 秒到中線，42.3 秒到外線 | 84.4 秒 | 避車帶車頭里程 90 公尺 |
| 外線封閉 | 6.7 秒到中線 | 53.6 秒 | 中線 |
| 施工標線禁止第二次換道 | 6.7 秒到中線 | 53.6 秒 | 中線 |
| 外線有多處障礙 | 6.7 秒到中線，43.1 秒到外線 | 51.3 秒 | 外線障礙前 |
| 已過第一個換道區 | 0 次 | 7.2 秒 | 內線 |

外線有障礙組先因後方空間不足拒絕換道，之後找到空間移到外線，最後停在下游障礙前。臨時標線在等待期間解除時，核心可恢復原定換道。外線封閉組另於 55 秒通報修復，原車從中線續行，於 75.3 秒完成原定旅次。五組可比較的換道步間掃掠均未檢出重疊。各重播兩次，1,101 幀和場景訊息逐位元組一致。本組路徑選擇使用合成車道和故障時序。動態事故造成的跨線停車風險，以及故障駕駛接受間距仍待驗證。 [同步事件欄位](synchronous-boundary.md)

```powershell
node research/corridor-lateral-pullover-demo.mjs
node research/corridor-lateral-pullover-demo.mjs --variant occupied --export .\lateral-pullover
node research/corridor-cli.mjs .\lateral-pullover\manifest.json --actions .\lateral-pullover\actions.jsonl
```

### 避車路線封閉後改選

預定避車帶或剩餘路線封閉時，核心從當前車道重新檢查避車點、剩餘換道窗、封閉、停靠空間與煞停距離。正在換道的車保持已建立的兩道占用，等該段完成再找新路。可行的替代計畫沿用同一代理與故障限速，並回報 `vehicle_failure_replanned`。找不到替代路線時，按目前路徑的封閉及跟車約束停下，最多每秒重新搜尋一次。停住等待滿 5 秒且當下無橫向轉移時，回報等待救援，保留占用。這兩項時間均是模型參數。

兩組沿用三車道對照地圖，在外線下游加入備用避車帶。原避車帶封閉時，備用帶同時開放。兩組都在第 1.0 秒注入故障，均完成內線至中線、再至外線兩段換道。

| 原避車帶封閉時機 | 封閉 | 重新規劃 | 停妥在備用避車帶 |
| --- | ---: | ---: | ---: |
| 第一次換道前 | 1.2 秒 | 1.2 秒 | 88.2 秒 |
| 第一次換道中 | 5.0 秒 | 6.8 秒 | 88.2 秒 |

第二組在 6.7 秒完成已開始的換道，下一步改選。兩組均只回報一次改選，可比較的換道掃掠均未檢出重疊。各離線重播兩次，1,101 幀逐位元組一致。另一個原避車帶封閉且無備用點的測試中，原車在分岔前停妥，修復後由原出口完成旅次。 [同步步進介面](synchronous-boundary.md)

```powershell
node research/corridor-lateral-pullover-demo.mjs
node research/corridor-lateral-pullover-demo.mjs --variant backup-during --export .\refuge-replan
node research/corridor-cli.mjs .\refuge-replan\manifest.json --actions .\refuge-replan\actions.jsonl
```

### 移動落物與正在換道的車

核心用物理端提供的步末障礙姿態，對照車輛在預定停車里程的外框和高程。外框重疊時可改選，事件附 `reason: "berth_occupied"` 及 `blocker_id`。物件只在步間掃過停車位置且步末已離開時，交通核心仍使用當步的掃掠防護，避車目的地維持原計畫。

| 落物條件 | 車輛處置 | 確認停妥 |
| --- | --- | ---: |
| 5.0 秒停在原避車帶，有備用點 | 完成當前換道，6.8 秒改選備用點 | 88.2 秒，備用避車帶 |
| 步間掃過原避車帶，步末已離開 | 保留原計畫 | 84.4 秒，原避車帶 |
| 落物在同一平面座標上方 6 公尺 | 保留原計畫 | 84.4 秒，原避車帶 |
| 停在原避車帶，無可用備用點 | 停在中線並等候救援 | 53.6 秒，中線 |
| 換道時，落物進入目標車道前方 | 6.7 秒於換道進度約 93% 時停住，10.0 秒清除後接續，在 11.9 秒完成同一次換道 | 89.9 秒，原避車帶 |

另在無備用點組等待逾時前清除落物，原車接續原計畫。跨線停車組共檢查 142 個換道步間區間，涵蓋落物在場的時段，均未檢出重疊或無法判定。五組各重播兩次，1,101 幀逐位元組一致。落物軌跡由合成輸入提供。物件已與車身接觸或落在可用煞停距離內時的撞擊和受損，仍需交由物理端求解與驗證。 [物理物件輸入](physics-object-feed.md)

```powershell
node research/corridor-lateral-pullover-demo.mjs
node research/corridor-lateral-pullover-demo.mjs --variant debris-transfer --export .\debris-transfer
node research/corridor-cli.mjs .\debris-transfer\manifest.json --actions .\debris-transfer\actions.jsonl
```

### 換道中來不及煞停的接觸

三組共用同一故障、車流、地圖與重物位置。地面後車由中線跟進，另有一條高差 8 公尺的獨立橋面作對照。無重物組照原計畫完成換道。及早出現組在 14.5 秒將重物交給交通核心，車輛於 17.2 秒停住，24.0 秒清除後接續，在 27.4 秒完成原換道。這組的車身掃掠未檢出重疊或無法判定的區間，核心也沒有發出超出一般煞停限幅的 `safety_brake`。

較晚出現組在 15.8 秒的同步邊界取用交通核心的車身位置、航向和速度。當時第一次換道進度約 51%。沿當下方向，採用經過一整步 4 m/s² 煞車後的較低速度，預檢在約 0.055 秒後仍有接觸。案例隨即交由既有平面剛體求解器，從原姿態與速度計算撞擊和後續運動。求解結果於 15.852 秒接觸，法向衝量約 12.6 kN·s，耗散能量約 49.3 kJ。交通核心在同一步接收帶步內時間的 `contact`、受撞車姿態和重物，保留內線與中線的掃掠占用。事故車在 16.5 秒停妥，仍占兩道，24.0 秒與重物一起清除。

| 條件 | 地面後車越過事故下游量測點（x = 145 m） | 地面後車離開走廊 | 高架車離場 |
| --- | ---: | ---: | ---: |
| 無重物 | 19.7 秒 | 79.0 秒 | 28.3 秒 |
| 及早出現 | 28.4 秒 | 88.9 秒 | 28.3 秒 |
| 煞停空間不足並接觸 | 27.3 秒 | 75.2 秒 | 28.3 秒 |

撞擊組的後車在事故區附近晚通過 7.6 秒，事故車清除後則無須繼續跟隨低速故障車，離場時刻因此早於無重物組。此處用固定剛體。可用摩擦、車體潰縮與零件損壞仍需由物理端驗證。 [同步接觸介面](synchronous-boundary.md)

#### 逐步預檢與物理接管

共用的 `predictObstacleTakeovers(observation, actions, stepNs)` 讀取上一個已提交觀測和下一步輸入，依車種最大煞車能力及步間接觸計算，回傳各車最早的候選接觸。支援步首已知的靜止物件，以及上一幀位置、速度和下一步預定位置一致的平面等速物件。移動物件使用已知的有限質量與固定外廓。車輛沿當下方向，分別以全力煞車後的步末速度及維持當下速度計算接觸區間，兩個區間重疊時才提出接管。已清除、有高度差，或已有外部控制的物件與車輛，依原有同步邊界排除。場景執行器把求解後的車輛與物件位置及接觸寫回同一步。

移後組把重物的出現延後兩步，並沿車行方向移 1.6 公尺。原晚出現組在第 159 步接管並於 15.852 秒接觸，移後組在第 161 步接管並於 16.043 秒接觸。無重物和及早出現組均由交通核心繼續控制。 [逐步預檢程式](../research/corridor-obstacle-handoff.mjs)

移動對照使用同一個 350 公斤物件，初速為縱向 −16 m/s、側向 −8 m/s，兩組起點只相差 3 公尺的側向距離。接觸組於第 159 步接管，15.878 秒首次接觸（第三批換成 4.63 × 1.78 m 車身後為 15.873 秒，質量改值不影響），落物的縱向速度由 −16 m/s 轉為該步末的 −0.03 m/s（4.63 × 1.78 m、1,275 kg 車身；4.63 × 1.78 m、1,500 kg 時為 +0.32 m/s，4.5 × 1.85 m、1,500 kg 時為 +4.98 m/s）。錯開組經過一次安全煞車後完成換道，步間掃掠未檢出重疊。地面後車分別在 27.2 秒及 20.7 秒越過量測線，高架車皆在 28.3 秒離場。六組各離線重播兩次，每組 1,101 幀均逐位元組一致，原有四組亦與加入移動預檢前的雜湊一致。初始重疊、旋轉或垂直運動的落物，以及一般多車共同接管仍待驗收。接觸速度、物件質量及動線皆為合成輸入。

```powershell
node research/corridor-late-obstacle-impact.mjs
node research/corridor-late-obstacle-impact.mjs --variant late --export .\late-impact
node research/corridor-late-obstacle-impact.mjs --variant moving-hit --export .\moving-impact
node research/corridor-late-obstacle-impact.mjs --variant late-shifted --export .\late-shifted
node research/corridor-cli.mjs .\late-impact\manifest.json --actions .\late-impact\actions.jsonl
```

### 突發障礙後的急煞與後車反應

同一批三輛同道汽車和一輛鄰道車，以無障礙作基準，分別比較突然出現的障礙、飛落車輛及飛落行人。車輛與行人的飛行、落地和清除由場景輸入，周圍車流的加減速由核心根據三維占用與跟車計算。模擬步長為 0.1 秒。此對照用每步減速度 ≥ 3 m/s² 標記急煞，另列核心 `safety_brake` 防止重疊的介入次數。

| 情境 | 前車／後車／第三車首次減速（秒） | 前車／後車／第三車最大減速度（m/s²） | 前車離場延遲 |
| --- | --- | --- | --- |
| 無障礙 | — | 0／0／0 | 0 |
| 障礙突然出現 | 3.3／4.0／4.7 | 3.95／3.17／2.57 | 5.3 秒 |
| 車輛飛落 | 3.2／3.9／4.6 | 3.95／3.17／2.57 | 5.4 秒 |
| 行人飛落 | 3.3／4.0／4.7 | 3.95／3.17／2.57 | 5.3 秒 |

三種情況皆由前兩車達急煞門檻，第三車減速較小。鄰道車離場時刻與基準相同。沒有觸發防重疊介入，逐幀外框及步間掃掠也未檢出重疊。7.5 秒清除後，各車皆完成旅次。車輛組在落地前一個步長已進入主線可占用範圍，因此前車提早減速。四組各離線重播兩次，400 步的輸出逐位元組一致。人為反應時間、能見度、濕滑和不同跟車間距下的發生率，需用另外的輸入及觀測驗證。

可在 Studio「核心 → 車輛控制 → 突發障礙急煞與後車反應」產生套件與重播，或在命令列執行。 `--condition` 接受 `baseline`、`obstacle`、`vehicle`、`pedestrian`。

```powershell
node research/corridor-obstacle-braking-demo.mjs
node research/corridor-obstacle-braking-demo.mjs --condition vehicle --export .\obstacle-braking-vehicle
node research/corridor-cli.mjs .\obstacle-braking-vehicle\manifest.json --actions .\obstacle-braking-vehicle\actions.jsonl
```

### 修復後的路肩復行

三組均在 2.0 秒收到故障，核心於 16.1 秒將原車停在路肩。18.0 秒通報修復後，車輛從相同姿態延伸路徑至原行程出口。出口封閉時保持停妥並等待重開。主線有車時沿用匯入讓行規則。所有組別共用故障停靠、路肩停止線及加速路段。

| 條件 | 開始復行 | 進入主線匯入段 | 完成原行程 |
| --- | ---: | ---: | ---: |
| 無來車 | 18.0 秒 | 35.0 秒 | 44.8 秒 |
| 主線有來車 | 18.0 秒 | 41.5 秒 | 53.9 秒 |
| 路肩出口暫時封閉 | 23.0 秒 | 40.0 秒 | 49.8 秒 |

有來車組的主線車在 37.3 秒先進入合流段，復行車因讓行完全停住 1.8 秒。三組需求均守恆，步間掃掠未檢出重疊或無法判定的區間。各離線重播兩次，651 幀及場景訊息逐位元組一致。修復完成時刻是合成輸入。實地修復時間和可接受匯入間距仍待驗證。 [修復輸入及事件](synchronous-boundary.md)

```powershell
node research/corridor-shoulder-reentry.mjs --compare-repairs
node research/corridor-shoulder-reentry.mjs --variant repaired-busy --export .\shoulder-repair
node research/corridor-cli.mjs .\shoulder-repair\manifest.json --actions .\shoulder-repair\actions.jsonl
```

### 物理端交回交通核心

兩組都在第 2.0 秒由物理端接管。在 16.1 秒以輸入的合成軌跡停妥於路肩，18.0 秒交回。交接幀的車輛位置、速度、ID 與原需求時刻均連續。案例用整車對齊中心線的停妥姿態。測試另驗證車還在移動、朝向相反、路線封閉和停妥位置重疊障礙時，核心拒絕交回，保持物理接管。

| 對照 | 進入匯入段 | 同一輛車完成原行程 |
| --- | ---: | ---: |
| 主線無來車 | 35.1 秒 | 44.9 秒 |
| 主線有來車 | 41.5 秒 | 53.9 秒 |

有來車組在主線車於 37.3 秒先行後匯入，復行車因讓行完全停住 1.5 秒。兩組需求均守恆，具車道或動線定位的步間車身檢查均無重疊或無法判定的區間。兩組各重播兩次，651 幀和場景訊息逐位元組一致。這組驗收涵蓋狀態、姿態和路權交接，物理端送入的位移軌跡採合成設定。 [交回輸入及檢查](synchronous-boundary.md)

```powershell
node research/corridor-shoulder-reentry.mjs --compare-physics-returns
node research/corridor-shoulder-reentry.mjs --variant physical-busy --export .\physical-return
node research/corridor-cli.mjs .\physical-return\manifest.json --actions .\physical-return\actions.jsonl
```

#### 輪胎動力學停靠與交回

同一路肩場景可由物理端接管原車，按每 0.01 秒的輪胎力、轉向及煞車計算停靠軌跡。連續三個同步步達到停妥與朝向要求後才回報 `physics.disabled`。交回里程由停妥的車心投影取得，測得 39.9683 公尺，與控制器設定的參考停止點相差約 2.22 公尺。車心離車道中心線約 0.00000057 公尺，符合交回定位門檻。這組使用合成平路和輪胎參數，停靠距離及煞車反應仍需實測校核。

| 條件 | 停妥 | 交回 | 進入匯入段 | 原車離場 |
| --- | ---: | ---: | ---: | ---: |
| 主線無來車 | 17.9 秒 | 18.9 秒 | 35.7 秒 | 45.5 秒 |
| 主線有來車 | 17.9 秒 | 18.9 秒 | 41.5 秒 | 53.9 秒 |
| 有來車且加速道暫時封閉 | 17.9 秒 | 22.0 秒 | 41.0 秒 | 52.7 秒 |

有來車組的匯入與離場時間和合成軌跡基準一致。封閉組在第 189 至 219 步保持停妥，由核心在加速道重新開放的第 220 步接受交回。主線車於 37.3 秒先行，路肩車抵達匯入點時，主線間隙已打開。離線動作紀錄保留成功提交的步進。三組各重播兩次，每組 651 幀逐位元組一致。需求守恆，車身掃掠沒有重疊或無法判定的區間。

```powershell
node physics/return-package.mjs --case closed
node physics/return-package.mjs --case closed --export .\.verification\tyre-return-example
node research/corridor-cli.mjs .\.verification\tyre-return-example\manifest.json --actions .\.verification\tyre-return-example\actions.jsonl
```

### 首批法域與配置

| 法域 | 首批場景 | 規則與配置來源 |
| --- | --- | --- |
| 台灣 | 右側路肩、故障車全部離開車道、警示與拖吊、路肩加速後重回外側車道。另設無完整路肩的橋隧段。 | 第 13 條描述路肩重返主線，第 15 條分別描述滑離車道、無法滑離以及大型重型機車。 [高速公路及快速公路交通管制規則](https://law.moj.gov.tw/LawClass/LawAll.aspx?PCode=K0040019) |
| 美國 | 一般主線加固定路肩，另選有尖峰開放路肩及外側緊急避車空間的走廊比較。 | FHWA 將路肩的救援、臨時避車及分時通行分開處理。每個場址須明定開放授權及運作時段。 [FHWA 分時路肩規劃指南](https://ops.fhwa.dot.gov/Publications/fhwahop15023/ch1.htm) |
| 大不列顛 | 左側硬路肩、分時作為車道的路肩、無常設路肩但設緊急停車區的走廊。獨立測試紅 X、開放限速及緊急停車區再進入。 | Highway Code 分別定義硬路肩、緊急停車區及故障處置。 [Highway Code 269–270](https://www.gov.uk/guidance/the-highway-code/motorways-253-to-273) · [Highway Code 275–278](https://www.gov.uk/guidance/the-highway-code/breakdowns-and-incidents-274-to-287) |

法域設定與地圖幾何獨立保存。先比較肩寬、停車灣容納車種、方向、可見距離及返回車道的間隙，按現地條件切換是否合法通行、救援可達性與車道管制。一般服務區或休息區含完整進出道路與停車容量，可另外使用既有出入口模型。 [停車場與出入口](access-and-surge-traffic.md)

```powershell
node research/corridor-response-demo.mjs
node research/corridor-response-demo.mjs --secondary --export .\response-secondary
node research/corridor-freeway-shoulder-demo.mjs
node research/corridor-freeway-shoulder-demo.mjs --variant overhang --export .\freeway-shoulder
node research/corridor-towing-demo.mjs --export .\towing
node research/corridor-cli.mjs .\response-secondary\manifest.json --actions .\response-secondary\actions.jsonl
```
## 從內線切換至出口匝道

台灣國道基準採提早轉入外側車道，再利用減速車道降到匝道標示速限。若因回堵或太晚切換而錯過出口，沿主線續行至下一個交流道。合成場景用兩段虛線窗口綁定內線到中線、中線到外線。只有外線接到減速車道及目標匝道。窗口在分流前結束，跨線每次只到相鄰車道，並檢查前後間隙和完整橫移所需的空間。車在中線完成第一段後保留既有換道間隔。 [高公局國道行車指引](https://www.freeway.gov.tw/Southern/Print.aspx?cnid=1044&p=44507) · [國道安全駕駛手冊](https://www.freeway.gov.tw/Upload/Html/2023814301/files/PDF.pdf) · [匝道限速說明](https://www.freeway.gov.tw/Publish.aspx?cnid=193&p=21617)

```powershell
node research/corridor-freeway-exit-demo.mjs
node research/corridor-freeway-exit-demo.mjs --variant opening-gap --export .\freeway-exit-opening
node research/corridor-cli.mjs .\freeway-exit-opening\manifest.json
node research/corridor-freeway-exit-demo.mjs --variant queued --export .\freeway-exit
node research/corridor-cli.mjs .\freeway-exit\manifest.json
```

| 合成場景 | 完成的換道 | 結果 |
| --- | --- | --- |
| 外線有空間 | 4.4 秒到中線，14.0 秒到外線 | 25.1 秒以 90 km/h 進減速車道，28.2 秒開始減速，31.2 秒以 50 km/h 進入匝道 |
| 外線前車逐漸拉開 | 4.4 秒到中線，16.8 秒到外線 | 11.1 秒判斷前方空間不足，13.9 秒開始第二次換道，31.2 秒進入匝道 |
| 外線停等車占滿可用窗口 | 4.4 秒到中線 | 17.2 秒記錄錯過原出口，沿中線續行 |
| 起始位置已超過窗口 | 無 | 入場即記錄錯過原出口，沿內線續行 |

前車拉開組與暢通組使用同一張地圖，只加入一輛沿外線續行的車。第一次嘗試第二段換道時，模型量得 97.6 公尺，可行門檻為 103.1 公尺。稍後重新檢查通過，換道期間的相鄰影格車身掃掠未檢出重疊。此門檻取決於案例速度與煞停模型。排隊組以三輛靜止車提供可重跑的空間約束。案例主線最低速度為 90 km/h。匝道在地圖以 `speed_limit_mps: 13.88888888888889` 指定 50 km/h。同一車道另有臨時限速時採較嚴格的值，解除後恢復標示值。核心按路面抓地及離限速起點的剩餘距離預先減速，並以車身範圍判斷何時完全離開限速段。這是合成測試的輸出。實地驗證仍需出口流量、排隊尾端、開始換道位置及匝道速度資料。本案例的續行終點代表往下一交流道的主線。

### 匝道末端號誌回堵主線

`ramp-open` 與 `ramp-spillback` 使用同一張三車道地圖、43 筆旅次和跟車模型。匝道末端接地方道路，號誌分別保持綠燈，或在第 185.0 秒由紅轉綠。兩組內線自車均先換至中線，再於第 15.4 秒換到外線。外線與中線各有一輛在同一時刻入場的直行對照車，兩道出口可各自續行。

| 量測 | 持續綠燈 | 第 185.0 秒轉綠 |
| --- | ---: | ---: |
| 停駛隊列首次出現（匝道／減速車道／主線外線） | 無 | 19.5／59.5／156.2 秒 |
| 主線外線同時停駛的匝道需求車數峰值 | 0 | 4 |
| 內線下匝道自車累計停等 | 0 秒 | 144.5 秒 |
| 外線直行車累計停等 | 0 秒 | 40.3 秒 |
| 中線直行車完成時刻 | 185.6 秒 | 185.6 秒 |
| 觀察窗內完成旅次 | 43／43 | 43／43 |

速度低於 0.1 m/s 計入停等。回堵組的外線停駛車中心最遠到達分岔前約 24.8 公尺。與綠燈組相比，外線直行車晚 81.0 秒完成，包含減速、停等與重新加速。分岔後兩條路徑仍短暫共用路面，場景以 `path_conflicts` 保護各路徑前 22 公尺。初次重播在隊列消散時檢出 15 幀車身重疊，啟用保護後，兩組逐幀檢查均未再檢出跨路徑重疊。

上述兩組的直行車維持原車道，以量測外線回堵本身的影響。實地校正要同步取得匝道末端號誌、各車道與匝道流量、隊尾位置及綠燈後的放行車頭時距。這些資料可用來比對回堵頻率、持續時間及對外線速度的影響。 [FHWA 微觀模擬資料蒐集](https://ops.fhwa.dot.gov/publications/fhwahop18036/chapter2.htm) · [FHWA 交流道現地觀測](https://ops.fhwa.dot.gov/trafficanalysistools/tat_vol4/sec2.htm)

```powershell
node research/corridor-freeway-exit-demo.mjs
node research/corridor-freeway-exit-demo.mjs --variant ramp-spillback --export .\freeway-spillback
node research/corridor-cli.mjs .\freeway-spillback\manifest.json
```

### 外線直行車避開匝道隊尾

在有來源可查的虛線區設定 `trigger: "stopped-queue"`，即可讓汽車評估繞過一般車流中速度不超過 2 m/s 的前車。觸發器以當下車速的 5 秒行駛距離和 8 公尺中的較大值為搜尋範圍，並套用當地天候能見度上限。目標車道須能到達原目的地或同一目的地群組，且預估有較多續行空間。開始橫移前仍檢查前後車煞停間距、兩道完整橫移空間、標線和封閉狀態。這裡用近端慢車表示可觀測的排隊線索。門檻是合成試驗參數，仍待用實地軌跡校正。

兩組均保持相同的回堵號誌、地圖和 43 筆旅次。唯一的需求差異是中線直行車出發時刻相差 2 秒。

| 中線間隙 | 外線直行車反應 | 外線直行車停等 |
| --- | --- | ---: |
| 虛線區內及時打開 | 170.2 秒因空間不足延後，172.1 秒開始換道，177.8 秒完成 | 0 秒 |
| 虛線區內不足以完成換道 | 保持外線並隨隊伍放行 | 40.3 秒 |

兩組各完成 43 筆旅次。成功避讓的直行車從中線端點完成旅次，比仍走外線的案例早 74.1 秒。匝道需求仍使用原路徑。兩組未檢出取樣時的跨路徑車身重疊，也未檢出換道期間相鄰影格間的掃掠重疊。在同樣可換道地圖的綠燈回歸中，無隊尾時外線直行車維持原道。

```powershell
node research/corridor-freeway-exit-demo.mjs --variant ramp-bypass --export .\freeway-bypass
node research/corridor-freeway-exit-demo.mjs --variant ramp-bypass-blocked --export .\freeway-bypass-blocked
node research/corridor-cli.mjs .\freeway-bypass\manifest.json
```

### 主線回堵事件量測

`ramp-queue-cli.mjs` 沿指定的主線外側車道、減速車道、匝道和中間連接段，以三維中心線里程量距。從末端停止線往上游追蹤連續低速車輛，使用前後車身間淨距。第一輛車也須在指定距離內接近停止線。任一車速或間距超過門檻即中斷，與隊尾分離的零星停車排除。隊尾車尾跨過主線分岔時，回堵深度以車尾到分岔的沿道距離計算。末端停止線預設位於最後車道末端，其他位置可用 `--stop-s-m` 指定該車道的局部里程。

同時保留逐步成立的片段、占用總時間，以及按指定間隔合併的事件。合併只跨越已確認清空的短間隔。影格缺失或標記 `coverage_complete: false` 時，事件會分開，受影響的起點或終點標為不明。隊尾達到指定路段的最上游邊界時，所量得的回堵深度為下限。

合成試驗使用車速不超過 2 m/s、車間距不超過 10 公尺、每步 0.1 秒，合併間隔最多 3 秒。持續綠燈組無回堵。紅轉綠組在第 149.2 秒首次回堵，累計占用 39.4 秒。四段由已知短間隔分開的占用合併成一個 44.3 秒的事件，最遠侵入外線 35.3 公尺。允許外線直行車避開隊尾且空檔及時出現時，最遠侵入量為 29.1 公尺。門檻會影響結果，對照實地時須先用同一門檻、鏡頭涵蓋範圍與時間刻度判讀兩側。逐分鐘偵測器流量和速度可作同步對照，匝道隊尾位置仍需要有車道標定的軌跡或人工量測。 [測站配對流程](freeway-vd-study.md#與模擬配對)

```powershell
node research/corridor-cli.mjs .\freeway-spillback\manifest.json | node research/ramp-queue-cli.mjs --lanes outer,deceleration,ramp --bridge-gap-ticks 30
```

實地候選為國道 1 號五股北出往台 64 線。交通部報告拓寬前尖峰回堵約 2 公里，並公布單車道改雙車道前後的尖峰通過量（上午 1,361／1,420 輛每小時，下午 1,487／1,604 輛每小時）。這些是工程前後的彙整值，做回堵事件驗證還需同時窗的逐次隊尾、起訖、車道配置與流量。高公局在易回堵匝道的做法是在出口布設車輛偵測器，並在減速車道起點設回堵偵測器。若只能取得單點偵測結果，可用其校核回堵有沒有通過該斷面。 [五股拓寬觀測](https://www.motc.gov.tw/ch/app/data/view?id=14&module=news&serno=d4aecc4b-5370-46ad-bfad-16fa2ac79436) · [高公局回堵偵測配置](https://www.freeway.gov.tw/Publish.aspx?cnid=3808&p=113)

## 中央分隔跨越與對向車流

三組固定相同入場車流、每方向 3.5 公尺車道、4.5 公尺中央分隔空間及高差 8 公尺的高架對照。分隔帶內停穩組將事故車停在道路中間。側翻組在 1.7 秒以橫向滑移接管，質心通過分隔帶中線時，在車身內側底緣施加合成的橫向與向上脈衝。C++ 以 2.5 毫秒子步積分平移與三軸旋轉，依車身角點求解地面法向與摩擦脈衝。對向碰撞組在掃掠預報接觸的同一步，將雙車交給平面求解器。三組的事故車均於 24.0 秒清除。

| 情況 | 首次掃掠占到對向 | 對向碰撞 | 對向後車離場 |
| --- | ---: | --- | ---: |
| 分隔帶內停穩 | — | 0 | 19.7 秒 |
| 側翻侵入 | 2.7 秒 | 0 | 36.1 秒 |
| 計算式對向接觸 | 1.2 秒 | 1.564 秒，對撞 | 34.0 秒 |

側翻組在 2.6 秒受脈衝、2.7 秒首次落地，並於 5.0 秒以接近 90 度的側傾停妥，車體只占對向平面車道。C++ 和 JS 的案例摘要相同，標準 CLI 輸出的 501 幀可由 Studio 讀取。碰撞組對向前車與事故車在同一步交給物理端，之後一起清除。三組的同向後車均於 19.7 秒離場，高架對照車均於 19.6 秒離場。

Centerville 調查提供越過中央分隔後撞上對向車的案例。Wawayanda 調查可對照車輛在分隔區翻覆的情境。本案例使用固定外框與水平地面，起翻脈衝為合成輸入。護欄的實際受力、翻滾起因和實地發生率留待校正。 [NTSB Centerville](https://www.ntsb.gov/investigations/pages/HWY14MH006.aspx) · [NTSB Wawayanda](https://www.ntsb.gov/investigations/Pages/HWY23FH016.aspx)

```powershell
node research/corridor-median-intrusion.mjs
node research/corridor-median-intrusion.mjs --condition rollover --export .\median-rollover
node research/corridor-cli.mjs .\median-rollover\manifest.json --actions .\median-rollover\actions.jsonl
node research/corridor-median-intrusion.mjs --condition impact --export .\median-impact
node research/corridor-cli.mjs .\median-impact\manifest.json --actions .\median-impact\actions.jsonl
```

### 側翻侵入時的視線與光達

三組重用相同的直線走廊、側翻姿態、需求與清除時刻。對向後車在合成控制器第一次看見事故車後等待四個完整步進，下一步開始施加 4 m/s 的速限，持續 2.5 秒。中間的屏障位於兩方向的車身通行範圍之外。濃霧只改變地面走廊的光學消光，係數為 0.8 m⁻¹。光達在固定路側位置每步掃描一條光束，以 0.05 為最低回波強度。試驗以射線與事故車外框的交點核對回波來源，光達回波僅供量測。

| 模擬時刻 | 晴天 | 分隔帶遮蔽 | 濃霧 |
| --- | ---: | ---: | ---: |
| 首次可見 | 0.2 秒 | 1.0 秒 | 全程未達門檻 |
| 首次可歸因於事故車的光達回波 | 3.2 秒 | 3.2 秒 | 無 |
| 後車首次減速 | 0.7 秒 | 1.5 秒 | 8.2 秒 |
| 首次記為因事故占道而等候 | 12.1 秒 | 12.1 秒 | 10.7 秒 |
| 對向後車離場 | 36.1 秒 | 36.1 秒 | 36.1 秒 |

三組均在第 2.7 秒掃掠到對向車道，第 24.0 秒清除，高架車均於第 19.6 秒離場。濃霧組由交通核心的占道保護觸發減速。晴天組在事故車仍沿原車道行駛時看到目標並開始反應，依合成控制器的設定。實際視距、真人辨識時間和硬體回波靈敏度按現地資料校正。 [天候與駕駛視線模型](weather-visibility-validation.md#駕駛眼位遮蔽與閉環反應)

```powershell
node research/corridor-median-intrusion.mjs --compare-visibility
node research/corridor-median-intrusion.mjs --visibility fog --export .\median-fog
node research/corridor-cli.mjs .\median-fog\manifest.json --actions .\median-fog\actions.jsonl
```

### 同一事故下的駕駛注意力與反應

固定晴天、事故車姿態、交通需求、跟車模型與煞車能力，只更動對向後車對警告的反應。`first_visible_tick` 是環境模型第一次輸出可見，`first_noticed_tick` 是駕駛可注意到目標的第一步。合成控制器在注意到目標後等待設定的完整步數，再於下一步送出 4 m/s 限速。核心分別記錄限速命令前後的實際加減速與占道保護。自然駕駛研究指出，急迫程度、前車在視野中的擴張及駕駛是否看向道路，都會影響煞車時機。 [Markkula 等人的後車煞車研究](https://pubmed.ncbi.nlm.nih.gov/27450793/) · [SHRP 2 駕駛狀態與事故研究](https://pmc.ncbi.nlm.nih.gov/articles/PMC4790996/)

| 對向後車的設定 | 首次可見 | 首次察覺 | 察覺後設定的延遲 | 實際開始煞車 |
| --- | ---: | ---: | ---: | ---: |
| 參考反應 | 0.2 秒 | 0.2 秒 | 0.4 秒 | 0.7 秒 |
| 反應較慢 | 0.2 秒 | 0.2 秒 | 1.2 秒 | 1.5 秒 |
| 暫未注意 | 0.2 秒 | 1.9 秒 | 0.4 秒 | 2.4 秒 |

三組最大減速度均為 4.0 m/s²，事故車皆於 2.7 秒掃掠到對向車道。三組都無接觸，對向後車皆在 36.1 秒離場。這組參數用於控制變因，實際事故風險仍需按車距、相對速度、駕駛狀態與路面條件校正。擴展至混流時，注意時窗、反應延遲、安全車距與制動偏好可分開配置，再依車種和情境估計分布。輪胎抓地、制動極限及 AEB 應以各自的車輛和環境輸入表示。

Studio 可在「核心 → 車輛控制 → 分隔帶側翻的駕駛反應」選擇三組情境。

```powershell
node research/corridor-median-intrusion.mjs --compare-driver-response
node research/corridor-median-intrusion.mjs --driver-response attention-gap --export .\median-attention-gap
node research/corridor-cli.mjs .\median-attention-gap\manifest.json --actions .\median-attention-gap\actions.jsonl
```

