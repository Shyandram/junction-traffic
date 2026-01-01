# 從 SUMO Striping 改進 Junction 行人穿越

SUMO Striping 把可通行寬度切成窄帶，沿行進方向由前到後更新行人。行人依各帶的前方空間和方向選擇移動位置，遇到對向行人時偏向右側，側移途中可能同時占用兩帶。這個模型也處理人行道連接區、車輛障礙與行人堵塞。 [SUMO 1.28.0 原始碼](https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/transportables/MSPModel_Striping.cpp) · [Erdmann 行人模型論文](https://elib.dlr.de/100554/1/sumo2015_submission_6.pdf)

Junction 採用分帶、順向跟隨與對向靠右的概念，適用於直線、水平的行穿線。啟用後，各帶以固定中心線代表可用橫向空間。排隊中的行人依請求順序進場，朝自己的右側搜尋可用帶。已有行人的帶維持原方向，後方行人根據前方行人這一步的可達位置維持間距。行人進場後留在原帶。無法進入的隊首繼續等候，帶在清空的下一步才允許反向進入。號誌限制新行人進場，已承諾的車流先清空，車輛衝突動線在行人占用期間及最後一人清空的當步均保持封鎖。 [Junction 核心](../research/corridor-crossings.mjs) · [車輛混流測試](../research/corridor-crosswalk-weather.test.mjs)

在 `map.crosswalks[]` 設定 `pedestrian_flow` 可啟用，欄位為 `width_m`、`columns` 與 `following_gap_m`。`columns` 須為 1 至 64 的整數，每帶寬至少 0.60 公尺，行人以 0.50 公尺方形表示。未設定時採單人序列模式。分帶模型的路徑、姿態與速度都由共用 `CorridorWorld` 輸出，視覺化與感測器可使用相同狀態。行人側向避讓、擁擠時換帶與車道分段讓行可作為獨立的後續實驗。

## 桃園空拍配對

以 AMIT-SI 4.3 的 A05 四段空拍，量測桃園民光東路與春日路口影像右側的 C 行穿線。每段從背景影像各自取端點，按 0.08 公尺／像素轉成影像局部座標。標線約寬 4.96 公尺。觀測線沿中心線向內移 0.40 公尺，橫向各加 0.35 公尺的邊界容許量，以連續同一軌跡的行人中心線性插值進出時刻。樣本限定為來源標記的 BC↔CD 行人，且整段觀測線間平均速度落在 0.35–2.5 m/s。48 筆進入觀測中，6 筆沒有完整出口，另外 11 筆完整軌跡未通過速度篩選，留下 31 筆。 [AMIT-SI 4.3](https://dataverse.lib.nycu.edu.tw/dataset.xhtml?persistentId=doi%3A10.57770%2F2SFJ2G) · [A05 檔案](https://dataverse.lib.nycu.edu.tw/file.xhtml?fileId=8794&version=4.3) · [逐段像素端點與 SHA-256](../research/fixtures/amit-a05-crosswalk-c.json)

同一批請求分別交給單人模式與兩帶模式。兩組採固定 1.2 m/s，兩帶模式的同帶淨距為 0.20 公尺。請求由實測進線時間往前扣除模型走完內縮距離所需時間，再取最接近的模擬步。比較時對實測與模擬使用相同兩條觀測線，並統計雙人同在兩線之間至少 0.5 秒的組數。

SUMO 1.28.0 Striping 是第三組。相同寬度和長度在 SUMO 表示為一條可雙向行走的共用步道，採預設 0.65 公尺帶寬、固定種子 42，關閉隨機減速。SUMO 用整毫秒表示步長，原 100.1001 毫秒對應為 100 毫秒，再按比例調整 SUMO 內部步速，讓期望的單步行進距離一致。評分使用原始時間步、同一組旅次和同樣的觀測線。 [SUMO 行人模型參數](https://eclipse.dev/sumo/docs/Simulation/Pedestrians.html) · [SUMO 對照程式](../research/amit-pedestrian-sumo.py)

| 片段 | 有效行人 | 同時穿越最高人數 實測／舊版／新版／SUMO | 重疊組數 實測／舊版／新版／SUMO | 進線時刻 MAE 舊版／新版／SUMO（秒） |
| --- | ---: | ---: | ---: | ---: |
| A05-01 | 5 | 2／1／2／2 | 1／0／1／1 | 1.63／0.02／0.02 |
| A05-02 | 12 | 2／1／2／2 | 4／0／4／4 | 2.72／0.02／0.13 |
| A05-03 | 6 | 2／1／2／2 | 1／0／1／1 | 1.43／0.03／0.03 |
| A05-04 | 8 | 2／1／2／2 | 1／0／1／1 | 1.08／0.03／0.03 |

三組模型皆完成 31 次穿越。新版與 SUMO 都重現 7 組重疊，包含 A05-04 的一組對向穿越。逐人計算的進線時刻 MAE 為 Junction 舊版 1.87 秒、新版 0.03 秒、SUMO 0.07 秒。固定步速下三組的穿越時間 MAE 均為 1.41 秒。依共同的 0.50 公尺方形外框和輸出時間步檢查，SUMO 在 A05-02 有兩組同向行人、共 5 幀在實體入口邊界附近重疊。兩個 Junction 模式的檢查值為 0 幀。這項測試量測模型輸出外框，無法推論真實碰撞或兩套引擎的一般碰撞表現。

進線誤差主要反映已知需求下的序列等待，資料無法用來估計對未知行人需求的預測精度。空拍的號誌欄位只覆蓋車流，封裝場景只比較行人並行與通過時長。路口整體行人流量、車輛讓行、行人號誌遵守程度以及其他地點的移轉性仍待驗證。 [軌跡與欄位說明](https://dataverse.lib.nycu.edu.tw/file.xhtml?fileId=8792&version=4.3)

## 離線重跑

解開 A05 資料後，傳入同目錄內的檔名前綴。以下以第四段為例。JSON 報告列出需求、量測區與各組分數。匯出的閉環場景可直接送給其他共用核心的客戶端。

```powershell
node research/amit-pedestrian-cli.mjs .\A05\A05-04 --export-case .\a05-04-case.json --export-scene .\a05-04-scene
$caseData = Get-Content -Raw -LiteralPath .\a05-04-case.json | ConvertFrom-Json
$walkTick = $caseData.requests[0].tick + 20
node research/corridor-cli.mjs .\a05-04-scene\manifest.json |
  node research/view-scene.mjs --tick $walkTick --view top |
  Set-Content -Encoding utf8 .\a05-04.svg
```

安裝 Python 3.9 以上與 SUMO 1.28.0，讓 `sumo` 和 `netconvert` 可透過 PATH 或 `SUMO_HOME` 找到。這組指令以匯出資料重新執行同一份需求並驗證案例雜湊。 [SUMO 下載](https://sumo.dlr.de/docs/Downloads.php)

```powershell
python research/amit-pedestrian-sumo.py .\a05-04-case.json .\a05-04-sumo
node research/amit-pedestrian-cli.mjs --score-sumo .\a05-04-case.json .\a05-04-sumo
```
