# 二輪車、行人與騎士（motorcycle、bicycle、pedestrian、rider 類別）研究筆記

涵蓋 `motorcycle.{scooter,e_scooter,underbone,heavy}`、`bicycle.{standard,e_bike}`、九種行人、十一種騎士與乘客，以及 `motorcycle`、`bicycle`、`pedestrian`、`rider@motorcycle`、`rider@bicycle` 五張車流組成表。資料在 `library/data/variants/{motorcycle,bicycle,pedestrian,rider}.js`，人體量測表在 `people-reference.js`，出處在 `library/data/sources/two-wheelers.js`，組成在 `library/data/composition.js`。所有出處都在 2026-11-24 實際打開讀過；沒有取得的資料標 `unavailable`，不用記憶補。這一批的最大限制：二輪車的重心、慣量、壓潰剛度、輪胎與懸吊參數，一個有出處的數字都沒有找到。

## 一、代表型號與理由

選型依據是台灣 2025 年機車新車掛牌排行（TVBS 與 U-CAR，兩家的第一名都是全新迪爵 125，58,195 輛）。排行是新車流量，不是保有量；檔車與大型重機沒有找到可用的年度統計，那兩個型號的依據弱。

| 型號 | 代表車款 | 理由 | 依據強度 |
| --- | --- | --- | --- |
| `motorcycle.scooter` | SYM 全新迪爵 125（碟煞、CBS） | 2025 年全年掛牌 58,195 輛，全市場第一（`tvbs-2026-01-motorcycle-top20`、`ucar-2026-01-motorcycle-top10`） | 強（排行）；規格只有一份第二手規格表 |
| `motorcycle.e_scooter` | Gogoro EZZY（綠牌、單電池） | 2025 年電動機車累計 8,706 輛，是 TVBS 表內第一（`tvbs-2026-01-electric-motorcycle-dec`，表只列前 10 名） | 中：規格來自兩篇報導，質量含電池約 87 kg |
| `motorcycle.underbone` | SYM 野狼 125（噴射版） | 維基百科頁說 1974 年至今仍生產、現行商用主要是郵差，稱它是「1970年代小排氣量打檔街車的代表」；頁面沒有用 underbone 一詞，把打檔街車對應到 underbone 是本庫的解讀；沒有檔車銷量統計，也找不到 2025 年檔車車款排行 | 弱：只有「仍在生產」，頁面帶愛好者內容標籤；沒有任何已讀出處指認台灣的 underbone 車款 |
| `motorcycle.heavy` | Honda CBR650R（2024 年式，美規） | TVBS 12 月大型重機表的累計欄中最高（746 輛，累計欄沒標年份、只含 12 月前十名） | 弱：台灣規格未取得，用美規；功率未取得 |
| `bicycle.standard` | YouBike 2.0 | 公共自行車，全系統累計騎乘約 9.95 億次（`zhwiki-youbike`） | 弱：不是保有量，且沒有 2.0 的質量與尺寸 |
| `bicycle.e_bike` | YouBike 2.0E | 同上的電輔版 | 弱：質量是 1.0 約 17 kg 加「增加約 5 公斤」 |

行人與騎士不是車款而是人體類型：成年與高齡的身高體重取 2013-2016 年國民營養調查（`nahsit-peng-2023`，19 歲以上 5,581 人，社區居住），兒童取兒童生長表第 50 百分位（`drgrowup-2026-child-height-weight`，第二手轉載），輪椅取英國 2005 年占用輪椅調查與美國 IDeA 2010。

## 二、出處與讀法

