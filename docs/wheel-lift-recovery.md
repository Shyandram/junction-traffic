# 單軸吊掛、配重與主線復原

事故車後輪保留地面支撐，吊具逐步分擔前軸荷重，再抬升前軸。事故車的吊掛力由後軸的力矩平衡求得。拖吊車另以自身重量、重心及吊點後懸計算前後軸荷重。模型取吊具額定荷重、後軸額定荷重與最低轉向軸荷三種容量的最小值。容量低於起吊需求時保持原位，前輪繼續承重。抬升速度受液壓流量、功率與加速度限制。 [力矩與抬升模型](../research/corridor-wheel-lift.mjs)

合成案例的起吊需求為 9,483 N。未配重時允許的吊掛力為 8,113 N，按起吊需求推算的轉向軸荷比例為 16.34%，低於設定的 20%。加入合成配重後，允許吊掛力為 11,554 N，吊掛期間最低轉向軸荷比例為 24.88%。兩組均抬升前軸 0.42 公尺，最大俯仰約 8.95 度，步進取樣的液壓功率峰值為 1,741 W，低於 1,800 W 上限。

抬升期間的事故車保留整車占用。停妥抬升後，既有受力限制拖行模型保持前軸吊點的平面接合，將車輛拖過路肩至場外。事故車與拖吊車沿用原 ID。主線在兩車當步車身及步間掃掠清空後恢復通行，兩車全部離開映射道路並停妥才移除。 [接管、占用及重播](../research/corridor-wheel-lift-recovery-demo.mjs)

| 量測 | 已配重 | 後續配重 |
| --- | ---: | ---: |
| 抬升完成 | 8.4 秒 | 12.3 秒 |
| 主線車身及掃掠清空 | 16.4 秒 | 20.3 秒 |
| 清出所有映射道路 | 18.9 秒 | 22.8 秒 |
| 停妥後移除 | 22.3 秒 | 26.2 秒 |
| 主線後車離場 | 29.7 秒 | 33.6 秒 |
| 鄰道及高架各車離場 | 17.9 秒 | 17.9 秒 |

後續配重組在 7.5 秒解除起吊限制，較已配重組多等 39 步。兩組逐步守恆，逐幀及步間審計未檢出車身重疊。 [力矩、功率、同需求及掃掠回歸](../research/corridor-wheel-lift.test.mjs)

```powershell
node research/corridor-wheel-lift-recovery-demo.mjs
node research/corridor-wheel-lift-recovery-demo.mjs --condition delayed-ballast --export .\wheel-lift
node research/corridor-cli.mjs .\wheel-lift\manifest.json --actions .\wheel-lift\actions.jsonl
```

匯出另附 `wheel-lift-forces.jsonl`，保存吊掛階段的軸荷、吊掛力、抬升與功率，標準交通重播兩次 501 幀逐位元一致。配重對照沿用合計質量的拖行模型。

## 拖行時的軸荷轉移

拖行組可逐軸求解支撐力。以兩車後輪接地點取力矩，使用車體重心高度、吊點高度、加速度與滾動阻力求吊點的縱向力和垂直支撐力。拖吊車以後軸驅動、前後軸按軸荷分配煞車力。限值包含吊具額定荷重、後軸額定荷重、轉向軸最低比例及彎道內的逐軸輪胎合力。停住時的軸荷回到靜態吊掛解。 [軸荷算式](../research/corridor-wheel-lift.mjs) · [力矩與輪胎回歸](../research/corridor-wheel-lift.test.mjs)

兩組使用同一合成低抓地條件，抓地係數為 0.12，起吊完成時刻及相鄰道路需求相同。

| 拖行模型 | 主線清空 | 後車離場 |
| --- | ---: | ---: |
| 固定有效車重 | 19.4 秒 | 32.7 秒 |
| 逐軸荷重 | 17.0 秒 | 30.3 秒 |

逐軸組拖行時的轉向軸荷重最低占 24.7%，後軸峰值約 39.46 kN。步間車身無重疊，鄰道和高架車輛離場時刻相同。此組採平路、低速固定半徑與準靜態力矩平衡。實際容量及輪胎抓地列為 **[現地保留]**。

```powershell
node research/corridor-wheel-lift-recovery-demo.mjs --compare-axles
node research/corridor-wheel-lift-recovery-demo.mjs --condition axle-load --export .\wheel-lift-axles
```

`axle-load` 的力側檔另保存拖行各步的三個接地軸荷、吊點力、驅動力及制動力。

## 懸吊暫態與左右輪荷

`axle-suspension` 在同一路線加入臨界阻尼的前軸荷重轉移與兩車側傾。C++ 依加速、巡行、煞停與靜止等各階段連續取樣。前軸荷變化會調整後驅牽引及煞車分配的限制。左右輪荷使用等效側傾力矩與輪距，在各接地車軸內守恆。重播使用兩車的側傾角，力記錄保留拖吊車俯仰診斷與六個接地輪荷值。 [力學模型](../research/corridor-wheel-lift.mjs)

Release 模組跑完 500 步。最大左右輪荷差約 902 N，最小單輪荷重約 4.02 kN，故障車與拖吊車均完成清除。場景保持平路、低速固定半徑及吊點垂直力準靜態假設。吊點高度固定，拖吊車俯仰只記錄在力資料中。坡面、離地後側翻及懸吊實測仍屬後續工作。

```powershell
node research/corridor-wheel-lift-recovery-demo.mjs --condition axle-suspension
node research/corridor-wheel-lift-recovery-demo.mjs --condition axle-suspension --export .\wheel-lift-suspension
```
