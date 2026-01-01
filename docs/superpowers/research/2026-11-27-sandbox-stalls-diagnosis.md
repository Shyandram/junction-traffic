# 沙盒停住診斷：G23、G24、G25

日期 2026-11-27。基底 `c2b2d6d`（= origin/main）；分支 `sandbox-stalls`。Node v24.22.3。

只做診斷：沒有改任何沙盒程式碼，提交只有這份文件。每一項都附候選修法，標明是純錯誤修正或需要簽核的行為規則變更；沒有建議採用哪一個。

## 0. 讀法

- 標記 `[code 檔:行]`：讀原始碼，行號是 `c2b2d6d` 的。`[measured: 名稱]`：量測，指令在 §6，腳本全文在附錄。
- 三種量測工具：
  1. 官方工具 `studio/sandbox/regress/flagger-plausibility.mjs`，沒有改。
  2. 附錄 A 的外部腳本（`stall.mjs`、`g23trace.mjs`、`g25probe.mjs`、`check68.mjs`、`dump8.mjs`，後兩者也能對副本跑）。只從外面輪詢世界、讀欄位，沒有改引擎；`g25probe.mjs` 例外，它在執行期改 `zone.params.hold_setback_m` 與 `min_go_s`，只用來量測。
  3. 暫存副本上的記錄補丁（附錄 B）：`passOption()` 拒絕原因、`decide()` 的繞行入口條件。補丁只多印字，不改任何判斷。未提交。用到副本的腳本是 `stalltrace.mjs`、`classify.mjs`（以及 `dump8.mjs` 對種子 5 的一次傾印）。
- 副本與原樹一致的證據：種子 5 在副本停在 689.4 s、63 輛完成；原樹 `flagger-plausibility.mjs . 5 900 1500` 到 1500 s 仍是 63 輛。
- 場景：`obstacle`（臨停閃車），兩向 900 輛/時，`fidelity: "detailed"`（`flagger-plausibility.mjs` 的設定）。東向車道 `east` 是 A 向，西向車道 `west` 是 B 向。車道寬 3.4 m。
  - 違停貨車：`east` s = 170 m，橫向 −0.45 m，長 8.5、寬 2.5 [code scenarios.js:456-458]。橫向範圍 [−1.70, 0.80]，左側剩 0.9 m，小客車過不去，要借對向車道。
  - 施工錐 4 個：`west` s = 120 + 2.2 i，橫向 −w/2 + 0.4 + 0.35 i；拒馬 s = 131，長 6，寬 1.4 [code scenarios.js:462-467]。
  - 旗手管制範圍（兩處合併）A 向進入線 s = 165.75、出口 260.225；B 向進入線 119.775。停止位置 = 進入線 − `hold_setback_m`（預設 1.0）：A 164.75、B 118.78。範圍長 94.5 m [measured: dump8.mjs 種子 5 到 700 s，`zone geometry`]。
- T1 的設定（`regress/director-t1.mjs` 的 `T1_SETS`，`directors.test.mjs` 與 `director-t1-*.test.mjs` 使用）：`obstacle`，`fidelity: "detailed"`，旗手與 `none` 各跑一次；調校 6 種子（1、2、3、5、7、11）與留出 8 種子（4、6、8、9、10、12、13、14）各有一般與 `distractionRate: 0` 兩版，兩向 900 輛/時 600 s；壓力組兩向 1200/1200 與東 1500／西 600，6 種子 900 s。本診斷的 900/900 輛/時 3600 s 來自目標列與 `flagger-plausibility.mjs`（種子由命令列給），不屬於 T1 門檻。

## 1. 結論一覽

| 項目 | 根因 | 狀態 |
|---|---|---|
| G23 種子 8（旗手） | 範圍內兩輛機車互鎖：west-113 卡在錐群，唯一的出路（向左）被它後面的批內成員 west-463 擋住（`alongside` 縱向只差 0.018 m，或 `behind_in_corridor` 後方間距 0.03–0.22 m、需要 ≥ 0.5 m，逐 tick 交替）；west-463 因施工段禁止超車停在它後面。west-113 被 `unstick()` 判為 wedged 移出批；west-463 等候理由是 `queue`，不算 wedged，留在批內。`closing` 要批與範圍都清空才換向，且沒有逾時 | 已追蹤到程式碼與時刻（§3） |
| G24 種子 5（旗手） | 東向隊首機車 east-72 與緊貼在它後面、半個車身在對向車道的小客車 east-68 互相等候：east-68 把 east-72 當前車（橫向邊界只差約 0.03 m）而不前進；east-72 向左借道的選項被 east-68 擋住（east-68 的車頭貼在它車尾後 0–0.01 m，需要 ≥ 0.5 m；或縱向 `alongside` 邊界只差約 0.05 m，兩者逐 tick 交替）。east-68 回不去自己的車道（原位置被後車占住）。旗手之後只放 A 向：east-68 站在自己車道之外，B 向「出口沒有空間」（`closesAtOnce("B") = "runout"`），B 向在 690.15 s 之後沒有被放行（官方工具的 `hold_max_s` = 870.55 = 1500 − 629.45） | 已追蹤；與目標列「旗手照常輪流放行」不符（§2.2） |
| G24 無指揮者 | 14 個種子最後完成的時刻 367.85–2061.45 s。10 個種子追到停住後的拒絕理由：7 個種子（2、3、5、7、8、9、13）有隊首被 `passOption()` 掃過帶的 0.25 m 餘裕擋住，橫向重疊只有 0.017–0.074 m；2 個種子（1、11）是對向有靜止車擋住借道；1 個種子（14）未歸類 | 部分追蹤（§2.3） |
| G25 | A 向進入線 = 障礙群起點 [code directors.js:180]，停止位置在它上游 `hold_setback_m`；引擎對要繞過的靜止物另留 3.0 m（機車 1.0 m）加 IDM 靜止間距 [code engine.js:1208]。誰先到誰決定停車點；旗手的限制只有在退縮距離大於引擎留的距離時才會起作用 | 已確認；門檻不是固定的 3.5 m，隨車種與個別駕駛的 s0 變（§4） |

## 2. G24：違停貨車後方的隊首不開始借道

### 2.1 重現

有旗手，種子 5：

```
node studio/sandbox/regress/flagger-plausibility.mjs . 5 900 1500
```

輸出 `completed: 63`、`cycles: 31`、`hold_max_s: 870.55`。種子 5 在 689.4 s 完成第 63 輛，之後 810 s 沒有任何完成 [measured: flagger-plausibility 5 900 1500；dump8.mjs 副本到 700 s：`lastProgress=689.4`]。

無指揮者，14 個種子（`stall.mjs <root> <seed> none 3600 300`，停住 = 連續 300 s 沒有車完成，記錄最後一次完成的時刻）[measured: stall.mjs ×14，原樹 `.`]：

| 種子 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|
| 最後完成（s） | 549.55 | 439.25 | 770.45 | 1654.85 | 769.45 | 1377.10 | 626.55 |

| 種子 | 8 | 9 | 10 | 11 | 12 | 13 | 14 |
|---|---|---|---|---|---|---|---|
| 最後完成（s） | 367.85 | 369.00 | 2061.45 | 813.75 | 1847.75 | 557.00 | 867.30 |

範圍 367.85–2061.45 s，與目標列的 368–2062 s 相符。「永久」的檢查：種子 8 無指揮者連續 1200 s 沒有完成（367.85 到 1567.9 s）[measured: stall.mjs 8 none 1700 1200]。其他種子只驗到 300 s。

### 2.2 有旗手（種子 5）：時間線

下列時刻與數值來自 `g23trace.mjs`（原樹，逐步輪詢）與 `stalltrace.mjs`（副本，記錄 `passOption()`）[measured: g23trace.mjs . 5 700；stalltrace.mjs 5 flagger 640 700]。

