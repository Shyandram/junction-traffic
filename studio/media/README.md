# studio/media：起始頁「怎麼用」的短片

這些短片由 Manim（動畫程式庫）在 Studio 的真實截圖上疊加步驟徽章、指標、框線和字幕做成，不是螢幕錄影；兩支「原理」短片完全是畫出來的圖。沒有聲音。Studio 起始頁的「怎麼用」區讀 `clips.json` 列出它們；缺檔或缺清單時，頁面只顯示文字步驟。

只用合成場景和 OpenStreetMap（ODbL）的地點。畫面裡沒有本機路徑、使用者名稱、執行日期或執行檔名（截圖腳本會把頁首的時間和自動產生的檔名去掉）。

## 清單

錄製時的 commit：`77500aac`（UI 與腳本都在這個 commit 或之前）。

| 片名（id） | 來源場景（`scripts/demo-manim/`） | 長度 | WebM | MP4 | 適合放公開首頁 |
| --- | --- | --- | --- | --- | --- |
| `real-place` | clips/real_place.py `RealPlace` | 28 秒 | 1.43 MB | 0.76 MB | 是 |
| `region-select` | clips/region_select.py `RegionSelect` | 19 秒 | 1.18 MB | 0.62 MB | 是 |
| `draw-road` | clips/draw_road.py `DrawRoad` | 21 秒 | 0.91 MB | 0.44 MB | 是 |
| `custom-traffic` | clips/custom_traffic.py `CustomTraffic` | 18 秒 | 0.88 MB | 0.43 MB | 否（畫面裡有快照檔名） |
| `replay-inspector` | clips/replay_inspector.py `ReplayInspector` | 30 秒 | 1.39 MB | 0.68 MB | 否（畫面裡有快照檔名） |
| `lab-sweep` | clips/lab_sweep.py `LabSweep` | 13 秒 | 0.83 MB | 0.35 MB | 可（內容是實驗介面，不算入門） |
| `explain-pipeline` | clips/pipeline.py `Pipeline` | 24 秒 | 0.35 MB | 0.19 MB | 是（最通用） |
| `explain-scales` | clips/scale_layers.py `ScaleLayers` | 28 秒 | 0.52 MB | 0.23 MB | 是（含「尚未連接」的說明，不要剪掉） |

合計 11.2 MB（每支檔案都在 4 MB 以下）。每支片有一張同名 `.jpg` 海報。下一節的兩支 CARLA 短片另計。

- WebM（VP9）給 Studio 自己用，Chromium 不用外掛就能播。
- MP4（H.264）給靜態網頁（GitHub Pages）用。
- 公開首頁建議放：`explain-pipeline`、`explain-scales`、`real-place`、`draw-road`、`region-select`。`explain-scales` 的字幕如實寫「中觀和微觀視窗的連接這一版沒有做成、也還沒用實測資料校正」，請連同字幕一起放。

## 本資料夾的短片與 `studio/media-private/`

本資料夾是公開版本（公開匯出與 Pages）帶的短片，內容固定：`scripts/export-public.test.mjs` 以雜湊值守住公開網站用的五支。之後重錄的操作短片，畫面裡有只核准在本專案內使用的第三方模型與貼圖，放在 `studio/media-private/`：公開匯出排除整個資料夾，Studio 伺服器讓它裡面的同名檔蓋過本資料夾（`/media/` 路徑不變）。沒有該資料夾的副本就播本資料夾的短片。

## CARLA 重播短片（`carla-*`）

這兩支不是 Manim 做的，是 Junction 的軌跡在 CARLA 0.9.15 裡重播、用 CARLA 的攝影機算圖。單向、離線：Junction 先跑完、匯出，CARLA 只畫，不會回頭影響 Junction。`clips.json` 裡 `group` 是 `carla`、`public` 是 `true`；`scripts/build-pages.mjs` 會把它們放進 Pages 網站的 `media/`，只出現在首頁的 CARLA 區，不進 Studio 自己的「怎麼用」清單。沒有聲音，沒有自動播放。

| 片名（id） | 來源場景（`scripts/pages-replays.json`） | 長度 | WebM | MP4 | 畫面 |
| --- | --- | --- | --- | --- | --- |
| `carla-interchange` | `interchange-diamond`（蓋路範本菱形交流道，預設參數），重播 22 到 46 秒 | 24 秒 | 0.28 MB | 0.98 MB | 1280×720，25 fps，緩慢平移 |
| `carla-signal-junction` | `signal-junction-mixed`（十字路口兩相位號誌、35% 機車、行人），重播 78 到 102 秒 | 24 秒 | 0.53 MB | 1.26 MB | 1280×720，25 fps，緩慢平移 |

