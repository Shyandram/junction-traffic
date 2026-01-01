# G32 survey K2: published reference values and reference models for interaction realism

Date 2026-12-01. Literature and regulation survey, no code read beyond K1, no simulation run, no fitting. All numbers below are quoted from the source named; nothing is filled from memory unless it carries the tag [recalled, unverified].

Evidence tags used on every record:
- Class: REG = regulation text; STD = test standard; PEER = peer-reviewed or institutional report; THESIS/PREPRINT; SEC = secondary claim.
- [primary] = I read the number in the source document itself (or an official mirror of it). [secondary] = I only saw the number quoted in another document or search snippet. [paywalled] = standard whose body is paywalled and whose number I could not see in the standard.

Access notes (so the next reader knows what was not reachable):
- unece.org returned HTTP 403 to every automated fetch (R157e.pdf, R13, wiki). I read UN R157 from the Marklines mirror of the official UNECE document E/ECE/TRANS/505/Rev.3/Add.156/Amend.1 (13 Jan 2022, Supplement 1 to the original version). Later amendments (2022-2023) may have changed Annex 3 text; Olleja et al. (2025) quote the 2023 consolidated text and give the same CCDM numbers, so the numbers below are stable across versions, but section numbers should be re-checked against the current UNECE text.
- SWOV, Virginia library (Goodall), NHTSA nhtsa.gov document pages, PubMed, Euro NCAP CDN, flore.unifi.it refused or bot-blocked the fetch. Values from those appear only as [secondary] via search snippets.
- ISO 4138, ISO 7401, ISO 3888-2:2025, ISO 15622 are paywalled. ISO 3888-1:1999 and ISO 3888-2:2011 sample PDFs from iteh.ai include the full dimension tables and I read them.

Cross-reference to K1 (`k1-code.md`): core cars have no reaction delay, one 4 m/s2 limit for comfort and emergency, an unbounded `safety_brake`, no evasion, and treat a physical ego as a stationary interval. Section 1 to 6 below give the numbers that those behaviours can be tested against.

---

## 1. UN Regulation No. 157 (ALKS): reference "competent and careful human driver" model

Source: UN Regulation No. 157, Uniform provisions concerning the approval of vehicles with regard to Automated Lane Keeping Systems, E/ECE/TRANS/505/Rev.3/Add.156/Amend.1, 13 Jan 2022 (Supplement 1 to the original version, in force 30 Sep 2021). Mirror read: https://www.marklines.com/statics/unece/pdf_202207/R157am1e_0.pdf . Class REG, [primary]. The document says it is "purely a documentation tool; the authentic text is ECE/TRANS/WP.29/2021/17".

Where the model lives: **Annex 3, "Guidance on Traffic disturbance critical scenarios for ALKS"** (not Annex 4 Appendix 3 in this edition; a SUMO paper cites "Annex 4 Appendix 3" for the same model, so numbering differs between editions). Paragraph 5.2.7 says the system must perform "at least to the level at which a competent and careful human driver could minimize the risks. The attentive human driver performance model and related parameters ... from Annex 3 may be taken as guidance." So Annex 3 is guidance, not a pass/fail test by itself; the hard requirements are 5.2.5.x and Annex 5 (tests).

### 1.1 Scenario definitions (Annex 3 para 2.2)
- Cut-in: the other vehicle suddenly merges in front of the ego vehicle.
- Cut-out: the other vehicle suddenly exits the ego lane (reveals a slower or stationary vehicle).
- Deceleration: the other vehicle suddenly decelerates in front of the ego vehicle.
- Annex 3 para 3.1: scenarios are split into preventable and unpreventable; "the threshold for preventable/unpreventable is based on the simulated performance of a skilled and attentive human driver". Para 3.2: "In a low-speed ALKS scenario, the avoidance capability of the driver model is assumed to be only by braking" (no steering). Segments: Perception, Decision, Reaction.
- Annex 3 para 4.2 / Table 2: scenario parameters: Ve0, Vo0, Vf0 (initial speeds); dx0, dy0 (initial distances); Vy (leader lateral velocity); Gx_max (max leader deceleration in G); dG/dt (leader jerk); extra parameters road friction, lane width, curvature, lighting. Section 5 shows data sheets (figures) at and below the maximum ALKS speed (Ve0 = 60 km/h sheet shown).

### 1.2 Driver-model parameters (Annex 3 Table 1 "Performance model factors for vehicles" and paras 3.4.1 to 3.4.3)

| Factor | Value in text | Stated origin |
| --- | --- | --- |
| Risk perception point, lane change (cut-in, cut-out) | deviation of the vehicle centre by more than **0.375 m** from the centre of its driving lane ("lateral wandering distance the vehicle will normally wander within the lane is 0.375 m") | "derived from research by Japan" |
| Risk perception point, deceleration | leader deceleration threshold **5 m/s2** (para 3.4.3) and ratio of leader deceleration to ego following distance | |
| Risk evaluation (perception) time | **0.4 s**, starts when the leader crosses the cut-in/cut-out boundary or exceeds the 5 m/s2 deceleration threshold | "driving simulator data in Japan" |
| Time from end of perception to start of deceleration (braking delay) | **0.75 s** | "common data in Japan" |
| Jerk-up time to full deceleration (friction 1.0) | **0.6 s to 0.774 G** (= 7.59 m/s2, jerk about 12.65 m/s3) | "experiments by NHTSA and Japan" |
| Jerk-up time after full wrap of ego and cut-in vehicle (friction 1.0) | **0.6 s to 0.85 G** (= 8.34 m/s2) | "derived from UN R152 (AEBS)" |
| Collision danger, cut-in | longitudinal **TTC below 2.0 s** ("chosen based on the UN Regulation guidelines on warning signals") | |
| Collision danger, cut-out | **THW below 2.0 s** ("chosen according to other countries' regulations and guidelines") | |
| Perception distance (cut-in) | a = lateral speed x 0.4 s; "Max lateral movement speed is real world data in Japan" (value not given in text) | |

Total decision-to-brake delay in the CCDM: 0.4 + 0.75 = **1.15 s** after the leader leaves the 0.375 m wander zone (Olleja et al. state "reaction time, which is the sum of a risk perception time (0.4 s) and a braking delay (0.75 s)"); braking additionally only starts if longitudinal TTC is below 2 s. Arithmetic note: 0.774 G x 9.80665 = 7.59 m/s2; 0.85 G = 8.34 m/s2. The arXiv 2409.01117 paper reports the CCDM as "braking starts 0.6 s after TTC drops below 2 s; accelerator release 0.4 m/s2, then 7.59 m/s2; jerk 12.65 m/s3" (PEER-preprint, [secondary], its reading of the same Annex 3; it differs from the table above on whether 0.6 s is the ramp or a delay, so treat the 0.6 s as the ramp per the regulation table).