1. 644.0 s：旗手放行 A 向（`go/A`，序號 38）。east-68（小客車）當時靜止在 s = 146.2（`queue/east-71`），隨隊列前移；664 s 在 s = 156.5。east-72（機車）664 s 在 s = 159.1、橫向 −1.33（`return` 回位中）。
2. 672.2 s：兩車同一刻各自開始借對向車道的 `swerve`。此時 east-68 在 s = 158.1（離貨車尾 5.03 m），目標橫向 2.21；east-72 在 s = 162.6，目標 1.5。在 672.0 s east-68 的選項還被 east-71 擋著（`ahead_in_corridor`，east-71 前方 17.64 m < passEnd 24.41），下一次判斷就通過了 [code engine.js:2075]。
3. 674.4 s：east-72 的車頭越過停止位置 164.75，旗手記為本批第 4 輛（`single_lane_enter`，order 4，未 committed）[code directors.js:799-818]。
4. 676.0 s：east-72 停在 s = 164.40、橫向 0.72，車頭到貨車尾只剩 0.45 m，向左 1.5 的橫移沒有完成。east-68 停在 s = 161.28、橫向 1.73，往 2.21 移。676.1 s 起 east-68 的等候對象變成 east-72（`queue/east-72`）。
5. 679.85 s：east-72 的 `swerve` 因 5 s 沒有進展被放棄，冷卻 2.5 s [code engine.js:2128-2130]。約 681 s east-68 同樣結束，停在橫向 2.18（車身 [1.28, 3.08]，中心已過車道左緣 1.7，即在對向車道）。
6. 684.75–684.8 s：east-72 停了 10 s（`STUCK_S`）。`unstick()`：它的車頭 165.3 還沒到進入線 165.75，所以不會因「已過進入線且不是 wedged」而提前返回，被移出批（`platoon` 4 → 空，`directorDropped`）[code directors.js:599-611]。
7. 此後每一次判斷（例如 688、690、692、694 s）的結果相同：
   - east-72：唯一的選項是向左借道（目標 1.5，掃過帶 [0.15, 2.10]）。east-68 的車身橫向 [1.28, 3.08]，縱向 `ds ≈ −3.14`、半長 2.295（`len = 4.59`），在 688–694 s 的每次判斷（每 2 s 取樣）被拒絕，理由交替：688、694 s 是 `behind_in_corridor`（east-68 在它後方的間距 0 與 0.01 m，靜止的後車需要 ≥ 0.5 m [code engine.js:2076]），690、692 s 是 `alongside`（`ds + halfLon = −0.845`，門檻 `−agent.length/2 = −0.90`，縱向多約 0.05 m [code engine.js:2035-2037]）。交替的原因沒有查清，可能是 `ds` 的每步感知雜訊（S-44，`engine.js:1069`）；沒有驗證。兩種理由都是 east-68 的車頭貼在 east-72 的車尾後；前者差 0.5 m，不是邊界值。
   - east-68：它的前車判斷把 east-72 當前車：|Δd| = |2.18 − 0.747| = 1.43，門檻 = east-72 半寬 0.35 + east-68 的 corridor（半寬 0.9125 + 0.2 + 0.015 v，v = 0 時 1.1125）= 1.46；重疊約 0.03 m [code engine.js:1151, 1180；measured: check68.mjs，`halfLat 0.35`、`width 1.825`]。於是 east-68 的等候理由是 `queue`，等 east-72。
   - east-68 回不去自己的車道：`lateralClear(home = 0.193)` 為假，因為它的原位置已被後面的 east-70（橫向 0.054，在它後方 3.72 m）占住 [measured: check68.mjs . 5 692 east-68]；`dTarget` 因此設為現在的橫向 2.18，不橫移。「對向停住時微移回位」的 shuffle 只在等候理由是 `oncoming` 時啟動 [code engine.js:1531-1532]，這裡是 `queue`，也沒有。
   - east-68 不會重新規劃繞行：繞行入口 `eligible` 要求前車是障礙物，而前車 east-72 是機車，停了 25 s 仍不算（`isBlockingObject()` 排除 `waitReason` 屬於 `WAITING` 的車）[code engine.js:1086-1091, 1310-1311]。
   - east-72 的 `wedged()` 為真（700 s 的最後狀態 `wedged=true`，`dropped=true`）[measured: g23trace.mjs . 5 700；code directors.js:522-529]，但 `passOption()` 對 wedged 的豁免只對靜止物成立 [code engine.js:2021]，east-68 不是；「離開範圍豁免」要求靜止物整個在移動離開的那一側 [code engine.js:2029-2033]，east-68 在移動的那一側，也不成立。
   - `resolveDeadlocks()` 看不到：它沿著 `waitFor` 找環 [code engine.js:618-640]，east-72 的 `waitFor` 是 `illegal-truck`（前車約束），east-68 的 `waitFor` 是 east-72；拒絕 east-72 的是 `passOption()` 的安全檢查，沒有寫進 `waitFor`，所以圖上沒有環。
8. 689.0 s 旗手開始關 A 向（`closing/A`，序號 39）：`judge([A])` 把 east-68 判為 committed（站在對向車道且距離 ≤ `RUNOUT_M` 30 m）[code directors.js:558-597]，689.05 s `release()` 又把它放回「被扣住的駕駛」，因為它前面有靜止、未 committed 的 east-72 [code directors.js:618-627]。
9. 690.15 s：`pick()` 選出下一向。B 向有需求，但 `closesAtOnce("B")` 為 `"runout"`：`runoutRoom("B")` = 2.18 m（東向 east-68 站在自己車道之外，離 A 向進入線只有 2.18 m），小於一輛小客車的 `length + s0` = 4.5 + 2.2 = 6.7 m [code directors.js:508-518, 538-542, 732-737]。B 向被略過，只剩 A 向，再放行 A 向。690.15 s 的放行是 A 向（`go/A`，`reason=max`，`prev=clear`）；700 s 時 `closesAtOnce A/B = null / runout`、`runoutRoom A/B = Infinity / 2.18` [measured: g23trace.mjs . 5 700]。官方工具到 1500 s 的 `hold_max_s` = 870.55 = 1500 − 629.45，629.45 s 是 B 向最後一次被關閉（584.4 s 放行滿 45 s）的時刻：B 向的停等週期在那時開啟，到 1500 s 一直沒有出現 B 向被放行後的進入，週期沒有關閉 [measured: flagger-plausibility.mjs . 5 900 1500；code directors.js:945-975 `tallyEntry`／`watch`]。

所以目標列的敘述「旗手照常輪流放行，但兩向隊首都不開始繞越」在種子 5 不成立：B 向沒有被放行。B 向隊首（例如 west-69，停在 s = 116.93，離停止位置 0.93 m，等 cone-1）沒有借道，是因為 A 向在 go 而它被旗手扣住 [code directors.js:684-705 `holdsPass`]，不是它「不開始」。A 向的兩輛互相等候是起點；其中只有 east-68 的前車判斷（橫向差 1.43 對門檻 1.46）是公分級的邊界值。

### 2.3 無指揮者：停住後的拒絕理由

方法：在副本上，到「最後完成 + 100 s」那一刻，只取一個 tick，對每輛靜止、前方有阻擋物的車記錄 `passOption()` 每個選項的第一個拒絕理由（迴圈在第一個拒絕處中斷，後面的檢查沒有評估；一個 tick 的樣本，不代表其他時刻同樣） [measured: classify.mjs <副本> <種子> none <T>]。10 個種子（1、2、3、5、7、8、9、11、13、14；4、6、10、12 沒有追，因為要跑到 1650–2060 s）。

先看種子 2（最後完成 439.25 s），在 t = 500 s [measured: classify.mjs 2 none 500，與 stalltrace.mjs 2 none 500 506 的逐秒記錄一致]：

- 東向：east-62（機車，橫向 −0.9，停在貨車尾後 1.65 m）的唯一選項是借對向（目標 1.5，掃過帶 [−1.50, 2.10]）。east-76（機車，橫向 −1.82，在路肩側，`filter` 中，同樣停住）的車身橫向 [−2.17, −1.47]，與掃過帶重疊 0.03 m，縱向 `ds = −0.2`。`alongside` 為真，整個選項被拒絕。east-76 自己的借道（目標 1.5）被 east-62 擋住（橫向重疊 1.87，是真的身體互相在掃過帶裡）。
- 西向：west-48（小客車，橫向 0.02）的借道目標 1.69，被 west-67（機車，橫向 [−1.79, −1.09]，掃過帶下緣 −1.12）擋住，重疊 0.028 m。west-57 的 `filter` 被 west-48 擋住。

十個種子的結果（`latOverlap` = 被拒絕選項的掃過帶與鄰車車身的橫向重疊；越小代表只靠 0.25 m 餘裕擋住）。表中「被」前面的車是被擋住的隊首，後面是擋它的鄰車：

| 種子 | 擋住隊首的拒絕 | latOverlap（m） |
|---|---|---|
| 2 | east-62 被 east-76；west-48 被 west-67 | 0.030；0.028 |
| 3 | east-133（小客車）被 east-151 | 0.017 |
| 5 | west-153（機車，在錐群內）被 cone-3（靜止）；west-104 因 west-153 在前方 5.86 m 而被拒（`ahead_in_corridor`） | 0.029 |
| 7 | west-125（小客車）被 west-115 | 0.025 |
| 8 | east-33 被 east-45；west-64 被 west-74 | 0.020；0.033 |
| 9 | east-71 被 east-88；west-14 被 west-18 | 0.029；0.074 |
| 13 | west-7（小客車）被 cone-1（靜止） | 0.046 |
| 1 | east-31 被對向 west-103（靜止，`oncoming_free`，前方 2.92 m，需要空間 ≥ 12 m） | — |
| 11 | east-79（小客車，橫向 1.78，已有一半在對向車道）被對向 west-138（靜止，前方 4.2 m） | — |
| 14 | west-55 等對向來車（east-188，移動中）；east-181 被 east-189 擋（真的身體重疊 2.42 m） | — |

種子 14 在 967 s 還有對向車在移動，不能判為同類，列為未分類。其餘 9 個種子中，7 個（2、3、5、7、8、9、13）的某個隊首是被 0.017–0.074 m 的邊界重疊擋住；種子 5 與 13 的擋住者是施工錐，不是車。這 0.25 m 就是掃過帶餘裕 [code engine.js:2007-2008]。對照 G26 目標列「離開那一側的掃過範圍沒有餘裕，沒有指揮者時也會互相拒讓卡住」，描述的是同一件事。

種子 2（西）、3、7、8（西）、9（西）有同一個形狀：被擋的是小客車，擋它的是停在它右側、橫向 −2.2 至 −0.8 m 的靜止機車（路肩或車道右緣），機車車身離小客車的借道掃過帶下緣只差 0.02–0.07 m。種子 2 西向在 t = 501–504 s（stalltrace）擋住 west-48 的是 cone-1（橫向重疊約 0.08 m），t = 500.05 s（classify）則是 west-67；兩者交替，結果相同。

另外一個錯誤跟錐有關（種子 2 西向，種子 13 西向）：`passOption()` 聚成群時，只收 `ds ≥ blocking.ds − 2` 的物件 [code engine.js:1935]。cone-1 與 cone-2 相距 2.2 m，小客車的 `blocking` 是 cone-2 時，cone-1 比它早 2.2 m，被排除在群外，後面又被當成「旁邊的車」用掃過帶擋住（種子 13：`alongside swerve 1.69 cone-1 static ds 0.32`，重疊 0.046 m）。旗手的 `obstructionClusters()` 用另一個規則（兩物相隔 < 車長 + 4 m 就同群）[code directors.js:105-110, 142-167]，兩處對「同一堆錐」的認定不一致。

### 2.4 與 G3 的對照

G3 的描述：頭車等對向空檔時，後方機車不會切到頭車前方借道 [docs/realism-goals.md G3 列]。這次的停住與 G3 的關係：

- 種子 5 的起點是一輛後方小客車（east-68）與頭車（east-72）在同一刻（672.2 s）開始借同一個缺口，之後兩車互相卡住。這是「後方車輛在頭車旁邊借道」造成的互鎖，不是 G3 描述的「後方機車不借道」；兩者是同一個借道決策（`passOption()`／繞行入口）的相反面。
- 無指揮者的停住，是頭車（east-62）與路肩側的機車（east-76）並排停在貨車後方，兩者的借道都被對方的車身擋在 0.03 m 之內。若 G3 實作了「機車切到頭車前方借道」，east-76 會有路徑繞過 east-62；但這個辦法也還是要通過同一個掃過帶檢查，所以 G3 修好不保證這類停住消失。
- G3 的 27.6% 停住時間沒有重新量測。

