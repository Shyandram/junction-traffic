# Junction 程序走廊與跨尺度實驗

同一種子下，每個 400 公尺區塊可以單獨生成。支援 −1,000,000 到 +1,000,000 的整數索引，西端的東向座標等於索引乘以 400 公尺。相鄰區塊共用接縫位置、方向、高程與寬度。橋梁及隧道可以跨越多個區塊，橋下與隧道上方的地面道路各自保留車道，主線沿東向穿越。載入順序可交換，拼接時會檢查區塊內容與車道前後繼。

中間的微觀窗口使用通用走廊核心，逐車更新位置、速率與停等。外部區塊以有限容量、通行時間與放行間距維護先進先出的車流。中觀段以每輛車 8 公尺估算儲存空間，名義速度為 13 m/s，隧道放行間距 1.9 秒，其餘 1.5 秒。這些參數是合成實驗的設定。中觀佇列有可還原的檢查點。跨尺度時保留旅次 ID、車種與原始出發時刻，每一個步進都檢查請求量等於在途、待進入、交接中和已完成的總和。

## 離線重跑

```powershell
node research/exploration-cli.mjs
node research/exploration-cli.mjs --open
node research/exploration-cli.mjs --chunk=-100000
node research/exploration-cli.mjs --stream | node research/view-replay.mjs --tick 3600
node research/exploration-cli.mjs --stream | node research/view-scene.mjs --tick 3600 --view oblique | Set-Content -Encoding utf8 exploration.svg
node research/exploration-cli.mjs --export-full .\full-corridor-47
node research/corridor-cli.mjs .\full-corridor-47\manifest.json | node research/view-scene.mjs --tick 3600 --view top
```

比較報告包含生成參數、需求與逐步輸出的 SHA-256，可檢查重跑結果。第 3600 步對應封道期間的 360 秒。終端與 SVG 從同一 JSONL 觀察協定讀取該步，呈現微觀的車輛姿態及外部中觀車流摘要。匯出指令會建立可交由既有走廊 CLI 或本機瀏覽器服務載入的全微觀場景套件。

## 移動微觀窗口

以 `--move TICK:INDEX` 指定移動的決策步與新窗口西端索引，窗口寬度沿用 `--micro-chunks`。可依決策步遞增列出多次移動。窗口兩側各保留至少一個中觀區塊。

```powershell
node research/exploration-cli.mjs --move 2750:-1 --move 4000:-3 --move 5200:-2
node research/exploration-cli.mjs --move 2750:-1 --move 4000:-3 --move 5200:-2 --stream | node research/view-scene.mjs --tick 3600 --view oblique | Set-Content -Encoding utf8 moving-window.svg
node research/simulation-server.mjs --exploration
```

瀏覽器走廊觀測台在暫停時可向西或向東移動，每次操作推進一個模擬步。終端及 SVG 使用同一份 JSONL，場景資料包含整條走廊，逐車姿態限於當時的窗口。若有車身跨越正在切換的接縫、車輛仍在跨尺度交接、待進入隊列會失去原入口，或重建後的車身無法安全容納，系統會保留原窗口並在後續步重試。新的移動請求可取代等待中的目標。

已在新舊窗口重疊區內的車輛保留車道位置、當步速率與等待狀態。新增區段按中觀隊列順序、剩餘行駛時間與車身間距重建姿態，移出的車輛以剩餘里程換算可離開中觀區段的最早時刻。如果某個移出區段原有車輛已超過中觀容量，仍保留這些車輛，並暫停新車進入，直到隊列回到容量以內。移動事件 `window_shift` 記錄決策步、切換範圍與重建或移回隊列的旅次 ID。這些旅次的換算位置可在軌跡與車距評估時另行標記。

## 合成驗證

預設使用種子 47，完整路線共 11 個區塊，混合模式的微觀窗口固定在 −2 到 1。兩模式使用相同的 64 輛汽車、32 輛機車、到達時刻及道路拓撲。第 250 至 465 秒關閉第 2 區塊入口。封閉時允許已經進入路段的車輛離開，待進入的車輛在上游排隊。

