// Motorcycle share defaults by jurisdiction, with their sources. Only free, public national statistics are used. A "share" here
// is the share of generated trips that are motorcycles (the scene generator draws each trip's vehicle type from it), while the
// statistics measure the share of vehicle-miles driven on the whole national road network. The two agree only if trips are
// about equally long, and a national figure does not describe one junction; the Studio says so wherever it shows the number.
// The scene generator takes whole percentages (SITE_TRAFFIC_LIMITS), so `percent` is the measured share rounded to an integer.
//
// status "cited": percent comes from the source below. status "none": no usable traffic-share source was found (the reviewed
// sources are listed with why they do not measure it), so the country uses the global fallback.
// Retrieved 2026-12-09 (the free pages and the PDF named in `url`).

export const GLOBAL_MIX = Object.freeze({
  // Existing behaviour of research/site-scenario.mjs when no share is set: every third trip is a motorcycle (single-route
  // profile) or one in three by the demand generator's random draw (multi-route profiles).
  percent: 33,
  status: "assumption",
  text: "預設假設：每三輛有一輛機車",
});

export const JURISDICTION_MIX = Object.freeze({
  GB: Object.freeze({
    name: "英國", status: "cited", percent: 1, measured_percent: 0.88, year: 2023,
    label: "英國道路交通統計 2023",
    measure: "全英國（Great Britain）所有道路的機動車行駛里程中，機車所占比例（2.9 十億車英里，全部 330.8 十億車英里）",
    source: {
      title: "Road traffic estimates in Great Britain: 2023, Headline figures（Table 1）與 Traffic in Great Britain by vehicle type",
      publisher: "UK Department for Transport", series: "Road traffic statistics（TRA01 系列；本項數字取自上述頁面的 Table 1 與正文）",
      urls: ["https://www.gov.uk/government/statistics/road-traffic-estimates-in-great-britain-2023/road-traffic-estimates-in-great-britain-2023-headline-figures",
        "https://www.gov.uk/government/statistics/road-traffic-estimates-in-great-britain-2023/road-traffic-estimates-in-great-britain-2023-traffic-in-great-britain-by-vehicle-type"],
      note: "DfT 正文寫「機車占交通量 1%」；0.88% 是 2.9 ÷ 330.8 的除法，不是 DfT 發布的數字。",
    },
  }),
  US: Object.freeze({
    name: "美國", status: "cited", percent: 1, measured_percent: 0.62, year: 2023,
    label: "美國聯邦公路總署統計 2023",
    measure: "全美所有道路的機動車行駛里程中，機車所占比例（20,181 百萬車英里，全部 3,246,817 百萬車英里；僅城市道路為 0.63%）",
    source: {
      title: "Highway Statistics 2023, Table VM-1: Annual Vehicle Distance Traveled in Miles and Related Data, by Highway Category and Vehicle Type",
      publisher: "US Federal Highway Administration", series: "Highway Statistics（2025-03 更新）",
      urls: ["https://www.fhwa.dot.gov/policyinformation/statistics/2023/pdf/vm1.pdf"],
      note: "0.62% 是 20,181 ÷ 3,246,817 的除法，不是 FHWA 發布的數字。",
    },
  }),
  TW: Object.freeze({
    name: "台灣", status: "none", percent: null, year: null,
    label: null,
    measure: null,
    source: null,
    reviewed: Object.freeze([
      "交通部統計處「民眾日常使用運具狀況調查」（111 年）：機車占外出旅次的 45.8%、自用小客車 25.0%。這是人的旅次運具占比，不是路上車輛的比例。",
      "交通部公路局機動車輛登記數（機車約 1,468 萬輛、自用小客車約 717 萬輛）：這是登記數，不是路上車流。",
    ]),
    note: "找不到可引用的全國車流（車輛數或車公里）機車比例，所以台灣沿用全球假設。若要精確，請在地點或本次執行直接設定。",
  }),
});
