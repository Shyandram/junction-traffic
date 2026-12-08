// Fleet composition tables: class id (or "<class>@<hostClass>") to variant shares. Each research task adds the entries
// for its classes, with a source or an `assumed` reason per share.

// car: registered stock at the end of 2025 (thb-2025-yearbook-table26, Table 26).
const STOCK = { passengerCars: 7_463_306, taxi: 92_768, lightTrucks: 976_590 };
const nonTaxiCars = STOCK.passengerCars - STOCK.taxi;
const total = STOCK.passengerCars + STOCK.lightTrucks;
// No count exists for patrol cars and ambulances (the yearbook has special vehicles only as one total of 75,416, about 0.9% of
// cars, shared with cranes, fire engines and others), so each gets a small fixed share and the rest is scaled down.
const EMERGENCY_EACH = 0.001;
const rest = 1 - 2 * EMERGENCY_EACH;
const round4 = x => Number(x.toFixed(4));
// Splits inside a registry total that the registry does not make: documented guesses, not data.
const SUV_OF_NON_TAXI_CARS = 0.45;
const VAN_OF_LIGHT_TRUCKS = 0.35;

// --- Two-wheelers, pedestrians and riders ---
// motorcycle: registered stock at the end of 2025 (thb-2025-yearbook-table26: 大型重型 129,057 over 550 cc + 150,646 under
// 550 cc, 普通重型 13,829,099, 輕型 565,545) and the electric share from the 2024 survey report (motc-2025-motorcycle-survey-113).
const MC_STOCK = { total: 14_674_347, heavy: 129_057 + 150_646 };
const ELECTRIC_SHARE = 0.053; // 775,000 electric motorcycles = 5.3% of the 2024 stock (the report's own figure)
const UNDERBONE_OF_REST = 0.05; // no stock split by body type exists: assumption
const mcRest = 1 - ELECTRIC_SHARE - MC_STOCK.heavy / MC_STOCK.total;

// pedestrian: 2025-12 household-registered population (ris-odrp014-2025-12), single-year ages summed into the bands.
const POP = {
  total: 23_299_132, age0to2: 197_424 + 184_183,
  child_young: 531_418 + 495_819, child_older: 659_197 + 613_849, // ages 3-8 and 9-14
  adult_male: 7_970_666, adult_female: 7_973_421, // ages 15-64
  elderly_male: 2_103_696, elderly_female: 2_569_459, // ages 65 and over
};
const WALKING_BASE = POP.total - POP.age0to2; // children under 3 are carried or pushed, not walking
const BIRTHS_2025 = Math.round(98_317 * 12 / 11); // ris-odrp010-births-2025 lacks January; scale the 11 months present
const PREGNANT = Math.round(BIRTHS_2025 * 9 / 12); // a pregnancy lasts about nine months, so about this many women are pregnant at any time
const STROLLER_USE = 0.5; // share of children under 3 in a stroller on a walk: assumption
const STROLLERS = Math.round(POP.age0to2 * STROLLER_USE); // one adult pushes each
const WHEELCHAIR = 0.002; // share of pedestrians in a manual wheelchair: assumption, no disability statistic was fetched

// rider@motorcycle: persons on motorcycles, riders plus passengers.
const PERSONS_PER_BIKE = 1.27; // 平均一次乘載人數（含駕駛）113 年
const RIDER_SHARE = 1 / PERSONS_PER_BIKE;
const MALE_RIDER = 0.528, ELDERLY_RIDER = 0.134; // sex and 65+ shares of riders; their joint distribution was not published
const DELIVERY_PER_BIKE = 145_000 / MC_STOCK.total; // 14.5萬 delivery workers (2022) over registered motorcycles (end of 2025)
const CHILD_OF_PASSENGERS = 0.15; // assumption

const SPLIT_NOTE = "年報沒有車身分類，這個切分是假設";
const entry = (value, status, source, note) => ({ value: round4(value), unit: "1", status, ...(source ? { source } : {}), note });

const share = (value, status, source, note) => ({ value: round4(value), unit: "1", status, ...(source ? { source } : {}), note });
const num = x => x.toLocaleString("en");
const pct = (x, d = 1) => `${(x * 100).toFixed(d)}%`;