| 出處 | 種類 | 怎麼讀的 | 用在 |
| --- | --- | --- | --- |
| `tvbs-2026-01-motorcycle-top20`、`ucar-2026-01-motorcycle-top10`、`tvbs-2026-01-electric-motorcycle-dec`、`tvbs-2026-01-heavy-motorcycle-dec` | report | WebFetch 讀報導全文與排行表 | 選型 |
| `tvbs-2025-03-sym-shex-dijue-spec` | report | WebFetch 讀規格對照表，取「全新迪爵」欄 | scooter |
| `tvbs-2026-04-gogoro-ezzy-spec`、`tvbs-2025-06-gogoro-ezzy-launch` | report | WebFetch；後者只有座高與不含電池質量 | e_scooter |
| `zhwiki-sym-wolf-125` | report | WebFetch 讀維基百科頁，只給一組尺寸 | underbone |
| `hondanews-2024-cbr650r-spec` + `motorcyclecom-2024-cbr650r-abs` | manufacturer（美規）+ report | WebFetch；軸距、座高、質量取 Honda，長寬高只有 motorcycle.com | heavy |
| `zhwiki-youbike` | report | WebFetch | e_bike 質量 |
| `thb-2025-yearbook-table26` | dataset | 下載年報 PDF 轉文字，讀表 26 的機車分欄；出處登錄（`sources/cars.js`）已補上機車欄位 | motorcycle 組成 |
| `motc-2025-motorcycle-survey-113` | dataset（交通部統計處） | 下載 PDF 轉文字，讀表 2、表 7、表 A15 | motorcycle、rider@motorcycle 組成 |
| `ris-odrp014-2025-12`、`ris-odrp010-births-2025` | dataset（戶政司開放資料 API） | 逐頁下載 7,752 個村里加總 | pedestrian 組成 |
| `nahsit-peng-2023` | paper | 下載 PDF 轉文字，讀表一、二、四 | 成人身高體重 |
| `drgrowup-2026-child-height-weight` | report | WebFetch；Chen & Chang 2010 原文與國健署附件取不到 | 兒童身高體重 |
| `snyder-1977-child-anthropometry` | report | 646 頁掃描 PDF 的文字層錯亂，轉成圖像人工讀表（第 65、91、95、501、503、507 頁） | 重心與髖高比值 |
| `ijrr-2019-child-com-path` | paper | Europe PMC 全文 XML | 重心比值的交叉檢查 |
| `cpu-2009-adult-walking-speed`、`cpu-2009-elder-child-walking-speed` | paper（研討會） | 下載 PDF 轉文字，讀表 4、表 5、表 6 | 步行速度 |
| `frontiers-2023-pregnancy-gait` | paper | Europe PMC 全文 XML | 孕婦體重與速度 |
| `slowik-2015-wheelchair-propulsion` | paper | 下載 PDF 轉文字 | 輪椅速度 |
| `idea-2010-wheeled-mobility`、`ceds-2005-occupied-wheelchairs` | report | 下載 PDF 轉文字 | 輪椅尺寸與總重 |
| `annbiomed-2024-bicycle-helmets`、`annbiomed-2025-youth-helmets` | paper | Europe PMC 全文 XML 讀質量表 | 自行車安全帽質量 |
| `webbikeworld-helmet-weights` | report | 下載 HTML 逐列解析重量欄 | 機車安全帽質量 |
| `bsmi-cns2396-intro` | report | 下載 PDF 讀全文：只說有「質量」檢驗項目，沒有數字 | 沒有用於任何數值 |
| `newtalk-2025-08-delivery-workers`、`cna-2025-helmet-wearing` | report | WebFetch | 外送員人數、戴帽率 |

沒有用到 abstract-only 出處。Bohannon 1997 與 Bohannon 2011（步行速度）只讀到摘要，沒有各年齡層的表，所以沒有引用。

## 三、方法

