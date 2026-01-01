# SUMO 對照、共模擬與 C++ 遷移

Junction 的交通與物理以獨立 C++ 核心為目標，研究情境聚焦台灣汽機車與行人混流、道路環境及事故。SUMO 可作背景路網、比較基準與雙向共模擬端。共模擬每一步的車輛由單一引擎負責，兩邊交換有明確座標、車道、時間和接收條件的邊界狀態。 [現有同步協定](synchronous-boundary.md) · [A05 橋接](../cosim/README.md#雙向交換)

## Junction 原生交通與物理核心

`native/core` 是 Junction 自己的 C++ 運算入口。可執行縱向步進、多車初始占用、預約索引、前車及進場查詢、四向 STOP 放行、無號誌隊列仲裁、雙向窄路放行、預測式拉鍊匯流及幾何路徑衝突仲裁，也可執行輪胎、車身、碰撞、形變、零件損傷、故障效果、脫落輪動力、事故車占道投影及復歸幾何檢查。路權初判、跨道規劃、事件及物理交接流程仍由 JS 編排。`native/sumo` 是接入 SUMO 的另一個 C++ 執行程式。 [走廊步進入口](../research/corridor-world.mjs) · [原生模組載入](../physics/native-core.js)

設定 `JUNCTION_NATIVE_CORE` 讓走廊 CLI、本機 Studio 核心及 Node `PhysicsWorld` 使用編好的 `junction_core.node`。設定後載入錯誤會直接回報。瀏覽器沙盒使用 JS。場景、動作日誌與觀測格式沿用既有協定。每個走廊實例重用一份 C++ 占用索引，每步清除上一幀資料，同一步新增的預約在下一次查詢前成批提交。一次原生查詢檢查路徑範圍內所有車道與接線，包括只在指定接線起點適用的車號豁免。效能待完整交通步進能批次更新後量測。 [逐步占用索引](../research/corridor-native-occupancy.mjs)

```powershell
cmake -S native/core -B native/core/build -G "Visual Studio 15 2017" -A x64 -DCMAKE_TRY_COMPILE_CONFIGURATION=Release
cmake --build native/core/build --config Release
$env:JUNCTION_NATIVE_CORE = (Resolve-Path native/core/build/junction_core.node).Path
node --test research/corridor-native-core.test.mjs
```

Windows x64 的四向 STOP 合成混流對照通過。汽車、機車與行人沿用相同需求，兩條執行路徑的 501 幀具有相同 SHA-256，兩起未停越線也一致。占用檢查另核對同距離前車的順序、側向邊界和當步新增區間。 [驗收程式](../research/corridor-native-core.test.mjs)

單次偏心撞擊對照以 0.01 秒子步執行，兩條執行路徑的接觸時間、法向及切向衝量、耗能、兩車末速和偏航角速度完全一致。此時接觸約發生於 0.149 秒，法向衝量約 8,097.5 N·s。 [物理接觸入口](../physics/rigid.js) · [C++ 解算](../native/core/contact.cpp)

輪胎模型在每車每個物理子步把所有輪位送入同一次原生呼叫。低抓地轉向煞車對照含單側煞車失效、ABS 開關、輪胎鎖死及輪胎脫落。20 個子步的逐輪受力與車輛狀態差在 `1e-9` 容許誤差內，離散輪胎狀態一致。 [輪胎解算](../native/core/wheel.cpp) · [輪胎對照](../research/corridor-native-core.test.mjs)

同時接觸以一批競合衝量求解，既有接觸排序、恢復係數及摩擦設定保留。三車偏心擠壓的兩處接觸同時發生於約 0.125 秒，兩條路徑的接觸事件、最終位置、速度及偏航角速度完全相同。 [多接觸入口](../physics/world.js)

C++ 可將逐輪合力與偏航力矩積分為車速、偏航、俯仰、側傾和機車傾角。連續接觸之間的移動位置另用一次批次呼叫更新。汽車低抓地煞車及機車低速轉向的 20 個子步在 `1e-9` 容許差內，包括由碰撞世界接手位置積分的模式。 [車身積分](../native/core/body.cpp) · [車身對照](../research/corridor-native-core.test.mjs)

原生接觸搜尋用分離軸和旋轉速度界限推進至凸輪廓的首次接觸。複合或潰縮車身的凸件各自搜尋，JS 保留命中排序、拼接接觸面和靜態穿透修正。一個帶旋轉和雙件輪廓的案例在約 0.14149 秒出現接觸，接觸量及最終姿態的最大絕對差約 `9.1e-13`，同案例的高架探針無接觸。 [原生時間搜尋](../native/core/sweep.cpp) · [複合輪廓入口](../physics/rigid.js)

原生占用投影在同一呼叫裁切一輛車經過的車道及接線區間，保存彎道加寬、安全側向包絡和已提交中心。進場預留可先保留占用，等提交後再取得車輛中心。路徑清單和各車輛的預約順序由既有核心維護。四向 STOP 混流的 501 幀雜湊仍與 JS 一致。 [區間投影](../native/core/longitudinal.cpp) · [接線及進場回歸](../research/corridor-native-core.test.mjs)

碰撞寬相位以一次原生呼叫建立網格、去除重複對並篩選候選。脫落零件與原車的分離仍用輪廓確認。八個車身的合成對照使用 25 個子步，候選數、按序碰撞事件與末態完全相同。高架探針無接觸，重疊零件待和原車真正分離才解除排除。 [候選網格](../native/core/broad_phase.cpp) · [物理世界入口](../physics/world.js)

三次偏心撞擊的凹陷深度在 C++ 和 JS 完全一致，受撞側依序增至 0.249、0.369 和 0.473 公尺，另一側維持零。同一對照也核對測站能量、碰撞事件、重建輪廓和車體外框。零件處理由共用 JS 邏輯更新，該案例無車輪脫落。 [凹陷計算](../native/core/damage.cpp) · [輪廓重建](../physics/structure.js)

縱向步進以一個原生呼叫計算移動前車的煞停距離、跟車速度、放行後速度及位移，並回傳受駕駛反應暫停時的位置。四向 STOP 的 501 幀仍完全一致。機車跟隨慢速汽車的 98 個共同影格中，位置、速度及車間距差均小於 `1e-9`，最小車間距符合設定。各代理的路權處理及預約順序維持既有核心。 [縱向整合](../native/core/longitudinal.cpp) · [跟車對照](../research/corridor-native-core.test.mjs)

受損輪廓也由 C++ 依各面的凹陷切割、合併凸片，供下一次接觸使用。不同方向的三階段撞擊中，兩條路徑產生相同的 2、4、5 個凸片，頂點、順序、外框和四次接觸時刻一致。接觸數值的最大絕對差約 `1.14e-13`。這組未達全車潰縮或觸發零件脫落。 [車體輪廓](../native/core/crush_outline.cpp) · [物理端介面](../physics/structure.js)

側撞對照在約 0.073214 秒讓左前輪脫落。C++ 和 JS 的六次接觸順序、故障狀態、脫輪事件、速度及慣量完全一致。分離後的 1,482 kg 車身與 18 kg 車輪保留原有總質量。此對照聚焦汽車脫輪，二輪車及脫落車輪的後續碰撞另行驗收。 [部件與脫輪動力](../physics/components.js)

每步開始時把現有車輛的車身投影合成一批，換道車可保留原車道及目標車道的範圍。待轉跨列和緊急車跨線預約依原代理順序提交。跨接線、包絡模式及輸出容量擴張通過同一檢查，四向 STOP 的 501 幀及機車跟車結果也維持一致。 [多車占用](../research/corridor-native-occupancy.mjs) · [關鍵對照](../research/corridor-native-core.test.mjs)

脫落輪的滾動、側滑和偏航衰減也可在 C++ 批次計算。兩起相隔 256 公尺的側撞讓兩個脫落輪同時在場，後續四次接觸的對象與奈秒時間一致，兩輪皆於 19.43 秒靜止。取樣狀態的最大絕對差約 `2.37e-10`。對照採預設路面，使用自訂路面回呼時仍按原車身順序處理。 [脫落輪更新入口](../physics/world.js)

同一步的四向 STOP 路口交由 C++ 批次選出各自放行的車。完全停車、緊急優先、到達順序及右方讓行的層級沿用既有規則。互相讓行時按原代理 ID 的 UTF-16 順序解開循環。車身、行人及出口檢查仍決定有哪些候選可參加。兩組同時放行及四向 STOP 501 幀的對照通過。 [批次仲裁](../native/core/traffic_control.cpp) · [放行測試](../research/corridor-all-way-stop.test.mjs)

車輛的輪胎壓力、煞車容量和方向盤故障按物理子步交由 C++ 計算漸變進程及疊加效果。預置漏氣與側撞新增漏氣共用原零件 ID。1 秒側撞對照中的八筆故障事件、零件狀態和十三筆接觸順序一致，取樣車身運動的最大差約 `1.22e-15`。C++ 選取已達發布時間的故障，JS 維護發布紀錄及重播格式。 [故障效果入口](../physics/faults.js)

無號誌路口把車輛等待關係交給 C++ 批次選擇每個路口的放行車。停住的車只有在每一輛直接阻擋者都繞回同一等待關係時才可解除互讓循環。壅塞交替依最近放行、距離及到達順序選車，實際通過後才更新上次放行。既有合成案例核對了多車互讓、移動阻擋者、出口封閉及跨法域行向。 [等待圖與交替](../native/core/traffic_control.cpp) · [路口對照](../research/corridor-taiwan-junction.test.mjs)

事故車亦可用原生批次投影比對掃掠輪廓、車道寬與高程。三幀移動事故車案例與 JS 完全一致。移動途中占三條地面車道，終點只占一條，地面後車停車且高架車維持 8 m/s。原 ID 最後依現有流程清除。這次對照使用平地與分層高架，曲線里程及掃掠代理仍由 JS 準備。 [事故占道入口](../research/corridor-roadside-stops.mjs)

雙向窄路啟用原生核心時，每步以一個批次完成各窄段的放行判定。五項關鍵回歸涵蓋同時仲裁、車隊清空、事故占道、坡道救援優先與避車灣容量。JS 負責車身占用、救援車辨識及事件。 [雙向窄路](../research/corridor-single-lane.mjs)

事故車復歸時，C++ 計算最近路線里程，檢查全車入道、靜止姿態及車身重疊。一次重疊查詢涵蓋現有車身、障礙物和同一步已接受復歸的車身，保留垂直分層及掃掠占用。JS 管理原 ID、續行路徑、重試及最後提交。原生測試通過高架分層、車身邊界、停車占道和封路重試。封路案例的原車在 31 次重試中保持靜止，開放後成功交還並行駛至原定出口。 [復歸檢查](../research/corridor-physics-return.mjs) · [復歸回歸](../research/corridor-physics-return.test.mjs)

預測式拉鍊匯流以一次 C++ 呼叫仲裁多個出口。前一輛清空的車決定是否優先讓另一入口，並按預計到達時間、等待時間與固定的車輛 ID 次序處理同時請求。C++ 同時彙整各出口的車身清空時間。JS 依路線、車身占用、可停車距離及封閉車道判定哪些車輛可參與。四項原生回歸核對三個匯流區的獨立結果、清空期間的減速、交替優先和解除出口封閉。 [匯流入口](../research/corridor-merge-guard.mjs) · [匯流測試](../research/corridor-merge-guard.test.mjs)

匯流的實際占用也由多車批次按序更新。獨占匯流每步只允許一個競爭入口取得占用。支援同一方向跟進的匯流會保留來源方向與尾部清空限制。拉鍊模式將預測出的速度上限納入縱向步進，保留減速與進入事件。合成對照中的 61 幀和 JS 雜湊相同，另測得無可接續預約時仍依煞停限制等候。 [匯流步進回歸](../research/corridor-merge-guard.test.mjs)

幾何路徑衝突先以 C++ 批次預估到達與清空時間，再仲裁各衝突區的競爭時窗。兩次呼叫之間由 JS 核對下游空間和管制。多車步進會依照預測放行、出口受阻的車輛名單及當步已提交的實際占用判定停等。即使前車在一步內通過整個區域，占用仍保留到下一步。JS 同步占用給同一步的換道等逐車流程。關鍵案例核對無預選方向時的占用、出口受阻、換道預覽、按序放行與重播，雙方離場且無車身交疊。 [路徑衝突](../research/corridor-path-conflicts.mjs) · [合成回歸](../research/corridor-path-conflicts.test.mjs)

讓路、圓環及台灣無號誌路口共用 C++ 來車預測。每步批次找出車頭前的接線、沿圓環延伸的候選，以及依速度與加速度推算的到達時間。每條路線的接線資料重用，同路線的多車可共用同一份輸入。JS 依行進順序檢查號誌、封路、放行資格與續行情形，再決定哪些預測進入讓路判斷。五項原生回歸核對直接來車、圓環續行、汽車讓機車、紅燈與封路，以及四向互讓。 [來車預測](../research/corridor-yield.mjs) · [合成回歸](../research/corridor-yield.test.mjs)

符合批次條件的置中車流由 C++ 按既有順序查詢前車、計算縱向運動並登記車身掃掠。掃掠會立即進入原生占用索引，供下一輛車的路徑查詢使用，亦涵蓋跨車道接線。JS 同步占用紀錄並提供各車的有效抓地、能見度限速、封路距離和邊界位置。規則允許時，同一步可交錯執行原生批次和受號誌管制的逐車流程，每批讀取前面車輛已提交的占用和出口名額。合成對照包含共用出口掃掠、98 個汽機車跟車影格、501 幀四向 STOP，以及霧中限速、薄油污、突發路障及同步出口。 [多車步進](../native/core/longitudinal.cpp) · [原生回歸](../research/corridor-native-core.test.mjs)

共有或分組的同步出口名額也由 C++ 依原順序扣除。扣完後，後續車輛在出口前煞停；未分配接收組的外部車輛也會等候，其他出口仍可放行。JS 按原生結果提交交接紀錄，供當步後續進場查詢使用。五幀合成對照涵蓋共享組、獨立組、未分配車輛及全場限額，C++ 與 JS 的完整輸出一致。 [同步邊界](synchronous-boundary.md) · [容量對照](../research/corridor-native-core.test.mjs)

封路和紅燈同時生效的合成案例中，夾在兩個 C++ 批次之間的車由逐車流程處理紅燈，另一輛則在 C++ 原生批次中依封路距離煞停。各自開放後恢復通過，21 幀的事件和觀測與 JS 一致。另驗證車頭已越過封路線時可繼續清空。 [混合步進對照](../research/corridor-native-core.test.mjs) · [封路回歸](../research/corridor-controls.test.mjs)

基本號誌接線可以批次步進。JS 提供當步號誌及停止線位置，C++ 以當步最新車身掃掠檢查綠燈出口是否能容納全車。路障未清除時，車停在停止線前並回報出口回堵。路障清除後恢復通過，仍以原有停止線 ID 發布訊號事件。13 幀合成對照與 JS 一致。 [號誌及出口回歸](../research/corridor-native-core.test.mjs)

基本號誌的交叉衝突也使用同一批次。每輛車進入接線時立即更新占用者，後續車輛按序檢查對向或交叉占用。兩個衝突方向同時顯示綠燈時，先進入的一輛車在第 2 步取得占用。預設等既有占用車的車尾清出接線。若設有幾何清空點，C++ 逐車比對已占用車的路徑進度，全部越過各自清空點才提前放行。缺少進度的事故車仍保留占用。兩種模式各 55 幀與 JS 一致。特殊路權仍走既有逐車流程。 [雙模式回歸](../research/corridor-native-core.test.mjs) · [多車與事故車回歸](../research/corridor-queue-discharge.test.mjs)

允許同一接線連續放行時，C++ 依原車輛順序逐一計入已承諾車輛的長度及間距。若啟用出口占用扣除，已計入容量且橫跨出口起點的車維持單次計算，出口較深處的車及路障仍保留實體間距。合成案例的後車由第 73 步提前到第 60 步通過，C++ 與 JS 的通過時刻相同，並核對了短出口的公車及路障限制。 [出口容量與回歸](../research/corridor-queue-discharge.test.mjs)

一般 STOP、四向 STOP 及沒有額外讓路規則的閃紅、閃黃可用同一批次。已完成停車及四向放行的判定提供給 C++ 做煞停和移動，JS 按原規格記錄停等時間和通過事件。四向 STOP 案例每車先停滿四步，共四車依序通過。獨立的閃紅、閃黃案例分別核對完整停車與 5 m/s 的通過限速。兩組各 241 幀的完整雜湊與 JS 一致，另核對含滾停行為的 501 幀舊案例。 [STOP 與閃燈回歸](../research/corridor-native-core.test.mjs)

普通讓路、許可綠燈、閃紅讓閃黃及紅燈右轉可將當步來車判斷交給批次步進。沿用原本的號誌、停車和優先來車規則，C++ 再結合路權占用和出口空間完成移動。紅燈右轉做三組對照，無衝突及有優先車各 121 幀。有行人衝突的案例共 221 幀。三組均與 JS 一致，等待事件保留原本的優先車 ID 或行人占用原因。 [紅燈右轉回歸](../research/corridor-native-core.test.mjs) · [讓路回歸](../research/corridor-yield.test.mjs)

平交道的警報、預號誌及進場速度上限可供 C++ 批次使用。開放軌道時仍檢查出口空間、車長和清空緩衝。出口紅燈讓車無法清出軌道時，C++ 會在平交道入口保留停等。驗收包含重疊列車警報、已進車清空、下游紅燈及車尾離開前的限速。 [平交道回歸](../research/corridor-rail-crossing.test.mjs)

台灣無號誌交替放行及雙向窄路可接到同一個多車批次。既有調度先決定當步允許的方向或車輛，C++ 依序執行煞停、通過、接線占用與出口檢查。窄路的預約從提前設置的讓行線開始，涵蓋接線以外的進場縮減段及出口緩衝。驗收核對當步新預約、對向等待、救援車抵達前已承諾通過的車、車身過長，以及無號誌路口的四向互讓和 18 車交替放行。 [窄路回歸](../research/corridor-single-lane.test.mjs) · [無號誌回歸](../research/corridor-taiwan-junction.test.mjs)

標記鑽縫區內的機車由 C++ 選擇前車、檢查側向空間與掃掠占用，並算出限速及區尾回正條件。JS 逐車提交更新，讓同一步的後車讀到已提交的占用。無原生模組時沿用 JS 參考實作。關鍵回歸涵蓋左右側移、空間受阻、超越後回正與區尾停等。 [機車鑽縫](motorcycle-filtering.md)

鑽縫車道上的置中汽車可與機車共用原生路面占用。汽車批次跟車時計入同道的側向淨距，提交掃掠時保留車身橫向範圍、車種和速度。機車逐車查詢同一份 C++ 索引，每次查詢傳入自身狀態和車道設定。車輛 ID 每步登錄一次，供同縱向位置的候選車排序。 [原生混流回歸](../research/corridor-native-core.test.mjs)

可直接沿路線減速或駛入避車處的故障車，由 C++ 批次套用停車距離、保留車身占用，並避免消耗出口轉送名額。JS 負責避車處選擇、修復及停車事件。需要換道或因封路重規劃的故障車沿用逐車流程。 [故障停靠案例](../research/corridor-pullover-demo.mjs)

緊急號誌優先可與 C++ 多車批次併用。當步的號誌計畫、行人占用與緊急車通行許可先確定，C++ 依車輛順序推進並更新掃掠。配置救援通道的場景也可批次推進一般置中車流。路線經過救援通道或正在應變側移的車仍用逐車幾何，涵蓋車頭先於車身中心進入管理車道的情形。緊急號誌和彎道路障清除兩組各 281 幀，完整重播雜湊與 JS 一致。 [合成回歸](../research/corridor-native-core.test.mjs)

有兩段式待轉的路口，直行等一般動線也可使用 C++ 批次，並與待轉動線交換同一步的占用。經過待轉進出口的車輛仍逐車更新格位、側移與清空事件。錯位待轉格案例的四輛機車及一輛橫向汽車皆完成，901 幀的重播雜湊與 JS 一致。 [待轉合成回歸](../research/corridor-native-core.test.mjs)

排隊起步延遲接入原生批次。JS 保留按種子與車輛 ID 選定的延遲和事件格式，C++ 只在車輛原可起步時生效，並以停等姿態提交該步掃掠，供後車接續查詢。短暫轉綠再轉紅會取消該輪延遲，下一次轉綠重新計時。281 幀合成重播與 JS 一致，車首及後車依序通過。原生模組的批次欄位新增起步延遲旗標，升級時須重建模組。 [起步合成回歸](../research/corridor-native-core.test.mjs)

STOP 合規設定可以使用 C++ 多車批次。既有種子選定各車完整停車或滾停意向，再由批次套用可行速度、出口空間與動線占用。原生結果保留第一個阻擋的管制點，即使有更近的前車，也能保留滾停受阻的事件原因。四向 STOP 汽機車混流合成案例保留兩筆滾停違規，501 幀與 JS 相同。 [原生 STOP 回歸](../research/corridor-native-core.test.mjs)

紅燈遵守與黃燈續行使用同一套原生步進。需要讀取當步淨空的車會切成單車工作，在前車的占用已提交後才評估進入許可，再由 C++ 套用管制和掃掠。其他符合條件的車仍合併成多車批次。合成的紅燈遲滯進入和黃燈續行跨到紅燈兩組各 601 幀，與 JS 有相同重播及事件來源。 [號誌原生回歸](../research/corridor-native-core.test.mjs)

故障車的停妥、等待避車處及逾時中止由 C++ 判定。接管、事故物件及返回交通都共用帶高程的原生車身重疊檢查，回報第一個重疊物件供原診斷使用。前軸煞車限制對照中，C++ 與 JS 都在第 31 步接管、第 32 步發布故障、第 59 步停妥、第 121 步清除，後車於第 299 步抵達。 [故障重播](../research/corridor-brake-fault-demo.test.mjs) · [復歸幾何](../research/corridor-physics-return.test.mjs)

## 研究價值與驗收

| 研究方向 | 第一個驗收 |
| --- | --- |
| 台灣混流 | 在相同實測幾何、時制、需求及評分規則下，比較 SUMO 預設、校正後的 SUMO（含適用的子車道模型）與 Junction。先在開發場址選參數，再凍結設定到保留路口。優先檢查機車側向淨距與並排、綠燈放行時距、完整隊尾及通過量。 |
| 環境與個體物理 | 以相同混流場景、需求及種子，比較乾地與局部低摩擦，記錄個體的煞停距離、滑移、接觸及停穩占道，並量測後車與隊列的反應。每個物理量保留其參數來源及驗收條件。有配對資料時再驗證現地分布與事件頻率。 |

兩項研究用同一個時間基準、個體 ID 與公尺座標串接。混流模型提出駕駛行為，環境與個體物理限制或更新可行的運動。事故車、掉落物及受損車體的占用回到交通核心，影響後車煞停、繞行或等候。同一時間步的姿態由當下負責的引擎提交，Studio 可用逐步紀錄查核。已有的 2、5、7 車追撞和局部油污對照可用於驗證介面與重跑。實地摩擦、車體變形以及事故或傷害發生率各需對應的驗證資料。 [物理回報與重跑](disabled-vehicle-feed.md) · [共用觀測契約](shared-core.md)

原生 SUMO 的路線、軌跡和事件以同版本獨立 SUMO 作整合驗收。運算效能以同一案例量測步進、輸出和記憶體。3D、地圖匯入和執行介面用於建案與查核這兩項研究。

第一個行為驗收集中在台灣號誌路口的機車混流。若校正後的 SUMO 已達研究所需精度，保留其模型。Junction 的自訂模型在保留資料上有可重複的改善，且排隊、通過量及穩定性符合研究要求時，才作為該場景的推薦設定。地圖、3D 與回放提供同一實驗的建立和查核工具。 [SUMO 子車道模型](https://sumo.dlr.de/docs/Simulation/SublaneModel.html) · [實務驗證設計](traffic-problem-validation.md)

現有原生驗收量測整合保真度。高雄 A04 的三段配對結果顯示，Junction 在機車進入量測區後的旅行時間較接近空拍，SUMO 子車道在納入進場等待後的旅行時間及短時距放行較接近空拍。這是已探索場址的結果，仍待校正後的跨路口檢查。桃園 A05 四段的行人比較中，Junction 新版及 SUMO Striping 都重現七組同時穿越，進線時刻平均絕對誤差分別為 0.03 和 0.07 秒，穿越時間誤差皆為 1.41 秒。兩者使用由實測推定的進線需求。 [原生逐車驗收](map-site-generation.md#直接由-sumo-執行的選址場景) · [機車實測對照](amit-parallel-through.md#sumo-與-junction-的同批實測對照) · [行人實測對照](amit-pedestrian-striping.md#桃園空拍配對)

既有設定轉用到台南 A01 後，SUMO 子車道的短時距比例從高雄的低估轉為台南的高估。SUMO 預設在台南四段的短時距比例都較接近空拍。含入口等待的用時仍由子車道組較接近，但部分片段高估超過 20 秒。這兩個場址已可檢查固定參數的移植性，台灣機車的側向互動及號誌遵守仍需依場址資料校正。 [台南 A01 比對及事故紀錄](amit-sumo-cross-site.md)

## C01 原生 libsumo 後端

CMake 目標 `junction-libsumo` 連結 SUMO 1.28.0 的 C++ 函式庫，在同一程序用 `Simulation::step()` 推進整個 C01 路網。從發車、通過停止線到抵達，同一輛車均由 SUMO 控制。Junction 重用既有路網與需求匯出，將 SUMO 實際的車道、逐連接線號誌及代理狀態轉成協定 1 的 Studio 重播，並保留原場景車輛 ID。 [C++ 入口](../native/sumo/main.cpp) · [重播轉接器](../research/yingcai-libsumo-replay.mjs) · [libsumo 官方用法](https://eclipse.dev/sumo/docs/Libsumo.html#c)

驗收使用臺灣大道 × 英才路的早峰台12-1 混合需求。兩次原生執行各為 42,000 步、0.1 秒一步。跟既有 SUMO 執行檔對照，路線雜湊、逐動線結果、越線輛數、PCU、安全及守恆摘要均一致。

| C01 早峰台12-1 | 結果 |
| --- | ---: |
| 需求 | 7,245 輛 |
| 一小時越線 | 4,946 輛／3,922 PCU |
| 4,200 秒內進場／抵達 | 5,716／5,644 輛 |
| 期末在途／待入 | 72／1,529 輛 |
| SUMO 碰撞／傳送紀錄 | 0／0 |

原生逐步記錄每次發車、抵達及碰撞 ID。逐車發車和抵達時刻依 SUMO 內部決策時刻與程序步末觀測的 0.1 秒差對照。預設每 5 步擷取姿態，事件仍保留實際步號。兩次執行的原生記錄與 Studio 重播逐位元組相同，Studio 重播讀取器完整讀入 8,401 幀，於第 4,200 秒顯示 72 輛。 [驗收摘要](../.verification/c01-libsumo-v1/comparison.json) · [可開啟的 Studio JSONL](../.verification/c01-libsumo-v1/am-tai12-1-paired/replay.jsonl)

另外以晚峰台12-2 的需求與配時執行 42,000 步。一小時通過 4,437 輛／3,497 PCU，期末 5,005 輛抵達。完整統計報告與同一晚峰的 SUMO 執行檔報告逐位元組相同。 [晚峰結果](../.verification/c01-libsumo-v1/pm-tai12-2/report.json)

目前的 C01 執行入口接受早晚峰與車種組成選項。車心位置在這個平面場景由 SUMO 車頭座標和航向推算，原車頭座標另行保留。每次約產生 119 MB 原生記錄和 416 MB Studio 重播。通用選址另有基於本機 OSM 的入口，已用桃園和蘇花驗證。原生車流重播可加入天候、光達、雷達及駕駛視線。即時控制、行人及事故物理仍須接到 SUMO 後端。場景的號誌及混合需求沿用原有假設，尚須現地校正。 [通用選址與離線驗收](map-site-generation.md#直接由-sumo-執行的選址場景) · [原生 SUMO 天候與感測](map-site-generation.md#原生-sumo-的天候與感測重播)

Windows 使用 DLR 官方 1.28.0 標準 ZIP 的 `bin` 和 `include`。CMake 會將套件的執行期 DLL 複製到執行檔旁，讓 Windows 以同一套件解析相依程式庫。本機使用 MSVC 19.16 x64 與 CMake 3.25.1 的 Release 建置驗證。 [官方下載](https://eclipse.dev/sumo/docs/Downloads.html#windows)

```powershell
$sdk = (Resolve-Path '.verification/sumo-1.28.0-native-sdk/sumo-win64-1.28.0').Path
cmake -S native/sumo -B .verification/c01-native-build -G "Visual Studio 15 2017" -A x64 -T host=x64 "-DSUMO_ROOT=$sdk" "-DCMAKE_TRY_COMPILE_CONFIGURATION=Release"
cmake --build .verification/c01-native-build --config Release
node research/yingcai-libsumo-replay.mjs --native .verification/c01-native-build/Release/junction-libsumo.exe --netconvert "$sdk/bin/netconvert.exe" --out .verification/c01-native-run
```

### 合成路網的原生保真度與效能

`native/sumo/synthetic-check.mjs` 從固定種子產生合成路網與需求，分別以原生 `libsumo` 和同版本獨立 SUMO 執行。兩相比對路線結果、發車與抵達、逐連接線號誌、取樣姿態及需求守恆。原生端 1,801 步、0.1 秒一步，每 5 步取樣並保留最後一步，共輸出 362 幀。啟用 `--profile` 時效能另寫側檔，原生記錄與重播的內容可逐位元組比對。

| 路口數 | 需求 | 待入／期末在途／抵達 | 姿態配對 | 號誌配對 |
| --- | ---: | --- | ---: | ---: |
| 4 | 1,200 | 758／108／334 | 36,406 | 7,204 |
| 16 | 4,800 | 3,034／427／1,339 | 144,971 | 28,816 |

兩組與獨立 SUMO 的取樣姿態最大絕對差均在輸出精度 5 × 10⁻⁹ 內，碰撞與傳送為零。16 路口在 i7-12700K 的一次執行用時 2.14 秒，原生步進約 1.42 秒，姿態取樣及序列化約 0.67 秒，尖峰常駐記憶體約 48.7 MB。這是固定合成需求下的原生底座量測，應用於定位步進和輸出成本。即時 TraCI 交換與 Junction 物理的共同負載有各自的驗收。

```powershell
node native/sumo/synthetic-check.mjs --native .verification/c01-native-build/Release/junction-libsumo.exe --sumo "$sdk/bin/sumo.exe" --netconvert "$sdk/bin/netconvert.exe" --out .verification/native-check --junctions 4
```

## 演算法差異

| 模組 | Junction 現況 | SUMO 1.28 對照 |
| --- | --- | --- |
| 縱向跟車 | 依剩餘煞停空間、可用減速度、車身占用及控制上限推進。可選前車煞停模型納入前後車減速及時距。 | 預設 Krauss，用前車速度、預期煞停及 `tau` 算安全速度，另有隨機降速及多種可選跟車模型。`tau` 和決策更新頻率是不同參數。C01 用 `tau=1`、`sigma=0`。 |
| 路口 | 接線幾何、顯式衝突、出口接收空間及已承諾車輛保護。可選依車尾的幾何位置提前釋出已清空的衝突。 | 內部車道和逐接線優先權讓車可在路口中移動、等待。接線用競爭車輛的預估進出時間評估空檔，並用 `keepClear` 控制下游阻塞。 |
| 換道 | 合法區間、路線可達性、前後間隙與雙車道占用保護。機車主動換道、同道側移及鑽縫各有自己的車種與場景條件。 | LC2013 的動機含策略、合作、速度收益與靠右。啟用橫向解析度時預設用 SL2015，以連續側向位置及離散橫向條帶占用處理並排。 |
| 場景與觀測 | 使用共用 ENU 幾何、固定步進、代理姿態、專用事故與物理接管事件、視線及環境感測，供離線和 3D 觀測。 | 有成熟的路網、需求和多模式工具，可輸出 FCD、車道區間排隊、換道與路線資料，適合做基準、提供外圍交通，以及以相同方法重算車流指標。 |

[Junction 跟車](ankeng-moving-leader.md) · [路口幾何清空](arterial-transit.md#依路徑幾何判定路口清空) · [換道](corridor-strategic-lane-change.md) · [機車側移](motorcycle-filtering.md)

[SUMO v1.28 Krauss 實作](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/cfmodels/MSCFModel_Krauss.cpp#L116-L163) · [SUMO v1.28 接線決策](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/MSLink.cpp#L810-L853) · [SUMO 內部車道與阻塞](https://eclipse.dev/sumo/docs/Simulation/Intersections.html) · [SUMO 子車道模型](https://eclipse.dev/sumo/docs/Simulation/SublaneModel.html)

## 英才路口 C01 的已知差距

兩個引擎共用 22 條進出車道、27 條明確接線、逐車需求、車種及名目號誌時程。SUMO 用單車道路段保留指定的車道與路線，綠燈為有條件讓行的 `g`，使用引擎原本的進場、黃燈和路權判定。兩邊均沿車道中心，西區公開調查的 PCU 作為請求量，中科車種比例作為混合敏感度條件。 [實驗配置](arterial-transit.md#相同汽機車需求的-sumo-對照) · [SUMO 號誌語意](https://eclipse.dev/sumo/docs/Simulation/Traffic_Lights.html#signal_state_definitions)

| 一小時停止線通過量 | Junction 輛數／PCU | SUMO 輛數／PCU |
| --- | ---: | ---: |
| 早峰全小客車 | 3,008／3,008 | 4,069／4,069 |
| 晚峰全小客車 | 2,864／2,864 | 3,821／3,821 |
| 早峰台12-1 混合 | 3,285／2,697 | 4,946／3,922 |
| 晚峰台12-1 混合 | 3,126／2,601.5 | 4,441／3,496 |

早峰全小客車的 5,957 筆請求中，Junction 有 2,829 輛未進場，SUMO 有 1,776 輛。已進場但尚未越線分別為 120、112 輛。聚合差距主要出現在待進場存量，短進口的回堵也會影響插入，單靠期末數量無法追溯原因。晚峰及早峰的幾何清空組綠燈相鄰越線時距 P90 為 Junction 4.2、4.3 秒，SUMO 都為 2.3 秒。此統計含未飽和時段，C01 容量與側向行為仍需獨立實測。 [配對報告](../.verification/yingcai-mixed-sumo-v1/comparison.json) · [幾何清空試驗](arterial-transit.md#依路徑幾何判定路口清空)

後續用同一批已排到停止線的車輛先比較飽和綠燈，量測首車、前四車和穩定放行的越線時距。再各自加入允許讓行的衝突與受阻出口，分開檢查進場延誤、下游占用、通過時距及車尾清空時點。SUMO FCD 點位在車頭，Junction 要將車心轉到相同幾何基準再重算。兩套引擎使用相同的車身外框、步間檢查及 TTC／PET 定義，才能比較近衝突。機車另測 LC2013、SL2015 與 Junction 同道側移，使用相同車身寬及進場條件，驗證側向淨距、並排秒數、超越、回正和取消換道。 [SUMO FCD](https://eclipse.dev/sumo/docs/Simulation/Output/FCDOutput.html) · [排隊偵測](https://eclipse.dev/sumo/docs/Simulation/Output/Lanearea_Detectors_%28E2%29.html) · [安全指標](https://eclipse.dev/sumo/docs/Simulation/Output/SSM_Device.html) · [Junction 空拍保留樣本](amit-cross-site.md)

## A05 雙向交接負載

固定 SUMO 1.28、種子 42、15 分鐘合成需求、汽機車比例及 0.1 秒步進。各跑 18,443 步並核對車數守恆。每車原 ID 在 Junction 受理時從 SUMO 移除，回程須等 SUMO 通報實際入場。以下是原始全區共用名額及固定速度的對照。

| 需求率（輛／小時） | 起點發車 | 請求進 Junction | 已交回 SUMO | 抵達原終點 | 期末 Junction 在途／待入 | 期末待交回 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 300 | 85 | 81 | 81 | 85 | 0／0 | 0 |
| 600 | 166 | 157 | 91 | 100 | 65／0 | 1 |
| 1,200 | 317 | 280 | 75 | 112 | 190／14 | 1 |

高需求兩組都在 `t124` 等待寫回時關閉全區出口名額。該車的接收點在約 16.37 公尺的路段上，車頭位置為 14.71 公尺，離下一段約 1.66 公尺。把同一 SUMO 路網、接收位置、車型和剩餘路線放進單車試驗，13.89 m/s 及 10.974224 m/s 都觸發 `slow lane ahead`，5 m/s、0 m/s 和 SUMO 可調整的 `max` 都入場。這組 `max` 實際以 8.51 m/s 入場，速度仍可能與 Junction 的離區速度不同，採用前應測交界速度與急減速誤差。 [雙向負載與重播](../.verification/a05-cosim-capacity-review-v1/comparison.json) · [單車再現](../.verification/a05-cosim-capacity-review-v1/insertion-probe/comparison.json) · [SUMO 插入安全條件](https://eclipse.dev/sumo/docs/Simulation/VehicleInsertion.html)

原始 1,200 組重跑的動作紀錄、逐車交接及 Junction 邊界摘要相同。以保存的動作逐步重跑，三個負載的 Junction 入場、出場、清除與期末在途數皆符合即時報告。A05 使用合成需求與號誌，尚有合法換道區、接路、`g` 讓行動線與路線拓撲對位缺口。 [A05 邊界及訊號限制](../cosim/README.md#已知差異已回報-codex)

### 逐接收車道與速度上限

橋接按實際接收車道分配名額。共用接收道的車每步分配一個名額，SUMO 確認實際駛入後才能接下一輛。Junction 離區或短接續段估計速度限制 SUMO 的插入速度。移交時暫時調低速度係數，讓 SUMO 可自行減速以符合插車檢查，確認後恢復原係數。靜止車保留 0 m/s 的插入速度。收據保存原離區速度、插入上限及實際插入速度。 [同步分組格式](synchronous-boundary.md) · [SUMO 發車速度](https://eclipse.dev/sumo/docs/Definition_of_Vehicles%2C_Vehicle_Types%2C_and_Routes.html#departspeed)

| 需求率（輛／小時） | 原版 → 交回 SUMO | 原版 → 抵達終點 | 期末 Junction 在途／待入 | 期末等候寫回 |
| --- | ---: | ---: | ---: | ---: |
| 300 | 81 → 81 | 85 → 85 | 0／0 | 0 |
| 600 | 91 → 152 | 100 → 153 | 13／0 | 0 |
| 1,200 | 75 → 232 | 112 → 249 | 55／12 | 0 |

同一車 `t124` 在 600 與 1,200 組均於送出後下一步入場，實際速度為 7.49、6.44 m/s。1,200 組有 4 步在不同接收道同時完成交回。三組皆通過車輛守恆，離線重播重算的入場、出場、移除和期末車數與即時報告一致。1,200 組又以標準 CLI 核對完整影格，獨立重複執行的動作檔、旅次及邊界摘要也一致。舊版 `receiving_slots` 存檔以新版核心重跑，完整影格 SHA-256 與封存值相同。 [逐案報告與重播驗證](../.verification/a05-cosim-per-lane-return-v1/comparison.json)

1,200 組期末有 25 輛 Junction 在途車在最後 300 秒內都未超過 0.01 m/s，各接收道期末均有名額。無短接續段的交接，其最大的速度落差為 15.77 m/s。下一輪需把下游可行速度提前傳回 Junction，並以區內路線、號誌及停止位置追查久候。這些結果驗證交接穩定性，流量及速度仍須實地校正。

```powershell
node cosim/a05-oneway.mjs --bidirectional --per-hour 600 --no-frames --out .\.verification\a05-capacity-recheck-600
node research/corridor-cli.mjs .\.verification\a05-capacity-recheck-600\core\manifest.json --actions .\.verification\a05-capacity-recheck-600\actions.jsonl
$probe = '.\.verification\a05-cosim-capacity-review-v1'
sumo -n "$probe\rate-1200\sumo\network.net.xml" -r "$probe\insertion-probe\adjustable-max.rou.xml" --seed 42 --step-length 0.1 --end 90 --no-step-log --tripinfo-output "$probe\insertion-probe\adjustable-max-check.xml"
```

### 同步注入駕駛動作與物理事件

`runA05OneWay({ control })` 接受同步 JavaScript 函式。每步傳入 `target_tick`、`step_ns` 與上一個已提交的 `observation` 副本。函式可回傳同步協定列出的選填控制，例如 `speed_caps`、`lane_change_requests` 或 `physics`。SUMO 入場、號誌、接收容量和步號仍由橋接決定。寫入 `actions.jsonl` 的是接受後的完整動作，可用相同核心重播。

橋接將控制和本步入場合併送驗。若動作遭拒，保留前一個 Junction 影格並還原橋接的待提交入場，使同一步可在寫入 TraCI 所有權前重試。由物理端清除的車從 Junction 保管表釋放，不會等待回插 SUMO。合成測試使用模擬端驗收拒絕後重試、接觸事件、清除計數和逐位元組離線重播。 [橋接測試](../research/cosim-bridge.test.mjs) · [回插測試](../research/cosim-return.test.mjs)

使用實際 SUMO 1.28.0 程序的雙向合成測試，讓汽車和機車各完成 750 步中的兩次所有權轉移。指定汽車在 Junction 出口前限速為 2 m/s 後，交回 SUMO 檢查原 ID、車種、路線、插入車速及原速度係數。相對基準，汽車晚 5.6 秒抵達終點，機車的抵達時刻相同。每步核對車數與所有權，保留離線重播及獨立重跑雜湊。 [實際 TraCI 重跑指令](../cosim/README.md#實際-traci-的合成驗收)

雙車道組每組執行 6,000 步，381 輛皆抵達，380 輛保留原 ID 作雙向交接。晚段單側封阻使該道回插最長等待 62.5 秒，另一道仍回插 23 輛。控制組重跑與標準 CLI 重播一致。 [雙車道負載及車道隔離](../cosim/README.md#雙車道持續負載及尾段排隊)

另一組以實際 TraCI 車輛和 Junction 行穿線測試行人排隊對車輛守恆的影響，也用指定減速度接管同一 ID 的前車，從移動、停穩到清除，驗收後車等候與回插。 [物理接管及行穿線](../cosim/README.md#失能車接管清除及行穿線)

固定障礙案例另以 `PhysicsWorld` 接管實際 SUMO 車輛，用 0.01 秒子步求解車身碰撞，保留接觸時間、碰撞對象、衝量及損傷，再透過 0.1 秒共模擬步長發布。後車完全停住後以原 ID 寫回，較對照晚 12.6 秒抵達，機車時刻相同。車輛數量、歸屬及離線和即時重跑均已核對。 [PhysicsWorld 與 SUMO 驗收](../cosim/README.md#physicsworld-碰撞與清除)

另從同一提交影格接管由 SUMO 發車、已在 Junction 共存的 2、5 或 7 輛車。實際碰撞由求解器產生並保留逐輪遙測。後車等候指定清除後以原 ID 寫回，三種規模各有同需求基準。七車組使用獨立程序重跑後保留一致的動作、重播及歸屬。 [多車即時驗收](../cosim/README.md#physicsworld-兩車五車與七車連環追撞)

實際 SUMO 行人已可在明定路緣移交，進入 Junction 號誌行穿線後以原 ID、行人類型、剩餘路段及目的地續回 SUMO。合成案例在路緣等 0.3 秒，讓汽車等候 2.7 秒。此交接先涵蓋一處平面行穿線與剩餘的最後一個步行階段。 [行人交接與限制](../cosim/README.md#sumo-行人雙向交接)

TraCI 交接中斷以實際 SUMO 終止驗收。第 48 步移除車輛後中斷，工作階段拒絕繼續交接或再推進 SUMO，記錄第 47 步為最後完整提交。相同條件的新程序重跑至該步逐位元組一致，兩車皆完成。 [中斷與重跑驗收](../cosim/README.md#traci-逾時中斷及重跑)

穩定車輛交換邊界可利用 SUMO 原生狀態、橋接所有權與已提交的動作日誌保存共同檢查點。實際測試在 SUMO 單獨推進至第 66 步後終止舊程序，從第 65 步啟動新程序；也驗證第 170 步已含動態回插路線的還原。續跑與不中斷組的動作、重播及三筆交接收據一致。 [共同檢查點與適用條件](../cosim/README.md#sumo-與-junction-的車輛共同檢查點)

Junction 管理的路緣排隊及穿越行人也可保存。SUMO 1.28.0 的合成對照從第 93 步或第 110 步重啟，兩組均以原 ID 和原目的地寫回，與不中斷組的 600 步動作、所有權及重播一致。若行人已由 SUMO 管理且仍在步行，會拒絕保存。該版 SUMO 的原生狀態還原在固定對照中改變了這類行人的終點里程。 [行人共同檢查點](../cosim/README.md#junction-持有行人時的共同檢查點)

## 合作方式與建議順序

以下順序適用於引擎整合與遷移。優先處理會限制混流或環境物理實驗的交接、精度和效能問題。

| 方式 | 適用條件 |
| --- | --- |
| 兩引擎獨立 | 用原路網及需求比較策略和校正。可單獨測 Junction 的交通、場景與感測。 |
| 外部 SUMO ＋ TraCI | 目前已運作的合作方式。後續可用 C++ 的 libtraci 連相同 SUMO 程序，保留程序隔離與各自除錯。 |
| C++ 內嵌 libsumo | C01 已在同一程序由 SUMO 執行完整路網，輸出可由 Studio 離線讀取。以相同輸出模式量測延遲及驗證多實例前，效能和部署仍待比較。官方記錄 Windows GUI、訂閱及多用戶端行為的限制。 |
| 修改或分支 SUMO | 適合必須進入 SUMO 內部車輛更新週期的研究。新跟車模型涉及 C++ 類別、模型註冊及編譯，須負擔長期跟版、授權及 Junction 功能移植。 |

[TraCI](https://eclipse.dev/sumo/docs/TraCI/) · [libtraci](https://eclipse.dev/sumo/docs/Libtraci.html) · [libsumo](https://eclipse.dev/sumo/docs/Libsumo.html) · [SUMO 新跟車模型開發文件](https://eclipse.dev/sumo/docs/Developer/How_To/Car-Following_Model.html)

1. **繼續改善邊界。** 已按實際接收車道計容量、記錄逐車收據及驗證出口獨立放行。後續要在交界前提供下游速度和入口回壓，並驗證漏回覆、部分提交、重試及事故移除。以 A05 三個負載與可獨立重現的多出口案例作門檻。 [收據及接收車道名額](../cosim/return-traffic.mjs)
2. **分段量測效能。** 固定場景、需求、版本與硬體，分開量每個交通步、感測、碰撞審計、JSONL 序列化、TraCI 往返與渲染。報 p50／p95／p99、模擬時間與牆鐘比、峰值記憶體，並保留未開傳輸和繪圖的基準。現有 JS 合成試驗有 912 輛及 12 部光達的結果。先用相同量測確認瓶頸，再選擇搬移模組。 [既有負載報告](shared-core.md#20-分鐘多走廊閉環壓力測試)
3. **再分段移植 C++。** 保留 manifest、`step`、事件、所有權與重播格式。先將量測確認的純計算區段放入同一個 CMake 函式庫。原生 CLI、桌面程式和服務以相同函式庫執行。瀏覽器和 App 可先共用服務，純瀏覽器離線版再以同一來源建成 WASM，在 Worker 批次步進。傾向使用小型 C ABI 或同等穩定的跨語言邊界，編碼看齊現有 API；大量代理使用批次資料。在瀏覽器執行 WASM 時，SUMO TCP 程序仍由原生服務管理。 [Emscripten WebAssembly](https://emscripten.org/docs/compiling/WebAssembly.html) · [瀏覽器網路限制](https://emscripten.org/docs/porting/networking.html)
4. **保留 JS 作遷移驗收基準。** 固定整數步號、種子、ID、迭代順序及同分裁決，避免主動重排浮點計算。要求生命週期、邊界計數、動線及安全事件步號一致。位置、速度、姿態及光達用逐欄有版本的誤差門檻，貼近臨界值的案例另外比對離散決策。同一後端重播核對雜湊，跨平台以明確的數值容差與同一份驗收資料比較。Windows 目前可查到 CMake 3.25.1、MSVC 19.16，現有 SUMO Windows 壓縮檔使用較新的 MSVC。兩種原生工具鏈的函式庫連結與 WASM 建置尚未驗證。

發佈上，SUMO 1.28 採 EPL 2.0，其聲明列有符合條件時的 GPL v2 或更新版本次要授權。Windows `extra` 套件另含 GPL 元件。Junction 仍待確定正式授權。現階段可由使用者另裝 SUMO，Junction 的獨立研究模式與可選共模擬各自安裝。規劃內嵌或再散布時，逐一審核實際採用套件及其聲明。 [SUMO 1.28 NOTICE](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/NOTICE.md) · [SUMO 下載及授權](https://eclipse.dev/sumo/docs/Downloads.html#note-on-licensing) · [Eclipse Public License 2.0](https://www.eclipse.org/legal/epl-2.0/)
