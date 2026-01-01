# G12 F0 provenance（Task 0）

這份記錄 Task 0 放進 repo 的檔案的來源。

## 兩個模擬腳本

- 檔案：`research/g12-equivalence/kssim.py`、`research/g12-equivalence/floorsim.py`。
- 來源：G12 規格 §7.3 引用的複審腳本（R2-M3：兩個腳本的全部參數寫進規格，收進 repo 是實作計畫的第一步）。內容逐字抄自實作計畫 `docs/superpowers/plans/2026-11-27-g12-f0.md` 的 Appendix B，沒有改動。
- `kssim.py` 的迴圈只跑 n ∈ {800, 1000, 1200}（`for n in (800,1000,1200)`）。規格表列的是 370、800、1,000、1,200 與 1,500 五個 n；規格是把這個 tuple 改過再跑才得到那些值。所以直接執行這個檔案不會重現表中 370 與 1,500 兩列，要重現須自行改 tuple。
- `floorsim.py` 實作修訂 2 的規則 T = max(c, N)，規格後來刪除了這條規則（§7.3、R2-I1）。它是規格引用的證據，不是判定規則；Task 10 以固定 T = c 判定。
- Task 0 Step 5 只執行 `kssim.py` 的第一行輸出（以 `800 mean KS` 開頭）；`floorsim.py` 執行時間長，沒有執行。

## Appendix A 的複本

- 檔案：`research/g12-equivalence/design-code-appendix-a.md`，Task 2 的測試讀它。
- 轉錄來源：實作計畫的 Appendix A，其來源是公報 PDF（行政院公報 第 32 卷第 137 期）的文字層轉錄（讀取層級 `text layer`；PDF 的 sha256 見 Appendix A 開頭）。
- 複製方式，機械複製、不重打：

  ```
  awk '/^## Appendix A/{f=1} /^## Appendix B/{f=0} f' docs/superpowers/plans/2026-11-27-g12-f0.md > research/g12-equivalence/design-code-appendix-a.md
  ```

## 等效跟車模型 leader-braking-v1 的文件依賴

- 已簽核的等效對照跟車模型 `leader-braking-v1` 記在 `docs/ankeng-moving-leader.md`。該文件連到 SUMO 原始碼的行範圍。
- F0 的程式不讀這份文件。但 G28 Q5 的決定（SUMO 原始碼行號的使用）必須處理這個依賴，所以在此記下。

## 規範 §3.5.5 式 1 的頁面影像核對（Task 2 Step 0，ruling G12F0-N5）

- 檔案：公報 PDF（行政院公報 第 32 卷第 137 期，rootlaw.com.tw 轉載）的複本，sha256 `9d819dd3e39ce400f5115d67b448fc766407040c7ba02fb75de91311b32ec84f`，與計畫撰寫者核對的複本相同。
- URL：規格與計畫都沒有記下確切網址。這次用的是本次 session scratch 中留存的複本（`g12rev/pdf/guifan.pdf`），雜湊相符，所以沒有重新下載，也沒有記錄 URL。
- 渲染：`pdftoppm -f 39 -l 40 -r 110 -png`，輸出在 `.verification/g12-f0/task2-pdf/`（PDF 第 39–40 頁，印刷頁碼 3-12、3-13）。
- 結果：PDF p. 39（3-12）的 式 1 是 `Le ≧ (B+W)△e/(2Gr)`，式 2 是 `Le ≧ Vd × s/3.6`。B 的定義「縱坡基線至最外側車道邊線之寬度(公尺)」在 p. 39；Vd、s 與「W ：每車道寬(公尺)參見表 2.2.1」接在 p. 40 頂端。影像與計畫撰寫者的讀法一致。
- 結論：formula 1 checked against the page image（sha256 如上）。`superelevationRunoffLength` 實作兩式，`formula_1` 回傳數值，`value` 取較大者。

## SUMO v1_28_0 文件引文（Task 8 Step 1）

