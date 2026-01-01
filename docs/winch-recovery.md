# 錨點限力與絞盤清道

合成絞盤車先停到通行區外，再沿水平索線將同一輛失能車橫向拖移 8 公尺。事故車車身維持原航向，輪胎橫向滑動以庫侖摩擦近似。絞盤先收完空繩，再施加張力。可用張力為絞盤、索線和錨點三者上限的最小值，須超過靜摩擦力才會起滑。起滑後，張力與滑動阻力的差決定加速度。達捲線速度後以平衡滑動阻力的張力定速，接近終點時卸除張力，靠摩擦滑停。 [運動與做功計算](../research/corridor-winch-pull.mjs)

兩組同用 1,500 公斤事故車、0.36 靜摩擦係數、0.27 滑動摩擦係數及 0.8 m/s 捲線速度。起滑所需張力為 5,297.4 N。足夠組的錨點上限為 8,500 N。補強組起初上限為 5,000 N，絞盤收完空繩後停滯 44 個樣點，第 125 步模擬補強至 8,500 N。兩組各做功 31.78 kJ，與滑動摩擦耗能相同。

兩車掛接及移除事件保留兩者原 ID。共用交通核心以整個車身和步間掃掠計算占用。後車在主線清空後續行，事故車仍穿越路肩，兩車清出所有映射道路並停妥後才從模擬清除。兩組最後都維持五筆原始旅次的守恆，逐幀及掃掠審計未檢出車身重疊。

| 量測 | 足夠錨點 | 後續補強 |
| --- | ---: | ---: |
| 主線車身及掃掠清空 | 11.7 秒 | 16.1 秒 |
| 清出所有映射道路 | 15.9 秒 | 20.3 秒 |
| 場外停妥並移除 | 18.5 秒 | 22.9 秒 |
| 主線後車離場 | 27.8 秒 | 32.2 秒 |
| 鄰道及高架各車離場 | 17.9 秒 | 17.9 秒 |

```powershell
node research/corridor-winch-recovery-demo.mjs
node research/corridor-winch-recovery-demo.mjs --condition reinforced-anchor --export .\winch-recovery
node research/corridor-cli.mjs .\winch-recovery\manifest.json --actions .\winch-recovery\actions.jsonl
```

匯出另附 `winch-forces.jsonl`，保存每步空繩、容量、張力、位移、速度、做功及占用。500 步的合成復原含初始影格共 501 幀，標準 CLI 兩次重播逐位元相同。平路、索線方向、錨點容量及補強時間是合成輸入。索線作為獨立障礙的占用、錨點滑移、繩索彈性、吊具和作業人員安全仍需另行建模及現地驗證。 [模型及重播回歸](../research/corridor-winch-pull.test.mjs)

## 拖吊與絞盤並行清道

同一主線有兩處事故車。上游以絞盤橫拖，下游以固定連桿轉進路肩。作業調度器保留各自的工作區、開始步、運動和清除狀態。工作區有交疊的作業依順序取得使用權，力模型可在分隔的工作區同一步執行。設備和負載保留原 ID。每步的車身掃掠須位於各自作業區，並由共用道路核心合併占用。各組停妥且當步掃掠均已清出道路後，才於下一步解除掛接並移除。 [作業調度](../research/corridor-recovery-operations.mjs)

500 步的合成場景中，兩組在第 73 步開始，同時作業 156 步。絞盤因錨點容量不足停滯的 44 步內，另一組持續拖行。主線第 181 步清空，絞盤組與拖吊組分別於第 229、236 步移除，後車第 397 步離場。7 筆原始旅次全部離場或清除，車身掃掠無重疊。工作區、錨點補強與低抓地是場景輸入。交錯的索線、共用設備和共用工作區內的協同受力仍待建模。 [場景](../research/corridor-parallel-recovery-demo.mjs)

```powershell
node research/corridor-parallel-recovery-demo.mjs
node research/corridor-parallel-recovery-demo.mjs --export .\parallel-recovery
```

匯出附 `parallel-recovery-forces.jsonl`，按作業 ID 記錄每步張力、牽引力、位移及道路占用。