### 2.5 清單規則編號

`docs/superpowers/research/2026-11-26-g27-rule-inventory.md`：

- S-28 繞行條件（`engine.js:1297-1311`）：種子 5 的 east-68 不走 `passOption`（前車是機車、不是障礙物）。
- S-29 `passOption`（`engine.js:1906-2084`）：掃過帶餘裕 0.25、`alongside` 檢查、群組距離（`blocking.ds − 2`）、wedged 與離開範圍豁免只對靜止物／靜止車成立。
- S-30 繞行進行中（`engine.js:2105-2164`）：5 s 無進展放棄、冷卻 2.5 s。
- S-31 側向運動：停住的車不能橫移，只能微移（`LATERAL.shuffle`，`engine.js:66`）。
- S-38、S-39 旗手常數與 `canStop`／commit：`STUCK_S` 10 s、`RUNOUT_M` 30 m、`unstick`／`release`／`pick` 的條件。
- S-40d 施工段內禁止超車（`directors.js:637-677`）。
- S-42 死結處理（`engine.js:616-682`）：只看 `waitFor` 的環。

### 2.6 候選修法

不選。每項標明類型。

本目標沒有純錯誤修正的候選：每一項都會改變軌跡，在行為凍結下都算規則變更，需要簽核。

**G24-a 讓 `passOption()` 的拒絕寫進 `waitFor`，使既有死結處理看得到環（行為規則變更；需簽核）**
- 現在：拒絕 east-72 的是 east-68，但 `waitFor` 指向貨車，`resolveDeadlocks()` 找不到 east-72 → east-68 → east-72 這個環 [code engine.js:618-640, 1480-1487]。
- 效果：偵測到環後，S-42 既有的處理讓其中一輛忽略前車 6 s，互卡 > 10 s 時「穿過」前車 8 s（`deadlock_resolved`）。只有偵測、沒有結果的修改不存在：它的效果就是啟用 S-42，這會改變所有場景中被偵測到的互卡的軌跡。
- 預期效果：種子 5 的 east-68 與 east-72 互鎖在 5–15 s 內解開；風險是 golden 與 T1 要重跑。

**G24-b 把決定「對方在我路上」的邊界收斂（行為規則變更；需簽核）**
- 現在：有三處各自的邊界。前車判斷 corridor = 半寬 + 0.2 m [code engine.js:1151, 1180]；借道的掃過帶 +0.25 m [code engine.js:2007-2008]，`alongside` 縱向邊界 [code engine.js:2035-2037]，後方間距 0.5 m [code engine.js:2076]；`passOption()` 的群組認定 `ds ≥ blocking.ds − 2` [code engine.js:1935]，與旗手的「相隔 < 車長 + 4 m 同群」[code directors.js:105-110, 142-167] 不一致（種子 2、13 西向：cone-1 因 2.2 m > 2 m 被排除在群外，後來被當作旁邊的靜止物擋住）。
- 做法：離開那一側對靜止鄰車不計 0.25 m 餘裕（G26 目標列說離開範圍豁免的上限要等 G26 重新推導）；群組認定與 `obstructionClusters()` 一致；前車判斷與借道掃過帶共用一個橫向邊界。
- 預期效果：§2.3 表中 latOverlap ≤ 0.074 m 的拒絕消失；種子 5 的 east-68 前車判斷（0.03 m）改變；真實衝突（`oncoming_free`、橫向重疊 > 1 m 的並排、`behind_in_corridor` 差 0.5 m）不受影響。這些種子是否因此不再停住，沒有試。

**G24-c 旗手側：A 向有一輛站在自己車道之外的車時，B 向放行要有出路（行為規則變更；需簽核）**
- 現在：`runoutRoom("B")` < `car.length + s0` 時 B 向永不放行 [code directors.js:538-542, 732-737]。這個否決是安全條件：east-68 的車身有 1.38 m 在 B 向車道內，離 B 向的出口線（= A 向進入線）2.18 m，B 的車隊放行就會正面遇到它，所以不能直接略過否決。
- 做法：A 向 go 超過 `max_go_s` 且期間沒有任何車進入範圍時，把這輛站在車道外的車視為卡死者處理（移出、或交給 S-42 的穿過）。
- 預期效果：B 向恢復放行；A 向的互鎖本身不解決。T1 的 `badReleases`、`bothInZone` 閘門要重跑。

另外觀察，不列為候選：
- 起點是 A 向 go 階段，隊中小客車在離貨車尾 5 m 時就開始借道（east-68），與機車（east-72）同時進入同一個缺口。`holdsPass()` 只在該向不是 go 時禁止借道 [code directors.js:684-705]。這與 G3 的規則同源，若 G3 改成「後方車輛不得在隊首之前借道」，種子 5 的起點會消失。
- 回位路徑：`lateralClear(home)` 為假是因為後面的車（east-70）補到了它的原位置，所以單改「`queue` 時也微移回位」（engine.js:1531-1532）不會解開種子 5。

## 3. G23：旗手卡在清空 B 向（種子 8）

### 3.1 重現

```
node studio/sandbox/regress/flagger-plausibility.mjs . 8 900 3600
```

這支官方工具我沒有跑完：3600 s 版跑了 62 CPU 分鐘仍未結束，改跑 2400 s 版，47 CPU 分鐘仍未結束，兩次都被我中止（同一個世界設定的 `g23trace.mjs` 約 16 分鐘到 2300 s；官方工具為何慢這麼多沒有查，機器同時有其他工作在跑）。所以種子 8 的重現用 `g23trace.mjs`：它手抄 `flagger-plausibility.mjs` 的設定（`obstacle`、`trafficControl: "flagger"`、`fidelity: "detailed"`、東西各 900 輛/時、`maxFrames: 0`），不改引擎，原樹執行 [measured: g23trace.mjs . 8 2300]：

- B 向最後一次放行 2200.3 s（`go/B`，序號 119）；2245.3 s 開始關 B 向（`closing/B`，`reason=max`，序號 120）；到 2300 s 沒有後續 `PHASE`。
- 2300 s 的旗手狀態：`state=closing side=B order=8 batchLength=24.17`，`platoon = {west-463: 7}`，`zoneEmpty=false`，A、B 兩向都有需求，`closesAtOnce` 兩向為 null，`runoutRoom` 兩向無限大。
- 範圍內的車身只有兩輛：west-113（機車，s = 121.11、橫向 −0.11，靜止 62.75 s，等 `cone-3`，`blocked`，`dropped=true`，`wedged=true`，不在批內，未 committed）；west-463（機車，s = 119.11、橫向 0.98，靜止 64.1 s，`queue/west-113`，在批內）。
- 目標列的 2249.9 s：本次追蹤沒有逐步記錄「最後一次完成」，無法獨立確認這個刻度；停住的條件在 2247.3 s（見下）已成立。

### 3.2 west-113 怎麼進到範圍而不在批內

west-113 不是「沒有加入批就進入範圍」，它有加入，之後在範圍內被移出 [measured: g23trace.mjs . 8 2300 west-463,west-113，`west-113` 逐項轉換紀錄]：

1. 513.9 s 起，west-113 停在 s = 110.9、橫向 −1.96（路肩側，右緣之外）排在 west-146 後面，一直到 1547 s（1000 s）。
2. 1567.4 s（`closing/B`，序號 84）：west-113 在批內（`plat=6`）且 committed（`commit=1`），仍在 s = 116.62、橫向 −1.96，等 cone-1（`blocked`）。
3. 1569.9–1569.95 s：靜止滿 10 s（`STUCK_S`）、車頭 117.5 還沒到進入線 119.78，`unstick()` 把它移出批、解除 committed，標 `directorDropped`，要它停在進入線前 [code directors.js:599-611]。
4. 1570–2230 s：west-113 一直停在 s ≈ 116.7、橫向 −1.96（`drop=1`），每次 B 向放行（`go/B`）時它的等候理由是 `blocked/cone-1`，沒有動（原因沒有追蹤，見 §3.4 末段）。
5. 2230.35 s（`go/B`，序號 119）：它開始 `filter`，2233.05 s 車頭越過停止位置，旗手記錄 `single_lane_enter`（order 5，`committed: false`）[code directors.js:799-818]，同時 `unstick()` 的重新加入條件（`go`、同側、`front ≥ stopS`、`v > AT_REST_MPS`）成立，它回到批內（`plat=6`）[code directors.js:600-605]。
6. 2235.15 s：車身進入範圍；2236.85 s 在錐群中停下，s = 121.05、橫向 −0.11，等 `cone-3`（`blocked`）。
7. 2245.3 s：B 向 go 滿 45 s（`max`），旗手開始關閉。
8. 2247.25 s：west-113 靜止滿 10 s。`unstick()`：車頭已過進入線，但 `wedged()` 為真（`waitReason = blocked`，靜止 ≥ 10 s，車頭過停止位置、車尾在出口線之前）[code directors.js:522-529]，所以不會在 `front >= g.entryS && !this.wedged(agent)` 這一行返回 [code directors.js:608]，而是被移出批（`plat=-`、`drop=1`）[code directors.js:609-611]。

順帶一個計數錯誤：west-113 在 2233.1 s 的 `single_lane_enter` 事件 `order` 是 5，之後 `platoon` 裡的序號是 6。`crossed()` 對沒有序號的駕駛給 `++this.order`（5）[code directors.js:811]，同一步的 `unstick()` 重新加入又給 `++this.order`（6）覆蓋 [code directors.js:603]，同一輛車用掉兩個序號，`this.order` 多 1。`order` 用於 `director_clear.platoon_size`、metrics 的 `platoon_mean`／`platoon_max`，以及 `max_platoon` 上限（預設 null，不作用）[code directors.js:774-775, 788, 1012]。所以對預設參數只影響報表數字，不影響軌跡；這是一個純錯誤修正（不改任何車的行為），但不解決 G23。

west-463 跟在 west-113 後面：2235.45 s 越過停止位置，記為本批第 7 輛（`single_lane_enter`，order 7），2235.95 s 停在 s = 119.11、橫向 0.98，等 west-113（`queue/west-113`）。`unstick()` 對它的檢查：靜止 ≥ 10 s、在批內，但車頭已過進入線、`wedged()` 為假（`waitReason` 是 `queue`、`waitFor` 的 west-113 不是靜止物也不是撞毀車）→ 提前返回，永遠不會被移出 [code directors.js:608]。

