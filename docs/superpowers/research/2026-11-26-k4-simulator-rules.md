# K4：其他模擬器如何建模路口決策與隨機性

日期：2026-11-26。這是 G27 的知識調查，不做決定。只用公開文件。

## 0. 來源與讀法

| 模擬器 | 讀了什麼 | 版本 |
|---|---|---|
| SUMO | 官方文件原始檔（GitHub `docs/web/docs/`，tag `v1_28_0`），`src/microsim/MSVehicle.cpp`（同 tag），以及本機 `sumo --help` 與 `sumo --save-template` | 1.28.0 |
| PTV Vissim | 線上說明 <https://cgi.ptvgroup.com/vision-help/VISSIM_2024_ENG/>，各頁網址見下文 | 2024 版說明 |
| Aimsun Next | 線上使用手冊 <https://docs.aimsun.com/next/latest/UsersManual/> | 2026-11-26 讀取時的 latest（首頁標示 Aimsun Next 26） |
| CORSIM | FHWA Traffic Analysis Toolbox Vol. IV 附錄 A <https://ops.fhwa.dot.gov/trafficanalysistools/tat_vol4/app_a.htm> | – |
| SimTraffic | TxDOT 手冊的工具描述 <https://www.txdot.gov/manuals/des/tsp/chapter-4-traffic-analysis-methodology--tools--and/4-3-analysis-tool-description-and-selection-method/4-3-10-simtraffic.html> | – |
| HTSS（臺灣） | 《臺灣公路容量手冊》2011 年版附錄（運研所；淡江大學網站副本，見 K2 §0） | 第 3 版 HTSS |

**標記。**
- [cited]：文件原文。引號內是英文原句的短摘，其他是摘要。
- [source]：從 SUMO 原始碼讀出。
- [推導]：由文件推出，文件本身沒有寫。
- 「未找到公開文件」：在上述公開文件中找過，沒有找到。
- 「本次未查」：沒有去找。

**SUMO 的既有整理。** 已在 `docs/engine-sumo-strategy.md` 與 `docs/car-traffic-parity-results.md` 整理的 SUMO 內容，這裡只摘要並註明出處。

---

## 1. 總表：各決策在各模擬器中的形式

