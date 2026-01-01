# UI-2 任務 1：C++ 核心能力探測

日期：2026-12-07。範圍：用 C++ 核心（`junction_core_cli`）實測每一種路口管制與每一種事件，結果決定編譯器（UI-2）與蓋路畫面（UI-3、UI-4）開放哪些選項。

## 結論

1. **七種管制、四種事件，核心全部接受並且行為合理**；沒有任何一種需要在畫面上灰掉（「C++ 核心尚未支援」）。`native/core/world/README.md` 的「Remaining Gaps」列出 STOP、四向停、讓行、紅燈右轉、封道事故尚未完成，與實測不符，是過期說明。
2. **但核心有三條載入規則，編譯器必須遵守**（探測時被拒收才發現）：
   - 任何一條帶 `conflict_movement_ids` 的動線，它和它的衝突動線**都要有管制**（號誌、停止、讓行、無號誌路口規則、人行道其一），否則整份套件被拒收：`conflict must join controlled movements`。所以「無管制」不能附衝突清單；不附就是兩車對撞（表中 `control-none-no-conflicts`）。
   - 停止線沒有任何管制綁定就被拒收：`unbound stop line`。編譯器只輸出有管制的進口的停止線。
   - 「停」只管停；要讓行必須另寫 `yield_rules`（`control-stop` 被拒收，`control-stop-yield` 通過）。
3. **核心不依動線曲率限速**：`curvature-free` 中車輛以 12 m/s（期望速度）通過約 4 m 半徑的右轉，側向加速度約 34 m/s²（v²/r，計算值），不合理。`movement.speed_limit_mps` 欄位有效（`curvature-limited`，設 3 m/s 車就煞到 3 m/s 過彎）。**填多少沒有出處，這一版不臆測**：編譯器預設不填，改在驗證報告對半徑小的彎道警告「核心不依曲率限速，車輛會以期望速度過彎」，讓使用者自己填 `speed_limit_mps` 或之後由主線補。
4. 重播決定性：全部探測重跑兩次，成功者的重播 SHA-256 完全相同。

## 方法

- 路網：四向十字路口，每臂一進一出各一車道（右駕），臂長 60 m，路口方框半徑 6 m，車道寬 3.5 m（**假設**，探測用）；轉彎路徑是二次曲線，衝突清單由取樣點距離小於 2 m（**假設**）判定。只供探測，不是編譯器的幾何。
- 每個探測 600 刻（60 s，每刻 0.1 s），1 至 4 輛車，期望速度 8 m/s（天氣與曲率探測 12 m/s）。
- 產生器：`studio/builder/capability-probe.mjs`（`--out DIR --run`）；用 `JUNCTION_CORE_CLI` 執行，本機經 `thermal-run` 單核心包裝。
- 核心執行檔 SHA-256：`3f4d7e4dcded7f4cf3afa66abe4eece3ada15522df97b13442c4954b74a83994`。
- 套件雜湊：套件資料夾內檔案（依檔名排序）的「檔名＋內容」連續 SHA-256。重播雜湊：核心輸出的 JSONL 全檔 SHA-256。
- 「合理」的判準：車輛停在停止線或障礙前、通過順序與規則一致、不憑空消失；沒有拿真實資料校準，不代表數值正確。

## 管制

