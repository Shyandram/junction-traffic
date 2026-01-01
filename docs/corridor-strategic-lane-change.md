# 共用核心的策略換道

Junction 借鑑 SUMO LC2013 將換道意圖和執行分開的做法。車輛依近期速度和剩餘合法距離提早找空檔。目標車道必須仍可到達原目的地。只有目標車道的前後煞停間距及控制條件允許時才開始轉移。若合法區間已不足以完成，車輛沿原路抵達末端匯流。 [SUMO 策略換道](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/lcmodels/MSLCM_LC2013.cpp#L1170-L1272) · [SUMO 前後間距與執行檢查](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/MSLaneChanger.cpp#L1047-L1090)

## 地圖與動力學

在 `map.lane_change_zones` 登錄有明確標線來源的單向區間，也可由 OpenDRIVE 或 Lanelet2 的 `--derive-lane-changes` 產生。兩個不同目標的可換道區可同時存在，核心仍逐一檢查目的地、封閉與間距。以下例子是合成場景。 [OpenDRIVE 標線匯入](map-import.md#由-opendrive-標線生成換道區段) · [Lanelet2 標線匯入](map-import.md#由-lanelet2-共用邊界生成換道區段)

```json
{
  "id": "parallel-window",
  "source_lane_id": "approach",
  "target_lane_id": "target",
  "source_s_m": [15, 285],
  "target_s_m": [15, 285],
  "allowed_types": ["car"],
  "source": "synthetic dashed marking"
}
```

- 同向平行直線可只提供兩側端點，對應區間需等長、同坡度、橫向間距為 3 到 5 公尺。曲線可以另外提供 `station_pairs_m`，以各自車道的三維弧長建立分段對應，兩個區間的總長可以不同。核心拒絕侵入匯流保護區、機車過濾區或近乎同高的其他行車路徑、停止線和行人穿越線的區間，包括來源或目標道路其他區段折返穿過換道區。地圖製作者仍須確認實際標線、鄰接及測站位置。
- 意圖使用 8 秒前視，近期速度在減速時以 5 秒時間常數衰減。開始時以前後車的車距、1 秒反應時間及當地抓地力下的煞停距離作保守篩選。同一步提案固定以引擎車輛順序裁定，先接受的轉移立即預留目標車道的空間。
- 轉移距離取近期速度乘 3 秒和車道間距乘 8 的較大值。以縱向行駛距離驅動五次曲線，兩條車道都預留車身的縱向投影空間。遇壅塞停車時，側向進度也停止。兩側車距及控制都能限制前進。若任一側封閉，核心停止接受新的轉移。封閉生效前已完成預留的車輛沿既定路徑清空兩道。完成後改用目標路徑與其里程，保留原旅次識別碼及目的地。
- 共用觀測輸出實際位置、速度向量、航向及 `lane_change` 進度。事件包含 `lane_change_intent`、`lane_change_blocked`、`lane_change_start` 和 `lane_change_end`。拒絕事件可取得阻擋車輛及量測與需求間距。離線場景能確定性重播，啟用換道的場景目前會拒絕跨程序精確續跑。

汽車可使用 `stopped-queue` 在明確許可區間避開慢車隊尾，並使用同一條路徑可達性、前後間隙與橫移占用檢查。 [匝道回堵避讓對照](incident-response-and-freeway.md#外線直行車避開匝道隊尾)

## 機車主動換道

同一段標線可為汽車及機車分別定義單向換道區，並共用車流占用與間距檢查。機車區段使用 `allowed_types: ["motorcycle"]` 及 `trigger: "slower-leader"`。當前車比騎士的期望巡航速度至少慢 1 m/s，且車尾距離在 `max(8 m, 目前速度 × 3 s)` 內，核心才比較兩道。目標車道在 2 秒後預估的前方空間須多出至少一個機車車身長度。判斷會隨車輛移動更新。台北市區實測研究以周圍車輛的位置和預期交通條件描述機車側移，這裡採用可直接檢查的間距規則。 [Dong 等的台灣機車側移研究](https://doi.org/10.1177/0361198118822820)

機車換道距離取近期速度乘 2.5 秒和車道間距乘 5 的較大值。空間、前後車煞停、封閉、臨時標線及路權仍需通過既有檢查，且兩道都要有續行空間。來源車道前方已停車，或目標車道前方有停放與失能車輛時，該道須有完整的換道距離，避免換道途中受阻並持續占住兩道。換道事件帶 `trigger` 和 `lead_vehicle_id`。上述閾值是初始研究參數。機車沿車道中心轉移，與同車道內並行及鑽縫各有適用的場景。

`minimum_closing_speed_mps` 可選填非負接近速度門檻，使用當步騎士與同道前車的沿道速度差。啟用時，`lane_change_start` 會帶 `source_closing_speed_mps` 供檢查。A04 的 1 m/s 試驗重現了綠燈跨越的次數，尚有紅燈與方向偏差。 [鄰車量測與配對結果](amit-lane-boundary.md#以接近速度檢查跨線)

要研究禁止跨越的區間，場景需明確提供 `prohibited_crossing: { "willingness_probability": 0.25, "seed": 37 }`。`trigger: "slower-leader"` 的汽車和機車各用一個區段設定。用種子、單向區段 ID 和車輛 ID 決定是否接受跨線。車輛在該段遇到慢車且判斷鄰道有通行優勢時，記一筆 `lane_marking_decision`。實際通行仍取決於前後車、施工禁跨、路徑與空間保護。

`lane_marking_crossed` 另記車身中心越過標線的位置及步內時間比例，完整換道仍用 `lane_change_end`。`marking_fraction` 可指定標線在來源到目標中心線之間的位置，介於 0 與 1；省略時依已知車道寬度推導，缺寬度時採中點。原有 Lanelet2 與 OpenDRIVE 匯入器依標線產生許可。施工若同時限制兩種車輛，應引用兩個區段 ID。 [合成對照](traffic-controls-and-compliance.md#實線遵守與施工禁跨) · [A04 空拍與閉環比較](amit-lane-boundary.md#機車換道與實線跨越對照)

### 開始換道前檢查清空空間

在機車 `slower-leader` 區段設定 `commitment_policy: "keep-clear-v1"`，開始換道前會同時要求來源、目標車道能容納完整轉移距離及單步餘量。檢查包括當步前車、適用控制和車身縱向空間，目標車道按兩道里程對應換算距離。可用距離不足時回報 `source_clearance` 或 `target_clearance`，並保留實測與所需間距。概念可與 SUMO 的路口清空機制對照。 [SUMO 路口清空規則](https://sumo.dlr.de/docs/Simulation/Intersections.html)

`compact-keep-clear-v1` 也檢查完整清空空間，但改用較短的五次曲線轉移。直線段以五次曲線的最大側向斜率推算最短轉移距離。曲線段逐段考慮兩道方向、位移和里程比例，將航向相對來源車道切線限制在 30° 內。採用此幾何下限與近期速度乘 2 秒的較大值。這兩組都是研究設定，若新車或管制在換道開始後進入路徑，核心仍按當步約束減速。開始事件另帶 `commitment_policy` 和 `transfer_distance_m`。 [A04 清空距離與跨線停留對照](amit-lane-boundary.md#清空空間與短距換道)

無 `trigger` 的小客車換道區也可用 `keep-clear-v1` 和 `compact-keep-clear-v1`。兩道都必須留出完整轉移空間和額外一步行程，才會從意圖轉為雙道預留。短距模式可選用 `maximum_lateral_speed_mps` 限制側移速度，原有目標道前後間隙、道路管制與掃掠檢查仍生效。 [安坑兩日對照](ankeng-lane-distribution-results.md#小客車短距換道)

短距方案可選填 `maximum_lateral_speed_mps`，量度速度在來源車道切線法向的分量。核心將路徑分成 16 段，用側向位移斜率與兩道方向的保守上界換算各段可用的縱向速度，再以可用煞車力及固定步長向前檢查能否及時減速。決策步無法減到可行入場速度時回報 `lateral_speed_entry` 和 `max_entry_speed_mps`。換道中持續用當步抓地力限制煞車，抓地力若突然下降，車輛依當步可用煞車力減速。這個限制屬於沿既定路徑的速度規劃。 [沿指定路徑規劃速度的研究](https://jebobrow.eng.uci.edu/sites/default/files/IJRR1985.PDF)

`pace_lateral_entry: true` 允許機車在兩道空間與路權都通過檢查、只剩入場速度過高時，先沿原車道減速。此步的拒絕事件帶 `pacing: true`，車身仍沿原車道跟車。下一步會重新檢查鄰車、路權和完整清空空間，再決定是否開始轉移。 [空拍側向速度與配對試驗](amit-lane-boundary.md#側向速度與入場減速)

換道區可選 `gap_policy: "relative-braking-v1"`。目標道鄰車在移動時，對前後兩對車分別計算淨距。前車立即以實例的煞車減速度減速，後車維持一秒原速後開始煞車。檢查從當下到兩車都停止之間的最大追近距離，並加上後車靜距，包含兩車速度相等時可能出現的中途峰值。煞車力依當下抓地力調整，換道車的速度與減速度取對應目標車道里程的保守界限。停車、固定障礙與失效車輛沿用原間距判定，雙道續行空間、側向速度與車身掃掠限制繼續生效。前車煞車能力也用於 SUMO 的縱向跟車，此處將兩車煞停距離用於 Junction 的換道決策。 [SUMO 跟車模型](https://sumo.dlr.de/docs/Car-Following-Models/index.html)

### 車身掃掠驗證

驗證可逐步比對相鄰兩幀的有向車身矩形和高度區間。車身中心和尺寸按時間線性內插，航向沿最短角度內插。固定航向與尺寸時，以分離軸求四個水平投影同時重疊的時間，再與高度重疊時段取交集。航向或尺寸變動時，使用平移量和外角運動上界判斷區間能否排除，再細分其餘區間。細分到上限且無法確認者記為不確定。報告分開記錄換道中的取樣重疊、兩步間的重疊及不確定區間。 [掃掠幾何與驗證](../research/continuous-footprints.test.mjs) · [連續有向包圍盒檢測研究](https://diglib.eg.org/items/13aac165-e652-4c78-a0a6-0b42305f0753)

## 臨時施工標線

已確認的施工標線可以在同一份地圖覆加 `lane_change_restrictions`。每筆引用一個單向 `zone_id`，有來源、開始步與解除步。`source_s_m` 使用來源車道的三維弧長，省略時涵蓋該換道區全段。下面在場景第 0 至第 209 步禁止跨越區段中的 15 至 40 公尺。

```json
{
  "id": "partial-work",
  "zone_id": "lanelet2-mark:111:22:23",
  "source_s_m": [15, 40],
  "tick": 0,
  "until_tick": 210,
  "source": "synthetic temporary construction marking"
}
```

每個新提案檢查換道全長及兩端車身餘裕。只要和一筆生效規則重疊，就延後換道，並以 `lane_change_blocked` 的 `reason: "temporary_marking"` 和 `restriction_ids` 回報。其他條件許可時，車可沿原車道駛過受限區，再評估剩餘距離。已開始換道的車保留原有兩道空間並完成，仍接受原有的障礙與安全車距檢查。新增管制只收緊既有換道許可。實際有交通錐、車道封閉或其他障礙時，場景需同時描述其占用或封道。

第零幀和後續觀測的 `active_lane_change_restriction_ids` 顯示當步生效規則。第零步以狀態表達已生效的限制。之後的 `lane_change_restriction_activated` 與 `lane_change_restriction_released` 附 `restriction_id`、`zone_id`，以事件 `tick` 表示狀態切換。換道仍使用該次決策開始時的 `decision_tick`。有多筆施工規則重疊時，任一筆有效即維持限制。

```powershell
node research/corridor-work-zone-demo.mjs
node research/corridor-work-zone-demo.mjs --case mid-transfer --export .\demo-work-zone
node research/corridor-cli.mjs .\demo-work-zone\manifest.json
```

三組沿用同一 Lanelet2 匯入地圖和兩筆需求，均完成旅次。原始標線組第一車於局部里程 3.95 公尺開始換道。局部管制 15 至 40 公尺時，該車在 43.95 公尺開始，當時管制仍生效。雙向限制在第 6.0 秒生效時，首車已開始換道，仍於第 7.5 秒完成。後到車保持原車道。這是合成試跑，施工時段、範圍及標線依場景來源設定。

## 配對結果

每種條件的兩組使用同一份旅次，步長為 0.1 秒。原路徑在約 315 公尺開始沿末端收束線側移。策略換道允許在 15 到 285 公尺內先行轉入目標車道。開始與完成位置是來源車道里程。

| 目標空檔 | 固定路徑首次側移（m） | 策略換道開始（m） | 策略換道完成（m） | 各組完成旅次 |
| --- | ---: | ---: | ---: | ---: |
| 提早可用 | 315.59 | 147.45 | 184.65 | 2/2 |
| 較晚可用 | 315.59 | 221.85 | 259.05 | 2/2 |
| 持續受阻 | 315.45 | 走原末端收束 | 走原末端收束 | 2/2 |

六組共比對 2,390 個兩車皆在場的畫面，取樣時刻的有向車身矩形沒有重疊。持續受阻的兩組在末端匯流各有兩次既有緊急位移限制事件。測試也涵蓋同時搶佔、出口封閉、雙向權限、立體交叉及不同起算里程。

這是機制驗證。工程時距和換道長度尚未用實地軌跡校正。安坑 4 月 21 日模型中，收束後三道的最長連續直線各約 45、53.7、45 公尺。在 14 m/s 下，直線轉移需要約 48.3 公尺，因此需以曲線里程對應驗證相鄰車道。 [安坑實地評估設計](ankeng-lane-distribution-design.md)

國土測繪中心的開放圖層提供道路中線與路段欄位，可作線形對位。高公局標準圖提供標線判讀依據。這兩項資料的公開欄位與圖樣都未列出安坑當日的實際虛實線範圍。 [國道道路中線圖層](https://data.gov.tw/dataset/73232) · [高公局標線標準圖](https://www.freeway.gov.tw/publish.aspx?cnid=1274)

```powershell
node research/corridor-lane-change-demo.mjs
node research/corridor-lane-change-demo.mjs --export .\lane-change-early --case early
node research/corridor-cli.mjs .\lane-change-early\manifest.json | node research/view-scene.mjs --tick 138 --view oblique | Set-Content -Encoding utf8 .\lane-change.svg
```

匯出時可選 `early`、`late` 或 `blocked`，加上 `--fixed` 可匯出同需求的固定路徑組。斜視與第一人稱可由同一個正在換道的核心影格產生，第一人稱使用 `--view ego --agent merging-car`。

## 曲線與不等弧長

`station_pairs_m` 的每列依序為來源車道與目標車道的三維弧長里程，整表須遞增並包含雙方的區間端點。核心以兩條中心線頂點及對應表節點切分幾何，驗證同向、橫向間距與高程。每段弧長比例須在 0.85 到 1.15 之間。相鄰切線差異和約 10 公尺內的方向變化上限均為 8°，雙道高程差上限為 0.25 公尺。曲線車身預留在兩條車道分別以自己的里程計算，並額外加 0.75 公尺的縱向幾何餘量。這些數值是目前模型的工程界線。

轉移位置由同時對應的兩條中心線以五次曲線插值，速度及航向由對應切線與側移率取得。完成時使用目標里程與局部弧長比例接上目標路徑。中心線在測繪折點處仍是分段線性，曲線方向及速度向量的解析度受地圖節點限制。

合成彎道的來源和目標合法區間分別長 251.72 m 和 245.98 m。各組使用相同的兩筆需求及 0.1 秒步長。

| 空檔 | 來源開始里程（m） | 切換時來源 → 目標里程（m） | 策略組抵達共用出口時間變化 |
| --- | ---: | ---: | ---: |
| 提早可用 | 130.65 | 167.85 → 164.02 | 晚 0.2 秒 |
| 較晚可用 | 183.45 | 220.65 → 215.62 | 晚 0.1 秒 |
| 持續受阻 | 沿原末端收束 | 沿原末端收束 | 0 秒 |

各組完成原來的兩筆旅次，六組共 2,374 個兩車在場畫面未檢出車身矩形重疊。兩次換道後的里程與已知弧長比例相符，切換步的車身中心移動約 1.173 公尺。這些是取樣結果及合成彎道的數值檢查。

```powershell
node research/corridor-curved-lane-change-demo.mjs
node research/corridor-curved-lane-change-demo.mjs --export .\lane-change-curve --case early
node research/corridor-cli.mjs .\lane-change-curve\manifest.json | node research/view-scene.mjs --tick 124 --view oblique | Set-Content -Encoding utf8 .\lane-change-curve.svg
```

安坑的兩個候選曲線已通過相同的幾何編譯。共用出口群組也通過路由檢查，換到相鄰車道後可經另一條隧道車道抵達同一斷面。候選區間目前用於離線診斷，實地評分仍待核對歷史標線。 [安坑候選區間與重跑方式](ankeng-lane-distribution-design.md#閉迴路接入)

## 共用出口斷面

地圖以 `destination_groups` 定義可抵達同一處的終點車道。成員需為無後繼的車道，終點須在同一橫向斷面。驗證允許最多 1 公尺的縱向差、0.75 公尺的高程差及 20° 的末端方向差，用於相容匯入圖資的微小誤差。

```json
{ "destination_groups": [{ "id": "outlet", "lane_ids": ["outlet-left", "outlet-right"] }] }
```

旅次仍以 `end_lane_id` 指派初始路徑，只有帶 `destination_group_id` 才可改派同群組端點。合法換道或封路改道會先找能到既有指派端點的路徑，再依地圖中的群組成員順序尋找可達的替代端點。車輛觀測同時輸出 `destination_group_id`、`preferred_end_lane_id` 和 `assigned_end_lane_id`。完成事件的 `end_lane_id` 為實際抵達車道。

含群組的外部車流可透過精確快照保留原偏好和實際路徑。舊版只儲存單一終點的搬移格式會拒絕含群組車輛的快照。啟用換道時仍使用確定性離線重播。

四組合成對照使用相同旅次。基準停用側向轉移，策略組允許在明確標記的平行區間換道。

| 兩道出口條件 | 固定路徑完成（左／右） | 策略換道完成（左／右） |
| --- | ---: | ---: |
| 左右開放 | 1／1 | 0／2 |
| 左道封閉 | 0／1 | 0／2 |

封閉左道的固定組有一筆旅次在觀察窗內仍未到達。策略組保留同一筆左道優先需求並從右道完成。四組共檢查 1,360 個兩車在場的取樣，未檢出車身矩形重疊。

```powershell
node research/corridor-destination-group-demo.mjs
node research/corridor-destination-group-demo.mjs --export .\outlet-closed --close-preferred
node research/corridor-cli.mjs .\outlet-closed\manifest.json
```

加上 `--fixed` 可匯出同一份需求的固定路徑組。兩個封閉左道的封裝場景已以共用核心離線重播，旅次檔逐位元相同。
