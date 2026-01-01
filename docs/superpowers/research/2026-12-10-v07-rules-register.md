# v0.7 規則與常數登記（2026-12-10 檔名，2026-12-08 寫成）

對應計畫：`docs/superpowers/plans/2026-12-10-v07-pedestrian-rider-crash.md` 的任務 1（規則、常數與出處登記，含 G16 文獻）。這份只寫文件，沒有改程式、沒有建置、沒有跑任何模擬，也沒有讀任何資料集或留出的內容（`research/fixtures/` 只看過目錄名稱，沒有開啟任何檔）。

**文獻來源與逐項數字**在姊妹檔 `docs/superpowers/research/2026-12-10-v07-g16-sources.md`（來源清單、URL、取得日期、頁與表、讀不到的來源）。本檔引用其編號：`S-xx` 是來源，`V-xx` 是讀到的數字，`U-xx` 是讀不到的來源。

檔案行號在本分支 `v07-t1`（從 `v07` 開，25bc6be）上讀過。計畫引用的行號與本分支不同之處列在第 7 節。

依據：
- 計畫的 Global Constraints、「常數登記」、「規則登記預告」、「控制者決定」D1 到 D12、任務 0 到 13；
- 格式沿用 `docs/superpowers/research/2026-12-09-v06-rules-register.md`。

## 0. 怎麼讀

**狀態欄用的詞：**

| 狀態 | 意思 |
| --- | --- |
| 未簽核，最簡形式 | 沒有已簽核的規則涵蓋。靠控制者決定 C1（沿用 v0.6）才能做：最簡單的一版，預設關，常數取文獻值、repo 既有值或標 **[assumption]**，不擬合，日後歸 G27 的某個 D 項 |
| 缺陷修正 | 修正已記錄的缺陷；預設關 |
| 物理輸出 | 物理模型的輸出，不是駕駛行為 |
| 文件／驗證／流程／介面層 | 不改核心行為 |

**常數規則（計畫 Global Constraints「G27 簽核前不擬合；規則先於擬合」）：** 每個數字都有一格出處，**類型欄只能是下列之一**：

| 類型 | 意思 |
| --- | --- |
| 文獻 | 免費文獻的值，附編號（S、V）與頁或表；**只有本機讀過原文的才算**（WebFetch 摘要與二手轉述要在備註說明，不單獨當根據） |
| repo | 本 repo 既有值，附 `file:line`（本分支讀過） |
| 計畫 | 計畫或使用者、控制者的決定寫明的值，附位置 |
| 推導 | 由上列值換算或定義得出，寫明算式 |
| [assumption] | 沒有出處，**在任何 v0.7 執行之前就固定**，寫進本登記，之後不依結果調整；「為何不是擬合」欄說明它是定義、測試容差、探測夾具、資源上限或流程值，不是模型值 |
| unavailable | 來源讀不到、被擋、付費或沒有數字；**不計入通過也不計入失敗**；原因在姊妹檔第 3 節 |

後續任何新常數必須先加進這份文件，才能出現在程式或測試裡（I4）；測試與程式引用列編號。

**列編號：** K-120 起，與 v0.6 登記的 K 列區隔。v0.6 的 K-40（數值容差 1e-9）在本版沿用，不另編號。

**不擬合：** 本版沒有任何擬合。文獻值是**引用**，不是用本版資料重新校準。

## 1. 規則列

| 列 | 規則（最簡形式） | 狀態 | 開關／位置 | **缺席時** | 出處 | 常數 | 負責任務 | 日後歸屬 | 若使用者否決時的後果 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| V7-01 | 行人二維群體（社會力類）：新模組擁有多行人穿越道狀態（沿線位置加橫向位置）；形式見 1.1 | 未簽核，最簡形式；預設關；**可砍（備案）** | `closed_loop.pedestrian_crowd = { version: "social-force-v1", tau_s, ped_a, ped_b, wall_a, wall_b, veh_a, veh_b, body_radius_m }`（八個鍵全部必填，沒有程式內預設）；`native/core/world/pedestrian_crowd.{h,cpp}` | **整個路徑不變**：舊的 `CrosswalkState` 單一行人路徑一行不刪不改；T0 具名套件與兩組 pin 的 `frames_sha256` 逐位元相等（T3 測試 1） | 形式與行人—行人、牆的值：S-01、S-02、S-03（V-01 到 V-11）；車輛項：S-05（V-20、V-22）；沒有穿越道行人軌跡資料驗證 | K-124 到 K-143 | T3 | G27 的行人行為分布 | 若要求 T3 不超過 60 行：只做單一行人的橫向位置（D1）；若直接砍：V7-01 標「延後」（計畫砍法第 1 項） |
| V7-02 | 駕駛—行人讓行與間距接受（確定性）；形式見 1.2 | 未簽核，最簡形式；預設關；確定性 | `closed_loop.pedestrian_yield = { version: "gap-v1", critical_gap_margin_s, yielded_speed_mps, step_off_latency_s }`（三個鍵全部必填）；`native/core/world/pedestrian_yield.{h,cpp}`；對舊路徑與群體路徑都適用 | **整個路徑不變**：缺席時讓行判斷與下車判斷都不執行，舊路徑逐位元不變（T4 測試 1） | 形式：S-07 第 6 頁（HCM 臨界間距形式）；值：多為 [assumption]；**與觀察到的讓行行為不一致，見第 3 節** | K-144 到 K-159 | T4 | G27 的讓行人分布 | 改機率（logit）版：約 +1 日，係數表要讀得到（S-06、S-07 有表，見第 3 節），讀不到退回確定性（U2） |
| V7-03 | 容忍接觸分離只推動移動中的車 | 缺陷修正；預設關；沙盒匯出器對 `lanesPerApproach ≥ 2` 開啟（D6） | `closed_loop.touch_separation = "moving-only"` | **整個路徑不變**：`multilane-heavy30-s2` 的 `frames_sha256` 與 T0 相同（T6 測試 1，這個套件含 `east-0022` 的容忍接觸，所以涵蓋到被改的程式） | repo 缺陷記錄 `…-v06-g26-sandbox.md` §3、§5；`world.cpp` 收尾段 | K-182 到 K-184 | T6 | G26 的遺留 | 否決：匯出器不開，缺陷留在沙盒多車道，T6 只剩核心開關與測試 |
| V7-04 | 躺平行人的佔用盒用真實人體包圍範圍 | 物理輸出；預設關 | `closed_loop.crash_physics.lying_bounds = "ragdoll-v1"`（解析在 `parse_crash_physics`）；`ragdoll.h` 唯讀函式 | **整個路徑不變**：`crash-ped`、`crash-moto` 的 `frames_sha256` 與 T0 相同 | repo：`native/core/ragdoll.cpp:17` 的半徑、`physics/ragdoll-check.mjs:64` 的躺平高度 | K-160 到 K-162 | T5 | 物理（不歸 G27） | 否決：維持 0.5 × 0.5 × 1.7 m 的盒，顯示端另算真盒 |
| V7-05 | G6 騎士結果權重與範圍的出處登記 | 文件；**不改任何數值、不加開關** | `docs/superpowers/research/2026-12-10-v07-g6-rider-provenance.{md,json}` 加測試 | 不適用（沒有行為變更） | 免費來源；讀不到的標 `unavailable`；**T1 已先查：S-13（ESV 27-0132）與 S-14（MCCS 最終報告）沒有按配置分的結果頻率**（U-05、U-06），所以 T7 的多數列很可能是 `unavailable` | K-178 | T7 | G27 簽核後才可換權重 | 加權重替換開關：+1 日，且只有來源給「按配置分」的頻率時才有意義（U3） |
| V7-06 | G9 關鍵案例驗證台 | 驗證；不改核心行為 | `physics/bench/key-cases.mjs`；`run.mjs --key-cases` | `run.mjs --reference` 與 `reference-2026-12-05.json` 的差異不變 | 帶與公式：本檔第 4 節（Searle 帶來自 repo 的 `ragdoll-check.mjs`，原文付費未開）；ISO 13232-2 預覽表 1（S-12） | K-163 到 K-181 | T8、T9 | 物理（不歸 G27） | 否決護欄與燈桿列為 unavailable：做剛性桿案例 +1 日（U4） |
| V7-07 | 匯出器引數 `pedestrianModel`、`touchSeparation`（不屬於 `settings`） | 介面層 | `studio/builder/sandbox-package.mjs`；`EXPORTER_VERSION` 不升版（D5） | 引數缺席時輸出與 v0.6 逐位元相同（D6 的多車道除外，只多一個可加欄位） | 計畫 D5、D6 | — | T10 | 介面層（不歸 G27） | 升版：所有基準檔雜湊全變 |
| V7-08 | 公開匯出 | 流程 | `scripts/export-public.mjs` | 不適用（私有來源不為匯出而改，I3 的來源修正除外） | 計畫 D7、D12；U9 等使用者 | K-185 到 K-189 | T12 | 流程（不歸 G27） | 逐項可調；U9 不可逆，等使用者 |
| V7-09 | 路由層級還原（選配） | 介面層；**可砍** | `studio/core-session.mjs` 的 `core-sandbox` 路由 | 路由缺席時行為不變 | 計畫 T11 | — | T11 | 介面層 | 無 |

規則列數：9 列（V7-01 到 V7-09）。其中 V7-01 與 V7-09 可砍；V7-05、V7-06 不加開關；V7-02 的行為與文獻不一致，見第 3 節。

### 1.1 V7-01 的最簡形式（在任何 v0.7 執行之前固定）

加速度形式（單位質量；半隱式歐拉，步長 = 核心 tick，K-134）：

`a = (v0·e − v)/tau_s + Σ_j ped_a·exp((2·body_radius_m − d_ij)/ped_b)·n_ij + Σ_牆 wall_a·exp(−d_w/wall_b)·n_w + Σ_車 veh_a·exp((r_車(φ) − d_車(φ))/veh_b)·n_車`

- 第一項：驅動力。`v0` 是行人請求自帶的速度（K-133，repo 既有的 1.1 + 0.5u），`e` 是朝**穿越道對岸出口點**的單位向量，出口點的橫向座標取行人**自己的起始橫向座標**（不強迫排成車道）。
- 第二項：行人—行人互斥，只用距離形式（Helbing 等 2000 的式 (2) 的指數部分）。**不含**接觸時的體力與摩擦項（`k`、`κ`；S-01 的那兩項是恐慌擁擠才需要的，且 `k = 1.2·10⁵` 在 0.1 s 步長下會數值不穩）。這個省略是 [assumption]（K-125 備註）。
- 第三項：牆。牆放在穿越道可走範圍的兩側邊緣（K-132），**不是實體牆**；用牆的形式只是邊界排斥，這是建模選擇 [assumption]。
- 第四項：車輛。形式取 S-05 的式 (20)：只在行人朝車移動（`v · n_車 > 0`）時作用；橢圓半徑**不照抄式 (19)**（印刷式在 φ = 0 給出 l²/w，判定為印刷錯誤，V-21），改用橢圓極座標式（K-136）。
- **對車的包圍盒做掃掠檢查（`phase_1b` 開關都要擋）**：行人一步內的位移線段與車的包圍盒（加邊距 K-131）相交就截斷在盒外。掃掠只擋穿透，不是行為規則。
- **方向未定義**（兩人重合、距離為零）：用行人 id 字典序決定方向，不用雜湊表疊代順序；零或一個行人時所有項為有限值。
- **隨機性：** 沒有。單一半徑（K-129）；不加擾動項。對稱僵局由 id 字典序打破。
- **階段事件**（`spawn`、`pedestrian_requested`、`pedestrian_crosswalk_enter`、`pedestrian_crosswalk_exit`、`despawn`）的名稱與次序不變。
- **狀態是 `World` 的值成員**，`fork` 一併複製。

### 1.2 V7-02 的最簡形式（在任何 v0.7 執行之前固定）

1. **車的讓行判準（a）：** 車在停止線前、所需減速度 `v²/(2d)` ≤ 舒適減速度 `min(2.0, braking)`（K-144、K-145）才讓；**對象是已下車的行人與已被准入的行人**。讓行判斷只依車自己的可行性與已准入行人的位置，**不取決於行人會不會下車**。
2. **行人下車判準（b）：** 在無號誌穿越道，行人在「間距 ≥ 穿越時間 + `critical_gap_margin_s`」時下車（K-146、K-147），或**車已讓行**（車速 ≤ `yielded_speed_mps` 且停得在停止線前）時在 `step_off_latency_s` 內下車（規則內建，不是隨機）。穿越時間 = 穿越長度 ÷ 該行人自己的速度（K-133）。
3. **已越過停止線、車身佔住穿越帶的車擁有優先（c）**，不為身後被擋的行人停車；平手以到衝突點時間，再以 id 字典序。
4. **不使用隨機、不使用逾時解法。**
5. **構造上不產生「車讓、行人不下車」的循環**（Review Focus 3）：由 (a) 與 (b) 的因果方向保證（車不看行人的意圖，行人看車的狀態），並由 T4 測試 4 驗證每個讓行事件之後行人在上界內下車。
6. **不改號誌管制的行人邏輯**；只補沒有號誌的穿越道與轉彎衝突的缺口（T4 Step 1 的接法表決定）。
7. **新事件：** `driver_yield_to_pedestrian`、`pedestrian_wait_gap`、`pedestrian_step_off`。

## 2. 常數登記

欄位：列｜值｜用在｜出處（頁、表、`file:line`）｜類型｜為何不是擬合／備註｜負責任務。每個值**只有一個類型**；類型為 [assumption] 的值寫在本檔，在任何 v0.7 執行之前固定。

### 2.1 基準與流程（T0、T13、各 C++ 任務）

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-120 | T0 具名套件時長 600 s（用 `sandboxPackage`） | T0 | 計畫 T0 Step 4 | 計畫 | 量測長度，不影響模型 | T0 |
| K-121 | `junction-s1..s3`：種子 1、2、3；`multilane-heavy30-s2`：`lanesPerApproach` 2、`heavyShare` 0.3、種子 2；其餘套件用 T0 Step 4 的樣板 | T0、T3、T4、T6 | 計畫 Global Constraints「中立性（B3 擴充）」；`…-v06-g26-sandbox.md` §3、§5 | 計畫 | 基準套件的定義，不是模型值 | T0 |
| K-122 | `world.cpp` 淨新增上限：T3 100 行、T4 60 行、T6 20 行；`scenario.cpp` 每任務至多約 30 行 | 各 C++ 任務 | 計畫 Global Constraints「Hook 紀律」 | 計畫 | hook 規模上限，流程值 | T3、T4、T6 |
| K-123 | 數值容差 1e-9（轉接器對獨立 `PhysicsWorld`、能量帳、相對鬆弛、權重總和） | T8、T9 | v0.6 登記 K-40（`2026-12-09-v06-rules-register.md` 第 115 行） | 計畫 | 數值容差，不是校準 | T8、T9 |