來源：eclipse-sumo/sumo 標籤 `v1_28_0` 的 `docs/web/docs/` 公開文件（只讀文件，沒有讀 SUMO 原始碼）。行號是該標籤檔案的行號。

- `Networks/PlainXML.md:422-425`：「In this case, default-values will be used and the edge will have a single lane, a default (unset) priority and the maximum allowed speed on this edge will be 13.9m/s being around 50km/h.」所以每條 edge 都明寫 `speed`，不留給預設。
- `Networks/PlainXML.md:561-570`（lane 屬性表）：
  - `allow`：「List of permitted vehicle classes」；
  - `changeLeft`：「List of vehicle classes that may change left from this lane」，`changeRight` 同；
  - `speed`：「speed in meters per second」；
  - `shape`：「A custom shape for this lane.」「Note: The lane lengths will be averaged in the generated network. Lane-changing will ignore gaps between lanes.」
  - :570 另有 `acceleration | bool | whether this lane is a motorway acceleration lane (default false)`。任務書規定不寫這個屬性（語意只有這一句），匯出器照辦；Motorways.md 的做法是死路車道。
- `Networks/PlainXML.md:578`：「The strongest restriction is the value "ignoring". Note, that vehicles of class "ignoring" cannot be restricted from lane changing with `changeLeft` and `changeRight`.」任務書據此要求「沒有 Junction 區的車道與方向寫 `ignoring`」，但實測 netconvert 1.28.0 不把 `ignoring` 寫進輸出網路（plain 檔有，建好的 net.xml 沒有；SUMO 因此在沒有區的地方也換車道，見下面黑箱段）。裁決 F0-T8d：這些車道與方向改寫 `emergency`。
- `Networks/PlainXML.md:563-564, :576`（F0-T8d 的依據）：`changeLeft`：「List of vehicle classes that may change left from this lane」，`changeRight` 同；「When defining lane change restrictions with `changeLeft` and `changeRight`, the vehicle class "emergency" should typically be allowed since emergency vehicles can ignore non-physical restrictions in most cases.」
- `Definition_of_Vehicles,_Vehicle_Types,_and_Routes.md:648, :650`（vClass 表）：`ignoring`「\- (all bits set to 0) … may drive on all lanes regardless of set permissions.」；`emergency`（bit 1）在表內。F0 的需求沒有 emergency 車輛，匯出的 vType 也沒有 `vClass="emergency"`（測試斷言），所以「只有 emergency 可以換車道」等於沒有任何實際類別可以換。
- 其餘寫出的屬性，逐一對應文件行（I-4）：
  - 節點（`Networks/PlainXML.md:100-104`）：`id`「The name of the node」、`x`「The x-position of the node on the plane in meters」、`y` 同、`z`「float」、`type`「enum ( "priority", "traffic_light", "right_before_left", …)」。匯出的節點都是 `priority`（測試斷言）；
  - edge（`PlainXML.md:443-451`）：`id`「The id of the edge (must be unique)」、`from`「The name of a node within the nodes-file the edge shall start at」、`to` 同、`type`「The name of a type within the SUMO edge type file」、`numLanes`「The number of lanes of the edge; must be an integer value」、`speed`「The maximum speed allowed on the edge in m/s」、`shape`「If the shape is given it should start and end with the positions of the from-node and to-node.」「Alternatively it can also start and end with the position where the edge leaves or enters the junction shape.」（`PlainXML.md:451`）；
  - lane（`PlainXML.md:560, :566`）：`index`「The enumeration index of the lane (0 is the rightmost lane, <NUMBER_LANES>-1 is the leftmost one)」、`width`「width in meters (used for visualization)」；
  - connection（`PlainXML.md:910-913`）：`from`「The name of the edge the vehicles leave」、`to`「The name of the edge the vehicles may reach when leaving "from"」、`fromLane`「the lane index of the incoming lane (numbers starting with 0)」、`toLane`「the lane index of the outgoing lane (numbers starting with 0)」；
  - vType（`Definition_of_Vehicles,_Vehicle_Types,_and_Routes.md:467-491`）：`accel`「The acceleration ability of vehicles of this type (in m/s^2)」、`decel`「The deceleration ability of vehicles of this type (in m/s^2)」、`apparentDecel`「The apparent deceleration of the vehicle as used by the standard model (in m/s^2).」、`emergencyDecel`「The maximal physically possible deceleration for the vehicle (in m/s^2).」、`sigma`、`tau`（「Car-following model parameter」）、`length`「The vehicle's **netto**-length (length) (in m)」、`minGap`「Empty space after leader [m]」、`maxSpeed`「The vehicle's (technical) maximum velocity (in m/s)」、`vClass`「An abstract vehicle class」、`width`「The vehicle's width [m]」、`laneChangeModel`（預設 'LC2013'）、`carFollowModel`（預設 'Krauss'）；
  - R5 保留的預設（同頁 :966, :972）：`lcKeepRight`「default: 1.0, range [0-inf) … A value of 0 disables this type of changing.」、`lcSpeedGainRight`「default: 0.1, range [0-inf)」。匯出器不寫這兩個，測試斷言 vType 沒有它們。
