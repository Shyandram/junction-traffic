// Task 12 (G12 F0): TDCS M03A/M05A/M06A/M08A readers. Synthetic CSV strings only, shaped like the manual's examples.
// Every stamp, gantry id and number here is a test fixture, not a model value and not a data date.
import assert from "node:assert/strict";
import test from "node:test";

import {
  M03A_COLUMNS, M05A_COLUMNS, M06A_COLUMNS, M08A_COLUMNS, VEHICLE_TYPE_CODES,
  checkM05aUnits, normalizeTdcsStamp, parseM05a, parseTdcs,
} from "./tdcs-readers.mjs";

const M03A_CSV = "2000-01-02 10:00,01F0001N,N,31,120\n2000-01-02 10:00,01F0001N,N,5,4\n";
const M05A_CSV = "2000-01-02 10:00,01F0001N,01F0002N,31,98,120\n";
const M06A_CSV = "31,2000-01-02 09:58:10,01F0001N,2000-01-02 10:12:40,01F0005N,12.5,Y,"
  + "2000-01-02 09:58:10+01F0001N; 2000-01-02 10:02:30+01F0002N; 2000-01-02 10:12:40+01F0005N\n";
const M08A_CSV = "2000-01-02 10:00,01F0001N,01F0005N,32,17\n";

test("a TDCS read without timestamp_kind is rejected, and live and revised map 10:00 to different intervals", () => {
  for (const [kind, csv] of [["M03A", M03A_CSV], ["M05A", M05A_CSV]]) {
    assert.throws(() => parseTdcs(kind, csv), /TDCS timestamp_kind is required \(live or revised\)/);
    assert.throws(() => parseTdcs(kind, csv, {}), /TDCS timestamp_kind is required \(live or revised\)/);
    assert.throws(() => parseTdcs(kind, csv, { timestamp_kind: "latest" }), /timestamp_kind/);
    const live = parseTdcs(kind, csv, { timestamp_kind: "live" })[0];
    const revised = parseTdcs(kind, csv, { timestamp_kind: "revised" })[0];
    assert.equal(live.TimeStamp, "2000-01-02 10:00");
    assert.deepEqual([live.interval_start, live.interval_end], ["2000-01-02 09:55", "2000-01-02 10:00"]);
    assert.deepEqual([revised.interval_start, revised.interval_end], ["2000-01-02 10:00", "2000-01-02 10:05"]);
  }
  // Day rollover goes through real date arithmetic.
  const midnight = parseTdcs("M03A", "2000-03-01 00:00,01F0001N,N,31,1\n", { timestamp_kind: "live" })[0];
  assert.deepEqual([midnight.interval_start, midnight.interval_end], ["2000-02-29 23:55", "2000-03-01 00:00"]);
  const lastSlot = parseTdcs("M03A", "2000-12-31 23:55,01F0001N,N,31,1\n", { timestamp_kind: "revised" })[0];
  assert.deepEqual([lastSlot.interval_start, lastSlot.interval_end], ["2000-12-31 23:55", "2001-01-01 00:00"]);
});

test("M08A takes 10:00 as 10:00-10:05 and rejects a timestamp_kind", () => {
  const row = parseTdcs("M08A", M08A_CSV)[0];
  assert.deepEqual([row.interval_start, row.interval_end], ["2000-01-02 10:00", "2000-01-02 10:05"]);
  assert.equal(row.release, null);
  for (const release of ["live", "revised"]) {
    const rows = parseTdcs("M08A", M08A_CSV, { release });
    assert.equal(rows[0].release, release);
    assert.deepEqual([rows[0].interval_start, rows[0].interval_end], [row.interval_start, row.interval_end]); // release never shifts time
  }
  assert.throws(() => parseTdcs("M08A", M08A_CSV, { timestamp_kind: "live" }), /M08A has a single timestamp convention/);
  assert.throws(() => parseTdcs("M08A", M08A_CSV, { timestamp_kind: "revised" }), /M08A has a single timestamp convention/);
  assert.throws(() => parseTdcs("M08A", M08A_CSV, { release: "latest" }), /release/);
});