### 3.3 為什麼批永遠不清空

- `closing` 狀態只做兩件事：範圍有撞毀車就保持，否則等 `cleared([side])` 為真 [code directors.js:883-891]。
- `cleared()` 的第一行：`if (this.platoon.size || !this.zoneEmpty()) return false` [code directors.js:707-709]。west-463 在 `platoon` 裡，west-113 的車身在範圍內：兩個條件都不成立。
- `closing` 沒有逾時。`max_go_s` 只管 go 階段 [code directors.js:780-796]；從 `beginClosing()` 到 `cleared()` 之間沒有計時 [code directors.js:763-768, 883-891]。
- west-463 離開批的路徑只有三條：車尾過出口線（`directors.js:848`）、不再存在、被 `unstick()` 移出。第三條對它不成立（上一節）；前兩條要 west-113 先動。

### 3.4 west-113 與 west-463 在錐群內互鎖

在副本上逐 2 s 記錄 2238–2250 s 的 `passOption()` [measured: stalltrace.mjs <副本> 8 flagger 2236 2250 west-113,west-463 2（`AGENTLOG=1`）]。2238 s 的記錄：

- west-113（s = 120.89，橫向 −0.11，`filter` 目標 1，v = 0.13）：前方 cone-3（靜止），間距 2.33 m。`passOption()` 有兩個選項，都被拒絕：
  - 向左，目標 1：被 west-463 擋住。west-463 橫向 [0.63, 1.33]，`ds = −1.8`、半長 0.9，`ds + halfLon = −0.900`，而門檻是 `−agent.length/2 = −0.915`；縱向多 0.018 m，所以 `alongside` 成立；橫向在掃過帶 [−0.71, 1.60] 內（重疊 0.976）。west-463 是批內成員、不是靜止物，wedged 豁免與「離開範圍」豁免都不適用 [code engine.js:2021, 2029-2033, 2035-2037]；「後面的跟車」豁免要求橫向差小於 `halfLat + width/2`（約 0.7），這裡是 1.09，也不成立 [code engine.js:2023-2026]。
  - 2242 s west-113 前移 0.1 m，`alongside` 不再成立，但同一個選項改被 `behind_in_corridor` 拒絕：west-463 在它後方的間距 0.08 m，靜止的後車需要 ≥ 0.5 m [code engine.js:2076]。2238、2240 s 是 `alongside`（縱向多 0.018、0.019 m），2242 s 是 `behind_in_corridor`；兩者都是 west-463 擋住向左的選項。
  - 2248、2250 s（west-113 在 2247.3 s 被移出批、`wedged()` 為真之後）：向左仍被 `behind_in_corridor` 拒絕（west-463 後方間距 0.03、0.22 m；此時 west-463 已改為 `return` 維持橫向，仍在原位）。wedged 豁免只對靜止物成立，west-463 不是，所以豁免沒有幫上 [code engine.js:2021]。
  - 向右，目標 −1.8：被 cone-1 擋住（靜止，`ds = −0.92`，橫向 [−1.53, −1.07]，在掃過帶 [−2.40, 0.49] 內，重疊 1.327）。這是真的重疊。
  - 結果 `blocked_gap`，等候理由 `blocked`（cone-3）。
- west-463（s = 119.11，橫向 0.98，批內，靜止）：`blocking = null`，沒有走 `passOption`；等候理由 `queue/west-113` 來自旗手的 `noPassing()`：範圍內每個駕駛都跟隨同側最近的前車，不論橫向差；橫向差 1.09 超過兩車半寬和（約 0.7），所以不是「已在同一條線上」的略過情形，而是被推入一個 `queue` 約束 [code directors.js:656-673；呼叫在 :640]。理由是《道路交通安全規則》§101-I-1 施工地段不得超車（code 註解已引）。
- 所以兩輛互鎖：west-113 唯一的出路（向左）被 west-463 的位置擋住，邊界值是 0.018 m 的縱向差，或 0.08 m 的後方間距（門檻 0.5 m）；west-463 被禁止超車，停在 west-113 後面。它們的 `waitFor` 鏈是 west-463 → west-113 → cone-3，cone-3 是靜止物、不在 `resolveDeadlocks()` 的等候集合裡，所以沒有環，S-42 不介入 [code engine.js:618-640]。
- `wedged()` 對 west-463 為假（等候理由 `queue`，`waitFor` 不是靜止物或撞毀車）[code directors.js:522-529]，所以 `unstick()` 不移出它；`wedged()` 對 west-113 為真，所以它被移出，但車身仍在範圍內。

同一個形狀在無指揮者的種子裡也出現（§2.3）：兩輛並排、一輛擋住另一輛借道，邊界 0.02–0.07 m。這裡多出的是旗手的禁止超車（`noPassing`）與「批內成員靜止但不算 wedged」兩個條件。

west-113 為什麼在 1570–2230 s 停在路肩側不動（`blocked/cone-1`），沒有追蹤：這 660 s 沒有開 `passOption()` 記錄，副本只追了 2236 s 以後。

### 3.5 清單規則編號

- S-38、S-39：`STUCK_S` 10 s（`directors.js:359`）、`unstick`／`wedged` 條件（`:599-611`、`:522-529`）、`cleared()`（`:707-725`）、`closing` 的結束條件（`:883-891`）、`noPassing`（`:656-673`）。
- S-40d：施工段內禁止超車（`directors.js:637-677`）。
- S-29：`passOption` 的掃過帶與 `alongside`（`engine.js:2007-2037`）、wedged 豁免只對靜止物（`engine.js:2021`）、後車豁免（`engine.js:2023-2026`）。
- S-42：死結處理只看 `waitFor` 的環（`engine.js:616-682`）。

### 3.6 候選修法

不選。

**G23-a `closing` 加時間上限（行為規則變更；需簽核）**
- 現在：`closing` 沒有逾時 [code directors.js:883-891]。
- 做法：closing 超過某個秒數後，對範圍內靜止滿 `STUCK_S` 的車（west-113、west-463）交給 S-42 既有的「穿過」處理（`ghost` 8 s，`deadlock_resolved` 事件）或移出世界並記事件。
- 預期效果：旗手繼續換向。代價：這段時間範圍內仍有停住的車身，對向放行時要與它共存；T1 的 `bothInZone` 閘門要決定這種情形怎麼算（`violatorInZone` 已有類似的排除）。

**G23-b `unstick()` 把「等候對象是已被移出的車」的批內成員一併移出（行為規則變更；需簽核）**
- 現在：只有靜止且被障礙物擋住（wedged），或還沒到進入線的批內成員才被移出 [code directors.js:599-611]。排在它後面、等候理由是 `queue` 的成員，不算 wedged，永遠留在批內。
- 做法：批內成員靜止 ≥ `STUCK_S` 且 `waitFor` 是 `directorDropped` 的車（或沿 `waitFor` 鏈追到一輛），也移出。
- 預期效果：west-463 在 west-113 被移出（2247.3 s）之後的下一次更新離批，批清空；但 west-113 的車身仍在範圍內，`zoneEmpty()` 還是假。要搭配 G23-a，或讓 west-113 能動，單做不夠。

**G23-c 禁止超車（`noPassing`）對「卡死前車」開例外，或掃過帶的縱向邊界放寬（行為規則變更；需簽核）**
- 現在：west-463 不准超越 west-113（S-40d），而它的位置又擋住 west-113 唯一的出路（縱向邊界 0.018 m，或後方間距 0.08 m < 0.5 m）[code directors.js:656-673；engine.js:2035-2037, 2076]。
- 做法之一：前車 wedged 超過 `STUCK_S` 時，後車不再受 `noPassing` 約束（需要與 §101-I-1 的引用一致；這個條文本身沒有「前車卡死」的例外，是推論）。做法之二：與 G24-b 相同，`alongside` 的縱向邊界加容許量。
- 預期效果：west-463 可以繞過 west-113 或讓出位置，west-113 向左離開；一般情形下批會自己清空。

另：G24-b 只消除 §3.4 的 0.018 m 的 `alongside` 邊界，不消除 `behind_in_corridor`（間距 0.03–0.22 m，需要 0.5 m，這是真實的相鄰）；G23 與 G24 有同一組 `passOption()` 判斷，但 G23 的互鎖多了 `noPassing`，單改 G24-b 不保證解開 G23。

## 4. G25：進入線在障礙群起點，`hold_setback_m` 不起作用

### 4.1 進入線放在哪裡

- 場景只有違停貨車、四個錐與拒馬，沒有任何漸變段物件 [code scenarios.js:455-468]。
- `clusterInterval()`：自己這向的區間是 `[cluster.s0, cluster.s1 + FAR_LINE_M]`，進入線 = 障礙群起點 `cluster.s0` [code directors.js:179-181]；A 向 s = 165.75（貨車尾 = 170 − 8.5/2 − 0.0），B 向 s = 119.775（cone-1 的 s = 120 減半長 0.225）[measured: dump8.mjs 種子 5 到 700 s 的 `zone geometry`；g25probe.mjs 的 `entryS`、`stopS`]。
- `geometry()`：`stopS = entryS − hold_setback_m` [code directors.js:425]；`constrain()` 對在停止位置前的未放行駕駛加上「間距 = 停止位置 − 車頭 − 0.3」、速度 0 的約束，理由 `single_lane_control` [code directors.js:637-654，`STOP_GAP_M` 0.3 在 `:347`]。
- 公路局《快速公路施工交通管制手冊》第 10 頁：旗手站在「前漸變區段內」（目標列、`docs/superpowers/specs/2026-11-24-traffic-direction-design.md:58` 引用）。我沒有讀這份手冊的原文。

### 4.2 為什麼 `hold_setback_m` 小時沒有作用

引擎對障礙物的約束與旗手的約束同時存在，決定停車點的是間距較小者 [code engine.js:1480-1487：`value < acc` 取最小的加速度，等候理由取該約束的理由]。

