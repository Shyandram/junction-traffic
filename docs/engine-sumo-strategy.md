# SUMO 整合與超越：做法比較（2026-11-26 使用者已決定：分層混合）

撰寫日期：2026-11-26。本文件只比較做法，不做決定。沒有跑新實驗，也沒有讀任何現地資料檔；文中的數字都來自既有文件、SUMO 官方文件與原始碼，或本機 SUMO 1.28.0 的 `--help` 輸出。

標記：[cited] 附出處；[推導] 由出處推得；[假設] 未查證的前提；[選擇] 本文的取捨；[估計] 工作量或規模的估計，附依據。SUMO 原始碼一律引用 tag `v1_28_0`。本機 SUMO 在 `.junction-env/sumo`（以下簡稱「本機 SUMO」）。

## 0. 使用者的決定（2026-11-26）

使用者先說：「G28 不一定要完全使用，基於它延伸校正或改算法」。被問到「改的是 SUMO 本身，還是在 Junction 裡照 SUMO 的演算法重做再改」時，選了**分層混合**。

決定的內容如下。它對應 §6 建議第 1、3、4、5 項，並把使用者的「基於它延伸校正或改算法」寫成每一層的做法。

- **不分支 SUMO**（不採 (a)）。(a′) 照 §6 第 6 項，只在兩種情況下考慮。
- **大路網與高速公路背景（G12）走 (c)。** 背景直接執行 SUMO 本身，Junction 用共模擬接上匝道、事故與混流熱點。規模上限先量共模擬每步的成本（§5 第 3 項）再定。
- **其餘各層走「SUMO 為基礎的 (d)」。** 適用路口與局部跟車、換道與放行、台灣混流、接觸物理、中觀（G17 M2）、巨觀（G18）。在 Junction 裡依序做三件事：
  1. 先照 SUMO 公開的演算法做一個「SUMO 等效」的版本；
  2. 在同樣的輸入下和 SUMO 對照，直到差異落在事先寫定的容差內；
  3. 再逐條延伸、校正或替換。每一條改動都要能單獨開關，並用 G15 規則（同資料、同預算、同量測）證明不比 SUMO 差。
- **沒有 SUMO 對應的層不必做等效版。** 撞後物理、員警指揮、巨觀都屬此類，照 §4.3 (d) 的「怎樣算超越」驗收。中觀的 LTM 與 SUMO meso-LTM 同源，等效版就以 SUMO meso-LTM 為對照。
- **SUMO 是每一層能跑的等預算對照組**（§6 第 5 項）。
- 和 G27 的關係：G27 D2 (b) 的「規格與引擎無關，實作放在 Junction 研究核心」成立，不必改寫成 SUMO 子類別。D22 的 SUMO 同分布組照舊。

**仍待使用者決定的：**
- 沙盒與研究核心的分裂，§4.4 的三條路；
- Junction 的授權與無塵室流程（Q5）；
- G15 的 δ（§5 第 2 項）。



使用者問了兩件事：為什麼不直接以 SUMO 為底，以及全部自研的理由是什麼。接著說明方向：「應該要超越他的算法整合並強化」。

本文把這個方向拆成三步 [推導]：
1. 吸收 SUMO 已公開的演算法（論文、文件、可讀的原始碼行為）。
2. 在其上強化，補上 SUMO 沒有或做得不夠的部分。
3. 以可量測的方式超越。

「超越」用 G15 的規則來量：相同資料、相同校準預算、相同量測下，Junction 的誤差不大於 SUMO（`docs/realism-goals.md:32`；`docs/superpowers/specs/2026-11-24-car-traffic-parity-design.md:23`）。SUMO 也必須用同一個最佳化器、同一個評估次數預算校準（同設計 :45、:57）。另一種超越是 SUMO 沒有的能力，這要另訂驗收，不能用「SUMO 沒有」直接算贏。未通過 G15 前，任何文字都不寫「與 SUMO 同級」（同設計 :62）[cited]。

## 2. 現況

### 2.1 兩套自研引擎

| 引擎 | 位置 | 執行環境 | 規模 [cited，指令見下] | 說明 |
| --- | --- | --- | --- | --- |
| 研究核心 | 走廊引擎 `research/corridor-*.mjs`；C++ 原生核心 `native/core/`；共用力學 `physics/` | Node CLI、本機 Studio 核心（需 `server.mjs`） | 走廊 152 個非測試檔 25,921 行；原生核心 4,830 行；`physics/*.js` 4,015 行 | 設 `JUNCTION_NATIVE_CORE` 時走 C++，JS 與 C++ 多組對照逐位元一致（`docs/sumo-cosim-and-native-core.md:9`、:18–40） |
| Studio 沙盒 | `studio/sandbox/` | 瀏覽器 JS；匯出網站不需伺服器即可跑沙盒（`studio/README.md:12`） | `studio/sandbox/*.js` 4,264 行 | 與研究核心獨立；IDM 跟車、閃車、借道、窄路會車、路口衝突點、接觸（`studio/sandbox/engine.js:1-12`）；力學沿用 `physics/traffic.js`（同檔 :14） |

行數指令：`ls research/corridor-*.mjs | grep -v test | xargs cat | wc -l`、`cat native/core/*.cpp native/core/*.h | wc -l`、`ls physics/*.js | grep -v test | xargs cat | wc -l`、`cat studio/sandbox/*.js | wc -l`（本分支，2026-11-26）。

兩套引擎都不依賴 SUMO 執行 [cited：`docs/sumo-cosim-and-native-core.md:9` 寫明瀏覽器沙盒用 JS；`studio/sandbox/engine.js:1` 寫明與研究核心獨立]。

### 2.2 SUMO 目前的角色

- **比較基準。** G15 的每個實驗都有 SUMO 參照組（`docs/car-traffic-parity-results.md` P1–P3）；現地驗證文件有多組 SUMO 單跑（`docs/engine-field-validation-results.md`）。
- **共模擬端。** 已做的有三條路：
  - A05 以 TraCI 雙向交接（`docs/sumo-cosim-and-native-core.md:193-201`）；
  - `PhysicsWorld` 接管 SUMO 發車的車，碰撞後以原 ID 寫回（同檔 :240–242）；
  - C01 以 C++ 連結 libsumo，SUMO 在同一程序跑完整路網（同檔 :121–139）。
- **既有原則。** 校正後的 SUMO 已達研究所需精度時，保留 SUMO 的模型；Junction 的模型要在保留資料上有可重複的改善才推薦（同檔 :115）。同檔 :256–261 已有一張「兩引擎獨立／外部 TraCI／內嵌 libsumo／修改或分支 SUMO」的簡表，本文是它的展開。

### 2.3 已有的準確度證據（全部是初步）

