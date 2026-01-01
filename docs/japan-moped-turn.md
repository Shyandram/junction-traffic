# 日本一般原付兩段右轉

日本《道路交通法》第 34 條第 5 項的兩段右轉規定適用於交通管制下的普通路口。雙向道路以本方向所占的道路左側部分計算車輛通行帶，單行道以該道路計算。三條以上通行帶通常採兩段右轉，進口的左右轉專用通行帶也計入。「一般原動機付自転車の右折方法（二段階）」標誌可在較少通行帶時指定兩段右轉，「小回り」標誌可在多通行帶進口指定一般小轉。兩段右轉先沿左側越過路口，停妥並改向後等前方圓形綠燈。原方向的右轉綠箭頭適用於小轉。[日本《道路交通法》第 34 條](https://laws.e-gov.go.jp/law/335AC0000000105#Mp-At_34) · [警察廳《交通の方法に関する教則》第 8 章與信號附表](https://www.npa.go.jp/bureau/traffic/20261106kyousoku.pdf#page=79)

自 2025 年 4 月 1 日起，新基準的一般原付納入總排氣量超過 50、至多 125 cc，且構造上將最高輸出限制為至多 4.0 kW 的合資格二輪車。其轉向規定與既有一般原付相同。本案例將 49 cc 舊制一般原付、明定符合新基準的 125 cc／4.0 kW 一般原付，以及 125 cc／6 kW 普通二輪分開指定，三輛車共用模擬核心的 `motorcycle` 車身模型。法定分類由案例明定。 [警察廳車輛區分說明](https://www.npa.go.jp/bureau/traffic/menkyo/menkyo_nirinsha.html) · [警察廳施行通達](https://www.npa.go.jp/bureau/traffic/menkyo/20250418.pdf)

## 固定需求對照

左側通行合成十字路口含本向圓燈、本向右轉綠箭頭與目的方向圓燈三組獨立時相。三通行帶配置包含右轉專用通行帶。右轉車自同一上游入口出發，依案例分派左側兩段路徑或內側小轉路徑。兩段組共用編號待轉區，停住時面向目的方向，並以 `require_new_exit_green` 等到停妥後的目的方向綠燈。遠側短曲線概化了停車與轉向定位，方向燈操作與原地改向時序屬模型外。路口位置、實際標線、號誌和車種組成標為 **[現地保留]**。 [共用待轉區規格](scenario-step-v0.md#共用走廊的編號待轉區)

| 案例 | 本向通行帶 | 標誌 | 49 cc／125 cc 新基準 | 125 cc 普通二輪及汽車 |
| --- | ---: | --- | --- | --- |
| `three-lanes` | 3 | 無 | 兩段 | 小轉 |
| `two-lanes` | 2 | 無 | 小轉 | 小轉 |
| `two-stage-sign` | 2 | 二段階 | 兩段 | 小轉 |
| `small-turn-sign` | 3 | 小回り | 小轉 | 小轉 |

每步 0.1 秒。四組各完成 6 車次與 1 次行人穿越，1,651 幀的逐幀及步間車身檢查皆為零重疊。

| 案例 | 49 cc 轉向越線 | 125 cc 新基準轉向越線 | 125 cc 普通二輪轉向越線 | 最後一輛右轉車離場 |
| --- | ---: | ---: | ---: | ---: |
| `three-lanes` | 30.0 秒 | 54.2 秒 | 16.8 秒 | 62.0 秒 |
| `two-lanes` | 11.6 秒 | 44.6 秒 | 77.6 秒 | 122.5 秒 |
| `two-stage-sign` | 26.2 秒 | 54.7 秒 | 11.6 秒 | 62.5 秒 |
| `small-turn-sign` | 16.8 秒 | 44.6 秒 | 77.6 秒 | 121.7 秒 |

三通行帶無標誌組的 49 cc 原付於 12.3 秒停妥，在本向右轉箭頭亮起的時窗中有 6.1 秒仍停在待轉格。同一箭頭讓 125 cc 普通二輪於 16.8 秒越線。目的方向在 20.5 秒轉綠，49 cc 原付等行人清空後於 30.0 秒越過第二段線位。表中時間受合成相位、單一待轉格、衝突保護及需求共同影響。

## 重跑與匯出

```powershell
node research/corridor-japan-moped-turn.mjs
node --test research/corridor-japan-moped-turn.test.mjs
node research/corridor-japan-moped-turn.mjs --case three-lanes --export .\japan-three-lanes
node research/corridor-cli.mjs .\japan-three-lanes\manifest.json
```

其餘組別使用表中的案例名稱，各用新的輸出目錄。轉向方法可用第二段 `box_release` 與小轉 `signal_pass` 區分。匯出套件的 `manifest.generation.parameters` 留存標誌、通行帶數、箭頭行向與法定車種標記。
