# 交通核心算法研究

本目標使用可重跑的合成場景。固定幾何、需求、車種、初態與步長，再比較決策規則。涉及車隊互動時，以 Junction C++ 為主要路徑，適用的案例加入原生 SUMO。純 JS 供新規則或兩後端結果不一致時定位。實際場景對齊暫停。

每個實驗記錄原始輸入、程式版本、配對條件、主要效益、安全截步、車身重疊、需求守恆及可重播性。可重複、安全並達到該實驗預先列出的改善條件時納入核心。收益有限且測得取捨時標記「小幅改善」。主要效益無可辨識改善，或安全及延誤代價超過設定條件時，保留證據並標記「暫時跳過」。尚未執行的項目維持待測。

| 工作項目 | 合成比較及判定方式 | 進度 |
| --- | --- | --- |
| 跟車、起步與停走波 | 固定領車軌跡，核對初始間距。比較 Junction 的移動領車煞停、低速開口加速、固定與可變時距，以及 SUMO Krauss、IDM。量初動、放行時距、尾車反應及減速。 | 低速開口加速與速度相關時距已納入可選核心。相對速度和前車減速預估可減弱完全停車波，對較輕減速仍可能放大波動，保留為小幅改善的研究候選。 |
| 戰略換道、速度收益與合作讓速 | 同一雙車道與匯入區，對照現行前方空間規則、MOBIL、SUMO LC2013。檢查出口成功率、標線、兩側後車減速及延誤。 | 緊湊換道提高合法到達出口的機會。等待能提高出口成功率，原道後車會受延誤。MOBIL 在收束前提高提前換道次數。無收束時的 MOBIL 通行收益暫時跳過。帶緩衝的超車返回已納入可選核心。缺口預估讓速列為小幅改善，直接讓速暫時跳過。 |
| 臨停遮蔽、探行與撤回 | 固定停車位置與遮蔽，交叉有／無突然接近的交通。檢查首次看見對方的時刻、側移進度、可撤回空間及安全截步。 | 已驗證車道內探行、跟停及受控情境的完整繞行。越線後的前向撤回列為小幅改善。已知盲支路仍需等待，來車已太近時仍可能無法安全撤回。 |
| 末端匯流及下游回堵 | 比較同道連發、跨道交接、接收空間與車身外廓。交叉不同重車比例與下游容量，量通過量、兩側延誤和清空時距。 | 同向放行的出口占用交接與分組輪替已納入可選核心。三車輪替在受檢多路區全部出場且無匯流截步。單靠煞停距離交接仍有區域失衡。另有 [合成分節掃掠與容量試驗](engine-field-validation-results.md#固定到車時刻的重車比例與下游容量試驗)。 |
| 路口路權、行人讓行及下游回堵 | 改變優先車發現時機、行人進出衝突帶及接收空間。量提前煞停、路權交接、意外截步、互鎖及清空時間。 | 行人接近預測、臨近停等、車尾清出預估及有限視距的讓行速度已納入核心選項。已完成多車行穿線的原生 SUMO 對照。 |
| 機車跨標線鑽縫與回併 | 比較連續車身掃掠和 SUMO SL2015 子車道，在車列起停、車縫收窄時量最小淨距、完整超越、退出與回併結果。 | 已驗證雙側共用車縫。縮縫後減速在部分場景先清出標線，整體旅次代價大，暫時跳過。 |
| 選路、封閉與壅塞改道 | 道路分段數、距離、自由流時間及壅塞延誤，分別測選路、轉向限制及改道穩定性。 | 距離、自由流時間與指定號誌下的排隊消散已納入可選核心。已用同需求 SUMO 對照，量化短回堵繞行及放行後清空時間。 |
| 底層實作與後端分工 | 核對占用查詢、決策、制動、掃掠與事件分工。新規則量吞吐量與步長敏感度，需要時驗證純 JS 參照。 | 已核對 C++ 居中車流、路徑預測和占用入口。縮小匯流批次資料的範圍，並以相連路區量測推進時間和重播。 |

## 跟車與隊列起步

同一領車軌跡和固定參數下，Junction 領車煞停與 SUMO Krauss 的後車速度 RMSE 為 0.00024–0.00033 m/s。十車隊列再加入汽機車交錯、領車反悔停車和巡行減速。100 ms 的緊密慢起步組把時距由 1.0 降至 0.6 秒，尾車提早 3.51 秒越線。另一組巡行遇完全停車時，近乎停住的後車由 2 輛增至 5 輛。以相對速度、0.4 秒領車減速觀測窗及附加減速上限調整時距，慢起步組尾車的越線時刻維持 21.45 秒，停走波組近乎停車的後車降為 3 輛。較溫和的減速仍可能放大尾車波動。原生核心仍以實際車距、前車速度和可用煞停距離約束起步。相關合成章節保存啟動門檻、逐步軌跡與重跑指令。 [雙車起步](engine-field-validation-results.md#受控領車的低速跟車) · [十車停走波](engine-field-validation-results.md#十車隊列的起步與減速波) · [領車減速預估](engine-field-validation-results.md#以相對速度與前車減速調整時距) · [C++ 縱向實作](../native/core/longitudinal.cpp)

## 距離與自由流時間選路

在 `manifest.closed_loop.routing` 選用 `distance` 或 `free-flow-time`。預設 `lane-count` 沿用原來的選路。加權模式以二元最小堆執行 Dijkstra，狀態包含目前車道及進行中的轉向限制。路徑累計車道和接續線的三維長度。自由流時間以長度除以模型限速，車道缺少限速時用 50 km/h，接續線缺少限速時用兩側車道較低者。這是路網成本估計，包含限速與接續距離，尚未加入即時排隊、號誌或車種個別期望速度。

合成岔路的兩個中間路段選項為一段 300 m 與兩段合計 80 m。原選路取 300 m。距離權重取 80 m，兩個替代段的距離減少 220 m。80 m 路線限速 4 m/s 時預估 20 秒。若長路限速 20 m/s，預估 15 秒，自由流時間權重會選長路。將長路限速降至 10 m/s，估計變為 30 秒，權重模式改選短路。另驗證沿已行駛路徑帶入的轉向限制及排除封閉車道。 [選路實作](../research/road-map.mjs) · [合成回歸](../research/road-map.test.mjs)

```bash
source .junction-env/activate.sh
node --test research/road-map.test.mjs research/corridor-world.test.mjs research/corridor-lane-change.test.mjs research/traffic-following-benchmark.test.mjs
```

## MOBIL 自願換道

在 `trigger: "slower-leader"` 的合成換道區比較現有預估空間規則和 MOBIL。MOBIL 用 IDM 估算本車在原車道與目標車道的加速度差，並以禮讓係數加權兩道後車的加速度變化。若目標道後車預估須煞超過 3 m/s²，候選拒絕換道。通過後仍須符合既有相對煞停間距、雙道車身掃掠及合法窗口。這輪在 JS 提案層做 IDM 預測，C++ 原生核心繼續執行車流與占用檢查。IDM 設定為 1 秒期望時距，採車種既有加速及靜止間距。候選需要場景明確啟用 `mobil` 區域設定。 [MOBIL 原始論文](https://akesting.de/download/MOBIL_TRR_2007.pdf) · [提案實作](../research/corridor-mobil.mjs)

每個步長共 162 組配對。固定源道慢車、待換道車、目標道前車和目標道後車。交叉兩種源道慢車速度、三種各自的目標前後車速度和前後初始車距。兩道最後收束到共同出口。源道在待換車後方沒有第五輛車，因此矩陣比較的禮讓效應主要來自目標道後車。100 ms 結果如下。

| 政策 | 提前換道 | 待換車平均出口時間差 | 目標道後車最大額外時間 | 安全截步 |
| --- | ---: | ---: | ---: | ---: |
| 現有預估空間 | 107／162 | 0 | 0 | 46 |
| MOBIL，禮讓 0 | 118／162 | −0.22 s | +35.60 s | 52 |
| MOBIL，禮讓 0.3 | 115／162 | −0.22 s | +35.60 s | 52 |
| MOBIL，禮讓 0.7 | 111／162 | 0 | 0 | 52 |

禮讓 0.3 在 50、100、200 ms 各多完成 8、8、9 次提前換道。100 ms 的 −0.22 秒平均改善來自單一試驗，待換車提早 35.60 秒，目標道後車延後同樣時間。全部安全截步均在末端收束的排隊限制，100 ms 新增的 6 次都來自待換車。三個步長共 1,944 次執行，所有旅次完成，受檢車身快照與換道掃掠無重疊或無法判定。100 ms 逐車報告獨立重跑完全一致，79 項相關回歸通過。

評為「小幅改善」，適用於提前換道次數。候選維持研究設定，後續用沒有末端互斥區的雙車道與 LC2013 對照，同時在源道加入後車，以區分局部換道效果與末端放行順序。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-merge-gap-benchmark.mjs ".junction-env/results/traffic-mobil-rerun-${ms}ms" --mobil-discretionary --step-ms "$ms"
done
```

原始逐車及截步資料位於 `.junction-env/results/traffic-mobil-discretionary-instrumented-{50,100,200}ms/report.json`。 [合成試驗](../research/traffic-merge-gap-benchmark.mjs)

## 無收束雙車道的 LC2013 對照

用 320 m 平行直線道及共同車頭量測線 280 m，比較 Junction 預估空間、MOBIL 禮讓 0.3 與原生 SUMO LC2013。48 組各有五輛車，包含源道與目標道的前車、後車，以及一輛可依速度收益換道的車。Junction 配置由原道換入目標道的合法區間。SUMO 關閉戰略、合作與靠右動機，速度收益可在兩道之間選擇。各模型逐車檢查第 3 步時所在車道、初始車頭里程及車速，車頭差低於 3×10⁻¹⁴ m，車速一致。用共同車頭量測線插值計時，各引擎的旅次完成另外核對。 [合成比較程式](../research/traffic-lane-choice-benchmark.mjs) · [LC2013 原始碼](https://sumo.dlr.de/daily/doxygen/db/d77/_m_s_l_c_m___l_c2013_8cpp_source.html)

| 100 ms，48 組 | 有換道的組數 | 兩次換道的組數 | 待換車平均通過時間 | 目標道後車平均通過時間 | 目標道後車最大減速度 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Junction 預估空間 | 46 | 0 | 20.991 s | 23.396 s | 1.743 m/s² |
| Junction MOBIL | 46 | 0 | 20.991 s | 23.396 s | 1.741 m/s² |
| SUMO LC2013 即時換道 | 47 | 14 | 19.036 s | 23.116 s | 1.525 m/s² |
| SUMO LC2013 3 秒換道 | 47 | 8 | 19.759 s | 23.153 s | 1.758 m/s² |

50、100、200 ms 的 MOBIL 與同一 Junction 基準都只相差不到 0.004 s。此情境沒有可辨識的通行收益，暫時跳過把 MOBIL 作為通用預設。LC2013 設為 3 秒換道時，待換車平均仍比 Junction 早約 1.23 s 通過。其中 39 組只換一次的案例，平均早 0.15 s，中位差為 −0.01 s。8 組換兩次的案例平均早 6.66 s。兩組的分布提示下一輪應固定允許的換道方向，再分離橫向推進與返回原車道的影響。這些數值是兩套完整設定的差異。

各步長、各設定的五車旅次全部完成。Junction 無安全截步，受檢車身快照與換道掃掠均無重疊或無法判定。SUMO 無碰撞及瞬移。100 ms 報告獨立重跑一致，79 項既有換道及原生核心相關回歸通過。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  for seconds in 0 3; do
    node research/traffic-lane-choice-benchmark.mjs ".junction-env/results/traffic-lane-choice-rerun-${seconds}s-${ms}ms" \
      --step-ms "$ms" --sumo-lane-change-seconds "$seconds"
  done
done
```

原始報告、SUMO 輸入及逐車結果保存在 `.junction-env/results/traffic-lane-choice-lc2013-{0,3}s-{50,100,200}ms/`。

## 目的地所需換道與錯過出口

兩條 3.5 m 平行車道經過 42、66 或 96 m 白虛線可向出口道換道，隨後有 55 m 實線。交叉待換車兩種初速、兩種初始位置，以及目標道的五種條件（暢通、慢速前車、快速後車、3 秒與 12 秒後解除的單車阻塞）。每個步長 60 組，再加入一輛在 1 秒時進入原道的後車，重跑同一矩陣。兩引擎逐車核對進場時刻、車頭位置、所在車道、車速及阻塞車重新啟動時間。SUMO 的人工分段會使部分同初態需求遭進場路口檢查拒絕，因此僅略過該項進場檢查。其餘進場檢查和執行中的安全規則照常啟用。 [可重跑基準](../research/traffic-strategic-lane-benchmark.mjs) · [SUMO 進場檢查](https://eclipse.dev/sumo/docs/Simulation/VehicleInsertion.html)

Junction 從目的地反查可達的目標道及標線窗口，再依車身外廓、步長和幾何所需距離選擇最後啟動位置。保留續行路線的兩組在超出窗口後回報錯過出口。緊湊組依車道幾何限制偏航，並按近期車速保留換道長度。等待組使用同一緊湊幾何，同時保留在啟動位置前煞停的空間。SUMO LC2013 依前方路線所需車道、距離和占用判斷何時進入急迫狀態。測試只啟用待換車的戰略動機，使用 0 秒與 3 秒橫向推進，並關閉瞬移。 [Junction 換道實作](../research/corridor-lane-change.mjs) · [LC2013 原始碼](https://sumo.dlr.de/daily/doxygen/db/d77/_m_s_l_c_m___l_c2013_8cpp_source.html)

| 100 ms，含原道後車 | 到達指定出口 | 錯過後續行 | 車身在白虛線內完成對正 | 快照中車身壓到實線 |
| --- | ---: | ---: | ---: | ---: |
| Junction 一般換道，錯過後續行 | 21／60 | 39 | 21 | 0 |
| Junction 緊湊換道，錯過後續行 | 30／60 | 30 | 30 | 0 |
| Junction 緊湊換道，在原道等候 | 45／45 | 0 | 45 | 0 |
| SUMO LC2013 即時換道 | 60／60 | 0 | 60 | 0 |
| SUMO LC2013 3 秒換道 | 60／60 | 0 | 9 | 20 |

對正要求車身與目標車道平行且車頭仍在白虛線內。壓線以每幀的有向車身矩形與標線相交判定。即時換道缺少連續橫向路徑。3 秒推進有些案例在虛線內清出標線，直到實線路段才達到完全對正。跨引擎的成功數需同時閱讀這兩欄。各步長、各組納入比較的車輛皆完成旅次，受檢車身快照與待換車掃掠均無重疊或未決。Junction 無安全截步，SUMO 無碰撞或瞬移。

50、100、200 ms 下，緊湊組各多 9、9、8 輛到達出口。100 ms 的 42、66、96 m 窗口分別為 3／20、11／20、16／20。兩種續行策略均能到達出口的 21 組，出口時間差不到 0.01 秒。緊湊換道在此條件下列為小幅改善，保留為標線區選項。等待組有 15 組在進場時便因煞停距離而限速，逐組記錄並排除於同初態比較。其餘 45 組中，100 ms 時等待多救回 17 個出口旅次。原道後車平均多花 1.20 秒，最差多花 6.84 秒，2 組出現後車停車。觀察到的後車取捨支持暫時跳過主線全面等待。這輪每側至多兩輛車，尚無多車隊列下的等待效益證據。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-strategic-lane-benchmark.mjs ".junction-env/results/strategic-rerun-${ms}ms" --step-ms "$ms"
  node research/traffic-strategic-lane-benchmark.mjs ".junction-env/results/strategic-rerun-${ms}ms-rear" --step-ms "$ms" --source-follower
done
```

原始資料、SUMO 輸入與逐車事件位於 `.junction-env/results/traffic-strategic-lane-study-{50,100,200}ms{,-rear}/`。報告含 SUMO 版本與 C++ 模組雜湊。兩套 100 ms 逐車報告各自獨立重跑完全一致。132 項相關回歸通過。

## 超車後返回原車道

沿用 48 組五車需求與共同量測線。SUMO 固定 3 秒換道，單獨切換目標道是否可往右返回。禁止組用 `changeRight="authority"`，執行時核對生成路網的權限及逐車換道方向。Junction 在原有單向換道區之外加一個 `allow_overtaking_return: true` 的返回區。須先完成原換道、經過既有 3 秒間隔、完整超過上一輪的前車，再通過原有換道收益、相對煞停及雙道占用檢查。 [SUMO 車道權限](https://sumo.dlr.de/docs/Networks/PlainXML.html#lane-change-restrictions) · [Junction 換道實作](../research/corridor-lane-change.mjs)

只檢查相對煞停及完整超越的候選，在三種步長各有 11 次安全截步。100 ms 的 11 次都發生於被超過的原前車，原因是它在新掃掠外框出現後，當步縱向可用距離突然縮短。修正後，返回區還要求目標道後車的車身淨距足以保留其靜止間距，並加上它以目前速度及允許加速度可在下一步行進的距離。這個條件只在提出返回時執行，後續持續受原有掃掠和縱向限制。

| 100 ms，48 組 | 完成返回 | 待換車平均提早通過 | 目標道後車平均提早通過 | 兩組的安全截步或碰撞 |
| --- | ---: | ---: | ---: | ---: |
| Junction 有返回緩衝，對照禁止返回 | 20 | 1.122 s | 0.297 s | 0／0 |
| SUMO LC2013 允許返回，對照禁止返回 | 8 | 0.920 s | 0.210 s | 0／0 |

Junction 三種步長均完成 20 次返回，待換車平均提早 1.11–1.12 秒。被超過的原前車與原車道後車最差額外耗時均低於 0.005 秒。目標道後車的峰值減速度在 100、200 ms 組相同，50 ms 由 1.73 增至 1.88 m/s²。SUMO 的返回收益只出現在實際換回的八組，支持把先前的引擎差距分成單向超車與返回行為。兩引擎的返回次數仍不同，這個結果適用於五車直線的設定。Junction 所有受檢快照與掃掠無重疊或無法判定，各組旅次完整，81 項相關測試通過。此候選作為需要明示返回區的核心選項。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-lane-choice-benchmark.mjs ".junction-env/results/traffic-lane-return-rerun-twoway-${ms}ms" \
    --junction-return --step-ms "$ms" --sumo-lane-change-seconds 3
  node research/traffic-lane-choice-benchmark.mjs ".junction-env/results/traffic-lane-return-rerun-oneway-${ms}ms" \
    --junction-return --step-ms "$ms" --sumo-lane-change-seconds 3 --sumo-one-way
done
```

有緩衝的原始結果位於 `.junction-env/results/traffic-lane-return-buffered-{oneway,twoway}-{50,100,200}ms/`。較早未附加單步緩衝的比較可見 `.junction-env/results/traffic-lane-return-verified-twoway-{50,100,200}ms/report.json`。

## 合作讓速與缺口預估

沿用 320 m 雙車道與 280 m 量測線，兩引擎都只允許單向換道。主矩陣交叉兩種源道前車速度、兩種目標道前車速度、三種目標道後車速度、兩種前間距及三種後間距，共 72 組。最短後間距另在第二輛目標道後車存在時重跑 24 組。另一套矩陣各使用不同速度、前後間距及第二輛後車間距，維持相同結構。三種時間步長共 576 組同需求比較，每組逐車核對起始車頭、車速、車道與完整旅次。換道造成的效益以同引擎未開啟合作的組別為基準。 [合成比較程式](../research/traffic-lane-choice-benchmark.mjs)

LC2013 會在急迫換道時辨認阻擋的前後車，檢查鄰車是否願意合作、兩條路徑是否分歧，並以跟車模型的安全缺口評估先切入或先讓對方通過。鄰車收到的速度建議由其合作權重、跟車和加減速限制共同決定。SUMO 兩組使用相同的 3 秒換道和速度收益急迫門檻 0.2，關閉戰略換道與靠右動機，合作組的 `lcCooperative` 和 `lcCooperativeSpeed` 設為 1，基準為 −1 與 0。這個較低急迫門檻用於觸發比較。 [LC2013 原始碼](https://github.com/eclipse-sumo/sumo/blob/main/src/microsim/lcmodels/MSLCM_LC2013.cpp) · [SUMO 參數](https://sumo.dlr.de/docs/Definition_of_Vehicles,_Vehicle_Types,_and_Routes.html#lane-changing-model-parameters)

Junction 收到目標道後車擋住換道的決策事件後，才可透過同步介面送速度建議。直接讓速組對速度的調降上限為 0.5 或 1.0 m/s²，持續最多 2 秒。預估組另用現有 C++ 縱向單步計算，估算四秒內依原速行駛或讓速時的前後安全缺口。只有固定上限的讓速能在兩秒內打開缺口、且比原速至少早 0.3 秒，才送建議。若阻擋原因改變或已啟動換道就停送。每一步仍由原換道、雙道占用及縱向檢查獨立決定。原型只在實驗執行器中使用，C++ 預估假設各車道最前方的車維持目前速度。 [相對煞停與換道檢查](../research/corridor-lane-change.mjs) · [縱向單步](../research/corridor-longitudinal.mjs)

| 100 ms，主需求 96 組 | 完成換道 | 送讓速建議的案例 | 待換車平均提早 | 目標道後車平均延後 | 目標道後車最大減速度 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Junction 原規則 | 71 | 0 | 基準 | 基準 | 1.59 m/s² |
| Junction 直接讓速 0.5 m/s² | 79 | 72 | 2.80 s | 0.10 s | 1.59 m/s² |
| Junction 直接讓速 1.0 m/s² | 79 | 72 | 2.78 s | 0.13 s | 1.59 m/s² |
| Junction 預估缺口後讓速 | 79 | 8 | 2.97 s | 0.08 s | 1.59 m/s² |
| SUMO 合作關閉 | 96 | — | 基準 | 基準 | 1.62 m/s² |
| SUMO 合作啟用 | 96 | — | 1.58 s | 1.96 s | 4.00 m/s² |

100 ms 主矩陣的 2.97 秒平均收益集中在八組，其中四組原需求各有一組加入第二輛後車的變體。這八組原規則維持慢速車道，預估組提早約 33–37 秒通過量測線。目標道第一與第二輛後車各最多延後 0.93 秒，原道後車最多提早 3.07 秒。100 ms 替代需求也多完成八組，待換車平均提早 2.43 秒，目標道第一、第二輛後車最多延後 0.89 秒。50 ms 重現兩套需求的八組新增換道。200 ms 時，原規則已完成這些特定案例的換道，預估組沒有觸發。SUMO 主需求在 100 ms 有 12 組待換車延後超過 0.05 秒，目標道第一、第二輛後車最多分別延後 10.25、4.97 秒。

直接讓速在部分案例缺口未形成時仍延後了後車，最差也讓待換車延後約 31 秒。暫時跳過直接讓速。缺口預估列為小幅改善，保留研究設定。它把介入集中到慢速後車和小缺口的組別。其他流量結構、合流區、多車同時提出請求及 200 ms 的步長差異仍需驗證，才能決定是否納入核心。

全部六種設定的旅次完成。兩引擎的車身快照及受檢掃掠無重疊或無法判定，Junction 無安全截步，SUMO 無碰撞及瞬移。主矩陣 100 ms 報告獨立重跑一致，709 項合成回歸通過。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-lane-choice-benchmark.mjs ".junction-env/results/traffic-cooperation-rerun-main-${ms}ms" \
    --cooperation --step-ms "$ms" --sumo-lane-change-seconds 3
  node research/traffic-lane-choice-benchmark.mjs ".junction-env/results/traffic-cooperation-rerun-alternate-${ms}ms" \
    --cooperation --cooperation-holdout --step-ms "$ms" --sumo-lane-change-seconds 3
done
```

逐車起點、量測線時間、速度建議、減速度與掃掠審計保存在 `.junction-env/results/traffic-cooperation-{main,alternate}-{50,100,200}ms/`。

## 壅塞感知的選路與恢復

在場景使用 `routing: "free-flow-time"` 時，可加選 `congestion_routing`。本輪每 1 秒按上一步車流快照估計額外成本。每車的貢獻為 `queue_headway_s` 乘以低於該車自由流速度的比例，再按目前車道加總。以更新後的成本搜尋替代路，預估至少節省 1 秒才切換，且兩次壅塞改道至少間隔 4 秒。改道須發生在車頭越過分岔前。既有封閉改道優先。道路限制、車身占用、合流與號誌仍由交通核心推進。這個成本只估計當前排隊，沒有使用未來綠燈、其他探測器速度或現地資料。精確流量檢查點會保留路線與改道計時，恢復後逐步核對一致。 [選路實作](../research/corridor-world.mjs) · [合成比較](../research/traffic-congestion-routing.test.mjs)

短路長 80 m，替代路約 106.3 m，兩路在同一出口前有幾何互斥保護。固定五輛背景車、一輛評分車與一輛恢復後才到的車，交叉紅燈 0、6、12、18、26、40 秒及四種出發時刻。50、100、200 ms 各有 24 組自由流基準與壅塞政策配對。

| 100 ms 的 24 組 | 結果 |
| --- | ---: |
| 評分車改道 | 21 組 |
| 提早完成／延後完成 | 16／5 組 |
| 平均節省／最大延後 | 11.90／2.20 秒 |
| 自由流基準／壅塞模式安全截步 | 0／18 次 |

三種步長皆有 16 組提早完成，將 72 組合計，14 組延後。壅塞模式共新增 56 次安全截步。所有車輛完成，受檢車身快照無重疊，所有恢復後才到的車都維持原路線與完成時間。矩陣內未出現同車反覆切換。收益主要出現在長紅燈及持續排隊。本輪保留研究設定，暫時跳過預設啟用，因短回堵的錯判與共用出口截步仍存在。後續應把「到達時隊列是否會清完」與「兩路匯回時是否能提早預留煞停距離」分開控制。

```bash
source .junction-env/activate.sh
node --test --test-reporter=tap research/traffic-congestion-routing.test.mjs
```

72 對逐案結果位於 `.junction-env/results/traffic-congestion-routing-matrix.tap`。58 項相關回歸通過。

### 同網路的 SUMO 改道與清空對照

兩引擎共用 SUMO 生成的車道中心線、連接道、限速、路口號誌配對和紅燈時程。同一合成路網有一條短路及一條較長替代路，合回同一出口。短路配置 5 輛背景車，再各放入一輛早到、綠燈放行後到達及恢復後到達的評分車。交叉六種紅燈時間與四種早到時刻。三步長共 72 組配對，每組核對八輛車的實際入場時間、位置、初速、路徑方向及完成。出口清空以綠燈起算至最後一輛背景車觀測到進入出口道的時間。 [合成比較程式](../research/traffic-routing-benchmark.mjs)

Junction 預估落後自由流速度的排隊成本，按最短預估通行時間選路。SUMO 使用原生改道裝置，每秒更新並保留最近四次的路段平均速度，每秒做一次途中檢查，也允許入場前重新算路。只有評分車裝設此裝置，兩引擎的背景車都已位於短路。SUMO 的改道裝置先註冊入場及定期計時，替換尚未通過的路段。Junction 的成本與換路選擇在 JS，上游與出口的占用、速度及煞停由既有 C++ 交通步進執行。測試另外切換 Junction 現有的同向跟車放行與出口占用抵扣，量化改道基準對排隊放行機制的敏感度。 [Junction 選路器](../research/road-map.mjs) · [SUMO 路段估價](https://sumo.dlr.de/docs/Demand/Automatic_Routing.html) · [SUMO 改道裝置原始碼](https://github.com/eclipse-sumo/sumo/blob/main/src/microsim/devices/MSDevice_Routing.cpp)

| 100 ms，24 組 | 早到車改走替代路 | 早到車平均節省 | 放行後到達車平均節省 | 綠燈至背景車清空 | 安全截步／SUMO 碰撞 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Junction 固定自由流路線 | 0 | 基準 | 基準 | 18.97 s | 0 |
| Junction 壅塞改道 | 20 | 9.13 s | 1.60 s | 19.01 s | 4 |
| Junction 固定路線、同向跟車放行 | 0 | 6.49 s | 7.36 s | 13.03 s | 24 |
| Junction 改道、同向跟車放行 | 18 | 5.58 s¹ | −0.75 s¹ | 13.08 s | 20 |
| SUMO 固定路線 | 0 | 基準 | 基準 | 8.45 s | 0 |
| SUMO 壅塞改道 | 18 | 4.63 s | −2.87 s | 8.45 s | 0 |

¹ 對照同向跟車放行的固定路線。

紅燈 0–12 秒時，100 ms 的改道使早到車在 Junction 與 SUMO 各平均延後 0.56、1.42 秒。紅燈 18–40 秒時，分別平均節省 18.81、10.68 秒。開啟同向跟車放行後，Junction 的早到車改道平均收益降至 5.58 秒，且放行後到達車平均延後。這說明短路放行越快，使用現在排隊狀況估價就越容易在恢復階段選到較慢的替代路。裝置設定與兩引擎的放行規則不同，秒數反映各自相對其固定路線基準的效果。

所有旅次完成，受檢快照與評分車掃掠無重疊或無法判定，SUMO 無碰撞或瞬移。75 秒才到的車在六組設定全部走短路，完成時間在同引擎內一致。Junction 的改道安全截步發生在共用出口的路權或下游空間。跟車放行雖使背景隊列提早約 6 秒清空，仍落後 SUMO 約 4.6 秒，且少數近端車遇到出口或車距截步。保留壅塞改道研究選項並記錄取捨。下一步要分開驗證預估到達時的隊列消散，以及合回出口時的煞停和接收條件。100 ms 報告獨立重跑一致，39 項相關合成回歸通過。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-routing-benchmark.mjs ".junction-env/results/traffic-routing-rerun-${ms}ms" --step-ms "$ms"
done
```

逐車路線、入場、出口及碰撞檢查保存在 `.junction-env/results/traffic-routing-matrix-{50,100,200}ms/`。

### 依預計抵達時刻估算隊列消散

`congestion_routing.delay_model: "scheduled-clearance"` 使用車頭到分岔的剩餘自由流時間，逐段估計會在何時到達下游停止線。有受控單一出口、可讀取的固定號誌時程及足夠的保護綠燈時，路段預估離開時間取「自由流抵達時刻」與「綠燈開啟加上當前車列估計放行時間」的較晚者。估計的排隊放行時間沿用速度缺額及 `queue_headway_s`。觀測到下游擋住時、號誌被覆寫時，或沒有足夠的已知綠燈時，該段用原來的快照延誤估價。

同一取樣時點中，抵達較晚的路徑不會因這項成本而較早離開該路段，因此 Dijkstra 仍可對同一車道與轉向限制狀態保留最早標籤。選路層與號誌估價在 JS，C++ 執行實際車距、通行、制動和出口接收。SUMO 同需求對照沿用原生改道裝置，以最近四次平均速度更新估價。 [時間相依成本](../research/road-map.mjs) · [號誌估價](../research/corridor-controls.mjs) · [SUMO 路段估價](https://sumo.dlr.de/docs/Demand/Automatic_Routing.html#edge-weights)

原矩陣、壓力矩陣及獨立矩陣各跑 50／100／200 ms，另在獨立需求中以 35 m 及 120 m 分岔前路段跑 100 ms，共 456 組。Junction 各組共用同向出口占用交接和相同讓行限速。各引擎以自身的固定路線為完成時間基準。下表以發車早、中、晚三類評分車計數。

| 100 ms 評分組 | 快照繞行次數 | 到達時刻估價繞行次數 | SUMO 改道繞行次數 |
| --- | ---: | ---: | ---: |
| 原矩陣，紅燈 0–12 秒 | 9 | 1 | 11 |
| 原矩陣，紅燈 18–40 秒 | 21 | 9 | 23 |
| 獨立矩陣，分岔前 60 m | 48 | 18 | 77 |
| 獨立矩陣，分岔前 35 m | 48 | 18 | 85 |
| 獨立矩陣，分岔前 120 m | 18 | 0 | 40 |

原矩陣短紅燈的追加里程由 281.5 m 降至 31.3 m，平均完成延誤由 1.23 降至 0.12 秒。長紅燈的平均節省由 1.77 增至 3.49 秒。60 m 獨立矩陣的平均延誤由 1.49 降至 0.45 秒，SUMO 相對自身固定組為 1.88 秒。120 m 組由 18 次繞行降至零。原矩陣的背景隊列平均在綠燈後約 8.68 秒清空，兩種 Junction 改道估價相同。獨立矩陣為 9.30 秒，SUMO 為 9.16 秒。

納入可選核心。收益集中在可估計放行並且到車時刻足以讓隊列消散的分岔，部分短暫回堵仍可能錯估匯回時等待。所有旅次完成，受檢車身掃掠無重疊或無法判定，匹配安全設定的 Junction 無安全截步，SUMO 無碰撞或瞬移。100 ms 原矩陣報告獨立重跑逐位元一致，100 項相關回歸通過。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  for matrix in main stress holdout; do
    flags=()
    case "$matrix" in
      stress) flags+=(--merge-stress) ;;
      holdout) flags+=(--merge-holdout) ;;
    esac
    node research/traffic-routing-benchmark.mjs ".junction-env/results/traffic-queue-rerun-${matrix}-${ms}ms" \
      --queue-routing-study --step-ms "$ms" "${flags[@]}"
  done
done
for length in 35 120; do
  node research/traffic-routing-benchmark.mjs ".junction-env/results/traffic-queue-rerun-length-${length}m" \
    --merge-holdout --queue-routing-study --approach-length-m "$length"
done
```

路徑、追加里程計算所需的分支長度、旅次及車身檢查保存在 `.junction-env/results/traffic-queue-forecast-{main,stress,holdout}-{50,100,200}ms/` 及 `.junction-env/results/traffic-queue-forecast-length-{35,120}m/`。

### 同向放行的出口占用交接

追蹤 100 ms 的逐步車身和占用。前車在出口道的車尾位置由 −0.90 m 變成 0.30 m 後，既有規則停止將它算作預留車位。它離出口道起點太近，下一步又被視為下游阻擋。此時第二輛車在距停止線 0.41 m 時速度為 10.73 m/s，觸發下游空間截步並壓縮後續車的跟車空間。

`credit_recent_exit_occupancy: true` 可搭配同向跟車放行及既有出口占用抵扣。車尾清出路口後，若前車仍在同一出口道移動且會占到所需接收區，就繼續以完整車長及間距計入容量。先計已進入連接道的車，再按車尾距離計入出口上的車，評估整組是否放得下。前車超出當前所需區段即可直接從實體占用檢查。停止車、臨停物及其他方向車流仍當作實體阻擋。路口的衝突預約在原來的車尾清出時機解除。實際動作始終受縱向跟車及掃掠間距限制。 [號誌與容量設定](../research/corridor-controls.mjs) · [JS 車流狀態](../research/corridor-world.mjs) · [C++ 接收空間](../native/core/longitudinal.cpp)

沿用上一節的 72 組需求及 SUMO 對照，加入有無壅塞改道的兩組新規則。清空時間從綠燈起算至最後一輛背景車進入出口道。

| 固定路線 | 50 ms | 100 ms | 200 ms | 總安全截步／SUMO 碰撞 |
| --- | ---: | ---: | ---: | ---: |
| Junction 同向放行 | 13.18 s | 13.03 s | 12.83 s | 81 |
| Junction 延續出口占用計入 | 8.61 s | 8.63 s | 8.60 s | 0 |
| SUMO 基準 | 8.48 s | 8.45 s | 8.53 s | 0 |

壅塞改道同時啟用時，三種步長的截步總數由 76 降至 18。50、100 ms 的剩餘截步為替代路進口的交叉路權，200 ms 的剩餘截步為下游空間。所有旅次完成，受檢快照及評分車掃掠無重疊或無法判定。相關回歸另驗證 7 m 短出口、巴士占用和出口臨停仍依容量放行。新規則在 C++ 與 JS 參照的合成排隊案例放行事件一致。固定路線的改善已驗證，作為可選核心。跨道同時到達及更複雜的回堵仍保留研究。

```bash
cmake --build .junction-env/native-core --parallel 4
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-routing-benchmark.mjs ".junction-env/results/traffic-receiving-rerun-${ms}ms" --step-ms "$ms"
done
```

逐案放行及截步保存在 `.junction-env/results/traffic-receiving-final-{50,100,200}ms/`。新的占用欄位隨 C++ 核心編譯。既有路網可繼續使用舊版加速模組，新增選項需要新版。

### 替代路匯回共用出口

上一輪 18 次截步都發生於有壅塞改道的早到車，由替代路接近主路共用出口時出現。逐步追蹤顯示，100 ms 的一組在車頭距入口約 0.09 m 時仍有 4.40 m/s，主路車已佔用連接道。Junction 用優先車到線的時間做讓行，再用實際車尾與接收空間保護衝突區。延長偵測距離須與車尾清出時間一起評估。把偵測距離由 18 拉到 40 m 但維持固定 1 秒，在原矩陣仍有 18 次截步。保留同向放行的出口占用交接，以既有的 `clearance_margin_s` 和 `priority_lookahead_m` 進行組合驗證。 [優先入口](../research/corridor-world.mjs) · [比較程式](../research/traffic-routing-benchmark.mjs)

原矩陣每個步長 24 組。壓力矩陣每步長 48 組，分開改變紅燈長度、評分車進入時機、五車的初始間距和是否含一輛重車。獨立矩陣另換一組紅燈及進場時刻，移動重車位置、改變車距及評分車入場速度。三種步長共 360 組同需求配對，入場時核對每車位置、速度與時間。

| 壅塞改道加出口占用交接 | 原矩陣截步 | 壓力矩陣截步 | 獨立矩陣截步 | 合計 |
| --- | ---: | ---: | ---: | ---: |
| 18 m、固定 1 秒 | 18 | 88 | 64 | 170 |
| 18 m、清出預估加 0.5 秒 | 0 | 10 | 24 | 34 |
| 30 m、清出預估加 2 秒 | 0 | 0 | 6 | 6 |
| SUMO 適應改道 | 0 碰撞 | 0 碰撞 | 0 碰撞 | 0 碰撞 |

30 m／2 秒設定在原矩陣和壓力矩陣消除截步。100 ms 的早到車平均分別提早 0.05、0.11 秒。獨立矩陣仍有同一需求在三種步長各兩次截步，100 ms 早到車平均延後 0.04 秒，最差延後 5.10 秒。該案例的主路車距停止線仍超過 30 m 時，替代路車已到約 12 m/s 的煞停臨界點。30 m 的視距邊界之後再開始讓行，留給替代路的煞停距離不足。列為小幅改善。下一個候選應單獨驗證在有限視距下提前控制接近速度的成本，保持已確認的接收與路權限制。

各組旅次全數完成，受檢快照與評分車掃掠無重疊或無法判定，SUMO 無碰撞或瞬移。58 項相關合成回歸通過，原矩陣 100 ms 報告獨立重跑一致。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-routing-benchmark.mjs ".junction-env/results/traffic-merge-rerun-main-${ms}ms" --step-ms "$ms"
  node research/traffic-routing-benchmark.mjs ".junction-env/results/traffic-merge-rerun-stress-${ms}ms" --step-ms "$ms" --merge-stress
  node research/traffic-routing-benchmark.mjs ".junction-env/results/traffic-merge-rerun-holdout-${ms}ms" --step-ms "$ms" --merge-holdout
done
```

逐車入場、改道路線、截步與車身檢查保存在 `.junction-env/results/traffic-merge-{main,stress,holdout}-{50,100,200}ms/`。

### 有限視距下的讓行接近速度

代表組的重播顯示，主路車剛進入 30 m 偵測範圍時，支路車距保留線約 9.19 m，車速仍為 12 m/s。12 m/s 即使立即以 4 m/s² 減速，也需要約 18 m 煞停。之後車頭至保留線僅 0.19 m 時仍行駛約 8.4 m/s，觸發截步。這說明單靠延長主路車清出時距，支路車仍可能進入來不及正常煞停的位置。

可在生效的讓行規則上設定 `approach_speed_mps`。距入口較遠時，依車距、步長和最多 2 m/s² 的接近減速度計算當步速度上限，到讓行線收斂至設定值。速度上限同時受可達減速度約束。JS 提供限速，C++ 縱向推進仍執行路權、接收空間、制動及掃掠限制。限速適用到車頭進入連接道。 [路權設定](../research/corridor-yield.mjs) · [接近速度實作](../research/corridor-world.mjs)

在原有改道路網的 360 組配對測試 30 m 視距，另將獨立需求用 20 m 重跑 144 組。再用直角交叉路口做 192 組配對，交叉小客車／重車、支路入場速度 8／12 m/s、入場距線 32／45 m、主路到線時間與下游回堵。在每個步長核對 Junction 與 SUMO 的相同需求和入場狀態。SUMO 使用原生路口規則及 `jmTimegapMinor`，保留出口淨空。 [改道比較程式](../research/traffic-routing-benchmark.mjs) · [交叉口比較程式](../research/traffic-priority-benchmark.mjs) · [SUMO 路口參數](https://sumo.dlr.de/docs/Definition_of_Vehicles,_Vehicle_Types,_and_Routes.html#junction-model-parameters)

| 50／100／200 ms 合計截步 | 無接近速度上限 | 8 m/s | 6 m/s | 4 m/s |
| --- | ---: | ---: | ---: | ---: |
| 改道路網，30 m | 6 | 6 | 0 | 0 |
| 改道路網，20 m | 30 | 30 | 6 | 0 |
| 直角交叉，30 m | 46 | 53 | 21 | 0 |

在 100 ms 下，4 m/s 使 20 m 視距的三類評分車平均多用約 0.16 秒，最差多用 1.8 秒。直角交叉的支路車平均多用 1.70 秒，最差多用 8.6 秒，包含減速後等下一個通過空檔的時間。同需求 SUMO 在直角交叉的支路車平均比 Junction 無上限組多用約 0.35 秒。SUMO 無碰撞或瞬移，受檢 Junction 車身掃掠無重疊或無法判定，全數旅次完成。改道路網的評分車分支選擇一致。

接近速度上限作為可選核心。4 m/s 在本輪兩種合成幾何呈現最完整的截步改善，代價是交叉口的額外延誤。已標記為小幅改善。限速適用於已設定的讓行動線。初始位置太靠近讓行線或視距更短時，仍需用實際煞停距離判斷。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  for matrix in main stress holdout short; do
    flags=()
    case "$matrix" in
      stress) flags+=(--merge-stress) ;;
      holdout) flags+=(--merge-holdout) ;;
      short) flags+=(--merge-holdout --visibility-range-m 20) ;;
    esac
    node research/traffic-routing-benchmark.mjs ".junction-env/results/yield-approach-rerun-${matrix}-${ms}ms" \
      --approach-study --step-ms "$ms" "${flags[@]}"
  done
  node research/traffic-priority-benchmark.mjs ".junction-env/results/yield-orthogonal-rerun-${ms}ms" \
    --rolling-approach-study --step-ms "$ms"
done
```

配對輸入與逐車結果位於 `.junction-env/results/traffic-yield-approach-{main,stress,holdout,short}-{50,100,200}ms/` 與 `.junction-env/results/traffic-yield-orthogonal-{50,100,200}ms/`。直角交叉 100 ms 的報告獨立重跑逐位元一致，117 項相關回歸通過。

## 行人接近時提前減速

設定單一行穿線衝突帶的 `yield_preview_s` 可啟用。從已進入行穿線且正在走動的行人估算前緣到達及後緣清空衝突帶的時段。車輛按目前車速估算能否通過，時段可能相交時才施加低速接近的速度上限。上限使用最多 1.6 m/s² 的舒適減速，以 0.8 m/s 為接近目標，並受車輛物理煞車上限約束。這項估計共用於 C++ 批次和一般推進。行人停住時，接近預測取消。已占用的衝突帶、已承諾進入的車輛和下游空間維持原有路權規則。 [行人預測](../research/corridor-crossings.mjs) · [車輛配速](../research/corridor-world.mjs)

每個步長 40 組配對。交叉五個車輛起點、行人 1.2／2.0 m/s、走動中是否暫停兩秒，以及出口是否暫堵六秒。比較原衝突帶、往前延伸 3 m 的硬封鎖，以及在原衝突帶加上 3 秒預測。每種設定進行 50、100、200 ms，共 360 次 Junction C++ 執行。

| 100 ms，40 組 | 安全截步 | 車輛平均進入差 | 行人平均完成差 |
| --- | ---: | ---: | ---: |
| 原衝突帶 | 2 | 基準 | 基準 |
| 提前 3 m 硬封鎖 | 6 | +0.85 s | −0.44 s |
| 3 秒預測減速 | 0 | +0.25 s | −0.06 s |

三種步長合計，原衝突帶有 6 次安全截步，固定提前封鎖有 18 次，預測減速為 0 次。全部車輛與行人都完成，直交車身的逐步掃掠檢查未見重疊。預測組仍有個案讓車輛多等最多 3.9 秒，或讓行人晚 0.6 秒完成，取決於誰先通過。結果支持把預測減速納入可選核心。120 組逐案比較獨立重跑一致，62 項回歸通過。 [重跑試驗](../research/traffic-crossing-approach.test.mjs)

```bash
source .junction-env/activate.sh
node --test --test-reporter=tap research/traffic-crossing-approach.test.mjs
```

逐案診斷保存在 `.junction-env/results/traffic-crossing-approach-matrix.tap`。

### 多車行穿線的原生 SUMO 對照

建立行人優先的斑馬線。兩引擎共用車道、連接線、斑馬線與路緣幾何，逐案核對每車車頭、每位行人中心位置、入場速度與時刻。SUMO 使用原生 striping 行人模型，允許行人沿帶內側移。Junction 使用一列直線行走。每步長 64 組，交叉四個車輛入場位置、兩種步速、有無後車、有無第二位同向行人及下游是否暫堵。回堵車在第 6 秒恢復，兩引擎均核對實際恢復時刻。總共 192 組合成配對。 [同需求比較程式](../research/traffic-pedestrian-sumo-benchmark.mjs) · [SUMO 原生行人模型](https://sumo.dlr.de/docs/Simulation/Pedestrians.html#model-striping)

新增 `yield_preview_stop_s`。預測行人與車輛的通過時段相交，而且行人即將進入衝突帶時，最後的接近速度由 0.8 m/s 降到 0，提前預留煞停距離。此次比較在 3 秒預判窗內，以最後 0.65 秒啟用停等。車輛仍按 C++ 的實際減速度與占用推進。新增條件只消除原預判在兩個 50 ms 案例的殘留截步，標記為小幅改善，供同樣需要抑制最後低速截步的動線選用。

| 策略 | 三步長合計截步／碰撞 | 100 ms 前車抵達共同車頭量測線 | 100 ms 後車抵達共同車頭量測線 | 100 ms 首位行人清出路面 |
| --- | ---: | ---: | ---: | ---: |
| Junction 原衝突帶 | 44 | 16.15 s | 20.25 s | 8.01 s |
| Junction 3 秒預判 | 2 | 16.46 s | 20.87 s | 8.00 s |
| Junction 預判加臨近停等 | 0 | 16.46 s | 20.87 s | 8.00 s |
| SUMO 原生斑馬線 | 0 | 15.96 s | 18.69 s | 8.02 s |

車輛抵達時間在相同的下游 85 m 截面量測，行人清空使用車身等效外廓完全清出路緣。各組旅次全部完成，快照及行人受檢掃掠均無重疊或無法判定。100 ms 的臨近停等與原預判的平均後車時間只差不到 0.002 秒。與原衝突帶相比，預判組少數後車仍會因錯過可用空檔而晚約 7.4 秒。單一道路、同向車列的結果適用於此次直線斑馬線。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-pedestrian-sumo-benchmark.mjs ".junction-env/results/traffic-pedestrian-rerun-${ms}ms" --step-ms "$ms"
done
```

逐車與逐人結果、SUMO 路網及行車軌跡位於 `.junction-env/results/traffic-pedestrian-zebra-final-{50,100,200}ms/`。100 ms 報告獨立重跑逐位元一致。從目前原始碼重新編譯 C++ 後，233 項選定的合成核心回歸全數通過。測試紀錄位於 `.junction-env/results/traffic-core-audit/core-tests-final.tap`。

## 優先路權與車尾清出預估

固定路權原本用 `min_gap_s` 判斷優先來車是否接近，再用衝突區預約保護已進入的車輛。當支道車從靜止起步、車身長或連接道限速時，即使看見優先來車，固定秒數仍可能讓支道先進入，造成優先車煞停。新核心選項 `yield_rules[].clearance_margin_s` 估算支道車由連接道入口行駛至整車清出的時間，加上指定緩衝與一個時間步，取其與固定門檻較大者。預估使用當前車速、車長、加速、路面抓地及連接道和出口速度限制。仍檢查既有前後車占用、路權和下游可接收空間。 [路權規則](../research/corridor-yield.mjs) · [交通步進](../research/corridor-world.mjs)

Junction 的優先車到達時間由 C++ 批次預報。JS 以既有到達時間公式估算支道清出所需時間，再將允許或阻擋的入口交給 C++ 縱向步進。SUMO 的 `MSLink` 比較衝突車輛的進出時間，支道可設 `jmTimegapMinor`。本實驗使用 1 秒，關閉不耐等待與預先駛入衝突區，保留下游 keep-clear。兩引擎都用原生入口，另核對生成路網的中心線、路口邊界、優先方向、入場車頭、初速和時間。 [SUMO 路口連接原始碼](https://github.com/eclipse-sumo/sumo/blob/main/src/microsim/MSLink.cpp) · [SUMO 路口參數](https://sumo.dlr.de/docs/Definition_of_Vehicles,_Vehicle_Types,_and_Routes.html#junction-model-parameters)

同一 13.5 m 十字路口交叉兩種支道車長、兩種支道速度、兩種優先道速度、四種優先車到達時距及有無出口回堵。回堵時在優先車出口放置一輛停至 6 秒的車。每個時間步長 64 組，50、100、200 ms 合計 192 組配對。

| 100 ms，出口暢通 32 組 | 優先車先進入 | 優先車平均進入時間 | 支道車平均進入時間 | 優先車平均最大速損 | 安全截步／SUMO 碰撞 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Junction 固定 1 秒 | 0 | 8.03 s | 0.71 s | 9.19 m/s | 6 |
| Junction 清出預估加 0.5 秒 | 28 | 4.51 s | 5.28 s | 0.14 m/s | 0 |
| Junction 清出預估加 2 秒 | 30 | 4.50 s | 5.69 s | 0 m/s | 0 |
| SUMO 路權 | 32 | 4.50 s | 5.77 s | 0 m/s | 0 |

三種步長的固定門檻合計 16 次安全截步，兩個預估組皆為零。2 秒組在三種步長均保留兩組支道先行的大缺口，優先車在全部暢通案例維持原速。這組改善路權設計下的煞停代價，代價是支道平均多等約 5 秒。0.5 秒組較早放行支道，但仍有兩組優先車必須先減速。選項以明確設定啟用，測得的緩衝適用於本組幾何與需求。

回堵時，三種 Junction 規則在全部配對都先放行支道，優先車也都於 6 秒後才進入。100 ms 的優先車平均於 9.38 秒進入，SUMO 為 7.43 秒。出口釋放後仍有約 2 秒的放行差，提供後續比較出口接收判斷與起步排隊的依據。各組旅次全數完成，受檢車身快照及掃掠無重疊或無法判定，SUMO 無碰撞或瞬移。100 ms 報告獨立重跑一致，711 項合成回歸通過。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-priority-benchmark.mjs ".junction-env/results/traffic-priority-rerun-${ms}ms" --step-ms "$ms"
done
```

逐車入場、清出、減速、截步和 SUMO 路網保存在 `.junction-env/results/traffic-priority-final-{50,100,200}ms/`。

## 臨停遮蔽下的車道內探行

現有臨停繞行會檢查可換道區、車身空間和目標道交通。這一輪獨立測試探行與視野判斷。車輛在自己的 3.5 m 車道內停住，以不超過 0.5 m/s 的速率向對向車道方向側移，最大偏移 0.675 m，車身至車道邊界至少保留 0.15 m。以既有駕駛視線射線和有寬高的臨停車身計算遮蔽。看到具時距風險的對向車、偏移到限仍被遮蔽，或已確認視野時，都會收回到車道中心。本原型全程保持車頭平行道路，沒有執行後續繞行。 [既有臨停換道](../research/corridor-lane-change.mjs) · [視線計算](../research/driver-visibility.mjs) · [原型](../research/traffic-roadside-peek.mjs)

比較原地看單一參考點、側移看同一點，以及側移後用 18 個採樣點檢查對向車道近側、中央和遠側。第三組連續可見 0.3 秒才記為看清。固定臨停車長與高，交叉三種前後位置、三種車寬、兩個側向位置，以及有無以 10 m/s 接近的對向車。三種步長共 108 組配對。

| 100 ms | 無來車時確認視野 | 有來車時因看見來車而撤回 | 仍有隱藏來車卻記為視野確認 |
| --- | ---: | ---: | ---: |
| 原地單點 | 1／18 | 8／18 | 1／18 |
| 側移單點 | 14／18 | 11／18 | 3／18 |
| 側移多點 | 6／18 | 14／18 | 0／18 |

三種步長的側移單點合計 8 組在有隱藏來車時記為確認，多點原型為 0。多點組 108 次都回到中心，最慢 3.2 秒。受檢車身未見重疊。原型中三車的縱向車身始終分離，這項結果只驗證側移到回正的可用空間。100 ms 逐步結果獨立重跑一致，68 項相關測試通過。

單一參考點暫時跳過。多點探行列為小幅改善，適用於受控遮蔽下的視野確認和撤回。閉迴路仍需在接近臨停車時驗證可用停車距離，並把視野確認與完整繞行的路權、車身掃掠及撤回條件銜接。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-roadside-peek.mjs --step-ms "$ms"
done
```

逐步視線與側移位移保存在 `.junction-env/results/traffic-roadside-peek-survey-{50,100,200}ms.json`。

### 閉迴路探行與後車跟停

在 3.5 m 車道用 Junction C++ 縱向步進讓車先煞停於臨停車前，再比較三種探行。居中組在停止位置視察。側探組最多偏移 0.675 m，側移速率上限 0.5 m/s。低速前探組另允許 0.65 m/s 的前進速度，最多前進 1.2 m。三組都採用多點視察，逐步從當前車身位置對對向道路取樣。偵測到接近的對向車、確認視野連續清楚 0.3 秒，或側探到限後仍遮蔽，就結束探行並回正。前探撤回時可以減速和回正。視野確認是研究量測，完整繞行的路權和跨線仍待觀測。此原型採用既有視線射線、側向掃掠及 C++ 停車與跟車方程，探行狀態留在 JS 實驗執行器。主動側移改善遮蔽的研究可供設計對照。 [閉迴路程式](../research/traffic-roadside-closed-loop.mjs) · [視線模型](../research/driver-visibility.mjs) · [Narksri 等人的主動側移視野研究](https://doi.org/10.1109/ACCESS.2022.3178729)

交叉兩種接近速度、汽車或重車遮蔽物、三種停車距離、兩種靠邊位置、無對向車或五種對向車到達時機。一半案例有同向後車。每種步長、每種後車狀態各 144 組，50、100、200 ms 合計 864 組。臨停車於 16 秒清除，記錄回正後起步及通過下游量測點。

| 100 ms，有後車，144 組 | 無對向車時確認視野 | 有對向車時偵測後撤回 | 最近臨停車淨距 | 最慢回正 |
| --- | ---: | ---: | ---: | ---: |
| 居中等候 | 0／24 | 47／120 | 7.70 m | 已在中心 |
| 停住後側探 | 12／24 | 75／120 | 7.70 m | 1.40 s |
| 低速前探 | 12／24 | 79／120 | 6.51 m | 1.40 s |

最短停車距離包含離臨停車的額外預留和跟車間距。後車最小淨距維持 1.70 m，100 ms 峰值減速度約 2.87 m/s²，三種步長的最大值為 4.00 m/s²。全部量測旅次完成，沒有安全截步、受檢重疊或無法判定的掃掠。三種步長均未出現視野確認時仍有隱藏來車處於受檢時距窗。50、100、200 ms 的側探撤回案例分別為 77、75、78，低速前探多出 2、4、5 組。兩種探行在無來車時都只有一半取得視野，重車等遮蔽下仍需等待。側探保留為小幅改善，低速前探保留結果並暫時跳過納入核心。隱藏來車的評分只適用於本次有限觀測範圍與腳本。100 ms 有後車的報告獨立重跑一致，112 項相關回歸通過。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-roadside-closed-loop.mjs --step-ms "$ms" \
    > ".junction-env/results/traffic-roadside-closed-rerun-alone-${ms}ms.json"
  node research/traffic-roadside-closed-loop.mjs --step-ms "$ms" --follower \
    > ".junction-env/results/traffic-roadside-closed-rerun-follower-${ms}ms.json"
done
```

逐案視野確認、撤回、淨距與後車結果保存在 `.junction-env/results/traffic-roadside-closed-{alone,follower}-{50,100,200}ms.json`。

### 臨停繞行、回併及晚出現的來車

延伸側探之後的行為。短程視野組在原先的 0.3 秒確認後，使用相同的繞行軌跡。全程預估組先用 C++ 縱向步進展開車輛從起步、側移、超越至回正的車身姿態，並用連續掃掠檢查臨停車及兩道邊界。從車身侵入對向道至完全回正，按對向車的上限速度 13 m/s 估計需觀測的範圍，另外保留一秒。視野須覆蓋範圍內的採樣點，偵測到會有時距衝突的來車或範圍包含不可觀察的支路，都等待。若已啟動但仍能於原道內煞停並回正，會驗證撤回掃掠再撤回。視線、軌跡與決策在 JS 研究執行器，縱向推進在 C++。 [繞行與撤回計算](../research/traffic-roadside-bypass.mjs) · [閉迴路觀測](../research/traffic-roadside-closed-loop.mjs)

常規矩陣每步長 120 組，交叉停車距離、臨停車種、靠邊位置、視距與對向車通過時機，有同向後車。晚到車的合成壓力矩陣另有 48 組，在不同時間把對向車置入已掃描路段。另測先標出它可能出現的盲支路時，是否能阻止提前出發。三種步長合計 504 組。比較中的重疊是合成車身掃掠交會，用來定位失敗。

| 100 ms | 放行繞行 | 越線前撤回 | 完整回併 | 有受檢車身重疊的案例 |
| --- | ---: | ---: | ---: | ---: |
| 常規，短程視野確認 | 40／120 | 0 | 40 | 16 |
| 常規，全程預估與視野 | 6／120 | 0 | 6 | 0 |
| 晚到車，短程視野確認 | 45／48 | 0 | 45 | 45 |
| 晚到車，全程預估與視野 | 44／48 | 8 | 36 | 36 |
| 晚到車，另標記不可觀察的支路 | 0／48 | 0 | 0 | 0 |

三種步長各有 6 次在常規矩陣完成繞行，全程預估無受檢重疊。100 ms 實際放行的六組比等候障礙移除提早約 13.4–15.1 秒通過下游量測點，全部 120 組平均提早 0.71 秒。壓力矩陣證明車已深入對向道時，先前的視野掃描無法涵蓋支路突然進入的車。全程預估的晚到車壓力試驗共 24 次成功撤回、100 組在承諾後有車身重疊。已知盲支路的策略改為全部等待。三種步長均無無法判定的掃掠，100 ms 常規報告重跑一致，115 項相關回歸通過。

保留全程預估為具條件的研究選項，適用於對向車速有界且中途入口可確認的合成道路。有限視野直接放行暫時跳過。SUMO 原生借對向道超車會估算超車時間、對向車及回併空間，文件明列其原生策略沒有建模臨停或道形造成的視野遮蔽。下一節在共用直線道和需求下比較它的繞行時機。 [SUMO 對向道超車文件](https://sumo.dlr.de/docs/Simulation/OppositeDirectionDriving.html)

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-roadside-closed-loop.mjs --step-ms "$ms" --bypass --follower \
    > ".junction-env/results/traffic-roadside-bypass-rerun-${ms}ms.json"
  node research/traffic-roadside-closed-loop.mjs --step-ms "$ms" --bypass-emergence --follower \
    > ".junction-env/results/traffic-roadside-bypass-emergence-rerun-${ms}ms.json"
done
```

逐案時距需求、放行、撤回及重疊見證保存在 `.junction-env/results/traffic-roadside-bypass-{final,emergence}-{50,100,200}ms.json`。

### 越線後的前向撤回

在舊規則無法於原道內立即撤回時，加入只能向前行駛的替代軌跡。用三次 Hermite 曲線銜接當下車身位置與航向，回到原道中心並在臨停車後方煞停。逐一模擬 6–14 m 回正距離，限制橫向速度 1.5 m/s、偏航率 0.5 rad/s，以及車種既有加減速。每步由 C++ 計算縱向推進。JS 檢查雙道邊界與臨停車掃掠，並以對向車當前速度和 13 m/s 中較高者預估最快到達。只要車身仍可能跨線，就在預估會車位置保留額外一秒。通過所有檢查的軌跡中，選最快回正並煞停者。此候選使用單一對向車及有界來車速度，是受控研究選項。 [撤回軌跡](../research/traffic-roadside-bypass.mjs) · [閉迴路比較](../research/traffic-roadside-closed-loop.mjs)

沿用每步長 48 件晚出現來車壓力案例，另替換停等距離、臨停車靠邊幅度、對向車速與出現時機，建立每步長 54 件保留案例。有後車時改用更近的初始位置。保留矩陣有後車與無後車各自執行。

| 步長 | 原矩陣，舊規則 → 前向撤回（48 件） | 保留矩陣，舊規則 → 前向撤回（各 54 件） |
| --- | ---: | ---: |
| 50 ms | 36 → 32 | 33 → 27 |
| 100 ms | 36 → 29 | 33 → 26 |
| 200 ms | 28 → 22 | 36 → 23 |

表中計算有受檢車身掃掠重疊的案例。保留矩陣有後車與無後車的重疊件數相同。468 次配對合計由 304 降至 235 件。執行前向撤回的 77 次全部完成，均無受檢掃掠重疊。各組待測車與原道後車皆通過下游量測截面。前向撤回組無新增掃掠重疊、無未決掃掠或安全截步，後車淨距維持至少 1.70 m。三套 100 ms 逐案報告各自獨立重跑完全一致，100 項相關回歸通過。改善幅度會隨步長和發現來車時的位置改變，列為小幅改善。已知盲支路的等待組在全部配對均無受檢重疊，晚到風險仍以進場前保留視野與入口確認為主。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-roadside-closed-loop.mjs --step-ms "$ms" --bypass-emergence --follower \
    > ".junction-env/results/traffic-roadside-rolling-rerun-${ms}ms.json"
  node research/traffic-roadside-closed-loop.mjs --step-ms "$ms" --bypass-emergence-holdout \
    > ".junction-env/results/traffic-roadside-rolling-holdout-rerun-alone-${ms}ms.json"
  node research/traffic-roadside-closed-loop.mjs --step-ms "$ms" --bypass-emergence-holdout --follower \
    > ".junction-env/results/traffic-roadside-rolling-holdout-rerun-rear-${ms}ms.json"
done
```

逐案撤回時間、淨距和掃掠見證位於 `.junction-env/results/traffic-roadside-rolling-{50,100,200}ms.json` 與 `.junction-env/results/traffic-roadside-rolling-holdout-{alone,rear}-{50,100,200}ms.json`。

### 同需求的 SUMO 對向道超車與重試

以平行的兩條 3.5 m 單線道測試，每步長 40 組，交叉臨停車種、兩種側向停靠位置、同向後車及五種對向車需求。三步長共 120 組配對。兩引擎同一初始車身位置、初速與起始時刻，臨停車在 25 秒移除。SUMO 固定 LC2013、3 秒換道，切換待測車的 `lcOpposite`，用相同路網及輸入重跑。共用車身投影判斷跨線，並以車身全回到原道且車尾通過臨停車頭判斷回併。下游通過時間以車身中心到達 95 m 同一截面評估。 [比較程式](../research/traffic-roadside-opposite-benchmark.mjs) · [SUMO 對向道超車文件](https://sumo.dlr.de/docs/Simulation/OppositeDirectionDriving.html)

SUMO 在 C++ 換道器中辨認對向道及較慢前車，對前車或車列計算所需超越時間與距離，再把對向車、回併間距和路線條件帶入判斷。Junction 的直接知道對向車位置組保留相同的停車、完整掃掠與時距預估，供分辨視線限制的影響。加入一次有條件重試。若先前因已看到的對向車停下，等它的車尾被再次觀測到已通過自身，才開始重新掃描和評估完整繞行。這個版本保留全程視野和已知盲支路條件。 [SUMO 換道器程式](https://raw.githubusercontent.com/eclipse-sumo/sumo/main/src/microsim/MSLaneChanger.cpp) · [Junction 重試](../research/traffic-roadside-closed-loop.mjs)

| 100 ms，同需求 40 組 | 完整回併 | 臨停車移除前已回併 | 待測車平均提早通過 |
| --- | ---: | ---: | ---: |
| Junction 有視野限制，單次探行 | 4 | 4 | 1.42 s |
| Junction 有視野限制，允許重試 | 10 | 8 | 2.27 s |
| Junction 直接知道對向車，單次探行 | 16 | 16 | 5.88 s |
| Junction 直接知道對向車，允許重試 | 40 | 28 | 9.39 s |
| SUMO 原生對向道超車 | 40 | 36 | 13.51 s |

通過收益相對各引擎留在原道等候臨停車移除。Junction 有視野限制的重試在三步長均由 4 增至 10 組回併，100 ms 平均節省多 0.85 秒。同一批四組可直接放行的案例，SUMO 的車身在 0.8 秒開始跨線，Junction 因先煞停再觀察於 7.9 秒跨線。SUMO 在 40 組中均於臨停車移除前跨線，36 組在移除前已回併。兩引擎的借道時差同時受靜止探行、視線門檻、路徑和換道速度影響。此次對向車全程在路網內，由中途盲支路進入的案例保留在上一節的壓力試驗。有限視野下的重試列為小幅改善。

所有待測車與後車均通過共同量測點，受檢車身無重疊或無法判定，Junction 無安全截步，SUMO 無碰撞或瞬移。117 項相關回歸通過，100 ms 報告獨立重跑一致。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  node research/traffic-roadside-opposite-benchmark.mjs ".junction-env/results/traffic-roadside-opposite-rerun-${ms}ms" --step-ms "$ms"
done
```

匹配的輸入、SUMO FCD、逐車時序與掃掠結果保存在 `.junction-env/results/traffic-roadside-opposite-retry-{50,100,200}ms/`。

## 同需求雙車列的 SL2015 鑽縫比較

用兩條 140 m 平行直線道，每道三輛慢車，另有一輛機車由右道跟進。交叉單道寬 2.8、3.2、3.8 m，兩種慢車速度和相鄰車列縱向錯開 0／4 m。Junction 比較居中和現有的原車道內側移。SUMO 啟用 SL2015，固定汽車在各自車道，機車可做速度收益及子車道側移。分別執行 0.2／0.4 m 橫向解析度與三種時間步長。逐案核對兩引擎車道幾何，機車第一幀七輛車的車頭位置和速度相同。SUMO 車頭座標按車長和航向轉成車身中心，與 Junction 一起做車身掃掠及逐車對觀測。 [SUMO 子車道模型](https://sumo.dlr.de/docs/Simulation/SublaneModel.html) · [SUMO 車輛座標](https://sumo.dlr.de/docs/Simulation/Output/FCDOutput.html) · [比較程式](../research/traffic-sublane-benchmark.mjs)

跨線是車身的側向投影同時位於標線兩側。沿車縫通過要求觀測到完整超越，並在與該車並排期間有跨線影格。另外計算與兩列車同時並排的跨線時間。完整跨道以全車身從標線一側移到另一側判定。車道 ID 即使改變，也可能只是車身參考點走到標線另一側。

| 100 ms，SUMO 0.2 m，每種寬度四組 | Junction 車道內側移，觀測超越／跨線超越 | SUMO 完整超越／跨線超越 | SUMO 車道 ID 切換／全車身跨道 | SUMO 最小側向投影淨距 |
| --- | ---: | ---: | ---: | ---: |
| 2.8 m | 0／0 | 23／23 | 6／1 | 0.059 m |
| 3.2 m | 0／0 | 23／23 | 0／0 | 0.127 m |
| 3.8 m | 23／0 | 23／23 | 0／0 | 0.204 m |

3.8 m 的 Junction 觀測超越有 12 次在與汽車同一指派車道並排，其餘來自超過另一列，機車車身始終未跨線。SUMO 的機車在 100 ms 組跨線且同時與兩列車並排最久 8.3 秒。3.2 m 把 SUMO 解析度由 0.2 m 改為 0.4 m 時，超越次數一樣，車道 ID 切換由 0 次變為 6 次，全車身跨道由 0 次變為 1 次。

72 組比較的所有旅次完成，兩引擎在受檢車身快照與掃掠均無重疊或無法判定。Junction 無安全截步，SUMO 無碰撞與瞬移。採用 0.15 m 作為下一個候選需要驗證的診斷間距時，SUMO 的 2.8 m 組有 24／24 組低於，3.2 m 為 12／24，3.8 m 為 0／24。投影淨距用於比較，數值受偏航姿態和橫向解析度影響。兩引擎的結果支持後續以雙側可用空間及可回併路徑判斷，並單獨測驗車縫收窄時的退出。100 ms 報告獨立重跑一致，43 項相關回歸通過。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  for res in 0.2 0.4; do
    node research/traffic-sublane-benchmark.mjs ".junction-env/results/traffic-sublane-rerun-${ms}ms-${res}m" \
      --step-ms "$ms" --resolution-m "$res"
  done
done
```

逐車輸出、幾何、跨線並排影格與安全檢查保存在 `.junction-env/results/traffic-sublane-final-{50,100,200}ms-{0.2,0.4}m/`。

## Junction 雙側占用、縮縫與退出

用 `filtering.seam_lane_id` 明確指定相鄰道。候選只接受同向、同高程、兩條對齊的直線道。共用既有掃掠占用及幾何檢查，排除交叉道路、連接道、行人路徑、停止線及兩條車道上的換道區。機車以最高 0.8 m/s 側移，縱向速度上限 4 m/s。先檢查標線兩側前方的車身淨距及後車的停止空間，側移後同時登記在兩道的占用。開始收回時會繼續找回正空間。相鄰車仍在並排，或回正會壓縮前後車的停止空間時，保留部分偏移並重新檢查。使用 0.15 m 的診斷間距。 [雙側決策](../research/corridor-seam-filtering.mjs) · [兩道投影和掃掠](../research/corridor-emergency-passage.mjs)

Junction 的側向決策、鄰道淨空及雙道預約在 JS，原道占用投影、縱向查詢和制動仍使用 C++。經過指定兩道的路線使用逐車制動，因為居中批次假定單一車道占用。SL2015 用子道條帶決策及偵測碰撞，車輛以連續位置橫移。其底層可同時取得己道與鄰道的前後車，並用跟車模型的安全間距估算改變速度能否讓出空間。 [Junction C++ 占用入口](../research/corridor-native-occupancy.mjs) · [SUMO SL2015 文件](https://sumo.dlr.de/docs/Simulation/SublaneModel.html) · [SUMO SL2015 原始碼](https://github.com/eclipse-sumo/sumo/blob/main/src/microsim/lcmodels/MSLCM_SL2015.cpp)

在原雙車列矩陣增加四組前方縮縫和三組後方接近。前方縮縫以一輛寬 2.5 m 的滾行重車代替左列前車。後方接近在機車已側移後，讓相鄰道重車以 4、6 或 8 m/s 進入。核對第一輪所有車體在機車入場時的位置與速度，後發重車另核對自身入場時間、位置與速度。每種 SUMO 解析度搭配 50、100、200 ms 步長，總計 114 組配對，其中 Junction 有 57 個不同的場景與步長組合。

| 100 ms，SUMO 0.2 m | Junction／SUMO 沿車縫完整超越 | Junction／SUMO 最小側向投影淨距 | Junction／SUMO 機車平均提早完成，相對 Junction 居中 |
| --- | ---: | ---: | ---: |
| 2.8 m，4 組 | 0／23 | 無跨線／0.059 m | 0／43.25 s |
| 3.2 m，4 組 | 23／23 | 0.165／0.127 m | 28.20／43.35 s |
| 3.8 m，4 組 | 23／23 | 0.625／0.204 m | 28.20／43.50 s |
| 3.2 m，前方重車，4 組 | 20／16 | 0.160／0.127 m | 28.20／21.50 s |
| 3.2 m，後方重車，3 組 | 18／18 | 0.165／0.127 m | 56.40／56.40 s |

全數旅次完成。所有快照和受檢掃掠未見重疊或無法判定，Junction 無安全截步，SUMO 無碰撞與瞬移。Junction 有沿縫通過的最小投影淨距均至少 0.160 m。100 ms 下，前方收窄的四組均開始退出，車身清出標線耗時 4.5–25.2 秒，完全居中耗時 6.0–26.7 秒。相鄰車入場速度為 8 m/s 時，三種步長均觸發退出，100 ms 組分別花 10.0 與 11.5 秒。4、6 m/s 重車未進入停止間距，機車接近車列末端才退出。前方慢車速度 1.7 m/s 的兩組完成時間與居中基準相同。

保留供合成研究。固定雙車列可提高機車通行效率，縮縫時等候回正很久，而且部分組別沒有旅程收益。後續需比較主動減速讓前車拉開與預先挑選可回正空間，並測量更短可用區段的效果。這組合成測試的終點距離固定，秒數對應本組需求。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  for res in 0.2 0.4; do
    node research/traffic-sublane-benchmark.mjs ".junction-env/results/traffic-seam-rerun-${ms}ms-${res}m" \
      --step-ms "$ms" --resolution-m "$res" --junction-seam --pinch --rear-pinch
  done
done
```

每組逐車入場、跨線並排、撤回事件、旅程與車身檢查保存在 `.junction-env/results/traffic-seam-matrix-{50,100,200}ms-{0.2,0.4}m/`。

### 不同步起停與雙側機車共用車縫

兩側可各自指定對方的 `filtering.seam_lane_id`，並須使用同一縱向起訖區段。各側保留自己的原車道和回正方向，兩側逐步把車身掃掠寫入同一對車道的占用，以供其他機車做縮縫判斷。維持原有幾何限制、淨距及速度上限。這項改動在明確設定雙側車道時生效。 [共用車縫實作](../research/corridor-seam-filtering.mjs)

每列三輛原速 1.2 m/s 的慢車，右列有兩輛機車，半數場景在左列加入第三輛。交叉車道寬 3.2／3.8 m、車列錯位 0／4 m、兩列停車相隔 2／4 秒。右列前車在第 6 秒收到速度上限 0，左列按相位錯開，兩者各在五秒後解除。逐案確認入場一致、前車實際減速至停與恢復。SUMO 維持 TraCI 預設速度安全模式，兩引擎各自計算車隊反應。全部 96 組配對中，共用車縫和 SUMO 在每一案都觀測到前車靜止期間有機車跨線並排。每組解析度含相同的 Junction 組別，因此 Junction 有 48 個不同的場景與步長組合。 [比較程式](../research/traffic-sublane-benchmark.mjs) · [SUMO 速度指令](https://sumo.dlr.de/docs/TraCI/Change_Vehicle_State.html#speed_mode_0xb3)

| 比較項目 | Junction 單側車縫 | Junction 雙側共用 | SUMO SL2015 |
| --- | ---: | ---: | ---: |
| 每組 40 輛中曾沿縫完成超越 | 32 | 40 | 36–38 |
| 100 ms、0.2 m 的完整沿縫超越次數 | 192 | 240 | 212 |
| 100 ms、0.2 m 第三輛機車平均完成時間 | 87.80 s | 43.01 s | 39.36 s |
| 六組測試的最小側向投影淨距 | 0.325 m | 0.325 m | −0.052 m |

各組旅次均完成。Junction 無安全截步，SUMO 無碰撞或瞬移。機車的受檢車身掃掠無重疊或無法判定。負投影值表示局部軸向投影重疊，實際車身重疊由含航向的掃掠另行判定。雙側設定下每輛 Junction 機車都有清出標線的事件，沒有整輛跨過標線。相對單側設定，第三輛機車的配對完成時間平均縮短 44.8–44.9 秒，其餘機車沒有延誤。三種時間步長分別出現 10、10、4 次縮縫撤回。SUMO 的第三輛機車平均完成時間隨橫向解析度和步長落在約 39–52 秒。

雙側設定納入選用功能。此矩陣使用直線道、固定需求和單次停走，秒數屬於合成場景。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  for res in 0.2 0.4; do
    node research/traffic-sublane-benchmark.mjs ".junction-env/results/traffic-sublane-shared-rerun-${ms}ms-${res}m" \
      --stop-go --step-ms "$ms" --resolution-m "$res"
  done
done
```

逐車結果、TraCI 指令、SUMO 軌跡與車身檢查保存在 `.junction-env/results/traffic-sublane-shared-{50,100,200}ms-{0.2,0.4}m/`。100 ms、0.2 m 組的 `report.json` 獨立重跑逐位元一致。

### 縮縫後的減速回正

以相同需求比較原有撤回、減為原道阻擋車速度的一半，以及加上缺口預估的減速。同車道前後車的當前速度用於估計六秒內是否能容納一輛機車及其前後停止間距。兩種減速透過同步邊界速度指令施加，仍由 C++ 縱向步進限制減速度，由既有兩道車身掃掠、實際淨距及前後車停止空間決定何時可回正。減速從收到縮縫撤回事件後開始，並限於車身跨線期間。

固定車流交叉三種汽車入場間隔（車頭相隔 10／12／15 m）、兩種速度及兩種車列錯位，另加三組後方重車。不同步起停矩陣有 24 組，每組 2 或 3 輛機車，其中 8 組在鄰道加入前方重車。兩套需求分別跑 50／100／200 ms 和 SUMO 0.2／0.4 m，合計 234 組配對。以同一 Junction 步長和需求下的原有撤回為效益基準，並保存 SUMO SL2015 的同需求結果。

| 100 ms、SUMO 0.2 m | 固定半速 | 先預估缺口 |
| --- | ---: | ---: |
| 固定車流共 15 輛，最後清出標線較早／較晚 | 7／5 | 5／3 |
| 固定車流，最後清出標線最多提前／延後 | 10.3／39.6 s | 10.3／32.7 s |
| 固定車流，旅次變慢數／最大延誤 | 9／55.0 s | 6／48.2 s |
| 起停與重車共 60 輛，最後清出標線較早／較晚 | 4／12 | 0／0 |
| 起停與重車，旅次變慢數／最大延誤 | 16／57.0 s | 0／0 |

兩個候選均無旅次提早到達，受檢機車掃掠無重疊或無法判定，也無 Junction 安全截步。原車速 1.7 m/s、錯位 4 m、間距 12 m 的代表組提早 10.3 秒清出標線且旅次無延誤。其他組別中，提早退回可能讓機車重新跟在慢車後方。固定半速還可能在回正後再次進入同一段車縫，故用最後一次清出標線評估暴露時間。預估缺口在起停矩陣裡消除了固定半速造成的延誤，但也沒有縮短清出時間。這兩項候選整體**暫時跳過**，保留在合成比較程式，供後續有更好缺口選擇時重跑。 [測試與程式](../research/traffic-sublane-benchmark.mjs)

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  for res in 0.2 0.4; do
    node research/traffic-sublane-benchmark.mjs ".junction-env/results/traffic-return-rerun-${ms}ms-${res}m" \
      --return-study --rear-pinch --step-ms "$ms" --resolution-m "$res"
    node research/traffic-sublane-benchmark.mjs ".junction-env/results/traffic-return-stopgo-rerun-${ms}ms-${res}m" \
      --return-study --stop-go --pinch --step-ms "$ms" --resolution-m "$res"
  done
done
```

逐車撤回、清出、旅程及掃掠結果保存在 `.junction-env/results/traffic-sublane-return-{50,100,200}ms-{0.2,0.4}m/` 與 `.junction-env/results/traffic-sublane-return-heavy-stopgo-{50,100,200}ms-{0.2,0.4}m/`。固定車流 100 ms、0.2 m 的報告獨立重跑逐位元一致。

## C++ 居中批次的匯流區資料

在同一顆 C++ addon 上，使用每步 100 ms、模擬 20 分鐘的相連路區合成試驗。基準在尖峰 28、487、2,592 輛在場時，單步 P95 分別約為 0.07、0.74、5.86 ms。量測包含車流推進、規則及觀測資料生成。CPU 採樣中，原生橋接函式同時涵蓋打包和 C++ 呼叫。其匯流資料回呼約佔 8.5% 樣本，路徑姿態取樣約佔 7.9%。

JS 原先逐車傳送整條路線上的匯流區。改成傳送本步可能介入的區段。上界取停止視距與最大車頭掃掠的較遠者，下界保留舊車尾仍占用的區段。C++ 仍按原順序查詢占用、決定制動並更新匯流保留。跨道、鑽縫和需要即時號誌查詢的車輛仍走各自的逐車或單車批次路徑。 [匯流區篩選](../research/corridor-merge-guard.mjs) · [批次輸入](../research/corridor-native-occupancy.mjs) · [C++ 推進](../native/core/longitudinal.cpp)

4 路區共 3,491,131 筆居中車輛步進，傳入的匯流區從 10,291,281 筆降至 94,505 筆，減少 99.08%。三輪交替測試，單步 P95 中位數由 0.734 降至 0.679 ms（7.5%），12,000 步總推進時間中位數由 5.922 降至 5.501 秒（7.1%）。計時與封包計數分開執行。在此工作負載中納入小幅效能改善。四路區原有的 12 次安全截步均發生在匯流保留線，排隊和讓行各 6 次，對應的逐車事件保存在 `load-4-safety-reasons.json`。

16 路區做一組完整重播配對。12,000 步的觀測與事件串流 SHA-256 完全一致，交通統計也一致，包含 59 次既有安全截步。這組含重播雜湊的測試，單步 P95 由 6.365 降至 4.905 ms（22.9%），總推進時間由 42.319 降至 34.192 秒。兩組均未超過 100 ms 步長。16 路區的時間來自單次配對。84 項相關測試通過，並核對離開匯流區的車頭與仍在區內的車尾。

```bash
source .junction-env/activate.sh
out="$PWD/.junction-env/results/traffic-core-profile"
baseline=$(mktemp -d /tmp/junction-core-baseline.XXXXXX)
cp -a research physics "$baseline/"
patch -d "$baseline" -p1 < "$out/restore-unbounded.patch"
for repeat in 1 2 3; do
  node "$baseline/research/corridor-load-benchmark.mjs" --connected --mode detour --corridors 4
  node research/corridor-load-benchmark.mjs --connected --mode detour --corridors 4
done
node "$baseline/research/corridor-load-benchmark.mjs" --connected --mode detour --corridors 16 --trace
node research/corridor-load-benchmark.mjs --connected --mode detour --corridors 16 --trace
```

原始報告、V8 採樣、封包計數與基準還原補丁位於 `.junction-env/results/traffic-core-profile/`。

## 同向匯流的煞停範圍與放行交接

四路區基準的 12 次匯流安全截步包括兩種情況。另一入口開始占用匯流區時，12 m/s 的車距保留線僅 0.082 m。稍後換邊時，一輛機車以 3.29 m/s 距線 0.162 m，下一步才得知須讓行。基準只在車頭到線時競爭放行。同向目前的車流仍在匯流時，若另一入口有車到線，原規則也可能停止新進的同向車。

候選先在無已確定放行權時保持煞停範圍。已有車身占用匯流區時保留同向連續推進。交接點釋放後，採 `continue_if_committed` 時先檢查候選車是否已無法按物理減速度在保留線前停住。計算採每步煞車後的速度累計距離，並計入路面抓地力。若路線仍可前進，這類車先取得放行，其他車仍受匯流線和當步占用限制。JS 蒐集候選與決定放行權，C++ 仍負責縱向制動、車距與掃掠占用，動作仍受下游空間及關閉規則限制。SUMO 的原生 zipper 參考對手到達資訊，並使用跟車模型估計可安全匯入的速度。 [Junction 匯流判定](../research/corridor-merge-guard.mjs) · [SUMO 原生匯流](https://sumo.dlr.de/doxygen/d0/dfe/_m_s_link_8cpp_source.html)

| 20 分鐘相連路區試驗 | 原同向放行通過量／匯流截步 | 煞停距離交接通過量／匯流截步 |
| --- | ---: | ---: |
| 4 路區，有改道，50 ms | 247／12 | 586／0 |
| 4 路區，有改道，100 ms | 251／12 | 566／0 |
| 4 路區，有改道，200 ms | 248／8 | 536／0 |
| 4 路區，兩出口封閉後重開，100 ms | 136／12 | 242／0 |
| 2 路區，相鄰路區錯開 800 ms，100 ms | 259／5 | 336／0 |
| 8 路區，相鄰路區錯開 1,600 ms，100 ms | 235／18 | 514／0 |

通過量是時限內進入共用出口道的車數。四路區 100 ms 有改道時，Junction 預測式拉鍊為 248 輛／6 次，要求預留煞停距離的拉鍊為 245 輛／0 次，再要求出口容量並提早配速為 221 輛／0 次。保留同向連發的變體為 572 輛／54 次。兩出口封閉時，基準與煞停距離交接另各有 2 次封閉截步。四路區與兩路區的受檢匯流區快照及車身掃掠均無重疊或無法判定。八路區做了需求守恆、區域通過量和截步檢查。四路區 100 ms 重跑的完整重播 SHA-256 一致。

另用四種需求和三種下游速度，於 50／100／200 ms 執行 36 組單一匯流對照。Junction 和 SUMO 使用相同發車需求，以共同 60–200 秒出口量測窗計數。100 ms 時，原同向放行 242 輛／30 次截步，煞停距離交接 324 輛／0 次，SUMO 386 輛／0 碰撞。三種步長各有 6 組提升、5 組持平，單一入口且下游限速的 1 組少通過 1 輛。受檢 Junction 匯流車身掃掠無重疊或無法判定，SUMO 無碰撞或瞬移。

保留為研究選項 `approach_following_brake_envelope: "continue_if_committed"`。四路區全封閉時，前兩區各由 34 輛降到 12 輛。八路區 20 分鐘內有四區零出場。採用通過量及截步改善的證據做下一輪比較，仍需試驗等待時間或輪替如何在不截斷已承諾車流的情況下，讓其他方向取得機會。

```bash
source .junction-env/activate.sh
for ms in 50 100 200; do
  for policy in approach-following following-committed; do
    node research/corridor-load-benchmark.mjs --connected --corridors 4 --mode detour \
      --merge-policy "$policy" --step-ms "$ms" --merge-audit --trace
  done
  node research/traffic-merge-capacity-benchmark.mjs ".junction-env/results/traffic-merge-committed-rerun-${ms}" \
    --committed-handoff --step-ms "$ms"
done
for policy in approach-following following-committed; do
  node research/corridor-load-benchmark.mjs --connected --corridors 8 --mode detour \
    --district-stagger-ms 1600 --merge-policy "$policy" --step-ms 100 --trace
done
```

相連路區逐案報告及截步前幀位於 `.junction-env/results/traffic-connected-merge/`，單一匯流的逐車結果與原生 SUMO 檔案位於 `.junction-env/results/traffic-merge-committed-{50,100,200}/`。

### 多路區回堵下的匯流輪替

八路區的零出場發生在兩支上游車流匯成單一出口的階段。只以煞停距離決定交接時，最後兩支車流的前一級分別有 610 及 145 輛進入接收道。較少的一支在觀察時限內未能通過最後一級。每個入口的出場量和整體通過量需要分別量測。

加入 `alternate_when_waiting`。若另一入口有車已到保留線前 3 m 內、車速至多 2 m/s，且到線路段可前進，輪到交接時才停止追加本側車輛。已占用的車和已進入實際煞停距離的同側車可繼續。等車尾清出後，優先選能前進且已煞不及的車，其後才比較等候方向。可每車輪替，也可從匯流後仍可見的車身辨認本側最近連續放行的車輛數，累積到指定組數才輪替。組數以距匯流區約 80 m 內仍可辨識的車身估計，每步重建，重播不必新增排程狀態。C++ 依原占用與制動規則執行每車結果。SUMO 的 zipper 則按對手到達時序與跟車可用減速度調整接近速度。 [Junction 放行判定](../research/corridor-merge-guard.mjs) · [SUMO 原生匯流](https://sumo.dlr.de/doxygen/d0/dfe/_m_s_link_8cpp_source.html#l02176)

| 100 ms | 八路區有改道，出場量／零出場路區 | 四路區有改道，出場量 | 四路區雙出口封閉再開，出場量／最少路區出場 |
| --- | ---: | ---: | ---: |
| 原同向放行 | 235／0 | 251 | 136／34 |
| 煞停距離交接 | 514／4 | 566 | 242／12 |
| 每車輪替 | 235／0 | 248 | 134／33 |
| 每組三車 | 402／0 | 418 | 200／48 |
| 每組六車 | 489／4 | 527 | 237／28 |

八路區用每組三車時，50／100／200 ms 分別出場 407／402／388 輛，各區均出場 48–52 輛，三種步長皆無匯流截步或受檢掃掠重疊。四路區雙出口封閉時，各策略另有兩次封閉截步。單車輪替的通行量接近原同向放行，六車在八路區重現四區零出場。三車在此合成網路保留較好的通過量與區域分布，納入可選核心。另用 800 ms 路區錯位做十六路區壓力試驗，總出場 357 輛，每區 21–24 輛，無安全截步。設定是局部觀測的輪替條件，無法為任意壅塞車網保證最長等待時間。

36 組單一匯流配對沿用相同發車需求、速度限制及出口量測窗。100 ms 下，三車輪替的量測窗共通過 304 輛，其中副入口 84 輛。只按煞停距離交接共 324 輛，副入口 0 輛。原同向放行為 242／68 輛，原生 SUMO 為 386／93 輛。三種步長的三車輪替均無安全截步，受檢匯流區的車身掃掠無重疊或無法判定。92 項相關測試通過，包含重建後逐步比對放行事件。八路區 100 ms 獨立重跑的重播雜湊一致。

```bash
source .junction-env/activate.sh
for policy in approach-following following-committed following-alternate following-batch-3 following-batch-6; do
  node research/corridor-load-benchmark.mjs --connected --corridors 8 --mode detour \
    --district-stagger-ms 1600 --merge-policy "$policy" --step-ms 100 --trace
done
for ms in 50 100 200; do
  node research/corridor-load-benchmark.mjs --connected --corridors 8 --mode detour \
    --district-stagger-ms 1600 --merge-policy following-batch-3 --step-ms "$ms" --merge-audit --trace
  node research/traffic-merge-capacity-benchmark.mjs ".junction-env/results/traffic-merge-fairness-rerun-${ms}" \
    --committed-handoff --step-ms "$ms"
done
node research/corridor-load-benchmark.mjs --connected --corridors 16 --mode detour \
  --district-stagger-ms 800 --merge-policy following-batch-3 --step-ms 100 --trace
```

相連路區報告位於 `.junction-env/results/traffic-connected-merge/`，單一匯流的逐車結果與 SUMO 檔案位於 `.junction-env/results/traffic-merge-fairness-{50,100,200}/`。

## 整合驗證與採用範圍

採用於核心選項的改動包括帶緩衝的超車返回、同向匯流占用交接及三車輪替、有限視距讓行接近速度、行人預覽與臨近停等、雙側占用的機車鑽縫，以及自由流時間選路和指定號誌的排隊消散預估。C++ 持續負責縱向步進和原生居中占用。JS 負責情境設定、選路、橫向候選、可見性和部分放行決策，實際能否移動仍受原有安全限制。C++ 匯流輸入縮減後，16 路區的完整觀測及事件重播雜湊與基準一致。

緊湊換道、缺口預估讓速、有限視野的重試與越線後前向撤回具有條件式收益。主線全面等待、一般雙道預設使用 MOBIL、無預估的直接讓速，以及縮縫後以半速或缺口預估促進退出，分別依原道延誤、微小通行差異或旅次代價暫時跳過。已知盲支路維持進場前等待。本輪的採用判定以各節受檢合成條件為限。

目前原始碼的 218 項選定交通核心合成回歸通過，涵蓋原生步進、換道、跟車、匯流、路權、行穿線、機車、臨停及選路。相關主題各有逐案安全、效益或適用條件的原始報告與重跑方式。整合測試結果保存在 `.junction-env/results/traffic-core-audit/core-tests-rolling.tap`。
