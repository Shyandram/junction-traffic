# 高速公路／快速公路情境研究簡報 (Freeway & Interchange Research Brief)

Conventions: [n] = reference list at end. **UNVERIFIED** = single or non-official source. **NOT RETRIEVED** = searched, not found; do not fill from memory.

## 1. 高速公路與平面道路的差異 (How freeways differ)

- **Uninterrupted flow.** There are no signals. Capacity is set by bottlenecks (merges, weaves, lane drops, grades, incidents), not by green time. HCM treats a freeway facility as a chain of basic, merge, diverge, weaving and overlapping-ramp segments.
  - Basic-segment capacity is about 2,400 pc/h/ln at FFS 70–75 mph and falls with FFS. Speed equals FFS up to a breakpoint (1,000 pc/h/ln at 75 mph) and density at capacity is 45 pc/mi/ln [1][2]. These come from secondary sources quoting HCM; check against the HCM itself.
- **HCM 7.1 (Dec 2025) replaced Ch. 13 (weaving) and Ch. 14 (merge/diverge).**
  - NCHRP 1038 found the older methods "consistently overestimate capacity".
  - Weaving density at capacity went from 43 to about 35 pc/mi/ln [3].
  - The 1,500 ft ramp influence area (two right lanes) and overlap when ramps are under 3,000 ft apart are **pre-7.1** values [4].
- **Capacity drop and waves.**
  - Queue-discharge rate after breakdown is 3–18% below pre-breakdown capacity, varies by site, and rises with speed in congestion [5].
  - The Treiber group cites about 20% and documents stop-and-go waves moving upstream at about 15 km/h [6].
  - A model without capacity drop will under-predict queue length.
- **Merging.**
  - Gap acceptance, cooperative yielding (courtesy lane changes and deceleration by the lag vehicle), forced merges, and the mandatory-lane-change distance before exits.
  - Hidas classifies lane changes as free, cooperative or forced, with the follower's tolerated deceleration rising with urgency [7].
  - For work-zone zipper or late merge, MnDOT reports shorter queues (35% in the dynamic late-merge test) but no travel-time effect [8].
- **Ramp metering.**
  - ALINEA is the standard local feedback law on downstream occupancy [9]. It does not bound ramp queues, so it needs queue control or an override; a queue controller outperformed override in microsimulation [10].
  - Off-ramp spillback onto the mainline is the mirror case.
