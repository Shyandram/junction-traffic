# 待轉區內跨列調位

共用走廊可在 `waiting_areas[].in_box_transfer` 指定跨列方向，例如 `{ "from_channel_id": "west", "to_channel_id": "east" }`，或以陣列指定多個方向。來源與目標列須平行且等高，車位可置中或在合法的列內範圍偏置。模型取兩格的實際位置，目標須在原位置前方，前移量至少等於側移量。編譯器檢查整段保守車身包絡是否落在待轉區內，並排除相交的其他車道、轉向接線及行人路徑。

原列最前的占用車位須完全停妥。若其出口封閉或有實體障礙，且目標列可接收、路徑包絡內沒有障礙，就可從同一進場分岔改選仍能抵達原終點的列。全程保留原車 ID，以連續 S 形軌跡從靜止移至目標並停妥，跨列速率上限為 1.2 m/s。核心在過程中同時保留兩個車位和兩列的保守占用，直到目標列停妥才釋出原車位。

區內車道如在跨列途中封閉，或有外部物件進入保護包絡，會在已提交的位置停止跨列時鐘，保留兩個車位。區外目標出口若在跨列後才關閉，車輛仍留在目標列，依正常第二段號誌、衝突及下游空間的閘門等候。跨列軌跡與封閉暫停屬低速合成模型。現地車位尺寸、方向選擇、控制標線與實際騎士反應列為 **[現地保留]**。

## 固定出口封閉對照

兩組皆從同一分岔進入西列，使用相同的西側出口封閉、號誌和原始終點。機車在 9.6 秒停妥，允許跨列時於 9.7 秒起移、19.6 秒在東列停妥，32.3 秒從東列越過第二段線位。最高跨列速度約 1.20 m/s。

| 案例 | 第二段越線 | 完成原旅次 |
| --- | ---: | ---: |
| `fixed-row` | 53.1 秒 | 62.7 秒 |
| `transfer` | 32.3 秒 | 43.3 秒 |

兩組皆保留原旅次，逐幀與步間車身檢查無重疊。測試另涵蓋目標列已有車輛、西列出口實體障礙、跨列後目標出口延後開放，以及區內車道封閉期間的位置保留。

## 多列競爭共享調位區

同一待轉區同時只核准一輛車跨列。兩列皆符合資格時，以原需求時刻較早者優先，同時刻以原 ID 排序。目標列從最靠後的已占用格之後找下一格，車身掃掠必須避開其餘停妥車輛。在兩列中仍有車進出時，調位等待該動作完成。調位暫停時保留兩個車位和區內核准資格。 [排程與包絡檢查](../research/corridor-waiting-transfer.mjs)

```json
{
  "in_box_transfer": [
    { "from_channel_id": "west", "to_channel_id": "shared" },
    { "from_channel_id": "east", "to_channel_id": "shared" }
  ]
}
```

合成案例有三列五格，共四輛機車。東、西列出口在 19.0–85.0 秒封閉，共享列首格有先到車。西列首車先使用共享列後格，東列首車等到共享列清空後使用首格，接著西列後車使用共享列後格。最後一次調位時，東列車雖遇到第二段綠燈，仍在共享列首格停至車身掃掠清空。調位組高峰保留五格，實際共有四輛車。 [合成回歸](../research/corridor-waiting-contention.test.mjs)

| 車輛 | 跨列時段（秒） | 固定列離場（秒） | 調位組離場（秒） |
| --- | ---: | ---: | ---: |
| 共享列原有車 | — | 45.2 | 45.2 |
| 西列首車 | 19.1–29.8 | 99.7 | 48.4 |
| 東列首車 | 36.4–52.3 | 103.3 | 81.3 |
| 西列後車 | 52.4–67.6 | 106.9 | 84.5 |

兩組四筆旅次都抵達原終點，各 1,251 幀逐幀及步間檢查未檢出重疊。標準 CLI 兩次重播各組均逐位元一致。待轉區的尺寸、相位與封閉時間皆為合成輸入。

以相同四輛車測試五格各自偏置。三次調位從各來源格的實際位置起步，在偏置目標格停妥並保留原 ID。第二段放行時，三輛調位車在原有的目標列內對位區回到中心線，再通過出區動線。兩組都完成旅次，逐幀及步間審計未檢出車身重疊。 [偏置端點、預約與回正測試](../research/corridor-waiting-contention.test.mjs)

```powershell
node research/corridor-waiting-contention-demo.mjs
node research/corridor-waiting-contention-demo.mjs --case scheduled --export .\waiting-contention
node research/corridor-cli.mjs .\waiting-contention\manifest.json
```

## 重跑與匯出

```powershell
node research/corridor-waiting-transfer-demo.mjs
node --test research/corridor-waiting-transfer.test.mjs
node research/corridor-waiting-transfer-demo.mjs --case transfer --export .\waiting-transfer
node research/corridor-cli.mjs .\waiting-transfer\manifest.json
```

`box_transfer_start` 和 `box_transfer_end` 記錄來源及目標列、車位與同一個車輛 ID。跨列影格的 `waiting_area_transfer` 顯示目標列和車位。出區仍用 `box_release` 和 `box_clear`。