- 引擎對「要繞過的阻擋物」多留空間：小客車與大型車 3.0 m，機車 1.0 m [code engine.js:1208]，再加上該約束用駕駛自己的 s0 做 IDM 靜止間距 [code engine.js:1480]。
- 旗手的約束停在「停止位置 − 0.3」，再加上它自己的 0.5 m 靜止間距（非 `queue` 理由用 0.5，`engine.js:1480`），所以車頭停在停止位置前 0.8 m。
- 兩者誰先束縛，看「貨車尾離車頭的距離」是否大於「設定的退縮 + 0.8」。

量測：一輛車從 s = 80 m、8 m/s 接近 A 向進入線，旗手一直放行 B 向（A 向被扣），不開分心，90 s 後的靜止位置 [measured: g25probe.mjs . car,heavy_vehicle,motorcycle]：

| 車種（s0） | 車頭到貨車尾 | `hold_setback_m` 的最小有效值 | 無效時等候理由 |
|---|---|---|---|
| 小客車（2.42） | 5.05 m（= 3.0 + 約 2.05 的靜止間距） | 4.25 m（4 時仍 `queue`，5 時 `single_lane_control`） | `queue`，等 illegal-truck |
| 大型車（3.30） | 5.94 m | 5.14 m（5 時仍 `queue`） | `queue` |
| 機車（1.32） | 2.03 m（= 1.0 + 約 1.03） | 約 1.2 m（1.5 時等候理由仍標 `queue`，位置已在停止位置前 0.8 m；2 時 `single_lane_control`） | `queue` |

「最小有效值」= 貨車尾到車頭的距離 − 0.8。目標列的 3.5 m 來自 G19 Task 10 的取樣（多個駕駛、不同 s0；`docs/superpowers/specs/2026-11-24-traffic-direction-design.md:459` 記錄小客車在 A 向到 3.5 m 仍只有 0–1% 是 `single_lane_control`）。我的單車量測得到 4.25 m。個別駕駛的 s0 不同，所以門檻不是一個固定數字；我沒有重現「3.5 m」這個數字本身。

B 向的進入線同樣在 cone-1 的起點 [code directors.js:179-181]，同樣被遮住。種子 7、`hold_setback_m` = 1.0、240 s、每秒取樣被扣住那一向的靜止隊首：A 向小客車 50 次全是 `queue`、A 向機車 81 次全是 `queue`、B 向機車 121 次全是 `queue`，沒有一次 `single_lane_control`；退縮 2 m 起機車才出現 `single_lane_control`（B 向 125 次、A 向 11 次）[measured: g25.mjs . 7 240 1,2,3,3.5,4,5,6]。這個取樣沒有控制個別駕駛的 s0，只作定性佐證；定量門檻看上表。

### 4.3 清單規則編號

- S-10 停車位置（`engine.js:1406, 1477`）：停在 d − 0.3 加 s0，沒有退縮參數。
- S-38 旗手常數：`hold_setback_m` 1.0（`directors.js:23`），來源標記為假設。
- S-01（IDM 跟車，`engine.js:1468-1486`）：引擎留的 3.0／1.0 m 在 `engine.js:1207-1208`（前車約束的 `room`）。我在清單裡用 `room`、`1208`、`1196` 搜尋，只找到 S-13、S-14（入口空間），沒有找到這個常數，疑似漏列。

### 4.4 候選修法

不選。

**G25-a 進入線放到漸變段起點，場景加入漸變段物件（行為規則變更，改的是場景資料；需簽核）**
- 做法：在 `obstacle` 場景加入漸變錐列，使 `obstructionClusters()` 的群從漸變段起點算起；進入線自然上移。漸變段長度需要出處；手冊第 10 頁的公式我沒讀，不能給值。
- 預期效果：進入線在貨車尾上游 ≥ 引擎留的 5–6 m 以外，所有車種停在停止位置、等候理由 `single_lane_control`；`hold_setback_m` 從 0 起都有作用。目標列的驗收（小客車與大型車隊首停在停止位置）可以通過。

**G25-b 在 `buildZone()`／`clusterInterval()` 把進入線從障礙群起點上移一個「漸變長度」參數（行為規則變更；需簽核；需要漸變長度的出處）**
- 做法：`clusterInterval()` 回傳 `[cluster.s0 − taper_m, …]`，`taper_m` 為新參數（有出處之前為 `[假設]`）。對沒有漸變段的場景也成立。
- 預期效果：同 G25-a，但不用改場景；`segmentZone()` 的 `entry_past_obstruction` 檢查（`:276-281`）要同步放寬到允許進入線在障礙群起點上游。

**G25-c 不動進入線，把引擎對靜止障礙物的留空縮到旗手停止位置之內（行為規則變更；需簽核）**
- 做法：在旗手管制範圍內，引擎的 3.0／1.0 m 留空以旗手停止位置取代（`engine.js:1208` 的 `room` 在 `directors.movingAway(agent)`［範圍與其進場段內］為真時為 0）。
- 預期效果：旗手的停止位置束縛較早；`hold_setback_m` 在所有值都有效；但停在貨車尾 0.8 m 前的車之後無處借道的起點（G24 的借道需要的車間距）會改變，與 G24 互相影響。

另：只把等候標籤改成 `single_lane_control` 不是純修正，因為等候理由進入 `WAITING`／`PHYSICAL` 集合 [code engine.js:31-35, 1879]，會改 `isBlockingObject()` 與 `mustYield()`；G19 Task 10 也裁定不改標籤。不列為候選。

## 5. 沒有重現或沒有查清的項目

- G23 目標列的 2249.9 s：沒有獨立確認「最後一次完成」的時刻（§3.1）；停住的狀態與起因在 2245–2250 s 之間成立。
- G24 無指揮者：4、6、10、12 號種子沒有追拒絕理由（它們停在 1377–2061 s，追蹤要跑 25–35 分鐘）；種子 14 沒有分類（§2.3）。
- G24「永久」：只有種子 8 驗到 1200 s；其他種子只驗到 300 s。
- G3 的 27.6% 沒有重新量測。
- G25 的 3.5 m：沒有重現這個數字；量到 4.25 m（小客車）、5.14 m（大型車）、約 1.2 m（機車）（§4.2）。
- 公路局手冊原文沒有讀，只引用目標列與 `traffic-direction-design.md` 的轉述。
- G23 官方工具 `flagger-plausibility.mjs . 8 900 3600` 跑了 62 CPU 分鐘仍未結束，2400 s 版跑了 47 CPU 分鐘仍未結束，都被我中止（§3.1）；種子 8 的證據來自手寫的 `g23trace.mjs`，不是官方工具的輸出。

## 6. 重現指令

準備：`source .junction-env/activate.sh`，`node --version` 要是 v24.x。腳本全文在附錄 A；存成檔後從 repo 根目錄執行。`g25.mjs`、`g25probe.mjs` 開頭的 `import` 路徑寫的是本機的 worktree，要改成你的 repo 下的 `studio/sandbox/regress/common.mjs`。副本（附錄 B）：複製 `studio/sandbox`、`physics`、`library` 到暫存目錄，套用附錄 B 的補丁。

| 內容 | 指令 |
|---|---|
| G24 有旗手（官方） | `node studio/sandbox/regress/flagger-plausibility.mjs . 5 900 1500` |
| G24 無指揮者各種子 | `node stall.mjs . <seed> none 3600 300` |
| G24 無指揮者永久性 | `node stall.mjs . 8 none 1700 1200` |
| G24 有旗手逐步 | `node g23trace.mjs . 5 700 east-68,east-72` |
| G24 有旗手逐秒的 `passOption()` 理由（副本） | `AGENTLOG=1 node stalltrace.mjs <副本> 5 flagger 640 700 east-68,east-72,east-94,east-70 2` |
| G24 有旗手 700 s 傾印（副本） | `node dump8.mjs <副本> 5 flagger 700 west-69,west-92,west-82,east-68,east-72` |
| G24 east-68 為何不回位 | `node check68.mjs . 5 692 east-68` |
| G24 無指揮者種子 2 逐秒（副本） | `AGENTLOG=1 node stalltrace.mjs <副本> 2 none 500 506 east-62,east-76,west-48,west-57 3` |
| G24 無指揮者拒絕理由（副本） | `node classify.mjs <副本> <seed> none <T>`（T = 最後完成 + 100） |
| G23（官方；我沒有跑完） | `node studio/sandbox/regress/flagger-plausibility.mjs . 8 900 3600` |
| G23 逐步 | `node g23trace.mjs . 8 2300 west-463,west-113` |
| G23 west-113 的拒絕理由（副本） | `AGENTLOG=1 node stalltrace.mjs <副本> 8 flagger 2236 2250 west-113,west-463 2` |
| G25 單車 | `node g25probe.mjs .` |
| G25 取樣 | `node g25.mjs . 7 240 1,2,3,3.5,4,5,6` |

## 附錄 A：腳本

### A.1 stall.mjs：停住偵測（G24，無指揮者或旗手）

```js
// stall.mjs <rootAbs> <seed> <control> [maxSecs=3600] [quiet=300]: runs the obstacle scene at 900/900 vph (flagger-plausibility settings);
// stops when no vehicle completes for `quiet` s and prints one JSON line: stall start (last completion), completed, and the stalled heads.
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const [root, seedS, control, maxS = "3600", quietS = "300"] = process.argv.slice(2);
const base = pathToFileURL(resolve(root, "studio/sandbox") + "/").href;
const { DT, SandboxWorld } = await import(base + "engine.js");
const { SCENARIOS, settingsFor } = await import(base + "scenarios.js");
const scene = SCENARIOS.find(s => s.id === "obstacle");
const w = new SandboxWorld(scene, settingsFor(scene, { seed: +seedS, maxFrames: 0, trafficControl: control, fidelity: "detailed", eastRate: 900, westRate: 900 }));
const zone = control === "flagger" ? w.directors.get([...w.directors.directors.keys()][0]) : null;
const r = x => typeof x === "number" ? +x.toFixed(2) : x;
let last = 0, done = 0;
while (w.time < +maxS) {
  w.step({ observe: false });
  if (w.stats.completed !== done) { done = w.stats.completed; last = w.time; }
  if (w.time - last > +quietS) break;
}
const stalled = w.time - last > +quietS;
const heads = [];
for (const a of w.agents.values()) {
  if (a.static || a.v > 0.3) continue;
  const lane = a.route.path.pieceAt(a.s).lane;
  const half = (lane?.width_m ?? 3.4) / 2;
  const oob = Math.abs(a.d) + a.width / 2 > half + 0.01;
  if (a.waitReason === "blocked" || oob || a.maneuver) heads.push({ id: a.id, type: a.type, s: r(a.s), d: r(a.d), wait: a.waitReason, by: a.waitFor, st: r(a.stoppedFor), man: a.maneuver ? a.maneuver.type + (a.maneuver.borrow ? "B" : "") : null, oob });
}
console.log(JSON.stringify({ seed: +seedS, control, stalled, t: r(w.time), lastCompletion: r(last), completed: w.stats.completed, agents: w.agents.size,
  flagger: zone ? { state: zone.state, side: zone.side } : null, heads }));
```

