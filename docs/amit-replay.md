# AMIT-SI 實測離線重播

Junction 已用桃園中壢新中北路／榮民路／榮民南路的 AMIT-SI `A03-01` 驗證實測輸入。資料由 Wong 與 Kuo 在陽明交大 Dataverse 發布，原始空拍由交通部運輸研究所提供。附件為 Dataverse **4.3 版**、資料格式 **v1.3**，採 **CC BY-NC 4.0**。本處的通過量為 Junction 對資料的衍生計數。 [資料記錄與條款](https://dataverse.lib.nycu.edu.tw/dataset.xhtml?persistentId=doi%3A10.57770%2F2SFJ2G) · [A03.zip 附件](https://dataverse.lib.nycu.edu.tw/file.xhtml?fileId=8793&version=4.3) · [資料說明](https://dataverse.lib.nycu.edu.tw/file.xhtml?fileId=8791&version=4.3) · [欄位規格](https://dataverse.lib.nycu.edu.tw/file.xhtml?fileId=8792&version=4.3)

從發布處取得並解開 `A03.zip`。驗收使用的壓縮檔 MD5 為 `265654ceacd22debd3532e0a6de19744`，SHA-256 為 `675270e5f154afeb2d0b3e42ac8882d734a1189319962515f6a3610e1f53976b`。命令的檔名前綴連到同組 `_TRJ.csv`、`_linemarking.csv` 和 `_signal.csv`，可在沒有網路的環境執行。

```powershell
# 整段重播並量測實測快照和車速分布
node research/amit-replay-cli.mjs .\A03\A03-01 --release 4.3

# A 進口往 C 出口，朝圖像局部 +X 方向穿越有限長停止線
node research/amit-replay-cli.mjs .\A03\A03-01 --release 4.3 --approach A --exit CO --toward 1,0

# 以共用 JSONL 取同一幀的俯視，圖上顯示停止線、出口線與在場代理
node research/amit-replay-cli.mjs .\A03\A03-01 --release 4.3 --stream | node research/view-scene.mjs --tick 600 --view top | Set-Content -Encoding utf8 amit-a03-600.svg
```

## 第一個實測檢查

`A03_metadata.docx` 記載 2021-08-10 上午 07:46:43 開始。這組 CSV 有 8,306 個來源影格、450,972 筆觀測及 2,091 條來源軌跡，包含 479 條汽車與 1,109 條機車軌跡，其餘為其他來源類別。重播時間步長為 100,100,100 ns，約為 29.97 fps 原影像每三幀抽一幀。來源時間欄位的小數取捨留在快照中，片段長度約 831.431 秒。原始號誌區間轉為步進時間，片尾最後五步無來源相位，保留未知狀態。 [A03 與來源說明](https://dataverse.lib.nycu.edu.tw/file.xhtml?fileId=8793&version=4.3) · [欄位規格](https://dataverse.lib.nycu.edu.tw/file.xhtml?fileId=8792&version=4.3)

| A 進口往 C 出口 | 帶有行向標籤的來源軌跡 | 可由連續車頭觀測確認越線 |
| --- | ---: | ---: |
| 汽車 | 42 | 42 |
| 機車 | 119 | 110 |

以連續兩幀的原始車頭座標確認方向和有限線段相交，同一來源軌跡只計一次。`in`／`out` 標籤會保留在代理上，無法確認幾何越線的軌跡獨立計數。這可建立同一時段的通過量基準，後續比對閉環還需同一地點的車道、轉向拓撲與實測需求。

地圖使用公尺制局部平面，來源 Y 向下轉為 Y 向上，保留相對位置。地理方位尚未配準，高程採平面假設。號誌只保留來源註記和有效窗口，停止線與轉向路徑尚需驗證。車頭／車尾位置及車長各自保存，軌跡缺段拆為不同重播代理並保留原 ID。來源文件另指出行人、自行車、短間隔航向、加速度及軌跡連續性的限制。現地流率比較應固定樣本、觀測線、方向和有效窗口，並將缺測及遮蔽單獨呈現。 [實務驗證流程](traffic-problem-validation.md)

A03 另有同一行向的閉環試跑，從可觀測的上游抵達輸入需求，固定參數後檢查兩個保留片段的下游結果。 [閉環對照與重跑](amit-calibration.md)

## 同向前後車減速時序

`amit-braking.mjs` 使用 A 進口停止線至 C 出口的方向，篩選車心位於停止線前 2 至 70 公尺且車身大致同向的汽機車。從同進口車輛中找前方最近的候選車，要求橫向車心差不超過 1.25 公尺，縱向淨距 1 至 30 公尺。配對觀察限兩輛都標註為 AI→CO。縱向速度若比約 0.5 秒前低至少 1.25 m/s，且上一幀尚未達門檻，即記一個減速樣點。領先車窗初速度須達 5 m/s，後車在觸發時須達 4 m/s。前後車配對在觸發前後須保持連續，從前車達門檻起追蹤後車最多 2 秒。

| A03 片段 | 後車達門檻 | 完整觀測且未達門檻 | 觀測中斷或配對消失 |
| --- | ---: | ---: | ---: |
| 01 | 7 | 0 | 16 |
| 02 | 3 | 1 | 8 |
| 03 | 0 | 2 | 7 |

10 次可觀測的後車減速中，6 次發生在前車觸發時為紅燈的情形，且 8 次是機車跟隨機車。兩個有可觀測機車配對的片段，其樣點間隔中位數分別約為 0.2 和 0.1 秒。樣點同幀只表示時序在來源解析度下無法分開。這套方法沒有直接逐車道標定，且兩車可能同時因號誌或前方隊列減速。因此這批資料只提供觀測時序與覆蓋率，還不足以校正雙車道合成實驗中的汽車跟車反應。 [自車降速合成對照](synchronous-boundary.md#自車降速對照) · [原始 A03 附件](https://dataverse.lib.nycu.edu.tw/file.xhtml?fileId=8793&version=4.3)

```powershell
node research/amit-braking.mjs .\A03\A03-01 .\A03\A03-02 .\A03\A03-03 --release 4.3
```