test("each kind parses its documented columns", () => {
  assert.deepEqual(M03A_COLUMNS, ["TimeStamp", "GantryID", "Direction", "VehicleType", "Volume"]);
  assert.deepEqual(M05A_COLUMNS, ["TimeStamp", "GantryFrom", "GantryTo", "VehicleType", "Speed", "Volume"]);
  assert.deepEqual(M06A_COLUMNS, ["VehicleType", "DetectionTimeO", "GantryO", "DetectionTimeD", "GantryD", "TripLength", "TripEnd", "TripInformation"]);
  assert.deepEqual(M08A_COLUMNS, ["TimeStamp", "GantryO", "GantryD", "VehicleType", "Trips"]);
  assert.deepEqual(VEHICLE_TYPE_CODES, { 31: "小客車", 32: "小貨車", 41: "大客車", 42: "大貨車", 5: "聯結車" });

  const [m03, m03b] = parseTdcs("M03A", M03A_CSV, { timestamp_kind: "live" });
  assert.deepEqual([m03.GantryID, m03.Direction, m03.VehicleType, m03.Volume], ["01F0001N", "N", "31", 120]);
  assert.deepEqual([m03b.VehicleType, m03b.Volume], ["5", 4]); // codes stay text; 5 is 聯結車
  const m05 = parseTdcs("M05A", M05A_CSV, { timestamp_kind: "revised" })[0];
  assert.deepEqual([m05.GantryFrom, m05.GantryTo, m05.VehicleType, m05.Speed, m05.Volume], ["01F0001N", "01F0002N", "31", 98, 120]);
  const m06 = parseTdcs("M06A", M06A_CSV)[0];
  assert.deepEqual(
    [m06.VehicleType, m06.DetectionTimeO, m06.GantryO, m06.DetectionTimeD, m06.GantryD, m06.TripLength, m06.TripEnd],
    ["31", "2000-01-02 09:58:10", "01F0001N", "2000-01-02 10:12:40", "01F0005N", 12.5, "Y"]);
  const m08 = parseTdcs("M08A", M08A_CSV)[0];
  assert.deepEqual([m08.GantryO, m08.GantryD, m08.VehicleType, m08.Trips], ["01F0001N", "01F0005N", "32", 17]);

  // CRLF, a byte-order mark and blank lines are tolerated; the reader is strict about everything else.
  assert.equal(parseTdcs("M08A", `﻿${M08A_CSV.trim()}\r\n\r\n`).length, 1);
  assert.throws(() => parseTdcs("M08A", "2000-01-02 10:00,01F0001N,01F0005N,32\n"), /M08A row has 4 columns, expected 5/);
  assert.throws(() => parseTdcs("M08A", "2000-01-02 10:00,01F0001N,01F0005N,32,many\n"), /Trips/);
  assert.throws(() => parseTdcs("M08A", "2000-01-02 10:00,01F0001N,01F0005N,99,17\n"), /VehicleType/);
  assert.throws(() => parseTdcs("M08A", "2000-01-02 10:03,01F0001N,01F0005N,32,17\n"), /5-minute/);
  assert.throws(() => parseTdcs("M08A", "yesterday,01F0001N,01F0005N,32,17\n"), /TimeStamp/);
  assert.throws(() => parseTdcs("M04A", ""), /unknown TDCS kind/);
  assert.deepEqual(parseTdcs("M08A", ""), []);
});

test("M06A trip information parses gantry passages in order", () => {
  const row = parseTdcs("M06A", M06A_CSV, { release: "revised" })[0];
  assert.equal(row.release, "revised");
  assert.deepEqual(row.TripInformation, [
    { time: "2000-01-02 09:58:10", gantry: "01F0001N" },
    { time: "2000-01-02 10:02:30", gantry: "01F0002N" },
    { time: "2000-01-02 10:12:40", gantry: "01F0005N" },
  ]);
  assert.equal(row.TripEnd, "Y");
  assert.equal(parseTdcs("M06A", M06A_CSV.replace(",Y,", ",N,"))[0].TripEnd, "N");
  assert.equal(parseTdcs("M06A", M06A_CSV)[0].release, null);
  assert.throws(() => parseTdcs("M06A", M06A_CSV.replace(",Y,", ",X,")), /TripEnd/);
  assert.throws(() => parseTdcs("M06A", M06A_CSV, { timestamp_kind: "live" }), /M06A has no interval timestamp/);
  assert.throws(() => parseTdcs("M06A", M06A_CSV.replace("+01F0002N", "01F0002N")), /TripInformation/);
  // A trailing separator is not an extra passage.
  assert.equal(parseTdcs("M06A", M06A_CSV.trim() + ";\n")[0].TripInformation.length, 3);
});