### A.2 g23trace.mjs：旗手逐步輪詢與轉換紀錄（G23、G24 旗手）

```js
// g23trace.mjs <root> <seed> <untilT> <ids comma> : unmodified engine (any root), polls the world every step from the driver;
// keeps a transition history per agent and prints the histories of <ids>, the phase log of the last 600 s and the final state.
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const [root, seedS, untilS, idsS] = process.argv.slice(2);
const base = pathToFileURL(resolve(root, "studio/sandbox") + "/").href;
const { DT, SandboxWorld } = await import(base + "engine.js");
const { SCENARIOS, settingsFor } = await import(base + "scenarios.js");
const scene = SCENARIOS.find(s => s.id === "obstacle");
const w = new SandboxWorld(scene, settingsFor(scene, { seed: +seedS, maxFrames: 0, trafficControl: "flagger", fidelity: "detailed", eastRate: 900, westRate: 900 }));
const zone = w.directors.get([...w.directors.directors.keys()][0]);
const r = x => typeof x === "number" ? +x.toFixed(2) : x;
const ids = new Set(idsS.split(","));
const hist = new Map(), last = new Map(), log = [];
const sig = a => {
  const g = zone.geometry(a.route); if (!g) return "nogeom";
  const front = a.s + a.length / 2;
  return [`plat=${zone.platoon.has(a.id) ? zone.platoon.get(a.id) : "-"}`, `commit=${zone.committed(a) ? 1 : 0}`, `drop=${a.directorDropped === zone ? 1 : 0}`,
    `inZone=${zone.bodyInZone(a) ? 1 : 0}`, `pastStop=${front >= g.stopS ? 1 : 0}`, `pastEntry=${front >= g.entryS ? 1 : 0}`, `still10=${a.stoppedFor >= 10 ? 1 : 0}`,
    `wait=${a.waitReason ?? "-"}/${a.waitFor ?? "-"}`, `man=${a.maneuver ? a.maneuver.type + (a.maneuver.borrow ? "B" : "") : "-"}`, `opp=${zone.inOpposite(a) ? 1 : 0}`].join(" ");
};
const push = (id, line) => { let h = hist.get(id); if (!h) hist.set(id, h = []); h.push(line); };
while (w.time < +untilS) {
  const { events } = w.step({ observe: false });
  for (const e of events) {
    if (e.type === "single_lane_phase") log.push(`PHASE t=${r(w.time)} side=${e.permitted_side} reason=${e.reason} prev=${e.previous} serial=${zone.serial}`);
    if (e.type === "director_clear") log.push(`CLEAR t=${r(w.time)} side=${e.side} size=${e.platoon_size} dur=${r(e.duration_s)}`);
    if (e.type === "director_violation" || e.type === "single_lane_enter") push(e.agent_id, `t=${r(w.time)} EVENT ${e.type} ${JSON.stringify({ side: e.side, order: e.order, committed: e.committed, reason: e.commit_reason, cannot_stop: e.cannot_stop })} zone=${zone.state}/${zone.side}#${zone.serial}`);
  }
  for (const a of w.agents.values()) {
    if (a.static) continue;
    const s = sig(a);
    if (last.get(a.id) !== s) { last.set(a.id, s); push(a.id, `t=${r(w.time)} s=${r(a.s)} d=${r(a.d)} v=${r(a.v)} zone=${zone.state}/${zone.side}#${zone.serial} | ${s}`); }
  }
}
console.log(`t=${r(w.time)} done=${w.stats.completed} agents=${w.agents.size}`);
for (const line of log.filter(l => +l.match(/t=([\d.]+)/)[1] > +untilS - 600)) console.log(line);
console.log(`flagger state=${zone.state} side=${zone.side} reason=${zone.reason} since=${r(zone.since)} goSince=${r(zone.goSince)} serial=${zone.serial} order=${zone.order} batchLength=${r(zone.batchLength)}`);
console.log("platoon:", [...zone.platoon.entries()].map(([k, v]) => `${k}:${v}`).join(" "));
console.log("queue0:", [...zone.queue0].join(" "));
console.log("zoneEmpty", zone.zoneEmpty(), "demand A/B", zone.demand("A"), zone.demand("B"), "closesAtOnce A/B", zone.closesAtOnce("A"), zone.closesAtOnce("B"), "runoutRoom A/B", r(zone.runoutRoom("A")), r(zone.runoutRoom("B")));
const fl = a => `${a.id} ${a.type} s=${r(a.s)} d=${r(a.d)} v=${r(a.v)} len=${r(a.length)} wait=${a.waitReason}/${a.waitFor} stoppedFor=${r(a.stoppedFor)} man=${a.maneuver ? a.maneuver.type + (a.maneuver.borrow ? "B" : "") + ">" + a.maneuver.target_offset_m : "-"} commit=${zone.committed(a)} inPlat=${zone.platoon.has(a.id)} dropped=${a.directorDropped === zone} wedged=${zone.wedged(a)}`;
console.log("-- bodies in zone:");
for (const a of w.agents.values()) if (!a.static && zone.bodyInZone(a)) console.log("  ", fl(a), `side=${zone.sideOf(a)}`);
console.log("-- platoon members:");
for (const id of zone.platoon.keys()) { const a = w.agents.get(id); console.log("  ", a ? fl(a) : id + " gone"); }
for (const id of ids) { const a = w.agents.get(id); console.log("== ID", a ? fl(a) : id + " gone"); for (const line of hist.get(id) ?? []) console.log("   ", line); }
```

### A.3 g25probe.mjs：單車接近進入線（G25）

```js
// g25probe.mjs <root>: a lone vehicle approaches the A (east) entry line while the flagger holds side A (B released, go forever).
import { load, place } from "<repo>/.worktrees/sandbox-stalls/studio/sandbox/regress/common.mjs";
const [root, typesS = "car,heavy_vehicle,motorcycle", sbS = "0.5,1,1.5,2,2.5,3,3.5,4,5"] = process.argv.slice(2);
const lib = await load(root);
const scene = lib.SCENARIOS.find(s => s.id === "obstacle");
const r = x => +x.toFixed(2);
for (const type of typesS.split(",")) for (const sb of sbS.split(",").map(Number)) {
  const w = new lib.SandboxWorld(scene, lib.settingsFor(scene, { seed: 1, maxFrames: 0, trafficControl: "flagger", fidelity: "detailed", eastRate: 0, westRate: 0, distractionRate: 0 }));
  const zone = w.directors.get([...w.directors.directors.keys()][0]);
  zone.params.hold_setback_m = sb; zone.params.min_go_s = zone.params.max_go_s = 1e9; zone.cache.clear();
  zone.force("go", "B");
  const a = place(w, lib, type, ["east"], 80, 8);
  // keep demand so the zone stays as is: the vehicle itself is A demand, B has none
  for (let i = 0; i < 90 / lib.DT; i++) w.step({ observe: false });
  const g = zone.geometry(a.route), front = a.s + a.length / 2;
  console.log(`${type.padEnd(14)} setback=${String(sb).padEnd(4)} stopS=${r(g.stopS)} entryS=${r(g.entryS)} front=${r(front)} gapToStop=${r(g.stopS - front)} gapToEntry=${r(g.entryS - front)} v=${r(a.v)} wait=${a.waitReason} by=${a.waitFor} s0=${r(a.profile.s0)} T=${r(a.profile.T)} state=${zone.state}/${zone.side}`);
}
```

### A.3b g25.mjs：隊首等候理由取樣（G25，種子 7）

```js
// g25.mjs <root> <seed> <secs> <setbacks comma>: per hold_setback_m, the at-rest queue heads of each side while held.
import { load } from "<repo>/.worktrees/sandbox-stalls/studio/sandbox/regress/common.mjs";
const [root, seedS, secsS, sbS] = process.argv.slice(2);
const lib = await load(root);
const scene = lib.SCENARIOS.find(s => s.id === "obstacle");
for (const sb of sbS.split(",").map(Number)) {
  const w = new lib.SandboxWorld(scene, lib.settingsFor(scene, { seed: +seedS, maxFrames: 0, trafficControl: "flagger", fidelity: "detailed", eastRate: 900, westRate: 900 }));
  const zone = w.directors.get([...w.directors.directors.keys()][0]);
  zone.params.hold_setback_m = sb; zone.cache.clear();
  const rows = {};
  while (w.time < +secsS) {
    w.step({ observe: false });
    if (w.tick % 20) continue;
    for (const side of ["A", "B"]) {
      if (zone.sides[side].state === "go") continue;
      let head = null, best = Infinity;
      for (const a of w.agents.values()) {
        if (a.static) continue;
        const g = zone.geometry(a.route);
        if (!g || g.side !== side || zone.committed(a)) continue;
        const gap = g.stopS - (a.s + a.length / 2);
        if (gap < -0.05 || gap > zone.params.detect_m || gap >= best) continue;
        best = gap; head = a;
      }
      if (!head || head.v > 0.1) continue;
      const g = zone.geometry(head.route);
      const key = `${side}:${head.type}:${head.waitReason}`;
      const r = rows[key] ??= { n: 0, gapStop: 0, entryGap: 0, lat: 0 };
      r.n++; r.gapStop += best; r.entryGap += g.entryS - (head.s + head.length / 2); r.lat += head.d;
    }
  }
  const stopS = [...w.agents.values()].filter(a => !a.static).map(a => zone.geometry(a.route)).filter(Boolean);
  console.log(`setback=${sb} stopS_A=${stopS.find(g => g.side === "A")?.stopS.toFixed(2)} entryS_A=${stopS.find(g => g.side === "A")?.entryS.toFixed(2)} stopS_B=${stopS.find(g => g.side === "B")?.stopS.toFixed(2)} entryS_B=${stopS.find(g => g.side === "B")?.entryS.toFixed(2)}`);
  for (const [k, r] of Object.entries(rows).sort()) console.log(`   ${k.padEnd(34)} n=${String(r.n).padStart(4)} meanGapToStop=${(r.gapStop / r.n).toFixed(2)} meanGapToEntry=${(r.entryGap / r.n).toFixed(2)} meand=${(r.lat / r.n).toFixed(2)}`);
}
```

### A.4 classify.mjs：停住時的 passOption 拒絕理由（副本）

```js
// classify.mjs <rootAbs(instrumented)> <seed> <control> <T>: at T (one decide pass, 1 tick) prints, for every non-static agent at rest that is
// "blocked" by an obstruction (or has a swerve option refused), the first refusal of each pass option.
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const [root, seedS, control, TS] = process.argv.slice(2);
const base = pathToFileURL(resolve(root, "studio/sandbox") + "/").href;
const { DT, SandboxWorld } = await import(base + "engine.js");
const { SCENARIOS, settingsFor } = await import(base + "scenarios.js");
const scene = SCENARIOS.find(s => s.id === "obstacle");
const w = new SandboxWorld(scene, settingsFor(scene, { seed: +seedS, maxFrames: 0, trafficControl: control, fidelity: "detailed", eastRate: 900, westRate: 900 }));
const r = x => typeof x === "number" ? +x.toFixed(2) : x;
let on = false; const out = new Map();
const add = (id, s) => { (out.get(id) ?? out.set(id, []).get(id)).push(s); };
globalThis.__passDebug = (agent) => on && agent.v < 0.3;
globalThis.__passLog = (agent, world, ...a) => { if (a[0] === "opts") return; add(agent.id, a.join(" ")); };
globalThis.__gateDebug = (agent, world, g) => { if (!on || agent.v >= 0.3) return;
  add(agent.id, `GATE ${agent.type} s=${r(agent.s)} d=${r(agent.d)} cur=${g.current ? g.current.type : "-"} cd=${r(g.cooldownLeft)} blocking=${g.blocking ? g.blocking.agent.id + "(gap " + r(g.blocking.gap) + (g.blocking.agent.static ? ",static" : "") + ")" : "-"} holdsPass=${g.holds}`); };
