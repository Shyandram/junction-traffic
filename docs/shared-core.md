# Junction 共用核心與客戶端契約

模擬器負責路網、號誌、代理行為、運動和時間步。顯示端以場景座標與已執行的觀測資料呈現世界，並把操作意圖交給服務。瀏覽器與桌面客戶端可連入同一個活躍實驗。CLI 批次執行依場景使用相同的 `ClosedLoopWorld` 或 `CorridorWorld`，並保留完整的逐步結果。 [場景與步進模型](scenario-step-v0.md)

介面與 3D 工作可使用 STOP 和路邊停車的共用測試場景。 [共用資料夾交接](core-client-handoff.md)

## 目前的執行方式

| 用途 | 入口 |
| --- | --- |
| 可控制的合成閉環 | `node research/simulation-server.mjs` 啟動待轉區，`node research/simulation-server.mjs --manifest path` 啟動標準走廊 |
| 批次容量配對及完整逐步輸出 | `node research/capacity-cli.mjs` 或加 `--stream 1`／`--stream 2` |
| 通用三維走廊閉環 | `node research/corridor-cli.mjs --example`，亦可傳入自訂場景的 manifest。輸出可由同一 JSONL 觀測工具讀取 |
| 實測或合成記錄重播 | `node research/replay-cli.mjs [manifest.json]`。重播與閉環共用場景和觀測訊息格式 |
| 舊版離線 3D 展示 | `index.html`，保留原先的手動駕駛和簡化場景 |

本機服務繫結到 `127.0.0.1`。若預設連接埠被占用，可加 `--port`。走廊模式在服務啟動時載入指定 manifest，客戶端可先取得初始場景與狀態，再按需要更新。

## HTTP 協定 v1

| 方法與路徑 | 用途 |
| --- | --- |
| `GET /api/session` | 回傳 `{ scene, state }`。 `scene` 是和 JSONL 相同的地圖與 manifest |
| `GET /api/state` | 回傳目前的 `session_id`、`revision`、`generation`、播放狀態、設定與最新 `frame` |
| `GET /api/events?since=<tick>` | 依步號補讀事件，回傳 `{ session_id, generation, oldest_since, last_tick, truncated, events }` |
| `POST /api/command` | 接受 JSON，內容為 `{ session_id, revision, action }`。動作為 `play`、`pause`、`step` 或 `reset`。待轉區重設另帶 `capacity` 和 `seed`。走廊以服務啟動時的場景重設 |

客戶端以最近讀到的 `session_id` 與 `revision` 發送命令。載入觀測或播放時間前進只改模擬步，成功操作才改控制版本。兩個客戶端以同一版本送出操作時，服務只接受首個有效命令，另一方收到 `409` 與最新狀態。重設遞增 `generation`，服務重啟則取得新的 `session_id`。版本過期時應重新顯示狀態，讓使用者決定是否重送。當數值約束出現錯誤，服務停止時鐘、保留最後一個有效觀測，並提供故障狀態及重設動作。

播放器依 manifest 的 `step_ns` 請核心前進一步，待轉區為 0.1 秒。系統延遲或客戶端更新頻率可改變畫面何時收到資料，每個物理步的模擬時長仍固定。走廊模式的 `state.settings.mode` 為 `corridor`。觀測 API 回傳最新一幀，逐步研究與匯出使用 CLI 的完整 JSONL。一般操作中，使用者可移動或替換顯示端而維持相同的模擬狀態。

