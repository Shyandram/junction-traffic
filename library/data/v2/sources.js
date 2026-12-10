// library-v2 source registry (v0.9 T8). Off by default: nothing here is imported by library/data/index.js, so the compiled
// library the engines read is unchanged. Ids must not collide with DATA.sources (checked in library/v2.test.mjs).
// The first block is the proposal of library/notes/g7-braking-friction-turning.md section 7, entered as written
// (the notes' `retrieved` date, 2026-11-26, is the date that source was read). The second block is new in T8 (retrieved 2026-12-09).
const FROM_G7_NOTES = [
  {
    id: "unece-r13-09-rev5-2004",
    kind: "regulation",
    title: "UN Regulation No. 13: Uniform provisions concerning the approval of vehicles of categories M, N and O with regard to braking (E/ECE/324 Rev.1/Add.12/Rev.5, 09 series incl. Supplement 7)",
    publisher: "UNECE (United Nations)",
    year: 2004,
    url: "https://documents.un.org/doc/undoc/gen/g04/238/76/pdf/g0423876.pdf",
    retrieved: "2026-11-26",
    applies: "Annex 4 §2.1.1: M1 Type-0 80 km/h dm ≥ 5.8 m/s2; M2, M3, N1, N2, N3 dm ≥ 5.0 m/s2 (test speeds 60 km/h except N1 80 km/h); Annex 13 §5.2, §6.2: ABS adhesion utilisation e > 0.75 on surfaces of about 0.8 (dry) and 0.3 or less",
    supports: ["max_decel_mps2"],
    note: "pdftotext 全文，表 §2.1.1 以頁面圖片核對。2004 年版；M1 已由 R13-H 取代。法規下限，不是能力分布。"
  },
  {
    id: "eurlex-un-r13h-02-reg-2026-502",
    kind: "regulation",
    title: "UN Regulation No 13-H (02 series) as published in Regulation (EU) 2026/502: braking of vehicles of categories M1 and N1",
    publisher: "Official Journal of the EU (UNECE R13-H)",
    year: 2026,
    url: "https://eur-lex.europa.eu/eli/reg/2026/502/oj/eng",
    retrieved: "2026-11-26",
    applies: "Annex 3 §2.1.1: Type-0, 100 km/h, engine disconnected: dm ≥ 6.43 m/s2, s ≤ 0.1v + 0.0060v2; engine connected: dm ≥ 5.76 m/s2",
    supports: ["max_decel_mps2"],
    note: "WebFetch 分段（0 到 100k、150k 到 350k 字元）讀，Annex 3 經摘要器轉述，未逐字複核；同值已由台灣附件四十二之三原文交叉驗證。Annex 6（ABS 附著利用率）不在讀到的範圍。"
  },
  {
    id: "tw-vsc-annex-42-3-dynamic-braking",
    kind: "regulation",
    title: "車輛安全檢測基準 附件四十二之三 動態煞車",
    publisher: "交通部（rootlaw 轉載）",
    year: 2026,
    url: "https://www.rootlaw.com.tw/Attach/L-Doc/A040110050009300-1150626-14000-077.pdf",
    retrieved: "2026-11-26",
    applies: "§5.3.1：M1、N1 Type-0 平均最佳減速度 ≥ 6.43 m/s2（引擎脫開）、5.76 m/s2（引擎連接）；§6.3.1：M2、M3、N2、N3 ≥ 5.0 m/s2；§6.3.2、§6.3.6 副煞車與殘餘煞車",
    supports: ["max_decel_mps2"],
    note: "pdftotext 全文。與 R13-H、R13 一致，台灣法規下限，不是能力分布。"
  },
  {
    id: "unece-r78-03-mlit",
    kind: "regulation",
    title: "UN Regulation No. 78 (03 series): vehicles of categories L1 to L5 with regard to braking (MLIT 英日對照版)",
    publisher: "UNECE；日本國土交通省",
    url: "https://www.mlit.go.jp/jidosha/un/UN_R078.pdf",
    retrieved: "2026-11-26",
    applies: "Annex 3 §3.3、§4.3、§9.3、§9.4：L3 乾路停車下限（6.43、5.1、4.4 m/s2）；ABS MFDD ≥ 6.17 m/s2（PBC 名目 0.9）與 ≥ 6.87 × P；§1.1：高摩擦面 PBC 名目 0.9、低摩擦面 PBC ≤ 0.45",
    supports: ["max_decel_mps2"],
    note: "pdftotext 全文。出版年未知（檔案沒有標日期），入庫時查證。"
  },
  {
    id: "cfr-49-571-135-fmvss135",
    kind: "regulation",
    title: "49 CFR 571.135 (FMVSS No. 135) Light vehicle brake systems",
    publisher: "NHTSA, eCFR",
    year: 2022,
    url: "https://www.ecfr.gov/api/renderer/v1/content/enhanced/current/title-49?part=571&section=571.135",
    retrieved: "2026-11-26",
    applies: "S6.2.1 PFC 1.02（ASTM F2493、E1337-19、40 mph、不灑水）；S7.5.3(a) 冷效能 100 km/h ≤ 70 m；S7.8.3 ABS 失效 ≤ 85 m；S7.4.5 後軸 z = 0.9k（無 ABS 車的附著利用限線）",
    supports: ["max_decel_mps2", "surface friction reference"],
    note: "curl 取 eCFR HTML 轉文字，全文原文。最後修正 87 FR 34810（2022-06-08）。"
  },
  {
    id: "cfr-49-571-121-fmvss121",
    kind: "regulation",
    title: "49 CFR 571.121 (FMVSS No. 121) Air brake systems",
    publisher: "NHTSA, eCFR",
    year: 2022,
    url: "https://www.ecfr.gov/api/renderer/v1/content/enhanced/current/title-49?part=571&section=571.121",
    retrieved: "2026-11-26",
    applies: "Table II 60 mph 服務煞車停車距離：公車 280 ft、滿載單體卡車 310、空車單體 335、滿載牽引車（兩軸）250、（三軸大於 70,000 lb）310、空載牽引車 235；S6.1.7 乾 PFC 1.02、S5.3.6.1 濕 PFC 0.55",
    supports: ["max_decel_mps2"],
    note: "curl 取 eCFR HTML 轉文字，Table II 欄位對應已對原文與備註核對。最後修正 87 FR 34808。法規上限距離，換算減速度是下限。"
  },
  {
    id: "cfr-16-1512-bicycles",
    kind: "regulation",
    title: "16 CFR Part 1512 Requirements for bicycles",
    publisher: "US CPSC, eCFR",
    year: 2026,
    url: "https://www.ecfr.gov/api/renderer/v1/content/enhanced/current/title-16?part=1512",
    retrieved: "2026-11-26",
    applies: "§1512.5、§1512.18：手煞車與腳煞車從 24 km/h 或 16 km/h 停車距離 ≤ 4.57 m；試驗路面乾、清潔、鋪裝，摩擦係數「低於 1.0」",
    supports: ["max_decel_mps2"],
    note: "curl 取 eCFR HTML 轉文字。法規下限，不是騎士達到的值。"
  },
  {
    id: "nhtsa-fr-2001-07-17-ncap-brake-notice",
    kind: "report",
    title: "Federal Register Vol. 66 No. 137 (2001-07-17): NCAP brake performance test proposal and workshop notice",
    publisher: "NHTSA via govinfo.gov",
    year: 2001,
    url: "https://www.govinfo.gov/content/pkg/FR-2001-07-17/pdf/01-17801.pdf",
    retrieved: "2026-11-26",
    applies: "Aberdeen 1998 至 1999：十輛 ABS 車（5 轎車、2 minivan、1 van、1 SUV、1 後輪 ABS 皮卡），100 km/h 乾濕瀝青各十次；平均停車距離、SD、PFC（乾 0.89 到 0.95、濕 0.85 到 0.88）",
    supports: ["max_decel_mps2", "surface friction"],
    note: "pdftotext 全文。只給組平均距離，換算減速度是本庫推導（v²/2s，含建立時間）。載重條件僅標準差標明輕載。"
  },
  {
    id: "sae-2009-01-2918-truck-brake-timing",
    kind: "paper",
    title: "Brake Timing Measurements for a Tractor-Semitrailer Under Emergency Braking (SAE 2009-01-2918)",
    authors: "Fawzi P. Bayan, Anthony D. Cornetto III, Ashley Dunn, Eric Sauer",
    publisher: "SAE International; SEA Limited",
    year: 2009,
    url: "https://redlightrobber.com/red/links_pdf/Truck-Brake-Lag-Times-2009.pdf",
    retrieved: "2026-11-26",
    applies: "2006 International 9400i 6x4 加 Trailmobile 48 ft 平板，TRC 混凝土 skid pad（ASTM peak 0.93、slide 0.82），空車與 GCW 80,000 lb，30 與 60 mph，ABS，穩態減速度 0.37 到 0.64 g；濕 Jennite 彎道半載 0.13 到 0.20 g",
    supports: ["max_decel_mps2", "surface friction"],
    note: "pdftotext 全文，Table A、C、E 逐次讀。網路轉載版，非 SAE 官方頁面。一輛車一個場地，SD 是重複量測。"
  },
  {
    id: "altoona-new-flyer-xd40-1211",
    kind: "report",
    title: "STURAA Test 12 Year 500,000 Mile Bus: New Flyer of America Model XD40 (Bus 1211)",
    publisher: "Penn State Altoona Bus Research and Testing Center; PennDOT",
    year: 2012,
    url: "https://www.pa.gov/content/dam/copapwp-pagov/en/penndot/documents/programs-and-doing-business/transit/procurement/documents/new-flyer-of-america-model-xd40.pdf",
    retrieved: "2026-11-26",
    applies: "40 ft 柴油市區公車，GVW 39,980 lb 滿載，乾（skid number 70 至 76）20、30、40、45 mph 與濕（30 至 36）20 mph 各四次停車距離；車身尺寸（軸距 283.25 in、前懸 86.0 in、後懸 120.75 in、全長 40 ft 10 in）",
    supports: ["max_decel_mps2", "wheelbase_m", "overhang_front_m", "overhang_rear_m"],
    note: "pdftotext 全文。距離平均（含建立時間）換算減速度；乾 20 mph 比濕 20 mph 長，報告沒有解釋。"
  },
  {
    id: "rose-motorcyclist-braking-review",
    kind: "report",
    title: "Braking Capabilities of Motorcyclists: A Literature Review Update",
    authors: "Nathan A. Rose",
    publisher: "nathanarose.com",
    url: "https://www.nathanarose.com/blog/braking-capabilities-of-motorcyclists-a-literature-review-update",
    retrieved: "2026-11-26",
    applies: "15 項機車煞車研究的整理：乾瀝青非 ABS 0.62 到 0.67 g（SD 0.12 到 0.15）、ABS 0.80 g（SD 0.11）、濕路單一值",
    supports: ["max_decel_mps2"],
    note: "第二手綜述；網頁文字經 WebFetch 摘要器讀，總表是圖片沒讀。原始論文（Vavryn 2004、Bartlett 2007 等）沒打開；0.67 ± 0.14 的歸屬有衝突。"
  },
  {
    id: "hart-bruza-brake-comparison",
    kind: "paper",
    title: "Brake System Comparison for European and North-American Heavy Vehicles",
    authors: "Peter Hart; Les Bruza",
    publisher: "HVTT Forum",
    url: "https://hvttforum.org/wp-content/uploads/2019/11/Hart-Brake-System-Comparison-for-European-and-North-American-Heavy-Vehicles.pdf",
    retrieved: "2026-11-26",
    applies: "連續灑水、估計 μ 0.45、半徑 152.4 m 彎道上的聯結車最大穩定平均減速度 0.156 到 0.273 g",
    supports: ["surface friction"],
    note: "pdftotext 全文。彎道限制，不是直線能力。出版年未知（只知道檔案路徑為 2019/11 上傳），入庫時查證。"
  },
  {
    id: "autodata-corolla-e210-hybrid",
    kind: "report",
    title: "Toyota Corolla XII (E210) 1.8i (122 Hp) Hybrid e-CVT — auto-data.net",
    publisher: "auto-data.net（第三方資料庫）",
    url: "https://www.auto-data.net/en/toyota-corolla-xii-e210-1.8i-122hp-hybrid-e-cvt-37775",
    retrieved: "2026-11-26",
    applies: "全球版 E210 轎車：長 4,630、軸距 2,700、前懸 935、後懸 995 mm、輪距 1,531／1,544 mm；最小迴轉直徑 10.4 到 10.8 m",
    supports: ["wheelbase_m", "overhang_front_m", "overhang_rear_m"],
    note: "WebFetch 讀單一頁面，經摘要器轉述。是全球版而非台灣 Altis 頁面，但長與軸距與台灣 Altis 相同。第三方資料庫，沒有原廠頁面佐證。"
  },
  {
    id: "autodata-corolla-cross-2024-hybrid",
    kind: "report",
    title: "Toyota Corolla Cross (facelift 2024) 1.8 (140 Hp) Hybrid e-CVT — auto-data.net",
    publisher: "auto-data.net（第三方資料庫）",
    url: "https://www.auto-data.net/en/toyota-corolla-cross-facelift-2024-1.8-140hp-hybrid-e-cvt-55141",
    retrieved: "2026-11-26",
    applies: "長 4,460、軸距 2,640、前懸 955、後懸 865 mm、輪距 1,560 mm；頁面沒有轉彎直徑",
    supports: ["wheelbase_m", "overhang_front_m", "overhang_rear_m"],
    note: "WebFetch 讀單一頁面，經摘要器轉述。是 2024 年式 hybrid，不是台灣汽油豪華版；長與軸距需和 `ucar-corolla-cross-spec` 對照。"
  }
];