const zone = control === "flagger" ? w.directors.get([...w.directors.directors.keys()][0]) : null;
while (w.time < +TS) w.step({ observe: false });
on = true; w.step({ observe: false }); on = false;
console.log(`t=${r(w.time)} done=${w.stats.completed}${zone ? ` flagger=${zone.state}/${zone.side}` : ""}`);
for (const [id, lines] of out) { if (!lines.some(l => l.startsWith("GATE") && !l.includes("blocking=-"))) continue; if (lines.length < 2) continue; console.log(id, "|", lines.join(" | ")); }
```

### A.5 stalltrace.mjs：逐秒 passOption 記錄（副本）

```js
// stalltrace.mjs <rootAbs> <seed> <control> <tFrom> <tTo> <ids comma> [everySec=1]
// Runs the scratch (instrumented) engine; between tFrom and tTo logs decide()/passOption debug for the given agents.
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const [root, seedS, control, fromS, toS, idsS, everyS = "1"] = process.argv.slice(2);
const base = pathToFileURL(resolve(root, "studio/sandbox") + "/").href;
const { DT, SandboxWorld } = await import(base + "engine.js");
const { SCENARIOS, settingsFor } = await import(base + "scenarios.js");
const scene = SCENARIOS.find(s => s.id === "obstacle");
const w = new SandboxWorld(scene, settingsFor(scene, { seed: +seedS, maxFrames: 0, trafficControl: control, fidelity: "detailed", eastRate: 900, westRate: 900 }));
const ids = new Set(idsS.split(","));
const every = Math.round(+everyS / DT);
const r = x => typeof x === "number" ? +x.toFixed(2) : x;
let on = false;
const act = (agent, world) => on && ids.has(agent.id) && world.tick % every === 0;
globalThis.__passDebug = (agent, world) => act(agent, world);
globalThis.__passLog = (agent, world, ...a) => console.log(`  [t=${r(world.time)} ${agent.id}] pass:`, ...a);
globalThis.__gateDebug = (agent, world, g) => { if (!act(agent, world)) return;
  console.log(`[t=${r(world.time)} ${agent.id}] gate s=${r(agent.s)} d=${r(agent.d)} v=${r(agent.v)} cur=${g.current ? g.current.type : null} meeting=${!!g.meeting} cd=${r(g.cooldownLeft)} dist=${r(g.distractedLeft)} blocking=${g.blocking ? `${g.blocking.agent.id}(gap ${r(g.blocking.gap)} dir ${g.blocking.direction} vAlong ${r(g.blocking.vAlong)} static=${!!g.blocking.agent.static} isBlk=${world.isBlockingObject(g.blocking.agent)})` : null} holdsPass=${g.holds}`); };
globalThis.__eligDebug = (agent, world, e) => { if (!act(agent, world)) return;
  console.log(`  [t=${r(world.time)} ${agent.id}] elig lookahead=${r(e.lookahead)} gap=${r(e.blocking.gap)} dirSame=${e.blocking.direction === "same"} isBlockingObj=${world.isBlockingObject(e.blocking.agent)} queueAtRed=${e.queueAtRed}`); };
const zone = control === "flagger" ? w.directors.get([...w.directors.directors.keys()][0]) : null;
while (w.time < +toS) {
  on = w.time >= +fromS;
  w.step({ observe: false });
  if (on && w.tick % every === 0 && process.env.AGENTLOG) for (const id of ids) { const a = w.agents.get(id); if (!a) { console.log(`  A ${id} gone`); continue; }
    console.log(`  A t=${r(w.time)} ${id} ${a.type} s=${r(a.s)} d=${r(a.d)} v=${r(a.v)} wait=${a.waitReason}/${a.waitFor} man=${a.maneuver ? a.maneuver.type + (a.maneuver.borrow ? "B" : "") + ">" + a.maneuver.target_offset_m : "-"} cd=${r(a.cooldown - w.time)} commit=${zone ? zone.committed(a) : "-"} inPlat=${zone ? zone.platoon.has(a.id) : "-"}`); }
  if (on && zone && w.tick % every === 0) console.log(`t=${r(w.time)} flagger ${zone.state}/${zone.side} reason=${zone.reason} goSince=${r(zone.goSince)} platoon=${zone.platoon.size}`);
}
```

### A.6 check68.mjs：車輛為何不回位（原樹，讀引擎狀態）

```js
// check68.mjs <root> <seed> <untilT> <id>: why a vehicle standing past the centre line does not edge back (reads engine state only).
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const [root, seedS, untilS, id] = process.argv.slice(2);
const base = pathToFileURL(resolve(root, "studio/sandbox") + "/").href;
const { DT, SandboxWorld } = await import(base + "engine.js");
const { SCENARIOS, settingsFor } = await import(base + "scenarios.js");
const scene = SCENARIOS.find(s => s.id === "obstacle");
const w = new SandboxWorld(scene, settingsFor(scene, { seed: +seedS, maxFrames: 0, trafficControl: "flagger", fidelity: "detailed", eastRate: 900, westRate: 900 }));
const r = x => typeof x === "number" ? +x.toFixed(3) : x;
while (w.time < +untilS) w.step({ observe: false });
const a = w.agents.get(id);
const home = w.homeOffset(a);
const nb = w.observeNeighbors(a, w.grid, 30);
console.log(`t=${r(w.time)} ${id} d=${r(a.d)} v=${r(a.v)} width=${r(a.width)} home=${r(home)} dTarget=${r(a.dTarget)} shuffle=${a.shuffle} wait=${a.waitReason}/${a.waitFor} maneuver=${a.maneuver ? a.maneuver.type : null}`);
console.log("lateralClear(home)=", w.lateralClear(a, nb, home), " lateralClear(d)=", w.lateralClear(a, nb, a.d));
for (const o of nb) if (!o.agent.static || true) console.log("  nb", o.agent.id, o.direction, "ds", r(o.ds), "d", r(o.d), "halfLat", r(o.halfLat), "halfLon", r(o.halfLon), "v", r(o.vAlong));
```

### A.7 dump8.mjs：到指定時刻傾印旗手狀態（副本；原樹也可）

```js
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const [root, seedS, control, untilS, idsS = ""] = process.argv.slice(2);
const base = pathToFileURL(resolve(root, "studio/sandbox") + "/").href;
const { DT, SandboxWorld } = await import(base + "engine.js");
const { SCENARIOS, settingsFor } = await import(base + "scenarios.js");
const scene = SCENARIOS.find(s => s.id === "obstacle");
const w = new SandboxWorld(scene, settingsFor(scene, { seed: +seedS, maxFrames: 0, trafficControl: control, fidelity: "detailed", eastRate: 900, westRate: 900 }));
const zone = control === "flagger" ? w.directors.get([...w.directors.directors.keys()][0]) : null;
const r = x => typeof x === "number" ? +x.toFixed(2) : x;
const ids = idsS ? new Set(idsS.split(",")) : new Set();
let lastDone = 0, lastProg = 0;
const hist = [];
while (w.time < +untilS) {
  const { events } = w.step({ observe: false });
  if (w.stats.completed !== lastDone) { lastDone = w.stats.completed; lastProg = w.time; }
  for (const e of events) if (e.type === "single_lane_phase" && w.time > +untilS - 400) console.log(`PHASE t=${r(w.time)} side=${e.permitted_side} reason=${e.reason} prev=${e.previous}`);
}
console.log(`t=${r(w.time)} done=${w.stats.completed} lastProgress=${r(lastProg)} agents=${w.agents.size}`);
const fl = a => `${a.id} ${a.type} s=${r(a.s)} d=${r(a.d)} v=${r(a.v)} wait=${a.waitReason}/${a.waitFor} stoppedFor=${r(a.stoppedFor)} man=${a.maneuver ? a.maneuver.type + (a.maneuver.borrow ? "B" : "") + ">" + a.maneuver.target_offset_m : "-"} cd=${r(a.cooldown - w.time)} commit=${zone ? zone.committed(a) : "-"} inPlat=${zone ? zone.platoon.has(a.id) : "-"} dropped=${a.directorDropped === zone}`;
if (zone) {
  console.log(`flagger state=${zone.state} side=${zone.side} reason=${zone.reason} since=${r(zone.since)} goSince=${r(zone.goSince)} order=${zone.order} batchLength=${r(zone.batchLength)}`);
  console.log("platoon:", [...zone.platoon.entries()].map(([k, v]) => `${k}:${v}`).join(" "));
  console.log("queue0:", [...zone.queue0].join(" "));
  console.log("zoneEmpty", zone.zoneEmpty(), "cleared", zone.cleared([zone.side ?? "A"]));
  console.log("zone geometry", JSON.stringify({ a: [zone.zone.a_entry_s, zone.zone.a_exit_s], b: [zone.zone.b_entry_s, zone.zone.b_exit_s] }));
  console.log("-- bodies in zone:");
  for (const a of w.agents.values()) if (!a.static && zone.bodyInZone(a)) console.log("  ", fl(a), `side=${zone.sideOf(a)}`);
  console.log("-- platoon members:");
  for (const id of zone.platoon.keys()) { const a = w.agents.get(id); console.log("  ", a ? fl(a) : id + " gone"); }
}
for (const id of ids) { const a = w.agents.get(id); console.log("ID", a ? fl(a) : id + " gone"); }
```

## 附錄 B：副本的記錄補丁

套用到副本的 `studio/sandbox/engine.js`；只增加輸出（`globalThis.__passDebug`、`__passLog`、`__gateDebug`、`__eligDebug` 未定義時什麼都不做）。

```diff
--- studio/sandbox/engine.js	2026-11-27 05:11:08.642025466 +0800
+++ <scratchpad>	2026-11-27 05:50:01.020071102 +0800
@@ -1296,6 +1296,7 @@
     const current = agent.maneuver;
     const replan = !!current && ["swerve", "filter", "return"].includes(current.type) && !!blocking &&
       blocking.direction === "same" && blocking.agent.id !== current.reason_agent_id && this.isBlockingObject(blocking.agent) && blocking.gap < 12;