| 決策 | SUMO 1.28 | Vissim 2024 | Aimsun Next | CORSIM／SimTraffic／HTSS |
|---|---|---|---|---|
| 黃燈停或過 | 確定：能在停止線前煞停就停，否則通過（§2.2） | 可選：連續判斷（常態隨機變數）或一次決策（logistic，α、β1、β2） | 確定：黃燈前段視同綠燈，後段（Red Percentage）以一般減速度煞停 | CORSIM、SimTraffic：未找到公開文件；HTSS：未找到 |
| 停車位置 | `jmStoplineGap` 預設 1 m，固定值 | 靜態障礙前的停止間距 ax 預設 0.5 m，固定值 | 號誌群組可依車種設不同停止線 | HTSS：每車隨機分配「相對於前方停車所願意停等之位置」 |
| 綠燈起動 | `startupDelay` 每 vType 一個固定值，預設 0 | 起動反應時間分布（time distribution），未選時為 0 s | 「Reaction time at traffic light」與「Reaction time at stop」，可依車種設定 | HTSS：平均起動時間設在綠燈後 1 秒；CORSIM：放行車頭距隨機分配 |
| 闖紅燈 | `jmDriveAfterRedTime`、`jmDriveAfterYellowTime`，每 vType 固定門檻 | 未找到獨立參數；一次決策的 logistic 會產生闖黃燈與紅燈 | 未找到公開文件 | 未找到公開文件 |
| 無號誌讓路（間距接受） | `jmTimegapMinor` 預設 1 s；`impatience` 隨等候時間成長 | 衝突區 front gap、rear gap 預設 0.5 s，可依車種設，固定值 | 間距從 MaximumGap 隨等候時間降到 MinimumGap；安全邊際因子依車種，截斷常態 | HTSS：依車種與衝突型態的確定臨界間距；CORSIM：時間相關的隨機過程 |
| 違規或忽略優先權 | `jmIgnoreFoeProb`，每個步長重抽 | 速度誤判分布：每車固定分位數 | 未找到公開文件 | 未找到公開文件 |
| 讓行人 | `jmCrossingGap` 預設 10 m，固定值 | 衝突區 Minimum gap blocking 預設 3.0 s（行人也用） | 行人穿越區是讓路模型中的衝突；接近時只判斷區內有沒有行人（§4.6） | HTSS 不模擬行人衝突 |
| 側向與機車 | 子車道模型，`minGapLat` 預設 0.6 m，`lcSigma` 預設 0 | 同車道內超越；最小側向距離乘以 z，z 為常態（平均 1.0、標準差 0.15，限於 0.5～1.5） | 非車道式行為，側向淨距依車種為分布 | HTSS：機車只能用外側慢車道 |
| 借對向超車 | 有，150 m 前視（`docs/engine-sumo-strategy.md`） | 需畫出 passing lane；超車意願來自期望速度差 | 雙向雙車道超車模型 | 本次未查 |
| 卡死處理 | 預設 300 s 後 teleport（`--save-template` 值） | 變換車道等候超過 Diffusion time 後移除車輛 | 未找到公開文件 | 本次未查 |
| 每車的個人特質 | 只有 speedFactor 每車抽一次；其他參數每個 vType 一個值 | 加速度、W74 跟車距離等各用一個常態隨機值（平均 0.5、標準差 0.15，限於 0～1）；文件沒說是否同一次抽樣、是否每車固定。速度誤判的分位數明寫每車固定 | 車種參數「幾乎都」是截斷常態，每車抽一次 | CORSIM、SimTraffic：每車隨機分配 10 種駕駛類型之一 |

---

## 2. SUMO 1.28.0

### 2.1 每車的隨機性

**speedFactor** [cited，`Definition_of_Vehicles,_Vehicle_Types,_and_Routes.md`]：
- 每輛車抽一個 speedFactor，乘上速限。
- 可用 `norm(mean,dev)` 或截斷常態 `normc(mean,dev,lo,hi)`。
- 小客車預設 `normc(1,0.1,0.2,2)`，約 95% 在速限的 80%～120% 之間。
- 依 vClass 的預設 speedDev：passenger、pedestrian、bicycle 為 0.1；truck、trailer、coach、delivery、taxi 為 0.05；軌道與緊急車輛為 0；其他 0.1。
- 1.0.0 版以前預設 speedDev 是 0。

**sigma** [cited]：
- Krauss、SKOrig、PWagner2009 的「driver imperfection」，預設 0.5，範圍 [0,1]。
- 這是每步的隨機減速（dawdling），不是每車固定的特質。
- `sigmaStep` 可把更新頻率與步長脫鉤。

**vTypeDistribution** [cited]：
- 可依機率從多個 vType 中選一個。
- 工具 `createVehTypeDistribution.py` 可以「vary multiple vType parameters independently of each other」。

**driverstate 裝置** [cited，`Driver_State.md`]：
- Ornstein–Uhlenbeck 過程產生感知誤差，加到跟車模型的距離與速度差輸入上。
- awareness 預設 1.0，也就是預設不產生誤差。
- 時間尺度與噪音強度隨 awareness 變化。

**[推導]**
- 除了 speedFactor，SUMO 的行為參數都附在 vType 上，同一 vType 的所有車共用一個值。
- 要讓每個駕駛有不同的黃燈或間距門檻，只能把駕駛拆成多個 vType，再用 vTypeDistribution 抽。抽到的是離散的類型，不是連續分布。
- 要讓多個參數一起變化（同一個潛在人格），需要自己產生 vType。`createVehTypeDistribution.py` 的說明是獨立抽樣。

