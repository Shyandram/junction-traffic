# G26 §3.7 靜態可行性與單車轉彎報告

產生：`node studio/sandbox/regress/g26-feasibility.mjs .`（計畫 Task 7）。只報告，不進引擎。

- 可行性：動線的局部最小半徑（相鄰三點的外接圓）≥ 追蹤點的最小動線半徑（§3.7：後軸 1/κ_max、中心 √(1/κ_max² + ℓ_c²)、前軸 √(1/κ_max² + ℓ²)）為「可行」，否則「不可行」。
- 幾何：legacy 是 Task 3 的幾何（G26-D6 (c′)）；G7-A、G7-B 只用於 rigid_truck 與 bus.city（P17），是同一幾何換成 κ_max = 1/R_ra，引擎不讀。

## G7 讀值（報告用，P17）

| 型號 | 讀值 | R_ra | 出處 |
| --- | --- | --- | --- |
| heavy_vehicle.rigid_truck | G7-A | 7.65 m | library/notes/g7-braking-friction-turning.md §4.2 |
| heavy_vehicle.rigid_truck | G7-B | 6.31 m | library/notes/g7-braking-friction-turning.md §4.2 |
| bus.city | G7-A | 9.3 m（note range 9.23–9.33） | library/notes/g7-braking-friction-turning.md §4.2 |
| bus.city | G7-B | 6.88 m | library/notes/g7-braking-friction-turning.md §4.2 |

## 各車的最小動線半徑

| 車 | 幾何 | 後軸 | 中心 | 前軸 |
| --- | --- | --- | --- | --- |
| rigid_truck | legacy | 9.40 m | 9.64 m | 11.39 m |
| rigid_truck | G7-A | 7.65 m | 7.95 m | 9.99 m |
| rigid_truck | G7-B | 6.31 m | 6.67 m | 9.01 m |
| bus.city | legacy | 8.54 m | 8.96 m | 10.50 m |
| bus.city | G7-A | 9.30 m | 9.68 m | 11.12 m |
| bus.city | G7-B | 6.88 m | 7.39 m | 9.19 m |
| car.sedan | legacy | 3.95 m | 4.17 m | 4.78 m |
| scooter | legacy | 2.29 m | 2.37 m | 2.61 m |
| heavy_vehicle（類別） | legacy | 8.89 m | 9.12 m | 10.77 m |
| semi-trailer | legacy | 13.96 m | 14.33 m | 16.92 m |

## 各場景與設定的動線

### junction（lanesPerApproach 1、leftTurnLane off）

車道中心線的最小半徑：∞ m（—）。

| 動線 | 轉角 | 長度 | 平均半徑 | 局部最小半徑 |
| --- | --- | --- | --- | --- |
| north-through | 0.0° | 26.4 m | — | ∞ m |
| north-right | -85.4° | 17.8 m | 11.92 m | 7.86 m |
| north-left | 85.4° | 25.1 m | 16.81 m | 11.09 m |
| south-through | 0.0° | 26.4 m | — | ∞ m |
| south-right | -85.4° | 17.8 m | 11.92 m | 7.86 m |
| south-left | 85.4° | 25.1 m | 16.81 m | 11.09 m |
| east-through | 0.0° | 26.4 m | — | ∞ m |
| east-right | -85.4° | 17.8 m | 11.92 m | 7.86 m |
| east-left | 85.4° | 25.1 m | 16.81 m | 11.09 m |
| west-through | 0.0° | 26.4 m | — | ∞ m |
| west-right | -85.4° | 17.8 m | 11.92 m | 7.86 m |
| west-left | 85.4° | 25.1 m | 16.81 m | 11.09 m |

可行性（每格：後軸／中心／前軸）：

| 動線 | 半徑 | rigid_truck legacy | rigid_truck G7-A | rigid_truck G7-B | bus.city legacy | bus.city G7-A | bus.city G7-B | car.sedan legacy | scooter legacy | heavy_vehicle（類別） legacy | semi-trailer legacy |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| north-right | 7.86 m | 不可行／不可行／不可行 | 可行／不可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| north-left | 11.09 m | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 |
| south-right | 7.86 m | 不可行／不可行／不可行 | 可行／不可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| south-left | 11.09 m | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 |
| east-right | 7.86 m | 不可行／不可行／不可行 | 可行／不可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| east-left | 11.09 m | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 |
| west-right | 7.86 m | 不可行／不可行／不可行 | 可行／不可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| west-left | 11.09 m | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 |

### junction（lanesPerApproach 1、leftTurnLane on）

車道中心線的最小半徑：∞ m（—）。

| 動線 | 轉角 | 長度 | 平均半徑 | 局部最小半徑 |
| --- | --- | --- | --- | --- |
| north-left-bay | 85.4° | 30.3 m | 20.35 m | 13.34 m |
| north-through-1 | 0.0° | 33.6 m | — | ∞ m |
| north-right-1 | -85.2° | 20.7 m | 13.90 m | 8.48 m |
| south-left-bay | 85.4° | 30.3 m | 20.35 m | 13.34 m |
| south-through-1 | 0.0° | 33.6 m | — | ∞ m |
| south-right-1 | -85.2° | 20.7 m | 13.90 m | 8.48 m |
| east-left-bay | 85.4° | 30.3 m | 20.35 m | 13.34 m |
| east-through-1 | 0.0° | 33.6 m | — | ∞ m |
| east-right-1 | -85.2° | 20.7 m | 13.90 m | 8.48 m |
| west-left-bay | 85.4° | 30.3 m | 20.35 m | 13.34 m |
| west-through-1 | 0.0° | 33.6 m | — | ∞ m |
| west-right-1 | -85.2° | 20.7 m | 13.90 m | 8.48 m |

可行性（每格：後軸／中心／前軸）：

| 動線 | 半徑 | rigid_truck legacy | rigid_truck G7-A | rigid_truck G7-B | bus.city legacy | bus.city G7-A | bus.city G7-B | car.sedan legacy | scooter legacy | heavy_vehicle（類別） legacy | semi-trailer legacy |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| north-left-bay | 13.34 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 |
| north-right-1 | 8.48 m | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| south-left-bay | 13.34 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 |
| south-right-1 | 8.48 m | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| east-left-bay | 13.34 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 |
| east-right-1 | 8.48 m | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| west-left-bay | 13.34 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 |
| west-right-1 | 8.48 m | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |

### junction（lanesPerApproach 2、leftTurnLane off）

車道中心線的最小半徑：∞ m（—）。