G15 的等預算校準在 P5–P8，還沒做（`docs/realism-goals.md:32`；設計 :469–474）。P0–P3 是 Junction 自己的消融，SUMO 組沒有用相同預算校準。所以下列任何「SUMO 較準」或「Junction 較準」都只是初步 [推導]。

- **相同參數的跟車幾乎相同。** Junction 的前車煞停版與 SUMO Krauss 在相同時距下，後車速度曲線 RMSE 為 0.00024–0.00033 m/s，共 288 組（`docs/engine-field-validation-results.md:1441`）。縱向跟車本身不是兩者差距的來源 [推導]。
- **差距出在周邊規則。**
  - 入場速度：SUMO 依需求速度入場，Junction 延後者以 0 m/s 入場（同檔 :296）。
  - 停止線：SUMO 的 1 m 停止線間隙是首車差距的主因（同檔 :286）。
  - 黃燈：無法舒適停車的車，Junction 安全煞車停在線上，SUMO 直接駛過（`docs/car-traffic-parity-results.md:560`）。
- **Junction 單獨對 SUMO 單獨（AMIT A02 三片）。**
  - 首車 MAE：SUMO 預設 1.04／1.50／1.00 s，Junction 原版 1.74／2.12／1.43 s。Junction 加 1 m 停車距離後是 0.95／1.52／0.97 s，與 SUMO 無顯著差異（`docs/engine-field-validation-results.md:280-286`）。
  - 放行時距中位數：SUMO 1.57–1.61 s，Junction 原版 2.02–2.35 s（同檔 :288–292）。文件另註明，SUMO 的時距分數部分是巧合：現地 11–19% 的時距低於 0.5 s，兩種單列引擎都接近 0%（同檔 :302）。
- **混合共模擬對 SUMO 單獨。** 這是方案 (c) 的證據，不是 Junction 單獨的證據。
  - AMIT A02：SUMO 在上游插入，Junction C++ 管號誌段，再交回 SUMO。出口流量 SUMO 三片都過 15% 門檻，候選混合只有 A02-02 過（同檔 :316、:322–333；`docs/realism-goals.md:32` 引用的就是這組）。這是初步的「SUMO 較準」證據。
  - 安坑收束：混合在流量與車速上都沒有勝過 SUMO 單跑（同檔 :1157–1168）。
  - 安坑兩處匯流：隧道流量 WAPE，混合 41.74% 與 39.86%，SUMO 單跑 32.14% 與 21.96%（同檔 :1928）。
  - 安坑末端改用移動等待線後，流量 MAE 相對 SUMO 單跑改善 5.02 [4.23, 5.60] 與 1.43 [−1.92, 5.05] 輛／分鐘（兩天，同檔 :2103）。

  以上兩邊都高於 15% 流量或 5 km/h 車速門檻。
- **G4 絕對門檻。** P3 後 A02 仍未過：時距中位數差 0.346–0.555 s（門檻 0.3 s），首車 MAE 1.435–2.267 s（門檻 0.5 s）（`docs/realism-goals.md:21`；`docs/car-traffic-parity-results.md:600-608`）。
- **機車跨場址。** 高雄 A04 有些指標 Junction 較近、有些 SUMO 子車道較近；設定移到台南 A01 後，SUMO 子車道的短時距比例由低估轉為高估（`docs/sumo-cosim-and-native-core.md:117-119`）。兩邊都還要依場址校正。
- **中觀（未合併分支）。** 分支 `meso-m0-m1`，commit `86833ae`，`docs/meso-comparison.md`。全部是合成案例，標為 unvalidated，不是現地資料：
  - 案例 1，以 `sumo-micro` 為參照的密度 MAE：舊 FIFO 25.03、SUMO MESO 15.50、SUMO meso-LTM 7.75、新 LTM 2.20 veh/km/lane（:62–66、:162）。
  - 新 LTM 對 LIFT 的 V1 三組都通過（:159–161）。舊 FIFO 比 SUMO MESO 差，只有新 LTM 比較好。
  - SUMO 的 τ 取自論文案例的設定檔，沒有校準（設計文件 `docs/superpowers/specs/2026-11-24-meso-macro-design.md:224`）。

## 3. SUMO 的能力與限制（Q1–Q7）

### Q1 碰撞時 SUMO 怎麼處理？有沒有撞後物理？