### 2.2 行人群體的力（T3；形式見 1.1）

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-124 | `tau_s` = 0.5 s | 驅動力的鬆弛時間 | S-01 第 4 頁（τ_i = 0.5 s，「a reasonable estimate」）；S-02 第 8 頁（τ_α = 0.5 s）；S-03 第 6 頁（τ = 0.5 s）：**三個來源一致**；S-05 表 4（第 17 頁）MLE 得 0.46，量級相同（V-04、V-07、V-10、V-22） | 文獻 | 引用，不是用本版資料校準。適用：逃生、步道、群體步行、號誌穿越道，沒有台灣資料 | T3 |
| K-125 | `ped_a` = 25 m/s²（= 2000 N ÷ 80 kg） | 行人—行人互斥的強度 | S-01 第 4 頁（A_i = 2·10³ N、m_i = 80 kg；式 (1) 的左邊有 m_i，所以右邊每項除以 m_i 得單位質量值）（V-04） | 推導 | 算式 2000 ÷ 80 = 25 精確。**限制：** 這組值作者說是用「正常期望速度下保持的距離」與瓶頸流量反推（逃生，不是穿越道）；**省略了接觸時的體力與摩擦項**（`k`、`κ`），這個簡化是 [assumption]。**不採用的替代：** S-04 表 1 的影片校準（A = 0.42 ± 0.26、B = 1.65 ± 1.01，V-12）：作者說 A、B 有很寬的等效區間、單位沒印出、另有各向異性項 λ，這裡的最簡形式沒有 λ，所以不能單取 A、B；S-02 的勢能值（V0 = 2.1 m² s⁻²、σ = 0.3 m，V-09）以橢圓短軸為變數，距離形式要另行簡化。不用。 | T3 |
| K-126 | `ped_b` = 0.08 m | 行人—行人互斥的範圍 | S-01 第 4 頁（B_i = 0.08 m）（V-04） | 文獻 | 同 K-125 的限制：範圍很短（0.08 m），主要靠掃掠檢查與 K-130 的測試約束重疊，不是靠遠距離排斥 | T3 |
| K-127 | `wall_a` = 10 m/s²（單位文字沒印，依方程式左邊讀成加速度） | 穿越道可走範圍邊緣的排斥強度 | S-03 第 6 頁（a = 10）（V-10） | 文獻 | 單位是我依 S-03 方程式讀的，**原文沒有印單位**，在備註標明；牆在這裡是可走範圍邊緣，不是實體牆，這個用法是 [assumption] | T3 |
| K-128 | `wall_b` = 0.1 m | 同上的範圍 | S-03 第 6 頁（b = 0.1，「extends over 30 cm」）（V-10） | 文獻 | 同 K-127 | T3 |
| K-129 | `body_radius_m` = 0.3 m | 行人的圓盤半徑（單一值） | S-01 第 5 頁：直徑 2r 在 [0.5, 0.7] m 均勻分布，平均半徑 0.30（V-06） | 推導 | 算式：(0.5 + 0.7) ÷ 2 ÷ 2 = 0.30。單一值，不抽樣（S-01 抽樣只是為了避免對稱僵局，這裡由 id 字典序處理） | T3 |
| K-130 | `min_separation_ratio` = 0.5（測試用：任一 tick 兩人中心距 ≥ 0.5 × 2 × `body_radius_m` = 0.3 m） | T3 測試 3 | 無出處 | [assumption] | 測試容差：允許重疊到一半直徑（只防嚴重穿透，不要求真實避讓）；**在 T3 任何執行之前固定，不因結果改；若不過，如實記 fail，不調** | T3 |
| K-131 | 掃掠檢查的車身外加邊距 0 m | 行人對車包圍盒的掃掠 | 計畫「常數登記」 | [assumption] | 只擋穿透，不是行為 | T3 |
| K-132 | 穿越道橫向可走範圍 = 標線半寬 + 1.5 m | 牆的位置、繞行車尾的範圍 | `studio/sandbox/engine.js:61`（`PEDESTRIAN_REACH_M = 1.5`，原碼標「assumed, needs source」）；`:56-60` 的註解 | repo | repo 值本身沒有出處（原碼標 assumed）；沿用不新增 | T3 |
| K-133 | 行人期望速度 `1.1 + 0.5u` m/s（u 為 [0,1) 均勻，平均 1.35） | T2、T3、T4 | `studio/builder/sandbox-package.mjs:497`（區塊 `:488-497`；計畫寫 `:493-495`，行號漂移）；抄自 JS 引擎 `spawnPedestriansOff`，所以是**引擎值，不是參數庫值**（I8）。**對照：** S-02 第 7 頁 1.34 ± 0.26 m/s（V-08）、S-03 第 6 頁 1.3 ± 0.2 m/s（V-11）、S-05 表 2 常數 1.35（V-23）：平均值一致 | repo | 不新增；對照文獻範圍為 [1.1, 1.6) 對 1.34 ± 0.26（約 ±1σ）：repo 的分布較窄（標準差 0.5/√12 = 0.144） | T2、T3、T4 |
| K-134 | 積分步長 = 核心 tick 0.1 s（10 ticks/s） | T3 | `studio/builder/controls.mjs:17`（`TICKS_PER_S = 10`，註解：「step_ns = 100 ms, the same step as every package the studio writes」） | repo | 由套件決定，不是參數 | T3 |
| K-135 | `veh_a` = 0.93、`veh_b` = 1.54 m | 車輛對行人的排斥強度與範圍 | S-05 第 17 頁表 4（A_V = 0.93、B_V = 1.54，p = 0.02；式 (20)，第 12 頁）（V-20、V-22） | 文獻 | **與計畫「很可能沒有出處，整組標 [assumption]」不同，見第 3 節 3.1。** 限制：北京一個路口、156 輛轉彎車、號誌化穿越道、MLE 校準；單位沒印出；形式要配 K-136（不照抄式 (19)）。原來借 JS 站立距離 0.4 m、移動 1.0 m（`engine.js:65-66`，原碼標 assumed）的做法**不採用**（那是 JS 引擎的站立距離，不是排斥範圍） | T3 |
| K-136 | 車輛的橢圓極座標半徑 `r(φ) = a·b / √((b·cos φ)² + (a·sin φ)²)`，半軸 `a = l/2`、`b = w/2`（`l`、`w` 取車的長與寬，φ 是行人相對車縱軸的角） | 車輛項 | S-05 式 (19) **印刷為** `w / (1 − (1 − w²/l²) cos²φ)`，φ = 0 時給出 l²/w（不是半軸），判定為印刷錯誤（V-21，第 12 頁圖片核對） | [assumption] | 這是修正印刷錯誤的**幾何定義**，不是校準；車的長寬來自套件，沒有新數字 | T3 |
| K-137 | 車輛項只在 `v · n_車 > 0`（行人朝車移動）時作用 | 車輛項 | S-05 第 12 頁式 (20) | 文獻 | 形式條件，不是數值 | T3 |

### 2.3 T3 測試輸入（引用本列編號）

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-138 | 對向測試：兩股各 4 人、同一穿越道、起點間隔 1.0 s；每股用 K-133 的速度規則（種子 1） | T3 測試 3（對向不重疊） | 計畫 T3 Step 2 要求輸入先登記 | [assumption] | 探測夾具 | T3 |
| K-139 | 掃掠測試：車速 15 m/s（逐 tick 位移 1.5 m）、行人橫穿；另一組靜止車；`phase_1b` 開與關各一次 | T3 測試 4 | 計畫 Review Focus 1（「步長 0.1 s、車 15 m/s」） | 計畫 | 測試輸入，不是模型值 | T3 |
| K-140 | 繞行測試：靜止車長 4.5 m、置於穿越道中央；目標 = 對岸避難島 | T3 測試 5 | `studio/sandbox/engine.js:55-58` 的註解（以 4.5 m 車為例） | repo | 測試輸入 | T3 |
| K-141 | 退化輸入：零、一、兩個行人；兩人**位置完全相同**；各跑兩次比雜湊 | T3 測試 6 | 計畫 Review Focus 4 | 計畫 | 測試輸入 | T3 |
| K-142 | 到達順序反轉：6 筆請求（id 以 `ped-<crosswalk>-0001` 起）正序與反序各一次，比對同 id 的位姿 | T3 測試 7 | 計畫 Review Focus 5 | [assumption] | 測試輸入；6 筆為最小的非平凡數 | T3 |
| K-143 | 群體測試的時長 120 s | T3、T4 短測 | 無 | [assumption] | 測試長度，足夠一個號誌週期以上；不是模型值 | T3、T4 |

### 2.4 駕駛讓行與間距接受（T4；形式見 1.2）

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-144 | 舒適減速度 = `std::min(2.0, braking)` m/s² | 讓行判準 (a) | `native/core/world/world.cpp:296`、`:5209`（本分支讀過，兩處原文 `const double comfort = std::min(2.0, braking);`） | repo | 不新增係數（I8）。**對照文獻：** 觀察到讓行事件的所需減速度平均只有 0.711 m/s²（S-07 表 8，V-31），2.0 m/s² = 6.56 ft/s²，約為其 2.8 倍；見第 3 節 3.2 | T4 |
| K-145 | 所需減速度 = `v² / (2d)` | 讓行判準 (a) | 運動學 | 推導 | 定義，不是參數 | T4 |
| K-146 | 臨界間距 = 穿越長度 ÷ 行人速度 + `critical_gap_margin_s`；行人速度 = 該行人自己的速度（K-133） | 行人下車判準 (b) | **形式：** S-07 第 6 頁（HCM2010：t_c = L/S_p + t_s；Yang 等 2006：CG = L/S + F）（V-35） | 文獻 | 只借形式；t_s 與 F 的數字沒有（U-08、U-11） | T4 |
| K-147 | `critical_gap_margin_s` = 2.0 s | 臨界間距的邊距（對應 HCM 的 t_s 或 Yang 的 F） | 無來源（HCM 的 t_s 數字讀不到，U-08；原文付費） | [assumption] | 流程定義：一個粗的反應時間尺度。**合理範圍對照（不當根據）：** 單線 3.5 m、速度 1.35 m/s：2.6 + 2.0 = 4.6 s，介於 S-08 的 2.75 s（50%）、3.65 s（85%）與 S-09 轉述的 5.3 到 9.4 s 之間（V-36、V-37）。在 T4 任何執行之前固定，不因結果改 | T4 |
| K-148 | `yielded_speed_mps` = 0.5 m/s | 「車已讓行」判準：車速 ≤ 此值且停得在停止線前 | 無來源 | [assumption] | 定義：近乎停住；S-07 排除「車速 0」的列只是資料整理，不給門檻 | T4 |
| K-149 | `step_off_latency_s` = 3.0 s（測試用上界；規則內建，車已讓行後行人在此時間內下車） | T4 測試 4 | **無來源**：搜尋兩次沒有免費、可開的起步延遲數字（U-13；S-07 只說 Rouphail 2005 用實測 latency，沒給值，V-35） | [assumption] | 測試上界與規則參數；在 T4 任何執行之前固定，不因結果改 | T4 |
| K-150 | 讓行判斷的作用對象：已下車與已被准入的行人 | 規則 (a) | 計畫 V7-02 | 計畫 | 規則定義，不是數值 | T4 |
| K-151 | 開啟對關閉的比較（種子 1 到 12、1800 s、K-155 的三個設定共 36 組合計）：完成數 `on ≥ 0.98 × off`；`max_pedestrian_pending_age_s` 的合計最大值 `on ≤ off` | T4 測試 7 | 無出處 | [assumption] | 測試容差：允許 2% 的亂度（兩邊軌跡會分叉），等待年齡不設容差；**只比合計，不比單一種子**；在 T4 任何執行之前固定；不過就如實記 fail | T4 |
| K-152 | 開啟對關閉：行人接觸數每 100 次完成 `on ≤ off` | T4 測試 7 | `docs/realism-goals.md` G20 列；`studio/README.md:560`（接觸以每 100 次完成計） | repo | 差異式斷言並印出兩邊數字；不設容差；沿用 G20 的「接觸率不高於基準」 | T4 |

### 2.5 鎖死分類與量測（T2、T4、T13）

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-153 | 鎖死：連續 300 s 沒有任何車完成（全局） | T2、T4、T13 | `studio/README.md:560`（「鎖死指連續 300 s 沒有任何車完成」） | repo | G20 的既有定義 | T2、T4、T13 |
| K-154 | 每穿越道與每進口的同義量測：同一個 300 s 套在子集 | T2 | 計畫「常數登記」 | [assumption] | 同一定義的子集，不是新模型值 | T2 |
| K-155 | 鎖死掃描：1800 s、種子 1 到 12；設定 `default`（`heavyShare` 0.04、`pedestrianScale` 1，`studio/sandbox/scenarios.js:11`、`:16` 的預設）與 `heavy30`（`heavyShare` 0.3）；第三組 `ped2` 見 K-159 | T2、T4 | 長度與種子數：`studio/README.md:263`（48 次掃描：種子 1 2 3 5 7 11 調整用、4 6 8 9 10 12 留出）與 `:560`（每次 1800 s）；`heavy30` 的 0.3：`:560` | repo | 設定是 G20 設定的子集，`ped2` 是新增的探測設定；**種子 4 6 8 9 10 12 在 G20 是留出；本版是合成情境，不涉及資料留出，但同種子不當作調參依據（本版沒有調參）** | T2、T4 |
| K-156 | `pending_age_bound_s` = 300 s（`max_pedestrian_pending_age_s` 的判準）；等待年齡從事件 `pedestrian_requested` 到 `pedestrian_crosswalk_enter` 或 `spawn` 算 | T2、T4 | 無出處（frame 只帶 `pending` 數量，`native/core/world/world.cpp` 的快照處；計畫寫 `:7498`） | [assumption] | 取與 K-153 同尺度：大於任何合理的號誌週期（`studio/README.md:245` 的員警 `max_go_s` 上限 300 s），所以只抓病態等待；在 T2 任何執行之前固定 | T2、T4 |
| K-157 | 停滯原因分類與優先序：`exit_blocked` > `pedestrian_band_wait` > `queue` > `other`；定義寫在 `lockupMetrics` 的註解 | T2 | 無出處 | [assumption] | 分析定義，不是模型值 | T2 |
| K-158 | 正向對照：套件長 900 s；從 60 s 起把一輛下游車的速度上限設為 0；量測必須報 `longest_no_completion_s ≥ 300`（K-153） | T2 | 計畫 T2 Interfaces | [assumption] | 探測夾具：900 s 讓停滯超過 300 s；60 s 避開啟動期 | T2 |
| K-159 | 掃描設定 `ped2`：`pedestrianScale` 2（其餘同 `default`） | T2、T4 | 無（`pedestrianScale` 的範圍 0 到 3、預設 1：`studio/sandbox/scenarios.js:16`） | [assumption] | 新增的探測設定，不在 G20 設定（`default`、`user`、`heavy15`、`heavy30`）內；在 T2 任何執行之前固定 | T2、T4 |

### 2.6 躺平佔用盒（T5）

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-160 | 人體靜止判準：8 s 內靜止（`physics_state === "settled"`） | T5、T8 | `physics/ragdoll-check.mjs:62`（鎖定檔，只引用） | repo | 檢查用 | T5、T8 |
| K-161 | 躺平包圍盒高度 ≤ 0.6 m | T5、T8 | `physics/ragdoll-check.mjs:64`（鎖定檔，只引用） | repo | 檢查用 | T5、T8 |
| K-162 | 人體五點半徑 `{0.055, 0.065, 0.14, 0.12, 0.095}` m（以身高 1.75 m 為準，依身高等比縮放） | T5：佔用盒 = 五個關節點加各自半徑的軸對齊範圍 | `native/core/ragdoll.cpp:17`（`radii`）、`:103`（`radii[i] * spec.height / 1.75`） | repo | 唯讀存取，不改任何數值 | T5 |

