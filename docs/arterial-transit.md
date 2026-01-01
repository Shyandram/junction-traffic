# 多車道幹道的公車專用道與停靠

臺中市交通局的研處意見將月台上的一次上下客服務，與公車離開月台後在路口停止線等候分開。此案例用同一核心重現這兩段狀態，再比較月台設在停止線前何處，以及公車是在專用道還是與汽機車同道行駛。 [臺中市交通局研處意見](https://youth.taichung.gov.tw/DraftResolution/Detail/ee051180-a952-4ac3-88e6-5438cdc81e62)

## 場景與可觀測狀態

- 以 `allowed_types` 給車道設定車種權限，`["bus"]` 為公車專用道。公車沿用核心的車距、號誌、路權和天候限制。單節公車長 12 公尺、寬 2.5 公尺、高 3.2 公尺，加減速採合成參數。
- 在 `map.transit_stops` 加入 `{ "id": "platform", "lane_id": "bus-in", "center_s_m": 128, "dwell_ticks": 140 }`。`center_s_m` 是公車停妥時的車身中心里程。車身前後端須落在同一條有足夠寬度的公車可行車道。
- 公車需求用 `transit_stop_ids` 依行駛方向列站，可指定 `route_lane_ids` 固定經過的車道。待服務站點尚未清空時，臨時封路按原路線等待。同步邊界的最後一站須在出口切面之前保留空間。過站、倒序或站位不在路徑內會在受理時被拒絕。
- `transit_stop_arrive` 在車身停妥時發出，並列出 `ready_tick`。整段停站時間內，車身繼續占用該車道。服務結束後，號誌、前車或同步速度限制均可延後離站。`transit_stop_depart` 記錄首次實際前進的步。Studio 顯示 `dwelling` 和 `ready`。故障和物理接管會發出 `transit_service_interrupted`，列出尚未離站的站點。

## 由 OSM 匯入

選址可匯入獨立繪製的 `highway=busway`，依原始行向保留公車專用權。一般道路有明確 `bus` 或 `psv` 權限時也可建立公車通路。正式斷面資料可在 `--cross-sections` 指定個別車道的公車權限。畫在普通道路裡但另無斷面資料的專用車道、特殊車例外、班次、實際站位及專用號誌仍需補錄。站位里程可用匯出套件的 `map.json` 編輯。 [OSM 獨立公車道路標註](https://wiki.openstreetmap.org/wiki/Tag%3Ahighway%3Dbusway)

## 合成幹道的 20 分鐘對照

535 公尺單向幹道含兩個號誌路口、兩條一般車道、一條混合道與一條隔開的專用道。三組用相同的汽機車需求、16 班公車、每車兩站、每站 14 秒服務和 70 秒號誌週期。混行組的專用道保留在圖上，公車改走慢側混合道。兩個專用道組只改站位，使公車車頭停在停止線前 14 公尺或對齊停止線。兩組一般車流的車道配置和號誌相同。

| 同需求條件 | 公車旅行時間中位數 | 混合道汽機車旅行時間中位數 | 混合道入口待入峰值 |
| --- | ---: | ---: | ---: |
| 混行，月台在停止線前 | 227.1 秒 | 218.8 秒 | 15 輛 |
| 專用道，月台在停止線前 | 123.1 秒 | 106.2 秒 | 0 輛 |
| 專用道，車頭對齊停止線 | 119.1 秒 | 106.2 秒 | 0 輛 |

旅行時間從請求入場量到旅次完成，百分位採最近名次。等候峰值統計混合道上游尚未入場的需求，場內另有停等統計。三組均完成 376 趟，各有 32 次到站和離站，未檢出逐幀平面車身重疊。同班次配對後，專用道組相對混行組的旅行時間差中位數是 **−123 秒**。只移動專用道站位時，16 班中 4 班縮短、11 班相同、1 班延長，配對差中位數為 **0 秒**。

此對照量的是合成控制下的機制。臺灣大道實地驗收仍需同一時段的斷面、班距、乘車服務時間、專用號誌和混合車流需求。雙節公車及乘客上下車人數尚無這組模型的實測校正。 [完整配對結果](../.verification/arterial-transit-v1/report.json)

```powershell
node research/corridor-transit-demo.mjs
node research/corridor-transit-demo.mjs --case dedicated-offset --export .\transit-demo
node research/corridor-cli.mjs .\transit-demo\manifest.json
```

## 臺灣大道 300 路忠明國小至科博館

以臺中市交通局站牌位置與 300 路時刻表範例，建立忠明國小與科博館兩站之間的雙向場景。班表與站牌檔的站序編號不同。程式按路線、行向、站名與核定班表欄配對，再確認兩份資料的行駛順序一致。首站時間落在 08:00 至 09:00 的班次，東行有 6 班，西行有 7 班。比較對象為兩站的公布預估時刻差。 [臺中市站牌資料](https://data.gov.tw/en/datasets/81555) · [臺中市時刻表範例](https://data.gov.tw/en/datasets/83747)

以本機 OSM 快車道雙向路線的中點構成道路參考軸，保留四個方向別號誌來源節點。交通部藍線報告記錄忠明南路兩側的車道數差異。依報告斷面，在樣本西側建出每方向 3 快車道、1 公車道及 2 混合道，東側建出 2 快車道、1 公車道及 2 混合道。模型公車道寬設為報告的 3.35 公尺。轉接幾何按模型補建，路面使用平面高程。 [交通部藍線綜合規劃報告第 8-7 至 8-11 頁](https://www.motc.gov.tw/ch/app/data/doc?aplistdn=&detailNo=1285124664082829312&id=2714&module=information&preview=&serno=c8bd1073-1d57-453b-a446-61217078f1cb&type=s) · [來源與雜湊](../research/fixtures/place-taichung-route300/sources.json)

四個市府站牌點投影到公車道中心線，相距約 1.9 至 2.2 公尺。市府點位與最近同名 OSM 月台標記相距 24.1 至 39.4 公尺，可能反映標記位置與站台參考點差異。這次用市府點位決定縱向停靠里程，現地車頭停止位置有待測量。選址篩選範圍的完整 OSM 快照未標獨立公車道路。專用道車種權限和寬度來自斷面補建。 [四個站位及診斷](../.verification/taichung-route300-v1/report.json)

### 同班表的號誌對照

三組使用相同的 13 班公車、96 輛合成汽機車、每站 14 秒停站時間及同一場景。班表首站預估時間減 20 秒作為進場請求，量測由第一站停妥到第二站停妥的間隔，因此比較包含第一站服務。常綠組、假設 80 秒週期組與該週期整體平移 40 秒組，均完成全部 109 趟。32 個車道區段的逐幀審計未檢出車輛平面外框重疊。

| 行向及配對班次 | 市府時刻表範例 | 常綠 | 假設週期 | 同週期平移 40 秒 |
| --- | ---: | ---: | ---: | ---: |
| 忠明國小 → 科博館，6 班 | 80 秒 | 59.4 秒 | 94.0–134.0 秒 | 94.0–134.0 秒 |
| 科博館 → 忠明國小，7 班 | 96 秒 | 58.8 秒 | 58.8 秒 | 94.4 秒 |

西行模擬差距從比時刻表快 37.2 秒變成快 1.6 秒，東行兩組週期仍比時刻表慢 14 至 54 秒。市府資料是預估時刻的範例，號誌兩組是敏感度測試。現地驗收需同一服務日期的區間到站紀錄、號誌時相、轉向車流、路口幾何及實際停靠時間。 [完整逐班對照](../.verification/taichung-route300-v1/report.json)

```powershell
node research/taichung-route300.mjs
node research/taichung-route300.mjs --case timed --export .\taichung-route300
node research/corridor-cli.mjs .\taichung-route300\manifest.json
```

可用 `--selection` 傳入同一座標或含座標的 Google 地圖圖釘。兩種輸入匯出的場景套件內容一致。

### 忠明南路東向快車道縮減試驗

在同一個 300 路場景加四輛東向小客車，從上游第三快車道進入，目的地固定為下游第二快車道。市府過去曾公布臺灣大道八處快車道匯出慢車道管制，政策涉及公車專用道及分隔島。本試驗的車輛留在同一快車道群。現有斷面資料及 OSM 軸線沒有逐道標線樁號，試驗把允許換道區設在模型停止線前 107 至 23 公尺，臨時標線組在前 25 秒禁止轉移。位置、時段和四輛探針皆為試驗設定。 [交通部藍線斷面資料](https://www.motc.gov.tw/ch/app/data/doc?aplistdn=&detailNo=1285124664082829312&id=2714&module=information&preview=&serno=c8bd1073-1d57-453b-a446-61217078f1cb&type=s) · [臺中市歷史快慢車道管制公告](https://www.taichung.gov.tw/8868/8872/9962/963251)

| 相同需求和 80 秒假設號誌 | 停止線前完成換道 | 沿第三快車道在路口匯流 | 完成旅次 |
| --- | ---: | ---: | ---: |
| 路口接線 | 0 | 4 | 113 |
| 上游開放換道 | 4 | 0 | 113 |
| 上游臨時禁止換道 | 3 | 1 | 113 |

新增車流暴露出兩條連接線共用接收車道時的重疊。同一對車曾在路口接線與出口重疊 17 幀。場景現已宣告這兩條接線互斥，即使同時綠燈也要錯開進入。修正後三組的 38,400 個步進均未發現車身重疊，含探針車的步間掃掠各查核 2,024 段，也沒有檢出重疊或判定不明。三組四輛探針的越線時刻一致，13 班公車的停站對照一致。這組需求稀疏，尚無法量化尖峰容量效益或現地換道頻率。 [重疊的成對試驗](../.verification/taichung-route300-lane-drop-v1/merge-conflict.json) · [座標、圖釘及標準 CLI 重播摘要](../.verification/taichung-route300-lane-drop-v1/replay.json)

```powershell
node research/taichung-route300.mjs --case timed --merge-case junction
node research/taichung-route300.mjs --case timed --merge-case early
node research/taichung-route300.mjs --case timed --merge-case temporary-marking --export .\route300-lane-drop
node research/corridor-cli.mjs .\route300-lane-drop\manifest.json
```

## 臺灣大道二段與英才路轉向車流

臺中市交通局 C01 路口調查圖 1.1-2 記錄了 2024 年 6 月 25 日晴天的兩個尖峰小時。早峰 07:45–08:45 共 **5,957 PCU**，晚峰 17:30–18:30 共 **5,827 PCU**。轉錄保留 22 組非零動線，每個入口和出口的合計均與調查圖核對。A 和 C 分別是臺灣大道東側和西側，快、慢車道分開計數。D 和 B 分別是英才路北側和南側。 [臺中市交通局西區交通調查](https://www.traffic.taichung.gov.tw/form/index.asp?Parser=3,8,485,358,383,484,,291,,,4,,,,,t,0) · [轉錄矩陣](../research/fixtures/place-taichung-yingcai/turn-counts.json) · [來源與雜湊](../research/fixtures/place-taichung-yingcai/sources.json)

場景依 2026 年 OSM 路線及路口節點定向。臺灣大道每個快、慢車道群各建兩道，英才路北側每方向一道、南側每方向兩道，共 22 條進出路口的車道、27 條路口連接線。直行在相同車道群的可用路徑輪流分派，轉向與快慢車道轉接則指定相應的內側或外側車道。車道寬 3.3 公尺、每段長 70 公尺，停止線、車道箭頭對應、轉向曲線及平面高程是模型假設。公車專用道、停靠、行人相位及路口外的回堵傳遞尚未納入 C01 場景。 [OSM 道路快照](../research/fixtures/place-taichung-yingcai/osm-approaches.json) · [300 路雙向停靠場景](#臺灣大道-300-路忠明國小至科博館)

調查量是路口的**已通過當量**。試驗將每 1 PCU 轉為 1 輛代表性小客車，按動線均勻排入一小時的上游請求。由空場起跑，一小時後停止新增需求，續跑 10 分鐘。比較的是模型服務這份調查量的能力。資料沒有個別到車時間及汽機車組成，模擬車數只能用來對照當量負載。報告用車頭越過模型停止線的事件計數，逐動線、入口和出口列出原始 PCU、尖峰內通過及尖峰後通過。入口候車、網內車輛和完成旅次另行計數。

### 同需求的號誌對照

三組週期均為 180 秒，每個階段含 3 秒黃燈與 3 秒全紅。各組共用車道、放行間距模型和需求時間。

- `arterial-first` 依序放行 A、C、D、B，綠燈分別為 48、48、30、30 秒。
- `volume-weighted` 維持同一順序，按該時段四個方向的 PCU 比例分配 156 秒的總綠燈。
- `parallel-through` 先讓臺灣大道雙向快、慢車道各自直行 54 秒，再讓 A、C 各自全動線放行 18 秒。英才路仍各有 30 秒。僅在八條雙向直行線互無模型衝突時才允許執行這個方案。

| 尖峰 | 號誌方案 | 小時內通過 | 其中英才路來車 | 續跑 10 分鐘內通過 | 結束尚未越線 |
| --- | --- | ---: | ---: | ---: | ---: |
| 早峰 5,957 PCU | 幹道優先 | 1,379 | 175 | 249 | 4,329 |
| 早峰 5,957 PCU | 流量配時 | 1,544 | 133 | 274 | 4,139 |
| 早峰 5,957 PCU | 雙向直行先放 | 1,469 | 175 | 225 | 4,263 |
| 晚峰 5,827 PCU | 幹道優先 | 1,378 | 177 | 228 | 4,221 |
| 晚峰 5,827 PCU | 流量配時 | 1,469 | 158 | 260 | 4,098 |
| 晚峰 5,827 PCU | 雙向直行先放 | 1,387 | 177 | 244 | 4,196 |

流量配時兩時段的總通過量最高，但相對幹道優先，英才路少通過 42 輛和 19 輛。雙向直行先放使總量分別增加 90 輛和 9 輛，英才路維持原通過量。六組均只服務約 **23%–26%** 的同時段調查量。每個時間窗均有一組低流量動線在壅塞下未獲放行，獨立低需求測試的 22 組動線皆通過並完成。 [逐動線結果、入口候車與雜湊](../.verification/taichung-traffic-v1/turn-report.json)

六組共有 252,000 個模擬步。逐步的跨車道和跨連接線車身外框、及相鄰步間涉及路口連接線的車身掃掠，均無重疊或掃掠結果不確定。道路連接線的路權與接收空間採保守設定。現地容量仍須用同日車道箭頭、實際放行時序、飽和車頭時距和車種占比校正。這些結果不足以判定現場應採哪一組配時。

```powershell
node research/yingcai-turn-demand.mjs
node research/yingcai-turn-demand.mjs --period am --plan parallel-through --export .\yingcai-am
node research/corridor-cli.mjs .\yingcai-am\manifest.json
```

同一場址可用 `--selection '24.1531015,120.6668511'` 或含同一座標的 Google 圖釘。兩種方式匯出的四個檔案逐位元一致，標準 CLI 重播的 42,001 幀雜湊一致，越線事件數也與試驗報告相符。套件使用隨附的 OSM 快照與調查轉錄，重跑時無須連網。 [重播驗證](../.verification/taichung-traffic-v1/turn-replay.json)

### 保留出口空間的車隊放行

`--discharge protected` 只在符合幾何及路權條件的 11 條直行連接線啟用 `allow_concurrent_followers`。後車仍遵守跟車間距，並在下游能容納其車身及已進場車輛的剩餘承諾時越線。互斥行向等整隊車尾清空才可進入。原本逐輛清空的設定為 `--discharge serial`。兩組的車道、需求、號誌與車種相同。 [地圖與放行契約](scenario-step-v0.md#車道封閉與保護號誌)

| 尖峰 | 號誌方案 | 逐輛放行 | 車隊放行 | 車隊放行的英才路來車 |
| --- | --- | ---: | ---: | ---: |
| 早峰 | 幹道優先 | 1,379 | 1,987 | 300 |
| 早峰 | 流量配時 | 1,544 | 2,197 | 236 |
| 早峰 | 雙向直行先放 | 1,469 | 2,058 | 299 |
| 晚峰 | 幹道優先 | 1,378 | 1,891 | 298 |
| 晚峰 | 流量配時 | 1,469 | 2,072 | 257 |
| 晚峰 | 雙向直行先放 | 1,387 | 1,905 | 293 |

表列尖峰時段的越線車數。相同號誌下提高約 37%–44%，每組的 22 組轉向均在尖峰小時內有車通過。早晚峰最高各為調查量的 36.9% 與 35.6%。六組的逐步跨道外框及涉及路口連接線的步間掃掠均未檢出重疊。短出口、公車車身、臨停占用、出口封閉、交叉綠燈與確定性重播另有測試。容量差距仍需比對現地飽和車頭時距、車種比例及實際號誌。 [成對結果](../.verification/taichung-queue-discharge-v1/comparison.json) · [逐輛明細](../.verification/taichung-queue-discharge-v1/serial.json) · [車隊放行明細](../.verification/taichung-queue-discharge-v1/protected.json)

```powershell
node research/yingcai-turn-demand.mjs --discharge serial
node research/yingcai-turn-demand.mjs --discharge protected
node research/yingcai-turn-demand.mjs --period am --plan volume-weighted --discharge protected --export .\yingcai-am-protected
node research/corridor-cli.mjs .\yingcai-am-protected\manifest.json
```

早峰流量配時的車隊放行案例以座標與 Google 圖釘各重播一次。四個場景檔案和 42,001 幀重播逐位元相同，越線事件雜湊與試跑報告一致。 [重播驗證](../.verification/taichung-queue-discharge-v1/replay.json)

### SUMO 外部基準

SUMO 1.28.0 使用相同的 22 條車道、27 條連接線、逐車指定路徑和出發時點。每條車道匯成單車道邊，保留停止線端點、車道寬、速度上限及連接線折點。由 `netconvert` 回讀並核對車道、連接線和號誌索引。SUMO 使用相同的 0.1 秒步長、綠黃紅時序、小客車尺寸、最小靜止間距及加減速度。Krauss 跟車採 1 秒 `tau` 與零隨機減速。綠燈使用 `g`，按 SUMO 原生路權與衝突判斷讓行。黃燈行為、車輛插入、跟車與路口清空則依各引擎規則執行。 [SUMO PlainXML](https://sumo.dlr.de/docs/Networks/PlainXML.html) · [SUMO 路口模型](https://sumo.dlr.de/docs/Simulation/Intersections.html)

SUMO 計算車輛離開進口邊的 `exitTimes`，Junction 計算車頭越過停止線的 `signal_pass`。兩者均使用 3,600 秒尖峰窗口及 600 秒續跑期。完成、仍在場及未入場車輛另行核對。SUMO 停用超時移除與傳送，並啟用路口碰撞檢測。兩引擎的碰撞統計方法各有適用範圍。 [SUMO 車輛路徑輸出](https://sumo.dlr.de/docs/Simulation/Output/VehRoutes.html)

| 尖峰 | 號誌方案 | Junction 逐輛 | Junction 車隊 | SUMO |
| --- | --- | ---: | ---: | ---: |
| 早峰 5,957 PCU | 幹道優先 | 1,379 | 1,987 | 3,883 |
| 早峰 5,957 PCU | 流量配時 | 1,544 | 2,197 | 4,069 |
| 早峰 5,957 PCU | 雙向直行先放 | 1,469 | 2,058 | 3,466 |
| 晚峰 5,827 PCU | 幹道優先 | 1,378 | 1,891 | 3,692 |
| 晚峰 5,827 PCU | 流量配時 | 1,469 | 2,072 | 3,821 |
| 晚峰 5,827 PCU | 雙向直行先放 | 1,387 | 1,905 | 2,747 |

SUMO 六組的越線量均高於 Junction。流量配時在兩個引擎效率最高，SUMO 達調查量的 68.3% 和 65.6%，Junction 車隊放行為 36.9% 和 35.6%。這組比較保留相同的 PCU 代理、假設路口與號誌，因此差距可作為引擎行為的研究基準。實地道路容量仍待同日車種、實際放行時序和飽和車頭時距驗證。 [成對比較和 22 組逐動線明細](../.verification/yingcai-sumo-paired-v1/comparison.json)

早峰流量配時中，SUMO 的 4,069 次越線有 4,005 次落於名目綠燈、52 次落於黃燈、12 次距燈色切換不超過一個步長。只計穩定綠燈仍比 Junction 車隊放行多 1,808 次。相同時段結束時，Junction 車隊組有 3,639 輛未入場，SUMO 有 1,776 輛。可先以固定幾何與路權，分別比對綠燈車頭時距、越線後清空時間和入口發車策略。 [燈色及入口等候差距](../.verification/yingcai-sumo-paired-v1/reproducibility.json)

使用 SUMO 1.28.0，讓 `sumo` 與 `netconvert` 可透過 PATH 或 `SUMO_HOME` 找到，也可分別傳入 `--sumo` 和 `--netconvert` 的執行檔路徑。

```powershell
node research/yingcai-turn-demand.mjs --discharge serial | Set-Content -Encoding utf8 .\yingcai-serial.json
node research/yingcai-turn-demand.mjs --discharge protected | Set-Content -Encoding utf8 .\yingcai-protected.json
node research/yingcai-sumo.mjs --out .\yingcai-sumo --junction-serial .\yingcai-serial.json --junction-protected .\yingcai-protected.json
```

`--period am` 或 `--plan volume-weighted` 可挑選子集。輸出資料夾保存 SUMO 版本、原始輸入、編譯後路網、越線與車輛生命週期記錄、碰撞記錄及比較結果。六組重跑的輸入與標準車輛路徑記錄均有相同雜湊，SUMO 路口碰撞檢測均為零，退出時統計無傳送或失聯車輛。 [重跑核對](../.verification/yingcai-sumo-paired-v1/reproducibility.json)

### 綠燈放行與入口排隊

C01 固定使用流量配時，保留早晚峰的逐車 ID、請求時刻、車種、路線與幾何。跟車組啟用既有的 `leader-braking-v1`，固定預留 1 秒，依移動前車的速度與煞停距離估計可行車速。出口占用只計一次的候選組，對 11 條保護直行線使用 `credit_committed_exit_occupancy`。這兩項可分開啟用。兩個入場組沿用跟車組，讓車輛以 11.11 m/s 請求入場，仍由核心限制實際速度。其中一組對曾等候的車另啟用 `adaptive-queued-v1`，可單獨觀察排隊後的滾動入場。速度請求屬敏感度輸入。 [跟車模型](ankeng-moving-leader.md) · [出口與保護號誌](scenario-step-v0.md#車道封閉與保護號誌)

綠燈越線間距取同車道上相鄰兩車，兩者須落於同一段不中斷的綠燈，並避開燈色切換前後一個模擬步。Junction 沿用 `signal_pass`，SUMO 沿用進口邊的 `exitTimes`。這個分布涵蓋整個小時的合格車對，閒時無車和不同動線的等待會影響結果。原始調查只有總 PCU，因此尚無法用這個分布對現地飽和放行時距作驗收。

| 固定流量配時 | 早峰越線 | 晚峰越線 | 同一綠燈內越線間距 P90（早／晚） |
| --- | ---: | ---: | ---: |
| Junction 車隊放行基準 | 2,197 | 2,072 | 8.5／8.6 秒 |
| 只換 1 秒移動前車跟車 | 2,402 | 2,200 | 8.0／8.1 秒 |
| 只將出口占用計一次 | 2,048 | 1,821 | 5.1／6.1 秒 |
| 跟車與出口占用修正並用 | 2,097 | 1,937 | 5.1／6.1 秒 |
| 跟車加滾動速度請求 | 2,394 | 2,201 | 8.0／8.1 秒 |
| 上組加自適應排隊入場 | 2,394 | 2,201 | 8.0／8.1 秒 |
| SUMO 1.28.0 | 4,069 | 3,821 | 2.3／2.3 秒 |

只換跟車規則的組別比 Junction 基準多通過 205 和 128 輛，尖峰結束時的入口未入場量分別少 203 和 127 輛。採用滾動速度請求後，自適應排隊入場對兩時段的總越線量無可見增益。出口占用只計一次可讓單一保護動線在空出口時提早放行，但 C01 兩時段總通過量都下降。例如晚峰 `c-slow>b` 從 100 輛降至 28 輛。應保留總量和動線一起檢查，P90 下降可與通過量下降同時出現。 [成對摘要與間距分布](../.verification/yingcai-green-discharge-v1/comparison.json) · [早峰](../.verification/yingcai-green-discharge-v1/am.json) · [晚峰](../.verification/yingcai-green-discharge-v1/pm.json)

12 組 Junction 試驗均通過需求守恆。逐幀外框審計納入同一道路區段，路口內另做步間掃掠，均未檢出重疊。早峰跟車組由座標與 Google 圖釘生成相同四個場景檔，標準 CLI 的 42,001 幀雜湊一致。出口占用修正保留為選用規則。 [早峰跟車重播驗證](../.verification/yingcai-green-discharge-v1/replay.json)

```powershell
node research/yingcai-green-discharge.mjs --sumo-dir .\yingcai-sumo
node research/yingcai-green-discharge.mjs --period am --profile following --export .\yingcai-am-following
node research/corridor-cli.mjs .\yingcai-am-following\manifest.json
```

### 依路徑幾何判定路口清空

在既有 1 秒跟車組上切換 `geometric_movement_clearance`。當對側已越線的每輛車均超過最後可能相交的位置，下一股車流可依其號誌通行。共同接收車道、非終端出口、兩條路徑在下游再次接近，以及物理接管車輛的保護皆維持。英才路口的 412 個有向衝突關係中有 300 個符合提早清空條件。合成試驗包含多輛車同時在連接段、共用出口、下游回折及失能車移除。 [場景契約](scenario-step-v0.md#車道封閉與保護號誌) · [核心測試](../research/corridor-queue-discharge.test.mjs)

保留原逐車排程及三種配時，早、晚峰各逐一配對。

| 號誌方案 | 早峰整段 | 早峰幾何 | 晚峰整段 | 晚峰幾何 |
| --- | ---: | ---: | ---: | ---: |
| 幹道優先 | 2,181 | 2,755 | 2,073 | 2,679 |
| 流量配時 | 2,402 | 3,008 | 2,200 | 2,864 |
| 雙向直行先放 | 2,150 | 2,560 | 1,952 | 2,237 |

六組的一小時通過量增加 14.6%–30.2%，英才路來車各增加 60–77 輛，22 組調查動線每組均有車通過。流量配時的綠燈相鄰越線間距 P90 由 8.0／8.1 秒降為 4.3／4.2 秒，SUMO 在這組為 2.3／2.3 秒。最好的早、晚峰結果仍分別只達市府調查量的 50.5% 與 49.2%。幾何和控制為模型估算，容量仍需以同日號誌、車種、停止線及放行車頭時距校正。 [六組摘要與英才路各側結果](../.verification/yingcai-movement-clearance-v1/comparison.json)

十二組均核對一小時內越線、續跑越線、未通過及最終車輛生命週期。相同與不同道路區段的逐幀外框和涉及連接線的步間掃掠均未檢出重疊。 [早峰離線重播核對](../.verification/yingcai-movement-clearance-v1/replay.json)

```powershell
node research/yingcai-green-discharge.mjs --plan volume-weighted --profile following
node research/yingcai-green-discharge.mjs --plan volume-weighted --profile geometric-clearance --sumo-dir .\yingcai-sumo
node research/yingcai-green-discharge.mjs --period am --profile geometric-clearance --export .\yingcai-am-clearance
node research/corridor-cli.mjs .\yingcai-am-clearance\manifest.json
```

### 汽機車混合需求與 PCU 守恆

英才路 C01 的 2024 年公開轉向圖只列 PCU。中科管理局的 2025 年 11 月 3 日平日監測表另列臺灣大道台12-1、台12-2 的全天雙向分類數量及換算係數。兩站的數值分別用作敏感度情境。這些比例代表測站當天的道路斷面。 [C01 市府原始調查目錄](https://www.traffic.taichung.gov.tw/form/index.asp?Parser=3,8,485,358,383,484,,291,,,4,,,,,t,0) · [中科環境監測表](https://www.ctsp.gov.tw/files/839ef9a9-1a15-4f06-a574-2534515aca42.pdf) · [離線轉錄與換算係數](../research/fixtures/place-taichung-yingcai/corridor-class-counts.json)

混合組只模擬小客車與機車。小客車用 1 PCU，機車用 0.5 PCU，比例分母只含原表的小型車與機車。台12-1 的東向、西向比例約為 44.0%、48.8%，台12-2 則為 47.2%、44.8%。在臺灣大道各行向保留整個進口的 PCU 和快慢車道分流。每次以同一路線的兩輛機車替換一輛小客車，依各路線的可用 PCU 比例及最大餘數分派；同一路線的請求時間在原插槽附近對稱拆分。每一轉向及每一進出車道配對都保留整數 PCU。車輛以車種尺寸、跟車間距和加減速在車道中心行駛。 [配置與守恆測試](../research/yingcai-mixed-traffic.test.mjs)

快車道依 OSM 的 `motorcycle=no` 限制，慢車道與英才路按快照允許進出。只有臺灣大道進口套用機車比例。英才路進口維持小客車基準，以隔離臺灣大道的車種變化。場景未推定逐轉向的實測車種比例，也未納入本案例的機車並排、鑽縫或大型車。兩組混合需求的配置、通過及剩餘車輛，分別以實際代理車數和 PCU 報告。

| 同一流量配時 | 需求 PCU | 需求輛數 | 尖峰越線輛數 | 尖峰越線 PCU |
| --- | ---: | ---: | ---: | ---: |
| 早峰，全小客車 | 5,957 | 5,957 | 3,008 | 3,008 |
| 早峰，台12-1 比例 | 5,957 | 7,245 | 3,285 | 2,697 |
| 早峰，台12-2 比例 | 5,957 | 7,228 | 3,250 | 2,680.5 |
| 晚峰，全小客車 | 5,827 | 5,827 | 2,864 | 2,864 |
| 晚峰，台12-1 比例 | 5,827 | 7,015 | 3,126 | 2,601.5 |
| 晚峰，台12-2 比例 | 5,827 | 7,016 | 3,054 | 2,543.5 |

兩站比例都使越線輛數增加 6.6%–9.2%，越線 PCU 下降 9.2%–11.2%。這是固定當量需求下、僅沿車道中心行駛的模擬結果。英才路進口在各自尖峰維持 307 和 344 PCU。六組的車輛與 PCU 帳均守恆，逐幀外框和接線步間掃掠均無檢出重疊。 [成對結果與分類明細](../.verification/yingcai-mixed-traffic-v1/comparison.json)

台12-1 早峰由座標及同一 Google 地圖圖釘產生相同場景檔，兩組標準 CLI 的 42,001 幀雜湊一致。重播核對 2,109 台小客車、1,176 台機車在尖峰越線，合計 2,697 PCU。 [離線重播驗證](../.verification/yingcai-mixed-traffic-v1/replay.json)

```powershell
node research/yingcai-mixed-traffic.mjs
node research/yingcai-mixed-traffic.mjs --period am --station tai12-1 --export .\yingcai-am-mixed
node research/corridor-cli.mjs .\yingcai-am-mixed\manifest.json
```

### 相同汽機車需求的 SUMO 對照

SUMO 1.28.0 直接使用上述六組場景的車輛 ID 對應、車種、發車請求時刻、固定路線與配時。小客車及機車各自沿用 Junction 的車長、車寬、靜止間距及一般加減速度；SUMO 使用確定性的 Krauss 跟車和 1 秒 `tau`。車種對應 `passenger` 與 `motorcycle`。每條進出車道及路口內部連接線的權限均從編譯結果回讀核對。兩組均以沿車道中心行駛比較，號誌行為、跟車方程、入口插入及路口路權各自依引擎實作。 [SUMO 車種權限](https://sumo.dlr.de/docs/Simulation/VehiclePermissions.html) · [SUMO 車輛類型參數](https://sumo.dlr.de/docs/Definition_of_Vehicles%2C_Vehicle_Types%2C_and_Routes.html)

配對前核對場景 ID、PCU、車種數、逐轉向需求、需求雜湊與配時。SUMO 車種從路線記錄逐車核對。兩個引擎使用同一套整數半 PCU 記帳，逐車核對入場、越線、完成；未入場及仍在場的輛數與 PCU 另列。SUMO 關閉傳送及遲到移除，保留原始車輛路線和碰撞輸出。 [SUMO 路線與越線時間](https://sumo.dlr.de/docs/Simulation/Output/VehRoutes.html)

| 同一流量配時 | Junction 越線輛數 | Junction 越線 PCU | SUMO 越線輛數 | SUMO 越線 PCU |
| --- | ---: | ---: | ---: | ---: |
| 早峰，全小客車 | 3,008 | 3,008 | 4,069 | 4,069 |
| 早峰，台12-1 比例 | 3,285 | 2,697 | 4,946 | 3,922 |
| 早峰，台12-2 比例 | 3,250 | 2,680.5 | 4,859 | 3,848 |
| 晚峰，全小客車 | 2,864 | 2,864 | 3,821 | 3,821 |
| 晚峰，台12-1 比例 | 3,126 | 2,601.5 | 4,441 | 3,496 |
| 晚峰，台12-2 比例 | 3,054 | 2,543.5 | 4,437 | 3,497 |

四組混合需求相對各自的全小客車組，在兩個引擎都增加越線輛數。越線 PCU 在 Junction 下降 9.2%–11.2%，在 SUMO 下降 3.6%–8.5%。六組車輛及 PCU 均守恆，台12-1 早峰由兩引擎獨立重跑後的配對結果一致。兩個混合比例取自 2025 年臺灣大道其他斷面的全天車種計數。英才路口 2024 年尖峰的車種組成、放行間距與號誌仍需現地校正。 [完整配對](../.verification/yingcai-mixed-sumo-v1/comparison.json) · [重跑與守恆摘要](../.verification/yingcai-mixed-sumo-v1/verification.json)

```powershell
node research/yingcai-mixed-sumo.mjs --out .\yingcai-mixed-sumo
node research/yingcai-mixed-sumo.mjs --period am --station tai12-1 --out .\yingcai-mixed-am
```

本機需能找到 SUMO 1.28.0 與 `netconvert`，可設定 `SUMO_HOME` 或傳入 `--sumo`、`--netconvert`。`--junction-dir` 可載入 `yingcai-mixed-traffic.mjs` 分別輸出的 `am.json` 和 `pm.json`，仍會逐組驗證配對條件。