2026-12-10 以 v10 修正後核心（`eaedcf40`，機車並排與鑽車縫預設開啟、停止線前綠燈帶偏移直接走）重新算圖。號誌路口片段（78 到 102 秒）裡有 6 次機車鑽縫起步，也有一次路口內機車與汽車擦撞（87.8 秒）與之後的拋錨車：這是已列為待解決的路口內掃掠路徑問題，片段照原設定、沒有避開。

都是合成場景。畫面只有 CARLA 的 3D 場景：沒有文字、路徑、使用者名稱或日期（每支都檢查了多張靜止畫面和海報）。CARLA 沒有疊浮水印，也沒有放它的標誌。

**授權與標示（會放在網頁的 CARLA 區）**

- CARLA 程式碼是 MIT 授權。出處：安裝裡 `PythonAPI/util/config.py` 檔頭「This work is licensed under the terms of the MIT license」，與 `carla` Python 套件 `carla-0.9.15.dist-info/METADATA` 的「License: MIT License」；版權行來自 CARLA 專案 0.9.15 標籤的 `LICENSE`（Copyright (c) 2017 Computer Vision Center (CVC) at the Universitat Autonoma de Barcelona）。
- CARLA 的美術資產（車輛、行人、天空等）是 CC-BY 授權，Unreal Engine 4 依自己的條款。出處：CARLA 專案 0.9.15 標籤的 `README.md`「CARLA specific code is distributed under MIT License. CARLA specific assets are distributed under CC-BY License. … Unreal Engine 4 follows its own license terms.」**這一句不在這台機器的安裝檔裡**（安裝只有程式檔頭和套件描述），是從 CARLA 專案原始頁面讀到的；README 沒有標 CC-BY 的版本號，這裡不寫「4.0」。網頁寫「CC-BY 授權，© CARLA team」。
- 車輛藍圖：汽車 `vehicle.tesla.model3`，機車 `vehicle.kawasaki.ninja`，貨車 `vehicle.carlamotors.european_hgv`。預設的貨車藍圖 `carlacola` 車身有大幅可口可樂標誌，所以場景檔改用 `european_hgv`；片中沒有任何商標特寫。

**重新算圖**（要 CARLA 0.9.15 伺服器和該版的 Python 套件；每一步都耗 CPU，請放在 `flock /tmp/junction-heavy.lock` 和 `thermal-run` 底下，伺服器用完要關）：

```sh
# 1. 用 C++ 核心跑出重播並匯出（場景同 scripts/pages-replays.json）
node scripts/build-pages-replays.mjs --out replays --only interchange-diamond,signal-junction-mixed   # 預設會抽稀；要逐步的重播，把設定檔的 budget 放大
node port/carla/export.mjs --replay replays/interchange-diamond.jsonl --out export/interchange-diamond
# 2. 在 CARLA 裡重播並算圖，再編碼成 mp4、webm、jpg（每個檔都在 4 MB 以下）
python3 port/carla/tools/render_clip.py --dir export/interchange-diamond --spec port/carla/tools/clips/interchange-diamond.json \
  --out work/interchange --port 2000 --ffmpeg ffmpeg --encode studio/media/carla-interchange
```

攝影機路徑、起訖時間、天氣、固定的種子都在 `port/carla/tools/clips/*.json`；同一份匯出、場景檔、CARLA 版本和顯示卡會得到同樣的畫面。重播要用不抽稀（record stride 1）的紀錄，否則 0.1 秒一格的位置會變粗；算圖時會在兩格之間內插。

## 重新錄製（UI 改了之後）

在 repo 根目錄，Node 24，C++ 核心路徑要設好（`JUNCTION_NATIVE_CORE`、`JUNCTION_CORE_CLI`）。每個步驟都很耗 CPU，請照專案規則放在 `flock /tmp/junction-heavy.lock` 和 `thermal-run` 底下。

```sh
# 1. 截圖。地圖下載一律由本機替身用存好的快照回答，不連公開的 Overpass 伺服器；--network 讓地圖底圖能載入
node scripts/demo-manim/capture.mjs --out shots --only start,place,replay,custom --network
node scripts/demo-manim/capture.mjs --out shots --only region,builder --network
node scripts/demo-manim/capture.mjs --out shots --only lab

# 2. 轉成短片（需要 Manim 環境，見 build-clips.py 開頭）
python3 scripts/demo-manim/build-clips.py --out studio/media-private --shots shots [--only real-place,lab-sweep]
```

`scripts/demo-manim/export-guide-shots.py` 寫進 `docs/studio-guide/`，那個資料夾會公開：用含第三方素材的截圖時不要跑它。

說明文字（標題、字幕）在 `scripts/demo-manim/clips/*.py` 和 `build-clips.py` 的 `CLIPS` 表；改了 UI 的字，記得一起改。