- `Definition_of_Vehicles,_Vehicle_Types,_and_Routes.md:140`（I-3）：「the route file always has to be sorted by departure / begin time.」`sumoTrips` 依 `depart_s` 排序、同刻依 id（實測：順序錯的 trip 被 SUMO 以「Route file should be sorted by departure time, ignoring '…'!」丟掉）。
- `Networks/PlainXML.md:814-821`：`<type id="a" priority="3" numLanes="3" speed="38.89"> <restriction vClass="truck" speed="27.89"/> </type>`。`class_speed_limits: "map"` 寫成一個 `class-limits` type，每條 edge 以 `type` 引用。
- `Simulation/Motorways.md:24`：「Ramps usually merge into the main road via an acceleration lane. This acceleration lane opens up where the ramp enters the motorway and is modelled as a dead-end lane (no outgoing connection).」`dead-end` 的加速車道沒有出口連接。
- `Simulation/Motorways.md:48-50`：「the off-ramp is targeted by the two rightmost lanes of the preceding edge and lane 0 has priority over lane 1.」文件寫的是 rightmost，不是 outermost；`sumo-two-lane` 加的是減速車道旁的那條車道，減速車道（較低的 index）的連接先寫。
- `Vehicle_Type_Parameter_Defaults.md` 各列的 `maxSpeed` 與 `speedDev`（最後一欄）：motorcycle 200 km/h、0.1（:40）；passenger 200 km/h、0.1（:47）；truck 130 km/h、0.05（:71）；trailer 130 km/h、0.05（:72）；bus 85 km/h、0.1（:73）。R10 的 `dev_class` 用這些值。
- `Definition_of_Vehicles,_Vehicle_Types,_and_Routes.md:655-663`（vClass 表）：passenger（6，「This is the default vehicle class」）、bus（9）、truck（12）、trailer（13，「truck with trailer」）、motorcycle（14）。所以 `SUMO_CLASS` 的 `heavy_vehicle: "truck"`、`articulated_vehicle: "trailer"`、`bus: "bus"` 三個名稱都在清單內；`car` 與 `motorcycle` 取自 `cosim/demand.mjs` 的 `VEHICLE_TYPES`。`heavy_motorcycle` 與 `bicycle` 不在 `SUMO_CLASS`，用到就丟錯。
- `Definition_of_Vehicles,_Vehicle_Types,_and_Routes.md:82-97`（`<vehicle>`/`<trip>` 屬性）：
  - `departLane`：「int/string (≥0, "random", "free", "allowed", "best", "first", "best_prob")」，「default: "first"」；
  - `departSpeed`：「float(m/s)/string (≥0, "random", "max", ...)」，「default: 0」；
  - `arrivalLane`：「int/string (≥0,"current")」，「default: "current"」；
  - `speedFactor`：「Sets custom speedFactor (factor on road speed limit) and overrides the speedFactor distribution of the vehicle type」。
  - 所以 `sumoTrips` 要求 `depart_lane`（整數）與 `depart_speed_mps`，不用 SUMO 預設的 `first` 與 0；`arrivalLane` 沒給就省略（預設 `current`）。每筆 trip 寫 `speedFactor`，vType 不寫 `speedFactor` 與 `speedDev`。