// Sources whose numbers were read again from the original document in T8 (2026-12-09). The mark is added to the source note.
const RECHECKED_IN_T8 = {
  "nhtsa-fr-2001-07-17-ncap-brake-notice": "T8 2026-12-09 以 curl 取 govinfo PDF 再讀 pdftotext：組平均距離 46.3、51.2、50.3、52.7、56.4、62.2 m 與標準差範圍逐項相符。",
  "altoona-new-flyer-xd40-1211": "T8 2026-12-09 以 curl 取 PDF 再讀 pdftotext：煞車四個平均距離（37.48、66.78、107.26、137.06、濕 30.98 ft）與第 4.1 節加速時間（三次順逆時針共六次，10 至 40 mph）逐項讀自原文。",
  "sae-2009-01-2918-truck-brake-timing": "T8 2026-12-09 以 curl 取 PDF 再讀 pdftotext：Table C 與 E 的穩態減速度逐次值與筆記相符（空車八次均值 0.53 g，滿載八次 0.49 g）；skid pad PFC 0.93、0.82。",
  "autodata-corolla-e210-hybrid": "T8 2026-12-09 以 curl 取 HTML 原文再讀：0 至 100 km/h 11 s、前懸 935、後懸 995、軸距 2700、前輪距 1531、最小迴轉直徑 10.4 至 10.8 m。",
  "autodata-corolla-cross-2024-hybrid": "T8 2026-12-09 以 curl 取 HTML 原文再讀：0 至 100 km/h 10 s、軸距 2640、前懸 955、後懸 865。",
};