| 探測 | 核心 | 觀察 | 對編譯器的意思 | 套件／重播 SHA-256（前 12 碼）|
|---|---|---|---|---|
| 無管制（`control-none`）| 拒收 | 結束代碼 1：`conflict must join controlled movements`。兩條衝突動線都必須帶某種管制，否則核心不載入 | 不能直接用。編譯器對「無管制」不寫衝突清單（見下一列） | 24dbde8a5518 ／ （無重播） |
| 無管制（不寫衝突清單）（`control-none-no-conflicts`）| 接受 | 兩車路徑交叉，沒有任何讓行；在路口互撞（`contact` 1 次、兩車 `vehicle_disabled`），之後停在路上 | 行為符合預期（沒有管制就會撞）。可選，但驗證要警告「交叉動線沒有任何讓行規則，車輛會互撞」 | dda005da2130 ／ 42bcd128a521 |
| 停（只有 S 一條動線，無衝突）（`control-stop-alone`）| 接受 | 單一動線：停在停止線 1.0 s（`stop_sign_full_stop`，最短停等設 0.6 s）後起步 | 合理 | 2c11c94f0fdd ／ 9df5f14d67e4 |
| 讓（yield_rules）（`control-yield`）| 接受 | W 直行不停；S 在停止線前等約 0.7 s（`wait_reason: yield`，事件 `yield_pass`）W 通過後才走 | 合理 | a14a1e0c0cc6 ／ dea88afb3afe |
| 優先道路（tw_article_102 無號誌路口規則）（`control-priority`）| 接受 | `unsignalized_junctions`（`tw_article_102`，幹道 W、E 對支道 N、S）：S 等 W 通過（`junction_stop`、`conflict`），與讓行規則結果一致 | 合理；和「讓」的差別是核心依條文自己推讓行關係 | 53bdf4f9659e ／ f432d2e101f4 |
| 停（stop_controls）（`control-stop`）| 拒收 | 結束代碼 1：同 `conflict must join controlled movements`（S 有停止管制，W 沒有任何管制，兩者衝突） | 停止管制只管停，不管讓；必須另配讓行規則 | c06766ce679b ／ （無重播） |
| 停＋讓（`control-stop-yield`）| 接受 | S 先停（`stop_sign_full_stop`），再等 W 通過（`yield`），共停約 1.6 s 後起步；W 不停 | 合理；這就是「停」的編法 | 9f619d0002cc ／ 53d0dd9f61cd |
| 四向停（all_way_stops）（`control-all-way-stop`）| 接受 | 四向各一車；四車依序通過（離場刻 201、238、275、312），每車都有 `stop_sign_full_stop`，等候原因 `all_way_stop` | 合理；同時到達時的先後規則沒有查證（先到先走以外的細節不下結論） | f7bb1a693abb ／ 3b58561f7318 |
| 號誌（red-green-cycle-v1）（`control-signal`）| 接受 | `red-green-cycle-v1`：W 紅燈到達停到第 100 刻轉綠才走；S 停到第 300 刻；在綠燈尾（第 150 刻出發，約第 225 刻到線）到達的車等下一個週期 | 合理 | 6882cf783ec0 ／ 2227487a93e7 |
| 號誌（逐段時間表 red/yellow/green）（`control-signal-intervals`）| 接受 | 逐段時間表（含黃燈）：W 停到第 100 刻；S 停到第 250 刻；黃燈期間沒有車闖入 | 合理 | d17dc2fdb83e ／ 4e8c98a28656 |
| 紅燈右轉（right_turn_on_red）（`control-rtor`）| 接受 | 全紅，S 右轉車停約 0.5 s（`right_turn_on_red_full_stop`）後在紅燈下右轉通過，第 190 刻離場 | 合理；台灣是否允許紅燈右轉是規則問題，編譯器要有開關，預設不開 | ceb1be5c7965 ／ f79d9d2fb591 |
| 紅燈右轉對照（無規則）（`control-rtor-baseline`）| 接受 | 同路網但沒有 `right_turn_on_red` 規則：車停在紅燈到第 400 刻轉綠（`wait_reason: signal`）才右轉 | 合理，作為上一列的對照 | 3e3c9ee4e78e ／ 81f0977bd526 |

## 事件

| 探測 | 核心 | 觀察 | 對編譯器的意思 | 套件／重播 SHA-256（前 12 碼）|
|---|---|---|---|---|
| 封道（closures.json）（`event-closure`）| 接受 | `closures.json`：in-W 在第 10 至 300 刻封閉，第 20 刻要進場的車直到第 301 刻才出現（事件 `lane_closed`、`lane_reopened`） | 合理（車在封閉期間不進場） | 8fc6ff0a9ec0 ／ 4a638fb7ad36 |
| 封道（下游車道）（`event-closure-downstream`）| 接受 | out-E 封閉：W 車開到停止線前停下等候（`wait_reason: closure`，停止點同紅燈），第 300 刻重新開放後通過 | 合理 | 842ad587f615 ／ 6abf8706f022 |
| 故障車（外部物理 disabled）（`event-breakdown-physics`）| 接受 | 外部物理輸入：先 `moving`（速度 0）五刻，再 `disabled` 一次；後車停在其後約 1.7 m，`wait_reason: disabled_vehicle`，單車道無法繞過 | 合理；需要 `external_flow`、`synchronous-v1` 與逐刻的 `actions.jsonl`。順序不對會被拒收（`Unknown, settled or duplicate vehicle`） | e7c6f28ea854 ／ 34efbb4a4cb8 |
| 故障車（map.roadside_stops obstruction）（`event-breakdown-roadside`）| 接受 | `map.roadside_stops`（`kind: obstruction`，橫向偏移 0）：後車停在其後等候（`roadside_stop`），障礙不會自己消失除非設 `clear_tick` | 合理；比外部物理簡單，不需要逐刻輸入。這是編譯器「故障車」的首選 | d5eaa430682f ／ 85c39214b859 |
| 事故封閉（物理輸入 road_incidents closed）（`event-road-incident`）| 接受 | 物理輸入 `road_incidents`（`effect: closed`）第 50 刻封 in-W、第 300 刻解除：車等候（`road_failure`）後通過 | 合理；與 `closures.json` 功能重疊，只有需要事件類別時才用 | aeedbe13521d ／ 6b06e2772ab9 |
| 行人（crosswalks + pedestrians.json）（`event-pedestrian`）| 接受 | `crosswalks` + `pedestrians.json`：行人（1.4 m/s）在第 20 刻自 y=-6 出發；車在人行道前約 2 m 停下，行人離開車道後起步，比對照晚約 3.5 s 離場 | 合理 | 6e74234cd28a ／ 2f8eaf279e36 |
| 行人對照（無行人）（`event-pedestrian-baseline`）| 接受 | 同路網沒有行人：車不停 | 對照 | a608032d9e5a ／ b430ed72f848 |
| 天氣對照（晴）（`event-weather-baseline`）| 接受 | 12 m/s 接近紅燈，約第 88 刻停在停止線前（車心 -8.3 m） | 對照 | 0e2194bf26e1 ／ 370a0a52e748 |
| 天氣（雨：ambient grip 0.5、能見度 80 m）（`event-weather-rain`）| 接受 | `weather.json` 的 `ambient`（雨 30 mm/h、抓地 0.5、能見度 80 m，**探測用的假設數值**）：加速較慢、最高只到 8.3 m/s（期望 12），煞車較早較緩，約第 120 刻停下 | 合理（有影響，方向正確）；數值大小沒有驗證 | 0c52b2d269b0 ／ 2c7b35f5df90 |

