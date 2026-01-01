# G27 第 1b 期盤點閘門（Task 0）

日期：2026-11-27。基準：e202746（G26 已合併；`studio/sandbox/kinematics.js` 存在，`engine.js` 中 `this.rearAxle` 出現 31 次）。

這份檔案列出第 1b 期要修改的每個函式、它在 e202746 的行號，以及涵蓋它的盤點列。只記錄，不提議。新規則寫在盤點 `docs/superpowers/research/2026-11-26-g27-rule-inventory.md`：沙盒 S-78～S-96（§2.24，19 條），研究核心 C-83～C-92（§2.19，10 條），全部待簽核（第 1b 期盤點閘門）。既有列的更正與補充寫在 §2.19、§2.24 的「既有列的補充」。

計畫裡的 `engine.js` 行號早於 G26。下表依函式名稱找出目前位置（裁定 P1b-R0b）。G26 的 S-56～S-77 只引用，不重複。

## 1. 沙盒

### `studio/sandbox/engine.js`

| 函式 | 行號（e202746） | 涵蓋的列 |
| --- | --- | --- |
| `constructor` | :271-348 | 第 4 節、S-80（串流種子與建構時的抽取）、S-82（缺鍵時的值）、S-12 |
| `route` | :440-492 | S-84（停止位置的關聯）、S-85（停止線重複計入）、S-22 |
| `sampleHeadway` | :494-499 | S-12 |
| `onRulesChanged` | :537-560 | S-95；第 4 節原列 `:512` 現在是 `:553` |
| `spawnVehicles` | :834-890 | S-13（`:882`）、S-14（`:886`）、S-80、S-93；第 4 節原列 `:798` 現在是 `:842` |
| `bodyFor` | :893-895 | S-81 |
| `oncomingAtEntry` | :905-914 | S-93 |
| `typeMix` | :915-924 | S-82 |
| `spawnAgent` | :927-959 | S-80、S-43（第一次分心間隔 `:945`）、S-56（生成位置 `:933`、`:936`）、S-27、S-32（lanePreference、`defaultOffset`）、隱含規則第 6 條（車長 ±3%） |
| `homeOffset`、`defaultOffset` | :962-966、:968-972 | 只有幾何；沒有新規則 |
| `spawnPedestrians` | :974-987 | S-24、S-94 |
| `addPedestrian` | :990-1009 | S-94 |
| `recordHistory`、`perceived` | :1012-1026、:1029-1045 | S-45 |
| `edges` | :1062-1085 | S-78 用到的 leftBorrow、right；寬度另見 S-64 |
| `perceptionRadius` | :1091-1094 | S-78 |
| `observeNeighbors` | :1096-1132 | S-79、S-44（雜訊在 `:1117`） |
| `isBlockingObject` | :1134-1139 | S-87 |
| `mergeStandoff` | :1144-1157 | S-87、S-17 |
| `passPedestrian` | :1163-1171 | S-22、S-23 |
| `probeClear` | :1175-1188 | S-17、S-72 |
| `driverLimits`（包裝） | :1191-1196 | S-92、S-49 |
| `decide` | :1198-1595 | 見下表 |
| `integrate` | :2583-2686 | S-60、S-61、S-62、S-31、S-36、S-55（`:2615`、`:2638-2645`）、S-26（`:2666-2684`）、S-85 |
| `riderOutcome` | :2831-2870 | 第 4 節（騎士事故結果的亂數，`:2832`；事故結果，不是行為規則）。Task 3 改它的抽樣 |

`decide` 的分段：

