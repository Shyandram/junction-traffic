// Verbatim snapshot of every engine's vehicle, person and weather tables: the migration baseline, so a calibrated
// number cannot change silently when an engine later reads the library. library/legacy.test.mjs proves each table equals
// the engine through its exports and prints what it cannot reach (UNCOVERED), for every engine that still holds its own
// table. The sandbox no longer does: studio/sandbox/profiles.js builds VEHICLE from `sandbox` below, so what guards those
// values is a pinned literal copy of the pre-branch table in legacy.test.mjs plus the class-mode digest test. Do not edit values here to "fix" them:
// a sourced value goes in the variant files and the old number stays in the variant note.
//
// Row shape: types[engineType] = { variant, values }. `variant` is the library variant the type maps to (null when the
// entry has no library counterpart); `values` keeps the engine's own key names and units, except for the two D14 renames
// (G27 1b Task 4): the sandbox's `b` is now `comfort_decel_mps2` and the corridor's `braking` is now `max_decel_mps2`. The
// engines keep their internal identifiers (`p.b`, `profile.braking`) and map at the read.

export const LEGACY = {
  sandbox: {
    source: "legacy-sandbox", path: "studio/sandbox/profiles.js", symbol: "VEHICLE",
    note: "沙盒車種表：尺寸（m）、質量（kg）與 IDM 行為參數。行人 0.5 m 方形、1.7 m、75 kg。obstacle 質量為無限大，不屬於任何型號。",
    types: {
      car: { variant: "car.sedan", values: { length: 4.5, width: 1.85, height: 1.5, mass: 1400, v0: 13.9, a: 1.8, comfort_decel_mps2: 2.4, T: 1.3, s0: 2.2, clearance: 0.5, maxLaneOffset: 0.55 } },
      motorcycle: { variant: "motorcycle.scooter", values: { length: 1.95, width: 0.75, height: 1.6, mass: 260, v0: 13, a: 2.6, comfort_decel_mps2: 3.2, T: 0.9, s0: 1.2, clearance: 0.35 } },
      heavy_vehicle: { variant: "heavy_vehicle.rigid_truck", values: { length: 10.5, width: 2.5, height: 3.3, mass: 12000, v0: 11, a: 0.9, comfort_decel_mps2: 1.9, T: 1.8, s0: 3, clearance: 0.6, maxLaneOffset: 0.35 } },
      articulated_vehicle: { variant: "articulated_vehicle.semi_trailer", values: { length: 16.5, width: 2.55, height: 3.9, mass: 22000, v0: 10.5, a: 0.7, comfort_decel_mps2: 1.7, T: 2, s0: 3.5, clearance: 0.6, maxLaneOffset: 0.3 } },
      pedestrian: { variant: "pedestrian.adult_male", values: { length: 0.5, width: 0.5, height: 1.7, mass: 75 } },
      obstacle: { variant: null, values: { length: 2, width: 1.6, height: 1, mass: Infinity } },
    },
  },
  corridor: {
    source: "legacy-corridor", path: "research/corridor-world.mjs", symbol: "profiles",
    note: "走廊縱向模型的車種表（profiles Map）：尺寸（m）、加速度與煞車（m/s²）、最小淨距（m）。height 與 longVehicle 沒有匯出的存取函式；car 與 motorcycle 沒有 height。",
    types: {
      car: { variant: "car.sedan", values: { length: 4.5, width: 1.85, acceleration: 2.4, max_decel_mps2: 4, gap: 1.7 } },
      motorcycle: { variant: "motorcycle.scooter", values: { length: 1.9, width: 0.7, acceleration: 3, max_decel_mps2: 3.5, gap: 0.7 } },
      bicycle: { variant: "bicycle.standard", values: { length: 1.8, width: 0.65, height: 1.7, acceleration: 1, max_decel_mps2: 3.1, gap: 0.8 } },
      bus: { variant: "bus.city", values: { length: 12, width: 2.5, height: 3.2, acceleration: 1.2, max_decel_mps2: 3.5, gap: 2.5, longVehicle: true } },
      heavy_vehicle: { variant: "heavy_vehicle.rigid_truck", values: { length: 10, width: 2.5, height: 3.3, acceleration: 1.3, max_decel_mps2: 4, gap: 2.5, longVehicle: true } },
      articulated_vehicle: { variant: "articulated_vehicle.semi_trailer", values: { length: 16.5, width: 2.55, height: 3.6, acceleration: 1, max_decel_mps2: 4, gap: 3, longVehicle: true } },
    },
  },
  physics_vehicle: {
    source: "legacy-physics_vehicle", path: "physics/vehicle.js", symbol: "VEHICLE_PRESETS",
    note: "力學引擎的車種預設表（質量 kg、尺寸 m、軸距 m、前軸載荷比 front、重心高 m 等）。表內沒有 heavy_vehicle 與 articulated_vehicle。子專案 2 之前 vehicleSpec 對它們退回 car 預設（R7，見 library/notes/legacy.md 第四節）；現在經 physicsType 對應到 truck，呼叫端覆寫的質量與尺寸（與依質量縮放的側偏剛度）表示車的大小。truck 對應 heavy_vehicle.rigid_truck，van 對應 car.van。",
    types: {
      car: { variant: "car.sedan", values: { mass: 1500, length: 4.5, width: 1.85, height: 1.5, wheelbase: 2.7, front: 0.58, cgHeight: 0.55, track: 1.58, corneringFront: 95000, corneringRear: 105000, maxSteer: 0.6, steerRate: 0.9, power: 110000, driveFront: true, brakeFront: 0.68, cda: 0.68, rolling: 0.012, rollStiffness: 95000, rollDamping: 9000, pitchStiffness: 140000, pitchDamping: 11000 } },
      motorcycle: { variant: "motorcycle.scooter", values: { mass: 230, length: 2.1, width: 0.8, height: 1.4, wheelbase: 1.4, front: 0.48, cgHeight: 0.62, track: 0.1, corneringFront: 14000, corneringRear: 16000, maxSteer: 0.5, steerRate: 1.4, power: 18000, driveFront: false, brakeFront: 0.7, cda: 0.55, rolling: 0.016, rollStiffness: 0, rollDamping: 0, pitchStiffness: 22000, pitchDamping: 1800, lean: true } },
      bus: { variant: "bus.city", values: { mass: 12500, length: 12, width: 2.5, height: 3.2, wheelbase: 6.1, front: 0.38, cgHeight: 1.2, track: 2.1, corneringFront: 260000, corneringRear: 420000, maxSteer: 0.62, steerRate: 0.6, power: 220000, driveFront: false, brakeFront: 0.55, cda: 6.2, rolling: 0.008, rollStiffness: 1600000, rollDamping: 120000, pitchStiffness: 3200000, pitchDamping: 220000 } },
      truck: { variant: "heavy_vehicle.rigid_truck", values: { mass: 9000, length: 8.5, width: 2.45, height: 3.4, wheelbase: 5, front: 0.45, cgHeight: 1.3, track: 2, corneringFront: 200000, corneringRear: 320000, maxSteer: 0.6, steerRate: 0.6, power: 180000, driveFront: false, brakeFront: 0.55, cda: 6.8, rolling: 0.008, rollStiffness: 1100000, rollDamping: 90000, pitchStiffness: 2400000, pitchDamping: 160000 } },
      van: { variant: "car.van", values: { mass: 2300, length: 5.2, width: 1.95, height: 2.1, wheelbase: 3.2, front: 0.55, cgHeight: 0.75, track: 1.68, corneringFront: 120000, corneringRear: 135000, maxSteer: 0.6, steerRate: 0.8, power: 105000, driveFront: true, brakeFront: 0.65, cda: 1.3, rolling: 0.011, rollStiffness: 140000, rollDamping: 12000, pitchStiffness: 210000, pitchDamping: 15000 } },
      bicycle: { variant: "bicycle.standard", values: { mass: 95, length: 1.8, width: 0.6, height: 1.7, wheelbase: 1.4, front: 0.48, cgHeight: 0.62, track: 0.1, corneringFront: 4000, corneringRear: 4500, maxSteer: 0.5, steerRate: 1.4, power: 350, driveFront: false, brakeFront: 0.7, cda: 0.5, rolling: 0.016, rollStiffness: 0, rollDamping: 0, pitchStiffness: 22000, pitchDamping: 1800, lean: true } },
    },
  },
  physics_damage: {
    source: "legacy-physics_damage", path: "physics/damage.js", symbol: "STIFFNESS",
    note: "Campbell 壓潰係數表，每區 [A (N/m), B (N/m²), 最大壓潰量 (m)]。表內沒有 heavy_vehicle 與 articulated_vehicle。子專案 2 之前查不到就退回 car 係數（R7）；現在 applyImpactDamage 與結構層經 physicsType 對應到 truck 的係數。bicycle 與 motorcycle 是同一份係數。",
    types: {
      car: { variant: "car.sedan", values: { front: [ 42000, 950000, 0.9 ], rear: [ 32000, 600000, 0.8 ], left: [ 15000, 380000, 0.45 ], right: [ 15000, 380000, 0.45 ] } },
      van: { variant: "car.van", values: { front: [ 52000, 1100000, 0.9 ], rear: [ 36000, 700000, 0.8 ], left: [ 18000, 420000, 0.45 ], right: [ 18000, 420000, 0.45 ] } },
      bus: { variant: "bus.city", values: { front: [ 90000, 2600000, 0.8 ], rear: [ 70000, 1800000, 0.7 ], left: [ 40000, 1100000, 0.4 ], right: [ 40000, 1100000, 0.4 ] } },
      truck: { variant: "heavy_vehicle.rigid_truck", values: { front: [ 85000, 2400000, 0.8 ], rear: [ 90000, 3000000, 0.5 ], left: [ 38000, 1000000, 0.4 ], right: [ 38000, 1000000, 0.4 ] } },
      motorcycle: { variant: "motorcycle.scooter", values: { front: [ 9000, 160000, 0.5 ], rear: [ 7000, 120000, 0.4 ], left: [ 5000, 90000, 0.3 ], right: [ 5000, 90000, 0.3 ] } },
      bicycle: { variant: "bicycle.standard", values: { front: [ 9000, 160000, 0.5 ], rear: [ 7000, 120000, 0.4 ], left: [ 5000, 90000, 0.3 ], right: [ 5000, 90000, 0.3 ] } },
    },
  },
  physics_traffic_mass: {
    source: "legacy-physics_traffic_mass", path: "physics/traffic.js", symbol: "DEFAULT_MASS",
    note: "交通層代理轉成力學車體時，代理沒帶質量所用的預設質量（kg）。每筆的值包成 { mass }。pedestrian 轉成車體時用 car 的預設表，只取這裡的質量。",
    types: {
      car: { variant: "car.sedan", values: { mass: 1500 } },
      motorcycle: { variant: "motorcycle.scooter", values: { mass: 230 } },
      bus: { variant: "bus.city", values: { mass: 12500 } },
      truck: { variant: "heavy_vehicle.rigid_truck", values: { mass: 9000 } },
      van: { variant: "car.van", values: { mass: 2300 } },
      bicycle: { variant: "bicycle.standard", values: { mass: 95 } },
      pedestrian: { variant: "pedestrian.adult_male", values: { mass: 75 } },
    },
  },
  render_height: {
    source: "legacy-render_height", path: "studio/js/render/models.js", symbol: "DEFAULT_HEIGHT",
    note: "畫面造型在實體沒給高度時使用的預設高度（m）。每筆的值包成 { height } 以符合列的形狀。obstacle、wheel_object、debris 不屬於任何型號。",
    types: {
      car: { variant: "car.sedan", values: { height: 1.5 } },
      motorcycle: { variant: "motorcycle.scooter", values: { height: 1.6 } },
      bicycle: { variant: "bicycle.standard", values: { height: 1.6 } },
      pedestrian: { variant: "pedestrian.adult_male", values: { height: 1.7 } },
      heavy_vehicle: { variant: "heavy_vehicle.rigid_truck", values: { height: 3.3 } },
      bus: { variant: "bus.city", values: { height: 3.2 } },
      articulated_vehicle: { variant: "articulated_vehicle.semi_trailer", values: { height: 3.9 } },
      obstacle: { variant: null, values: { height: 1 } },
      wheel_object: { variant: null, values: { height: 0.7 } },
      debris: { variant: null, values: { height: 0.4 } },
    },
  },
  weather_surface: {
    source: "legacy-weather_surface", path: "physics/weather.js", symbol: "SURFACE_MU",
    note: "路面狀態的峰值與滑動摩擦（peak、slide），道路等級係數（factor，乘在摩擦上），以及 Horne 水漂的預設胎壓與排水係數（defaults）。SURFACE_MU 與 ROAD_FACTOR 沒有匯出，測試經 tyreFriction 讀回。",
    types: {
      state_dry: { variant: "surface.dense_asphalt", values: { peak: 1, slide: 0.8 } },
      state_damp: { variant: "surface.dense_asphalt", values: { peak: 0.88, slide: 0.72 } },
      state_wet: { variant: "surface.dense_asphalt", values: { peak: 0.72, slide: 0.56 } },
      state_flooded: { variant: "surface.dense_asphalt", values: { peak: 0.55, slide: 0.42 } },
      state_snow: { variant: "surface.dense_asphalt", values: { peak: 0.32, slide: 0.26 } },
      state_slush: { variant: "surface.dense_asphalt", values: { peak: 0.38, slide: 0.3 } },
      state_ice: { variant: "surface.dense_asphalt", values: { peak: 0.14, slide: 0.09 } },
      state_wet_ice: { variant: "surface.dense_asphalt", values: { peak: 0.07, slide: 0.05 } },
      road_bridge: { variant: null, values: { factor: 0.96 } },
      road_mountain: { variant: null, values: { factor: 0.94 } },
      road_rural: { variant: null, values: { factor: 0.97 } },
      road_tunnel: { variant: null, values: { factor: 1 } },
      road_ramp: { variant: null, values: { factor: 0.97 } },
      defaults: { variant: null, values: { tyre_pressure_kpa: 230, drainage_factor: 1 } },
    },
  },
  weather_conditions: {
    source: "legacy-weather_conditions", path: "physics/weather.js", symbol: "CONDITIONS",
    note: "天氣預設組合：雨強、雪強（mm/h）、能見度（m）、雲量，部分帶 temperature_c 與 ice。七種天氣各有同名的天氣型號（weather.<id>）。",
    types: {
      clear: { variant: "weather.clear", values: { rain_mm_h: 0, snow_mm_h: 0, visibility_m: 20000, cloud_cover: 0.1 } },
      cloudy: { variant: "weather.cloudy", values: { rain_mm_h: 0, snow_mm_h: 0, visibility_m: 15000, cloud_cover: 0.8 } },
      rain: { variant: "weather.rain", values: { rain_mm_h: 6, snow_mm_h: 0, visibility_m: 8000, cloud_cover: 0.95 } },
      heavy_rain: { variant: "weather.heavy_rain", values: { rain_mm_h: 40, snow_mm_h: 0, visibility_m: 3000, cloud_cover: 1 } },
      fog: { variant: "weather.fog", values: { rain_mm_h: 0, snow_mm_h: 0, visibility_m: 120, cloud_cover: 1 } },
      snow: { variant: "weather.snow", values: { rain_mm_h: 0, snow_mm_h: 3, visibility_m: 6000, cloud_cover: 1, temperature_c: -2 } },
      ice: { variant: "weather.ice", values: { rain_mm_h: 0, snow_mm_h: 0, visibility_m: 8000, cloud_cover: 0.6, temperature_c: -4, ice: true } },
    },
  },
};