## 曲率與速度

| 探測 | 核心 | 觀察 | 對編譯器的意思 | 套件／重播 SHA-256（前 12 碼）|
|---|---|---|---|---|
| 轉彎速度（無 speed_limit_mps）（`curvature-free`）| 接受 | 右轉動線約 4 m 半徑，期望 12 m/s：車以 12 m/s 原速通過，沒有因曲率減速 | **核心不依曲率限速** | 5515c12b680a ／ 61150edc2184 |
| 轉彎速度（movement 設 speed_limit_mps 3）（`curvature-limited`）| 接受 | 同上，`movement.speed_limit_mps = 3`：車在進入路口前煞到 3.0 m/s，過彎維持 3.0 m/s | 欄位有效；填多少沒有出處，不臆測 | 867983501a05 ／ ee86351afc12 |

## 事件在編譯器裡的編法

| 場景檔事件 | 編成 | 備註 |
|---|---|---|
| 封閉車道（起訖時間）| `closed_loop.closures` 指向的 `closures.json`：`{lane_id, tick, until_tick}` | 最簡單；車在上游停線等候 |
| 故障車停在車道 | `map.roadside_stops`：`{id, type, kind: "obstruction", lane_id, s_m, lateral_offset_m: 0, clear_tick?}` | 不需要逐刻輸入；`clear_tick` 可選。限制：`s_m` 距車道兩端各至少半個車長 |
| 行人穿越 | map 加 `crosswalks`（`path_m` 兩點、`conflict_movement_ids`）＋ `pedestrians.json`（`id`、`crosswalk_id`、`tick`、`speed_mps`、`direction`）| 人行道只支援兩點直線 |
| 天氣 | `closed_loop.weather` 指向的 `weather.json`：`{ambient: {condition, rain_mm_h, grip_scale, visibility_m}}` | 數值要使用者填，沒有預設值 |

故障車的「外部物理」做法（`event-breakdown-physics`）也能用，但需要整份套件改成 `external_flow` 與逐刻 `actions.jsonl`，編譯器不採用。

## 沒有探測的項目

- README 另列的閃光號誌、允許左轉、黃燈承諾、號誌停止線後退、救護車優先、停車與公車站：沒有測，也不開放。
- 限制：只測了單車道、單一路口、1 至 4 輛車、單一種子；多車道、長排隊的行為不在這份結論內。
- 重播都在 Studio 以外直接檢視 JSONL 數字，沒有看 3D 畫面。

## 完整雜湊