- **二輪車尺寸、質量、功率**：取代表車款規格頁的值（`measured`）。公制馬力 × 735.49875 W 與英寸、磅的換算寫在 note。質量一律不含騎士：二輪車的 `curb_mass_kg` 是車重，騎士在 `rider` 類別。引擎的 230 kg（沙盒 260 kg）是含騎士的值，所以沙盒的車種細分模式把騎乘者與乘客的質量另外加在 `curb_mass_kg` 上（R23），退回類別身體時則用含騎士的舊質量、不再加；單軌模型 summary 已寫明這個差別。
- **引擎預設值的處理（一個型號是一台一致的車）**：引擎的二輪車預設表（機車 230 kg、自行車 95 kg）都是車加騎士，參數庫的二輪車值不含騎士（騎士在 `rider` 類別），所以任何引擎預設值都不能當二輪車的值。`motorcycle.scooter` 另外與有出處的車（102 kg、1.8 m）差超過 10%。引擎值不沿用：側偏剛度、俯仰剛度與阻尼、風阻、轉向、煞車分配、滾動阻力、重心、偏航慣量與壓潰係數都是 `unavailable`，note 保留舊值與原因。本批沒有像 cars 那樣做質量縮放，因為引擎質量含騎士、本車質量不含，縮放比的分子要加上哪個騎士質量沒有出處，我選擇不做（這是判斷，不是出處）。只有胎壓 230 kPa 仍是 `legacy`（摩擦函式預設引數，不屬任何預設表）。`bicycle.standard` 沒有任何有出處的車體值，引擎預設（95 kg、1.8 m、重心 0.62 m、偏航慣量與壓潰係數，都含騎士）也全部改為 `unavailable`，舊值與「含騎士」留在 note（第一輪審查的裁定：不設「車加騎士」的例外）。`library/two-wheelers.test.mjs` 機械地檢查：除胎壓外，沒有任何二輪車值取自引擎預設。單軌模型的說明文字（`models.js`）已加註參數庫的 `curb_mass_kg` 不含騎士、由引擎加上騎士質量。
- **人體尺寸**（`derived`）：成年與高齡是樣本數加權平均 Σ(n × 平均) ÷ Σn；男女各占一半的型號是 (男 + 女) ÷ 2，各半是假設；兒童取男女童 P50 平均。
- **重心與髖高**（`derived`）：身高 × 比值。重心比值取 Snyder 1977 第 95 頁「Standing CG (% stature)」表，是同一批受試者逐人算的比值（相對仰臥身高），分性別：5.5-6.5 歲男 57.4%（N=35）、女 56.7%（N=32），9.5-10.5 歲男 56.7%（N=21）、女 56.0%（N=22），17.5-19 歲男 56.1%（N=20）、女 55.5%（N=13）；男女各半的型號取兩性平均。這個逐人比值比「全樣本重心 ÷ 全樣本身高」（約 0.569，來自不同樣本）低 1 到 1.5 個百分點，因為後者分子與分母不是同一批人，所以改用逐人比值。髖高比值是轉子高 ÷ 身高（0.491、0.518、0.507），轉子高來自軀幹與下肢量測的子樣本（N 為 77、75、46），與全樣本不是同一批人，帶有未量化的偏差，且只有男女合計，這個比值沒有逐人版本。成人與高齡都用 17.5-19 歲的比值（高齡者駝背與身高縮短的比例改變沒有資料）。重心比值與 `ijrr-2019-child-com-path` 轉述的「約 57%」一致。站姿重心是仰臥重心板的結果，不是站立時直接量，比值套在站姿身高上假設仰臥與站姿身高相等。這是美國 1975 年的兒童與青少年，不是台灣資料，也不是成人，只取比值。
- **足跡**：引擎用 0.5 m 方形代表人。有出處的質量與身高都在引擎的 75 kg、1.7 m 的 10% 內時，方形沿用（legacy）：成年男性（71.3 kg、1.692 m）與孕婦（69.6 kg、1.574 m）。其餘型號的質量或身高差超過 10%（note 寫出實際差距），不沿用，改按身高比縮放：0.5 × 身高 ÷ 1.7（`derived`，R15 允許，note 寫明不是量測的肩寬或胸厚）。真正的肩寬與胸厚沒有找到台灣資料（勞動部勞安所人體計測資料庫沒有取得可讀的表）。
- **步行速度**：台灣路口攝影觀測（張建彥等，2009）：成人男 1.23、女 1.18 m/s（各 1,794、1,697 人，13 到 64 歲）；65 歲以上男女皆 0.89 m/s（新竹市，126 與 151 人）；7 到 12 歲孩童 1.15 到 1.17 m/s。這是「穿越路口」的速度。孕婦是台灣成年女性 1.18 乘孕婦與對照組的速度比 0.83/1.17（試驗性研究，各 20 人）。輪椅是測功儀上的自選速度 1.04 m/s（170 人）。
- **安全帽**：`helmet_mass_kg` 的最小值是 0.1，所以「沒戴」不能存成 0；存的是戴著時的質量，戴帽率寫在 note（機車 96.4%、自行車 11.7%，12 歲以上自陳，2021 年國民健康訪問調查）。機車騎士取 webBikeWorld 開放式安全帽 31 款的平均 1.314 kg（西方品牌、多為 L 尺寸；台灣常見的半罩式與 3/4 罩沒有找到質量，CNS 2396 的質量限值沒有取得）。自行車取 30 款英國暢銷成人款平均 0.31 kg、19 款美國兒童款平均 0.299 kg。
- **rider 欄位的意義**：`cg_height_m` 與 `hip_height_m` 是站姿的值，騎乘座姿的重心沒有找到。輪椅型號的 `stature_m` 是 unavailable（調查量的是占用高度，不是站姿身高，占用高度 1.271 m 放在 `height_m`），`body_mass_kg` 含輪椅（英國 2005 年自推輪椅加使用者總重平均 99.7 kg）。
- **車流組成**：motorcycle 的大型重型比例與電動比例由統計算出（`derived`），檔車與速克達的切分是 `assumed`；pedestrian 的年齡性別比例由戶籍人口算出，孕婦由出生數推算，推車與輪椅是 `assumed`；人口占比只是行人暴露的代稱。`rider@motorcycle` 的基準是「車上所有人」（騎士加乘客，平均乘載含駕駛 1.27），不是只算騎士；性別與年齡的聯合分布沒有發布，假設獨立。`rider@bicycle` 全部是 `assumed`。

