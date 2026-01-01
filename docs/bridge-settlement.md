# 橋面下陷、隧道改道與分段重開

用長 10 公尺的局部橋面剖面重播下陷及修復。相對原路面的高程由有正負號的最大位移 (d) 與鏈距決定。對區間起點量得 (s)，剖面為 (z=d\sin^2(\pi s/L))。兩端高程與坡度和原路面相接。在固定車速的近似下，垂直加速度的曲率項由 (v^2 |z''|) 決定，限速以最大曲率及指定加速度上限推導。位移達合成隔離門檻時，封閉該鏈距。 [剖面與通報計算](../research/corridor-bridge-settlement.mjs)

橋跨局部封閉時，同步關閉分岔後的橋面入口。封閉前已在分岔上游的車可改走隧道，已進入橋面的車維持原路線。車身與下陷區重疊的車暫留原位，上游已承諾進橋的車在區間前停等，已駛離下陷區的車繼續通行。隧道回到共用出口前採用合流保留，直到前一方向的車尾清空。 [合成重播生成](../research/corridor-bridge-settlement-demo.mjs)

| 時間（秒） | 最大下陷 | 通行狀態 |
| ---: | ---: | --- |
| 0.3 | 0.005 m | 通報 |
| 0.6 | 0.15 m | 限速 4.109 m/s |
| 5.6 | 0.42 m | 局部封閉並隔離橋面入口 |
| 12.6 | 0.08 m | 入口恢復並限速 5.627 m/s |
| 19.0 | 0 m | 解除通報與限速 |

曝險車從第 56 步到第 125 步保留原位，第 126 步恢復移動。已承諾進橋的車於第 85 步停在下陷區前。上游改道車於第 111 步進入隧道，早於橋面恢復。該車離場步號為 274，基準組受原橋面慢車影響為 291。同一道路下游車、橋下車與同高但獨立的鄰道車，兩組皆於第 115、221、221 步離場。各組八筆旅次都完成，分階段案例 450 幀和 410 個步間區間均未檢出車身重疊。 [合成驗收](../research/corridor-bridge-settlement.test.mjs)

```powershell
node research/corridor-bridge-settlement-demo.mjs
node research/corridor-bridge-settlement-demo.mjs --variant staged --export .\bridge-settlement
node research/corridor-cli.mjs .\bridge-settlement\manifest.json --actions .\bridge-settlement\actions.jsonl
```

標準交通重播採用名義中心線、已推導的限速和封閉。另附 `settlement-profile.json` 保存有正負號的位移鍵格與剖面參數。位移、0.5 m/s² 加速度上限、0.30 公尺隔離門檻和工序時間皆為合成輸入。橋跨承載能力、隧道結構及實車懸吊反應仍需相應模型與量測。