| 段落 | 行號 | 涵蓋的列 |
| --- | --- | --- |
| 感知半徑、觀察 | :1203-1205 | S-78、S-79 |
| 天氣上限、彎道 | :1213-1215 | S-92、S-86、S-04、S-47 |
| 前車迴圈 | :1234-1278 | S-71、S-87、S-01、S-17、S-52、S-53（`:1206`、`:1233-1240`） |
| 窄路會車、對向侵入、倒車中止 | :1292-1337 | S-34、S-35、S-64、S-88 |
| 繞行、鑽縫、借道通過門 | :1339-1414 | S-28、S-29～S-33、S-89 |
| 停止位置（號誌、讓路、STOP、紅燈右轉、黃燈、紅燈） | :1420-1473 | S-05、S-06（`:1465-1471`）、S-07（`:1472`）、S-08～S-11、S-16（`:1432`）、S-50（`:1433-1460`）、S-96（`:1449-1458`）、S-84、S-85、S-90 |
| 衝突點 | :1488-1501 | S-18～S-20、S-41（`:1494-1496`）、S-42、S-90 |
| 行人穿越道 | :1506-1529 | S-21、S-22、S-23、S-90 |
| 縱向加速度 | :1533-1550 | S-01、S-02（`:1549`）、S-49（`:1533-1537`） |
| 前挪、往前滾 | :1552-1567 | S-57、S-58 |
| 腳本緊急煞車 | :1568-1575 | S-46、S-91 |
| 分心 | :1576-1581 | S-43 |
| 倒車、夾限、等候原因 | :1582-1584 | S-03（`:1583`）、S-90 |
| 側向 | :1587-1594 | S-59 |

G26 的列引用如上表：S-57～S-59 在 `decide`，S-60～S-62 在 `integrate`，S-71 在前車迴圈，S-72 在 `probeClear`，S-52、S-53 在 `decide`（`:1206`、`:1233-1240`）。S-63、S-64、S-66～S-70、S-74 在這次沒有讀的函式（`continueManeuver`、`resolveMeeting`、`lateralClear`、`passOption`、`kinLateralClear`），S-65、S-73、S-75～S-77 在 `kinematics.js`。G26 列寫的 `engine.js` 行號也不是 e202746 的位置，例如 S-71 寫 `:1166-1196`，前車迴圈現在在 `:1234-1278`；S-72 寫 `:1127-1133`，`probeClear` 現在在 `:1175-1188`。本閘門沒有改舊列的行號。

### 其他沙盒檔案

| 檔案與函式 | 行號 | 涵蓋的列 |
| --- | --- | --- |
| `profiles.js` `driverProfile` | :33-57 | S-25（`:53`）、S-40 系列、S-43、S-44、S-45、S-80、S-82 |
| `profiles.js` `pickType`、`pickIndex`、`drawBody` | :70-79、:100-104、:189-225 | S-81 |
| `profiles.js` `bodiesOf` | :108-127 | 只有幾何；沒有新規則 |
| `path.js` `crossings`、`insideRanges` | :110-135 | S-85 |
| `path.js` `segmentIntersection`、`pointInPolygon` | :137-160 | S-85 |
| `scenarios.js` `COMMON_SETTINGS` | :5-35 | 第 5 節、S-82 |
| `scenarios.js` `sceneScenario.create` | :522-560 | S-83 |
| `scenarios.js` `settingsFor` | :565-569 | S-82 |
| `scenarios.js` crash 腳本 | :509 | S-46、S-91 |
| `physics/traffic.js` `friction`、`driverLimits` | :41-46、:50-68 | S-47、S-49、S-92 |

## 2. 研究核心