- `Simulation/Output/StatisticOutput.md:59-66`（`teleports`）：「total … The total number of teleportations that occurred」，另有 `jam`、`yield`、`wrongLane` 三個分項。Task 11 以 total 判定沒有傳送。

netconvert 文件（`netconvert.md`，標籤 `v1_28_0`）：

- `netconvert.md:373`：「**--ramps.guess** {{DT_BOOL}} | Enable ramp-guessing; *default:* **false**」（規格 J9：不傳）。
- `netconvert.md:374`：「**--ramps.guess-acceleration-lanes** {{DT_BOOL}} | Guess on-ramps and mark acceleration lanes if they exist but do not add new lanes; *default:* **true**」。
- `netconvert.md:317`：「**--default.junctions.radius** {{DT_FLOAT}} | The default turning radius of intersections; *default:* **4**」。
- `netconvert.md:279`：「**--offset.disable-normalization** {{DT_BOOL}} | Turn off normalizing node positions; *default:* **false**」。

`buildSumoNet` 在任務書的檔案旗標之外多傳三個 netconvert 設定，由裁決 F0-T8a（前兩個）與 F0-T8e（第三個）接受，列在 `NETCONVERT_NONDEFAULTS`，runner 要和 SUMO 非預設值一起記錄：`--default.junctions.radius 0`、`--ramps.guess-acceleration-lanes false`、`--offset.disable-normalization true`。

黑箱執行（SUMO 1.28.0；`sumo --save-template`、`netconvert --save-template`、`netconvert --help`）：

- `lanechange.overtake-right` 預設 `false`（「Whether overtaking on the right on motorways is permitted」）。R5 / G12F0-N1：等效執行明確傳 `true`。
- `time-to-teleport` 預設 300（「non-positive values disable teleporting」），所以 `sumoArgs` 傳 `-1`。`time-to-teleport.highways` 預設 0。
- `ramps.guess` 預設 `false`；`ramps.guess-acceleration-lanes` 預設 `true`。匯出器與 `buildSumoNet` 都不傳 `--ramps.guess`；輸出的網路沒有 `acceleration` 屬性。
- netconvert 的測得行為（黑箱）：
  - edge 要寫 `numLanes`，否則只讀一條 lane（錯誤 "Lane index is larger than number of lanes"）；
  - 預設的節點修剪在每個節點的兩側各削去 4 m 的 lane，每個切點都會少 8 m。`buildSumoNet` 因此加 `--default.junctions.radius 0`（預設 4，見上面 `netconvert.md:317`），修剪降到約 0.14–0.21 m（只在漸變車道的角度處）。此設定由裁決 F0-T8a 接受；
  - 匝道各自成一條 edge 之後（見下），預設的 `--ramps.guess-acceleration-lanes true` 會在匝道 edge 接上主線車道處自動寫 `acceleration="1"`（實測：預設輸出有一條，設為 `false` 後為 0）。`buildSumoNet` 因此加 `--ramps.guess-acceleration-lanes false`，由裁決 F0-T8a 接受；
  - 預設的座標正規化會把網路平移到最小座標為原點（`<location netOffset="0.00,3.50" …>`），建好的 net.xml 因此比 Junction 座標框架多一個車道寬（through-0 在 FCD 是 y = 3.5，Junction 中心線是 y = 0）。`--offset.disable-normalization true`（裁決 F0-T8e）關掉它；測試斷言 `netOffset="0.00,0.00"`，且每條建好的 lane 都落在其 Junction 中心線 0.05 m 內；
  - **`ignoring` 實測**：plain 檔寫 `changeLeft="ignoring"`，建好的 net.xml 沒有這個屬性（`"ignoring bus"` 變成 `bus`）；改寫 `emergency`、`bus` 則保留，且在 SUMO 執行時有擋住換車道（慢車在前、快車在後，快車留在原車道）。見裁決 F0-T8d；
  - **死路車道的例外**：netconvert 對「edge 上還有別的車道有連接、自己沒有連接」的車道，拒絕禁止換車道（輸出「Warning: Ignoring changeLeft prohibition for 'E2_0' to avoid dead-end」）。所以 dead-end 加速車道最後幾段（Junction 沒有區的漸變段）在 SUMO 可以隨處換出。匯出的 plain 檔保留限制；runner 要列為結構缺口；
  - 彎道上的 edge，SUMO 把 lane 長度取平均（見上面 `shape` 的 Note），所以 lane 與 Junction 區間的長度差等於偏移車道的弧長差。

