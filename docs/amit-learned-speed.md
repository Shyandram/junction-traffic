# AMIT-SI 縱向速度模型與留出驗證

以桃園 A03-01 的空拍軌跡擬合汽車與機車各一個 Ridge 線性模型，分別使用 796 和 979 筆樣本。預測目標為約 0.5005 秒的縱向速度變化。特徵是當前速度、前後車相對速度、淨距、車頭至停止線的投影距離及當前燈色。採用既有進口範圍與前車配對，限有上游量測且軌跡標為 A 進口至 C 出口的汽機車。缺幀、換前車、燈色切換都會中斷樣本，半秒速度差絕對值超過 6 m/s 也會排除。相鄰樣本的預測窗可重疊，表中的樣本數為時間點數。 [桃園資料與測線](amit-calibration.md) · [高雄資料與測線](amit-cross-site.md)

## 留出資料的短期速度預測

固定 A03-01 擬合的權重，依車種及燈色檢查訓練是否有資料，並要求各項特徵落在同車種訓練集的個別最小與最大值之間。比較僅使用兩種預測共有的樣本，基準假設半秒後維持當前速度。合計誤差依覆蓋樣本數加權。

| 留出片段 | 後車 | 覆蓋樣本 | 平均絕對誤差 m/s，維持原速 → 模型 |
| --- | --- | ---: | ---: |
| 桃園 A03-02、A03-03 | 汽車 | 1,621／2,276（71.2%） | 0.226 → 0.202 |
| 桃園 A03-02、A03-03 | 機車 | 835／912（91.6%） | 0.415 → 0.347 |
| 高雄 A04-01 至 A04-03 | 汽車 | 8,346／20,727（40.3%） | 0.217 → 0.212 |
| 高雄 A04-01 至 A04-03 | 機車 | 10,065／16,963（59.3%） | 0.394 → 0.323 |

## 同需求閉環比較

兩組共用同一場景、實測入場時間與速度、既有號誌、相同的汽車 13 m/s 和機車 14 m/s 巡航參數，以及 `leader-braking-v1` 跟車。模型組只在有被覆蓋的前車配對且半秒預測減速超過 0.15 m/s 時，將預測換算成一步的速度上限。其餘交回規則層。跟車、路權、燈色、可用煞車力照原有安全檢查執行。 [策略介面](synchronous-boundary.md#路徑條件式速度策略)

五個片段中，汽車與機車出口計數及安全煞車次數都和純規則組一致。桃園兩段綜合誤差各增加不到 0.000001，高雄三段分數相同。A04-03 在原始軌跡量到 72 輛汽車和 236 輛機車過出口，閉環兩組都是 45 輛和 161 輛。這顯示此版本有短期預測訊號，但未提高閉環重現程度。資料跨兩個路口，場景簡化為單一 A→C 直行動線，未重建所有高雄側向通行與轉向互動。模型維持選用，純規則仍為預設。

## 離線重跑

使用 AMIT-SI 4.3 的 A03 與 A04 附件。實測原始影像由交通部運輸研究所提供，資料由 Wong 與 Kuo 發布。來源及雜湊見 [AMIT 跨場址資料](amit-cross-site.md)。命令假設原始 ZIP 已解開到專案內同名的資料夾。

```powershell
$root = Join-Path $PWD '.verification/amit-speed-policy-v1'
$gates = @{}
foreach ($path in 'research/fixtures/amit-a03-following-gates.json','research/fixtures/amit-a04-dividers.json') {
  $rows = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json -AsHashtable
  foreach ($row in $rows.GetEnumerator()) { $gates[$row.Key] = $row.Value }
}
$gateFile = Join-Path $root 'gates.json'
$gates | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $gateFile -Encoding utf8
$prefixes = @('A03-01','A03-02','A03-03','A04-01','A04-02','A04-03') | ForEach-Object {
  Join-Path $root ($_.Substring(0,3) + '/' + $_)
}
$out = Join-Path $root 'A03-02-policy'
node research/amit-speed-policy-cli.mjs @prefixes --speeds-mps 13,14 --release 4.3 --upstream-gates $gateFile --export-holdout $out
node research/corridor-cli.mjs (Join-Path $out 'manifest.json') --actions (Join-Path $out 'actions.jsonl')
```

`--export-holdout` 是選填的新目錄。匯出的同步動作已寫入實際速度上限，A03-02 場景可離線取得 7,183 幀。兩次重播位元組相同。原始資料、權重報告與含軌跡衍生需求的匯出場景留在本地。 [模型訓練與留出測試](../research/amit-speed-policy.test.mjs)