### 2.7 G9 拋出距離驗證（T8）

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-163 | μ = 0.6，乾燥路面 | 拋出距離的帶 | `physics/ragdoll-check.mjs:16`（`const MU = 0.6`） | repo | **對照文獻：** 假人滑行減速度 7.2 到 8.2 m/s²（二手，S-11，V-51），相當 μ 0.73 到 0.84，高於 0.6；見第 3 節 3.4 | T8 |
| K-164 | 撞前煞車 7 m/s² | T8 的車輛設定 | `physics/ragdoll-check.mjs:20`（`brake_mps2: 7`） | repo | 同上 | T8 |
| K-165 | 撞擊速度集 30、40、50 km/h | T8 | 無（`ragdoll-check.mjs:30` 的迴圈用 20、30、40、50、60） | [assumption] | 子集，選常見的行人事故速度區；在 T8 任何執行之前固定 | T8 |
| K-166 | 車前型 `car`、`suv` | T8 | 無（`ragdoll-check.mjs` 另有 `van`、`truck`、`bus`） | [assumption] | 子集：最常見的兩種；`van` 與 `truck` 的包覆行為不同，不在本版 | T8 |
| K-167 | 行人初始幾何：在車前方 3 m（沿車航向）、橫向速度 1.2 m/s、朝向 `side`；車航向 0.3 rad（只是座標旋轉） | T8 | `physics/ragdoll-check.mjs:20-21`、`:18` 的函式 `impact()` | repo | 沿用 | T8 |
| K-168 | 拋出距離的定義：人體靜止時髖點（`points_m[2]`）相對首次接觸時行人重心位置，沿車頭方向的位移 | T8 | 形式對照 S-11 第 372 頁的 S = s0 + s1 + s2（從碰撞點到靜止位置）；這裡的起點與終點點選擇是定義 | [assumption] | 定義，不是校準；與 `ragdoll-check.mjs:18-26` 的 `throw_m`（起點為 `points.foot`，終點為 `pose.position_m`）**不完全相同**，T8 要說明差異 | T8 |
| K-169 | Searle 帶：低界 `(η·v)²/(2μg)`，高界 `v²(1+μ²)/(2μg)`，通過條件 `low ≤ throw ≤ 1.1 × high`、`0.7 < η < 0.95`、隨速度單調增、`settled` | T8（只用這一個帶） | `physics/ragdoll-check.mjs:30-35`（repo 實作，標「Searle bounds」）；**Searle 原文 SAE 831622 付費，沒有開啟（U-03），所以不宣稱核對原式** | repo | **限制：** 低界用的 η 是**模型自己算出來的**（`peak_speed_mps / v`），低界因此不獨立；只有高界是獨立約束。T8 要這樣寫進報告 | T8 |
| K-170 | Evans & Smith 迴歸與 95% 界 | T8 | SWOV 頁被機器人驗證擋住，SAGE 原文付費，只知道「有 95% 界與絕對下界」，沒有係數（U-01） | unavailable | T8 不使用 | T8 |
| K-171 | 行人拋出距離與包覆距離的實例分布（PCDS、GIDAS、IRCOBI） | T8 | PCDS 是 SAS 資料檔，本版不下載；其他未開（U-07） | unavailable | T8 不使用 | T8 |
| K-172 | NHTSA 轉接器等價案例：ESV-285 OW3759、VEHDB 8550；缺資料就 `skipped`；不讀已用掉的留出（ESV-285 CR01001、CR01002、VEHDB 8551、8552） | T8 | 計畫 Global Constraints「不讀資料與留出」 | 計畫 | 轉接器等價，不是新驗證 | T8 |

### 2.8 G9 機車情境格（T9）

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-173 | 選用的配置：1、2、6（固定，不依結果更換） | T9 | 計畫 T1 Step 1、T9 | 計畫 | 選配置的規則在跑之前固定 | T9 |
| K-174 | 配置的解碼（ISO 13232-2:2005 表 1）：配置 1 = `143-9,8/0`（OV 前中線 1、MC 左側 4、航向 90°，OV 9.8 m/s、MC 靜止）；配置 2 = `114-6,7/13,4`（OV 前中線 1、MC 前 1、航向 135°，OV 6.7、MC 13.4 m/s）；配置 6 = `225-0/13,4`（OV 前右角 2、MC 右側 2、航向 180°，OV 靜止、MC 13.4 m/s） | T9 | S-12 第 5 頁表 1、第 6 頁圖 2 到 4 與表 2（頁面圖片核對）；姊妹檔第 2.5 節逐格抄錄 | 文獻 | 預覽只給碼與速度，**不給結果**；用來建情境，不用來評分 | T9 |
| K-175 | 接觸偏移的數值：OV 角接觸點 = 45° 切點（OV 的圓角半徑取 0.3 m）；OV 側接觸點 = 自前端起 1/4、1/2、3/4 車長；MC 前接觸使 MC 中線通過 OV 接觸點的鉛垂線；MC 側接觸取軸距中點（配置 1）；配置 6 的 MC 參考點 = 前懸吊最外側（取前輪軸向外 0.3 m） | T9 | **規則文字**在 S-12 第 5 頁（4.3.2 條）；**數值偏移（圓角半徑 0.3 m、MC 側接觸的軸距中點、前輪軸向外 0.3 m）來自圖 1，圖形未能逐點讀出，數值為 [assumption]**（mechanics-survey §3.3 稱表為 reconstructed） | [assumption] | 建情境的幾何定義，不是校準；在 T9 任何執行之前固定 | T9 |
| K-176 | 車型：OV 用 `car`；MC 用 `motorcycle`（騎士結果由車輛 id 雜湊抽樣） | T9 | 無 | [assumption] | 情境定義 | T9 |
| K-177 | 四個騎士結果值：`stayed`、`fell_with_bike`、`thrown_over`、`thrown_aside`；每次碰撞恰好一個 `rider_outcome` 事件 | T9 結構性檢查 | `studio/sandbox/rider.js:8`（`RIDER_OUTCOMES`）；`native/core/rider.cpp` 同表 | repo | 結構性檢查，**大半只證明程式會跑，不是對真實碰撞的驗證** | T9 |
| K-178 | G6 權重表與發射範圍的出處列：`rider.cpp:17-35` 的權重逐列；T1 先查的結果：S-13（ESV 27-0132）與 S-14（MCCS 最終報告）沒有按配置分的結果頻率 | T7 | S-13、S-14（U-05、U-06）；`native/core/rider.cpp:17-35`；`studio/sandbox/rider.js:5-6` | unavailable | T7 的每一列只能是 `weight_source_found`、`source_not_comparable`、`unavailable`（D10）；MCCS 的資料檔與 14 卷補充報告本版未開，不能因為最終報告沒有就宣稱資料也沒有 | T7 |
| K-179 | 機車拋出距離與結果頻率的文獻帶 | T9 | ESV 25-0090 回 403（U-04）；ESV 27-0132 沒有數字（U-05）；MCCS 最終報告沒有（U-06） | unavailable | T9 的機車列標 unavailable，不計入通過也不計入失敗；只做結構性檢查與情境格 | T9 |
| K-180 | 護欄與燈桿列：`{ id, status: "unavailable", source, reason, retrieved }`；reason =「需要 G8 的護欄變形與可斷式電桿模型，v0.7 不做」 | T9 | 計畫 U4、T9 | unavailable | 免費來源只有 NCHRP 350 與 MwRSF 報告，沒有可評分的模型 | T9 |
| K-181 | 能量帳：消散能量 ≤ 碰撞前動能，相對鬆弛 1e-9 | T9 | 沿用 K-123 | 計畫 | 結構性檢查 | T9 |

### 2.9 容忍接觸分離（T6）

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-182 | 「靜止」：tick 開始速度與（未被 `cap_speed` 改過的）tick 末速度都 ≤ `kTolerance` = 1e-8 | T6 | `native/core/world/world.cpp:32`（`constexpr double kTolerance = 1e-8;`） | repo | 既有常數 | T6 |
| K-183 | 測試：移動車以 < 0.5 m/s 側向擦過靜止車（`condition` 為 `lateral_brush`）；靜止車連續兩個框架位置逐位元相同 | T6 測試 2 | 無 | [assumption] | 探測夾具 | T6 |
| K-184 | 測試：`multilane-heavy30`，種子 1 到 3，600 s；回報靜止車被移動的配對數與收尾仍重疊的容忍配對數；G26 報告的 `east-0022`（tick 5319）種子 2 | T6 測試 5、6 | `…-v06-g26-sandbox.md` §3、§5；計畫 T6 Step 1 | 計畫 | 報告型，不斷言數值 | T6 |

### 2.10 開源匯出（T12）

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-185 | 禁止樣式：`<local-mount>/`、`<home>/`、`/tmp/claude`、任意 IPv4、任意電郵、`<user>`、`<user>`、`<user>`、`<board-url>`、`NATIVE_BUILD_LOCK`、`thermal-run`、`.verification` | T12 掃描 | 計畫 T12 Interfaces；D7(b) | [assumption] | 流程值，不是模型值 | T12 |
| K-186 | 改寫表（只套文字文件）：本機 repo 根路徑 → `<repo>`；家目錄 → `~`；runner 位址 → `<runner-host>`；帳號與看板代號 → `<user>`；`<board-url>` URL 整段 → `<board-url>`；`thermal-run` 與 `NATIVE_BUILD_LOCK` 的路徑 → `<thermal-run>`；可執行檔（`.mjs`、`.js`、`.py`、`.sh`、`.cpp`、`.h`）永不改寫 | T12 | 計畫 T12 Interfaces；D7(a)、(b) | [assumption] | 流程值 | T12 |
| K-187 | 拒絕清單與夾具預設拒絕：`.git`、`.github/`、`.verification/`、`claude-work/`、`CLAUDE.md`、`COORDINATION.md`、`AGENTS.md`、`docs/status/`、`docs/superpowers/plans/`、`intro/`、含雜湊的執行紀錄目錄、五個靜態匯出腳本；`research/fixtures/` 全拒絕，只放行 `scripts/export-public.fixtures.json` 明列者；`ankeng-*holdout*`、`g15`、NGSIM 與 AMIT 衍生檔永不輸出 | T12 | 計畫 T12、D7(c)(d)；U9 等使用者 | 計畫 | **資料允許清單不得定稿，`--final` 在 U9 前拒絕執行** | T12 |
| K-188 | 例外清單：`native/core/third_party/yyjson/` 內的上游作者電郵與授權聲明（只對指定檔與樣式放行） | T12 | 計畫 D7(b) | 計畫 | 保護上游授權聲明 | T12 |
| K-189 | 掃描輸出只印路徑與樣式 id，不印內容行；`--commit` 只在輸出目錄內建立單一根提交，不 push | T12 | 計畫 D7(e)、D12 | 計畫 | 流程決定 | T12 |

### 2.11 讀不到的 G16 常數（unavailable；**不得由記憶補**）

| 列 | 值 | 用在 | 出處 | 類型 | 備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-190 | HCM 的行人起步與結束淨空時間 `t_s` 的數字 | 對照 K-147 | HCM 付費；NAP 頁被安全頁擋住（U-08、U-11）；S-07 只給形式（V-35） | unavailable | K-147 因此標 [assumption] | T4 |
| K-191 | HCM 與 FHWA-HRT-98-107 的行人行走速度建議值 | 對照 K-133 | 抓取內容只有被取代的舊值，新值的表沒進內容（U-09） | unavailable | 速度分布改用 K-133 與 S-02、S-03 的對照 | T3、T4 |
| K-192 | Rouphail 等 2005 的 latency 中位數；Schroeder & Rouphail 2011 的 logit 係數表（期刊版） | 對照 K-149 | 原文未開（U-11）；**S-07（同作者的免費最終報告）的表 11 已取代後者，見第 3 節** | unavailable | K-149 標 [assumption] | T4 |
| K-193 | Zeng 等 2014（TR-C）的校準值 | 對照 K-135 | 付費（U-11）；改引同作者群的免費文獻 S-05 | unavailable | 計畫「Zeng 等」改引 S-05 | T3 |

### 2.12 T3 補列（寫在 T3 任何程式之前；K-124 到 K-140 沒有涵蓋的值與形式）

T3 讀程式後發現 V7-01 的最簡形式（1.1 節）還缺下列值或形式；沒有它們模型算不出來（穿越道寬在核心沒有欄位；指數力在 0.1 s 步長下需要速度上限；群體需要起點與入場規則；對稱情形需要打破方式；繞車需要一條規則）。**每一列在寫任何 T3 程式之前固定，不因結果改。** 全部是程式內命名常數或形式，不是封包鍵（封包鍵仍是 K-124 到 K-129 的八個）。

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-194 | 穿越道標線半寬 1.5 m（標線寬 3 m 的一半）；可走範圍的橫向半寬 W = 1.5 + K-132 的 1.5 = 3.0 m；人體中心的可走範圍為 \|ℓ\| ≤ W − `body_radius_m` | 牆的位置、硬邊界、繞車範圍 | repo：`studio/sandbox/engine.js:2675`（`(width_m ?? 3) / 2`）與 `:2686`（`+ PEDESTRIAN_REACH_M`） | repo | 核心的 `Crosswalk` 沒有寬度欄位（`scenario.cpp:1602-1651` 只讀 `path_m`），所以用 JS 引擎的預設寬 3 m；封包的 `polygon_m` 不讀。限制：實際標線寬不同的穿越道，可走範圍仍是 3.0 m | T3 |
| K-195 | 速度上限 = 1.3 × 該行人的期望速度 | 積分後的速度夾限 | 文獻：S-02 第 7 頁（V-08：最大速度 1.3 v⁰） | 文獻 | 數值需要：0.1 s 步長下 K-125 的指數力在 d < 0.4 m 時可達 10³ m/s²，一步即 10² m/s；沒有上限，行人一步飛出穿越道。這是 Helbing 與 Molnár 自己的模型成分，不是新調參 | T3 |
| K-196 | 入場淨空：待命行人只在穿越道上沒有任何行人中心距該方向入口點小於 2 × `body_radius_m`（0.6 m）時才被准入；一個 tick 可准入多人，但每人准入後即占住入口 | 准入 | 無出處；以 K-129 導出 | [assumption] | 流程規則：避免兩人在同一點出生（指數力在 d = 0 無定義）；不是行為參數 | T3 |
| K-197 | 起點橫向座標 ℓ0 = 0（穿越道中心線）；出口點 = 對岸入口對面的中心線點（沿線座標 = 對岸端、橫向 = ℓ0）；所有行人同一 ℓ0 | 驅動力方向 | 無出處：行人請求沒有橫向欄位 | [assumption] | 定義：1.1 節寫「橫向座標取自己的起始橫向座標」，請求沒有起始橫向值，取中心線。對向與同向的分流完全由互斥力與 K-198 的打破規則產生 | T3 |
| K-198 | 對稱打破（形式，無新數字）：計算兩個行人（或行人與車輛）間的單位方向時，橫向分量用 Δℓ_eff = sgn · max(\|Δℓ\|, `body_radius_m`)，sgn 為 Δℓ 的符號；\|Δℓ\| ≤ `kTolerance`（1e-8，`world.cpp:32`）時 sgn 由行人 id 字典序決定（id 較小者為 +，較大者為 −；對車輛，行人 id 與車輛 id 比較同規則）。力的大小仍用真實中心距 | 行人—行人互斥、行人—車輛排斥 | 無出處；1.1 節「方向未定義用 id 字典序」的具體化 | [assumption] | 沒有它，正面相遇與正對車側的行人橫向力為零，永遠不會讓路。`max(·, body_radius_m)` 讓橫向分量在近正對時有下限，不新增常數 | T3 |
| K-199 | 繞行（形式，無新數字）：若車輛的外框（四角投影到穿越道座標的軸對齊盒）與「行人到出口點的線段」相交，驅動目標改為該盒的端點：橫向 = 盒的橫向邊界 ± `body_radius_m`（再 ± K-131 的 0 m 邊距）、沿線 = 盒的對岸側邊界，取離行人目前橫向較近的一側（相等時由 id 字典序，同 K-198）；橫向目標超出 K-194 的可走範圍時，該側不可用，兩側都不可用則不繞，站著等 | 驅動力目標 | 無出處；JS 引擎有類似的 `wayAcross`（`engine.js:54-58` 註解），但不抄其數字 | [assumption] | 社會力的排斥項在 K-135 的弱值下不足以繞過車體（1.1 節與 3.1 節也說實際阻擋靠掃掠）。這是繞行的最簡定義，不含新數值 | T3 |
| K-200 | T3 測試夾具：穿越道 = `research/corridor-weather-experiment.mjs` 的 `town-crosswalk`（`path_m` [[0,−3.5,0],[0,3.5,0]]，長 7 m，朝 +y）；號誌 `walk` 全程綠、`town` 全程綠；時長 600 ticks；行人速度除非另註一律 1.35 m/s（K-133 平均值） | T3 全部測試 | 夾具：repo 既有地圖 | [assumption] | 探測夾具，不是模型值 | T3 |
| K-201 | T3 測試輸入：(a) 同穿越道多人：兩人同向、tick 10 請求；(b) 對向：沿用 K-138（兩股各 4 人、起點間隔 1.0 s，速度 `1.1 + 0.5u`，u 為種子 1 的 mulberry32 序列）；(c) 順序：id `a`、`b`、`c`（方向 +、−、+）同 tick 請求，陣列順序顛倒比較；(d) 零個、一個、兩個行人（兩人同向同 tick）；(e) 事件次序：一人 +、無車；(f) 繞行：K-140，車 4.5 m、橫置於穿越道中央、以腳本煞停；(g) 掃掠：K-139 | T3 測試 | 計畫 T3 Step 2 | [assumption] | 測試輸入，不是模型值 | T3 |
| K-202 | T3 測試輸入補列（K-201 (f)、(g) 的實際夾具，與 fork）：(f) 「無衝突穿越道」= `town-crosswalk` 改成 `path_m` [[20,−3.5,0],[20,3.5,0]]、無號誌群組、`conflict_movement_ids` 空，在車道 `east`（x = 20 處）；靜止車 `entry_front_s_m` 15.32、速度 0、腳本加速度 0（車中心 x ≈ 20，橫置於穿越道）；(g) 兩組：有衝突的 `town-crosswalk`，車 `entry_front_s_m` 37、速度 15 m/s、tick 5 與 40，行人 tick 5、15、25（最後一位朝 −y）；無衝突穿越道，車 `entry_front_s_m` 5、速度 8 m/s、tick 8、24、40，行人 tick 10、14、18（朝 −y）、22；(h) fork：四位行人（tick 10、10、14、20，兩位朝 −y），在 tick 30 分叉，步進到結束，逐步比較每個代理的位置、速度、航向與事件 | T3 測試 | 計畫 T3 Step 2；`World::fork()`（`world.cpp:3950`） | [assumption] | 探測夾具，不是模型值。(f)(g) 的車速 8 m/s 是為了讓車在行人過穿越道時通過；結果不調整 | T3 |