| 動線 | 轉角 | 長度 | 平均半徑 | 局部最小半徑 |
| --- | --- | --- | --- | --- |
| north-through-1 | 0.0° | 31.4 m | — | ∞ m |
| north-left-1 | 85.4° | 28.3 m | 18.99 m | 12.52 m |
| north-through-2 | 0.0° | 31.4 m | — | ∞ m |
| north-right-2 | -85.4° | 17.0 m | 11.37 m | 7.50 m |
| south-through-1 | 0.0° | 31.4 m | — | ∞ m |
| south-left-1 | 85.4° | 28.3 m | 18.99 m | 12.52 m |
| south-through-2 | 0.0° | 31.4 m | — | ∞ m |
| south-right-2 | -85.4° | 17.0 m | 11.37 m | 7.50 m |
| east-through-1 | 0.0° | 31.4 m | — | ∞ m |
| east-left-1 | 85.4° | 28.3 m | 18.99 m | 12.52 m |
| east-through-2 | 0.0° | 31.4 m | — | ∞ m |
| east-right-2 | -85.4° | 17.0 m | 11.37 m | 7.50 m |
| west-through-1 | 0.0° | 31.4 m | — | ∞ m |
| west-left-1 | 85.4° | 28.3 m | 18.99 m | 12.52 m |
| west-through-2 | 0.0° | 31.4 m | — | ∞ m |
| west-right-2 | -85.4° | 17.0 m | 11.37 m | 7.50 m |

可行性（每格：後軸／中心／前軸）：

| 動線 | 半徑 | rigid_truck legacy | rigid_truck G7-A | rigid_truck G7-B | bus.city legacy | bus.city G7-A | bus.city G7-B | car.sedan legacy | scooter legacy | heavy_vehicle（類別） legacy | semi-trailer legacy |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| north-left-1 | 12.52 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 |
| north-right-2 | 7.50 m | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| south-left-1 | 12.52 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 |
| south-right-2 | 7.50 m | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| east-left-1 | 12.52 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 |
| east-right-2 | 7.50 m | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| west-left-1 | 12.52 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 |
| west-right-2 | 7.50 m | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |

### junction（lanesPerApproach 2、leftTurnLane on）

車道中心線的最小半徑：∞ m（—）。

| 動線 | 轉角 | 長度 | 平均半徑 | 局部最小半徑 |
| --- | --- | --- | --- | --- |
| north-left-bay | 85.4° | 34.0 m | 22.80 m | 15.03 m |
| north-through-1 | 0.0° | 38.6 m | — | ∞ m |
| north-through-2 | 0.0° | 38.6 m | — | ∞ m |
| north-right-2 | -85.2° | 19.9 m | 13.36 m | 8.11 m |
| south-left-bay | 85.4° | 34.0 m | 22.80 m | 15.03 m |
| south-through-1 | 0.0° | 38.6 m | — | ∞ m |
| south-through-2 | 0.0° | 38.6 m | — | ∞ m |
| south-right-2 | -85.2° | 19.9 m | 13.36 m | 8.11 m |
| east-left-bay | 85.4° | 34.0 m | 22.80 m | 15.03 m |
| east-through-1 | 0.0° | 38.6 m | — | ∞ m |
| east-through-2 | 0.0° | 38.6 m | — | ∞ m |
| east-right-2 | -85.2° | 19.9 m | 13.36 m | 8.11 m |
| west-left-bay | 85.4° | 34.0 m | 22.80 m | 15.03 m |
| west-through-1 | 0.0° | 38.6 m | — | ∞ m |
| west-through-2 | 0.0° | 38.6 m | — | ∞ m |
| west-right-2 | -85.2° | 19.9 m | 13.36 m | 8.11 m |

可行性（每格：後軸／中心／前軸）：

| 動線 | 半徑 | rigid_truck legacy | rigid_truck G7-A | rigid_truck G7-B | bus.city legacy | bus.city G7-A | bus.city G7-B | car.sedan legacy | scooter legacy | heavy_vehicle（類別） legacy | semi-trailer legacy |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| north-left-bay | 15.03 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／不可行 |
| north-right-2 | 8.11 m | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| south-left-bay | 15.03 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／不可行 |
| south-right-2 | 8.11 m | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| east-left-bay | 15.03 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／不可行 |
| east-right-2 | 8.11 m | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| west-left-bay | 15.03 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／不可行 |
| west-right-2 | 8.11 m | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |

### junction（lanesPerApproach 3、leftTurnLane off）

車道中心線的最小半徑：∞ m（—）。

| 動線 | 轉角 | 長度 | 平均半徑 | 局部最小半徑 |
| --- | --- | --- | --- | --- |
| north-through-1 | 0.0° | 38.4 m | — | ∞ m |
| north-left-1 | 85.4° | 34.0 m | 22.80 m | 15.03 m |
| north-through-2 | 0.0° | 38.4 m | — | ∞ m |
| north-through-3 | 0.0° | 38.4 m | — | ∞ m |
| north-right-3 | -85.4° | 17.0 m | 11.37 m | 7.50 m |
| south-through-1 | 0.0° | 38.4 m | — | ∞ m |
| south-left-1 | 85.4° | 34.0 m | 22.80 m | 15.03 m |
| south-through-2 | 0.0° | 38.4 m | — | ∞ m |
| south-through-3 | 0.0° | 38.4 m | — | ∞ m |
| south-right-3 | -85.4° | 17.0 m | 11.37 m | 7.50 m |
| east-through-1 | 0.0° | 38.4 m | — | ∞ m |
| east-left-1 | 85.4° | 34.0 m | 22.80 m | 15.03 m |
| east-through-2 | 0.0° | 38.4 m | — | ∞ m |
| east-through-3 | 0.0° | 38.4 m | — | ∞ m |
| east-right-3 | -85.4° | 17.0 m | 11.37 m | 7.50 m |
| west-through-1 | 0.0° | 38.4 m | — | ∞ m |
| west-left-1 | 85.4° | 34.0 m | 22.80 m | 15.03 m |
| west-through-2 | 0.0° | 38.4 m | — | ∞ m |
| west-through-3 | 0.0° | 38.4 m | — | ∞ m |
| west-right-3 | -85.4° | 17.0 m | 11.37 m | 7.50 m |

可行性（每格：後軸／中心／前軸）：

| 動線 | 半徑 | rigid_truck legacy | rigid_truck G7-A | rigid_truck G7-B | bus.city legacy | bus.city G7-A | bus.city G7-B | car.sedan legacy | scooter legacy | heavy_vehicle（類別） legacy | semi-trailer legacy |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| north-left-1 | 15.03 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／不可行 |
| north-right-3 | 7.50 m | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| south-left-1 | 15.03 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／不可行 |
| south-right-3 | 7.50 m | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| east-left-1 | 15.03 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／不可行 |
| east-right-3 | 7.50 m | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| west-left-1 | 15.03 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／不可行 |
| west-right-3 | 7.50 m | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |

### junction（lanesPerApproach 3、leftTurnLane on）

車道中心線的最小半徑：∞ m（—）。