test("M05A speed is unverified and the unit check reports ratios only", () => {
  const rows = parseM05a(M05A_CSV, { timestamp_kind: "live" });
  assert.equal(rows[0].speed, 98);
  assert.equal(rows[0].unit, "unverified"); // R18: no automatic threshold, no unit assumed
  assert.equal(parseTdcs("M05A", M05A_CSV, { timestamp_kind: "live" })[0].unit, "unverified");
  assert.throws(() => parseM05a(M05A_CSV), /TDCS timestamp_kind is required/);

  // Distance 2 km, travel time 72 s: 2 / (72/3600) = 100 km/h, so a Speed of 98 gives a ratio of 0.98.
  const m05a = [
    ...rows,
    { TimeStamp: "2000-01-02 10:05", GantryFrom: "01F0001N", GantryTo: "01F0002N", VehicleType: "31", speed: 100, unit: "unverified", Volume: 10 },
    { TimeStamp: "2000-01-02 10:10", GantryFrom: "01F0001N", GantryTo: "01F0002N", VehicleType: "31", speed: 50, unit: "unverified", Volume: 0 },
    { TimeStamp: "2000-01-02 10:15", GantryFrom: "01F0001N", GantryTo: "01F0002N", VehicleType: "32", speed: 90, unit: "unverified", Volume: 5 },
    { TimeStamp: "2000-01-02 10:20", GantryFrom: "01F0001N", GantryTo: "01F0002N", VehicleType: "31", speed: 70, unit: "unverified", Volume: 0 }, // M05A Volume 0, valid M04A partner
    { TimeStamp: "2000-01-02 10:25", GantryFrom: "01F0001N", GantryTo: "01F0002N", VehicleType: "31", speed: 70, unit: "unverified", Volume: 10 }, // M04A partner has Volume 0
  ];
  const m04a = [
    { TimeStamp: "2000-01-02 10:00", GantryFrom: "01F0001N", GantryTo: "01F0002N", VehicleType: "31", TravelTime: 72, Volume: 120 },
    { TimeStamp: "2000-01-02 10:05", GantryFrom: "01F0001N", GantryTo: "01F0002N", VehicleType: "31", TravelTime: 144, Volume: 10 },
    { TimeStamp: "2000-01-02 10:10", GantryFrom: "01F0001N", GantryTo: "01F0002N", VehicleType: "31", TravelTime: null, Volume: 0 },
    { TimeStamp: "2000-01-02 10:20", GantryFrom: "01F0001N", GantryTo: "01F0002N", VehicleType: "31", TravelTime: 72, Volume: 120 },
    { TimeStamp: "2000-01-02 10:25", GantryFrom: "01F0001N", GantryTo: "01F0002N", VehicleType: "31", TravelTime: 72, Volume: 0 },
  ];
  const kinds = { m05a_kind: "live", m04a_kind: "live" };
  const result = checkM05aUnits({ m05a, m04a, gantry_distance_km: 2, ...kinds });
  assert.deepEqual(Object.keys(result).sort(), ["pairs", "ratio_quantiles"]); // it reports; it decides nothing
  assert.equal(result.pairs, 2); // the empty interval and the row with no M04A partner are not paired
  assert.deepEqual(Object.keys(result.ratio_quantiles), ["p05", "p50", "p95"]);
  const ratios = [0.98, 100 / (2 / (144 / 3600))]; // 0.98 and 2 (2 km in 144 s is 50 km/h)
  const [low, high] = [Math.min(...ratios), Math.max(...ratios)];
  const at = (f) => low + (high - low) * f;
  assert.ok(Math.abs(result.ratio_quantiles.p05 - at(0.05)) < 1e-9);
  assert.ok(Math.abs(result.ratio_quantiles.p50 - at(0.5)) < 1e-9);
  assert.ok(Math.abs(result.ratio_quantiles.p95 - at(0.95)) < 1e-9);
  assert.ok(Math.abs(result.ratio_quantiles.p50 - (0.98 + 2) / 2) < 1e-9);

  // A distance map keyed "from>to"; a pair without a distance is not paired; no pairs gives null quantiles.
  const mapped = checkM05aUnits({ m05a, m04a, gantry_distance_km: { "01F0001N>01F0002N": 2 }, ...kinds });
  assert.deepEqual(mapped, result);
  assert.deepEqual(checkM05aUnits({ m05a, m04a, gantry_distance_km: {}, ...kinds }), { pairs: 0, ratio_quantiles: { p05: null, p50: null, p95: null } });
  assert.throws(() => checkM05aUnits({ m05a, m04a, gantry_distance_km: -1, ...kinds }), /gantry_distance_km/);
  assert.throws(() => checkM05aUnits({ m05a, m04a: [...m04a, m04a[0]], gantry_distance_km: 2, ...kinds }), /duplicate/);

  // F2: M04A rows carry no interval, so the caller names the convention of each side and a mismatch throws (it would
  // pair with a one-interval shift).
  assert.throws(() => checkM05aUnits({ m05a, m04a, gantry_distance_km: 2, m05a_kind: "live", m04a_kind: "revised" }), /differ/);
  assert.throws(() => checkM05aUnits({ m05a, m04a, gantry_distance_km: 2, m05a_kind: "revised", m04a_kind: "live" }), /differ/);
  assert.throws(() => checkM05aUnits({ m05a, m04a, gantry_distance_km: 2 }), /m05a_kind and m04a_kind/);
  assert.throws(() => checkM05aUnits({ m05a, m04a, gantry_distance_km: 2, m05a_kind: "live", m04a_kind: "latest" }), /m05a_kind and m04a_kind/);
  assert.equal(checkM05aUnits({ m05a, m04a, gantry_distance_km: 2, m05a_kind: "revised", m04a_kind: "revised" }).pairs, 2);

  // F4: pairing keys on the normalised stamp, so padded and unpadded (and "-" and "/") forms of one stamp pair.
  const parsed = parseM05a("2000/1/2 10:00,01F0001N,01F0002N,31,98,120\n", { timestamp_kind: "live" });
  const unpaddedM04a = [{ TimeStamp: "2000-01-02 10:00", GantryFrom: "01F0001N", GantryTo: "01F0002N", VehicleType: "31", TravelTime: 72, Volume: 120 }];
  for (const stamp of ["2000-01-02 10:00", "2000/1/2 10:00", "2000/01/02 10:00", "2000-1-2 10:00"]) {
    const partnered = checkM05aUnits({ m05a: parsed, m04a: [{ ...unpaddedM04a[0], TimeStamp: stamp }], gantry_distance_km: 2, ...kinds });
    assert.equal(partnered.pairs, 1, stamp);
    assert.ok(Math.abs(partnered.ratio_quantiles.p50 - 0.98) < 1e-9);
  }
  assert.equal(checkM05aUnits({ m05a: parsed, m04a: [{ ...unpaddedM04a[0], TimeStamp: "2000-01-02 10:05" }], gantry_distance_km: 2, ...kinds }).pairs, 0);
});

