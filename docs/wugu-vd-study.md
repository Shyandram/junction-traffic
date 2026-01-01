# 國道 1 號五股北出拓寬前後的測站觀測

高公局於 2026 年 5 月 7 日 06:00 開放五股北出往台 64 線的拓寬匝道。本研究選通車前後兩個星期三，2026 年 5 月 6 日和 5 月 13 日，以相同的臺灣時間 07:30–08:30 與 17:30–18:30 比較。不知道兩天的路網進入需求是否相同，結果用於初步查核測站與路段行為。官方工程還涉及泰山轉接道交織和五股高架匝道，之後重建場景時須分別核對兩日的實際配置。 [通車時間](https://www.freeway.gov.tw/Publish.aspx?cnid=193&p=43501) · [高公局工程範圍](https://www.freeway.gov.tw/Publish.aspx?cnid=93&p=32693)

## 離線重跑

```powershell
node research/wugu-vd-study.mjs
$dir = 'research/fixtures/wugu-vd/20260513'
node research/freeway-vd-cli.mjs "$dir/am/study.json" "$dir/VD.xml" "$dir/am"
```

資料夾保留兩份靜態 XML 和 248 份逐分鐘發布的 gzip 節錄。每次只挑六個測站，保留選中元素、時間和順序。原壓縮檔的 URL 與 SHA-256、節錄檔的 SHA-256 均列在來源清單。按設備 `DataCollectTime` 配對兩日相同的鐘面分鐘。測站通過量只加總兩日所選車道均有有效通過數的分鐘，速度用兩日都有有效車速的分鐘按車數加權。新增偵測車道另列，零通過量仍為有效觀測。 [節錄來源與雜湊](../research/fixtures/wugu-vd/sources.json) · [靜態清冊](https://data.gov.tw/dataset/37661) · [動態資料](https://data.gov.tw/dataset/37662) · [政府資料開放授權條款](https://data.gov.tw/license)

## 配對結果

表中的速度為 km/h。低速分鐘以車速低於 40 km/h 判斷，屬測站診斷門檻。時間窗的 60 個預期分鐘中，32K+200 上午只有 57 分鐘配對成功，其餘表列都是 60 分鐘。

| 時段／斷面 | 配對分鐘 | 通過量 前 → 後 | 加權速度 前 → 後 | 低速分鐘 前 → 後 |
| --- | ---: | ---: | ---: | ---: |
| 上午／西南向出口 SW-22 | 60 | 1,342 → 941 | 58.0 → 72.0 | 0 → 0 |
| 傍晚／西南向出口 SW-22 | 60 | 1,656 → 1,088 | 48.2 → 63.5 | 12 → 0 |
| 上午／上游 32K+200 | 57 | 3,392 → 3,295 | 93.6 → 92.9 | 0 → 0 |
| 傍晚／上游 32K+200 | 60 | 4,160 → 3,843 | 92.4 → 75.6 | 0 → 0 |

SW-22 的設備 ID 為 `VD-N1-N-33-O-SW-22-五股`，連結 ID 為 `0000101115020F`，兩日一致。清冊的偵測車道數由 1 變 2。拓寬後新增的車道代碼 1 在上午與傍晚各有 60 筆有效通過數，全為零。僅憑清冊與零通過數，仍無法區分車道沒有車輛、設備沒有量到車流及車道映射尚未正確接上的情況。SW-22 是待與竣工圖交叉核對的支線測站，新聞稿未公開該稿統計採用的測站 ID。

兩份靜態清冊的路網版本都是 `25.06.1`，檔內更新時間都是各日 23:05:29，動態資料則另有各車道的蒐集時間。2026 年 11 月 22 日的公開路段對照版本已為 `25.12.1`，且未列出 SW-22 的連結 ID。該路段線形可協助主線定位，五月的支線走向與分岔仍須用當時圖資校對。 [高公局路段與基礎路段對照](https://data.gov.tw/en/datasets/166247) · [路段線形圖資](https://data.gov.tw/dataset/166264)

33K+100 斷面上午的全站加權車速都高於門檻，但車道代碼 3 在兩日分別有 35／36 分鐘低於 40 km/h，車道代碼 4 則為 38／37 分鐘。將五個車道合併會掩蓋這項差異。車道代碼的實地用途及連接待地圖標定。SW-22 的傍晚通過量與低速分鐘同時下降、上游速度也下降。這兩天資料不足以將變化歸因於拓寬，亦不能從逐分鐘測站速度還原隊尾曾到達哪裡。交通部公布的是另一組尖峰彙整數字，需取得同窗的隊尾影像或回堵偵測器（QLD）資料，才能對齊事件起訖和深度。 [交通部工程前後彙整](https://www.motc.gov.tw/ch/app/data/view?id=14&module=news&serno=d4aecc4b-5370-46ad-bfad-16fa2ac79436) · [高公局回堵偵測配置](https://www.freeway.gov.tw/Publish.aspx?cnid=3808&p=113) · [Junction 回堵量測方法](incident-response-and-freeway.md#主線回堵事件量測)

## 五月出口支線重建

五股北出在 2025 年 10 月 27 日的動線調整後，平面主線往五股的車流於約 37K 提前分流，高架來車從泰山轉接道進入集散道。高公局公布泰山轉接道至五股出口以標線管制主線車駛入出口車道。五月局部預覽保留分流後的主線與出口，兩者在這段沒有連接。約 37K 的分流前車道配置及標線起訖仍待核對。 [高公局分流與標線說明](https://www.freeway.gov.tw/Publish.aspx?cnid=195&p=41485) · [交織改善通車紀錄](https://www.freeway.gov.tw/Upload/Html/2025123340/files/basic-html/page4.html)

以 OSM API 的版本歷史選出兩個實測日 18:40（臺灣時間）有效的十段道路。所需的 54 個節點均可在現有 OSM 節錄找到，且最新版本已早於兩個實測日，所以可沿用其座標。來源保留單條道路歷史下載的 SHA-256、選中的版本與節點 ID。只選取指定路段，場景涵蓋共同出口支線至 SW-22 下游，可用於核對匝道，不含完整的五股交流道。 [道路版本與原檔雜湊](../research/fixtures/wugu-vd/field-map-source/osm-way-versions.json) · [節點來源](../research/fixtures/wugu-vd/field-map-source/current-provenance.json) · [OpenStreetMap 資料授權](https://www.openstreetmap.org/copyright)

| 測站或路段 | 幾何對照 |
| --- | --- |
| SW-22 | 測站與最接近此位置的已選高架支線中心約差 0.85 公尺。三段相連的支線在 5 月 7 日同一批 OSM 編輯中由一車道變兩車道，與兩份清冊的方向一致。 |
| 31K+830、32K+200 | 測站與北向主線中心分別差約 1.84 和 0.53 公尺。OSM 為四車道，清冊各只有三個偵測車道。 |
| SN-1 | 測站與共同出口中心差約 2.29 公尺。五月兩日的 OSM 為兩道，清冊則為三道。OSM 的車道數在六月底改成三道。 |

SW-22 的模擬測線在每條生成車道上使用測站坐標投影，距離為水平距離。核心以車頭穿越測線計數。拓寬前可跑一條車道，拓寬後兩條車道可分別跑完六筆合成旅次；測站位置在模型中可取得對應的六筆穿越。輸出測線位於 `map.import_metadata.preview_detectors`，模擬車道索引未綁定現場車道代碼。雖然三條道路的 OSM 版本支持 1→2 車道的拓寬，真實車道線、上下層高程與主線切入出口的連接仍需核對。交通部也指出拓寬前的爬坡會拖慢大型車，正式速度或容量驗證需要縱坡實測，預覽使用 OSM 的相對層級。 [支線歷史道路](https://www.openstreetmap.org/way/83824707/history) · [交通部工程與爬坡說明](https://www.motc.gov.tw/ch/app/data/view?id=14&module=news&serno=50e936a2-a2ee-4f4e-94e5-8936b37721a8)

```powershell
node research/wugu-map-study.mjs 2026-05-06 --export .\wugu-before
node research/wugu-map-study.mjs 2026-05-13 --lane 1 --export .\wugu-after-lane1
node research/corridor-cli.mjs .\wugu-after-lane1\manifest.json
```
