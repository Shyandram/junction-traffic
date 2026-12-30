# Junction 公開版封裝

## 選擇執行方式

| 用途 | 指令或入口 |
| --- | --- |
| 本機 Studio 搭配共用研究核心 | `node studio/server.mjs`，開啟 `http://127.0.0.1:4400/` |
| 無介面的合成重播 | `node research/replay-cli.mjs` |
| 建置靜態網站 | `node scripts/export-website.mjs`，輸出至 `dist/website/` |

Node.js 24 可執行上述指令，完整 3D 顯示需要支援 WebGL 2 的瀏覽器。SUMO 共模擬需 SUMO，`libsumo` 建置需 SUMO SDK。Junction 自己的 C++ 運算模組用 CMake 獨立建置。 [SUMO 與 C++ 建置方式](sumo-cosim-and-native-core.md)

## 靜態網站

`node scripts/export-website.mjs` 將獨立版 Studio 輸出至 `dist/website/`。用靜態 HTTP 伺服器提供此目錄，即可開啟 JavaScript 沙盒、讀取本機 JSONL 重播及查看教學短片。編輯道路、匯入地圖和批次實驗需要本機 Studio 服務。

GitHub Pages 另含可調整號誌的 C++ WebAssembly 路口模擬與 15 段 3D 重播。請依[網站建置指南](open-source/visitor-plan.md#reproduce-the-published-demo)產生瀏覽器核心，並以 `--web-core` 和 `--generate-replays` 建置到新目錄。已有重播時可用 `--replays` 指定目錄。

## 資料範圍

測試樣本的資料來源與條件依各案例旁的 `sources.json` 和研究文件。OSM 地圖快照署名 © OpenStreetMap contributors，依 ODbL 1.0 提供。高速公路偵測器節錄來自交通部高速公路局。AMIT-SI 的觀測及彙總衍生資料仍依其來源條件，包含版本、引用及致謝。 [OSM 署名與授權](https://www.openstreetmap.org/copyright) · [AMIT-SI 與其他研究資料條件](phase-0.md)