### 2.2 黃燈與紅燈 [source]

`MSVehicle.cpp`（v1_28_0）：
- 第 2804 行：黃燈或紅燈時，停車減速度取 `MAX2(MIN2(gTLSYellowMinDecel, emergencyDecel), maxDecel)`。
- `--tls.yellow.min-decel` 的預設值是 3（`sumo --save-template`）。
- 第 2807 行：`canBrakeBeforeStopLine` 判斷以這個減速度能否在停止線前停下。
- 第 2935 行：只有在黃燈或紅燈、能在停止線前煞停、而且不忽略紅燈時，才停車。
- 第 3779～3784 行（另一條路徑）用 `maxDecel` 判斷能否煞停。

**[推導]** SUMO 的黃燈是確定規則：能停就停，不能停就過，沒有選擇機率。這與 `docs/car-traffic-parity-results.md` 第 560 行的裁定 T13-h 一致。

**闖紅燈參數** [cited 與 source，`MSVehicle::ignoreRed`，第 7610～7650 行]：
- `jmDriveAfterRedTime`：紅燈開始後少於這個秒數時，可以闖紅燈。設定後黃燈一律通過。
- `jmDriveAfterYellowTime`：黃燈開始後少於這個秒數時，可以闖黃燈。
- 兩者都是每 vType 的固定門檻。「too fast to brake」的車無論如何都會通過。
- `jmDriveRedSpeed`：闖紅燈時的最高速度。

### 2.3 路口模型參數 [cited，同上文件「Junction Model Parameters」]

| 參數 | 預設 | 意義（摘要） |
|---|---|---|
| jmCrossingGap | 10 m | 行人離衝突點多遠時車可以通過 |
| jmIgnoreKeepClearTime | −1 | 累積等候時間超過此值後，可駛入可能堵塞的路口 |
| jmIgnoreFoeProb | 0 | 以此機率忽略有優先權的對向車；「The check is performed anew every simulation step」 |
| jmIgnoreFoeSpeed | 0 | 只忽略速度不高於此值的對向車 |
| jmIgnoreJunctionFoeProb | 0 | 以此機率忽略已進入路口的對向車，每步重抽 |
| jmSigmaMinor | sigma | 通過次要連結時的 dawdling |
| jmStoplineGap | 1 m | 優先或號誌停止線前的停車距離 |
| jmStoplineGapMinor | 0 m | 非優先停止線前的停車距離 |
| jmStoplineCrossingGap | 1 m | 行人穿越道前的停車距離 |
| jmTimegapMinor | 1 s | 在優先車前後通過的最小時間間距 |
| jmAdvance | 1 | 對向車已在路口內時，可否向衝突點前進 |
| jmExtraGap | 0 m | 合流或交叉時的額外間距 |
| jmStopSignWait | 步長 | 停車再開或紅燈右轉的最短停車時間 |
| impatience | 0 | 見下 |

**impatience** [cited]：
- 值 = `MAX(0, MIN(1, baseImpatience + waitingTime / timeToMaxImpatience))`。
- 值為 1 時，駕駛會使用任何「safe」的間距，即使優先車必須盡力煞車。值為 0 時，不做任何會迫使他人減速的動作。
- 行人的 timeToMaxImpatience 寫死為 120 s。
- **預設值不一致。** 文件說 `--time-to-impatience` 預設 180 s；`sumo --help` 的說明文字寫「defaults to 300」；`--save-template` 輸出的值是 180。實際預設值應以 180 為準 [推導]。

**[推導]**
- `jmIgnoreFoeProb` 每步重抽。1 s 步長下，等 10 秒的車有 10 次機會忽略優先車。違規率會依步長與等候時間變化，而且不是駕駛的固定特質。
- impatience 是 SUMO 唯一以等候時間移動行為的機制。它是線性成長，只有一個斜率，對所有車相同。

