# 倫敦 Bloomsbury 選址快照

座標 `51.5238,-0.1295`、半寬 80 公尺，涵蓋 Gordon Square 到 Tavistock Square 的試跑路徑。圖資來自 OpenStreetMap API 0.6 的矩形範圍回應。子集保留匯入器可解析的道路類型、完整道路節點，以及與這些道路相關的轉向限制。來源查詢、HTTP 回應日期和原始與子集的 SHA-256 記在 `sources.json`。 [來源紀錄](sources.json) · [© OpenStreetMap contributors，ODbL 1.0](https://www.openstreetmap.org/copyright)

英國道路的左側通行用 `--driving-side left` 明確指定。試跑路線的 OSM 道路標為 `20 mph`，匯入後為 8.9408 m/s。這個快照用於核對路網幾何、車道配置、單位與離線重播。號誌和合成需求的時序屬模擬設定。 [英國 Highway Code 第 160 條](https://www.gov.uk/guidance/the-highway-code/using-the-road-159-to-203#rule-160)

以 `51.5241,-0.1285` 和半寬 90 公尺重跑，可納入 OSM 關係 3958081 的完整進路。Woburn Place 的 OSM 道路 1211612020 經 1065127939 右轉至 Tavistock Place 1006641969 的完整序列受限。兩段相鄰接線仍保留，核心會在核對行駛歷史時拒絕完整序列。 [OpenStreetMap 轉向限制 3958081](https://www.openstreetmap.org/relation/3958081)