探索模式的 `state.settings.mode` 為 `exploration`，設定帶有 `window_min` 與 `window_max`。在暫停狀態下，`step` 指令可另帶整數 `window_index`，作為微觀窗口的新西端索引。位置不合規時回應 400，保留原本時鐘與版本。暫時無法切換時仍正常步進，並由 `frame.observation.exploration.requested_window_index` 顯示等待中的目標。場景中的地圖涵蓋整條走廊，`window_indexes` 描述當步逐車模擬的範圍。瀏覽器服務與命令列共用 `HybridCorridorWorld`。 [程序走廊與移動窗口](exploration-corridor.md#移動微觀窗口)

啟用延伸的探索場景可在暫停時用帶有 `extend_chunks` 的 `step` 指令向東附加區塊。瀏覽器 API 一次步進接受一種操作，移動與延伸各自提交。JSONL 會先送出帶 `scene_revision` 的完整新版 `scene`，再送出引用該版本的 `frame`，初始省略版本的場景視為第 0 版。網頁由 `state.scene_revision` 判斷何時重新抓取 `/api/session`，取得彼此對應的地圖與幀。 [執行中向東延伸](exploration-corridor.md#執行中向東延伸)

本機探索服務可用 `--resume PATH` 從 JSON 存檔啟動。初始場景與幀可能直接使用非零的 `scene_revision` 與步數。後續操作仍用既有服務的 session 和 revision 控制，重設回到存檔時的步數與地圖。若存檔位於最後一步，服務會以完成狀態啟動。 [存檔、續跑與分支](exploration-corridor.md#存檔續跑與分支)

同步走廊讓外部交通來源逐步提供進場車輛、出口名額與指定群組的號誌。`frame.boundary` 保存每步接受、實際入場與出場結果。同一份動作記錄可離線重跑。 [同步輸入、A05 驗收與 SUMO 接法](synchronous-boundary.md)

### 即時事件補讀

新連線可用 `/api/session` 的 `state.frame.observation.tick` 當作事件游標，從畫面所在步開始追蹤。需要從第零步補讀時可傳 `since=0`。`since` 是不含在回覆中的非負安全整數，`last_tick` 是回覆涵蓋的最後一步，即使該步沒有事件。事件按物理步及原幀內的順序回傳，欄位與逐步 JSONL 一致。即時事件列表使用此端點後，以 `last_tick` 推進游標，並使用 `/api/state` 更新畫面。兩個請求在播放中可能讀到不同的步數。

服務保留最近 512 個已執行步的事件，10 Hz 場景約為 51.2 模擬秒。若 `since < oldest_since`，服務回傳可用事件及 `truncated: true`，客戶端可以標示此前有缺口。探索存檔啟動或重設時，`oldest_since` 最早是存檔步數。完整研究記錄仍由逐步 JSONL 提供。

建議每次帶上相同游標所屬的 `session_id` 與 `generation`，例如 `/api/events?since=60&session_id=<id>&generation=0`。服務重啟、重設或游標超前時，帶入的識別值不符或 `since > last_tick` 會得到 `409` 與最新 `state`。識別值改變時應刷新 `/api/session`，再用新一輪的步數初始化游標。讀取事件不會推進時鐘或修改控制版本。

### Studio 回放中的事件定位

事件面板可依類別、代理 ID 或動線 ID 搜尋已載入的全部紀錄。選中一筆即可看其事件時間，逐一定位涉及的車輛、物件或動線。如車輛觀測帶有等待原因，詳情顯示該欄位。一般走廊回放跳至承載事件的影格；SUMO 原生輸出可能合併數個物理步的事件，面板保留原始事件時間，同時顯示定位的實際採樣影格。已離場的車只在同一地圖版本內找可用的前一幀。即時模式可定位仍存在的車或事件位置，回放定位依賴已保存的影格。 [事件定位測試](../studio/js/sources/event-navigation.test.mjs)

## 精度、效能與穩健性驗收

| 面向 | 現有檢查 | 隨規模增加的驗收 |
| --- | --- | --- |
| 精度 | 固定種子和 10 Hz。服務與 CLI 同一步的觀測、動作和事件可逐欄比較。合成案例驗證號誌、車數守恆與加減速界線 | 增加機車橫向互動、跨路口回堵、步間碰撞和實測校正案例 |
| 效能 | 關閉畫面可直接運行研究核心。服務保留最新觀測及固定步數的事件歷史 | 依代理數、路口數與感測器數，量測每步延遲的 p50、p95、p99、模擬與實際時間比及記憶體峰值 |
| 穩健性 | 確認過期與重複命令、非法容量、錯誤來源、重新連線，並保留重播回歸測試 | 增加長時間壓力、網路中斷、快照恢復與不同作業系統比較 |

當前合成路口的小型效能測試中，種子 42 的兩組各推進 12,000 步，峰值同時在場約 5～7 個代理。暖機後僅核心步進約 21～27 ms。數據以單次本機測量取得，包含每步讀取時間的開銷。序列化、顯示、感測器和大型路網的效能需個別測量。

### 20 分鐘多走廊閉環壓力測試

每條合成走廊有城鎮、上坡橋面、鄉間、隧道、替代山路和獨立的橋下路段。`--corridors` 將同一交通需求和控制配置複製至同一個世界中的多個區域。各區無交通連接，封閉和重開時間一致，測試大量代理與同步壅塞給共用核心的負載。每條走廊有 140 輛汽車與 84 輛機車的需求，全部組別均以 10 Hz 執行 12,000 步。封路組在 310 秒開始關閉隧道，670 秒開放。正常通行組使用相同時刻作配對基準。

在 670 秒時取當時已請求、前往隧道方向且尚未進入隧道或替代路線的車輛，包含尚未入場的需求。恢復時間是這批車全部通過任一路線入口的時間，從 670 秒起算。完成旅次另計，以離開整條走廊為準。每一步都核對累計需求等於已離場、在場及待入場總數，最後一步按車種再核對。

| 12 條走廊、2,688 筆需求 | 峰值在場 | 670 秒待通過 | 該批通過耗時 | 20 分鐘完成／仍在場 |
| --- | ---: | ---: | ---: | ---: |
| 正常通行 | 240 | 72 | 21.4 秒 | 2,688／0 |
| 封路等待 | 912 | 732 | 263.8 秒 | 2,628／60 |
| 封路且有替代山路 | 240 | 0 | 0 秒 | 2,688／0 |

有替代山路組有 732 輛車改道。封路等待組的 732 輛均在試驗結束前通過隧道入口，結束時在場的 60 輛計入未完成旅次。

單次本機量測使用 Windows、Node.js v24.22.1 與 Intel Core i7-12700K，逐組啟動獨立程序。步進延遲包含核心產生觀測與有啟用的感測器取樣。RSS 每 100 步取樣，表中列出取樣峰值。效能量測關閉軌跡雜湊、HTTP 服務、渲染與檔案輸出。各組均低於每步 100 ms 的即時預算。

| 封路等待負載 | 車道 | 峰值在場 | p50／p95／p99（ms） | RSS 取樣峰值 | 實際耗時 |
| --- | ---: | ---: | --- | ---: | ---: |
| 1 條走廊 | 8 | 76 | 0.04／0.10／0.18 | 74.6 MiB | 0.60 秒 |
| 4 條走廊 | 32 | 304 | 0.18／0.38／0.55 | 123.6 MiB | 2.32 秒 |
| 12 條走廊 | 96 | 912 | 0.60／1.18／1.54 | 193.2 MiB | 7.27 秒 |
| 12 條走廊、12 部光達，優化前 | 96 | 912 | 0.71／5.44／6.92 | 195.4 MiB | 14.27 秒 |
| 相同光達負載，優化後 | 96 | 912 | 0.61／1.43／1.88 | 194.5 MiB | 7.75 秒 |

每部固定光達的取樣率為 2 Hz，三條射線，最遠 80 公尺。核心先以可包住任意朝向車身的外框排除射程完全碰不到的物件，再執行原本的射線求交。篩選同時用於雷達遮蔽和量測候選。光達負載優化前後各有 28,800 次掃描和 32,388 筆回波，完整 12,000 步的觀測、事件和控制輸出以 SHA-256 核對一致。另匯出兩條走廊的改道與光達場景，以標準 CLI 離線重播兩次，兩份完整 JSONL 逐位元組一致。單次本機結果適用於這組合成走廊。相連的城市路網、高密度感測器和實地需求仍待驗收。

```powershell
node research/corridor-load-benchmark.mjs --corridors 12 --mode closed
node research/corridor-load-benchmark.mjs --corridors 12 --mode detour
node research/corridor-load-benchmark.mjs --corridors 12 --mode closed --sensors --trace
node research/corridor-load-benchmark.mjs --corridors 2 --mode detour --sensors --export .\load-replay
node research/corridor-cli.mjs .\load-replay\manifest.json
```

### 相連地區與共用隧道瓶頸

加上 `--connected` 後，各區原有的城鎮、橋面、鄉間與隧道路線，透過分層匯流車道匯入同一條幹道，並共用一座下游隧道與路網出口。替代山路從共用幹道分出，於隧道後匯回出口。各區橋下道路維持高程與拓撲分離。四區含 45 條車道與 4 處帶保護區的匯流，20 分鐘各組共用 560 筆汽車與 336 筆機車需求。封路組在 220 秒封閉共用隧道，800 秒重開。正常通行組以同樣的 800 秒作為對照點。

「停車」計入因封閉、排隊或匯流讓行而停住的車。重開批次包含 800 秒以前已請求、仍未進入共用隧道或替代山路的上層需求。批次中已通過的車可以仍在下游，完成旅次另以離場為準。

| 條件 | 800 秒幹道／各區停車 | 待通過批次 | 至 1,200 秒該批仍未通過 | 完成旅次／仍在場 |
| --- | ---: | ---: | ---: | ---: |
| 正常通行 | 114／0 | 369 | 273 | 472／424 |
| 隧道封閉等待 | 356／104 | 508 | 387 | 359／537 |
| 隧道封閉，有替代山路 | 114／0 | 369 | 273 | 471／425 |

封閉等待時，共用幹道的隊列回到各區道路。各區道路停車峰值為 104 輛，正常與替代山路組均為 12 輛，這次三組橋面停車峰值皆為 0。替代路存在時有 508 輛收到改道路徑指派。相對於封閉等待，多完成 112 筆旅次。三組的 800 秒批次都未在試驗結束前全數通過，因此恢復時間保留為 `null`。替代路移除了此次封閉造成的大部分額外損失，共用上游匯流的排隊仍存在。三組每步需求均守恆，結束時待入場均為 0。

以相同本機環境單次量測，正常、封閉、有替代路三組步進 p95 分別為 0.84、1.13、0.85 ms。封閉組峰值在場 601 輛，RSS 取樣峰值 192.1 MiB，20 分鐘實際步進與統計耗時 8.19 秒。雙區有光達的替代道路場景匯出後，以標準 CLI 離線重播兩次，12,000 步的輸出逐位元組一致。此合成網路用於驗收相連道路的回堵與排空，真實都市路網的匯流容量、號誌協調、需求及隊列長度需要現地對照。

四區封閉組另以共用平面車身掃掠檢查四個匯流保護區及兩側各 10 公尺。11,043 個含可比較車輛的步間區間均無重疊或無法判定的結果。此檢查範圍為選定匯流區的相鄰取樣。

```powershell
node research/corridor-load-benchmark.mjs --connected --corridors 4 --mode open
node research/corridor-load-benchmark.mjs --connected --corridors 4 --mode closed
node research/corridor-load-benchmark.mjs --connected --corridors 4 --mode detour
node research/corridor-load-benchmark.mjs --connected --corridors 2 --mode detour --sensors --export .\connected-load
node research/corridor-cli.mjs .\connected-load\manifest.json
```
