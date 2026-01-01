# Junction 同車道機車側向通過

同車道低速通過可在標記的水平直線車道內執行。汽車維持車道中心。機車可在慢車後方開始側移，依可用寬度、車身和安全間距決定是否沿指定側通過，並在區段末端前回正。台灣空拍研究曾分別量測混合車流的側向位置與間距，這裡沿用分開量測的做法。 [Wong、Lee 與 Chen 台灣幹道研究](https://www.jstage.jst.go.jp/article/eastsats/4/2/4_379/_article/-char/en)

## 場景設定與限制

以下欄位屬於 `map.lanes[]`。第一版以兩點的水平直線作局部座標，正向是行進方向，側向偏移正值在左側。啟用區不得與同層已標記的停止線或行穿線相交，高度比對容許 0.30 公尺。場景製作者應確認區段、寬度與規則適用，並查核其他道路或路側障礙。

```json
{
  "filtering": {
    "width_m": 4.5,
    "side": "right",
    "start_s_m": 9,
    "end_s_m": 77
  }
}
```

預設側移速率上限為 0.8 m/s，側移期間前進上限為 4 m/s。先將速度降到上限才側移。啟動條件另含前方 9 公尺內較慢的汽車，預設至少須有 0.5 m/s 速度差的可能性。車道邊緣預留 0.10 公尺，車身側向淨距預留 0.15 公尺，選擇側移或回正時亦核對 0.45 公尺縱向空間。全部參數是合成基準值。以下可選欄位可覆寫參數。

| 因素 | 欄位 |
| --- | --- |
| 速度 | `max_lateral_speed_mps`、`max_filter_speed_mps`、`min_speed_advantage_mps` |
| 間距 | `edge_clearance_m`、`lateral_clearance_m`、`longitudinal_clearance_m` |
| 距離 | `lookahead_m`、`return_margin_m` |

世界保存當步掃過的車身，將其縱向區間與側向範圍共同用於跟車。預測側移會接近周圍車身時維持原位，回正前會在區段末端內停等。`filter_start` 記錄開始側移與目標車，`filter_pass` 以機車車尾越過原前車車頭確認通過，`filter_end` 記錄回正。畫面、回放及感測沿用同一個帶偏移的 `position_m`。輸出速度含側向分量，車身在這個模型仍與直線車道平行。目前的占用模型適用於已宣告的車道範圍，曲線、轉向姿態、相鄰車道互動、幾何碰撞與現地行為校正仍有各自的驗收需求。

### 側移區內的進場車身檢查

場景的 `arrivals.json` 與同步進場都可提供 `entry_lateral_offset_m`。非零偏移限機車、指定側，且須有 `entry_front_s_m`。車身須在側移區內，車頭須位於預留回正距離之前。側移和入場所用寬度為已宣告車道寬與側移區寬度的較小值。入場查核橫向淨距和縱向占用，車身橫向分開且淨距足夠時，可以在同一車道上並排入場。橫向不足或無法確認橫向占用時，依原有入場間距排隊。隊首及每車道每步的入場順序繼續依原規則執行。偏移進場速度受側移上限約束。 [同步進場與保存格式](synchronous-boundary.md#啟用與逐步同步)

## 可重跑的慢車對照

兩組各 110 秒，固定 1 輛慢車、2 輛機車、4.5 公尺寬直線和同一號誌。共用觀測器用連續快照、方向及帶內完整車身判定接近和通過。

| 條件 | 完成旅次 | 確認同向通過 | 機車平均旅行時間 |
| --- | ---: | ---: | ---: |
| 單列跟車 | 3／3 | 0 | 80.9 秒 |
| 啟用側向通過 | 3／3 | 2 | 29.1 秒 |

兩次通過的最小側向車身淨距為 0.525 公尺。旅行時間由到達需求算到旅次完成。單列組的兩組車對在離開觀測帶時仍無可確認結局，幾何觀測器將它們列為截尾。核心事件與幾何觀測的通過計數可獨立核對。這個慢車壓測顯示規則的效果，外推一般道路時間需要不同速率、密度與設施的實測。

另一組 20 分鐘回歸分 18 波送入 90 個代理，全部完成，記錄到 72 次通過。逐步核對範圍、側移速率與各車的矩形占用，未出現重疊。

```powershell
node research/corridor-cli.mjs --compare-filtering
node research/corridor-cli.mjs --filtering | node research/view-scene.mjs --tick 133 --view top | Set-Content -Encoding utf8 filtering.svg
node research/corridor-cli.mjs --export-filtering .\filtering-scene
node research/simulation-server.mjs --manifest .\filtering-scene\manifest.json
```

## 直行、保護右轉與下游回堵

四組合成路口共用 49 筆逐車需求，其中有一輛車在短接收道建立回堵條件。以同一主路號誌和需求，交叉比較車道中央／允許機車側移，以及下游持續綠燈／初段紅燈。其餘 48 輛含 32 筆直行及 16 筆受保護右轉，所有旅次完成，逐步需求帳無違反。

| 條件 | 入口最多待入車數 | 入口累積等待（車秒） | 全部需求排空（秒） | 首個直行綠燈越線數 |
| --- | ---: | ---: | ---: | ---: |
| 下游放行，中央行駛 | 29 | 3,682.3 | 301.8 | 3 |
| 下游放行，允許側移 | 22 | 2,776.0 | 312.8 | 3 |
| 下游回堵，中央行駛 | 33 | 4,470.3 | 320.8 | 0 |
| 下游回堵，允許側移 | 24 | 3,439.5 | 328.1 | 0 |

此案例開啟側移時，入口累積等待少約 23% 至 25%，但全數排空晚 7.3 至 11.0 秒。最小並排車身側距為 0.205 公尺。策略完成的超越為 15／17 筆，幾何觀測包含其他交換順序的車對，因此為 37／39 筆。兩個計數各自保留。四組均未檢出逐幀或步間重疊。回堵側移的標準重播雜湊與原試驗一致。兩段式待轉及現地參數則分開追蹤。 [需求帳與放行測試](../research/corridor-mixed-junction.test.mjs)

### 含行人的出口回堵對照

`node research/corridor-mixed-junction.mjs --pedestrians` 固定機車側移、49 輛車、4 名行人及上游相位。兩組只切換下游初段紅燈。行人相位安排在車輛綠燈前，讓車輛綠燈初段仍遇到行穿線清空。行人占用使兩組各累積 218 車步等待。上下游條件不同時，車輛仍在回堵解除後依原需求離場。

| 出口 | 下游回堵（車步） | 完成汽機車／行人 | 需求排空（秒） |
| --- | ---: | ---: | ---: |
| 開放 | 387 | 49／4 | 328.1 |
| 初段回堵 | 436 | 49／4 | 335.7 |

兩組的車輛及行人帳均守恆，最後沒有留隊。逐幀衝突占用和車身掃掠均無重疊。可加上 `--export <新目錄> --case queued-filtering` 產生共用核心套件，用標準 CLI 或 Studio 重播。 [固定需求案例](../research/corridor-mixed-junction.test.mjs)

```powershell
node research/corridor-mixed-junction.mjs
node research/corridor-mixed-junction.mjs --case queued-filtering --export .\mixed-junction
node research/corridor-cli.mjs .\mixed-junction\manifest.json
```

## 桃園 AMIT-SI 實測的觀測邊界

對 A03-01 的 `AI→CO` 選停止線上游 15 公尺。分析帶沿停止線／出口線中點方向延伸，寬度用停止線的橫向投影約 5.14 公尺。此寬度定義分析帶，實際車道邊界仍須獨立查核。車對須先觀測到機車在汽車後方、前後邊緣相距六公尺以內，並確認其後有縱向並排、側向淨距及機車整部車超前。不同高度、相反行向或先進入觀測時已並排的車對不計。資料中斷、駛出帶外及淨距不確定的情況另外計數。

此分析帶內有 **8 組接近事件，全部截尾**，缺少足以確認通過或退回的完整車對，分率留空。這組資料可檢查事件定義和涵蓋範圍。估計實際通過率還需更完整的觀測與校對車道範圍。 [AMIT-SI 來源與版號](amit-replay.md) · [A03 原始附件](https://dataverse.lib.nycu.edu.tw/file.xhtml?fileId=8793&version=4.3)

```powershell
node research/amit-replay-cli.mjs .\A03\A03-01 --release 4.3 --filtering-strip 15
```

### 用空拍的兩輛機車對照入場

另取 A03-01 第 5,242 步的兩輛 `AI→CO` 機車，以空拍的車長、車寬及投影位置初始化一段控制用直線。兩車縱向投影重疊 **0.41 公尺**，按平行車身近似算出的橫向淨距是 **0.65 公尺**。控制場景以停止線橫向投影 **5.14 公尺**作分析寬度，現地實際車道寬須另量。車輛進場固定相隔一步，第一輛在第二輛提出請求時恰好到達空拍位置。兩組保留相同的車身、縱向位置與輸入速度。

將第二輛車放到中心的對照組等了 **3 步（0.30 秒）**才入場。保留量測橫向位置時當步入場，重疊的兩幀橫向淨距最小 **0.57 公尺**。兩組各完成兩趟，逐步核對進場和離場帳目，兩次各 222 筆的 CLI 重播分別一致。原始空拍車速 **7.02 m/s**，偏移入場採模型既有的 **4 m/s** 上限。此驗收涵蓋這個車對的入場幾何及安全淨距。完整路口的並行發生率、車道與路肩範圍及較高速行為仍需要對照。

```powershell
node .verification/amit-filtering-admission-v1/compare.mjs
node research/corridor-cli.mjs .verification/amit-filtering-admission-v1/measured-pair/manifest.json --actions .verification/amit-filtering-admission-v1/centered-actions.jsonl
node research/corridor-cli.mjs .verification/amit-filtering-admission-v1/measured-pair/manifest.json --actions .verification/amit-filtering-admission-v1/measured-actions.jsonl
```

## 擴大空拍觀測與低速回併檢查

A03 三段與 A05 四段皆使用 4.3 版空拍，雙向各在停止線前設 15、30、45 公尺觀測帶。沿用原車對定義，另記並排期間兩車沿道路的最高採樣速度與機車所在側。比較時每段每方向只取一種窗長，避免重複算到同一對車。A03 的 30 與 45 公尺結果相同，本表用 30 公尺。A05 用 45 公尺。

| 場址、窗長 | 接近車對 | 完成超越 | 確認未超越 | 截尾 | 淨距不明確 | 完成超越中符合低速條件 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A03，30 m | 250 | 67 | 8 | 138 | 37 | 20 |
| A05，45 m | 1,466 | 458 | 153 | 412 | 443 | 90 |

低速條件採並排時汽車最高 2 m/s、機車最高 4 m/s，作為與合成規則比較的診斷範圍。A03 的 67 次都從汽車右側通過，A05 較多從右側（453 次），另有 5 次從左側。觀測帶依停止線橫向投影，量到的是同一觀測帶的超越。確定車身是否始終在同一標線車道、是否跨到相鄰車道，以及與相鄰車輛的淨距，仍需另配現地標線。截尾與不明確車對均保留，無法從本表估計整段道路的鑽縫率。

另以 Junction C++ 跑 27 組配對，共 54 次執行。固定每組的 1 輛汽車、2 輛機車及發車時刻，交叉比較 3.2／3.8／4.5 m、前車期望速度 1.7／3.5／5.0 m/s，以及 50／100／200 ms。啟用組在 3.8 m 和 4.5 m 且前車 1.7 m/s 時，兩輛機車都完成超越，三種步長一致。兩個寬度的最小側向淨距分別為 0.175 和 0.525 m。其餘組合沒有完整超越，所有旅次均完成。

共核對 28,417 個有機車的步間掃掠，未見車身重疊或無法判定。啟用組仍有 8 次安全截步，發生於 3.8 m 的三種步長和 4.5 m 的 50 ms，每次都是原前車在機車完成超越後 0.05–0.50 秒受到隊列限制。這組結果將下一個核心檢查定位在回到中央前的後方縱向空間與可煞停距離。跨車道鑽縫、移動車列間交錯和實車的回併間距待另行驗證。

```bash
source .junction-env/activate.sh
data=.junction-env/data/amit-si-4.3
node research/amit-filtering-coverage.mjs "$data/A03" A03-01 A03-02 A03-03
node research/amit-filtering-coverage.mjs "$data/A05" A05-01 A05-02 A05-03 A05-04
node research/corridor-filtering-sweep.mjs
```

逐車對時序位於 `.junction-env/results/motorcycle-filtering-field-{a03,a05}-kinematics.json`。合成矩陣與截步事件位於 `.junction-env/results/motorcycle-filtering-controlled-verified.json`。 [空拍觀測](../research/amit-filtering-coverage.mjs) · [受控矩陣](../research/corridor-filtering-sweep.mjs)

### 回正時保留後車煞停空間

重播 3.8 m 車道的截步案例。機車開始進入原前車的橫向跟車範圍時，兩次縱向車身淨距分別為 1.02、0.93 m。此案原前車的靜止跟車間距已是 1.70 m。原有車身掃掠容許側移，後車下一步則因縱向空間不足截停。

修正後，機車若將從側向分離移入後車的跟車範圍，須先保有後車的靜止淨距、反應與煞停距離。試算使用後車實際速度、跟車時距（至少一個時間步）、駕駛的制動上限與所在路面的有效抓地力。煞停空間以機車可能立即停住估計。空間不足時維持側向位置，每步重新檢查。原有車身掃掠、車道邊界與區段末端的停等限制仍生效。超越完成事件可先記錄一次，回正完成另外記錄。C++ 批次推進的車輛也將後車狀態保留在逐步占用資料，兩後端的過濾案例逐位元一致。 [回正判斷](../research/corridor-filtering.mjs) · [有效煞停距離](../research/corridor-world.mjs)

| 固定寬度、車速與步長矩陣 | 完成旅次 | 確認超越 | 安全截步 | 掃掠檢查間隔 | 重疊或無法判定 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 原版，抓地係數倍率 1.0 | 162 | 12 | 8 | 28,417 | 0 |
| 修正，抓地係數倍率 1.0 | 162 | 12 | 0 | 28,434 | 0 |
| 修正，抓地係數倍率 0.5 | 162 | 12 | 0 | 29,502 | 0 |

修正版乾地的 27 個停用側移對照組結果完全相同。完成超越的機車旅次增加 0.10–0.40 秒。抓地倍率 0.5 是均勻低抓地的合成試驗。此驗證涵蓋標記直線道內的超越與回正，跨車道鑽縫、實車濕地和現地回併間距仍待驗證。

```bash
source .junction-env/activate.sh
node research/corridor-filtering-sweep.mjs
node research/corridor-filtering-sweep.mjs --grip-scale 0.5
```

結果保存於 `.junction-env/results/motorcycle-filtering-rear-clearance-final.json` 和 `motorcycle-filtering-rear-clearance-grip05-final.json`。乾地結果獨立重跑一致。52 項相關測試通過，含機車側移、混流路口、原生核心與路面狀態。A05-03 既有雙向混合的 C++ 動作及共用影格重播亦核對一致。

### 空拍中的超越後回併淨距

用 A03 的 30 m、A05 的 45 m 觀測帶，從機車車尾越過汽車車頭的第一個影格起，再追蹤同一車對 3 秒。當兩車橫向投影的間隙由大於 0.15 m 降到門檻時，在相鄰兩幀間線性內插，量機車車尾到汽車車頭的縱向距離。只要軌跡中斷、車身離開帶內或車對識別改變，就停止計分。停止線及出口線標註可界定觀測帶，車道分界仍需另外從影像配準。本節量的是兩車重新進入同一橫向跟車範圍的代理指標。

| 同一 0.15 m 門檻 | 低速超越 | 可量到重新進入 | 3 秒持續側向分離 | 截尾 | 其他狀態 | 縱向淨距中位數（範圍） |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| A03 實測 | 20 | 2 | 12 | 6 | 0 | 1.46 m（0.75–2.16） |
| A05 實測 | 90 | 13 | 58 | 11 | 8 | 4.33 m（0.20–7.98） |
| Junction C++，原抓地倍率 | 12 | 12 | 0 | 0 | 0 | 2.72 m（2.30–3.17） |
| Junction C++，低抓地倍率 | 12 | 12 | 0 | 0 | 0 | 3.01 m（2.70–3.44） |

空拍低速分組依沿側通過時汽車最高 2 m/s、機車最高 4 m/s。A05 另外 5 次在超越完成時已落入橫向門檻，3 次在觀測到回併前已失去完整超前位置。15 次可量到的重新進入有 6 次低於控制場景小客車的靜止淨距 1.70 m。A05 的 13 次在重新進入時，汽車速度中位數為 0.19 m/s。受控場景的前車期望速率為 1.7 m/s，缺少可配對的相同車流與空間條件。數值可用於確認變異和選擇情境，現地樣本不足以校正回併參數。

橫向門檻改成 0／0.30 m，低速可量到的重新進入數分別為 10／13 次。A05 低速樣本的縱向淨距中位數在三個門檻下為 1.40／4.33／2.91 m，每個門檻的可觀測車對也會改變。C++ 的三種步長及兩種抓地條件可用同一觀測器重跑，啟用觀測前後的車輛軌跡及原有計分一致。33 項相關回歸通過。

```bash
source .junction-env/activate.sh
data=.junction-env/data/amit-si-4.3
node research/amit-filtering-coverage.mjs "$data/A03" A03-01 A03-02 A03-03 --return-strip 30
node research/amit-filtering-coverage.mjs "$data/A05" A05-01 A05-02 A05-03 A05-04 --return-strip 45
node research/corridor-filtering-sweep.mjs --observe-return
node research/corridor-filtering-sweep.mjs --observe-return --grip-scale 0.5
```

逐車對資料位於 `.junction-env/results/motorcycle-filtering-return-field-{a03,a05}.json`，受控結果位於 `.junction-env/results/motorcycle-filtering-return-controlled*.json`。 [回併觀測程式](../research/filtering-observer.mjs)

## 連續慢車與回併前方的煞停空間

每組固定六輛慢車、兩輛機車及 200 秒觀測。初始汽車車頭距為 7 或 9 m，車流期望速率為 1.2 或 1.7 m/s，另交叉三種車道寬度（3.2、3.8、4.5 m）及三種步長（50、100、200 ms）。每種抓地條件共 36 組，皆配對啟用及停用側移。比較新舊回併規則時只切換前方煞停間距判斷。

原先的回併只為後方車輛留煞停距離。乾地有 18 次機車因前方車列突然進入同一跟車範圍而觸發安全截步。3.8 m、100 ms、9 m 初始車頭距的案例中，首輛機車在約 20.6 秒從 4 m/s 被截停。修正讓機車在移入前方車輛的橫向跟車範圍前先留出靜止淨距、反應與煞停距離。空間不足時維持側移位置。試算以機車速度、有效路面抓地力及駕駛制動上限為準，假定前車可立即停住。 [回併判斷](../research/corridor-filtering.mjs) · [煞停空間](../research/corridor-world.mjs)

| 路面條件 | 安全截步（修正前 → 後） | 觀測到車身完整超越（修正前 → 後） | 修正版機車掃掠間隔 | 修正版重疊／無法判定 |
| --- | ---: | ---: | ---: | ---: |
| 乾地 | 18 → 0 | 108 → 108 | 100,344 | 0／0 |
| 抓地倍率 0.5 | 0 → 0 | 92 → 92 | 102,228 | 0／0 |

所有旅次在 200 秒內完成。3.2 m 的所有組別均無完整超越。乾地單輛機車最多超過四輛汽車。軌跡觀測會逐對計數，核心 `filter_pass` 只記當時明確追蹤的車輛，乾地修正版有 48 筆事件。只用事件會低估連續超越。採用較保守的回併後，3.8 和 4.5 m 的 48 個配對機車旅次相對停用側移，平均時間差接近 0，個別為乾地 −1.0 至 +1.0 秒、低抓地 −1.4 至 +1.4 秒。這段允許側移的區域結束後，前方車列仍可限制機車離場。以上為固定合成需求的結果。實地跨標線的雙車列鑽縫、車縫突然縮小和前方車列起停時的回併待驗證。

```bash
source .junction-env/activate.sh
node research/corridor-filtering-sweep.mjs --queue --observe-return
node research/corridor-filtering-sweep.mjs --queue --observe-return --grip-scale 0.5
```

逐車對、掃掠、旅次與截步資料位於 `.junction-env/results/motorcycle-filtering-queue-200-*.json`，檔名帶 `guard` 的是修正版。修正前的資料使用相同矩陣，只停用前方回併判斷。單慢車的乾地回歸仍量到 12 次超越與 0 次安全截步。 [受控矩陣](../research/corridor-filtering-sweep.mjs)