### 2.13 T8 補列（T8 加；在 T8 的任何驗證台執行之前寫下）

T8 實作時發現登記沒有涵蓋的場景骨架常數，與一項「核心質量表」的限制。全部是 [assumption]（場景骨架、定義或流程值，不是模型值），**先於 T8 的最終執行固定，之後不因結果改**。誠實記錄：T8 在寫這些列之前跑過兩次探索用的單次執行（一個 40 km/h 行人案例與一個 32.1 km/h 的追撞），用的就是這裡的值；值是依 K-167 與 T5b 測試的既有骨架先選定，沒有看結果挑。

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-210 | 行人案例的路：直線雙車道，長 400 m、車道寬 3.5 m、步長 0.1 s（100 000 000 ns）、160 個 tick（16 s） | T8 (b) | `research/corridor-native-sandbox-crash-bodies.test.mjs` 的 `pedestrianScene` 骨架（長 400、寬 3.5、步長 0.1 s） | [assumption] | 場景骨架；160 tick ≥ 助跑 2 s + K-160 的 8 s 靜止 + 餘裕 | T8 |
| K-211 | 車：類型 `car`，車頭起點 x = 20 m，進場速度與期望速度 = 撞擊速度 v，每 tick 腳本加速度 0（撞前等速，所以接觸速度 = 名義速度） | T8 (b) | K-165、K-167；`pedestrianScene` 的「腳本加速度 0」做法 | [assumption] | 定義：撞擊速度就是名義速度。**K-164 的 7 m/s² 是接觸後才煞車**（`physics/ragdoll.js` 的 `vehicleAt`：`braking = t − contactTime − brakeDelay`），原生 `RagdollSpec` 預設 `brake = 7`，所以 K-164 由行人本體模型自己的預設滿足，不由腳本加速度滿足 | T8 |
| K-212 | 行人：從 `physics.pedestrians` 逐 tick 餵入，朝 +y 走，速度 (0, 1.2, 0) m/s，`yaw_rad` π/2（側向），`physics_state: "moving"`；x = 車頭起點 + 3 m + v × 助跑時間；助跑時間 2.0 s，y(t) = 1.2 × (t − 2.0 s)（車頭距行人 3 m 時行人在車道中線，與 K-167 相同）；車航向 0（K-167 說 0.3 rad 只是座標旋轉） | T8 (b) | K-167 | [assumption] | 助跑時間 2.0 s 是場景骨架（讓車先達穩定速度）。行人 `facing: side` 在交通世界由 `|cos(行人偏航 − 車偏航)| < 0.6` 決定（`native/core/world.cpp:393`），π/2 滿足 | T8 |
| K-213 | `suv` 前型：套件的 `effect_kinds.car` 改為 `ragdollFrontKind("suv")`；車體尺寸與質量仍是交通世界的 `car`（4.63 × 1.78 m、1275 kg）；`car` 前型用 `ragdollFrontKind("car")` | T8 (b) | K-166；`research/crash-physics-specs.mjs` 的 `effectKind` | [assumption] | 前型來自套件資料欄位，不改核心。**限制：** `ragdoll-check.mjs` 的 suv 寬 1.9 m、car 寬 1.8 m；交通世界的 car 寬 1.78 m，所以車寬與 JS 檢查不同 | T8 |
| K-214 | 拋出距離的起點與終點（K-168 的具體化）：起點 = 行人 agent 在接觸事件 `tick − 1` 那一格的 `position_m`（行人只橫向走，x 不變）；終點 = 最後一列 `ragdolls[0].points_m[2]`（髖點）；沿 `tick − 1` 那一格車的 `yaw_rad` 投影；Searle 帶用名義 v（K-211）與 `η = ragdolls[0].peak_speed_mps / v` | T8 (b) | K-168、K-169 | [assumption] | 定義，不是校準 | T8 |
| K-215 | 靜止判準的量：最後一列 `ragdolls[0]` 的 `physics_state === "settled"` 且 `time_s ≤ 8`（K-160）；躺平高度 = 該列重建姿態的 `body_bounds_m.max[2] ≤ 0.6`（K-161，用 `readWorldRagdoll`，與 v0.6 T5b 測試相同） | T8 (b) | K-160、K-161 | [assumption] | 量的選擇 | T8 |
| K-216 | NHTSA 轉接器等價的場景：同一車道兩輛 `car`；目標車車頭 x = 120 m、進場速度 0、期望速度 1.0 m/s、腳本加速度 0（停著不動）；追撞車車頭 x = 60 m、tick 2 進場、速度 = 案例撞擊速度、腳本加速度 0；300 個 tick；腳本與 v0.6 T5a 的 `rearEndScene` 相同（只把前車速度改成 0） | T8 (a) | K-172；`research/corridor-native-sandbox-crash.test.mjs` 的 `rearEndScene` | [assumption] | 場景骨架。**限制（核心常數）：** 交通世界的車輛質量與尺寸來自核心的類型表（`native/core/world/world.cpp:1371` `physics_mass_for`：car 1275 kg；尺寸 4.63 × 1.78 m），套件不能設定；所以案例只沿用**撞擊速度**（OW3759 32.1 km/h、VEHDB 8550 56.34 km/h），不沿用案例質量、尺寸與 8550 的 0.381 m 偏置。要沿用質量要改核心，T8 不做，只報告 | T8 |
| K-217 | 轉接器等價比較的欄位：從接觸 tick 起至多 120 個 tick（兩車皆靜止即停）每格每車的 x、y、yaw、vx、vy；`contact` 事件的 `dissipated_energy_j`、`normal_impulse_ns`、`tangent_impulse_ns`、`closing_speed_mps`、`agent_ids`、各 `damage` 的 `crush_m`、`energy_j`、`delta_v_mps`、`disabled`；全程 `dissipated_energy_j` 總和對獨立世界的 `accounting.impact_loss_j` 總和；全部容差 1e-9（K-123） | T8 (a) | K-123；v0.6 T5a 測試（`research/corridor-native-sandbox-crash.test.mjs` 的三個轉接器等價測試，比較邏輯在測試檔內，沒有匯出，T8 在 `physics/bench/key-cases.mjs` 重寫同一組比較） | [assumption] | 與 T5a 相同的比較集合；不新增容差 | T8 |
| K-218 | 8550 列的資料規則：與驗證台相同，`JUNCTION_NHTSA_REAR_DIR`（預設 `.junction-env/data/physics-validation/nhtsa-rear`）下沒有 `8550-ev.zip` 就 `skipped`；T8 只檢查檔案存在，不讀內容 | T8 (a) | `physics/bench/bench.mjs:fieldCases` | [assumption] | 流程值 | T8 |
| K-219 | `unavailable` 列的取得日期：2026-12-08（姊妹檔 `…-v07-g16-sources.md` 第 3 節的取得日期） | T8 | 姊妹檔第 3 節 U-01、U-03、U-07 | 計畫 | 流程值 | T8 |
| K-220 | 驗證台旗標：`run.mjs --key-cases` 在報告輸出加 `key_cases`；缺席時輸出與 T0 比較相同（27 個差異葉）；`--reference` 不加 `key_cases`（`reference-*.json` 與關鍵案例分開） | T8 | 計畫 T8 Files | 計畫 | 介面 | T8 |

### 2.14 T2 增補（K-230 起，T2 專屬編號段：K-194 到 K-209 屬 T3、K-210 到 K-220 屬 T8；**T2 在任何 v0.7 鎖死執行之前補列**，之後不因結果改）

**編號對照：** 本節的列原先編為 K-194 到 K-206（提交 1a07ed3 與其後兩個提交的訊息用舊編號），依控制者通知（K-194 到 K-209 屬 T3、K-210 到 K-220 屬 T8）改為 K-230 到 K-242，舊編號加 36。

