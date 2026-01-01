# v0.7 G9 關鍵案例 B：車撞機車情境格、護欄與燈桿的處置（Task 9）

日期：2026-12-08。計畫：`docs/superpowers/plans/2026-12-10-v07-pedestrian-rider-crash.md` 任務 9。分支 `v07-t9`（從 `v07` 的 9fcbf70 開，含 T8）。

新增與修改：`research/v07/key-case-motorcycle.mjs`（建構與量測）、`physics/bench/key-cases.mjs`（機車列、文獻帶列、護欄與燈桿列、結束代碼函式）、`physics/bench/key-cases.test.mjs`（13 個新測試，T8 的結束代碼測試改寫）、`physics/bench/run.mjs`（結束代碼，淨增 4 行）、登記 `…-v07-rules-register.md` 的新節 2.15（K-260 到 K-269）、本文件。**沒有改任何原生程式、沒有改模型常數。** 沒有擬合，沒有調參。

## 1. 先講限制（報告要這樣讀）

- **機車部分是「情境格加結構性檢查」，不是已驗證。** 結構性檢查是：兩車有接觸、恰好一個騎士結果且屬於四值、耗散能量不超過撞前動能、騎士停下來、輸出是有限數。這些大半只證明程式會跑。
- **沒有任何免費的機車文獻帶**（第 4 節），所以每個配置另有一列 `unavailable` 的文獻帶，不計入通過也不計入失敗。
- **這不是 ISO 13232 試驗的重現。** 交通世界的車體是核心的 `car`（4.63 × 1.78 m，1275 kg）與 `motorcycle`（1.8 × 0.7 m，230 kg，軸距 1.25 m），套件設定不了（K-263、與 T8 的 K-216 同一限制），不是標準規定的車。接觸偏移的數值是 [assumption]（K-175、K-264）。
- 付費來源（ISO 13232 全文、MASH、SAE）沒有開啟。

## 2. 配置怎麼建（K-260 到 K-264）

配置碼、接觸點碼與速度來自 ISO 13232-2:2005 免費預覽表 1（S-12，K-174）。相對航向的方向來自表 2 與圖 4：「OV x 軸相對 MC x 軸，順時針」，所以 MC 的世界航向 = OV 航向 + 相對航向（逆時針為正）。這個方向有一個自洽檢查：配置 1（相對航向 90°）時 MC 航向 +90°，MC 左側（碼 4）剛好朝向從 -x 來的 OV，與碼「MC 左側」一致。圖 4 的方向只由頁面圖片核對一次（K-260）。

OV 沿 +x 在 y = 0 行駛，前面中點在 x = 100 m 接觸。每輛車一條直線車道沿各自航向，兩條車道交叉、不接通；兩車在 tick 1 進場，名義上 3.0 s 後同時到達接觸點。

| 配置 | 碼 | OV 接觸點 | MC 接觸點 | MC 航向 | OV／MC 速度 | 建法（K-264） |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 143-9,8/0 | 前中線 | 左側 | +90° | 9.8／0 m/s | MC 足跡中心（軸距中點）在車中線上，左側面中點是接觸點；MC 靜止 |
| 2 | 114-6,7/13,4 | 前中線 | 前 | +135° | 6.7／13.4 m/s | MC 足跡前面中點在 OV 前面中點 |
| 6 | 225-0/13,4 | 前右角 | 右側 | +180° | 0／13.4 m/s | OV 靜止；接觸點是前右角圓角（半徑 0.3 m）的 45° 切點；MC 前軸再向右 0.3 m 的參考點在接觸點 |

建構的幾何由純函式 `placeConfig` 給，並有不跑原生的單元測試核對（每個配置的點位與名義時間）。

## 3. 結果（驗證台跑一次；兩次執行逐位元相同）

`node physics/bench/run.mjs --key-cases` 的 stderr：**8 pass、3 fail、0 skipped、8 unavailable。** 3 個 fail 是 T8 的 suv 拋出距離列（沒有改）；機車三列都是 pass；8 個 unavailable 是 T8 的 3 列、機車文獻帶 3 列、護欄與燈桿 2 列。

