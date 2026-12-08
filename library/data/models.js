// Model definitions: what each model is, its equations, references, assumptions, validity, the fields it reads,
// and where it runs. Paths and symbols are checked against the files by models.test.mjs.
// Every numeric quantity an implemented model reads has a field key in `requires`. What stays out is named in
// `assumptions`: boolean flags (driveFront, lean), universal constants of the equations (air density, relaxation length)
// and values that an engine derives from other fields (pitch and roll inertia).

const BODY = ["length_m", "width_m", "height_m"];
const MASS = ["curb_mass_kg", "payload_kg"];
const CRUSH = ["front", "rear", "left", "right"].flatMap(zone => [`crush_${zone}_a_npm`, `crush_${zone}_b_npm2`, `crush_${zone}_max_m`]);
const MU_STATES = ["dry", "damp", "wet", "flooded", "snow", "slush", "ice", "wet_ice"];
const FRICTION = MU_STATES.flatMap(state => [`mu_peak_${state}`, `mu_slide_${state}`]);

// Quantities the vehicle model takes from the preset table in physics/vehicle.js, not from per-entity parameters.
// Size, mass and yaw inertia are the ones a caller overrides per entity (physics/world.js add), so they are not listed.
// Tyre inflation pressure for the Horne hydroplaning speed: the default argument of tyreFriction and hydroplaningSpeed, which no caller overrides.
const TYRE_PRESSURE = ["tyre_pressure_kpa"];
// Roll spring and damper: read by the four-wheel model only (a lean vehicle runs the pitch branch and has no roll spring).
const ROLL_PRESET = ["roll_stiffness_nmprad", "roll_damping_nmsprad"];

const impl = (engine, path, symbol) => ({ engine, path, symbol });