| 動線 | 轉角 | 長度 | 平均半徑 | 局部最小半徑 |
| --- | --- | --- | --- | --- |
| north-left-bay | 85.4° | 39.7 m | 26.60 m | 17.54 m |
| north-through-1 | 0.0° | 45.5 m | — | ∞ m |
| north-through-2 | 0.0° | 45.5 m | — | ∞ m |
| north-through-3 | 0.0° | 45.5 m | — | ∞ m |
| north-right-3 | -85.2° | 19.9 m | 13.36 m | 8.11 m |
| south-left-bay | 85.4° | 39.7 m | 26.60 m | 17.54 m |
| south-through-1 | 0.0° | 45.5 m | — | ∞ m |
| south-through-2 | 0.0° | 45.5 m | — | ∞ m |
| south-through-3 | 0.0° | 45.5 m | — | ∞ m |
| south-right-3 | -85.2° | 19.9 m | 13.36 m | 8.11 m |
| east-left-bay | 85.4° | 39.7 m | 26.60 m | 17.54 m |
| east-through-1 | 0.0° | 45.5 m | — | ∞ m |
| east-through-2 | 0.0° | 45.5 m | — | ∞ m |
| east-through-3 | 0.0° | 45.5 m | — | ∞ m |
| east-right-3 | -85.2° | 19.9 m | 13.36 m | 8.11 m |
| west-left-bay | 85.4° | 39.7 m | 26.60 m | 17.54 m |
| west-through-1 | 0.0° | 45.5 m | — | ∞ m |
| west-through-2 | 0.0° | 45.5 m | — | ∞ m |
| west-through-3 | 0.0° | 45.5 m | — | ∞ m |
| west-right-3 | -85.2° | 19.9 m | 13.36 m | 8.11 m |

可行性（每格：後軸／中心／前軸）：

| 動線 | 半徑 | rigid_truck legacy | rigid_truck G7-A | rigid_truck G7-B | bus.city legacy | bus.city G7-A | bus.city G7-B | car.sedan legacy | scooter legacy | heavy_vehicle（類別） legacy | semi-trailer legacy |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| north-left-bay | 17.54 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 |
| north-right-3 | 8.11 m | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| south-left-bay | 17.54 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 |
| south-right-3 | 8.11 m | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| east-left-bay | 17.54 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 |
| east-right-3 | 8.11 m | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |
| west-left-bay | 17.54 m | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 | 可行／可行／可行 |
| west-right-3 | 8.11 m | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／不可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 | 可行／可行／不可行 | 可行／可行／可行 | 可行／可行／可行 | 不可行／不可行／不可行 | 不可行／不可行／不可行 |

### narrow（bays 0）

車道中心線的最小半徑：54.31 m（west-b）。

沒有動線。

### narrow（bays 1）

車道中心線的最小半徑：54.31 m（west-b）。

沒有動線。

### narrow（bays 2）

車道中心線的最小半徑：54.31 m（west-b）。

沒有動線。

### narrow（bays 3）

車道中心線的最小半徑：54.31 m（west-b）。

沒有動線。

### narrow（bays 4）

車道中心線的最小半徑：54.31 m（west-b）。

沒有動線。

### narrow（bays 5）

車道中心線的最小半徑：54.31 m（west-b）。

沒有動線。

### obstacle（預設）

車道中心線的最小半徑：∞ m（—）。

沒有動線。

### crash（預設）

車道中心線的最小半徑：∞ m（—）。

沒有動線。

## 單車轉彎（預設路口，後軸追蹤，dTarget 0）

- 後軸最大偏移是 |e_r| 的最大值（帶號，正為左；G26-D13 的追蹤誤差）。
- 外前角超出量是轉彎外側前角在路線座標的側向位置超出車身側緣 e_r ± W/2 的最大量；位置是離動線起點的距離。
- 進口／出口車道的越過量：外框四角在進口與出口車道段上越過車道左緣／右緣的最大量（負值表示沒有越過）。
- 落點：外前角超出量最大時，距該點 1.25 m 內的車道與動線中心線。
- 最後一欄是規格 §3.7 的數字，標記「規格單車模擬，迴路不同，不比對」。

