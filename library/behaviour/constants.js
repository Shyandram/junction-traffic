// Appendix B of the G27 spec (docs/superpowers/specs/2026-11-26-g27-behaviour-rules-design.md): constants and deterministic rules that stay
// fixed in every D item's recommendation (D23a). Data only: no engine reads this registry in 1a, and nothing here is sampled.
// Each row is copied from the spec table: appendixRow is the first cell, rule the 現值 cell verbatim, inventory the 清單 cell split on 、,
// decision the 所屬 D cell. A constant's display is the literal as it appears in the cell; where a cell names a replacement that a later D item
// makes (for example 1.6b 改讀 D15), the scalar stays as it is today and the replacement text stays in `rule`.
// Tag: "[假設]" for the friction limit (the spec says so until G7 supplies a source), "[選擇]" for every other row.
// decision is the bare D code; a parenthetical in the spec's D cell (S-31: G26-D23 (b)) is kept in the row's note. A constant with a
// `from` field takes its value from that row of the inventory table §2.20 (S-51..S-55), because the spec cell only says 見清單 §2.20.

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

export const NAMED_CONSTANTS = deepFreeze([
  {
    appendixRow: "緊急煞車的觸發門檻",
    decision: "D12",
    inventory: ["S-02"],
    rule: "間距 (−3, 0) m、v > 0.5 m/s",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_EMERGENCY_BRAKE_GAP_LOWER_M", value: -3, display: "−3", unit: "m" },
      { name: "SANDBOX_EMERGENCY_BRAKE_GAP_UPPER_M", value: 0, display: "0", unit: "m" },
      { name: "SANDBOX_EMERGENCY_BRAKE_MIN_SPEED_MPS", value: 0.5, display: "0.5", unit: "m/s" },
    ],
  },
  {
    appendixRow: "加速度上限倍數",
    decision: "D12",
    inventory: ["S-03"],
    rule: "1.3·a",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_ACCEL_CAP_FACTOR", value: 1.3, display: "1.3", unit: null },
    ],
  },
  {
    appendixRow: "摩擦極限",
    decision: "D12",
    inventory: ["S-47"],
    rule: "0.92μg，G7 補出處前標 [假設]",
    tag: "[假設]",
    constants: [
      { name: "SANDBOX_FRICTION_LIMIT_FACTOR_OF_MU_G", value: 0.92, display: "0.92", unit: null },
    ],
  },
  {
    appendixRow: "時制產生黃燈",
    decision: "D23",
    inventory: ["S-09"],
    rule: "clamp(round(0.6·平均淨空), 2, 4)，黃 3、全紅 2",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_YELLOW_CLEARANCE_FACTOR", value: 0.6, display: "0.6", unit: null },
      { name: "SANDBOX_YELLOW_MIN_S", value: 2, display: "2", unit: "s" },
      { name: "SANDBOX_YELLOW_MAX_S", value: 4, display: "4", unit: "s" },
      { name: "SANDBOX_YELLOW_DEFAULT_S", value: 3, display: "3", unit: "s" },
      { name: "SANDBOX_ALL_RED_DEFAULT_S", value: 2, display: "2", unit: "s" },
    ],
  },
  {
    appendixRow: "完全停止的速度容差與範圍",
    decision: "D26",
    inventory: ["S-50"],
    rule: "v < 0.15 m/s、1.6 m 內",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_FULL_STOP_SPEED_MPS", value: 0.15, display: "0.15", unit: "m/s" },
      { name: "SANDBOX_FULL_STOP_RANGE_M", value: 1.6, display: "1.6", unit: "m" },
    ],
  },
  {
    appendixRow: "入口空間門檻",
    decision: "D34",
    inventory: ["S-13"],
    rule: "s0 + 1.5 m",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_ENTRY_SPACE_MARGIN_M", value: 1.5, display: "1.5", unit: "m" },
    ],
  },
  {
    appendixRow: "讓路標誌的接近上限",
    decision: "D35",
    inventory: ["S-16"],
    rule: "30 m 內 max(4.5, 0.45·d)",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_YIELD_SIGN_RANGE_M", value: 30, display: "30", unit: "m" },
      { name: "SANDBOX_YIELD_SIGN_MIN_SPEED_MPS", value: 4.5, display: "4.5", unit: "m/s" },
      { name: "SANDBOX_YIELD_SIGN_DISTANCE_FACTOR", value: 0.45, display: "0.45", unit: "1/s" },
    ],
  },
  {
    appendixRow: "讓路位置的扣減",
    decision: "D35",
    inventory: ["S-19"],
    rule: "1.5 m",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_YIELD_POSITION_OFFSET_M", value: 1.5, display: "1.5", unit: "m" },
    ],
  },
  {
    appendixRow: "優先車到達時間的預測",
    decision: "D35",
    inventory: ["C-22"],
    rule: "以加速度加速到 cruise 的最早到達",
    tag: "[選擇]",
    constants: [],
  },
  {
    appendixRow: "匯流探測",
    decision: "D36",
    inventory: ["S-17"],
    rule: "2.5 m、墊量 0.4 m",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_MERGE_PROBE_M", value: 2.5, display: "2.5", unit: "m" },
      { name: "SANDBOX_MERGE_PAD_M", value: 0.4, display: "0.4", unit: "m" },
    ],
  },
  {
    appendixRow: "匯流保護與拉鍊",
    decision: "D36",
    inventory: ["C-25"],
    rule: "提名順序：已承諾者 → 未讓過者 → 請求早者 → id；同時到達的容差 1e-6 s；`WAITING_RIVAL` 3 m／2 m/s；前視 4 s；出口淨空 4 m",
    tag: "[選擇]",
    constants: [
      { name: "CORRIDOR_MERGE_SIMULTANEOUS_TOLERANCE_S", value: 1e-06, display: "1e-6", unit: "s" },
      { name: "CORRIDOR_MERGE_WAITING_RIVAL_DISTANCE_M", value: 3, display: "3", unit: "m" },
      { name: "CORRIDOR_MERGE_WAITING_RIVAL_SPEED_MPS", value: 2, display: "2", unit: "m/s" },
      { name: "CORRIDOR_MERGE_LOOKAHEAD_S", value: 4, display: "4", unit: "s" },
      { name: "CORRIDOR_MERGE_EXIT_CLEARANCE_M", value: 4, display: "4", unit: "m" },
    ],
  },
  {
    appendixRow: "沙盒的 `mustYield` 排序",
    decision: "D37",
    inventory: ["S-18"],
    rule: "已承諾：有效距離 < 1.5 m，或 v > 2 m/s 且有效距離 < v²/(2·1.6b)（1.6b 改讀 D15）；同時到達 0.3 s 內以 id 決定；自己時間用 max(v, 2)、對方用 max(v, 1)",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_MUST_YIELD_COMMITTED_DISTANCE_M", value: 1.5, display: "1.5", unit: "m" },
      { name: "SANDBOX_MUST_YIELD_COMMITTED_SPEED_MPS", value: 2, display: "2", unit: "m/s" },
      { name: "SANDBOX_MUST_YIELD_BRAKE_FACTOR", value: 1.6, display: "1.6", unit: null },
      { name: "SANDBOX_MUST_YIELD_SIMULTANEOUS_S", value: 0.3, display: "0.3", unit: "s" },
      { name: "SANDBOX_MUST_YIELD_SELF_MIN_SPEED_MPS", value: 2, display: "2", unit: "m/s" },
      { name: "SANDBOX_MUST_YIELD_OTHER_MIN_SPEED_MPS", value: 1, display: "1", unit: "m/s" },
    ],
  },
  {
    appendixRow: "多向停的排序",
    decision: "D37",
    inventory: ["C-30"],
    rule: "停妥者先於滾動者、緊急車先、完全停止早者、右側無車、id",
    tag: "[選擇]",
    constants: [],
  },
  {
    appendixRow: "路徑衝突的前視",
    decision: "D36",
    inventory: ["C-27"],
    rule: "4 s，到達早者先",
    tag: "[選擇]",
    constants: [
      { name: "CORRIDOR_PATH_CONFLICT_LOOKAHEAD_S", value: 4, display: "4", unit: "s" },
    ],
  },
  {
    appendixRow: "保留式互斥",
    decision: "D36",
    inventory: ["C-28"],
    rule: "先保留者先走",
    tag: "[選擇]",
    constants: [],
  },
  {
    appendixRow: "幾何淨空點的邊際與解析度",
    decision: "D36",
    inventory: ["C-72"],
    rule: "1e-5 m、0.05 m",
    tag: "[選擇]",
    constants: [
      { name: "CORRIDOR_CLEARANCE_POINT_MARGIN_M", value: 1e-05, display: "1e-5", unit: "m" },
      { name: "CORRIDOR_CLEARANCE_POINT_RESOLUTION_M", value: 0.05, display: "0.05", unit: "m" },
    ],
  },
  {
    appendixRow: "壅塞輪流的判定",
    decision: "D37",
    inventory: ["C-29"],
    rule: "排隊距離 min(18, 前視)、≤ 1 m/s、≥ 2 輛",
    tag: "[選擇]",
    constants: [
      { name: "CORRIDOR_CONGESTION_QUEUE_DISTANCE_MAX_M", value: 18, display: "18", unit: "m" },
      { name: "CORRIDOR_CONGESTION_QUEUE_SPEED_MPS", value: 1, display: "1", unit: "m/s" },
      { name: "CORRIDOR_CONGESTION_QUEUE_MIN_VEHICLES", value: 2, display: "2", unit: null },
    ],
  },
  {
    appendixRow: "行人相關的車輛常數",
    decision: "D38",
    inventory: ["S-23"],
    rule: "CROSSWALK_CLEAR 0.5、HOLD 1.0 等",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_CROSSWALK_CLEAR", value: 0.5, display: "0.5", unit: null },
      { name: "SANDBOX_CROSSWALK_HOLD", value: 1, display: "1.0", unit: null },
    ],
  },
  {
    appendixRow: "行人預視的步調下限與目標速度",
    decision: "D38",
    inventory: ["C-77"],
    rule: "0.8 m/s、0 或 0.8 m/s",
    tag: "[選擇]",
    constants: [
      { name: "CORRIDOR_PEDESTRIAN_PREVIEW_MIN_PACE_SPEED_MPS", value: 0.8, display: "0.8", unit: "m/s" },
      { name: "CORRIDOR_PEDESTRIAN_PREVIEW_TARGET_SPEED_MPS", value: 0.8, display: "0.8", unit: "m/s" },
    ],
  },
  {
    appendixRow: "換車道的意圖與冷卻",
    decision: "D42",
    inventory: ["C-37"],
    rule: "意圖 8 s、冷卻 3 s、隊列前車 ≤ 2 m/s",
    tag: "[選擇]",
    constants: [
      { name: "CORRIDOR_LANE_CHANGE_INTENT_S", value: 8, display: "8", unit: "s" },
      { name: "CORRIDOR_LANE_CHANGE_COOLDOWN_S", value: 3, display: "3", unit: "s" },
      { name: "CORRIDOR_LANE_CHANGE_QUEUE_LEADER_SPEED_MPS", value: 2, display: "2", unit: "m/s" },
    ],
  },
  {
    appendixRow: "壅塞改道的延誤估計",
    decision: "D42",
    inventory: ["C-62"],
    rule: "Σ 時距·max(0, 1 − v/cruise)，每 `intervalTicks`",
    tag: "[選擇]",
    constants: [],
  },
  {
    appendixRow: "繞行前視與放棄",
    decision: "D43",
    inventory: ["S-28", "S-30"],
    rule: "max(18, 4v)；停滯 5 s 放棄、冷卻 2.5 s",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_DETOUR_LOOKAHEAD_MIN_M", value: 18, display: "18", unit: "m" },
      { name: "SANDBOX_DETOUR_LOOKAHEAD_SPEED_FACTOR_S", value: 4, display: "4", unit: "s" },
      { name: "SANDBOX_DETOUR_STALL_ABANDON_S", value: 5, display: "5", unit: "s" },
      { name: "SANDBOX_DETOUR_COOLDOWN_S", value: 2.5, display: "2.5", unit: "s" },
    ],
  },
  {
    appendixRow: "鑽縫的側向淨距斜率",
    decision: "D43",
    inventory: ["S-29"],
    rule: "clearance + 0.012·v（clearance 改成 z₄ 的每車因子）",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_FILTER_CLEARANCE_SLOPE_S", value: 0.012, display: "0.012", unit: "s" },
    ],
  },
  {
    appendixRow: "鑽縫的速度與淨距預設",
    decision: "D43",
    inventory: ["C-40"],
    rule: "側向速度 0.8、鑽縫速度 4、邊緣淨距 0.1 等（最小側向距離改讀 z₄）",
    tag: "[選擇]",
    constants: [
      { name: "CORRIDOR_FILTER_LATERAL_SPEED_MPS", value: 0.8, display: "0.8", unit: "m/s" },
      { name: "CORRIDOR_FILTER_SPEED_MPS", value: 4, display: "4", unit: "m/s" },
      { name: "CORRIDOR_FILTER_EDGE_CLEARANCE_M", value: 0.1, display: "0.1", unit: "m" },
    ],
  },
  {
    appendixRow: "待轉區的決策距離與換通道速度",
    decision: "D44",
    inventory: ["C-74", "C-75"],
    rule: "12 m；1.2 m/s",
    tag: "[選擇]",
    constants: [
      { name: "CORRIDOR_WAITING_AREA_DECISION_DISTANCE_M", value: 12, display: "12", unit: "m" },
      { name: "CORRIDOR_WAITING_AREA_TRANSFER_SPEED_MPS", value: 1.2, display: "1.2", unit: "m/s" },
    ],
  },
  {
    appendixRow: "待轉區格位",
    decision: "D44",
    inventory: ["C-73"],
    rule: "不跳格、停在格位中心、等出口號誌、選用 `require_new_exit_green`、五次平滑側移",
    tag: "[選擇]",
    constants: [],
  },
  {
    appendixRow: "待轉區通道選擇的資訊",
    decision: "D44",
    inventory: ["C-74"],
    rule: "駕駛知道每個通道的確實排隊數；較近的車先選",
    tag: "[選擇]",
    constants: [],
  },
  {
    appendixRow: "窄路會車",
    decision: "D47",
    inventory: ["S-34"],
    rule: "需寬 w1 + w2 + 0.9 m、對峙 6 s、60／30／15 m、速度 clamp(1.4 + 4·(寬 − 需寬), 1.4, 4.5)",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_NARROW_WIDTH_MARGIN_M", value: 0.9, display: "0.9", unit: "m" },
      { name: "SANDBOX_NARROW_STANDOFF_S", value: 6, display: "6", unit: "s" },
      { name: "SANDBOX_NARROW_DISTANCE_FAR_M", value: 60, display: "60", unit: "m" },
      { name: "SANDBOX_NARROW_DISTANCE_MID_M", value: 30, display: "30", unit: "m" },
      { name: "SANDBOX_NARROW_DISTANCE_NEAR_M", value: 15, display: "15", unit: "m" },
      { name: "SANDBOX_NARROW_SPEED_BASE_MPS", value: 1.4, display: "1.4", unit: "m/s" },
      { name: "SANDBOX_NARROW_SPEED_SLOPE_PER_M", value: 4, display: "4", unit: "1/s" },
      { name: "SANDBOX_NARROW_SPEED_MIN_MPS", value: 1.4, display: "1.4", unit: "m/s" },
      { name: "SANDBOX_NARROW_SPEED_MAX_MPS", value: 4.5, display: "4.5", unit: "m/s" },
    ],
  },
  {
    appendixRow: "窄路的讓路順序",
    decision: "D47",
    inventory: ["S-35"],
    rule: "車長差 > 2 m 時短者讓、較近的寬處",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_NARROW_LENGTH_DIFF_M", value: 2, display: "2", unit: "m" },
    ],
  },
  {
    appendixRow: "倒車",
    decision: "D47",
    inventory: ["S-36"],
    rule: "−1.0 m/s²、−1.2 m/s，下限 −1.5（待 G7）",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_REVERSE_ACCEL_MPS2", value: -1, display: "−1.0", unit: "m/s²" },
      { name: "SANDBOX_REVERSE_SPEED_MPS", value: -1.2, display: "−1.2", unit: "m/s" },
      { name: "SANDBOX_REVERSE_SPEED_FLOOR_MPS", value: -1.5, display: "−1.5", unit: "m/s" },
    ],
  },
  {
    appendixRow: "窄路占用的等待優先",
    decision: "D47",
    inventory: ["S-37"],
    rule: "12 s／40 s",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_NARROW_WAIT_PRIORITY_SHORT_S", value: 12, display: "12", unit: "s" },
      { name: "SANDBOX_NARROW_WAIT_PRIORITY_LONG_S", value: 40, display: "40", unit: "s" },
    ],
  },
  {
    appendixRow: "單線路段",
    decision: "D47",
    inventory: ["C-42"],
    rule: "批次 3 輛、清空 0、前視 25 m",
    tag: "[選擇]",
    constants: [
      { name: "CORRIDOR_SINGLE_LANE_BATCH_SIZE", value: 3, display: "3", unit: null },
      { name: "CORRIDOR_SINGLE_LANE_CLEARANCE", value: 0, display: "0", unit: "tick" },
      { name: "CORRIDOR_SINGLE_LANE_LOOKAHEAD_M", value: 25, display: "25", unit: "m" },
    ],
  },
  {
    appendixRow: "旗手與警察的控制常數",
    decision: "D48",
    inventory: ["S-38"],
    rule: "照 G19 的逐值標記",
    tag: "[選擇]",
    constants: [],
  },
  {
    appendixRow: "路口淨空判定",
    decision: "D51",
    inventory: ["S-41"],
    rule: "出口空間 < 距離 + 車長 + 2.5 m、有效距離 ≥ 1.5 m、v ≤ 2、停在距離 − 2.0 m（1.6b 改讀 D15）",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_JUNCTION_CLEAR_EXIT_MARGIN_M", value: 2.5, display: "2.5", unit: "m" },
      { name: "SANDBOX_JUNCTION_CLEAR_MIN_EFFECTIVE_DISTANCE_M", value: 1.5, display: "1.5", unit: "m" },
      { name: "SANDBOX_JUNCTION_CLEAR_MAX_SPEED_MPS", value: 2, display: "2", unit: "m/s" },
      { name: "SANDBOX_JUNCTION_CLEAR_STOP_OFFSET_M", value: 2, display: "2.0", unit: "m" },
      { name: "SANDBOX_JUNCTION_CLEAR_BRAKE_FACTOR", value: 1.6, display: "1.6", unit: null },
    ],
  },
  {
    appendixRow: "出口接收與儲存",
    decision: "D51",
    inventory: ["C-45", "C-61"],
    rule: "下游空間要容下車長（加出口淨空或平交道緩衝）；C++ 加上同 movement 其他擁有者保留的長度、選用的 `credit_occupancy`、衝突淨空點前的 `ConflictHold`",
    tag: "[選擇]",
    constants: [],
  },
  {
    appendixRow: "死結 ghost",
    decision: "D51",
    inventory: ["S-42"],
    rule: "互卡 10 s、穿越 8 s",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_DEADLOCK_STUCK_S", value: 10, display: "10", unit: "s" },
      { name: "SANDBOX_DEADLOCK_GHOST_CROSSING_S", value: 8, display: "8", unit: "s" },
    ],
  },
  {
    appendixRow: "視距速度的餘裕",
    decision: "D53",
    inventory: ["S-48"],
    rule: "0.85（反應時間改讀 D54）",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_SIGHT_SPEED_MARGIN", value: 0.85, display: "0.85", unit: null },
    ],
  },
  {
    appendixRow: "天氣上限的更新間隔",
    decision: "D53",
    inventory: ["S-49"],
    rule: "0.5 s",
    tag: "[選擇]",
    constants: [
      { name: "SANDBOX_WEATHER_CAP_INTERVAL_S", value: 0.5, display: "0.5", unit: "s" },
    ],
  },
  {
    appendixRow: "研究核心的視距速度",
    decision: "D53",
    inventory: ["C-48"],
    rule: "視距 = ln(20)/消光係數；反應 `WEATHER_REACTION_S` 1.2 s（D54 之後改讀反應特性）",
    tag: "[選擇]",
    constants: [
      { name: "CORRIDOR_VISIBILITY_LN_ARGUMENT", value: 20, display: "20", unit: null },
      { name: "CORRIDOR_WEATHER_REACTION_S", value: 1.2, display: "1.2", unit: "s" },
    ],
  },
  {
    appendixRow: "前車搜尋視界",
    decision: "D33",
    inventory: ["C-60"],
    rule: "v·dt + v²/(2·b_pref)，加時距項",
    tag: "[選擇]",
    constants: [],
  },
  {
    appendixRow: "自由速度取各上限的最小值",
    decision: "D33",
    inventory: ["C-05"],
    rule: "min(cruise、加速度、鑽車、換車道、閃黃、平交道、視距、停車接近、讓路接近、事故速限、行人預視、緊急車)",
    tag: "[選擇]",
    constants: [],
  },
  {
    appendixRow: "開口加速的排除條件",
    decision: "D33",
    inventory: ["C-07"],
    rule: "車速 ≥ `fullSpeed`、換車道中、待轉區、故障、事故、緊急讓道、鑽車車道",
    tag: "[選擇]",
    constants: [],
  },
  {
    appendixRow: "空間檢查的餘裕",
    decision: "D62",
    inventory: ["隱含第 13 條"],
    rule: "1 m",
    tag: "[選擇]",
    constants: [
      { name: "CORRIDOR_SPACE_CHECK_MARGIN_M", value: 1, display: "1", unit: "m" },
    ],
  },
  {
    appendixRow: "緊急車的察覺與讓道",
    decision: "D57",
    inventory: ["C-64", "C-65"],
    rule: "100 m、65 m、高差 2 m、透射率 0.05、反應 0；0.8 m/s、0.2／0.1 m、2.5 m/s、7 m/s",
    tag: "[選擇]",
    constants: [
      { name: "CORRIDOR_EMERGENCY_HEARING_RANGE_M", value: 100, display: "100", unit: "m" },
      { name: "CORRIDOR_EMERGENCY_VISUAL_RANGE_M", value: 65, display: "65", unit: "m" },
      { name: "CORRIDOR_EMERGENCY_HEIGHT_DIFFERENCE_M", value: 2, display: "2", unit: "m" },
      { name: "CORRIDOR_EMERGENCY_TRANSMISSION_THRESHOLD", value: 0.05, display: "0.05", unit: null },
      { name: "CORRIDOR_EMERGENCY_REACTION_STEPS", value: 0, display: "0", unit: null },
      { name: "CORRIDOR_EMERGENCY_PASSAGE_LATERAL_SPEED_MPS", value: 0.8, display: "0.8", unit: "m/s" },
      { name: "CORRIDOR_EMERGENCY_PASSAGE_LATERAL_CLEARANCE_M", value: 0.2, display: "0.2", unit: "m" },
      { name: "CORRIDOR_EMERGENCY_PASSAGE_EDGE_CLEARANCE_M", value: 0.1, display: "0.1", unit: "m" },
      { name: "CORRIDOR_EMERGENCY_PASSAGE_YIELD_SPEED_CAP_MPS", value: 2.5, display: "2.5", unit: "m/s" },
      { name: "CORRIDOR_EMERGENCY_PASSAGE_VEHICLE_SPEED_CAP_MPS", value: 7, display: "7", unit: "m/s" },
    ],
  },
  {
    appendixRow: "故障車的重找與放棄",
    decision: "D57",
    inventory: ["C-63"],
    rule: "1 s、5 s",
    tag: "[選擇]",
    constants: [
      { name: "CORRIDOR_BREAKDOWN_REFUGE_RETRY_S", value: 1, display: "1", unit: "s" },
      { name: "CORRIDOR_BREAKDOWN_REFUGE_WAIT_S", value: 5, display: "5", unit: "s" },
    ],
  },
  {
    appendixRow: "緊急車路口請求",
    decision: "D57",
    inventory: ["C-66"],
    rule: "max(聽覺, 視覺範圍) 內請求，近者先；開燈且號誌沒有故障保護時可闖紅燈",
    tag: "[選擇]",
    constants: [],
  },
  {
    appendixRow: "緊急車號誌優先",
    decision: "D57",
    inventory: ["C-67"],
    rule: "黃 → 全紅 → 緊急車綠 → 放行黃 → 全紅；衝突方向有人時延後",
    tag: "[選擇]",
    constants: [],
  },
  {
    appendixRow: "平交道",
    decision: "D57",
    inventory: ["C-68"],
    rule: "四相位；非 open 時關閉；駕駛完全遵從，沒有「停、看、聽」的完全停車",
    tag: "[選擇]",
    constants: [],
  },
  {
    appendixRow: "公車停站與停車場服務時間",
    decision: "D57",
    inventory: ["C-69", "C-70"],
    rule: "場景給的固定 tick 數",
    tag: "[選擇]",
    constants: [],
  },
  {
    appendixRow: "側向運動（非機車）：比例、上限、微移、minV、增益、ramp、crabV",
    decision: "D23",
    inventory: ["S-31"],
    rule: "其他車種 0.47、1.0、0.3、0.2、1.1、1.6、1.5",
    tag: "[選擇]",
    note: "所屬 D 欄原文：D23（依 G26-D23 (b)，2026-11-26）。只登錄「其他車種」的值；機車的值不在這一列。名稱依清單 S-31 的欄位順序：比例、上限、微移、minV、增益、ramp、crabV；清單沒有寫單位。",
    constants: [
      { name: "SANDBOX_LATERAL_OTHER_RATIO", value: 0.47, display: "0.47", unit: null },
      { name: "SANDBOX_LATERAL_OTHER_CAP", value: 1, display: "1.0", unit: null },
      { name: "SANDBOX_LATERAL_OTHER_NUDGE", value: 0.3, display: "0.3", unit: null },
      { name: "SANDBOX_LATERAL_OTHER_MIN_V", value: 0.2, display: "0.2", unit: null },
      { name: "SANDBOX_LATERAL_OTHER_GAIN", value: 1.1, display: "1.1", unit: null },
      { name: "SANDBOX_LATERAL_OTHER_RAMP", value: 1.6, display: "1.6", unit: null },
      { name: "SANDBOX_LATERAL_OTHER_CRAB_V", value: 1.5, display: "1.5", unit: null },
    ],
  },
  {
    appendixRow: "G26 提議的沙盒常數：`lateralClear` 餘裕、走廊半寬、彎道擺動、`continueManeuver`、道路邊界",
    decision: "D23",
    inventory: ["S-51～S-55"],
    rule: "見清單 §2.20",
    tag: "[選擇]",
    note: "現值欄只寫「見清單 §2.20」，沒有純量。常數的值取自清單 §2.20 的 S-51、S-52、S-54、S-55 列（每個常數的 from 欄指出列），來源檢查對的是清單，不是本文。S-53 的公式（κ/8·(L² + L_other²)）沒有登錄成常數：G26-D10 (a) 取代了它的幾何部分，只剩餘裕。清單沒有寫單位與各常數的語意，名稱是中性的。",
    constants: [
      { name: "SANDBOX_LATERAL_CLEAR_MARGIN_M", value: 0.2, display: "0.2", unit: "m", from: "S-51" },
      { name: "SANDBOX_LATERAL_CLEAR_WINDOW_PAD_M", value: 0.8, display: "0.8", unit: "m", from: "S-51" },
      { name: "SANDBOX_LEADER_CORRIDOR_MARGIN_M", value: 0.2, display: "0.2", unit: "m", from: "S-52" },
      { name: "SANDBOX_LEADER_CORRIDOR_SPEED_FACTOR_S", value: 0.015, display: "0.015", unit: "s", from: "S-52" },
      { name: "SANDBOX_CONTINUE_MANEUVER_CONSTANT_1", value: 0.15, display: "0.15", unit: null, from: "S-54" },
      { name: "SANDBOX_CONTINUE_MANEUVER_CONSTANT_2", value: 0.2, display: "0.2", unit: null, from: "S-54" },
      { name: "SANDBOX_CONTINUE_MANEUVER_CAP_FLOOR", value: 3, display: "3", unit: null, from: "S-54" },
      { name: "SANDBOX_CONTINUE_MANEUVER_CAP_SPEED_FACTOR", value: 1.2, display: "1.2", unit: null, from: "S-54" },
      { name: "SANDBOX_CONTINUE_MANEUVER_CONSTANT_3", value: 0.25, display: "0.25", unit: null, from: "S-54" },
      { name: "SANDBOX_ROAD_BOUNDARY_MARGIN_SMALL_M", value: 0.1, display: "0.1", unit: "m", from: "S-55" },
      { name: "SANDBOX_ROAD_BOUNDARY_MARGIN_LARGE_M", value: 0.6, display: "0.6", unit: "m", from: "S-55" },
    ],
  },
]);

const BY_NAME = new Map();
for (const row of NAMED_CONSTANTS) {
  for (const { name, value, unit } of row.constants) {
    BY_NAME.set(name, Object.freeze({ name, value, unit, inventory: row.inventory, decision: row.decision, tag: row.tag, appendixRow: row.appendixRow }));
  }
}

export function constant(name) {
  const found = BY_NAME.get(name);
  if (found === undefined) throw new Error(`unknown constant "${name}"`);
  return found;
}
