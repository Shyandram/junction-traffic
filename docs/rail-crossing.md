# 平交道的列車時窗、道路清空與回堵

帶警鈴或遮斷器的台灣平交道在設備開始告警時禁止新車進入，已進入的車應迅速離開。前車駛離足夠距離後，後車才能進入。台灣案例可配置 15 km/h 的接近速度。FHWA 的平交道手冊也把軌道清空範圍與下游儲車空間分開，供場景量測與跨法域比較。 [道路交通安全規則第 104 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040013&flno=104) · [設置規則第 209 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040014&flno=209) · [FHWA 平交道及下游儲車](https://highways.dot.gov/safety/hsip/xings/highway-rail-crossing-handbook-third-edition/chapter-2-engineered-treatments-2)

## 設定與事件

在 `map.json` 增加 `rail_crossings`。道路側每個受管制方向用既有 `movements` 的一條連接線表示。入口是停止界線，出口是受保護路段的末端。上下層道路只在確實穿越軌道時綁定。示例中的數值為合成條件。

```json
{
  "rail_crossings": [{
    "id": "rail",
    "movement_ids": ["across"],
    "approach_speed_mps": 4.166666666666667,
    "exit_buffer_m": 1,
    "trains": [
      { "id": "train-a", "warning_tick": 15, "enter_tick": 75, "exit_tick": 110, "reopen_tick": 130 },
      { "id": "train-b", "warning_tick": 105, "enter_tick": 138, "exit_tick": 155, "reopen_tick": 165 }
    ]
  }]
}
```

- 四個時點以場景步數記錄。區間左閉右開，依次為告警、列車占用及清空後等待。省略 `reopen_tick` 時於 `exit_tick` 開放。同一平交道的列車時窗可以重疊，只要還有任一限制便維持封閉。`observation.rail_crossings[]` 公布 `id`、`phase` 及當步實際占用的 `train_ids`。`phase` 為 `open`、`warning`、`occupied` 或 `recovery`。有列車占用時優先公布 `occupied`，等待另一列車時優先公布 `warning`。
- 平交道使用**目標步**的狀態。關閉只攔尚未越過停止界線的車。已進入的車維持道路運動及避碰。放行需要受保護路段通暢，並留足全車長度、選填 `exit_buffer_m` 和對前車的正常間距。出口近端若有紅燈、停止標誌等正在生效的管制，依該停止點檢查儲車空間。
- `rail_crossing_phase` 記狀態轉換，`rail_crossing_enter` 記道路車進入，`rail_crossing_train_enter` 記列車抵達。一列車進入時會檢查前一步尚占用連接線的車身及本步先回報的物理占用。包括車心已離開但車尾尚在受保護路段的長車。若當時有占用，發出 `rail_crossing_train_conflict` 並列出代理 ID。此事件代表軌道路段曝險，撞擊點、力學接觸和其後位移由物理端提供。
- 可選填 `approach_speed_mps`。依代理可用煞車與路面抓地估計接近速度，適用至車尾離開。較高初速仍需要足夠的煞車距離。

多軌平交道可選填 `track_bands`。每個軌道有 `id` 和一或多個 `ranges`，每段包含 `movement_id`、`start_s_m`、`end_s_m`，以道路連接線入口起算三維里程。每條道路動線至少屬於一個軌道範圍。列車選用其中的 `track_id`，抵達時只檢查該軌的道路車身區間及實體物件投影。沒有分軌設定時，曝險仍按整個道路連接線檢查。分軌場景的 `rail_crossing_train_enter`、`rail_crossing_train_conflict` 會帶 `track_id`，觀測另列 `occupied_track_ids`，表示當步有列車的軌道。共同的告警和道路儲車限制照常適用。

## 合成配對與離線重播

```powershell
node research/corridor-rail-crossing-demo.mjs
node research/corridor-rail-crossing-demo.mjs --variant two-trains --export .\rail-crossing
node research/corridor-cli.mjs .\rail-crossing\manifest.json
```

相同三趟旅次和 0.1 秒步長下的比較如下。高架車四組皆於 13.3 秒離場。

| 案例 | 後車進入平交道 | 後車總延誤 | 列車抵達曝險 |
| --- | ---: | ---: | --- |
| 基準，無列車或新增出口路障 | 6.3 秒 | 0 秒 | 0 |
| 兩列車告警重疊 | 16.5 秒 | 10.2 秒 | 0 |
| 出口臨時有障礙物 | 13.1 秒 | 6.8 秒 | 0 |
| 列車提前抵達，首車尚未清空 | 6.3 秒 | 0 秒 | 2.0 秒，1 輛 |

## 下游道路號誌的清空聯鎖

接近列車的通知可暫停下游路口的固定號誌計畫，依序移交路權、放行清空方向，最後再復歸。列車時間表仍控制平交道入口，清空綠燈只適用於平交道出口之後的路口動線。兩列車的聯鎖試驗採告警和道路號誌同時啟動。 [FHWA 平交道與道路號誌協調](https://highways.dot.gov/safety/hsip/xings/highway-rail-crossing-handbook-third-edition/chapter-2-engineered-treatments-2)

在平交道項目內加上 `signal_preemption`。`clearance_signal_group_id` 控制直接接續平交道出口的動線。`hold_signal_group_ids` 包含所有已宣告與清空動線衝突的群組。三個正整數 `yellow_ticks`、`transfer_all_red_ticks` 與 `release_all_red_ticks` 設定移交黃燈及兩次全紅。收到通知時，原本允許通行的汽車群組先轉黃，再全紅，之後只給清空方向綠燈。重疊通知共用同一次移交。管制結束後，清空方向先轉黃再全紅，接著回到固定計畫。這些設定適用於使用場景內固定號誌計畫的控制群組。

列車可選填非負整數 `preemption_tick`，並須滿足 `preemption_tick <= warning_tick`。省略時，道路號誌通知和告警同時啟動。提前通知只改變道路號誌開始移交的步次。平交道的警鈴、入口管制、列車到達及復開仍依原時窗。重疊的道路號誌通知依通知時點排序後合併，先發出的通知可以來自較晚抵達的列車。 [FHWA 同時與提前通知](https://highways.dot.gov/safety/hsip/xings/highway-rail-crossing-handbook-third-edition/chapter-2-engineered-treatments-2)

`rail_signal_preemption_phase` 發布 `yellow`、`all_red`、`clearance`、`release_yellow`、`release` 或 `inactive`。觀測中的 `rail_crossings[].signal_preemption.command_overrides` 反映發出的指令。畫面上的燈色使用 `observation.signals`，已有的硬體故障與保護輸出仍可改變實際燈色。合成回歸中，下游燈卡紅時，即使清空指令為綠，列車抵達仍會回報曝險。

| 同一批旅次與列車 | 無聯鎖 | 有聯鎖 |
| --- | ---: | ---: |
| 大型車車尾出軌 | 25.5 秒 | 3.9 秒 |
| 列車抵達時軌道仍有車 | 2 次 | 0 次 |
| 後方汽車進入平交道 | 27.3 秒 | 18.5 秒 |
| 側路汽車完成旅次 | 12.9 秒 | 27.3 秒 |
| 高架汽車完成旅次 | 13.3 秒 | 13.3 秒 |

兩組大型車同於 0.4 秒進入軌道，下游號誌之後才轉紅。聯鎖組於 2.5 秒開清空綠燈，列車於 7.5 與 14.8 秒抵達，18.5 秒解除最後的平交道管制。配對量到側路增加 14.4 秒。號誌時間、車輛尺寸及地圖均用合成條件，現地仍要核對控制器、實際清空距離與排隊。

```powershell
node research/corridor-rail-crossing-demo.mjs --compare-preemption
node research/corridor-rail-crossing-demo.mjs --variant preemption-on --export .\rail-preemption
node research/corridor-cli.mjs .\rail-preemption\manifest.json
```

### 短告警的提前通知對照

兩組使用相同車輛、名義號誌程序和一列車。平交道在 3.4 秒告警、4.6 秒有列車進入、9.0 秒重新開放。提前組把道路通知設為 1.5 秒，比平交道告警早 1.9 秒。

| 指標 | 同時通知 | 提前通知 |
| --- | ---: | ---: |
| 下游清空綠燈開始 | 4.4 秒 | 2.5 秒 |
| 大型車車尾離軌 | 6.9 秒 | 3.9 秒 |
| 車尾離軌至列車抵達的餘裕 | −2.3 秒 | 0.7 秒 |
| 列車抵達時軌道仍有車 | 1 次 | 0 次 |
| 後車進入平交道 | 9.0 秒 | 9.0 秒 |

兩組下游側路車均於 17.8 秒完成。表中餘裕以步末車尾位置和列車時窗計算，合成案例的通知與燈號時距仍需現地控制與逐車軌跡校核。

```powershell
node research/corridor-rail-crossing-demo.mjs --compare-notice
node research/corridor-rail-crossing-demo.mjs --variant short-advance --export .\rail-advance
node research/corridor-cli.mjs .\rail-advance\manifest.json
```

### 清空綠燈期間的入口預號誌

`signal_preemption.hold_entry_movement_ids` 可指定同一平交道內一或多條受入口預號誌管制的道路動線。下游發出清空綠燈指令時，核心禁止這些動線的新車越過軌道入口。已越線車輛依既有道路控制繼續行駛。平交道告警時，鐵路入口管制優先。道路號誌進入復歸後，車輛仍需通過平交道相位及下游儲車空間檢查。此模型將入口預號誌設在平交道既有停止界線。 [FHWA 平交道預號誌與隊列管理](https://highways.dot.gov/safety/hsip/xings/highway-rail-crossing-handbook-third-edition/chapter-2-engineered-treatments-2)

清空相位的觀測與 `rail_signal_preemption_phase` 事件可帶 `held_entry_movement_ids`。車輛在清空指令下因入口管制停等時，`wait_reason` 為 `rail_pre_signal`。鐵路告警期間仍使用 `rail_crossing`。兩者可在介面分開呈現。

配對在原短告警場景增加一條平行進路與一輛於 2.5 秒抵達的車，兩組使用相同列車時窗及下游號誌程序。平行進路是本試驗唯一受入口預號誌控制的動線。

| 指標 | 無入口預號誌 | 有入口預號誌 |
| --- | ---: | ---: |
| 新到汽車進入平交道 | 2.8 秒 | 9.0 秒 |
| 大型車車尾離軌 | 3.9 秒 | 3.9 秒 |
| 列車抵達時軌道仍有車 | 1 次 | 0 次 |
| 新到汽車完成旅次 | 13.9 秒 | 32.0 秒 |

汽車復開後可進入，車身能停在軌道之外的儲車段。路口仍須等正常號誌放行，因此端到端旅次多 18.1 秒。另將已進入的大型車改到受管制進路，回歸確認其車尾在相同步次離軌。此試驗使用合成通知時距、路網和到達條件，實地需量測預號誌位置、候車及軌道淨空時間。

```powershell
node research/corridor-rail-crossing-demo.mjs --compare-entry-hold
node research/corridor-rail-crossing-demo.mjs --variant entry-hold-on --export .\rail-entry-hold
node research/corridor-cli.mjs .\rail-entry-hold\manifest.json
```

## 實地對照資料

臺鐵公開平交道名稱、線別、類型和座標，可用於選址。頻率驗證需用實際有列車通過的告警週期為分母，並取得未發生事故週期的清空與排隊資料。 [臺鐵平交道開放資料](https://data.gov.tw/dataset/11970)

### 屏山巷分軌曝險重播

以運安會報告第 1.11.1 節、紙本頁 52–58 的同步影像抄件建立 0.1 秒場景。以 13:11:38.5 的警報作動為零點，保留報告時點和原時區。 [運安會案號 25119 及完整調查報告](https://www.ttsb.gov.tw/1243/22450/25119/post)

| 報告觀測 | 相對警報時間 |
| --- | ---: |
| 遮斷器開始下降 | 5.3 秒 |
| 西側出口遮斷器接觸半拖車 | 14.5 秒 |
| 半拖車停下，車尾仍占西正線 | 27.8 秒 |
| 列車進入平交道 | 40.7 秒 |
| 列車碰撞半拖車 | 41.1 秒 |

兩組共用合成的道路與分軌幾何。從 27.8 秒起，以一個靜止外框代表報告確認的西正線占用。相同外框僅放在東正線的對照組，仍用同一西正線列車時窗。核心在 40.7 秒只對西線占用組發布一次曝險。重播於 41.1 秒結束，這是報告的碰撞時點。遮斷器接觸和列車碰撞保存在觀測資料，核心輸出的是抵達時曝險。實地軌道範圍、轉向姿態和碰撞動態尚未校正，東線放置是檢查事件篩選的對照。

```powershell
node research/rail-pingshan-replay.mjs
node research/rail-pingshan-replay.mjs --variant observed-west --export .\pingshan-west
node research/corridor-cli.mjs .\pingshan-west\manifest.json --actions .\pingshan-west\actions.jsonl
```

### 分軌障礙偵測與告警傳遞

場景可在有 `track_bands` 的平交道加上 `obstruction_detectors`。每項需有 `id`、一條已宣告的 `track_id`、正整數 `period_ticks`，以及 `delivery` 為 `local` 或 `train_channel`。選填 `enabled: false` 代表設備停用。啟用的偵測器在正步次符合 `tick % period_ticks === phase_ticks` 時取樣，偏移 `phase_ticks` 預設為 0，允許 0 至週期減 1 的整數。每次依既有分軌占用發布 `rail_obstruction_sample`，記錄 `status` 為 `clear` 或 `occupied`。設為 `train_channel` 時，有障礙的樣本會對同軌且已開始告警、還未抵達的列車發布 `rail_obstruction_alert`，並列出 `train_ids`。兩事件都帶偵測器、軌道與占用者 ID。每次取樣各自發布，連續訊息可能來自同一障礙物。

運安會記載屏山巷的自動障礙偵測設備在事發時尚未啟用，也指出遮斷桿未達定位的監控告警與列車告警是不同的通路。因此以設備停用代表報告所述狀態，另在相同西線占用和列車時序下試三種假設。 [運安會案號 25119 調查發現](https://www.ttsb.gov.tw/1243/22450/25119/post)

| 方案 | 全部／有占用的樣本 | 送往列車的告警樣本 | 第一次列車告警距抵達 |
| --- | ---: | ---: | ---: |
| 偵測器停用 | 0／0 | 0 | — |
| 西線偵測，只送本地監控 | 41／14 | 0 | — |
| 西線偵測，送列車通道 | 41／14 | 13 | 12.7 秒 |
| 只覆蓋東線 | 41／0 | 0 | — |

啟用組每秒取樣一次，西線占用在 27.8 秒加入，首次偵測於 28.0 秒。四組於 40.7 秒都有一次西線曝險。此試驗固定列車時窗，用模擬占用近似偵測，訊息在取樣當步送出。實地設備的探測範圍、通訊延遲、司機員反應與列車制動仍待另行驗證。

```powershell
node research/rail-pingshan-replay.mjs --compare-detection
node research/rail-pingshan-replay.mjs --variant detector-train --export .\pingshan-detector
node research/corridor-cli.mjs .\pingshan-detector\manifest.json --actions .\pingshan-detector\actions.jsonl
```

目前列車占用由時間表給定。後續實地驗收包括告警至進軌時間、車尾離軌時間、遮斷器重開時間、排隊及實際行為。行人通道、無遮斷設備的停看聽、列車幾何與感測模型仍待接入。

### 屏山巷告警與煞停條件

分析從分軌回放讀取西線首次列車告警及列車進入時點。用報告第 1.11.2.5 節在 13:12:16 記錄的 107 km/h 當作假設接近速度，乘以模擬提前量 12.7 秒，得到約 377.5 公尺。目視對照採第 2.4.1 節的車載影像初見距離約 148 公尺，搭配第 1.11.2.5 節同一秒的 106 km/h。第 2.4.1 節另記第 6 段與緊急制動操作在 13:12:17、13:12:18，晚於影像初見。 [運安會調查報告，第 117 頁](https://www.ttsb.gov.tw/media/5013/0410%E8%87%BA%E9%90%B5%E7%AC%AC3198%E6%AC%A1%E8%BB%8A%E5%B1%8F%E5%B1%B1%E5%B7%B7%E5%B9%B3%E4%BA%A4%E9%81%93%E9%87%8D%E5%A4%A7%E9%90%B5%E9%81%93%E4%BA%8B%E6%95%85%E8%AA%BF%E6%9F%A5%E5%A0%B1%E5%91%8A.pdf)

模型在通訊、判斷與制動建立的合計延遲內維持等速，之後採固定有效減速度。若距離為 \(d\)、速度為 \(v\)、延遲為 \(t\)，恰好停在界線所需的減速度為 \(v^2/[2(d-vt)]\)。當 \(d-vt\) 不為正，延遲內已到線。下表的餘距為界線距離減去煞停所需的總距離，負值表示會越過界線。

| 合計延遲 | 自動告警所需減速度（m/s²） | 影像初見所需減速度（m/s²） | 自動告警按 1.2 m/s² 制動的餘距（m） |
| ---: | ---: | ---: | ---: |
| 0 秒 | 1.17 | 2.93 | +9.4 |
| 1 秒 | 1.27 | 3.66 | −20.3 |
| 2 秒 | 1.39 | 4.86 | −50.1 |

以 0.8、1.2、1.6 m/s² 各配三種延遲，自動告警組九種假設有四種停在線前，影像初見組九種皆到線。這些減速度與延遲是敏感度參數，377.5 公尺是用假設速度倒推的距離。界線以平交道為準，未加入額外安全餘距。判斷特定列車能否避撞仍需告警時實測位置、制動建立曲線及路段條件。核心回放的列車時間表仍依事故報告。

```powershell
node research/rail-pingshan-braking-audit.mjs
node --test research/rail-pingshan-braking-audit.test.mjs
```

#### 取樣週期與取樣相位

`--sweep` 固定西線障礙出現的步次與列車進入步次，對各取樣週期的每一個可能相位逐項重播。輸出逐相位的首次告警步次、提前量，以及各延遲條件下可在界線前停車的相位數。列車抵達當步的占用樣本已來不及通知，未出現提前告警的相位仍計入分母。

| 取樣週期 | 告警提前量範圍（秒） | 無提前告警 | 0／0.25／0.5／1 秒延遲下可停車的相位數 |
| ---: | ---: | ---: | ---: |
| 0.1 秒 | 12.9 | 0／1 | 1／1／1／0 |
| 0.5 秒 | 12.5–12.9 | 0／5 | 5／3／1／0 |
| 1 秒 | 12.0–12.9 | 0／10 | 6／3／1／0 |
| 2 秒 | 11.0–12.9 | 0／20 | 6／3／1／0 |
| 15 秒壓測 | 0.1–12.9 | 21／150 | 6／3／1／0 |

表中的各相位同樣以 107 km/h 接近並在反應延遲後以 1.2 m/s² 制動。提前量範圍只涵蓋有告警的相位。相位計數限定於本案的固定障礙時點、列車時點與 0.1 秒步長。要估計現場的到警率與制動成效，仍需用實際設備的取樣、判決與通訊資料，以及多起事件的重播。

```powershell
node research/rail-pingshan-braking-audit.mjs --sweep
```

#### 連續占用才通知列車

偵測器可選填正整數 `confirmation_samples`，預設 1。每次取樣先發布原始占用，連續有占用的樣本達門檻時才可送往列車。樣本為空立即重設，兩次取樣之間維持先前計數。門檻大於 1 時，`rail_obstruction_sample` 加上 `occupied_sample_streak` 與 `confirmation_samples`。計數針對偵測區，只檢查每次取樣有無占用，取樣之間移出或不同物體接續進入仍可能形成連續樣本。

運安會新興巷調查報告所引規定描述障礙停留超過約 2～3 秒才觸發告警。此處用每秒取樣的三筆和四筆連續樣本，分別示範自首次取樣後等 2 秒與 3 秒的簡化確認。屏山巷事後有設備與防護無線電連動測試紀錄，這組參數仍是研究假設。 [新興巷調查報告，第 26 頁](https://www.ttsb.gov.tw/media/5139/1231%E8%87%BA%E9%90%B5%E7%AC%AC118%E6%AC%A1%E8%BB%8A%E6%96%B0%E8%88%88%E5%B7%B7%E5%B9%B3%E4%BA%A4%E9%81%93%E9%87%8D%E5%A4%A7%E9%90%B5%E9%81%93%E4%BA%8B%E6%95%85%E8%AA%BF%E6%9F%A5%E5%A0%B1%E5%91%8A.pdf) · [屏山巷改善追蹤](https://www.ttsb.gov.tw/1133/1154/1163/23104/30784/)

| 確認門檻 | 持續占用首次告警提前量 | 合成占用僅維持 1 秒 | 持續占用組煞停餘距 |
| ---: | ---: | --- | ---: |
| 1 筆 | 12.7 秒 | 有告警 | +9.4 m |
| 3 筆 | 10.7 秒 | 有占用樣本，未送告警 | −50.1 m |
| 4 筆 | 9.7 秒 | 有占用樣本，未送告警 | −79.8 m |

兩組使用原回放西線占用起點及列車抵達時間。短暫組在占用起點一秒後清除物體。餘距沿用 107 km/h 等速推估與 1.2 m/s² 固定有效減速度，另假設告警後立即制動。結果可比較等待確認的代價，實際設備的確認邏輯與短暫占用代表性仍待量測。

```powershell
node research/rail-pingshan-braking-audit.mjs --confirmation
```