| 探測 | 套件 SHA-256 | 重播 SHA-256 |
|---|---|---|
| `control-none` | `24dbde8a55189a679e2f96e802e2f2e4a2c338d2f87069efd3f39a31a87b8fe9` | （核心拒收，無重播） |
| `control-none-no-conflicts` | `dda005da2130e9bd6808ab0855341a63cd54fb14b6753a091ed11b712831d691` | `42bcd128a52164e1644dc9388abab1e21bde27d588cd5e4289788cb2b1ba9110` |
| `control-stop-alone` | `2c11c94f0fdda64999cf1b99cb148920de3c74a2af2bdc2636d2456279ab4d5f` | `9df5f14d67e4bef95f3357f0c81def8ac068694b3993d9a0abdcddcf5138de2e` |
| `control-yield` | `a14a1e0c0cc608c8e93b5a3bb000107600f6c4ae90f7fe3b4dfd683e61fe1c70` | `dea88afb3afe34955312b8133503bf26a7854abd221243979a7fb1ed52dd915d` |
| `control-priority` | `53bdf4f9659e9b9a43a28af704b61189852dd41d6670675f29075113d1c69a4c` | `f432d2e101f4db1f307752df710cd87ae2e3ddca0b1fd5d5de9307d968749867` |
| `control-stop` | `c06766ce679be3c7596a0bb8ffbb14f078b3c7e442b3d6fc75725ad50cfe2f16` | （核心拒收，無重播） |
| `control-stop-yield` | `9f619d0002cc69c8f34f8f382420c90d104f6e230c666f34d7e5788df8b1a2dc` | `53d0dd9f61cd6b806983ac24435e21e94a88bfdd7237d8e8e0f59025c3c1a3dd` |
| `control-all-way-stop` | `f7bb1a693abb98db53199f49dcb7ce9de50549409ce1d81dbf6161e8caa59b6f` | `3b58561f73188046de7a14f5f90bf6efdad832849574fd1c2b261e63431c8277` |
| `control-signal` | `6882cf783ec0db1d868401cb8076387132183ba702adb73beca172253ba85e3d` | `2227487a93e73eeb931b54e32d6f74e0cd1a38f1323927a9efb44aa205f1baa3` |
| `control-signal-intervals` | `d17dc2fdb83ead7147c6537403905f85531ab8279121ff4e0aefdedad60a3720` | `4e8c98a28656343973fca26ae1d8b3c3d61e65ce0764388a43ef7288fba35e6f` |
| `control-rtor` | `ceb1be5c7965cc554557c05487eb66d380d1c797fce781338ef7d0e9a9853dbe` | `f79d9d2fb5911ab4e6fbe85ad3c2092b156fe715734ea8503d52b3efb7e8094a` |
| `control-rtor-baseline` | `3e3c9ee4e78e7c4c516ee3e744cff7f0a59ea8bac252b70728cbb386e5e06bce` | `81f0977bd526eeda194439f3d15209ad55113a6529bf1039e6bdbdceea41787c` |
| `event-closure` | `8fc6ff0a9ec00190cd1426e5259a64c22d5375ba1c286ac5b6f9029d228193b8` | `4a638fb7ad36f381d7993901bac9f3958220e11d2400351b84b75a85d6034b56` |
| `event-closure-downstream` | `842ad587f615da42cc16d0758a5374f16d02c406ac475274c6adfc8811a3a9f5` | `6abf8706f0225c3be75a5c295dd91c0aedf9c1c66e124190f2a6648a0568d3b0` |
| `event-breakdown-physics` | `e7c6f28ea854356814e7330d13858b113e260ac4719eb5b0b77aa9d4bf7f7d38` | `34efbb4a4cb8cfce29a1e821b21513af1c87806b135b0a54d9b94bbc3cf21dfe` |
| `event-breakdown-roadside` | `d5eaa430682f6d170aea53db5aaf8aac2cb140a9eaedb46b64ec92dde279deb9` | `85c39214b85908ccca39c5ddfc3056c23a0f3305b01fba174f235044054509d4` |
| `event-road-incident` | `aeedbe13521d18bfd93835c90d0e7bc2d6331786ad13cd5a3dbf8177dce0e92d` | `6b06e2772ab9af6bf780cb4335a9b5186330f1069d18b0b99c7059b2db572555` |
| `event-pedestrian` | `6e74234cd28a569f48fbef9bb24e6bb14a50143aa2faae26099117bc0dd53319` | `2f8eaf279e36460066c4aa6c2812ab71da1baca6de1e29bcd1053ee7b7983242` |
| `event-pedestrian-baseline` | `a608032d9e5a9702ff5526b26202ffed212db0546aaeda7037dc238815000eff` | `b430ed72f84860f5a2dec2ca0331f8a27844e1713072d4f6fade784cbeec107b` |
| `event-weather-baseline` | `0e2194bf26e1d3c1f704863879c69a35489db313a330c12a5e9d8482f54fb191` | `370a0a52e7484b883a81734cc33e4843ecdc75576f489552631ff5ea719a38be` |
| `event-weather-rain` | `0c52b2d269b09ea22dcf817897a406d54bcb4b907c3a756bd669a2fe4606fd77` | `2c7b35f5df903362605fc850f1e6afc701d461a4044eaa4681a806a46cb0a36b` |
| `curvature-free` | `5515c12b680a15608c6af198d1c2af073da6c8f07e66fa8452e747b277be9264` | `61150edc2184c574b2fd2e049054c1edd159f2a4c4d74c8e06f78c1d4684f897` |
| `curvature-limited` | `867983501a057c2688e34ab1d1050e04bc3777bed5cb5e573593501de0c7262a` | `ee86351afc12f17b0ed53ace585bea9e7734d2529519ffc97d35091847195e23` |