T2 實作時發現 K-153 到 K-159 沒有涵蓋的量測定義與測試輸入；依「新常數先登記」(I4) 補在這裡。K-158 的實作方式與原文不同（一輛車不足以讓全局停滯），差異在 K-237 說明。

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-230 | 掃描的套件：`sandboxPackage({ scenarioId: "junction", settings: { seed, ...設定 }, durationS: 1800, crashPhysics: true })`，設定 `default` = `{}`、`heavy30` = `{ heavyShare: 0.3 }`、`ped2` = `{ pedestrianScale: 2 }`；`lanesPerApproach` 用預設 1；`behaviourSource` 不給；每個（設定，種子）一次執行，共 36 次；核心二進位用 T0 記錄的 `junction_core_cli`（sha256 `01772e29…ef99d`） | T2、T4 | `studio/builder/sandbox-open.mjs:22`（`STUDIO_DEFAULTS = { crashPhysics: true }`）；T0 基準文件 §1 | repo | 取 Studio 預設（v0.6 的 D-A），量的就是使用者看到的東西；不含 `-bare` 變體；設定名稱與值見 K-155、K-159 | T2、T4 |
| K-231 | 「完成」= 事件 `despawn` 且 `agent_type` 不是 `pedestrian`（車輛離開網路）；進口 = 車輛 id 在第一個 `-` 前的字串（`east`、`west`、`north`、`south`，沙盒的命名）；全局 `longest_no_completion_s` 沿用 T0 探測的算法（`[0, 各完成 tick…, 最後 tick]` 相鄰差的最大值），即 K-153 | T2 | `research/v07/baseline-packages.mjs` 的 `runBaseline`（T0）；`studio/README.md:560` | repo | 定義，不是模型值 | T2 |
| K-232 | 每進口與每穿越道的停滯段（K-154 的實作定義）：**進口**：連續的框架，其間該進口至少有一輛車在網路內（`observation.agents` 內有該前綴的車輛），且該進口沒有車完成；最長段的秒數。**穿越道**：連續的框架，其間該穿越道有行人排隊或正在穿越（由事件累計：`pedestrian_requested` 加一、`despawn`（行人，`crosswalk_id`）減一），且該穿越道沒有行人完成穿越；最長段的秒數。秒數 = 框架數 × 步長（`time_ns` 差）。停滯 = 段長 ≥ 300 s（K-153） | T2 | K-154 | [assumption] | 同一定義的子集，加上「該範圍內有東西在等」的條件，否則沒有需求的進口會被誤報為停滯；300 s 是 K-153 | T2 |
| K-233 | 「靜止」= 速度大小 ≤ 1e-8 m/s | T2 | `native/core/world/world.cpp:32`（`kTolerance = 1e-8`，T0 §7 確認） | repo | 沿用核心的容差 | T2 |
| K-234 | 車—行人互等的定義：同一對（車 V、行人 P）連續 ≥ 300 s 同時成立：(a) V 的 `wait_reason` 是 `pedestrian_crossing` 且靜止（K-233）；(b) P 是穿越道上的行人（`observation` 的行人列有 `crosswalk_id`）且靜止（K-233）；(c) V 的路線的動線（由 `arrivals.json` 的起訖車道對應 `map.json` 的 `movements`）在該穿越道的 `conflict_movement_ids` 內。`mutual_wait_pairs` = 符合的相異（V，P）對數；另報 `max_mutual_wait_s`、最長連續靜止行人秒數、最長連續 V 等行人秒數（三者不依門檻） | T2 | K-153、K-156（300 s）；`map.json` 的穿越道與動線欄位 | [assumption] | 診斷用的定義，不是模型值；300 s 與 K-156 同尺度；（c）把「V 在等某個與它路線衝突穿越道的行人」連成對 | T2 |
| K-235 | 等待原因歸屬（每框架、每個排隊非空的穿越道）：有行人正在穿越 → `walker_active`（一次一人的串行化）；否則該穿越道的號誌群組狀態不是 `green` → `signal_not_green`；否則 → `vehicle_blocked`（沒有行人在走、號誌綠、佇列非空，依 `advance_crosswalks` 的准入條件只剩車輛的路徑保留佔用）。一個等待超標（≥ `pending_age_bound_s` = K-156）的行人，其等待秒數依各框架的原因分攤；**主因 = 分攤最大者**；主因為 `walker_active` 或 `signal_not_green` 稱「容量限制」，為 `vehicle_blocked` 稱「車輛限制」 | T2 | `native/core/world/world.cpp:3203-3231`（`advance_crosswalks` 准入條件：號誌綠或紅燈可闖時段、無行人在走、`whole_movements` 與入口帶無車輛保留）；`signals.json` 與 `map.json` 的 `signal_group_id` | [assumption] | 分析定義：把「為什麼行人還在排隊」切成程式裡的三個閘；不是模型值 | T2 |
| K-236 | 停滯原因分類（K-157 的實作）：取停滯段**最後一個框架**的快照，依優先序：`exit_blocked`（範圍內有車的 `wait_reason` 為 `downstream_queue`）> `pedestrian_band_wait`（範圍內有車的 `wait_reason` 為 `pedestrian_crossing`，或穿越道範圍的佇列非空）> `queue`（範圍內有車的 `wait_reason` 非空）> `other`。範圍：全局停滯看全部車輛；進口停滯看該進口的車輛；穿越道停滯看全部車輛與該穿越道的行人佇列。另報停滯段的 `wait_reason` 直方圖（描述用，不參與分類） | T2 | K-157 | [assumption] | 不引入新門檻；快照是停滯持續到最後的狀態 | T2 |
| K-237 | 正向對照（核心上，900 s，種子 1，設定 `default`）：先用無動作的參考執行找出每條出口車道（`north-out`、`south-out`、`east-out`、`west-out`）上**第一輛在 tick ≥ 600 且 `s_m` ≥ 20 m 的車**（依 tick 再依 id 字典序），記下它被看到的 tick t0；再以 `--actions` 重跑，從 t0 + 1 起每 tick 對該車下 `speed_caps` 的 `max_speed_mps: 0`（這輛車之前的世界與參考逐位元相同）。**PC-A**：只對一條出口（`north-out`）的車；預期每進口量測報出至少一個進口停滯 ≥ 300 s，不要求全局。**PC-B**：四條出口各一輛；預期 `longest_no_completion_s` ≥ 300（K-158 的要求）。**與 K-158 原文的差異：** K-158 寫「一輛下游車」，但一輛只堵一個出口，其他出口的車仍會完成，全局量測不會到 300 s；所以全局正向對照用四輛（每出口一輛）。**對外加車輛：** 核心拒絕（`External arrivals require external_flow or synchronous boundary`），所以只能用既有車輛 | T2 | 計畫 T2 Interfaces；K-158；核心 `native/core/world/stream.cpp:534`（`speed_caps`） | [assumption] | 探測夾具；900 s 與 60 s 沿用 K-158（tick 600 起算）；選車規則在執行前固定 | T2 |
| K-238 | 等待年齡的正向對照：T0 的補充套件 `multilane-heavy30-s1-bare`（`baseline-packages.mjs --only multilane-heavy30-s1-bare --supplementary`，600 s）；預期 `max_pending_age_s` ≥ 300（T0 §6 記錄：74 位行人在排隊、最老 570 s） | T2 | T0 基準文件 §6 | repo | 量測夾具；證明年齡量測不是空過 | T2 |
| K-239 | 結論規則（三選一，固定在執行前）：在基準的 36 次執行（新開關缺席）上取：停滯 = K-232 的任一停滯（全局、進口、穿越道）、K-234 的互等 ≥ 1 對。(1) 沒有任何停滯、沒有互等 → **結論 1 未重現**（等待超標的行人仍如實列出，主因依 K-235；容量限制的等待超標不是鎖死，因為服務沒有中斷）。(2) 有停滯，且有任一停滯分類為 `exit_blocked`（K-236）→ **結論 2 重現，缺淨空規則（G20）**。(3) 有停滯或互等，沒有 `exit_blocked` 停滯，且有 `pedestrian_band_wait` 停滯或 `mutual_wait_pairs` ≥ 1 → **結論 3 重現，車—行人互等**。(4) 只有 `queue` 或 `other` 的停滯：記為結論 1，並把這些停滯列為「未解釋的停滯」，**不**歸入鎖死的三種機制。結論寫進機器可讀檔 | T2、T4 | 計畫 T2 Step 6；K-157 | [assumption] | 判定規則，不是模型值；在看到任何結果前固定，不依結果改；若執行後發現規則給出荒謬結果，如實記錄，並把改規則當作新結論的增補，不改原規則的判定 | T2、T4 |
| K-240 | 合成單元測試的輸入（`lockup-metrics.test.mjs`）：手算的框架序列；步長 0.1 s；停滯門檻用 K-153 的 300 s，測試為了短序列把門檻當參數傳入（測函式用的參數，不是量測值） | T2 | 無 | [assumption] | 測試輸入；每個案例的期望值手算寫在測試註解裡 | T2 |
| K-241 | **（補列，在看到第一輪 36 次掃描結果之後寫，見下方說明）** 停滯的根因欄 `root`：停滯段最後一個框架裡，網路內任一 agent 的 `wait_reason` 是 `vehicle_disabled`（核心對撞後失能車的標記，`native/core/world/world.cpp:7648`）→ `wreck_blocked`；否則 `root` = K-236 的 `cause`。K-236 的 `cause` 欄不變，兩欄並列 | T2 | 第一輪掃描的取證：default-s11、default-s4 的全局停滯都在 `conflict_overrun` → `contact` → 兩個 `vehicle_disabled`（路口中央）之後立刻開始；K-236 的四類分不出「失能車擋住路口」 | [assumption] | 描述性欄位，不是模型值；補列的理由與時序見下方說明 | T2 |
| K-242 | **（補列，同上）** K-239 的增補：計入結論 2、3 的停滯，`root` 不得是 `wreck_blocked`；`pedestrian_band_wait` 的停滯，只有同一次執行也有互等對（K-234，`mutual_wait_pairs` ≥ 1）才計入結論 3，否則記為 `ped_starvation`（車輛一直等不斷的行人流，但行人沒有在等這輛車），與 `wreck_blocked`、`queue`、`other` 一起列為「其他機制」，結論記 1。**K-239 原規則的字面輸出照樣算出並與增補後的結論並列存檔**（`literal_k203`），不改原規則的判定 | T2、T4 | K-239 末句（規則給出荒謬結果時，增補不改原判定） | [assumption] | 判定規則的增補；理由：default-s12 的 north 進口有一個 313 s 的 `pedestrian_band_wait` 停滯，字面規則會判結論 3，但取證（`forensic` 逐框架）顯示隊首車一直等不斷的行人（左轉與穿越道衝突），行人排隊等的是號誌與前一位行人，不是這輛車（`vehicle_blocked` 只有 15 到 44 s），沒有互等；字面判 3 會讓 T4 去驗收一個不是互等的停滯 | T2、T4 |
| K-243 | **（補列，在 PC-C 第一次執行之前寫；基準掃描與 PC-A、PC-B 已經跑完）** 車—行人互等的建構嘗試 PC-C（核心，900 s，種子 1，設定 `default`，從 tick ≥ 600 起）：在無動作的參考執行裡找**第一輛中心點落在 `cross-west` 的 `polygon_m` 內且速度 > 0 的車**（依 tick 再依 id 字典序），記下被看到的 tick；之後同 K-237 的做法，從下一 tick 起把它的 `max_speed_mps` 設 0（車停在穿越帶上）。**結果只記錄，不是通過條件**：量 `max_stationary_walker_s`、`max_vehicle_pedestrian_wait_s`、`mutual_wait_pairs`；若沒有行人被停住或沒有車在等行人，記為「互等在舊路徑不可建構（此方式）」 | T2 | 計畫 T2 Interfaces（建構「車等行人、行人被車身擋住」的循環；核心無法產生就照實記錄）；`map.json` 的 `cross-west` 多邊形 | [assumption] | 探測夾具；選車規則在執行前固定；不調整 | T2 |

**K-241、K-242 的時序說明（誠實記錄）：** K-230 到 K-240 與量測程式在任何掃描之前提交（commit 1a07ed3；程式在其後、掃描之前寫成並通過單元測試）。第一輪掃描（`default`、`heavy30` 全部 24 次，`ped2` 隨後）顯示 K-236 的四類把「路口中央的失能車擋住全部進口」分成 `queue`，並使 K-239 字面規則因一個行人流餓死左轉車的停滯判成結論 3。K-241、K-242 在看到這些數字之後才寫，所以是**事後增補**；它們只加欄位與一條不改原判定的增補規則，**不改任何模擬輸入**，第二輪（含 `root` 欄）用同一批套件重跑，`stream_sha256` 與第一輪相同。

### 2.15 T9 補列（T9 加；在 T9 的任何機車驗證台執行之前寫下）

T9 建情境時需要登記沒有涵蓋的場景骨架常數。全部是 [assumption]（場景骨架、定義或流程值，不是模型值），**先於 T9 的最終執行固定，之後不因結果改**。誠實記錄：寫這些列之前 T9 沒有跑過任何機車執行（原生建置完成後才寫，只讀過 `corridorVehicleFootprint("motorcycle")` 與 `crashVehicleSpec` 的尺寸與軸距）。數字 K-260 起，不與 T3（K-194 到 K-209）、T8（K-210 到 K-220）、T2（K-230 到 K-243）、T6（K-250 到 K-259）重疊。

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-260 | 相對航向的方向：S-12 表 2 的航向是「OV x 軸相對 MC x 軸，圖 4 以順時針」，所以 MC 的世界航向 = OV 航向 + 相對航向（逆時針為正）。OV 航向取 0（+x）。配置 1：MC 航向 +90°（左側朝向迎面而來的 OV）；配置 2：+135°；配置 6：+180°。MC 側碼：4 = 左側、2 = 右側、1 = 前（K-174） | T9 | S-12 第 6 頁表 2 與圖 4（姊妹檔 2.5 節）；方向的推得見 T9 結果文件第 2 節 | 文獻＋推得 | 圖 4 只由頁面圖片核對一次；方向若錯，配置 2 的 MC 會從 OV 另一側來，結構性檢查不受影響 | T9 |
| K-261 | 場景骨架：每輛車一條直線車道，沿各自航向，寬 3.5 m，允許 `car` 與 `motorcycle`，兩條車道互相交叉且不接通（沒有 movement）；步長 0.1 s；200 個 tick（20 s）；接觸點在世界座標由 `placeConfig` 算出；名義助跑時間 3.0 s（兩車在 tick 1 進場，名義上同時到接觸點）；車道自進場點往後留 10 m、往接觸點之後留 60 m | T9 | K-210（沿用步長與車道寬）；其餘為骨架 | [assumption] | 場景骨架；200 tick ≥ 助跑 3 s + 騎士落地與滑行（量到靜止才算過，K-265） | T9 |
| K-262 | 靜止的車（配置 1 的 MC、配置 6 的 OV）：進場速度 0、期望速度 1.0 m/s、每 tick 腳本加速度 0；移動的車：進場速度 = 期望速度 = 配置速度，腳本加速度 0（撞前等速） | T9 | K-211、K-216 的做法 | [assumption] | 骨架 | T9 |
| K-263 | 車體：OV = 核心 `car`（4.63 × 1.78 m，1275 kg）；MC = 核心 `motorcycle`（1.8 × 0.7 m，230 kg，軸距 1.25 m，來自 `crashVehicleSpec`）；MC 的足跡中心視為軸距中點（與 CG 差約 2.5 cm，忽略）；質量與尺寸是核心類型表，套件設定不了（K-216 的限制），所以**不是** ISO 13232 的標準 MC 與 OV 質量 | T9 | `research/crash-physics-specs.mjs`、`corridorVehicleFootprint`、`native/core/world/world.cpp:1371` | repo | 限制：沒有 ISO 標準車；報告不稱這是 ISO 試驗的重現 | T9 |
| K-264 | 接觸點的具體化（K-175 的使用方式）：OV 前中線點 = 前面中點；OV 前右角點 = 圓角（半徑 0.3 m）的 45° 切點；MC 前接觸：MC 足跡前面中點在接觸點；MC 側接觸（OV 非角點）：足跡中心（軸距中點）的側面中點在接觸點；MC 右側接觸對 OV 角點：MC 前軸（中心前 625 mm）再向右 0.3 m 的點在接觸點。OV 前面中點是首次接觸點的 x（配置 1、2 在 x = 100 m），OV 與 MC 都以此點在名義時間 3.0 s 同時到達 | T9 | K-175 | [assumption] | 建情境的幾何定義，不是校準；實際首次接觸的 tick 與位置會因足跡與離散步長偏離，記錄偏離，不修場景 | T9 |
| K-265 | 結構性檢查（評分只用這些）：(1) OV 與 MC 之間有接觸事件；(2) 恰好一個 `rider_outcome` 事件，`agent_id` 是 MC，結果屬於四值；(3) 接觸事件耗散能量總和 ≤ 兩車撞前動能 × (1 + 1e-9)（動能用核心質量與配置速度，K-181）；(4) 騎士若離車，最後一個 `riders` 列是 `rest` 且 `physics_state` 為 `settled`；(5) 報告的 Δv、能量、落點全是有限數；(6) 兩次執行的 `stream_sha256` 相同（測試檢查）。全部通過列才為 pass，否則 fail 並附原因 | T9 | K-177、K-181、K-123 | [assumption] | 結構性檢查：大半只證明程式會跑，不是對真實碰撞的驗證 | T9 |
| K-266 | 騎士 id 集合：`moto-a` 到 `moto-f`（沿用 v0.6 T5b 測試的集合）；列的主 id = `moto-a`（固定，寫入前沒看結果）；每個配置對六個 id 各跑一次，六個都要通過結構性檢查；結果欄的 `outcomes_by_id` 報告六個 id 的騎士結果（騎士結果由車輛 id 雜湊抽樣，所以這是同一個情境下六次抽樣，不是頻率估計） | T9 | `research/corridor-native-sandbox-crash-bodies.test.mjs` 的 id 集合 | [assumption] | 報告用，不評分 | T9 |
| K-267 | 機車文獻帶列：`mc-config-N-band`（N = 1、2、6），status `unavailable`，來源與原因：ESV 25-0090 HTTP 403（2026-12-08 再試仍 403）、ESV 27-0132 重讀無拋出距離或結果頻率（檔案 sha256 與 T7 登記相同 73460cfa…）、MCCS 最終報告無按配置分的頻率（U-04、U-05、U-06）。取得日期 2026-12-08 | T9 | K-179 | unavailable | 不計入通過也不計入失敗 | T9 |
| K-268 | 護欄與燈桿列：`roadside-guardrail`、`roadside-pole`，status `unavailable`；reason =「需要 G8 的護欄變形與可斷式電桿模型，v0.7 不做」；source = NCHRP Report 350 與 MwRSF 報告為免費來源但**本版沒有開啟**（MASH 付費不買）；retrieved = 沒有取得，決定日 2026-12-08（U4） | T9 | K-180；計畫 U4 | unavailable | 沒有可評分的模型，也沒有假裝讀過來源 | T9 |
| K-269 | 結束代碼規則：`run.mjs --key-cases` 在任何關鍵案例列是 `fail`，或驗證台列與鎖不同（`summary.unexpected`）時結束代碼 1，否則 0；`unavailable`、`skipped` 不算 fail；不給 `--key-cases` 時只看驗證台列（與 T0 相同）；`--reference` 報告不含 `key_cases`，寫檔在結束代碼之前，不受影響。T8 的三個 `suv` 列是 fail，所以目前 `--key-cases` 結束代碼為 1 | T9 | 計畫 T9 Step 2 | 計畫 | 介面 | T9 |

### 2.18 T6 補列（T6 加；在 T6 的任何程式與測試之前寫下）

