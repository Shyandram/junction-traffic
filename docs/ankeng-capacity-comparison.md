# 國道 3 號安坑南向通行量模型比較

用 2025 年 4 月 14 日量測比較四組模型。四組皆採同一個 51 分鐘需求窗口（臺灣時間 07:44–08:34），從空路網起跑並扣除前四分鐘暖機。每組使用相同的入口車道、抵達時刻、車種、路徑與入口實測速度。配對依據為各站同一分鐘的有效觀測。`boundary_sha256` 驗證入口輸入一致，完整需求雜湊另外包含試驗施加的期望速度。 [高公局逐分鐘資料](https://data.gov.tw/dataset/37662) · [4 月 14 日來源、授權與原始節錄雜湊](../research/fixtures/ankeng-vd-holdout-20250414/sources.json)

本次交叉比較兩種匯流保護與兩種最低期望車速。單車保護一次只容許一輛佔用保護區，允許同向跟車的規則可讓同一入口的車輛保有原有車距同時進入，仍排除不同入口的競爭。8 m/s 沿用舊值，14 m/s（50.4 km/h）是本次敏感度試驗用值。14 m/s 適用整條指定路徑，各車仍受前車和運動學約束，進場初速保持原始資料。匯流區和隧道的個別期望車速尚無校正資料。臺灣的空拍研究發現，車道使用率會隨匝道流量改變，換道常集中在加速車道末端附近。 [交通部運輸研究所調查](https://www.iot.gov.tw/en/archive/tpjournal/-26347177)

4 月 14 日的官方庫存使用舊版 XML 欄位拼寫，資料讀取器直接辨認原始欄位。道路模型按當日庫存重新投影。隧道測站的庫存座標與 4 月 7 日相差約 128 公尺，兩日模擬的主線入口至隧道測站距離分別約為 1,394 公尺及 1,540 公尺。測站相同名稱及連結編號下的歷史座標差異尚待測繪資料釐清，因此模型間的比較皆使用 4 月 14 日的測站位置。 [4 月 14 日測站庫存](../research/fixtures/ankeng-vd-holdout-20250414/VD.xml) · [4 月 7 日測站庫存](../research/fixtures/ankeng-vd-holdout-20250407/VD.xml)

## 聯絡道接線修正

先前的聯絡道左車道和主線中心線在接入區交會。修正後在接點前 120 至 80 公尺，逐步將 OSM 路徑銜接至以南向主線為參考的右側座標。右車道保留最後 35 公尺的收束段，兩股最後接入同一輔助車道。接線位置、匯流保護、測站與旅次需求維持一致。新橫向線形是模型假設，匝道仍採固定高程。 [資料來源與圖資授權](../research/fixtures/ankeng-vd/field-map-source/README.md)

接點前 150 公尺內以 0.25 公尺間隔取樣，聯絡道中心線到主線的最小間距從 0.004 公尺增加到 3.34 公尺。每組 Junction 都以 0.1 秒間隔檢查 30,600 個畫面。`connector_footprints` 在接點周圍 50 公尺，比對兩條聯絡道與三條主線上同一步的有向車身矩形。檢查限定於模型的平面投影及輸出時間步，不代表測繪精度或連續時間的全面碰撞保證。

| Junction 條件 | 修正前有重疊的畫面 | 修正前重疊車輛對數 | 修正後有重疊的畫面及車輛對數 |
| --- | ---: | ---: | ---: |
| 單車保護，8 m/s | 27,158 | 3,762 | 0 |
| 單車保護，14 m/s | 27,630 | 3,832 | 0 |
| 同入口跟車，8 m/s | 26,755 | 3,971 | 0 |
| 同入口跟車，14 m/s | 26,953 | 4,101 | 0 |

## Junction 與 SUMO 外部基準

SUMO 1.28.0 讀入由 Junction 匯出的地圖和相同 3,855 筆帶速度及時刻的旅次請求。同一組入口期望車速分別用兩套引擎重跑。車道中心線轉為 SUMO 單車道連線，保留車輛的固定路徑。SUMO 使用 Krauss 跟車模型的預設參數、固定亂數種子 42、4.5 公尺車長及內建拉鍊式匯流，關閉壅塞移車，沒有用本日資料校正參數。每步 0.1 秒，七個車道觀測線對應至相同斷面的即時線圈，依車頭進入時間落入半開分鐘窗計數及計算車速。兩套引擎各自判斷可否安排車輛入場。輸入檔雜湊可核對輸出所用地圖和需求。 [SUMO 跟車模型](https://sumo.dlr.de/docs/Car-Following-Models.html) · [即時感應線圈](https://sumo.dlr.de/docs/Simulation/Output/Instantaneous_Induction_Loops_Detectors.html)

修正後四組 Junction 和兩組 SUMO 的平均誤差如下。兩站各有 47 個配對分鐘。實測匯流段平均 76.89 輛／分鐘、22.39 km/h，隧道平均 75.26 輛／分鐘、44.15 km/h。

| 模型 | 匯流段流量 MAE（輛／分鐘） | 隧道流量 MAE（輛／分鐘） | 匯流段車速 MAE（km/h） | 隧道車速 MAE（km/h） |
| --- | ---: | ---: | ---: | ---: |
| Junction 單車保護，8 m/s | 34.30 | 32.43 | 9.80 | 14.61 |
| Junction 單車保護，14 m/s | 33.49 | 31.89 | 15.95 | 9.24 |
| Junction 同入口跟車，8 m/s | 34.32 | 32.45 | 8.64 | 14.60 |
| Junction 同入口跟車，14 m/s | 33.49 | 31.89 | 15.77 | 9.28 |
| SUMO Krauss，8 m/s | 23.43 | 22.15 | 7.22 | 14.08 |
| SUMO Krauss，14 m/s | 22.02 | 20.30 | 10.31 | 8.39 |

修正接線後，四組 Junction 在兩站的流量誤差都維持原值。14 m/s 的 SUMO 隧道流量誤差由 20.64 降到 20.30 輛／分鐘。兩套同為 14 m/s 時，SUMO 的匯流段及隧道流量誤差比 Junction 單車保護分別少約 34% 和 36%。隧道平均流量為 Junction 43.36、SUMO 55.34、實測 75.26 輛／分鐘，各自低估約 42% 和 26%。8 m/s 的 SUMO 有最低匯流段車速誤差，14 m/s 的 SUMO 有最低隧道車速誤差。這次只涵蓋一天、一個地點及固定路徑下的行為，實地模型驗收還需要多日重現流量、速度、壅塞和排隊。 [FHWA 微觀模擬校正指引](https://ops.fhwa.dot.gov/publications/fhwahop18036/chapter5.htm)

## 限制定位

- 固定車道分配限制了可達流量。整段 51 分鐘，隧道車道 0 和 1 的量測分別為 1,343 及 1,284 輛，模擬最多只有 844 及 686 筆新旅次可以走到這兩條車道。兩條車道合計觀測值比新旅次上限多 1,097 輛。初始在途車、換道及站點量測對應需一併查核。調整跟車或期望車速無法消除這個固定路徑上限。 [車道分配研究設計](ankeng-lane-distribution-design.md)
- SUMO 對兩種期望速度皆報告零移車及零碰撞。14 m/s 組記錄一次緊急煞車。事件計數依 SUMO 網路模型的判定。SUMO 轉換在隧道上游內側車道發現兩個局部急轉角，這段主線的線形需另行檢查。

## 離線重跑

可另以相同需求單獨比較採用前車煞車距離的 Junction 跟車模式。 [SUMO Krauss 跟車差異與實作](ankeng-moving-leader.md)

```powershell
node research/ankeng-vd-cli.mjs --compare-capacity
node research/ankeng-vd-cli.mjs --compare-capacity --export-holdout .\ankeng-capacity --variant approach-following-14
node research/corridor-cli.mjs .\ankeng-capacity\manifest.json | node research/view-scene.mjs --tick 3600 --view oblique | Set-Content -Encoding utf8 .\ankeng-capacity.svg
```

安裝 SUMO 1.28.0 並讓 `sumo` 及 `netconvert` 可透過 PATH 或 `SUMO_HOME` 找到後，可使用 Python 3 重跑外部基準。下列指令使用 14 m/s。將兩個目錄名稱和 `--variant` 改為 `exclusive-8` 可重跑 8 m/s。 [SUMO 下載](https://sumo.dlr.de/docs/Downloads.php)

```powershell
node research/ankeng-vd-cli.mjs --compare-capacity --export-holdout .\ankeng-scene-14 --variant exclusive-14
python research/ankeng-sumo.py .\ankeng-scene-14 .\ankeng-sumo-14
node research/ankeng-vd-cli.mjs --score-sumo .\ankeng-sumo-14\report.json
```

JSON 報告含共用樣本的兩站誤差、每組的入口排隊與道路存量、分三處的停等總量和通過車頭時距，以及固定車道分配可供應的車流上限。`fixed_route_supply` 累加完整窗口（含暖機）的觀測通過量及指定到各隧道車道的入口旅次數；在空路網和固定車道假設下，後者是可通過同一車道的上限。實際通過量高於上限時，初始在途車輛、換道或量測對應的差異必須納入檢查。