- **碰撞動作** [cited]：`--collision.action` 有 `none`、`warn`、`teleport`、`remove` 四種（`.junction-env/sumo/bin/sumo --help` 第 261–262 行）。依文件：
  - `teleport` 是預設，把後車移到路線的下一段；
  - `warn` 只發警告；
  - `none` 不處理；
  - `remove` 移除兩車。

  出處：[Safety](https://sumo.dlr.de/docs/Simulation/Safety.html)，原始檔 `docs/web/docs/Simulation/Safety.md:26-30`。
- **碰撞的判定** [cited]：同車道的間距低於 `minGap` 就算碰撞；`--collision.mingap-factor 0` 時只算實體碰撞（Safety.md:9–13）。路口要開 `--collision.check-junctions` 才檢查（`sumo --help` 第 272 行）。車對行人預設只發警告（Safety.md:39–41）。
- **撞後** [cited]：設 `--collision.stoptime` 時，SUMO 依兩車夾角改速度：
  - 小於 45° 視為追撞，後車速度降到不超過前車；
  - 45–135° 視為側撞，兩車速度減半；
  - 其他視為對撞，兩車速度歸零。

  兩車接著沿各自車道，以緊急減速度煞停在算出的位置並停留指定秒數。原始碼註記「@todo account for vehicle mass」與「@todo: push victim forward?」（[MSLane.cpp#L2112-L2162](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/MSLane.cpp#L2112-L2162)）。
- **結論。** SUMO 沒有動量、質量、偏航、形變或離開車道的撞後運動。唯一的撞後處理是上面依角度的速度規則，加上沿車道停車 [cited＋推導]。

### Q2 能否開到對向車道、借對向超車、在車道結構外自由移動？

- **子車道（SL2015）** [cited]：以 `--lateral-resolution` 啟用。側向位置可取車道中心線兩側 [−laneWidth/2, laneWidth/2] 內的任意值，與解析度無關；解析度越細，執行越慢（[SublaneModel](https://sumo.dlr.de/docs/Simulation/SublaneModel.html)，原始檔 :28–35、:48）。另有較快的 `--lanechange.duration` 連續換道（同檔 :191）。
- **對向行駛與超車** [cited]（[OppositeDirectionDriving](https://sumo.dlr.de/docs/Simulation/OppositeDirectionDriving.html)）：
  - 前提：路網要有 `<neigh>` 鄰接，或用 `netconvert --opposites.guess` 推定（本機 `netconvert --help` 第 233 行）。
  - 前方空位最多看 150 m（原始檔 :43）。
  - 同向只有一條車道時才借對向超車；多車道路段只有緊急車輛會借（:50）。
  - 不考慮地形與遮擋造成的視距（:56）。
  - 兩段鄰接路段要等長（:58–59）。
  - 1.9.0 以前不能和子車道一起用（:62–63）。
- **繞過停住的車** [cited]：原始碼的 `changeOpposite` 處理停住的前車與互卡：
  - 等候超過 `OPPOSITE_OVERTAKING_DEADLOCK_WAIT`（1 s）就嘗試解開（[MSLaneChanger.cpp#L44-L57](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/MSLaneChanger.cpp#L44-L57)、[#L1277](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/MSLaneChanger.cpp#L1277)、[#L1754-L1768](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/MSLaneChanger.cpp#L1754-L1768)、[#L1885-L1905](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/MSLaneChanger.cpp#L1885-L1905)）。
  - 150 m 前視的註解是「just a guess」（同檔 :48）。

  本文只讀了原始碼，沒有跑情境驗證它在 G3、G24 那類場景的表現。
- **窄路雙向共用** [cited]：
  - 1.27.0 加入：汽車不會駛入已被占用、或已有更高優先道路來車接近的 bidi 路段（[ChangeLog.md#L444](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/docs/web/docs/ChangeLog.md#L444)，issue #10941）。
  - 開發者在郵件列表說明了做法：一條路段與其反向路段都設 `spreadType=center`，再勾 `isBidi`；兩車同時接近時，優先權較高的入口先走（[sumo-user msg15095](https://www.eclipse.org/lists/sumo-user/msg15095.html)）。
  - 本機 1.28.0 晚於 1.27.0，所以應包含此功能 [推導]。
- **車道結構以外** [cited]：TraCI 的 `moveToXY` 在 keepRoute 設 bit1（只設這一位時 keepRoute = 2）時，可把車放到精確位置，含側向位置。位置若在路網外，車輛就不再自行移動，要等下一個 TraCI 指令放回路網（[Change Vehicle State](https://sumo.dlr.de/docs/TraCI/Change_Vehicle_State.html)，原始檔 `docs/web/docs/TraCI/Change_Vehicle_State.md:192-197`）。
- **結論。** 車輛的側向運動限在路段內的車道（子車道）結構中，借對向要靠預先定義的鄰接；在路面上任意二維移動不是內建的行為 [推導]。行人另有二維模型：本機版本編入 JuPedSim，`--pedestrian.jupedsim.model` 有 SocialForce 等選項（`sumo --version` 的 Build features；`sumo --help` 第 450–470 行）。

### Q3 沒有外部 TraCI，能否表示旗手輪流放行或員警指揮？

- **輪流單向放行：有，以號誌形式** [cited]：
  - 號誌布局 `alternateOneWay` 讓一個聯合控制器管理工區或窄路的兩端，各入口輪流綠燈，中間插全紅讓區內清空（[Traffic Lights](https://sumo.dlr.de/docs/Simulation/Traffic_Lights.html)，原始檔 :107–109）。
  - 可設在節點的 `tlLayout`（[PlainXML](https://sumo.dlr.de/docs/Networks/PlainXML.html)，原始檔 :106、:174），也可用 `netconvert --tls.layout alternateOneWay`（[NBFrame.cpp#L833-L836](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/netbuild/NBFrame.cpp#L833-L836)）。本機 `--help` 的說明文字只列 `opposites`、`incoming`，但程式接受第三個值。
  - 全紅長度在建網時依幾何算出（`computeEscapeTime`，[NBOwnTLDef.cpp#L650-L651](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/netbuild/NBOwnTLDef.cpp#L650-L651)），不是依區內實際有沒有車決定。
- **未驗證。** 全紅能否改成依觀測清空，例如搭配感應式號誌，本文沒有查證 [假設：未驗證]。
- **bidi 窄路的優先權入場** 也是一種不需 TraCI 的輪流方式，見 Q2。
- **旗手或員警實體、員警指揮優先於號誌：未找到。** Traffic Lights 原始檔沒有 police、flagger 字樣；manual 只出現在「產生的號誌程式通常需要手動修正」一句（:926）。外部控制只提到 TraCI [cited：tag `v1_28_0` 的 `docs/web/docs/Simulation/Traffic_Lights.md` 全文搜尋]。
- **對照 Junction 自己。** G19 的設計是：可放置的指揮者、成批輪流、清空後換向、路口內指揮優先於號誌（`docs/realism-goals.md:36`）。在未合併分支 `traffic-direction`（`5043bcb`）上：
  - 員警指揮仍停用，J1 的 48 次執行有 18 次鎖死（該分支 `docs/realism-goals.md:38`，G22）；
  - 旗手另有兩個永久停住的情形（同檔 :39–40，G23、G24）；
  - 側向運動學待修（:42，G26）。

### Q4 SUMO 內建哪些演算法？各自出自哪篇論文？

列的是 [vType 定義頁](https://sumo.dlr.de/docs/Definition_of_Vehicles,_Vehicle_Types,_and_Routes.html)（tag `v1_28_0` 原始檔 :794–810 跟車模型、:953–955 換車道模型）、[Publications](https://sumo.dlr.de/docs/Publications.html)（原始檔 :72–74、:78、:92）與各模型頁寫的出處；「未找到」是指這些頁面沒有給論文。

| 類別 | 模型 | 出處 [cited] |
| --- | --- | --- |
| 跟車 | Krauss（預設，含修改）、KraussOrig1、KraussPS（坡度）、KraussAB（有界加速度）、SmartSK | Krauß, Wagner, Gawron (1997) "Metastable States in a Microscopic Model of Traffic Flow", Phys. Rev. E 55:5597–5602；Krauß (1998) "Microscopic Modeling of Traffic Flow: Investigation of Collision Free Vehicle Dynamics", DLR（[PDF](https://sumo.dlr.de/pdf/KraussDiss.pdf)）。變體：未找到 |
| 跟車 | IDM | Treiber, Hennecke, Helbing (2000) "Congested Traffic States in Empirical Observations and Microscopic Simulations", Phys. Rev. E 62:1805–1824（[arXiv cond-mat/0002177](https://arxiv.org/abs/cond-mat/0002177)，由 [traffic-simulation.de](https://traffic-simulation.de/info/info_IDM.html) 連結）。SUMO 頁本身沒有引文 |
| 跟車 | EIDM | Salles, Kaufmann, Reuss (2020) "Extending the Intelligent Driver Model in SUMO and Verifying the Drive Off Trajectories with Aerial Measurements", SUMO User Conference（[EIDM 頁](https://sumo.dlr.de/docs/Car-Following-Models/EIDM.html)，原始檔 :36–37） |
| 跟車 | W99、Wiedemann | W99 連到 [w99demo.com](https://w99demo.com/)，程式改自 github.com/glgh/w99-demo（[MSCFModel_W99.h#L18-L19](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/cfmodels/MSCFModel_W99.h#L18-L19)）；Publications 頁列 Stebens (1995) "Traffic simulation with the Wiedemann model"。論文本身：未找到 |
| 跟車 | ACC、CACC | Milanés 與 Shladover（各自的模型頁）；本文沒有開頁確認篇名 |
| 跟車 | PWagner2009、BKerner、IDMM、Daniel1、NaSch、Rail | NaSch 標明 Nagel & Schreckenberg (1992)；其餘：未找到 |
| 換車道 | LC2013 | 兩個版本：Erdmann (2015) "SUMO's Lane-Changing Model", LNCIS vol. 13, pp. 105–123, Springer, doi:10.1007/978-3-319-15024-6_7（[elib 102254](https://elib.dlr.de/102254/)）；Erdmann (2014) "Lane-Changing Model in SUMO", Proceedings of the SUMO2014, pp. 77–88（[elib 89233](https://elib.dlr.de/89233)，Publications 原始檔 :92）。vType 頁連的是前者 |
| 換車道 | SL2015（子車道） | Semrau & Erdmann (2016) "Simulation framework for testing ADAS in Chinese traffic situations", SUMO 2016, vol. 30, pp. 103–115（[elib 104432](https://elib.dlr.de/104432/)；SublaneModel 原始檔 :28–29） |
| 換車道 | DK2008 | Krajzewicz, "Traffic Simulation with SUMO – Simulation of Urban Mobility"（[Springer](https://link.springer.com/chapter/10.1007/978-1-4419-6142-6_7)） |
| 路口 | 內部車道、逐連接線優先權、`keepClear`、衝突時窗（[Intersections](https://sumo.dlr.de/docs/Simulation/Intersections.html)；[MSLink.cpp#L810-L853](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/MSLink.cpp#L810-L853)，引自 `docs/sumo-cosim-and-native-core.md:170`） | 未找到專屬論文 |
| 中觀 | 預設 meso（佇列段，τff／τfj／τjf／τjj） | Eissfeldt (2004) "Vehicle-based modelling of traffic. Theory and application to environmental impact modelling", 科隆大學博士論文（[Meso](https://sumo.dlr.de/docs/Simulation/Meso.html)；Publications 頁） |
| 中觀 | meso-LTM（`--meso-ltm`，本機 `--help` 寫「meso-LTM (LIFT) model」） | Ni 等人（[ScienceDirect S1569190X26000018](https://www.sciencedirect.com/science/article/pii/S1569190X26000018)，Meso 原始檔 :137–139）；預印本 Ni, Akopian, Kouvelas, Makridis "Revisiting mesoscopic traffic flow simulation in SUMO: Limitations, analysis, and an alternative"（[arXiv 2606.09282](https://arxiv.org/abs/2606.09282)）。1.28.0 新增（ChangeLog.md:148，#18203） |
| 巨觀 | 動態巨觀（CTM 類）：未找到。`marouter` 是由 OD 矩陣做靜態交通量指派（incremental、UE、SUE）（本機 `marouter --help`） | — |

meso 的限制 [cited，Meso 原始檔]：
- 最多比微觀快 100 倍（:12）；
- 不明確模擬側向運動（:154）；
- 不支援對向行駛、子車道（:269–275）；
- 不支援 E2、E3 偵測器（:262–265）。

### Q5 授權

- **SUMO 的授權** [cited]：EPL-2.0，符合條件時可用 GPL-2.0-or-later 次要授權。SPDX 是 `EPL-2.0 OR GPL-2.0-or-later`（[NOTICE.md](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/NOTICE.md)；本機 `.junction-env/sumo/lib/python3.13/site-packages/eclipse_sumo-1.28.0.dist-info/licenses/NOTICE.md:17-27`）。GitHub 把 repo 授權判為 EPL-2.0（`gh api repos/eclipse-sumo/sumo/license`）。
- **義務的觸發點** [cited]：EPL-2.0 §3.1 的原始碼義務在「Distribute」時才生效（本機同目錄 `LICENSE:108-114`）。「Distribute」定義為散布，或以任何能讓人取得副本的方式提供（`LICENSE:50-51`）。散布原始碼時要附 EPL 全文（§3.2，`LICENSE:136-146`），不得移除既有聲明（§3.3，`LICENSE:148-152`）。
- **哪些修改算衍生作品** [cited]：SUMO 的 NOTICE 認定 `src`、`tools` 內的修改都是衍生作品，但列了例外（本機 `NOTICE.md:124-139`）：
  - 使用公開 TraCI 用戶端函式庫的 TraCI 用戶端；
  - `src` 內的獨立模組；
  - 繼承 `MSCFModel` 的新跟車模型、繼承 `MSAbstractLaneChangeModel` 的新換車道模型；
  - 新的輸出模組、車輛 device、路網匯入與匯出模組。

  修改既有模型不在例外內。
- **（i）修改後的分支** [推導]：
  - 不散布就沒有原始碼義務。
  - 一旦散布（含發給他人執行檔），要提供修改過的 SUMO 檔案原始碼並附 EPL。
  - 新增的模型子類別依 NOTICE 可視為獨立模組，授權可另選；但它們所在的 SUMO 本體仍是 EPL。
  - 只在自己伺服器上執行、不讓人取得副本，依 `LICENSE:50-51` 的定義不構成 Distribute。這是本文對條文的讀法，不是法律意見。
- **（ii）連結 libsumo** [推導]：
  - 「Modified Works」不包括只為連結、依名稱綁定或繼承而含宣告、介面的作品（`LICENSE:41-48`），所以 Junction 自己的程式不因連結而變成 EPL。
  - NOTICE 的例外明列「TraCI 用戶端」，但沒有點名 libsumo。libsumo 是否等同於「公開 TraCI 用戶端函式庫」，本文沒有找到明文。
  - 散布含 libsumo 的執行檔時，SUMO 部分仍要依 §3.1 提供原始碼取得方式。
  - 現在的做法是使用者另裝 SUMO（`docs/sumo-cosim-and-native-core.md:270`）。這樣 Junction 不散布 SUMO，也就不觸發這些義務。
- **（iii）依論文重新實作、不複製程式碼** [推導]：
  - EPL 的義務附在「Program」，也就是 SUMO 貢獻者散布的內容（`LICENSE:30-34`）。只依論文獨立寫成的程式不含這些內容，所以不受 EPL 拘束。
  - 但本 repo 已有讀 SUMO 原始碼行號來決定行為的實作：G15 I1 入場規則照 `MSLane.cpp` 的 :607–661、:819–849、:852–1420 實作（`docs/car-traffic-parity-results.md:216-224`）。這已經超出「只看論文」的範圍。是否要改成規格與實作分開的「無塵室」流程，本文不決定。
- **本 repo 沒有 LICENSE 檔** [cited：repo 根目錄無此檔；`docs/external-research-and-reuse.md:67` 記為「正式程式碼授權仍待定」]。對選擇的影響 [推導]：
  - 沒有授權檔，他人預設沒有使用、修改或再散布的權利。
  - 方案（a）若要散布，修改過的 SUMO 檔必須是 EPL（或在次要授權條件下用 GPL-2.0-or-later）。所以 Junction 日後選的授權，會決定能不能把 SUMO 衍生檔和自己的程式放在同一個散布物裡：
    - 選 GPL-2.0-or-later 相容的授權，可走 SUMO 的次要授權路徑；
    - 選寬鬆或封閉授權，就要讓 SUMO 衍生部分保持獨立檔案、另行提供原始碼。
  - 方案（d）不受這個限制。
  - 授權由使用者決定，本文不選。

### Q6 有沒有官方或持續維護的瀏覽器／WebAssembly 版 SUMO？

**未找到**官方或持續維護的版本。查過的地方：
- ChangeLog 與 FAQ 原始檔都沒有 wasm、WebAssembly、emscripten 的字樣（`docs/web/docs/ChangeLog.md`、`FAQ.md`，tag `v1_28_0`）[cited]。
- GitHub 程式碼搜尋 `emscripten` 在 eclipse-sumo/sumo 是 0 筆，`wasm` 的 2 筆都是不相干的變數名 [cited：`gh api "search/code?q=emscripten+repo:eclipse-sumo/sumo"`]。
- 唯一相關的是社群提交的草稿 PR [#18310](https://github.com/eclipse-sumo/sumo/pull/18310)「libsumo webassembly」：狀態 open、draft、未合併。維護者在留言中詢問背景，並要求先完成 Eclipse 貢獻手續 [cited]。

### Q7 TraCI 與 libsumo 每步的成本（只列官方文件的數字）

- **TraCI** [cited，[TraCI Performance](https://sumo.dlr.de/docs/TraCI.html)，原始檔 `docs/web/docs/TraCI/index.md:276-328`]：
  - 文件說使用 TraCI 會降低模擬速度，降多少取決於每步呼叫數、呼叫種類、腳本內運算與用戶端語言。
  - 範例：Python 逐車讀位置約每秒 25,000 輛，用訂閱可到約每秒 50,000 輛。
  - Bologna 情境（9,000 輛、5,000 步）的總執行時間：

    | 情形 | 時間 |
    | --- | --- |
    | 不用 TraCI | 8 s |
    | Python，逐車讀位置 | 90 s |
    | Python，用訂閱 | 42 s |
    | C++ 用戶端，逐車讀位置 | 80 s |
    | C++ 用戶端，用訂閱 | 28 s |

  - 由此推得每步平均多出的時間 [推導：(總時間 − 8 s) ÷ 5,000 步]：
    - Python 逐車讀位置約 16.4 ms，訂閱約 6.8 ms；
    - C++ 逐車讀位置約 14.4 ms，訂閱約 4.0 ms。

    這是整個情境的平均，每步的車數不固定。
- **libsumo** [cited，[Libsumo](https://sumo.dlr.de/docs/Libsumo.html)]：文件只說它免去協定與 socket 的通訊負擔，沒有給數字。TraCI 頁也只說 libsumo「much faster in general」，而訂閱在 libsumo 下「might even turn out to be slower」（TraCI/index.md 同段）。
- **本 repo 的量測，不是官方數字。** C01 的合成 16 路口以原生 libsumo 跑 1,801 步，步進約 1.42 s（`docs/sumo-cosim-and-native-core.md:159`），約每步 0.79 ms [推導]。這次沒有 TraCI 往返，也沒有 Junction 的負載。共模擬每步成本還沒量（同檔 :266 列為下一步）。

## 4. 方案比較

### 4.1 方案

- **(a) 分支 SUMO，以 C++ 擴充。** 把 Junction 的能力做進 SUMO 原始碼。
- **(a′) 不分支，在 SUMO 內以新子類別加模型，盡量貢獻上游。** 也就是 NOTICE 例外列出的新跟車、換車道模型與 device（`NOTICE.md:124-139`）。上游貢獻需要先完成 Eclipse 貢獻手續（[FAQ](https://sumo.dlr.de/docs/FAQ.html#how_do_code_contributions_work)，PR #18310 的維護者留言）。
- **(b) 從外部以 libsumo／TraCI 驅動 SUMO，Junction 的邏輯放在上層。** 只能透過 API 改速度、換道、`moveToXY` 等。
- **(c) 混合共模擬。** SUMO 跑背景路網，Junction 跑局部區域。這是 A05 與 C01 的方向。
- **(d) 自研引擎依論文與文件重新實作 SUMO 已公開的演算法，再強化。** 這是目前的主線。
- **(e) 某一層改用其他開源引擎。** 例如巨觀用 OTM（BSD-3-Clause，同一路網混用 CTM、雙佇列中觀與 Newell 微觀，`docs/superpowers/specs/2026-11-24-meso-macro-design.md:153`）。

(b) 與 (c) 在技術上重疊：(c) 是 (b) 加上一條所有權邊界。這裡分開列，因為 (b) 的意思是「Junction 不自己推進車輛，只覆寫 SUMO」，(c) 是「各管一區」[選擇]。

### 4.2 方案 × 層級

每格寫「現況或可行性」與依據。

| 層級 | (a) 分支 SUMO | (b) 外部驅動 SUMO | (c) 混合共模擬 | (d) 自研並強化 |
| --- | --- | --- | --- | --- |
| 碰撞與接觸物理 | SUMO 只有依角度的速度規則（Q1）。要在「車道＋側向偏移」的座標裡加剛體、偏航與離道位置，等於把 `native/core` 的接觸、形變、輪胎搬進 SUMO 的車輛更新 [推導] | SUMO 不算物理。Junction 算完用 `moveToXY` 寫回；車在路網外會停住不動（Q2），所以撞後運動全由 Junction 負責 [推導] | 已做：`PhysicsWorld` 接管 SUMO 車，碰撞、清除後以原 ID 寫回（`docs/sumo-cosim-and-native-core.md:240-242`） | 已有 JS／C++ 一致的接觸、凹陷、脫輪（同檔 :20–40）。現地驗證只有 NHTSA 三案（`docs/realism-goals.md:26`，G9 待辦） |
| 局部二維：閃車、借道、窄路會車、旗手、員警 | 有起點：對向超車含停住前車與互卡處理、bidi 窄路、`alternateOneWay`（Q2、Q3）。但借道受「同向單車道、前視 150 m、鄰接等長」限制，員警指揮未找到（Q3）。改的是 `MSLaneChanger.cpp`（2,635 行）、`MSLane.cpp`（4,833 行）、`MSVehicle.cpp`（8,473 行）這類核心檔 [cited：`gh api` 取 v1_28_0 原始檔計行] | 二維軌跡要在外面算，再逐步 `moveToXY`。等同 (d) 再加一層同步 [推導] | 局部區交給 Junction，邊界交接已在 A05 驗收（`docs/sumo-cosim-and-native-core.md:193-201`） | 沙盒已有閃車、借道、會車（`studio/sandbox/engine.js:3-7`），但仍有缺陷：G3 機車 27.6% 時間停住（`docs/realism-goals.md:20`）；`traffic-direction@5043bcb` 上 G22 員警停用、G23／G24 永久停住、G26 側向運動學待修 |
| Studio 瀏覽器互動 | 官方瀏覽器版 SUMO 未找到（Q6）。分支可以自帶 WASM 移植（草稿 PR #18310 是一例），這是成本，不是不可能；沒有移植就需要原生服務 [推導] | 同左 | 同左。匯出網站不帶伺服器時只能跑沙盒（`studio/README.md:12`） | 沙盒 JS 已在瀏覽器執行。C++ 核心也還沒進瀏覽器，WASM 只是規劃（`docs/sumo-cosim-and-native-core.md:9`、:267） |
| 局部跟車、換道、路口放行 | 模型齊全（Q4）。新模型可用 (a′) 的子類別，不必分支 | 直接用 SUMO 的模型。Junction 只能用 API 覆寫，例如 `setSpeed` [推導] | 背景區用 SUMO 的模型，局部區用 Junction 的 | 相同參數下跟車與 Krauss 幾乎相同（:1441）。差在入場、停止線、黃燈規則（2.3）。P6 計畫實作 IDM、EIDM、Krauß、Gipps、Newell、W99（設計 :470）。單獨對比時 SUMO 的首車 MAE 與放行時距較近現地，Junction 加 1 m 停車距離後首車無顯著差異（:280–292）。已知缺陷：下游車隊閘門在綠燈內把一輛機車 0.2 s 由 7.6 m/s 煞到 0（`docs/realism-goals.md:38`，G21） |
| 台灣汽機車混流 | SL2015 有連續側向位置；要做台灣規則就得改 `MSLCM_SL2015.cpp`（4,263 行），修改既有模型屬於衍生作品（NOTICE.md:134） | 同 SUMO；機車並排、鑽縫的細節只能靠 API 覆寫 | 局部路口交給 Junction | 已有鑽縫、兩段式待轉的原生批次（`docs/sumo-cosim-and-native-core.md:86-94`）。跨場址兩邊都還要校正（同檔 :117–119） |
| 大路網與高速公路（G12） | SUMO 有成熟的路網、需求與輸出工具（同檔 :172）；C01 一個早峰 7,245 輛（同檔 :129） | 同左 | 自然的分工：SUMO 跑路網，Junction 跑匝道或事故區 [推導] | 只有調查文件，沒有模型（`docs/realism-goals.md:29`）。Junction 在路網規模的吞吐量沒有量過 |
| 中觀（G17） | 可改 `src/mesosim`（MESegment 等） | 可把 SUMO meso 當背景 | 同左 | 主線的舊 FIFO 沒有向後傳遞的空間，封道案例的混合模式比全微觀平均旅行時間快 6.6%（`docs/realism-goals.md:34`）。未合併分支上，新 LTM 在合成案例對 `sumo-micro` 的密度 MAE 是 2.20，SUMO MESO 15.50、meso-LTM 7.75（2.3）。演算法與 SUMO meso-LTM 同源，都出自 Ni 等人 |
| 巨觀（G18） | SUMO 沒有動態巨觀模型可改（Q4） | 同左 | 同左 | 只有設計草稿（`docs/realism-goals.md:35`）；(e) 的 OTM 可當對照或替代 |
| 沙盒與研究核心分裂 | 若 Studio 必須不靠伺服器執行，就不會消失：官方瀏覽器版 SUMO 未找到，沙盒仍要自研 [假設：無伺服器 Studio 是需求] | 同左 | 同左 | 見 4.4 |

### 4.3 各方案的細節

#### (a) 分支 SUMO

- **工作量** [估計]。單位沿用 G15 設計：S 約一個工作階段，M 為 2–4 個，L 為 5 個以上（設計 :460）。
  - 物理接進 SUMO 車輛更新：L 以上。依據是 `native/core` 4,830 行與 JS 編排都要改寫成 SUMO 的車道座標與更新順序。
  - 二維借道與指揮者：L。依據是 Q2、Q3 列的限制都在上述核心檔內。
  - 台灣機車：L。依據是要改 SL2015 本身。
  - 瀏覽器：官方 WASM 版未找到（Q6）。要嘛自己做 WASM 移植（L 以上，依據是 C++ 原始碼量與 PR #18310 的 15 個檔、2,443 行新增還是草稿 [cited：`gh api repos/eclipse-sumo/sumo/pulls/18310`]），要嘛保留 (d) 的沙盒。
  - 持續成本：上游 main 在 2026-08-26 之後約三個月有 1,292 個 commit [cited：`gh api "repos/eclipse-sumo/sumo/commits?sha=main&since=2026-08-26T00:00:00Z&per_page=100" --paginate --jq '.[].sha' | wc -l`，2026-11-26 執行]，每次跟版都要重新合併核心檔的修改 [推導]。C++ 原始碼約 30.6 MB [cited：`gh api repos/eclipse-sumo/sumo/languages`]。
- **準確度證據**：沒有直接證據。分支後的車流準確度起點就是 SUMO 本身。SUMO 在 A02 出口流量較好的證據是初步的（2.3）。
- **授權**：見 Q5（i）。散布就要提供修改檔原始碼；與 Junction 未定的授權綁在一起。
- **風險**：
  - 核心檔改動與上游衝突。
  - SUMO 的一維車道座標限制物理與二維行為的表達力 [推導]。
  - 沒有 WASM 移植時，瀏覽器仍要第二套引擎。
  - JS／C++ 逐位元一致的既有驗收（`docs/sumo-cosim-and-native-core.md:268`）要改寫。
- **怎樣算超越**：同一套件上，分支版的誤差不大於原版 SUMO（G15 規則）；另外新增的物理與二維行為要過 G9、G3／G24 的驗收。

#### (a′) SUMO 內新子類別與上游貢獻

- **工作量** [估計]：每個新跟車或換車道模型 M。依據是 SUMO 的新跟車模型開發文件，需要 C++ 類別、模型註冊與編譯（`docs/sumo-cosim-and-native-core.md:261`、:263 引用 [Car-Following_Model](https://eclipse.dev/sumo/docs/Developer/How_To/Car-Following_Model.html)）。上游審查時程不受 Junction 控制。
- **準確度證據**：與 (a) 相同。
- **授權**：新子類別依 NOTICE 可視為獨立模組（Q5）；貢獻上游則依 EPL 並簽 Eclipse 貢獻協議。
- **風險**：只涵蓋 SUMO 的類別介面能表達的行為。物理、員警、自由二維都不在介面內 [推導]。
- **怎樣算超越**：新模型在 SUMO 內，以等預算校準勝過 SUMO 既有模型。這就是 G15 規則套在 SUMO 內部。

#### (b) 外部以 libsumo／TraCI 驅動 SUMO

- **工作量** [估計]：連結已有（C01，`docs/sumo-cosim-and-native-core.md:121-139`）。物理與二維仍全部在 Junction（4.2），所以這部分的工作量和 (d) 相同，另加每步雙向同步的轉接，規模 M。
- **每步成本**：TraCI 的官方數字見 Q7；推得 Bologna 情境每步多 4.0–16.4 ms。libsumo 沒有官方數字。
- **準確度證據**：與 SUMO 本身相同；Junction 覆寫的部分沒有獨立證據。
- **授權**：見 Q5（ii）。使用者另裝 SUMO 時不觸發義務。
- **風險**：
  - 兩邊同時想控制同一輛車時，行為由 API 的安全檢查決定，例如 `setLaneChangeMode` 預設保留安全檢查（[Change Vehicle State](https://sumo.dlr.de/docs/TraCI/Change_Vehicle_State.html)）。
  - libsumo 不支援多用戶端與 Windows GUI（[Libsumo](https://sumo.dlr.de/docs/Libsumo.html)）。
- **怎樣算超越**：覆寫後的整體誤差不大於純 SUMO。

#### (c) 混合共模擬

- **工作量** [估計]：骨架已在。剩下的是：
  - 交界前傳下游速度與入口回壓；
  - 漏回覆、部分提交、重試與事故移除的驗證；
  - 分段量測效能。

  規模 M–L，依據是 `docs/sumo-cosim-and-native-core.md:265-266` 列的兩項後續。
- **準確度證據**：
  - 交接的守恆與重跑一致性都已驗收（同檔 :193–252）。
  - 對現地的準確度，混合目前多數不比 SUMO 單跑好（中，未等預算校準）：AMIT A02 出口流量 SUMO 三片過門檻、混合一片過；安坑收束與兩處匯流混合較差或無差；安坑末端移動等待線在兩天中一天顯著改善、一天區間跨零（2.3，`docs/engine-field-validation-results.md:316-333`、:1157–1168、:1928、:2103）。
  - 兩邊都還高於 15% 流量或 5 km/h 車速門檻（同上）。
- **授權**：與 (b) 相同。
- **風險**：
  - 邊界處的速度落差。1,200 組最大 15.77 m/s（同檔 :219）。
  - 假隊列：兩邊容量不一致時出現（設計文件 `docs/superpowers/research/2026-11-24-freeway-interchange-brief.md:187` 的二手結論）。
  - 每步成本未量。
  - 沒有 WASM 版 SUMO 時，瀏覽器不能用。
- **怎樣算超越**：同一路網，混合版在局部區的誤差不大於全 SUMO，背景區不變差。

#### (d) 自研重新實作並強化

- **工作量** [估計]：
  - G15 P5–P11 的規模是 M、L、S–M、L、M、M、L（設計 :469–475）。依 :460 的換算，下限約 22 個工作階段 [推導：2＋5＋1＋5＋2＋2＋5]。
  - 另有 G3、G12、G13 方案 C、G16、G17、G18、G21–G26 各自的工作，本文不逐項估。
- **準確度證據**：
  - 相同參數的跟車與 SUMO 幾乎相同（強，合成對照）。
  - 單獨對比時，首車 MAE 與放行時距初步落後 SUMO（中，未等預算校準；`docs/engine-field-validation-results.md:280-292`）。
  - 中觀合成案例領先 SUMO MESO（弱，合成、未驗證、SUMO 未校準）。
  - 物理只有 NHTSA 三案（弱）。
- **授權**：見 Q5（iii）。另要決定讀 SUMO 原始碼行號的做法要不要改。
- **風險**：
  - 維護兩套引擎（4.4）。
  - 重做 SUMO 已成熟的路網工具。
  - 等預算校準後若仍落後，要改用 ML 後備（`docs/realism-goals.md:5`），或接受並記錄剩餘誤差。
- **怎樣算超越**：每層都以 G15 規則對 SUMO（能跑的層）；SUMO 沒有的層另訂驗收：
  - 物理：G9 碰撞驗證台；
  - 二維：G3、G24 的完成條件，並在同一情境與 SUMO 對向超車、bidi 窄路對照；
  - 指揮：G19、G22；
  - 中觀：G17，同資料、同預算、留出日期對 SUMO MESO；
  - 巨觀：G18，以留出日期驗證流量、密度與旅行時間（`docs/realism-goals.md:35`）。

#### (e) 某一層改用其他開源引擎（例：OTM 作巨觀）

- **工作量** [估計]：接入與格式轉換 M；OTM 未安裝（meso-macro 設計 :153）。
- **準確度證據**：無。本 repo 沒有跑過 OTM。
- **授權**：BSD-3-Clause（同處），義務比 EPL 輕。
- **風險**：多一個外部依賴。台灣機車不在其模型內 [假設：未查證]。
- **怎樣算超越**：作對照組時不必超越；作底層時用 G18 的驗收。

### 4.4 沙盒與研究核心的分裂

這是自研本身的成本。若 Studio 必須能不靠伺服器在瀏覽器執行 [假設：本文沒有查到使用者對此的明文要求，`studio/README.md:12` 的匯出網站是現有做法]，(a)、(b)、(c) 都消除不了它，因為官方瀏覽器版 SUMO 未找到（Q6）[推導]。現有證據：
- 同名參數意義不同：沙盒 IDM 的 `b` 是舒適減速度，核心的 `braking` 是最大煞車（`docs/superpowers/specs/2026-11-24-vehicle-catalog-design.md:31`）。
- 功能要搬兩次：G13 方案 C 要把研究核心的策略換道、MOBIL 與待轉區移植到沙盒（`docs/realism-goals.md:30`）；G5 另要讓沙盒接參數庫並校準（同檔 :22）。
- 校準結果不能直接共用：G15 的校準在研究核心上做，G5 要等 P10 之後才搬到沙盒（設計 :479）。

三條路 [估計，規模單位同上]：
1. **維持分裂**：每個行為功能做兩次，持續成本與功能數成正比 [推導]。
2. **沙盒改呼叫編成 WASM 的研究核心**：已在規劃（`docs/sumo-cosim-and-native-core.md:267`）。但 C++ 核心只涵蓋部分計算，路權初判、跨道規劃與事件仍在 JS（同檔 :7）。走廊 JS 25,921 行也要能在瀏覽器跑，規模 L 以上；兩種原生工具鏈的 WASM 建置還沒驗證（同檔 :268）。
3. **合成一套核心，分精度等級**：沙盒的二維行為（閃車、會車、旗手）要併進核心，規模 L 以上；既有的逐位元驗收要重建。

## 5. 缺少的證據

決定前需要量的東西。本文沒有做任何一項。

1. **G15 等預算校準的結果（P5–P8、P10）。** 現在「SUMO 較準」只有未校準的初步證據（2.3）。
2. **G15 的容許差 δ。** 照字面是 δ = 0，或採非劣性容許差，還沒定（設計 :508，Q1）。這會改變「不大於 SUMO」的意思。
3. **共模擬每步成本。** TraCI 往返加 Junction 步進，報 p50／p95／p99（`docs/sumo-cosim-and-native-core.md:266`）。現在只有官方 Bologna 數字與 libsumo 合成量測（Q7）。
4. **只有汽車的版本與公開軌跡（P9）。** 能拆開「機車模型的差」與「汽車模型的差」。
5. **中觀在現地資料上的結果。** M0／M1 只有合成案例（2.3）；G17 的完成條件要留出日期與相同預算。
6. **二維行為的同情境對照。** 用 G3、G24 的情境，在 SUMO 開對向超車與 bidi 窄路，和沙盒比停住時間與接觸。本文只讀了 SUMO 原始碼（Q2）。
7. **`alternateOneWay` 能否依觀測清空。** 例如搭配感應式號誌（Q3，未驗證）。
8. **跟版成本。** 若考慮 (a)，先量上游在 `MSLaneChanger.cpp`、`MSLane.cpp`、`MSVehicle.cpp`、`MSLCM_SL2015.cpp` 這幾個檔的改動頻率。
9. **Junction 在路網規模的吞吐量。** 與 SUMO 跑同一路網（G12 前置）。現有 JS 壓力測試是 912 輛（`docs/sumo-cosim-and-native-core.md:266` 引 `docs/shared-core.md:62`）。
10. **碰撞驗證台（G9）。** 物理是 SUMO 沒有的層，但「有」不等於「對」。
11. **Junction 的授權。** 它決定 (a) 能否散布（Q5）。
12. **瀏覽器 SUMO 的進展與需求。** PR #18310 若合併，「官方瀏覽器版未找到」的前提要重查。另要確認 Studio 是否必須能不靠伺服器執行。

## 6. 建議（待使用者決定）

以下是本文的建議，不是決定。

1. **分層混合，不分支 SUMO** [選擇]。依據：
   - SUMO 沒有撞後物理（Q1），自由二維運動不是內建行為（Q2），員警指揮未找到（Q3），官方瀏覽器版未找到（Q6）。這四層在 (b)、(c) 下要自研；在 (a) 下要自己改 SUMO 或自己做 WASM 移植（4.2）。
   - 在這四層上，(a) 的成本最高，而且跟版成本持續存在 [推導]。
2. **局部跟車、換道與路口放行，先完成 G15 P5–P8，再決定要不要保留 Junction 的模型。** 相同參數下兩邊的跟車幾乎相同（2.3），差距在周邊規則。所以「超越」在這一層的含意是：依現地資料校準這些規則，再加台灣特有的規則。若等預算校準後 SUMO 仍較準，依既有原則採用 SUMO 的模型或其規則（`docs/sumo-cosim-and-native-core.md:115`）。
3. **大路網與高速公路走 (c)。** SUMO 跑背景，Junction 跑匝道、事故與混流熱點。先量共模擬每步成本（第 5 節第 3 項），再決定規模上限。
4. **中觀與巨觀走 (d)。** 中觀已重新實作 Ni 等人的 LTM（與 SUMO meso-LTM 同源）；巨觀 SUMO 沒有對應模型。同時把 SUMO MESO、meso-LTM、OTM 當對照組，以 G17／G18 的現地驗收決定。
5. **SUMO 保留為每一層能跑的等預算對照組。** 只在完成 G15 規則後才寫「不大於 SUMO」。
6. **(a′) 只在兩種情況下考慮：** 某個模型需要 SUMO 的車輛更新週期，或使用者希望回饋上游。
7. **沙盒與核心分裂**，三條路（4.4）要使用者選。本文傾向先量「核心編成 WASM」的可行性，再決定 [選擇]。
8. **兩件只能由使用者決定的事**：
   - Junction 的授權（Q5）；
   - G15 的 δ（第 5 節第 2 項）。

## 7. 先前說法的核對

| 先前說法 | 判定 | 依據 |
| --- | --- | --- |
| SUMO 碰撞後只會停車、傳送或移除車輛 | **大致證實，但不完整** | 動作有 `none`、`warn`、`teleport`（預設）、`remove`，`none`、`warn` 讓車繼續開（Safety.md:26–30）。停車是 `--collision.stoptime` 的效果，停之前會依碰撞角度改速度（追撞取較小速度、側撞減半、對撞歸零），沒有質量（MSLane.cpp:2112–2162）。沒有撞後物理這一點證實 [cited] |
| 車道以外的自由二維運動不是 SUMO 的設計前提 | **證實**（[推導]） | 側向位置限在 [−laneWidth/2, laneWidth/2]（SublaneModel.md:35）。借對向要預先定義鄰接（OppositeDirectionDriving）。車放到路網外就不自行移動（moveToXY）。文件沒有寫「設計前提」這幾個字，這是由上述限制推得的。行為比先前說的多：可借對向繞過停住的車，也有 bidi 窄路（Q2）。行人另有 JuPedSim 二維模型 |
| SUMO 沒有內建旗手 | **部分有誤** | 沒有旗手或員警實體，員警指揮優先於號誌也未找到。但有 `alternateOneWay` 號誌布局，模擬工區或窄路的輪流單向放行並插全紅清空（Traffic_Lights.md:107–109；PlainXML.md:174）。另有 bidi 窄路依優先權入場（ChangeLog.md:444）。兩者都不需要 TraCI。全紅長度依幾何在建網時算定（NBOwnTLDef.cpp:650–651） |
| 依 EPL-2.0，修改 SUMO 就有公開原始碼的義務 | **部分有誤** | 義務在「Distribute」時才生效（LICENSE §3.1，:108–114；定義 :50–51），只修改、自用不觸發。範圍是修改過的 SUMO 檔案；新的跟車、換車道子類別與 device 依 NOTICE 可視為獨立模組（NOTICE.md:124–139）。另有 GPL-2.0-or-later 次要授權（NOTICE.md:22–27）。「散布修改版就要提供修改檔的原始碼」這部分正確 |