### 2.4 停車位置與起動

- `jmStoplineGap` 1 m 是固定值，沒有分布。專案發現，這 1 m 是 SUMO 首車時間差距的主因：設為 0 後，與 Junction 的差距減少 65～73%（`docs/engine-field-validation-results.md` 第 286 行）。
- `startupDelay` 預設 0，每 vType 一個值（`Definition_of_Vehicles,_Vehicle_Types,_and_Routes.md` 第 471、828 行）。

### 2.5 其他（摘自 `docs/engine-sumo-strategy.md`）

- **碰撞處理**：none、warn、teleport（預設）、remove。
- **卡死**：`--time-to-teleport` 預設 300 s。
- **路口堵塞**：`--ignore-junction-blocker` 預設 −1（從不忽略）。
- **子車道模型**：
  - 側向位置限於 ±車道寬/2。
  - `minGapLat` 預設 0.6 m。
  - `lcSigma`（側向位置誤差）預設 0。
- **借對向超車**：前視 150 m；只限單一前進車道（緊急車輛除外）；死鎖等 1 s。
- **窄路雙向邊**：1.27.0 版起，小客車可以使用雙向窄邊（bidi edge）。
- **單向輪放號誌**：alternateOneWay 號誌配置；全紅時間由 computeEscapeTime 計算。

---

## 3. PTV Vissim 2024

### 3.1 黃燈（Signal Control 分頁）[cited]

網址：`…/Content/4_BasisdatenSim/FahrverhaltensparameterLichtsignalanlagen.htm`

**Continuous check（連續判斷）。**
- 車輛假設黃燈只會再亮 2 秒，每個步長重新決定停或過。
- 若最大減速度無法停在停止線，或需要的減速度超過 4.6 m/s²，則不煞車。
- 若以目前速度兩秒內無法通過號誌頭，則煞車。
- 介於兩者之間時，「Using a normally distributed random variable, Vissim decides whether or not the driver will brake」。

**One decision（一次決策）。**
- 決定後維持到車輛越過停止線。
- 機率 p 用 logistic 迴歸，變數是車速 v（m/s）與到停止線距離 dx（m）。
- 預設係數「based on empirical data」：Alpha 1.59、Beta1 −0.26、Beta2 0.27（僅供參考，不作參數）。
- 係數越大，越容易停。
- 說明頁建議用 One decision 以得到「most accurate results」。
- 說明頁的公式以圖片呈現，本次沒有讀到公式本身。

**Red-amber。** 可設為 Go（同綠燈）或 Stop（同紅燈），用來表達各國差異。

**起動反應時間。** 「Reaction time distribution」是號誌變為 Go 到停止線上游第一輛車開始移動的延遲。沒選分布時是 0 s。

**停止線附近的安全距離縮減。** 在停止線上游 100 m 到下游 100 m 之間，安全距離乘以 0.6（預設）。

### 3.2 跟車的每車隨機值 [cited]

**Wiedemann 74**（`…/FahrverhaltensparameterFolgeverh_Wied74.htm`）：
- 平均停止間距 ax 預設 2.0 m，加上 −1.0～+1.0 m 的常態擾動（平均 0、標準差 0.3 m），即「stochastic smearing」。
- 安全距離公式中的 z 屬於 [0,1]，常態，平均 0.5、標準差 0.15。

**Wiedemann 99**（`…/FahrverhaltensparameterFolgeverh_Wied99.htm`）：
- CC0 停止間距「No stochastic variation」。
- CC1 是「Gap time distribution」：車頭時距從分布中抽。
- CC8、CC9 是起步與 80 km/h 時的加速度，再加上 z（常態，平均 0.5、標準差 0.15）。

**加速度與減速度函數**（`…/StochastischeWerteverteilung.htm`）：
- 非重車的最大加速度由一個隨機值決定：常態，平均 0.5、標準差 0.15，限於 [0,1]，在最小、中位、最大曲線間內插。
- 重車改用功率重量比，範圍 7～30 kW/t。

