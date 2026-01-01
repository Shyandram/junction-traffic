# 墨爾本標誌式兩段右轉

維多利亞州《Road Safety Road Rules 2017》第 34 條規定，在設有號誌和 hook turn only 標誌的路口右轉時，從左側進入，沿路口左側前進，讓開標示行人穿越處，並在欲進入道路的遠側停等，直到該道路的號誌轉綠再右轉。Transport Victoria 也提醒，轉向前須確認右側沒有仍在移動的車輛。第 35 條允許自行車與電動滑板車在符合條件時選擇一般右轉或 hook turn，第 36 條處理禁止自行車 hook turn 的標誌。[維州現行條文 027 版，第 34–36 條](https://content.legislation.vic.gov.au/sites/default/files/2026-10/17-41sra027-authorised.pdf#page=53) · [Transport Victoria 操作說明](https://transport.vic.gov.au/road-and-active-transport/road-rules-and-safety/hook-turns)

## 合成配置

用共用走廊的編號待轉區配置左側通行路口。北向外側車道通往單一待轉位置，內側車道有北向直行動線。第一段依南北向號誌進入。第二段向東右轉，依欲進入道路的東西向時相，而且要等相鄰直行車清空及出口行人穿越完成。待轉位置在行穿線外。各組的號誌時相、出發時刻、起訖、速度設定和行人請求相同。一般右轉在允許的組別接入內側車道。

| 案例 | 汽車與機車右轉 | 兩輛自行車右轉 |
| --- | --- | --- |
| `signed` 有 hook turn only 標誌 | 左側進入並停等 | 兩輛皆從左側進入並停等 |
| `unsigned` 無上述標誌 | 內側一般右轉 | 固定一輛選擇 hook turn，另一輛一般右轉 |
| `no-bicycle-hook` 禁止自行車 hook turn | 內側一般右轉 | 兩輛皆一般右轉 |

標誌設定由案例明定，透過車道車種權限、可用轉向動線及路徑限制實作。案例的兩段放行採互斥時相，並啟用 `require_new_exit_green`。共用核心另有重疊時相回歸，驗證車輛停妥時若目標方向已有綠燈，會等下一次綠燈。現地標線、電車動線及其他車種另列研究範圍。 [共用待轉區狀態](scenario-step-v0.md#共用走廊的編號待轉區) · [下一次綠燈回歸](../research/corridor-waiting-area.test.mjs)

## 對照結果

每步 0.1 秒。三組均完成相同的 6 車次與 1 次行人穿越。每組核對 1,201 幀，車身逐幀與步間檢查皆為零重疊。

| 案例 | 待轉車次 | 首輛汽車轉向越線 | 最後一輛右轉車離場 |
| --- | ---: | ---: | ---: |
| `signed` | 4 | 19.4 秒 | 93.0 秒 |
| `unsigned` | 1 | 5.4 秒 | 59.0 秒 |
| `no-bicycle-hook` | 0 | 5.4 秒 | 83.0 秒 |

有標誌組的第一輛汽車於 9.1 秒在待轉位置完全停妥。11.5 秒目標方向轉綠後，觀測到 2.0 秒相鄰車流衝突等候及 5.1 秒行穿線占用等候。行人於 18.6 秒完成穿越，汽車於 19.4 秒越過第二段線位。各組的離場差異反映選路、號誌與共同車流下的互相影響，屬此固定合成需求的結果。

## 重跑與匯出

```powershell
node research/corridor-melbourne-hook.mjs
node --test research/corridor-melbourne-hook.test.mjs
node research/corridor-melbourne-hook.mjs --case signed --export .\melbourne-signed
node research/corridor-cli.mjs .\melbourne-signed\manifest.json
```

可將 `signed` 換成 `unsigned` 或 `no-bicycle-hook`，各用新的輸出目錄。重播中的 `box_reserved`、`box_enter`、`box_release` 及 `box_clear` 分別表示保留、停妥、第二段越線與車尾清空。