### 1.3 Hard requirements in the body and Annex 5 (the preventable boundary used for approval)
- Para 5.2.5.1: ALKS shall avoid a collision with a leading vehicle that decelerates "up to its full braking performance", unless the lead cut in under the minimum following distance.
- **Para 5.2.5.2 (cut-in), analytic boundary**: ALKS shall avoid a collision with a cutting-in vehicle (a) that keeps its longitudinal speed, lower than the ALKS speed, (b) whose lateral movement "has been visible for a time of at least **0.72 s** before the reference point for TTC_LaneIntrusion is reached", and (c) when TTC_LaneIntrusion **> v_rel / (2 x 6 m/s2) + 0.35 s**. TTC_LaneIntrusion is the TTC at the instant the outer tyre of the intruding vehicle's front wheel nearest the line crosses a line **0.3 m beyond the outside edge of the visible lane marking**. So the regulation's own boundary assumes a follower that reacts after 0.35 s and brakes at 6 m/s2.
- Para 5.2.5.3: unobstructed crossing pedestrian with lateral speed not more than **5 km/h** and anticipated impact point displaced not more than **0.2 m** from the vehicle centreline: ALKS shall avoid the collision up to maximum operational speed.
- Para 5.2.4: stop behind a stationary vehicle, road user or blocked lane up to the system maximum speed.
- Para 5.2.3.3 minimum following distance d_min = v x t_front, t_front from 1.0 s at 7.2 km/h to 1.6 s at 60 km/h (table: 10 km/h 1.1 s; 20 km/h 1.2 s; 30 km/h 1.3 s; 40 km/h 1.4 s; 50 km/h 1.5 s; 60 km/h 1.6 s; never below 2 m).
- Para 2.6 "Imminent collision risk": a collision that cannot be avoided by a braking demand below **5 m/s2**. Para 5.3.1.1: a deceleration demand above **5.0 m/s2** is an emergency manoeuvre. Minimum risk manoeuvre aims at a deceleration demand not greater than **4.0 m/s2** (para 5.5.x).
- Annex 5 (tests): 4.1.2 lead vehicle swerving in lane and a vehicle driving close beside in the adjacent lane; 4.2 stationary targets (car, PTW, pedestrian), partially in lane; 4.3.2(f) lead vehicle deceleration of at least **6 m/s2** mean fully developed deceleration until standstill; 4.4 cut-in at different TTC, distance, relative velocity, constant/accelerating/decelerating cutter, different lateral velocities and accelerations, passenger car and PTW cutters; 4.5 stationary obstacle revealed after the lead vehicle's evasive lane change (cut-out).

### 1.4 Fuzzy Safety Model (FSM), the second reference model
Only described by third parties here (the annex text was not reachable): proportional braking, PFS and CFS metrics in 0..1; with CFS = 0 deceleration rises linearly with PFS from 0 to the comfortable 4 m/s2; with CFS > 0 it can reach 6 m/s2; jerk 12.65 m/s3 (Olleja et al. 2025, section 2.2.2, quoting UNECE 2023 p. 56 and Mattas et al. 2022). [secondary].

### 1.5 Independent validation of the models against human data (use as a sanity band, not a target)
Olleja, Markkula, Bärgman (2025) "Validation of human benchmark models for Automated Driving System approval: How competent and careful are they really?", Accident Analysis & Prevention; preprint https://arxiv.org/abs/2406.09493 (PDF read). 38 SHRP2 cut-in near-crashes, counterfactual simulation, PEER [primary for the numbers below]:
- CCDM did not react in 4 of 38 events (TTC stayed above 2 s); in the other 34 it reacted later than the human in 27 (79%), median difference **+0.5 s**, and crashed in 3 events (9%); worst-case no-reaction baseline produced 24 crashes of 38.
- FSM reacted earlier than the human in 28 of 38 (74%), median **-0.7 s**, no crashes.
- Lateral distance of the cut-in vehicle to the lane line at brake onset (LDBO): human median **-0.23 m** (63% braked while the POV was still fully in its own lane); CCDM median **+0.24 m**, reacted while the POV was still in its lane in 35%; FSM median **-0.30 m**, 71% before the POV crossed.
- Authors' conclusion: the CCDM is "neither competent nor careful" enough and the FSM is overly careful, because the CCDM keys only on lateral position with fixed delays and has no lateral-urgency term.
JAMA: the CCDM originates from JAMA (2022); its rationale document was not found in this survey (not retrievable with the search tool). arXiv 2409.01117 (Sec. IV-D) additionally notes R157 cut-in uses a 3.5 m lane-change width and that the pass/fail criteria are no collision, TTC > 1 s when lateral offset is within the ego width, and BTN < 0.8 [secondary].

Use for G32: matrix cells "旁車/前車 offset or cut-in x 自車/周圍車 reaction", "前車急煞 x 後車 reaction", "前車 cut-out (stationary revealed) x 後車 reaction". Layer 2 can implement the CCDM as the explicit reference follower: perception trigger at 0.375 m wander, +0.4 s +0.75 s delay, 0.6 s ramp to 7.59 m/s2, TTC < 2 s gate, and then compare the core follower's outcome (collision yes/no, brake onset time, peak decel) with it on the same scenario grid (Table 2 parameters). The 5.2.5.2 analytic boundary (0.72 s visibility, 0.35 s, 6 m/s2, 0.3 m beyond the line) is a ready closed-form check of when a follower must avoid a cut-in. K1 finding (a) (any overlap above 1e-8 m = full block, no graded reaction) can be tested directly against the 0.375 m perception point and the LDBO medians in 1.5. The 0.375 m figure and the 0.3 m-beyond-line figure also define the lateral offset magnitudes that must not trigger a hard reaction (wander) versus must (intrusion).

---

## 2. Driver brake reaction time (BRT) distributions

### 2.1 Canonical expectancy-based point values: Green (2000)
Green, M. (2000) "How long does it take to stop? Methodological analysis of driver perception-brake times", Transportation Human Factors 2(3):195-216, doi 10.1207/STHF0203_1 . PEER, [secondary]: abstract and Markkula et al. (2016, section 1) quote: about **0.70 to 0.75 s** when time and place of the signal are known (fully anticipated), **about 1.25 s** for unexpected but common signals (brake lights of a lead car), **about 1.5 s** for surprise events (object or vehicle entering the path). Form: point values per expectancy class, no distribution. Conditions: mostly closed-course and simulator studies, the 1.5 s class from surprise on-road tasks. The review itself was not opened.

