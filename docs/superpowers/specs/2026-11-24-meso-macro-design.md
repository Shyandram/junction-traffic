# 中觀與巨觀多解析度車流模型設計（2026-11-24，草稿）

對應 `docs/realism-goals.md` 的 **G17（中觀校準與驗證）** 與 **G18（巨觀 link-node CTM）**。兩個目標合成一份多解析度設計：微觀窗口、LWR 一致的中觀、巨觀 CTM 共用同一組基本關係（FD）與同一套交接規則。**這是草稿，使用者核准前不動工。**

依據：
- repo：`research/meso-network.mjs`、`research/exploration-corridor.mjs`、`research/exploration-window.mjs`、`research/exploration-checkpoint.mjs`、`docs/exploration-corridor.md`、`docs/freeway-vd-study.md`、`docs/engine-field-validation-results.md`、`library/data/composition.js`、`research/fixtures/ankeng-vd*/`、`.junction-env/data/ankeng-20250428*/`。
- 調查：`docs/superpowers/research/2026-11-24-freeway-interchange-brief.md`（§3、§5b、§6）、`2026-11-24-simulation-roadmap-survey.md`。
- 既有設計：`2026-11-24-av-evaluation-port-design.md`（§7、P2、P8）、`2026-11-24-experiment-foundation-design.md`（統計與報告規則）。
- 使用者 2026-11-24 追加：讀 Ni 等人 arXiv 2606.09282（v2，2026-07-25），並把 LIFT 原始碼當成測試對照組。

標記：
- **[repo]**：讀過檔案，附 `檔案:行`。
- **[全文]**：讀過原始文獻全文或原始碼。
- **[摘要]**：只讀到摘要、出版社頁、搜尋結果或抓取工具產生的摘要，或二手轉述；細節要在動工前補讀全文。
- 網頁類來源（FHWA、SUMO 文件、METANET 整理）標 [全文] 的，關鍵數字都以 curl 抓原始頁面後逐字比對過。
- **[書目]**：只核對到書目與 DOI。
- **[derived]**：由 repo 或文獻數字推算，不是量測。
- **目標**：提案值，量測後定案，不是現況，也不是對外主張。
- **[假設]**、**[unavailable]**：沒有出處的設定，或查過拿不到的資料。

範圍：原本只寫 G18，2026-11-24 依使用者追加擴大到 G17＋G18、Ni 等人論文的文獻回顧與 LIFT 對照。

---

## 1. 目的

使用者的決定原則是「重點在於接近真實」：每個模型都要在留出的現地資料上證明，並與既有工具在相同條件下比較。產品方向包含高速公路與交流道、巨觀算法、超長距離（`docs/superpowers/research/2026-11-24-simulation-roadmap-survey.md` §1）。

現況有三個缺口：
1. 中觀 `MesoNetwork` 是 FIFO 排隊段，沒有向上游傳的空位（backward-travelling space），參數是合成值（§3.1）。
2. 沒有巨觀模型（G18 現況欄）。
3. 手上的 VD 資料只有晨峰 51 分鐘，無法擬合每段的 FD（§3.4）。

Ni 等人（2026）指出 SUMO MESO 有同類缺陷，提出 LWR 一致的 LIFT，但只用兩個合成案例、沒有容量驟降、沒有數值誤差（§4.4）。本設計把他們的方向接過來，再補上現地校準、多車種、容量驟降與數值評分。

## 2. 目標、非目標、反目標

**目標**
1. **新中觀**：以 LIFT 類的中觀 LTM（逐車、帶空位）取代 FIFO 排隊段，保留 `HybridCorridorWorld` 的合約（§6.5）。
2. **巨觀**：link-node CTM，節點用 Tampère 類模型，每段 FD 由 VD 資料擬合；容量驟降做成可開關的延伸（§5.2）。
3. **一致的交接**：微觀、中觀、巨觀之間傳遞需求與供給，兩側用同一組 FD 的容量，以累積車數對應車輛身分；同質路段上不產生假隊列（§6）。
4. **現地驗證**：中觀與巨觀各自在留出日期（盡量也留出場址）上，以流量、速度或占有率、旅行時間、隊列範圍、瓶頸啟動時刻評分，並和 SUMO MESO、SUMO meso-LTM、全微觀在相同資料下比較（§8）。
5. **對照組工具**：一個比較器，把同一份情境描述轉給我們的三種引擎、LIFT、SUMO MESO 與 SUMO micro，輸出到同一時間網格（§8.6）。
6. **效能量測**：veh-km／牆鐘秒、100 km 以上的記憶體，先量再定目標（§9）。

**非目標（v1 不做）**
- 路徑選擇與動態用路人均衡（DTA）。需求沿用固定路線或 VD 量測的轉向比例。
- 二階模型 METANET 當主模型。只列為比較組候選（§5.2）。
- 匝道儀控的控制器本身。只保留供給上限的掛點。
- GPU 或多執行緒。先求單執行緒可重現。
- 機車的巨觀多車種在國道上驗證。國道禁行一般機車（`docs/exploration-corridor.md:77`），機車驗證要另找資料（Q3）。

**反目標（做了等於失敗）**
- 驗證通過前，在任何產品文字寫「巨觀」或「微觀／中觀／巨觀」（沿用 AV 設計 §2 的規則）。
- 交接處產生假隊列，或用「消失」「瞬移」讓帳目平衡。
- 沒有留出日期的測試，就宣稱接近真實；或用看過的日期當留出日。
- 拿 LIFT 或 SUMO 當真值。它們是對照組，**現地資料**才決定誰對（§8.4）。
- 決定性模型顯示信賴區間（沿用實驗地基 §2 的反目標）。
- 擬合在同一批資料上評分，卻寫成驗證。

## 3. 現況

### 3.1 中觀 `MesoNetwork` [repo]

- 每段狀態：`storage`、`travel_ticks`、`headway_ticks`、FIFO `queue`、`last_release_tick`（`research/meso-network.mjs:29-33`）。
- 參數來自 `mesoSection`：每車 8 m 估儲存、名義速度 13 m/s、放行間隔隧道 19 步、其餘 15 步（`research/exploration-corridor.mjs:26-30`；`MESO_SPEED_MPS = 13` 在 `research/exploration-window.mjs:9`；一步 0.1 s，`exploration-corridor.mjs:13`）。文件寫明「這些參數是合成實驗的設定」（`docs/exploration-corridor.md:5`）。
- 換成 FD 的寫法 [derived]：
  - 儲存 8 m／車 → 堵塞密度 125 veh/km/lane。
  - 放行 1.5 s → 容量 2,400 veh/h/lane；隧道 1.9 s → 約 1,895 veh/h/lane。
  - 名義速度 13 m/s ＝ 46.8 km/h。
  - 若視為三角 FD，臨界密度約 51 veh/km/lane，回堵波速約 9.0 m/s。這只是代數換算；模型裡並沒有回堵波。
- **沒有向上游傳的空位**：`step()` 由下游往上游掃，下游放行的空間在同一步就給上游用（註解在 `meso-network.mjs:127`，迴圈 `:128-148`；`canReceive` 只比較 `queue.length < storage`，`:118`）。LWR 下，空位要花 L/w 才傳到上游端；這裡是 0。
- 只有一個放行間隔（`:119-120`），沒有自由與擁擠的分別，也沒有起步延遲。
- 每段每步最多收一輛新車（`:150-154`）。
- 檢查點 `version: 1`，含佇列與待進入（`:158-165`）。

### 3.2 混合世界的交接 [repo]

- `HybridCorridorWorld` 由上游中觀、微觀窗口、下游中觀組成（`exploration-corridor.mjs:174-217`）。
- 中觀到微觀：上游中觀的 `outlet_capacity = max(0, 4 − 微觀入口待進車數)`（`:14`、`:353-354`），放行的車以 `asArrival` 進入微觀（`:51-54`、`:355`）。
- 微觀到中觀：微觀的 `receiving_slots = min(1, 下游中觀入口空位)`（`:356`），車頭過交界就 `despawn` 為 `boundary_transfer`，下一步進入下游中觀（`:361`、`:366`）。下游中觀出口每步放 1 輛（`:351`）。
- **守恆斷言**：每步檢查「請求數 ＝ 完成 ＋ 兩側中觀的待進與在段 ＋ 微觀在場與待進 ＋ 交接中」（`:268-270`）。
- **窗口移動**：`repartitionWindow` 依中觀佇列順序、剩餘行駛時間與車身間距重建車輛姿態，移出的車用剩餘里程換算最早離開時刻（`exploration-window.mjs:49-150`，重建在 `:107-118`）。
- 檢查點含 SHA-256 與版本（`exploration-checkpoint.mjs:11-23`）；中觀還原時要求拓撲一致（`:48-59`）。續跑後 7,499 幀逐位元一致（`docs/exploration-corridor.md`「存檔、續跑與分支」節）。
- 目前最多同時載入 256 塊，沒有卸載（`exploration-corridor.mjs:17`；AV 設計 §3.3 換算約 102.4 km）。

### 3.3 −6.6% 偏差與它的拆解 [repo＋derived]

| 20 分鐘合成案例 | 全微觀 | 混合 | 差 [derived] |
| --- | ---: | ---: | ---: |
| 封道，平均旅行時間（s） | 423.3 | 395.4 | −27.9 s（−6.6%） |
| 不封道，平均旅行時間（s） | 363.2 | 349.7 | −13.5 s（−3.7%） |

出處：`docs/exploration-corridor.md:44`、`:47`。

不封道時沒有隊列，混合模式仍快 3.7%。所以「沒有回傳空位」最多只能解釋封道多出來的那 −14.4 s [derived]；其餘偏差來自其他因素，例如名義速度 13 m/s 與微觀實際車速不同、放行間隔不等於微觀的飽和車頭時距。E-M3（§8.5）要把這些因素分開。

AV 設計的目標 T2 要求自車旅行時間對全微觀誤差 ≤ 5%（`2026-11-24-av-evaluation-port-design.md:466`）。目前 −6.6% 不符。

### 3.4 VD 資料盤點