const PEDESTRIAN_NOTE = "人口占比只是行人暴露的代稱：走路的時間、路口穿越次數與年齡性別並不成比例；";
// Persons who walk, by body type: pregnant women and stroller pushers are taken out of the adult groups they belong to.
const walkingPop = {
  child_young: POP.child_young, child_older: POP.child_older,
  adult_male: POP.adult_male - STROLLERS / 2,
  adult_female: POP.adult_female - PREGNANT - STROLLERS / 2,
  elderly_male: POP.elderly_male, elderly_female: POP.elderly_female,
};
const keep = 1 - WHEELCHAIR;
const pedShare = group => walkingPop[group] / WALKING_BASE * keep;
const pedDerived = (group, label) => share(pedShare(group), "derived", "ris-odrp014-2025-12",
  `${PEDESTRIAN_NOTE}${label}人數 ${num(Math.round(walkingPop[group]))} ÷ 行走人口 ${num(WALKING_BASE)}（戶籍人口 ${num(POP.total)} 扣掉 0 到 2 歲 ${num(POP.age0to2)}）× (1 − 輪椅使用者 ${WHEELCHAIR}) = ${pct(pedShare(group), 2)}；孕婦與推車成人已從成人人數扣掉（推車成人男女各半）；戶籍人口不含外籍人士與短期居留者`);
const mcShare = (fraction, status, source, note) => share(mcRest * fraction, status, source, note);

// --- Buses, heavy and articulated vehicles ---
// bus: registered stock at the end of 2025 (thb-2025-yearbook-table26-bus-truck, Table 26).
const BUS = { total: 29_677, tourist: 13_846 };
// heavy_vehicle: 大貨車 176,540 (the yearbook does not split out tractors) plus about 5,500 garbage trucks (a news figure, registered as
// 特種車). Fire engines and tow trucks have no count, so they get fixed small shares (assumed) and the rest goes to rigid trucks.
const HEAVY = { trucks: 176_540, garbage: 5_500 };
const FIRE_SHARE = 0.005, TOW_SHARE = 0.01;
const garbageShare = HEAVY.garbage / (HEAVY.trucks + HEAVY.garbage);
const rigidShare = 1 - garbageShare - FIRE_SHARE - TOW_SHARE;
const SEMI_SHARE = 0.9;

