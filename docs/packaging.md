# Junction 研究版封裝

開發 Git 快照、Studio 和介紹網站的本機封裝供開發交接及內部預覽。對外提供的研究版本另記其提交、可提供的資料範圍與授權。Junction 的程式碼授權仍待定。 [資料來源與使用條件](phase-0.md)

## 選擇執行方式

| 用途 | 指令或入口 |
| --- | --- |
| 本機 Studio 搭配共用研究核心 | `node studio/server.mjs`，開啟 `http://127.0.0.1:4400/` |
| 無介面的合成重播 | `node research/replay-cli.mjs` |

Node.js 24 可執行上述指令，完整 3D 顯示需要支援 WebGL 2 的瀏覽器。SUMO 共模擬需 SUMO，`libsumo` 建置需 SUMO SDK。Junction 自己的 C++ 運算模組用 CMake 獨立建置。 [SUMO 與 C++ 建置方式](sumo-cosim-and-native-core.md)

## 開發 Git 快照與資料範圍

開發 Git 快照包含研究核心、Studio、物理、SUMO 橋接與 C++ 原始碼、可重跑的測試樣本、介紹網站原始碼與設計文件。`git clone Junction.bundle Junction` 可還原封存的 Git 歷史。從原始碼可重建介紹網站與瀏覽器沙盒。從含本機修改的工作區建置時，產物紀錄保存基準提交，並標示網站來源為工作區。

內部上傳準備可將已追蹤的修改與待加入的原始碼封成 Git 修補檔，另附 Studio 和介紹站 ZIP。清單記錄基準提交、檔案數與雜湊。功能與現地保留項繼續由路線圖追蹤。 [接續功能與收束條件](implementation-roadmap.md#接續功能與收束條件)

```powershell
node --test "research/*.test.mjs" "studio/js/render/*.test.mjs" "studio/sandbox/*.test.mjs" studio/site-import.test.mjs
```

完整工作區備份供本機還原，收錄 Git 歷史、已生成的重播、大型驗證資料、原始外部資料、SDK 二進位和協作紀錄。封裝成品與這些本機資料都由 `.gitignore` 排除。直接 `git push` 會送出已提交的 Git 歷史。研究文件引用的本機產物可依各章所列方式重建。 [外部研究與授權](external-research-and-reuse.md)

測試樣本的資料來源與條件依各案例旁的 `sources.json` 和研究文件。OSM 地圖快照署名 © OpenStreetMap contributors，依 ODbL 1.0 提供。高速公路偵測器節錄來自交通部高速公路局。AMIT-SI 的觀測及彙總衍生資料仍依其來源條件，包含版本、引用及致謝。 [OSM 署名與授權](https://www.openstreetmap.org/copyright) · [AMIT-SI 與其他研究資料條件](phase-0.md)
