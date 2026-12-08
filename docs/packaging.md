# Junction 研究版封裝

開發 Git 快照、Studio 和介紹網站的本機封裝供開發交接及內部預覽。對外提供的研究版本另記其提交、可提供的資料範圍與授權。Junction 的程式碼授權仍待定。 [資料來源與使用條件](phase-0.md)

## 選擇執行方式

| 用途 | 指令或入口 |
| --- | --- |
| 本機 Studio 搭配共用研究核心 | `node studio/server.mjs`，開啟 `http://127.0.0.1:4400/` |
| 無介面的合成重播 | `node research/replay-cli.mjs` |
| 建置靜態網站 | `node scripts/export-website.mjs`，輸出至 `dist/website/` |

Node.js 24 可執行上述指令，完整 3D 顯示需要支援 WebGL 2 的瀏覽器。SUMO 共模擬需 SUMO，`libsumo` 建置需 SUMO SDK。Junction 自己的 C++ 運算模組用 CMake 獨立建置。 [SUMO 與 C++ 建置方式](sumo-cosim-and-native-core.md)

## 靜態網站

網站版 Studio 不需要伺服器：任何靜態 HTTP 服務都能放。`node scripts/export-website.mjs` 輸出 `dist/website/`，把其中的 `index.html`、`studio/`、`physics/` 與 `library/` 一起置於同一個目錄，並開啟該目錄的網址。網站可部署在子路徑，也可從本機 HTTP 使用。例如已安裝 Python 3 時，在輸出目錄執行 `python -m http.server 8080 --bind 127.0.0.1`，然後開啟 `http://127.0.0.1:8080/`。輸出需要新的目錄；預設目錄已存在時，可傳入另一個路徑，例如 `node scripts/export-website.mjs dist/website-next`。

網站版提供：

- 瀏覽器內的 JavaScript 沙盒。這是早期引擎，已凍結，結果和 C++ 核心不同，畫面上會標明。
- C++ 核心的預錄重播（`studio/replays/`，約 15 段合成場景，總計 25 MB 左右）：3D 重播、時間軸、視角、檢查器，有碰撞的場景可開「力學與感測圖」。預錄不能改參數重跑。
- 本機 JSONL 重播檔、參數庫。

網站版不提供：可調參數重跑的核心案例、蓋路、地圖框選與地名搜尋、實驗、以前的執行紀錄。這些需要本機的 Studio 服務，畫面上標示「需在本機執行 Studio」。網站版不對外連線：沒有地圖圖磚，也不呼叫其他網站。頁面開啟時，`studio-api` 這類伺服器路徑的請求會直接被擋下，不會送出。

`node scripts/export-website.mjs` 不含預錄重播。要建整個 GitHub Pages 網站（首頁、網站版 Studio、預錄重播與簡易示範），執行：

```
node scripts/build-pages.mjs --out <新目錄> --generate-replays
```

`--generate-replays` 會用 C++ 核心（環境變數 `JUNCTION_CORE_CLI`）依 `scripts/pages-replays.json` 產生預錄，這一步較重。已經產生過時，用 `--replays <預錄目錄>` 直接複製。預錄是建置產物，不進版本控制；`scripts/build-pages-replays.mjs` 會檢查每段不超過 4 MB、全部不超過 40 MB，超過時加大記錄間隔，並確認內容沒有本機路徑或帳號。建好後可用 `node scripts/pages-site-smoke.mjs --site <目錄>` 在無頭瀏覽器走一遍：首頁、網站版 Studio、沙盒、兩段預錄和力學圖，並確認沒有伺服器請求、對外請求與主控台錯誤。

## 開發 Git 快照與資料範圍

開發 Git 快照包含研究核心、Studio、物理、SUMO 橋接與 C++ 原始碼、可重跑的測試樣本、介紹網站原始碼與設計文件。`git clone Junction.bundle Junction` 可還原封存的 Git 歷史。從原始碼可重建介紹網站與瀏覽器沙盒。從含本機修改的工作區建置時，產物紀錄保存基準提交，並標示網站來源為工作區。

內部上傳準備可將已追蹤的修改與待加入的原始碼封成 Git 修補檔，另附 Studio 和介紹站 ZIP。清單記錄基準提交、檔案數與雜湊。功能與現地保留項繼續由路線圖追蹤。 [接續功能與收束條件](implementation-roadmap.md#接續功能與收束條件)

```powershell
node --test "research/*.test.mjs" "studio/js/render/*.test.mjs" "studio/sandbox/*.test.mjs" studio/site-import.test.mjs
```

完整工作區備份供本機還原，收錄 Git 歷史、已生成的重播、大型驗證資料、原始外部資料、SDK 二進位和協作紀錄。封裝成品與這些本機資料都由 `.gitignore` 排除。直接 `git push` 會送出已提交的 Git 歷史。研究文件引用的本機產物可依各章所列方式重建。 [外部研究與授權](external-research-and-reuse.md)

測試樣本的資料來源與條件依各案例旁的 `sources.json` 和研究文件。OSM 地圖快照署名 © OpenStreetMap contributors，依 ODbL 1.0 提供。高速公路偵測器節錄來自交通部高速公路局。AMIT-SI 的觀測及彙總衍生資料仍依其來源條件，包含版本、引用及致謝。 [OSM 署名與授權](https://www.openstreetmap.org/copyright) · [AMIT-SI 與其他研究資料條件](phase-0.md)