K-182 到 K-184 定義「靜止」與報告型量測。T6 實作時需要的測試套件與場景骨架常數沒有涵蓋，補在這裡。全部是 [assumption]（探測夾具、套件選擇或流程值，不是模型值），**先於 T6 的程式與最終執行固定，之後不因結果改**。起點是控制者對 T0 發現的決定（2026-12-08）：具名的 `multilane-heavy30-s2`（D-A）沒有容忍接觸，所以涵蓋被改程式的套件改用補充套件。

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-250 | 「缺席時不變」的套件集合：T0 的 12 個具名套件，**加上** `multilane-heavy30-s2-bare`（G26 的 `east-0022`、`lateral_brush`、tick 5319）與 `multilane-heavy30-s1`（D-A，2 個容忍接觸）；補充套件共三個（另有 `multilane-heavy30-s1-bare`，2 個容忍接觸），三個的 `stream_sha256` 都要相等；涵蓋被改程式的是補充套件，不是 `multilane-heavy30-s2`（D-A，0 個容忍接觸） | T6 測試 1 | `…-v07-baseline.md` 第 4、5 節；控制者決定 | [assumption] | 套件選擇；取代計畫 T6 Step 1 的「`multilane-heavy30-s2` 含 `east-0022`」 | T6 |
| K-251 | 測試 2、3 的場景（K-183 的具體化）：`twoLaneScenario`，路長 400 m、**車道寬 1.7 m**（兩條平行車道 `main`、`adjacent`，中心距 1.7 m；`car` 寬 1.78 m，所以橫向重疊 0.08 m）、步長 0.1 s、60 個 tick；兩輛 `car` 在 tick 0 同時於 s = 100 m 進場：`still` 在 `main`、進場速度 0、期望速度 1 m/s；`mover` 在 `adjacent`、進場速度與期望速度 0.4 m/s；每 tick 兩車腳本加速度 0。測試 2 的到達順序為 `still`、`mover`（`still` 是 follower，缺席時被推）；測試 3 沿用同一場景，斷言被推的是 `mover`（leader）；順序顛倒（`mover`、`still`）為對照，兩種開關狀態下 `mover` 都是被推的一方。**修訂（探測後）：** 被推的 `mover` 之後仍每 tick 報 0.04 m 的 `tolerated_touch`，連續 `kMaxToleratedTouchTicks` 次後升為 `contact`（既有行為，與 G26 的 `west-0007` 同型，不是 T6 改的），之後剛體物理會動兩車；所以測試 2、3 只判斷第一個 `contact` 之前的框架 | T6 測試 2、3 | `native/core/world/world.cpp` 的 `tolerated_condition`（`lateral_brush`：`\|front\|` < 0.5、`\|rear\|` < 0.5、深度 ≤ 0.20 m、法向速度 ≤ 0.5 m/s） | [assumption] | 探測夾具；0.4 m/s 在 K-183 的 < 0.5 m/s 之內；車道寬 1.7 m 只為了造成 0.08 m 的橫向重疊 | T6 |
| K-252 | 測試 4 的場景：`twoLaneScenario`，路長 900 m、車道寬 3.5 m、**200 個 tick**；單一車道 `main`：`lead` 在 s = 120 m、進場速度 0、期望速度 1 m/s，tick 0 進場，每 tick 腳本加速度 0；`rear` 在 s = 120 − 4.63 − **15** m（車距 15 m）、進場速度與期望速度 **0.9 m/s**，tick 1 進場，從 tick 2 起每 tick 腳本加速度 0（進場前不能腳本）。`rear` 以 0.9 m/s 蠕行約 17 s 後在 tick 169 進入 `creep_kiss`（深度 0.03 m，閉合速度 0.9 m/s ≤ 1.0 m/s）；`creep_kiss` 的 `follower_cap` 是 leader 速度 0，所以 follower 被 `cap_speed` 壓成 0，而 tick 開始速度 0.9 m/s 不是靜止（K-182）。**修訂（寫於此列之後的探測）：** 原寫車距 0.5 m、速度 1.2 m/s；探測發現車距 0.5 m 時核心拒絕進場（進場間距），1.2 m/s 閉合超過 `creep_kiss` 的 1.0 m/s 上限而成為 `contact`；此兩值改為 15 m 與 0.9 m/s，探測只用到 `tolerated_touch` 是否出現，沒有看任何開關的結果 | T6 測試 4 | 與 `research/corridor-native-sandbox-crash.test.mjs` 的 `creepScene` 同型（leader 速度改 0、follower 速度改 0.9 m/s） | [assumption] | 探測夾具；0.9 m/s 與 15 m 只為了讓 follower 在 `creep_kiss` 的界內（閉合 ≤ 1.0 m/s、深度 ≤ 0.15 m）碰到靜止的 leader | T6 |
| K-253 | 測試 5、6（報告型）：套件 = `sandboxPackage("junction")`，`lanesPerApproach` 2、`heavyShare` 0.3、種子 1 到 3、600 s，**兩種**：`bare`（無 `crash_physics`，G26 報告的設定，含容忍接觸）與 `D-A`（Studio 預設，含 `crash_physics`）；每個套件跑缺席與 `touch_separation = "moving-only"` 各一次。量測：`stationary_moved`（`research/v06/lateral-slip.mjs` 的 `lateralSlip`，只讀）；容忍配對在該 tick 末的框架內是否仍重疊（OBB 的分離軸檢驗，K-254）；`crab_exceptions` 中事件含 `tolerated_touch` 的步數。**硬性斷言只有 `stationary_moved` = 0（moving-only）**；其餘只印 | T6 測試 5、6 | K-184；`…-v06-g26-sandbox.md` §3、§5；`research/v06/lateral-slip.mjs` | [assumption] | 報告型；兩種套件是因為 D-A 的種子 2 沒有 `east-0022` 的觸碰（T0 基準第 4 節），只跑 D-A 會空過 | T6 |
| K-254 | 「收尾仍重疊」的判準：`tolerated_touch` 事件所在 tick 的框架中，兩輛車（`position_m`、`yaw_rad`、`length_m`、`width_m`）的矩形在分離軸檢驗下深度 > 1e-9 m；1e-9 m 沿用 K-123 | T6 測試 6 | K-123 | [assumption] | 量的定義；容差沿用既有數值容差，不是校準 | T6 |
| K-255 | 開關的值：`closed_loop.touch_separation` 只接受字串 `"moving-only"`，缺席或 `null` = 舊行為，其他值（含空字串、布林、數字）在載入時以 `closed_loop.touch_separation` 開頭的訊息拒絕 | T6 | 計畫 T6 Interfaces；同型於 `merge_arbitration`、`behaviour_source` 的解析 | 計畫 | 介面 | T6 |
| K-256 | 分離的歸屬：只有一方是 K-182 的「靜止」時，修正量與方向不變，只改由移動的一方承受；follower 的修正額度（`remaining_correction[pair.follower]`）照舊由配對的 follower 計；`cap_speed` 在判斷「是否分離」之前照舊執行，「靜止」的判斷在任何 `cap_speed` 之前一次算好 | T6 | 計畫 T6 Interfaces；`world.cpp` 收尾段 | 計畫 | 實作細節，使開關缺席時的運算與舊程式逐位元相同 | T6 |

### 2.16 T4 補列（K-270 起，T4 專屬編號段；**寫在 T4 任何程式與任何執行之前**，之後不因結果改；事後補的列另標「事後」）

