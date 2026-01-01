# 花蓮秀林台 9 線仁水隧道與清水溪橋

研究選址為仁水隧道南口 `24.2203678,121.689306`，可先用東西及南北各 150 公尺的半寬。範圍保留南口內的隧道、清水溪橋及橋南明線路堤，可用同一旅次逐段穿越。完整快照包含北口及大清水隧道，供更大範圍檢查。道路名稱、橋隧位置及路段類型可與公路局工程表核對。 [公路局蘇花改路線圖](https://suhua.thb.gov.tw/cp.aspx?n=10619) · [C2 工程圖 3.4.3-1 與表 3.4.3-1](https://ws.thb.gov.tw/001/Upload/OldFile_suhua/upload/file/20200303134312_4177.pdf)

| 由北向南的連續道路 | OSM way | 來源首尾節點 | 快照平面長度 |
| --- | --- | --- | ---: |
| 仁水隧道北端明線 | [762302546](https://www.openstreetmap.org/way/762302546) | 3787862358 → 3982105747 | 73.67 m |
| 仁水隧道 | [1238863925](https://www.openstreetmap.org/way/1238863925) | 3982105747 → 3049754842 | 2,960.43 m |
| 清水溪橋 | [395300460](https://www.openstreetmap.org/way/395300460) | 3049754842 → 3982105734 | 84.09 m |
| 橋南明線路堤 | [762302547](https://www.openstreetmap.org/way/762302547) | 3982105734 → 13460179542 | 57.12 m |
| 明線向南續行 | [925515147](https://www.openstreetmap.org/way/925515147) | 13460179542 → 881724057 | 136.67 m |

以南口為局部 ENU 原點，清水溪橋與大清水溪中心線的平面交點約在 `[-2.83, -10.30]` 公尺。橋與兩條地面服務道路的中心線也在局部投影相交，但沒有共用來源節點。服務道路 way 761449842 屬舊蘇花公路，快照標記為私人通行。路堤南方的 [號誌節點 188277410](https://www.openstreetmap.org/node/188277410) 位於局部座標約 `[-46.26, -174.09]` 公尺，超出 150 公尺半寬的範圍。北口外另有號誌節點 3787862358。完整範圍包含兩處號誌，現地相位及運作條件須另外補錄。 [公路局舊線現行管制](https://www.thb.gov.tw/News_Content_Table.aspx?n=7839&s=289510)

核安會環境監測報告列大清水遊憩區為 `24.21932,121.68932`，相對南口約向東 1.42 公尺、向南 116.06 公尺。這是區域位置對照。工程表的隧道長 2,947.5 公尺、橋長 106 公尺，分別比快照的平面 way 短約 13 公尺及長約 22 公尺。工程表把南側橋台與洞口的共構區列為兩種構造物，重疊約 8.5 公尺。道路圖用共用節點銜接兩段，現場橋頭及洞口仍需要控制點核對。 [核安會 RMC-112-203 地點表](https://www.nusc.gov.tw/share/file/rmc/mnNoW2X3YjgMdZV-41Y6LA__.pdf?v=2025061907) · [C2 工程表](https://ws.thb.gov.tw/001/Upload/OldFile_suhua/upload/file/20200303134312_4177.pdf) · [工程現場與圖十](https://www.geotech.org.tw/upload/column_zone_file/7_20190722143137568.pdf)

快照保留橋梁 `layer=1`、隧道 `layer=-1` 與實際共用的洞口節點。路層只表示相對分層。兩條構造物的道路節點缺少實測高程。工程資料提供縱坡與長度，鄰近的 [水準點 9083](https://www.openstreetmap.org/node/5659817826) 也有獨立的位置及高程欄位。要用於橋面、路面及洞底標高仍須確認測點關係及垂直基準。可先做明確標記高程近似的閉環路徑試跑。公路局列隧道兩端各約 250 公尺的時速為 50 公里，隧道中段提速至 60 公里。OSM 的隧道 way 只標出 50 公里，適用於這個南口小範圍。工程橫斷面列每方向一條 3.5 公尺汽車道和一條 2.0 公尺機車道，中央分隔寬 1.6 公尺。車道用途、斷面變化及地圖中心線位置仍須補錄。 [公路局行車管制](https://thbu4.thb.gov.tw/cp.aspx?Create=1&n=5168) · [公路局通車說明](https://www.thb.gov.tw/News_Content.aspx?n=87&s=60481) · [工程橫斷面圖三及圖四](https://www.geotech.org.tw/upload/column_zone_file/7_20190722143137568.pdf)

## 快照來源

© OpenStreetMap contributors，資料採 Open Database License 1.0。於 `2026-11-21T15:26:48Z` 取得官方 OSM API 0.6 `map` 端點的 XML，範圍依西、南、東、北為 `121.682,24.214,121.714,24.243`。轉存為 UTF-8 OSM JSON，保留有 highway、railway 或 waterway 標籤的 way 及其完整節點序列，並保留鄰近省道里程牌和水準點。車行需依標籤判讀。原始範圍沒有 turn restriction 關聯。各元素保留原始版本及最後修改時間，轉換後有 1,627 個節點和 138 條 way。數值順序及資源完整性可由檔案雜湊核對。 [原始 API 請求](https://api.openstreetmap.org/api/0.6/map?bbox=121.682,24.214,121.714,24.243) · [OpenStreetMap 署名](https://www.openstreetmap.org/copyright) · [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)

| 檔案 | SHA-256 |
| --- | --- |
| 原始 API XML | `958a7d66955f1ec7c59ddbe4a1c84bb0cb8d21f4572490e767e17fcd3201453e` |
| 檢入的 `osm.json` | `8555f126716ed16ff109d72f8f8cb6338c05a93ee26147ca27a6d8fd88d06114` |