// F1: the manual's published example rows (TDCS 手冊 v4.1b tables 2, 4, 5 and 7), copied verbatim. They are examples, not data.
// The tables write the stamp as YYYY/M/D HH:mm without padding; the prose writes YYYY-MM-DD HH:mm.
test("the manual's example rows parse, and every stamp is normalised to zero-padded YYYY-MM-DD HH:mm", () => {
  const m03 = parseTdcs("M03A", "2024/4/1 00:00,01F0005N,N,31,27\n", { timestamp_kind: "revised" })[0];
  assert.deepEqual([m03.TimeStamp, m03.interval_start, m03.interval_end, m03.Volume], ["2024-04-01 00:00", "2024-04-01 00:00", "2024-04-01 00:05", 27]);
  const m05 = parseTdcs("M05A", "2024/4/1 00:00,01F0017N,01F0005N,31,88,24\n", { timestamp_kind: "live" })[0];
  assert.deepEqual([m05.TimeStamp, m05.interval_start, m05.interval_end, m05.Speed, m05.Volume], ["2024-04-01 00:00", "2024-03-31 23:55", "2024-04-01 00:00", 88, 24]);
  const m06 = parseTdcs("M06A", "31,2024/4/1 00:37,01F2514N,2024/4/1 00:40,01F2472N,13.4,Y,2024-04-01 00:37:31+01F2514N; 2024-04-01 00:40:06+01F2472N\n")[0];
  assert.deepEqual([m06.DetectionTimeO, m06.DetectionTimeD, m06.TripLength, m06.TripEnd], ["2024-04-01 00:37", "2024-04-01 00:40", 13.4, "Y"]);
  assert.deepEqual(m06.TripInformation, [
    { time: "2024-04-01 00:37:31", gantry: "01F2514N" },
    { time: "2024-04-01 00:40:06", gantry: "01F2472N" },
  ]);
  const m08 = parseTdcs("M08A", "2024/4/1 00:00,01F0005N,01F0005N,31,4\n")[0];
  assert.deepEqual([m08.TimeStamp, m08.interval_start, m08.interval_end, m08.Trips], ["2024-04-01 00:00", "2024-04-01 00:00", "2024-04-01 00:05", 4]);
  // Padded, slash and "T" forms of one stamp normalise to the same text; unpadded seconds are padded too.
  for (const stamp of ["2024-04-01 00:00", "2024/04/01 00:00", "2024/4/1 0:00", "2024-4-1T00:00"]) {
    assert.equal(parseTdcs("M08A", `${stamp},01F0005N,01F0005N,31,4\n`)[0].TimeStamp, "2024-04-01 00:00", stamp);
  }
  assert.equal(parseTdcs("M06A", "31,2024/4/1 0:37:5,01F2514N,2024/4/1 00:40,01F2472N,13.4,Y,2024/4/1 0:37:05+01F2514N\n")[0].DetectionTimeO, "2024-04-01 00:37:05");
  assert.equal(normalizeTdcsStamp("2024/4/1 0:37:5"), "2024-04-01 00:37:05");
  // M6: an unpadded TripInformation time normalises to its zero-padded form.
  assert.deepEqual(parseTdcs("M06A", "31,2024/4/1 0:37,01F2514N,2024/4/1 0:40,01F2472N,13.4,Y,2024/4/1 0:37:31+01F2514N\n")[0].TripInformation, [{ time: "2024-04-01 00:37:31", gantry: "01F2514N" }]);
  // m9: a non-interval stamp keeps its ":00" seconds (only interval stamps drop them)
  assert.equal(parseTdcs("M06A", "31,2024/4/1 0:37:00,01F2514N,2024/4/1 0:40:00,01F2472N,13.4,Y,2024/4/1 0:37:00+01F2514N\n")[0].DetectionTimeO, "2024-04-01 00:37:00");
  assert.equal(parseTdcs("M06A", "31,2024/4/1 0:37:00,01F2514N,2024/4/1 0:40:00,01F2472N,13.4,Y,2024/4/1 0:37:00+01F2514N\n")[0].DetectionTimeD, "2024-04-01 00:40:00");
  assert.equal(parseTdcs("M06A", "31,2024/4/1 0:37:00,01F2514N,2024/4/1 0:40:00,01F2472N,13.4,Y,2024/4/1 0:37:00+01F2514N\n")[0].TripInformation[0].time, "2024-04-01 00:37:00");
  // M7: an interval stamp written with ":00" seconds reads as the same text as one without seconds, so the two pair.
  assert.equal(parseTdcs("M08A", "2024/4/1 0:00:00,01F0005N,01F0005N,31,4\n")[0].TimeStamp, "2024-04-01 00:00");
  assert.equal(parseTdcs("M05A", "2000/1/2 10:00:00,01F0001N,01F0002N,31,98,120\n", { timestamp_kind: "live" })[0].TimeStamp, "2000-01-02 10:00");
  assert.throws(() => parseTdcs("M08A", "2024/4/1 00:00:30,01F0005N,01F0005N,31,4\n"), /nonzero seconds/);
  {
    const kinds = { m05a_kind: "live", m04a_kind: "live" };
    const row04 = { GantryFrom: "01F0001N", GantryTo: "01F0002N", VehicleType: "31", TravelTime: 72, Volume: 120 };
    const withSeconds = parseM05a("2000/1/2 10:00:00,01F0001N,01F0002N,31,98,120\n", { timestamp_kind: "live" });
    const withoutSeconds = parseM05a("2000/1/2 10:00,01F0001N,01F0002N,31,98,120\n", { timestamp_kind: "live" });
    // m7: an M04A stamp off the 5-minute boundary or with nonzero seconds throws instead of silently failing to pair
    assert.throws(() => checkM05aUnits({ m05a: withSeconds, m04a: [{ ...row04, TimeStamp: "2000-01-02 10:03" }], gantry_distance_km: 2, ...kinds }), /5-minute boundary/);
    assert.throws(() => checkM05aUnits({ m05a: withSeconds, m04a: [{ ...row04, TimeStamp: "2000-01-02 10:00:30" }], gantry_distance_km: 2, ...kinds }), /nonzero seconds/);
    for (const [m05a, stamp] of [[withSeconds, "2000-01-02 10:00"], [withoutSeconds, "2000-01-02 10:00:00"], [withSeconds, "2000-01-02 10:00:00"], [withoutSeconds, "2000/1/2 10:00:00"]]) {
      assert.equal(checkM05aUnits({ m05a, m04a: [{ ...row04, TimeStamp: stamp }], gantry_distance_km: 2, ...kinds }).pairs, 1, stamp);
    }
  }
  assert.throws(() => parseTdcs("M08A", "2024/13/1 00:00,01F0005N,01F0005N,31,4\n"), /calendar/);
  assert.throws(() => parseTdcs("M08A", "2024/2/30 00:00,01F0005N,01F0005N,31,4\n"), /calendar/);
});