- **Standard models.**
  - Car-following: IDM, Gipps, Krauss (the SUMO default), and W99 (VISSIM's freeway model) [11][12].
  - Lane change: MOBIL uses a politeness factor plus a safety limit b_safe ≈ 4 m/s² (secondary) [13]. SUMO uses LC2013 or the sublane model SL2015 [11].
  - VISSIM controls merges with lane-change distance (default 656 ft, often too late), emergency stop distance, cooperative lane change and safety-distance reduction [14][15].
  - Aimsun microsimulation uses Gipps-based lane changing with cooperation, aggressiveness, cooperation distance and merging distance. Its meso model uses merging and cooperation gaps [16].

## 2. 交流道型式與現象 (Interchange types)

Characteristics below are from [17]; Taiwan examples from zh-Wikipedia [18], not checked against 高公局 drawings.

| Type | Dominant phenomenon to simulate | Taiwan example |
|---|---|---|
| Diamond / split diamond | Ramp-terminal signals, queue spill to mainline | 湖口, 彰化; split: 林口 (國1) |
| SPUI | Single 3-phase signal, long clearance | 幼獅 |
| DDI | Two crossovers, no opposing left turns | none listed |
| TUDI | NOT RETRIEVED | — |
| Parclo A/B | Loops reduce weaving; signals at crossroad | 九如 (A2), 斗南 (A4), 北斗 (AB) |
| Cloverleaf (no C-D) | Loop-to-loop weaving on mainline | 嘉義 (國1) |
| Cloverstack | Loops plus flyovers, little weaving | 汐止系統, 台北, 中港系統, 新化系統 |
| Stack / turbine | No weaving, high-speed multilane ramps | 大甲 (國3) listed as "環狀型" |
| Trumpet | Concentrated loop flow; toll friendly | 三重, 新店, 南港系統 |
| Directional-T / Y | **Left-side** entries and exits from the passing lane | 鶯歌系統, 霧峰系統 |
| Basketweave (轉接道) | Braided ramps, left/right swaps | 泰山轉接道, 五股轉接道 |
| Double-C | Two loops | 北山 |
| Roundabout interchange | Yield-entry capacity | 內湖 |

The left-side movements at the basketweave and Y-type interchanges stress keep-right logic. The SUMO parameters to calibrate there are lcLookaheadLeft (default 2.0) and lcKeepRight [11].

## 3. 台灣規則與資料 (Taiwan rules and data)

- **Governing regulation:** 高速公路及快速公路交通管制規則, latest amendment 2026-01-02 [19]. Key articles:
  - Art. 5: obey posted limits; below 40 km/h in very low visibility.
  - Art. 6: following distance of V/2 m for small vehicles and V−20 m for large vehicles. In tunnels of 4 km or more (Art. 16(4)) it is 50 m / 100 m, and 20 m in slow traffic.
  - Art. 8: large vehicles use the outer lane and may pass briefly in the adjacent lane. The inner lane is for passing. Heavy trucks on long downgrades may not change lanes.
  - Art. 9: no shoulder driving unless signed. No passing on acceleration or deceleration lanes or single-lane ramps.
  - Art. 7 and 18: use the speed-change lanes, and enter only with a safe gap.
  - Art. 11: no cutting into an exit queue.
- **Motorcycles.**
  - Art. 2-1 (in force since 2012-07-01) lets ≥550 cc 大型重型機車 use 國道 only on announced sections and times. On 快速公路 they are allowed unless prohibited. Art. 20 applies small-car rules: no lane sharing, headlights on [19].
  - In practice (2025 press) they can use expressways only, and open 國道 sections are "very limited". A 2025 survey found most respondents opposed full opening, with conditional support for 國6 and 國8 [20].
  - A claim that 國3甲 is open to ≥250 cc is **UNVERIFIED**.
  - All other motorcycles are barred, so mixed traffic enters freeway scenarios mainly at the **at-grade ramp terminals** and on expressways.
- **Shoulder running (開放路肩).** Limit 60 km/h. No re-entry to the mainline within 500 m of the exit. Mainly small vehicles, sometimes buses, in set time windows. Examples: 國3 中寮–燕巢 on Fri–Sun 16–18 h; 國1 后里 northbound from 2026, where peak speed reportedly rose from 30 to 77 km/h [21].
- **Speed limits.**
  - 國道 maximum is mostly 100–110 km/h, with some sections at 90 [22].
  - Per-lane minimum speeds (outer 60, middle 80, inner 90–110) are **UNVERIFIED** (press summary) [22].
  - A 90 km/h limit for trucks on 國道 is **UNVERIFIED**.
  - The 80 km/h limit for trucks of 20 t or more applies to 台61 and seven other expressways (from 2025-04-01), not to 國道 [23].
- **Ramp metering (匝道儀控).**
  - Used to admit ramp flow according to mainline residual capacity [24].
  - Strict metering in the 2021 端午 holiday spilled queues into city streets, and green times were relaxed [25].
  - 高公局 has used ETC origin–destination data to pick which ramps to meter [26].
  - Algorithm details and the number of metered ramps are NOT RETRIEVED.
- **Data sources.**
  - VD 1-minute per-lane speed, volume and occupancy by vehicle type [27].
  - TDCS (ETC) datasets [28][29]:
    - M03A: 5-minute volume by vehicle class.
    - M04A: 5-minute median travel time between gantries (tisvcloud.freeway.gov.tw/history/TDCS/).
    - M06A: per-trip gantry path with times, hourly.
  - Still NOT RETRIEVED: what M05A contains and the vehicle-class code mapping.
  - 運研所 revised the THCS merge and diverge chapters using drone and AI data [30].

## 4. 建議模擬情境 (Recommended freeway scenarios)

| # | Scenario | Tests | Validation data |
|---|---|---|---|
| 1 | Basic 3-lane segment, demand ramp | Fundamental diagram, truck lane rule (Art. 8) | VD 1-min per lane |
| 2 | Isolated on-ramp merge | Gap acceptance, cooperative yielding, breakdown, capacity drop | VD upstream/downstream; exiD [31] |
| 3 | Off-ramp with signalised terminal | Exit-queue spillback onto mainline, Art. 11 queue cutting | VD, ramp queue video |
| 4 | Weaving section (short auxiliary lane) | Weaving capacity (HCM 7.1) | VD, drone |
| 5 | Closely spaced ramps (overlap) | Interacting influence areas | VD |
| 6 | Lane drop / tunnel (Art. 16) | Bottleneck, tunnel headway | VD, M04A |
| 7 | Long upgrade | Truck speed decay (10 hp/t design truck, 15/25 km/h speed-differential rule) [32] | VD by class |
| 8 | Ramp metering (fixed vs ALINEA + queue control) | Mainline gain vs at-grade spillback | VD, 2021 端午 case |
| 9 | Shoulder running | 60 km/h shoulder, 500 m exit rule, re-merge weaving | 后里 before/after [21] |
| 10 | Incident lane blockage | Queue growth and discharge, rubbernecking | VD, M04A |
| 11 | Work-zone early vs zipper merge | Queue length, lane balance | MnDOT [8] |
| 12 | Stop-and-go wave | Wave speed of about 15 km/h, string instability | VD time–space plots |
| 13 | Left-side system interchange (Y / basketweave) | Lane changes from the passing lane | M06A paths, VD |
| 14 | Expressway with heavy motorcycles | Sublane, motorcycle-vehicle interaction | Expressway VD |
| 15 | Corridor peak (several interchanges) | Bottleneck location and duration, travel time | M03A/M04A/M06A |

## 5. 建模嚴謹度 (Rigor requirements)

**5a. Geometry fidelity**
- Taiwan's 公路路線設計規範 (via TKU lecture notes, a secondary source) [32]:
  - Transition (clothoid) length Ls = Vd³ / (47·J·R), with J = 1.1 − Vd/200 (minimum) or 0.7 − Vd/400 (standard), and Ls ≥ the superelevation runoff length.
  - Transition curves may be omitted only if the offset ΔR ≈ L²/24R is 0.1–0.2 m, or Vd ≤ 40 km/h.
  - Vertical curves: Lv = K·ΔG.
  - Tunnel grades below 2–3%.
- AASHTO uses a taper of about 300 ft up to 70 mph. The governing length is the larger of the acceleration length and the gap-acceptance length, with grade factors [33]. A 2023 TRB paper argues the Green Book acceleration lengths are too short [34].
- Still NOT RETRIEVED: the exact Exhibit 10-70 values and the Taiwan ramp tables.
- Why this matters: an acceleration lane that is too short forces merges and creates false bottlenecks, and one that is too long hides breakdown. Without spirals, lateral jerk spikes and lane-keeping on ramps becomes unrealistic. Missing grades remove truck slowdowns. FHWA warns that link-specific capacity fixes for false bottlenecks are not behaviour-based and should be used sparingly [35].

**5b. Calibration and validation**
- **2004 Vol. III** (targets from a 2002 WisDOT draft) [35]:
  - Link flows within 15% for 700–2,700 veh/h, within 100 veh/h below 700, and within 400 veh/h above 2,700, in more than 85% of cases.
  - GEH < 5 in more than 85% of cases, and GEH < 4 on the sum of all link flows.
  - Journey times within 15% (or 1 min) in more than 85% of cases.
  - Visual audit of speed–flow and bottleneck queuing.
- **2019 update (FHWA-HOP-18-036) is different** [36]. It uses four time-variant criteria:
  - 95% of simulated points inside the field 2σ band.
  - 66% inside the 1σ band.
  - Bounded dynamic absolute error.
  - Bounded dynamic systematic error.
- **Calibration order:** capacity first (global, then by link), then route choice, then system performance [35].
- **Replications:** there is no fixed count. N_min is computed iteratively from t, the model's standard deviation and the target error [37]; the FHWA example used 10.
- **Multi-level validation:** link flows, travel times (M04A), queue lengths, bottleneck location and duration, and capacity drop. Calibrate merge, diverge and weave segments separately, because HCM 7.1 shows segment-type bias [3].
- **Failure modes:**
  - Over-tuned W99 CC0–CC2 [14].
  - Lane-change bursts at the end of ramps because the lane-change distance is too short [15].
  - Gridlock from fixed routes (see §8).
  - Teleporting or despawning that hides deadlock (see §7).

**5c. Finer behaviour as complexity grows**
- **Strategic lookahead vs tactical gap choice.**
  - SUMO parameters: lcStrategic, lcCooperative, lcSpeedGain, lcKeepRight, lcAssertive (gap divided by this), lcImpatience and lcTimeToImpatience (SL2015), and minGapLat 0.6 m [11].
  - Known SUMO issue: lcCooperativeSpeed applies to both the merging and the helping vehicle, and lcCooperative = 0 is not equivalent to disabling lane-change mode [12].
  - W99 merge areas typically use a larger CC1 (0.9–1.5 s) and CC2 than basic segments [14].
- **Heterogeneity.**
  - Per-driver parameter distributions. MOBIL politeness has been estimated at 0.53 for right lanes and 0.64 for left lanes (secondary) [13].
  - A separate truck class with its own acceleration-vs-grade curve, and lane restrictions applied as hard rules.

**5d. Motorcycle rider kinematics (for a rider-outcome model)**
- **MAIDS** [38]: 921 cases, Europe 1999–2000, 72% urban, L3 median impact speed 48 km/h. It is not freeway data and not Taiwan scooter data. Table 5.27 gives rider post-crash motion as **marginal frequencies only**; there is no cross-tab by speed or configuration:
  - Vaulted above ride height: 23.9% (8.7% then rolled, 11.9% then slid, 3.3% then hit an object).
  - Slid: 21.1%.
  - Tumbled or rolled: 13.8%.
  - Stayed on the PTW: 10.6%.
  - Stopped within 2 m or at the point of impact: 10.5%.
  - Carried on or landed on the other vehicle: 4.5%.
  - Unknown or other: 12.3%.
- **MAIDS speeds:**
  - 74.8% of PTW impacts were below 50 km/h, and 5.4% were at 100 km/h or more.
  - In 76.2% of collisions with another vehicle, that vehicle's impact speed was 30 km/h or less.
  - The PTW skidded or slid in 43.6% of cases.
- **ISO 13232-2:2005** [39]: seven full-scale configurations, coded as OV contact / MC contact / relative heading. "413" is a code, not a count.
  - 143-9.8/0
  - 114-6.7/13.4
  - 413-6.7/13.4
  - 412-6.7/13.4
  - 414-6.7/13.4
  - 225-0/13.4
  - 413-0/13.4
  - Speed bins of 6.7, 9.8, 13.4 and 20.1 m/s correspond to about 24, 35, 48 and 72 km/h. Annex B gives 200 LA and Hannover configurations with frequencies.
- **GIDAS** (n = 2,499 car–motorcycle collisions): car front 59%, side 25%, rear 16%. It models the probability of "normal projection" [40].
- **Throw distance:**
  - Searle (SAE 831622) gives a minimum projection speed where tan θ = μ; for a flat road, v_min = √(2μgs/(1+μ²)). This form is derived from the general formula in [41], since the primary source is paywalled.
  - Rich's vault model uses a rider drag factor of 0.8 (range 0.5–1.0) and a 45° launch angle for a minimum estimate. Example: a 190 ft throw gives about 41 mph [42].
  - Slide-distance confidence limits come from Wood et al. 2008 [43].
- **Gap:** P(outcome | speed, configuration) is NOT RETRIEVED. It would need MAIDS or GIDAS microdata.

## 6. 巨觀／中觀模型 (Macro and meso models)

- **CTM** [44] is a discrete LWR model that is exact at shocks. It needs only a triangular or trapezoidal fundamental diagram (FD) per cell, which can be fitted from VD 1-minute per-lane data. Daganzo's PATH paper on network CTM covers merge and diverge cells.
- **Node models.** Tampère et al. (2011) define the generic first-order class: supply-constraint interaction rule plus node supply constraints [45]. Use them for the merges and diverges in link-node CTM.
- **METANET** [46] is a second-order model with 500–1,000 m segments. It had the best calibration score in a comparison of CTM, LWR, METANET and other models, and it is standard for ramp-metering and model-predictive-control studies.
- **Mixed traffic.** The porous-flow model (Nair, Mahmassani, Miller-Hooks 2011) treats small vehicles as flowing through "pores", and it has been calibrated for motorcycles [47]. Area-occupancy models are NOT RETRIEVED.
- **Meso.**
  - SUMO MESO uses queue-per-segment headways, runs up to 100× faster than micro, has no explicit lane changes, and outputs at edge level only [48].
  - MATSim's queue model descends from Gawron [49].
  - DynaMIT moves vehicles or packets by macroscopic relations, inside a simulation-based DTA [50].
  - DTA alternates network loading and route choice towards a dynamic user equilibrium (Wardrop's principle extended over time) [51].
- **Hybrid coupling.** MATSim and SUMO show significant differences in capacity and dynamics, so calibrate on travel-time consistency and disaggregate demand at the boundaries [49]. The boundary must carry demand, supply and FD-consistent capacity, or spurious queues form.
- **Recommendation:** start with link-node CTM using a Tampère-class node model, a triangular FD per segment fitted to VD data, and ALINEA hooks. Use micro "islands" only at interchanges. Add METANET later if capacity drop is needed (plain CTM has none).

## 7. Cities: Skylines 作為互動參考 (Cities: Skylines as an interaction reference)

- **CS1.**
  - Network of segments, lanes and nodes [52].
  - Hard cap of 16,384 vehicles; the simulation slows near the cap [53].
  - Despawning hides bottlenecks, and TM:PE adds a toggle for it [54].
  - Vehicles cross medians unless lane arrows or connectors constrain them [52].
  - TM:PE adds Dynamic Lane Selection, Parking AI, per-driver styles, per-lane speed limits, and vehicle restrictions implemented as a pathfinding **penalty** rather than a ban [55][56].
- **CS2.**
  - Route cost combines time, comfort, money and behaviour. Vehicles pick the emptier lane at intersections. Accidents are a per-segment probability [57].
  - No hard agent cap [58].
  - Players report last-moment lane cuts at exits (anecdotal) [59].
- **UX worth transferring:** snapping and curve tools, elevation handles, Node Controller-style per-node offset, slope and crosswalk editing, Move It-style selection, lane-arrow and lane-connector editing, and flow or speed colouring of links [60].
- **Must NOT copy:**
  - Despawning, which breaks vehicle conservation.
  - Soft-penalty lane bans.
  - Random accidents instead of conflict-based ones.
  - Distance-only or lowest-cost lane choice without strategic lookahead.
  - Hard agent caps.
  - Geometry without design-speed checks.

## 8. 大規模效能 (Performance at scale)

- **Published figures:**
  - CityFlow claims more than 20× SUMO in its paper and about 25× on its site, using multithreading [61].
  - LPSim: 2.82 M trips in 6.28 min on one V100; 9.01 M trips in about 21 min on two GPUs [62].
  - MANTA uses IDM plus gap acceptance at 0.5 s steps and ran 3.2 M trips in 4.6 min on a GPU. Its "27,000× SUMO" figure is linearly extrapolated, uses fixed routes that gridlock SUMO, and has a simplified intersection model, so it is **not like-for-like**. SUMO MESO took 29 h on the same case [63].
  - SUMO's core is single-threaded, routing parallelises, and `--threads` gives only about 2–3× on 16 cores (dated). QarSUMO partitions the network and shows small result differences across partition borders [64].
  - QSim's multithreading scales to about 8 threads; the Rust/MPI DSim scales further [65].
  - Vehicle-steps per second for SUMO, VISSIM and Aimsun: NOT RETRIEVED, and none should be inferred.
- **Techniques:**
  - Struct-of-arrays and per-edge memory blocks (MANTA's neighbour lookup) [63].
  - Edge-parallel updates with a fixed update order and seeded per-vehicle RNG are deterministic.
  - Asynchronous partition borders and GPU float reductions can break bitwise reproducibility [64].
  - Meso queues and macro models outside the area of interest trade lane-level accuracy for 10–100× speed [48].
  - Rendering: three.js InstancedMesh draws many identical meshes in one draw call [66]. Stream quantised deltas only for the visible level of detail.

## References
1. https://swash17.github.io/Freeway-Operations-Simulation/04-HCM_BasicFwySeg.html
2. https://open-exam-prep.com/study-guides/ptoe/capacity-analysis-highways/basic-freeway-segments ; https://www.txdot.gov/manuals/des/tsp/chapter-9-segment-analysis--freeways--multi-lane-h/9-3-hcm-based--mesoscopic--analysis.html
3. https://mctrans.ce.ufl.edu/update-of-highway-capacity-manual-merge-diverge-and-weaving-methodologies/
4. https://www.uomustansiriyah.edu.iq/media/lectures/5/5_2025_12_01!02_18_54_AM.pdf
5. https://research.tudelft.nl/files/75552687/2491_08.pdf
6. https://ar5iv.labs.arxiv.org/html/cond-mat/0002177
7. https://www.academia.edu/100333768/Modeling_Integrated_Lane_Changing_Behavior
8. https://www.dot.state.mn.us/trafficeng/workzone/doc/When-latemerge-zipper.pdf ; https://www.itskrs.its.dot.gov/2005-l00041
9. https://trid.trb.org/view/365587 ; https://core.ac.uk/download/478150327.pdf
10. https://infoscience.epfl.ch/record/165887?ln=en
11. https://sumo.dlr.de/docs/Definition_of_Vehicles%2C_Vehicle_Types%2C_and_Routes.html
12. https://www.eclipse.org/lists/sumo-user/msg11429.html
13. https://econpapers.repec.org/RePEc:spr:sprchp:978-3-540-77074-9_19 ; https://arxiv.org/pdf/2204.10807
14. https://dotd.la.gov/media/ggmgprf1/vissim-calibration.pdf ; https://cgi.ptvgroup.com/vision-help/VISSIM_2025_ENG/Content/4_BasisdatenSim/FahrverhaltensparameterFolgeverh_Wied99.htm
15. https://www.txdot.gov/manuals/des/tsp/chapter-13-microsimulation-analysis/13-5-calibration/13-5-3-calibration-parameters-and-best-practices/13-5-3-1-vissim-calibration.html
16. https://www.aimsun.com/technical-notes/side-lane-merging-in-an-aimsun-next-mesoscopic-model/
17. https://en.wikipedia.org/wiki/Interchange_(road)
18. https://zh.wikipedia.org/zh-tw/交流道
19. https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=K0040019
20. https://cars.tvbs.com.tw/tech/240388 ; https://cars.tvbs.com.tw/hot/265367
21. https://news.pts.org.tw/article/465137 ; https://news.ltn.com.tw/topic/開放路肩
22. https://www.techbang.com/posts/41596-or-why-slow-cars-dont-come-state-road-minimum-speed-limit-laws ; https://news.tvbs.com.tw/life/985328
23. https://www.mirrormedia.mg/story/20250401edi033 ; https://www.ctee.com.tw/news/20241224701184-431401
24. https://ts.cpu.edu.tw/var/file/20/1020/attach/48/pta_24201_8480279_46304.pdf
25. https://www.taiwannews.com.tw/zh/news/4222372 ; https://www.kingautos.net/332119
26. https://www.ithome.com.tw/article/98069
27. https://scidm.nchc.org.tw/en/dataset/best_wish37662 ; https://data.gov.tw/dataset/37662
28. https://data.gov.tw/en/datasets/37760
29. https://data.gov.tw/en/datasets/37751 ; https://data.gov.tw/dataset/37752
30. https://www.ithome.com.tw/news/177964
31. https://astro.paperswithcode.com/paper/the-exid-dataset-a-real-world-trajectory ; https://arxiv.org/pdf/1810.05642
32. https://mail.tku.edu.tw/yinghaur/lee/hwy-new/hwy_ch5.pdf ; https://mail.tku.edu.tw/yinghaur/lee/hwy/hwy_ch6.pdf
33. https://www.nap.edu/read/22743/chapter/4
34. https://trid.trb.org/View/800913
35. https://ops.fhwa.dot.gov/trafficanalysistools/tat_vol3/sect5.htm
36. https://www.txdot.gov/manuals/des/tsp/chapter-13-microsimulation-analysis/13-5-calibration/13-5-2-acceptability-criteria/13-5-2-4-fhwa-traffic-analysis-toolbox--volume-iii.html
37. https://ops.fhwa.dot.gov/publications/fhwahop18036/chapter6.htm ; https://ops.fhwa.dot.gov/trafficanalysistools/tat_vol3/sectapp_b.htm
38. https://www.maids-study.eu/pdf/MAIDS2.pdf
39. https://cdn.standards.iteh.ai/samples/37422/a9e3c5fe4b44401cab6f40e8a9431ff8/ISO-13232-2-2005.pdf
40. https://www.tandfonline.com/doi/full/10.1080/15389588.2025.2570829
41. https://arxiv.org/pdf/0803.2402 ; https://saemobilus.sae.org/content/831622/
42. https://tarorigin.com/art/Arich/
43. https://scispace.com/pdf/confidence-limits-for-motorcycle-speed-from-slide-distance-14r4c3exc9.pdf
44. https://econpapers.repec.org/RePEc:eee:transb:v:28:y:1994:i:4:p:269-287 ; https://its.berkeley.edu/publications/cell-transmission-model-network-traffic
45. https://econpapers.repec.org/RePEc:eee:transb:v:45:y:2011:i:1:p:289-309
46. https://arxiv.org/html/2503.17680v1
47. https://econpapers.repec.org/RePEc:eee:transb:v:45:y:2011:i:9:p:1331-1345 ; https://trid.trb.org/View/1330612
48. https://sumo.dlr.de/docs/Simulation/Meso.html
49. https://publikationen.bibliothek.kit.edu/1000181027/159147834
50. https://dspace.mit.edu/handle/1721.1/99219
51. https://ops.fhwa.dot.gov/publications/fhwahop13015/sec1.htm
52. https://github.com/CitiesSkylinesMods/TMPE/wiki/Notes-for-Asset-Creators
53. https://github.com/CitiesSkylinesMods/TMPE/wiki/Vehicles-not-spawning
54. https://github.com/CitiesSkylinesMods/TMPE/wiki/Toggle-Despawn
55. https://github.com/dortega88/TMPE/blob/master/CHANGELOG.md
56. https://github.com/CitiesSkylinesMods/TMPE/wiki/Vehicle-Restrictions
57. https://paradoxinteractive.com/games/cities-skylines-ii/features/traffic-ai
58. https://pcgamer.com/cities-skylines-2-has-no-cap-on-the-number-of-people-it-can-track-and-its-basically-the-matrix
59. https://steamcommunity.com/app/949230/discussions/0/4406291330030559509
60. https://pcgamer.com/perfect-your-cities-skylines-roads-with-the-node-controller-mod
61. https://arxiv.org/abs/1905.05217 ; https://cityflow-project.github.io
62. https://arxiv.org/html/2406.08496v2
63. https://arxiv.org/pdf/2007.03614
64. https://eclipse.org/lists/sumo-user/msg14065.html ; https://arxiv.org/pdf/2010.03289
65. https://mdpi.com/2078-2489/16/2/116
66. https://threejs.org/docs/pages/InstancedMesh.html
