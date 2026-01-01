# 加州與魁北克的紅燈右轉對照

加州 DMV 將圓形紅燈與方向紅箭頭分開。圓形紅燈在無禁轉標誌時，須先於停止線停妥、讓行並確認可安全右轉。右轉紅箭頭使同一動線繼續停等。 [加州 DMV 號誌與路權](https://www.dmv.ca.gov/portal/handbook/california-driver-handbook/laws-and-rules-of-the-road/#traffic-control)

魁北克允許在完成停車並讓行後紅燈右轉。地區規則在蒙特婁島適用，個別路口也可依法以標誌指定禁轉時段。 [魁北克道路安全法 §359.1–359.2](https://www.legisquebec.gouv.qc.ca/fr/document/lc/C-24.2) · [禁轉行政區規則](https://www.legisquebec.gouv.qc.ca/fr/document/rc/C-24.2%2C%20r.%209.1) · [魁北克政府號誌例外](https://www.quebec.ca/transports/circulation-securite-routiere/regles-conseils-vehicules/intersections/virage-droite-feu-rouge)

## 同一需求下的結果

每組採相同右側通行幾何、燈相及 7 筆需求，包括 4 輛右轉汽車、1 輛優先汽車、1 輛優先自行車及 1 位行人。一步為 0.1 秒。表格依四輛右轉車的需求先後顯示車頭通過停止線的時刻。轉向在第 46 秒轉綠，時段標誌在第 9 秒起至第 30 秒前禁轉。

| 案例 | 常亮紅燈顯示 | 右轉車越線時刻（秒） | 紅燈右轉 |
| --- | --- | --- | ---: |
| `california-circular` | 圓形 | 6.8、17.3、29.2、38.2 | 4 |
| `california-arrow` | 右轉箭頭 | 46.1、52.7、59.3、65.9 | 0 |
| `quebec-unrestricted` | 圓形 | 6.8、17.3、29.2、38.2 | 4 |
| `quebec-montreal` | 圓形 | 46.1、52.7、59.3、65.9 | 0 |
| `quebec-timed` | 圓形 | 6.8、30.2、36.8、43.4 | 4 |

圓形紅燈無禁轉的兩組中，第一輛右轉車讓優先汽車 14 步，第二輛因行人等待 48 步，第三輛讓自行車 13 步。優先車進入移動路徑後，仍要等原有衝突與出口空間放行。可紅燈右轉的組別中，第一輛轉向車先保留衝突區，行人延至第 17.2 秒離開穿越線。兩個全程禁轉組的行人於第 15.5 秒離開。時段組在禁轉結束後第 301 步記錄重新停妥，第 302 步越線。所有案例均完成 7 筆需求，逐影格與步間檢查皆無重疊，步間檢查無未決區間。

## 場景欄位與重跑

`signal_groups[].red_display` 可設為 `circular` 或 `arrow`，並隨觀測中的常亮 `red` 發布。`map.right_turn_on_red[]` 依動線指定控制，需繫結到有停止線的號誌右轉動線。核心以進出口車道在平面的局部方向驗證右轉。`priority_movement_ids` 指定要預判的車輛及自行車路徑，搭配 `min_gap_s` 與 `priority_lookahead_m`。行人依場景既有穿越衝突占用控制。

`regional_prohibition: true` 在整個場景套用地區禁轉，`prohibited_intervals` 則採 `[tick, until_tick)` 模擬標誌的有效時段。合成場景直接指定這些輸入，由場景作者對應行政區及時間，步界線與號誌使用相同的 `decision_tick`。紅燈放行仍須滿足完整停車、預判讓行、穿越區清空、衝突保留及下游空間。核心以一個靜止模擬步確認完全停車，發布 `right_turn_on_red_full_stop`。其後的 `signal_pass` 記錄 `entry_source: right_turn_on_red` 及 `full_stop_tick`。原有腳本化闖紅仍會發布 `vehicle_signal_violation`。此合成驗收使用固定較小需求、右轉汽車與單一穿越，間隙與預判距離為場景參數。

```powershell
node research/corridor-right-turn-on-red-demo.mjs
node research/corridor-right-turn-on-red-demo.mjs --case quebec-timed --export .\right-turn-timed
node research/corridor-cli.mjs .\right-turn-timed\manifest.json
node --test research/corridor-right-turn-on-red-demo.test.mjs
```

比較報告重跑兩次位元組相同。由匯出套件離線重播 `california-arrow` 和 `quebec-timed`，各得 852 筆串流記錄，兩次重跑各自位元組相同。
