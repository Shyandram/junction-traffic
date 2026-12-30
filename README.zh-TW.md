# Junction 混合車流模擬器

[English](README.md) · **繁體中文**　|　[開啟 Studio](https://shyandram.github.io/junction-traffic/studio/) · [專案網站](https://shyandram.github.io/junction-traffic/zh-TW.html) · [建置指南](BUILDING.en.md)

Junction 以台灣路況為出發點，模擬汽車、機車、公車、自行車和行人如何共用道路。C++ 核心負責模擬，瀏覽器裡的 Studio 可編輯路網並查看 3D 重播。

![Studio 街景中，機車在汽車、公車與貨車旁排隊](docs/open-source/site/img/r7-TW-day.webp)

*v0.12 Studio 台灣車款展示。這條街的排隊位置固定，方便比對車輛外觀。*

## 可以研究什麼？

| 問題 | 在 Studio 裡怎麼做 |
| --- | --- |
| 號誌時制如何影響排隊？ | 畫路口或匯入 OpenStreetMap 路網。固定需求，只調整一個號誌時相，再比較旅行時間。 |
| 不同用路人在哪裡互相影響？ | 觀察機車鑽縫與兩段式左轉、行人穿越、汽車換道和高速公路匯流。 |
| 事故後會發生什麼事？ | 逐格檢視碰撞、騎士或行人的運動，再看事故車後方的隊列如何延伸。 |
| 換一組亂數種子，結論還成立嗎？ | 在實驗室批次改變參數與種子，比較信賴區間，也可用 SUMO 執行相同場景。 |

## 從哪裡開始？

- **[調整 v0.12 路口](https://shyandram.github.io/junction-traffic/zh-TW.html#demo)** · 在瀏覽器內執行 C++ 模擬，改變綠燈、需求和機車比例，比較兩次結果。
- **[直接開啟網頁版](https://shyandram.github.io/junction-traffic/studio/)** · 選一段 3D 重播，拖曳時間軸查看事件。英文操作介面提供 15 段 v0.12 C++ 核心重播，即時沙盒使用早期 JavaScript 引擎。
- **[本機執行 Studio](#本機執行-studio)** · 編輯道路、調整需求並執行 v0.12 C++ 核心。
- **[試跑 Python](#python-範例)** · 以預設 JavaScript 後端執行九個合成駕駛情境。

## 本機執行 Studio

需要 Node.js 24、CMake 3.18 以上、C++17 編譯器和支援 WebGL 2 的瀏覽器。無須安裝 npm 套件。在 Unix shell 執行以下指令。

```sh
git clone https://github.com/Shyandram/junction-traffic.git
cd junction-traffic
node --version                                   # 必須是 v24.x
cmake -S native/core -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j1
export JUNCTION_CORE_CLI="$PWD/build/junction_core_cli"
export JUNCTION_NATIVE_CORE="$PWD/build/junction_core.node"
node studio/server.mjs                           # 開啟 http://127.0.0.1:4400/
```

Windows、測試指令與環境變數見 [BUILDING.en.md](BUILDING.en.md)。

## Python 範例

使用 Python 3.10 以上和 Node.js 24，在專案根目錄列出情境、試跑霧中行穿線，再用相同種子執行全部九題。範例只用 Python 標準函式庫，限速每秒 10 公尺，跟車和停車由模擬器處理。

```sh
python3 port/python/examples/public_exam.py --list
python3 port/python/examples/public_exam.py --scenario weather/crosswalk-fog --seed 1
python3 port/python/examples/public_exam.py --seed 1
```

請保留每次的種子、場景雜湊、步數和結束原因。詳見 [Python 指南](port/README.md)。

## 交通與自駕評測

| 想比較什麼 | 入口 | 如何解讀 |
| --- | --- | --- |
| 跟車、選道、匯流 | [跟車](research/traffic-following-benchmark.mjs) · [選道](research/traffic-lane-choice-benchmark.mjs) · [匯流間距](research/traffic-merge-gap-benchmark.mjs) | 固定需求和種子，再改一項設定。比較車距、行程時間或通過量時，記下單位和觀測區間。 |
| 自駕介面 | [九個合成範例](port/README.md) | 用來核對控制指令與終止原因。抵達終點不代表全程留在車道內。 |
| 規劃器表現 | [比較工具](port/benchmark/README.md) | 只配對版本、情境、種子與指標一致的紀錄，另列失敗與逾時。 |

**題單相容性**　v0.5 歷史凍結題單包含 `freeway/exit-queued`，需要公開包未附的安坑實測資料。請勿將九題範例與舊題單的成績合併或排名。公開版完整基準尚未發布。

[網站上的評測說明](https://shyandram.github.io/junction-traffic/zh-TW.html#benchmarks) · [範例程式](port/python/examples/public_exam.py)

## v0.12 範圍與限制

Studio 提供 12 個路網與兩個台中定位點，可直接從搜尋結果框選地圖或還原上次選取範圍。車流需求依可用統計或道路等級推估。

[車款目錄](docs/studio/fleet.md)涵蓋 **38 組車輛外形**，含地方版本與騎士配置共 63 筆模型定義。車款比例是顯示設定。[CARLA 橋接](port/carla/README.md)使用 CARLA 模型離線重播匯出的姿態。

**研究用途。** 目前尚未針對特定道路實測校準，結果僅供模擬研究。模型文件列出資料來源和假設。

- 公開版使用核心內建的車體碰撞外形，未附第三方車輛模型或量出的輪廓。碰撞細節可能與開發版不同。封閉式大貨車的貨廂頂與核心人車接觸輪廓最高相差 2.40 公尺。
- 報告中標 `unavailable` 的項目，是找不到可讀的免費資料，不算通過也不算失敗。
- 已知問題：
  - 路口中央兩輛事故車沒有人移除時，路口會一直堵住（36 次長程測試中有 13 次）。
  - 休旅車撞行人的拋出距離有 3 項超出文獻範圍。
  - 還沒在乾淨的機器上驗證過建置。
- 保留的實測資料（AMIT、NGSIM 衍生資料與驗證用資料）不在公開版；需要它們的測試會自動略過。

## 目錄

| 路徑 | 內容 |
| --- | --- |
| `native/core/` | C++ 核心：交通、號誌、換道、匯流、接觸、碰撞物理、騎士與人體 |
| `studio/` | 本機伺服器、瀏覽器 Studio、實驗室 |
| `physics/` | 車輛與人體物理的檢查與驗證台 |
| `library/` | 參數庫，每個值附狀態與出處 |
| `research/`、`port/`、`parity/`、`cosim/` | 場景執行、比較、代理介面、SUMO 銜接 |
| `docs/` | 設計、驗證與研究文件（大多為中文） |

主要文件：[C++ 核心與 SUMO 比較](docs/sumo-cosim-and-native-core.md) · [地圖選址](docs/map-site-generation.md) · [匯入 OpenDRIVE 與 Lanelet2](docs/map-import.md) · [事故與路面](docs/disabled-vehicle-feed.md) · [交通文獻](docs/traffic-literature.md)

## 授權

- 程式碼：Apache License 2.0，見 `LICENSE` 與 `NOTICE`。
- 資料保留原來源的授權：OpenStreetMap 為 © OpenStreetMap contributors，ODbL 1.0；高公局資料為政府資料開放授權 1.0。
- 英國交通部 2025 年車流資料採 [OGL 3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/)。英國以外的時段占比採英國平日資料推估。道路分級推估、臺北與東京號誌的來源與處理方式見 [NOTICE](NOTICE)。
- [行人](studio/assets/meshes/CREDITS.md)改自 Microsoft Rocketbox（MIT）。[街道物件](studio/assets/street/CREDITS.md)與[材質](studio/assets/textures/CREDITS.md)各有來源清單。
- 第三方程式碼包含 [yyjson](native/core/third_party/yyjson/LICENSE)（MIT）和 V8 數學函式，見 [V8 授權](native/map/third_party/v8/LICENSE.v8)與 [fdlibm 聲明](native/map/third_party/v8/LICENSE.fdlibm)。
