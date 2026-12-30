# Junction 交通模擬器

研究用的混合車流模擬器，以台灣路況為主：汽車、機車、行人與自行車。C++ 核心負責跟車、號誌、換道、匯流與碰撞物理；瀏覽器端的 Studio 用來建場景、看 3D 重播、做實驗。

[網站與瀏覽器示範](https://shyandram.github.io/junction-traffic/) · [English](README.en.md) · [建置說明](BUILDING.en.md)

> 這是研究程式碼，沒有對任何真實道路校準過，結果不能當成實測引用。有文獻出處的規則會在文件中註明；沒有出處的標為假設。

## 能做什麼

- **真實地圖**：輸入座標或在地圖上框選，從 OpenStreetMap 產生可離線重跑的場景。
- **自己畫路**：路段、路口、號誌時制、轉角圓弧、車流需求、事故與封路。
- **混合車流**：機車鑽縫與待轉、行人穿越與讓行、高速公路匯流與交織。
- **碰撞與後果**：車對車、車撞行人與騎士的物理，事故車占道對車流的影響。
- **實驗室**：掃描參數與亂數種子，附信賴區間、圖表與可重現紀錄。
- **與 SUMO 比較**：同一場景可交給 SUMO 執行或共模擬。

## 快速開始

需要 Node.js 24（見 `.node-version`）、CMake 3.18 以上、C++17 編譯器，以及支援 WebGL 2 的瀏覽器。沒有 npm 相依套件。

```sh
node --version                                   # 必須是 v24.x
cmake -S native/core -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j1
export JUNCTION_CORE_CLI="$PWD/build/junction_core_cli"
export JUNCTION_NATIVE_CORE="$PWD/build/junction_core.node"
node studio/server.mjs                           # 開啟 http://127.0.0.1:4400/
```

Windows、測試指令與環境變數見 [BUILDING.en.md](BUILDING.en.md)。

## 合成駕駛範例

在專案根目錄執行，需要 Python 3.10 以上與 Node 24。範例只用 Python 標準函式庫，限速設為每秒 10 公尺，由模擬器處理跟車與停車。省略場景參數可跑全部九題。每題輸出種子、場景雜湊、步數和結束原因。這是開發範例，與正式評測分開。

```sh
python3 port/python/examples/public_exam.py --list
python3 port/python/examples/public_exam.py --scenario weather/crosswalk-fog
python3 port/python/examples/public_exam.py --seed 1
```

[Python API](port/README.md) · [人物模型署名](studio/assets/meshes/CREDITS.md) · [街景署名](studio/assets/street/CREDITS.md) · [材質署名](studio/assets/textures/CREDITS.md)

## 交通與自駕評測

| 想比較什麼 | 入口 | 如何解讀 |
| --- | --- | --- |
| 跟車、選道、匯流 | [跟車](research/traffic-following-benchmark.mjs) · [選道](research/traffic-lane-choice-benchmark.mjs) · [匯流間距](research/traffic-merge-gap-benchmark.mjs) | 固定需求和種子，再改一項設定。比較車距、行程時間或通過量時，記下單位和觀測區間。 |
| 自駕介面 | [九個合成範例](port/README.md) | 用來核對控制指令與終止原因。抵達終點不代表全程留在車道內。 |
| 規劃器表現 | [比較工具](port/benchmark/README.md) | 只配對版本、情境、種子與指標一致的紀錄，另列失敗與逾時。 |

**題單相容性**　v0.5 歷史凍結題單包含 `freeway/exit-queued`，需要公開包未附的安坑實測資料。請勿將九題範例與舊題單的成績合併或排名。公開版完整基準尚未發布。

[網站上的評測說明](https://shyandram.github.io/junction-traffic/#benchmarks) · [範例程式](port/python/examples/public_exam.py)

## 網站上的瀏覽器 Studio

[網站](https://shyandram.github.io/junction-traffic/studio/)有一個不用安裝的 Studio：JavaScript 沙盒在瀏覽器裡即時執行（早期引擎，已凍結，結果和 C++ 核心不同），另有 15 段由 v0.11 C++ 核心錄製的重播，可看 3D、時間軸與碰撞力學圖。預錄不能改參數重跑；可調參數、蓋路、地圖框選與實驗需要依上面的步驟在本機執行 Studio。網站上另附更早的[簡易示範](https://shyandram.github.io/junction-traffic/demo/)。

## 現況與限制

- 相較於 v0.11，Studio 可從搜尋結果直接框選地圖範圍，重畫時可還原原範圍。地點清單有 12 個路網和 2 個台中定位點。公開版含行人模型、街景與材質，車流使用可用統計或道路等級推估。
- Studio 會依車種、地區與車長選用自建外觀。同一路口能看到不同的轎車、休旅車、公車、貨車與兩輪車，也有各地的救護車、警車與消防車。車款比例為顯示設定。詳見[車型、尺寸來源與重現步驟](docs/studio/fleet.md)。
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