T4 讀 `advance_crosswalks`、`reserve_crossings` 與 `blocked_crossings` 的閘門後，發現 K-144 到 K-152 沒有涵蓋「哪些車算進間距」「間距怎麼算」「下車延遲怎麼數」「事件欄位」「怎麼比較」。每列是定義、探測夾具或比較規則，不是模型值；封包鍵仍是 K-147 到 K-149 的三個。

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-270 | T4 所有測試與掃描用的封包區塊：`{ "version": "gap-v1", "critical_gap_margin_s": 2.0, "yielded_speed_mps": 0.5, "step_off_latency_s": 3.0 }`（K-147、K-148、K-149 的值） | T4 | K-147、K-148、K-149 | [assumption] | 測試輸入；值沿用已固定的列，不新增 | T4 |
| K-271 | 進入間距判斷的「候選車」：`agents_` 內每輛車，沿其路線**前方**第一個轉移 `tr`（`tr.movement_id` 對應的許可 `p` 屬於該穿越道的 `whole_movements` 或某個 `bands` 的許可）；距離 `d = tr.entry − (agent.position + length/2)`（與核心既有的 `pedestrian_crossing` 閘門 `gap = tr.entry − front` 同一量，`world.cpp:862`）；只取 `d ≥ −1e-8`（還沒到入口的車；已佔入口的車持有預約，核心既有規則已擋住行人，T4 不動） | 行人下車判準 (b) | `native/core/world/world.cpp:845-862`、`reserve_crossings`（預約範圍 `[tr.entry, tr.exit]`） | repo | 定義：以核心自己讓車停下的那條線為準 | T4 |
| K-272 | 候選車的時間：車速 `v > yielded_speed_mps` 時 `t = d / v`；`v ≤ yielded_speed_mps` 且 `d ≥ −1e-8` 時視為「已讓行」（K-148），不算進間距、算進「已讓行集合」；不外推加速。行人過街時間 = `crossing.length ÷ 該行人 request 的速度`（K-146）；行人接受條件：**沒有任何移動候選車滿足 `t < 過街時間 + critical_gap_margin_s`** | 行人下車判準 (b) | K-146、K-148 | [assumption] | 形式來自 K-146；「不外推加速」是最簡定義 | T4 |
| K-273 | 其動線的號誌群組此刻是 `red` 的車不是候選車（它必須停，不會進入衝突） | 候選車 | 無出處；核心既有：`control_signal` 為紅時車輛在 `tr.entry` 前停（`world.cpp:863`） | [assumption] | 定義：不讓行人為一輛必須停下的車等候；影響只在號誌化穿越道的轉彎動線 | T4 |
| K-274 | 下車的時序：行人在「穿越道空著、其他核心既有准入條件（號誌、避難島、`whole_movements` 預約、入口帶預約）都成立」的那一 tick 才被評估（舊路徑：`advance_crosswalks` 取到的佇列第一位等待者，在入口帶檢查之後；群體路徑：`step_crowd_crossing` 的准入迴圈，在 `can_enter` 之後；舊路徑被擋的行人擋住佇列後面的人，群體路徑不擋）。評估結果：(1) 有移動候選車不接受 → **等待**（發 `pedestrian_wait_gap`）；(2) 否則「已讓行集合」為空 → **立即准入**；(3) 否則（只有已讓行的車）連續評估滿 `step_off_latency_s`（從集合第一次非空的那個評估 tick 起，每個 tick 都被評估、集合不空、(1) 不成立）後准入，原因記 `yielded`；中間任何一 tick 不被評估或 (1) 成立就重新計時。規則內建、不用隨機、不用逾時解法 | 行人下車判準 (b) | K-149 | [assumption] | 定義：`step_off_latency_s` 當作確定的反應時間（測試上界即它自己）；延遲只在有車已停在線前時出現 | T4 |
| K-275 | 車的讓行事件（**K-275 在寫任何程式之前修訂過一次**：初稿只用 `wait == "pedestrian_crossing"`，讀碼發現 `agent.wait` 只在車速為 0 時寫入（`world.cpp:2940`），那時所需減速度恆為 0、沒有資訊，所以加了「將在行人還在穿越道上時到達」的條件）：某穿越道上有已准入的行人；候選車（K-271、K-273）屬於該穿越道且 (i) `agent.wait == "pedestrian_crossing"`，或 (ii) 車速 > `yielded_speed_mps` 且 `d / v` 小於該穿越道上已准入行人的最長剩餘時間（`(crossing.length − 沿線位置) ÷ 行人速度`）；所需減速度 `v²/(2d)`（`d ≤ 1e-8` 或 `v ≤ 1e-8` 記 0）≤ `min(2.0, 車的煞車能力)`（K-144）才發 `driver_yield_to_pedestrian`（車為 `agent_id`、行人為 `blocker_id`，行人取 id 字典序最小者；每個（車，行人）一次）。所需減速度更大時不發事件（車不算讓行；核心既有的煞車與 `pedestrian_overrun` 行為不變） | 車的讓行判準 (a) | K-144、K-145 | [assumption] | 事件是記錄，不改車的行為：車的減速由核心既有的 `blocked_crossings` 閘門決定 | T4 |
| K-276 | 事件欄位：`pedestrian_wait_gap`：`agent_id` 行人、`agent_type` `pedestrian`、`crosswalk_id`、`blocker_id` 時間最短的候選車（平手以 id 字典序）、`gap_m` 該車 `d`、`speed_mps` 該車速、`gap_s` 該車 `t`、`required_gap_s` 過街時間 + 邊距；`pedestrian_step_off`（只對曾被等待或計時的行人）：`agent_id`、`crosswalk_id`、`reason` `gap` 或 `yielded`、`blocker_id`（`yielded` 時是已讓行集合中 `d` 最小的車）；`driver_yield_to_pedestrian`：`agent_id` 車、`blocker_id` 行人、`crosswalk_id`、`speed_mps`、`gap_m`、`required_decel_mps2`。新欄位 `gap_s`、`required_gap_s`、`required_decel_mps2` 只在事件有值時輸出（`stream.cpp`），缺席時其他事件的輸出不變 | 事件 | K-275 | [assumption] | 介面 | T4 |
| K-277 | 比較的資料分組（控制者決定 2 的落實，**細化** K-151、K-152）：(A) **乾淨對**：同一（設定，種子）的關與開兩邊都沒有 `root` 為 `wreck_blocked` 的停滯（用 T2 的 `lockupMetrics` 的 `stalls[].root`），這些對的合計用於 K-151（完成數 `on ≥ 0.98 × off`；`max_pedestrian_pending_age_s` 的合計最大值 `on ≤ off`）與 K-152（行人接觸每 100 次完成 `on ≤ off`）的**判定**；(B) 全部 36 對的同樣數字**只報告**，另報兩邊有 `wreck_blocked` 停滯的執行數。基準側的數字重算並要求 `stream_sha256` 與 T2 的記錄相同（證明關閉時逐位元不變） | T4 測試 7、8 | 控制者決定 2（2026-12-10）；K-151、K-152；K-241 | [assumption] | 比較規則，不是模型值；在任何 T4 掃描之前固定。原因：失能車一旦擋住路口，完成數就由那次碰撞決定（13 / 36 次），不是讓行規則的效果，也不是 T4 的範圍 | T4 |
| K-278 | 群體路徑的比較：`pedestrian_crowd`（K-124 到 K-129 的值，與 T3 測試相同）開啟，比「群體開、讓行關」與「群體開、讓行開」（K-277 的規則）。跑的範圍：設定 `default`、`heavy30`、`ped2` × 種子 1 到 12，若一次群體執行（1800 s）超過 25 s 則改為種子 1 到 4（共 12 次）；用哪一個在量到第一次群體執行時間後、跑掃描之前寫進結果文件 | T4 測試 8 | 控制者決定 3；K-155 | [assumption] | 資源上限，不是模型值 | T4 |
| K-279 | 鎖死驗收（結論 1 的分支，控制者決定 1）：(a) 先斷言 T2 的 `lockup-baseline.json` 存在、`conclusion.id === 1`；(b) 同一個掃描定義（K-230 的套件加 K-270 的區塊，36 次）每次 `mutual_wait_pairs === 0`；(c) 正向對照：PC-B（K-237）加 K-270 的區塊，仍判為 `longest_no_completion_s ≥ 300`（讓行規則不移除被外力扣住的車）；(d) **只報告**：default-s12 的 `ped_starvation` 停滯（K-242）在開啟後是否還在、長度多少 | T4 測試 6 | 控制者決定 1；K-239、K-242 | [assumption] | 驗收規則；(d) 不是閘門 | T4 |
| K-280 | 行人接觸數 = `lockupMetrics` 的 `pedestrian_contacts`（T2 的既有定義）；完成數 = `vehicles_completed`；等待年齡 = `max_pending_age_s`（K-156 的算法） | T4 比較 | T2 的 `lockup-metrics.mjs` | repo | 沿用 T2 的量測，不新增量 | T4 |
| K-281 | T4 單元夾具的底圖：T3 的 K-200（`town-crosswalk`，7 m，朝 +y，帶 `through` 的衝突帶 2 到 5 m；號誌 `walk`、`town` 全程綠；600 tick；行人速度 1.35 m/s，過街時間 5.19 s、臨界間距 7.19 s）；車在車道 `west`（長 58 m，入口 `tr.entry` = 58 m），行人 `walker(id, tick)` 沿 +y | T4 測試 2、3、4、5 | K-200 | [assumption] | 探測夾具 | T4 |
| K-282 | 單元夾具的輸入：(2)「在舒適減速度內讓行」：行人 w1 tick 10；車 c1 tick 12、`entry_front_s_m` 20、進場與期望速度 8 m/s；期望：c1 有 `driver_yield_to_pedestrian`、`required_decel_mps2` ≤ 2.0、行人與車身全程不重疊。(3)「不在舒適減速度內」：車 c1 tick 5、`entry_front_s_m` 37、15 m/s；行人 w1 tick 10；期望：w1 有 `pedestrian_wait_gap`（`blocker_id` c1）、c1 沒有讓行事件、w1 的 `spawn` 在 c1 的車頭過了穿越道（x > 7 m）之後。(4)「間距與下車延遲」：車 c1 tick 5、`entry_front_s_m` 37、8 m/s、由 `--actions` 從 tick 12 起每 tick `speed_caps` 的 `max_speed_mps` 0；行人 w1 tick 10；期望：先有 `pedestrian_wait_gap`；c1 速度（觀察值）第一次 ≤ `yielded_speed_mps` 且還在入口前的 tick 記為 t_y；w1 的 `pedestrian_step_off`（`reason` `yielded`）在 t_y 之後 0 到 `step_off_latency_s` + 2 個 tick（觀察比決策晚一個 tick）內。(5)「(c) 車已佔入口」：車 c1 tick 1、`entry_front_s_m` 50、5 m/s；行人 w1 tick 30；期望：c1 全程沒有 `pedestrian_crossing` 等候、行人與車身全程不重疊、w1 的 `spawn` 在 c1 持有預約的期間之後 | T4 測試 2 到 5 | K-281 | [assumption] | 探測夾具；輸入與期望在第一次執行前固定，不因結果改 | T4 |
| K-286 | **（事後修訂，看到第一次單元測試的軌跡之後）K-282 的夾具與期望：** (2) 車改為 `entry_front_s_m` 30（20 時車在行人走完後才到，不需要停）；期望由「車等行人」改為「車速降到 6 m/s 以下、沒有接觸」（車只減速、沒停；`wait_reason` 只在停下時寫）。(3) 期望由「行人在車過了穿越道之後才下車」改為「行人下車晚於 `pedestrian_wait_gap` 至少 5 tick，原因 `gap`，沒有接觸」（核心既有的入口帶預約保護：車持有預約後行人可在路緣下車，但在衝突帶前停住）。(4) 車速降到 0.8 m/s 時，到衝突的時間（d ÷ v）已超過臨界間距，行人依 K-272 以 `gap` 下車；所以 (4) 拆成 w1（`gap` 或 `yielded`，下車不晚於車停下後 `step_off_latency_s` + 2 tick）與 w2（tick 100 請求，車已靜止：必為 `yielded`，延遲 = `step_off_latency_s` ± 2 tick）。(5) 期望由「行人晚下車」改為「車速全程 ≥ 4.9 m/s（沒有為行人停或慢）、沒有接觸、行人與車身不重疊」。規則與程式沒有因此改動；這些是夾具與期望的錯誤，不是規則的調整 | T4 測試 2 到 5 | K-282 | [assumption] | 事後修訂，如實標記 | T4 |
| K-287 | **（修訂，在任何掃描之前；由控制者的範圍檢查觸發）行人間距接受的適用範圍 = 登記 1.2 第 2 點與第 6 點的字面：只在「無號誌穿越道」，以及行人**逆著號誌**下車（號誌為 `red` 且在該行人的 `red_entry_until_tick` 之內，核心既有的准入情形）時評估 K-272 到 K-274；穿越道有號誌群組且狀態為 `green`（行人綠燈）時**不評估**，行人照核心既有規則下車（台灣規則：轉彎車讓綠燈中的行人，`studio/README.md:228`）。K-270 到 K-276 的初版沒有寫明這一點，程式因此在所有穿越道評估；這是實作比登記寬的錯誤，不是登記要求的行為。K-275（車的讓行事件）不受影響，仍對所有穿越道上已准入的行人記錄。後果：沙盒 `junction` 的行人沒有 `red_entry_until_tick`，行人間距接受在 T2 掃描的套件上不會觸發（見結果文件）；規則只在無號誌或逆號誌的情形下作用 | K-272 到 K-274、測試 2 到 4 | 登記 1.2 第 2、6 點；計畫 V7-02 (b)「在無號誌穿越道」；控制者 2026-12-10 的範圍檢查 | 計畫 | 範圍修正，不是新模型值 | T4 |
| K-288 | **（事後，K-287 之後）單元夾具的調整：** 測試 2 到 4 改用無號誌穿越道（`town-crosswalk` 去掉 `signal_group_id`、移除 `walk` 群組，其餘同 K-281）；另加：(6) 號誌綠燈（K-281 原夾具）下，K-282 (3) 的車與行人：行人在請求當 tick 下車、沒有 `pedestrian_wait_gap`；(7) 逆號誌：`walk` 全程紅、行人 w1 tick 10 帶 `red_entry_until_tick` 200，車 c1 tick 5、`entry_front_s_m` 37、15 m/s：有 `pedestrian_wait_gap`，下車晚於 tick 10 | T4 測試 2 到 4、新測試 | K-281、K-282、K-287 | [assumption] | 夾具 | T4 |
| K-289 | **（事後，K-287 之後）K-285 的 fork 夾具改為** K-288 的無號誌夾具（行人 w1 tick 10、w2 tick 14、w3 tick 20 朝 −y；車 c1 tick 5、`entry_front_s_m` 37、15 m/s，c2 tick 40、`entry_front_s_m` 30、8 m/s），在 tick 15 分叉（w1 等候中），舊路徑與群體路徑各一次；原夾具（`junction` 種子 1）因 K-287 不再有等候中的行人 | T4 測試 9 | K-285、K-287 | [assumption] | 夾具 | T4 |
| K-290 | **（控制者 2026-12-10 增加的只報告項，寫在執行之前；不是閘門）無號誌穿越道上間距接受的演示：** 夾具 = K-288 的無號誌 `town-crosswalk`（沒有 `signal_group_id`，7 m，`through` 的衝突帶 2 到 5 m；T3 的 K-200 本身有 `walk` 群組，所以不是無號誌，用 K-288 的去號誌版本）；600 tick；行人 8 位（id `p0`..`p7`，tick 10 + 70k，k 為 0 到 7，速度 1.35 m/s，朝 +y）；車 8 輛（id `c0`..`c7`，tick 5 + 70k，車道 `west`、`entry_front_s_m` 37、進場與期望速度 10 m/s）；四個模式：讓行關或開 × 群體關或開（K-270、K-278 的區塊）。報告：行人完成數（`despawn` 的行人）、行人最大等待年齡（`pedestrian_requested` 到 `spawn`，未下車者算到結尾）、`pedestrian_wait_gap` 數、`driver_yield_to_pedestrian` 數、`pedestrian_overrun` 與 `contact` 數 | T4 結果文件 | 控制者訊息 | [assumption] | 探測夾具，只報告 | T4 |
| K-283 | 鎖死掃描的結果檔：`docs/superpowers/research/2026-12-10-v07-g16-yield-sweep.json`（機器可讀；由 `research/v07/yield-sweep.mjs` 寫；每個（模式，設定，種子）一列：T2 的度量、`stream_sha256`、V7-02 事件計數、車車接觸數）。測試讀它判定 K-277、K-279，並**重跑**其中的 default-s12 與 default-s1（讓行開，600 s 不夠就 1800 s）驗證 `stream_sha256` 相同，所以結果檔不能過期或編造 | T4 測試 6 到 8 | 無 | [assumption] | 資源上限（36 到 108 次 1800 s 的執行不在測試裡跑） | T4 |
| K-284 | 確定性與順序測試的輸入：群體加讓行（K-278 的兩個區塊）、`junction` 套件 600 s 種子 1（有 wait_gap 與 step_off 事件，T4 煙霧測試看到）；兩次相同執行逐位元相同；行人請求陣列在同 tick 的順序顛倒，用 T3 的夾具（群體路徑對同 tick 的請求以 tick、id 排序，K-203）；舊路徑的佇列是先到先服務，顛倒同 tick 請求本來就會改變誰先下車，所以舊路徑只測「不同 tick 的請求，陣列順序顛倒，結果相同」 | T4 測試 9 | K-201、K-203 | [assumption] | 測試輸入 | T4 |
| K-285 | `fork` 測試：用 T3 的 `junction_crowd_fork_check`，套件 = `junction` 種子 1、600 s、讓行開、群體開，在 tick 300 分叉（tick 271 有 `pedestrian_wait_gap`、tick 343 有 `pedestrian_step_off`，所以分叉時有一個行人在計時或等待）；程式比對分叉後每步的姿態與事件 | T4 測試 9 | K-202 (h) | [assumption] | 測試輸入 | T4 |

**K-271 到 K-276 的讀碼結論（T4 Step 1，寫在任何程式之前）：** (1) 舊路徑已有的：車的 `pedestrian_crossing` 閘門只看「穿越道上已有行人」（`blocked_crossings`，`world.cpp:445、862`）；行人的准入只看號誌、一次一人、`whole_movements` 與入口帶的車輛預約（`:3224-3242`）。**沒有**任何「行人看接近中、尚未預約的車」的判斷：行人一律下車，車必須停（停不下就 `pedestrian_overrun`，`:1749`）。V7-02 補的正是這一段。(2) V7-02 (c)（已越過停止線、車身佔住穿越帶的車擁有優先）在舊路徑已由預約閘門成立：行人要有 `whole_movements` 與入口帶都沒有預約才被准入，車的閘門不看尚未被准入的行人。T2 的 PC-C 與 36 次掃描都沒有造出互等（`mutual_wait_pairs` 0）。T4 **不為 (c) 加程式**，用合成夾具測它在開關開啟時仍成立，並照實寫「(c) 由既有預約閘門保證，不是新程式」。(3) 前端的框架轉接器（`studio/js/sources/core-frame-adapter.js`）只讀特定事件型別，未知事件不被拒絕；`common.js` 的 `describeEvent` 有 `default` 分支。T4 不改 `studio/`。

### 2.19 T10 補列（K-300 起，T10 專屬編號段；**寫在 T10 任何程式之前**，之後不因結果改）

T10 只是介面層（V7-07）：它把已登記的區塊值寫進套件，不新增模型值。以下是計畫文字沒有逐字決定的接法，全部是 [assumption]（介面形式，不是模型值）。

| 列 | 值 | 用在 | 出處 | 類型 | 為何不是擬合／備註 | 任務 |
| --- | --- | --- | --- | --- | --- | --- |
| K-300 | `sandboxPackage` 的頂層引數 `pedestrianModel`：只接受 `"legacy"`（缺席時的預設）或 `"crowd"`，其他值（含 `null`、布林、數字、空字串）以 `SandboxExportError` 拒絕。`"crowd"` 同時寫 `closed_loop.pedestrian_crowd`（K-124 到 K-129、K-135 的值：`tau_s` 0.5、`ped_a` 25、`ped_b` 0.08、`wall_a` 10、`wall_b` 0.1、`veh_a` 0.93、`veh_b` 1.54、`body_radius_m` 0.3，`version` `social-force-v1`）與 `closed_loop.pedestrian_yield`（K-270 的值：`gap-v1`、2.0、0.5、3.0）；`"legacy"` 與缺席都不寫這兩個區塊（核心的舊路徑）。計畫 T10 的 Interfaces 句子與 V7-07 一致：`crowd` = 兩個區塊，沒有只開群體的選項 | T10 | 計畫 T10 Interfaces；K-124 到 K-129、K-135、K-270 | 計畫 | 介面：值沿用已固定的列，不新增 | T10 |
| K-301 | 頂層引數 `touchSeparation`：只接受 `"moving-only"` 或 `"off"`（K-255 的核心值加一個匯出器端的關閉值，讓 D6 的預設可以被呼叫端關掉）。`"moving-only"` 寫 `closed_loop.touch_separation = "moving-only"`；`"off"` 不寫。**D6 預設**：引數缺席且 `Math.round(lanesPerApproach) ≥ 2`（只有 `junction` 情境有此設定）時，等同傳入 `"moving-only"`；引數缺席且單車道時，不寫 | T10 | 計畫 T10 Interfaces、D6、U6 | 計畫 | 介面；`"off"` 是新增的呼叫端選項，不是模型值 | T10 |
| K-302 | manifest `generation` 的可加欄位：傳了 `pedestrianModel`（含明講 `"legacy"`）時加 `pedestrian_model`（值同引數）；有效的 `touchSeparation`（明傳，或 D6 預設）時加 `touch_separation`（值 `"moving-only"` 或 `"off"`）。兩個引數都缺席且單車道時，兩個欄位都不出現。`settings`、`settings_sha256`、`files_sha256` 的內容不因這兩個引數改變；`EXPORTER_VERSION` 不變（D5） | T10 | 計畫 T10 Files、D5 | 計畫 | 介面 | T10 |
| K-303 | 基準檔比較的做法：`research/v06/sandbox-goldens.json` 的 12 項全是預設設定（單車道，`junction`、`narrow`、`obstacle`、`crash` 各種子 1 到 3），所以 D6 預設不影響任何一項。T10 測試 1 在 JS 內不跑核心，重算每項的 `package_sha256`（`studio/core-session.mjs` 的 `packageHash` 規則）並與基準檔逐項相等；另外用 `lanesPerApproach` 2 的套件斷言：與明傳 `touchSeparation: "off"` 的同一套件相比，**唯一**的差異是 manifest 的 `closed_loop.touch_separation` 與 `generation.touch_separation`，其他檔案逐位元相同 | T10 | 計畫 T10 測試 1、D6 | 計畫 | 測試方法 | T10 |

## 3. 文獻對計畫的檢驗

這一節回答「計畫假設了什麼，文獻是否支持」。**不調整任何已固定的值**；只告訴控制者與使用者。

### 3.1 車輛排斥參數（K-135）：計畫說「很可能沒有出處」，部分不成立

計畫（常數登記、R3）把 `veh_a`、`veh_b` 整組標 [assumption]。S-05（Liu、Zeng、Chen、Wu 2017，免費）的表 4 給了 A_V = 0.93、B_V = 1.54（V-22）。**所以登記採用文獻值，類型為「文獻」**，但有四個限制，必須和值一起讀：
1. 北京一個路口、156 輛轉彎車、號誌化穿越道、MLE 校準，p = 0.02；
2. 單位沒印出（只能依式 (6) 的 1/τ 係數推測為單位質量）；
3. 式 (19) 印刷錯誤（V-21），幾何改用 K-136 的修正，這部分是 [assumption]；
4. 值很弱（B_V = 1.54 m 但 A_V = 0.93），在 1 m 處約 0.5 的加速度；實際阻擋靠掃掠檢查，不靠這一項。

**計畫 R3「本版最弱的一環」對車輛項不再成立，但整體仍是弱的：** 行人—行人與牆的值是逃生與步道的，不是穿越道的；沒有穿越道行人軌跡資料驗證。

### 3.2 V7-02 的確定性讓行規則與觀察到的讓行行為不一致（K-144）