**期望速度分布**（`…/BasisdatenWunschgeschw_verteil_verw.htm`）：
- 經驗分段線性分布。
- 「Desired speed distributions are defined independently of vehicle type」，經由車輛組成指派。

**Wiedemann 架構**（`…/DasVerkehrsflussmodellnachWiedemann.htm`）：
- 四種駕駛狀態，門檻是速度差與距離的函數。
- 「The perception of speed differences as well as the desired speed and safety distance kept vary across the driver population」。

### 3.3 駕駛錯誤（Driver Errors 分頁）[cited]

網址：`…/Fahrverhaltenspar_Fehlverh.htm`

- **暫時不注意。** 有機率與持續時間。期間只對緊急煞車反應。
- **分心導致的側向偏移。** 每秒的分心機率，加上持續時間分布與偏移角分布。分心期間忽略號誌頭、優先規則、衝突區與停車標誌。
- **速度誤判。** 誤判因子是一個經驗分布。「The fractile for this factor is constant for each vehicle during its entire time in the network」，所以有些車永遠高估，有些永遠低估。
  - 作用於衝突區、優先規則的間距計算，以及借對向超車。
  - 因子不等於 1 的車，在衝突區會忽略他車的加減速。
- **路口的不注意。** 可以用減少感知的互動物件數來模擬。

**[推導]** 速度誤判的「每車固定分位數」是本次讀到的文件中，唯一明確把間距接受做成每個駕駛固定特質的機制。

### 3.4 衝突區與優先規則 [cited]

網址：`…/Content/5_Netzbearbeiten/Konfliktflaechen_Attr.htm`

- **Front gap**（合流與交叉）預設 0.5 s；**Rear gap**（交叉）預設 0.5 s。兩者都可依車種設定。
- **Safety distance factor**（合流）可依車種設定。
- **Minimum gap blocking** 預設 3.0 s，行人也用它決定是否在優先車前進入。
- **Visibility**：次要方向在多遠能看見主線車。
- **Anticipate routes**：讓路車中考慮主線車路徑的百分比。
- **Avoid blocking the minor flow**：主線車中檢查下游空間的百分比。
- **Avoid blocking the major flow**：預設開啟。

**[推導]** 衝突區的間距門檻是依車種的固定值。隨機性只透過速度誤判（§3.3）與上述百分比進入。**在所讀頁面中，未找到**讓臨界間距隨等候時間下降的機制。

### 3.5 側向行為（Lateral 分頁）[cited]

網址：`…/FahrverhaltensparameterQuerverhalten.htm`

- 可允許同車道內左側或右側超越（非車道式交通），也可依被超越的車種設例外。
- 最小側向距離：0 km/h 時 0.2 m、50 km/h 時 1.0 m，中間線性內插。
- 這個距離再乘以 z：常態，平均 1.0、標準差 0.15，限於 [0.5,1.5]。
- 「Diamond shaped queuing」：排隊時以菱形代表車輛，用於自行車等交錯排隊。
- 換位需要的最小碰撞時間收益預設 2 s。

### 3.6 車道變換、借對向與卡死 [cited]

- **車道變換**（`…/FahrverhaltensparameterFahrstreifenwechsel_bearb.htm`）：
  - 安全距離縮減因子預設 0.6。
  - 合作煞車的最大減速度預設 −3 m/s²。
  - 「Diffusion time」：為了必要的變換車道等候到此時間，就從路網中移除車輛，並寫入警告。
- **借對向超車**（`…/Content/5_Netzbearbeiten/Fzgverkehr_Ueberholen_mod.htm`）：
  - 期望速度明顯高於前車時才想超車。門檻「0 m/s to 4 m/s, normally distributed, around mean value 2 m/s」。
  - 需要畫出 passing lane，並看得到足夠的對向空檔。
  - 「The vehicle width is not considered」。