| 20 分鐘封道實驗 | 全微觀 | 混合 |
| --- | ---: | ---: |
| 完成旅次 | 96 | 96 |
| 封閉期間上游微觀停等峰值 | 37 | 37 |
| 微觀同時在場峰值 | 89 | 49 |
| 平均旅行時間（秒） | 423.3 | 395.4 |
| 第 90 百分位旅行時間（秒） | 536.1 | 514.9 |

停等峰值在至少一輛領頭車因封閉停下時採樣，計入停在入口上游的領頭車及跟車，範圍限於各自的微觀區域。旅行時間從請求出發起算，包含等候進入路線的時間。開放入口時，兩模式的平均旅行時間分別為 363.2 秒與 349.7 秒。混合模式在封道案例平均少 27.9 秒。這項偏差可作為後續校正外部路段速度及放行間距的測試；兩模式的車輛數峰值衡量逐車運算的負載規模。

同一封道案例依上例移動並回訪時，實際切換發生於第 2750、4000、5206 決策步，最後一次等待了 0.6 秒。窗口兩度改變封閉區段由哪一層控制，所有 96 筆旅次依原順序完成。移動模式的逐車在場峰值為 37，平均旅行時間為 395.7 秒。視窗覆蓋會改變停等統計的取樣範圍，跨模式對照整體排隊應加上中觀隊列觀測。另測試接近區塊索引正負上限的往返移動，旅次數及完成順序均一致。

## 匝道匯流與封道

以 `--merge INDEX` 在走廊的一個內部區塊加入匝道。主線、匝道與共同下游位於同一區塊，移動窗口時一起換尺度。微觀核心以入口前 15 公尺的等待線保護匯流區，等前車車尾離開共同下游頭 4 公尺才讓另一輛車進入。中觀區對有空位的下游輪替放行，維持主線和匝道各自的先進先出。這組參數定義合成測試的幾何及服務規則。

```powershell
node research/exploration-cli.mjs --merge 0 --move 2300:-4 --move 3250:1 --move 4550:-2
node research/exploration-cli.mjs --merge 0 --export-full .\merge-47
node research/corridor-cli.mjs .\merge-47\manifest.json | node research/view-scene.mjs --tick 2400 --view oblique | Set-Content -Encoding utf8 merge.svg
node research/simulation-server.mjs --exploration --merge 0
```

同一 20 分鐘需求下，窗口從匯流點向西移、向東越過匯流點，再回訪。三次切換的實際決策步為 2333、3251、4550。兩種模式中主線 96 筆、匝道 36 筆旅次皆完成，車種共 88 輛汽車與 44 輛機車。混合模式逐步驗證車數守恆及各來源的完成順序，每筆旅次只觀測到一次進入共同下游。

| 20 分鐘匯流封道 | 全微觀 | 移動窗口 |
| --- | ---: | ---: |
| 微觀進入共同下游 | 132 | 67 |
| 中觀轉入共同下游 | 0 | 65 |
| 主線平均旅行時間（秒） | 489.0 | 433.2 |
| 匝道平均旅行時間（秒） | 388.2 | 331.4 |

微觀的共同下游計數取車身中心換入車道的事件。中觀計數取隊列轉移的事件。兩種模式的旅次都是從原始出發請求起算，但主線與匝道的起點、路程及需求時間不同。比較各來源自身在不同模式的結果，可看出目前兩股車流各有約 56 秒的平均旅行時間偏差。這是需要校正的模型差異。

### 與臺灣實測對照