每個配置對六個騎士 id（`moto-a` 到 `moto-f`，K-266）各跑一次，六個都通過結構性檢查才算 pass。碰撞的力學量與 id 無關（六次相同），只有騎士結果與落點隨 id 而變。

| 配置 | 結果 | 實際首次接觸（tick／位置） | 接近速度 | Δv（OV／MC） | 耗散能量／撞前動能 | 騎士結果（`moto-a` 到 `moto-f`） |
| --- | --- | --- | ---: | --- | --- | --- |
| 1（143-9,8/0） | **pass** | 32／(100.00, 0.00)（名義 31） | 9.76 m/s | 1.79／9.92 m/s | 10 766 J／61 226 J | thrown_aside、fell_with_bike、thrown_aside、thrown_aside、fell_with_bike、thrown_aside |
| 2（114-6,7/13,4） | **pass** | 31／(99.89, -0.39)（名義 31，(100.00, 0.00)） | 15.53 m/s | 2.09／11.58 m/s | 28 825 J／49 267 J | 六個都是 thrown_over |
| 6（225-0/13,4） | **pass** | 31／(100.00, -0.82)（名義 31，(99.91, -0.80)） | 13.05 m/s | 1.94／10.76 m/s | 15 445 J／20 649 J | 六個都是 thrown_over |

騎士落點（主 id `moto-a`，與名義接觸點的距離，到靜止的時間）：配置 1 17.0 m、tick 52（接觸後約 2.0 s）；配置 2 10.9 m、tick 50；配置 6 11.1 m、tick 50。六個 id 的落點範圍：配置 1 7.9 到 21.7 m（fell_with_bike 約 8 m、thrown_aside 17 到 22 m）；配置 2 9.4 到 16.1 m；配置 6 9.6 到 16.2 m。全部在 200 個 tick 內靜止（tick 45 到 55）。

**讀法與注意：**

- **騎士結果是 sandbox 的示意權重按 id 雜湊抽樣，不是碰撞力學的產物。** 結果由（接近速度、撞擊側、對方類型）決定權重格（`native/core/rider.cpp:17-35`，T7 已登記為 `source_not_comparable`），再由 id 的雜湊抽樣。配置 2 與配置 6 都落在「正面撞、≥ 5 m/s、對方是車」這一格（權重 0.05／0.25／0.7／0），所以六個 id 抽到同一組結果（六個 thrown_over）；配置 1 是側面撞（0.05／0.35／0／0.6），抽到 thrown_aside 與 fell_with_bike。六次抽樣不是頻率估計，也不能拿來比較配置之間的騎士結果頻率。
- 實際首次接觸偏離名義：配置 1 晚 1 個 tick（0.1 s），配置 2 的接觸點在橫向偏 0.39 m（MC 以 135° 斜向進入，足跡的角先碰到），配置 6 偏約 0.1 m。原因沒有逐項拆開；偏離沒有修場景（K-264）。
- 接觸事件的 `kind` 標籤是核心的分類（配置 1、2 為 `side`，配置 6 為 `head_on`），不是 ISO 的接觸碼。
- 耗散能量是所有接觸事件的總和；全部小於撞前動能（比值 0.18、0.59、0.75）。這是能量帳的上界檢查，不代表耗散量正確。
- Δv 是核心 1275 kg 對 230 kg 的值，不是 ISO 試驗的值。

## 4. 文獻帶（Step 1）：沒有