### 3.7 駕駛行為參數組 [cited]

網址：`…/Fahrverhaltensparameter_def.htm`

- 預設參數組：Urban（motorized）、Slow lane rule、Outside of city、Footpath、Cycle path，以及三種 AV（CoEXist）。
- 「For each vehicle class, you can assign a driving behavior parameter set to a link behavior type」。
- **[推導]** 行為參數組是「車種 × 路段類型」的查表。這是以情境（路段類型）切換整組行為的機制，但切換的是整組，不是分布的移動。

---

## 4. Aimsun Next

### 4.1 每車的隨機性 [cited]

網址：`…/VehicleTypeEditing.html`

- 「Almost all parameters are defined using a truncated normal distribution」，例如最大期望速度給平均、標準差、最小、最大。
- **Speed acceptance**：「level of goodness」或速限接受程度，大於 1 表示超速。
- **安全邊際因子**：「a multiplier, with a truncated normal range」，乘在路口間距接受的安全邊際上，「by vehicle type and, within each type, by vehicle too」。
- **側向淨距**：依車種的分布，兩車最小側向間距是兩者之和。
- **雙向超車的安全邊際**：截斷常態。

**亂數種子**（`…/MicrosimulationModellingVehicleMovement.html`，Random Seeds）：
- Vehicle Generation 種子產生每輛車的屬性，包括「maximum give-way time」。
- 「by setting a deviation of 0 … it will always use the mean value」。

### 4.2 反應時間 [cited，同頁]

- **Driver Reaction Time**：
  - 可固定（等於步長），也可依車種給離散機率分布。手冊範例為 0.6／0.7／0.8 s，機率 0.2／0.7／0.1（僅供參考，不作參數）。
  - 每車固定，可依路段加上變動量。
- **Reaction time at stop**：停止的車對前車起動的反應。
- **Reaction time at traffic light**：號誌轉綠時，第一輛停止車的反應。
- 兩者可依車種設定。手冊說 reaction time at stop 對佇列放行「a strong influence」，是重要的校估參數。

### 4.3 黃燈 [cited]

網址：`…/ControlPlanEditing.html`

- 黃燈時間取代紅燈的前幾秒，不額外插入。
- **Red Percentage**：駕駛把黃燈的這個百分比視為紅燈。
  - 前段視同綠燈，直接通過。
  - 後段以一般減速度煞停，而不是紅燈時可用的最大減速度。
- 號誌以停在停止線的虛擬車輛實作。
- 每個號誌群組可依車種設不同的停止線位置：「the distance from the intersections where vehicles belonging to that vehicle class will stop」。

**[推導]**
- Aimsun 的黃燈是確定規則，沒有選擇機率。
- 依車種的停止線，可以直接表達台灣的機車停等區（K1 §2.3）。

### 4.4 讓路的間距接受 [cited]

網址：`…/MicrosimulationModellingVehicleMovement.html`，Gap-Acceptance model: Non-priority behavior

- Yield、Stop、RTOR（紅燈右轉）共用同一個模型。Stop 與紅燈右轉要先完全停下。
- 依理論衝突點計算雙方的到達與清空時間，再比較加上安全邊際後的大小。決定中「also includes the level of risk of each driver」。
- **等候時間的影響。** 所需間距從 MaximumGap 開始。等了 GapReductionStartTime × MaximumGap 秒後逐步縮小，在 GapReductionEndTime × MaximumGap 秒時降到 MinimumGap。
- 只考慮在可視距離內的優先車。

**Maximum Yield Time**（`…/VehicleTypeEditing.html`）[cited]：
- 停在讓路處超過這個秒數後，車「will become more aggressive and will reduce the acceptance margins」。
- 它是車種參數；亂數種子說明把「maximum give-way time」列為每車屬性，可推知它和其他車種參數一樣是每車抽的截斷常態 [推導]。
- 同一值也用於變換車道：等不到空檔超過此時間就放棄，直行錯過轉向。

