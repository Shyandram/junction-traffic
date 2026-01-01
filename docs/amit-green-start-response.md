# 高雄 A04 綠燈起步反應試驗

A04 外側機車子路徑讓機車可以並行通過。上一輪三路徑模型的 88 對同時間戳越線中，有 74 對的較早越線發生在綠燈開始後 3 秒內，14 對在第 3 至第 8 秒，8 秒後為 0。實測三段均為 0 對同時間戳越線。整體短時距的偏差也隨綠燈時間改變。三路徑在前 3 秒高估短時距，第 3 至第 8 秒仍大幅低估。 [上一輪的並排與短時距對照](amit-motorcycle-discharge.md) · [AMIT-SI 4.3 原始資料](https://dataverse.lib.nycu.edu.tw/dataset.xhtml?persistentId=doi%3A10.57770%2F2SFJ2G)

## 同一量測規則

從連續已知紅燈或黃燈轉成綠燈的時刻起算。相鄰且連續的綠燈區間合併。錄影開始已是綠燈，或前一個相位缺測時，起點單獨列為未知。配對依兩部機車中較早通過停止線的時刻，分到 0–3、3–8、8 秒以上三個區間。每個區間含左端點。第一部 A→C 機車通過停止線的時間涵蓋起步、移動與觀測條件。三段各有 8、7、8 個已知起點的綠燈區間，均觀測到至少一部符合樣本的機車通過。 [相位分窗觀測器](../research/amit-discharge-observer.mjs)

## 起步模型

在已受紅燈控制而停下的車輛，第一次可在綠燈安全前進時，核心可依車種和車輛 ID 提取固定的反應延遲。其種子及範圍隨場景保存。這段等待使用同一套號誌、下游空間、行人及動線衝突限制。若允許前進的條件在等待中消失，取消這次起步，原本煞停和通行約束繼續生效。綠燈已亮時尚在行駛的車輛沿用原速度決策。可選的 `signal_queue` 也讓號誌前已因跟車停住的車輛，在前方空間打開時等待。這次主要比較 `signal_head`，固定機車的試驗延遲為 1.0–2.6 秒，採同一分布和種子重跑三段。 [起步反應設定](../research/fixtures/amit-a04-start-response.json) · [核心實作](../research/corridor-queue-start.mjs) · [FHWA 號誌配時手冊的起步損失](https://ops.fhwa.dot.gov/publications/fhwahop08024/chapter3.htm)

## 配對結果

兩組都採相同三路徑、點位、既有外側汽車改派、號誌和 746 筆需求。每筆旅次的車道與車頭起點也相同。

| 片段 | 綠燈後首部機車越線中位數，實測／原三路徑／加入起步反應（秒） | 完全同時越線對數，實測／原三路徑／加入起步反應 |
| --- | ---: | ---: |
| A04-01 | 1.89／0.00／1.80 | 0／16／1 |
| A04-02 | 2.43／0.00／1.70 | 0／20／3 |
| A04-03 | 2.05／0.00／1.65 | 0／52／0 |

| 綠燈區間 | ≤0.5 秒機車對，實測 | 原三路徑 | 加入起步反應 |
| --- | ---: | ---: | ---: |
| 0–3 秒 | 18 | 80 | 24 |
| 3–8 秒 | 111 | 33 | 55 |
| ≥8 秒 | 53 | 27 | 33 |
| 合計 | 182 | 140 | 112 |

`signal_head` 共記錄 55 次起步等待。在同時間戳越線方面，三段由 88 對降為 4 對，首部機車越線時間移近實測。第 3 至第 8 秒的短時距增加了 22 對，仍低於實測。全部短時距的模型計數由 140 降至 112，因為原本集中於前 3 秒的短時距大幅減少。兩組皆有 196 輛汽車、549 輛機車通過出口，片尾待入場數為 0。加入反應組的 27,641 個快照未檢出跨道或跨動線車身重疊。

同一延遲區間若套用 `signal_queue`，三段共有 203 次等待，同時間戳越線為 2 對。第 3 至第 8 秒短時距為 25 對，三段出口量為汽車 195、機車 548。較廣的等待規則使中段短時距更偏離實測。主要實驗設定保留 `signal_head`。

## 離線重跑

```powershell
node research/amit-parallel-cli.mjs .\A04\A04-01 .\A04\A04-02 .\A04\A04-03 --movement A:C --bands research/fixtures/amit-a04-through-bands.json --speeds-mps 13,14 --profile-source A03-01 --release 4.3 --split-outer-motorcycle --queue-start-response research/fixtures/amit-a04-start-response.json --export-parallel .\a04-response
node research/corridor-cli.mjs .\a04-response\manifest.json
```

要重跑廣義排隊版本，複製起步反應設定並將 `mode` 改為 `signal_queue`。A04-01 的原三路徑與起步反應匯出套件，地圖、需求及號誌檔逐位元相同。起步反應組離線重播 9,030 步，兩次的觀測、動作與事件逐步一致。第 1,481 步可用共用狀態繪製首個起步等待的俯視圖。

## 雙車道的跨場址起步對照

`--queue-start-response` 可獨立用於兩條原有直行車道。成對試驗用同一份停等需求、車道、路徑、號誌及模型，候選組只加既有 A04 機車 `signal_head` 設定。反應等待為 1.0–2.6 秒，種子 202504，只在符合起步條件時觸發。台南四段未參與這份參數的選擇。高雄三段另外用較上游入口重跑。各 SUMO 組照各自原生模式執行，同一場景的 FCD 雜湊和先前比較一致。 [參數](../research/fixtures/amit-a04-start-response.json) · [空拍與排隊量測範圍](amit-sumo-cross-site.md#計入入口等待的排隊對照)

觀測器保存每個已知綠燈的起點及首部機車車頭越過停止線的時間差。片段開頭已綠燈、或前相位缺測時，該綠燈起點不列入配對。已知起點且沒有觀測到機車通過時，該欄保留空值。MAE 只用空拍及四組模擬都能量到首部機車的同一批週期。首車越線包含等待、加速及進口到達影響。 [FHWA 起步損失時間](https://ops.fhwa.dot.gov/publications/fhwahop08024/chapter3.htm) · [共用觀測器](../research/amit-discharge-observer.mjs)

| 首部機車越線 MAE（秒） | 可配對／已知綠燈 | Junction 原設定 | Junction 加起步反應 | SUMO 預設 | SUMO 子車道 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 台南 A01，12 公尺 | 56／58 | 2.96 | 2.17 | 2.53 | 2.56 |
| 高雄 A04，12 公尺 | 23／23 | 2.12 | 0.82 | 1.60 | 1.63 |
| 高雄 A04，約 31–32 公尺 | 23／23 | 2.23 | 1.01 | 1.72 | 1.75 |

若另外要求空拍在轉綠前最後一格的量測區內有停等機車，台南可比較 45 次，MAE 由 1.87 降至 1.11 秒。高雄兩種入口各有 22 次，12 公尺組由 2.19 降至 0.83 秒，較長組降至 0.92 秒。Junction 完全同時越線的機車對數在三組原場景分別是 3、21、28，加入起步反應後均為 0，與這些空拍相同。

機車出口數在兩種 Junction 設定各組相同，台南 269、短進口高雄 549、長進口高雄 541。轉綠前可見停等車數的 MAE 也相同。納入入口外等待後，十個片段從預定到達至停止線的機車用時中位數皆上升。高雄短進口的累計機車入口等待從 6,050 增至 6,634 車秒。台南的 ≤0.5 秒相鄰機車比例由 6.0% 降至 3.6%，實測為 19.3%。高雄短進口的短時距仍是 61 對，實測為 182 對。起步設定在這些場景能改善綠燈開頭的時序，入口延遲與短時距仍需另外校正。 [配對摘要](../.verification/amit-two-lane-start-v1/summary.json)

在 [跨場址原指令](amit-sumo-cross-site.md#離線重跑) 加 `--queue-audit` 可產出逐綠燈基準，並交給 `amit-sumo.mjs` 跑 SUMO 兩組。Junction 起步試驗再加 `--queue-start-response research/fixtures/amit-a04-start-response.json`。省略 `--split-outer-motorcycle` 會使用兩條原有車道。要跑高雄較長進口，再加 `--divider-survey research/fixtures/amit-a04-dividers.json`。

十個案例重跑後逐段結果一致，基準與候選組的地圖、號誌與逐車需求檔逐位元相同。A04-02 較長進口的候選套件以 `corridor-cli.mjs` 兩次各重播 8,822 幀，均包含 10 次起步等待，完整 JSONL 雜湊一致。 [重跑摘要](../.verification/amit-two-lane-start-v1/verification.txt) · [離線影格核對](../.verification/amit-two-lane-start-v1/offline-replay-check.json)

## 排隊後以可行速度入場

`--adaptive-entry-audit` 可單獨比較固定雙車道的原入場規則及 `adaptive-queued-v1`。同一對照固定車身、路網、指定入口車道、逐車需求與號誌。等候過的車在入口具備入場空間後，可保留部分請求速度。引擎依已有車距、剩餘煞停空間、號誌、動線衝突及抓地力限制該速度，含一個時間步的移動距離。沒有可用空間時繼續在入口等候。這次分別在無起步反應與固定 `signal_head` 的情況下檢查兩個入場模式。 [核心的入場速度限制](../research/corridor-world.mjs#L642) · [SUMO 的插入與等待條件](https://sumo.dlr.de/docs/Simulation/VehicleInsertion.html)

| 量測範圍 | 無起步反應，機車入口等待車秒 | 有起步反應，機車入口等待車秒 | 有起步反應，首車越線 MAE（秒） |
| --- | ---: | ---: | ---: |
| 台南 A01，12 公尺 | 347.45 → 346.65 | 383.58 → 382.58 | 2.17 → 2.16 |
| 高雄 A04，12 公尺 | 6,050.05 → 5,855.36 | 6,633.93 → 6,442.24 | 0.82 → 0.81 |
| 高雄 A04，約 31–32 公尺 | 776.28 → 774.77 | 951.45 → 948.95 | 1.01 → 1.01 |

數值依序為原入場 → 可行速度入場。高雄短進口組的入口等待約少 3%，台南與高雄較長進口的差距不到 1%。A04-02 的合併候選組有 90 輛機車延遲後入場，均以非零速度進場。高雄短進口開啟起步反應的兩組皆有 549 輛機車、196 輛汽車通過出口，所有候選的車身快照未檢出跨道或跨動線矩形重疊。入口等待是模擬內部診斷，場址資料沒有對應的入口外等待車秒。 [完整分窗與車種統計](../.verification/amit-rolling-admission-v1/summary.json)

起步反應組在高雄短進口仍多等約 392 車秒，與無起步反應、原入場的 6,050 車秒相比。已含起步反應的相同需求組對照中，SUMO 子車道的比較基準為 5,985 車秒。這次的可行速度入場能補回部分等待，在三個量測範圍都保有先前的首部機車越線改善。從預定到達算到停止線的機車中位用時，只有少數片段有可見變動。 [既有 SUMO 與 Junction 基準](../.verification/amit-two-lane-start-v1/summary.json)

在 [跨場址原指令](amit-sumo-cross-site.md#離線重跑) 加 `--queue-audit --adaptive-entry-audit`，從 `adaptive_entry_audit` 讀取原入場及候選結果。加起步反應的指令再帶 `--queue-start-response research/fixtures/amit-a04-start-response.json`。若同時使用 `--braking-audit`，原有跟車稽核仍將自適應組放在 `braking_audit.adaptive_entry_trial`。要讓匯出的核心套件直接採用候選模式，在 `manifest.json` 的 `closed_loop` 設定 `"admission": "adaptive-queued-v1"`。六組二十個片段對照各重跑兩次，報告一致。A04-02 同時啟用起步反應與候選入場的套件兩次離線串流各 8,822 幀，雜湊一致。 [A04-02 候選套件](../.verification/amit-rolling-admission-v1/a04-02-adaptive-response-core/manifest.json) · [離線核對](../.verification/amit-rolling-admission-v1/replay-check.json)