- **ESV 25-0090**（機車拋出距離對撞擊速度）：HTTP 403（2026-12-08 再試仍 403，與 T7 相同）。
- **ESV 27-0132**（Carroll 等）：本次重新取得並全文轉文字，檔案 sha256 `73460cfa…691bcee0`，與 T7 登記的雜湊相同；搜尋 throw、distance、rest position、frequency、outcome，**只有假人規格與兩次全尺寸測試，沒有拋出距離或結果頻率**（只有一句說明各資料集的配置頻率不同，沒有數字）。
- **MCCS 最終報告**（FHWA-HRT-18-064）：T7 已查（printed p. 73 的騎士動作只有過多與過少代表，p. 73 項 28 的平均距離 35 ft 是全部碰撞型態的總平均，不是按配置）。14 卷補充報告與資料檔本版未開。

所以 `mc-config-1-band`、`mc-config-2-band`、`mc-config-6-band` 三列都是 `unavailable`，附來源、原因與取得日期 2026-12-08（K-267）。ISO 13232 沒有公開結果資料集（付費不買）。

## 5. 護欄與燈桿（`unavailable`）

| 列 | 狀態 | 原因 | 來源 | 取得 |
| --- | --- | --- | --- | --- |
| `roadside-guardrail` | unavailable | 車撞護欄：需要 G8 的護欄變形與可斷式電桿模型，v0.7 不做（決定 U4） | NCHRP Report 350 與 MwRSF 報告是免費來源但**本版沒有開啟**；MASH 付費不買 | 沒有取得，決定日 2026-12-08 |
| `roadside-pole` | unavailable | 車撞燈桿：同上 | 同上 | 同上 |

U4 的備案（做剛性桿案例，約 +1 日，結果可能是 fail）沒有採用。沒有假裝讀過來源。

## 6. 結束代碼（K-269）

`run.mjs --key-cases`：任何關鍵案例列是 `fail`，或驗證台列與鎖不同（`summary.unexpected`）時結束代碼 1，否則 0；`unavailable` 與 `skipped` 不算 fail。純函式 `keyCaseExitCode(counts, benchUnexpected)` 有測試（沒有 `--key-cases` 時只看驗證台列，與 T0 相同）。

**目前 `--key-cases` 的結束代碼是 1**，原因是 T8 的三個 `suv` 列（`ped-throw-suv-30`、`-40`、`-50`）是 fail（T8 如實報告，帶外不改帶、不改模型）。這不是 T9 引入的失敗；若控制者不希望已知的帶外列使整次執行失敗，需要在 T13 之前決定是否把這些列標為已知失敗（類似驗證台的 `known_failures`）。

**不影響 `--reference`：** 結束代碼只在列印與寫檔之後才設定；`--reference` 報告不含 `key_cases`（測試用 `--key-cases --reference <暫存路徑>` 同時給，確認暫存檔沒有 `key_cases`，且與已提交的 `reference-2026-12-05.json` 的差異仍是 27 個葉）。

## 7. 中立性

- 沒有改原生原始碼；建置為 `v07` 9fcbf70 的 `native/core`，二進位在 `.verification/v07/nbuild`（未提交）。
- `node research/g32/v1-neutrality-pin.mjs --check`：7 個相同；`node research/v04/neutrality-pin.mjs --check`：14 個相同。
- `node research/v06/sandbox-goldens.mjs --check`：exit 0，12 個黃金結果沒有差異。
- T0 的 12 個具名套件（`research/v07/baseline-packages.mjs --json`）的 `stream_sha256` 12 對 12 等於 `…-v07-baseline.md` 的值。
- `physics/ragdoll-check.mjs` 的 sha256 仍是 `270b4454…bd4b`。
- 驗證台 `run.mjs --reference <暫存路徑>` 與已提交的參考檔差異：27 個葉（測試內自動檢查，寫到暫存路徑，沒有覆蓋已提交檔）。

## 8. 登記補列

K-260 到 K-269 在登記的新節 2.15（T3 用 K-194 到 K-209，T8 用 K-210 到 K-220，T2 用 K-230 到 K-243，T6 用 K-250 到 K-259）。全部在第一次機車執行之前寫下；寫列時只讀過 `corridorVehicleFootprint("motorcycle")` 與 `crashVehicleSpec` 的尺寸與軸距，沒有跑過任何機車情境，值也沒有依結果改。