export const COMPOSITION = {
  car: {
    "car.sedan": entry(nonTaxiCars / total * (1 - SUV_OF_NON_TAXI_CARS) * rest, "assumed", "thb-2025-yearbook-table26",
      `114 年底小客車 ${STOCK.passengerCars.toLocaleString("en")} 輛扣掉計程車 ${STOCK.taxi.toLocaleString("en")} 輛，占小客車加小貨車 ${total.toLocaleString("en")} 輛的 ${(nonTaxiCars / total * 100).toFixed(1)}%，再乘 ${(1 - SUV_OF_NON_TAXI_CARS)} 為轎車、乘 ${rest} 為留給救護車與警車；${SPLIT_NOTE}：2025 年新車銷售中 SUV 超過 60%（nownews-2026-02-suv-share），但保有車隊較舊，取 SUV ${SUV_OF_NON_TAXI_CARS}、轎車 ${1 - SUV_OF_NON_TAXI_CARS}。`),
    "car.suv": entry(nonTaxiCars / total * SUV_OF_NON_TAXI_CARS * rest, "assumed", "thb-2025-yearbook-table26",
      `同 car.sedan 的總數，乘 ${SUV_OF_NON_TAXI_CARS} 為 SUV；${SPLIT_NOTE}（新車銷售 SUV 超過 60% 是流量，見 nownews-2026-02-suv-share）。`),
    "car.taxi": entry(STOCK.taxi / total * rest, "derived", "thb-2025-yearbook-table26",
      `114 年底計程車 ${STOCK.taxi.toLocaleString("en")} 輛 ÷ （小客車 + 小貨車 ${total.toLocaleString("en")} 輛）× ${rest}（留給救護車與警車）。`),
    "car.van": entry(STOCK.lightTrucks / total * VAN_OF_LIGHT_TRUCKS * rest, "assumed", "thb-2025-yearbook-table26",
      `114 年底小貨車 ${STOCK.lightTrucks.toLocaleString("en")} 輛占 ${(STOCK.lightTrucks / total * 100).toFixed(1)}%，乘 ${VAN_OF_LIGHT_TRUCKS} 為廂型車；年報沒有把廂型車另列，也未確認廂型車登記在小客車或小貨車，這個切分是假設。`),
    "car.light_truck": entry(STOCK.lightTrucks / total * (1 - VAN_OF_LIGHT_TRUCKS) * rest, "assumed", "thb-2025-yearbook-table26",
      `小貨車 ${STOCK.lightTrucks.toLocaleString("en")} 輛占 ${(STOCK.lightTrucks / total * 100).toFixed(1)}%，乘 ${1 - VAN_OF_LIGHT_TRUCKS} 為貨車車身；與 car.van 的切分同為假設。`),
    "car.police": entry(EMERGENCY_EACH, "assumed", null,
      "沒有警備車的登記數：年報只給特種車合計 75,416 輛（約 0.9%，含吊車、消防車、救護車等），所以取 0.1% 作為上限內的小值，只讓它在混合車流中偶爾出現。"),
    "car.ambulance": entry(EMERGENCY_EACH, "assumed", null,
      "沒有救護車的登記數：理由同 car.police。"),
  },
  motorcycle: {
    "motorcycle.e_scooter": share(ELECTRIC_SHARE, "derived", "motc-2025-motorcycle-survey-113",
      "113 年底電能機車登記 77.5 萬輛 ÷ 整體登記 1,466 萬輛 = 5.3%（交通部統計處報告自己給的 5.3%，電能含電池交換式與充電式）；本表把 2024 年底的比例套到 2025 年底的庫存，電動車占比逐年上升，所以略偏低；電動機車也含輕型與普通重型，不分車款"),
    "motorcycle.heavy": share(MC_STOCK.heavy / MC_STOCK.total, "derived", "thb-2025-yearbook-table26",
      `114 年底大型重型機車 ${num(MC_STOCK.heavy)} 輛（550 cc 以上 129,057 + 未滿 550 cc 150,646）÷ 機車登記總數 ${num(MC_STOCK.total)} = ${pct(MC_STOCK.heavy / MC_STOCK.total, 2)}；大型重型在統計中是超過 250 cc，所以 250 到 550 cc 的車也在內，代表車款 CBR650R 只代表其中一部分`),
    "motorcycle.underbone": mcShare(UNDERBONE_OF_REST, "assumed", "thb-2025-yearbook-table26",
      `年報只分輕型、普通重型、大型重型，沒有車身型式；其餘 ${pct(mcRest)}（扣掉電動與大型重型）中假設檔車占 ${UNDERBONE_OF_REST}：2025 年掛牌前 20 名全是速克達級車款（tvbs-2026-01-motorcycle-top20），但保有車隊較舊，檔車比例可能較高`),
    "motorcycle.scooter": mcShare(1 - UNDERBONE_OF_REST, "assumed", "thb-2025-yearbook-table26",
      `其餘 ${pct(mcRest)} 扣掉檔車 ${UNDERBONE_OF_REST} 後歸速克達（含輕型 565,545 輛）；切分是假設，見 motorcycle.underbone`),
  },
  bicycle: {
    "bicycle.standard": share(0.85, "assumed", null, "沒有找到自行車保有量或電輔車比例的統計：只知道 YouBike 的 2.0E 在各市約占車隊一成多到近三成（搜尋摘要，沒有打開原報導），私人自行車沒有資料；取電輔 0.15、一般 0.85，是假設"),
    "bicycle.e_bike": share(0.15, "assumed", null, "同 bicycle.standard：電輔車比例沒有統計，取 0.15，是假設"),
  },
  pedestrian: {
    "pedestrian.child_young": pedDerived("child_young", "3 到 8 歲孩童"),
    "pedestrian.child_older": pedDerived("child_older", "9 到 14 歲孩童"),
    "pedestrian.adult_male": pedDerived("adult_male", "15 到 64 歲男性"),
    "pedestrian.adult_female": pedDerived("adult_female", "15 到 64 歲女性"),
    "pedestrian.elderly_male": pedDerived("elderly_male", "65 歲以上男性"),
    "pedestrian.elderly_female": pedDerived("elderly_female", "65 歲以上女性"),
    "pedestrian.pregnant": share(PREGNANT / WALKING_BASE * keep, "derived", "ris-odrp010-births-2025",
      `${PEDESTRIAN_NOTE}2025 年出生登記 2 到 12 月共 98,317 人（1 月沒有資料），× 12 ÷ 11 推算全年 ${num(BIRTHS_2025)} 人；孕期約 9 個月，同一時點懷孕的女性約 ${num(BIRTHS_2025)} × 9 ÷ 12 = ${num(PREGNANT)} 人，÷ 行走人口 ${num(WALKING_BASE)} × (1 − ${WHEELCHAIR}) = ${pct(PREGNANT / WALKING_BASE * keep, 2)}；只算活產，流產與多胞胎沒計`),
    "pedestrian.stroller": share(STROLLERS / WALKING_BASE * keep, "assumed", "ris-odrp014-2025-12",
      `${PEDESTRIAN_NOTE}0 到 2 歲 ${num(POP.age0to2)} 人（戶籍人口），假設其中 ${STROLLER_USE} 在外出時坐嬰兒車、一位成人推一車：${num(STROLLERS)} ÷ ${num(WALKING_BASE)} × (1 − ${WHEELCHAIR}) = ${pct(STROLLERS / WALKING_BASE * keep, 2)}；坐嬰兒車的比例沒有出處`),
    "pedestrian.wheelchair": share(WHEELCHAIR, "assumed", null,
      `${PEDESTRIAN_NOTE}沒有取得身心障礙或輪椅使用者的統計，取行人的 ${WHEELCHAIR}（0.2%）；這只是讓輪椅偶爾出現在混合人流的小值`),
  },
  // Shares of the persons on motorcycles (riders and passengers together).
  "rider@motorcycle": {
    "rider.delivery": share(RIDER_SHARE * DELIVERY_PER_BIKE, "derived", "newtalk-2025-08-delivery-workers",
      `外送員 14.5 萬人（2022 年，勞動部統計的第二手轉述）÷ 機車登記 ${num(MC_STOCK.total)} 輛 = ${pct(DELIVERY_PER_BIKE, 2)}，再乘騎士占車上人數的比例 1 ÷ ${PERSONS_PER_BIKE}；外送員騎得比一般騎士多，路上占比應高於此，且 2022 與 2025 年份不同`),
    "rider.adult_male": share(RIDER_SHARE * (MALE_RIDER * (1 - ELDERLY_RIDER) - DELIVERY_PER_BIKE), "derived", "motc-2025-motorcycle-survey-113",
      `車上人數基準：騎士占 1 ÷ 平均乘載 ${PERSONS_PER_BIKE}（含駕駛，113 年）。騎士男性 52.8% × 未滿 65 歲 86.6% 扣掉外送員 ${pct(DELIVERY_PER_BIKE, 2)}（性別與年齡的聯合分布沒有發布，假設兩者獨立）`),
    "rider.adult_female": share(RIDER_SHARE * (1 - MALE_RIDER) * (1 - ELDERLY_RIDER), "derived", "motc-2025-motorcycle-survey-113",
      `騎士女性 47.2% × 未滿 65 歲 86.6%，再乘騎士占車上人數的 1 ÷ ${PERSONS_PER_BIKE}（假設性別與年齡獨立）`),
    "rider.elderly_male": share(RIDER_SHARE * MALE_RIDER * ELDERLY_RIDER, "derived", "motc-2025-motorcycle-survey-113",
      `騎士男性 52.8% × 65 歲以上 13.4%，再乘 1 ÷ ${PERSONS_PER_BIKE}（假設性別與年齡獨立）`),
    "rider.elderly_female": share(RIDER_SHARE * (1 - MALE_RIDER) * ELDERLY_RIDER, "derived", "motc-2025-motorcycle-survey-113",
      `騎士女性 47.2% × 65 歲以上 13.4%，再乘 1 ÷ ${PERSONS_PER_BIKE}（假設性別與年齡獨立）`),
    "rider.passenger_adult": share((1 - RIDER_SHARE) * (1 - CHILD_OF_PASSENGERS), "assumed", "motc-2025-motorcycle-survey-113",
      `乘客占車上人數 1 − 1 ÷ ${PERSONS_PER_BIKE}（平均乘載含駕駛 ${PERSONS_PER_BIKE}，113 年），乘客中假設兒童占 ${CHILD_OF_PASSENGERS}：乘客的年齡沒有統計`),
    "rider.passenger_child": share((1 - RIDER_SHARE) * CHILD_OF_PASSENGERS, "assumed", "motc-2025-motorcycle-survey-113",
      `同 rider.passenger_adult：兒童占乘客的 ${CHILD_OF_PASSENGERS} 是假設`),
  },
  "rider@bicycle": {
    "rider.cyclist_commuter": share(0.7, "assumed", null, "沒有取得自行車騎士的年齡或用途分布（交通部自行車使用狀況調查沒有找到可下載的報告）；取通勤與日常騎士 0.7，是假設"),
    "rider.cyclist_sport": share(0.1, "assumed", null, "同 rider.cyclist_commuter：運動型公路車騎士 0.1 是假設"),
    "rider.cyclist_child": share(0.12, "assumed", null, "同 rider.cyclist_commuter：兒童騎士 0.12 是假設"),
    "rider.cyclist_elderly": share(0.08, "assumed", null, "同 rider.cyclist_commuter：高齡騎士 0.08 是假設"),
  },
  bus: {
    "bus.coach": share(BUS.tourist / BUS.total, "derived", "thb-2025-yearbook-table26-bus-truck",
      `114 年底營業遊覽車 ${num(BUS.tourist)} 輛 ÷ 大客車 ${num(BUS.total)} 輛 = ${pct(BUS.tourist / BUS.total)}；只有遊覽車一欄是確定的長途車，公路客運（歸在營業大客車的其餘部分）也多是長途車體，所以這個占比偏低`),
    "bus.city": share(1 - BUS.tourist / BUS.total, "derived", "thb-2025-yearbook-table26-bus-truck",
      `大客車 ${num(BUS.total)} 輛扣掉遊覽車 ${num(BUS.tourist)} 輛 = ${num(BUS.total - BUS.tourist)} 輛（${pct(1 - BUS.tourist / BUS.total)}）；剩下的含市區公車、公路客運與自用大客車（自用 1,519 輛），年報沒有拆開，所以這個占比偏高（含非市區車）`),
  },
  heavy_vehicle: {
    "heavy_vehicle.garbage_truck": share(garbageShare, "derived", "nownews-2024-09-garbage-trucks-5500",
      `全國垃圾車約 ${num(HEAVY.garbage)} 輛（2024-09 報導的背景數字，沒有指明發言者）÷（大貨車 ${num(HEAVY.trucks)} 輛 + 垃圾車 ${num(HEAVY.garbage)} 輛）= ${pct(garbageShare, 2)}；垃圾車登記在特種車，所以加進分母；大貨車欄含曳引車，分母偏大，占比偏低`),
    "heavy_vehicle.fire_engine": share(FIRE_SHARE, "assumed", null,
      "沒有取得全國消防車數量（沒有取得可引用的數字）；取 0.5% 作為讓消防車偶爾出現在大型車流中的小值"),
    "heavy_vehicle.tow_truck": share(TOW_SHARE, "assumed", null,
      "沒有取得拖吊車登記數（公路局年報的特種車合計 75,416 輛不分車種，含吊車、消防車、救護車等）；取 1% 作為小值"),
    "heavy_vehicle.rigid_truck": share(rigidShare, "assumed", "thb-2025-yearbook-table26-bus-truck",
      `1 − 垃圾車 ${pct(garbageShare, 2)} − 消防車 ${pct(FIRE_SHARE)} − 拖吊車 ${pct(TOW_SHARE)}；年報的大貨車 ${num(HEAVY.trucks)} 輛含曳引車（統計定義見 stat-gov-tw-registration-definitions），沒有拆開，所以這個占比含曳引車的一部分、偏高；消防車與拖吊車兩項是假設，剩餘占比隨它們而定，所以整筆標 assumed`),
  },
  articulated_vehicle: {
    "articulated_vehicle.semi_trailer": share(SEMI_SHARE, "assumed", null,
      "沒有取得聯結車登記數（年報的大貨車欄含曳引車，沒有拆出半聯結與全聯結）；取半聯結車 0.9：半聯結（曳引車加半拖車）是貨櫃與長途貨運的常見組合，全聯結車較少見，但這是推測，沒有統計"),
    "articulated_vehicle.full_trailer": share(1 - SEMI_SHARE, "assumed", null,
      "同 articulated_vehicle.semi_trailer：全聯結車占 0.1 是假設，沒有統計"),
  },
};

// Persons on the vehicle besides the operator, by host class: the key is the passenger count, the value its share. The
// 113-year survey gives the most common occupancy (driver included) as 1 person 74.0%, 2 persons 25.4%, 3 or more 0.6%;
// its mean of 1.27 persons (PERSONS_PER_BIKE) agrees with these shares (0.74 + 2 x 0.254 + 3 x 0.006 = 1.266).
// Bicycles have no passenger table: the operator rides alone.
export const OCCUPANCY = {
  motorcycle: {
    0: share(0.74, "measured", "motc-2025-motorcycle-survey-113", "最常乘載人數（含駕駛）1 人 74.0%：沒有乘客"),
    1: share(0.254, "measured", "motc-2025-motorcycle-survey-113", "最常乘載人數（含駕駛）2 人 25.4%：1 位乘客"),
    2: share(0.006, "derived", "motc-2025-motorcycle-survey-113", "最常乘載人數 3 人以上 0.6%，這裡當作剛好 3 人（2 位乘客）：調查沒有給 3 人以上的分項，4 人以上很少見"),
  },
};
