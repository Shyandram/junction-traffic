# cosim：SUMO 共模擬橋接

SUMO 跑外圍路網與需求，研究核心跑選定的細緻區域，兩邊以同一個 0.1 s 步長同步。預設跑單向隔離對照，SUMO 保留自己的車流。可用 `--bidirectional` 啟用實際雙向交換。 [雙向交換與驗收](#雙向交換)

不需 Python 與 SUMO tools；只用 `sumo` 與 `netconvert`（1.28.0）。TraCI 用戶端是 Node 寫的（`traci.mjs`）。

## A05 單向隔離測試

```powershell
node cosim/a05-oneway.mjs --out .\cosim\runs\my-run
```

選項：`--seed 42`、`--per-hour 300`（每小時車數）、`--demand-s 900`（發車時段）、`--motorcycle-share 0.35`、`--signals core|sumo`、`--permissive unknown|green`、`--net joined|node`、`--sumo-roads full|core`（見下方「匯入缺口」）、`--studio`（另寫一份 Studio 重播，含 SUMO 區外車流與外圍道路，見 `studio/README.md`）、`--sumo PATH`、`--netconvert PATH`、`--no-frames`、`--no-verify`。找不到 SUMO 時先看 `SUMO_HOME`。

流程：

1. **核心區域**：與 Studio、`site-scenario-cli.mjs` 相同的 A05 套件（`25.006206,121.312167`，半寬 150 m，快照 `research/fixtures/place-a05/osm.json`），改成 `external_flow` + `synchronous-v1`，需求清空。
2. **SUMO 路網**：同一份快照轉成 OSM XML，`netconvert` 以核心 ENU 原點為中心的橫麥卡托投影建網（`k=1`），所以 SUMO 的 x/y 就是核心的 ENU 座標。OSM 節點核對誤差 < 2 µm。快照中的道路延伸到區域外約 150–440 m，作為外圍路網。道路等級與核心匯入的相同；其他類型（A05 中是 `highway.track`）會被移除，`service` 開放汽機車。
3. **車道對照**（`lane-map.json`）：核心每條車道每公尺取樣，對到最近、同方向的 SUMO 車道。A05：89 條核心車道全部有對應，平均偏移 0.13 m。只有起點或終點在區域邊界 5 m 內的車道算入口或出口。A05 有 15 個入口、14 個出口，全部覆蓋。區域內部沒有前接或後接的車道（3 條起點、1 條終點）及前後都不接的車道（2 條）不交接，列在報告的 `core.*_ignored`。
4. **比例尺**：三邊都用公尺與同一個 WGS84 ENU 座標。核心投影與大地線距離的相對誤差約 1.5×10⁻⁸，SUMO 投影與核心相差 < 2 µm。SUMO 車型尺寸直接取核心的 `corridorVehicleFootprint`：汽車 4.5 × 1.85 m、機車 1.9 × 0.7 m；SUMO 預設是 5.0 × 1.8 m 與 2.2 × 0.9 m，比台灣常見車輛大。SUMO 預設車道寬也改成與核心相同的 3.25 m。A05 快照沒有任何 `width` 標籤，所以車道寬是**假設值**，不是實測。
5. **需求**（`sumo/trips.rou.xml`）：在 SUMO 外緣路段之間抽 Poisson 旅次，只保留最短路徑會穿過區域的起訖對，由 SUMO 自行路由。這組需求**未校準**，只用來測交接。
6. **交接**：車身完全進入核心入口車道時送出 arrival。入口里程以車頭投影取得，取整後限制在車道長度內。速度取 SUMO 當下速度，期望速度取該車在車道上的允許速度。車種、長、寬、高照 SUMO。出口取 SUMO 路徑上第一個覆蓋核心出口車道的路段。預設 `--routing core` 由核心從偵測到的入口車道檢查可達出口及必要換道。找不到可行路線時，車留在 SUMO 並記錄原因。`--routing legacy` 執行原先依車道後繼搜尋、可改派同路段鄰近入口的對照。SUMO 車頭越過核心出口車道終點即算離區，開過出口路段兩段以上仍未判到時記為 `passed_exit_edge`（偵測偏晚）。
7. **檢查**：每一步核對 `送出 = 核心 requested`、`requested = entered + pending`、`entered = exited + removed + 區內車數`。進入入口的 SUMO 車都要有交代：送出、略過，或在結束時仍在跨越中（`open_crossings`）。這條只是帳目恆等式。SUMO 端另外看三項：
   - `handed_after_skip`：略過後又在別處交接；
   - `handed_without_sumo_exit_end`：SUMO 端沒判到正常離區；
   - `inside_zone_without_entry`：車深入區域 20 m 以上卻沒經過任何核心入口。

   結束後用 `research/corridor-cli.mjs <manifest> --actions actions.jsonl` 離線重跑，結果必須與即時輸出逐位元組相同。

輸出：`report.json`（判定與統計）、`trips.json`（每車交接紀錄與略過原因）、`actions.jsonl`（每步輸入，可重建）、`replay.jsonl`（Studio 可開）、`core/`（核心套件）、`sumo/`（網路、需求、tripinfo）。

`passed` 只看協定（守恆、交代、無拒收、離線重跑相同）；`drained` 另外表示區內車是否在核心時長（1,844.3 s）內全部離開。

## 結果（2026-11-22，種子 42）

程式審查後修正以下各項，再加上車型尺寸與車道寬對齊核心後重跑：
- 入口與出口只限區域邊界；
- SUMO 端離區不看車道編號；
- 拒收後鎖定偵測到的入口；
- 移除核心沒有的道路類型；
- 建網失敗時一定關閉 SUMO。

| 需求 | 交給核心 | 略過 | 守恆違反 | 離線重跑 | 全部離開 | 區內時間 核心／SUMO（全部配對旅次） | 未經入口進區 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 300 veh/h × 15 min | 79 | 13 | 0 / 18,443 步 | 相同 | 是 | 平均 153 s／37 s（比 4.1） | 1 |
| 600 veh/h | 163 | 14 | 0 | 未檢（`--no-frames`） | 否（16 輛未出） | 155 s／36 s（4.3） | 5 |
| 1,200 veh/h | 307 | 24 | 0 | 未檢（`--no-frames`） | 否（67 輛） | 209 s／38 s（5.6） | 6 |

- 同設定跑三次，`actions.jsonl` 與 `replay.jsonl` 的雜湊相同。
- 300 veh/h：79 筆交接中 78 筆兩邊都判到離區（舊版只有 68／89，漏掉的多是慢的旅次，所以舊的比 3.1 偏低）。另 1 筆是 `passed_exit_edge`，見已知差異 4。
- 交接位置誤差：入口里程超出入口車道長度的修正，平均 0.03 m，最大 0.46 m。
- 路線長度：SUMO 里程與核心路線長度相差，中位數 −0.6 m。SUMO 的合併路口內部路徑較短，最多差 −10 m。
- 參考輸出：`cosim/runs/a05-oneway-reference/`（300 veh/h，約 180 MB，大部分是 `replay.jsonl`，可用 `actions.jsonl` 重建）；Studio 版是 `studio/runs/a05-oneway-reference.jsonl`。

### 匯入缺口：完整 SUMO 路網與同拓撲基準

核心匯入器不收的道路列在 `map.import_metadata.diagnostics`；A05 是兩條 `shared_single_lane_omitted`。`--sumo-roads` 決定 SUMO 端怎麼處理：

- `full`（預設）：保留完整 SUMO 路網，量化匯入缺口。報告的 `import_gap` 列出曾行駛在這些道路上的 SUMO 車。
- `core`：把同一批 OSM way 整條從 SUMO 移除，兩邊路網拓撲相同。

| 300 veh/h（種子 42） | `full` | `core` |
| --- | --- | --- |
| SUMO 路段 | 335 | 282 |
| 會穿過區域的起訖對（汽車） | 107 | 94 |
| 行經缺漏道路的 SUMO 車 | 18／85（21%） | — |
| 交給核心／略過 | 79／13 | 83／11 |
| `no_core_exit_on_sumo_route` | 2 | 0 |
| SUMO 端未正常判到離區 | 1 | 0 |
| 未經入口進區 | 1 | 2（已知差異 5） |
| 區內時間 核心／SUMO | 153 s／37 s（4.1） | 151 s／36 s（4.1） |
| 離線重跑 | 相同 | 相同 |

600 veh/h：`full` 有 33／166 輛（20%）行經缺漏道路；`core` 交接 168、略過 18（全是缺換道），時間比 5.1。21% 是「路線上任一處用到該 way」，含區外段（兩條 way 在完整來源各約 316、232 m），不等於區內流量。

### 已知差異（已回報 Codex）

1. **略過的交接（約 14%）多半是 `no_core_route_to_sumo_exit`（13 筆中 11 筆）。** 核心的選址路網沒有車道變換區（`lane_change_zones`），只能沿 `successors` 走。SUMO 的車可以在路段上換車道。例：民光東路車流進入 1275651455 的 0、1 車道後到不了春日路南向出口；只有第 2 車道接得到。區域內 SUMO 可行、核心不可行的「進口→出口道路」有 39 組，反方向沒有。另 2 筆是 `no_core_exit_on_sumo_route`：SUMO 路線走核心沒有的道路離開（見 4）。
2. **區內時間核心約為 SUMO 的 4 倍（舊版因離區偵測漏掉慢的旅次，寫成 3 倍）。** 核心用合成的逐群組號誌：每個號誌節點的群組輪流綠 18 s，週期 = 群組數 × 21 s，相鄰節點不連動。春日路北向到民光東路的路線要過 7～8 個號誌節點。SUMO 用 netconvert 推估的號誌，主路綠燈較長。600 veh/h 時春日路北向回堵 17 輛，隊列仍在移動，不是死結。
3. **號誌位置不一致，所以 SUMO 號誌只能部分代入。** 核心的號誌群組掛在標記節點旁的路口節點（合成控制）。SUMO 的 `joined` 會把相近號誌併成一個大號誌；`node` 則在每個標記節點與行穿線號誌節點各放一個。`--signals sumo` 實驗結果：
   - `joined`：40 群組中 14 個可對到 SUMO link，部分群組因跨多個 SUMO link 永遠無法同時非紅；
   - `node`：只對到 11 個；
   - 永久許可綠 `g` 照核心文件送 `unknown` 時，左轉會卡住（27 輛中 20～24 輛未出）。

   所以預設 `--signals core`，SUMO 號誌只作實驗。
4. **核心地圖缺兩條區內道路。** 民光東路310巷（way 740885375）與青溪三路（way 740885377）都是單線道 `highway=residential`，快照中有，SUMO 也有，但核心地圖沒有任何車道。SUMO 的車會經過它們進出區域，核心看不到。例如 300 veh/h 的 t18 從 310 巷進區；t14 原定走春日路南向出口，SUMO 卻在區內右轉青溪三路離開。原因是核心匯入器不收雙向單車道道路（診斷碼 `shared_single_lane_omitted`），已請 Codex 決定要補進核心，還是讓 SUMO 也移除。
5. **入口對照缺口（原幾何比對）。** 西側邊界的核心入口車道很短，SUMO 把該處併成大路口。從邊界外直接轉入 1296958151 的車，在原入口表找不到所經路口接線。見下方的 [邊界轉彎接線](#邊界轉彎接線)。

### 由實際入口車道規劃換道

橋接器把量測到的入口車道、車頭里程、車型和 SUMO 出口候選交給 `CorridorWorld.planBoundaryArrival()`。同一出口路段有多個候選時，先選換道次數較少的方案，再依起始路徑車道數及出口 ID 排序。橋接器記錄核心規劃結果供診斷，實際合流仍由核心逐步執行。換道旅次暫未納入路徑長度比較。

合成驗收從內線入口經兩個有標線的換道區抵達匝道。車若已超過可用換道區，橋接器記下原因，車繼續由 SUMO 控制。A05 以 300 veh/h、15 分鐘、種子 42 對照，新舊模式各交接並完成 79 輛、略過 13 輛，18,443 步守恆違反均為零。新舊模式的動作與重播檔逐位元組相同。現有 A05 快照沒有可用換道區，11 輛仍因出口路徑不可達而略過。兩種模式都把車頭里程限制在車道長度內，與較舊的參考檔相比有一筆里程約差 0.12 微米。

```powershell
node --test research/cosim-bridge.test.mjs
node cosim/a05-oneway.mjs --routing legacy --out .\.verification\a05-entry-legacy
node cosim/a05-oneway.mjs --routing core --out .\.verification\a05-entry-core
```

### 邊界轉彎接線

預設的 `--entry-mapping connector` 在直接幾何入口比對之外，核對 SUMO 的入口車道、路口內接線與接收車道。接收車道須與既有核心入口的唯一可確認後繼對應。只有先追蹤到車在區外來源車道上，再觀測到它進入對應接線，橋接器才會等待它完整駛入接收車道並送出交接。這可處理 SUMO 把原核心入口併入大型路口的情形，也避免僅憑路口內的單一位置接手車輛。成功旅次有 `entry_connector_id`，連接表有 `entry_connectors`，可回查實際接線。

`--entry-mapping direct` 保留只依車道幾何比對的基準。兩種模式皆為單向交接，SUMO 仍保留自身的同一路徑作為獨立對照。

A05 的種子、15 分鐘發車時段及號誌保持相同。

| 需求（veh/h） | 交接數，直接 → 接線 | 完成出區，直接 → 接線 | 深入區內但未對到入口 | 接線組離線重播 |
| ---: | ---: | ---: | ---: | --- |
| 300 | 79 → 81 | 79 → 81 | 1 → 1 | 逐位元組相同 |
| 600 | 163 → 167 | 147 → 151 | 5 → 3 | 逐位元組相同 |
| 1,200 | 307 → 312 | 240 → 245 | 6 → 3 | 本次未輸出影格 |

三組接線模式皆在 18,443 步中無車流守恆違反或核心拒收。600 veh/h 組保留基準所有 163 筆既有交接事件，並補到西側兩輛右轉車及其他兩次較短的入區旅次，四趟均離場。同一輛 SUMO 車或可多次進出，因此交接以旅次計數。600 與 1,200 veh/h 的剩餘漏報均行經核心未匯入的民光東路 310 巷。橋接核對已觀測到的區外來源車道與路口接線，單一取樣跳過整段接線時仍不足以確認來源。

```powershell
node cosim/a05-oneway.mjs --per-hour 600 --entry-mapping direct --out .\.verification\a05-entry-direct-600
node cosim/a05-oneway.mjs --per-hour 600 --entry-mapping connector --out .\.verification\a05-entry-connector-600
```

## 雙向交換

開啟 `--bidirectional` 後，橋接先核對原 SUMO 路線剩餘路段中是否有可用接收車道。核心受理入場後，橋接取消原 SUMO 車輛訂閱並移除外圍車，保留原 ID、車型、速度係數和回程路線。核心離區後，橋接以相同 SUMO ID 發出插車請求，等 SUMO 確認實際入場才完成交回。每條 SUMO 接收車道至多一輛待寫回，共用同一接收道的 Junction 車使用同一組名額。回到 SUMO 的車沿原路線剩餘路段，以有上限的 `departSpeed=max` 讓 SUMO 依下游限速、路權及車距收車。上限依離區速度或短接續段的預估速度和接收車道限速決定。車輛出現時核對實際插入速度，還原速度係數並釋出該車道名額。每步另核對原發車數是否等於已抵達、SUMO 在途、Junction 在途及等待寫回的總和。 [同步步進欄位](../docs/synchronous-boundary.md) · [SUMO 插車規格](https://eclipse.dev/sumo/docs/Simulation/VehicleInsertion.html) · [SUMO 發車速度](https://eclipse.dev/sumo/docs/Definition_of_Vehicles%2C_Vehicle_Types%2C_and_Routes.html#departspeed)

兩張路網若在邊界相差一小段，且有同方向的原路線接收車道，最多採用 10 公尺的接續段。用固定 1.5 m/s² 及速限估計接續時間，列入交回等候時間。超距或找不到接收車道時，原車繼續由 SUMO 執行並在報告留下原因。這個接續段在模擬邊界外，時間是估算，實車交接速度與邊界地圖仍可進一步校核。

最初使用全區共用名額時，A05、種子 42、300 veh/h、15 分鐘發車的 85 輛 SUMO 車均抵達終點，81 趟以原 ID 完成雙向交接。18,443 步無守恆違反，該次的交回紀錄、輸出雜湊及離線重播重複一致。提高負載後，一輛進不了接收車道的車會占用全區唯一名額。 [原始基準與單車對照](../docs/sumo-cosim-and-native-core.md#a05-雙向交接負載)

逐接收道名額與可調插入速度啟用後，300、600、1,200 veh/h 分別交回 81、152、232 趟。三組期末均無車等待 SUMO 接回。600、1,200 veh/h 仍分別有 13、67 筆核心在途或待入，研究區使用的合成號誌與路網仍需校核。兩個負載的 `t124` 都在寫回後下一步入場，密集組完整影格離線重播一致。 [修正後的同需求重跑](../docs/sumo-cosim-and-native-core.md#逐接收車道與速度上限)

```powershell
node cosim/a05-oneway.mjs --bidirectional --out .\.verification\a05-bidirectional-example
```

### 實際 TraCI 的合成驗收

這項選配測試以 SUMO 1.28.0 的 `netconvert` 生成一條直線道路，讓一輛汽車和一輛機車各經過 SUMO、Junction、SUMO。兩車採固定出發時刻。控制組只在汽車接近 Junction 出口時施加 2 m/s 限速，並獨立重跑一次。

```powershell
$env:TRAFSIM_LIVE_SUMO = '1'
node --test cosim/synthetic-live.test.mjs cosim/synthetic-pedestrian-live.test.mjs cosim/boundary-transport.test.mjs
Remove-Item Env:\TRAFSIM_LIVE_SUMO
```

測試優先使用 `SUMO_HOME` 下的執行檔，其次使用 `.verification/sumo-1.28.0-native-sdk/sumo-win64-1.28.0/bin/`，最後從 `PATH` 尋找。TraCI 用戶端透過 `127.0.0.1` 連到測試啟動的 SUMO 程序。每次測試會在 `.verification/synthetic-live-sumo-*` 保留網路、動作、重播、逐步代理歸屬和報告。

兩組汽車分別在第 155／197 步離開 Junction，並在第 207／263 步抵達 SUMO 終點。控制組寫回時實際以 2 m/s 插入，之後恢復原速度係數 0.9。機車兩組皆在第 538 步抵達。每組 750 步的即時交換均無重複歸屬、守恆違反、碰撞或傳送。只用動作日誌可逐位元組重播 Junction，獨立控制組的動作、重播及交換記錄雜湊一致。

#### 雙車道持續負載及尾段排隊

同一指令也執行雙車道基準、限速控制及獨立控制重跑。每組固定種子 42、步長 0.1 秒，共 6,000 步。兩條車道各排定 190 輛車，每道發車間隔 2.8 秒，含 254 輛汽車及 126 輛機車。另有一輛 SUMO 車從第 460 秒起在車道 0 的接收點下游停靠 62 秒。此車全程由 SUMO 管理。

- 每組 381 輛都抵達終點，其中 380 輛各以原 ID 完成進入 Junction 和交回 SUMO。逐步將已出發 ID 分配到 SUMO 在途、Junction 行駛或待入、等待 SUMO 確認寫回，以及已抵達。每筆寫回均核對原車種、速度係數、接收道、剩餘路線和插入速度。
- 每組同時在途最多 40 輛，Junction 行駛及待入分別達 27 輛及 5 輛。兩條接收道曾同時有待寫回車，車道 0 最久等候 62.5 秒，Junction 同道同時有 23 輛低於 0.5 m/s。車道 0 有已等候至少 1 秒的待寫回車時，車道 1 仍完成 23 次寫回。
- 限速機車抵達終點的時刻由 300.8 秒移至 305.5 秒，車道 1 的 190 趟紀錄一致。三組皆無所有權或數量差異、SUMO 碰撞或傳送，Junction 逐幀也無同道車身重疊。從動作日誌離線重播的 Junction 輸出逐位元組一致，控制組的動作、重播和交換日誌 SHA-256 亦與獨立即時重跑一致。

每次執行會在 `.verification/synthetic-live-sumo-load-*` 保留建網輸入、核心套件、逐車報告、動作、重播及逐步所有權記錄。此直線案例使用固定車道及已知接收道。 [車輛共同檢查點](#sumo-與-junction-的車輛共同檢查點)

#### 失能車接管、清除及行穿線

同一指令用三輛實際 SUMO 車執行基準、失能車、獨立失能車重跑與行人對照，每組 750 步。失能組從前車的 Junction 交通姿態接手，按固定 5 m/s² 直線減速度回報每步位置及速度，在 7.9 秒進入物理控制、10.0 秒停穩、22.0 秒清除。減速度和清除時間由試驗設定。移動期間及停穩後，車輛維持原 ID 和 Junction 歸屬，停止接受交通控制，所在車道持續占用。清除步移除占用及所有權，全程只有一次 SUMO 出發，沒有寫回該失能車。

後車累計 8.3 秒標記為受失能車阻擋，曾完全停車，並在清除後以原 ID 寫回 SUMO。相對基準，後車抵達由 24.2 秒延至 36.5 秒，稍晚發車的機車均在 53.8 秒抵達。走行姿態、控制和清除都可用動作日誌逐位元組重播，獨立即時重跑的動作、重播與交換記錄 SHA-256 一致。

行人組在相同路網加入一位 Junction 行人。行人在第 60 步請求穿越，排隊 26 步，前車因穿越等候 45 步，抵達時間由 20.7 秒延至 27.8 秒。橋接的車數守恆不累計 Junction 端行人排隊。每步查詢 SUMO 的行人清單皆為空，這組驗收的是 Junction 行人對實際交接車流的影響。四組均無車輛歸屬或數量差異、SUMO 碰撞或傳送，以及 Junction 逐幀車身重疊。逐步占用、所有權、比較報告與日誌位於 `.verification/synthetic-live-sumo-incident-*`。

#### SUMO 行人雙向交接

合成路網提供明確配對的平面行穿線和兩端路緣。SUMO 行人接近入口後，`SumoPedestrianExchange` 以 `pedestrian_arrivals` 送出 `id`、`crosswalk_id`、`direction` 和 `speed_mps`。核心在 `frame.boundary.pedestrians` 獨立回報請求、進入及離開。接受排隊或開始穿越時，橋接從 SUMO 移除該人，穿越完畢後則以原 ID、行人類型、目的地里程及剩餘道路建立 SUMO 行走階段，等 SUMO 確認發車與實際階段後才完成交回。逐步分區核對 SUMO 在途、Junction 待入、穿越中、待寫回及已抵達的行人 ID。車輛守恆獨立核對。

三組各 600 步。行人於第 93 步移交 Junction，在路緣等候 0.3 秒，第 96 步開始走，第 136 步到達對側，第 137 步以 `walker` 原 ID 在 SUMO 繼續走 `walk-out` 和 `walk-destination`。車輛在 Junction 有 27 步標記為等待行人，抵達時間由 21.7 秒延至 27.0 秒。行人從全程 SUMO 基準的 25.0 秒改為 27.8 秒抵達。三組 Junction 重播可由動作日誌逐位元組重建，兩次交接的輸出雜湊相同。

同一步刻意提交未進場行人的限速，核心拒絕後，TraCI 仍查得到原行人，橋接可以用已確認的 SUMO 影格重試。路緣位置超出誤差、原階段不受支援或交接結果無法確認時，這一輪工作階段會停止。單一行走階段使用交界實測步速，合成案例採樣約 1.019 m/s。現地路緣對齊另需驗收。逐步證據及主報告位於 `.verification/synthetic-live-sumo-pedestrian-exchange-*`。

#### 經核對的多階段行人續走

多階段旅程透過 `readPedestrianPlan({ manifestPath, sha256 })` 讀入 `sumo-pedestrian-plan-v1` 清單，將回傳值作為 `SumoPedestrianExchange` 的 `pedestrianPlan`，並用 `TraciClient.launch` 的 `pinRoute: true` 啟動。清單的 `route_sha256` 須與啟動前擷取的單一路線檔雜湊及交接前重新核對的雜湊一致。檢查點還原會再次比對原啟動雜湊。Node 和 SUMO 分別開檔，執行流程須保持路線來源穩定。`persons` 為帶 `id` 及 `stages` 的行人列，清單本身由獨立保留的 SHA-256 核對。TraCI 可讀回階段種類、路段順序及端點里程，未開始步行階段的指定步速或時長由清單提供。移除前核對原始階段，寫回時逐段核對實際 SUMO 階段的可讀欄位。

首段 `walk` 須有 `edges`、`departure_pos_m`、`arrival_pos_m` 及 `speed_mps`。接續 `walk` 可選指定步速或 `duration_s`。接續 `wait` 須有前一階段終點的單一路段和 `arrival_pos_m`、相對 `duration_s` 及 `activity`。停等只能承接前一階段的終點。每次交接須對應連續路線中可唯一定位的行穿線邊。可信清單中含交接的步行階段須指定步速，後續定時步行仍可保留。乘車、命名停靠設施及絕對時間發車需另行支援。

三階段案例讓 `walker` 於第 85 步從 SUMO 交接，第 131 步以原 ID 及行人類型寫回，先走剩餘兩段至 6.0 公尺處，停等 3.0 秒，再走 `walk-destination` 和 `walk-final` 至 5.0 公尺處。最後一段指定 7.0 秒，兩組都經過 72 個步進間隔才抵達。全程 SUMO 於第 330 步抵達，共模擬於第 342 步抵達。行人交接組的汽車讓行 21 步。缺少可信清單、原停等資料不符或路線檔雜湊不符時拒絕交接，原人仍在 SUMO。獨立即時重跑及離線重播逐位元組一致，證據位於 `.verification/synthetic-live-sumo-pedestrian-continuation-*`。

#### 同一行程的多處行穿線

交回 SUMO 後，橋接保留已確認的剩餘路線。到達下一處有配對的路緣時，用相同 SUMO ID 和 Junction ID 再次交換。從第二次起，以遞增的 `crossing_visit` 標記穿越次數。Junction 只在前一次穿越完成後接受下一個編號，並以同一名冊排除與車、其他行人及障礙物的 ID 衝突。

實際 SUMO 600 步情境中，`walker` 分別在第 85 和 220 步移交兩處行穿線，第 153 和 255 步確認回到 SUMO，後續停等與定時步行延續至第 465 步抵達。兩輛汽車也完成旅次。標準 CLI 重播產生 601 幀，保留兩處的清空時刻。

```powershell
node cosim/multi-crosswalk-demo.mjs
```

路網、續走清單、共模擬報告及重播動作保存到 `.verification/synthetic-sumo-multi-crosswalk-*`。

#### 行人事故接管與清除

SUMO 行人進入 Junction 行穿線後，可由外部物理輸入接管。同一個 ID 從穿越模型移交到物理模型。移動或停留的外框仍參與道路占用，清除時在共模擬的行人名冊記為事故移除。一般穿越在對側路緣交回 SUMO，事故清除則結束本次旅程。

合成跌倒情境實際以 SUMO 執行 600 步。`walker` 完成第一處穿越，第二處於第 232 步移交物理模型，第 258 步清除。北側來車在占道期間煞停，於第 286 步通過，兩輛車均抵達。跌倒姿態與清場時間由場景指定。

```powershell
node cosim/multi-crosswalk-demo.mjs --accident
```

共模擬報告、SUMO 路網及標準重播動作保存在 `.verification/synthetic-sumo-crosswalk-fall-*`。

#### 事故後復行

另一組場景由物理模型更新行人為直立、停穩的狀態，並送出 `physics.returned_pedestrians`。核心在原穿越列投影復行位置，檢查已進入衝突區的車、鄰近行人、障礙及庇護島，再恢復原方向與速度。復行當步保留先前的物理占用，步行占用隨同一次時鐘接手。橋接保留同一次 `crossing_visit`，等原行人完成穿越才以原 ID 和剩餘步行階段交回 SUMO。收據保留物理接管及復行時刻。

實際 SUMO 跑完 600 步。`walker` 在第二處行穿線第 232 步由物理模型接管，第 259 步復行，第 278 步抵達對側，第 279 步交回 SUMO。北側車輛在物理占道期間停等，於第 307 步通過。行人完成原行程的停等及定時步行，在第 489 步抵達。復行姿態由情境指定。

```powershell
node cosim/multi-crosswalk-demo.mjs --recover
```

報告與標準重播動作保存在 `.verification/synthetic-sumo-crosswalk-recovery-*`。

#### SUMO 步行路段的事故接管

設定 `incidentEdges` 指定可接管的平面步行路段，再由 `decideIncident` 根據當步行人位置決定是否接管。橋接核對 SUMO 行人的實際步行階段、道路、位置及方向，待 Junction 接收原 ID 後移除 SUMO 端的行人。事故姿態若占用車道，會影響 Junction 車輛的停讓。清場結束該趟行程並保留事故路段及上一次穿越紀錄。

600 步案例中，行人走過第一處行穿線後，於第 214 步在 `walk-middle` 被接管，第 251 步清場。控制器指定滑入車道的姿態與移動。北側來車停等 23 步，於第 279 步通過，兩輛車均抵達。

```powershell
node cosim/multi-crosswalk-demo.mjs --exterior-accident
```

報告與重播動作保存在 `.verification/synthetic-sumo-exterior-pedestrian-incident-*`。

#### 步行路段事故後復行

支援原地復行。橋接保存接管時的原生路段里程、行人型別與剩餘步行階段。後續停等及定時步行由原行程的可信清單復原。控制器需將行人送回原位置並站穩才可交回。包含重複路段、站點目的地或缺少可信後續階段的行程目前可接管及清場。

600 步案例中，行人第 214 步被接管、第 253 步離開 Junction 物理狀態、第 254 步由 SUMO 確認恢復步行，完成第二處行穿線後於第 526 步抵達。來車曾停等 21 步，兩輛車皆正常抵達。事故姿態與原地恢復由場景控制。

```powershell
node cosim/multi-crosswalk-demo.mjs --exterior-recovery
```

報告與重播動作保存在 `.verification/synthetic-sumo-exterior-pedestrian-recovery-*`。

#### PhysicsWorld 碰撞與清除

同一指令也執行一組基準和兩次由 `PhysicsWorld` 求解的合成接觸。SUMO 車進入 Junction 後，物理端從該車已提交的交通姿態接手，以 0.01 秒子步計算啟用輪胎的車輛動力與固定障礙的接觸。`corridorPhysicsWorldFrame` 將物理時間轉成同步時鐘，送入 0.1 秒的 Junction 步進。固定障礙配置及第 220 步清除均由試驗指定。

物理端在第 79 步接手，於 8.562962963 秒求得一次接觸。Junction 在第 86 步發布 `external_physics`，原始接觸時間、車輛 ID、撞擊參與者與衝量等欄位逐項相符。相對速率為 10.8 m/s，耗散能約 85.51 kJ，求解結果使前車失能。前車在第 90 步停穩，直到清除都由 Junction 持有，期間及清除後皆無 SUMO 再入場。

後車累計 8.6 秒受阻且完全停車，恢復後以原 ID 寫回 SUMO，抵達時間由 24.2 秒延至 36.8 秒。稍晚發車的機車仍於 53.8 秒抵達。三組各 750 步，逐步所有權守恆，SUMO 無碰撞或傳送。離線重播逐位元組一致，獨立即時重跑也得到相同的接觸內容、所有權記錄與 SHA-256。原始求解器事件和 Junction 事件並列保存在 `.verification/synthetic-live-sumo-physics-world-*` 的報告。

#### 受力限制拖吊清場

橋接可用 `vehicleResponses` 依 SUMO 車輛 ID 設定 Junction 的 `response_role` 和 `response_to`。SUMO 的 `truck` 類別進入允許重車的 Junction 車道時，保留原 ID 及車身尺寸。

750 步合成情境中，拖車事先停在事故點下游。PhysicsWorld 產生碰撞、失能和停穩，後車於第 154 步停車。受抓地、滾動阻力與制動限制的拖吊從第 155 步開始。拖車及事故車的車身與當步掃掠在第 220 步離開道路，第 271 步停妥，第 272 步清除並結束兩個 ID。後車以原 ID 回到 SUMO，於第 349 步抵達。拖離走向與抓地係數由合成場景設定，清場時點由求解與占用結果決定。

```powershell
$env:TRAFSIM_LIVE_SUMO = '1'
node --test --test-name-pattern='force-limited tow clears' cosim/synthetic-live.test.mjs
```

報告及動作日誌位於 `.verification/synthetic-live-sumo-force-limited-tow-*`。

雙車道版本各有一輛事故車及拖車。兩組從各自車道向外拖離。第一組的車身掃掠於第 229 步離開道路，第一條車道的後車於第 299 步已回到 SUMO。第二條車道當時仍受阻，於第 349 步淨空，後車於第 419 步回到 SUMO。兩車都沿原車道交回並抵達目的地。第二組的作業延遲與較低抓地由場景指定。

```powershell
$env:TRAFSIM_LIVE_SUMO = '1'
node --test --test-name-pattern='staged force-limited towing' cosim/synthetic-live.test.mjs
```

#### 雙車道事故分階段清除

同一批五輛車分別執行 750 步基準與事故組。兩條車道的前車先由 SUMO 移交 Junction，再從原行駛姿態交給同一個 PhysicsWorld。兩車各與跨越雙車道的合成固定障礙接觸，分別在 8.563、8.763 秒產生由求解器回報的接觸。第 92 步兩車停穩，核心以事故車姿態推算各自的車道占用。清除時刻由案例指定。

車道 0 在第 200 步清除，後車於第 297 步以原 ID 寫回 SUMO。當步車道 1 的事故車仍占道，後車靜止等待，至第 330 步清除後才於第 427 步寫回。兩條車道的後車相較基準分別晚 10.6、23.4 秒抵達。晚發的機車兩組都在第 588 步抵達。逐步核對所有權、求解事件和受阻車道，兩組動作均可離線逐位元組重播。此案例使用共用障礙測試兩道事故及分段清除。證據位於 `.verification/synthetic-live-sumo-staged-incident-*`。

#### 單一旋轉事故車跨占兩道

同一批四輛車分別執行 750 步基準與事故組。前車由實際 SUMO 移交 Junction 後，以原姿態進入 PhysicsWorld。偏心撞擊在 8.596 秒發生，前車第 102 步停止，車身偏航 0.3475 rad（約 19.9°），同一車身的端點及掃掠占用均涵蓋兩道。之後保留外部物理姿態更新權，以零速度保持停穩，並按指定橫移軌跡分兩段拖離。拖移為腳本位移，持續使用求解所得的偏航與車身形狀。

車道 0 在第 209 步離開車身端點及掃掠占用，第 299 步後車以原 ID 寫回，此時車道 1 的後車仍停等。車道 1 在第 350 步離開占用，後車於第 440 步寫回。事故車最後在第 385 步從路外移除，兩次放行均依實際投影而發生。兩道後車的抵達時間分別由 24.2 秒延至 35.0 秒、由 24.4 秒延至 49.1 秒，晚發機車仍於 58.8 秒抵達。兩組逐步所有權核對及逐位元組離線重播均通過。證據位於 `.verification/synthetic-live-sumo-rotated-wreck-*`。

#### PhysicsWorld 兩車、五車與七車連環追撞

每組車輛都先由 SUMO 發車，待全部在 Junction 共存才從同一個已提交影格接管。PhysicsWorld 以 0.01 秒子步啟用輪胎動力，前車先煞車，其餘車輛各於首次接觸後煞車。接觸鏈由求解器產生，日誌核對每一筆接觸的原始時間、參與者、衝量與來源，持續接觸另行計數。車輛移動期間保留逐輪遙測。全部停穩後在合成試驗指定的第 520 步清除。

| 接管車數 | 接觸／持續接觸 | 全部停穩 | 受阻後車的抵達時間 |
| --- | --- | --- | --- |
| 2 | 1／0 | 10.3 秒 | 40.0 → 79.1 秒 |
| 5 | 25／11 | 22.1 秒 | 46.6 → 73.4 秒 |
| 7 | 72／42 | 30.1 秒 | 51.0 → 69.8 秒 |

各組同批需求的基準與事故執行均為 1,200 步。後車皆完全停車，分別有 35.1、22.9、14.8 秒標記為受到事故車阻擋，清除後以原 ID 寫回 SUMO。事故車從接管到清除都歸 Junction 管理，各只有一次原始 SUMO 發車。稍晚出發的機車皆在 103.8 秒抵達。逐步代理歸屬及離線重播全部通過，七車事故以獨立 SUMO 與求解器再次執行，動作、重播及歸屬日誌逐位元組一致。數字來自固定清除時間的合成對照。證據位於 `.verification/synthetic-live-sumo-pileup-*`。

### TraCI 逾時、中斷及重跑

TraCI 預設每項請求等待回覆 30 秒，可用 `TraciClient.launch` 的 `requestTimeoutMs` 設定。逾時、斷線及失效連線使該用戶端關閉。步進端核對 SUMO 回報的時鐘，拒絕重複、跳步或並行的 `SIMSTEP`。如果 SUMO 已確認步進，而 Junction 在提交前拒絕控制動作，呼叫端可修正該動作並在同一步重送 `stepJunction`，沿用已確認的 SUMO 影格。

當 `SIMSTEP`、交接指令或其回覆中斷，可能有已執行但尚未確認的所有權變更。橋接保留最後完整提交步號，回報失敗步號與階段，並拒絕該工作階段後續步進。完整動作日誌前綴可離線重播或用來核對從同一版本、需求與種子開始的新執行。符合條件的工作階段可從之前保存的共同檢查點啟動新程序。

本機測試在第 48 步確認 SUMO 已移除第一輛交接車後終止測試程序。原工作階段保留第 47 步為最後完整提交，三次續跑呼叫全部重現原錯誤，移除指令只執行一次。以相同輸入重新啟動 SUMO 和 Junction，第 47 步以前的動作及重播逐位元組一致，兩車分別於第 207 與 538 步抵達。另以本機測試伺服器延遲或切斷 TraCI 回覆，確認用戶端未重送 `SIMSTEP`。逐步紀錄及雜湊位於 `.verification/synthetic-live-sumo-interruption-*`。

### SUMO 與 Junction 的車輛共同檢查點

`joint-checkpoint.mjs` 在兩端都提交同一步時保存。一般情況下，SUMO 以原生狀態檔保存路網與亂數狀態，橋接保存讀值、移交紀錄及歸屬。SUMO 持有行人或尚有待確認的寫回時，以動作日誌重建雙引擎。還原會啟動全新的 SUMO 程序，核對輸入、時鐘、在途 ID、讀值和 Junction 觀測後才允許下一步。

以 `SUMO_CHECKPOINT_OPTIONS` 啟動 SUMO，在 `SumoBoundarySession` 開啟 `checkpointing`，並保存每個成功步進回傳的 `action`，每筆以 `JSON.stringify` 加換行連接。可使用下列介面將檢查點保存至新目錄，再把回傳的清單雜湊與存檔分開保留。`inputFiles` 要列出本輪使用的全部 SUMO 輸入。還原使用同版程式碼，`createBridge(world)` 需重建原設定的路網對照，以及相同的確定性路線規劃器和設定。還原後使用新工作階段和回傳的觀測，並從回傳的既有 `actions` 接續保存動作。

```javascript
const reference = await saveJointCheckpoint(checkpointDirectory, { session, scenario, actions, inputFiles });
const recovered = await restoreJointCheckpoint(reference, { scenario, createBridge });
```

實測第 65 步有一輛車在 Junction、一輛車在 SUMO。舊 SUMO 單獨推進至第 66 步後被終止，新程序從第 65 步還原。第 170 步再次保存並還原，此時已有一輛車沿橋接建立的路線回到 SUMO。兩次還原後三車仍在第 207、242、538 步各自抵達，完整動作、重播與寫回收據和不中斷組一致。部分提交及雜湊不符均拒絕。證據位於 `.verification/synthetic-live-sumo-checkpoint-*`。

車輛案例待 SUMO 確認插車時仍拒絕保存。外部號誌源及有單獨狀態的控制器還需要各自的持久化契約。只可從先前完成保存的步號恢復，須重新執行其後尚未保存的步進。

#### Junction 持有行人時的共同檢查點

行人工作階段用 `SUMO_PEDESTRIAN_CHECKPOINT_OPTIONS` 啟動 SUMO。還原時額外傳入 `createPedestrians()` 建立相同路緣對照的 `SumoPedestrianExchange`。檢查點保留 SUMO 原 ID、Junction 等候或穿越階段、剩餘 SUMO 行走路段、終點里程及交接收據。

實測在第 93 步保存路緣排隊、第 110 步保存穿越途中，兩次都讓舊 SUMO 單獨再進一步後終止程序。從共同檢查點恢復後，`walker` 仍在第 137 步以原 ID 寫回，沿 `walk-out`、`walk-destination` 走至原定 6.0 公尺里程，並於第 278 步抵達。汽車於第 270 步抵達。600 步動作、重播、所有權紀錄及寫回收據均與不中斷組一致。

#### SUMO 持有行人時的共同檢查點

SUMO 1.28 原生存檔會將第 150 步的在途行人終點里程從 6.0 公尺改為 3.5 公尺，也會捨入當前車道里程。共同檢查點在 SUMO 持有行人時使用 `restore_mode: "journal"`。從相同輸入、種子與程序版本重跑雙引擎到原提交步，逐步核對動作，再核對行人的位置、里程、剩餘階段、車輛讀值、兩端歸屬與 Junction 觀測。還原耗時隨已提交步數增加。

第 150 步的在途行人由日誌還原後，保留原終點 6.0 公尺與原車道里程。600 步的動作、重播、歸屬和接收收據與不中斷組一致。原生探針與結果位於 `.verification/synthetic-live-sumo-pedestrian-checkpoint-*`。

#### 事故控制與待寫回的共同檢查點

若使用外部 `control`，還原時傳入可接續的控制器。還原過去步數只使用已提交的控制輸出。控制器可用 `checkpointState()` 提供可序列化狀態，並以 `restoreCheckpointState(state)` 在驗證完成後初始化。使用 SUMO `SignalFeed` 時，共同檢查點保存號誌對照、原始燈態和統計，在新 SUMO 程序重訂閱並從日誌核對。控制器若持有獨立物理程序，須透過自己的還原方法重建該程序。

車輛或行人已送出 SUMO 寫回、等待下步發車通知時，可保存共同檢查點。還原從日誌重建新程序的待確認紀錄，等發車通知才完成交接。600 步案例於第 165 步在汽車待寫回時重啟，第 230 步在事故期間帶控制器狀態重啟，第 253 步在行人待寫回時重啟。第 231 步的 SUMO 號誌由綠轉黃，行人與兩輛車均完成原行程。

```powershell
node cosim/multi-crosswalk-demo.mjs --exterior-recovery --checkpoint
```

## 檔案

| 檔案 | 內容 |
| --- | --- |
| `traci.mjs` | Node TraCI 用戶端：啟動 SUMO、訂閱、步進、取值 |
| `osm-xml.mjs` | OSM JSON → OSM XML |
| `sumo-net.mjs` | 建網（ENU 投影、service 道路開放汽機車以對齊核心）、讀 `.net.xml` |
| `lane-map.mjs` | SUMO↔核心車道對照、核心路線與長度 |
| `demand.mjs` | 合成需求 |
| `signals.mjs` | SUMO 號誌 → 核心群組（實驗） |
| `bridge.mjs` | 交接狀態機、SUMO 端離區判定、守恆與 SUMO 端診斷、統計；Studio 用的區外車與外圍車道 |
| `boundary-transport.mjs` | TraCI 步進、訂閱及雙向代理歸屬的共用交換流程 |
| `joint-checkpoint.mjs` | SUMO 原生狀態、已提交的動作及車輛與行人歸屬的共同檢查點 |
| `pedestrian-exchange.mjs` | 明示路緣對照、行人交接、趟次守恆與原 SUMO 步行階段回插 |
| `pedestrian-plan.mjs` | 多階段行人清單及原 SUMO 路線的雜湊與階段核對 |
| `return-traffic.mjs` | 接收車道檢查、短距離接續時間與交回佇列 |
| `core-scenario.mjs` | 核心區域套件（只呼叫 `research/` 的匯出函式） |
| `a05-oneway.mjs` | 主程式 |

## 下一步

- 校核 A05 的實際換道區、號誌位置、`g` 的語意與兩條缺漏道路。
- 在更複雜的路網與現地條件下，校核交界速度及排隊，並擴大共同檢查點可保存的交換狀態。