| 檔案與函式 | 行號 | 涵蓋的列 |
| --- | --- | --- |
| `corridor-world.mjs` `validateCorridorManifest` | :132-154 | 只有驗證；沒有新規則 |
| `corridor-world.mjs` `prepareScenario` | :189-502 | C-41、C-88（`:346-351`）、C-07（前車時距 `:261-262`） |
| `corridor-world.mjs` `reserveOccupancy` | :504-526 | C-03、第 6 節（`:512`） |
| `corridor-world.mjs` `canReceive` 與輔助函式 | :750-807 | C-45、C-61 |
| `corridor-world.mjs` `closedGate` | :851-875 | C-08、C-104 |
| `corridor-world.mjs` `signalSetbackGate` | :940-961 | C-14（補充） |
| `corridor-world.mjs` `gateAhead` | :963-1016 | C-85 |
| `corridor-world.mjs` `yieldApproachLimit` | :1023-1032 | C-23（更正） |
| `corridor-world.mjs` `recordSafetyBrake` | :1229-1235 | 只有事件輸出；沒有新規則 |
| `corridor-world.mjs` `filteringStoppingClearance` | :1293-1301 | C-83 |
| `corridor-world.mjs` `crossingPreviewLimit` | :1307-1333 | C-77 |
| `corridor-world.mjs` `centeredGates` | :1335-1369 | C-85 |
| `corridor-world.mjs` `signalEntryPlan` | :1383-1393 | C-54（補充）、C-34 |
| `corridor-world.mjs` `openingAccelerationFactors` | :1409-1424 | C-87 |
| `corridor-world.mjs` `prepareCenteredBatch` | :1434-1528 | C-05（補充）、C-61 |
| `corridor-world.mjs` `advance` | :1566-1742 | C-05（補充）、C-03、C-48；`motionStep` 在 `:1681` |
| `corridor-world.mjs` `restoreFlowAgent`、`validateFlowFootprints` | :1874-1900、:1902-1921 | 只有狀態還原與驗證；沒有新規則 |
| `corridor-world.mjs` `step()` 的車輛迴圈 | :3005-3076 | C-32、C-84（`transferCap`，`:3048-3052`）、`road_failure_hold`（`:3043`） |
| `corridor-yellow-commitment.mjs` 全檔 | :1-51 | C-54（補充） |
| `corridor-longitudinal.mjs` 全檔 | :1-33 | C-01～C-05、隱含規則第 1 條（不另列） |
| `corridor-leader-braking.mjs` 全檔 | :1-53 | C-03（補充）、C-07、C-87 |
| `corridor-trait-draw.mjs` | :11-15 | C-41 |
| `corridor-driver-profiles.mjs` | :13-56 | C-41（補充） |
| `corridor-queue-start.mjs` 全檔 | `planStart` :48-69、`compileLognormalPosition` :105-297 | C-15a、C-15b（補充）、C-89～C-92 |
| `amit-signal-motion.mjs` `confirmedOnsetStep`、`queuedAtGreen`、`findLeader`，與常數 | :54-69、:76-80、:87-96；常數 :5-14、:99、:105 | C-89～C-92 |
| `corridor-red-behavior.mjs` | :6-57 | C-34（補充） |
| `corridor-stop-controls.mjs` 全檔 | `plan` :56-80 | C-35（補充） |
| `corridor-stop-setback.mjs` 全檔 | :1-73 | C-13 |
| `corridor-lane-change.mjs` `beneficialLeader`、`willingToCross` | :397-420、:422-427 | C-86、C-36（補充） |
| `corridor-merge-guard.mjs` `reserve` | :462-477 | C-124 |
| `corridor-waiting-transfer.mjs` `advanceWaitingTransfer` | :215-231 | C-75、C-84 |
| `corridor-native-occupancy.mjs` `advanceNativeCenteredBatch` | :168-363 | C-61、C-126、C-127 |
| `native/core/longitudinal.cpp` `moving_leader_speed`、`solve_longitudinal`、`advance_longitudinal_vehicle` | :60-77、:81-91、:93-101 | C-03（補充）、C-01（補充）、隱含規則第 1 條的 C++ 雙胞胎（`:96`） |
| `native/core/longitudinal.cpp` `advance_centered_batch` | :183-465；其中 `can_receive` :280-327，匯流、路徑與號誌保留 :386-428 | C-61、C-126、C-127、C-45（`can_receive`） |
| `native/core/node_binding.cpp` `solve`、`advance_longitudinal` | :184-207、:859-885 | 只有參數轉換；沒有新規則 |

## 3. 執行確認

S-85 的計數是在 e202746 以 JS 模式（Node 24，`JUNCTION_NATIVE_CORE` 未設）建構內建 junction 場景、預設設定後，數需求的 84 個路線選項（不同的路線 12 條）上的停止位置得到的：非虛擬 168 個，重複 84 個。窄路、障礙、crash 場景沒有停止位置。`red_light_violation` 記兩次也以執行確認（同一模式，junction 場景、seed 3、`fidelity: "detailed"`、`redRunner: 1`，2400 步）：46 次事件對應 23 次不同的（tick, 車, 停止線）越線，`stats.violations` 是 46。S-85 列出的其他後果（STOP 計時加兩次、紅燈右轉不完成）是由程式推導的，沒有以執行確認。

## 4. 沒有讀的部分

- 其他場景的 `create`（`sceneScenario` 以外）沒有讀；S-80 只說明它們拿到 `rng`。
- `corridor-lane-change.mjs:260`（`compileLaneChanges` 內更新近期速度的地方）沒有讀；C-86 只記它用同一個 `SPEED_DECAY_SECONDS`。
- `engine.js` 的 `idm`（:145-154）不在 Step 2 清單，但讀了；它的下限寫成 S-01 的補充。
- 沒有讀任何 research 或 fixtures 的資料檔。