**資料格式** [repo]：
- 高公局 VDLive XML，每分鐘一檔。每車道有 `Speed`、`Occupancy`，以及 S／L／T 三類車的 `Volume` 與 `Speed`（例：`research/fixtures/ankeng-vd-holdout/VDLive_0800.xml`）。
- 測站清冊 `VD.xml` 有里程、車道數、`VDType`、`DectionType`。
- 現有讀取與比對工具：`research/freeway-vd.mjs`、`freeway-vd-input.mjs`、`freeway-vd-cli.mjs`、`ankeng-vd-cli.mjs`（用法見 `docs/freeway-vd-study.md`）。
- 授權：政府資料開放授權條款第 1 版（`docs/freeway-vd-study.md` 第 5 行，[data.gov.tw/license](https://data.gov.tw/license)）。

**repo 內已有的日子**（國 3 南向安坑，六站：30K+120、31K+470、WS／ES 匝道、32K+190、32K+990）[repo]：

| 資料夾 | 日期 | 時窗 | 用途紀錄 |
| --- | --- | --- | --- |
| `research/fixtures/ankeng-vd` | 2025-03-17 | 07:58 起 22 分鐘 | 開發 |
| `research/fixtures/ankeng-vd-calibration` | 2025-03-17 | 08:31 起 4 分鐘 | 選參數 |
| `research/fixtures/ankeng-vd-holdout` | 2025-03-24 | 07:44 起 51 分鐘 | 曾作保留驗證 |
| `…-holdout-20250331`、`0407`、`0414`、`0421` | 4 個星期一 | 07:44 起各 51 分鐘 | 都已用於模型對照（`docs/ankeng-vehicle-classes.md:27` 稱 4/21「在先前實驗已使用」） |
| `.junction-env/data/ankeng-20250428`（含 `raw/` 全國原檔） | 2025-04-28 | 07:44 起 51 分鐘 | 微觀的「獨立保留日」（`docs/engine-field-validation-results.md:417-419`） |

時窗與日期取自各資料夾 `study.json` 的 `start_at`、`minutes`。

**品質與壅塞狀態**：以 repo 既有的 `research/freeway-vd-cli.mjs` 逐日唯讀執行（依 `DataCollectTime` 對齊，2026-11-24）。表中是 `totals[].complete_minutes` 與 `slowdown.detectors[].low_speed_minutes`（速度 < 40 km/h）：

| 日期（時窗分鐘） | 30K+120 上游 | 31K+470 主線入口 | WS 匝道 | ES 匝道 | 32K+190 匯流段 | 32K+990 下游 |
| --- | --- | --- | --- | --- | --- | --- |
| 03-17（22） | 15／0 | 15／14 | 15／15 | 15／15 | 15／15 | 15／1 |
| 03-24（51） | 50／0 | 50／49 | 50／50 | 48／48 | 50／50 | 50／9 |
| 03-31（51） | 48／0 | 48／20 | 48／48 | 48／46 | 48／48 | 48／15 |
| 04-07（51） | 46／0 | 46／45 | 46／46 | 46／46 | 45／45 | 46／7 |
| 04-14（51） | 51／0 | 51／33 | 51／51 | 51／51 | 51／51 | 51／12 |
| 04-21（51） | 51／0 | 51／51 | 51／51 | 51／51 | 51／51 | 51／8 |
| 04-28（51） | 51／0 | 49／32 | 51／51 | 51／51 | 51／48 | 51／19 |

每格是「完整分鐘／低速分鐘」。repo 文件另記：3/17 的 22 個預期分鐘中 15 個同步有效（`docs/freeway-vd-study.md` 第 14 行）；3/24 的 07:56 缺測把時窗切成 12 與 38 分鐘兩段（`docs/ankeng-field-validation.md:20`）；4/28 扣暖機後兩引擎可配對 41 分鐘（`docs/engine-field-validation-results.md:419`）。

- **結論**：上游 30K+120 在 7 天都沒有低速分鐘，匯流段與兩支匝道幾乎每分鐘都低速。沒有一個測站在同一時窗裡同時有自由流與擁擠兩支。匯流段沒有崩潰起點，所以容量驟降無法識別。現有資料**不能擬合每段 FD**，也不能估容量驟降。
- 測站間距：國 3 南向 24–45 km 有 19 個主線間距，0.55–1.88 km，平均 1.09 km [derived，取自 `.junction-env/data/ankeng-20250428/raw/VD_0000.xml.gz`]。
- 安坑交流道另有兩個出口匝道測站（`VD-N3-S-31-O-NW-1-安坑`、`…-O-NW-21-安坑`），現有研究沒有取用。CTM 要守恆就需要它們。
- `-RS` 與 `-LOOP` 的偵測方式不同；`-RS` 的占有率能否與線圈的占有率一樣換算成密度 [unavailable]，要查設備文件或改用流量與速度算密度（§7.3）。

**可再取得的公開資料**（2026-11-24 以 HTTP 目錄列表與 HEAD 查核）：
- VD 歷史檔 `https://tisvcloud.freeway.gov.tw/history/motc20/VD/YYYYMMDD/VDLive_HHMM.xml.gz`，目錄從 `20210622/` 到 `20261124/`。每分鐘全國檔約 128–181 KB（三個抽樣檔的 `Content-Length`），換算一天約 0.18–0.26 GB [derived]。只保留選中測站的節錄，沿用 `sources.json` 記原檔網址與 SHA-256 的慣例（例：`.junction-env/data/ankeng-20250428/sources.json`）。
- 事件歷史 `https://tisvcloud.freeway.gov.tw/history/motc20/LiveEvents/`，目錄從 `20250601/` 到 `20261124/`，每分鐘一檔。內容有事件類別（施工、天候等）、里程起訖、`BlockedLanes`（抽查 `20251103/LiveEventList_1902.xml.gz`）。**2025-06-01 之前的封道紀錄在這個來源找不到** [unavailable]，因此 3–4 月的六天無法判定是否有封道。
- ETC 旅行時間 M04A：每 5 分鐘、門架間的旅行時間中位數（調查簡報 §3，二手），歷史檔在 `https://tisvcloud.freeway.gov.tw/history/TDCS/M04A/`，壓縮檔到 `M04A_20261005.tar.gz`，之後是逐日資料夾。欄位定義要讀 TDCS 使用手冊（`…/history/TDCS/documents/TDCS使用手冊v41b.pdf`，未讀）。

### 3.5 可用的對照工具

| 工具 | 模型 | 授權 | 本機狀態 |
| --- | --- | --- | --- |
| SUMO 1.28.0 `--mesosim` | Eissfeldt 排隊段，四個車頭時距 τff／τfj／τjf／τjj | EPL-2.0（[github.com/eclipse-sumo/sumo](https://github.com/eclipse-sumo/sumo)） | 已裝（`.junction-env/sumo/bin/sumo --version`） |
| SUMO 1.28.0 `--mesosim --meso-ltm` | 「meso-LTM (LIFT)」，追蹤上傳空位；文件說依據 Ni 等人（[sumo.dlr.de Meso](https://sumo.dlr.de/docs/Simulation/Meso.html)） | 同上 | 本機 `--help` 列有此選項。是否與論文的離散時間 LIFT 相同：**未驗證** |
| SUMO micro（Krauss） | 微觀 | 同上 | 已裝；安坑已有對照（`docs/engine-field-validation-results.md:395-415`） |
| LIFT（Python） | 連續時間、事件式，帶 holes | **沒有 LICENSE 檔**（[github.com/YCNi/LIFT](https://github.com/YCNi/LIFT)，commit `da089eb`） | 協調者已 clone 到 scratchpad；樣本 2×4 路網每個種子約 1.9 s（協調者 2026-11-24 量測，單次） |
| SUMO_MESO_CASES | 論文兩個案例的 SUMO 檔 | **沒有 LICENSE 檔**（[github.com/YCNi/SUMO_MESO_CASES](https://github.com/YCNi/SUMO_MESO_CASES)，`96a9a2a`） | 同上 |
| OTM（Open Traffic Models） | 同一路網混用 CTM、雙佇列中觀、Newell 微觀（[arXiv 1908.04009](https://arxiv.org/abs/1908.04009)） | BSD-3-Clause（GitHub API） | 未裝，巨觀對照候選 |
| DTALite | Newell N 曲線的中觀 DTA（[SourceForge](https://sourceforge.net/projects/dtalite/)） | GPL-3.0（GitHub API） | 未裝；只當外部程式呼叫，不連結 |
| Aimsun Next meso | 事件式，節點模型，路段依 Mahut（[docs.aimsun.com](https://docs.aimsun.com/next/latest/UsersManual/MesoTrafficModelling.html)） | 商用訂閱 | 不納入 |

### 3.6 所有權

`COORDINATION.md` 把 `research/**`、`research/fixtures/**`、`docs/engine-field-validation-results.md` 列為 Codex 負責。本設計的程式全在 `research/`，見 Q6。

## 4. 相關研究

### 4.1 一階理論的共同基礎

- **LWR**：守恆律 ∂k/∂t ＋ ∂q/∂x ＝ 0，加上平衡關係 q ＝ Q(k)（Lighthill & Whitham 1955，[10.1098/rspa.1955.0089](https://doi.org/10.1098/rspa.1955.0089)；Richards 1956，[10.1287/opre.4.1.42](https://doi.org/10.1287/opre.4.1.42)）[書目]。
- **Newell 簡化理論**：三角 FD 下，用累積車數 N(x,t) 求解（[10.1016/0191-2615(93)90038-C](https://doi.org/10.1016/0191-2615(93)90038-C)）[書目]。
- **CTM**（Daganzo 1994，[10.1016/0191-2615(94)90002-7](https://doi.org/10.1016/0191-2615(94)90002-7)）[全文]：
  - FD 為 q ＝ min{v·k, q_max, w·(k_j − k)}（論文 §4 的 w ≠ v 擴充版）。
  - 胞間流量 y_i(t) ＝ min{n_{i−1}(t), Q_i(t), (w/v)·[N_i(t) − n_i(t)]}（同節）。n 是胞內車數，Q 是可流入量，N 是胞容量。
  - 胞長等於自由流一步的行駛距離。
  - 網路版（Daganzo 1995，[10.1016/0191-2615(94)00022-R](https://doi.org/10.1016/0191-2615(94)00022-R)）[書目] 處理匯流與分流。
- **需求／供給**（Lebacque 1996，[TRID 481282](https://trid.trb.org/view/481282)）[摘要]：主流的一階離散法等價於 Godunov 法。界面流量 ＝ min(上游需求 Δ, 下游供給 Σ)。這是本設計所有層級交接的共同語言。
- **LTM**（Yperman 2007；方程式取自 Corthout 2012 博士論文附錄 A，[lirias.kuleuven.be/retrieve/183854](https://lirias.kuleuven.be/retrieve/183854)）[全文]：
  - 只在路段兩端存累積車數。
  - 自由流條件：N(x_L, t) ≤ N(x_0, t − L/v_f)（式 A.1）。
  - 回堵條件：N(x_0, t ＋ L/(−w)) ≤ N(x_L, t) ＋ k_j·L（式 A.2）。
  - 送出量 S(t) ＝ min(N(x_0, t＋Δt − L/v_f) − N(x_L, t), C·Δt)（式 A.3）。
  - 接收量 R(t) ＝ min(N(x_L, t＋Δt − L/(−w)) ＋ k_j·L − N(x_0, t), C·Δt)（式 A.4）。
  - 時間步受最短路段的自由流行駛時間限制（CFL）。
  - 路線分開記累積曲線時保證 FIFO。

### 4.2 節點模型

- Daganzo 1995 的匯流與分流規則 [書目]。
- **Tampère 等人 2011**（[10.1016/j.trb.2010.06.004](https://doi.org/10.1016/j.trb.2010.06.004)）[摘要]：一般一階節點模型類別；摘要說，指定一個實例只需要「供給限制的互動規則」，可選加節點內部供給限制。該類別對節點模型的完整要求清單要在 C1 動工前讀全文確認，本文不憑記憶列出。
- Flötteröd & Rohde 2011，複雜都市路口（[10.1016/j.trb.2011.04.001](https://doi.org/10.1016/j.trb.2011.04.001)）[書目]。
- Smits 等人 2015，節點模型家族（[10.1016/j.trb.2015.01.002](https://doi.org/10.1016/j.trb.2015.01.002)）[書目]。
- Corthout 2012 在 LTM 用的是「定向容量比例」路口模型（附錄 A.3）[全文]。

### 4.3 中觀模型

| 模型 | 機制 | 出處 | 讀到的程度 |
| --- | --- | --- | --- |
| Eissfeldt（SUMO MESO） | 路段切成等長佇列；佇列分自由或擁擠；四個段間車頭時距；預設 τff 1.13、τfj 1.13、τjf 1.73、τjj 1.4 s（文件與本機 1.28.0 `--save-template` 一致）；段長預設本機為 98 m，文件的 GUI 段落寫 100 m；文件稱「最多快 100 倍」 | 博士論文 2004（[kups.ub.uni-koeln.de/1274](https://kups.ub.uni-koeln.de/1274/)）；[SUMO Meso 文件](https://sumo.dlr.de/docs/Simulation/Meso.html) | 文件全文；論文[書目] |
| 中觀 LTM | Mahut 2001；Mahut & Florian 2010（Dynameq，[10.1007/978-1-4419-6142-6_9](https://doi.org/10.1007/978-1-4419-6142-6_9)）；de Souza 等人 2025（[10.1016/j.simpat.2025.103088](https://doi.org/10.1016/j.simpat.2025.103088)） | 依 Ni 等人 v2 §4 轉述 | [摘要] |
| LIFT（連續時間） | 逐車事件式；路段儲存 N_max；空位（hole）以 w 往上游走；可進入的條件是 n_veh ＋ n_space < N_max | Ni、Kouvelas、Makridis 2026，SIMPAT 147:103252（[10.1016/j.simpat.2026.103252](https://doi.org/10.1016/j.simpat.2026.103252)）；STRC 2024 預印本（[strc.ch/2024/Ni_EtAl.pdf](https://strc.ch/2024/Ni_EtAl.pdf)） | 原始碼全文；預印本全文；期刊版[書目] |
| LIFT（離散時間） | 每步先處理出口事件、再處理入口事件；兩個參數 τf、τj | Ni 等人 arXiv 2606.09282v2，Algorithm 1 | [全文] |
| MATSim 佇列＋holes | 空間佇列模型加上以回堵波速往回走的 hole，得到三角 FD；高密度時波動較大 | Charypar 等人 2007（[10.3141/2003-05](https://doi.org/10.3141/2003-05)）[書目]；Agarwal、Lämmel、Nagel 2018（[10.1080/23249935.2017.1364802](https://doi.org/10.1080/23249935.2017.1364802)）[摘要] | — |
| DYNASMART | 中觀 DTA 評估工具 | Jayakrishnan 等人 1994（[10.1016/0968-090X(94)90005-1](https://doi.org/10.1016/0968-090X(94)90005-1)） | [書目] |
| DynaMIT | 以巨觀關係移動車輛或車包的即時 DTA | Milkovits 等人 2010（[10.1109/SIMUL.2010.28](https://doi.org/10.1109/SIMUL.2010.28)）；[MIT dspace](https://dspace.mit.edu/handle/1721.1/99219) | [書目] |
| Aimsun meso | 事件式；節點模型把車移到下一路段；車在路段上以目標速度行駛 | [docs.aimsun.com](https://docs.aimsun.com/next/latest/UsersManual/MesoTrafficModelling.html) | 搜尋摘要 |

**LIFT 原始碼重點**（`da089eb`）[全文]：
- `config.py:5-9`：車長含間距 7.5 m、期望速度 12.5 m/s、反應時間 1 s、直行與轉向飽和流率 0.625 與 0.4 veh/s。
- `objects/hole.py:7`：hole 波速 ＝ 車長／反應時間，也就是 Newell 的 w。
- `objects/link.py:57`：儲存 ＝ floor((路段長 − 路口寬) × 車道數 ／ 車長)。
- 樣本路網：10 條 125 m 內部路段、6 條 120 m 外部路段、13 條路徑；週期 60 s；需求每 900 s 一段（`config.py:18-104`、`:122-124`）。
- `config.py:95-97`：T ＝ 10,800 s，N_SEED ＝ 5，聚合 300 s。
- 需求用沒有設種子的 `np.random.exponential`（`create_objects.py:104`、`:106`），重現時必須由外部設種子。

### 4.4 Ni 等人 2026（arXiv 2606.09282v2）：發現與缺口

讀 v2 PDF 全文；案例參數另與 SUMO_MESO_CASES `96a9a2a` 的檔案核對。

**論文的論點**
- MESO 把 CTM 的自由／擁擠分類，和 LTM 式的自由流與回傳時間混在一起。
- 空位只在 jam–jam 狀態處理，所以上游排隊太晚出現，恢復太早。
- 段長越短異常越多。論文把 `edgelength` 設成 150 m，大於所有路段，使路段不再細分。
- 結論是 MESO 系統性低估壅塞。
- 都市壅塞主要來自轉向不平衡（Gayah & Daganzo 2011，[10.3141/2249-03](https://doi.org/10.3141/2249-03)），所以 τjf 不必大於 τff。

**案例 1：號誌走廊**
- 論文寫六條 110 m 單車道路段、週期 60 s、綠 25 s、時差 5 s，模擬 3 h，步長 0.25 s。
- 檔案：`scenario1/corridor_meso.sumocfg` 的 τff＝τfj＝τjf＝1.27 s、τjj＝1.0 s、`edgelength` 150、lane-queue；`corridor.rou.xml` 有 2,320 筆逐車需求，`sigma=0`。
- LIFT 參數：τf 1.67 s、τj 1.00 s、反應 1.0 s（論文表 1）。
- **差異**：`corridor.net.xml` 的路段有 `_0`、`_1` 兩條車道，與論文的「單車道」不符。重現時要先查清楚。

**案例 2：車道縮減**
- 論文寫 250 m 雙車道接 50 m 單車道瓶頸。
- 檔案 `motorway.net.xml` 的四段長 111／30／105／46 m。
- `motorway.rou_flow.xml` 每車道每 300 s 的車數依序為 50、100、150、200、250、100、100、100、50、50、50、50，共 1 h。
- MESO 的 τ 都是 1.07 s、τjj 1.00 s；LIFT 的 τf 1.22 s、τj 1.00 s（論文表 2）。
- **案例 2 沒有微觀 sumocfg**；論文說微觀對照「not available」。

**論文自述的限制**
- 一階 LTM 如何加容量驟降「still needs to be discussed」。
- 結果只有圖，沒有數值誤差。
- 為排除隨機性，兩案都關掉速度異質性。
- 論文說 LIFT 已「以微觀模擬與實測資料驗證」，引用的是 SIMPAT 期刊版。該版內容只讀到書目；STRC 預印本只與 SUMO 和 store-and-forward 比較 [全文]。

**本設計要補的缺口**：現地資料、留出日期、數值誤差、容量驟降、多車種（台灣機車）、轉向不平衡回堵、與 SUMO meso-LTM 的實作差異。對應的實驗見 §8.5。

### 4.5 二階：METANET

- 方程式（取自 [arXiv 2503.17680](https://arxiv.org/html/2503.17680v1) 的整理）[全文]：
  - 密度守恆（式 4）。
  - 速度更新含鬆弛 T/τ、對流、預期項 ηT/(τL)·Δρ/(ρ＋κ)（式 5）。
  - 匝道匯入項 δ（式 10）、車道縮減項 φ（式 11）。
  - 平衡速度 V(ρ) ＝ v_f·exp(−(1/a)(ρ/ρ_cr)^a)（式 7）。
- 該文的說法：
  - 段長約 300–500 m，步長 5–15 s；
  - 預期項是容量驟降的主要來源；
  - 速度可能變成負值或超過上限，校準後的模型26.20% 的取樣速度為負。
- 該文引 Papageorgiou 等人 1989、Kontorinaki 等人 2017、Mohammadian 等人 2021（[10.1016/j.trb.2021.03.007](https://doi.org/10.1016/j.trb.2021.03.007)），說 METANET 校準表現最佳 [二手]。
- Spiliopoulou 等人 2014 在雅典 Attiki Odos 出口匝道比較，二手轉述為 METANET 優於 CTM（[10.1016/j.trc.2014.01.009](https://doi.org/10.1016/j.trc.2014.01.009)）[摘要]。
- 大型路網的建模見 Kotsialos 等人 2002（[10.1109/TITS.2002.806804](https://doi.org/10.1109/TITS.2002.806804)）[書目]。

### 4.6 容量驟降

- **實測幅度**：崩潰後的排隊消散率比崩潰前容量低 3–18%，依場址不同，且隨擁擠中的速度上升（Yuan、Knoop、Hoogendoorn 2015，[10.3141/2491-08](https://doi.org/10.3141/2491-08)；數字轉引自調查簡報 §1 [5]）[二手]。
- Han 等人 2025 以空拍軌跡分析，指出加速時猶豫車輛的延遲反應是驟降的重要來源，並在另一場址驗證（[10.1016/j.trb.2025.103218](https://doi.org/10.1016/j.trb.2025.103218)）[摘要]。
- **一階模型的做法**：
  - Srivastava & Geroliminis 2013（[10.1016/j.trc.2013.02.006](https://doi.org/10.1016/j.trc.2013.02.006)）[摘要]：Twin Cities 匯流資料，驟降幅度隨主線與匝道流量比變化，不同儀控策略下相近。FD 有兩個容量值，加上依記憶選用的規則，嵌入 Godunov 法。
  - Kontorinaki 等人 2017（[10.1016/j.trb.2017.10.014](https://doi.org/10.1016/j.trb.2017.10.014)）[摘要]：回顧在離散 LWR 加入容量驟降的各種做法，提出新做法，並以英國高速公路實測資料驗證。
  - Li & Zhang 2011 從單線圈資料辨識出容量驟降與凹凸形 FD（[10.3141/2260-06](https://doi.org/10.3141/2260-06)）[全文]。
- **遲滯**（Zhang 1999，[10.1016/S0191-2615(98)00022-8](https://doi.org/10.1016/S0191-2615(98)00022-8)）[書目]。本文的推論（未經文獻核對）：單值 FD 的一階模型，同一密度只對應一個流量，因此無法表現加速與減速走不同路徑的遲滯。

### 4.7 多車種與機車

| 研究 | 類型 | 與台灣機車的關係 | 讀到的程度 |
| --- | --- | --- | --- |
| Logghe & Immers 2008（[10.1016/j.trb.2007.11.001](https://doi.org/10.1016/j.trb.2007.11.001)） | 多車種 LWR，車種共用道路空間 | 汽車／大車兩類的基礎 | [書目] |
| van Wageningen-Kessels 等人 2013（[10.1080/18128602.2011.596289](https://doi.org/10.1080/18128602.2011.596289)）、2015 譜系（[10.1007/s13676-014-0045-5](https://doi.org/10.1007/s13676-014-0045-5)） | 一般多車種連續體模型的異向性；模型譜系 | 選型依據 | [書目] |
| Nair、Mahmassani、Miller-Hooks 2011（[10.1016/j.trb.2011.05.009](https://doi.org/10.1016/j.trb.2011.05.009)） | 多孔流：小車穿過大車間的「孔隙」 | 無車道秩序的混合車流 | [書目]；調查簡報說已有機車校準（[TRID 1330612](https://trid.trb.org/View/1330612)）[二手] |
| Fan & Work 2015（[10.1137/140977977](https://doi.org/10.1137/140977977)） | 多車種，帶「蠕行」（大車停住時小車仍能前進） | 機車在停等車陣中鑽行 | [書目] |
| Gashaw、Goatin、Härri 2018（[10.1016/j.trc.2018.02.004](https://doi.org/10.1016/j.trc.2018.02.004)） | 汽車與機車的混合流 | 直接相關 | [書目] |
| Knoop、Schakel、van Oijen、Leclercq 2023（[arXiv 2310.20020](https://arxiv.org/abs/2310.20020)） | 機車可並排或在低速時於車道間鑽行；容量是機車比例的函數 | 直接相關 | [摘要] |
| Maiti & Chilukuri 2024（[arXiv 2408.02353](https://arxiv.org/abs/2408.02353)） | 面積守恆的連續體模型，以多車種 CTM 求解，三個場址實測 | 印度混合車流 | [摘要] |
| Agarwal 等人 2015（[10.1016/j.procs.2015.05.173](https://doi.org/10.1016/j.procs.2015.05.173)） | MATSim 佇列模型加多車種與超車 | 開發中國家混合車流的中觀版 | [摘要] |
| 陽明交大碩士論文（[ir.lib.nycu.edu.tw/…/361601.pdf](https://ir.lib.nycu.edu.tw/bitstream/11536/72110/1/361601.pdf)） | 台灣汽機車的巨觀轉微觀模型 | 台灣 | 搜尋摘要；全文下載失敗 |

### 4.8 從偵測器資料擬合 FD

- **Cassidy 1998**（[10.1016/S0191-2615(97)00012-X](https://doi.org/10.1016/S0191-2615(97)00012-X)）[書目]：先挑出近似穩態的時段，再擬合流量—密度關係。
- **Muralidharan、Dervisoglu、Horowitz 2009**（LN-CTM，ACC，[10.1109/ACC.2009.5160597](https://doi.org/10.1109/ACC.2009.5160597)）[全文]。這是本設計採用的方法：
  1. 每段最多一個入口、一個出口匝道、一個主線測站。胞長要大於自由流一步行駛距離。
  2. 只用 PeMS 回報偵測器健康度 > 80% 的日子；每站只用該段有擁擠（< 40 mph）的日子。
  3. 自由流速度：對速度 > 55 mph 的流量—密度點做最小平方。
  4. 容量：取最大觀測流量，水平投影到自由流線，交點就是臨界密度。
  5. 擁擠支：臨界密度右側的點每 10 點分一箱；箱流量取 Q3 ＋ 1.5 IQR 以內的最大值（式 7），再做受限最小平方。
  6. 研究範圍是 I-210W 23 mi、33 胞。逐日最大流量的箱形圖顯示，容量在時間與空間上都有明顯變異。
- Li & Zhang 2011 [全文]：用混合整數規劃擬合分段線性 FD，以最小絕對偏差為準則。
- Knoop & Daamen 2016，自動擬合程序（[10.1080/21680566.2016.1256239](https://doi.org/10.1080/21680566.2016.1256239)）[書目]。

### 4.9 微觀與巨觀的混合

- **Bourrel & Lesort 2003**（[10.3141/1852-24](https://doi.org/10.3141/1852-24)）[摘要]：以 LWR 為基礎混合微觀與巨觀表示。
- **Leclercq 2007**（[10.1016/j.trb.2006.11.004](https://doi.org/10.1016/j.trb.2006.11.004)）[摘要]：
  - 交界上用一般化的需求與供給轉換邊界條件。
  - 證明 Newell 的跟車模型可由 Lagrangian 座標下的 Godunov 法導出，因此微觀解與巨觀表示完全相容。
  - 摘要只展示兩段路的案例。
- **Mammar 等人 2006**，以二階模型做的高速公路巨微觀混合（[10.3182/20060829-3-NL-2908.00108](https://doi.org/10.3182/20060829-3-NL-2908.00108)）[書目]。
- **Burghout 等人 2006**，中觀與微觀混合（[10.1109/ITSC.2006.1707369](https://doi.org/10.1109/ITSC.2006.1707369)）[書目]。
- **Joueiai 等人 2015**，以中觀 LWR 為基礎的多尺度模型（[10.3141/2491-11](https://doi.org/10.3141/2491-11)）[書目]。
- **OTM**：同一路網上同時跑三類模型（[arXiv 1908.04009](https://arxiv.org/abs/1908.04009)）[摘要]。
- 調查簡報 §6 的結論：MATSim 與 SUMO 的容量與動態有明顯差異；邊界要同時傳遞需求、供給與 FD 一致的容量，否則會出現假隊列（[KIT](https://publikationen.bibliothek.kit.edu/1000181027/159147834)）[二手]。

### 4.10 驗證慣例

- **FHWA 2004 Vol. III 表 4**（WisDOT 準則，[ops.fhwa.dot.gov/…/sect5.htm](https://ops.fhwa.dot.gov/trafficanalysistools/tat_vol3/sect5.htm)）[全文]：
  - 小時流量：700–2,700 veh/h 在 ±15% 內；低於 700 在 ±100 veh/h 內；高於 2,700 在 ±400 veh/h 內；各需 > 85% 的案例。
  - 全部路段流量總和在 5% 內。
  - 個別路段 GEH < 5 需 > 85% 的案例；總和 GEH < 4。GEH ＝ √((E − V)² ／ ((E ＋ V)/2))，E 為模擬、V 為實測，**以小時流量計**。
  - 旅行時間在 15%（或 1 min）內需 > 85%。
  - 速度—流量與瓶頸排隊用目視稽核。
  - 校準順序：先容量，再路徑選擇，最後系統表現。
  - 瓶頸處的排隊至少持續 15 分鐘，在有上游排隊時量消散流率。
- **FHWA 2019（HOP-18-036）第 5 章**（[chapter5.htm](https://ops.fhwa.dot.gov/publications/fhwahop18036/chapter5.htm)）[全文]：
  - 準則 I：95% 的模擬點落在代表日 ±1.96σ(t) 內。
  - 準則 II：三分之二落在 ±σ(t) 內，兩個關鍵時段也要在內。
  - 準則 III：有界動態絕對誤差（BDAE）。
  - 準則 IV：系統誤差的絕對值 ≤ BDAE 門檻的三分之一。
  - σ(t) 取同一群集所有日子逐時段的標準差。
- **重複次數**（[chapter6.htm](https://ops.fhwa.dot.gov/publications/fhwahop18036/chapter6.htm)）[全文]：N_min ＝ (t_{n−1,95%}·s ／ (e·x̄))²，容許誤差下限 5%；N 超過約 20 時應先檢查模型是否不穩。
- **專案慣例** [repo]：流量門檻 Σ|模擬−實測| ／ Σ實測 ≤ 15%，速度 5 km/h（`docs/engine-field-validation-results.md:186`、`:419`）。統計規則沿用實驗地基 §5.6：t 分布 95% CI；n ＝ 1 或結果不受種子影響時不顯示 CI。

## 5. 做法比較

### 5.1 中觀

| 做法 | 內容 | 能重現 | 取捨 |
| --- | --- | --- | --- |
| M-a FIFO 加修補 | 保留 `MesoNetwork`，下游放行後過 L/w 才把空位還給上游 | 回堵延遲 | 改動最小；仍是單一放行間隔，沒有自由流行駛時間與容量的區分，沒有 FD 依據 |
| **M-b LIFT 類中觀 LTM（建議）** | 逐車；每段記自由流行駛時間 L/v_f、儲存 N_max ＝ k_j·L·車道數、最小車頭時距 τf ＝ 1/C、空位以 L/w 回傳；出口事件先於入口事件（Ni 等人 Algorithm 1） | 三角 FD 下的 LWR 解：起始、回堵、消散時刻（LTM 式 A.1–A.4） | 保留車輛身分與 FIFO，現有窗口重建規則可沿用；每輛在途車多一個 hole 物件；路段內部不分胞，所以路段內的密度分布只到路段平均 |
| M-c CTM 放進中觀 | 每段切胞，胞內帶車輛 ID 佇列 | 胞級密度剖面 | 和巨觀共用程式；但胞內車輛的出場順序要另訂規則，窗口移動時要把車分配到胞，交接邏輯變複雜 |

**建議 M-b。** 理由：
1. 與 `HybridCorridorWorld` 的合約最接近（§6.5）。逐車 FIFO、`entry_slots`、`outlet_capacity`、守恆斷言、檢查點都直接對應，只需要再加 hole 狀態。
2. 與 LTM 同一套累積車數的數學，可以和巨觀 CTM 在交界用同一個需求／供給介面（§6.2）。
3. 有可跑的參照實作（LIFT、SUMO meso-LTM），可以直接對照。

M-c 留作備案：如果 E-M4 顯示路段內的密度剖面對安坑很重要（例如長隧道段），再考慮。

**容量驟降與多車種在 M-b 的位置**：放行時距改成依狀態而定，「前車曾被擋住」時用 τ_d > τf，對應 SUMO meso-LTM 的 taujf 說明。多車種讓每車的儲存與時距依車種而不同（§5.3）。兩項都是可開關的延伸，關掉時就是純 LWR，可以和 LIFT 比。

### 5.2 巨觀

| 做法 | 內容 | 能重現 | 不能重現 | 資料需求 |
| --- | --- | --- | --- | --- |
| **C-a link-node CTM ＋ Tampère 類節點 ＋ 三角或梯形 FD（建議 v1）** | Daganzo 1994/1995；需求／供給界面；匯流與分流用 Tampère 2011 的一個實例 | 震波、回堵、瓶頸位置（LWR） | 容量驟降、遲滯（推論）、走走停停波 | 每段 FD 四參數 |
| C-b C-a ＋ 容量驟降 | 兩個容量值加記憶規則（Srivastava & Geroliminis 2013），或 Kontorinaki 2017 回顧的其他做法 | C-a ＋ 崩潰後消散流率下降，因此隊列較長 | 遲滯（推論）、走走停停波 | 還要崩潰前容量與排隊消散率；需要有崩潰起點的日子 |
| C-c METANET | 二階，速度動態（§4.5） | 容量驟降、非平衡狀態；遲滯與走走停停波在讀到的來源中沒有提到 | 速度可能出現非物理值（26.20% 負值，§4.5）；該文也指出 CTM 沒有容量驟降，使匯流區壅塞消散過於突然 | 參數較多（τ、η、κ、a、δ、φ） |

**建議**：v1 做 C-a，C-b 的程式掛點一開始就留好（FD 物件可帶兩個容量），**是否開啟由 E-C3 決定**（Q2）。METANET 不實作，只在 C-a／C-b 的瓶頸啟動或隊列範圍未達目標時，列為下一個候選。

為什麼巨觀用 CTM 而不是路段級 LTM：
- G18 指定 CTM。
- CTM 的胞可以對應到 VD 測站間的子段，輸出空間解析的密度，方便和 VD 逐站比較。
- LTM 在長路段上更省。若 §9 的量測顯示 CTM 是瓶頸，再評估路段級 LTM。兩者在交界用同一個需求／供給介面，可以互換。

### 5.3 多車種的表示（中觀與巨觀共用）

- **汽車／大車／聯結車**（國道 VD 的 S／L／T）：用 Logghe & Immers 2008 式的空間共享，每類一個小客車當量（PCE）與自由流速度。PCE 以 VD 分車種資料擬合；擬合不出來時標 [假設]，並記錄敏感度。
- **機車**：不進國道模型。都市與快速公路的中觀用 Fan & Work 的蠕行或 Knoop 2023 的鑽行容量函數，二選一由 E-X1 決定。驗證資料見 Q3。

## 6. 多解析度架構與交接

### 6.1 層級與共用 FD 合約

```
[巨觀 CTM 胞] ⇄ [中觀 LTM 路段] ⇄ [微觀窗口] ⇄ [中觀 LTM 路段] ⇄ [巨觀 CTM 胞]
```

- 每個路段有一個 `SectionFD`：`{ v_f, w, k_j, C, C_drop?, pce_by_class, source }`。`source` 記擬合的資料日、方法版本與雜湊，或標 `synthetic`。
- 三個層級都從同一個 `SectionFD` 取參數：
  - 微觀窗口內不用 FD，但交界的容量取 `min(微觀實際放行能力, FD 的 C)`（§6.2）。
  - **合成驗證**時，FD 改用「微觀湧現的 FD」：在同質路段上掃需求，量微觀的流量—密度，擬合三角形。這樣交界兩側的容量才一致。
  - **現地驗證**時，FD 取自 VD 擬合（§7.3）。在 G4 修好之前，微觀的現地容量低於實測：安坑模擬約 45–46 veh/min，實測 75–77（`docs/realism-goals.md` G4 列）。現地 FD 的巨觀接到這個微觀，必然在交界前造成假隊列。所以**現地的混合驗證以 G4 為前提**，純中觀與純巨觀的現地驗證則不需要微觀（§10）。

### 6.2 交接規則

所有交界都用 Lebacque 的需求／供給（§4.1）：

- **巨觀 → 中觀或微觀**：交界流量 q ＝ min(Δ_上游胞, Σ_下游)。
  - Σ_下游在中觀是 LTM 接收量 R(t)（式 A.4）。
  - 在微觀是入口可容納的車數換成流率，沿用現有 `receiving_slots` 與入口待進上限（`exploration-corridor.mjs:14`、`:354`）。
- **中觀或微觀 → 巨觀**：q ＝ min(該側送出量, Σ_巨觀首胞)。中觀送出量是 S(t)（式 A.3），微觀是越過交界的車數。
- **容量一致**：交界兩側的 C 取同一個值（§6.1）。下游供給低於上游需求時，隊列留在上游那一層，不得把車丟掉或延後計入。
- **不產生假隊列的條件**：兩側 FD 相同、時間步對齊、交界只在下游供給不足時才限制。E-H1 會檢查這三點（§8.5）。

### 6.3 車輛的離散化與身分

巨觀內部是實數車量。為了保留旅次 ID 與守恆，巨觀在每個胞界記**累積車數** N(x, t)，分車種、必要時分路線（與 LTM 的多商品累積曲線同一做法，Corthout 2012 A.1）。

- **車輛 k 何時離開巨觀**：交界的 N 首次 ≥ k 時，第 k 輛（依 FIFO）跨越。這就是 Newell 的累積曲線：不需要隨機抽樣，結果是決定性的。
- **身分**：
  - 需求是旅次清單時（AV 走廊、合成案例），車輛 k 就是進入巨觀的第 k 個旅次。分流點依路線分開累積。
  - 需求是 VD 流量時（現地案例），在巨觀的源頭依分鐘流量產生旅次，並當場配 ID。
- **車種與型號**：
  - 車種來自旅次。旅次由 VD 產生時，每分鐘依該站 S／L／T 的車數比例分配，對應 `car`／`heavy_vehicle`／`articulated_vehicle`（`docs/ankeng-vehicle-classes.md:3` 的對應）。
  - 同車種內的型號用 `library/data/composition.js` 的 `COMPOSITION` 表，以有種子的亂數抽取（`composition.js:78` 起）。
  - 注意：該表多為**登記數**換算的比例，部分是 `assumed`（例如 `SUV_OF_NON_TAXI_CARS = 0.45`，`composition.js:14`）。登記比例不等於國道上的流量比例，結果要標明這是假設。
- **進入微觀時的狀態**：速度取巨觀交界胞的 v ＝ q/k，再受微觀安全插入規則限制。插入位置沿用現有入口規則。微觀拒收時，Σ ＝ 0，車留在巨觀，形成正確的回堵。
- **小數殘量**：交界的 N 是實數；只有整數部分變成車輛，小數殘量留在巨觀帳上。

### 6.4 守恆檢查

把現有斷言（`exploration-corridor.mjs:268-270`）擴充為兩本帳，每步、每車種各檢查一次：

1. **整數帳（旅次）**：請求 ＝ 完成 ＋ 中觀（待進、在段）＋ 微觀（在場、待進）＋ 交接中 ＋ **巨觀已收、尚未交出的旅次數**。
2. **實數帳（車量）**：每個巨觀區域，Σ 胞內車量 ＝ N_入口 − N_出口，誤差 ≤ 1e−9 輛 [假設的浮點容差]。
3. **兩帳對應**：巨觀已收、尚未交出的旅次數 ＝ floor(N_入口) − floor(N_出口)，且兩邊都以整數 N 判定跨越。

違反任一條就立即報錯，不自動修正（沿用調查簡報「不可照抄：車輛憑空消失」）。

### 6.5 `HybridCorridorWorld` 合約

新中觀 `MesoLtmNetwork` 必須保留 `MesoNetwork` 的外部行為：
- `step({ arrivals, outlet_capacity, closed_sections })` 回傳 `departures`、`transfers`、`observation`。
- `observe()` 的 `entry_slots` 改成 `max(0, N_max − n_veh − n_space − 待進)`。空位仍在回傳途中時，上游看不到它。
- `appendPath`（延伸）、`checkpoint()`、`fromCheckpoint({ migrated })` 都要有。

**檢查點 `version: 2`**：每段加 `holes: [arrival_tick…]`、`last_exit_tick`、`last_entry_tick`、`blocked_since`（容量驟降用），以及 `fd_sha256`（`SectionFD` 正規化後的雜湊，含 `source`；段描述只放純量，計畫 R12）。v1 檢查點改由 `MesoNetwork` 讀，不轉換。續跑仍要逐位元一致（E-M3 的必要條件）。

**窗口移動**（`repartitionWindow`）時 holes 的處理：
- **中觀 → 微觀**：段內的 hole 代表「下游車已離開、空間還沒傳到上游」。重建微觀姿態時，把 hole 換成前後車的間距。做法是依 hole 的剩餘回傳時間，把它上游的車放在較後的位置。換算規則要在 M1 寫成測試：重建後的段內車數加 hole 數不超過 N_max。
- **微觀 → 中觀**：微觀段內的空檔不轉成 hole。所有車以剩餘里程換算 `ready_tick`，沿用現規則（`exploration-window.mjs:134-138`），並在事件裡標記 `holes_reset: true`。這會讓回堵消散略早；E-M3 要量這項誤差。
- 若重建會讓車身重疊，就保留原窗口並之後重試（沿用現規則）。

### 6.6 與 AV 介面的關係（AV 設計 §7、P2、P8）

- 自車所在區永遠是微觀，觀測半徑不得伸進中觀或巨觀（AV 設計 §7.1 的觀測完整性規則不變）。
- 窗口兩側先接中觀 LTM 段；更遠處接巨觀 CTM。中觀與巨觀的交界隨窗口移動而移動：窗口往前時，前方巨觀胞的累積車數轉成中觀段的車（§6.3 的離散化），後方中觀段轉回巨觀胞（車數加入胞的車量，旅次 ID 依 FIFO 存進交界的佇列）。
- **區塊卸載（P2，Q3「不設上限」）**：自車後方的巨觀胞若已沒有回堵影響（下游供給 ≥ 上游需求，且累積到一定時間），就把胞的狀態壓成「出口累積曲線」後卸載，只保留守恆帳。判定條件在 H1 寫成測試；卸載前後下游的流量序列要逐位元一致。
- 對應 AV 設計 P8：「CTM 與微觀交接處的守恆零違反」由 §6.4 的檢查保證。

### 6.7 決定性與種子

- 中觀 LTM 與 CTM 本身是決定性的。隨機只來自需求生成（旅次到達時刻、車種、型號）和微觀。
- 每個隨機來源用獨立的有種子亂數流，由「世界種子 ＋ 來源名稱」雜湊產生，順序固定。
- 事件處理順序固定：每步先出口、再入口（Ni 等人 Algorithm 1）；同時刻的事件依段的拓撲順序，再依匯流的輪流授權（round-robin），同一段內依 FIFO（計畫 Global Constraints；見決定紀錄 2026-11-26）。
- 浮點：CTM 的累積車數用 float64，固定的加總順序；整數跨越判定用 `Math.floor`，不用容差比較。
- 對照組：LIFT 由外部設定 numpy 種子（§8.6）；SUMO 用 `--seed`。結果記錄 `junction-result-v1` 的 `seed`、`parameter_sha256`、`source_sha256`（實驗地基 §5.1–5.2）。

## 7. 資料與 FD 擬合

### 7.1 現有資料能做什麼、不能做什麼

| 用途 | 現有 7 天晨峰窗 | 原因 |
| --- | --- | --- |
| 擬合每段 FD | **不能** | 各站只有單一路況（§3.4） |
| 估容量驟降 | **不能** | 匯流段沒有崩潰起點 |
| 中觀與巨觀的擁擠狀態比較 | 可以，僅作開發 | 這些日子都已在模型開發中看過 |
| 留出驗證 | **不能當新模型的留出日** | 同上。4/28 對微觀是保留日，但對新模型的開發者並不盲 |

### 7.2 新資料（M0 交付）

1. **走廊**：國 3 南向 24K–45K（新店到土城），含所有主線、入口、出口測站（§3.4 清單）。走廊選擇見 Q1。
2. **日期**：只選 2025-06-01 之後的日子，才能用 LiveEvents 排除封道。
3. **日型**：v1 只取非假日的星期一到五（Q4）。國定假日與連假前後排除，名單來源要另找 [unavailable]。
4. **全日**：00:00–23:59 全部分鐘，涵蓋自由流、崩潰、消散三段。
5. **排除規則**（事前寫定，存進 `study.json`）：
   - LiveEvents 在走廊里程範圍內有 `BlockedLanes > 0` 的施工或事故事件，該日整天排除，或只排除事件前後各一段時間（時長待定 [假設]）。
   - 天候事件同樣處理。
   - 任一主線測站缺測超過一定比例的日子排除（門檻參考 LN-CTM 的 80% 健康度，§4.8）。
6. **旅行時間**：同日的 M04A，取走廊內門架對。
7. **儲存**：只保留節錄（選中測站）與 `sources.json`（原檔網址與兩種 SHA-256），放在 `.junction-env/data/` 下，不進 git。

### 7.3 每段 FD 的擬合方法

依 Muralidharan 等人 2009（§4.8），改成適用 VD 一分鐘分車道資料：

1. **分段**：每段最多一個入口、一個出口、一個主線測站（LN-CTM 規則）。車道數依 VD 清冊與 OSM 核對，對不上的地方標記。
2. **密度來源**：
   - 線圈站：k ＝ 占有率 ／（平均有效車長 ＋ 偵測區長）。有效車長依 S／L／T 組成，並列出假設。
   - `-RS` 站：k ＝ q ／ v（空間平均速度近似），標記為近似。
   - 兩種算法在同一個線圈站上並列，量兩者差異。
3. **單位**：每車道每小時，用 PCE 加權；PCE 的來源見 §5.3。
4. **自由流支**：對速度高於門檻的點做最小平方，得 v_f。門檻 [假設]：取該站速度分布的高分位，不沿用 55 mph（那是 I-210 的設定）。
5. **容量**：
   - C_max：訓練日的最大一分鐘流量，加上分位數版本（例如 99 分位），兩者都報。
   - 若開 C-b：C_drop 取 FHWA 定義的排隊消散流量，也就是瓶頸下游、上游有排隊持續 ≥ 15 分鐘時的平均流量（FHWA Vol. III §5）。
6. **擁擠支**：每 10 點一箱，箱流量取 Q3 ＋ 1.5 IQR 以內的最大值，再做受限最小平方，必須通過 (k_c, C)（LN-CTM 式 7）。
7. **梯形選項**：若擁擠支與自由流支在 C 附近有一段近乎水平的區間，改用梯形，以 AIC 或留出誤差選形狀。
8. **離群值**：除了箱內的 IQR 規則，速度 0 而流量大於 0、或占有率超過 100% 的分鐘直接剔除；保留剔除清單。
9. **沒有擁擠的段**：v_f 與 C 可估，w 與 k_j 估不出來，沿用相鄰段的值並標記 `borrowed`。
10. 每段輸出 `SectionFD` 與 `source`（日期清單、方法版本、雜湊）。

### 7.4 訓練、留出、場址

- **依日切分**：符合 §7.2 的日子依事前寫定、有種子的抽樣分成訓練與留出（比例待定 [假設]）。留出名單的雜湊先寫進 repo，開發期間不讀留出日的評分。
- **依場址切分**（盡量）：
  - 走廊內：留出一個子段（例如中和交流道附近）的 FD 不擬合，改用相鄰段的值，測可移轉性。
  - 走廊外：國 1 五股（`research/fixtures/wugu-vd/`，2026-05-06、05-13，各兩個時窗）只當額外場址的試驗；兩日間有匝道拓寬（`docs/wugu-vd-study.md`），不能混成訓練資料。
- **檢定力說明**：CTM 與中觀 LTM 是決定性的，同一天只有一個結果，所以不顯示 CI。日間比較以逐日配對差值呈現。若留出只有 N 天，逐日配對的 t 區間自由度是 N − 1；N 很小時區間會很寬。報告要寫出 N 與區間寬度，不得把少數幾天的勝出寫成顯著。

## 8. 驗證規程

### 8.1 指標

| 指標 | 定義 | 資料 |
| --- | --- | --- |
| 流量 | 每站每分鐘與每 5 分鐘的車數；WAPE ＝ Σ\|模擬−實測\| ／ Σ實測；GEH 換算成小時流量 | VD |
| 速度 | 每站流量加權速度的 MAE（km/h） | VD |
| 密度或占有率 | 胞或路段平均密度對 VD 推算密度的 MAE；占有率只在線圈站比 | VD（§7.3 第 2 點） |
| 旅行時間 | 門架對每 5 分鐘的中位旅行時間；FHWA 2019 準則 I–IV | M04A |
| 隊列範圍 | 速度 < 門檻的最上游測站位置的時間序列（門檻沿用 40 km/h 診斷值，`docs/freeway-vd-study.md`） | VD |
| 瓶頸啟動時刻 | 瓶頸站速度首次連續 ≥ 2 分鐘低於門檻的時刻（沿用 `study.json` 的 `min_consecutive_minutes: 2`）；另量消散時刻 | VD |
| 守恆 | §6.4 三條，違反次數 | 模擬 |

### 8.2 對照組

| 組別 | E-M1 論文案例 | E-M2 LIFT 樣本 | E-M3 −6.6% | E-M4 中觀現地 | E-C2 巨觀現地 |
| --- | :---: | :---: | :---: | :---: | :---: |
| 我們的舊中觀 `MesoNetwork` | ✓ | ✓ | ✓ | ✓ | — |
| 我們的新中觀 LTM | ✓ | ✓ | ✓ | ✓ | ✓（中觀層） |
| 我們的 CTM | ✓（案例 2） | — | — | — | ✓ |
| 我們的全微觀 | ✓ | — | ✓ | （G4 前僅診斷） | （同左） |
| LIFT（Python，參照實作） | 案例 1 ✓；案例 2 未驗證 | ✓ | 未驗證 | 未驗證 | — |
| SUMO MESO（Eissfeldt） | ✓ | 生成 | ✓ | ✓ | ✓ |
| SUMO meso-LTM | ✓ | 生成 | ✓ | ✓ | ✓ |
| SUMO micro | ✓（只案例 1） | 生成 | — | ✓ | ✓ |
| OTM CTM（BSD-3，選用） | — | — | — | — | ✓ |

- 「生成」：情境由比較器轉成 SUMO 檔。
- **LIFT 的表達能力**：公開的 LIFT 是號誌都市路網的程式，樣本全為單車道（`config.py` 的 `LANE_NUM` 全為 1）。無號誌的車道縮減（案例 2）、封道（E-M3，入口供給在一段時間為 0）、安坑匯流（E-M4）能否只靠 `config.py` 覆寫表達，**尚未驗證**；M0 的 harness 要先證明，做不到就在報告中寫明缺席原因，不修改 LIFT 程式。
- **需求的流向**：LIFT 在內部用 `np.random.exponential` 產生進入時刻。為了「同一批需求」，harness 設種子後把 LIFT 實際產生的進入清單匯出，交給其他引擎；不反向注入，因為那需要改 LIFT 程式。論文案例 1 例外：它有固定的 `corridor.rou.xml`，LIFT 那一側改用同一份到達時刻時，也必須只靠覆寫完成，否則該格標為未驗證。
- **相同條件**：同一份需求、同一組 FD 或同一組校準預算、同一量測定義。校準預算是指每個模型可調的參數數目與評估次數上限，事前寫定。

### 8.3 統計

- 決定性模型（新舊中觀、CTM、LIFT 在需求固定時、`sigma=0` 的 SUMO）：每個情境 n ＝ 1，不顯示 CI。要報「重現檢查」：同設定重跑一次，雜湊相同。
- 有隨機性的組（隨機需求、微觀、SUMO micro）：多種子。種子數依 FHWA 的 N_min 公式從 4 個初始種子估，下限 5% 容許誤差。各組用**同一批種子產生的同一批需求**，配對比較，報 t 分布 95% CI（實驗地基 §5.6）。
- 跨日：逐日配對（§7.4）。
- 所有結果寫成 `junction-result-v1`，`validity.level` 預設 `unvalidated`；只有通過 §8.4 的留出準則，才可標 `indicative`。

### 8.4 通過條件（全部是**目標**）

| # | 目標 | 依據 |
| --- | --- | --- |
| V1 | 新中觀與 LIFT 在純 LWR 案例（E-M1、E-M2，關掉驟降與多車種）的 5 分鐘路段密度：MAE ≤ 10% 的 k_j，起始與消散時刻差 ≤ 1 個聚合區間 | 提案，無文獻依據；兩者理論相同，只容許離散化差異 |
| V2 | 新中觀在 E-M1 案例 1 對 SUMO micro 的密度 MAE ≤ 舊中觀與 SUMO MESO 的值 | 論文的定性結論改成數值 |
| V3 | E-M3：封道案例的混合平均旅行時間誤差 ≤ 5%（對全微觀） | AV 設計 T2（`2026-11-24-av-evaluation-port-design.md:466`） |
| V4 | 中觀現地（G17）：留出日的流量 WAPE 與旅行時間誤差 ≤ SUMO MESO 與 SUMO meso-LTM（同資料、同校準預算） | G17 完成條件（`docs/realism-goals.md` G17 列） |
| V5 | 巨觀現地（G18）：留出日每站每 5 分鐘流量 WAPE ≤ 15%、速度 MAE ≤ 5 km/h | 專案門檻（`docs/engine-field-validation-results.md:419`） |
| V6 | 巨觀現地：GEH < 5 的站時 > 85%；M04A 旅行時間符合 FHWA 2019 準則 I–IV | FHWA（§4.10） |
| V7 | 巨觀現地：瓶頸位置與實測同一子段；啟動與消散時刻差 ≤ 10 分鐘 | 提案，無文獻依據 |
| V8 | 交接：同質路段、需求為 0.9 C 時，交界處零隊列（任何胞的密度都不超過 k_c）；需求為 1.1 C 時，回堵波穿過交界的波速與 w 的差 ≤ 10% | 提案；條件取自 §6.2 |
| V9 | 守恆：所有實驗零違反 | 反目標 |

V1 與「現地」衝突時以現地為準：開啟容量驟降或多車種後，新中觀刻意偏離 LIFT，報告要寫出偏離的方向與量，並由 V4–V7 的留出結果決定保留與否。

### 8.5 實驗

| ID | 內容 | 證明什麼 |
| --- | --- | --- |
| **E-M1** 論文案例重現 | 用 SUMO_MESO_CASES 的案例 1、2，原參數（§4.4），跑全部對照組（§8.2）；同時畫出論文的圖型與數值誤差 | 我們的舊中觀是否有同樣缺陷；新中觀是否與 LIFT 相符（V1、V2）；SUMO meso-LTM 是否等於論文的 LIFT（未驗證的事實，在這裡驗證） |
| **E-M2** LIFT 2×4 樣本 | LIFT 自帶的 2×4 號誌格網，5 個種子，由比較器轉給各組 | 轉向不平衡下的回堵（Gayah & Daganzo 的論點），以及都市節點模型 |
| **E-M3** −6.6% 消融 | 2×2×2 因子：空位回傳（開／關）× 封道（有／無）× 名義速度（13 m/s／依微觀量測）；固定需求與種子 47 | 回傳空位能解釋多少封道增量（§3.3 的假設）；其餘偏差是否來自自由流速度；是否達到 V3 |
| **E-M4** 中觀現地（G17） | 安坑走廊，新資料（§7.2）；中觀單獨跑，入口用 VD 流量、出口用下游供給；與 SUMO 兩種 meso、LIFT（若可表達）比；另加一臂：中觀的容量驟降（τ_d > τf）開與關 | V4；中觀是否需要容量驟降 |
| **E-C1** CTM 合成 | 黎曼問題的解析解：震波速度、扇形波；匯流與分流節點的守恆與 FIFO | CTM 與節點模型實作正確 |
| **E-C2** CTM 現地（G18） | 同走廊，FD 由訓練日擬合，留出日評分 | V5、V6、V7 |
| **E-C3** 容量驟降 | C-a 與 C-b 在同一批留出日比較隊列範圍與消散時刻 | 是否需要 C-b（Q2） |
| **E-H1** 交接一致性 | 同質路段 巨觀│中觀│微觀│中觀│巨觀，FD 用微觀湧現的值；需求 0.9 C 與 1.1 C；窗口移動與檢查點續跑 | V8、V9；逐位元續跑 |
| **E-H2** 現地混合 | 安坑全走廊：巨觀＋中觀＋微觀窗口 | G4 通過後才跑；在那之前只作診斷 |
| **E-X1** 機車多車種 | 都市或快速公路的中觀，蠕行與鑽行兩種做法比較 | 依 Q3 的資料決定 |
| **E-X2** 轉向不平衡 | 都市節點加轉向專用儲存（類似 LIFT 的直行與轉向不同飽和流率，`config.py:8-9`） | 都市壅塞的主因能否重現 |
| **E-P1** 效能 | §9 | 量測，不是主張 |

**論文之外的五項改進，對應的實驗與通過條件**：

| 改進 | 實驗 | 通過條件（目標） |
| --- | --- | --- |
| 以現地 VD 校準，留出日期驗證 | E-M4、E-C2 | V4、V5、V6 |
| 多車種，含台灣機車 | E-X1（國道的 S／L／T 在 E-M4、E-C2 內） | E-X1 的留出誤差低於單車種基準；資料依 Q3 |
| 容量驟降 | E-M4 的開關臂、E-C3 | 開啟後留出日的隊列範圍與消散時刻誤差下降，流量 WAPE 不變差 |
| 都市轉向不平衡回堵 | E-M2、E-X2 | 對 SUMO micro 的路段密度 MAE 不大於 LIFT |
| 數值誤差取代只有圖 | E-M1、E-M2 | 每組都報 MAE、WAPE、起始與消散時刻差（V1、V2） |

### 8.6 比較器與 LIFT 接法

**共用情境描述** `junction-meso-case-v1`（JSON）：
- 路段：ID、長度、車道數、上下游、`SectionFD`。
- 節點：類型（匯流、分流、號誌）、轉向比例或路線。
- 號誌：週期、綠燈、時差。
- 需求：逐車清單（到達時刻、路線、車種），或分時段流量加種子。
- 量測：各路段的聚合區間、門架對、虛擬測站。

**轉接器**：
- 我們的三種引擎：直接讀。
- SUMO：
  - 論文案例直接用 `96a9a2a` 的原檔；
  - 其他案例生成 `net.xml`、`rou.xml`、`sumocfg`，跑 `--mesosim`、`--mesosim --meso-ltm`、micro 三組；
  - 讀 `edgeData` 輸出。
- LIFT：把情境寫成 `config.py` 的覆寫值（路段、路徑、號誌、需求），由 harness 載入 `config` 模組、套用覆寫、設 numpy 種子後執行。harness 是我們自己的程式，協調者已在 scratchpad 寫了可跑的原型；正式版放進 repo 的 `research/meso-compare/lift_harness.py`，抓取腳本放 `research/meso-compare/fetch-references.sh`（位置待 Q6 決定）。
  - **授權**：LIFT 與 SUMO_MESO_CASES 都沒有 LICENSE 檔，依預設保留所有權利。**不把它們的程式或檔案複製進 repo。**
  - 抓取腳本固定 commit（LIFT `da089eb`、SUMO_MESO_CASES `96a9a2a`），放到 git 忽略的 `.junction-env/ext/`（`git check-ignore` 確認由 `.gitignore:7` 的 `/.junction-*/` 涵蓋）。
  - 對照測試找不到 checkout 時跳過，並印出「LIFT checkout missing: run <fetch script>」。
  - 用 `python3 -I`、從空的工作目錄執行（環境規則：外部程式碼放獨立目錄，以參數傳路徑）。
  - 是否向作者請求授權，見 Q5。

**共同輸出**（同一時間網格，預設 60 s，再聚合成 300 s）：路段密度、路段流出量、路徑旅行時間（從請求出發起算，含進入前的等候，與 LIFT 的定義一致）、每段回堵的起始與消散時刻、守恆違反數。全部寫成 `junction-result-v1`。

## 9. 效能（量測目標，不是主張）

| # | 量測 | 目標 | 依據 |
| --- | --- | --- | --- |
| P-1 | 每牆鐘秒的 veh-km，分層量（CTM、中觀 LTM、微觀）；單執行緒，本機 32 核 Linux | **不先設絕對值**；只要求 CTM ≥ 中觀 LTM ≥ 微觀 | 本機沒有任何巨觀量測 |
| P-2 | 混合模式含自車的實時倍率 | 以 CTM 取代遠端中觀後，不低於 AV 設計 T1 的 50 倍 | AV 設計 §7.3 T1 |
| P-3 | 100 km 與 200 km 走廊的峰值 RSS，以及 RSS 隨里程的斜率 | 卸載啟用後斜率為零 | AV 設計 T5 |
| P-4 | 每公里狀態大小（bytes/km）：CTM 胞數 × 車種數 × float64，加上交界的旅次佇列 | 量測後定 | [derived] 公式 |
| P-5 | 舊中觀換新中觀的每步成本比（holes 帶來的額外負擔） | 量測後定 | — |

現有唯一的效能數字是微觀核心：12 條走廊、912 輛時每步 p95 1.18 ms（`2026-11-24-av-evaluation-port-design.md:98`）。這不能外推到巨觀。

## 10. 分階段路線圖

大小沿用 AV 設計的刻度：XS 幾天內、S 約 1–2 週、M 約 2–4 週、L 約 1–2 個月。M 以上的時間是 Claude 的粗估，沒有量測依據。

| 階段 | 內容 | 大小 | 依賴 | 證明什麼 | 完成條件 |
| --- | --- | --- | --- | --- | --- |
| **Q0 核准** | 核准本文；回答 Q1–Q7；更新 G17、G18 狀態與 `COORDINATION.md` | XS | 使用者 | — | 問題都有答案 |
| **M0 比較器與資料** | `junction-meso-case-v1`；SUMO 三組與 LIFT 轉接器；抓取腳本；E-M1、E-M2 跑**舊**中觀當基準；VD 全日、LiveEvents、M04A 下載與節錄工具；第一批日子與排除清單、留出名單雜湊 | M | Q1、Q4、Q5、Q6 | 舊中觀的缺陷有數值；資料足以擬合 FD | E-M1、E-M2 基準報告；資料清單與雜湊入庫 |
| **M1 新中觀 LTM** | `MesoLtmNetwork`（§5.1 M-b）、檢查點 v2、`repartitionWindow` 的 hole 規則；E-M1、E-M2、E-M3 | M | M0 | V1、V2、V3；續跑逐位元一致 | 三項判定寫入結果 |
| **M2 中觀現地（G17）** | E-M4；校準預算事前寫定 | M | M0 資料、M1 | V4 | 留出結果發布，不論通過與否 |
| **C1 CTM 核心** | 胞、需求／供給、Tampère 類節點、`SectionFD`、FD 擬合流程（§7.3）；E-C1 | M | M0 | 實作對解析解正確 | E-C1 全通過 |
| **C2 巨觀現地（G18）** | E-C2、E-C3；決定是否開 C-b | M–L | C1、M0 資料 | V5、V6、V7 | 留出結果發布 |
| **H1 多解析度交接** | §6 的累積車數交接、離散化、守恆兩本帳、AV 窗口接 CTM、區塊卸載；E-H1；E-P1 | L | M1、C1；AV P2 的自車直通與開放時長 | V8、V9；P-1 到 P-4 量完 | 交界零假隊列，續跑一致 |
| **H2 現地混合** | E-H2 | M | **G4**（微觀容量缺口）、H1、C2 | 現地條件下的交接 | 結果發布；在此之前不寫「微觀／中觀／巨觀」 |
| **X1 機車多車種** | E-X1 | L | Q3 的資料、M1 | 台灣混合車流的中觀 | 留出結果 |
| **X2 都市轉向** | E-X2 | M | M1 | 轉向不平衡回堵 | 與 LIFT 及 SUMO micro 對照 |
| **AV P8 掛接** | 高速公路族群接 CTM | S | H1、G12 | AV 設計 P8 | P8 完成條件 |

依賴說明：
- **G12**（高速公路與交流道）只影響 H2 與 P8 的微觀窗口幾何。純巨觀與純中觀的現地驗證只需要 VD 清冊與路段長度，不必等 G12。
- **G4** 是 H2 的前提（§6.1）。
- **AV P2 卸載**是 H1 的長距離部分；H1 的同質路段測試不需要它。

## 11. 風險

- **資料**：2025-06-01 之後的日子若封道頻繁，可用的日子可能不夠；國定假日名單沒有現成來源 [unavailable]。
- **密度換算**：`-RS` 站的占有率意義不明，可能使擁擠支偏差（§7.3）。
- **擬合的 w 不穩**：LN-CTM 的作者也指出容量與擁擠參數的日間變異很大（§4.8）；決定性模型配上單一 FD，可能無法同時符合多天。必要時改成每日一組 FD，或把 FD 的不確定性傳播成多組模擬（屆時才有 CI）。
- **SUMO meso-LTM 與論文不一致**：若 E-M1 顯示兩者不同，對照表要分開列，不能把 SUMO 的結果當成 LIFT。
- **LIFT 授權**：作者不回覆時，只能在本機當對照，不能重新發布任何輸出以外的東西。
- **檢查點相容性**：v2 會改變混合世界的輸出雜湊；既有存檔要繼續可讀（Q7）。
- **所有權**：`research/**` 歸 Codex；未協調就動工會衝突（Q6）。

## 12. 待使用者決定的問題

只列會改變要建什麼的問題。

- **Q1 第一條走廊**：建議國 3 南向 24K–45K（新店到土城，含安坑），因為已有讀取工具、SUMO 對照與 4/28 全國原檔。另一選項是國 1 五股一帶，但那裡有 2026-05 的匝道拓寬，會把日子切成兩段（`docs/wugu-vd-study.md`）。
- **Q2 容量驟降在 v1 是否必需**：建議 v1 先做 C-a，留 C-b 的掛點，由 E-C3 的留出結果決定是否開啟。若您要 v1 就含驟降，C2 會大一級（M → L），而且資料要特別挑有崩潰起點的日子。
- **Q3 機車多車種的驗證資料**：國道禁行一般機車。可選：
  - (a) AMIT 空拍軌跡（`.junction-env/data/amit-si-4.3`，路口範圍），從軌跡算各車種的 Edie 密度與流量；
  - (b) 快速公路或市區的 VD。是否有分機車的計數，目前**未查證**；
  - (c) 延後 X1。
  建議 (a) 先做，(b) 查證後再決定。
- **Q4 v1 的時段**：只驗晨峰，或全日（含離峰與夜間）？全日需要的資料量與 FD 擬合範圍較大，但才看得到崩潰與消散。建議全日擬合、晨峰與昏峰分開評分。
- **Q5 LIFT 授權**：要不要請作者加上授權（例如 MIT 或 BSD）？在那之前，依 §8.6 只在本機抓取並跳過缺檔的測試。
- **Q6 程式所有權**：中觀、巨觀與比較器都在 `research/`，目前 `COORDINATION.md` 列為 Codex 負責。要由 Codex 實作、由 Claude 實作並更新協調檔，還是拆分（例如比較器與資料工具給 Claude，引擎給 Codex）？
- **Q7 新中觀是否取代預設**：M1 完成後，`HybridCorridorWorld` 預設改用新中觀（舊輸出雜湊會變，舊存檔仍可讀），或兩者並存、以選項切換？建議並存到 M2 通過，再改預設。

## 參考文獻（依讀到的程度）

**全文或原始碼**
- Ni, Akopian, Kouvelas, Makridis (2026). Revisiting mesoscopic traffic flow simulation in SUMO. arXiv 2606.09282v2. https://arxiv.org/abs/2606.09282
- LIFT 原始碼 `da089eb`：https://github.com/YCNi/LIFT；SUMO_MESO_CASES `96a9a2a`：https://github.com/YCNi/SUMO_MESO_CASES
- Ni, Kouvelas, Makridis (2024). STRC 預印本。https://strc.ch/2024/Ni_EtAl.pdf
- Daganzo (1994). CTM. https://doi.org/10.1016/0191-2615(94)90002-7
- Corthout (2012). KU Leuven 博士論文附錄 A（LTM）。https://lirias.kuleuven.be/retrieve/183854
- Muralidharan, Dervisoglu, Horowitz (2009). LN-CTM. https://doi.org/10.1109/ACC.2009.5160597
- Li & Zhang (2011). https://doi.org/10.3141/2260-06
- FHWA TAT Vol. III (2004) §5：https://ops.fhwa.dot.gov/trafficanalysistools/tat_vol3/sect5.htm；FHWA-HOP-18-036 第 5、6 章：https://ops.fhwa.dot.gov/publications/fhwahop18036/chapter5.htm、https://ops.fhwa.dot.gov/publications/fhwahop18036/chapter6.htm
- SUMO Meso 文件：https://sumo.dlr.de/docs/Simulation/Meso.html
- METANET 方程式整理：https://arxiv.org/html/2503.17680v1

**摘要或二手**
- Tampère et al. (2011) https://doi.org/10.1016/j.trb.2010.06.004
- Lebacque (1996) https://trid.trb.org/view/481282
- Srivastava & Geroliminis (2013) https://doi.org/10.1016/j.trc.2013.02.006
- Kontorinaki et al. (2017) https://doi.org/10.1016/j.trb.2017.10.014
- Han et al. (2025) https://doi.org/10.1016/j.trb.2025.103218
- Yuan, Knoop, Hoogendoorn (2015) https://doi.org/10.3141/2491-08
- Spiliopoulou et al. (2014) https://doi.org/10.1016/j.trc.2014.01.009
- Bourrel & Lesort (2003) https://doi.org/10.3141/1852-24
- Leclercq (2007) https://doi.org/10.1016/j.trb.2006.11.004
- Agarwal, Lämmel, Nagel (2018) https://doi.org/10.1080/23249935.2017.1364802
- Agarwal et al. (2015) https://doi.org/10.1016/j.procs.2015.05.173
- Knoop et al. (2023) https://arxiv.org/abs/2310.20020
- Maiti & Chilukuri (2024) https://arxiv.org/abs/2408.02353
- OTM https://arxiv.org/abs/1908.04009
- Aimsun meso https://docs.aimsun.com/next/latest/UsersManual/MesoTrafficModelling.html

**只核對書目**
- Daganzo (1995) https://doi.org/10.1016/0191-2615(94)00022-R
- Lighthill & Whitham (1955) https://doi.org/10.1098/rspa.1955.0089；Richards (1956) https://doi.org/10.1287/opre.4.1.42；Newell (1993) https://doi.org/10.1016/0191-2615(93)90038-C
- Ni, Kouvelas, Makridis (2026) SIMPAT https://doi.org/10.1016/j.simpat.2026.103252
- Eissfeldt (2004) https://kups.ub.uni-koeln.de/1274/
- Flötteröd & Rohde (2011) https://doi.org/10.1016/j.trb.2011.04.001；Smits et al. (2015) https://doi.org/10.1016/j.trb.2015.01.002
- Charypar, Axhausen, Nagel (2007) https://doi.org/10.3141/2003-05
- Jayakrishnan et al. (1994) https://doi.org/10.1016/0968-090X(94)90005-1；Milkovits et al. (2010) https://doi.org/10.1109/SIMUL.2010.28；Mahut & Florian (2010) https://doi.org/10.1007/978-1-4419-6142-6_9；de Souza et al. (2025) https://doi.org/10.1016/j.simpat.2025.103088
- Gayah & Daganzo (2011) https://doi.org/10.3141/2249-03
- Zhang (1999) https://doi.org/10.1016/S0191-2615(98)00022-8
- Kotsialos et al. (2002) https://doi.org/10.1109/TITS.2002.806804；Mohammadian et al. (2021) https://doi.org/10.1016/j.trb.2021.03.007
- Logghe & Immers (2008) https://doi.org/10.1016/j.trb.2007.11.001；van Wageningen-Kessels et al. (2013) https://doi.org/10.1080/18128602.2011.596289、(2015) https://doi.org/10.1007/s13676-014-0045-5
- Nair, Mahmassani, Miller-Hooks (2011) https://doi.org/10.1016/j.trb.2011.05.009；Fan & Work (2015) https://doi.org/10.1137/140977977；Gashaw, Goatin, Härri (2018) https://doi.org/10.1016/j.trc.2018.02.004
- Cassidy (1998) https://doi.org/10.1016/S0191-2615(97)00012-X；Knoop & Daamen (2016) https://doi.org/10.1080/21680566.2016.1256239
- Mammar et al. (2006) https://doi.org/10.3182/20060829-3-NL-2908.00108；Burghout et al. (2006) https://doi.org/10.1109/ITSC.2006.1707369；Joueiai et al. (2015) https://doi.org/10.3141/2491-11

## 決定紀錄（2026-11-24，Claude 依使用者「全部列為目標並執行」的指示代為決定；使用者可推翻）

- **Q1 第一條走廊：** 安坑（repo 已有幾何、VD 與 SUMO 對照工具）。
- **Q2 容量驟降：** v1 做成可切換，預設關閉；留出日資料顯示需要時才開（與本文建議相同）。
- **Q3 機車資料：** 延到 X1 再定；M0–C2 只用 VD 的車種分類計數。
- **Q4 驗證範圍：** 全日。M0 先下載 2025-06 之後的全日 VD、LiveEvents 與 M04A，並事先把留出日登錄雜湊。
- **Q5 LIFT 授權：** 不代為聯絡作者，留給使用者決定；在那之前依本文只在本機對照、不併入 repo。
- **Q6 `research/**` 所有權：** Claude 延續 G1、G14 的暫管，負責 G17、G18 的核心改動，記入 `COORDINATION.md`。
- **Q7 預設模型：** 新中觀通過 M2 的現地門檻前，舊 FIFO 仍是預設；通過後才切換，並在文件與變更紀錄寫明。
- **2026-11-26 縮小規模（使用者決定「高公局資料庫縮小規模實驗」）：** 資料庫要求重複擷取間隔大於 40 秒，全日 60 天批次約需 82 天，因此 Q4 的全日改為事先定好的時窗 06:00–11:30（由安坑 2025-04-28 推得，只用 04-28 也得到同一時窗），VD 每分鐘、LiveEvents 與 M04A 每 5 分鐘；配額改為訓練 20、留出 10 個納入日，請求上限 14,751（41 秒間隔下 7 天）。排除規則與充足度目標不變，達不到時照實寫明。登錄改為 rules v2，切分雜湊不變（`docs/meso-data.md`）。M0 讀過三個 G15 留出日：安坑 2025-05-05、05-12、05-19，派工時誤稱為池外日。05-12 用在時窗推導；三天都用在 R11 清冊比對，也都用在 11 個不壅塞主線站的清單。見 car-parity 規格 Q17 與 `docs/meso-data.md` §3、§4、§6。
- **2026-11-26 中觀 LTM 規格對齊（Tasks 11+12 複審裁定）：** §6.7 同時刻的順序改為「段的拓撲順序 → 匯流輪流授權 → FIFO」，與計畫的全域限制一致（原文為「再依車輛 ID 排序」）；§6.5 檢查點改帶 `fd_sha256` 而不是 `fd` 物件，因為 `restoreMesoForWindow` 以 `===` 比較段描述的鍵（計畫 R12、F3），並補上 `last_entry_tick`。