**車道變換**：
- 前視距離依每車的最小、最大前視因子，以均勻分布抽。手冊範例為 0.9～1.2 倍。
- 合作讓出空檔與合作換車道的比例，依路段設定。

### 4.5 非車道式行為（機車）[cited]

網址：`…/MixedTraffic.html`

- 依車種與路段啟用。參數是側向淨距與最大側向速度。
- 考慮多個前車，跟車模型只對「most restrictive」的前車套用。
- 用路徑選擇模型決定側向位置，完全取代車道式的變換車道與間距接受。
- 說明它著重大範圍效能與彙總輸出，不著重個別軌跡的最高逼真度。

### 4.6 讓行人 [cited]

網址：`…/PedestrianSimulator.html`
- Crosswalk Area 內行人優先，除非勾選「Pedestrians Yield to Vehicles」。
- 行人穿越區「are considered as conflicts in the yield model」。車在進入前一路段時就減速，接近到「visibility to yield」範圍內時，判斷區內有沒有行人；沒有就以期望速度通過。
- 在所讀頁面中，未找到讓行機率或依車種的讓行差異。

### 4.7 未找到

- 闖紅燈：未找到公開文件。
- 卡死移除：在所讀頁面中未找到。

---

## 5. 其他模擬器

**CORSIM**（FHWA TAT Vol. IV 附錄 A）[cited]：
- 每輛車分配 10 種駕駛類型之一，「increase in aggressiveness from 1 to 10」。
- 期望速度是自由流速度乘上「a multiplier unique to the driver type」。
- 「Each of the ten driver types has a unique, desired headway」。
- 車種、駕駛類型、期望車道、期望速度都是「stochastically assigned」。
- 放行車頭距也是隨機分配，車種另有 Headway Factor 乘數。
- 轉向的間距接受是由第三組亂數種子驅動的隨機過程。
- 黃燈與闖紅燈：未找到公開文件。

**SimTraffic**（TxDOT 手冊）[cited]：
- 駕駛行為參數包括減速度、反應時間、間距接受因子等。
- 「Driver behavior parameters are modified for each of 10 driver types」。
- 車輛加入時「randomly assigned a driver type」。
- 各類型的數值：未找到公開文件。

**HTSS（臺灣 HCM 2011 附錄）**[cited，第 11-C-6、11-C-27～28 頁]：
- 每輛車「被隨機性地分配到一組特性」：車種、車長、最大期望速率、駕駛者特性，以及相對前方停車所願意停等的位置。
- 每秒更新一次。
- 平均起動時間預設在綠燈後 1 秒。
- 依車種（機車或非機車）與衝突型態給確定的臨界間距（數值見 K2 §5.2）。
- 機車只能用外側慢車道。
- 不模擬行人與車流的衝突。
- 只能處理定時號誌。

**本次未查**：TransModeler、Paramics、MITSIM。

---

## 6. 跨模擬器的觀察

1. **「潛在人格」有兩種做法。**
   - CORSIM 與 SimTraffic 用 10 種離散駕駛類型。一個類型同時調整多個行為（速度、車頭距、減速度、間距接受因子）。
   - Vissim 與 Aimsun 用連續隨機值。Vissim 的各個 z 值與速度誤判分位數、Aimsun 的截斷常態屬性，**文件都沒有說明它們彼此相關**。
   - SUMO 只有 speedFactor 是每車抽。
2. **黃燈。**
   - 只有 Vissim 提供機率選擇（logistic 一次決策，或常態連續判斷）。
   - SUMO 與 Aimsun 都是確定規則，只是門檻不同：SUMO 看能否煞停，Aimsun 看黃燈已過的比例。
