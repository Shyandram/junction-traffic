# Junction 引擎實測對齊進度

[驗證計畫](superpowers/plans/2026-11-23-engine-field-validation.md)

[實測來源與校驗值](../research/fixtures/engine-field-validation/sources.json)

**車身尺寸：** 參數庫第三批（2026-11-24）起，走廊的小客車是 4.63 × 1.78 × 1.435 m（原 4.5 × 1.85 m），大型車是 11.105 × 2.5 m（原 10 × 2.5 m），聯結車維持 16.5 m。本文件在此之前的結果都以舊尺寸計算，未重跑，除非該節註明已重跑。已重跑的有「匯流算法的放行時間分解」、「匯流帶速接近與下游接收試驗」和「西雅圖同需求封道試驗」。

## 2026-11-23 首輪配對

### 桃園 A05 候入速度

以 `--compare-adaptive-entry` 在原右轉掃掠保護上啟用既有 `adaptive-queued-v1`。等候後進場的車輛可使用當下間距和制動距離容許的速度。兩組用相同幾何、路權、需求時刻、分車種初速與行人請求。以同一批有觀測的車心進線得分。下表使用 Junction C++ 加速模組。

| 片段 | 配對車輛 | 進線時間 MAE，原組 → 候入組（秒） | 人車共用影格，實測／原組／候入組 |
| --- | ---: | ---: | ---: |
| A05-01 | 380 | 4.913 → 4.868 | 17／31／31 |
| A05-02 | 428 | 7.435 → 6.703 | 37／44／44 |
| A05-03 | 580 | 12.063 → 11.908 | 18／203／187 |
| A05-04 | 505 | 11.191 → 11.165 | 9／64／64 |