const FROM_T8 = [
  {
    id: "agrawal-2026-chennai-uav-minimum-gap",
    kind: "paper",
    title: "Beyond Lanes: Traffic Flow Dynamics in Disordered Conditions Based on High-Resolution Trajectory Data (arXiv:2608.00602v1, preprint, not peer reviewed)",
    authors: "Shrey Agrawal, Gowri Asaithambi, Venkatesan Kanagaraj, Martin Treiber, Ostap Okhrin, Harish Babu Kumara",
    publisher: "arXiv (physics.soc-ph)",
    year: 2026,
    url: "https://arxiv.org/pdf/2608.00602",
    retrieved: "2026-12-09",
    applies: "Table 2：停止中跟車對的最小間距（兩車皆停 ≥ 3 s、車尾到車頭）依車種的觀測數、均值、中位數、SD、P25、P75、P90；二輪 450 對、小客車 552 對、輕商用車 19 對、重商用車 11 對、三輪 91 對。地點為清奈 Saidapet 六線分隔幹道一個路段，兩段無人機飛行共 36 分鐘（2023-06-26 09:30 至 10:30），約 5,891 條軌跡；軌跡位置 MAE 0.238 m（Table 1）。",
    supports: ["standstill_gap_m"],
    note: "pdftotext 全文原文（curl 取 arXiv PDF）。單一地點、36 分鐘、印度混合車流，不是台灣。位置誤差 0.24 m 與量到的間距同量級（均值 0.7 至 1.5 m），所以分布的下尾不可靠。觀測單位是跟車對，同一輛車可能在不同時段出現在多個對裡，論文沒有說明去重。作者自己說輕、重商用車的穩態停止觀測太少，不估計分布。HCV 類別包含公車與多軸貨車（中位長度 11.97 m）。預印本，未經同儕審查。",
  },
  {
    id: "ramireddy-2021-pp-accel-decel",
    kind: "paper",
    title: "Acceleration and Deceleration Rates of Various Vehicle Categories at Signalized Intersections in Mixed Traffic Conditions",
    authors: "Sushmitha Ramireddy, Vineethreddy Ala, Ravishankar KVR, Arpan Mehar",
    publisher: "Periodica Polytechnica Transportation Engineering 49(4), pp. 324-332 (CC BY)",
    year: 2021,
    url: "https://pp.bme.hu/tr/article/view/16796",
    retrieved: "2026-12-09",
    applies: "Table 1、3：印度 Hyderabad 與 Warangal 24 個號誌路口進口道，二輪、三輪、小客車、輕商用車各 40 次以上行駛的進口道平均加速度；全部進口道平均：二輪 0.599、三輪 0.427、小客車 0.485、輕商用車 0.461 m/s²（Table 1 文字）。",
    supports: ["acceleration_mps2"],
    note: "pdftotext 全文原文（curl 取 PDF，CC BY）。量的是號誌進口道加速階段的平均加速度（以手機 OSM Tracker 一秒間隔算），不是最大加速能力；每個格子是 40 次行駛的平均，沒有個別車輛的 SD。印度混合車流，不是台灣。",
  },
  {
    id: "parkin-rotheram-2010-bicycle-acceleration",
    kind: "abstract-only",
    title: "Design speeds and acceleration characteristics of bicycle traffic for use in planning, design and appraisal",
    authors: "John Parkin, Jonathon Rotheram",
    publisher: "Transport Policy 17(5), pp. 335-341 (Elsevier); abstract via IDEAS/RePEc",
    year: 2010,
    url: "https://ideas.repec.org/a/eee/trapol/v17y2010i5p335-341.html",
    retrieved: "2026-12-09",
    applies: "摘要：Leeds 日常騎士群體以 GPS 與心率計記錄；平地平均加速度 0.231 m/s²、加速階段平均持續 26 s、加速階段平均輸出功率約 120 W；平地 85 百分位速度 22 km/h。",
    supports: ["acceleration_mps2"],
    note: "只有摘要免費可讀（WebFetch 讀 IDEAS 頁，經摘要器，數字逐項引述）；全文（UWE 典藏的作者稿）回傳 403，沒有重試。摘要沒有人數與 SD。量的是整個加速階段（到巡航速度）的平均，不是起步最大加速度。",
  },
  {
    id: "gogoro-s1-spec",
    kind: "manufacturer",
    title: "Gogoro S1 specifications (gogoro.com)",
    publisher: "Gogoro Inc.",
    url: "https://www.gogoro.com/smartscooter/s-performance/s1/spec",
    retrieved: "2026-12-09",
    applies: "ACCELERATION (0~50 KM/H) 3.7 sec；測試條件頁尾：63 kg 騎士、一般瀝青 0% 坡、GPS 測速、Sport Activation 與 Super Boost 開啟。長寬高 1,730 x 690 x 1,035 mm。",
    supports: ["acceleration_mps2"],
    note: "curl 取 HTML 原文再讀。廠商自測、最佳模式（Super Boost），是高性能電動速克達，不代表 125 cc 速克達的典型值；頁尾自述數字僅供參考。只有這一款，沒有其他速克達的原廠加速資料。",
  },
  {
    id: "freight-curriculum-acceleration",
    kind: "report",
    title: "4.1 Acceleration (Freight Curriculum, Washburn)",
    publisher: "swash17.github.io（教學網頁，作者 S. Washburn）",
    url: "https://swash17.github.io/FreightCurriculum/acceleration.html",
    retrieved: "2026-12-09",
    applies: "重載（60,000 至 80,000 lb）卡車從靜止、平坦路面的最大加速度「on the order of 3.5 ft/s/s」（約 1.07 m/s²），隨速度近似線性下降到約 75 mi/h 為零。",
    supports: ["acceleration_mps2"],
    note: "WebFetch 讀頁面（摘要器，數字逐項引述）。該句沒有引用出處（頁面只在別處引用 Ozkul 與 Washburn 2015 的上坡圖），所以是第二手、無出處的數量級；不是量測資料。",
  },
];

export const SOURCES_V2 = [...FROM_G7_NOTES.map(source => (
  RECHECKED_IN_T8[source.id] ? { ...source, note: `${source.note} ${RECHECKED_IN_T8[source.id]}` } : source
)), ...FROM_T8];
