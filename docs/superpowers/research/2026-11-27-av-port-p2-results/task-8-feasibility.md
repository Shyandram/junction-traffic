# AV P2 Task 8 可行性檢查（Step 4a）

2026-11-30。100 km、C-154 開啟的 JS 雜湊執行在 tick 83,331 到達終點。窗口溢出 0、守恆違反 0，卸載的 F10 趟次中沒有一趟曾在自車前方。最長延後與暫停交接都是 18 ticks。四項停止條件都未觸發，因此 Step 4 的正式量測照計畫執行。 [Task 8 計畫](../../plans/2026-11-27-av-port-p2.md#task-8-m4-long-runs-t1t5-verdicts-t6-proposal)

這份紀錄取代 2026-11-28 未提交的同名草稿。草稿在未提交的程式碼上、1 分鐘負載 8.6 時執行，並依當時「卸載 ≤ 25%」的閘門停止。2026-11-30 使用者就 C-151／C-153 決定接受在自車後方卸載，閘門改為「沒有任何卸載趟次曾在自車前方」，卸載比例只報告。草稿另附的私有探針（固定終點串流、隱式 FIFO 等）只存在本機 `.verification/av-p2/`，沒有進入這次的程式，也不屬於本閘門。

## 停止條件

| 條件 | 門檻 | 100 km 實測 | 結果 |
| --- | --- | ---: | --- |
| 窗口溢出（`EgoWindowOverrun`） | 0 | 0 | 未觸發 |
| 卸載趟次曾在自車前方 | 0 | 0（曾在前方 15 趟，皆未卸載） | 未觸發 |
| `seam_hold.max_ticks` | ≤ 300 | 18 | 未觸發 |
| `max_deferred_ticks` | ≤ 300 | 18（連續 18） | 未觸發 |

## 100 km 可行性執行

| 項目 | 數值 |
| --- | ---: |
| 終止 | `goal_reached`，tick 83,331 |
| 自車距離／世界模擬時間 | 100.034 km／8,333.1 s |
| F10 請求（不含自車）／卸載 | 1,336／1,289（96.48%，只報告） |
| 換窗延後段數／最長／終止時仍在延後 | 215／18 ticks／0 |
| 跨換窗索引的最長連續延後 | 18 ticks |
| 暫停交接段數／最長／合計（C-154） | 215／18 ticks／2,075 ticks |
| 最大載入區塊數 | 12 |
| 觀測不完整的 tick 數 | 0 |

執行條件：`node port/measure/m4-long-run.mjs --km 100 --mode hash --planner B-RULE --seed 1`，commit `0d468e0`，`git_dirty` false。Node v24.22.3、JS 後端，綁在 CPU 2，開始時負載 1.39／1.39（1 分鐘／5 分鐘）。執行期間由互斥守衛確認沒有其他 `node --test` 或量測程序。

- `scenario_sha256` `c7af3b41b93d3b9f42209e1d73d607bc20820d6c3cf3308261f64f64ffd61225`
- `frames_sha256` `2cad299e289a520cd784eda41c7c1f8d9c1356c8bfac3c8ec4f463e6fed63c5f`
- `actions_sha256` `8704c193bc35f5ba09426975aff7b97fefa600ce3c3ffc6dbf9912629f42e7e8`

影格雜湊與 11-28 草稿相同。新加的 `inletHold` 選項只在設為 false 時寫入設定，所以預設執行不受影響。Step 4 的三次 JS、三次原生 100 km 雜湊執行都重現這三個雜湊。 [紀錄](records/m4/feasibility-100km-hash-js.json)

延後有兩種量法，兩者都列出：`max_deferred_ticks` 按單一換窗索引計，並計入終止時仍在進行的延後；`max_continuous_deferred_ticks` 跨索引累計，直到延後中斷為止。

## C-154 關閉的 10 km 對照（裁定 P2-T5c）

使用 Task 5 的開放道路種子 47、自車請求 tick 800，只把 `ego.inletHold` 設為 false。

| 項目 | 數值 |
| --- | ---: |
| 終止 | `engine_error`：`EgoWindowOverrun`，tick 4,920 |
| 終止時自車前緣距微觀出口 | 2.096 m（5.197 km 處） |
| 終止時仍在延後的單一索引 | 327 ticks |
| 跨索引連續延後 | 661 ticks |
| 暫停交接 | 0 次 |
| F10 請求／卸載 | 84／17，無一曾在自車前方 |
| 觀測不完整的 tick 數 | 78 |

這重現 Task 5 在 tick 4,920 的溢出，也和草稿約 660 ticks 的連續受阻一致。C-154 關閉時，入口隊列擋住換窗，窗口追不上自車。停止條件只適用於 100 km 可行性執行，這個對照只報告。 [紀錄](records/m4/contrast-c154-off-10km-hash-js.json)

## 待簽核依賴

100 km 執行依賴 C-151、C-152、C-153、C-154；對照依賴 C-151、C-152、C-153（C-154 關閉）。C-154 仍待簽核，這不是停止條件。 [C-154 規則盤點](../2026-11-26-g27-rule-inventory.md)