各段兩組在檢查影格皆未量到汽機車外框重疊。四段的整體進線誤差仍大。以 A05-03 的 `AI>CO` 為例，原組的候入時間中位數為 13.01 秒，進線晚到中位數為 15.22 秒。右轉提早 1 公尺讓行的另一次固定需求試驗，四段共用影格都與原保護組一致。候入策略保留為可匯出的試驗選項。 [基準與觀測定義](amit-crosswalk-encounters.md#共用時間與車輛進入時機)

A05-03 候入套件已由 `--export-adaptive-entry` 匯出，C++ 與純 JS 的完整 JSONL 雜湊一致。

```bash
source .junction-env/activate.sh
for clip in 01 02 03 04; do
  node research/amit-crosswalk-traffic-cli.mjs ".junction-env/data/amit-si-4.3/A05/A05-$clip" --compare-adaptive-entry
done
```

在適應式候入之上，新增一個沿用核心頭車制動跟車的對照。仍以原右轉掃掠保護和同一批進場、行人需求執行，逐車使用三組共同樣本。

| 片段 | 進線 MAE，候入組 → 加頭車制動（秒） | 人車共用影格，實測／候入組／加頭車制動 |
| --- | ---: | ---: |
| A05-01 | 4.868 → 4.561 | 17／31／31 |
| A05-02 | 6.703 → 6.366 | 37／44／44 |
| A05-03 | 11.908 → 11.599 | 18／187／215 |
| A05-04 | 11.165 → 10.540 | 9／64／64 |

四段都未量到車體重疊。頭車制動使進線時間更接近觀測，但 A05-03 的人車共用增加 28 幀，其他三段的共用數不變。該組保留為可匯出的研究場景。A05-03 匯出後的 C++ 和 JS 重播逐位元一致。

```bash
node research/amit-crosswalk-traffic-cli.mjs .junction-env/data/amit-si-4.3/A05/A05-03 --export-leader-braking a05-leader
node research/corridor-cli.mjs a05-leader/manifest.json > a05-leader/replay.jsonl
```

#### 直行車提早讓行

在頭車制動組固定所有需求、幾何和右轉設定，只調整行人接近直行衝突區時停止放行新車的距離。已取得通行許可的車可以清空衝突區。用 A05-03 比較 1、2、3 公尺，分別得到 193、187、159 個共用影格，原頭車制動組為 215。將 3 公尺固定後重跑其他三段。

| 片段 | 共用影格，實測／頭車制動／加 3 公尺讓行 | 進線 MAE，頭車制動 → 加讓行（秒） |
| --- | ---: | ---: |
| A05-01 | 17／31／31 | 4.561 → 4.561 |
| A05-02 | 37／44／44 | 6.366 → 6.366 |
| A05-03 | 18／215／159 | 11.599 → 11.665 |
| A05-04 | 9／64／64 | 10.540 → 10.540 |

A05-03 最大變化來自 `CI→AO`，該動線的人車共用由 102 降至 66 幀。`AI→CO` 為 93 降至 82 幀，`CI→DO` 為 29 降至 22 幀。同一影格可有多條動線，分項不能相加。三模式在四段都未量到汽機車外框重疊，3 公尺組完成數與頭車制動組一致。全部 81 個配對實測共用影格都出現在 `DI→CO`。這個改善先保留於可選的研究場景，A05-03 匯出後的 C++ 與純 JS 重播逐位元一致。 [A05 動線與觀測限制](amit-crosswalk-encounters.md)

原轉向保護基準組另有配對占用結果，位於報表的 `turn_protection.vehicle_entry_alignment`。以首次觀測到車輛中心在行穿線內，到首次無該車中心占用的時間差衡量占用。配對須在實測與模擬均有連續的占用影格，且前後都有共同時鐘影格。若車輛在邊界附近遺失，這個口徑可能低估占用時間。四段中右轉的平均占用皆比實測長 0.33–0.52 秒，直行也長 0.37–0.46 秒。釐清來源需逐車比對行穿線內速度、通過路徑長度及排隊影響。

| 片段 | 右轉配對數 | 右轉平均占用，實測 → 模擬（秒） | 直行配對數 | 直行平均占用，實測 → 模擬（秒） |
| --- | ---: | ---: | ---: | ---: |
| A05-01 | 29 | 0.60 → 0.93 | 351 | 0.63 → 1.09 |
| A05-02 | 39 | 0.63 → 1.16 | 389 | 0.71 → 1.15 |
| A05-03 | 55 | 0.52 → 0.98 | 525 | 0.80 → 1.20 |
| A05-04 | 37 | 0.47 → 0.85 | 468 | 0.81 → 1.18 |

```bash
for clip in 01 02 03 04; do
  node research/amit-crosswalk-traffic-cli.mjs ".junction-env/data/amit-si-4.3/A05/A05-$clip" \
    --through-pedestrian-approach-m 3 --export-through-yield "a05-through-yield-$clip"
done
```

#### 行穿線車速與通過路徑

在實測和模擬中配對相同車輛。進出兩側均須有同一車輛可見的相鄰影格，區內影格須連續。用相鄰車心位置的線段內插矩形邊界，按矩形內樣本線段累計平面路徑，再除以內插占用時間。以下是各車均等加權的平均值。

| 片段 | 直行配對數 | 直行路徑，實測／模擬（m） | 直行均速，實測／3 公尺組／加巡航（m/s） | 右轉配對數 | 右轉路徑，實測／模擬（m） |
| --- | ---: | ---: | ---: | ---: | ---: |
| A05-01 | 351 | 4.97／4.96 | 8.64／4.79／5.00 | 29 | 3.40／5.12 |
| A05-02 | 390 | 4.97／4.96 | 7.81／4.60／4.81 | 39 | 3.75／5.12 |
| A05-03 | 525 | 4.98／4.96 | 7.41／4.40／4.62 | 55 | 3.01／5.11 |
| A05-04 | 468 | 4.97／4.96 | 7.83／4.43／4.64 | 37 | 2.76／5.11 |

直行路徑長度接近實測，平均車速低約 3–4 m/s。右轉路徑則長 1.38–2.35 m，模擬車速偏低 0.36–1.17 m/s。在 3 公尺組上，將直行的期望巡航速度乘 1.5 並維持 13.9 m/s 上限，實測到達時序、入口速度、行人及右轉參數照舊。直行占用偏差因此各縮小 0.07–0.10 秒。

| 片段 | 進線 MAE，3 公尺組 → 加巡航（秒） | 共用影格，實測／兩個模擬組 |
| --- | ---: | ---: |
| A05-01 | 4.561 → 4.440 | 17／31 |
| A05-02 | 6.366 → 5.750 | 37／44 |
| A05-03 | 11.665 → 10.485 | 18／159 |
| A05-04 | 10.540 → 9.779 | 9／64 |

兩個模擬組各段的完成數一致，量測到的汽機車外框重疊均為零。A05-03 巡航候選的 C++ 與純 JS 重播逐位元一致。這四段均屬開發資料，參數保留為研究選項。逐車配對統計依動線列在輸出的 `adaptive_entry_comparison.through_yield.vehicle_traversal`。

```bash
source .junction-env/activate.sh
for clip in 01 02 03 04; do
  node research/amit-crosswalk-traffic-cli.mjs ".junction-env/data/amit-si-4.3/A05/A05-$clip" \
    --through-pedestrian-approach-m 3 --through-cruise-speed-factor 1.5 \
    --export-through-yield "a05-through-cruise-$clip"
done
```

#### 依空拍重建右轉路徑

只用 A05-01 的 32 筆 `DI→CO` 車心軌跡。以量測行穿線的橫向座標 −5、−3、−1、+1 公尺四條線為控制點，逐車內插穿越位置，再取距行穿線外緣的縱向中位數。依序為 +3.07、+1.28、+0.14、−0.69 公尺。保留量測入口、出口車道接點及原本的右轉速度設定，重算掃掠衝突區和行人讓行帶。將同一組控制點固定後套到 A05-02、03、04。這三段用於本次右轉幾何的跨片段驗證，先前已用於其他交通模型開發。

| 片段 | 右轉有效配對 | 右轉路徑，實測／原組／校正（m） | 右轉占用，實測／原組／校正（秒） | 共用影格，實測／原組／校正 |
| --- | ---: | ---: | ---: | ---: |
| A05-01，校正 | 29 | 3.39／5.12／3.39 | 0.58／0.94／0.62 | 17／31／20 |
| A05-02 | 39 | 3.75／5.12／3.39 | 0.61／1.15／0.76 | 37／44／30 |
| A05-03 | 55 | 3.01／5.11／3.32 | 0.51／0.98／0.63 | 18／159／151 |
| A05-04 | 37 | 2.76／5.11／3.31 | 0.44／0.86／0.55 | 9／64／47 |

原組和校正組皆用 3 公尺直行讓行與 1.5 倍直行巡航。四段的需求與分車種完成數一致，校正組的 9,178 個右轉掃掠區間均未量到車身重疊，逐幀汽機車外框檢查亦為零。A05-03 的全部車輛進線 MAE 為 10.48 秒降到 10.46 秒，右轉單獨為 2.47 秒升到 2.59 秒。右轉共用影格由 18 降到 12，實測是 18。整體剩餘偏差主要在直行，`AI→CO` 有 82 幀、`CI→AO` 有 76 幀，同一影格可能重複計入。兩條動線的候入中位數為 12.81 秒及 5.21 秒。A05-03 校正套件的 13,355 行 C++ 與純 JS 重播逐位元一致。

```bash
source .junction-env/activate.sh
a05=.junction-env/data/amit-si-4.3/A05
for clip in 01 02 03 04; do
  node research/amit-crosswalk-traffic-cli.mjs "$a05/A05-$clip" \
    --through-pedestrian-approach-m 3 --through-cruise-speed-factor 1.5 \
    --right-turn-calibration "$a05/A05-01" --export-through-yield "a05-right-turn-$clip"
done
```

#### 西向內側機車分流與外側排隊

將既有西向內側分流套到前述 3 公尺讓行、直行巡航與右轉校正組。以空拍進場量測線上的車頭橫向位置分配機車，共 81 輛機車移到同一名目車道內的第二通道。保持入口時刻、初速、巡航速度、車種和行人資料。本對照使用已量測的橫向位置，模擬其他地點時仍需生成分流行為。

| 片段 | 進線 MAE，原組 → 分流（秒） | 人車共用影格，實測／原組／分流 | 移至第二通道的機車 |
| --- | ---: | ---: | ---: |
| A05-01 | 4.437 → 3.659 | 17／20／20 | 18 |
| A05-02 | 5.753 → 4.481 | 37／30／30 | 20 |
| A05-03 | 10.463 → 9.420 | 18／151／137 | 22 |
| A05-04 | 9.767 → 9.165 | 9／47／47 | 21 |

分流組各段的分車種完成數一致，逐幀汽機車外框及右轉掃掠均未檢出重疊。A05-03 西向內側實測 11 對並排，分流組為 13 對。A05-03 的 `CI→AO` 候入中位數從 5.21 降到 2.60 秒。`AI→CO` 仍為 12.81 秒。

A05-03 外側 `motor-3:in` 的 168 筆需求包含 140 輛機車，候入中位數 13.96 秒。原組的平均請求初速 8.28 m/s，入場時平均僅 0.61 m/s。該入口車輛的等待原因中，下游接收不足出現 825 車輛影格，掃掠衝突及行人分別出現 178 與 65 車輛影格。這是已入場車輛的停車原因，能確認下游壅塞在模型中存在。外側實測有 11 對機車並排、47 對次影格，分流組在該車道為零。外側新增通道須先核對可用路寬和右轉交織範圍。

A05-03 分流套件的 13,355 行 C++ 與純 JS 重播逐位元一致。逐車道診斷位於 JSON 的 `adaptive_entry_comparison.vehicle_center_entry_by_nominal_lane` 和 `adaptive_entry_comparison.through_yield.parallel_riders_by_nominal_lane`。

```bash
source .junction-env/activate.sh
a05=.junction-env/data/amit-si-4.3/A05
for clip in 01 02 03 04; do
  node research/amit-crosswalk-traffic-cli.mjs "$a05/A05-$clip" \
    --through-pedestrian-approach-m 3 --through-cruise-speed-factor 1.5 \
    --right-turn-calibration "$a05/A05-01" --through-motorcycle-sublanes \
    --export-through-yield "a05-right-turn-sublanes-$clip"
done
```

#### 外側機車通道與右轉交織

在四份 `A05-*_background.jpg` 核對出口側的白色虛線與紅色路緣。各片中較遠處可同時讀取兩條線的截面，分別採像素欄 1400、1404、1394、1426，線中心相差 36、36、37、36 px。使用資料的 0.08 m/px，約 2.9 公尺。靠近出口接點的路寬由虛線方向向上游投影，紅線與道路邊緣的判讀精度約為數個像素。固定通道的車身全部留在同向可行駛路面，與相鄰模擬車道的最寬車身保持 0.15 公尺。A05-01／02 以行穿線外緣作保守路面上限，A05-03／04 另採外緣至路緣之間較保守的 0.60 公尺。機車通道中心仍在行穿線量測矩形內。現有車道中心與名目虛線有偏差，這個安排應解讀為路面內的條件式路徑。

外側通道依空拍入口車頭位置分配。右轉的獨立幾何保護使用機車車寬，並於右轉接入共用出口前結束。第一次使用大車外框計算整條出口的互斥區，四段都無法清空。共用出口上的直行車被這個區間視為轉彎側。改成只保護實際交織段後，兩類車仍遵守既有跟車、讓行與出口接收空間。這四段的行人及汽機車都完成，外側入口只改了指定機車的車道，逐車需求及行人檔案其餘欄位一致。

| 片段 | 外側候入中位數，原組 → 加外側（秒） | 全車進線 MAE，原組 → 加外側（秒） | 人車共用影格，實測／原組／加外側 | 外側並排車對，實測／加外側 |
| --- | ---: | ---: | ---: | ---: |
| A05-01 | 4.55 → 0.00 | 3.66 → 1.76 | 17／20／22 | 8／16 |
| A05-02 | 2.90 → 0.00 | 4.48 → 3.12 | 37／30／24 | 2／7 |
| A05-03 | 13.96 → 0.60 | 9.42 → 5.35 | 18／137／84 | 11／34 |
| A05-04 | 14.16 → 0.20 | 9.16 → 4.48 | 9／47／28 | 9／16 |

原組已有西向內側通道。新增外側後，四段有 264 輛機車被分配到新通道。逐幀汽機車外框與 8,771 個右轉掃掠區間均未量到重疊。A05-03 的近距離影格維持 10，實測配對組為零。外側並排四段皆高估。A05-03 的 13,355 行 C++／純 JS 重播逐位元一致。此設定保留為使用實測入口位置的研究選項。要評估一般自訂地點，仍需驗證可動態進出通道的行為模型。

```bash
source .junction-env/activate.sh
a05=.junction-env/data/amit-si-4.3/A05
for clip in 01 02 03 04; do
  node research/amit-crosswalk-traffic-cli.mjs "$a05/A05-$clip" \
    --through-pedestrian-approach-m 3 --through-cruise-speed-factor 1.5 \
    --right-turn-calibration "$a05/A05-01" --through-motorcycle-sublanes \
    --through-outer-motorcycle-sublane --export-through-yield "a05-outer-$clip"
done
```

### 新場址驗收鎖定

已取得 Dataverse AMIT-SI 4.3 的 `A02.zip`，官方 MD5 為 `35f61dbd7ae1663bbd7ef7f81ff9124e`，本機 SHA-256 為 `8592d02cd6ff29348538b3b8200a3bf49052ea57374acba72f9573e810be8a34`。鎖定 A03-01 為校正、A02-01／02／03 的 `A:C` 為整場址保留對照，使用現有 `amit-cross-site-cli.mjs` 的候選設定與通過線。出入口通過須保留分車種覆蓋率，流量門檻沿用 `Σ|模擬−實測|/Σ實測 ≤15%`。另外列出旅行時間和候入，以辨別改善是來自更早進場或在場內加速。這個試驗只對應直行交通行為，A05 人車共同占用另需具備行人軌跡的獨立留出資料。 [A02 官方附件](https://dataverse.lib.nycu.edu.tw/file.xhtml?fileId=8795&version=4.3)

A03-01 選出的設定為汽車 13 m/s、機車 14 m/s 並允許接線內同流向跟車。A02-03 原始表的零時長、重複相位列皆位於前一相位末端。匯入器略過這些列並保留來源列號，後續正時長列照常計入。

| 片段 | 汽車／機車出口總數，實測 → 模擬 | 120 秒窗出口流量誤差，汽車／機車 | 入口至出口平均用時偏差，汽車／機車（秒） |
| --- | --- | --- | --- |
| A02-01 | 158 → 157／172 → 173 | 18.35%／16.86% | +3.23／+3.64 |
| A02-02 | 202 → 199／174 → 171 | 9.41%／7.47% | +4.26／+2.56 |
| A02-03 | 180 → 180／187 → 187 | 21.11%／19.25% | +4.41／+4.36 |

只有 A02-02 兩種車都達 15% 出口門檻。三段總數接近，120 秒分窗及旅行時間仍有明顯誤差。整個 A02 的相同動線驗收未通過。完整 JSON 保留出入口／停止線、各時窗和截尾車輛。

```bash
data=.junction-env/data/amit-si-4.3
node research/amit-cross-site-cli.mjs "$data/A03/A03-01" "$data/A02/A02-01" "$data/A02/A02-02" "$data/A02/A02-03" \
  --training-movement A:C --holdout-movement A:C --release 4.3
```

#### A02 停止線的逐綠燈驗證

凍結上節 A03-01 的速度設定，使用同一條上游 12 m 量測線、同一批旅次、動線與來源號誌。獨立 SUMO 匯出同一條單通道，逐一驗證路徑及號誌時鐘。SUMO 採固定請求速度與自身的插入及停止線規則，並維持一條 3.2 m 的合成車道。Junction 的固定中心線在此試驗將實測直行流集中為一列。幾何為單一動線近似，實測可能有不同車道的車頭先後或同時越線。

首車以現地轉綠前有已入觀測範圍的停等車、且兩邊都觀測到首車越線的週期計分。時距使用雙方完整觀測的共同綠燈週期，納入各週期相鄰汽機車的車頭間隔，包含同時越線的零秒。這是整段綠燈的放行時距，包含需求暫歇。隊尾以轉綠前一幀、速度不超過 0.5 m/s 的車尾到停止線距離計量，車尾碰到上游線視為截尾，只在逐引擎共同未截尾的週期估計 P90。

| 片段 | 首車共同週期 | 首車 MAE，SUMO／Junction 原版／起步候選 | 原版放行時距中位數絕對差，SUMO／Junction | 共同未截尾隊尾，SUMO／Junction |
| --- | ---: | --- | --- | --- |
| A02-01 | 6 | 1.04／1.74／1.15 s | 0.08／0.36 s | 2／0 |
| A02-02 | 7 | 1.50／2.12／1.61 s | 0.07／0.65 s | 6／2 |
| A02-03 | 8 | 1.00／1.43／0.53 s | 0.10／0.55 s | 6／2 |

原 Junction 在 21 個現地有排隊的綠燈週期中，首車都在轉綠時刻越線。核心將可通行的車頭停在量測線，下一步一移動，幾何插值會把越線時間記在該步起點。獨立 SUMO 首車在綠燈後 0.54–0.88 秒越線，空拍為 0.26–4.58 秒。兩個基準的首車 MAE 均高於原定 0.5 秒。SUMO 的放行時距差均在 0.3 秒內。其三段各有 1／3／1 輛候入至片尾，無記錄碰撞或傳送。隊尾分母小且留在觀測範圍內的短隊列比例不一，維持資料不足。

起步候選沿用 A04 已有的機車首車反應 1.0–2.6 秒及種子 202504，固定地圖、需求與號誌。三段觸發 4／3／6 次起步等待，首車誤差下降，仍高於門檻。放行時距差為 0.37／0.65／0.55 秒。此結果支持把首車起步與後續放行分開驗證。下一個現地對照需保存號誌轉綠後首次移動畫面、起步車頭離停止線距離和前車狀態，才可區分快速反應、起始位置與跟車問題。三片各自核對 C++ 和純 JS，完整計分及候選報告逐位元一致。SUMO 重跑在移除生成時間註解後，三片逐車軌跡雜湊均一致。這批是保留路口的兩種單跑對照，混合模式的號誌驗收待做。

```bash
source .junction-env/activate.sh
data=.junction-env/data/amit-si-4.3
dir=.junction-env/results
for clip in 01 02 03; do
  prefix="$dir/a02-$clip-signal-rerun"
  node research/amit-cross-site-cli.mjs "$data/A03/A03-01" "$data/A02/A02-$clip" \
    --training-movement A:C --holdout-movement A:C --release 4.3 --signal-audit \
    --queue-start-response research/fixtures/amit-a04-start-response.json \
    --export-holdout "$prefix-core" > "$prefix-junction.json"
  node research/amit-sumo.mjs "$prefix-core/manifest.json" "$prefix-junction.json" "$prefix-sumo"
done
```

已驗證逐週期結果存於 `.junction-env/results/a02-{01,02,03}-signal-sumo-verified/report.json`，起步反應試驗存於 `.junction-env/results/engine-field-a02-signal-response-cpp.json`。 [週期計分](../research/amit-signal-acceptance.mjs) · [原生 SUMO 對照](../research/amit-sumo.mjs)

#### A02 首車起步與停車位置分解

以轉綠前一幀速度不超過 0.5 m/s、車頭在上游線與停止線之間、曾通過上游量測線的首個越線車輛為樣本。偵測車頭沿停止線法向連續三段各前移至少 0.02 m，將第一段起點記為可辨識的持續移動起點。逐週期保存停車位置、轉綠到持續移動、持續移動到越線。三段 A02 的 23 個已知紅轉綠週期有 20 筆現地配對。其餘三筆分別是轉綠前仍在移動、尚未通過上游量測線，以及當幀沒有該車。原始 AMIT 影格只有 tick，起步觀測器依資料步長還原時間。SUMO 與 Junction 使用相同觀測程序。

| 片段 | 現地可配對 | 現地停車距離中位數 | 現地轉綠至移動中位數 | 現地移動至越線中位數 |
| --- | ---: | ---: | ---: | ---: |
| A03-01 開發 | 5 | 4.32 m | 2.00 s | 2.20 s |
| A02-01 | 5 | 0.72 m | 1.20 s | 0.80 s |
| A02-02 | 7 | 0.48 m | 1.40 s | 0.45 s |
| A02-03 | 8 | 0.35 m | 0.95 s | 0.36 s |

A02 的 Junction 原版三項中位數皆為零。原生 SUMO 車頭停在約 1 m 上游，綠燈時開始移動，再耗約 0.55–0.70 s 越線（各片中位數）。A04 的機車起步設定只增加部分週期的起步等待，車頭仍停在線上。A03 和 A02 的停車距離分布不同，暫不將 A03 的距離參數直接移植。

選用 `closed_loop.signal_stop_setback_m` 時，紅燈或黃燈要求停車且車頭尚未到停止位置，會在原停止線上游預留空間。已進入該空間的車使用原停止線，已有通過許可的車依原規則行駛。量測線與路網幾何維持一致。以 SUMO 量到的約 1 m 作為固定的對照距離。最初只在紅燈保持距離，A02 的 11 個週期仍有首車停在線上，逐幀確認其中 9 輛先在黃燈進入最後 1 m。將要求停車的黃燈也納入後，23 個模型週期中有 20 個首車按設定停在約 1 m。（2026-11-25 補記，G15 Task 13 修正第 1 輪：自 ea77335 起，停車門控採用 SUMO 的舒適停車保護，數字距離也一樣。能在停止線前以舒適減速度停住、卻停不到退縮線的車，改停在舒適停車位置，不再使用原停止線；依程式推得、沒有另外執行驗證的是，紅燈時已停在退縮範圍內的車會原地停住。本段「已進入該空間的車使用原停止線」是改動前的行為。本節下表的 1 m 欄、本節的已驗證輸出、下一節消融表用 1 m 停車距離的欄，以及即時混合的候選，都早於這次改動，沒有重跑；它們會改變，是從 G15 E2 的 S1（數字 1 m）改變推得的。詳見 [`docs/car-traffic-parity-results.md`](car-traffic-parity-results.md) P2 節。）

| 片段 | 原 Junction 首車 MAE | 機車起步反應 | 1 m 停車距離 | 1 m 加起步反應 |
| --- | ---: | ---: | ---: | ---: |
| A02-01 | 1.74 s | 1.15 s | 0.95 s | 1.04 s |
| A02-02 | 2.12 s | 1.61 s | 1.52 s | 1.22 s |
| A02-03 | 1.43 s | 0.53 s | 0.97 s | 0.84 s |

合併組相對原 Junction 在 21 個首車計分週期平均改善 0.73 s，95% 區間為 [0.36, 1.12] s。相對只用起步反應改善 0.04 s，區間為 [−0.22, 0.30] s。用原組與候選對同一現地週期的絕對誤差差值，按片段分層重抽完整週期 10,000 次，種子 42。區間只涵蓋這三片。合併組放行時距中位數差 0.31／0.57／0.55 s，首車及時距均未通過門檻。保留選用用法。這批還沒有即時混合組和足夠的未截尾隊列。此次按需求使用 C++ 執行，106 項回歸通過。

```bash
source .junction-env/activate.sh
data=.junction-env/data/amit-si-4.3
dir=.junction-env/results
node research/amit-cross-site-cli.mjs "$data/A03/A03-01" \
  "$data/A02/A02-01" "$data/A02/A02-02" "$data/A02/A02-03" \
  --training-movement A:C --holdout-movement A:C --release 4.3 --signal-audit \
  --signal-stop-setback-m 1 --queue-start-response research/fixtures/amit-a04-start-response.json \
  > "$dir/engine-field-a02-signal-setback-rerun.json"
```

以本節 Junction 報告替換上節 SUMO 指令的第二個參數，即可另得各段 SUMO 的起步分段。已驗證輸出位於 `.junction-env/results/engine-field-a02-signal-setback-red-yellow-cpp.json` 和 `.junction-env/results/a02-{01,02,03}-signal-motion-verified-sumo/report.json`。 [起步觀測](../research/amit-signal-motion.mjs) · [核心門控](../research/corridor-world.mjs) （2026-11-25 補記：這些輸出早於 ea77335 的舒適停車門控，見本節前面的補記。）

#### A02 與 SUMO 的逐項消融

前兩節的 SUMO 對照只指定車長、車寬與最高速，其餘沿用 SUMO 1.28.0 預設。以 TraCI 讀出實際值並對照官方文件：小客車與機車皆為 Krauss，`tau` 1 s、`minGap` 2.5 m、`sigma` 0.5、決策步長 0.1 s；加速／減速為 2.6／4.5 與 6／10 m/s²。TraCI 對未設定的 `jmStoplineGap` 回傳空字串，文件預設為 1 m，量到的停車距離 0.994–0.997 m 與之相符。另外，A02 的 Junction 基準未啟用 `leader-braking-v1`，前述合成試驗中與 Krauss 的 3×10⁻⁴ m/s 一致性不涵蓋此基準。 [SUMO 車種參數](https://sumo.dlr.de/docs/Definition_of_Vehicles%2C_Vehicle_Types%2C_and_Routes.html) · [路口模型參數](https://sumo.dlr.de/docs/Definition_of_Vehicles%2C_Vehicle_Types%2C_and_Routes.html#junction_model_parameters)

每次只改 SUMO 一項，再反向讓 Junction 套用 SUMO 的值。SUMO 含 `sigma` 的組各跑 10 個種子，種子間差約 ±0.01–0.03 s，比現地每片 6–8 個週期的不確定小得多。

| 片段 | SUMO 預設 | SUMO 停止線間隙 0 | Junction 原版 | Junction 1 m 停車距離 |
| --- | ---: | ---: | ---: | ---: |
| A02-01 首車 MAE | 1.04 s | 1.56 s | 1.74 s | 0.95 s |
| A02-02 首車 MAE | 1.50 s | 1.96 s | 2.12 s | 1.52 s |
| A02-03 首車 MAE | 1.00 s | 1.29 s | 1.43 s | 0.97 s |

首車差距主要來自 SUMO 的 1 m 停止線間隙。設為 0 後，與 Junction 的差距減少 65–73%。Junction 加 1 m 停車距離後，三片按週期重抽都與 SUMO 無顯著差異。兩種引擎的轉綠到起動都是 0 s，現地約 1 s。1 m 只多出行駛該距離的時間（機車約 0.53 s、小客車約 0.83 s），起步反應仍然缺失。調低 SUMO 加速度也會讓首車 MAE 變好，原因相同。（2026-11-25 補記：自 ea77335 起，1 m 停車距離也經過舒適停車門控。「Junction 1 m 停車距離」欄（`j-setback1`）、下表「Junction 套用 SUMO 全部參數」欄（`j-sumo-all`），以及其他設 `signal_stop_setback_m: 1` 的變體，都早於這次改動，沒有重跑；它們會改變，是從 G15 E2 的 S1 改變推得的。改動內容見前一節的補記。）

| 片段 | SUMO 預設 | SUMO 延後者 0 速入場 | SUMO 全部 0 速入場 | Junction 原版 | Junction 套用 SUMO 全部參數 |
| --- | ---: | ---: | ---: | ---: | ---: |
| A02-01 放行時距中位數 | 1.60 s | 1.84 s | 2.22 s | 2.04 s | 2.12 s |
| A02-02 放行時距中位數 | 1.61 s | 2.18 s | 2.40 s | 2.35 s | 2.32 s |
| A02-03 放行時距中位數 | 1.57 s | 1.79 s | 2.17 s | 2.02 s | 2.11 s |

`sigma`、`minGap`、加速度或減速度改成 Junction 的值，SUMO 的中位數仍在 1.50–1.67 s。`tau` 改 1.5 s 會升至約 2.0 s，但兩邊都用 1 s，這只是敏感度。Junction 套用 SUMO 的間距、加減速度、`leader-braking-v1` 與 1 m 停車距離後仍為 2.11–2.32 s（現地中位數另見前節），三片都顯著差於 SUMO。`sigma` 對首車 MAE 只差 +0.01 至 +0.03 s，對時距差 −0.05 至 +0.03 s，現有資料不支持加入對應的隨機減速。

會移動時距的是入場速度。SUMO 按需求的 `departSpeed` 入場（誤差 5×10⁻⁹ m/s 內），其中 53–67% 的車延後入場，但不降速；Junction 延後的車以 0 m/s 入場，準時者約降至 7 m/s。入場點距停止線只有 12 m，停止線時距幾乎等於入場時距：SUMO 約每 1.6–1.7 s 一輛，Junction 每 2.0–2.3 s。SUMO 改成延後者或全部 0 速入場後，Junction 落在兩者之間。

反向驗證未能收斂。讓 Junction 使用 SUMO 實際的入場時刻與速度，時距仍為 2.00／2.34／2.08 s，因為 Junction 的候入規則會再延後這些車。暫時改成「按需求速度入場否則等待」並沿用 Junction 的前車安全式，三片分別有 41／43／70 輛留在候入，中位數惡化至約 2.45 s。拿掉前車檢查則為 2.00／2.24／2.01 s。既有 `adaptive-queued-v1` 只改善約 0.1 s。因此入場速度是強候選，剩餘差距在 12 m 入場區內 Junction 候入與跟車的交互，尚未定位。

> 2026-11-25 補記（G15 Tasks 8–9）：「按需求速度入場否則等待」現在是 Junction 的 I1 入場模式（`closed_loop.admission: "demand-speed-v1"`），消融的 `insertion: "sumo-like-diagnostic"` 直接對應到它。以目前程式重跑 `j-ins-lb`，三片留在候入的是 43／45／80 輛（上文的 41／43／70 已無法逐一重現），中位數 2.45／2.17／2.49 s。I1 無法表達 `j-ins`（未開 `leader-braking-v1`）與拿掉前車檢查的 `j-ins-sumo-all-ignore-leader`，兩者已刪除；最後能重現它們的 commit 是 587a2db（Task 8，修補錨點已更新），P0 結束時的 0484be0 也可以。輸出的 `insertion_blocks` 改為 `{ leader, stationary, speed_limit }`：移除 `ignore`、`leader_formula`、`leader_fallback`，新增 `speed_limit`。詳見 [`docs/car-traffic-parity-results.md`](car-traffic-parity-results.md) P1 節。

SUMO 的時距分數有一部分是巧合：現地 11–19% 的時距低於 0.5 s（近乎並排越線），兩種單列引擎都接近 0%，SUMO 的中位數恰好落在現地附近。所有 SUMO 執行均無碰撞、傳送或緊急煞車。

> 2026-11-25 補記（G15 Task 12，裁定 T12-b）：上句只在 3c87ff8（小客車長 4.5 m）成立。目前的程式用參數庫第 3 批的小客車長 4.63 m，SUMO 在 A02-03 會碰撞：G15 E1 的 10 個種子中，`default` 共 391 次，`depart-max` 共 484 次；其他片段都是 0。碰撞的機制尚待依裁定 T12-b 定位，在那之前，有碰撞的 SUMO 結果不能當作對照。詳見 [`docs/car-traffic-parity-results.md`](car-traffic-parity-results.md) P1 節。
>
> 2026-11-25 補記（G15 Task 13，裁定 T12-b）：機制已定位，是 SUMO 1.28.0 插入檢查的浮點數漏洞。SUMO 用 `(pos − length) + length` 重算車頭，A02-03 的 `departPos` 對 4.63 m 小客車會少 1 ulp，同一步在同一位置入場的兩輛車因此互相看不到（`MSLane.cpp`:966、:1500、:3851、:3894，`MSVehicle.cpp`:5171、:5246，tag v1_28_0）。4.5 m 沒有這個誤差，所以 3c87ff8 沒有碰撞。修正後的 `departPos` 往下移 1 ulp（1.8×10⁻¹⁵ m，`research/amit-sumo.mjs` `sumoDepartPos`）。重跑 A02-03 `default` 與 `depart-max` 各 10 個種子，碰撞都是 0；其他五片的 SUMO 執行逐位元組不變。

```bash
source .junction-env/activate.sh
bash research/amit-sumo-ablation-run.sh .junction-env/results/amit-sumo-ablation
```

約 2 分鐘重現全部變體與表格。設 1 m 停車距離的變體會因 ea77335 而和上表不同，見上方 2026-11-25 補記。 [消融程式](../research/amit-sumo-ablation.mjs) · [SUMO 變體](../research/fixtures/amit-sumo-ablation/sumo-variants.json) · [預設值讀取](../research/amit-sumo-vtype-defaults.py)

#### A02 同需求即時混合首車與流量比較

循同一份 A02 單通道套件、實測發車請求、標線、號誌與量測時窗。SUMO 單跑用其原生號誌路口。混合由 SUMO 在上游量測線插入，交給 Junction C++ 計算號誌、停等與跟車，車頭到下游交接線後交回 SUMO。兩組用同一個種子、SUMO 原生汽機車參數和數值請求速度。混合的上游插入在 Junction 接管前，兩組插入看到的下游狀態會不同。Junction 保留出口回接車體回饋。評分結束後另開綠燈 120 秒清車，這段只用來確認全部交接與抵達。

| 片段 | 同一批首車週期 | 首車 MAE，SUMO／原混合／候選混合 | 候選相對 SUMO 改善及 95% 區間 | 放行時距中位數差，SUMO／候選 |
| --- | ---: | --- | --- | --- |
| A02-01 | 6 | 1.04／1.74／1.19 s | −0.15 [−0.66, 0.47] s | 0.08／0.50 s |
| A02-02 | 7 | 1.50／2.12／1.28 s | +0.21 [−0.05, 0.67] s | 0.07／0.62 s |
| A02-03 | 8 | 1.00／1.43／1.20 s | −0.19 [−0.75, 0.62] s | 0.10／0.51 s |

候選沿用上一節合併的 1 m 停車距離及機車起步反應，兩種混合共用原候入模型。表格使用種子 42，改善量以 SUMO 誤差減混合誤差，按各片配對連續 2 個可評週期重抽 10,000 次。各報告另外保存 1 與 3 週期區塊。用種子 42–46 重跑 SUMO 單跑和候選混合，三片的首車改善量範圍依序為 −0.151 至 −0.146、+0.214 至 +0.218、−0.199 至 −0.195 s。五個種子量的是同一片在模擬中的變動，現地樣本分母維持 6／7／8。兩種模式的首車誤差都超過 0.5 s，候選混合的放行時距差亦超過 0.3 s。隊尾共同未截尾週期有限，維持資料不足。（2026-11-25 補記：這裡的候選早於 ea77335 的舒適停車門控，沒有重跑，見「A02 首車起步與停車位置分解」的補記。）

| 片段 | SUMO 出口流量絕對誤差，汽車／機車 | 候選混合出口流量絕對誤差，汽車／機車 | 候選混合上游提案至實際入場平均 |
| --- | --- | --- | --- |
| A02-01 | 5.06%／2.91% | 20.89%／19.19% | 7.41 s |
| A02-02 | 4.95%／5.17% | 9.41%／10.34% | 5.28 s |
| A02-03 | 6.67%／7.49% | 24.44%／18.18% | 10.56 s |

流量沿用 120 秒分窗的絕對計數誤差總和除以實測總量。SUMO 三片都達 15% 門檻，候選混合僅 A02-02 兩種車達門檻。A02-01／02／03 的原混合提案至入場平均為 6.91／4.64／9.60 s。直接擋下候入的是入口已有車身或空間不足。擴充後的場景把實測直行動線集中在一列，號誌停車與放行會影響上游候入。現有數字可用來比較同一個單通道模型的誤差，場址實際各車道的流向分配及外部隊列仍待獨立觀測。

三片 332／378／368 輛在原混合及五種子候選均完成移交、回接與抵達，受檢幀未量到跨引擎及待回接車體重疊。最大入口投影差約 0.17 µm。逐步動作重播核對一致。共用交接程式改動後，A05-03 既有步末候入組的動作、移交收據及配對檔仍逐位元一致。

```bash
source .junction-env/activate.sh
d=.junction-env/results
field="$d/engine-field-a02-signal-setback-red-yellow-cpp.json"
for clip in 01 02 03; do
  manifest="$d/a02-$clip-signal-core/manifest.json"
  for seed in 42 43 44 45 46; do
    standalone="$d/a02-$clip-signal-sumo-rerun-$seed"
    node research/amit-sumo.mjs "$manifest" "$field" "$standalone" --seed "$seed"
    node research/engine-field-amit-signal-live.mjs "$manifest" "$field" "$standalone/report.json" \
      "$d/a02-$clip-live-signal-rerun-$seed" --signal-candidate --seed "$seed"
  done
done
```

另選新目錄並省略 `--signal-candidate` 可重跑原混合組。核對過的種子 42 報告位於 `.junction-env/results/a02-{01,02,03}-live-signal-{baseline,candidate}-verified/report.json`。報告同存期末守恆、車輛時鐘、配對誤差及受檢範圍。 [即時比較與重播](../research/engine-field-amit-signal-live.mjs) · [配對計分](../research/amit-signal-acceptance.mjs)

#### 竹北 A06 與獨立的步行時序對照

下載 AMIT-SI 4.3 的 A06，用各片附帶的地面取樣距離轉換影像座標。竹北中華路、復興路與光明十一路的四段影像各自標出北側及東側行穿線的兩端。八次檢查皆無完整跨越兩端的可配對行人，仍量到人車中心同時占用。A06-01 至 A06-04 的北側共用影格依序為 33／39／9／0，東側為 8／2／1／0。這一批提供局部共同占用觀測，通過時間維持資料不足。 [A06 官方附件](https://dataverse.lib.nycu.edu.tw/file.xhtml?fileId=8797&version=4.3)

另取得 SinD 重慶公開樣本 `6_22_NR_1`，校驗車輛、行人、號誌和 Lanelet2 地圖檔。按地圖斑馬線邊界設定四個量測矩形，沿用 A05 評估中的 0.4 公尺內縮、0.35 公尺側向容差與 1.2 m/s 步速。北、南、西側共取得 12 筆完整通過，東側無完整通過。以同一批請求跑 Junction 條帶步行和 SUMO striping。另將 Junction 行人位置與原始汽車、機車位置放在同一時鐘比較，以估計只改步行時序對共用影格的影響。這個試驗的實測車輛維持原軌跡，閉迴路讓行及號誌控制仍待驗證。 [SinD 公開樣本](https://github.com/SOTIF-AVLab/SinD/tree/930e4dea78d924c6e9a58ff8e378331f93bba8ec/Data/Chongqing)

| 行穿線 | 通過量，實測／Junction／SUMO | 通過耗時 MAE，兩引擎相同（秒） | 配對共用影格，原始／只替換行人 |
| --- | ---: | ---: | ---: |
| 北 | 5／4／4 | 3.49 | 39／91 |
| 南 | 4／4／4 | 2.15 | 76／43 |
| 西 | 3／3／3 | 7.73 | 28／28 |

北側有一筆請求在記錄截止前未走完。三段的進線時間 MAE 為 0.016–0.037 秒，需求時間使用實測進線回推，這個數字量測重播的時鐘對齊。西側的共用影格總數相同，但與車輛中心在 2 公尺內的影格從 0 增至 3。步速假設在不同方向會高估或低估共用影格。C++ 啟用環境與純 JS 的報告逐位元一致。原始檔位於 `.junction-env/data/sind-chongqing-sample`，結果位於 `.junction-env/results/sind-chongqing-crosswalk-final`。

```bash
source .junction-env/activate.sh
node research/amit-pedestrian-cli.mjs .junction-env/data/amit-si-4.3/A06/A06-01 \
  --crosswalk-binding research/fixtures/amit-a06-crosswalk-north.json --observe-mixed
node research/engine-field-sind-crosswalk.mjs .junction-env/data/sind-chongqing-sample sind-crosswalk
python research/amit-pedestrian-sumo.py sind-crosswalk/north-case.json sind-north-sumo
node research/amit-pedestrian-cli.mjs --score-sumo sind-crosswalk/north-case.json sind-north-sumo
```

#### 用進線速度估算步行耗時

以 A05-01、02 的 17 筆完整步行通過做線性擬合，用量測門檻上沿行穿線方向的速度絕對值估計平均步速。固定公式為 `0.848 + 0.367 × 進線速度`（m/s），預測限於既有的 0.35–2.5 m/s，進線速度缺失時用 1.2 m/s。模擬的速度與請求步次使用實測進線時間及速度。完整通過、實測耗時及既有實測速度篩選分別用於配對與評分。A05-03、04 未參與步速擬合，兩段先前已用於其他交通模型開發；SinD 為不同場址。

| 試驗 | 步行耗時 MAE，固定 → 進線步速（秒） | 人車共用影格，實測／固定／進線步速 |
| --- | ---: | ---: |
| A05-03 | 1.86 → 1.63 | 18／84／67 |
| A05-04 | 1.50 → 0.75 | 9／28／28 |
| SinD 北側 | 3.49 → 1.77 | 39／91／55 |
| SinD 南側 | 2.15 → 2.52 | 76／43／45 |
| SinD 西側 | 7.73 → 7.90 | 28／28／28 |

A05 的耗時用純步行場景評分，共用影格用閉迴路車流及行人讓行場景評分。兩組路網及車輛需求逐位元一致，A05-03／04 各有 580／505 筆配對車輛進線，進線 MAE 為 5.350 → 5.352、4.476 → 4.467 秒。各段車輛與行人均完成，受檢汽機車外框無重疊。A05-03 近距離影格維持 10。候選在 A05-03 的人車共用縮小部分偏差，仍未重現實測影格分布。

SinD 使用實測車輛及只替換行人的比較。北側固定步速有 4／5 筆在記錄截止前完成，新模型為 5／5。兩種步速各有三份完全相同的需求檔給 Junction 與 SUMO 重播，通過耗時 MAE 差小於 `2×10⁻⁹` 秒。A05-03 新模型的 13,355 行 C++／純 JS 重播及 SinD 比較報告皆逐位元一致。新步速保留為選用，跨場址的耗時與共同占用改善依方向而異。

```bash
source .junction-env/activate.sh
a05=.junction-env/data/amit-si-4.3/A05
node research/engine-field-a05-walking-pace.mjs "$a05" > a05-pace.json
node research/amit-crosswalk-traffic-cli.mjs "$a05/A05-03" \
  --through-pedestrian-approach-m 3 --through-cruise-speed-factor 1.5 \
  --right-turn-calibration "$a05/A05-01" --through-motorcycle-sublanes --through-outer-motorcycle-sublane \
  --pedestrian-entry-speed-model a05-pace.json --export-through-yield a05-pace-scene
node research/engine-field-sind-crosswalk.mjs .junction-env/data/sind-chongqing-sample sind-pace a05-pace.json
python research/amit-pedestrian-sumo.py sind-pace/north-entry-speed-case.json sind-pace-sumo
node research/amit-pedestrian-cli.mjs --score-sumo sind-pace/north-entry-speed-case.json sind-pace-sumo
```

#### 區分車輛晚到與行穿線停留

在已含外側機車通道、校準右轉與進線步速的方案上，用相同車輛 ID 對齊模擬與實測首次占用。模擬車輛保留原本的區內路徑和停留長度，只平移到實測進線影格，行人則使用實測位置。計算限於兩組都具連續完整區內影格的車輛。這是診斷用的位置交換，車輛沒有把平移後的狀態回饋給模擬。

| 片段 | 完整配對車輛 | 平均區內占用，實測／模擬（秒） | 共用影格，實測／模擬車輛／平移進線後 |
| --- | ---: | ---: | ---: |
| A05-03 | 580 | 0.774／1.045 | 18／88／19 |
| A05-04 | 505 | 0.784／1.022 | 9／20／20 |

A05-03 的共用影格差在對齊進線後大幅縮小。A05-04 共用影格數相同，近距離影格則由 3 降為 0。兩段均可量到車在區內停留較久，單一時段的進線偏差無法解釋所有共用影格。

用 A05-01、02 比較跟車時距 0.6／0.8／1.0／1.2／1.4 秒。五組的共用影格均相同，且汽機車外框與右轉掃掠沒有重疊。1.2 秒在兩個開發段的車輛進線 MAE 最低，分別由 1.759、3.113 降至 1.706、2.956 秒。將參數固定後再跑 A05-03、04。另從開發段 `CI→AO` 的 328 筆實測通過求得平均 7.36 m/s，取 7.5 m/s 作獨立巡航下限對照，只用於兩向直行車的期望車速。

| 片段 | 車輛進線 MAE，基準／1.2 秒／巡航下限（秒） | 人車共用影格，實測／基準／1.2 秒／巡航下限 |
| --- | ---: | ---: |
| A05-03 | 5.352／5.252／5.183 | 18／67／67／68 |
| A05-04 | 4.467／4.336／4.505 | 9／28／28／28 |

1.2 秒組的路網、車輛及行人需求逐位元一致，兩段進線偏差略縮小。巡航下限組只改部分直行車的期望速度，區內平均停留偏差由 0.271／0.239 降到 0.220／0.193 秒，兩段進線誤差變化方向不同。兩種設定均為獨立試驗。各組旅次完成數一致，受檢影格無汽機車外框及右轉掃掠重疊。兩個 1.2 秒保留組的 C++ 與純 JS 完整重播逐位元一致。報告位於 `.junction-env/results/engine-field-a05-headway`。

```bash
source .junction-env/activate.sh
a05=.junction-env/data/amit-si-4.3/A05
node research/engine-field-a05-walking-pace.mjs "$a05" > a05-pace.json
node research/amit-crosswalk-traffic-cli.mjs "$a05/A05-03" \
  --through-pedestrian-approach-m 3 --through-cruise-speed-factor 1.5 \
  --right-turn-calibration "$a05/A05-01" --through-motorcycle-sublanes --through-outer-motorcycle-sublane \
  --pedestrian-entry-speed-model a05-pace.json --through-leader-headway-s 1.2
```

巡航對照改用 `--straight-cruise-floor-mps 7.5`。省略兩個選項可重跑基準。位置交換與進線平移結果位於 `adaptive_entry_comparison.through_yield`。

### 安坑同需求基準

Junction 的較短匯流占用設定使兩天隧道的通過量 MAE 各降低 3 輛／分鐘。實測仍約 75–77 輛／分鐘，較短占用組約 45–46 輛／分鐘。假定標線提供的上游換道方案未帶來額外通過量。既有 4／15 分鐘暖機和偵測器入口位置對照已重跑，變動幅度遠小於流量缺口。

| 47 個配對分鐘 | Junction 固定保護 MAE | Junction 較短占用 MAE | 獨立 SUMO 1.28.0 MAE |
| --- | ---: | ---: | ---: |
| 4 月 14 日隧道流量（輛／分鐘） | 32.91 | 29.91 | 23.06 |
| 4 月 14 日隧道車速（km/h） | 9.31 | 9.13 | 8.61 |
| 4 月 21 日隧道流量（輛／分鐘） | 33.87 | 30.87 | 24.66 |
| 4 月 21 日隧道車速（km/h） | 5.84 | 5.86 | 5.81 |

4 月 14 日的混合車種 SUMO 基準使用同一批 3,855 筆旅次，3,057 輛進場、2,617 輛完成，798 輛候入、440 輛在途，匯流段流量 MAE 為 24.68 輛／分鐘。另用純小客車的舊 `exclusive-14` 套件重跑，隧道流量 MAE 為 20.30 輛／分鐘。舊套件的路網轉換回報一車道有兩段銳角折線。上表均使用包含大型車與聯結車的新基準。 [安坑舊基準](ankeng-capacity-comparison.md#離線重跑) · [暖機與入口量測](ankeng-warmup-comparison.md)

4 月 21 日使用 `capacity-fixed-14` 混合車種套件，3,961 筆需求保留小客車、大型車和聯結車的尺寸、出發步、速度及位置。SUMO 進場 3,044 輛、完成 2,603 輛，917 輛候入、441 輛在途。該組零碰撞、零傳送。評分驗證需求與路網雜湊，匯流段流量 MAE 為 24.81 輛／分鐘。SUMO 使用分車種的 Krauss 預設，Junction 的較短占用組與兩天的 SUMO 結果均仍明顯低估隧道容量。

```bash
node research/ankeng-vd-cli.mjs --compare-capacity-transfer --recording-date 2025-04-21 \
  --export-holdout ankeng-mixed --variant capacity-fixed-14
python research/ankeng-sumo.py ankeng-mixed ankeng-mixed-sumo
node research/ankeng-vd-cli.mjs --score-sumo ankeng-mixed-sumo/report.json
```

#### 4 月 28 日獨立保留日

下載 51 個分鐘檔及一份測站清冊，取與開發資料相同的六個測站。07:45–08:35 的發布檔對應 07:44–08:34 的觀測標籤。依入口完整性得到兩段時窗，各扣四分鐘暖機後，共有 41 個兩引擎都能配對的分鐘。各時窗 SUMO 的輸入量與 Junction 組一致。評估仍沿用事前訂下的 15% 流量和 5 km/h 速度門檻。

| 指標 | Junction 固定保護 | Junction 較短占用 | SUMO 1.28.0 |
| --- | ---: | ---: | ---: |
| 匯流段流量 MAE（輛／分鐘） | 38.17 | 35.27 | 23.07 |
| 匯流段流量絕對誤差占實測總量 | 48.5% | 44.8% | 29.3% |
| 匯流段車速 MAE（km/h） | 11.90 | 12.40 | 8.02 |
| 隧道流量 MAE（輛／分鐘） | 29.29 | 26.39 | 14.68 |
| 隧道流量絕對誤差占實測總量 | 41.9% | 37.8% | 21.0% |
| 隧道車速 MAE（km/h） | 11.81 | 11.75 | 11.05 |

較短占用改善流量約 2.9 輛／分鐘，匯流段車速誤差增加約 0.50 km/h。兩個引擎均未達現地門檻。保留日原始壓縮檔、六站節錄和逐檔校驗值位於 `.junction-env/data/ankeng-20250428`。重跑兩個 SUMO 時窗時，分別用 `--window 0` 和 `--window 1` 匯出固定保護組。

```bash
data=.junction-env/data/ankeng-20250428
node research/ankeng-vd-cli.mjs --compare-capacity-transfer --evaluation-dir "$data"
node research/ankeng-vd-cli.mjs --compare-capacity-transfer --evaluation-dir "$data" \
  --export-holdout ankeng-holdout-window-0 --window 0 --variant capacity-fixed-14
python research/ankeng-sumo.py ankeng-holdout-window-0 ankeng-holdout-sumo-0
node research/ankeng-vd-cli.mjs --score-sumo ankeng-holdout-sumo-0/report.json --evaluation-dir "$data"
```

#### 安坑保留日單向交接

用 4 月 28 日的原始混合車種需求重播 SUMO，取四條車道在 32K+190 的車頭通過事件。原旅次 ID、車種、當下車速與終點交給 Junction，按下一個 0.1 秒模擬步在同一測線候入。Junction 從該斷面執行末端四變三及隧道路段。工具驗證來源地圖及旅次雜湊、SUMO 逐分鐘通過量、測線投影以及交接後的需求守恆。這是用完整 SUMO 重播驅動的單向試驗，Junction 的候入隊列沒有回傳到 SUMO。

| 41 個共同分鐘 | 獨立 SUMO | SUMO → Junction，9 m 清空 | SUMO → Junction，0.25 m 清空 |
| --- | ---: | ---: | ---: |
| 隧道平均流量（輛／分鐘），實測 69.85 | 56.39 | 40.54 | 43.61 |
| 隧道流量 MAE（輛／分鐘） | 14.68 | 29.32 | 26.24 |
| 隧道車速 MAE（km/h） | 11.05 | 12.00 | 11.86 |
| 交接後待入（輛） | — | 765 | 621 |

3,461 筆原始旅次中，有 2,686 輛通過交接線。兩種 Junction 設定從相同事件計算入場。9 公尺組在車道 2／3 分別有 230／535 輛待入，0.25 公尺組降至 158／463 輛。車道 0、1 的 1,319 輛交接車均入場。四組 Junction 窗口均未在受檢影格量到車身重疊。短占用恢復了部分容量，採 SUMO 的上游輸入也未補足 Junction 末端收束的通過量。獨立 SUMO 在這批路徑的隧道誤差較小。第二窗口短占用組用 C++ 和純 JS 得到逐位元一致的報告。

```bash
source .junction-env/activate.sh
data=.junction-env/data/ankeng-20250428
node research/ankeng-sumo-handoff.mjs ankeng-holdout-window-0/manifest.json \
  ankeng-holdout-sumo-0/report.json "$data" --short-outlet --export-handoff ankeng-handoff-0
```

移除 `--short-outlet` 可比較 9 公尺清空。第二窗口使用 `--window 1` 匯出對應固定保護組，再各自產生 SUMO 與交接報告。

#### 由 SUMO 執行末端收束

另在三條收束後車道各以原中心線三維里程 30 公尺設一條交接線。SUMO 先跑完四變三，Junction 負責交接線至隧道出口。新測線投影至 SUMO 車道的最大偏差低於 0.01 mm，加入測線前後的 SUMO 測站統計及旅次帳目一致。每個窗口原車種、請求時刻、速度及路徑均沿用前次基準。實驗重跑先驗證 SUMO 事件檔雜湊及包含暖機的每分鐘交接數。

| 41 個共同分鐘 | 獨立 SUMO | 收束前交接，0.25 m 清空 | 收束後交接，原入場 | 收束後交接，滾動入場 |
| --- | ---: | ---: | ---: | ---: |
| 隧道平均流量（輛／分鐘），實測 69.85 | 56.39 | 43.61 | 51.56 | 55.83 |
| 隧道流量 MAE（輛／分鐘） | 14.68 | 26.24 | 18.29 | 14.46 |
| 隧道車速 MAE（km/h） | 11.05 | 11.86 | 11.55 | 10.42 |
| 交接後待入（輛） | — | 621 | 244 | 57 |

收束後交接收到 2,673 輛。原入場的 244 輛待入均在車道 2。啟用既有 `adaptive-queued-v1` 後，延遲入場仍遵守安全煞停距離，允許有空間時以非零速度接續。第一窗口的 2,242 輛全數入場，第二窗口尚有 57 輛在車道 2 等候。四組檢查影格未量到車身重疊，第二窗口滾動入場組的 4,802 行 C++ 與純 JS 重播逐位元一致。滾動組的流量絕對誤差占實測總量約 20.7%，速度 MAE 10.42 km/h，仍超過原訂 15% 及 5 km/h。這組仍是單向重播，尚未驗證即時回堵回饋。

```bash
source .junction-env/activate.sh
data=.junction-env/data/ankeng-20250428
python research/ankeng-sumo.py ankeng-holdout-window-0 ankeng-holdout-post-drop-sumo-0 --post-drop-handoff
node research/ankeng-sumo-handoff.mjs ankeng-holdout-window-0/manifest.json \
  ankeng-holdout-post-drop-sumo-0/report.json "$data" --post-drop --adaptive-entry --export-handoff ankeng-post-drop-0
```

第二窗口使用 `--window 1` 匯出同版固定保護組。移除 `--adaptive-entry` 可重跑原入場組。

#### 安坑即時交接與回堵回饋

以同一份 4 月 28 日需求啟動 TraCI。在收束後 30 公尺設置可停等的交接點。SUMO 車輛接近該點時，若 Junction 有安全空間，可在最後 4 公尺內帶速交接。Junction 確認車輛入場後，才從 SUMO 移除原車。兩引擎每 0.1 秒核對車輛歸屬、需求守恆和車頭至車尾的邊界間距。SUMO 停等用其原生路線停車點。[SUMO 路線停車點](https://sumo.dlr.de/docs/Definition_of_Vehicles%2C_Vehicle_Types%2C_and_Routes.html#stops-and-waypoints)

外側降速至 3 m/s 的壓力試驗在第 957 步發現跨引擎的車身重疊。修正後，Junction 車尾會在尚未離開交接帶時回饋 SUMO，限制後車速度並保留煞停距離。重跑同一 4,800 步，這個控制作用於 3,596 個車輛步，最小受檢間距為 3.81 公尺。沒有傳送或受檢重疊。

| 保留時窗 | 原始需求 | SUMO 尚未發車／仍在路上 | 已交給 Junction | 兩引擎最小受檢間距 |
| --- | ---: | ---: | ---: | ---: |
| 41 分鐘 | 2,948 | 546／359 | 2,043 | 7.69 m |
| 8 分鐘 | 513 | 0／181 | 332 | 7.77 m |

正常兩窗共 29,400 步，未發現碰撞、傳送或車輛帳目不符。41 個共同評分分鐘的隧道平均流量為 50.49 輛／分鐘，實測 69.85。流量 MAE 是 19.37 輛／分鐘，車速 MAE 是 11.60 km/h。原始需求的獨立 SUMO 分別為 14.68 輛／分鐘、11.05 km/h，收束後的離線滾動交接分別為 14.46 輛／分鐘、10.42 km/h。即時試驗保留停車點，因此部分車輛仍會在抵達時提早減速，回饋也會延後其他車輛接近。這組證據適用於目前安坑同向三車道與單向移交。雙向車輛移交已有合成場景驗證。

第二窗口在相同即時回饋下，從全車停車改為可帶速交接後，移交量由 284 增至 332 輛，隧道流量 MAE 由 17.50 降到 10.75 輛／分鐘。重複 TraCI 執行的動作檔一致，C++ 與純 JS 用該檔離線重播的 4,802 行也逐位元一致。

```bash
source .junction-env/activate.sh
node research/ankeng-sumo-handoff.mjs ankeng-holdout-window-0/manifest.json \
  ankeng-holdout-post-drop-sumo-0/report.json .junction-env/data/ankeng-20250428 \
  --post-drop --live-dir ankeng-live-0 --live-rolling-m 4
node research/corridor-cli.mjs ankeng-live-0/core/manifest.json --actions ankeng-live-0/actions.jsonl
```

第二窗口改用其對應的 Junction 與 SUMO 封裝。輸出含停車路線、逐步 Junction 動作、交接收據和 SUMO 日誌。

#### 交接速度與隧道車速校正

逐車配對 SUMO 交接請求、Junction 入場與隧道測線。原即時組的 2,301 輛有效配對，交接與入場均為平均 5.93 m/s，隧道測線為 14.35 m/s。車輛在入場後重新加速。將備用停車點延後 16 公尺，保留同一帶速交接起點，讓 SUMO 在該位置仍可維持較高速度。試驗發現車輛的原發車順序會和匯流後的車道順序不同。修正為只允許各車道最前車移交，再用同一套車尾回饋與間距檢查。20 公尺交接帶內的兩引擎平面投影最大偏差約 0.7 mm。

4 月 14 及 21 日開發資料的隧道均速為 44.15 和 46.44 km/h，平均 45.30 km/h。將其四捨五入至最接近的 0.5 m/s，得到本次隧道路段速度上限 12.5 m/s。4 月 28 日直接沿用此值，無逐分鐘現地車速輸入。

| 41 個共同分鐘 | 原即時組 | 備用停車點後移 16 m | 再加隧道速度上限 |
| --- | ---: | ---: | ---: |
| 逐車平均交接／隧道速度（m/s） | 5.93／14.35 | 11.55／14.33 | 11.55／12.50 |
| 隧道流量 MAE（輛／分鐘） | 19.37 | 19.15 | 19.05 |
| 隧道車速 MAE（km/h） | 11.60 | 11.53 | 6.81 |
| 交接車輛（輛） | 2,375 | 2,391 | 2,391 |

第二窗口加速度上限的隧道車速 MAE 為 3.34 km/h。合併兩窗的流量和車速誤差仍超過原驗收門檻。原即時組和兩個候選均通過逐步車輛守恆及車身檢查。外側降速至 3 m/s 的壓力重跑使用延伸交接帶，跨引擎最小受檢間距為 3.81 公尺。第二窗口即時動作重跑一致，離線 C++／純 JS 的 4,802 行重播逐位元相同。

```bash
source .junction-env/activate.sh
node research/ankeng-sumo-handoff.mjs ankeng-holdout-window-0/manifest.json \
  ankeng-holdout-post-drop-sumo-0/report.json .junction-env/data/ankeng-20250428 \
  --post-drop --live-dir ankeng-live-speed-0 --live-rolling-m 4 \
  --live-stop-buffer-m 16 --tunnel-speed-cap-mps 12.5
```

#### 按入口車道定位流量缺口

使用 4 月 14 和 21 日的相同旅次、發車時刻、入口位置、車種、路線及隨機種子，只將 SUMO 的數值發車速度改成 `departSpeed="max"`，使 SUMO 可按安全間距降低入場速度。兩日分別多入場 4 和 1 輛，隧道流量 MAE 從 23.06 降至 22.91 輛／分鐘，以及維持 24.66 輛／分鐘。四組均無碰撞及傳送。改善幅度有限，4 月 28 日保留組及即時共模擬沿用數值發車速度。 [SUMO 發車速度定義](https://sumo.dlr.de/docs/Definition_of_Vehicles,_Vehicle_Types,_and_Routes.html#departspeed)

重跑 4 月 28 日較長的 41 分鐘窗口，逐車關聯旅次、SUMO 入場、測線與 Junction 移交。下表包含暖機，使用備用停車點後移 16 公尺及隧道速度上限 12.5 m/s 的即時組。

| 入口車道 | 請求 | SUMO 單跑未入場 | SUMO 單跑通過匯流段／隧道 | 即時組 SUMO 未入場／仍在途 | 已交給 Junction |
| --- | ---: | ---: | ---: | ---: | ---: |
| 主線 0 | 639 | 0 | 627／615 | 0／13 | 626 |
| 主線 1 | 525 | 0 | 515／506 | 0／10 | 515 |
| 主線 2 | 517 | 0 | 443／432 | 2／83 | 432 |
| ES 0 | 288 | 0 | 242／236 | 0／74 | 214 |
| ES 1 | 313 | 38 | 175／172 | 95／100 | 118 |
| WS 0 | 666 | 343 | 249／246 | 439／73 | 154 |

即時交接新增的 155 輛未入場，有 153 輛來自 WS 0 和 ES 1。這兩條入口在模型內先共用匝道連接線，再經過末端收束，使用相同的隧道外側車道。即時組與獨立 SUMO 在第一窗口的兩條內側隧道測線均為 615／506 輛。在該窗口的實地資料中，兩條內側車道合計通過 2,036 輛，即使固定路徑的 1,164 筆內側旅次全數通過，仍差 872 輛。這個上限以空路網起跑和現有入口配對為條件，缺口可能包含暖機前的在途車、跨車道分流與入口測站對應的影響。現有 VD 資料無法逐車辨識這三者。

較短的 8 分鐘窗口也完成重跑。兩窗的車道帳目加總均與全域守恆一致，即時動作雜湊、逐分鐘結果與前次相符。按入口車道的帳目位於 `accounting.by_entry_lane` 及 `live_handoff.by_entry_lane`，本輪完整結果位於 `.junction-env/results/ankeng-stages.59284sai`。

```bash
source .junction-env/activate.sh
node research/ankeng-vd-cli.mjs --compare-capacity-transfer --recording-date 2025-04-14 \
  --export-holdout ankeng-dev-14 --variant capacity-fixed-14
python research/ankeng-sumo.py ankeng-dev-14 ankeng-dev-max --adaptive-entry-speed
node research/ankeng-vd-cli.mjs --score-sumo ankeng-dev-max/report.json
```

用 4 月 21 日的封裝可重跑第二組開發對照。移除 `--adaptive-entry-speed` 可重跑數值發車速度基準。保留日的兩個即時指令沿用上節設定。

#### 用保留日的前置需求測試暖機

增補 4 月 28 日 07:34–07:44 發布的 11 份高公局 VD 檔，接成 52 個連續入口觀測分鐘。以同一份固定車道路網與旅次排程，分別先跑 4 或 15 分鐘，再評分 07:48–08:24 的同一批 37 個觀測分鐘。4 分鐘組的需求與 15 分鐘組裁去前 11 分鐘後逐車一致。資料中段仍有兩分鐘缺測，較短的第二窗口只有 8 分鐘，這次暖機試驗只涵蓋第一窗口。 [高公局 VD 資料](https://data.gov.tw/dataset/37662) · [來源及校驗值](../research/fixtures/engine-field-validation/sources.json)

| 37 個共同分鐘 | Junction C++ 4／15 分鐘 | 獨立 SUMO 4／15 分鐘 | 即時 SUMO → Junction C++ 4／15 分鐘 |
| --- | ---: | ---: | ---: |
| 隧道平均流量（輛／分鐘），實測 71.27 | 41.11／40.97 | 55.73／50.41 | 51.38／50.35 |
| 隧道流量 MAE（輛／分鐘） | 30.16／30.30 | 15.65／20.97 | 19.95／20.92 |
| 隧道車速 MAE（km/h） | 12.14／12.16 | 11.33／11.56 | 7.19／7.18 |

Junction 評分前在途由 186 增至 420 輛，候入由 0 增至 184 輛。評分窗中實際入場由 1,822 減為 1,574 輛。獨立 SUMO 的隧道通過量減少 197 輛，其中 WS 0 與 ES 1 合計減少 175 輛。兩條內側車道合計維持 1,050 輛，實測為 1,826 輛。這組完整入口需求延長暖機的試驗顯示，增加起始在途量仍未補足固定路徑的內側分流，外側匝道更早累積的隊列也會影響評分時窗。實地起始車輛的所在車道和里程仍無逐車量測。

C++ 與純 JS 的固定車道比較報告逐位元一致。兩組即時共模擬分別核對 24,600 步及 31,200 步，受檢影格無車身重疊，交接帶最小間距分別為 7.98 m 及 8.02 m。完整輸出在 `.junction-env/results/ankeng-warmup-holdout`。

```bash
source .junction-env/activate.sh
data=.junction-env/data/ankeng-20250428-warmup
node research/ankeng-vd-cli.mjs --compare-capacity-warmup --evaluation-dir "$data"
for n in 4 15; do
  node research/ankeng-vd-cli.mjs --compare-capacity-warmup --evaluation-dir "$data" \
    --variant "capacity-warmup-$n" --export-holdout "ankeng-warm-$n"
  python research/ankeng-sumo.py "ankeng-warm-$n" "ankeng-warm-sumo-$n" --warmup-minutes "$n" --post-drop-handoff
  node research/ankeng-vd-cli.mjs --score-sumo "ankeng-warm-sumo-$n/report.json" --evaluation-dir "$data"
  node research/ankeng-sumo-handoff.mjs "ankeng-warm-$n/manifest.json" "ankeng-warm-sumo-$n/report.json" "$data" \
    --post-drop --live-dir "ankeng-warm-live-$n" --live-rolling-m 4 --live-stop-buffer-m 16 --tunnel-speed-cap-mps 12.5
done
```

#### 收束前的向內分流

沿用固定車道組的地圖、合流保護、逐車需求、出發速度及三條可達的出口車道。主線組增加兩個向內換道區，讓主線外側車可以在匝道車流併入前移到內側。完整組在匝道匯入後再提供三個互不重疊的接續區間。以候選區在來源車道的里程表示。

| 區間 | 主線組 | 完整組 |
| --- | --- | --- |
| 主線 2→1，40–145 m | ✓ | ✓ |
| 主線 1→0，190–320 m | ✓ | ✓ |
| 輔助車道 3→2，35–115 m | | ✓ |
| 主線 2→1，454–525 m | | ✓ |
| 主線 1→0，540–680 m | | ✓ |

各區通過中心線投影、相鄰車道、動線、偵測線及匯流保護檢查。小客車須等來源與目標車道都留出完整換道空間才開始，側向速度上限 1.5 m/s。標線通行許可仍屬假設。三組採同一固定需求雜湊，4 月 14、21 日開發資料及 4 月 28 日保留資料都使用同一批預先固定的區間。

| 日期 | 共同比較分鐘 | 隧道 0／1／2 車道通過量，三組相同（輛） | 隧道流量 MAE（輛／分鐘） | 主線組／完整組換道開始 |
| --- | ---: | ---: | ---: | ---: |
| 4 月 14 日 | 47 | 772／626／592 | 32.91 | 0／0 |
| 4 月 21 日 | 47 | 775／650／589 | 33.87 | 0／0 |
| 4 月 28 日 | 41 | 631／516／516 | 29.29 | 0／0 |

外側匝道加入後的完整組在 4 月 28 日兩窗口，分別有 949／188 輛在重播中至少一次被目標道前車間距擋下，280／84 輛被目標道後車間距擋下。車輛可能在不同時間觸發多個原因，這些計數包含暖機。原換道空隙檢查以一秒行程與完整煞停距離估算需求，兩車都在移動時仍採這個門檻。這個試驗定位了在現有決策下最先擋住換道的檢查，車道配置與煞停門檻都未由現地換道軌跡校準。保留日三組的按車道通過量和原固定車道評分相同，受檢影格均無車身重疊。C++ 與純 JS 的保留日報告逐位元一致，輸出位於 `.junction-env/results/engine-field-ankeng-upstream-28-{native,js}.json`。

```bash
source .junction-env/activate.sh
node research/ankeng-vd-cli.mjs --compare-upstream-lane-distribution --recording-date 2025-04-21
data=.junction-env/data/ankeng-20250428
node research/ankeng-vd-cli.mjs --compare-upstream-lane-distribution --evaluation-dir "$data"
env -u JUNCTION_NATIVE_CORE node research/ankeng-vd-cli.mjs --compare-upstream-lane-distribution --evaluation-dir "$data"
```

#### 移動車流的相對煞停間距

在同樣五個向內換道區，比較原間距判定與 `gap_policy: "relative-braking-v1"`。前車立即煞車，後車維持原速一秒再煞車。門檻採兩車停下前的最大追近距離加靜距。這個比較保留兩道清空距離、抓地力、路權、側向速度上限和既有雙道占用。合成回歸涵蓋等速車群中的完整換道、停止前車、快速接近的後車及兩車都還在移動時的最大閉合。 [換道模型與設定](corridor-strategic-lane-change.md)

| 日期 | 曾被目標道前車擋下，原規則／相對煞停（輛） | 曾被目標道後車擋下，原規則／相對煞停（輛） | 相對煞停組完成換道 |
| --- | ---: | ---: | ---: |
| 4 月 14 日 | 1,204／1,023 | 350／538 | 0 |
| 4 月 21 日 | 1,254／985 | 309／551 | 0 |
| 4 月 28 日第一窗 | 949／800 | 280／441 | 0 |
| 4 月 28 日第二窗 | 188／131 | 84／89 | 0 |

各欄計算每個窗口內至少觸發一次該理由的車輛，包含暖機。一輛車可先後出現在不同理由。相對煞停使目標道前車較少成為第一個擋下換道的條件，但後車與完整雙道空間仍會限制換道。保留日的隧道流量 MAE 維持 29.29 輛／分鐘。以 4 月 21 日前 16 分鐘另試已有的提前減速功能，記錄 129 次帶減速的入場速度拒絕事件，兩組仍各完成 647 筆旅次及零次換道。這是未加入評分的開發檢查。

新間距設定留為選用。實地對照使用固定需求、候選標線及一秒反應假設，當地車輛可能透過減速讓出可用間隙，現有規則未顯式建立這種配合。C++ 與純 JS 各通過 58 項換道回歸，兩個保留窗口守恆，受檢影格無車身重疊，兩後端的保留日報告逐位元一致。輸出位於 `.junction-env/results/engine-field-ankeng-braking-gap-28.json` 與 `engine-field-ankeng-braking-gap-28-js.json`。

```bash
source .junction-env/activate.sh
node research/ankeng-vd-cli.mjs --compare-upstream-braking-gap --recording-date 2025-04-21
data=.junction-env/data/ankeng-20250428
node research/ankeng-vd-cli.mjs --compare-upstream-braking-gap --evaluation-dir "$data"
env -u JUNCTION_NATIVE_CORE node research/ankeng-vd-cli.mjs --compare-upstream-braking-gap --evaluation-dir "$data"
```

### C++ 與 SUMO 分區共模擬

啟用 C++ 加速後，三組 SUMO 1.28.0 即時測試皆通過，涵蓋物理接管與清除、雙車道分段清除、2／5／7 車連環追撞。雙車道試驗確認首道恢復時另一道仍保持阻塞。7 車重跑的動作、重播和運輸紀錄雜湊一致。這批用合成路網檢驗單一車輛所有權、邊界延後接收與車道級復原。現地事故恢復仍待配對資料。 [共模擬測試](../cosim/synthetic-live.test.mjs)

另在桃園 A05 的 OSM 路網，用合成需求及配時實跑雙向交換。34 筆旅次全數抵達，33 次進入 Junction 並交還 SUMO。4 次跨界因缺少可接回 SUMO 的 Junction 路徑而留在原端。18,443 步的車輛守恆無違例，18,445 行離線重播和即時輸出逐位元一致。這個案例驗證實地圖資下的路徑移交。真實 A05 需求及現地配時的混合引擎驗收仍需接到同一測試入口。 [A05 共模擬](../cosim/README.md#雙向交換)

實測前置檢查確認 AMIT A05-04 的 `origin` 為 `null`，標線與軌跡使用影像局部公尺座標。共模擬入口的 OSM 拓撲無編譯後的行穿線，40 個信號群組有 `traffic_signals_without_timing` 診斷。另一份步行快照可明示選取青溪三路的 OSM 斑馬線，但位置不同於 AMIT 的民光東路行穿線。實測雙向交換還需要確認兩套座標的配準，並將空拍中的標線、信號和動線對應到同一拓撲。 [空拍行穿線定義](../research/fixtures/amit-a05-crosswalk-c.json) · [OSM 步行案例](map-site-generation.md#以道路標線編譯行穿線)

```bash
TRAFSIM_LIVE_SUMO=1 node --test --test-concurrency=1 \
  --test-name-pattern='PhysicsWorld collision|staged clearance of a two-lane|transfers 2, 5 and 7' \
  cosim/synthetic-live.test.mjs
node cosim/a05-oneway.mjs --bidirectional --seed 42 --per-hour 600 --demand-s 180 \
  --sumo-roads core --out a05-hybrid-validation
```

### 物理初查與資料缺口

以 NHTSA 報告的 100 km/h 起速、1234／1710／1941 kg 試驗重量和乾濕地參考輪胎名目摩擦 0.86／0.66 作輸入，以通用車身與滿制動對照。既有解算在開啟 ABS 時仍按超額命令降低輪胎摩擦，高制動命令可以造成較低制動力。新增的 `regulated` 試驗模式使用既有 0.92 效率乘上輪胎峰值，於該有效摩擦橢圓上限制縱向和側向合力，JS 與 C++ 均可執行。未開啟 ABS 時的輪胎鎖死仍使用滑動摩擦。

| 通用車身的試驗條件 | 既有停距（m） | 穩壓模式停距（m） |
| --- | ---: | ---: |
| 乾燥瀝青 | 54.94–55.35 | 48.10–48.39 |
| 濕瀝青 | 76.90–77.62 | 62.12–62.59 |

圖 3.1 的 ABS 開啟濕地數值約落在 47–71 m，依車型和試驗重複而異。穩壓模式的濕地結果進入跨車型觀測範圍，乾地接近該圖較短一端。各車僅匹配試驗重量，停距仍集中在狹窄區間，且輸入係數來自參考輪胎。全面替換的試跑曾使合成側撞超出原清場時限，因此以明示的 `absModel: "regulated"` 啟用。配對車型、實際輪胎與煞車曲線、高速碰撞時程及現地事故恢復仍待獨立資料。 [NHTSA 試驗方法、表 2.1 與圖 3.1](https://www.nhtsa.gov/sites/nhtsa.gov/files/braketst.pdf)

兩種 ABS 模式各六個條件均核對 C++ 與純 JS 停距，最大差小於 `1e-9 m`。

#### ESV 實車追撞的條件式 Δv 檢查

使用表 1 的受撞車重和撞擊速度、表 2 的 Δv，以及報告的完全重疊。以通用車身建模，假設受撞車靜止、兩輛同款車的試驗重量相等。先直接評估現有恢復係數 0.15，再由 `OW3759` 推得 0.1464，凍結後跑另外兩案。逐案門檻沿用 `max(1 km/h, 實測 Δv 的 10%)`。 [ESV 285 表 1、2](https://www.nhtsa.gov/sites/nhtsa.gov/files/18esv-000285.pdf)

| 實車試驗 | 實測 Δv（km/h） | 既有係數 | 單案校正係數 | 撞擊車質量比 0.9–1.1 的敏感度（km/h） | 實測脈衝時長 |
| --- | ---: | ---: | ---: | ---: | ---: |
| OW3759，開發案 | 18.40 | 18.46 | 18.40 | 17.43–19.28 | 93 ms |
| CR01001，保留案 | 19.40 | 18.40 | 18.34 | 17.38–19.22 | 93 ms |
| CR01002，保留案 | 17.20 | 18.40 | 18.34 | 17.38–19.22 | 116 ms |

等質量假設下，兩個保留案都達 Δv 門檻，原係數和校正係數的保留案 MAE 同為 1.10 km/h。校正未帶來整體改善。探索性質量比在兩個保留案都能讓預測超出門檻，需取得撞擊車實際試驗重量才可確認結果。C++ 與 JS 三案及敏感度輸出一致。現行接觸為瞬時衝量，實測的 93–116 ms 脈衝無法用這次試驗驗收。

```bash
node research/engine-field-rear-impact.mjs
env -u JUNCTION_NATIVE_CORE node research/engine-field-rear-impact.mjs
```

```bash
node research/engine-field-braking.mjs
env -u JUNCTION_NATIVE_CORE node research/engine-field-braking.mjs
```

#### NHTSA 車對車追撞原始脈衝

取得 NHTSA 8550、8551、8552 三案的 EV5 原始資料和 TRC 報告。撞擊車為 1993 Cadillac DeVille，受撞車為靜止的 1996 Jeep Grand Cherokee。報告記錄預定撞擊中心向左偏 381 mm，三案的目錄偏移欄均為零。8552 目錄的受撞車車長是 1,524 mm，模型採實驗室表格的 4,487 mm。使用報告的雙車試驗重量、車身長寬和資料庫的未四捨五入初速。以 8550 擬合，8551／8552 保留評分。 [8550 報告](https://nrd-static.nhtsa.dot.gov/reports/vehdb/v00000/v08500/v08550R001.pdf) · [8551 報告](https://nrd-static.nhtsa.dot.gov/reports/vehdb/v00000/v08500/v08551R001.pdf) · [8552 報告](https://nrd-static.nhtsa.dot.gov/reports/vehdb/v00000/v08500/v08552R001.pdf)

兩車各取重心縱向主通道，以 80 μs 取樣。使用 −15 至 −5 ms 的平均值校正基線，積分 0–200 ms，以累積速度變化的 5% 至 95% 區間量測脈衝時長，並用 5 ms 分箱比較加速度。表內速度變化均以各車的主要方向報正值。對照模型採矩形車身及預定偏移，車型專屬轉動慣量與實際接觸變形仍缺輸入。

| 保留案／車輛 | Δv 實測／原衝量／重新擬合（km/h） | 實測中央 90% 時長（ms） | 5 ms 加速度峰值，實測／重建（g） |
| --- | ---: | ---: | ---: |
| 8551 撞擊車 | 35.08／33.42／31.19 | 112.20 | 16.21／8.57 |
| 8551 受撞車 | 30.13／30.61／28.56 | 100.98 | 11.40／7.85 |
| 8552 撞擊車 | 35.38／32.71／30.52 | 134.07 | 13.76／8.39 |
| 8552 受撞車 | 32.82／31.10／29.02 | 128.23 | 10.10／7.97 |

原恢復係數 0.15 使四個保留通道都在 Δv 門檻內。只由開發案擬合的 0.073 使其中三個超過門檻，因此引擎維持原值。量測到的兩車縱向衝量差占較大一側 1.37%–6.20%，也會限制單一恢復係數的擬合。

脈衝後處理沿用原衝量，以 8550 的中央 90% 時長定出約 173.4 ms 的半正弦總時長。保留通道的加速度 RMSE 從 28.01–30.76 g 降到 1.84–2.71 g，峰值仍低估。半正弦只重建加速度時序，雙車運動及變形由下方的有限時長接觸模型另行評估。 [資料來源及原始檔校驗值](../research/fixtures/engine-field-validation/sources.json)

有限時長接觸採固定法向與力臂，沿法向施加等大反向的力。加載與卸載各用一段線性彈簧，卸載勁度由恢復係數決定，分離後力歸零。模型可逐時刻輸出位置、速度、偏航與接觸力。固定恢復係數 0.15，只用 8550 分別按兩車平均脈衝時長及兩車中央車長減少量總和校準，得到 102.1 和 882.1 kN/m。報告的 X1 中央車長減少量總和是軸向殘餘縮短的代理量，實際接觸位置的局部塑性變形未測得。

| 保留案 | 中央 90% 時長，實測兩車範圍／時長擬合／縮短量擬合（ms） | 殘餘縮短，量測代理／時長擬合／縮短量擬合（m） |
| --- | ---: | ---: |
| 8551 | 100.98–112.20／125.49／42.70 | 0.405／1.450／0.493 |
| 8552 | 128.23–134.07／124.01／42.20 | 0.291／1.428／0.486 |

保留通道的實測峰值為 10.10–16.21 g。時長擬合的峰值為 7.98–8.71 g，加速度 RMSE 為 3.29–4.31 g。縮短量擬合的峰值為 23.36–25.50 g，加速度 RMSE 為 8.06–9.74 g。兩組擬合的 Δv 均通過原門檻。這組保留案顯示，固定恢復係數的單一剛度模型無法同時重現脈衝與中央車長縮短代理量。候選模型留在單次無摩擦接觸驗證，完整碰撞流程沿用原有剛體衝量。C++ 與純 JS 報告的最大絕對數值差為 5.69×10⁻¹⁴。原生碰撞回歸 30 項及純 JS 有限時長接觸回歸 2 項均通過。 [研究程式](../research/engine-field-nhtsa-rear.mjs) · [接觸模型](../physics/compliant-contact.js)

```bash
source .junction-env/activate.sh
data=.junction-env/data/physics-validation/nhtsa-rear
node research/engine-field-nhtsa-rear.mjs "$data"
env -u JUNCTION_NATIVE_CORE node research/engine-field-nhtsa-rear.mjs "$data"
```

故障車回歸已核對同一影格的事件與車輛座標。無路肩情境停在 `mainline-through` 接線，事件用 `movement_id`。有路肩情境停在 `shoulder` 車道，使用 `lane_id`。回歸依兩種位置契約驗證，JS／C++ 逐幀仍一致。 [原生回歸](../research/corridor-native-core.test.mjs)

全套 Node C++ 回歸 1,293 項，通過 1,277 項、跳過 16 項。修正複合坡彎測試地圖的相鄰車道後，四項救援曲線與優先場景回歸通過。關閉警示的測試分別核對授權停止與車身通過的時刻。完整輸出在 `.junction-env/results/engine-field-full-seam.tap`。另有 36 項純 JS 研究回歸及三項即時 SUMO 共模擬通過。 [救援曲線與警示行為](incident-response-and-freeway.md#相鄰彎道的跨線避讓)

### I-24 實際事件與偵測器配對

已校驗 FT-AED 的 30 秒分車道偵測器檔與 20 份原始事件更新日誌。以 I-24 西向為限，高里程為上游。先從日誌選出有明確且一致的首次通報與結案里程的兩案，按最近的上下游測站比對通報前 20 分鐘、通報至結案的完整分鐘及結案後 20 分鐘。每分鐘用兩筆 30 秒資料，用流量加權平均車速。兩案兩站均涵蓋各自的完整對照時窗。 [FT-AED](https://acoursey3.github.io/ft-aed/) · [TDOT 報告，圖 8、9](https://rosap.ntl.bts.gov/view/dot/79430/dot_79430_DS1.pdf)

| 事件 | 通報至結案，當地時間 | 上游平均速度，前／期間／後（mph） | 下游平均速度，前／期間／後（mph） |
| --- | --- | ---: | ---: |
| 339433，10 月 4 日，56.8 mile | 10:24:26–10:57:48 | 62.82／49.00／68.48 | 65.10／57.52／72.87 |
| 340265，10 月 11 日，63.4 mile | 06:24:30–06:35:35 | 25.08／22.64／50.39 | 50.95／50.80／56.24 |

10 月 11 日的上游在通報前已有低速。用結案前速度直接推定正常容量會混入原有壅塞。公開事件檔只有管理系統的事件狀態與里程，實際封閉車道和重新開放時刻未提供。這兩案已可重跑觀測對齊，車道封閉排程及清場誤差維持待驗證。

```bash
data=.junction-env/data/ft-aed
python3 research/engine-field-incident-observation.py "$data/detectors.csv" "$data/events" 339433
python3 research/engine-field-incident-observation.py "$data/detectors.csv" "$data/events" 340265
```

#### 事故時段的同週幾參考

以同月、同週幾、同一支測站及當地時刻找參考日。兩座測站均須有完整的 30 秒紀錄。若在兩站涵蓋路段及兩端各外加 1 mile 的範圍內，參考窗出現事件日誌或 FT-AED 異常標籤，即排除該日。每個分期先逐日計算流量與流量加權速度，再報參考日中位數及範圍。10 月 4 日只保留 10 月 11 日的較晚時段，10 月 11 日的清晨案例有三個參考日。

| 通報至結案的完整分鐘 | 上游流量／車速，實測 → 同時段參考（輛／分、mph） | 下游流量／車速，實測 → 同時段參考（輛／分、mph） |
| --- | ---: | ---: |
| 339433，32 分鐘 | 75.94／49.00 → 84.28／67.88 | 76.98／57.52 → 86.38／72.54 |
| 340265，10 分鐘 | 58.40／22.64 → 75.30／26.64 | 62.30／50.80 → 72.40／25.11 |

10 月 4 日下游第 3 車道的平均流量為 16.53 輛／分鐘，參考日為 21.97。第 1 車道則為 25.73 對 24.50。10 月 11 日上游第 1 車道為 6.70 對 18.60，且通報前的 20 分鐘已只有 8.15 輛／分鐘。該案下游在事件期間速度仍約 51 mph，三日參考速度僅 24.76–27.18 mph。速度與流量受到既有壅塞及各日差異影響，這些量測不足以辨識實際封閉車道。

兩案兩站從結案後第一個完整分鐘起，連三分鐘達到同時段參考速度的 90%。該分鐘分別距行政結案約 11 秒及 25 秒。這個數值只量測交通速度恢復，車道重開時刻仍缺觀測。另一份 TDOT 報告圖 4-14 有 I-24 西向 MM 56.2 事故的左側封閉畫面，MM 56.4 和 57.0 的顯示限速分別為 40、30 mph。圖內無可辨識的拍攝日期或時刻，無法與上述兩案的日誌及偵測器視窗配對。 [TDOT 圖 4-14](https://rosap.ntl.bts.gov/view/dot/89753/dot_89753_DS1.pdf#page=51)

```bash
data=.junction-env/data/ft-aed
for id in 339433 340265; do
  python3 research/engine-field-incident-observation.py "$data/detectors.csv" "$data/events" "$id" --matched-days
done
```

### 西雅圖 I-5 車道重開觀測

華盛頓州 WITS 的 175848 案發生於 I-5 北向 MM 168.10。10 月 29 日當地時間 12:23 通報、12:33 救援抵達、12:47 全車道重開、12:55 救援清場。事件類型為多車道封閉。公開紀錄缺少開始封閉時刻、封閉車道編號及數量，因此事故期以通報到重開的時段表示。另核對 175376 的 HOV 封閉及 175830 的全行車道封閉。175376 兩側都有 HOV 迴路，175830 最近的下游測站沒有完整有效分鐘。 [Seattle WITS 原始附件](https://data.transportation.gov/d/9v5g-t8u8) · [WSDOT WITS 欄位定義，表 3-6](https://www.wsdot.wa.gov/research/reports/fullreports/854.1.pdf)

使用 MM 168.02 三車道上游及 MM 168.31 四車道下游的主線偵測器。單車道分鐘流量是三筆有效 20 秒車輛數的總和，占有率是該分鐘 3,600 次掃描的占用比例。整站每分鐘須每個車道都有三筆有效值。只在 10 月 29 日及前一個星期六 10 月 22 日同時有效的分鐘做比較。10 月 22 日對照時段，兩側測站加外側 1 mile 的同向路段未出現 WITS 事件。 [20 秒原始資料及迴路對照表](https://data.transportation.gov/d/ixg2-6cni) · [迴路欄位資料字典](https://depts.washington.edu/trac/bulkdisk/pdf/DataSetCleanupForDynamicMobility.pdf)

| 測站與時段 | 成對有效分鐘 | 流量，事故日／參考日（輛／分鐘） | 平均車道占有率，事故日／參考日 |
| --- | ---: | ---: | ---: |
| 上游，通報前 | 20／20 | 73.35／83.30 | 30.68%／25.26% |
| 上游，通報至重開 | 23／24 | 58.17／73.04 | 45.77%／34.01% |
| 上游，重開後 | 20／20 | 87.20／70.70 | 27.71%／36.06% |
| 下游，通報前 | 12／20 | 93.75／95.67 | 26.21%／21.24% |
| 下游，通報至重開 | 20／24 | 72.35／86.10 | 34.94%／31.39% |
| 下游，重開後 | 20／20 | 100.45／87.05 | 28.60%／30.08% |

通報至重開期間，兩站流量較對照日低，上游占有率高 11.76 個百分點。這組觀測可約束 C++ 和 SUMO 的事故期間通過量、上游車道占有及重開後放行。原始檔未提供車速，兩站車道數也不同。需加入中間出入口及車道增減的歷史配置後，再使用同一需求比較兩個引擎。封閉起點可做敏感度試驗，12:47 為外部給定的重開時刻。 [匯出程式](../research/engine-field-seattle-closure.py) · [來源與校驗值](../research/fixtures/engine-field-validation/sources.json)

```bash
data=.junction-env/data/seattle-2011
python3 research/engine-field-seattle-closure.py "$data" \
  "$data/2011-10-26_to_2011-10-31.zip" 175848 \
  --prior-week-zip "$data/2011-10-22-from-publisher.zip"
```

本機對照檔保留了原始分卷 `2011-10-11_to_2011-10-25.zip` 的 10 月 22 日成員。也可將該完整分卷傳給 `--prior-week-zip`。輸出存於 `.junction-env/results/engine-field-seattle-175848-matched.json`，兩次匯出逐位元相同。

#### 西雅圖同需求封道試驗

以 WSDOT 里程放置兩支主線測站，中間相距 466.71 m。採用平直三車道，事故位置 MM 168.10 後增設一條候選匝道車道，至 MM 168.31 量測四車道。2017 年交流道圖只用於推定車道匯入的位置和方向。假設迴路 1183 供應新增車道，保留 1184、1185、1204 的實測時序供後續核對。2011 年的匝道分配及逐車去向仍未確認。需求以 10 月 22 日逐車道、逐分鐘計數按事故日前 20 分鐘的流量比例縮放，事故日通報後的主線資料僅用來計分。兩引擎共用同一份 6,508 筆發車請求，包含 10 分鐘暖機。假設 12:23 起封，固定 12:47 重開。兩車道情境關閉最外側兩道並保留中間一道。 [WSDOT 交流道圖](https://www.wsdot.wa.gov/mapsdata/tools/interchangeviewer/pdf/SR005/005X168.pdf) · [共同需求及 Junction 執行程式](../research/engine-field-seattle-trial.mjs) · [SUMO 執行程式](../research/engine-field-seattle-sumo.py)

兩引擎跑同一輛車：需求檔帶有 Junction 走廊小客車的尺寸（4.63 × 1.78 m），SUMO 腳本從需求檔讀車長、車寬及出發位置，沒有預設值。下表與下文是以此重跑的結果，括號內是原值（兩引擎都用 4.5 × 1.85 m 的小客車）。舊的需求檔沒有車輛欄位，兩支程式都會拒絕，需重跑需求步驟。

| 引擎與封道假設 | 上游，通報至重開（輛／分） | 下游，通報至重開（輛／分） | 下游，重開後（輛／分） |
| --- | ---: | ---: | ---: |
| 現地觀測 | 58.17 | 72.10 | 100.45 |
| Junction C++，無封閉 | 65.48（65.48） | 86.24（86.29） | 83.20（83.25） |
| Junction C++，一道 | 45.83（45.83） | 65.90（66.00） | 93.70（93.95） |
| Junction C++，兩道 | 25.70（25.70） | 45.05（45.10） | 102.80（103.30） |
| SUMO 1.28.0，無封閉 | 64.30（64.30） | 84.81（84.81） | 83.75（83.75） |
| SUMO 1.28.0，一道 | 64.39（64.39） | 84.71（84.81） | 83.75（83.75） |
| SUMO 1.28.0，兩道 | 50.83（50.52） | 70.14（70.67） | 70.10（71.70） |

通報至重開期間，上游配對 23 個完整分鐘，下游配對 21 個。Junction 一道封閉的下游累積流量誤差 8.59%（原 8.45%），重開後 6.72%（原 6.47%）。SUMO 兩道封閉分別為 2.71%（原 1.98%）與 30.21%（原 28.62%）。Junction 一道封閉的事故期上游占有率為 42.45%（原 42.09%），SUMO 兩道封閉為 31.59%（原 32.20%），實測為 45.77%。下游兩個候選仍遠低於實測 34.70%，分別為 10.56%（原 10.25%）與 7.43%（原 7.35%）。模擬均以假設的 2 m 虛擬迴路量測。SUMO 權限切換時出現瞬間緊急制動警告（一道 2 次、兩道 4 次，與原值相同），三組均無傳送或碰撞車輛。車速、封閉車道與封閉起點均缺乏可核對的觀測。

Junction 原設定兩個封道場景均沒有完成換道。只啟用相對制動間距時，單道封閉組全程完成 45 次換道（原 39），但事故期下游誤差增至 67.37%（原 67.44%）。改用要求保留行進空間的設定後，全程完成 203 次換道（原 201），下游事故期誤差回到 8.72%（原 8.65%），重開後為 6.17%（原 5.92%）。重跑後純 JS 與 C++ 的這兩組評分仍相同。兩組純 JS 與 C++ 的逐分鐘流量、占有率和車輛守恆均單獨核對。要求完整清空換道空間並限制橫向速度的設定在此案例沒有完成換道。三組都作為研究選項保留。 [換道設定](corridor-strategic-lane-change.md) · [共同評分](../research/engine-field-seattle-score.py)

```bash
source .junction-env/activate.sh
dir=.junction-env/results
field="$dir/engine-field-seattle-175848-matched.json"
demand="$dir/engine-field-seattle-demand.json"
node research/engine-field-seattle-trial.mjs demand "$field" > "$demand"
for case in open one two; do
  node research/engine-field-seattle-trial.mjs simulate "$demand" "$case" > "$dir/engine-field-seattle-cpp-$case.json"
  python3 research/engine-field-seattle-sumo.py "$demand" "$dir/seattle-sumo-$case" "$case" > "$dir/engine-field-seattle-sumo-$case.json"
done
for policy in relative progress compact; do
  for case in one two; do
    node research/engine-field-seattle-trial.mjs simulate "$demand" "$case" "$policy" > "$dir/engine-field-seattle-cpp-$policy-$case.json"
  done
done
for policy in relative progress; do
  env -u JUNCTION_NATIVE_CORE node research/engine-field-seattle-trial.mjs simulate "$demand" one "$policy" > "$dir/engine-field-seattle-js-$policy-one.json"
done
python3 research/engine-field-seattle-score.py "$field" "$demand" \
  "$dir"/engine-field-seattle-{cpp,js,sumo}-*.json > "$dir/engine-field-seattle-score.json"
```

### 桃園 A05 空拍與現地路網配準

用 AMIT 的 2023 年 6 月 19 日四段空拍背景，對照國土測繪中心標為 2024 的 PHOTO2 小範圍正射影像。以固定的近似方向和位置限制搜尋區域，再用 SIFT、最近鄰比率及 RANSAC 求四段各自的平移、旋轉和尺度。擬合排除正射影像浮水印及 C 行穿線區域。影像版本和 SHA-256 已固定。輸出把 Junction 影像局部座標轉到與 OSM 場景共用的 WGS84 ENU 原點，同時匯出原始停止線、出口線和 C 行穿線端點。 [AMIT 原始資料](https://dataverse.lib.nycu.edu.tw/file.xhtml?fileId=8794&version=4.3) · [國土測繪中心 WMS](https://maps.nlsc.gov.tw/S09SOA/pro/Wms_ajax_main.jsp) · [配準參數與來源](../research/fixtures/engine-field-validation/a05-registration.json)

四片各有 15–20 個擬合內點，內點第 95 百分位殘差為 0.21–0.31 m。A05-04 的 C 行穿線首末白色標線另從兩張影像讀點，殘差分別為 0.85 m 和 0.37 m。四次定位的 C 行穿線中心最大差為 0.34 m。正射影像有陰影且晚一年拍攝，兩個人工讀點只核對該行穿線附近的位置。

把停止線與現有 OSM 共模擬入口的最近一組生成停止線相比，生成線在實地標線上游約 4.9–6.2 m。沿 AMIT 停止線或出口線向路口外移 12 m，所有方向都有 OSM 車道中心穿過候選交接線，進場 A／B／C／D 分別為 3／3／2／3 道，出場為 1／3／1／3 道。逐車配對使用連續有效影格的前端穿越、原始進出標籤及車道寬度。若定位誤差可改變最近車道，保留為歧義。兩端唯一配對後，使用現有 Junction 路網檢查車種相容且 150 m 內可連通的路徑。 [OSM 固定快照](../research/fixtures/place-a05/README.md) · [軌跡及路徑診斷](../research/engine-field-a05-osm-alignment.mjs)

| 片段 | 具有進出標籤的有效軌跡 | 兩側皆見跨線 | 兩側唯一配對 | 局部路網連通 |
| --- | ---: | ---: | ---: | ---: |
| A05-01 | 1,672 | 1,492 | 293 | 248 |
| A05-02 | 1,954 | 1,794 | 407 | 341 |
| A05-03 | 3,029 | 2,666 | 568 | 478 |
| A05-04 | 2,924 | 2,608 | 705 | 615 |

A05-04 只有 615／2,608 筆雙側跨線軌跡同時具唯一車道配對及路網連通。B 方向進場的 1,094 次有效跨線中，357 次的最近 OSM 車道中心距離已超出半個模型車道寬度，另有 294 次近鄰歧義。逐車記錄保留路徑、通過點和速度，並攜帶原始號誌區間及錄影時間基準。目前可用這份資料檢查 AMIT 實測路口幾何與 OSM 外圍路網的接合。真實需求的雙向共模擬仍需由實測幾何接回外圍車道，並驗證號誌與車輛守恆。

```bash
dir=.junction-env/results
data=.junction-env/data/amit-si-4.3/A05
# Use a Python environment with OpenCV and NumPy. This run used OpenCV 4.13.0.
python3 research/engine-field-a05-registration.py "$data" > "$dir/engine-field-a05-registration.json"
source .junction-env/activate.sh
node research/engine-field-a05-osm-alignment.mjs "$dir/engine-field-a05-registration.json" "$data" \
  > "$dir/engine-field-a05-osm-boundary.json"
```

#### A05 實測需求的行穿線雙向共模擬

用上述配準讓 A05-03、04 的原始量測場景進入共同 ENU 座標。剛體旋轉和平移以 C 行穿線中心為錨，並保留車道與車身實體長度。SUMO 由實測入口量測時刻及位置插入汽機車。車輛以原 ID 轉移給 Junction，由 Junction 計算 C 行穿線、右轉、跟車及行人互動。車輛駛出後重回 SUMO 的下游接收車道，並實際完成旅次。SUMO 外圍為從 AMIT 量測路徑延伸的接收與離場段。既有 OSM 生成的停止線與外圍道路仍需接入這套測試。 [雙向執行程式](../research/engine-field-a05-live.mjs) · [邊界交易與所有權](../cosim/boundary-transport.mjs)

沿用原研究的逐車入場請求和行人請求。原始車輛號誌區間 A05-03 有 1,092 筆，A05-04 有 948 筆，均另存。這批請求依車已通過路口號誌控制後的量測線產生，外圍 SUMO 環節未重複施加紅燈。兩引擎每步交接一次。Junction 採錄影的 100.1001 ms 步長，SUMO 採 100 ms，依步長比換算交接速度。上游量測線的 SUMO 投影與模型路徑相差不到 1 µm，此值只衡量同一幾何在兩引擎間的一致性。 [量測線與場景來源](amit-crosswalk-encounters.md)

候選沿用 3 m 接近讓行、1.5 倍直行巡航、A05-01 校準右轉、內外機車通道及 1.2 s 跟車時距。兩段的車輛 ID、類別、要求步、入場速度與行人檔案皆固定。候選改變期望巡航速度，並在各片把 87 筆機車改分配到已定義的通道。以同一原始軌跡的首次車心進入行穿線影格計分。人車共用以相同有效錄影影格內，同時有行人及車輛中心落在 C 行穿線矩形的次數計算。

| 片段 | 逐車配對／完成雙向旅次 | 進線 MAE，Junction 基準／混合基準（秒） | 進線 MAE，Junction 候選／混合候選（秒） | 人車共用影格，空拍／混合基準／混合候選 |
| --- | ---: | ---: | ---: | ---: |
| A05-03 | 580／589 | 11.91／11.84 | 5.25／5.02 | 18／187／82 |
| A05-04 | 505／523 | 11.16／10.51 | 4.34／4.15 | 9／64／36 |

兩段基準與候選的車輛皆完成原路線與兩次交接，逐步車數守恆，沒有拒絕、傳送或 SUMO 碰撞。評分影格內未見混合模型的行穿線車人或汽機車外框重疊。四個 C++ 即時試驗均可用保存的動作逐位元重播 Junction 逐步輸出。兩段候選及 A05-04 基準的純 JS 複跑與 C++ 的動作、交接收據及進線對照逐位元一致。兩段仍高估人車共用。A05-04 混合候選為 36 幀，純 Junction 候選為 28 幀，顯示交接後個別進線時序仍有影響。

```bash
source .junction-env/activate.sh
dir=.junction-env/results
data=.junction-env/data/amit-si-4.3/A05
for clip in 03 04; do
  node research/amit-crosswalk-traffic-cli.mjs "$data/A05-$clip" \
    --export-adaptive-entry "$dir/a05-$clip-hybrid-reference-source" \
    --through-pedestrian-approach-m 3 --through-cruise-speed-factor 1.5 \
    --right-turn-calibration "$data/A05-01" --through-motorcycle-sublanes \
    --through-outer-motorcycle-sublane --through-leader-headway-s 1.2 \
    --export-through-yield "$dir/a05-$clip-hybrid-tuned-source"
  for variant in reference tuned; do
    node research/engine-field-a05-live.mjs "$dir/a05-$clip-hybrid-$variant-source/manifest.json" \
      "$dir/engine-field-a05-registration.json" "$data/A05-$clip" "$dir/a05-$clip-hybrid-$variant-rerun" \
      --no-egress-feedback
  done
done
```

報告輸出於終端並可重新導向 JSON。執行目錄包含 Junction 場景、SUMO 路網與需求、原始號誌、逐步動作、交接收據及逐車進線時間。已驗證輸出位於 `.junction-env/results/engine-field-a05-0{3,4}-hybrid{,-candidate}.json`。

#### A05 出口車尾回饋

用前一節兩段混合候選的原始逐步動作，依序比較 Junction 內建到達、同一時鐘和初速的外部到達、SUMO 實際到達、以及 SUMO 接收限制。這是固定順序的離線對照，差異會受前一步條件影響。從內建改外部路徑規則時，車心進線的平均絕對位移時間為 0.312／0.498 秒。換成 SUMO 實際到達時另有 0.010／0.182 秒，加入原本接收限制時另有 0.071／0.000 秒。核心內建與外部模式的車輛移除時刻及候入規則不同。這組結果量化了各種切換一同改變交通時序的幅度。 [逐步輸入對照](../research/engine-field-a05-seam-attribution.mjs)

使用兩引擎未四捨五入的車身位置、角度與寬長，檢查每步提交後的共面外框。原接收流程允許前車剛重進 SUMO 就釋出 Junction 的出口容量。若前車仍低速，實際車尾可能留在 Junction 末端。例見 A05-04 第 10,637 步，車輛 442 已由 SUMO 接收，但車尾與仍受 Junction 控制的 443 重疊。Junction 已送出但 SUMO 尚未發車的車輛，另外以接收點的暫存車身量測占用。

出口回饋把已接收車輛的實際車尾與等待回接車輛的暫存車尾投影到原出口車道。車尾未越過回接點加 1.7 m 時暫停下一筆回接，並依後車至該車尾的距離限制 Junction 的速度。速度上限包含一個模擬步的行進與 3 m/s² 制動的預留距離。該回饋已是 A05 雙向試驗預設，並保存為可重播的接收組與速度動作。 [A05 出口回饋](../research/engine-field-a05-live.mjs)

| 片段 | 實體跨引擎重疊影格 | 暫存車身重疊影格 | 進線 MAE（秒） | 人車共用影格 | 已回接並完成 |
| --- | ---: | ---: | ---: | ---: | ---: |
| A05-03，無回饋 → 車尾回饋 | 64 → 0 | 76 → 0 | 5.02 → 5.27 | 82 → 82 | 589 |
| A05-04，無回饋 → 車尾回饋 | 8 → 0 | 7 → 0 | 4.15 → 4.20 | 36 → 38 | 523 |

兩段最長回接等待由 38／17 個 SUMO 步降至 2／3 步。回饋也將部分等待移回 Junction，因此需同時看旅次完成、進線時間與人車共用影格。純 JS 與 C++ 即時複跑的動作、交接及逐車進線資料逐位元一致，16 項回歸全數通過。這次的占用檢查涵蓋兩段平面場景的提交後快照。車人共用仍高於實測 18／9 幀，完整外圍路網及號誌也仍待驗證。

```bash
source .junction-env/activate.sh
dir=.junction-env/results
data=.junction-env/data/amit-si-4.3/A05
for clip in 03 04; do
  source_manifest="$dir/a05-$clip-hybrid-candidate-source/manifest.json"
  node research/engine-field-a05-live.mjs "$source_manifest" \
    "$dir/engine-field-a05-registration.json" "$data/A05-$clip" "$dir/a05-$clip-guarded-rerun"
  node research/engine-field-a05-seam-attribution.mjs "$source_manifest" \
    "$dir/a05-$clip-hybrid-candidate-cpp" "$data/A05-$clip"
done
```

加上 `--no-egress-feedback` 可重現舊接收方式。已驗證輸出位於 `.junction-env/results/engine-field-a05-0{3,4}-hybrid-guarded-{cpp,js}.json` 和 `.junction-env/results/engine-field-a05-0{3,4}-seam-attribution.json`。

### 安坑 32K+190 切面與車種守恆

使用安坑 32K+190 匯流段四車道的實測流量、車種類別和初速直接建立需求，測量 32K+990 隧道三車道。保留既有混合車種幾何、四變三收束防護及 14 m/s 巡航下限。入口放在各偵測線上游 0.5 m，額外保留 20 m 容納車身。兩引擎使用相同需求檔、固定路線及 4 分鐘暖機。4 月 28 日的切面入口資料有 51 個連續分鐘，扣除暖機後比較 47 分鐘。這個試驗約束上游供應，因而估計下游候入、四變三和跟車的影響。 [切面試驗](../research/engine-field-ankeng-cut.mjs) · [高公局逐分鐘資料](https://data.gov.tw/dataset/37662)

| 4 月 28 日 47 個配對分鐘 | 隧道平均流量（輛／分） | 流量 MAE（輛／分） | 車速 MAE（km/h） | 期末候入（輛） |
| --- | ---: | ---: | ---: | ---: |
| 實測 | 69.40 | — | — | — |
| Junction C++ 原候入 | 50.23 | 19.38 | 11.22 | 1,441 |
| Junction C++ 自適應候入 | 52.87 | 16.74 | 11.12 | 1,311 |
| SUMO 原始車種 | 74.91 | 7.00 | 10.95 | 201 |
| Junction C++ 自適應候入與車道 1 小車外框試驗 | 63.62 | 7.57 | 9.90 | 775 |
| SUMO 同一小車外框試驗 | 74.91 | 7.47 | 10.91 | 201 |

在 4 月 21 日開發資料，現有 1.0 s 與 1.5 s 的前車制動跟車設定沒有縮小切面流量誤差。維持原跟車並啟用較保守的帶速候入，開發日的流量 MAE 由 20.64 降至 19.19 輛／分鐘。4 月 28 日另有 1,537 筆延後入場的車輛成功帶速入場。兩組 SUMO 均無碰撞或傳送，均有 18 次緊急制動。三組 Junction 的 C++ 與純 JS 報告除後端名稱外一致，通過車輛守恆，受檢快照無車身重疊。

4 月 28 日前三入口、匯流及隧道皆有效的 41 分鐘內，合計入口 2,948 輛，匯流 3,267 輛，隧道 2,949 輛。上下游的車輛存量會變動，不能只用單段總數判定資料錯誤。分車種另有更強限制。三個入口總共記錄 63 輛聯結車，32K+190 卻記錄 342 輛。若入口完整且各設備分類一致，依逐分鐘累積流量守恆，起始路段至少需要 279 輛聯結車、204 輛大型車及 20 輛小型車。以本模型各類車身長度計算，單是車身需 6,733.5 m，多於從三入口量測線至匯流線的 4,683.5 m 車道總長，未計任何間距。4 月 21 日相同算法的起始車身下界為 965 m。這指出 4 月 28 日的分類或路段涵蓋條件需要重新核對。 [交通部車種定義](https://www.motc.gov.tw/ch/app/data/doc?aplistdn=&detailNo=1&id=2563&module=bussiness&preview=&serno=201804270001&type=s)

將 32K+190 車道 1 的大型車與聯結車暫用小型車外框，可測量分類對 C++ 容量估計的影響。這組保留原始計數、車種代碼、時間和入場速度。4 月 28 日改善明顯，4 月 21 日誤差由 19.19 增至 19.47 輛／分鐘。小車外框只供敏感度試驗，獨立車種的真實外框與車流量仍需核對。兩個引擎的隧道平均速度都偏高。 [原生需求與配對](../research/engine-field-ankeng-cut.mjs) · [SUMO 封裝](../research/ankeng-sumo.py)

```bash
source .junction-env/activate.sh
dir=.junction-env/results
scene="$dir/ankeng-warmup-holdout/core-4/manifest.json"
data=.junction-env/data/ankeng-20250428
node research/engine-field-ankeng-cut.mjs "$scene" "$data"
node research/engine-field-ankeng-cut.mjs "$scene" "$data" --adaptive
node research/engine-field-ankeng-cut.mjs "$scene" "$data" --adaptive --small-body-lane-1
node research/engine-field-ankeng-cut.mjs "$scene" "$data" --export "$dir/ankeng-cut-rerun"
python3 research/ankeng-sumo.py "$dir/ankeng-cut-rerun" "$dir/ankeng-cut-sumo-rerun" --warmup-minutes 4
node research/engine-field-ankeng-cut.mjs "$scene" "$data" --sumo "$dir/ankeng-cut-sumo-rerun/report.json"
```

回到原始三入口封裝只更改候入。4 月 21 日及 28 日分別有 573 和 415 輛改為帶速入場，但兩天隧道流量和車速評分皆完全相同。4 月 28 日第一窗截止時仍有 470 輛 WS、275 輛主線、94 輛 ES 車留在入口。相同 37 個有效分鐘中，實測隧道流量為 71.27 輛／分鐘，原三入口／切面原候入／切面自適應候入／切面 SUMO 依序為 41.11／50.78／53.49／75.51。流量缺口同時涉及三入口至匯流測線前的供應，以及切面內的入口與車道收束。切面結果只驗證移除上游供應偏差後的下游反應，尚未通過全線實地驗收。

```bash
source .junction-env/activate.sh
dir=.junction-env/results
scene="$dir/ankeng-warmup-holdout/core-4/manifest.json"
data=.junction-env/data/ankeng-20250428-warmup
node research/engine-field-ankeng-cut.mjs "$scene" "$data" --full-entry
node research/engine-field-ankeng-cut.mjs "$scene" "$data" --full-entry --adaptive
```

安坑 Node 回歸 28 項與 SUMO 封裝回歸 4 項均通過。已驗證輸出位於 `.junction-env/results/engine-field-ankeng-cut-*.json` 和 `.junction-env/results/engine-field-ankeng-full-*.json`。

### 安坑四變三收束的放行間隔

固定原始計數、車種、入場速度、路線與候入策略，逐項比較最終收束的同向跟車、縮短出口占用及可停式交替放行。後兩組使用逐 0.25 m 混合車種掃掠篩選所得的 0.25 m 出口占用，基準為 9 m。這個值套用在前車車尾通過接縫後的匯流占用判定，仍由跟車間距、分車種停止位置及獨立跨車道衝突區約束。幾何篩選與足跡紀錄僅涵蓋模型內的車種、路線與幾何。此設定透過試驗參數選用。 [切面試驗](../research/engine-field-ankeng-cut.mjs) · [出口幾何篩選](../research/ankeng-heavy-model.mjs)

| 日期與路段 | 實測輛／分鐘 | 基準 | 同向跟車 | 縮短占用 | 可停式交替 | 縮短占用後逐分鐘流量 MAE |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 4/21 實測切面 47 分鐘 | 76.72 | 58.38 | 58.45 | 61.43 | 61.21 | 16.28 |
| 4/28 實測切面 47 分鐘 | 69.40 | 52.87 | 52.72 | 55.87 | 55.72 | 13.91 |
| 4/21 完整三入口 47 分鐘 | 76.72 | 42.85 |  | 45.85 |  | 30.87 |
| 4/28 完整三入口 37 分鐘 | 71.27 | 41.11 |  | 43.97 |  | 27.30 |

兩日切面有競爭的收束入口合計放行間隔中位數由 4.6 秒降至 3.7 秒。保留日切面期末未入場車輛由 1,311 降至 1,165，隧道流量仍低 13.53 輛／分鐘，速度 MAE 為 11.07 km/h。完整路廊的流量改善為 2.86–3.00 輛／分鐘。各切面方案及兩次完整路廊候選執行皆量到零重疊幀，兩日縮短占用的切面報告除引擎欄位外與純 JS 完全一致。

```bash
source .junction-env/activate.sh
dir=.junction-env/results
scene="$dir/ankeng-warmup-holdout/core-4/manifest.json"
for data in research/fixtures/ankeng-vd-holdout-20250421 .junction-env/data/ankeng-20250428; do
  node research/engine-field-ankeng-cut.mjs "$scene" "$data" --adaptive
  for policy in following short-outlet stop-safe; do
    node research/engine-field-ankeng-cut.mjs "$scene" "$data" --adaptive --final-merge "$policy"
  done
  env -u JUNCTION_NATIVE_CORE node research/engine-field-ankeng-cut.mjs "$scene" "$data" --adaptive --final-merge short-outlet
done
node research/engine-field-ankeng-cut.mjs "$scene" .junction-env/data/ankeng-20250428-warmup \
  --full-entry --adaptive --final-merge short-outlet
node research/engine-field-ankeng-cut.mjs "$dir/engine-field-ankeng-21-sumo.iDIFKZ/corridor/manifest.json" \
  research/fixtures/ankeng-vd-holdout-20250421 --full-entry --adaptive --final-merge short-outlet
```

逐分鐘輸出、需求校驗值與放行診斷位於 `.junction-env/results/engine-field-ankeng-final-*.json`。

### 安坑上游匝道放行與回堵位置

固定三入口需求、自適應候入、既有車種與路徑，所有組先採 0.25 m 的最終四變三出口占用。再逐項縮短 WS／ES 會合處或匝道接入主線處的出口占用，並聯合執行兩項。兩處的原值都是 9 m，混合車種掃掠篩選各得到 0.25 m。入口待入與道路靜止時間自模擬起跑累計，收束通過數和測站評分扣除前四分鐘。 [試驗與候車診斷](../research/engine-field-ankeng-cut.mjs)

| 日期與窗口 | 上游縮短位置 | 隧道輛／分鐘 | WS 期末待入（輛） | WS 穿越隧道（全窗口，輛） |
| --- | --- | ---: | ---: | ---: |
| 4/21，47 分鐘評分 | 基準 | 45.85 | 660 | 154 |
| 4/21 | 匝道會合 | 45.87 | 653 | 160 |
| 4/21 | 接入主線 | 45.81 | 645 | 161 |
| 4/21 | 兩處 | 45.83 | 637 | 171 |
| 4/28，37 分鐘評分 | 基準 | 43.97 | 470 | 129 |
| 4/28 | 匝道會合 | 44.08 | 462 | 134 |
| 4/28 | 接入主線 | 44.05 | 457 | 140 |
| 4/28 | 兩處 | 44.08 | 448 | 146 |

4/28 兩處縮短後，匝道接入主線的通過數由 376 增至 427。到了最終四變三，匝道側通過數增加 42 輛，主線第 2 道減少 39 輛，合計只多 3 輛。主線第 2 道停車累積由 23,621 增至 40,091 車輛秒。4/21 同樣觀察到收束流量在兩支間移轉。4/28 隧道的逐分鐘流量加權絕對百分比誤差仍為 38.15%，車速 MAE 為 12.04 km/h。兩者都超過原定 15% 與 5 km/h 門檻。這組比較按模擬路線診斷回堵，實地隊列位置與長度需獨立觀測。所有配對需求雜湊相同，受檢影格無車身重疊。4/28 兩處縮短組的 C++ 與純 JS 報告除後端標籤外完全相同。

```bash
source .junction-env/activate.sh
dir=.junction-env/results
scene="$dir/ankeng-warmup-holdout/core-4/manifest.json"
data=.junction-env/data/ankeng-20250428-warmup
node research/engine-field-ankeng-cut.mjs "$scene" "$data" --full-entry --adaptive --final-merge short-outlet
for arm in confluence connector both; do
  node research/engine-field-ankeng-cut.mjs "$scene" "$data" --full-entry --adaptive --final-merge short-outlet --upstream-outlet "$arm"
done
env -u JUNCTION_NATIVE_CORE node research/engine-field-ankeng-cut.mjs "$scene" "$data" \
  --full-entry --adaptive --final-merge short-outlet --upstream-outlet both
```

4/21 使用 `$dir/engine-field-ankeng-21-sumo.iDIFKZ/corridor/manifest.json` 和 `research/fixtures/ankeng-vd-holdout-20250421` 重跑同組比較。逐分鐘及候車輸出位於 `.junction-env/results/engine-field-ankeng-upstream-outlet-*.json`。

### 安坑配對改善的信賴區間

用同一個測站和實測分鐘，比較原設定與候選設定的絕對流量誤差。每分鐘取「原設定誤差減候選設定誤差」，正值表示改善。從連續有效分鐘重抽等長區塊，重抽 10,000 次，固定種子 42，取第 2.5 與 97.5 百分位。以 5 分鐘為主要區塊長度，3 和 10 分鐘作為敏感度檢查。區塊在時窗首尾不相接，也不跨過缺測分鐘。這些區間估計各錄影時窗內的改善，依賴時窗內時間序列可重抽的假設。尖峰流況的長期變化及不同日期的變異未納入。 [重算程式](../research/engine-field-ankeng-uncertainty.py) · [Künsch 的移動區塊方法](https://www.jstor.org/stable/2241719)

| 日期及設定 | 有效分鐘 | 隧道流量 MAE 改善（輛／分） | 95% 區間，3 分鐘 | 95% 區間，5 分鐘 | 95% 區間，10 分鐘 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 4/21 切面，自適應候入 | 47 | 1.45 | [0.26, 2.70] | [0.09, 2.79] | [0.06, 2.62] |
| 4/28 切面，自適應候入 | 47 | 2.64 | [1.47, 3.81] | [1.57, 3.85] | [2.06, 3.47] |
| 4/28 切面，縮短最終收束占用 | 47 | 2.83 | [2.11, 3.40] | [2.04, 3.40] | [2.06, 3.15] |
| 4/28 完整路廊，縮短最終收束占用 | 37 | 2.86 | [2.51, 3.11] | [2.59, 3.08] | [2.62, 3.11] |
| 4/28 完整路廊，再縮短兩處上游占用 | 37 | 0.11 | [−0.22, 0.49] | [−0.19, 0.43] | [−0.16, 0.35] |

車種敏感度使用切面自適應候入組為基準，只有原標記為大型車、聯結車的 32K+190 車道 1 車輛改套小車外框。4/28 平均流量增加 10.74 輛／分鐘，MAE 降低 9.17 輛／分鐘。4/21 平均流量只增加 0.02 輛／分鐘，MAE 增加 0.28 輛／分鐘。這是兩項指定車身假設的差異。要估計偵測器分類誤差的範圍，仍需獨立的逐車車種類別或同步影像。

```bash
r=.junction-env/results
python3 research/engine-field-ankeng-uncertainty.py \
  "$r/engine-field-ankeng-cut-28-baseline-cpp.json" "$r/engine-field-ankeng-cut-28-adaptive-cpp.json"
python3 research/engine-field-ankeng-uncertainty.py --class-sensitivity \
  "$r/engine-field-ankeng-cut-28-adaptive-cpp.json" "$r/engine-field-ankeng-cut-28-sensitivity-cpp.json"
python3 research/engine-field-ankeng-uncertainty.py --class-sensitivity \
  "$r/engine-field-ankeng-cut-dev21-adaptive.json" "$r/engine-field-ankeng-cut-dev21-body-sensitivity.json"
```

各比較的輸入路徑、SHA-256、樣本數、流量與車速估計值位於 `.junction-env/results/engine-field-ankeng-uncertainty-*.json`。

### 安坑收束的預測進場速度與分車道差異

用 4/21 試跑縮短最終占用、可停式交替放行和既有穩定進場速度控制。完整路廊也固定兩處上游採短占用。4/21 完整路廊的可停式與穩定進場組分別為 45.85 與 45.91 輛／分鐘。4/28 兩組均為 44.05，兩者的逐分鐘隧道流量相同。4/28 切面穩定進場和縮短占用的總流量同為 55.87，MAE 只改善 0.04 輛／分鐘，5 分鐘區塊的 95% 區間為 [−0.36, 0.28]。各方案的最終合流放行間隔中位數都是 3.7 秒，受檢影格未量到車身重疊。

4/28 縮短占用組的分車道隧道流量如下。每道各自使用具有效實測與模擬計數的分鐘，當三道合計時使用三道共同有效的分鐘。

| 輸入位置 | 隧道車道 0，實測／模擬 | 隧道車道 1，實測／模擬 | 隧道車道 2，實測／模擬 |
| --- | ---: | ---: | ---: |
| 32K+190 實測切面，47 分鐘 | 25.43／22.36 | 23.72／17.79 | 20.26／15.72 |
| 完整三入口，37 分鐘 | 25.32／15.70 | 24.03／12.73 | 21.92／15.65 |

切面控制上游流入後，最終收束接收車道以外仍有短缺。最大的車道短缺在隧道車道 1，這一車道也須通過跨路徑車身防護區。這些計數支持針對車道 1 和車種差異再做局部診斷。

```bash
source .junction-env/activate.sh
scene=.junction-env/results/ankeng-warmup-holdout/core-4/manifest.json
for policy in short-outlet stop-safe steady; do
  node research/engine-field-ankeng-cut.mjs "$scene" .junction-env/data/ankeng-20250428-warmup \
    --full-entry --adaptive --upstream-outlet both --final-merge "$policy"
done
node research/engine-field-ankeng-cut.mjs "$scene" .junction-env/data/ankeng-20250428 \
  --adaptive --final-merge steady
```

報告與逐分鐘車道資料位於 `.junction-env/results/engine-field-ankeng-pacing-*.json`。

### 主驗收，SUMO 單跑對照即時混合

4/28 第一個窗口已有同來源需求與同地圖雜湊的 SUMO 單跑和即時 SUMO → Junction C++ 執行。兩者用相同 37 個隧道評分分鐘、同一測線及實測觀測。4 分鐘為本次主要暖機設定，15 分鐘是對同一評分窗口的敏感度試驗。改善量等於 SUMO MAE 減混合 MAE。表中的區間以連續 5 分鐘區塊重抽。 [共同驗收計畫](superpowers/plans/2026-11-23-engine-field-validation.md) · [配對評分](../research/engine-field-ankeng-uncertainty.py)

| 暖機 | 指標 | SUMO 單跑 MAE | 即時混合 MAE | 混合改善量及 95% 區間 |
| --- | --- | ---: | ---: | --- |
| 4 分鐘 | 流量（輛／分鐘） | 15.65 | 19.95 | −4.30 [−8.05, −0.57] |
| 4 分鐘 | 車速（km/h） | 11.33 | 7.19 | +4.14 [2.78, 5.19] |
| 15 分鐘 | 流量（輛／分鐘） | 20.97 | 20.92 | +0.05 [−0.49, 0.41] |
| 15 分鐘 | 車速（km/h） | 11.56 | 7.18 | +4.37 [3.15, 5.31] |

4 分鐘暖機下，流量 WAPE 為 21.96%／27.99%，車速 MAE 為 11.33／7.19 km/h，兩組均超過 15% 與 5 km/h 門檻。車速改善在 3、5、10 分鐘區塊的區間都保持正值。流量在 10 分鐘區塊的區間為 [−8.97, 0.41]，延長暖機後差異接近零。混合組的 Junction 隧道段採 12.5 m/s 速度上限。這組車速差值的適用範圍是兩套完整設定，包含限速與交接。15 分鐘暖機用同一批評分觀測，沒有增加獨立日期。

Junction C++ 單跑的同期流量 MAE 為 30.16 輛／分鐘、速度 MAE 為 12.14 km/h，保留供誤差定位。安坑這個窗口無可評分的現地事故，恢復時間標記為 `insufficient_data`。現有西雅圖封道候選已有 SUMO 和 Junction 單跑結果，仍缺同一事件的即時混合和可配對車速觀測。正式恢復驗收須對獨立事件配對。單一事件如有可量測的恢復時間，先報兩組各自的誤差和差值。

```bash
dir=.junction-env/results/ankeng-warmup-holdout
for n in 4 15; do
  python3 research/engine-field-ankeng-uncertainty.py --sumo-vs-hybrid \
    "$dir/sumo-$n/report.json" "$dir/live-$n.json" > "$dir/acceptance-$n.json"
done
```

### 安坑主驗收，控制隧道限速

使用相同的三入口需求、源地圖、暖機及 37 個現地評分分鐘。SUMO 單跑的路網只在三條隧道量測車道設置 12.5 m/s 上限，即時混合在相同路段也使用 12.5 m/s。評分程式核對需求、地圖及實際 SUMO 路網雜湊，逐分鐘核對 SUMO 原始輸出。另重跑兩組都無顯式隧道上限的比較。12.5 m/s 是此前候選使用的模型參數，本次為同參數對照。 [SUMO 限速設定](../research/ankeng-sumo.py) · [配對評分](../research/engine-field-ankeng-uncertainty.py)

| 隧道限速／暖機 | 流量 WAPE，SUMO／混合 | 流量 MAE 改善（輛／分）和 95% 區間 | 車速 MAE，SUMO／混合（km/h） | 車速 MAE 改善（km/h）和 95% 區間 |
| --- | ---: | --- | ---: | --- |
| 兩組 12.5 m/s／4 分鐘 | 24.16%／27.99% | −2.73 [−4.84, −0.30] | 7.08／7.19 | −0.11 [−0.19, −0.002] |
| 兩組 12.5 m/s／15 分鐘 | 29.20%／29.35% | −0.11 [−0.43, 0.05] | 7.07／7.18 | −0.11 [−0.19, −0.006] |
| 兩組無顯式上限／4 分鐘 | 21.96%／28.10% | −4.38 [−8.16, −0.70] | 11.33／11.84 | −0.51 [−0.91, −0.23] |
| 兩組無顯式上限／15 分鐘 | 29.43%／29.50% | −0.05 [−0.41, 0.16] | 11.56／11.97 | −0.41 [−0.61, −0.23] |

5 分鐘區塊的區間沿用前一節方法。對 SUMO 單跑套用相同上限後，4 分鐘暖機的車速 MAE 由 11.33 降至 7.08 km/h，混合則維持 7.19 km/h。兩個受控比較均未觀察到混合車速優勢。現有流量及車速仍超過 15% 與 5 km/h 門檻。四個即時試驗受檢影格的車身重疊皆為零，最小交界間距至少 7.98 m。同限速 4 分鐘暖機的 C++ 與純 JS 報告逐位元一致，SUMO 兩個限速基準皆無碰撞或傳送。

```bash
source .junction-env/activate.sh
dir=.junction-env/results/ankeng-warmup-holdout
field=.junction-env/data/ankeng-20250428-warmup
for n in 4 15; do
  python3 research/ankeng-sumo.py "$dir/core-$n" "$dir/rerun-sumo-cap-$n" \
    --warmup-minutes "$n" --post-drop-handoff --tunnel-speed-cap-mps 12.5
  node research/ankeng-sumo-handoff.mjs "$dir/core-$n/manifest.json" "$dir/rerun-sumo-cap-$n/report.json" "$field" \
    --post-drop --live-dir "$dir/rerun-live-cap-$n" --live-rolling-m 4 --live-stop-buffer-m 16 \
    --tunnel-speed-cap-mps 12.5 > "$dir/rerun-live-cap-$n.json"
  python3 research/engine-field-ankeng-uncertainty.py --sumo-vs-hybrid \
    "$dir/rerun-sumo-cap-$n/report.json" "$dir/rerun-live-cap-$n.json"
done
```

無顯式上限的重跑省略兩端的 `--tunnel-speed-cap-mps 12.5`，並換用新的輸出目錄。保存評分為 `acceptance-capped-{4,15}.json` 與 `acceptance-uncapped-{4,15}.json`。

### 匯流算法的放行時間分解

使用兩個 90 m 入口、30° 匯流角、120 m 出口及 210 筆交替入口需求。Junction 和 SUMO 用相同的 4.63 × 1.78 m 小客車（參數庫 `car.sedan`，第三批起；原為 4.5 × 1.85 m）、1.7 m 最小靜距、12 m/s 期望速、2.4 m/s² 加速度、4 m/s² 名義制動與 0.1 秒步長。SUMO 採 Krauss（`sigma=0`、`tau=1`）及原生 zipper。Junction 採原跟車設定，比較獨占、可停式預測交替及幾何篩選縮短獨占停止距離。兩種引擎的車頭穿越皆從連續里程插值。Junction 的進入保護區採事件時間，解析度為 0.1 秒。 [試驗程式](../research/engine-field-merge-stages.mjs) · [SUMO 逐步軌跡格式](https://sumo.dlr.de/docs/Simulation/Output/FCDOutput.html)

下表是第三批車身尺寸後的重跑（2026-11-24），括號內是 4.5 × 1.85 m 小客車的原值。幾何篩選的最短停止距離由 5 m 變為 4 m。

| 模式 | 20–120 秒通過數 | 放行間隔中位數 | 車頭通過至車尾清空 9 m | 清空至下輛進入保護區 | 進入保護區至接縫 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Junction 獨占，15 m 停止距離 | 20（20） | 4.90 s（4.90） | 1.35 s（1.34） | 0.17 s（0.18） | 3.39 s（3.39） |
| Junction 可停式預測交替，15 m | 20（20） | 4.90 s（4.90） | 1.35 s（1.34） | 0.17 s（0.18） | 3.39 s（3.39） |
| Junction 獨占，4 m 幾何篩選（原 5 m） | 27（26） | 3.80 s（3.90） | 2.01 s（1.88） | 0.12 s（0.12） | 1.68 s（1.89） |
| SUMO zipper | 54（55） | 1.70 s（1.67） | 2.37 s（2.31） | — | — |

Junction 基準主要時間花在獲准後行駛至接縫。停止距離由 15 m 縮為 4 m 後，這段少約 1.71 秒，車尾通過 9 m 的時間則多約 0.66 秒，整個放行間隔淨縮 1.10 秒（4.5 m 小客車、5 m 停止距離時為 1.49、0.55、1.00 秒）。SUMO 的後車車頭在前車車尾到達 9 m 比較線前可先通過接縫。9 m 在 SUMO 只作量測參考。SUMO 計錄零碰撞、9 次緊急制動警告（原 8 次）。三個 Junction 組的局部快照與跨步外框稽核均無重疊或無法判定的區間。4 m 僅適用這個小客車、固定幾何的研究對照。

```bash
source .junction-env/activate.sh
node research/engine-field-merge-stages.mjs .junction-env/results/merge-stages-rerun
env -u JUNCTION_NATIVE_CORE node research/engine-field-merge-stages.mjs .junction-env/results/merge-stages-js-rerun
cmp .junction-env/results/merge-stages{,-js}-rerun/report.json
```

4.5 m 小客車的已驗證輸出為 `.junction-env/results/merge-stages-screened-{cpp,js}/report.json`。重跑的 C++ 與純 JS 報告逐位元一致；可停式預測交替的組在 ETA 平手容差（`ZIPPER_ETA_TIE_S`）加入前後也逐位元一致，見 [車體潰縮與數值驗證](vehicle-deformation-validation.md) 的「最終審查的修正」。

### 匯流帶速接近與下游接收試驗

候選以短停止距離、穩定接近調速和可停式保護線評估帶速接近。新增的 `receiving_space` 放行設定要求當步出口有空間讓整個車身越過接縫及出口保護距離，才允許行駛中的候選進入保護區。仍沿用既有的車尾占用、兩入口仲裁及道路關閉控制。獨立回歸確認兩種情形。一是已在保護範圍以外的前車尚未騰出空間，候選等到有空間才進入。二是前車於保護區內煞停，候選停在保護線外。 [候選程式](../research/corridor-merge-guard.mjs) · [回歸](../research/corridor-merge-guard.test.mjs)

用前節同一需求和幾何，幾何篩選的停止距離維持不變（第三批起為 4 m，原 5 m）。短出口組以小客車掃掠檢查由 9 m 改到 3 m。下表是第三批的重跑，括號內是 4.5 m 小客車的原值。

| 模式 | 出口占用 | 20–120 秒通過數 | 放行間隔中位數 | 安全截步事件（全窗） |
| --- | ---: | ---: | ---: | ---: |
| 獨占 | 9 m | 27（26） | 3.80 s（3.90） | 1（2） |
| 帶速接近與接收空間 | 9 m | 22（22） | 4.50 s（4.50） | 0（0） |
| 獨占 | 3 m | 32（31） | 3.10 s（3.20） | 1（2） |
| 帶速接近與接收空間 | 3 m | 26（26） | 3.90 s（3.90） | 0（0） |
| 帶速接近與接收空間，含前車速度跟車 | 3 m | 26（26） | 3.90 s（3.90） | 0（0） |

這批需求下整車清空空間判定增加等待，雖然避免了觀察到的安全截步，通過量仍低於同距離獨占組。本次受檢車身快照及跨步掃掠均未量到重疊。C++ 與純 JS 報告逐位元一致。C++ 回歸 27 項通過，純 JS 26 項通過、跳過一項原生專屬檢查。候選保留為 opt-in，測試沿用前節指令，4.5 m 小客車的已驗證輸出位於 `.junction-env/results/merge-stages-rolling-leader-{cpp,js}/report.json`。第三批重跑同樣無重疊，C++ 與純 JS 逐位元一致；「C++ 27 項／純 JS 26 項」是當時的回歸數。

另外直接計算靜止後車的速度反應。實驗值為 4 m/s² 制動、1 秒時距與 0.1 秒步長。當可用淨距為 0.05 m（加在 1.7 m 靜距之外），前車速度為 0、0.75、2 m/s 時，後車下一步分別為 0.050、0.085、0.240 m/s。距離增至 0.12 m 時，分別為 0.120、0.155、0.240 m/s。這是既有移動前車公式的局部響應。要驗證駕駛察覺前車起步的時機，仍須依逐車隊列釋放軌跡比較，並獨立量測靜止至啟動的反應延遲。

### 安坑加速車道的並行匯入區間

運輸研究所 2019 年安坑南向空拍記錄到進入加速車道後及接近加速車道終點前兩處換道集中。表 4.1-1 的 630 m 指調查的整體加速車道長度。本候選使用既有路網 `ankeng-before-3` 的局部里程 35–380 m，以 185 組弧長對應接至相鄰車道 2。幾何寬距約 3.48–3.54 m，候選未與匯流防護或虛擬偵測線相交。這是小客車從外往內的 345 m 試驗區間，2025 年白虛線兩端及方向仍待核對。未找到空檔的車沿原路到末端。 [運研所圖 3.3-11、3.3-14 與表 4.1-1](https://www.iot.gov.tw/zh_tw/archive/pub/reports/-24352267) · [試驗程式](../research/engine-field-ankeng-buffer.mjs)

4/28 同一份三入口需求下，完整窗口有 20 次區間換道，4 分鐘暖機後有 2 次。目標道前車間距為主要擋下原因，共 4,257 次決策步。兩組隧道流量分別為 41.11／41.00 輛／分鐘，實測為 71.27。增加區間使部分車輛能提前匯入，這組行為設定未提升隧道總通過量。兩組旅次皆守恆，候選的 663 個含換道跨步區間未發現外框重疊。C++ 與純 JS 的評分、車身稽核和事件時間一致。Studio 節錄在 50–110 秒，首次換道於 69.5 秒完成。

```bash
source .junction-env/activate.sh
node research/engine-field-ankeng-buffer.mjs \
  .junction-env/results/ankeng-warmup-holdout/core-4/manifest.json \
  .junction-env/data/ankeng-20250428-warmup \
  --preview studio/runs/ankeng-20250428-buffer.jsonl
```

### A05 原生 SUMO 行穿線試跑

從兩段混合候選的已註冊車道路網和旅次需求建立原生 SUMO 行穿線。車行線在 C 行穿線中心軸各切一次，在共享路口生成原生優先行穿線。行穿線引用路口同一側的車道，兩端有 SUMO 步行區，已用反向行走通過同一條連接。重編後逐一檢查入場車道的形狀、長度及車頭入場里程。兩段共 14 筆實測行人請求均完成。 [匯出與計分程式](../research/engine-field-a05-sumo-crosswalk.py) · [SUMO 行穿線設定](https://sumo.dlr.de/docs/Networks/PlainXML.html#pedestrian-crossings)

| 片段 | 車輛請求 | 原請求速入場／結束 | 安全候入入場／結束 | 安全候入共同逐車配對 | C 區人車共用影格，現地／SUMO 安全候入／混合 | SUMO 安全候入碰撞 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A05-03 | 589 | 119／119 | 589／589 | 577／580 | 18／17／82 | 1 |
| A05-04 | 523 | 93／93 | 523／523 | 451／505 | 9／17／36 | 0 |

固定實測入場速度時，SUMO 大量回報優先路口距離太近，拒絕發車。使用 SUMO 的安全候入後，車輛請求的 ID、發車時刻、路線、位置及行人需求沿用，但 SUMO 採可安全插入的速度。共同車輛進線 MAE 為 A05-03 的 1.54／5.01 秒及 A05-04 的 1.07／4.53 秒（SUMO／混合）。這是可量測進線車輛的局部診斷。因候入速度政策不同、A05-04 配對覆蓋不足，加上 A05-03 在 949.6 s 的右轉路徑記錄一筆車人碰撞，這批試跑維持主驗收未完成。保存逐車配對、SUMO 日誌、車人碰撞及兩方向行人旅次供回查。

```bash
source .junction-env/activate.sh
dir=.junction-env/results
for clip in 03 04; do
  python3 research/engine-field-a05-sumo-crosswalk.py "$dir/a05-$clip-hybrid-candidate-cpp" \
    "$dir/engine-field-a05-$clip-hybrid-candidate.json" "$dir/a05-$clip-native-crossing-rerun" \
    --adaptive-departure
done
```

省略 `--adaptive-departure` 並換用新目錄可重跑原請求速度組。已驗證輸出位於 `.junction-env/results/a05-{03,04}-native-crossing-verified-{fixed,adaptive}/`。

#### A05 主比較的候入政策對齊

兩段沿用同一個混合候選來源套件與受測範圍。混合新增 `--adaptive-departure`，在 SUMO 上游設定 `departSpeed="max"`。SUMO 單跑直接使用該次混合生成的逐車需求，編譯原生行穿線後逐車核對候入設定和入口幾何。相同發車設定仍會因下游路權、可用空間和移交條件而得到不同實際入場時刻及速度。兩模式分別跑完整的 589／523 輛車及 6／8 筆行人需求。兩段混合各完成所有車的交接與回接，沒有量到跨引擎車身重疊。兩段 SUMO 單跑均完成所有旅次，A05-03 仍記錄一筆右轉車與行人碰撞。 [即時混合](../research/engine-field-a05-live.mjs) · [SUMO 單跑](../research/engine-field-a05-sumo-crosswalk.py)

| 片段 | 共同逐車配對／現地與混合配對 | 進線 MAE，SUMO／即時混合 | 混合改善量及 95% 區間 | 人車共用影格，實測／SUMO／混合 |
| --- | ---: | ---: | --- | ---: |
| A05-03 | 577／580 | 1.54／5.25 s | −3.71 s [−5.10, −2.39] | 18／17／82 |
| A05-04 | 451／505 | 1.07／4.27 s | −3.21 s [−4.44, −2.25] | 9／17／38 |

改善量為各自對實測的 MAE 差值，正值表示混合模式更接近觀測。區間在各片內以 2 分鐘連續區塊重抽 10,000 次，固定種子 42。另保存 1 和 3 分鐘區塊。這是有共同進線事件的配對估計，尤其 A05-04 還有 54 筆現地與混合配對車輛在 SUMO 中未量到同一矩形的車心進入。現有數值涵蓋混合用的局部已註冊路網與原生 SUMO 路口轉換，不可單獨歸到一套跟車參數。

共同車輛的混合核心進場比 SUMO 單跑發車平均晚 2.87／2.29 秒。進場後到 C 量測矩形另多花 0.83／0.88 秒。混合核心收到的平均入場速率為 9.42／9.62 m/s，SUMO 單跑實際發車為 3.42／3.27 m/s。混合候入及接管等待因此是可先控制的差異。即使候入規則一致，入口已實現的狀態仍不能直接當作同一邊界。正式驗收尚須計分先前登記的逐時相首車與群車放行門檻，並核對未配對車輛的路徑。

```bash
source .junction-env/activate.sh
dir=.junction-env/results
for clip in 03 04; do
  node research/engine-field-a05-live.mjs "$dir/a05-$clip-hybrid-candidate-source/manifest.json" \
    "$dir/engine-field-a05-registration.json" ".junction-env/data/amit-si-4.3/A05/A05-$clip" \
    "$dir/a05-$clip-matched-safe-rerun" --adaptive-departure > "$dir/a05-$clip-matched-safe-rerun.json"
  python3 research/engine-field-a05-sumo-crosswalk.py "$dir/a05-$clip-matched-safe-rerun" \
    "$dir/a05-$clip-matched-safe-rerun.json" "$dir/a05-$clip-matched-safe-rerun-native"
done
```

已驗證的原生計分位於 `.junction-env/results/a05-{03,04}-matched-safe-scored/`，含逐車入場、進線和碰撞紀錄。 兩段 C++ 與純 JS 的 SUMO 旅次檔、逐步動作、交接收據與逐車配對均逐位元相同。13 項人車時序及交通回歸通過。

#### A05 提案前後的入口等待

新增的 `entry-timing.json` 逐車保存請求、首次 SUMO 發車、交接提案及 Junction 實際入場。首次發車與回接後 SUMO 再入場分開識別。評分與混合交接收據核對時鐘，按與單跑共同的 577／451 輛計分。 [即時記錄](../research/engine-field-a05-live.mjs) · [配對分段計分](../research/engine-field-a05-sumo-crosswalk.py)

| 片段 | SUMO 單跑，請求至發車平均 | 混合 SUMO，請求至發車平均 | 混合，發車至提案平均 | 混合，提案至核心入場平均／P90 |
| --- | ---: | ---: | ---: | ---: |
| A05-03 | 0.85 s | <0.01 s | 0.00 s | 3.72／11.81 s |
| A05-04 | 0.38 s | <0.01 s | 0.00 s | 2.67／7.31 s |

兩段在同一步完成首次 SUMO 發車及交接提案。混合模式多出的時間集中於 Junction 候入。A05-03 的車道 `motor-0:in`／`motor-1:in` 平均等待 7.94／5.64 秒，右轉入口 0.08 秒。A05-04 四條一般車道平均約 2.23–3.72 秒，右轉入口 0.27 秒。各列以可配對的車輛為分母。

以相同原始需求、候入與幾何停用出口回接回饋，提案後平均等待只改變 −0.24／+0.15 秒。A05-03 出現 66 幀跨引擎外框重疊和 75 幀等候回接車的外框重疊，A05-04 出現 3 幀跨引擎外框重疊。原保護組各項均為零。候入延遲不能主要歸到出口回饋，後續定位應聚焦一般車道的固定入口位置占用與入口前車的放行。

建立這批資料時沿用前節指令，將輸出目錄換成 `a05-$clip-entry-stage-cpp`，即可同時取得分段時間。停用回饋組另加 `--no-egress-feedback`，並用不同輸出目錄。保存計分位於 `.junction-env/results/a05-{03,04}-entry-stage-scored/` 及 `a05-{03,04}-entry-stage-no-feedback-scored/`。

#### A05 入口占用與跟車時距

在 A05-01 開發片固定原始請求、入口位置、回接保護與安全候入。只改 Junction 的跟車時距，383 筆車輛都完成入場及回接。

| 跟車時距 | 提案至入場平均 | 車心進線 MAE（秒） | 人車共用影格 |
| --- | ---: | ---: | ---: |
| 0.8 s | 0.561 s | 1.750 | 22 |
| 1.0 s | 0.525 s | 1.710 | 22 |
| 1.2 s | 0.504 s | 1.682 | 22 |
| 1.4 s | 0.510 s | 1.688 | 22 |

縮短時距未改善此處候入，維持 1.2 秒。另直接觀測 A05-03、04 每一步被拒絕入場的各道隊列首車。A05-03 共 7,137 次、A05-04 共 5,356 次，皆為請求位置附近已有車身或靜距空間不足。沒有觀測到封道、匯流防護或獨立路徑衝突直接拒絕入場。首車以下的排隊不重複計入。停在入口前方的車仍可能受下游讓行或跟車限制，因此記錄指出的是直接擋下入場的條件。

觀測器在核心回報阻擋時只讀取原因、時鐘及車道。兩段加入觀測器後，原候選的逐步動作及逐車進線完全一致。主比較沿用上一節的混合指令，在輸出報告的 `transfer.blocked_head_admission_steps` 讀取。開發組與原候選計分分別存於 `.junction-env/results/engine-field-a05-01-core-headway-*.json` 和 `engine-field-a05-{03,04}-core-queue-audit-cpp.json`。 [核心入場檢查](../research/corridor-world.mjs) · [A05 逐步記錄](../research/engine-field-a05-live.mjs)

#### A05 以步末車身判定候入

既有車輛移動時仍以整步掃掠範圍防止車身交疊。車輛完成移動後，候選用步末車身重算入口空間，保留道路事故車、物理回接車、障礙物、衝突區與煞停檢查。新車入場位置固定。單車隊回歸中，後車可在前車車尾清空的當步入場，兩車車心維持至少 6.2 m。另一項回歸在局部占道時讓受困車留在入口前，跟隨者維持待入。 `--endpoint-admission` 只用於固定車道內行駛的場景。

A05-01、03、04 各片使用原試驗的旅次、行人、入口及安全候入。383／589／523 輛均完成移交與回接。受檢行穿線的車身、跨引擎車身及待回接車外框均無重疊。三片 C++ 與純 JS 的逐步動作、移交、逐車配對、候入時間和 SUMO 旅次檔逐位元一致。C++ 回歸 75 項通過，純 JS 56 項通過，19 項原生專屬測試跳過。

| 片段 | 提案到核心入場均值，原混合 → 候選（全部車輛） | 車心進線 MAE，SUMO 單跑／原混合／候選混合／候選 Junction 單跑 | 候選對原混合改善及 95% 區間 | C 區共用影格，現地／SUMO／原混合／候選混合 |
| --- | --- | --- | --- | --- |
| A05-03（577 輛共同配對） | 3.67 → 2.29 s | 1.54／5.25／3.60／3.42 s | +1.65 s [1.01, 2.22] | 18／17／82／72 |
| A05-04（451 輛共同配對） | 2.35 → 1.08 s | 1.07／4.27／2.43／2.78 s | +1.84 s [1.21, 2.60] | 9／17／38／28 |

A05-01 開發片候入均值由 0.504 降至 0.262 秒，380 輛現地配對的混合進線 MAE 由 1.682 降至 1.275 秒，共用影格均為 22。A05-03、04 對 SUMO 單跑的混合改善量依序為 −2.06 s [−2.93, −1.29] 與 −1.36 s [−1.89, −0.93]。兩種改善量都依各片有效觀測時鐘用 2 分鐘連續區塊重抽 10,000 次。C 區共同占用比例以 13,353／11,790 影格為分母，候選與現地的絕對差為 0.40／0.16 個百分點。A05-03 的 SUMO 單跑仍有一筆車人碰撞。

這批 A05 邊界需求來自停止線下游，號誌時相另存供交叉核對。可評估已通過號誌控制後的車心進線與共用影格。首車停等起步、放行時距、隊尾門檻需以停止線上游需求及可見隊列另行計分。這三片屬開發資料，候選維持選用設定。

```bash
source .junction-env/activate.sh
dir=.junction-env/results
for clip in 03 04; do
  for mode in swept endpoint; do
    flags=(--adaptive-departure)
    if [ "$mode" = endpoint ]; then flags+=(--endpoint-admission); fi
    prefix="$dir/a05-$clip-$mode-rerun"
    node research/engine-field-a05-live.mjs "$dir/a05-$clip-hybrid-candidate-source/manifest.json" \
      "$dir/engine-field-a05-registration.json" ".junction-env/data/amit-si-4.3/A05/A05-$clip" \
      "$prefix" "${flags[@]}" > "$prefix.json"
    score_flags=()
    if [ "$mode" = endpoint ]; then score_flags+=(--hybrid-reference "$dir/a05-$clip-swept-rerun-scored"); fi
    python3 research/engine-field-a05-sumo-crosswalk.py "$prefix" "$prefix.json" "$prefix-scored" "${score_flags[@]}"
  done
done
```

A05-01 重跑使用 `a05-01-core-queue-source/manifest.json`，C++ 和純 JS 的完整報告已存於 `.junction-env/results/engine-field-a05-{01,03,04}-endpoint-admission-{verified,js}.json`。相同需求的參照配對及區間存於 `.junction-env/results/a05-{03,04}-endpoint-admission-reference/`。 [候入核心](../research/corridor-world.mjs) · [個別與配對計分](../research/engine-field-a05-sumo-crosswalk.py)

#### A05 的 SUMO 原生行穿線中心線修正

重查原先少配對的 3／54 輛，全部來自外側機車道。車輛在 SUMO 都有軌跡。原版在切分後用單車道道路形狀編譯，預設靠右的橫向配置令 1 m 機車道的中心線偏移 0.50 m。這批漏配車輛的車心最接近原量測矩形時，仍在外緣外約 0.021–0.033 m。

修正後明示每一段的車道中心線。先由 SUMO 切出正常車道與路口內部連接的交界，再把交界間的實測曲線寫入內部連接。重編後逐條核對正常車道、曲線和兩端連續性。兩條路徑雙向投影的頂點距離及總長差均小於 2 µm。這是數值編譯檢查。現地配準精度沿用原量測報告。車輛和行人需求、SUMO 候入設定、Junction 執行結果及計分矩形沿用原組。 [編譯方式](https://sumo.dlr.de/docs/Networks/PlainXML.html) · [執行程式](../research/engine-field-a05-sumo-crosswalk.py)

| 片段 | 共同配對，原 → 修正 | 進線 MAE，SUMO／原混合／步末候入混合 | 人車共用影格，現地／SUMO／步末候入混合 | SUMO 車人碰撞 |
| --- | ---: | ---: | ---: | ---: |
| A05-03 | 577 → 580 | 1.62／5.26／3.60 s | 18／29／72 | 1 |
| A05-04 | 451 → 505 | 1.11／3.93／2.23 s | 9／65／28 | 0 |

完整共同配對中，相較原混合，步末候入讓 A05-03 與 A05-04 的進線 MAE 分別減少 1.66、1.70 秒。以 2 分鐘配對區塊重抽的 95% 區間為改善 1.03–2.22、1.13–2.36 秒。相較 SUMO 單跑，候選混合的進線 MAE 仍多 1.98、1.12 秒，區間為增加 1.20–2.88、0.74–1.57 秒。A05-04 的共同占用結果同時反轉。修正後 SUMO 為 65 幀，與現地相差 56 幀，步末候入混合與現地相差 19 幀。A05-03 仍在 949.6 秒記錄右轉車與行人碰撞，兩段維持開發片。停止線上游的首車起步、放行時距及隊尾仍需另行驗收。

```bash
source .junction-env/activate.sh
dir=.junction-env/results
for clip in 03 04; do
  swept="$dir/a05-$clip-swept-matched-geometry-rerun"
  python3 research/engine-field-a05-sumo-crosswalk.py "$dir/a05-$clip-entry-stage-cpp" \
    "$dir/engine-field-a05-$clip-entry-stage-cpp.json" "$swept"
  python3 research/engine-field-a05-sumo-crosswalk.py "$dir/a05-$clip-endpoint-admission-verified" \
    "$dir/engine-field-a05-$clip-endpoint-admission-verified.json" "$dir/a05-$clip-endpoint-matched-geometry-rerun" \
    --hybrid-reference "$swept"
done
```

結果保存在 `.junction-env/results/a05-{03,04}-swept-matched-geometry-scored/` 和 `.junction-env/results/a05-{03,04}-endpoint-matched-geometry-reference/`，含逐車配對、編譯路網、碰撞與實測比較。3 項幾何檢查及 19 項時序和交通回歸通過。

#### A05 逐影格拆解車輛與行人時序

沿用修正中心線後的原生 SUMO 與步末候入混合模型。以兩段共 13,353／11,790 個原始錄影有效影格、相同矩形及車心定義，交換車輛或行人的占用時序。另記錄正確重現、額外、漏計的共用影格。兩組交換只用於計分。Junction C++ 用原交接動作重播，逐步雜湊及原始評分均吻合。配對納入 A05-03 的 6 位和 A05-04 的 8 位有完整進線請求的行人。

| 片段、模式 | 現地共用 | 只換行人 | 只換車輛 | 完整模擬共用 | 完整模擬重現的現地影格 |
| --- | ---: | ---: | ---: | ---: | ---: |
| A05-03，混合 | 18 | 27 | 63 | 72 | 5 |
| A05-03，SUMO | 18 | 33 | 12 | 29 | 0 |
| A05-04，混合 | 9 | 14 | 37 | 28 | 0 |
| A05-04，SUMO | 9 | 17 | 52 | 65 | 4 |

A05-03 的混合模式用現地行人、只換車輛時，`CI→AO` 直行有 44 幀共同占用，現地為零。完整混合的該動線占 54 幀，`DI→CO` 右轉為 17 幀，現地右轉為 18 幀。A05-04 混合模式的 28 幀均來自右轉，SUMO 右轉有 61 幀，另有 4 幀 `CI→AO`。同一影格若有多條動線可能重複計數。混合模式在 A05-04 的總數更接近現地，但 28 幀均出現在現地沒有共用的時刻。A05-03 的 SUMO 共用總數較接近現地，也沒有重現任何同時刻的共用影格。

行人首次進入矩形的 MAE 為混合 0.67／0.34 秒及 SUMO 0.25／0.11 秒。A05-03 的其中一位行人，在 SUMO 中占用由實測 6.41 秒增加至 12.81 秒，其模擬有 25 幀共用，實測有 11 幀，亦是 SUMO 記錄的碰撞涉及者。車輛時序是混合模式的主要排查方向。SUMO 在這兩段同時有右轉時序及部分行人停留偏長。共用影格只代表同時落在同一矩形，物理接觸另以原報告的碰撞或外廓重疊衡量。這兩段與 14 位行人只支援片段內的診斷。

```bash
source .junction-env/activate.sh
dir=.junction-env/results
for clip in 03 04; do
  live="$dir/a05-$clip-endpoint-admission-verified"
  report="$dir/engine-field-a05-$clip-endpoint-admission-verified.json"
  trace="$dir/a05-$clip-endpoint-occupancy-rerun.json"
  node research/engine-field-a05-occupancy.mjs "$dir/a05-$clip-hybrid-candidate-source/manifest.json" \
    ".junction-env/data/amit-si-4.3/A05/A05-$clip" "$live" "$report" > "$trace"
  python3 research/engine-field-a05-sumo-crosswalk.py "$live" "$report" \
    "$dir/a05-$clip-endpoint-occupancy-rerun" --occupancy-trace "$trace" \
    --hybrid-reference "$dir/a05-$clip-swept-matched-geometry-scored"
done
```

結果位於 `.junction-env/results/a05-{03,04}-endpoint-occupancy-movements/`，逐影格來源另存於 `a05-{03,04}-endpoint-occupancy-by-movement.json`。原有逐車配對與其他評分保持一致。23 項相關回歸通過。 [逐影格與動線擷取](../research/engine-field-a05-occupancy.mjs) · [共用評分](../research/engine-field-a05-sumo-crosswalk.py)

#### A05 按動線調整讓行距離

使用修正中心線後的 SUMO 單跑及步末候入雙向混合。在 A05-03、04 個別改動 `CI→AO` 一側三條模型直行或機車通道的行人接近距離（3 → 6 m）、`DI→CO` 的右轉距離（0 → 3 m），以及同時改兩項。距離沿行人路徑從衝突帶開始量。已進入的車仍按原規則清空。兩片皆保留相同的逐車、逐人、路網中心線及 SUMO 參考。六次 C++ 即時混合全部完成移交及回接，收據與 C++ 動作重播一致，受檢行穿線、跨引擎及待接回車未見車身重疊。

A05-03 的直行 6 m 組仍有 54 幀 `CI→AO` 共用，車輛進線 MAE 維持 3.598 秒。右轉 3 m 與兩項同時改動時，共用影格由 72 降至 65，減少的 7 幀都來自右轉。與現地同一時刻的共用反由 5 幀降至 0，車輛進線 MAE 由 3.598 升至 3.606 秒，按 2 分鐘區塊重抽的 95% 改善區間為 −0.032 至 0 秒。A05-04 三個候選的共用影格與進線時刻均與原混合相同。各候選隊首的候入受阻步數維持 5,194／2,994。這六組結果支持繼續研究車輛何時取得路權與車道內流動，調整行人接近距離本身尚未改善實測時序。

重跑沿用步末候入命令。直行組在命令加三次 `--yield-approach`，分別給 `motor-0:cross=6`、`motor-1:cross=6`、`motor-1-rider:cross=6`。右轉組用 `--yield-approach right-turn:cross=3`。評分參照 `a05-{03,04}-endpoint-matched-geometry-reference`，輸出在 `.junction-env/results/a05-{03,04}-yield-{ci6,turn3,both}*/`。 [即時試驗程式](../research/engine-field-a05-live.mjs)

## 交通算法研究

### 受控領車的低速跟車

使用兩輛車同時靜止的共同初態，以及一條平坦單車道。先延遲領車 0.4 s，再按指定曲線移動。初始車距在各車種的既有靜止間距之外加 0、0.15、0.60 或 1.50 m，領車加速度取 0.6 或 2.4 m/s²。另試領車加速後停住再起步，以及兩種汽機車前後排列。12 組各跑 50、100、200 ms 步長。逐步驗證領車速度、車頭位置和後車初態相同。後車起步同時記錄 0.05 m/s 的初動、0.20 m/s 的可辨識移動與 1.0 m/s 的加速指標。此處的延遲為後車達 0.20 m/s 減去領車達 0.05 m/s 的時刻，負值代表領車移動前後車已利用原有空間微移。

Junction 的原靜態前車限制把可用空間換算成可煞停速度。`leader-braking-v1` 另計入前車預估煞停可行進的距離，再從空間預算扣掉跟車時距所需距離。比較固定 1.0 s 與 0.6 s。研究候選在兩種時距上各加一個低速加速度上限。令可見開口為超出靜止間距的正距離，加上正相對速度乘 0.5 s，低速加速度先乘 `開口 / (開口 + 0.6 m)`，後車速度從 0 到 3 m/s 時逐漸恢復原加速度。透過既有同步速度上限執行，仍受正常的煞停與碰撞約束。這組係數用於敏感度實驗。SUMO 比較採 Krauss 的 1.0／0.6 s 與 IDM 的 1.0 s，統一各車種的物理長度、靜距、加速、煞車、限速與模擬步長，關閉隨機速度擾動。 [Junction 跟車上限](../native/core/longitudinal.cpp) · [SUMO 車距與決策頻率](https://sumo.dlr.de/docs/Car-Following-Models/index.html) · [IDM 方程](https://traffic-simulation.de/info/info_IDM.html)

| 100 ms 步長 | 靜態限制 | 領車煞停，1.0 s | 領車煞停，0.6 s | 1.0 s 加低速加速上限 | SUMO IDM，1.0 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| 初始僅靜距，慢領車，後車達 0.20 m/s 的延遲 | 0.40 s | 0.90 s | 0.70 s | 0.90 s | 1.10 s |
| 初始僅靜距，快領車，同一延遲 | 0.20 s | 0.40 s | 0.30 s | 0.40 s | 0.60 s |
| 多 0.60 m，慢領車，領車移動前後車位移 | 0.240 m | 0.171 m | 0.215 m | 0.123 m | 0.090 m |
| 多 0.60 m，領車起步後停住，後車峰值減速 | 3.10 m/s² | 0.71 m/s² | 1.27 m/s² | 0.73 m/s² | 0.59 m/s² |

相同時距下，Junction 領車煞停版與 SUMO Krauss 的後車速度曲線在三種步長的 RMSE 為 0.00024–0.00033 m/s。共 288 組執行，領車路徑的最大位置差在浮點捨入範圍內，未觀察到車距低於靜止間距、Junction 安全截步、SUMO 碰撞或傳送。重開程序各重跑一次 100 ms，報告及速度和位置時序逐位元一致。

緊貼靜止間距時，低速加速度上限幾乎不影響何時起步，安全車距的速度限制在起步時主導。縮短時距會讓後車更早移動，領車反悔停住時的峰值減速也更大。保留 1.0 s 且加低速限制，主要降低有多餘空間時的微移。後續用多車隊觀察這些單車差異如何往車隊尾端傳播，並測試帶有狀態的起步意願模型。這些是合成的低速直行跟車結果，側向匯入、感知與反應延遲仍需各自受控驗證。 [三組曲線](../.junction-env/results/traffic-following-factorial-100ms/following-response.png)

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-following-benchmark.mjs ".junction-env/results/traffic-following-rerun-${ms}ms" --step-ms "$ms"
done
```

每組目錄保存 `report.json`、`traces.json`、SUMO 路網及需求。 [受控試驗程式](../research/traffic-following-benchmark.mjs)

### 十車隊列的起步與減速波

擴充至十輛車，測試緊密與有間隙的隊列、慢與快起步、汽機車交錯、領車起步後反悔，以及巡行後減速至 1 m/s 或完全停車。每組固定領車軌跡，後車各自按模型反應。Junction C++ 與 SUMO 初始化全部車輛至相同車頭里程和零速，逐步校對領車。放行線設在原領車車頭前 2 m，用鄰近影格插值計算每車越線時間。起步門檻沿用 0.20 m/s。巡行試驗在 24 s 開始減速，完全停車組在 30 s 恢復加速，記錄車速首次比擾動前低 0.30 m/s 的反應時刻。

候選在前節的低速加速限制上加入起步狀態。停車的後車看到前車至少 0.15 m/s，持續 0.20 s 後才開始加速。若原有空間超過本車靜止間距 1.25 m，可先微移。車已移動時保持正在行駛的狀態。停下且前車的移動訊號消失時，再回到等候狀態。首次看到前車達門檻時記下時刻，後續按實際經過時間比較。如此在 200 ms 步長也會等完整 0.20 s。候選透過既有速度上限接受原本的安全煞停約束。

| 100 ms 步長 | 1.0 秒跟車 | 1.0 秒加起步狀態 | 0.6 秒跟車 | 0.6 秒加起步狀態 |
| --- | ---: | ---: | ---: | ---: |
| 緊密慢起步，隊尾延遲 | 6.60 s | 6.50 s | 4.40 s | 4.40 s |
| 緊密慢起步，放行時距中位數 | 2.29 s | 2.29 s | 1.88 s | 1.88 s |
| 各車多留 0.60 m，領車移動前先動的後車 | 9 | 0 | 9 | 0 |
| 各車多留 0.60 m，最後一車通過 | 24.96 s | 24.96 s | 21.45 s | 21.45 s |
| 巡行後領車完全停車，降至 0.20 m/s 以下的後車 | 2 | 2 | 5 | 6 |
| 巡行後領車完全停車，隊尾最低車速 | 2.15 m/s | 2.15 m/s | 0.85 m/s | 0.65 m/s |

有間隙的隊列可以消除提前微移，同一跟車時距下，最後一車越線時間只差約 1 ms。這組的候選隊尾起步延遲在 50、100、200 ms 步長依序為 3.15、3.40、3.80 s，顯示判斷起步的採樣仍需處理步長敏感度。收緊跟車時距使緊密隊列提早約 3.52 s 通過，同時也放大了完全停車波。100 ms 案例中，完全停車造成的隊尾減速反應從 3.9 s 提早至 2.1 s。領車只降至 1 m/s 時，各模型都沒有後車降到 0.20 m/s 以下。

8 種輸入、10 種模型與 3 種步長共 240 組執行，全部十車通過放行線。Junction 各組未量到低於靜止間距或安全截步，SUMO 無碰撞或傳送。SUMO IDM 在 50／100 ms 的完全停車組，最小間距低於設定約 4.0／0.8 mm。此處的下限檢查是車頭至前車尾的物理距離與設定間距之差。100 ms 的報告與逐步軌跡獨立重跑逐位元相同，53 項回歸通過。起步狀態目前留在試驗程式。 [起步與減速波圖](../.junction-env/results/traffic-following-platoon-reaction-100ms/platoon-speed-waves.png)

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-following-benchmark.mjs ".junction-env/results/traffic-following-platoon-rerun-${ms}ms" --platoon --step-ms "$ms"
done
```

逐車初動、越線、最小間距、減速反應及軌跡存於 `.junction-env/results/traffic-following-platoon-reaction-{50,100,200}ms/`。 [受控試驗程式](../research/traffic-following-benchmark.mjs)

### 核心的低速開口加速

`closed_loop.leader_opening_acceleration` 現在可以把低速開口加速套用到一般核心場景。需要 `following: "leader-braking-v1"`。設定 `full_acceleration_speed_mps`、`gap_scale_m`、`opening_preview_s`、`lookahead_m`。加速幅度取決於超出靜止間距的車距，以及前車是否正在拉開距離。達到恢復速度後使用完整的加速能力。一般車道依一個時間步開始時的占用及速度計算，同一份判斷用於 C++ 批次與一般推進。側移、停靠區和故障操作由相應規則控制。煞停、路權、路面抓地和外部速度上限繼續施加原有約束。此選項預設關閉。 [核心設定](../research/corridor-leader-braking.mjs) · [推進整合](../research/corridor-world.mjs)

使用 3 m/s、0.6 m、0.5 s、20 m 跑八種十車隊列，含零速隊列、汽機車交錯、起步後反悔和中途停走。50、100、200 ms 共 288 次模型執行。核心候選 48 次都讓十車越線，未觀察到安全截步或低於靜止間距。相對此前的外部限速試驗，逐車位置和速度最大差皆低於 3×10⁻¹⁴（m、m/s）。100 ms 報告和軌跡獨立重跑完全一致。

| 100 ms 合成情境 | Junction 固定 1.0 s | 核心開口加速 1.0 s | 核心開口加速 0.6 s | SUMO Krauss 1.0 s | SUMO IDM 1.0 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| 多留 0.60 m 的隊列，前車動前第二車微移（m） | 0.171 | 0.123 | 0.123 | 0.170 | 0.090 |
| 同一隊列最後一車越線（s） | 24.964 | 24.964 | 21.446 | 24.966 | 25.493 |
| 巡行後領車停車，降至 0.20 m/s 以下的後車數 | 2 | 2 | 5 | 2 | 4 |

固定 1.0 s 時，開口加速主要降低前車靜止時的微移，隊列排放時間幾乎相同。0.6 s 讓隊列更快排空，也讓更多後車在停走波中降至 0.20 m/s 以下。更精細的起步意願和反應延遲屬後續算法比較。此節數值適用於受控合成車隊。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-following-benchmark.mjs ".junction-env/results/traffic-following-core-opening-rerun-${ms}ms" --core-opening --platoon --step-ms "$ms"
done
```

逐車報告與軌跡存於 `.junction-env/results/traffic-following-core-opening-{50,100,200}ms/`。 [合成比較程式](../research/traffic-following-benchmark.mjs)

### 車速相關跟車時距

沿用十車試驗，把跟車時距從低速的 0.6 s 平順過渡到巡行的 1.0 s。比較在 1.5、3、5、8、10 m/s 恢復完整時距的五種曲線。起步訊號與自願加速上限沿用前節，獨立比較其作用。這次的車速曲線屬 Junction 領車煞停模型的候選設定。隨情境改變車距的研究亦用於分析車流容量。 [Kesting 等人的時距與容量研究](https://doi.org/10.1098/RSTA.2010.0084)

選用 `closed_loop.leader_low_speed_headway` 時，用 `headway_s` 表示零速時距，以 `full_headway_speed_mps` 表示恢復 `leader_headway_s` 的速度。曲線為 `T(v)=T_low + (T_cruise - T_low) × (3x² - 2x³)`，其中 `x=min(1,v/v_full)`。C++ 批次與一般路徑共同用當步車速計算此參數，再使用原有的車距查詢、煞停求解和硬體限幅。最短時距必須至少等於一個步長。明設的駕駛個別時距依既有優先順序採用。

| 100 ms 步長 | 緊密隊列尾車開始移動延遲 | 緊密隊列尾車越線 | 領車完全停住時低於 0.20 m/s 的後車 | 隊尾最低速度 |
| --- | ---: | ---: | ---: | ---: |
| 固定 1.0 s | 6.60 s | 24.96 s | 2 | 2.15 m/s |
| 1.5 m/s 恢復 1.0 s | 5.00 s | 24.96 s | 2 | 2.17 m/s |
| 3 m/s 恢復 1.0 s | 4.60 s | 24.95 s | 2 | 2.33 m/s |
| 5 m/s 恢復 1.0 s | 4.50 s | 24.87 s | 2 | 2.49 m/s |
| 8 m/s 恢復 1.0 s | 4.50 s | 23.66 s | 3 | 2.03 m/s |
| 10 m/s 恢復 1.0 s | 4.50 s | 23.08 s | 3 | 1.69 m/s |
| 固定 0.6 s | 4.40 s | 21.45 s | 5 | 0.85 m/s |

5 m/s 恢復組的緊密隊列，後車越線速度中位數為 4.43 m/s，已接近巡行時距。等速領車與後車的煞停距離相近時，車頭至車頭的平衡時距約為 `T + (車長 + 靜距) / 速度`。這解釋了隊尾早 2.10 s 移動，整隊卻只早約 0.09 s 越線。10 m/s 恢復組，在本試驗的 5 m/s 巡行速度仍用 0.8 s 時距，回收固定短時距通過時間改善的約 54%。該組同時有較低的隊尾速度，完全停車波比固定 1.0 s 強。另一個早期反悔場景中，5 m/s 恢復組的後車峰值減速為 1.36 m/s²，固定 1.0 s 為 0.59 m/s²。

三種步長共 360 次執行，含 120 次速度相關候選。候選未量到車距低於靜距或安全截步，全部車輛通過放行線。固定時距、起步訊號和 SUMO 合計 240 條原有軌跡逐條核對一致。100 ms 候選報告及軌跡可獨立重跑到逐位元一致。速度相關候選維持選用。起步期間和巡行受擾可能出現相同車速，後續要另外測試相對速度、領車減速觀測和排隊狀態能否區分這兩種情境。 [放行與停車波比較圖](../.junction-env/results/traffic-following-adaptive-final-100ms/headway-tradeoff.png)

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-following-benchmark.mjs ".junction-env/results/traffic-following-adaptive-rerun-${ms}ms" \
    --platoon --adaptive-headway --step-ms "$ms"
done
```

已驗證輸出位於 `.junction-env/results/traffic-following-adaptive-final-{50,100,200}ms/`。 [時距曲線](../research/corridor-leader-braking.mjs) · [受控試驗](../research/traffic-following-benchmark.mjs)

### 以相對速度與前車減速調整時距

沿用十車試驗，另加第 8 秒的領車停車脈衝，檢查車隊仍在放行時的反應。降到 0.20 m/s 以下的計數只包含擾動開始時已達該速度的後車。基準採固定 0.6 s 時距。只看相對速度的候選，在後車追近時把時距由 0.6 s 平順提高，追近達 1 m/s 時用 1.0 s。另一組以最近兩次前車速度估計減速，外推 0.5 s 後的前車速度，用於判斷追近程度。前車未減速時沿用觀測速度。新的時距只用來產生附加速度上限，原生核心仍採實際車身、間距與安全煞停。另試把附加上限自身要求的減速限制在 0.6、1.2、1.8 m/s²。核心可依車輛制動能力與安全條件再降低車速。前車加速度預測受到既有跟車研究啟發，本文試驗採自己的時距曲線。 [Kesting 等人的常加速度預估](https://doi.org/10.1098/RSTA.2010.0084) · [反應時間與預估](https://mtreiber.de/publications/timedelay_TRR07_final.pdf)

| 100 ms，直接觀測 | 緊密慢起步，最後一車越線 | 巡行時領車完全停住，低於 0.20 m/s 的後車 | 同一停車脈衝的隊尾最低車速 | 同組後車峰值減速 |
| --- | ---: | ---: | ---: | ---: |
| 固定 1.0 s | 24.96 s | 2 | 2.15 m/s | 1.97 m/s² |
| 固定 0.6 s | 21.45 s | 5 | 0.85 m/s | 2.41 m/s² |
| 相對速度調整時距 | 21.45 s | 3 | 1.53 m/s | 4.00 m/s² |
| 加前車減速預估 | 21.45 s | 2 | 1.83 m/s | 4.00 m/s² |
| 前車減速預估加 1.2 m/s² 限制 | 21.45 s | 3 | 1.53 m/s | 2.41 m/s² |
| 再以 0.4 s 估計前車減速 | 21.45 s | 3 | 1.67 m/s | 2.41 m/s² |

1.2 m/s² 限制組在第 8 秒出現停車擾動時，比固定 0.6 s 晚約 0.02 s 排空，降到近乎靜止的後車從 2 輛降至 1 輛。對巡行時只減到 1 m/s 的溫和擾動，該組在 100 ms 的隊尾最低車速由 3.83 降到 3.08 m/s。完全停車的波動減少，輕微降速的波動仍可能放大。1.8 m/s² 限制組在 50 ms 對完全停車的抑制較多，在較粗步長及受擾觀測下會付出較大的放行代價。

另在附加控制器的前車速度觀測加入幅度 0.05 m/s、頻率 2 Hz 的決定性擾動。車距及核心實際速度保持原本的觀測。緊密慢起步相對固定 0.6 s 的尾車額外延遲，使用逐步差分為 0.14／0.09／0.18 s，以 0.4 s 作差為 0.01／0.03／0.04 s（50／100／200 ms）。100 ms 下，0.4 s 觀測窗的完全停車組仍只有 3 輛降到近乎靜止，隊尾最低 1.62 m/s。受擾領車速度只是單一合成誤差，尚需研究觀測延遲、速度偏差與前車辨識改變。

9 種輸入、21 種模型、3 種步長、2 種觀測條件共 1,134 次執行。新增 Junction 候選在受檢組未量到低於靜距或觸發安全截步，全部十車越線。原有模型的 360 條逐步軌跡在兩種觀測重跑中一致。100 ms 受擾報告和軌跡獨立重跑逐位元一致。87 項回歸通過。這次候選保留在試驗程式。在匯流研究可另外檢查「後車看到相對速度後是否維持空檔」的作用。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-following-benchmark.mjs ".junction-env/results/traffic-following-brake-rerun-${ms}ms" \
    --platoon --closing-headway --adaptive-headway --step-ms "$ms" --brake-observation-noise
done
```

選新目錄並省略 `--brake-observation-noise` 可重跑直接觀測組。已驗證輸出位於 `.junction-env/results/traffic-following-brake-observation-{exact,noisy}-{50,100,200}ms/`。 [受控試驗](../research/traffic-following-benchmark.mjs)

### 並行匯流的前後車空檔與讓行

先比較三車，不加入新的現地參數。直線主線旁設 185 m 可換道區，之後保留兩道收束至單一出口的末端。匝道車以 10 m/s 請求進場。主線前車的請求速度為 6、10、14 m/s，後車為 7、10、13 m/s，匝道車與其前後車的初始車身空間各取 8、16、28 m，共 81 組。每組的各算法都核對三車實際進場位置與速度一致。100 ms 的最窄組中，有 3 組後車的 13 m/s 請求受安全候入降為約 11.80–12.07 m/s，報告保留實際狀態。三車行程都持續至通過同一出口。

第一組按車輛對停止物體的煞停距離判斷。第二組按前後車的相對煞停計算最大追近距離。第三組將相對煞停與完整換道期間的雙道清空結合。其餘三組以第二組為基礎，匝道車因主線後車而等候時，才讓該後車最多以 0.9 m/s² 減速 3 s。讓速組可再預估匝道車是否在收束前追上主線慢車，以及剩餘讓行時間能否產生符合核心相對煞停門檻的後方空間。預估假設匝道車維持當前速度，只決定是否嘗試讓行。實際換道仍經過原有前後間距、路權、占用與進度檢查。MOBIL 亦以目標道後車須承擔的減速作為換道安全條件，本試驗沿用 Junction 的相對煞停方法。 [MOBIL 原始論文](https://doi.org/10.3141/1999-10) · [核心間距算法](../research/corridor-lane-change.mjs)

| 100 ms 步長，81 組 | 完成並行匯入 | 走末端匯入 | 匝道車最大額外用時 | 主線後車最大額外用時 |
| --- | ---: | ---: | ---: | ---: |
| 絕對煞停與雙道進度 | 19 | 62 | 0.10 s | 3.70 s |
| 相對煞停與雙道進度 | 45 | 36 | 基準 | 基準 |
| 相對煞停與完整換道清空 | 46 | 35 | 0.10 s | 0.00 s |
| 相對煞停加後車讓速 | 51 | 30 | 15.10 s | 7.70 s |
| 讓速加前方慢車預估 | 50 | 31 | 0.10 s | 7.70 s |
| 讓速加前方及後方可達性預估 | 50 | 31 | 0.00 s | 0.00 s |

用相對煞停後，第一個被目標道前車阻擋的組數由 54 降為 27，過程中遇到後車阻擋的仍有 36 組。每次只記錄核心首次阻擋或阻擋原因改變，這些數字以組數計。完整清空在 50／100 ms 有 46 組成功，在 200 ms 有 37 組。其餘五種算法的成功組數跨步長一致。

只讓速時，有一組匝道車因匯入後跟在 6 m/s 的主線前車後方，出場慢 15.1 s。前方預估保留其末端匯入路徑。另外兩組主線後車讓速滿 3 s 仍無法形成空檔，出場慢 7.3／7.7 s。加入後方可達性估計後，兩組都維持原先的通過順序。最終候選將讓行集中在 5 組，五組都完成並行匯入。相對基準，100 ms 下這五組主線後車出口時刻完全相同，匝道車最多早 0.10 s。50、200 ms 同樣保留五組額外並行匯入。這證明此候選能改變在何處匯入，出口仍受收束與放行順序約束。

六種算法、81 組需求、三種步長共 1,458 次 Junction C++ 執行，每組三車全部抵達。受檢快照與換道掃掠均未量到重疊，100 ms 報告可重跑至逐位元一致。候選在 100 ms 的全矩陣仍記錄 21 次既有核心安全截步，與只讓速組相同，低於相對煞停基準的 25 次。115 項相關回歸通過。讓行算法暫留於研究程式，這輪比較只涵蓋可重現的三車並行區與收束，安坑全路廊流量仍待驗收。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-merge-gap-benchmark.mjs ".junction-env/results/traffic-merge-gap-rerun-${ms}ms" --step-ms "$ms"
done
```

已驗證輸出位於 `.junction-env/results/traffic-merge-gap-reachable-{50,100,200}ms/`，包含起始實際狀態、阻擋理由、換道與匯入事件、各車出場時刻。 [並行區受控試驗](../research/traffic-merge-gap-benchmark.mjs)

### 連續車流下的匯流放行與下游容量

沿用 185 m 可換道區及雙道收束，末端 60 m 後再設下游限速。用三組主線及匝道需求（650＋250、1,050＋450、1,450＋700 輛／小時）交叉三種下游限速（12、1.5、0.8 m/s）。同一組內兩引擎共用出發時刻、入口位置、車身尺寸、幾何及 100 ms 步長，觀測第 60 至 200 秒的出口車頭通過量。SUMO 使用原生拉鍊匯入及固定入口車道。虛線換道的影響由 Junction 內部成對比較。 [受控試驗](../research/traffic-merge-capacity-benchmark.mjs) · [SUMO 路網與節點](https://sumo.dlr.de/docs/Networks/PlainXML.html)

| 中需求，出口流量（輛／小時） | 12 m/s | 1.5 m/s | 0.8 m/s |
| --- | ---: | ---: | ---: |
| Junction 互斥放行，入口 45 m／出口 9 m | 489 | 463 | 283 |
| Junction 互斥放行，入口 45 m／出口 2.75 m | 540 | 489 | 283 |
| Junction 互斥放行，入口 25 m／出口 2.75 m | 669 | 643 | 283 |
| Junction 預測拉鍊，入口 25 m／出口 2.75 m | 643 | 566 | 283 |
| SUMO 原生拉鍊 | 1,491 | 669 | 283 |

下游維持 12 m/s 時，三種需求下 Junction 互斥版本均為 489、540、669 輛／小時。SUMO 隨需求量由 900 增至 1,491 和 2,160 輛／小時。合成幾何上，2.75 m 是同時通過兩項車身幾何檢查的第一個 0.25 m 網格值，25 m 是通過入口車身檢查的第一個 1 m 網格值。維持同一套互斥放行、出口 2.75 m 與下游 12 m/s，縮短入口後，車輛自進入保護區至越過收束線的經驗中位數從 6.10 降為 4.41 秒。前車車尾離開出口保護距離到後車進入保護區的經驗中位數從 0.20 降為 0.16 秒。因此本組主要的時間差來自保護區內仍只能依序通過。下游限速為 0.8 m/s 時，各版 Junction 收束流量仍有差異，出口都只通過 11 輛。此時出口受下游容量限制。一次觀測多一輛約相當於 25.7 輛／小時。

開放虛線後，自由下游的低需求組有 3 至 6 次匝道車成功提前換道，五對設定的出口通過量各自相同。互斥放行的 25 m／2.75 m 版本在低需求自由下游的停滯量由 345 降為 246 車秒。中高需求未完成提前換道。預測拉鍊在受檢條件降低安全截步和高需求停滯量，但出口至多追平同保護距離的互斥組。下一項算法試驗可固定上述安全判定，分開比較同一入口車道連續放行、跨入口車道交接，以及按預計到達收束線和下游淨空保留時段。三項分開量化，才能確認哪個機制造成容量差。

90 次 Junction C++ 執行的車身快照與換道掃掠未量到重疊。互斥版每次有 2 次安全截步，預測拉鍊版為 0。9 次 SUMO 執行沒有記錄碰撞或瞬移。兩引擎每次均核對車輛守恆。此矩陣使用固定到車間隔與單一小客車，不足以評估隨機到車、混合車種或安坑全路廊流量。受檢設定留在試驗程式。

```bash
source .junction-env/activate.sh
node research/traffic-merge-capacity-benchmark.mjs .junction-env/results/traffic-merge-capacity-rerun
```

原始輸出位於 `.junction-env/results/traffic-merge-capacity-short-hold/`，包含相同需求的雜湊、逐車通過時刻、分段計數、停滯量、車身檢查及 SUMO 運行檔。

### 分離同車道連續放行與跨車道交接

在同一幾何上增加單一主線 2,150 輛／小時，與原有 1,450＋700 的雙入口高需求配對。保持入口保護 25 m、出口保護 2.75 m，分別測試單車互斥、同車道車身可連續占用保護區、可在保護線前煞停的預測拉鍊、再要求完整車身可清空出口的預測拉鍊，以及加上預測等速接近。量測跨越收束線的時距使用實際進入保護區的車道，流量按入口車道保存。表中固定車道設定下兩者一致。 [放行試驗](../research/traffic-merge-capacity-benchmark.mjs)

| 12 m/s 下游，140 秒觀測 | 只開主線出口車數 | 只開主線收束中位時距 | 雙入口高需求出口車數（主線／匝道） | 雙入口跨道中位時距 |
| --- | ---: | ---: | ---: | ---: |
| Junction 互斥 | 27 | 5.20 s | 26（18／8） | 5.20 s |
| Junction 同道連續 | 59 | 2.40 s | 26（13／13） | 5.20 s |
| Junction 拉鍊，可在保護線前煞停 | 27 | 5.20 s | 27（13／14） | 5.20 s |
| Junction 拉鍊，再要求出口淨空 | 25 | 5.70 s | 25（13／12） | 5.70 s |
| Junction 拉鍊，再加等速接近 | 25 | 5.70 s | 25（13／12） | 5.70 s |
| SUMO 原生拉鍊 | 61 | 2.30 s | 84（56／28） | 1.36 s |

同道連續在單入口把出口車數由 27 增至 59。雙入口中高需求則出現連續 26 次跨道交接，這個分支沒有取得同道連續放行的容量收益。低需求的同道連續可達 35 輛，與 SUMO 觀測總數相同。固定車道組在 220 秒全段仍有 20 次安全截步，須另外定位。高需求下，在預測拉鍊加上完整淨空條件使每次交接增加約 0.5 秒，出口由 27 降為 25 輛。加上等速接近後出口通過量與收束時距不變，停滯量由約 784 降到 765 車秒。下游降至 0.8 m/s 時，所有設定都只通過 11 輛。

192 次 C++ 執行納入同車道車身快照、3,730 個換道掃掠間隔、384,017 個收束區車輛掃掠間隔。未觀察到重疊或無法判定的掃掠。12 次 SUMO 皆無碰撞或瞬移紀錄。需求仍為固定到車間隔與單一小客車。下一步從跨道交接著手，把保護區入口與兩條路徑的車身衝突區分開，研究能否讓後車先接近、並在前車未清空時仍能安全煞停，同時量測弱勢車流的等待。

以同上指令選新目錄可重跑。這次輸出位於 `.junction-env/results/traffic-merge-arbitration/`，獨立重跑的報告逐位元一致。115 項 C++ 環境的相關回歸通過。

### 依前車位置移動匯流保護線

將收束路權和排隊位置分開。持有路權的車仍須等到車尾離開出口保護距離 2.75 m 才交棒。等待車可預先向前，前提是它從入口到等候位置的車身掃掠，與持有者從當前位置至離開出口的任一車身姿態保持分離。以 0.25 m 保守分箱，先為兩個方向各建一張幾何表。行進者車心距收束線尚有 10 m 時，對側車頭可停在收束前 12.75 m。行進者車心抵達收束線時，對側停線可移到收束前 2.75 m。車身外廓每側另加 0.125 m。等待車以既有離散煞停公式約束車速，沿動態停線保有下一步可煞停的空間。 [幾何預算與放行控制](../research/traffic-merge-staging.mjs)

固定保護線與移動保護線共用相同的原型控制器和路權規則，以檢查幾何變更本身。第三組在授權當下對側尚無車進入前方 50 m 時，允許同道首輛跟進。每次只允許一輛等待車超前固定保護線。已超前或無法用當步煞車回到固定保護線的安全範圍者，必須先取得下一個路權。跟車、煞車和車身推進由 Junction C++ 執行，研究控制器經外部限速輸入提供指令。

| 下游 12 m/s，140 秒出口車數 | 雙入口低需求 | 雙入口中需求 | 雙入口高需求 | 只有主線 |
| --- | ---: | ---: | ---: | ---: |
| 固定保護線 | 29 | 27 | 27 | 27 |
| 移動保護線 | 35 | 43 | 55 | 27 |
| 移動保護線加同道跟進 | 35 | 58 | 55 | 59 |
| SUMO 單跑 | 35 | 58 | 84 | 61 |

高需求下，跨道時距中位數由固定的 5.10 s 降為 2.60 s，加同道跟進為 2.55 s，SUMO 為 1.36 s。加同道跟進時，出口主線與匝道分別有 28、27 輛，SUMO 為 56、28 輛。從車頭進入收束前 50 m 到取得路權，已取得路權者的中位時間為主線 19.4 s、匝道 5.0 s，期末仍有 4 輛主線車及 1 輛匝道車已進入 50 m 而未取得路權。因此改善雙入口高需求流量後，還需處理主線需求較大時的路權比例。下游為 1.5 m/s 時，高需求的出口只由 25 增至 26 輛。下游為 0.8 m/s 時，各組皆為 11 輛。

60 次 Junction C++ 中共檢查 119,973 個收束區掃掠間隔，沒有車身重疊或無法判定的間隔。三種原型共 36 次執行，沒有核心安全截步，逐步核對等待車未超過當步可實現的煞停限制。這輪使用固定車道、固定到車間隔、單一小客車及 100 ms 步長。混合車種、變步長、到車變異、幾何泛化和安坑現地流量仍待驗證。

```bash
source .junction-env/activate.sh
node research/traffic-merge-capacity-benchmark.mjs .junction-env/results/traffic-merge-staging-rerun --staging
```

輸出位於 `.junction-env/results/traffic-merge-staging-final/`，保留兩向幾何表、逐車授權與期末截尾等待、逐車通過時刻和安全掃掠統計。獨立重跑的報告逐位元一致，125 項 C++ 環境的相關回歸通過。 [矩陣程式](../research/traffic-merge-capacity-benchmark.mjs)

### 匯流路權分配與兩側延誤

保持相同移動保護線及煞停檢查，比較輪流放行、等待時間扣掉預計到達時間，以及再加入同車道後方已進入 50 m 區域車輛的累計等待。後兩項分數也會在授權當下決定下一輛可先接近的車道。如果某車已越過固定保護線，或其車速使它無法在當步回到固定保護線的煞停限制內，仍優先取得交接。對照組只有在對側尚未進入 50 m 時允許同道跟進。

11 組需求各測下游 12 與 1.5 m/s，包括均衡高需求、主線與匝道需求對調，以及 5 組由種子 42–46 固定的高需求到車變動。每輛車的請求時間最多偏移該車道名目到車間隔的 42%。同一組內，三種 Junction 策略和 SUMO 讀取相同請求時刻與車輛。出口流量以第 60 至 200 秒計數。行程時間另追蹤每一輛在第 160 秒前請求進場的車，從請求到出口最多計 60 秒。60 秒內未到出口者仍計入分母，耗時以 60 秒計。

| 5 組高需求到車變動，暢通下游 | 140 秒出口數範圍 | 主線 60 秒內抵達數（每組 65 輛） | 主線／匝道的 60 秒截尾平均行程（跨組均值） | 全體截尾平均行程 |
| --- | ---: | ---: | ---: | ---: |
| 輪流放行 | 55–56 | 12–16 | 56.76／36.28 s | 50.11 s |
| 按等待時間 | 55–57 | 19–22 | 55.02／48.56 s | 52.92 s |
| 等待加排隊壓力 | 55–56 | 18–23 | 54.83／49.51 s | 53.10 s |
| SUMO 單跑 | 83–84 | 65 | 34.68／34.44 s | 34.60 s |

按等待時間的版本在五組各增加 0–2 輛總通過量，全體截尾平均行程增加 2.32–3.18 秒。排隊壓力版各增加 0–1 輛，主線略快，匝道付出的行程時間更多。需求對調後，較多出口名額移向匝道，總數仍是 55。均衡高需求下三種 Junction 均為 55 輛。下游 1.5 m/s 的高需求組三種 Junction 均為 26 輛，60 秒追蹤對該條件過短。改用 120 秒仍可觀察到兩側分配變化。五組變動到車的數字是合成情境範圍。

將未擾動高需求的輪流放行拆成 54 次跨道交接。下游暢通時，前車越過收束線至車尾離開保護距離平均 0.64 s，清空至下一次授權平均 0.05 s，授權至後車過收束線平均 1.86 s。下游 1.5 m/s 的三段平均分別為 3.90、0.06、1.10 s。暢通時的研究重點是等待車在授權前的位置與速度，下游受限時則由前車清空時間主導。

66 次 Junction C++ 執行均未觸發安全截步，131,997 個收束區車輛掃掠間隔均未見重疊或無法判定。22 次 SUMO 執行無碰撞或瞬移紀錄。仍使用單一小客車、固定車道與 100 ms 步長。按等待時間與排隊壓力的版本留作取捨比較，資料仍不足以決定現地路權比例。

```bash
source .junction-env/activate.sh
node research/traffic-merge-capacity-benchmark.mjs .junction-env/results/traffic-merge-allocation-rerun --allocation
python3 research/traffic-merge-allocation-summary.py .junction-env/results/traffic-merge-allocation-rerun
```

使用 `--horizon-s 120` 可重做較長追蹤。原始輸出和兩組追蹤位於 `.junction-env/results/traffic-merge-allocation-screened/`。 [矩陣程式](../research/traffic-merge-capacity-benchmark.mjs) · [統計程式](../research/traffic-merge-allocation-summary.py)

### 車尾清空距離與後車接近的步長試驗

維持輪流放行與移動保護線，交叉比較車尾離開收束線 2.75 m 或 0.25 m 後才交接，以及是否按前車速度推估清空時間來引導對側車接近。0.25 m 來自逐箱車身掃掠檢查，接手後依賴共同出口上既有的縱向車距控制。後車接近調速以距收束前 0.25 m 的距離除以預估剩餘時間，只在前車至少 1 m/s 且剩餘時間不超過 4 s 時啟用。這個調速只能降低原本的目標速度，並受當步可實現的煞車限制。幾何保護線仍按前車實際位置更新。 [交接控制](../research/traffic-merge-staging.mjs)

三個步長共用 200 ms 網格上的請求時刻。逐一核對 SUMO 的出發設定檔在 50、100、200 ms 均一致。每個步長使用相同的 11 組需求、2 種下游限速及 4 種 Junction 控制。數字為第 60 至 200 秒出口車數。

| 雙入口高需求，下游 12 m/s | 50 ms | 100 ms | 200 ms |
| --- | ---: | ---: | ---: |
| 車尾清空 2.75 m | 55 | 55 | 54 |
| 車尾清空 0.25 m | 59 | 59 | 57 |
| SUMO 原生拉鍊 | 84 | 84 | 84 |

五組變動到車在三個步長全部提高出口通過量，每組多 2 至 5 輛。高需求下游降至 1.5 m/s 時，各 Junction 組在三個步長均只通過 26 輛。調速在全矩陣有生效記錄，有無調速的出口車數逐組相同。100 ms 高需求的提早交接，前車過線至清空平均由 0.63 s 降到 0.41 s，後車獲准至過線則從 1.87 s 增至 2.01 s，抵銷了部分收益。

100 ms 原保護距離的 54 次跨道交接中，主線後車獲准時平均距收束線 20.99 m、速度 3.84 m/s，至過線需 2.85 s。匝道分別為 8.58 m、8.36 m/s 和 0.90 s。200 ms 對調需求後，較遠、較慢的一側改為匝道。這表示差異隨車流與放行時序變化。後續可用這些位置、速度與交接方向檢查候選是否已準備好，並量化偏向可立即通過的車輛對另一側等待的代價。

264 次 Junction C++ 執行未觸發安全截步。616,142 個收束區掃掠間隔均未見重疊或無法判定。66 次 SUMO 無碰撞或瞬移紀錄。較短清空距離只在這組幾何、固定車道及單一小客車上驗證，留作研究候選。125 項 C++ 環境的相關回歸通過。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  dir=".junction-env/results/traffic-merge-handoff-rerun-${ms}ms"
  node research/traffic-merge-capacity-benchmark.mjs "$dir" --handoff --step-ms "$ms"
  python3 research/traffic-merge-allocation-summary.py "$dir" > "$dir/summary.json"
done
```

已驗證輸出位於 `.junction-env/results/traffic-merge-handoff-{50,100,200}ms/`，含每次授權的距離和速度、逐方向交接統計以及逐車通過時刻。 [矩陣程式](../research/traffic-merge-capacity-benchmark.mjs)

### 依接近狀態排定匯流與限制跳過

採用同一幾何上的 0.25 m 車尾清空門檻，維持移動保護線和煞停約束。每側以車道首車到收束線的剩餘距離、當前車速、車種加速度與限速估算自由行駛時間。比較原輪流放行、預計先到者優先，以及預計先到者優先但對方已連續被跳過兩次時須優先準備及授權。若車輛已進入固定保護線以內，或以當步煞車仍無法回到固定保護線的煞停包絡，保留既有交接優先權。跳過次數以對側首車已進入收束前 50 m 來計。 [研究控制器](../research/traffic-merge-staging.mjs)

| 100 ms，5 組高需求擾動到車，下游暢通 | 140 秒出口車數 | 匝道出口車數 | 60 秒截尾平均行程，主線／匝道 |
| --- | ---: | ---: | ---: |
| 輪流放行 | 59–60 | 27 | 56.19／35.67 s |
| 預計先到者優先 | 63–68 | 11–26 | 39.22／52.79 s |
| 預計先到加跳過上限 | 62–63 | 26–28 | 54.98／35.20 s |
| SUMO 單跑 | 83–84 | 27–28 | 34.67／34.45 s |

三種步長、五組擾動到車共 15 個配對。限制跳過的候選每組比輪流放行多通過 3–5 輛，每組匝道出口差介於少 1 輛至多 1 輛。沒有跳過限制時，在 200 ms 的擾動組曾連續跳過對方 32 次。有跳過限制的組別實測最多 2 次，仍可能出現不均衡。在 100 ms 的均衡高需求中，兩側出口由輪流的 29／28 輛變成 42／21 輛。固定間隔的雙入口高需求，100 ms 下限制跳過與輪流同為 59 輛。下游受限的高需求均為 26 輛。這些結果支持保留限制跳過的版本作候選，同時以出口分配和等待共同評估。

100 ms 的拆分試驗固定其餘規則，分別只調整「前車尚未清空時，選誰先接近」及「清空後選誰取得路權」。僅調整清空後授權，八組暢通高需求的出口車數逐組和輪流一致。僅用到達估計提前準備，八組出口總量逐組和完整的預計先到策略一致，兩側出口車數也逐組相同。這組幾何上，提前接近的安排已決定了大部分後續授權，限制連續跳過需要在準備階段生效。

共 242 次 C++ 執行未觸發安全截步，550,102 個收束區掃掠間隔均未量到重疊或無法判定。88 次 SUMO 單跑無碰撞或瞬移紀錄。三個步長和拆分試驗逐組使用一致的出發設定檔。100 ms 報告與統計獨立重跑逐位元一致，125 項相關回歸通過。試驗仍使用單一小客車與固定車道。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  dir=".junction-env/results/traffic-merge-ready-rerun-${ms}ms"
  node research/traffic-merge-capacity-benchmark.mjs "$dir" --readiness --step-ms "$ms"
  python3 research/traffic-merge-allocation-summary.py "$dir" > "$dir/summary.json"
done
dir=".junction-env/results/traffic-merge-ready-components-rerun"
node research/traffic-merge-capacity-benchmark.mjs "$dir" --readiness-components --step-ms 100
python3 research/traffic-merge-allocation-summary.py "$dir" > "$dir/summary.json"
```

已驗證輸出位於 `.junction-env/results/traffic-merge-ready-{50,100,200}ms/` 及 `.junction-env/results/traffic-merge-ready-components/`。 [矩陣程式](../research/traffic-merge-capacity-benchmark.mjs)

### 用累積放行差額調整準備順序

對兩側首車都在收束前 50 m 內的授權，累加主線目標份額，再扣掉實際授予主線的次數。當任一側落後目標達 0.75 輛，優先準備該側。兩次跳過上限與已無法停回固定保護線的車輛保有更高優先級。比較固定各半及近 45 秒入口實際進車數估計兩側份額。後者在不足 4 輛時使用均分，否則限制單側份額在 25% 至 75%。只讀取截至當步已進場的車輛。入口排隊回堵到生成線時，這個估計會受模擬准入限制。 [研究控制器](../research/traffic-merge-staging.mjs)

| 均衡高需求、下游暢通，140 秒主線／匝道出口車數 | 50 ms | 100 ms | 200 ms |
| --- | ---: | ---: | ---: |
| 輪流放行 | 29／28 | 29／28 | 28／28 |
| 預計先到加兩次跳過上限 | 42／21 | 42／21 | 42／21 |
| 再加均分差額 | 29／28 | 28／29 | 28／28 |
| 再加實測到車比例差額 | 29／28 | 28／29 | 28／28 |
| SUMO 單跑 | 42／42 | 42／42 | 42／42 |

兩種份額控制將均衡需求的兩側差距降至最多 1 輛，出口總量由 63 降至 56–57 輛。100 ms 的五組擾動高需求，固定均分控制通過 61–62 輛，主線／匝道 60 秒截尾平均行程為 55.33／35.27 s，接近只設跳過上限的 54.98／35.20 s。按入口到車比例通過 60–61 輛，主線／匝道平均 53.77／51.65 s。在固定間隔、高主線需求下，按比例組出口為 40／20 輛，跳過上限組為 32／27 輛。需求反向時按比例組為 20／40 輛。此版本增加高需求一側的通行份額，較低需求側承擔更多延誤。

在第 110 秒對調需求的兩個試驗中，按入口到車量估計的主線目標份額在第 120–140 秒已由約 0.67 降至 0.53，或由 0.35 升至 0.49。第 160–180 秒分別到 0.32 與 0.68，接近對調後名目份額。實際競爭授權也在第 160–180 秒轉為主線 3／8 與 6／8。這說明 45 秒窗能追蹤持續變動，也會延後反映短時需求轉折。

四種控制在 280 次 Junction C++ 執行未觸發安全截步，648,160 個收束區掃掠間隔未量到重疊或無法判定。70 次 SUMO 執行無碰撞或瞬移紀錄。三個步長的請求設定與前輪逐組一致。使用單一小客車與固定車道，現階段可保留固定均分作為公平性的研究對照，再用混合車種及不同匯流幾何驗證候選的適用範圍。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  dir=".junction-env/results/traffic-merge-shares-rerun-${ms}ms"
  node research/traffic-merge-capacity-benchmark.mjs "$dir" --merge-shares --step-ms "$ms"
  python3 research/traffic-merge-allocation-summary.py "$dir" > "$dir/summary.json"
done
dir=".junction-env/results/traffic-merge-shares-shift-rerun"
node research/traffic-merge-capacity-benchmark.mjs "$dir" --merge-shares-shift --step-ms 100
python3 research/traffic-merge-allocation-summary.py "$dir" > "$dir/summary.json"
```

輸出位於 `.junction-env/results/traffic-merge-shares-{50ms,100ms,200ms,shift}/`。100 ms 固定需求矩陣和需求對調試驗的原始報告與分段統計獨立重跑逐位元一致，125 項相關回歸通過。 [矩陣程式](../research/traffic-merge-capacity-benchmark.mjs) · [分段統計](../research/traffic-merge-allocation-summary.py)

### 混合車種的配對保護線與共同出口間距

將 4.5 m 小客車、10 m 大貨車、16.5 m 聯結車放入相同的匯流試驗（第三批前的尺寸，本節未重跑；程式現在取 4.63 m 小客車與 11.105 m 大貨車）。一般組每 16 個請求有 2 輛大貨車、1 輛聯結車。重車密集組有 4 輛大貨車、2 輛聯結車。兩引擎使用逐車相同的車種、尺寸、入口位置、出發時刻和車種縱向參數。本輪比較 40 m 和 24 m 收束段，另有一對跨幾何試驗共用完全相同的車流。SUMO 的車道中心線與長度均逐段核對。24 m 版需指定節點形狀與車道長度，才能保留原收束線。 [矩陣程式](../research/traffic-merge-capacity-benchmark.mjs) · [SUMO 路網格式](https://sumo.dlr.de/docs/Networks/SUMO_Road_Networks.html)

每個交接方向建立 9 種前後車種的保守掃掠組合。固定停線依等待車種取所有可能對側車種的最遠值，已選定前車後，移動停線才使用實際配對。共用保護線基準在每一位置一律取所有車種配對的最遠值。兩者共用 0.25 m 車尾清空距離，依賴共同出口上的既有縱向車距控制。另一版使用 8.75 m，這是本例中將兩側車身掃掠獨立檢查所得的最短車尾距離。 [配對幾何與控制](../research/traffic-merge-staging.mjs)

| 100 ms，下游暢通，140 秒出口車數 | 共用保護線 | 車種配對 | 配對加出口車距 | 配對、清空 8.75 m | SUMO 單跑 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 一般混合，40 m | 43 | 47 | 47 | 43 | 79 |
| 均衡需求，40 m | 43 | 41 | 41 | 38 | 84 |
| 重車密集且匝道需求高，40 m | 38 | 40 | 40 | 35 | 49 |
| 配對幾何，40 m | 43 | 45 | 45 | 43 | 79 |
| 同一批車，24 m | 48 | 61 | 61 | 49 | 79 |

同一批車在暢通下游時，加出口車距的配對保護線相較共用版，在 40 m 收束段多通過 2–5 輛，在 24 m 多通過 9–13 輛，範圍涵蓋 50、100、200 ms。均衡需求組少 0–2 輛，收益依幾何及車流而變。下游限速 1.5 m/s 的各組控制總通過量相同。100 ms 的 24 m 組增量來自小客車，大貨車與聯結車的通過量維持 6 與 4 輛。

未加出口車距的配對版在 100 ms 均衡需求且下游限速組，同一輛聯結車連續記錄 5 次 `queue` 安全截步。第一個截步時車速 0.258 m/s，車頭距收束線約 3.02 m。之後車頭停在收束線前 3.00 m，與該車種最小跟車間距相同。前一輛聯結車當時仍未清空。將對側等待車的停線加上「最小跟車距離減去前車車尾已進入共同出口的長度」下限，該組五次截步降為零，出口維持 21 輛。30 次帶此下限的配對試驗皆無安全截步。

120 次 Junction C++ 執行共查核 281,600 個收束區掃掠間隔，未見重疊或無法判定。30 次 SUMO 單跑無碰撞或瞬移。50、100、200 ms 的出發設定逐組一致。聯結車使用單一矩形外廓與整車縱向參數，轉折處尚無分節鉸接、車尾外擺或實車軌跡驗證。結果適用於本輪固定車道與兩種收束尺度。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  dir=".junction-env/results/traffic-merge-mixed-rerun-${ms}ms"
  node research/traffic-merge-capacity-benchmark.mjs "$dir" --mixed-staging --step-ms "$ms"
  python3 research/traffic-merge-allocation-summary.py "$dir" > "$dir/summary.json"
done
```

輸出位於 `.junction-env/results/traffic-merge-mixed-outlet-{50,100,200}ms/`，保留車種配對表、逐車通過時刻、各車種通過量及安全事件。100 ms 原始報告與統計獨立重跑一致。前輪單一小客車需求對調報告重跑一致，125 項相關回歸通過。

### 聯結車分節掃掠與匯流保護線

沿用 Junction C++ 的逐步車道位置，將原 16.5 m 矩形聯結車在幾何檢查中重建為牽引車和半拖車。兩節共用鉸接點。以車道上的鉸接點位移推算拖車無側滑轉向，測試 7.5 m 與 10 m 的鉸接點至等效後軸距離。牽引車朝向由鉸接點兩側各 2 m 的路徑弦估算，直線時整體前後界仍是 16.5 m。沿路徑每 0.125 m 採樣，使用有 0.125 m 外廓餘量的區間掃掠估算停線。已比對直線外廓與既有定半徑拖曳解析解。此模型涵蓋低速幾何偏移。車胎側滑、車身動態、實車尺寸與軌跡校正仍待驗證。 [研究模型](../research/articulated-merge-geometry.mjs) · [FHWA 聯結車輪跡偏移研究](https://www.fhwa.dot.gov/reports/tswstudy/Vol3-Chapter7.pdf)

24 m 收束段上，主線聯結車等待對側聯結車時，最遠固定保護距離由 19.50 m 增至 22.75 m。匝道聯結車對同類則由 16.25 m 增至 19.25 m。40 m 收束段的最大增加量為 2.00 m。將空間採樣減半至 0.0625 m，24 m 的單一軸距靜態檢查結果不變，40 m 有 6 項各縮短一格 0.25 m。本輪使用原較粗檢查得到的較遠停線。

重新檢查前輪四種控制的 C++ 軌跡，逐車通過時刻及原版矩形掃掠完全一致。加共同出口車距的矩形配對版原本未見重疊，分節回放在三種步長合計找出 106 個重疊間隔，均出現在 24 m 收束且下游限速 1.5 m/s 的情境。100 ms 的第一個例子是匝道聯結車拖車和等待的主線聯結車牽引車。間隔數可多次計入同一對車。把出口清空距離提高至 8.75 m 的矩形版仍有 183 個重疊間隔。這些重疊也受收束前的等待位置影響。

在修正版中，配對停線同時涵蓋矩形及兩種鉸接外廓。沿用 0.25 m 出口清空門檻與共同出口最小車距。30 次候選執行的 140,800 個分節掃掠間隔均未量到重疊或無法判定，核心安全截步為零。在相同 24 m 收束、下游限速 1.5 m/s 的情境，三種步長出口皆維持 21 輛；下游暢通時皆維持 58–61 輛。其他暢通情境相對矩形配對加出口車距版單次差 −4 至 +2 輛。這項保護線修正留於研究試驗。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  dir=".junction-env/results/traffic-merge-articulated-rerun-${ms}ms"
  node research/traffic-merge-capacity-benchmark.mjs "$dir" --articulated-audit --step-ms "$ms"
done
```

輸出位於 `.junction-env/results/traffic-merge-articulated-envelope-{50,100,200}ms/`，包含各軸距首個重疊見證、幾何表及逐車通過時刻。100 ms 報告獨立重跑逐位元一致，142 項相關回歸通過。 [試驗程式](../research/traffic-merge-capacity-benchmark.mjs)

### 安坑三處匯流的分節幾何適用性

直接使用既有安坑三入口封裝的固定路徑圖。4 月 21 日與 28 日場景的地圖雜湊一致。三處皆有兩個入口道、一個共同出口以及零長度接縫。匝道接入主線的出口接續末端四變三，WS／ES 匝道合流也共用前一項的入口道。末端與匝道接入主線另外牽涉既有交叉路徑管制。因此研究用雙入口排程的相互影響仍需驗證，各點先獨立比較車身幾何。

| 模型位置 | 矩形最大幾何等待距離 | 另納入分節後 | 既有停線不足的有向車種配對（共 18） |
| --- | ---: | ---: | ---: |
| WS／ES 匝道合流 | 38.75 m | 39.25 m | 1 |
| 匝道連接道接入主線 | 26.25 m | 29.75 m | 2 |
| 末端四變三 | 13.25 m | 17.50 m | 6 |

末端主線第 2 道，對側聯結車到來時，小客車、大貨車、聯結車的幾何候車距離為 15.00、17.25、17.50 m，既有分別為 11、13、14 m。另一入口的聯結車，依對方車種需 10.50–12.75 m，既有 9 m。這些距離使用掃掠包絡，代表兩輛車可能處於相應位置時需要的空間。獨立掃掠也比較前車離開接縫後，後車可一路接近接縫的條件。三處的最大幾何出口要求為 0.50、0.50、0.75 m，現有出口清空均為 9 m。該數字只涵蓋等待車到接縫前的車身空間，共同出口上的縱向跟車與鄰道衝突另受既有規則約束。 [幾何檢查程式](../research/ankeng-articulated-screen.mjs)

在既有 C++ 三入口封裝中，只把不足的停線退至該車種對所有對側車種的最大幾何需求。成對重播保留每輛車的類型、來源、出發時刻、需求速度與原來的交叉路徑和出口管制。每組預熱 4 分鐘。兩組假設軸距使用實際模擬路線上的位置，以三處接縫周圍各 70 m 的車輛進行分節掃掠。計分於匯流站與隧道站分開進行。 [重播與評分](../research/ankeng-articulated-replay.mjs)

| C++ 三入口重播 | 已完成車數 | 7.5／10 m 分節重疊間隔 | 核心安全截步 | 隧道流量 MAE（輛／分鐘） | 隧道車速 MAE（km/h） |
| --- | ---: | ---: | ---: | ---: | ---: |
| 4 月 21 日，原設定 | 2,120 | 124／163 | 25 | 33.87 | 5.84 |
| 4 月 21 日，延後停線 | 2,107 | 0／0 | 23 | 34.11 | 5.84 |
| 4 月 28 日，原設定 | 1,619 | 22／26 | 67 | 30.16 | 12.14 |
| 4 月 28 日，延後停線 | 1,605 | 0／0 | 39 | 30.51 | 12.15 |

兩天各 47 與 37 個配對分鐘，請求總數分別 3,961 和 2,948，兩組皆通過車輛守恆。原設定每一天及兩種軸距的第一個重疊皆在四變三的兩個入口車道之間。延後停線在每個軸距合計 55,167 個受檢時間間隔均無重疊或無法判定。隧道流量誤差增加 0.23 與 0.35 輛／分鐘，用 5 分鐘配對區塊估計的 95% 區間分別為增加 0.13–0.40 與 0.22–0.57 輛／分鐘。4 月 28 日匯流站車速 MAE 下降 0.54 km/h，該日配對區間為改善 0.01–1.34 km/h。這些區間描述各自時窗內的不確定性。

延後停線的隧道流量 WAPE 為 44.45% 與 42.81%，兩天皆高於 15% 門檻。C++ 重播用於定位幾何與放行代價，這輪的變更未用於既定 SUMO 單跑及混合模式的現地驗收。聯結車仍使用低速無側滑和兩組假設尺寸。下一個算法驗證可保留這次擴大的等待包絡，再測共享車道相連的兩個匯流是否能提早準備、並維持現有跨路徑保護。

```bash
source .junction-env/activate.sh
dir=.junction-env/results
scene28="$dir/ankeng-warmup-holdout/core-4"
scene21="$dir/engine-field-ankeng-21-sumo.iDIFKZ/corridor"
screen="$dir/ankeng-articulated-geometry.json"
node research/ankeng-articulated-screen.mjs "$scene28/map.json" > "$screen"
node research/ankeng-articulated-replay.mjs "$scene21/manifest.json" research/fixtures/ankeng-vd-holdout-20250421 "$screen" > "$dir/ankeng-articulated-replay-21.json"
node research/ankeng-articulated-replay.mjs "$scene28/manifest.json" .junction-env/data/ankeng-20250428-warmup "$screen" > "$dir/ankeng-articulated-replay-28.json"
for day in 21 28; do
  for station in merge-section downstream; do
    python3 research/engine-field-ankeng-uncertainty.py "$dir/ankeng-articulated-replay-$day.json" --articulated-replay --detector "$station"
  done
done
```

64 項安坑及分節幾何相關回歸通過。不同日期的原始地圖逐位元一致，獨立幾何檢查與 4 月 28 日完整重播也各自產生逐位元一致的報告。

### 安坑相連匯流的出口占用與預測放行

保留按分節外廓調整的各車種停線，以及原有交叉路徑管制。比較匝道接入主線與末端四變三兩處的出口占用。原設定是車尾越過接縫後再保留 9 m。候選取矩形縱向車距篩選與分節獨立掃掠的較大值，兩處分別為 0.50 與 0.75 m。WS／ES 合流維持 9 m。預測放行沿用 C++ 可停式入口、對側已準備好則優先、按前車預估清空時間調整接近速度。需要完整接收空間的版本，授權前另檢查前方是否有空間讓整車清空保護範圍。所有版本須通過原有即時占用與安全檢查。 [封裝與研究設定](../research/ankeng-articulated-replay.mjs) · [C++ 預測放行介面](../research/corridor-merge-guard.mjs)

| 三入口 C++ 重播 | 4 月 21 日隧道輛／分鐘 | 4 月 21 日安全截步 | 4 月 28 日隧道輛／分鐘 | 4 月 28 日安全截步 |
| --- | ---: | ---: | ---: | ---: |
| 延後停線，原 9 m 出口占用 | 42.62 | 23 | 40.76 | 39 |
| 兩處縮短出口占用 | 44.89 | 78 | 43.14 | 183 |
| 兩處縮短，加末端預測放行 | 44.72 | 39 | 42.92 | 65 |
| 兩處縮短，兩處皆預測放行 | 44.68 | 2 | 42.95 | 2 |

4 月 28 日只縮短匝道接入主線的出口，隧道仍為 40.73 輛／分鐘，共享車道的平均占用由 25.92 增至 43.29 輛。只縮短末端則達 43.14 輛／分鐘，與兩處都縮短的出口數相同，但截步有 345 次。只在兩處都縮短的版本啟用匝道接入主線預測放行，可將截步降至 30 次，隧道為 43.00 輛／分鐘。兩處皆預測放行的兩次截步均出現在未調整的 ES 入口車道。

4 月 28 日，兩處預測放行令末端兩側跨越接縫的車數由 150／395 變成 269／269。共享車道平均占用由 17.17 增至 55.70 輛。只在匝道接入主線增加完整接收空間要求，平均占用略降至 52.30 輛，隧道通過量為 42.92 輛／分鐘。只在末端加此要求則將占用降至 16.93 輛，隧道降為 41.38 輛／分鐘。兩處都加的情境為 12.60 輛與 41.24 輛／分鐘。接收空間要求能減少該車道的在途車量，末端的嚴格接收條件會壓低出口流量。

兩處皆預測放行，相對延後停線、仍保留 9 m 的基準，兩天的隧道流量 MAE 分別改善 2.06 與 2.19 輛／分鐘。以 5 分鐘配對區塊計算的 95% 區間分別為改善 1.64–2.49 與 1.70–2.54 輛／分鐘。相對僅縮短出口的版本，兩天各少 0.21 與 0.19 輛／分鐘，誤差差值區間皆跨過零。隧道車速誤差的差值區間亦跨過零。14 次 C++ 執行保有分日一致的車輛請求與守恆，兩種軸距合計 736,320 個受檢掃掠間隔均未量到重疊或無法判定。

候選的隧道流量 WAPE 仍為 41.76% 與 39.74%。4 月 28 日前端 WS 入口的 666 筆請求仍有 505 輛期末待入。兩處預測放行保留為 C++ 診斷候選，整體還需處理共享車道回堵與入口供應，並按原計畫用獨立 SUMO 與混合模式驗收。

```bash
source .junction-env/activate.sh
dir=.junction-env/results
scene28="$dir/ankeng-warmup-holdout/core-4/manifest.json"
scene21="$dir/engine-field-ankeng-21-sumo.iDIFKZ/corridor/manifest.json"
screen="$dir/ankeng-articulated-geometry.json"
for mode in extended short-connector short-final short-both ready-connector ready-final ready-both receiving-connector receiving-final receiving-both; do
  node research/ankeng-articulated-replay.mjs "$scene28" .junction-env/data/ankeng-20250428-warmup "$screen" --linked "$mode" > "$dir/ankeng-linked-28-$mode.json"
done
for mode in extended short-both ready-final ready-both; do
  node research/ankeng-articulated-replay.mjs "$scene21" research/fixtures/ankeng-vd-holdout-20250421 "$screen" --linked "$mode" > "$dir/ankeng-linked-21-$mode.json"
done
python3 research/engine-field-ankeng-uncertainty.py "$dir/ankeng-linked-28-extended.json" "$dir/ankeng-linked-28-ready-both.json" --linked-policies
```

逐分鐘及放行資料位於 `.junction-env/results/ankeng-linked-{21,28}-*.json`。4 月 28 日兩處預測放行報告獨立重跑逐位元一致，133 項相關回歸通過。

### 安坑兩處匯流的即時 SUMO／Junction 切面

新增五個交接點，位於三條主線與兩條匝道連接道。SUMO 負責上游及 WS／ES 匝道合流，Junction C++ 接手後負責匝道接入主線、末端四變三、原有跨路徑管制，以及兩個計分測站。兩引擎以 100 ms 逐步交換交通狀態。只有 Junction 確認入場才從 SUMO 移除車輛。每一步核對時鐘、車輛 ID 與所有權守恆。SUMO 單跑與混合模式共用相同請求、原路網與車種，不設隧道速限敏感度。 [SUMO 封裝](../research/ankeng-sumo.py) · [即時交接](../research/ankeng-sumo-live.mjs)

初版將交接點設在每條車道起點後 30 m，主線發車點距交接只剩 13.5 m。4 月 28 日兩處預測放行組可完成交接，但有 1,247 輛仍未進入 SUMO 路網，隧道只有 32.76 輛／分鐘。30 m 在其他政策或日期出現跨引擎同車道車身負間距，四組在 −0.011 至 −0.696 m 檢查例外時停止。移到 120 m 後，4 月 28 日不加與加 16 m 待停空間的流量為 42.92 及 42.86 輛／分鐘，未進場降至 779 及 782 輛。兩個位置使用同一 SUMO 路網元素、需求 XML 與單跑逐分鐘結果。這組差異表明交接位置本身可限制供應。

| 120 m 切面，加 16 m 待停空間，隧道計分 | 現地流量 | SUMO 單跑 | 混合，原長出口占用 | 混合，兩處預測放行 |
| --- | ---: | ---: | ---: | ---: |
| 4 月 21 日流量（輛／分鐘） | 76.72 | 52.36 | 42.38 | 44.70 |
| 4 月 28 日流量（輛／分鐘） | 71.27 | 55.73 | 40.57 | 42.86 |
| 4 月 21 日流量 MAE（輛／分鐘） |  | 24.66 | 34.34 | 32.02 |
| 4 月 28 日流量 MAE（輛／分鐘） |  | 15.65 | 30.70 | 28.41 |
| 4 月 21 日車速 MAE（km/h） |  | 5.81 | 5.87 | 5.85 |
| 4 月 28 日車速 MAE（km/h） |  | 11.33 | 12.52 | 12.26 |

兩處預測放行和長占用混合對照相比，隧道約多 2.3 輛／分鐘。與同需求 SUMO 單跑相比，隧道流量 MAE 仍分別增加 7.36 與 12.76 輛／分鐘。47 與 37 個配對分鐘的 5 分鐘移動區塊 95% 區間分別是誤差增加 6.55–7.89 及 8.43–17.22 輛／分鐘。匯流站流量 MAE 也由 24.81 增至 32.49，以及由 24.00 增至 36.57 輛／分鐘。隧道車速 MAE 在 4 月 21 日差異不明確，在 28 日混合版增加 0.93 km/h，區間為增加 0.43–1.73 km/h。

兩天的 SUMO 單跑及兩種混合控制都高於 15% 流量 WAPE 或 5 km/h 的車速 MAE 門檻。兩處預測放行的隧道 WAPE 為 41.74% 與 39.86%，SUMO 單跑為 32.14% 與 21.96%。4 月 21 日混合交接 2,458 輛，4 月 28 日交接 1,935 輛，期間各有 30,600 與 24,600 個守恆時間步，期末 Junction 待入均為零。120 m 的四個主要混合執行，跨引擎矩形快照未見重疊，兩組假設軸距的 Junction 內部掃掠亦未見重疊。車輛守恆包含尚未在 SUMO 發車者。兩日 WS 仍分別有 699 與 506 輛未發車。此資料窗沒有可量測的現地事故恢復資料，恢復時間待獨立事件評估。 [配對驗收程式](../research/engine-field-ankeng-uncertainty.py)

```bash
source .junction-env/activate.sh
dir=.junction-env/results
scene="$dir/ankeng-warmup-holdout/core-4/manifest.json"
data=.junction-env/data/ankeng-20250428-warmup
python3 research/ankeng-sumo.py "$scene" "$dir/ankeng-pre-linked-sumo-rerun" --pre-linked-handoff --pre-linked-station-m 120 --warmup-minutes 4
node research/ankeng-sumo-handoff.mjs "$scene" "$dir/ankeng-pre-linked-sumo-rerun/report.json" "$data" \
  --pre-linked --linked-screen "$dir/ankeng-articulated-geometry.json" --linked-policy ready-both \
  --live-dir "$dir/ankeng-pre-linked-live-rerun" --live-rolling-m 4 --live-stop-buffer-m 16 > "$dir/ankeng-pre-linked-live-rerun.json"
python3 research/engine-field-ankeng-uncertainty.py "$dir/ankeng-pre-linked-sumo-rerun/report.json" \
  "$dir/ankeng-pre-linked-live-rerun.json" --sumo-vs-hybrid --detector downstream
```

4 月 21 日使用 `$dir/engine-field-ankeng-21-sumo.iDIFKZ/corridor/manifest.json` 與 `research/fixtures/ankeng-vd-holdout-20250421`。基準混合控制以 `--linked-policy extended` 執行，匯流站以 `--detector merge-section` 計分。報告位於 `.junction-env/results/ankeng-pre-linked-*`。4 月 28 日 120 m 候選的報告、動作及交接紀錄獨立重跑一致。133 項 Node 回歸與 5 項 Python 封裝測試通過。

### 安坑交接切面與逐車流量差

使用同一批三入口實測需求、暖機與計分分鐘，比較三個即時混合切面。兩天各自核對三組 SUMO 路網及需求 XML 元素一致，SUMO 單跑逐分鐘結果也一致。中間切面由 SUMO 接管匝道接入主線，Junction C++ 處理末端四變三與原有交叉路徑管制。末端後切面由 SUMO 通過兩處匯流，Junction C++ 接手隧道路段。

| 隧道流量（輛／分鐘） | 4 月 21 日，47 分鐘 | 4 月 28 日，37 分鐘 |
| --- | ---: | ---: |
| 現地 | 76.72 | 71.27 |
| SUMO 單跑 | 52.36 | 55.73 |
| 混合，兩處匯流前交接 | 44.70 | 42.86 |
| 混合，兩處匯流之間交接 | 44.72 | 42.86 |
| 混合，末端四變三後交接 | 52.43 | 51.35 |

保留末端四變三在 Junction 時，兩個切面的流量差最多 0.02 輛／分鐘。在最上游切面把可滾動交接範圍從 4 m 加到 24 m，兩天的流量分別變動 −0.06 與 +0.08 輛／分鐘。末端後交接回升較多。這組切面試驗縮小了後續排查範圍。末端附近的放行規則、下游接收容量和切面回堵仍須分別控制才能量出各自影響。

中間切面相對於 SUMO 單跑，隧道流量 MAE 增加 7.34 和 12.76 輛／分鐘。5 分鐘配對區塊的 95% 信賴區間分別為增加 6.45–7.91 和 8.46–17.05。末端後切面在 4 月 21 日的流量 MAE 改善 0.11，區間跨過零（−0.13 至 +0.32）。4 月 28 日誤差增加 4.38，區間為增加 0.70–8.16。中間切面的車速 MAE 為 5.85 和 12.23 km/h，末端後切面為 5.88 和 11.84 km/h，SUMO 單跑為 5.81 和 11.33 km/h。流量與車速仍未達門檻。這兩段觀測沒有可計分的現地事故恢復時間。

以原始車輛 ID 重跑上游切面，核對輸入雜湊、每步交接憑證與計分序列。下表涵蓋完整模擬時間，含暖機。

| 隧道逐車核對 | 4 月 21 日 | 4 月 28 日 |
| --- | ---: | ---: |
| SUMO 單跑通過 | 2,603 | 2,207 |
| 混合通過 | 2,209 | 1,689 |
| SUMO 單跑通過，混合期末尚未交接 | 183 | 311 |
| SUMO 單跑通過，混合已交接且期末尚未到隧道 | 211 | 208 |
| 僅混合通過 | 0 | 1 |

尚未交接包含上游供應及下游回堵，不能視為交接演算法單獨造成。中間切面在兩天各交接 2,388 與 1,869 輛，跨引擎受檢矩形快照與兩組分節車身掃掠未見重疊。末端後切面核對逐步守恆與同車道縱向間距。舊版雙測站報告的總通過數混用了兩站紀錄，現版欄位依隧道測站過濾。逐分鐘驗收序列原已依站點計分。

```bash
source .junction-env/activate.sh
dir=.junction-env/results
scene="$dir/ankeng-warmup-holdout/core-4/manifest.json"
data=.junction-env/data/ankeng-20250428-warmup
python3 research/ankeng-sumo.py "$scene" "$dir/ankeng-pre-final-sumo-rerun" --pre-final-handoff --pre-linked-station-m 120 --warmup-minutes 4
node research/ankeng-sumo-handoff.mjs "$scene" "$dir/ankeng-pre-final-sumo-rerun/report.json" "$data" \
  --pre-final --linked-screen "$dir/ankeng-articulated-geometry.json" --linked-policy ready-final \
  --live-dir "$dir/ankeng-pre-final-live-rerun" --live-rolling-m 4 --live-stop-buffer-m 16 > "$dir/ankeng-pre-final-live-rerun.json"
node research/ankeng-handoff-attribution.mjs "$scene" "$dir/ankeng-pre-final-sumo-rerun/report.json" \
  "$dir/ankeng-pre-final-live-rerun.json" "$dir/ankeng-pre-final-live-rerun"
python3 research/engine-field-ankeng-uncertainty.py "$dir/ankeng-pre-final-sumo-rerun/report.json" \
  "$dir/ankeng-pre-final-live-rerun.json" --sumo-vs-hybrid --detector downstream
```

4 月 21 日使用前節的 manifest 與測站資料。末端後切面使用 Python 的 `--post-drop-handoff` 與 Node 的 `--post-drop`，省略上游站位置與匯流政策參數。逐車資料位於 `.junction-env/results/ankeng-{pre-linked,pre-final,post-drop}-stage-ledger-{21,28}.json`。 [即時交接與計分](../research/ankeng-sumo-handoff.mjs) · [逐車核對](../research/ankeng-handoff-attribution.mjs)

4 月 28 日以修正後的報告再執行中間切面，隧道全程通過數為 1,690。交接動作與車輛接收紀錄逐位元一致，逐分鐘計分也一致。另開啟完整 SUMO 連線回歸時，行人 checkpoint 復原案例在第一個恢復點超時，該能力仍待驗證。

### 固定到車時刻的重車比例與下游容量試驗

假設重車占比上升會增加連續放行所需空間，出口通過量因而降低。下游若已形成瓶頸，調整匯流控制的收益會縮小。試驗固定 40 m 收束、主線每小時 1,450 輛、輔助道 700 輛與五個到車種子。每個種子共用相同車輛 ID、出發時刻、車頭位置及初速，交叉比較三種重車比例與三種下游限速。主要指標為 60–200 秒內出口車數。各車道請求的 60 秒完成比例、跨道與同道放行時距供診斷。安全檢查記錄截步、矩形與分節車身掃掠、SUMO 碰撞及瞬移。五個種子皆跑完後按種子配對計算平均差及重抽區間。

每組 130 筆請求。一般組有 18 輛大貨車及 8 輛聯結車，密集組為 34 及 17 輛。每個比例使用固定週期的車種排列，五個種子只改到車時序。核對 50、100、200 ms 的各組 SUMO 需求 XML 車輛資料逐筆一致。三種 C++ 內建控制共用由分節外廓掃掠決定的各車種停線及出口占用門檻。研究候選按實際前後車身組合移動等待線，維持制動與共同出口車距限制。

| 下游限速，100 ms | 車種 | SUMO | C++ 互斥 | C++ 預測，可煞停 | C++ 預測，要求接收空間 | C++ 分節掃掠等待線 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 12 m/s | 全小客車 | 83.6 | 26.0 | 26.0 | 23.0 | 56.8 |
| 12 m/s | 一般混合 | 76.8 | 23.0 | 22.8 | 21.0 | 42.8 |
| 12 m/s | 重車密集 | 70.4 | 20.0 | 20.0 | 17.0 | 40.2 |
| 1.5 m/s | 重車密集 | 17.2 | 17.0 | 16.0 | 16.0 | 17.0 |
| 0.8 m/s | 重車密集 | 7.4 | 7.0 | 7.0 | 8.0 | 8.0 |

表內是五個種子的平均出口車數。下游暢通，分節掃掠候選在重車密集組比內建可煞停控制多 20.2 輛，配對種子 95% 重抽區間為 19.2–21.2。與 SUMO 同批比較仍少 30.2 輛，少量區間為 28.8–31.4。候選在這組從全小客車改成重車密集後少 16.6 輛，區間為少 15.2–18.0。下游限速 1.5 m/s 及 0.8 m/s 時，候選和內建可煞停控制只差 0–2 輛。這些區間描述本輪種子變動，沒有涵蓋不同車種排列或現地日期。

重車密集組下游暢通時，三種步長的分節掃掠候選平均通過 39.4–41.2 輛，內建可煞停組均 20.0 輛。100 ms 中，可煞停控制的跨道時距中位數約 6.32 秒，且所有受檢的連續越線均交替車道。分節候選跨道中位數約 4.01 秒，也有約 2.01 秒的同道時距。分解其跨道交接，從全小客車到重車密集時，清空到授權均約 0.07 秒，授權到越線平均從 2.35 增至 3.42 秒，前車越線到車尾清空也由 0.40 增至 0.82 秒。下一輪優先研究等候車在取得路權前能保留多少速度與接近距離。

另在 100 ms 下游暢通的 15 組執行裡，獨立重跑的分節候選與 SUMO 基準資料一致。既有配速只實際介入 15 個時間步，重車密集時沒有介入，三種比例的出口車數均不變。按觀測需求調整配額，在全小客車時將主線 60 秒內通過率由 21.2% 提至 28.9%，輔助道由 100% 降至 37.2%，總出口平均減少 4.4 輛。重車密集時主線完成率維持 12.0%，輔助道由 34.0% 降至 25.6%，總出口平均減少 1.4 輛。這組結果保留用於比較放行效率與兩側等待。

容量矩陣共 540 次 C++ 及 135 次 SUMO 執行。約 382 萬個矩形或分節掃掠檢查間隔未見重疊或無法判定，SUMO 未記錄碰撞和瞬移。C++ 互斥基準有 261 次安全截步，其他三種控制與後續配速及配額候選皆為零。分節控制仍在研究執行路徑，現地混合驗收結果需待模型重驗。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  dir=".junction-env/results/traffic-merge-freight-capacity-rerun-${ms}ms"
  node research/traffic-merge-capacity-benchmark.mjs "$dir" --freight-capacity --step-ms "$ms"
  python3 research/traffic-merge-allocation-summary.py "$dir" --freight-effects > "$dir/summary.json"
done
dir=".junction-env/results/traffic-merge-freight-release-rerun-100ms"
node research/traffic-merge-capacity-benchmark.mjs "$dir" --freight-release --step-ms 100
python3 research/traffic-merge-allocation-summary.py "$dir" --freight-release > "$dir/summary.json"
```

原始資料位於 `.junction-env/results/traffic-merge-freight-capacity-{50,100,200}ms/` 和 `.junction-env/results/traffic-merge-freight-release-100ms/`。32 項以 C++ 環境執行的相關回歸通過。 [試驗程式](../research/traffic-merge-capacity-benchmark.mjs) · [配對統計](../research/traffic-merge-allocation-summary.py)

### 預估下一次越線時間來選擇提前接近的一側

在分節掃掠控制的研究路徑中，加入一個提前接近順序的候選。同一車輛取得路權後，若兩側都有候選車，預估現任前車從當前速度加速至清空的過程，最長推演 6 秒。同道候選受前車預估位置、最低車距與煞停能力限制，異道候選使用既有分節車身掃掠表和共同出口車距。以候選在前車清空時的預估位置與速度計算剩餘越線時間。跳過次數的上限繼續優先於越線時間。執行時每步根據實際位置判斷車身與煞停限制。

沿用五個到車種子、三種重車比例及 100 ms 時間步長，測試下游 12 m/s 與 1.5 m/s。30 組的 SUMO 與分節掃掠基準均和前節同一批需求的輸出完全一致。基準與候選的 181,890 個掃掠間隔各自未見重疊或無法判定，兩者均無核心安全截步。

| 12 m/s 下游，140 秒內平均出口輛數 | 分節掃掠基準 | 預估越線排序 | 配對差及 95% 種子重抽區間 |
| --- | ---: | ---: | ---: |
| 全小客車 | 56.8 | 52.4 | −4.4（−5.8 至 −3.2） |
| 一般混合 | 42.8 | 42.6 | −0.2（−0.6 至 0） |
| 重車密集 | 40.2 | 40.2 | 0 |

下游限速 1.5 m/s 時，每組的出口輛數皆與基準相同。小客車條件下，同道先接近由 130 次增加至 186 次，同道時距中位數仍約 1.39 秒，跨道則從 3.04 增至 3.93 秒。以單輛最快越線決定接近側，這組試驗沒有改善容量。下一個排序候選應評估同道與異道接手後的第二次越線，並把兩股車流的等待納入評分。本候選保留於研究模式。

```bash
source .junction-env/activate.sh
dir=".junction-env/results/traffic-merge-freight-forecast-rerun-100ms"
node research/traffic-merge-capacity-benchmark.mjs "$dir" --freight-forecast --step-ms 100
python3 research/traffic-merge-allocation-summary.py "$dir" --freight-forecast > "$dir/summary.json"
```

實際輸出位於 `.junction-env/results/traffic-merge-freight-forecast-100ms/`。31 項相關回歸通過。 [研究控制](../research/traffic-merge-staging.mjs) · [候選選擇測試](../research/traffic-merge-staging.test.mjs)

### 安坑末端四變三的放行時間分解

以同一切面、同一批三入口需求比較三種末端控制。SUMO 在匯流上游以同一份路網與旅次執行，交接位置在上游 120 m，維持 4 m 帶速交接及 16 m 停等空間。Junction C++ 負責末端四變三及既有相鄰車道的交叉路徑防護。三種控制均使用相同的分節車型停線與 0.75 m 出口清空門檻。原控制採縮短後的出口與單車互斥。預測組對已準備好的對側車放行。接收空間組在授權前另要求下游空間可供整車通過。 [即時交接](../research/ankeng-sumo-handoff.mjs) · [逐車放行重播](../research/ankeng-handoff-attribution.mjs)

| 模式 | 4 月 21 日隧道流量（輛／分鐘） | 4 月 28 日隧道流量（輛／分鐘） | 末端兩側通過數，4 月 21 日 | 末端兩側通過數，4 月 28 日 |
| --- | ---: | ---: | ---: | ---: |
| 現地 | 76.72 | 71.27 |  |  |
| SUMO 單跑 | 52.36 | 55.73 |  |  |
| 縮短出口，互斥 | 44.64 | 42.81 | 430／244 | 313／220 |
| 縮短出口，預測放行 | 44.72 | 42.86 | 339／339 | 268／268 |
| 預測放行，另要求接收空間 | 43.00 | 41.41 | 127／470 | 18／463 |

預測放行組每一對連續越線都交替車道，跨道平均時距分別為 4.16、4.14 秒。分解相同車對，前車車頭越線至車尾清空消耗 0.70／0.69 秒，清空至後車進入保護區為 0.15／0.15 秒，後車進入保護區至車頭越線為 3.31／3.30 秒。互斥組的同道時距也有 4.16／4.14 秒，且同道進入保護區後至越線時間為 3.37／3.33 秒。要求接收空間的組別，最少服務的一側降至 127／18 輛。4 月 28 日的 481 輛末端通過中沒有聯結車。

以車頭在各車型停線上游 8 m 至接縫內判為已有隊首接近。六組兩側同時各有一輛接近者的時間均超過 99.9%。末端出口前 30 m 內未觀察到速度低於或等於 0.2 m/s 的停車影格。預測組的隊首停等以匯流占用為主，既有相鄰車道交叉路徑等待僅 5／12 個時間步。這些結果把瓶頸定位到車道收束前的接近、等待和放行。當前量測不涵蓋更遠下游的所有減速，也沒有實測逐車放行時距。

在同一份末端幾何上另外掃掠兩種分節軸距和矩形車身。等待車、前車皆為小客車時，分節掃掠表允許等待車的停線由 8.75–9.00 m 移至距接縫 5.00 m，條件是前車車頭已到接縫。此前車以長車替換時，停線所需距離較大。這是幾何篩選的結果，仍須在按實際車身與煞停距離逐步控制的即時混合中重驗。 [階段掃掠模型](../research/traffic-merge-staging.mjs)

三種混合的流量 WAPE 均高於 39%，隧道車速 MAE 均高於 5 km/h。相對 SUMO，互斥組的流量 MAE 在兩天增加 7.43／12.81 輛／分鐘（5 分鐘配對區塊 95% 區間為增加 6.53–8.09／8.57–17.08）。額外要求接收空間則增加 9.06／14.22（8.23–9.64／9.89–18.49）。六組即時執行按車輛 ID 逐步重播，完整計分序列吻合。在測得的跨引擎外廓與兩組分節車身掃掠未見重疊。三種控制的安全截步依序為 2／1／0 次，均在 4 月 21 日。

```bash
source .junction-env/activate.sh
dir=.junction-env/results
scene="$dir/ankeng-warmup-holdout/core-4/manifest.json"
data=.junction-env/data/ankeng-20250428-warmup
solo="$dir/ankeng-pre-final-sumo-28/report.json"
for policy in short-final ready-final receiving-final; do
  prefix="$dir/ankeng-final-release-28-$policy-rerun"
  node research/ankeng-sumo-handoff.mjs "$scene" "$solo" "$data" \
    --pre-final --linked-screen "$dir/ankeng-articulated-geometry.json" --linked-policy "$policy" \
    --live-dir "$prefix" --live-rolling-m 4 --live-stop-buffer-m 16 > "$prefix.json"
  node research/ankeng-handoff-attribution.mjs "$scene" "$solo" "$prefix.json" "$prefix" --final-release
  python3 research/engine-field-ankeng-uncertainty.py "$solo" "$prefix.json" --sumo-vs-hybrid --detector downstream
done
```

4 月 21 日輸入沿用前節。逐車放行資料與信賴區間保存在 `.junction-env/results/ankeng-final-release-{21,28}-*-audited.json` 和 `ankeng-final-release-ci-{21,28}-*.json`。掃掠試算保存在 `ankeng-final-release-geometric-staging.json`。

### 安坑末端即時混合的固定與移動等待線

在同一個末端前切面，使用分節與矩形掃掠表、兩側就緒順序、同一出口淨距及相鄰車道交叉路徑防護。固定組始終使用同性質下的固定停線。移動組依前車位置及兩車車型，重新計算獲准提前接近的隊首等待線。所有等待車仍受各自等待線所對應的逐步速度上限。兩組的縱向與車身狀態皆由 Junction C++ 推進，SUMO 使用同一路網與相同的需求及交接。逐步重播從原始幾何再建掃掠表，逐一核對限速、授權、移交及測站結果。 [即時混合](../research/ankeng-sumo-handoff.mjs) · [控制與重播](../research/ankeng-final-staging.mjs)

| 隧道計分 | 4 月 21 日 | 4 月 28 日 |
| --- | ---: | ---: |
| 現地流量（輛／分鐘） | 76.72 | 71.27 |
| SUMO 單跑 | 52.36 | 55.73 |
| 原預測放行混合 | 44.72 | 42.86 |
| 固定等待線混合 | 44.94 | 43.11 |
| 移動等待線混合 | 57.85 | 57.43 |
| 移動等待線流量 WAPE | 25.60% | 19.95% |
| 移動等待線車速 MAE（km/h） | 5.85 | 10.53 |

以 5 分鐘連續區塊重抽 10,000 次，移動相對固定線改善流量 MAE 12.15／13.95 輛／分鐘，95% 區間分別為 10.87–13.02／12.57–15.24。相對 SUMO 單跑，改善量為 5.02／1.43，區間為 4.23–5.60／−1.92 至 5.05。4 月 28 日相對 SUMO 的車速 MAE 改善 0.80 km/h（0.34–1.37）。4 月 21 日的車速差值區間跨零。兩天的候選均高於原定 15% 流量 WAPE 與 5 km/h 車速 MAE 門檻。

同一授權規則下，固定組於授權後至車頭越線的跨道平均時間是 3.43／3.43 秒，移動組降至 1.71／1.51 秒。同道車頭間距由 4.01／3.94 秒降至 1.60／1.70 秒。末端兩側通過量的絕對差仍存在。移動組在 4 月 21 日通過 569／726 輛，4 月 28 日通過 432／639 輛。

四組完整執行無受檢的跨引擎矩形或核心車身重疊，兩種分節掃掠的受檢間隔均未見重疊或無法判定。固定組與 4 月 21 日移動組為零安全截步。4 月 28 日移動組的 4 次截步均在相鄰的 `ankeng-before-1`，來自兩輛車在交叉路徑防護啟用時被限制。後續應核對重車提前接近與相鄰車道的可預見煞停空間。4 月 28 日移動組獨立重跑的報告、交接動作和收據逐位元一致。51 項相關 Node 測試及 5 項 SUMO 封裝測試通過。

```bash
source .junction-env/activate.sh
dir=.junction-env/results
scene="$dir/ankeng-warmup-holdout/core-4/manifest.json"
data=.junction-env/data/ankeng-20250428-warmup
solo="$dir/ankeng-pre-final-sumo-28/report.json"
for mode in fixed moving; do
  prefix="$dir/ankeng-pre-final-staging-28-$mode-rerun"
  node research/ankeng-sumo-handoff.mjs "$scene" "$solo" "$data" \
    --pre-final --linked-screen "$dir/ankeng-articulated-geometry.json" --linked-policy ready-final \
    --final-staging "$mode" --live-dir "$prefix" --live-rolling-m 4 --live-stop-buffer-m 16 > "$prefix.json"
  node research/ankeng-handoff-attribution.mjs "$scene" "$solo" "$prefix.json" "$prefix" --final-release
  python3 research/engine-field-ankeng-uncertainty.py "$solo" "$prefix.json" --sumo-vs-hybrid --detector downstream
done
python3 research/engine-field-ankeng-uncertainty.py "$dir/ankeng-pre-final-staging-28-fixed-rerun.json" \
  "$dir/ankeng-pre-final-staging-28-moving-rerun.json" --live-policies
```

4 月 21 日輸入沿用上一節。輸出保存在 `.junction-env/results/ankeng-pre-final-staging-{21,28}-{fixed,moving}*.json` 與同名會話目錄。

### 安坑相鄰主線的煞停與路徑優先權

4 月 28 日的四次安全截步來自兩輛主線車。一輛車在重車已進入衝突區時只剩 0.25 m 可以前進，速度仍為 10.80 m/s。另一輛車開始遭遇衝突區限制時，重車距該區約 12 m，核心已按兩側預測到達時間安排優先順序。兩案共用移動等待線。候選僅改相鄰路徑的接近或優先規則，原測站需求、交接切面、掃掠幾何及 SUMO 單跑基準保持一致。

- 提早降速 `guarded` 在適用車種進入匯入側衝突區上游 28 m 後，對旁側主線施加以 2 m/s² 接近 2 m/s 的限速曲線。兩天分別對 160、105 輛發出限速。4 月 28 日的主線截步消失，新增兩次匯入側截步。4 月 21 日新增九次截步，包括七次匯入側截步。 [降速控制](../research/ankeng-final-staging.mjs)
- 煞停優先 `braking-priority` 保留原有的幾何互斥與已占用路徑的優先權。當預測已選定一側，但只有另一側在剩餘距離內來不及停住，且另一側有足夠出口空間、符合控制條件時，讓另一側先通過。煞停距離由當前速度、車種煞車上限和當地抓地力計算。此規則在安坑只用於末端相鄰路徑。合成交叉在兩種車輛更新順序均驗證通過。 [路徑規則](../research/corridor-path-conflicts.mjs) · [受控測試](../research/corridor-path-conflicts.test.mjs)

| 隧道及核心指標 | 4 月 21 日 | 4 月 28 日 |
| --- | ---: | ---: |
| 移動等待線 流量 WAPE／車速 MAE／截步數 | 25.60%／5.85 km/h／0 | 19.95%／10.53 km/h／4 |
| 提早降速 流量 WAPE／車速 MAE／截步數 | 26.54%／5.85 km/h／9 | 21.43%／11.24 km/h／2 |
| 煞停優先 流量 WAPE／車速 MAE／截步數 | 25.21%／5.89 km/h／2 | 19.68%／10.37 km/h／0 |

四個候選執行在受檢的核心矩形、兩種分節車身掃掠及跨引擎矩形均未見重疊。分節間隔均可判定。兩天各重播 30,600／24,600 步。提早降速在兩天均增加流量 MAE。煞停優先仍超過 15% 流量 WAPE 及 5 km/h 車速 MAE 的驗收門檻。兩個日期都已用於機制診斷，信賴區間的範圍限各自觀測時段。

以 5 分鐘配對區塊重抽 10,000 次。煞停優先相對同需求 SUMO 單跑，4 月 21 日／28 日分別改善流量 MAE 5.32／1.62 輛每分鐘（95% 區間為 4.47 至 5.87／−1.95 至 5.49）。車速 MAE 的改善為 −0.08／0.96 km/h（−0.19 至 0.06／0.47 至 1.60）。相對原移動等待線，流量 MAE 改善 0.30／0.19 輛每分鐘（0.04 至 0.53／−0.11 至 0.54）。兩種候選維持為可重跑的研究選項。69 項相關 Node 測試與 5 項 SUMO 封裝測試通過。

4 月 21 日剩餘兩次截步來自同一輛主線車。在第一次截步前的決策步，該車需約 23.17 m 才能清空衝突區，下游只提供約 20.55 m。路權判斷因此維持阻擋，當時離衝突入口僅 0.76 m、速率仍為 9.46 m/s。此案顯示下一個受控比較應把「重車搶先時的讓行」與「預見下游沒有足夠接收空間時的提前煞停」分開操弄。

沿用上節的輸入及指令，把 `--final-staging` 改為 `guarded` 或 `braking-priority` 並使用新的 `--live-dir`。原始結果、逐車核對與配對區間保存在 `.junction-env/results/ankeng-pre-final-staging-{21,28}-{guarded,braking-priority-v2}*.json` 及其會話目錄。`-vs-moving-ci.json` 對照原移動等待線，`-vs-sumo-ci.json` 對照同需求 SUMO 單跑。
