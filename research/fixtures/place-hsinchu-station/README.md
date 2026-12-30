# 新竹車站一帶快照

座標 `24.801577,120.9716085`、800×600 公尺的矩形（緯度 24.798882～24.804272、經度 120.967650～120.975567），和 `research/site-demand-measure.mjs` 每天量測的範圍相同。圖資是 2026-12-06 由 Overpass API 取得的 OpenStreetMap 快照（資料時點 2026-12-06T07:23:17Z），只移除聯絡方式標籤（13 個）。查詢、取得時間與原始和提交檔的 SHA-256 在 `sources.json`。 [來源紀錄](sources.json) · [© OpenStreetMap contributors，ODbL 1.0](https://www.openstreetmap.org/copyright)

建物、樹、步道與道路在同一個檔案裡，沒有另外的 `surroundings.json`。只含 OpenStreetMap，不含任何交通量調查。

## 建物輪廓（第二份快照）

`footprints.json` 是 Overture Maps 建物資料（release 2026-12-16.0）在本地範圍內的 459 筆（其中 269 筆來自 Shi 等人 2023 的東亞建物資料，CC BY 4.0；190 筆來自 OpenStreetMap）。授權 ODbL 1.0，標示「© OpenStreetMap contributors, Overture Maps Foundation」。範圍、來源與雜湊在 `footprints.sources.json`。 來源紀錄（公開版未附） · [Overture 授權與標示](https://docs.overturemaps.org/attribution/) · [東亞建物資料（Zenodo，CC BY 4.0）](https://zenodo.org/records/8174931)

重疊時以 OSM 快照為準；壓到車道、路緣、斑馬線、鐵道或水面的輪廓內縮或不畫（`studio/js/scenery/footprints.js`）。OSM 快照本身沒有改動。