### 2.2 Spread values quoted in the literature
- Lerner (1993): on-road, barrels rolled unexpectedly towards drivers: mean brake reaction time **1.5 s**, SD **0.4 s** [secondary, quoted in a Virginia Tech thesis methodology chapter, https://vtechworks.lib.vt.edu/bitstreams/55624e27-3633-4bc2-9003-9a1b852069a3/download ; that chapter also notes reaction times "display a lognormal distribution"].
- Sivak, Olson, Farmer (1982): unexpected brake lights, mean **1.21 s** [secondary, same source].
- Johansson and Rumar (1971) "Drivers' brake reaction times", Human Factors 13(1):23-27: 321 drivers, an anticipated braking event on the road, a repeated small group, and a surprise condition used for a correction ratio; the 2.5 s "perception-reaction time for 90% of drivers" used in road design is traced to it [secondary]. I could not verify any median or percentile from the original and the figure 0.66 s often attached to it is **not verified**.
- Summala (2000) criticised canonical values: for highly unexpected events reaction time can drop to about **1 s or lower** when the event is urgent (as quoted by Markkula et al. 2016) [secondary].
- General note from collision-warning literature: reaction time distributions are right-skewed and approximately lognormal (arXiv 1405.6161, 1408.4111, both [secondary], not the primary human-factors studies).

### 2.3 Kinematics-dependent model with fitted distributions: Markkula et al. (2016) [primary]
Markkula, G., Engström, J., Lodin, J., Bärgman, J., Victor, T. (2016) "A farewell to brake reaction times? Kinematics-dependent brake response in naturalistic rear-end emergencies", Accident Analysis & Prevention 95:209-226. Accepted version read: https://eprints.whiterose.ac.uk/102162/ . Data: SHRP2-like naturalistic crashes and near-crashes (323 extracted events; 116 crashes + 241 near-crashes were reported in the abstract), lead-vehicle braking and stopped-lead rear-end emergencies, cars and trucks/buses. PEER.
- Brake onset does not follow a single BRT distribution. It follows visual looming: t0.2 is the first time inverse tau (looming) reaches 0.2 s-1 (about 0.02 rad/s). For events where the driver looked back to the road late (eyes-off-threat, 142 events), brake onset came within 1 s after t0.2 in 141 cases (99%), mean **0.42 s** after t0.2. For eyes-on-threat events (122), 66% within 1 s after t0.2, 16% before t0.2, 18% later than 1 s.
- Normalised onset alpha_B = (t_B - t0.2) / (t_C - t0.2), t_C = collision time of a non-braking driver. Eyes-on-threat: normal distribution; eyes-off-threat: log-normal; fitted by maximum likelihood (Appendix B.2). The numeric mu and sigma are only in Figure 10 (graphic) and could not be read from the text extraction, so they are [not extracted]. Predicted fraction of non-braking (alpha_B > 1) in car eyes-off events 0.024 (observed 6/115 = 0.052).
- Deceleration ramp: jerk j_B = k_B x tau_B^-1 with k_B log-normal (mirrored to negative); the paper suggests a ceiling **j_B <= 8 m/s3** for very critical events (Appendix B.3). Maximum deceleration a1 fitted as a normal distribution on crash events only; example observed values include one car crash with a1 = -5.40 m/s2 and one car near-crash with a1 = -7.36 m/s2 (Figure 9 note); the fitted mean and SD are in Figure 10 only [not extracted].
- Simulator BRTs for the same lead-braking scenario vary from 1 to 3 s only with scenario urgency (Appendix C, Table C1: 1.11, 1.82, 2.17, 3.10 s for time headways 1.3 to 2.5 s and lead decel 0.35 to 0.6 g).
- Interpretation by the authors: "BRT values observed under surprise emergency conditions mainly measure how quickly the critical traffic scenario develops", i.e. a fixed 1.5 s is a poor model for urgent events.

### 2.4 Test and certification assumptions
- UN R157 Annex 3: 0.4 s + 0.75 s = 1.15 s for the cut-in reference driver (section 1). 5.2.5.2 uses an effective 0.35 s at 6 m/s2.
- Road design: AASHTO Green Book SSD uses **2.5 s** brake reaction time with a 3.4 m/s2 deceleration (section 3) [secondary, FHWA and TRB pages from search results].
- Euro NCAP/NHTSA AEB protocol driver assumptions: the Euro NCAP CDN returned HTTP 404/XML to automated fetch; not verified.

Use for G32: matrix cells "前車急煞 x 後車", "障礙物突現 x 自車/後車", "cut-in x 後車", "事故現場出現 x 後車". The expectancy classes (0.7 to 0.75 s, 1.25 s, 1.5 s) give the three delay bands that a per-vehicle reaction-time distribution (G27 D54) must sit inside for each event class. Markkula's looming trigger (inverse tau 0.2 s-1 plus about 0.4 s) is a second, urgency-dependent form: a candidate check is that the simulated brake-onset delay shrinks as the event becomes more urgent rather than staying fixed, and that the time from first looming to brake onset is mostly under 1 s. Ceiling 8 m/s3 is a jerk bound for the brake-onset ramp. K1 finding (b) (no reaction delay) is exactly what this section disputes.

---

## 3. Deceleration in normal, firm and emergency braking; jerk; peak by class and surface

### 3.1 Passenger cars
- UN Regulation No. 13 (Rev. 5, incl. 09 series Suppl. 5, in force 27 Dec 2000), Annex 4 para 2.1.1 "Type-0 test, engine disconnected": category M1 (80 km/h): **s <= 0.1 v + v2/150** and **mean fully developed deceleration d_m >= 5.8 m/s2**; categories M2, M3, N (60 km/h or 80 km/h per class): s <= 0.15 v + v2/130 and d_m >= **5.0 m/s2**. Engine connected: M1 d_m >= 5.0, others 4.0 m/s2. Secondary braking (Annex 4 para 2.2.x lines of the text): M1 **2.9 m/s2**, M2/M3 **2.5 m/s2**, N **2.2 m/s2**. d_m definition: distance-averaged deceleration between 0.8 v0 and 0.1 v0, d_m = (vb2 - ve2)/(25.92 (se - sb)) in km/h and m. Class REG, [primary] (UN document https://documents.un.org/doc/undoc/gen/g04/238/76/pdf/g0423876.pdf, E/ECE/324 Rev.1/Add.12/Rev.5). That edition applies to passenger cars M1 in an older form; current M1 braking is in UN R13-H (0.1 v + 0.0060 v2, equivalent to about 6.43 m/s2 by arithmetic), which I could not fetch: the 6.43 figure is [derived, unverified].
- UN R157: ALKS deceleration demand above 5.0 m/s2 = emergency manoeuvre; imminent collision risk = cannot be avoided with less than 5 m/s2; CCDM full braking 7.59 m/s2 (0.774 G) and 8.34 m/s2 (0.85 G, after full wrap); FSM comfort 4 m/s2 and 6 m/s2 (section 1).
- AASHTO Green Book (2001 onwards): design deceleration **3.4 m/s2** (11.2 ft/s2) "for all drivers on dry roadways" [secondary, FHWA and TRB pages: https://www.fhwa.dot.gov/publications/research/safety/17098/004.cfm and https://www.trb.org/Main/Blurbs/183155.aspx]. NCHRP Report 1081 (2024) reviewed it; value not extracted. About 0.35 g; emergency stops at 0.7 g or better are quoted without a primary source [secondary].
- Markkula et al. 2016: observed crash-event maximum decelerations such as 5.40 and 7.36 m/s2 and a jerk ceiling of 8 m/s3 (section 2.3).
- ISO 15622 (ACC) and ISO 22179 (FSRA) specify ACC deceleration and jerk limits (commonly quoted about 3.5 m/s2 above 20 m/s, 5 m/s2 at low speed, and a jerk limit around 2.5 m/s3 for ACC control). [paywalled] I could only see the standard's scope; the numbers are [recalled, unverified] and must not be used as targets.

### 3.2 Heavy vehicles
- UN R13: M3 and N3 (60 km/h) Type-0: s <= 0.15 v + v2/130, d_m >= **5.0 m/s2** (same line as M2/N); the table groups M2, M3, N1 to N3 with M3 and N3 using "Type 0-I-II". Parking-tests and trailer cases in the same annex give d_m 3.3 to 3.75 m/s2 for the failure of the service system on some configurations (lines for M3: 0.15 v + 1.33 v2/130, d_m = 3.75 m/s2; N3: 0.15 v + 1.33 v2/115, d_m = 3.3 m/s2 in the secondary or reduced-performance case). [primary for text read; table columns in the PDF were garbled, so the M2/M3/N1/N2/N3 column assignment should be checked against the original].

### 3.3 Motorcycles: UN Regulation No. 78 (L1 to L5), Annex 3 [primary]
Source: https://www.mlit.go.jp/jidosha/un/UN_R078.pdf (MLIT bilingual copy of UN R78, 03 series). REG.
- Para 3.3, dry stop with a single brake control: front only L3 **S <= 0.1 V + 0.0087 V2, MFDD >= 4.4 m/s2**; rear only L3 S <= 0.1 V + 0.0133 V2, MFDD >= 2.9 m/s2; L1 3.4/2.7 m/s2 (front/rear), L2 2.7/2.7, L4 3.6/3.6.
- CBS or split system, laden and lightly loaded: **L3 S <= 0.1 V + 0.0076 V2, MFDD >= 5.1 m/s2**; L4 5.4; L5 5.0; L1 and L2 4.4. Secondary system: all categories S <= 0.1 V + 0.0154 V2, > 2.5 m/s2.
- Para 4.3 dry stop, all service controls, L3/L4/L5 at 100 km/h or 0.9 Vmax: **S <= 0.0060 V2**; para 5.3 high speed: S <= 0.1 V + 0.0067 V2 or MFDD >= 5.8 m/s2.
- ABS-equipped (para 9): dry high-friction surface **S <= 0.0063 V2 or MFDD >= 6.17 m/s2**, no wheel lock; low-friction surface **S <= 0.0056 V2 / P or MFDD >= 6.87 x P** (P = peak braking coefficient of the surface), no wheel lock and stay in the lane.
- Section 3.3 test-set thresholds also give 3.0 to 3.5 m/s2 constant-deceleration lever setting for L3/L4 and 1.5 to 2.0 for L1/L2 as control-force conditions (para 2 test conditions at lines 734 to 737) [primary].

### 3.4 Surface and friction
- UN R78 9.4.2 gives the only surface-scaling formula verified here: achievable MFDD with ABS scales as 6.87 x P (P in the range of the peak braking coefficient of the wet or low-friction test surface); that is, peak decel ~ 0.70 P g. Friction values for dry, wet, snow and ice surfaces were not found in this survey (search result did not contain them); there is no verified primary number for them here.
- UN R157 Annex 3 para 4.2 lists road friction coefficient and road condition (dry, wet, icy, snow, new, worn) as scenario parameters and states the Table 1 numbers hold for friction 1.0.

Use for G32: matrix cells "急煞 x 後車/對向車", "機車 x 急煞", "碰撞/失控 x 後車" decel limits. Layer 2 checks: (a) no vehicle may exceed a class-appropriate peak decel envelope (car about 7.6 to 8.3 m/s2 at friction 1.0 per R157 Table 1, 5.8 m/s2 service-brake legal minimum in R13 Type-0, motorcycle 4.4 to 5.1 m/s2 legal minimum and about 6 m/s2 with ABS, heavy vehicle 5.0 m/s2 legal minimum), scaled by friction as 0.7 x P g for the ABS case; K1 recorded `safety_brake` stops at 25.5 to 36.5 m/s2, far outside this envelope; (b) comfort versus emergency need two separate levels (R157: 4.0 m/s2 comfortable MRM and FSM comfort, above 5.0 m/s2 emergency; AASHTO 3.4 m/s2 design); K1 finding (b) shows both are 4 m/s2 today; (c) jerk: R157 about 12.65 m/s3 ramp to full deceleration, Markkula 8 m/s3 ceiling for naturalistic emergencies.

---

## 4. Evasive manoeuvres: steer vs brake, lateral acceleration, response to adjacent-lane intrusion

### 4.1 Steer vs brake choice
- SWOV literature review of obstacle-avoidance manoeuvres (braking versus steering): drivers are more likely to brake than to steer, while the optimal manoeuvre is more frequently steering alone or steering plus braking (Adams 1994 is the cited origin) [secondary; https://swov.nl/en/publicatie/review-literature-obstacle-avoidance-maneuvers-braking-versus-steering, page itself not fetchable; the same statement is reproduced in Yang et al. 2016 below, which I read].
- Guo, Xie, Keyvan-Ekbatani (arXiv 2209.15133), citing McGehee 1999, Najm 2013, Horiuchi 2001, Schmidt 2006: braking is the most common avoidance response in naturalistic and simulator data; steering plus braking may reduce collision probability further [secondary]. A drift-diffusion study (arXiv 2503.12637) reports braking versus steering roughly evenly split for a sudden lead lane change with a stationary obstacle ahead [secondary]. Lechner and Malaterre (1991) simulator: the steer-or-brake choice depended on TTC [secondary, via arXiv 2505.14842].
- R157 Annex 3 para 3.2 assumes the reference driver avoids only by braking (low-speed ALKS case); this is a modelling assumption, not a human fact.

### 4.2 Lateral acceleration and trajectory in a real evasive manoeuvre
Yang, D., Jonasson, M., Halleröd, T., et al. (2016) "Evaluation of an Evasive Manoeuvre Assistance System at Imminent Side Collisions", AVEC 2016, Chalmers/Volvo; https://research.chalmers.se/publication/522660 (PDF read). PEER, [primary]. Test track, 27 subjects (13 per group with and without assistance), Volvo S60 on cruise control at **80 km/h**, a box tips into the lane triggering a half-overlapping side collision at **TTC = 1 s**, 3.25 m lane. For drivers without assistance (n=13): peak lateral acceleration **3.35 m/s2** (SD 1.95), peak yaw rate **9.61 deg/s** (SD 6.60), max front slip angle 0.79 deg and rear 0.82 deg, lateral clearance past the obstacle (Y_box) mean 0.22 m (SD 0.22) versus 0.56 m with assistance, and many unassisted drivers hit the box. So ordinary drivers at 1 s TTC use only about 0.3 g and stay in the linear tyre range; they under-use vehicle capability. This table is the only measured evasive-steering distribution I could verify.
- Capability reference, not behaviour: FMVSS 126 sine-with-dwell reaches 0.7 Hz steering at 80 km/h and the vehicle must displace laterally 1.83 m within 1.07 s (section 8.4), which implies a vehicle-capability level of the order of 0.5 to 0.7 g.
- ISO 3888-2 obstacle avoidance track requires about 1 m lateral offset within 11 m after 12 m entry (section 8.2).

### 4.3 Drivers' response to a neighbour drifting or intruding laterally
- R157 Annex 3: the reference driver does nothing until the neighbour's centre is more than 0.375 m off its lane centre; then 0.4 s + 0.75 s before braking (section 1). R157 para 5.2.5.2: assumes the lateral movement is visible 0.72 s before the lane-intrusion reference point.
- Observed human behaviour (Olleja 2025, section 1.5): 63% of drivers react while the cutter is still fully in its own lane; median at +0.23 m clear of the lane line; there is no evidence of a TTC gate at 2 s in humans.
- Lateral clearance and avoidance (lateral TTC, or lateral distance to a drifting neighbour) thresholds: no peer-reviewed numeric thresholds were verified in this survey (searched, none found with a primary source). [gap]

Use for G32: matrix cells "旁車/自車 offset 偏入鄰道 x 鄰道車", "障礙突現 x 自車閃避", "前車 cut-out 揭露停車 x 後車". Layer 2: (a) steer-versus-brake split (brake dominant, steer plus brake optimal) as the expected reaction-type mix; (b) peak lateral acceleration of an unassisted driver at TTC 1 s and 80 km/h near 3.35 m/s2 (SD 1.95) as a distribution to compare scripted evasions with; (c) the R157 and Olleja numbers give the lateral trigger distance (0.375 m wander; +0.23 m human median) that K1 finding (c) (binary 1e-8 m overlap) does not model. Layer 1: peak lateral acceleration of evasive steer is of the order 0.3 g for ordinary drivers, which any two-axle model must reproduce comfortably in its linear range.

---

## 5. Follower response to a cut-in (vs THW/TTC, recovery of headway)

- Olleja et al. (2025), SHRP2: see 1.5; human brake onset typically precedes lane crossing; CCDM and FSM bracket it (-0.7 s, +0.5 s median offsets). This is the strongest primary-quality cut-in dataset I found; the human decel levels are in the paper's figures (not extracted).
- Sultan, Brackstone, Waterson, Boer (SWOV record "Modeling dynamic cut situation") [secondary, page bot-blocked, snippet only]: the follower's early response over roughly the first **5 to 10 s** after a cut-in can be modelled as a constant rate of speed decrease; the best models use variables available at cut-in (relative speed, TTC) rather than desired headway; criticality ranged from moderate (TTC about 10 s, time gap about 0.35 s) to non-critical (cutter faster than follower).
- Southampton thesis record eprints.soton.ac.uk/74681 [secondary]: radar measurements of how fast drivers restore their original headway after a cut-in; numbers not extracted.
- SAE 2019-01-0124 "Naturalistic Driving Behavior Analysis under Typical Normal Cut-In Scenarios" [secondary snippet]: under less critical cut-ins some drivers brake and others do not; time headway shows a roughly linear relation to relative velocity.
- UDRIVE (Varotto et al. 2021, TU Delft) [secondary snippet]: maximum deceleration is higher when approaching a slower leader at high speed and short headway.
- arXiv 2409.01117 (R157 scenario parameterisation using real-world data) [secondary]: initial THW 2 s down to 0.2 s in 0.2 s steps; leading-vehicle deceleration data filtered above 2 m/s2.
- highD, NGSIM and other trajectory datasets are literature-only here, and none of their numbers were extracted (user rule).
- R157 para 5.2.3.3: after a cut-in below the minimum time gap the ALKS shall "readjust the minimum following distance at the next available opportunity without any harsh braking", with t_front 1.0 to 1.6 s in the 7.2 to 60 km/h range. This is a regulatory expectation of recovery behaviour, not a human distribution.

Use for G32: matrix cells "旁車 cut-in x 目標車道後車" (a cell K1 found to be a static-wall model with up to 3.5 m/s2 changer decel). Layer 2: expected follower behaviour is early-onset moderate braking (human brake onset before lane crossing), speed reduction as an approximately constant rate over 5 to 10 s, then headway restoration, not an instantaneous stop at the first overlap. The numeric distribution of follower peak decel versus THW/TTC at cut-in was **not found with a verifiable primary source**; to be taken from a held-out NDS-type dataset only after the data-use rules (user: NGSIM US-101 external check only).

---

## 6. Secondary crashes, response to crashes ahead, rubbernecking, deceleration waves

- Goodall (Univ. of Virginia, TRB 2017/2020 preprint, "Probability of Secondary Crash Occurrence on Freeways with the Use of Private-Sector Speed Data", https://libraopen.lib.virginia.edu/public_view/r207tp46r ; page bot-blocked, snippet only) [secondary]: 9.2% of all crashes were secondary to another incident and 6.2% of those were tertiary; in high-volume conditions the probability of a secondary crash rises by about **1 percentage point per additional 2 to 3 min** the primary incident stays on scene; secondary crash defined as within 0.5 mile and within the primary incident duration.
- Motagi et al. (PLOS ONE, 2023, point-process model of secondary crashes on I-4) [secondary]: secondary crashes account for up to 15.09% of incidents depending on the city; one I-4 case 12% of crashes in non-recurrent congestion. Typical definition windows in the literature: 0.25 to 2 h after, 1 to 3 km upstream [secondary summary, not a primary definition].
- Knoop, Hoogendoorn, van Zuylen (2008) "Capacity Reduction at Incidents: Empirical Data Collected from a Helicopter", Transportation Research Record 2071:19-25 [secondary, abstract in search result]: the capacity of the remaining lanes is about **50% lower** than the free-flow capacity of the same number of lanes; and the capacity of the **opposite carriageway** is about halved by rubbernecking, solely due to behaviour change. A related figure of about 65% is quoted second-hand and not verified. Knoop, Hoogendoorn, Adams EJTIR 2009 used 90 incidents for capacity-reduction estimation [secondary].
- Deceleration (stop-and-go) waves: empirical downstream-front velocity of a wide moving jam about **-14.5 to -17 km/h** (Kerner's analyses of M42, I5-North, A5, e.g. -15 km/h on I5-North 20 Feb 2009; arXiv 1012.5160, physics/0510167), and stop-and-go waves propagate upstream at "15 to 20 km/h" in other sources; the constant wave speed is described as a self-organised quantity models should reproduce (arXiv cond-mat/0002177) [secondary summaries of primary traffic-flow data].
- Pile-up mechanisms (fog, low visibility, tailgating) and numerical shares per crash type: none verified; searched, not found with a primary source. [gap]
- R157 para 5.1.1: when involved in a detectable collision the ALKS shall be brought to a standstill; Annex 5 4.5 tests a stationary obstacle revealed after the lead vehicle's evasive lane change (the knock-on scenario). [primary]

Use for G32: Layer 3 matrix cells "事故現場 x 後方來車減速觀望/二次碰撞", "對向車 x 圍觀". Checks: (a) rubbernecking on the opposite carriageway should cut its capacity to about one half (about 50% reduction) when an incident is visible, so a simulator that shows no slowdown there contradicts the data; (b) secondary-crash probability should rise monotonically with incident clearance duration, on the order of 1 percentage point per 2 to 3 min in high volume, and the share of secondary crashes among all crashes should be below about 10 to 15% on freeways; (c) the wave front after an incident should travel upstream at roughly 15 to 20 km/h and the resulting decel pulse should decay, not stay at a fixed 4 m/s2 for all followers. K1 finding (c) (core cars never collide; secondary crashes only for pre-takeover vehicles) means (b) can be checked only for scripted scenarios.

---

## 7. Tyre blow-out, loss of control, stalled and broken-down vehicles

### 7.1 Tyre failure
- NHTSA, Ranney, Heydinger, Watson, Salaani, Mazzae, Grygier (2003) "Investigation of Driver Reactions to Tread Separation Scenarios in the National Advanced Driving Simulator (NADS)", DOT HS 809 523. PEER/government report. The PDF could not be fetched (nhtsa.gov returned 403 to automated clients), so only secondary statements are available: the study varied vehicle understeer gradient, prior knowledge of failure, response instructions, driver age and failed-tyre location; differences by understeer condition were "large and consistent" in control loss [secondary, from the NHTSA page abstract in a search result].
- Rucoba, Carr, Liebbe, Duran (2011) "An analysis of driver reactions to tire failures simulated with the NADS", Proceedings of the 6th International Driving Symposium on Human Factors in Driver Assessment, Training and Vehicle Design; https://pubs.lib.uiowa.edu/driving/article/id/28672/ (PDF read). PEER critique, [primary for what it reports]: reports that in the NADS study the vast majority of drivers maintained control: for the baseline vehicle the control-loss share was **17% (expected, one group) / 3%** and **6% / 3%** for other groups in the table of section "Loss of Control Using the NADS Findings"; 94% of unexpected-trial drivers had no difficulty maintaining control; and argues that the NADS vehicle/tyre model was artificially prone to loss of control. It states that real-world tests show vehicles across the understeer spectrum "are typically controllable and are controlled by drivers". The table cells were not cleanly extractable, so these percentages are [approximate].
- Mechanism (general, same source): loss of control follows tyre failure when a minority of drivers apply large corrective steering or braking, particularly on rear-tyre failure; vehicle response to a front tyre failure is a rapid pull towards the failed side. No numeric yaw-rate, steering-reaction-time or lateral-drift values from a primary dataset were verified. [gap]

### 7.2 Stalled and broken-down vehicles
- No peer-reviewed numeric hazard model for drivers approaching a disabled vehicle in the lane was verified.
- Test-track and on-road work (Virginia Tech proof-of-concept study with a stopped surrogate vehicle revealed by a lane change at 25 mph, TTC levels about 2.8 to 4.1 s) is a study design, not a result table [secondary]. FHWA found longer reaction at 85 mph than 60 mph for a vehicle slowing in lane [secondary snippet].
- UN R157 Annex 5 4.2 and 4.5 test stationary vehicles and partially blocked lanes; para 5.2.4 requires stopping behind a stationary vehicle or blocked lane up to maximum speed. Hazard warning signal and standstill requirements for the ALKS itself in para 5.5 [primary].

Use for G32: matrix cells "爆胎與失控 x 周圍車", "故障停在車道 x 後車與旁車". Layer 1 can check the vehicle response (yaw and lateral drift after a sudden tyre force loss, controllability at the 4.1 level of corrective steering) against the NADS-model description only qualitatively; there is no verified numeric yaw or drift target. Layer 2: stalled vehicle in lane is an R157 5.2.4 case; the follower must stop behind it (use 1.5 s surprise and the 7.59 m/s2 ceiling) and neighbours should move out of its lane using the cut-out scenario. Honest limit: sections 7.1 and 7.2 produce few numeric targets.

---

## 8. Standard vehicle-handling tests

### 8.1 FMVSS 126 sine-with-dwell (49 CFR 571.126) [primary, law.cornell.edu mirror]
Class REG. https://www.law.cornell.edu/cfr/text/49/571.126
- Test S7.9: coasting at **80 +/- 2 km/h (50 +/- 1 mph)**, steering a sine wave at **0.7 Hz with a 500 ms dwell** starting at the second peak; amplitude runs start at 1.5 A and rise in 0.5 A steps to the greater of 6.5 A or 270 deg, capped at 300 deg. A = steering wheel angle giving **0.3 g** lateral acceleration in the slowly-increasing-steer test (S7.6: steering rate **13.5 deg/s** at 80 km/h until about 0.5 g).
- S5.2.1 stability: yaw rate 1.000 s after completion of steer (COS) **<= 35%** of the first peak yaw rate after steering reversal; S5.2.2: yaw rate 1.750 s after COS **<= 20%** of the peak.
- S5.2.3 responsiveness: lateral displacement of the centre of gravity **>= 1.83 m (6 ft)** for GVWR **<= 3,500 kg** and **>= 1.52 m (5 ft)** for GVWR > 3,500 kg, computed **1.07 s** after beginning of steer; for runs with commanded steering of 5 A or more.
Use as pass/fail criteria for a two-axle model: it must stabilise (35% and 20% yaw decay) and achieve lateral displacement within 1.07 s at 0.7 Hz.

### 8.2 ISO 3888-1 (double lane change) and ISO 3888-2 (obstacle avoidance)
- ISO 3888-1:1999 [primary, iteh.ai preview of full text: https://cdn.standards.iteh.ai/samples/31317/8188511dc52b416db993895399be7729/ISO-3888-1-1999.pdf]. STD. Track 125 m: section lengths 15, 30, 25, 25, 15, 15 m; lane offset 3.5 m in section 3; widths 1.1 x vehicle width + 0.25 m (section 1), 1.2 x + 0.25 m (section 3), 1.3 x + 0.25 m (sections 5 and 6). Recommended entry speed **80 +/- 3 km/h** (Test 1, throttle held steady); Test 2 = maximum possible speed to complete the track; a passage is faultless when no cone is displaced; only skilled drivers; speed of exit from section 5 reported. The 2018 edition (ISO 3888-1:2018) exists, whose numbers I did not verify.
- ISO 3888-2:2011 [primary, iteh.ai preview: https://cdn.standards.iteh.ai/samples/57253/5e8cdcc7c2fe4c0c8fe6f1de8beb5dba/ISO-3888-2-2011.pdf]. STD. Track length 61 m: sections 12, 13.5, 11, 12.5, 12 m; lane offset **1 m** in section 3; widths 1.1 x vehicle width + 0.25 m (section 1), vehicle width + 1 m (section 3), 1.3 x + 0.25 m but not less than 3 m (section 5); cones at least 500 mm high; applicable to passenger cars and light commercial vehicles up to 3.5 t GVM. Subjective evaluation test (closed-loop). Section 4 is 1 m shorter than section 2 "to ensure high lateral accelerations at the end of the track". The 2025 edition exists (not verified).
- Pass speeds: a Wikipedia article on the elk (moose) test says a vehicle should pass at **72 km/h (45 mph)** and quotes record speeds (Citroën Xantia 3.0i V6 Activa 85 km/h; slowest pass Reliant Rialto 42.5 km/h; a Mercedes A-Class overturned at 60 km/h in 1997) [secondary].

### 8.3 ISO 4138 understeer gradient and ISO 7401 step steer [paywalled]
- ISO 4138 (steady-state circular driving, open-loop) and ISO 7401:2011 (lateral transient response test methods, open-loop) bodies are paywalled and not seen. ISO 7401 defines the time-domain metrics response time (from 50% steering change to 90% of steady state), peak response time and overshoot, three runs per step condition [secondary, ISO catalog abstract]. The older ISO 7401:1988 sample exists on iteh.ai but I did not extract typical values from it.
- Typical understeer gradient: a handling textbook citing an SAE study (SAE 840561) gives averages of about **4.4 deg/g** (American cars) and **2.6 deg/g** (European cars); informal forum posts quote "2 to 3 deg/g" for most modern cars [secondary, search results; textbook and SAE paper were not opened]. Use a 2 to 4 deg/g band only as a rough sanity check, and always with the test method stated, since constant-radius, constant-speed and constant-steer results differ.
- Typical step-steer numbers: one steering-robot study reported a yaw-rate response time about **0.161 s** and a yaw-rate overshoot ratio about **0.444** (Atlantis Press, "Application of Steering Robot in the Test of Vehicle Dynamic Characteristics"; vehicle and speed not identified) [secondary]. No general table of typical response times and overshoots for ordinary passenger cars with a primary source was found.

Use for G32: Layer 1 of the matrix ("自車與任一車的動態"). `physics/vehicle.js` can be run through (i) the FMVSS 126 SWD at 80 km/h and compared with the 1.07 s displacement (>= 1.83 m, <= 3,500 kg) and the 35%/20% yaw-decay criteria, with A found by a 13.5 deg/s slowly-increasing steer to 0.3 g; (ii) the ISO 3888-1 and 3888-2 courses with the dimension tables above and the 80 +/- 3 km/h entry; the pass speed of an ordinary car should be around 70 to 85 km/h in the obstacle-avoidance course (72 km/h pass threshold, 85 km/h record for a good car); (iii) an understeer-gradient and step-steer response check against analytic single-track values rather than against a published dataset, because no primary dataset was found. The 2 to 4 deg/g band and the 0.16 s / 0.44 values are sanity checks only.

---

## 9. Motorcycle and pedestrian references for mixed traffic

### 9.1 Motorcycle rider reaction and braking
- Motorcyclist perception-response time to a car's brake lights (PubMed 21469025; title, authors and year not retrieved because PubMed demanded cookies): mean **0.44 s**, SD **0.11 s**, no significant effect of age or gender [secondary, search snippet only]. Likely an expected braking task; treat as the lower bound.
- Huertas-Leyva et al. (2019), "Evaluating rider steering responses using a motorcycle riding simulator" (flore.unifi.it, PDF blocked): median rider steering response time **570 ms**, independent of TTC, and "similar to earlier recorded latencies for motorcycle emergency braking" [secondary].
- SAE 871228 (1987) skilled versus less-skilled riders on a test track (59 riders): skilled riders have shorter reaction and apply brake force more effectively [secondary]. NHTSA DOT HS 811 448 (2011, simulator): riders in emergencies mostly combined front and rear brakes, and no rider used the rear brake alone [secondary snippet].
- Taiwan: Vehicles (MDPI, Dec 2021) "The Effects of Wearing Helmets on Reaction of Motorcycle Riders": helmet type affects early reaction time (full-face shortest, half-helmet same as none), video task at 60 km/h, sex and age no effect, young riders [secondary snippet]. Hsu, Lin, Fung, Jeng (alcohol and braking procedure, Taiwan motorcycle simulator, 10 riders, pedestrian steps out): higher alcohol, longer brake reaction time [secondary]. No Taiwan real-road emergency-braking dataset was found.
- Braking capability of motorcycles: UN R78 numbers in section 3.3.
- R157 Annex 5 uses a PTW target as a lead, an in-lane obstacle and a cutter, so the vehicle-level scenarios hold for PTWs too.

### 9.2 Pedestrians
- UN R157 5.2.5.3: lateral speed of the crossing pedestrian up to 5 km/h (1.39 m/s) and an impact-point offset up to 0.2 m, ALKS shall avoid collision at all speeds [primary].
- Chang, Woo, Wang (2011) "Analysis of Pedestrian Walking Speeds at Crosswalks in Taiwan", Journal of the Eastern Asia Society for Transportation Studies 9:1186-1200 (J-STAGE page read; PEER). Camera study at intersections: male faster than female, individuals faster than groups, faster in cold weather and slower in rain, faster on wider streets and where there is no pedestrian control device; significant factors: sex, temperature, weather, number of lanes, signal type, pedestrian phase length. The abstract page contains **no numeric speeds** [primary for qualitative result, no numbers].
- A Taiwanese Chinese-language paper quotes **1.33 m/s (men) and 1.17 m/s (women)** (unclear source) [secondary, unverified]; a Taiwanese study for senior walking aids suggests the 10th percentile **0.65 m/s** for elderly using a cane for signal timing [secondary]; a seven-country review gives mean elderly walking speed 0.97 to 1.4 m/s and 15th percentile 0.67 to 1.2 m/s [secondary]. The Taiwan "Regulations on Establishing Traffic Signs, Markings and Signals" design walking speed was not retrieved.

Use for G32: matrix cells "機車/行人 as 出狀況的一方" and "機車 as 反應的一方". Layer 2 checks: motorcycle reactions should have a mean delay of order 0.4 to 0.6 s for a cued expected response (0.44 s mean, SD 0.11 s; 570 ms median steering) and a larger value for surprise events, not zero; motorcycle full braking should stay within R78 envelope (about 4.4 to 6.2 m/s2); pedestrian crossing speeds in a mixed scenario should be about 1.2 to 1.4 m/s adults and below 1 m/s for elderly (verify against the Taiwan paper's full text before using any number as a gate).

---

## 10. Summary table of checkable numbers (all with tags)

| # | Quantity | Value | Source and section | Tag |
| --- | --- | --- | --- | --- |
| 1 | Lateral wander without reaction (cut-in/out) | 0.375 m from lane centre | R157 Annex 3 Table 1, 3.4.1 | REG primary |
| 2 | Risk perception time | 0.4 s | R157 Annex 3 Table 1 | REG primary |
| 3 | Brake delay after perception | 0.75 s | R157 Annex 3 Table 1 | REG primary |
| 4 | Ramp to full decel | 0.6 s to 0.774 G (7.59 m/s2); 0.85 G (8.34 m/s2) after full overlap | R157 Annex 3 Table 1 | REG primary |
| 5 | TTC gate (cut-in), THW gate (cut-out) | 2.0 s, 2.0 s | R157 Annex 3 3.4.1, 3.4.2 | REG primary |
| 6 | Leader decel threshold for perception | 5 m/s2 | R157 Annex 3 3.4.3 | REG primary |
| 7 | Cut-in avoid-collision boundary | TTC_LaneIntrusion > v_rel / (2 x 6) + 0.35 s, visible 0.72 s, line + 0.3 m | R157 5.2.5.2 | REG primary |
| 8 | Emergency manoeuvre threshold | > 5.0 m/s2 | R157 5.3.1.1, 2.6 | REG primary |
| 9 | Test lead decel | >= 6 m/s2 | R157 Annex 5 4.3.2(f) | REG primary |
| 10 | Human cut-in brake onset vs lane line | median 0.23 m before crossing; CCDM +0.5 s later, FSM 0.7 s earlier | Olleja et al. 2025 | PEER primary |
| 11 | Expectancy BRT | 0.70-0.75 / 1.25 / 1.5 s | Green 2000 | PEER secondary |
| 12 | Surprise BRT spread | mean 1.5 s, SD 0.4 s | Lerner 1993 via VT thesis | secondary |
| 13 | Brake onset after looming 0.2 s-1 | mean 0.42 s (eyes-off), 99% < 1 s | Markkula et al. 2016 | PEER primary |
| 14 | Jerk ceiling in naturalistic emergencies | 8 m/s3 | Markkula et al. 2016 App. B.3 | PEER primary |
| 15 | Service brake legal minimum | M1 5.8 m/s2; others 5.0 m/s2; secondary M1 2.9 m/s2 | UN R13 Rev.5 Annex 4 2.1.1 | REG primary |
| 16 | Motorcycle legal minimum | L3 front 4.4, CBS 5.1, ABS dry 6.17, ABS low-friction 6.87 x P m/s2 | UN R78 Annex 3 | REG primary |
| 17 | Design comfortable decel | 3.4 m/s2 | AASHTO Green Book | secondary |
| 18 | Unassisted evasive steer at TTC 1 s, 80 km/h | peak a_y 3.35 m/s2 (SD 1.95), yaw 9.61 deg/s (SD 6.60) | Yang et al. 2016 | PEER primary |
| 19 | FMVSS 126 | 0.7 Hz SWD at 80 km/h; yaw <= 35% at 1.0 s and <= 20% at 1.75 s after COS; lateral displacement >= 1.83 m at 1.07 s (<= 3,500 kg) | 49 CFR 571.126 S5.2, S7.9 | REG primary |
| 20 | ISO 3888-1 / -2 | dimension tables, 80 +/- 3 km/h entry | ISO 3888-1:1999, 3888-2:2011 | STD primary (older editions) |
| 21 | Rubbernecking | opposite carriageway capacity about halved | Knoop et al. 2008 | PEER secondary |
| 22 | Secondary crash | +1 pp per 2-3 min on scene; 9.2% of crashes | Goodall | secondary |
| 23 | Wave speed | about -15 km/h (-14.5 to -17) | Kerner analyses | secondary |
| 24 | Motorcycle PRT | 0.44 s (SD 0.11); steering 570 ms | PubMed 21469025; Huertas-Leyva 2019 | secondary |

## 11. Gaps (searched, no verifiable primary source in this survey)
- Primary UN R157 current-edition Annex 3 paragraph numbering and the JAMA rationale paper.
- Follower peak deceleration versus THW/TTC at cut-in and time to recover headway as numeric distributions.
- Friction coefficients by surface; jerk limits of ISO 15622; Euro NCAP CCRb and cut-in parameters.
- Typical understeer gradient, yaw-rate response time and overshoot tables for ordinary cars with a primary source (ISO 4138/7401 paywalled).
- Numeric tyre blow-out vehicle response (yaw rate, steering reaction time) and driver response distribution; pile-up mechanism numbers; adjacent-lane lateral-clearance thresholds; Taiwan-specific motorcycle and pedestrian reaction numbers.