## SUMO v1_28_0 文件引文（Task 9 Step 1）

兩頁都是 `https://raw.githubusercontent.com/eclipse-sumo/sumo/v1_28_0/docs/web/docs/` 下的公開文件，行號為該標籤的行號。只讀文件，沒有讀 SUMO 原始碼。

**`Simulation/Output/FCDOutput.md`（R8 的 x,y 定義）**
- `:52` x：「The absolute X coordinate of the vehicle (center of front bumper).」
- `:53` y：「The absolute Y coordinate of the vehicle (center of front bumper).」
- `:55` angle：「The angle of the vehicle in navigational standard (0-360 degrees, going clockwise with 0 at the 12'o clock position)」
- 這頁有定義 x,y 與 angle，所以不需停工。`sumoSamples` 的編碼：航向向量為 (sin a, cos a)（a 為 `angle`，北為 0、順時針），車輛中心 = 前保險桿中心 − (L/2)·航向，L 取該車型的 `length`（`lengthsByType`）。
- **近似** [選擇]：這把車身當成沿 `angle` 的直線段。在彎道上（車身彎曲）和換車道當中（SUMO 的 `angle` 是車輛的，車身不是真的直線），中心位置有誤差，上限約為 L/2 乘以車身與路徑的偏角。F0 的量測用中心橫越車道線，所以這個誤差只移動橫越的時刻和位置，不改變橫越次數。
- `:52-53` 另說「The value depends on the given geographic projection」。建好的 net 用 `--offset.disable-normalization true`（裁決 F0-T8e，`netOffset="0.00,0.00"`），所以 FCD 的 x,y 就是 Junction 地圖座標；Task 8 的測試量過每條建好的 lane 與 Junction 中心線相距小於 0.05 m。

**`Simulation/Why_Vehicles_are_teleporting.md`（R31 的 SUMO 錯車道等待）**
- `:26-27`：「In the case a vehicle is standing at the first position in front of an intersection (or all the vehicles before it have a scheduled stop), SUMO counts the number of steps the vehicle's velocity stays below 0.1m/s.」
- `:51`：「Setting **--time-to-teleport** to a negative value disables teleporting due to gridlock.」
- `:57-58`：「**wrong lane**: The vehicle is stuck on a lane which has no connection to the next edge on its route.」
- 這三行都還在，內容與 R31 引的一致，所以 SUMO 錯車道等待不標為未驗證。
- [推導]（R31）：車輛會在車道末端等到能換車道，是從這三行推出來的；文件沒有一句話這麼說。`stalled_at_lane_end` 與 `unfinished_required` 都用這個推導。`--time-to-teleport.highways` 預設 0 的意義文件未寫，仍記為 `sumo:time-to-teleport.highways-unverified`。

**`Simulation/Output/StatisticOutput.md:59-66`（傳送計數）**：`teleports` 的 `total` 欄是傳送總數，`failures()` 讀它；撞車數讀 `--collision-output` 的 `<collision>` 元素（`Simulation/Output/Collisions.md`，每次撞車一個元素）。

## Task 9 fix round 1（裁決 F0-T8d 修正、F0-T9b）

- `Networks/PlainXML.md:923-924`（`<connection>` 的屬性）：`changeLeft`「List of vehicle classes that may change left from this lane」，`changeRight`「List of vehicle classes that may change right from this lane」。匯出器在每個 `<connection>` 寫這兩個屬性，值是 from 車道與 to 車道各自同方向清單的交集，交集為空則寫 `emergency`（F0-T8d 修正）。
- `Networks/SUMO_Road_Networks.md:253`：「On connections marked as *straight* (`dir="s"`), lane changing on internal lanes is permitted.」建好的 net 的 37 條連接都是 `dir="s"`。
- `Simulation/SublaneModel.md:194-195`：「When using this model, vehicles will move with constant lateral speed to complete a manoeuvre in the specified time.」
- **黑箱觀察（SUMO 1.28.0，審查者量測）**：沒有連接限制時，車子在內部車道 `:N6_0_1`（長 0.1 到 0.4 m，車每 0.1 s 走 0.83 m，所以只在某些出發速度相位踩到）開始橫向移動，之後以等速橫移越過有 `changeLeft="emergency"` 的 `E6_1`；FCD 的 `lane` 屬性在換車道一半（1.5 s，`--lanechange.duration 3`）時改變（開始 168.6 s，標籤 170.1 s）。文件沒有明說「一半」；`LANE_CHANGE_CROSSING_S` 是這個觀察，常數取 `LANE_CHANGE_DURATION_S / 2`。
- 修正後 48 組出發速度掃描（審查者）為 0 次區外換車道；`sumo-export` 測試跑 6 組（4 組修正前會失敗）。
- F0-T9b：量測的車道一律由 x,y 投影到範本車道多邊形決定，不讀模擬器自己的車道標籤。
- [選擇] 合併位置的分數（`mergeFractions`）的加速車道範圍：dead-end 車道從鼻端到車道末端（含 ml_end 430 到 taper_end 515 的漸變段，規範 §4.5 的 ML 與 AL 定義不同）；Junction 的合併區只涵蓋分數 [0, ML/(ML+漸變)]，更大的分數是 SUMO 獨有的漸變段合併（F0-T8f）。裁決 F0-T9d 接受這個範圍（Task 15 改正措辭，Task 9 審查 M-R2）。
- [選擇] `unfinished_required` 的「還能換」判定（位置感知）：換車道仍可能，直到該區來源區間的終點；兩個延伸：非主線的死路車道（加速車道）直到車道末端（SUMO 可在放寬的漸變段任意處離開，F0-T8f），以及往出口的車輛在主線車道上直到出口鼻端（Junction 停在區終點，SUMO 停在 edge 末端）。每趟行程的終點是一組車道（`end_lane_ids`），SUMO 行程終點是 edge，所以是該 edge 在 `lane_table` 裡對應的全部 Junction 車道。

## TraCI「Simulation Value Retrieval」引文（Task 14）

來源：`https://raw.githubusercontent.com/eclipse-sumo/sumo/v1_28_0/docs/web/docs/TraCI/Simulation_Value_Retrieval.md`，即 sumo.dlr.de 上「Simulation Value Retrieval」頁在標籤 `v1_28_0` 的原始檔。2026-11-27 以 curl 預設 user agent 讀取一次，檔案 264 行，sha256 `b855c0dba8e117273680b6520602b8a11634bce5d621eb85d8fecd23e1a6ee32`。只讀文件，沒有讀 SUMO 原始碼。行號是該標籤檔案的行號。

- `:29`：「number of vehicles <br/> that start to teleport (id 0x75) | int | The number of vehicles which started to teleport in this time step.」`assertTeleportFree(count, step)` 的 count 是這個變數，模組常數 `STARTING_TELEPORT_NUMBER = 0x75`，每步以 simulation 訂閱讀取。
  - `:30` 另有「ids of vehicles <br/> that start to teleport (id 0x76) | stringList」。`cosim/synthetic-live.test.mjs:58-60` 用的是 0x76，註解寫取自 SDK 的 `TraCIConstants.h`；Task 14 不沿用那個出處，改用本頁的 int 計數。
- `:36`：「minimum number of vehicles <br/> that are still expected to leave the net (id 0x7d) | int | The number of vehicles which are in the net plus the ones still waiting to start. This number may be smaller than the actual number of vehicles still to come because of delayed route file parsing.」與 `cosim/traci.mjs:23` 的 `MIN_EXPECTED: 0x7d` 一致。依 R27，這個數每步記錄、當交叉核對，不進守恆式：文件說它可能小於實際還會來的車數（路徑檔延後解析），而守恆式的 `departed` 是 `bridge.totals.departed`：SUMO 車輛的**首次**出發累計數（Junction 交還、重新插入的車走 `bridge.resume`，不再計為出發，`cosim/boundary-transport.mjs:94-97`），尚未載入的路徑不會進式子。
- `:49`（fix round 1，m10）：「delta T (id 0x7b) | double | Returns the length of one simulation step in seconds.」探針啟動 SUMO 後讀一次這個值，交給 `assertStepAlignment`，不再只比對模組常數。

## Task 14 的 F0 限制（fix round 1，供 Task 15 引用）

- **F0 的視窗不能包含或碰到 dead-end 入口匝道（裁決 F0-T14f）。** dead-end 入口只有一條車道（`ramp_acceleration`，匝道段加平行段），沒有後繼車道。`cosim/lane-map.mjs:25-28` 只把「沒有前導、有後繼」的車道算成來源，所以這條車道永遠不會是邊界入口，SUMO 端匝道上的車無法交給 Junction。本任務不改 `cosim/`，所以 `cutFreewayWindow` 對任何碰到這條車道的視窗直接報錯，包含邊界落在鼻端以前的匝道段（那一段不是附加車道）：「window [a, b] touches dead-end entrance lane <id> [s0, s1]; F0 windows cannot contain or touch a dead-end entrance: a lane with no successor is never a boundary entry (cosim/lane-map.mjs:25-28)」。合流區是典型的熱點，所以這是實際的限制；待辦清單項目由主控加入。
- **邊界不能落在元素站點上（fix round 1，I3）。** 視窗邊界落在附加車道（加速、減速、dead-end 加速）的起點或終點時報錯，也就是漸變起點、鼻端或 end-merge 接縫。在漸變起點，附加車道會從邊界開始；在接縫，合流區會被丟掉，收斂中的車道變成出口車道而沒有合流保留距離。Task 15 前置（Task 14 審查 r-m1）把這條規則收窄到「至少部分在視窗內」的附加車道：整條在視窗外的附加車道會被裁掉，邊界落在它的終點（`from_m`）或起點（`to_m`）無妨，例如 `{1500, 1600}`（`from_m` 在出口鼻端）與 `{515, 1000}`（`from_m` 在 end-merge 接縫）。`{600, 1330}`（`to_m` 在減速漸變起點）仍被拒絕，原因是 25 m 出口段 [1305, 1330] 切開必要區 req-x1-1 [1015, 1330]（「window cuts required zone req-x1-1」）。
- **交接的 Lebacque 最小值沒有接進即時交換（m4）。** `boundaryTransfer` 是合約函式，但既有的監管設計（`cosim/boundary-transport.mjs` `#commit`）在 Junction 要求時就把車從 SUMO 移除。所以超過 Junction 入口供給的需求，是在 Junction 的准入佇列（`junction_pending`，冒煙測試峰值 11）裡等，不是照規格 §3.4「交接」所寫的留在上游 SUMO。這是量到的既有設計性質。
- **計時的歸屬（m6）。** 確認交還車輛插入 SUMO 的成本（`cosim/boundary-transport.mjs:93-96`）落在 `advanceSumo` 那一段，不在 Junction 那一段；`sumo_vehicles` 在交換之後取樣；沒有排除暖機步。Step 7 的 `cost-probe.md` 要寫明這三點。
