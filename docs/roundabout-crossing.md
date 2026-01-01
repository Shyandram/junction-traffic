# 圓環出口的汽車、自行車與行人穿越

荷蘭 Tiel 市的 Papesteeg 圓環決議用 B06 及三角形讓行標線讓汽車禮讓獨立自行車道，也分別標記行人穿越。Breda 市在 Emerparklaan 等道路的另一份決議將自行車穿越的讓行標誌設在自行車道，並在 Emerparklaan 設兩段式行人斑馬線。兩個決議各自指定標誌的適用動線。 [Tiel 市決議第 4–8 項](https://zoek.officielebekendmakingen.nl/gmb-2026-8986.html) · [Breda 市決議](https://zoek.officielebekendmakingen.nl/gmb-2025-428941.html)

大不列顛《Highway Code》第 185 條指引駕駛在圓環入口讓右方交通，並依標誌、標線或號誌調整。第 195 條的平行穿越指引建議禮讓等待的行人及自行車，並規定已進入穿越區時必須讓行。左側組以這類設施為情境來源，採下述固定的合成讓行與占用規則。 [《Highway Code》第 185、195 條](https://www.gov.uk/guidance/the-highway-code/using-the-road-159-to-203)

三組共用半徑 16 公尺的單車道圓環、一段 9 公尺的出口接收道，以及間距 5 公尺的自行車和行人穿越。車種權限將自行車引到獨立的自行車道。圓環入口用 `ring-priority` 讓環內車先過，出口用 `crossing-priority` 指定汽車或自行車讓行。行人請求進入穿越區時，核心先等已承諾的車輛清空，並在行人占用穿越區期間阻擋後車進入出口接線。這個保守的設定把兩處穿越包含在同一條受控的汽車接線內。

右側兩組使用同一套幾何，只交換出口的讓行方向。左側組將自行車優先組的車道、接線與行人路徑東西鏡映，使環行方向由逆時針轉為順時針。三組同樣安排 4 輛汽車、2 輛自行車及 1 位行人。需求與速度固定，步長 0.1 秒，每組執行 55 秒。

| 案例 | 自行車穿越區首先進入者 | 接收道尖峰停等車數 | 環道與接收道同時有停等的幀數 | 汽車與自行車最短取樣淨空 | 汽車與行人最短取樣淨空 |
| --- | --- | ---: | ---: | ---: | ---: |
| `cycle-priority` | 自行車，第 112 步 | 2 | 44 | 2.0 秒 | 8.9 秒 |
| `motor-priority` | 環內汽車，第 101 步 | 2 | 0 | 2.0 秒 | 3.9 秒 |
| `left-cycle-priority` | 自行車，第 112 步 | 2 | 44 | 2.0 秒 | 8.9 秒 |

三組都完成全部旅次，且入口首車都有環內車優先的 `yield_wait` 事件。第 211 步自行車優先組的環內汽車等候第二輛自行車，汽車優先組由第二輛自行車等候第一輛進環汽車。自行車優先組的第三輛進環汽車在環道停等 46 幀，其中 44 幀接收道上同時有停等車輛。

取樣淨空用相鄰異類參與者的車身或行人矩形離開、進入同一穿越區的最後與最早取樣幀計算。穿越區是出口寬 3.5 公尺、穿越路徑寬 2 公尺的交集。停等判定採每秒 0.1 公尺以下且有等候原因，接收道尖峰欄包含所有低速車輛。全部組別的 551 幀及有參與者的步間足跡審計均無重疊或未能判定。這組數值屬固定需求及核心規則下的合成結果，現地測量須另外估計視距、流量和不同設施的穿越時間。

```powershell
node research/corridor-roundabout-crossing.mjs
node research/corridor-roundabout-crossing.mjs --case left-cycle-priority --export .\roundabout-left
node research/corridor-cli.mjs .\roundabout-left\manifest.json
node --test research/corridor-roundabout-crossing.test.mjs
```