## 四、仍是 unavailable、assumed 或 legacy 的欄位

物理層編譯時不借值：unavailable 的欄位編譯後是 NaN。

| 欄位 | 型號 | 狀態 | 原因 |
| --- | --- | --- | --- |
| 重心高、重心距前軸、偏航慣量 | 全部二輪車 | unavailable | 沒有打開任何有車款數值的實測表；搜尋只找到 ISO 9129／9130 的名稱與量法 |
| 四個方向的壓潰 A、B、最大壓潰量 | 全部二輪車 | unavailable | SAE 2002-01-0551 是付費文件沒打開；IMechE JAUTO1069（14 款機車與速克達壁障試驗）只在搜尋結果的摘要文字中看到、沒有打開摘要頁，預印本 PDF 回傳 HTTP 403 |
| 側偏剛度、轉向、功率（heavy）、風阻、煞車分配、滾動阻力、俯仰剛度與阻尼 | 全部二輪車 | unavailable | 沒有輪胎或懸吊試驗，沒有原廠值；scooter 的引擎舊值在 note |
| 全長、全寬、全高、軸距 | bicycle.e_bike | unavailable | 沒找到 YouBike 2.0E 規格頁（維基百科、bnext、kingautos 都沒有尺寸） |
| 全部車體值 | bicycle.standard | unavailable | 沒有 YouBike 2.0 的規格；引擎預設是車加騎士，舊值在 note（含騎士） |
| 載重 `payload_kg` | 全部二輪車 | unavailable | 沒有出處說明模擬時載重取多少 |
| 胎壓 | scooter、bicycle.standard（兩個預設型號） | legacy（230 kPa，摩擦函式預設引數） | 其他型號 unavailable |
| 肩寬與胸厚（足跡） | 全部行人 | derived（身高比縮放）或 unavailable | 沒有台灣人體計測表 |
| 嬰兒車的尺寸、質量、足跡、步行速度 | pedestrian.stroller | unavailable | 沒有統計樣本；原廠規格表只在搜尋摘要看到，沒有打開 |
| 輪椅的 `stature_m`、重心與髖高 | pedestrian.wheelchair | unavailable | 占用高度不是站姿身高；Snyder 比值是站姿；占用座高不等於髖高 |
| ISO 7176 輪椅標準 | pedestrian.wheelchair | 沒用 | 標準本文沒有取得，尺寸改用調查實測 |
| 6 歲兒童步行速度 | pedestrian.child_young | assumed | 台灣研究只有 7 到 12 歲 |
| 外送箱與餐點質量 | rider.delivery | unavailable | 沒有出處 |
| 運動型騎士體重 | rider.cyclist_sport | unavailable | 一般成人調查不能直接當運動員 |
| 兒童機車安全帽質量 | rider.passenger_child | unavailable | 沒有出處 |
| 載物質量 | 其他騎士 | assumed 0 | 型號定義為不帶貨，不是量測 |
| 檔車與速克達切分、電輔車比例、兒童乘客比例、推車與輪椅比例、`rider@bicycle` 全部 | composition | assumed | 沒有統計 |