+    if (globalThis.__gateDebug) globalThis.__gateDebug(agent, this, { current, replan, meeting: agent.meeting, cooldownLeft: agent.cooldown - this.time, blocking, distractedLeft: agent.distractedUntil - this.time, inJunction, holds: this.directors.holdsPass(agent, blocking) });
     if ((!current || replan) && !agent.meeting && (agent.cooldown <= this.time || replan) && blocking &&
         agent.distractedUntil <= this.time && // a distracted driver does not react with a maneuver either
         (!inJunction || obstruction(blocking.agent)) && !this.directors.holdsPass(agent, blocking)) { // flagger zone: held, or passing a vehicle
@@ -1307,6 +1308,7 @@
         lane && path.pieceAt(blocking.s).lane?.id === lane.id && agent.route.stops.some(stop =>
           !stop.virtual && stop.lane === lane.id && this.controlFor(stop.group, stop.lane)?.state === "red" &&
           stop.s >= Math.max(front, blocking.s + blocking.halfLon) && stop.s - front < 25);
+      if (globalThis.__eligDebug) globalThis.__eligDebug(agent, this, { blocking, lookahead, motorcycle, slowLeader, queueAtRed });
       const eligible = blocking.gap < lookahead && blocking.direction === "same" &&
         (this.isBlockingObject(blocking.agent) || queueAtRed || (motorcycle && slowLeader && blocking.agent.type !== "motorcycle"));
       if (eligible) {
@@ -1906,6 +1908,8 @@
 
   // Choose a lateral position to pass a blocking object, checking corridor safety.
   passOption(agent, blocking, neighbors, queueAtRed = false) {
+    const __dbg = globalThis.__passDebug && globalThis.__passDebug(agent, this);
+    const __log = (...a) => { if (__dbg) globalThis.__passLog(agent, this, ...a); };
     const motorcycle = agent.type === "motorcycle";
     const p = agent.profile;
     const clearance = p.clearance + 0.012 * agent.v;
@@ -1963,6 +1967,7 @@
     if (!this.isBlockingObject(blocking.agent)) {
       for (let i = options.length - 1; i >= 0; i--) if (options[i].borrow) options.splice(i, 1);
     }
+    __log('opts', JSON.stringify({ left, rightSide, right, ownLeft, borrowLeft, borrowRight, hi, lo, clearance, options: options.map(o => [o.type, o.borrow, +o.target.toFixed(2)]), cluster: [...cluster].map(c => c.id) }));
     if (!options.length) return { blocked: true, reason: "no_room" };
     // Prefer the smallest lateral move among options of the same kind (motorcycles keep to their side).
     if (motorcycle) options.sort((a, b) => (a.borrow - b.borrow) || Math.abs(a.target - agent.d) - Math.abs(b.target - agent.d));
@@ -2011,7 +2016,7 @@
       const deadEnd = neighbors.some(object => !cluster.has(object.agent) && object.direction === "same" && object.ds > 0 &&
         object.ds < passEnd + 80 && this.isBlockingObject(object.agent) && object.d + object.halfLat > low && object.d - object.halfLat < high &&
         !passableAhead(object));
-      if (deadEnd) continue;
+      if (deadEnd) { __log('deadEnd', option.type, option.target); continue; }
       let safe = true;
       for (const object of neighbors) {
         if (cluster.has(object.agent)) continue;
@@ -2034,7 +2039,7 @@
         // Anything alongside in the swept lateral band blocks the move outright.
         const alongside = object.ds - object.halfLon < agent.length / 2 + 4 &&
           object.ds + object.halfLon > -agent.length / 2 - (Math.abs(object.vAlong) > 1 ? 2 : 0);
-        if (alongside && object.d + object.halfLat > sweptLow && object.d - object.halfLat < sweptHigh) { safe = false; break; }
+        if (alongside && object.d + object.halfLat > sweptLow && object.d - object.halfLat < sweptHigh) { __log('alongside', option.type, +option.target.toFixed(2), object.agent.id, object.agent.static ? 'static' : object.agent.type, 'ds', +object.ds.toFixed(2), 'halfLon', +object.halfLon.toFixed(2), 'lat[', +(object.d - object.halfLat).toFixed(2), +(object.d + object.halfLat).toFixed(2), '] band[', +sweptLow.toFixed(2), +sweptHigh.toFixed(2), '] latOverlap', +Math.min(object.d + object.halfLat - sweptLow, sweptHigh - (object.d - object.halfLat)).toFixed(3), 'lonOverlap', +Math.min(agent.length / 2 + 4 - (object.ds - object.halfLon), object.ds + object.halfLon + agent.length / 2 + (Math.abs(object.vAlong) > 1 ? 2 : 0)).toFixed(3)); safe = false; break; }
         const inCorridor = object.d + object.halfLat > low && object.d - object.halfLat < high;
         if (object.direction === "opposite" && option.borrow) {
           const lateralRisk = object.d - object.halfLat < high + 1.5;
@@ -2056,13 +2061,13 @@
           // The pass ends back in our own lane with room to spare: never drive up to an oncoming vehicle (even a
           // stopped one) and finish nose to nose in its lane.
           const free = object.ds - object.halfLon - passEnd - Math.max(Math.abs(object.vAlong), speeding) * time;
-          if (free < 12) { safe = false; break; }
+          if (free < 12) { __log('oncoming_free', option.target, object.agent.id, 'free', +free.toFixed(2), 'ds', +object.ds.toFixed(2), 'v', +object.vAlong.toFixed(2), 'time', +time.toFixed(2), 'passEnd', +passEnd.toFixed(2)); safe = false; break; }
           continue;
         }
         if (!inCorridor) continue;
         // Crossing traffic (or a rider lying on the road) matters only where the pass runs, not far behind it.
         if (object.direction === "cross") {
-          if (object.ds + object.halfLon > -agent.length / 2 && object.ds - object.halfLon < passEnd) { safe = false; break; }
+          if (object.ds + object.halfLon > -agent.length / 2 && object.ds - object.halfLon < passEnd) { __log('cross', option.target, object.agent.id); safe = false; break; }
           continue;
         }
         // An obstruction further on that leaves room inside the lane is handled when we reach it.
@@ -2072,9 +2077,9 @@
         if (object.direction === "same") {
           const gapAhead = object.ds - object.halfLon - agent.length / 2;
           const gapBehind = -object.ds - object.halfLon - agent.length / 2;
-          if (object.ds >= 0 && gapAhead < passEnd && object.vAlong < passSpeed - 1) { safe = false; break; }
-          if (object.ds < 0 && gapBehind < (object.vAlong > 0.5 ? 3 : 0.5) + Math.max(0, object.vAlong - agent.v) * 2) { safe = false; break; }
-          if (object.ds >= 0 && gapAhead < 2) { safe = false; break; }
+          if (object.ds >= 0 && gapAhead < passEnd && object.vAlong < passSpeed - 1) { __log('ahead_in_corridor', option.target, object.agent.id, 'gapAhead', +gapAhead.toFixed(2), 'passEnd', +passEnd.toFixed(2)); safe = false; break; }
+          if (object.ds < 0 && gapBehind < (object.vAlong > 0.5 ? 3 : 0.5) + Math.max(0, object.vAlong - agent.v) * 2) { __log('behind_in_corridor', option.target, object.agent.id, 'gapBehind', +gapBehind.toFixed(2)); safe = false; break; }
+          if (object.ds >= 0 && gapAhead < 2) { __log('ahead<2', option.target, object.agent.id); safe = false; break; }
         }
       }
       if (safe) {
@@ -2082,6 +2087,7 @@
           borrow: option.borrow, passSpeed, clearS: agent.s + clusterEnd, queueAtRed } };
       }
     }
+    __log('blocked_gap');
     return { blocked: true, reason: "gap", passEnd, borrow: options.some(option => option.borrow) };
   }
```