- **匯流容量與行為**。運研所的獨立匝道調查以空拍收集流量、密度與換道頻次。可用來定義匝道合流斷面、影響範圍及實際容量，並用軌跡量測排隊長度。 [運研所獨立分匯流區調查](https://www.iot.gov.tw/zh_tw/archive/pub/reports/-24352267)
- **封道與回堵**。將主線上游、匝道、匯流段與下游的測站依位置、方向和車道對齊，用一分鐘車流量、速度及占有率比較壅塞開始、放行流量和恢復時間。偵測器占有率需另行校正才能換算排隊長度。 [高公局偵測器位置](https://data.gov.tw/dataset/37661) · [高公局每分鐘偵測資料](https://data.gov.tw/dataset/37662)
- **車種條件**。本例為地方道路的汽機車合成場景。若套用國道實測資料，車種須依各路段通行規定設定。國道 1 號與 3 號禁止機車，國道 3 甲另開放 250 c.c. 以上大型重型機車。 [高速公路局開放與禁止路段](https://www.freeway.gov.tw/Publish.aspx?cnid=183&p=379)

安坑南向六個測站的逐分鐘資料已可離線讀取，並可用虛擬斷面與固定微觀場景的幀配對。 [實測資料與比較介面](freeway-vd-study.md)

## 執行中向東延伸

`--extend TICK:COUNT` 會在指定決策步載入 1 至 16 個相鄰區塊。可依步數遞增排程多次延伸，並在同一步或之後把微觀窗口移到新區塊。先前已離場的旅次保留原終點與完成時刻。從延伸步起，原末段成為直通段，保留原有車流、排隊、放行間距、匯流狀態與封道資料，在途旅次前往當時最新的終點。區塊使用同一世界種子，已經生成的道路幾何保持連續。

```powershell
node research/exploration-cli.mjs --merge 0 --extend 2800:2 --extend 6900:4 --move 6000:3 --move 6920:6
node research/exploration-cli.mjs --merge 0 --extend 2800:2 --extend 6900:4 --move 6000:3 --move 6920:6 --stream | Set-Content -Encoding utf8 route-growth.jsonl
Get-Content -Encoding utf8 route-growth.jsonl | node research/view-scene.mjs --tick 6901 --view oblique | Set-Content -Encoding utf8 route-growth.svg
node research/simulation-server.mjs --exploration --merge 0
```

瀏覽器暫停時可使用「向東延伸」，載入一個區塊並推進一步。重設會回到初始路網。離線 JSONL 包含每次延伸後的場景版本，SVG 與終端會使用所選步數當時的地圖。延伸報告列出各經過的終點、離場筆數和可重跑的輸出雜湊。由於不同旅次可能在不同終點結束，本報告採用已延伸的混合模式時間序列。固定路線的全微觀比較使用前一節指令。

上述 24 分鐘的合成案例由 11 個區塊增至 17 個，第一次延伸發生在封道期間。132 筆旅次全部完成，其中 24 筆從第 7 區塊離場，108 筆從第 11 區塊離場。前後兩版的 SVG 分別在第 6900 與 6901 步驗證，第 8 區塊的路段在新版本出現。測試也確認延伸和移動可在同一步抵達索引上限附近，以及達到上限後失敗指令不推進時鐘。

每次執行可預先設定 3 至 31 個相鄰區塊。延伸只能向東，目前最多同時載入 256 個區塊，並沿用生成器索引上限。開始執行時固定時鐘與截止步數，排程延伸會依已規劃距離增加執行時長。舊區塊仍保留供回訪。分流、舊區塊卸載與實地校正屬後續工作。

## 存檔、續跑與分支

`--checkpoint NEW_PATH --at TICK` 將該步的探索狀態寫為 JSON，目的檔須為新檔。存檔保存生成條件、當前地圖版本、既有延伸與排程、微觀車輛的精確路線與姿態、中觀隊列、跨界交接中及已完成的旅次。讀回時檢查 SHA-256、版本、拓撲、時鐘與旅次是否守恆。此格式目前支援同一版本核心下的程序探索場景。

```powershell
node research/exploration-cli.mjs --merge 0 --extend 2800:2 --extend 6900:4 --move 6000:3 --move 6920:6 --checkpoint .\branch-base.json --at 6901
node research/exploration-cli.mjs --resume .\branch-base.json | node research/view-scene.mjs --tick 6930 --view oblique | Set-Content -Encoding utf8 .\resumed.svg
'[{"tick":6901,"extend_chunks":2}]' | Set-Content -Encoding utf8 .\alternative-actions.json
node research/exploration-cli.mjs --resume .\branch-base.json --actions .\alternative-actions.json | Set-Content -Encoding utf8 .\alternative.jsonl
node research/simulation-server.mjs --resume .\branch-base.json
```

每筆動作的 `tick` 是決策步。範例的延伸指令於第 6901 步發出，第 6902 步可以觀察結果。保存到某步時會先執行此前的動作。從存檔續跑時，動作檔只需列出存檔步和之後的操作，存檔裡的原排程也會繼續執行。同一份存檔可用於多個分支，瀏覽器的重設可回到存檔步和當時的地圖。輸出的 JSONL 從存檔步開始，該步提供完整觀察，後續各步仍帶有新事件與新版地圖。

實際從第 6901 步存檔續跑時，後續 7,499 幀的 JSONL 與不中斷執行的同一段逐位元組一致。原方案剩餘的 108 筆旅次從第 11 區塊離場，替代方案再延伸兩個區塊後，這 108 筆改從第 13 區塊離場。兩個方案都完成 132 筆。測試也分別從匯流佔用、封道、跨界交接與窗口等待中恢復，後續逐幀結果一致。

存檔會拒絕覆寫既有檔。Windows 沙箱限制硬連結時，使用不覆寫的複製方式。若寫入中斷，讀取端會拒絕不完整的 JSON 或雜湊不符的檔案。

## 中觀模型切換（`--meso`）

外部路段可以用兩種中觀：

- `--meso fifo`（預設）：舊的 FIFO 排隊段。
- `--meso ltm`：新的逐車 LTM，帶回傳空位（`research/meso-ltm-network.mjs`）。

```bash
node research/exploration-cli.mjs --meso ltm
```

**預設與相容性**：FIFO 是預設，要等新中觀通過 M2 的現地門檻才會改（中觀設計決定紀錄 Q7）。所以預設輸出、雜湊與既有存檔都不變。LTM 模式下，中觀存檔是 `version: 2`；外層的探索存檔仍是 `version: 1`。

**LTM 的參數**：LTM 用的 FD 是本頁的合成設定（每車 8 m、名義 13 m/s、放行 1.5 s，隧道 1.9 s），不是由資料擬合。回堵波速由此推得：w ＝ C/(k_j − C/v_f)，13 m/s 時一般路段約 9.04 m/s（中觀計畫 R13）。程式選項 `mesoSpeedMps` 可以換中觀速度 v_f，但速度必須大於 C/k_j（一般路段 5.33 m/s，隧道 4.21 m/s），否則丟出 `InvalidMesoSpeed`。

**窗口移動**：微觀轉回中觀時，空位清空，`window_shift` 事件帶 `holes_reset: true`。中觀轉成微觀時，每個空位換成一個堵塞間距（中觀計畫 R14）。

**E-M3 消融結果**（`docs/meso-comparison.md`「M1 E-M3」）：

- 封道案例中，LTM 的空位回傳幾乎不改變旅行時間（找回 0.00–0.01 s）。這個案例測不到空位：封道隊列在微觀窗口裡，中觀的隧道瓶頸又在入口被節流。
- V3 在名義、未校準的 13 m/s 下是 −6.6%，不通過。把 v_f 換成同一份需求開放微觀執行的空間平均速度 12.24 m/s（在參考值上樣本內校準），誤差是 −1.9%；空位關的臂也一樣，所以改善來自速度。這樣的校準是否允許，要等使用者 2026-11-26 決定的明確規則。
- 同一節記下 HEAD 的全微觀值：封道 423.4 s，第 90 百分位 536.2 s，不封道 363.3 s，比上表各高約 0.1 s。

以上全部是 unvalidated。

## 自車模式（AV 埠 P2）

`createExplorationTrial({ ego })` 加上一輛在迴圈內的自車，窗口跟著它走，自車前方自動延伸，後方的區塊被卸載。這個模式只在給 `ego` 時存在；不給時，所有輸出、雜湊與存檔都與上面各節相同。設計與規則依據是計畫 `docs/superpowers/plans/2026-11-27-av-port-p2.md` 的 R1–R12。用的參數都是合成設定，標「假設」的沒有出處。下面各規則裡的控制點記在[規則盤點 §2.22](superpowers/research/2026-11-26-g27-rule-inventory.md)，全都待簽核，除了 C-151 與 C-153 已由使用者在 2026-11-30 決定。

### 規則 R1–R12

| 規則 | 內容 |
| --- | --- |
| R1 選用 | 只有給 `ego` 才進入。自車模式自己決定版面；排定的 `windowMoves`、`extensions`、`allowExtension`、`mergeIndex` 和非 `"fifo"` 的 `mesoModel` 會以名稱拒絕。LTM 加自車延後。 |
| R2 窗口幾何（假設） | 自車後方 1 塊（`behindChunks`）、自車所在的 1 塊、前方 2 塊（`aheadChunks`），所以微觀窗口 4 塊；窗口後方留 2 塊中觀（`upstreamChunks`），前方留 2 塊中觀（`mesoAheadChunks`）。 |
| R3 自車進入 | 汽車，id `"ego"`，期望速度 13 m/s（合成的中觀名目速度，假設）。在 `entryTick` 以本地到達方式直接進入窗口第一條車道，所以從不在中觀。背景汽車期望 12.0–13.0 m/s，機車 14.0–15.0 m/s，車道不能超車。埠的 `reset` 會用規則層步進到自車生成且後方邊距 ≥ 觀測半徑，超過 600 tick 就以 `engine_error` 失敗。 |
| R4 跟隨 | 每步開頭，期望窗口起點 = 自車所在區塊 − `behindChunks`；比目前起點大就經既有的 `#requestedWindow` 重試路徑請求換窗。窗口只往前移。換不成時延後，每次請求的第一個延後 tick 發一個 `window_shift_deferred` 事件，成功時 `window_shift` 帶 `deferred_ticks`。 |
| R5 擱淺防呆 | 每次 `repartitionWindow` 之前，`egoWindowCheck` 必須接受目標窗口；拒絕（`would_strand_ego`）就延後並記錄。往前跟隨時不會觸發，是給未來的窗口來源防呆。 |
| R6 自車不降到中觀（C-152） | 每步開頭、任何狀態改變之前量 `exit_margin_m`：自車車頭（中心 + 車長 / 2）到窗口出口的距離。小於 2 × max(巡航速度, 目前速度) × 步長（兩個 tick 的行程，假設）就丟 `EgoWindowOverrun`，tick 與世界不變，之後的 `step` 拒絕到 reset；埠對應為 `engine_error`。把自車擋在出口等窗口移動是新的駕駛規則，沒建。 |
| R7 觀測完整性 | reset 拒絕 `radiusM` 大於 min(`behindChunks`, `aheadChunks`) × 400 m 的設定。每個觀測帶 `observation_complete = min(rear_margin_m, front_margin_m) ≥ radius_m`，所以延後使邊距縮到半徑以下時，觀測會先標成不完整，才輪到溢出。 |
| R8 向前延伸 | 窗口前方的中觀區塊少於 `mesoAheadChunks` 時一次延伸 4 塊（`extendBatch`，假設）。最後載入的區塊不超過目標區塊 + `aheadChunks` + `mesoAheadChunks`。手動的 `extend_chunks`、`window_index` 在自車模式拒絕。reset 拒絕延伸後超過 `CHUNK_INDEX_LIMIT` 的路線；`unload: false` 時也拒絕載入範圍超過 256 塊的設定。 |
| R9 卸載後方（C-153） | 換窗成功的同一步，窗口後方的中觀區塊多於 `upstreamChunks` 時，最舊的被卸載（見下）。 |
| R10 開放終點 | `manifest.duration_ticks = timeLimitTicks`；回合結束於 `goal_reached`（自車中心的路線進度 ≥ 路線長度）或 `time_limit`。 |
| R11 F10 需求（C-151） | 沿用既有的合成波次公式：每 750 tick 12 趟、三分之二是汽車、約 576 veh/h；波次逐個產生，在請求 tick 的前一個波次才生成。卸載開時從緊鄰窗口的上游中觀路段注入，卸載關時從 `sections[0]` 注入。這是合成速率，不是實測。 |
| R12 有界狀態 | 完成與卸載的趟次從 `#byId` 刪除；`#completed` 只是計數；`trial.demand` 只留尚未請求的波次；`indexes`、`road_classes`、`chunks`、`sections`、`sectionInfo` 在卸載時用 `buildLayout` 重建。`egoStateSizes()` 回報 `chunks`、`sections`、`section_info`、`by_id`、`pending_demand`、`loaded_chunks`，供 T5 使用。自車模式不支援 `checkpoint()` 與 `restore()`。 |

另有 C-154：換窗因接縫被佔用（`seam_occupied`）延後的那幾步，上游中觀不交任何趟次給微觀，讓窗口入口的待進入列排空，之後的重試才會成功；沒有它時，種子 47 的 10 km 在 tick 4920 溢出。暫停的次數與長度在 `exploration.seam_hold`（`count`、`max_ticks`、`total_ticks`）。

### 事件

自車模式的步輸出多這些事件，非自車模式沒有。

| 事件 | 何時 | 內容 |
| --- | --- | --- |
| `network_extend` | 向前延伸 | 新載入的區塊與場景版本。 |
| `window_shift_deferred` | 一次換窗請求的第一個延後 tick | `reason`：`seam_occupied`、`physical_actor` 或 `would_strand_ego`。 |
| `window_shift` | 換窗成功 | 新舊窗口，`deferred_ticks`。 |
| `network_unload` | 卸載後方區塊 | `removed_indexes`、`removed_agent_ids`、`scene_revision`。 |

### 卸載與守恆

卸載用剩下的區塊重新 `buildLayout`，被卸載區塊的路段、地圖車道與路段資訊因此移除；上游中觀從它的檢查點去掉這些路段後重建（`meso-network.mjs` 不改）。排在被卸載路段裡、或在那裡等待進入的趟次離開模型，計入 `unloaded`。同一步換窗把超過容量的微觀車隊搬進中觀時，卸載重建用 `migrated: true`。

每個觀測都檢查趟次守恆：

`requested = completed + 上游待進入 + 上游路段內 + 下游待進入 + 下游路段內 + 微觀在場 + 微觀待進入 + 交接中 + unloaded`

不成立就丟 `Cross-scale trip accounting differs`。自車算一趟請求，從 `entryTick` 起留在微觀的待進入或在場。卸載是模型邊界的決定：被卸載的趟次不會再離場。使用者 2026-11-30 決定接受在自車後方卸載（C-151、C-153），閘門是「沒有被卸載的趟次曾在自車前方」，卸載比例只報告。100 km 的 B-RULE 執行卸載 96.5%，沒有任何被卸載的趟次曾在自車前方；原因是單一車道不能超車，自車後方的趟次在終點前唯一的出口就是卸載。數字與依賴見[量測結果](superpowers/research/2026-11-27-av-port-p2-results/results.md)。

### 有效性規則：物理物件 id 與自車的物理驅動

自車模式的 `step` 可帶 `speed_caps`、`lane_change_requests`、`physics`，原樣轉給內部的微觀世界（D1a、D1b）。`physics` 只收障礙類子鍵：`disabled`、`moving`、`objects`、`cleared`、`cleared_objects`，其餘子鍵歸 AV P3／D2，以錯誤拒絕。以下是在任何狀態改變之前檢查的有效性規則，違反時丟 `InvalidExplorationAction`，tick 不變：

- `speed_caps`、`lane_change_requests` 的 `agent_id` 必須是目前微觀窗口內、由核心驅動的車；中觀趟次、未知 id、物理端參與者都拒絕。
- `physics.moving`、`disabled`、`cleared` 的 id 必須是微觀窗口內的車。
- **物件 id 守衛：** `physics.objects` 與 `cleared_objects` 的 id 不得是 `trip-*`、`ramp-*` 或自車的 id。這些 id 屬於趟次與自車的命名空間，物件用了它們，仍在中觀或尚未產生的趟次進入微觀時就會撞名。這是防止日後 id 衝突的守衛，不是駕駛規則。
- 車流檢查點在有物理端參與者時拒絕（C-150）；所以只要窗口內還有事故車、移動中的接管車或物件，換窗以 `physical_actor` 延後。
- 速度上限、換道請求的檢查對照的是上一個觀測。同一步的換窗把某輛車搬到中觀時，微觀世界會在步進內拒絕，混合世界因此標為失敗，需 reset。埠只送自車的 `max_speed_mps`，所以 L0 碰不到這個情況，直接用混合世界的人可能碰到。

物理驅動的自車只回報姿態，沒有車道內的 `s_m`。混合世界用姿態投影到窗口主線車道上最近的點（三維，弧長與車道的 `length_m` 一致；平手時取較後面的車道）來定位，核心回報的 `lane_id` 仍須是窗口車道。這個定位餵給 `goal_reached` 與 C-152 的邊距。這是幾何，不是駕駛規則，但仍待簽核（C-152 列）。單一車道走廊沒有換道區，所以換道請求一律回報 `deferred`／`unavailable_zone`（R19）。
