# Wreck clearance: constants register

Approval: user, 2026-12-24 (docs/RULES.md section 7: a wrecked vehicle is towed off after a time, the time from published clearance statistics; measurements report accidents apart). The rule is `closed_loop.wreck_clearance`, version `v1`, on by default for imported places only. Code: `native/core/world/behaviour/wreck_clearance.cpp`; values: `research/wreck-clearance.mjs`. None of the values is fitted to any data of this project.

| Id | Constant | Value | Source | Status |
|---|---|---|---|---|
| K-901 | Taiwan, no injury: median | 600 s | S1: A3 accidents are mostly handled within 15 minutes | 假設 (read as a median of 10 min; freeway figure used on city streets) |
| K-902 | Taiwan, injury: median | 1800 s | S1: A2 takes about half an hour | 假設 (read as the median; same transfer) |
| K-903 | Taiwan, person on the ground: median | 1800 s | none; as injury | 假設 |
| K-904 | Taiwan, lorry or bus addition | 1200 s | S1: a large vehicle adds at least 20 minutes | cited (a lower bound), transfer 假設 |
| K-905 | Taiwan, sigma of ln time | 0.6 | none | 假設 |
| K-906 | Elsewhere, no injury: median, sigma | 2820 s, 0.99 | S2 table 29, fitted | derived from cited shares; transfer to cars and Britain 假設 |
| K-907 | Elsewhere, injury: median, sigma | 3240 s, 0.97 | S2 table 29, fitted | as K-906 |
| K-908 | Elsewhere, person on the ground | as K-907 | none | 假設 |
| K-909 | Elsewhere, lorry or bus addition | 0 s | S2 section 1.4.17: vehicle type negligible once severity is known | cited |
| K-910 | The clock starts when the first party comes to rest | - | none (FHWA's roadway clearance time starts at the first awareness of an agency) | 假設 |
| K-911 | Injury is possible when delta-v is 2.8 m/s or more, or a two-wheeler's rider is not computed to have stayed on; a person is down when a walker is hit or a rider falls | - | the core's existing classes (`severity_of_dv`, `CrashBodies`) | 假設 |

The 300 s of `closed_loop.minor_contact_clearance` is unchanged. As built it takes motorcycles whose rider stayed on as well as cars.

## Sources

- S1: 卓明君、賈毓虎、徐福聲、傅強, 應用存活模式探討高速公路交通事故處理時間變異性及偏態性, 運輸學刊 35(1), 2023, pp. 1-27, DOI 10.6383/JCIT.202303_35(1).0001. Only the abstract was read (https://www.airitilibrary.com/Article/Detail/10272275-N202305120004-00001). Data: 12,894 freeway accidents, 2019.
- S2: Hagemann et al., Delay and Environmental Costs of Truck Crashes, FMCSA-RRA-13-043, March 2013, pp. 39-41 and 65 (https://rosap.ntl.bts.gov/view/dot/10074/dot_10074_DS1.pdf). Road closure durations of truck and bus crashes, Pennsylvania 2006-2008. Fit: for the crashes that closed anything, the shares up to 30, 60 and 180 min (damage only 30, 66, 90 %; injury 24, 61, 87 %), ln t = mu + sigma z by least squares.
- For comparison, not used: 高速公路局 press release 113-09-12 (https://www.freeway.gov.tw/Publish.aspx?cnid=195&p=37541): freeway accidents take about 20 minutes on average.
- Not found: a British clearance time by severity (National Highways publishes the share of motorway incidents cleared within an hour only).

## Design figures used to judge a hotspot's place (`studio/js/accident-accounting.js`)

| Figure | Source |
|---|---|
| Lane width at least 3.0 m (major and minor roads), 2.8 m (service roads) | 市區道路及附屬工程設計規範, 內政部, amended 115-04-23, 2.2.1 |
| Junction crossing angle above 60 degrees | same, 4.2.2 |
| Straight ahead lane at least 3.0 m at new junctions (2.25-2.5 m existing) | DMRB CD 123 Rev 0 (August 2019), 7.6 |
| Minor road approach angle at least 70 degrees at new priority junctions | same, 5.4 |
| Red clearance (W+L)/V, L = 6 m and V 50 km/h where unposted (both assumed) | FHWA, Signal Timing on a Shoestring, section IV (https://ops.fhwa.dot.gov/publications/signal_timing/04.htm) |
| Elsewhere (United States included): 3.0 m, 60 degrees | 假設 (AASHTO not opened) |
| A path radius under 4.2 m is an importer fault | the tightest circle a car's body centre follows (`research/junction-pose-invariants.mjs`, donor car) |
| A downstream piece under 10 m may be a junction cut too finely | 假設 (two car lengths) |

Sight distance is not judged: the traffic map holds no obstructions.