export const MODELS = [
  {
    id: "planar-two-axle",
    role: "dynamics",
    label: "兩軸平面車體",
    summary: "四輪車的平面動力學：縱向、側向與偏航三個自由度，含縱向與側向載荷轉移、每輪摩擦橢圓（峰值到滑動）、側偏角鬆弛、轉向速率限制、動力與煞車上限（可選 ABS）、空氣與滾動阻力、坡度與側風。另有俯仰與側傾模態，只供載荷轉移與畫面使用。",
    equations: [
      "軸荷：Fzf = m·g·(1 − a/L) − m·ax·h/L；Fzr = m·g·(a/L) + m·ax·h/L（a 為重心距前軸，L 為軸距，h 為重心高）",
      "側向載荷轉移：ΔFz = 2·m·ay·h/track，前軸分擔 55%",
      "側偏角：αf = atan((v + a·r)/|u|) − δ；αr = atan((v − b·r)/|u|)；一階鬆弛長度 0.45 m",
      "輪胎力：Fy = −Cα·α；合力 √(Fx² + Fy²) 受 μpeak·Fz 限制，超過後向 μslide·Fz 下降",
      "阻力：½·ρ·CdA·u|u| + Crr·m·g + m·g·sin(坡度)；ρ = 1.225 kg/m³",
      "驅動力上限 min(P/max(|u|, 3), 0.9·m·g)；踏板煞車力 1.15·m·g",
    ].join("\n"),
    references: ["rajamani-2012-vehicle-dynamics", "repo-vehicle-js", "repo-vehicle-deformation"],
    assumptions: [
      "車體是剛體；程式讀的質量 m 由呼叫端傳入。沙盒（R28）傳入空車重加上模型內的乘員（二輪車的騎士與乘客），不加 payload_kg：該欄位填的是總重扣自重的額定上限，不是代表載重，尚無有出處的代表載重。",
      "R7（子專案 2 已修正）：VEHICLE_PRESETS 與 STIFFNESS 沒有 heavy_vehicle 與 articulated_vehicle 的項目，以前這兩類在力學層退回小客車（car）預設；現在 physicsType 把兩者對應到 truck 預設，尺寸與質量由呼叫端覆寫。聯結車仍沒有自己的底盤值（見 notes/legacy.md 第四節）。",
      "輪胎側向力是線性側偏剛度加摩擦橢圓飽和，沒有非線性輪胎曲線（如 Magic Formula）。",
      "胎壓（tyre_pressure_kpa）是 tyreFriction 與 hydroplaningSpeed 的預設引數 230 kPa，程式沒有把它存進車種表，但每台車的濕路抓地依它計算，所以放在車輛欄位並列在 hardcoded。轉向速率（steer_rate_radps）、前軸煞車分配（brake_front_share）、滾動阻力係數（rolling_resistance）、俯仰與側傾的剛度與阻尼各有欄位，目前由 physics/vehicle.js 的 VEHICLE_PRESETS 依車種提供；VEHICLE_PRESETS 由參數庫的 legacy 快照（physics_vehicle 列）產生，不再是程式內常數。",
      "驅動軸（driveFront，前驅或後驅）是布林旗標，不是欄位，同樣取自 VEHICLE_PRESETS；空氣密度 1.225 kg/m³ 與前軸側向載荷轉移分擔 55%、側偏鬆弛長度 0.45 m 是方程式內的固定常數，不是車型參數。",
      "偏航慣量欄位未提供時，程式以均質長方體 m·(L² + W²)/12 推算；俯仰與側傾慣量由程式以質量與外框尺寸算出（vehicleSpec 一律重算），沒有欄位入口，所以 requires 不列這兩個欄位。",
      "VEHICLE_PRESETS 由 legacy 快照產生（子專案 2），所以 hardcoded 只剩胎壓；長、寬、高、質量、偏航慣量由呼叫端以覆寫值傳入，不列。",
      "低速（約 2.4 m/s 以下）混入運動學轉向，避免 u 趨近 0 時側偏角發散。",
    ],
    validity: [
      "一般道路駕駛範圍到輪胎飽和；翻覆另由 physics/rollover.js 處理，不在此模型內。",
      "平面運動，沒有垂直動力學（坡度除外）。",
      "參數庫尚未針對個別車款核對這些參數；質量改動時，側偏剛度依質量比例縮放。",
    ],
    requires: [...BODY, "wheelbase_m", "track_m", ...MASS, "cg_from_front_axle_m", "cg_height_m",
      "inertia_yaw_kgm2", "cornering_front_npr", "cornering_rear_npr", "max_steer_rad", "power_w", "cda_m2",
      "steer_rate_radps", "brake_front_share", "rolling_resistance", "pitch_stiffness_nmprad", "pitch_damping_nmsprad", ...ROLL_PRESET, ...TYRE_PRESSURE],
    // VEHICLE_PRESETS is built from the legacy snapshot (sub-project 2); only the tyre pressure is still a default argument
    // in physics/weather.js. Size, mass and yaw inertia are per-entity overrides from the caller, so not listed.
    hardcoded: [...TYRE_PRESSURE],
    implementations: [
      impl("physics", "physics/vehicle.js", "VehicleBody"),
      impl("physics", "physics/vehicle.js", "vehicleSpec"),
      impl("native", "native/core/wheel.cpp", "solve_wheel_forces"),
      impl("native", "native/core/body.cpp", "integrate_vehicle_body"),
    ],
    fidelity: "detailed",
    status: "implemented",
  },
  {
    id: "single-track-lean",
    role: "dynamics",
    label: "可傾斜單軌模型",
    summary: "機車與自行車：與兩軸平面車體同一套求解器，但前後各一輪、沒有輪距與側向載荷轉移，另依側向加速度計算傾斜角。引擎的車重含騎士；參數庫的 curb_mass_kg 不含騎士（騎士在 rider 類別），改讀參數庫時由引擎加上騎士質量。",
    equations: [
      "傾斜角目標：φ* = atan2(ay, g)；φ ← φ + (φ* − φ)·min(1, 6·dt)",
      "軸荷與輪胎力同兩軸平面車體，僅每軸一輪（無側向載荷轉移）",
    ].join("\n"),
    references: ["meijaard-2007-bicycle-benchmark", "repo-vehicle-js"],
    assumptions: [
      "傾斜角只影響姿態與畫面，不回饋輪胎側向力：沒有外傾推力，也沒有平衡控制或轉向動力學（Whipple 模型的內容）。",
      "不模擬翻倒、低速平衡與滑倒；機車騎士被拋離與車倒下的結果由 rider-separation 處理（自行車騎士尚未實作）。",
      "胎壓（tyre_pressure_kpa）同兩軸平面車體，取自 tyreFriction 的預設引數。轉向速率、煞車分配、滾動阻力、俯仰剛度與阻尼各有欄位，目前由 physics/vehicle.js 的 VEHICLE_PRESETS 提供，列在 hardcoded；側傾剛度與阻尼在預設表內為 0，不列入 requires。前後驅動旗標 driveFront 為 false，lean 為 true，是布林旗標，不是欄位。俯仰慣量由 vehicleSpec 以質量與外框算出，沒有欄位入口。",
      "座高（seat_height_m）不被此模型讀取，保留給騎士模型使用。",
    ],
    validity: [
      "一般轉彎與煞車；傾斜角靠準穩態公式，急轉變向的暫態不準。",
      "自行車使用同一套求解器，只換參數（質量、軸距、側偏剛度、功率）。",
    ],
    requires: [...BODY, "wheelbase_m", ...MASS, "cg_from_front_axle_m", "cg_height_m", "inertia_yaw_kgm2",
      "cornering_front_npr", "cornering_rear_npr", "max_steer_rad", "power_w", "cda_m2",
      "steer_rate_radps", "brake_front_share", "rolling_resistance", "pitch_stiffness_nmprad", "pitch_damping_nmsprad", ...TYRE_PRESSURE],
    hardcoded: [...TYRE_PRESSURE],
    implementations: [
      impl("physics", "physics/vehicle.js", "lean"),
      impl("native", "native/core/wheel.cpp", "solve_wheel_forces"),
      impl("native", "native/core/body.cpp", "integrate_vehicle_body"),
    ],
    fidelity: "light",
    status: "implemented",
  },
  {
    id: "articulated-rigid-outline",
    role: "dynamics",
    label: "聯結車剛性外框",
    summary: "聯結車視為一個長方形外框（全長 × 全寬 × 全高），牽引車與拖車之間沒有相對轉動。走廊模型以 longVehicle 旗標處理車尾長度對匯流出口淨空的影響；沙盒把它當一般長方形剛體。",
    equations: [
      "占用區間 = [s − L/2, s + L/2]，s 為外框中心位置",
      "匯流出口淨空：路線剩餘長度 ≥ 出口淨空 + 車尾；車尾 = L/2（一般完成）或 L（停車或外部交接）",
    ].join("\n"),
    references: ["repo-ankeng-vehicle-classes"],
    assumptions: [
      "牽引車與拖車的相對轉動沒有建模（docs/ankeng-vehicle-classes.md 明寫）；轉彎時外框不變形，也不計後輪內側偏移。",
      "力學層的聯結車經 physicsType 用 truck 預設（R7 修正前是小客車預設），只有外框尺寸與質量被覆寫；沒有鉸接，輪胎與功率是單體貨車的值。",
    ],
    validity: [
      "交通流層級的占用、排隊與匯流；不適用於需要拖車擺動、折疊或轉彎掃掠的碰撞研究（見 articulated-multibody）。",
    ],
    requires: [...BODY, ...MASS],
    // Source: the corridor profiles Map, a constant table, not a per-entity argument. The sandbox no longer counts: its VEHICLE is
    // the legacy snapshot and variant mode reads these fields from the library; the corridor still does, so they stay listed.
    hardcoded: [...BODY, ...MASS],
    implementations: [
      impl("corridor", "research/corridor-world.mjs", "longVehicle"),
      impl("sandbox", "studio/sandbox/profiles.js", "VEHICLE"),
    ],
    fidelity: "light",
    status: "implemented",
  },
  {
    id: "articulated-multibody",
    role: "dynamics",
    label: "聯結車鉸接多體模型",
    summary: "規劃中：牽引車與拖車為兩個剛體，以鉸接點相連，拖車有自己的軸距與質量，可重現折疊（jackknife）、拖車擺動與後輪內側偏移。尚未實作。",
    equations: "設計草案：鉸接角 Γ = ψ牽引車 − ψ拖車；鉸接點兩側速度相容 v_hitch(牽引車) = v_hitch(拖車)；拖車軸側向力以拖車軸距與側偏剛度計算。",
    references: ["iso-14791-2000"],
    assumptions: [
      "只列設計所需欄位；拖車輪胎剛度與拖車軸荷沒有專屬欄位，實作時需要新增或假設。",
      "驗證預計對照 ISO 14791 所列的橫向穩定性試驗（本次只讀到標準的範圍說明）。",
    ],
    validity: ["尚未實作，沒有適用範圍可言；設計目標是 3.5 噸以上貨車與拖車、5 噸以上鉸接客車。"],
    requires: [...BODY, "wheelbase_m", "track_m", ...MASS, "cg_from_front_axle_m", "cg_height_m", "inertia_yaw_kgm2",
      "cornering_front_npr", "cornering_rear_npr", "hitch_from_rear_axle_m", "trailer_length_m", "trailer_wheelbase_m", "trailer_mass_kg"],
    implementations: [],
    fidelity: "detailed",
    status: "planned",
  },
  {
    id: "oriented-box-contact",
    role: "contact",
    label: "有向長方形接觸",
    summary: "平面有向長方形（壓潰後為凸多邊形的組合）之間以分離軸求重疊與連續碰撞時間，再以點衝量處理速度（恢復係數與庫侖摩擦）。高度區間不重疊就不接觸。",
    equations: [
      "法向衝量：jn = −(1 + e)·vn / (1/m1 + 1/m2 + (r1×n)²/I1 + (r2×n)²/I2)",
      "切向衝量：jt = clamp(−vt / mT, ±μ·jn)",
      "高度區間：物體佔 [z, z + height]",
    ].join("\n"),
    references: ["repo-rigid-js", "repo-vehicle-deformation"],
    assumptions: [
      "外框是長 × 寬的長方形，質心在外框中心（structure.js）；車頭伸出與輪廓細節只在壓潰後的凸塊中出現。",
      "恢復係數與摩擦係數由呼叫端傳入，不是車型參數。",
      "此模型不含行人，也不含乘員接觸；行人撞擊見 ragdoll 與 front-geometry-contact。",
    ],
    validity: [
      "車對車、車對固定物的平面碰撞，單一接觸點的衝量解法；多點接觸另有 solve_contact_group。",
      "docs/vehicle-deformation-validation.md 以解析解核對正中央追撞；偏心碰撞與大旋轉尚未逐項驗證。",
    ],
    requires: [...BODY, ...MASS, "inertia_yaw_kgm2"],
    implementations: [
      impl("physics", "physics/rigid.js", "overlap"),
      impl("physics", "physics/rigid.js", "impulse"),
      impl("native", "native/core/contact.cpp", "solve_contact_impulse"),
      impl("native", "native/core/sweep.cpp", "sweep_convex"),
    ],
    fidelity: "light",
    status: "implemented",
  },
  {
    id: "front-geometry-contact",
    role: "contact",
    label: "車頭幾何接觸",
    summary: "規劃中：以保險桿上下緣高度、引擎蓋前緣高度與擋風玻璃底部包覆距離重建車頭側面輪廓，取代目前行人布偶使用的通用輪廓（FRONT_PROFILES），讓撞擊位置隨車型改變。尚未實作。",
    equations: "設計草案：側面輪廓多邊形 = 地面 → 保險桿下緣 → 保險桿上緣 → 引擎蓋前緣（後退一段保險桿領先量）→ 擋風玻璃底部（沿車身表面量得的包覆距離）→ 車頂。",
    references: ["unece-wp29-2010-127-pedestrian", "repo-ragdoll-js"],
    assumptions: [
      "欄位 windscreen_wad_m 對應法規的包覆距離（WAD）概念，實作時要對照最終條文確認量法。",
      "貨車與公車前方近乎垂直，引擎蓋前緣沒有意義，對應欄位預期為 unavailable 或假設值。",
    ],
    validity: ["尚未實作；設計用於車對行人與車對騎士的撞擊位置，不處理車身內部結構。"],
    requires: ["bumper_top_m", "bumper_bottom_m", "bonnet_leading_edge_m", "windscreen_wad_m"],
    implementations: [],
    fidelity: "detailed",
    status: "planned",
  },
  {
    id: "campbell-zones",
    role: "crush",
    label: "Campbell 分區壓潰",
    summary: "用 Campbell 的力—壓潰線性模型，依撞擊能量求前、後、左、右各區的永久壓潰深度，並依兩車結構剛度分配能量。沿車面分段（station）累積能量，使偏心碰撞只壓潰被撞的那一段。",
    equations: [
      "單位寬度吸收能量：E/w = A·C + B·C²/2 + G，G = A²/(2B)（低於彈性門檻不產生永久壓潰）",
      "壓潰深度：C = (√(2·B·E/w) − A) / B，不超過該區最大壓潰量",
      "雙方能量按 1/B 分配（兩根串聯彈簧，較軟的吸收較多）；接觸寬度限制在 0.3–1.8 m",
    ].join("\n"),
    references: ["campbell-1974-energy-severity", "repo-damage-js", "repo-vehicle-deformation", "nhtsa-vehdb-ncap-frontal", "junction-ncap-frontal-crush-fit"],
    assumptions: [
      "Campbell 原模型由正面全寬壁障試驗建立，側面與後方、偏置碰撞是延伸應用，係數需另行校正。",
      "各區 A、B 與最大壓潰量依車種放在 STIFFNESS 表（由參數庫的 legacy 快照 physics_damage 列產生）；表內只有 car、van、bus、truck、motorcycle（自行車共用機車）；heavy_vehicle 與 articulated_vehicle 經 physicsType 用 truck 的係數（R7），其他車種名退回 car。",
      "壓潰不改變質量與慣量；行人不計壓潰。",
      "失能判定（前壓潰超過 15% 等）是程式內的門檻，不屬於 Campbell 模型。",
    ],
    validity: [
      "低到中速的車對車與車對固定物碰撞；文件記載分區係數尚屬代表值。",
      "不適用於高速、結構穿透或材料破裂；網格變形與材料破裂見 docs/vehicle-deformation-validation.md 所列的後續工作。",
      "小客車正面 A、B 擬合自 11 筆 NHTSA NCAP 全寬剛性牆試驗，試驗車質量 1,483–2,853 kg；引擎小客車（car.sedan）1,275 kg 在範圍外，屬外推。擬合假設 b0 = 2.24 m/s（8.1 km/h）以下不產生永久壓潰，但引擎小客車每單位接觸寬度的質量較低（716 kg/m，試驗車 826–1,585 kg/m），恢復係數 0.2 時撞牆不產生壓潰的速度約 10.2 km/h。擬合只移除平均偏差，對數比的標準差 0.135，與原引擎值的 0.136 幾乎相同。見 docs/vehicle-deformation-validation.md 的「適用範圍（外推）」。",
    ],
    requires: ["length_m", "width_m", ...CRUSH],
    implementations: [
      impl("physics", "physics/damage.js", "applyImpactDamage"),
      impl("physics", "physics/structure.js", "depositCrush"),
      impl("native", "native/core/damage.cpp", "deposit_structural_crush"),
    ],
    fidelity: "light",
    status: "implemented",
  },
  {
    id: "idm-sandbox",
    role: "behaviour",
    label: "沙盒 IDM 跟車",
    summary: "沙盒的縱向跟車使用智慧駕駛模型（IDM），再加上虛擬停止線（號誌、停止標誌、讓行、行穿線）。每位駕駛的 v0、a、b、T、s0 取自行為層，再依駕駛風格抽樣。",
    equations: [
      "a = a_max·[1 − (v/v0)⁴ − (s*/s)²]",
      "s* = s0 + max(0, v·T + v·Δv / (2·√(a_max·b)))",
      "前方無車（間距無限）時只剩自由路面項 a_max·[1 − (v/v0)⁴]",
    ].join("\n"),
    references: ["treiber-2000-idm", "repo-sandbox-engine-js"],
    assumptions: [
      "加速度指數 δ = 4，與論文表 I 一致；s1 = 0。",
      "程式在 s* 的動態項外加 max(0, ·)，論文式 (7) 沒有這個下限；間距下限取 0.05 m 避免除以零。",
      "v0、a、b、T、s0、clearance、maxLaneOffset 在參數庫的行為層（sandbox 區塊），不在 requires；requires 只列程式讀的車體尺寸與質量。沙盒的駕駛常數仍取自類別的舊表，行為層的 sandbox 區塊還沒接線。",
      "質量慣例（R28）：變體模式的車身質量 = curb_mass_kg + 模型內的乘員（二輪車的騎士與乘客），不加 payload_kg。payload_kg 填的是總重扣自重的額定上限，不是代表載重，尚無有出處的代表載重，所以各類別一律以空車（加乘員）執行；載重的大客車與貨車因此在碰撞中質量偏低（貨車 9,580 kg，舊類別值 12,000 kg）。",
      "bus 與 bicycle 在沙盒的 VEHICLE 表沒有專屬項，程式退回 car，所以這兩個類別不列此模型。",
    ],
    validity: [
      "單車道跟車；機車並排與滲流由沙盒另外的規則處理，不屬於 IDM。",
      "IDM 在論文中以高速公路壅塞重現為目的；市區低速、混合車流的適用性要靠安坑與 AMIT 的校正驗證。",
    ],
    requires: [...BODY, "curb_mass_kg"],
    // Source: the sandbox VEHICLE table in profiles.js (the legacy snapshot, indexed per type); in variant mode the body fields come
    // from the library but the IDM constants still come from this table, so the fields stay listed until the behaviour layer is wired.
    hardcoded: [...BODY, "curb_mass_kg"],
    implementations: [
      impl("sandbox", "studio/sandbox/engine.js", "idm"),
      impl("sandbox", "studio/sandbox/profiles.js", "driverProfile"),
    ],
    fidelity: "light",
    status: "implemented",
  },
  {
    id: "corridor-longitudinal",
    role: "behaviour",
    label: "走廊縱向跟車",
    summary: "走廊模型的縱向運動：每輛車依車種的加速度、煞車、最小淨距決定下一步速度，受前車、停止線、路況與能見度的安全速度上限約束。原生核心（longitudinal.cpp）有對應的快速路徑。",
    equations: [
      "安全跟車距離 = gap + v·max(Δt, 車頭時距) + v²/(2·braking·grip)（braking 即 max_decel_mps2，D14）",
      "能見度速度上限：滿足 反應距離 + 煞停距離 = 可視距離 的速度，反應時間 1.2 s",
      "速度上限：v_next ≤ v + acceleration·Δt，且 ≥ v − braking·Δt",
    ].join("\n"),
    references: ["repo-ankeng-vehicle-classes", "repo-engine-field-validation"],
    assumptions: [
      "acceleration、max_decel_mps2（引擎內部識別字仍叫 braking，D14）、gap 在參數庫的行為層（corridor 區塊），不在 requires；requires 只列程式讀的外框尺寸。",
      "這是 Junction 自己的安全速度型跟車，不是 IDM；與 SUMO IDM 的對照見 docs/engine-field-validation-results.md。",
      "profiles 表只有 car、motorcycle、bicycle、bus、heavy_vehicle、articulated_vehicle 六種，沒有型號層級的差異；表由參數庫的 legacy 快照（corridor 列）產生，不再是程式內常數。外框（長、寬、高）在第三批（子專案 2）改讀各車種對應的預設型號：car、motorcycle、bus、heavy_vehicle 取型號值，bicycle 與 articulated_vehicle 沒有對應型號，沿用快照值；acceleration、max_decel_mps2（引擎內部叫 braking）、gap 與 longVehicle 仍是快照值。",
    ],
    validity: [
      "走廊與路口的閉環車流驗證（安坑、AMIT）；這些係數為預先固定的工程起點，並非逐車款校正。",
    ],
    requires: ["length_m", "width_m"],
    implementations: [
      impl("corridor", "research/corridor-world.mjs", "profiles"),
      impl("native", "native/core/longitudinal.cpp", "solve_longitudinal"),
    ],
    fidelity: "light",
    status: "implemented",
  },
  {
    id: "ragdoll",
    role: "dynamics",
    label: "行人撞擊布偶",
    summary: "五個質點、四段身體（小腿、大腿、軀幹加手臂、頭）的平面行人，以位置為基礎的動力學對一個移動車輛的側面輪廓與路面求解，涵蓋保險桿、引擎蓋、擋風玻璃、飛行到落地滑行的包覆與前拋軌跡。側向分量以彈道處理。",
    equations: [
      "質點位置依約束投影：段長不變、關節彎曲角上限（側面受撞時膝 0.3、髖 0.8 rad）、與車輛輪廓和地面不穿透",
      "質點質量 = 質量分率 × 體重；關節高度 = 高度分率 × 身高",
      "摩擦：衣物對柏油 μ = 0.6，對車身 μ = 0.3；子步 0.0005 s",
    ].join("\n"),
    references: ["mueller-2006-pbd", "repo-ragdoll-js", "repo-pedestrian-planar-impact"],
    assumptions: [
      "不是經過驗證的傷害模型（檔頭自述）；關節阻力是放鬆肌肉的近似，車輛為運動學給定，不受反作用力。",
      "人體分段高度與質量分率依 50 百分位成人（1.75 m、75 kg）；程式註解寫來自 Winter 的分段比例，但本次沒有取得原文，所以不當作已查證。",
      "車頭輪廓是通用的 car、suv、van、truck、bus 五種，不隨參數庫的車型改變；這正是 front-geometry-contact 要取代的部分。",
      "身高與體重外，朝向（側、前、後）與車輛輪廓、煞車減速度由呼叫端提供，沒有對應的人員欄位。",
    ],
    validity: [
      "成人行人被車頭撞擊的包覆與前拋；兒童比例用身高縮放，其質量分率不同於成人，尚未驗證。",
      "不含乘員（騎士）、輪椅、嬰兒車等非步行姿態。",
    ],
    requires: ["stature_m", "body_mass_kg"],
    implementations: [
      impl("physics", "physics/ragdoll.js", "PedestrianImpact"),
    ],
    fidelity: "detailed",
    status: "implemented",
  },
  {
    id: "rider-separation",
    role: "dynamics",
    label: "騎士分離",
    summary: "機車被撞後，騎士的結果依閉合速度、撞擊位置（前、側、後）與對象種類（行人、兩輪車、固定物、一般車、大型車）的權重表抽出：留在車上、隨車倒下、被拋過車頭或被甩向側面；離車後先彈道飛行，落地後以滑動摩擦減速到停。分離後的人，車種細分模式取騎士型號的身高與體重（加安全帽），類別模式是 1.7 m、75 kg。目前只處理機車騎士；自行車騎士尚未實作（沙盒只對 type 為 motorcycle 的車輛抽結果）。",
    equations: [
      "結果 ~ 權重表 w(閉合速度, 撞擊位置, 對象種類)，權重依表查得再抽籤",
      "飛越：水平速度 = max(撞前速, 撞後速)·(0.65 + 0.25·U)，垂直速度 2.2 + 2.3·U m/s，起始高度 1.0 m",
      "落地：水平速度乘 0.7；滑行：v̇ = −μ·g，騎士 μ = 0.65、倒地車輛 μ = 0.45（再乘路面抓地）",
    ].join("\n"),
    references: ["hurt-1981-motorcycle-accidents", "repo-rider-js", "repo-separated-riders"],
    assumptions: [
      "權重與發射範圍是沙盒用的啟發式，沒有對撞擊資料校正（rider.js 檔頭自述）；Hurt 報告只支持事件結構，沒有提供這些數字。",
      "自行車騎士尚未實作：engine.js 的碰撞處理遇到 type 不是 motorcycle 的車輛就略過（bike.type !== 'motorcycle'），自行車被撞後騎士不會分離，權重表也沒有自行車專屬的值。",
      "分離後的人以 0.5 × 0.5 m 方形建立（長寬仍是 engine.js 的字面常數）。身高與質量分兩種模式：車種細分（variant）模式讀騎士型號（riderVariant）的 stature_m 與 body_mass_kg，再加安全帽質量（engine.js 分離段），型號缺值時退回 1.7 m 與 75 kg；類別（class）模式一律是 1.7 m、75 kg 的字面常數。",
      "stature_m 與 body_mass_kg 仍列在 hardcoded（R10：類別模式與缺值時取自字面常數）；變體模式實際讀參數庫的是 stature_m、body_mass_kg 與 helmet_mass_kg（安全帽只加進質量，不在 requires）。載物質量不參與分離後的人，乘客也不分離，只有騎乘者（operator）分離。",
      "離車後用彈道與滑行，沒有使用 ragdoll。",
    ],
    validity: [
      "只用於沙盒的互動示範與情境比較；不可當作經驗證的傷害或軌跡結果。",
      "目前僅適用於機車騎士；自行車騎士（尚未實作）不在適用範圍。",
    ],
    requires: ["stature_m", "body_mass_kg"],
    hardcoded: ["stature_m", "body_mass_kg"],
    implementations: [
      impl("sandbox", "studio/sandbox/rider.js", "chooseRiderOutcome"),
      impl("sandbox", "studio/sandbox/rider.js", "launchRider"),
      impl("sandbox", "studio/sandbox/rider.js", "stepRider"),
    ],
    fidelity: "light",
    status: "implemented",
  },
  {
    id: "pedestrian-walk",
    role: "behaviour",
    label: "行人步行與穿越",
    summary: "沙盒的行人在行穿線上等待、起步與步行：有號誌時等綠燈，無號誌時等車流空檔；步行速度每位行人抽一次後維持定值；被車輛擋住時在旁等待或繞過。車種細分模式下，行人的足跡（長、寬）、身高與質量取自行人型號；類別模式是 0.5 m 方形、1.7 m、75 kg。步行速度兩種模式都仍是字面常數。",
    equations: [
      "步行速度 = 1.1 + 0.5·U(0,1) m/s，每位行人抽一次",
      "等待轉步行：號誌為綠；無號誌時，附近 70 m 內沒有車滿足 v > 1 m/s 且 距離 < 4·v + 6（m）",
    ].join("\n"),
    references: ["knoblauch-1996-walking-speed", "fhwa-1998-pedestrian-capacity", "mutcd-2009-walking-speed", "repo-sandbox-engine-js", "repo-amit-pedestrian-striping"],
    assumptions: [
      "步行速度 1.1 + 0.5·U m/s 是 engine.js spawnPedestrians 內的字面常數（兩種模式一樣），參數庫的 walk_speed_mps 尚未取代。類別模式的 0.5 × 0.5 × 1.7 m、75 kg 是沙盒 VEHICLE.pedestrian 的快照值；車種細分模式由行人型號供應足跡、身高與質量（任一缺值時整組退回類別身體）。",
      "requires 全數仍列在 hardcoded（R10：類別模式與步行速度取自常數）；變體模式下長、寬、高與 body_mass_kg 實際讀參數庫，只有 walk_speed_mps 在兩種模式都是字面常數。",
      "三份步速文獻是設計值或百分位值（第 15 百分位 1.25 與 0.97 m/s、設計 1.2 m/s、清空 1.07 m/s），不是平均值，也都是美國資料；台灣步速需另找資料。",
      "年齡與性別造成的步速差異要靠型號（成人、年長者、兒童）表達，現行程式不分。",
    ],
    validity: [
      "行穿線上的穿越；人行道上的行人流、輪椅與推嬰兒車者的速度尚未建模。",
    ],
    requires: [...BODY, "body_mass_kg", "walk_speed_mps"],
    hardcoded: [...BODY, "body_mass_kg", "walk_speed_mps"],
    implementations: [
      impl("sandbox", "studio/sandbox/engine.js", "decidePedestrian"),
      impl("sandbox", "studio/sandbox/engine.js", "spawnPedestrians"),
    ],
    fidelity: "light",
    status: "implemented",
  },
  {
    id: "surface-friction-states",
    role: "friction",
    label: "分狀態路面摩擦",
    summary: "輪胎對路面的峰值與滑動摩擦係數，依路面狀態（乾、潮濕、濕、積水、雪、雪泥、冰、濕冰）查表，再乘道路等級係數（橋、山區、鄉間、隧道、匝道）與局部抓地係數。",
    equations: [
      "(μpeak, μslide) = 狀態表[路面狀態] × 道路等級係數 × 局部抓地係數",
      "下限：μpeak ≥ 0.03，μslide ≥ 0.02",
    ].join("\n"),
    references: ["macnabb-1996-ice-friction", "repo-weather-js", "repo-weather-visibility"],
    assumptions: [
      "狀態表的數值是程式內的工程近似值，程式沒有附出處；本任務不改值，後續環境批次要找出出處或標為 legacy。",
      "雪與冰的摩擦隨雪況與溫度變化很大，SAE 960959 摘要也指出文獻對冰面沒有明確定義；冰面滑動值約 0.10 只是慣用代表值。",
      "路面材質（排水性瀝青、水泥、連鎖磚、標線）目前只能經道路等級係數或局部抓地係數表達，紋理深度欄位 texture_depth_mm 不被讀取。",
      "胎面深度與輪胎種類不在欄位內，程式以乘用車胎為前提；胎壓是車輛欄位 tyre_pressure_kpa，由車輛動力學模型要求，Horne 水漂用它算起始速度。",
    ],
    validity: ["乘用車胎在瀝青類路面；卡車胎、機車胎與非鋪面道路沒有分開的數值。"],
    requires: FRICTION,
    hardcoded: [...FRICTION],
    implementations: [
      impl("physics", "physics/weather.js", "tyreFriction"),
      impl("physics", "physics/weather.js", "SURFACE_MU"),
    ],
    fidelity: "light",
    status: "implemented",
  },
  {
    id: "horne-hydroplaning",
    role: "friction",
    label: "Horne 水漂",
    summary: "濕路面上，速度越快抓地越低；速度接近水漂起始速度時抓地急降。起始速度依 Horne 與 Dreher 的胎壓公式（胎壓取自車輛的 tyre_pressure_kpa），並對薄水膜加以修正；水膜深度由天氣變體的降雨強度（rain_mm_h）估計，路面變體提供排水係數。",
    equations: [
      "Horne：Vp = 9·√p 節 = 10.35·√p 英里/時（p 為胎壓 psi）；程式寫成 Vp = 6.36·√p km/h（p 為 kPa）；10.35 mph 換算約 6.34，9 節形式約 6.35，程式的 6.36 高約 0.3%",
      "薄水膜修正：V = Vp·(1 + 1.8/max(0.6, d − 0.4))；d ≤ 0.5 mm 視為不水漂",
      "水膜深度（mm）：d = min(8, 0.138·R^0.75 / 排水係數)，R 為雨強 mm/h",
      "濕、潮濕、積水的抓地因子：×(1 − 0.0045·max(0, v − 8)·min(1, d/1.5 + 0.3))；v/V > 0.7 時再乘 max(0.08, 1 − (v/V − 0.7)/0.3·0.92)",
    ].join("\n"),
    references: ["horne-dreher-1963-hydroplaning", "gallaway-1979-hydroplaning-summary", "repo-weather-js"],
    assumptions: [
      "Horne 公式只對光面與封閉花紋輪胎、水深大於花紋溝深成立，並以胎壓 24–150 psi 的資料核對；程式的薄水膜修正、水深式與速度相關的抓地損失是工程擬合，沒有取得文獻原式。",
      "水膜深度式的式型參考 Gallaway 等人的水膜研究，但本次只讀到摘要，係數未核對。",
      "排水係數（drainage_factor，預設 1）是 waterFilmDepth 的預設引數，實際呼叫端（WeatherModel）都不傳，所以列在 hardcoded。它是路面的性質，由路面變體提供。",
      "胎壓是車輛的性質：hydroplaningSpeed 與 tyreFriction 的 tyrePressureKpa（預設 230 kPa）由車輛類別的動力學模型要求（tyre_pressure_kpa），此模型不要求；實際呼叫端（physics/traffic.js）不傳，所以在那些模型是 hardcoded。",
      "水膜深度由天氣變體的 rain_mm_h 經 waterFilmDepth 算出，執行時才與路面變體的排水係數合用；此模型是路面類別的模型，requires 沒有雨強，天氣變體的雨強由 koschmieder-visibility 要求。",
      "紋理深度（texture_depth_mm）不被讀取，所以排水性瀝青與一般瀝青在這個模型內沒有差別。",
    ],
    validity: ["乘用車胎、一般車速；不含黏滯水漂與花紋輪胎在水深低於溝深時的行為。"],
    requires: ["drainage_factor"],
    // Source: default argument of waterFilmDepth, which no caller overrides.
    hardcoded: ["drainage_factor"],
    implementations: [
      impl("physics", "physics/weather.js", "hydroplaningSpeed"),
      impl("physics", "physics/weather.js", "waterFilmDepth"),
    ],
    fidelity: "light",
    status: "implemented",
  },
  {
    id: "koschmieder-visibility",
    role: "visibility",
    label: "Koschmieder 能見度",
    summary: "把霧、雨與雪的消光係數相加，再用 Koschmieder 關係換算成有效能見度（氣象光學視程）。",
    equations: [
      "Koschmieder：V = ln(1/ε)/σ；ε = 0.05 時 V ≈ 3/σ（WMO 式 9.6）",
      "σ霧 = 3.0 / max(20, V霧)；σ雨 = 0.00035·R^0.67；σ雪 = 0.0021·S^0.7（R、S 為雨、雪強 mm/h）",
      "V有效 = 3.0 / (σ霧 + σ雨 + σ雪)",
    ].join("\n"),
    references: ["wmo-cimo-visibility", "repo-weather-js", "repo-weather-visibility"],
    assumptions: [
      "雨與雪的消光係數的係數與指數是工程擬合，沒有文獻出處；程式註解寫雨為 0.0011·R^0.67，實際程式用 0.00035，兩者不一致，需在後續核對。",
      "霧的消光用能見度的 3.0/V 反推（對比門檻 ε = 0.05）；Koschmieder 原提出 0.02，WMO 為航空採 0.05。",
      "夜間、眩光、對比與目標大小不在模型內；感測器衰減另有各自的模型（見 docs/weather-visibility-validation.md）。",
    ],
    validity: ["日間、水平能見度、均勻介質；非均勻霧要沿路徑積分，不在此模型內。"],
    requires: ["visibility_m", "rain_mm_h", "snow_mm_h"],
    implementations: [
      impl("physics", "physics/weather.js", "effectiveVisibility"),
    ],
    fidelity: "light",
    status: "implemented",
  },
  {
    id: "rigid-fixed-object",
    role: "structure",
    label: "剛性固定物",
    summary: "路側固定物在力學世界是 static 的長方形剛體（質量倒數與慣量倒數為 0）：對移動的車輛提供全部反作用衝量，自己不位移、不壓潰、不吸收能量，所有耗散能量由車輛的壓潰吸收。",
    equations: [
      "固定物：1/m = 0，1/I = 0",
      "對車輛的衝量：jn = −(1 + e)·vn / (1/m車 + (r×n)²/I車)",
      "壓潰能量份額：固定物 0，車輛 1",
    ].join("\n"),
    references: ["repo-world-js", "repo-damage-js", "aashto-mash-2016"],
    assumptions: [
      "固定物是不可動、不可斷裂、不可變形的長方形；長度（length_m）與寬度由呼叫端逐個實體提供，所以 length_m 列在 requires 但不列 hardcoded（圓形桿與樹以直徑當邊長，護欄與牆依場景）。",
      "世界的固定物預設高度 2 m；沙盒的 obstacle 質量為無限大，尺寸 2.0 × 1.6 × 1.0 m。",
      "路緣石與車阻也以同一個長方形處理，低矮物體的垂直接觸（車輪爬上路緣）沒有建模。",
    ],
    validity: [
      "近似剛固的物體：混凝土牆、橋墩、大樹、鋼製車阻；MASH 也指出剛性護欄不允許側向變形，車輛減速度較大。",
      "不適用於柔性護欄、易斷桿與緩衝設施（見 barrier-deflection、breakaway-pole）。",
    ],
    requires: ["length_m", "width_m", "height_m"],
    implementations: [
      impl("physics", "physics/world.js", "static"),
      impl("physics", "physics/damage.js", "static"),
    ],
    fidelity: "light",
    status: "implemented",
  },
  {
    id: "breakaway-pole",
    role: "structure",
    label: "易斷式桿件",
    summary: "規劃中：撞擊能量或彎矩超過桿底的斷裂門檻時，桿件與底座分離，之後以自由體繼續運動，車輛減速度遠小於剛性桿。尚未實作。",
    equations: "設計草案：桿底斷裂條件 E撞擊 ≥ E斷裂 或 M = F·h ≥ M斷裂；斷裂前視為剛性，斷裂後為質量 m 的自由體。",
    references: ["aashto-mash-2016", "txdot-mash-background"],
    assumptions: [
      "斷裂門檻用能量與彎矩兩個欄位表達，實際易斷座的力—位移曲線較複雜，之後視需要再加欄位。",
      "MASH 對易斷桿的乘員撞擊速度（OIV）限值為 5.0 m/s（一般設施為 12.0 m/s），可作為驗證時的評分標準；試驗矩陣與其餘準則本次沒有取得。",
    ],
    validity: ["尚未實作；目標是燈桿、號誌桿與標誌柱的易斷座，不含整根桿倒下的軌跡。"],
    requires: ["width_m", "height_m", "mass_kg", "breakaway_energy_j", "fracture_moment_nm"],
    implementations: [],
    fidelity: "detailed",
    status: "planned",
  },
  {
    id: "barrier-deflection",
    role: "structure",
    label: "護欄變形",
    summary: "規劃中：護欄受撞後依側向剛度產生動態變形，車輛被導引或穿越；用工作寬度（交通面到系統與車輛最大側向位置）描述所需空間。尚未實作。",
    equations: "設計草案：側向力 F = k·δ，k 為側向剛度，δ 不超過動態變形量上限；工作寬度 = 撞擊前交通面到護欄系統或車輛任一主要部分最大側向位置的距離（TxDOT 定義）。",
    references: ["aashto-mash-2016", "txdot-working-width", "mwrsf-trp-03-272-13-mgs-syp"],
    assumptions: [
      "工作寬度只引用 TxDOT 定義頁的定義；它與動態變形量的關係（頁面只說「相關」）以及 EN 1317 的條文本次沒有取得，所以不寫成公式。",
      "單一剛度 k 把整段護欄壓成一個彈簧；實際護欄的變形沿長度分布，之後視需要再細分。",
      "工作寬度（working_width_m）是撞擊試驗量到的結果：MwRSF 的試驗報告把永久變位、動態變形與工作寬度分開記錄（例如 MGS 的 3-11 試驗動態變形 1,016 mm、工作寬度 1,367 mm），所以它是獨立欄位，不由動態變形換算。EN 1317 的工作寬度分級（W1 到 W8）的界線值本次沒有取得原文，不收錄。",
    ],
    validity: ["尚未實作；目標是 W 型鋼板護欄與緩衝設施的柔性行為，混凝土護欄由 rigid-fixed-object 處理。"],
    requires: ["width_m", "height_m", "mass_kg", "lateral_stiffness_npm", "dynamic_deflection_m", "working_width_m"],
    implementations: [],
    fidelity: "detailed",
    status: "planned",
  },
  {
    id: "box-template",
    role: "render",
    label: "方塊造型",
    summary: "每個類別一個單位方塊造型（x 向前、y 向左、z 向上，各 [−0.5, 0.5]、[−0.5, 0.5]、[0, 1]），顯示時依實體的長、寬、高縮放；兩個精緻度：最小可信與細緻（輪子、玻璃、後視鏡、騎士與肢體）。車種細分模式下，函式庫每個車型另有自己的造型，軸位與輪距比例取自該型號的軸距、懸伸與輪距。",
    equations: "頂點位置 = 單位方塊頂點 × (長, 寬, 高)，以實體中心與偏航角擺放。",
    references: ["repo-render-models-js"],
    assumptions: [
      "類別造型（buildTemplates）比例固定，每個類別一種；預設高度表 DEFAULT_HEIGHT 在實體沒給高度時使用。",
      "車種細分模式另有函式庫車型的造型（buildVariantTemplates，兩個精緻度）：比例由該型號的 wheelbase_m、overhang_front_m、overhang_rear_m 與 track_m 推得（這四個欄位只有車輛類別有，而驗證要求 requires 的欄位在每個用到此模型的類別都有紀錄，行人與環境類別也用此模型，所以 requires 只列各領域共通的長、寬、高）；輪胎直徑與寬度、車頂燈與警示條、玻璃帶等沒有出處的造型細節是檔內的造型常數。任一必要尺寸缺值時，整個造型退回類別的舊車體（不混用，R25）。",
      "兩個懸伸都沒有出處時，把軸距置中於車身（R27 的視覺啟發式，只用在畫面、不借用別的數值，與退回造型的擺法相同）；只有一個懸伸有出處時，以該懸伸定位。",
    ],
    validity: ["只用於畫面；不影響物理與行為。軸位置中的啟發式不代表真實軸位。"],
    requires: [...BODY],
    implementations: [
      impl("render", "studio/js/render/models.js", "buildTemplates"),
      impl("render", "studio/js/render/vehicle-templates.js", "buildVariantTemplates"),
    ],
    fidelity: "light",
    status: "implemented",
  },
];