3. **等候時間的效果。**
   - Aimsun 讓所需間距隨等候時間線性縮小；停等超過每車的 Maximum Yield Time 後，再縮小接受邊際。
   - SUMO 讓 impatience 隨等候時間線性成長。
   - Vissim 在所讀頁面中未找到這種機制。
   - 三者都沒有讓闖紅燈隨等候時間變化。
4. **違規的時間結構。**
   - SUMO 的 `jmIgnoreFoeProb` 每步重抽，沒有記憶。
   - Vissim 的速度誤判是每車固定。
   - 兩種做法對「同一駕駛在一次等候中是否一致」的假設相反。
5. **停車位置都是固定值。** SUMO 1 m、Vissim 0.5 m、Aimsun 依車種的停止線，都沒有分布。只有 HTSS 寫明每車隨機分配停等位置，但沒有寫分布族。
6. **依車種切換整組參數很普遍**（Vissim 的車種 × 路段類型、Aimsun 的車種參數、SUMO 的 vType）。依情境（壅塞、天氣、光線、執法）移動分布，在這些文件中都**未找到**。Vissim 的路段類型是最接近的機制。
7. **卡死處理都是移除車輛**（SUMO teleport、Vissim diffusion）。這是工程上的保險，不是行為模型。

---

## 對 G27 規則清單的意涵

以下是候選，不是決定。

### A. 可借用的機制

| # | 機制 | 來源 | 需要的變數 |
|---|---|---|---|
| A1 | 黃燈一次決策 logistic，決定後維持到越線 | Vissim One decision | 車速、到停止線距離（可再加 K2 的車種與情境） |
| A2 | 物理門檻加機率：能停時才抽機率，停不了一律通過 | Vissim 連續判斷的上下界；SUMO 的 canBrake | 可用減速度上限（截斷）、速度、距離 |
| A3 | 每車固定的誤判分位數 | Vissim 速度誤判 | 每車潛在分位數 |
| A4 | 所需間距隨等候時間縮小 | Aimsun GapReduction；SUMO impatience | 等候時間、最大與最小間距 |
| A5 | 依車種的停止線位置 | Aimsun 號誌群組 | 車種、停等區幾何 |
| A6 | 第一輛車與後續車分開的起動反應時間 | Aimsun；Vissim 只對第一輛 | 佇列位置、車種 |
| A7 | 側向最小距離隨速度內插，再乘上每車隨機因子 | Vissim Lateral | 速度、車種 |
| A8 | 離散駕駛類型同時調整多個行為 | CORSIM、SimTraffic | 類型數、每類型的參數向量 |

### B. 與 SUMO 對照時的注意事項

- SUMO 的黃燈與停車位置是確定的。Junction 若改為分布，與 SUMO 的差異會包含結構差異。這需要在 G15 比較口徑中註明（參見 `docs/car-traffic-parity-results.md` 第 560 行的 T13-h）。
- SUMO 每 vType 一個行為值。若 Junction 用連續的每車特質，SUMO 端只能用 vTypeDistribution 的離散近似。比較時要決定 SUMO 用幾個類型。

### C. 留給使用者的選擇

1. **潛在人格的形式。** 離散類型（CORSIM 式），還是連續潛在變數（每車一個或多個分位數）。若是多個，是否彼此相關。這些文件都沒有現成答案。
2. **違規的時間結構。** 每車固定（Vissim 式）、每步重抽（SUMO 式），或每次事件抽一次（例如每次紅燈等候抽一次）。
3. **黃燈的形式。** logistic 一次決策，或物理門檻加機率。是否保留 Vissim 的「決定後維持」。
4. **等候時間效果。** 線性（Aimsun、SUMO），或 K2 文獻中的 logistic 下降（Polus 2003）與存活模型（Huan & Yang 2014）。
5. **情境切換的粒度。** 整組參數切換（Vissim 路段類型），或連續地移動分布參數。
6. **與 SUMO 比較時 SUMO 端的設定。** 用 SUMO 預設（確定規則），還是盡量用 SUMO 參數模仿 Junction 的分布。