計畫的規則 (a)：所需減速度 ≤ `min(2.0, braking)` 就讓。文獻顯示真實駕駛**不是**這樣：
- S-07 第 29 頁表 8：讓行事件的所需減速度**平均 2.332 ft/s² = 0.711 m/s²**（不讓行 3.224 ft/s² = 0.983 m/s²）；門檻 2.0 m/s² 是讓行平均的約 2.8 倍；
- S-07 第 35 頁表 11（Y-20）：**所需減速度的效應不顯著**（p = 0.2371）；車速效應顯著（係數 −0.0758，每 mph 勝算比乘 0.93）；多行人（MUP）、鄰車讓行（ADJ）、女性行人使讓行更可能（V-32）；
- 讓行比例：S-07 被選入分析的事件中 44%（432/975），S-10 的多地點 7.09%（WebFetch 摘要）；
- S-06（上海，無號誌中段穿越道）：讓行機率主要由**時間間距與車道數**決定，5 線路在路緣等的行人要 ≥ 13.5 s（有電子警察 ≥ 9.5 s）的間距車才傾向讓；2 線 5 s、4 線 10.5 s、7 線 19 s（V-38）。

**結論：** V7-02 (a) 是「依法規一律讓行、只要來得及停」的**上界**（台灣規則 §103：轉彎車讓行穿線上的行人，見 `studio/README.md:228`），不是對真實駕駛行為的描述。它能構造上排除互等，也比文獻更積極地讓行。**這與 G27 的分布化一致：確定性規則歸 G27 的讓行人分布，不宣稱已校準。** 要改成機率版（U2 否決建議）時，S-07 表 11 與 S-06 表 6 已有免費的係數表，可讀得到，所以「讀不到就退回確定性」的條件在本版查證時**不成立**（讀得到），但係數來自美國與上海，不是台灣。

### 3.3 臨界間距（K-146、K-147）

- 形式 `L/S_p + 邊距`（HCM、Yang 2006）有出處（V-35）；
- 實測臨界間距**遠小於整條穿越時間**：S-08（德黑蘭，11 m、3 線、有中央圍籬）50% 接受 2.75 s、85% 3.65 s（V-36），因為行人逐線穿越（rolling gap）；S-09 轉述的 Brewer 等 5.3 到 9.4 s（二手）。**計畫的規則是「整條穿越時間 + 邊距」，對寬的穿越道比文獻保守；對單線窄穿越道（3.5 m，2.6 s + 2.0 s = 4.6 s）落在文獻範圍內。** T4 報告要說明這一點；沙盒 `junction` 的穿越道寬度不是常數，T4 Step 1 要讀出。
- S-07 的行人間距接受是 probit（V-34），且 N_GL 的單位（穿越道寬的單位）報告沒印，不能直接換算成秒；**本版不用它當參數**。

### 3.4 拋出距離的 μ（K-163）

repo 的 μ = 0.6 是 Searle 帶的慣用值；S-11（二手轉述 Burg 與 Moser）的假人滑行減速度 7.2 到 8.2 m/s²（V-51）相當 μ 0.73 到 0.84。用較大的 μ 帶會變窄、上界更低。**帶已固定（K-169），不依此調整；若 T8 的結果高於高界，這是一個可能的原因，T8 要在結果文件列出。**

### 3.5 Searle 帶的獨立性（K-169）

低界 `(η·v)²/(2μg)` 用模型自己算的 η，所以「在低界之上」幾乎是自證；只有高界與 `settled`、單調性是獨立約束。T8 的 (b) 本來就標為「經交通世界的接線檢查」，這裡再說明低界的不獨立。

### 3.6 社會力參數的適用範圍

- K-124（τ = 0.5 s）三個獨立來源一致，信心最高；
- K-125、K-126（行人—行人互斥）來自**逃生恐慌**，作者自述沒有適用資料；影片校準的 S-04 表 1 數值差異大且有各向異性項（V-12）；
- K-127、K-128（牆）是步行群體校準，但單位沒印出；
- 沒有任何值來自台灣穿越道。**G16 因此只能標「部分」**（計畫 D9）。

### 3.7 計畫寫「Moussaïd 等 2009」

Moussaïd 等 2009（Proc. R. Soc. B）是視覺啟發式模型，不是社會力形式，提供不了 A、B（U-12）。本登記改引同作者的 2010 PLoS ONE（S-03），它用社會力形式並給 τ、牆的 a、b、期望速度分布。

## 4. G9 的帶與公式（在任何 v0.7 執行之前固定；T8、T9 照此實作）

### 4.1 車撞行人的拋出距離（T8）

- **帶公式：** `physics/ragdoll-check.mjs:30-35` 的 Searle 帶（K-169）：`low = (η·v)²/(2·μ·g)`、`high = v²·(1 + μ²)/(2·μ·g)`；μ = 0.6（K-163）、g = `physics/weather.js` 的 `G`；通過條件 `throw ≥ low` 且 `throw ≤ 1.1 × high`。
- **速度與車前型：** 30、40、50 km/h × `car`、`suv`，共 6 列（K-165、K-166）。
- **拋出距離定義：** K-168。
- **列的狀態：** `pass`、`fail`、`skipped`、`unavailable` 四種；`unavailable` 列格式 `{ id, source, reason, retrieved }`；帶外**如實記 fail**，不改帶、不改模型。
- **Evans & Smith 帶：** unavailable（K-170）。
- **其他通過條件（結構性，不是帶）：** 8 s 內靜止（K-160）、躺平高度 ≤ 0.6 m（K-161）、拋出距離隨撞擊速度單調增。

### 4.2 NHTSA 轉接器等價（T8 (a)）

引用 v0.6 T5a 的轉接器等價比較函式，容差 1e-9（K-123）；缺資料就 `skipped`；**這是轉接器等價，不是新驗證**，報告這樣標。

### 4.3 車撞機車情境格（T9）

- 配置 1、2、6 的解碼：K-174；接觸偏移：K-175 [assumption]。
- 評分只用結構性檢查（K-177、K-181）；文獻帶 unavailable（K-179）。
- 護欄與燈桿：unavailable（K-180）。

## 5. unavailable 一覽

姊妹檔第 3 節列出讀不到的來源（U-01 到 U-13）與原因。登記中標 unavailable 的常數列：K-170、K-171、K-178、K-179、K-180、K-190、K-191、K-192、K-193。

## 6. 所有 [assumption] 一覽

下表自動由第 2 節的類型欄為 [assumption] 的列彙整（23 列，加 T2 增補 10 列 = 33 列）。它們都在任何 v0.7 執行之前固定，之後不因結果改。

| 列 | 值 | 任務 |
| --- | --- | --- |
| K-130 | `min_separation_ratio` = 0.5（測試用：任一 tick 兩人中心距 ≥ 0.5 × 2 × `body_radius_m` = 0.3 m） | T3 |
| K-131 | 掃掠檢查的車身外加邊距 0 m | T3 |
| K-136 | 車輛的橢圓極座標半徑 `r(φ) = a·b / √((b·cos φ)² + (a·sin φ)²)`，半軸 `a = l/2`、`b = w/2`（`l`、`w` 取車的長與寬，φ 是行人相對車縱軸的角） | T3 |
| K-138 | 對向測試：兩股各 4 人、同一穿越道、起點間隔 1.0 s；每股用 K-133 的速度規則（種子 1） | T3 |
| K-142 | 到達順序反轉：6 筆請求（id 以 `ped-<crosswalk>-0001` 起）正序與反序各一次，比對同 id 的位姿 | T3 |
| K-143 | 群體測試的時長 120 s | T3、T4 |
| K-147 | `critical_gap_margin_s` = 2.0 s | T4 |
| K-148 | `yielded_speed_mps` = 0.5 m/s | T4 |
| K-149 | `step_off_latency_s` = 3.0 s（測試用上界；規則內建，車已讓行後行人在此時間內下車） | T4 |
| K-151 | 開啟對關閉的比較（種子 1 到 12、1800 s、K-155 的三個設定共 36 組合計）：完成數 `on ≥ 0.98 × off`；`max_pedestrian_pending_age_s` 的合計最大值 `on ≤ off` | T4 |
| K-154 | 每穿越道與每進口的同義量測：同一個 300 s 套在子集 | T2 |
| K-156 | `pending_age_bound_s` = 300 s（`max_pedestrian_pending_age_s` 的判準）；等待年齡從事件 `pedestrian_requested` 到 `pedestrian_crosswalk_enter` 或 `spawn` 算 | T2、T4 |
| K-157 | 停滯原因分類與優先序：`exit_blocked` > `pedestrian_band_wait` > `queue` > `other`；定義寫在 `lockupMetrics` 的註解 | T2 |
| K-158 | 正向對照：套件長 900 s；從 60 s 起把一輛下游車的速度上限設為 0；量測必須報 `longest_no_completion_s ≥ 300`（K-153） | T2 |
| K-159 | 掃描設定 `ped2`：`pedestrianScale` 2（其餘同 `default`） | T2、T4 |
| K-165 | 撞擊速度集 30、40、50 km/h | T8 |
| K-166 | 車前型 `car`、`suv` | T8 |
| K-168 | 拋出距離的定義：人體靜止時髖點（`points_m[2]`）相對首次接觸時行人重心位置，沿車頭方向的位移 | T8 |
| K-175 | 接觸偏移的數值：OV 角接觸點 = 45° 切點（OV 的圓角半徑取 0.3 m）；OV 側接觸點 = 自前端起 1/4、1/2、3/4 車長；MC 前接觸使 MC 中線通過 OV 接觸點的鉛垂線；MC 側接觸取軸距中點（配置 1）；配置 6 的 MC 參考點 = 前懸吊最外側（取前輪軸向外 0.3 m） | T9 |
| K-176 | 車型：OV 用 `car`；MC 用 `motorcycle`（騎士結果由車輛 id 雜湊抽樣） | T9 |
| K-183 | 測試：移動車以 < 0.5 m/s 側向擦過靜止車（`condition` 為 `lateral_brush`）；靜止車連續兩個框架位置逐位元相同 | T6 |
| K-185 | 禁止樣式：`<local-mount>/`、`<home>/`、`/tmp/claude`、任意 IPv4、任意電郵、`<user>`、`<user>`、`<user>`、`<board-url>`、`NATIVE_BUILD_LOCK`、`thermal-run`、`.verification` | T12 |
| K-186 | 改寫表（只套文字文件）：本機 repo 根路徑 → `<repo>`；家目錄 → `~`；runner 位址 → `<runner-host>`；帳號與看板代號 → `<user>`；`<board-url>` URL 整段 → `<board-url>`；`thermal-run` 與 `NATIVE_BUILD_LOCK` 的路徑 → `<thermal-run>`；可執行檔（`.mjs`、`.js`、`.py`、`.sh`、`.cpp`、`.h`）永不改寫 | T12 |
| K-232 | 每進口與每穿越道的停滯段定義（有東西在等的條件） | T2 |
| K-234 | 車—行人互等的定義與 300 s 持續門檻 | T2 |
| K-235 | 等待原因歸屬與主因（容量限制、車輛限制） | T2 |
| K-236 | 停滯原因分類的快照規則 | T2 |
| K-237 | 核心正向對照 PC-A、PC-B 與選車規則（與 K-158 原文的差異） | T2 |
| K-239 | 三種結論的判定規則 | T2、T4 |
| K-240 | 合成單元測試的輸入 | T2 |
| K-241 | 停滯的根因欄（事後增補） | T2 |
| K-242 | K-239 的增補（事後增補） | T2、T4 |

### 6.1 形式上的 [assumption]（不是一列常數，但同樣在執行前固定）

1. V7-01 省略接觸時的體力與摩擦項（S-01 的 `k`、`κ`）：0.1 s 步長下 `k` = 1.2·10⁵ 數值不穩，且本版只做不擁擠的穿越道；省略後行人重疊由 K-130 的測試報告，不由力阻止。
2. V7-01 用牆的形式（K-127、K-128）當穿越道可走範圍的邊界排斥，邊界不是實體牆。
3. V7-01 沒有隨機項與各向異性項（S-04 的 λ）；單一半徑。
4. V7-02 用確定性規則，不是機率；與觀察不一致，見第 3 節 3.2。
5. T8 的拋出距離定義（K-168）與 `ragdoll-check.mjs` 的 `throw_m` 不完全相同。
6. T9 的接觸偏移數值（K-175）。

## 7. 計畫與程式的不一致（供控制者決定要不要改計畫）

1. **車輛排斥參數有出處（第 3 節 3.1）：** 計畫與 R3 說整組 [assumption]；實際 S-05 表 4 有 A_V、B_V。登記已採用，計畫的 T3 測試與 `veh_a`、`veh_b` 的來源敘述要更新。
2. **V7-02 的確定性規則與觀察不一致（3.2）：** 計畫「U2：確定性（建議）」的理由之一是「係數讀不到」；實際 S-06、S-07 有免費係數表。確定性仍是合理的最簡形式，但理由要改成「規則可重現、構造上排除互等、G27 還沒簽核分布」，不是「係數讀不到」。
3. **計畫寫 Moussaïd 等 2009（3.7）：** 改引 2010 PLoS ONE。
4. **計畫寫 Zeng 等：** 付費（U-11），改引同作者群的 S-05。
5. **Evans & Smith 的帶：** 計畫「T1 填（SWOV）」，實際不可得（U-01）；T8 只有 Searle 帶。
6. **行號漂移：** 計畫寫行人速度在 `sandbox-package.mjs:493-495`；本分支速度在 `:497`（區塊 `:488-497`）。計畫寫 `world.cpp:296`、`:5209` 的舒適減速度：本分支兩處原文一致，行號相同。計畫寫 `kTolerance` 為「repo 既有常數」未指檔案；本分支 `world.cpp:32` = 1e-8（另有 `merge_arbiter.cpp:14`、`merge_guard.cpp:13` 同值）。計畫寫 `world.cpp:7498` 的 `pending` 欄位等行號，T0 Step 1 要重驗，本任務沒有逐一核對。
7. **`ragdoll-check.mjs` 的行號：** 計畫寫 `MU` 在 `:18`，`brake_mps2: 7` 在別處；本分支 `MU` 在 `:16`、`brake_mps2: 7` 在 `:20`、帶在 `:30-35`、靜止判準在 `:62`、`:64`（計畫寫 `:62,64`，相符）。
8. **「鎖死掃描」的種子：** 計畫沿用 G20 的 12 種子；G20 把其中 6 個當留出。本版是合成情境、沒有擬合，所以不構成資料洩漏，但登記（K-155）寫明。
9. **S-07 與 S-10 的讓行比例不是母體率：** 不得拿來當 V7-02 的驗收數字。
10. **沒有**用到任何付費來源、註冊、偽裝使用者代理；所有請求只帶標準預設標頭，沒有個人資訊。

## 8. 沒有做的事

- 沒有改任何程式、沒有建置、沒有跑任何模擬或測試。
- 沒有讀 `research/fixtures/` 的任何資料內容；沒有讀安坑 05-05、05-12、05-19 與 NGSIM。
- 沒有安裝任何東西；PDF 用本機既有的 `pdftotext`、`pdftoppm` 讀。
- 沒有改 `docs/status/*`、`docs/realism-goals.md`、`CLAUDE.md`、`AGENTS.md`。
- 沒有擬合；沒有 push 或 merge。
- 沒有逐一重驗計畫引用的所有行號（T0 Step 1 做）。
- Evans & Smith、PCDS、ESV 25-0090、HCM 的 `t_s`、latency 中位數、Zeng 2014、起步延遲：讀不到，標 unavailable，沒有用記憶補。
- MCCS 的 14 卷補充報告與資料檔沒有開（T7 的範圍）。