## 五、出處衝突與處理

| 衝突 | 處理 |
| --- | --- |
| 全新迪爵：TVBS 2025-03 規格表寫座高 750 mm、整備 102 kg；TVBS 2026 年式迪爵 125 報導寫座高 755 mm、車重由 111 降到 102 kg（舊款迪爵與全新迪爵的世代關係報導未交代清楚） | 取規格表的 750 mm 與 102 kg（同一車款、同欄）；2026 年式與表中的 102 kg 一致，座高差 5 mm 不影響用途 |
| Gogoro EZZY：一篇寫車身 77 kg 不含電池，另一篇寫含電池約 87 kg | 兩者差 10 kg 相當一顆電池，取含電池的 87 kg；電池質量沒有獨立出處 |
| EZZY 與 EZZY 500 尺寸相同，質量與功率不同（87 與 102 kg；2.5 與 5.5 kW） | 型號取 EZZY（綠牌），不混用 500 的值 |
| Honda CBR650R：Honda 稱 Curb Weight，motorcycle.com 稱 wet weight，同為 466 lbs | 視為含燃油的質量，note 說明 |
| 野狼 125 車重化油版 114.5–121 kg、噴射版 123–130 kg | 選噴射版（現行），範圍取中點，`derived` |
| 輪椅占用長度：英國 1,068、美國 1,150 mm | 取英國（與質量、高度同一份調查），美國值寫在 note |
| 兒童身高：台灣 P50（6 歲 115.2 cm）與 Snyder 美國（114.6 cm）接近 | 身高取台灣、比值取 Snyder；兩者同時出現在 note |
| 步行速度：Bohannon（歐美實驗室）摘要的平均 1.27–1.46 m/s 高於台灣路口實測 1.18–1.23 | 只用台灣實測，Bohannon 只讀到摘要，不引用 |
| 重心比值：Snyder 第 95 頁逐人比值 0.555–0.574（全樣本比 0.567–0.578 不採用）；ijrr 文中「約 57%」 | 一致，用 Snyder 的逐人逐性別比值 |

## 六、給後續工作的提醒

- 二輪車的重心、慣量與壓潰剛度是這個庫在碰撞用途上最大的缺口：需要實測表（SAE 2002-01-0551、IMechE JAUTO1069 的全文）或 ISO 13232 的試驗機車資料。
- 單軌模型的 `curb_mass_kg` 在引擎中含騎士（230 kg）；改讀參數庫時要加上騎士質量，否則會少算一個人。
- 孕婦的 `body_mass_kg` 是成年女性平均加孕婦與對照組的體重差（體重引用試驗性研究，身高仍引用國民營養調查，兩者各自標明出處）；孕期重心前移沒有資料。
- `rider@motorcycle` 的外送員比例是 2022 年外送員人數除以 2025 年機車登記數，外送員騎行時間遠多於一般騎士，路上占比應更高。
