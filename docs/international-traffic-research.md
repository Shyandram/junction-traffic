# Junction 跨法域交通研究與場景設計

本研究為 Junction 的共用模擬核心建立跨法域測試案例。法規查核以 2026 年 11 月 21 日為基準，優先選取會改變代理決策的規則。研究範圍包含國家、州省及地方例外。遇到相同路型時，仍需依具體交通控制、行向和適用車種判斷。 [既有交通文獻](traffic-literature.md) · [共用核心契約](shared-core.md)

## 東亞與東南亞

| 法域 | 代表規則與例外 | 對應道路形式與測試 |
| --- | --- | --- |
| **台灣** | 《道路交通安全規則》第 102 條對無號誌，或號誌故障且無指揮人員的交岔路口，依幹支道、進口車道數、直行與轉彎等條件判斷。車道數相同，且同為直行或同為轉彎時，左方讓右方。無號誌圓環另有入環及多車道環內讓行規則。第 99、99-1 條將機車轉向條件連到標誌標線、快慢車道和車種。 | 無號誌巷口測幹支、進口車道數與直轉條件。待轉區分開記錄第一次放行、候位、第二次放行與機車類別。第 102 條對紅燈期間妨礙通行的車道間穿插有特定規定，適用條件應保留在規則中。 [第 102 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040013&flno=102) · [第 99 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040013&flno=99) · [第 99-1 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040013&flno=99-1) |
| **日本** | 左側通行。《道路交通法》第 36 條包含同級無交通管制路口讓左側交叉車流的規則，還要處理優先道路、明顯較寬道路及路面電車等條件。一般原動機付自転車在符合標誌或受管制路口的進口車道數條件時採兩段式右轉，另有小轉標誌的例外。第二段依轉向後面對的號誌放行。 | 做日本無號誌巷口及三車道進口。法定車種映射需分開一般原付、普通二輪與特定小型原付。兩段式狀態需綁定兩個方向的號誌。 [日本警察廳交通教則](https://www.npa.go.jp/bureau/traffic/20261106kyousoku.pdf) · [《道路交通法》第 34 條](https://laws.e-gov.go.jp/law/335AC0000000105#Mp-At_34) · [第 36 條](https://laws.e-gov.go.jp/law/335AC0000000105#Mp-At_36) |
| **新加坡** | 左側通行。無交通控制的交岔路口，規則第 11 條要求讓右方車流；交叉道為單向時，須讓依該單向合法來車的一側；圓環讓緊鄰右方來車。LTA 區分專用紅黃綠右轉箭頭及可自行判斷時機的右轉，受箭頭控制時需等綠箭頭。 | 保留單行方向及右轉號誌類型。用同一幾何比較受保護右轉與放行後等待間隙的右轉，加入對向車流、穿越者及出口堵塞。模擬黃網狀區須另判定是否阻礙路口車流。 [Road Traffic Rules 第 3、11、26 條](https://sso.agc.gov.sg/SL/RTA1961-R20?DocDate=20251230&ValidDate=20260101) · [LTA 右轉箭頭](https://www.lta.gov.sg/content/ltagov/en/newsroom/2024/11/media-replies/red-amber-green-arrows-enhance-road-safety.html) |

台灣的正式待轉標誌標線指定先隨本向直行、在遠端待轉區等待、再隨待轉方向的直行放行。日本的一般原付兩段式規則可用相同狀態，另外編碼已受交通管制的普通路口、進口三車道門檻及小轉標誌例外。 [台灣第 65 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040014&flno=65) · [第 191 條](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040014&flno=191) · [日本警察廳教則第八章](https://www.npa.go.jp/bureau/traffic/20261106kyousoku.pdf#page=82)

## 歐洲

| 法域 | 代表規則與例外 | 對應道路形式與測試 |
| --- | --- | --- |
| **大不列顛**（英格蘭、蘇格蘭、威爾斯） | 《Highway Code》146 提醒無標誌的支路或鄉道交會可沒有明定優先。185 的圓環指引一般讓右方，並依標誌、標線或號誌調整。195 區分等待過街時的讓行指引，與行人已進入斑馬線時的法定讓行義務。88 對慢車流中機車側向通過提供低速及留意行人的指引。 | 迷你圓環、平行行人自行車穿越、鄉道會車。規則要保存指引和法定義務的不同層級，並以標誌與占用位置決定條件。 [146](https://www.gov.uk/guidance/the-highway-code/general-rules-techniques-and-advice-for-all-drivers-and-riders-103-to-158#rule146) · [185 與 195](https://www.gov.uk/guidance/the-highway-code/using-the-road-159-to-203) · [88](https://www.gov.uk/guidance/the-highway-code/rules-for-motorcyclists-83-to-88#rule88) |
| **德國** | StVO §8 預設讓右方，另有優先標誌以及田野或林道匯入的例外。讓行標誌 205 與圓環標誌 215 的組合使環內車優先。§9 涉及轉向時的對向交通及並行自行車等對象。§26 對明顯要使用斑馬線的行人等設有讓行條件，軌道車輛適用例外。 | 可比較右方優先住宅路口、指定優先道路及有 205/215 的環道。另測市區轉彎的大型車與沿原方向的自行車。 [StVO §8](https://www.gesetze-im-internet.de/stvo_2013/__8.html) · [§9](https://www.gesetze-im-internet.de/stvo_2013/__9.html) · [§26](https://www.gesetze-im-internet.de/stvo_2013/__26.html) |
| **荷蘭** | RVV 1990 第 15 條為駕駛人之間的右方優先規則，另有未鋪面路匯入、電車與交通控制的例外。B6 或三角形讓行標線可約束進口。CROW 是道路設計指引，涵蓋獨立環繞自行車道及 turbo-roundabout；實際穿越優先由現地標誌及標線決定。 | 受保護自行車環道和螺旋式圓環。將入口讓主環、穿越自行車道、出口讓行、兩段間的等候空間分開。 [RVV 官方法規](https://wetten.overheid.nl/BWBR0004825/2026-07-01) · [政府法規及標誌手冊](https://www.government.nl/documents/2024/02/09/road-traffic-signs-and-regulations-in-the-netherlands) · [CROW 圓環](https://kennisbank.crow.nl/public/gastgebruiker/WOBU/Ontwerpwijzer_fietsverkeer/Rotonde/32989) · [CROW 渦輪式圓環](https://kennisbank.crow.nl/public/gastgebruiker/WOBU/Richtlijnen_voor_de_bebakening_en_markering_van_wegen_2024/7.2.2_Turborotonde/29300) |

## 北美與澳洲

| 法域 | 代表規則與例外 | 對應道路形式與測試 |
| --- | --- | --- |
| **美國加州** | DMV 手冊說明四向 STOP 須先完全停車，通行順序考慮先到與同時讓右。一般圓形紅燈右轉須先停車與讓行，並受禁止標誌約束；紅箭頭另適用禁止轉向。CHP 引述車輛法 §21658.1 的機車車列間行駛定義，包含同向的停止或移動車列。 | 四向停車、紅燈右轉、機車穿過同向車列使用獨立測試。紅燈需記錄圓燈或箭頭及其行向，機車測試需辨識路肩。 [加州 DMV 路權與號誌](https://www.dmv.ca.gov/portal/handbook/california-driver-handbook/laws-and-rules-of-the-road/) · [CHP 與 §21658.1](https://www.chp.ca.gov/programs-services/programs/california-motorcyclist-safety) |
| **加拿大安大略省** | 省交通部手冊對四向 STOP 採完全停車先後順序，同時停車時讓右方。官方說明，指定行人穿越設施及有學校導護人員的情境需等行人清空整個道路。 | 地圖標示指定穿越設施子類、導護狀態及整幅穿越區。四向 STOP 測試保存完全停止時刻。 [安大略交通部路口手冊](https://www.ontario.ca/document/official-mto-drivers-handbook/driving-through-intersections) · [行人穿越設施](https://www.ontario.ca/page/driving-near-pedestrian-crossovers-and-school-crossings) |
| **加拿大魁北克省** | 魁省政府說明可在符合條件時紅燈右轉，但蒙特婁島及有禁止標誌的地點除外。禁止標誌可限定時段，獲准轉向時仍須先停車及讓行。 | 同一路口比較省級預設、地區禁止與時段禁止，測地理區域、行向和時段是否都正確套用。 [魁省政府規則](https://www.quebec.ca/en/transports/traffic-road-safety/traffic-rules-tips-for-all-vehicles/traffic-rules-intersections/turning-right-red-light) |
| **澳洲維多利亞州** | 左側通行。設有 hook turn 標誌時從左側開始兩段式右轉，等目標方向轉綠再完成；自行車與電動滑板車的可選情況另有規則。機車 lane filtering 須安全且不超過 30 km/h，並受駕駛資格、標誌和位置限制。 | 墨爾本電車路口可重用兩段式轉向的連接與停等狀態，另外設定適用車種、電車衝突與目標號誌。機車側向測試辨識路緣及路肩。 [維州兩段式右轉](https://transport.vic.gov.au/road-and-active-transport/road-rules-and-safety/hook-turns) · [維州機車規則](https://transport.vic.gov.au/road-and-active-transport/road-rules-and-safety/motorcycles/motorcycle-road-rules) |

荷蘭 Tiel 的 Papesteeg–Teisterbantlaan 圓環建設可作現地規則範例。市府決議列出環道及自行車道相關標誌標線，顯示場景應保存設施所在位置與適用行向。維多利亞州的法規則可固定到第 027 版供重播引用。 [Tiel 市交通決議](https://zoek.officielebekendmakingen.nl/gmb-2026-8986.html) · [維州法規第 027 版](https://www.legislation.vic.gov.au/in-force/statutory-rules/road-safety-road-rules-2017/027)

## 論文與研究證據

| 原始研究 | Junction 可重現的問題 | 可外推的範圍 |
| --- | --- | --- |
| **Shiomi 與 Nishiuchi（2011）**。在台北、曼谷、河內和金邊選取五處路口錄影，並用模型比較機車分流和停等區配置。 | 固定車道寬、需求和相位，改動機車占比、分流方式與停止線前後的停等空間。驗證每綠燈出場量及各車種時距。 | 樣本與模型條件偏向特定寬度、接近飽和且沒有下游阻塞的進口。分流效益須另做地點驗證。 [原文與全文](https://www.jstage.jst.go.jp/article/easts/9/0/9_0_1644/_article) |
| **Nirmale、Pinjari 與 Chakroborty（2024）**。以印度 Chennai 幹道的機車軌跡建立二維運動、多車預判與策略意圖模型。 | 對照只看前車與同時看多車的模型，比較機車側移、跟車時距及側向通過對象。 | 單一幹道的行為參數先作機制候選，需以台灣資料重估。 [Transportation Research Part C](https://doi.org/10.1016/j.trc.2023.104458) |
| **Thompson 與 Sabik（2018）**。讓英國駕駛看英國與波蘭圓環影片，量進場間隙判斷與注視。 | 分開改動交通方向、進口視距與駕駛熟悉度。保留來車方向、可見時間和接受間隙。 | 原實驗的國家、幾何、通行側與熟悉度共同變化。用合成對照拆解因素後仍需現地資料。 [作者稿](https://salford-repository.worktribe.com/OutputFile/1491241) |
| **Silvano、Koutsopoulos 與 Ma（2016）**。在一處 Stockholm 圓環分析汽車讓行自行車，估計注意到衝突後的讓行決策。 | 分開量首次可見、到達順序、汽車速度、腳踏車距離與讓行。把「察覺」保留為可推論的狀態。 | 察覺是由模型推估，樣本來自單一圓環。外部驗證要比較新地點的觀察和預測。 [Accident Analysis & Prevention](https://pubmed.ncbi.nlm.nih.gov/27565043/) |
| **Al-Kaisy 與 Doruk（2023）**。分析 Bozeman 一處四向 STOP 的實地錄影，研究行向衝突與行人穿越對容量的影響。 | 檢查到達順序、完全停止、可併行路徑、行人占用與後車出場時距。 | 四天、單一設施的估計適合定義對照指標。容量要按地點和需求再驗證。 [Transportation Research Record](https://journals.sagepub.com/doi/10.1177/03611981231155899) |
| **Strelau 與 Deml（2026）**。以德國駕駛模擬器研究 T 字路口的三方循環讓行與注視。 | 注入三台車互相依賴的通行條件，觀察等待多久、誰先行，並記錄協商及核心介入。 | 結果來自模擬器與預先設計的其他車反應。公路實際停滯頻率及四向 STOP 依其他證據驗證。 [Frontiers in Psychology](https://www.frontiersin.org/journals/psychology/articles/10.3389/fpsyg.2026.1931680/full) |
| **Preusser 等（1981）**。用美國若干地區的事故通報時間序列觀察開放紅燈右轉後的行人與自行車事故。 | 測轉向車觀察側向車流時，另一側進入穿越區的行人或自行車何時可見。 | 當年的通報定義、車流、地點與政策背景應隨結果引用。當地現況發生率需要新的事故與暴露資料。 [NHTSA 研究報告](https://rosap.ntl.bts.gov/view/dot/1322) |
| **Malinin 等（2021）**。Shifts 基準以城市及天候變化評估車輛軌跡預測的分布偏移。 | 校正時保留整個地點，另以生成場景固定地點並改動天候、需求或車種比例。 | 原基準是軌跡預測評估。Junction 的互動、回堵及規則指標需要另設閉環測試。 [NeurIPS 論文](https://datasets-benchmarks-proceedings.neurips.cc/paper_files/paper/2021/file/ad61ab143223efbc24c7d2583be69251-Paper-round2.pdf) |

## 共用核心的資料分層

| 層次 | 必要欄位或責任 |
| --- | --- |
| **路網與控制設備** | 車行側、帶方向的車道、進口與出口、停止線、號誌燈形、控制行向、行人與自行車穿越區、轉向停等區、標誌適用範圍 |
| **可追溯的規則設定** | 規則 ID、法域與地方範圍、條文或手冊段落、法規或指引類型、查核日期、有效版本或時段、車種與資格、適用設備、規則及例外條件 |
| **可替換的實測行為** | 反應時間、完全停車率、拒絕間隙、順從程度及行人可視性。用地點、車種及時段校正，留存資料來源和觀測機會的分母 |
| **動力與安全約束** | 可通過的幾何、加減速、轉向能力及衝突區占用。記錄實際執行動作與介入原因 |
| **診斷與視覺化** | 核心輸出規則 ID、適用條件、決策與原因。各種 App 可讀取同一份結果 |

「讓行」可代表等待衝突區清空、等待行人通過整幅道路，或等待可接受的進場間隙。保存衝突對象、時空範圍與完成條件。依規則辨識「完全停車後可再判斷」和單純減速讓行。法規內容或交通設備不明時輸出「未知」，驗收另列其比例。

左側與右側通行可使用同一套幾何鏡射工具。鏡射時需同時處理行向、偏航角、車道邊界、標誌方向和轉向路線，路權決策再套用目標法域。可先在兩側使用同一規則，核對純幾何鏡射，再切換法域規則測差異。

## 研究實驗

| 問題 | 對照實驗 | 量測和可能干擾 |
| --- | --- | --- |
| **同樣路型的規則會怎麼改變通過順序？** | 固定抵達和路線，比較同時抵達規則、四向 STOP 和指定幹道 | 核對停車位置、入區順序、延遲和互讓停滯。對三到四台同時抵達，分開記錄法定條件及協商或模擬器解鎖事件 |
| **轉向控制還是幾何造成等待？** | 分開改動紅燈右轉許可、可視性、穿越位置與電車占用。比較左右側通行的兩段式轉向 | 按行人及自行車的實際衝突機會報告，量首次可見、停車及第二段等待 |
| **機車何時選擇側向通過？** | 控制寬度、相對速度、大型車比例和停車隊列，另切換適用車列、路肩與資格 | 報告每次符合條件機會的通過率、最小側距與拒絕次數。法規允許的幅度和實測偏好分開校正 |
| **穿越設施如何影響圓環？** | 交叉比較單／多車道、穿越距環道距離、單／雙向自行車動線及進出口讓行 | 量車速、讓行、等待、PET 以及排隊回堵入環的位置 |
| **模型能移植到哪些地點？** | 按地點分組。比較直接移植與只重新校正地方行為的模型，另以合成情境隔離單一條件 | 報告規則符合率、實測分布偏差、按站點的變異與資料覆蓋。速度、混合比例和設備配置均可能造成差異 |

首批用可手算的合成案例，固定到達事件、動作和種子，先驗證行政區例外、標誌覆蓋及停止與讓行。第二批加入可以觀測的協商及違規，分開記錄規則判定、代理選擇和物理結果。研究不確定性依地點或錄影批次報告，並附有效互動次數。

| 順序 | 可重播場景 | 驗收條件 |
| --- | --- | --- |
| 1 | 同一衝突圖套用台灣、日本及新加坡的同級無號誌規則，加一組有四向 STOP 的路口 | 先用兩車驗證應讓對象，再用三到四車記錄循環等待。規則未明、代理協商、動力受阻與核心逾時各有事件原因 |
| 2 | 台灣機車待轉、日本一般原付兩段式右轉、墨爾本有標誌的 hook turn | 第一段和第二段各使用正確的行向放行。檢查車種例外、轉向箭頭、候位容量與阻塞 |
| 3 | [加州圓形紅燈與紅箭頭、魁北克含地區及時段限制的紅燈右轉](right-turn-on-red.md) | 以相同車流及行人需求驗證各組的停止、讓行、時段切換與放行時刻 |
| 4 | 荷蘭獨立自行車環道、加州和維州機車車列間行駛、新加坡受保護及裁量右轉 | 以開關或參數改變設施和規則，檢查衝突區、車種資格、可視性及回堵。每次保留版本與種子 |

發生率、事故口徑及模擬與現地的驗證流程見 [交通問題與實務驗證](traffic-problem-validation.md)。

### 同級無號誌路口及四向 STOP

走廊核心可對同級無控制的直行動線使用 `tw_article_102`、`jp_article_36_equal` 或 `sg_rule_11_uncontrolled`，四向 STOP 使用原有停等群組。同一組合成需求共有 8 輛車，分為兩車同時到達、北向提前 0.2 秒及四車同時到達。台灣和四向 STOP 使用右側通行的橫向配置，日本和新加坡使用鏡映的左側配置。比較同側通行的配對時，幾何相同。

| 模型 | 北、西同時到達 | 北方提前 0.2 秒 | 四方同時到達 |
| --- | --- | --- | --- |
| 台灣 | 西、北 | 西、北 | 北、東、南、西 |
| 日本 | 北、西 | 北、西 | 北、西、南、東 |
| 新加坡 | 西、北 | 西、北 | 北、東、南、西 |
| 四向 STOP | 西、北 | 北、西 | 北、東、南、西 |

無號誌組兩車案例可先減速讓行並保持順序。四車同時抵達時，三組無號誌模型各記一筆確定性的 `cycle_break`，表示核心介入解除循環等候。各組所有車輛皆完成，逐影格與步間無重疊，匯出後兩次標準重播均一致。此對照限同級、雙向、直行汽車；兩車組允許滾行讓車，停止遵守率、電車、單行、優先道路及各國轉向例外要另行驗證。 [日本道路交通法第 36 條](https://laws.e-gov.go.jp/law/335AC0000000105#Mp-At_36) · [新加坡 Road Traffic Rules](https://sso.agc.gov.sg/SL/RTA1961-R20) · [合成回歸](../research/corridor-jurisdiction-demo.test.mjs)

```powershell
node research/corridor-jurisdiction-demo.mjs
node research/corridor-jurisdiction-demo.mjs --case japan --export .\jurisdiction-japan
node research/corridor-cli.mjs .\jurisdiction-japan\manifest.json
```

### 兩段式轉向與自行車圓環

共用走廊已能模擬兩段各自受號誌控制、具車位容量的待轉區。墨爾本代表性案例比較有待轉標誌、無標誌的自行車選擇，以及禁止自行車待轉，並驗收目的方向轉綠後的行人和車輛清空。日本一般原付案例比較兩條與三條本向通行帶、兩種標誌，以及一般原付和普通二輪對本向箭頭的反應。適用範圍和號誌假設寫在各案例中。 [待轉區規格](scenario-step-v0.md#共用走廊的編號待轉區) · [墨爾本對照](melbourne-hook-turn.md) · [日本原付對照](japan-moped-turn.md)

單車道圓環出口已可用同一需求切換汽車與獨立自行車道的讓行方向，並驗收行人占用及回堵至環道。對照採荷蘭地方設施和英國平行穿越作為場景來源。 [圓環設施、來源與重跑](roundabout-crossing.md)