| 動線 | 車 | 幾何 | 速度 | 後軸最大偏移 | 外前角超出量（位置） | 進口段 左／右 | 出口段 左／右 | 落點 | 規格單車模擬，迴路不同，不比對 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| north-right | rigid_truck | legacy | 2 m/s | +0.46 m | 2.92 m（14.0 m） | −0.70／−1.00 m | +1.83／+0.21 m | west-through、west-left | 偏移 +0.73／+0.65／+1.03 m；超出 3.21–3.62 m；出口段 +2.09、+2.05／+0.12、−0.11 m |
| north-right | rigid_truck | legacy | 4 m/s | +0.59 m | 2.96 m（13.7 m） | −0.81／−1.00 m | +1.99／+0.55 m | west-through、west-left |  |
| north-right | rigid_truck | legacy | 6 m/s | −1.11 m | 3.06 m（13.8 m） | −0.81／−1.00 m | +2.14／+1.27 m | west-through、west-right、west-left |  |
| north-right | rigid_truck | G7-A | 2 m/s | +0.10 m | 2.84 m（13.1 m） | −0.70／−1.00 m | +1.29／−0.97 m | west-left |  |
| north-right | rigid_truck | G7-A | 4 m/s | −0.12 m | 2.79 m（11.4 m） | −0.81／−1.00 m | +1.24／−0.85 m | south-left、west-left |  |
| north-right | rigid_truck | G7-A | 6 m/s | −0.59 m | 2.94 m（12.3 m） | −0.81／−1.00 m | +1.31／+0.14 m | west-left |  |
| north-right | rigid_truck | G7-B | 2 m/s | +0.06 m | 2.84 m（13.1 m） | −0.70／−1.00 m | +1.11／−0.86 m | west-left |  |
| north-right | rigid_truck | G7-B | 4 m/s | −0.13 m | 2.79 m（11.4 m） | −0.81／−1.00 m | +1.20／−0.85 m | south-left、west-left |  |
| north-right | rigid_truck | G7-B | 6 m/s | −0.51 m | 2.94 m（12.3 m） | −0.81／−1.00 m | +1.23／−0.03 m | west-left |  |
| north-right | bus.city | legacy | 2 m/s | +0.18 m | 3.55 m（13.5 m） | −0.75／−1.00 m | +2.22／−0.95 m | west-through、west-right、west-left | 偏移 +0.38／+0.35／−0.66 m；超出 3.76–4.06 m；出口段 +2.42、+2.41／−0.39、−0.56 m |
| north-right | bus.city | legacy | 4 m/s | +0.21 m | 3.53 m（12.6 m） | −0.82／−1.00 m | +2.18／−0.65 m | west-through、west-left |  |
| north-right | bus.city | legacy | 6 m/s | −0.66 m | 3.69 m（12.8 m） | −0.82／−1.00 m | +2.43／+0.60 m | west-through、west-left |  |
| north-right | bus.city | G7-A | 2 m/s | +0.40 m | 3.58 m（14.6 m） | −0.75／−1.00 m | +2.46／+0.30 m | west-through、west-right、west-left |  |
| north-right | bus.city | G7-A | 4 m/s | +0.55 m | 3.65 m（14.4 m） | −0.82／−1.00 m | +2.62／+0.47 m | west-through、west-right、west-left |  |
| north-right | bus.city | G7-A | 6 m/s | +0.65 m | 3.76 m（14.4 m） | −0.82／−1.00 m | +2.77／+0.35 m | west-through、west-right、west-left |  |
| north-right | bus.city | G7-B | 2 m/s | +0.07 m | 3.55 m（13.5 m） | −0.75／−1.00 m | +1.98／−0.87 m | west-through、west-right、west-left |  |
| north-right | bus.city | G7-B | 4 m/s | −0.13 m | 3.51 m（11.1 m） | −0.82／−1.00 m | +1.84／−0.88 m | south-left、west-left |  |
| north-right | bus.city | G7-B | 6 m/s | −0.44 m | 3.69 m（12.8 m） | −0.82／−1.00 m | +2.05／−0.06 m | west-through、west-left |  |
| north-right | car.sedan | legacy | 2 m/s | +0.08 m | 0.82 m（11.5 m） | −1.36／−1.35 m | −0.95／−1.30 m | south-left、east-through | 偏移 ≤ 0.12 m；超出 0.84–0.92 m；出口段 不越過 |
| north-right | car.sedan | legacy | 4 m/s | +0.11 m | 0.84 m（11.3 m） | −1.36／−1.35 m | −0.99／−1.30 m | south-left、east-through |  |
| north-right | car.sedan | legacy | 6 m/s | −0.09 m | 0.82 m（11.5 m） | −1.36／−1.34 m | −1.03／−1.27 m | south-left、east-through |  |
| north-right | scooter | legacy | 2 m/s | −0.04 m | 0.20 m（10.9 m） | −1.90／−1.88 m | −1.78／−1.88 m | north-right、east-through | 偏移 ≤ 0.12 m；超出 0.14–0.23 m；出口段 不越過 |
| north-right | scooter | legacy | 4 m/s | −0.04 m | 0.19 m（9.8 m） | −1.90／−1.88 m | −1.86／−1.86 m | north-right |  |
| north-right | scooter | legacy | 6 m/s | −0.08 m | 0.19 m（9.9 m） | −1.90／−1.87 m | −1.90／−1.82 m | north-right |  |
| north-left | rigid_truck | legacy | 2 m/s | −0.09 m | 2.39 m（16.5 m） | −1.00／−0.86 m | −0.85／+0.26 m | south-through | 偏移 −0.25／−0.10／−0.18 m；超出 2.32–2.61 m；出口段 −0.84、−0.92／+0.50、+0.30 m |
| north-left | rigid_truck | legacy | 4 m/s | −0.08 m | 2.28 m（16.3 m） | −1.00／−0.87 m | −0.94／+0.29 m | south-through |  |
| north-left | rigid_truck | legacy | 6 m/s | −0.21 m | 2.42 m（16.4 m） | −1.00／−0.87 m | −0.83／+0.21 m | south-through |  |
| north-left | rigid_truck | G7-A | 2 m/s | −0.06 m | 2.39 m（16.5 m） | −1.00／−0.86 m | −0.90／+0.42 m | south-through |  |
| north-left | rigid_truck | G7-A | 4 m/s | +0.09 m | 2.28 m（16.3 m） | −1.00／−0.87 m | −0.94／+0.27 m | south-through |  |
| north-left | rigid_truck | G7-A | 6 m/s | −0.20 m | 2.42 m（16.4 m） | −1.00／−0.87 m | −0.83／+0.17 m | south-through |  |
| north-left | rigid_truck | G7-B | 2 m/s | −0.06 m | 2.39 m（16.5 m） | −1.00／−0.86 m | −0.91／+0.47 m | south-through |  |
| north-left | rigid_truck | G7-B | 4 m/s | +0.09 m | 2.28 m（16.3 m） | −1.00／−0.87 m | −0.94／+0.27 m | south-through |  |
| north-left | rigid_truck | G7-B | 6 m/s | −0.20 m | 2.42 m（16.4 m） | −1.00／−0.87 m | −0.83／+0.17 m | south-through |  |
| north-left | bus.city | legacy | 2 m/s | −0.09 m | 2.97 m（16.1 m） | −1.00／−0.88 m | −0.84／+0.98 m | south-through | 偏移 −0.17／−0.11／−0.17 m；超出 2.94–3.27 m；出口段 −0.85、−0.95／+1.08、+0.80 m |
| north-left | bus.city | legacy | 4 m/s | −0.10 m | 2.90 m（17.0 m） | −1.00／−0.88 m | −0.92／+0.83 m | south-right |  |
| north-left | bus.city | legacy | 6 m/s | +0.16 m | 3.00 m（17.3 m） | −1.00／−0.89 m | −0.86／+0.67 m | south-right |  |
| north-left | bus.city | G7-A | 2 m/s | −0.09 m | 2.97 m（16.1 m） | −1.00／−0.88 m | −0.92／+0.87 m | south-through |  |
| north-left | bus.city | G7-A | 4 m/s | −0.10 m | 2.90 m（17.0 m） | −1.00／−0.88 m | −0.94／+0.82 m | south-right |  |
| north-left | bus.city | G7-A | 6 m/s | +0.15 m | 3.00 m（17.3 m） | −1.00／−0.89 m | −0.85／+0.69 m | south-right |  |
| north-left | bus.city | G7-B | 2 m/s | −0.09 m | 2.97 m（16.1 m） | −1.00／−0.88 m | −0.84／+1.09 m | south-through |  |
| north-left | bus.city | G7-B | 4 m/s | −0.10 m | 2.90 m（17.0 m） | −1.00／−0.88 m | −0.92／+0.83 m | south-right |  |
| north-left | bus.city | G7-B | 6 m/s | +0.16 m | 3.00 m（17.3 m） | −1.00／−0.89 m | −0.86／+0.67 m | south-right |  |
| north-left | car.sedan | legacy | 2 m/s | −0.08 m | 0.62 m（13.7 m） | −1.36／−1.35 m | −1.32／−1.08 m | south-through、east-left |  |
| north-left | car.sedan | legacy | 4 m/s | −0.08 m | 0.67 m（15.4 m） | −1.35／−1.36 m | −1.31／−1.10 m | south-through、east-left、west-through |  |
| north-left | car.sedan | legacy | 6 m/s | +0.06 m | 0.67 m（15.8 m） | −1.35／−1.36 m | −1.30／−1.19 m | south-through、west-through |  |
| north-left | scooter | legacy | 2 m/s | +0.08 m | 0.19 m（14.9 m） | −1.89／−1.90 m | −1.89／−1.87 m | north-left、south-through、east-left |  |
| north-left | scooter | legacy | 4 m/s | +0.06 m | 0.14 m（14.9 m） | −1.88／−1.90 m | −1.88／−1.88 m | north-left、south-through、east-left |  |
| north-left | scooter | legacy | 6 m/s | +0.10 m | 0.14 m（11.5 m） | −1.88／−1.90 m | −1.85／−1.90 m | north-left、east-through |  |
| south-right | rigid_truck | legacy | 2 m/s | +0.46 m | 2.92 m（14.0 m） | −0.70／−1.00 m | +1.83／+0.21 m | east-through、east-left |  |
| south-right | rigid_truck | legacy | 4 m/s | +0.59 m | 2.96 m（13.7 m） | −0.81／−1.00 m | +1.99／+0.55 m | east-through、east-left |  |
| south-right | rigid_truck | legacy | 6 m/s | −1.11 m | 3.06 m（13.8 m） | −0.81／−1.00 m | +2.14／+1.27 m | east-through、east-right、east-left |  |
| south-right | rigid_truck | G7-A | 2 m/s | +0.10 m | 2.84 m（13.1 m） | −0.70／−1.00 m | +1.29／−0.97 m | east-left |  |
| south-right | rigid_truck | G7-A | 4 m/s | −0.12 m | 2.79 m（11.4 m） | −0.81／−1.00 m | +1.24／−0.85 m | north-left、east-left |  |
| south-right | rigid_truck | G7-A | 6 m/s | −0.59 m | 2.94 m（12.3 m） | −0.81／−1.00 m | +1.31／+0.14 m | east-left |  |
| south-right | rigid_truck | G7-B | 2 m/s | +0.06 m | 2.84 m（13.1 m） | −0.70／−1.00 m | +1.11／−0.86 m | east-left |  |
| south-right | rigid_truck | G7-B | 4 m/s | −0.13 m | 2.79 m（11.4 m） | −0.81／−1.00 m | +1.20／−0.85 m | north-left、east-left |  |
| south-right | rigid_truck | G7-B | 6 m/s | −0.51 m | 2.94 m（12.3 m） | −0.81／−1.00 m | +1.23／−0.03 m | east-left |  |
| south-right | bus.city | legacy | 2 m/s | +0.18 m | 3.55 m（13.5 m） | −0.75／−1.00 m | +2.22／−0.95 m | east-through、east-right、east-left |  |
| south-right | bus.city | legacy | 4 m/s | +0.21 m | 3.53 m（12.6 m） | −0.82／−1.00 m | +2.18／−0.65 m | east-through、east-left |  |
| south-right | bus.city | legacy | 6 m/s | −0.66 m | 3.69 m（12.8 m） | −0.82／−1.00 m | +2.43／+0.60 m | east-through、east-left |  |
| south-right | bus.city | G7-A | 2 m/s | +0.40 m | 3.58 m（14.6 m） | −0.75／−1.00 m | +2.46／+0.30 m | east-through、east-right、east-left |  |
| south-right | bus.city | G7-A | 4 m/s | +0.55 m | 3.65 m（14.4 m） | −0.82／−1.00 m | +2.62／+0.47 m | east-through、east-right、east-left |  |
| south-right | bus.city | G7-A | 6 m/s | +0.65 m | 3.76 m（14.4 m） | −0.82／−1.00 m | +2.77／+0.35 m | east-through、east-right、east-left |  |
| south-right | bus.city | G7-B | 2 m/s | +0.07 m | 3.55 m（13.5 m） | −0.75／−1.00 m | +1.98／−0.87 m | east-through、east-right、east-left |  |
| south-right | bus.city | G7-B | 4 m/s | −0.13 m | 3.51 m（11.1 m） | −0.82／−1.00 m | +1.84／−0.88 m | north-left、east-left |  |
| south-right | bus.city | G7-B | 6 m/s | −0.44 m | 3.69 m（12.8 m） | −0.82／−1.00 m | +2.05／−0.06 m | east-through、east-left |  |
| south-right | car.sedan | legacy | 2 m/s | +0.08 m | 0.82 m（11.5 m） | −1.36／−1.35 m | −0.95／−1.30 m | north-left、west-through |  |
| south-right | car.sedan | legacy | 4 m/s | +0.11 m | 0.84 m（11.3 m） | −1.36／−1.35 m | −0.99／−1.30 m | north-left、west-through |  |
| south-right | car.sedan | legacy | 6 m/s | −0.09 m | 0.82 m（11.5 m） | −1.36／−1.34 m | −1.03／−1.27 m | north-left、west-through |  |
| south-right | scooter | legacy | 2 m/s | −0.04 m | 0.20 m（10.9 m） | −1.90／−1.88 m | −1.78／−1.88 m | south-right、west-through |  |
| south-right | scooter | legacy | 4 m/s | −0.04 m | 0.19 m（9.8 m） | −1.90／−1.88 m | −1.86／−1.86 m | south-right |  |
| south-right | scooter | legacy | 6 m/s | −0.08 m | 0.19 m（9.9 m） | −1.90／−1.87 m | −1.90／−1.82 m | south-right |  |
| south-left | rigid_truck | legacy | 2 m/s | −0.09 m | 2.39 m（16.5 m） | −1.00／−0.86 m | −0.85／+0.26 m | north-through |  |
| south-left | rigid_truck | legacy | 4 m/s | −0.08 m | 2.28 m（16.3 m） | −1.00／−0.87 m | −0.94／+0.29 m | north-through |  |
| south-left | rigid_truck | legacy | 6 m/s | −0.21 m | 2.42 m（16.4 m） | −1.00／−0.87 m | −0.83／+0.21 m | north-through |  |
| south-left | rigid_truck | G7-A | 2 m/s | −0.06 m | 2.39 m（16.5 m） | −1.00／−0.86 m | −0.90／+0.42 m | north-through |  |
| south-left | rigid_truck | G7-A | 4 m/s | +0.09 m | 2.28 m（16.3 m） | −1.00／−0.87 m | −0.94／+0.27 m | north-through |  |
| south-left | rigid_truck | G7-A | 6 m/s | −0.20 m | 2.42 m（16.4 m） | −1.00／−0.87 m | −0.83／+0.17 m | north-through |  |
| south-left | rigid_truck | G7-B | 2 m/s | −0.06 m | 2.39 m（16.5 m） | −1.00／−0.86 m | −0.91／+0.47 m | north-through |  |
| south-left | rigid_truck | G7-B | 4 m/s | +0.09 m | 2.28 m（16.3 m） | −1.00／−0.87 m | −0.94／+0.27 m | north-through |  |
| south-left | rigid_truck | G7-B | 6 m/s | −0.20 m | 2.42 m（16.4 m） | −1.00／−0.87 m | −0.83／+0.17 m | north-through |  |
| south-left | bus.city | legacy | 2 m/s | −0.09 m | 2.97 m（16.1 m） | −1.00／−0.88 m | −0.84／+0.98 m | north-through |  |
| south-left | bus.city | legacy | 4 m/s | −0.10 m | 2.90 m（17.0 m） | −1.00／−0.88 m | −0.92／+0.83 m | north-right |  |
| south-left | bus.city | legacy | 6 m/s | +0.16 m | 3.00 m（17.3 m） | −1.00／−0.89 m | −0.86／+0.67 m | north-right |  |
| south-left | bus.city | G7-A | 2 m/s | −0.09 m | 2.97 m（16.1 m） | −1.00／−0.88 m | −0.92／+0.87 m | north-through |  |
| south-left | bus.city | G7-A | 4 m/s | −0.10 m | 2.90 m（17.0 m） | −1.00／−0.88 m | −0.94／+0.82 m | north-right |  |
| south-left | bus.city | G7-A | 6 m/s | +0.15 m | 3.00 m（17.3 m） | −1.00／−0.89 m | −0.85／+0.69 m | north-right |  |
| south-left | bus.city | G7-B | 2 m/s | −0.09 m | 2.97 m（16.1 m） | −1.00／−0.88 m | −0.84／+1.09 m | north-through |  |
| south-left | bus.city | G7-B | 4 m/s | −0.10 m | 2.90 m（17.0 m） | −1.00／−0.88 m | −0.92／+0.83 m | north-right |  |
| south-left | bus.city | G7-B | 6 m/s | +0.16 m | 3.00 m（17.3 m） | −1.00／−0.89 m | −0.86／+0.67 m | north-right |  |
| south-left | car.sedan | legacy | 2 m/s | −0.08 m | 0.62 m（13.7 m） | −1.36／−1.35 m | −1.32／−1.08 m | north-through、west-left |  |
| south-left | car.sedan | legacy | 4 m/s | −0.08 m | 0.67 m（15.4 m） | −1.35／−1.36 m | −1.31／−1.10 m | north-through、east-through、west-left |  |
| south-left | car.sedan | legacy | 6 m/s | +0.06 m | 0.67 m（15.8 m） | −1.35／−1.36 m | −1.30／−1.19 m | north-through、east-through |  |
| south-left | scooter | legacy | 2 m/s | +0.08 m | 0.19 m（14.9 m） | −1.89／−1.90 m | −1.89／−1.87 m | north-through、south-left、west-left |  |
| south-left | scooter | legacy | 4 m/s | +0.06 m | 0.14 m（14.9 m） | −1.88／−1.90 m | −1.88／−1.88 m | north-through、south-left、west-left |  |
| south-left | scooter | legacy | 6 m/s | +0.10 m | 0.14 m（11.5 m） | −1.88／−1.90 m | −1.85／−1.90 m | south-left、west-through |  |
| east-right | rigid_truck | legacy | 2 m/s | +0.46 m | 2.92 m（14.0 m） | −0.70／−1.00 m | +1.83／+0.21 m | north-through、north-left |  |
| east-right | rigid_truck | legacy | 4 m/s | +0.59 m | 2.96 m（13.7 m） | −0.81／−1.00 m | +1.99／+0.55 m | north-through、north-left |  |
| east-right | rigid_truck | legacy | 6 m/s | −1.11 m | 3.06 m（13.8 m） | −0.81／−1.00 m | +2.14／+1.27 m | north-through、north-right、north-left |  |
| east-right | rigid_truck | G7-A | 2 m/s | +0.10 m | 2.84 m（13.1 m） | −0.70／−1.00 m | +1.29／−0.97 m | north-left |  |
| east-right | rigid_truck | G7-A | 4 m/s | −0.12 m | 2.79 m（11.4 m） | −0.81／−1.00 m | +1.24／−0.85 m | north-left、west-left |  |
| east-right | rigid_truck | G7-A | 6 m/s | −0.59 m | 2.94 m（12.3 m） | −0.81／−1.00 m | +1.31／+0.14 m | north-left |  |
| east-right | rigid_truck | G7-B | 2 m/s | +0.06 m | 2.84 m（13.1 m） | −0.70／−1.00 m | +1.11／−0.86 m | north-left |  |
| east-right | rigid_truck | G7-B | 4 m/s | −0.13 m | 2.79 m（11.4 m） | −0.81／−1.00 m | +1.20／−0.85 m | north-left、west-left |  |
| east-right | rigid_truck | G7-B | 6 m/s | −0.51 m | 2.94 m（12.3 m） | −0.81／−1.00 m | +1.23／−0.03 m | north-left |  |
| east-right | bus.city | legacy | 2 m/s | +0.18 m | 3.55 m（13.5 m） | −0.75／−1.00 m | +2.22／−0.95 m | north-through、north-right、north-left |  |
| east-right | bus.city | legacy | 4 m/s | +0.21 m | 3.53 m（12.6 m） | −0.82／−1.00 m | +2.18／−0.65 m | north-through、north-left |  |
| east-right | bus.city | legacy | 6 m/s | −0.66 m | 3.69 m（12.8 m） | −0.82／−1.00 m | +2.43／+0.60 m | north-through、north-left |  |
| east-right | bus.city | G7-A | 2 m/s | +0.40 m | 3.58 m（14.6 m） | −0.75／−1.00 m | +2.46／+0.30 m | north-through、north-right、north-left |  |
| east-right | bus.city | G7-A | 4 m/s | +0.55 m | 3.65 m（14.4 m） | −0.82／−1.00 m | +2.62／+0.47 m | north-through、north-right、north-left |  |
| east-right | bus.city | G7-A | 6 m/s | +0.65 m | 3.76 m（14.4 m） | −0.82／−1.00 m | +2.77／+0.35 m | north-through、north-right、north-left |  |
| east-right | bus.city | G7-B | 2 m/s | +0.07 m | 3.55 m（13.5 m） | −0.75／−1.00 m | +1.98／−0.87 m | north-through、north-right、north-left |  |
| east-right | bus.city | G7-B | 4 m/s | −0.13 m | 3.51 m（11.1 m） | −0.82／−1.00 m | +1.84／−0.88 m | north-left、west-left |  |
| east-right | bus.city | G7-B | 6 m/s | −0.44 m | 3.69 m（12.8 m） | −0.82／−1.00 m | +2.05／−0.06 m | north-through、north-left |  |
| east-right | car.sedan | legacy | 2 m/s | +0.08 m | 0.82 m（11.5 m） | −1.36／−1.35 m | −0.95／−1.30 m | south-through、west-left |  |
| east-right | car.sedan | legacy | 4 m/s | +0.11 m | 0.84 m（11.3 m） | −1.36／−1.35 m | −0.99／−1.30 m | south-through、west-left |  |
| east-right | car.sedan | legacy | 6 m/s | −0.09 m | 0.82 m（11.5 m） | −1.36／−1.34 m | −1.03／−1.27 m | south-through、west-left |  |
| east-right | scooter | legacy | 2 m/s | −0.04 m | 0.20 m（10.9 m） | −1.90／−1.88 m | −1.78／−1.88 m | south-through、east-right |  |
| east-right | scooter | legacy | 4 m/s | −0.04 m | 0.19 m（9.8 m） | −1.90／−1.88 m | −1.86／−1.86 m | east-right |  |
| east-right | scooter | legacy | 6 m/s | −0.08 m | 0.19 m（9.9 m） | −1.90／−1.87 m | −1.90／−1.82 m | east-right |  |
| east-left | rigid_truck | legacy | 2 m/s | −0.09 m | 2.39 m（16.5 m） | −1.00／−0.86 m | −0.85／+0.26 m | west-through |  |
| east-left | rigid_truck | legacy | 4 m/s | −0.08 m | 2.28 m（16.3 m） | −1.00／−0.87 m | −0.94／+0.29 m | west-through |  |
| east-left | rigid_truck | legacy | 6 m/s | −0.21 m | 2.42 m（16.4 m） | −1.00／−0.87 m | −0.83／+0.21 m | west-through |  |
| east-left | rigid_truck | G7-A | 2 m/s | −0.06 m | 2.39 m（16.5 m） | −1.00／−0.86 m | −0.90／+0.42 m | west-through |  |
| east-left | rigid_truck | G7-A | 4 m/s | +0.09 m | 2.28 m（16.3 m） | −1.00／−0.87 m | −0.94／+0.27 m | west-through |  |
| east-left | rigid_truck | G7-A | 6 m/s | −0.20 m | 2.42 m（16.4 m） | −1.00／−0.87 m | −0.83／+0.17 m | west-through |  |
| east-left | rigid_truck | G7-B | 2 m/s | −0.06 m | 2.39 m（16.5 m） | −1.00／−0.86 m | −0.91／+0.47 m | west-through |  |
| east-left | rigid_truck | G7-B | 4 m/s | +0.09 m | 2.28 m（16.3 m） | −1.00／−0.87 m | −0.94／+0.27 m | west-through |  |
| east-left | rigid_truck | G7-B | 6 m/s | −0.20 m | 2.42 m（16.4 m） | −1.00／−0.87 m | −0.83／+0.17 m | west-through |  |
| east-left | bus.city | legacy | 2 m/s | −0.09 m | 2.97 m（16.1 m） | −1.00／−0.88 m | −0.84／+0.98 m | west-through |  |
| east-left | bus.city | legacy | 4 m/s | −0.10 m | 2.90 m（17.0 m） | −1.00／−0.88 m | −0.92／+0.83 m | west-right |  |
| east-left | bus.city | legacy | 6 m/s | +0.16 m | 3.00 m（17.3 m） | −1.00／−0.89 m | −0.86／+0.67 m | west-right |  |
| east-left | bus.city | G7-A | 2 m/s | −0.09 m | 2.97 m（16.1 m） | −1.00／−0.88 m | −0.92／+0.87 m | west-through |  |
| east-left | bus.city | G7-A | 4 m/s | −0.10 m | 2.90 m（17.0 m） | −1.00／−0.88 m | −0.94／+0.82 m | west-right |  |
| east-left | bus.city | G7-A | 6 m/s | +0.15 m | 3.00 m（17.3 m） | −1.00／−0.89 m | −0.85／+0.69 m | west-right |  |
| east-left | bus.city | G7-B | 2 m/s | −0.09 m | 2.97 m（16.1 m） | −1.00／−0.88 m | −0.84／+1.09 m | west-through |  |
| east-left | bus.city | G7-B | 4 m/s | −0.10 m | 2.90 m（17.0 m） | −1.00／−0.88 m | −0.92／+0.83 m | west-right |  |
| east-left | bus.city | G7-B | 6 m/s | +0.16 m | 3.00 m（17.3 m） | −1.00／−0.89 m | −0.86／+0.67 m | west-right |  |
| east-left | car.sedan | legacy | 2 m/s | −0.08 m | 0.62 m（13.7 m） | −1.36／−1.35 m | −1.32／−1.08 m | south-left、west-through |  |
| east-left | car.sedan | legacy | 4 m/s | −0.08 m | 0.67 m（15.4 m） | −1.35／−1.36 m | −1.31／−1.10 m | north-through、south-left、west-through |  |
| east-left | car.sedan | legacy | 6 m/s | +0.06 m | 0.67 m（15.8 m） | −1.35／−1.36 m | −1.30／−1.19 m | north-through、west-through |  |
| east-left | scooter | legacy | 2 m/s | +0.08 m | 0.19 m（14.9 m） | −1.89／−1.90 m | −1.89／−1.87 m | south-left、east-left、west-through |  |
| east-left | scooter | legacy | 4 m/s | +0.06 m | 0.14 m（14.9 m） | −1.88／−1.90 m | −1.88／−1.88 m | south-left、east-left、west-through |  |
| east-left | scooter | legacy | 6 m/s | +0.10 m | 0.14 m（11.5 m） | −1.88／−1.90 m | −1.85／−1.90 m | south-through、east-left |  |
| west-right | rigid_truck | legacy | 2 m/s | +0.46 m | 2.92 m（14.0 m） | −0.70／−1.00 m | +1.83／+0.21 m | south-through、south-left |  |
| west-right | rigid_truck | legacy | 4 m/s | +0.59 m | 2.96 m（13.7 m） | −0.81／−1.00 m | +1.99／+0.55 m | south-through、south-left |  |
| west-right | rigid_truck | legacy | 6 m/s | −1.11 m | 3.06 m（13.8 m） | −0.81／−1.00 m | +2.14／+1.27 m | south-through、south-right、south-left |  |
| west-right | rigid_truck | G7-A | 2 m/s | +0.10 m | 2.84 m（13.1 m） | −0.70／−1.00 m | +1.29／−0.97 m | south-left |  |
| west-right | rigid_truck | G7-A | 4 m/s | −0.12 m | 2.79 m（11.4 m） | −0.81／−1.00 m | +1.24／−0.85 m | south-left、east-left |  |
| west-right | rigid_truck | G7-A | 6 m/s | −0.59 m | 2.94 m（12.3 m） | −0.81／−1.00 m | +1.31／+0.14 m | south-left |  |
| west-right | rigid_truck | G7-B | 2 m/s | +0.06 m | 2.84 m（13.1 m） | −0.70／−1.00 m | +1.11／−0.86 m | south-left |  |
| west-right | rigid_truck | G7-B | 4 m/s | −0.13 m | 2.79 m（11.4 m） | −0.81／−1.00 m | +1.20／−0.85 m | south-left、east-left |  |
| west-right | rigid_truck | G7-B | 6 m/s | −0.51 m | 2.94 m（12.3 m） | −0.81／−1.00 m | +1.23／−0.03 m | south-left |  |
| west-right | bus.city | legacy | 2 m/s | +0.18 m | 3.55 m（13.5 m） | −0.75／−1.00 m | +2.22／−0.95 m | south-through、south-right、south-left |  |
| west-right | bus.city | legacy | 4 m/s | +0.21 m | 3.53 m（12.6 m） | −0.82／−1.00 m | +2.18／−0.65 m | south-through、south-left |  |
| west-right | bus.city | legacy | 6 m/s | −0.66 m | 3.69 m（12.8 m） | −0.82／−1.00 m | +2.43／+0.60 m | south-through、south-left |  |
| west-right | bus.city | G7-A | 2 m/s | +0.40 m | 3.58 m（14.6 m） | −0.75／−1.00 m | +2.46／+0.30 m | south-through、south-right、south-left |  |
| west-right | bus.city | G7-A | 4 m/s | +0.55 m | 3.65 m（14.4 m） | −0.82／−1.00 m | +2.62／+0.47 m | south-through、south-right、south-left |  |
| west-right | bus.city | G7-A | 6 m/s | +0.65 m | 3.76 m（14.4 m） | −0.82／−1.00 m | +2.77／+0.35 m | south-through、south-right、south-left |  |
| west-right | bus.city | G7-B | 2 m/s | +0.07 m | 3.55 m（13.5 m） | −0.75／−1.00 m | +1.98／−0.87 m | south-through、south-right、south-left |  |
| west-right | bus.city | G7-B | 4 m/s | −0.13 m | 3.51 m（11.1 m） | −0.82／−1.00 m | +1.84／−0.88 m | south-left、east-left |  |
| west-right | bus.city | G7-B | 6 m/s | −0.44 m | 3.69 m（12.8 m） | −0.82／−1.00 m | +2.05／−0.06 m | south-through、south-left |  |
| west-right | car.sedan | legacy | 2 m/s | +0.08 m | 0.82 m（11.5 m） | −1.36／−1.35 m | −0.95／−1.30 m | north-through、east-left |  |
| west-right | car.sedan | legacy | 4 m/s | +0.11 m | 0.84 m（11.3 m） | −1.36／−1.35 m | −0.99／−1.30 m | north-through、east-left |  |
| west-right | car.sedan | legacy | 6 m/s | −0.09 m | 0.82 m（11.5 m） | −1.36／−1.34 m | −1.03／−1.27 m | north-through、east-left |  |
| west-right | scooter | legacy | 2 m/s | −0.04 m | 0.20 m（10.9 m） | −1.90／−1.88 m | −1.78／−1.88 m | north-through、west-right |  |
| west-right | scooter | legacy | 4 m/s | −0.04 m | 0.19 m（9.8 m） | −1.90／−1.88 m | −1.86／−1.86 m | west-right |  |
| west-right | scooter | legacy | 6 m/s | −0.08 m | 0.19 m（9.9 m） | −1.90／−1.87 m | −1.90／−1.82 m | west-right |  |
| west-left | rigid_truck | legacy | 2 m/s | −0.09 m | 2.39 m（16.5 m） | −1.00／−0.86 m | −0.85／+0.26 m | east-through |  |
| west-left | rigid_truck | legacy | 4 m/s | −0.08 m | 2.28 m（16.3 m） | −1.00／−0.87 m | −0.94／+0.29 m | east-through |  |
| west-left | rigid_truck | legacy | 6 m/s | −0.21 m | 2.42 m（16.4 m） | −1.00／−0.87 m | −0.83／+0.21 m | east-through |  |
| west-left | rigid_truck | G7-A | 2 m/s | −0.06 m | 2.39 m（16.5 m） | −1.00／−0.86 m | −0.90／+0.42 m | east-through |  |
| west-left | rigid_truck | G7-A | 4 m/s | +0.09 m | 2.28 m（16.3 m） | −1.00／−0.87 m | −0.94／+0.27 m | east-through |  |
| west-left | rigid_truck | G7-A | 6 m/s | −0.20 m | 2.42 m（16.4 m） | −1.00／−0.87 m | −0.83／+0.17 m | east-through |  |
| west-left | rigid_truck | G7-B | 2 m/s | −0.06 m | 2.39 m（16.5 m） | −1.00／−0.86 m | −0.91／+0.47 m | east-through |  |
| west-left | rigid_truck | G7-B | 4 m/s | +0.09 m | 2.28 m（16.3 m） | −1.00／−0.87 m | −0.94／+0.27 m | east-through |  |
| west-left | rigid_truck | G7-B | 6 m/s | −0.20 m | 2.42 m（16.4 m） | −1.00／−0.87 m | −0.83／+0.17 m | east-through |  |
| west-left | bus.city | legacy | 2 m/s | −0.09 m | 2.97 m（16.1 m） | −1.00／−0.88 m | −0.84／+0.98 m | east-through |  |
| west-left | bus.city | legacy | 4 m/s | −0.10 m | 2.90 m（17.0 m） | −1.00／−0.88 m | −0.92／+0.83 m | east-right |  |
| west-left | bus.city | legacy | 6 m/s | +0.16 m | 3.00 m（17.3 m） | −1.00／−0.89 m | −0.86／+0.67 m | east-right |  |
| west-left | bus.city | G7-A | 2 m/s | −0.09 m | 2.97 m（16.1 m） | −1.00／−0.88 m | −0.92／+0.87 m | east-through |  |
| west-left | bus.city | G7-A | 4 m/s | −0.10 m | 2.90 m（17.0 m） | −1.00／−0.88 m | −0.94／+0.82 m | east-right |  |
| west-left | bus.city | G7-A | 6 m/s | +0.15 m | 3.00 m（17.3 m） | −1.00／−0.89 m | −0.85／+0.69 m | east-right |  |
| west-left | bus.city | G7-B | 2 m/s | −0.09 m | 2.97 m（16.1 m） | −1.00／−0.88 m | −0.84／+1.09 m | east-through |  |
| west-left | bus.city | G7-B | 4 m/s | −0.10 m | 2.90 m（17.0 m） | −1.00／−0.88 m | −0.92／+0.83 m | east-right |  |
| west-left | bus.city | G7-B | 6 m/s | +0.16 m | 3.00 m（17.3 m） | −1.00／−0.89 m | −0.86／+0.67 m | east-right |  |
| west-left | car.sedan | legacy | 2 m/s | −0.08 m | 0.62 m（13.7 m） | −1.36／−1.35 m | −1.32／−1.08 m | north-left、east-through |  |
| west-left | car.sedan | legacy | 4 m/s | −0.08 m | 0.67 m（15.4 m） | −1.35／−1.36 m | −1.31／−1.10 m | north-left、south-through、east-through |  |
| west-left | car.sedan | legacy | 6 m/s | +0.06 m | 0.67 m（15.8 m） | −1.35／−1.36 m | −1.30／−1.19 m | south-through、east-through |  |
| west-left | scooter | legacy | 2 m/s | +0.08 m | 0.19 m（14.9 m） | −1.89／−1.90 m | −1.89／−1.87 m | north-left、east-through、west-left |  |
| west-left | scooter | legacy | 4 m/s | +0.06 m | 0.14 m（14.9 m） | −1.88／−1.90 m | −1.88／−1.88 m | north-left、east-through、west-left |  |
| west-left | scooter | legacy | 6 m/s | +0.10 m | 0.14 m（11.5 m） | −1.88／−1.90 m | −1.85／−1.90 m | north-through、west-left |  |

