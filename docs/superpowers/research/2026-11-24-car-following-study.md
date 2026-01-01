# Car-following model study for G15 (Junction vs SUMO)

Date 2026-11-24. Scope: which longitudinal (car-following, CF) models are worth implementing in Junction to close the G15 gap with SUMO, ranked by **demonstrated closeness to real data, especially held-out error**, per the user's instruction 「重點在於接近真實」. Research only; no repo files were edited.

Conventions. "Verified" means I read the number or equation in the cited document during this session (PDF or HTML text, mostly via `curl` + `pdftotext`). "Secondary" means the primary was not retrieved and the statement comes from a named later paper. "Unavailable" means I did not find a source. The user's pasted list was treated as leads. Section 0 says which of its claims held up.

---

## 0. Executive summary

1. **The measured A02 gap is mostly not a car-following-model problem.** The SUMO ablation on branch `sumo-ablation-a02` (commit `3c87ff8`, `docs/engine-field-validation-results.md`, section "A02 與 SUMO 的逐項消融") found three things:
   - The first-vehicle MAE gap comes from SUMO's 1 m `jmStoplineGap`. Neither engine models the roughly 1 s field reaction from green to first movement.
   - Swapping `sigma`, `minGap`, `accel` and `decel` either way leaves SUMO's discharge-headway median in 1.50–1.67 s. Junction with all of SUMO's parameters plus `leader-braking-v1` still gives 2.11–2.32 s. Insertion speed moves the headway: SUMO enters delayed vehicles at demand speed, Junction enters them from 0 m/s, and the entry line is only 12 m from the stop line.
   - 11–19% of field headways are under 0.5 s (side-by-side crossing), against about 0% for both single-file engines.
   So the first fixes are boundary/insertion, start-up reaction and multi-file discharge. A CF model swap alone cannot close this gap, and a ranking calibrated on these headways would be confounded by those artefacts.
2. **Among CF models, the IDM family has the best held-out evidence on real human trajectories.**
   - Shanghai naturalistic data, 42 drivers, cross-validated: IDM had the lowest mean error in calibration and validation (19% in both) and no collisions, against GHR, Gipps, FVD and W99 [Zhu et al. 2018].
   - FollowNet held-out test splits on five datasets: IDM beat GHR on 4 of 6 [Chen et al. 2023].
   - Stuttgart drone drive-off data: EIDM had the lowest per-trajectory spacing RMSE of Krauss, IDM and EIDM, and no collisions [Salles et al. 2024]. That result is in-sample per trajectory, with a macroscopic check at the same intersection, so it is not held out by site.
3. **No model is "the best" by a wide margin on fit alone.** Calibration errors cluster around 10–30% whatever the model [Brockfeld & Wagner 2003; Kesting & Treiber 2008; Zhu et al. 2018]. Treiber & Kesting (2013) argue model choice should then rest on completeness, parameter orthogonality and identifiability, and the IDM does well on those.
4. **Motorcycles: evidence is thin.** I found no published held-out trajectory calibration of a CF model for Taiwanese scooters.
   - The closest is a 2D IDM/ACC-based mixed-traffic model calibrated and validated on one Chennai section, using macroscopic measures only [Kanagaraj & Treiber 2018].
   - A Taiwan UAV study calibrated Wiedemann 74 in VISSIM for cars and powered two-wheelers by sensitivity analysis, with no held-out site and large remaining KS gaps [Trinh et al. 2022].
   - Southeast-Asian signal studies agree that motorcycles raise car start-up lost time, and disagree on whether they change saturation headway [Nakatsuji et al. 2001; Rongviriyapanich et al. 2005, 2010].
5. **Checking the user's list:**
   - Gipps (safe distance, square root, Krauß's predecessor): consistent with sources. Krauß calls his models the "Gipps-family".
   - Wiedemann's four regimes: consistent (secondary, plus SUMO code).
   - Newell's time-and-space shift: consistent (secondary).
   - "IDM variants ACC/CACC = IDM + communication delay + constant time headway" is **not accurate as stated**. The Treiber/Kesting "ACC model" is IDM blended with a constant-acceleration heuristic, with no communication delay. SUMO's `ACC`/`CACC` are the Milanés & Shladover controllers, not IDM. Both model automated vehicles, not human drivers.

Recommended order:
- **(0)** Fix the non-CF factors: insertion state, stop-line setback, a fitted start-up reaction, and multi-file discharge.
- **(1)** IDM, with δ restricted to an integer, plus EIDM-style drive-off terms as a separate start-up module.
- **(2)** The Krauß port already under way, as the SUMO-parity baseline.
- **(3)** Gipps, cheap because it is closest to today's kernel.
- **(4)** Newell with bounded acceleration, as a parsimonious and identifiable reference.
- **(5)** W99, only as a SUMO cross-check.
- Not recommended: OV/FVD, GHR/Helly, ACC/CACC for human traffic.
Details in §5.1. Start-up rankings are in §5.2, multi-file discharge in §5.3, and identifiability per model in §5.4. The start-up recommendation: a field-fitted delay distribution by queue position and class, with EIDM drive-off terms on top. The multi-file recommendation: calibrate Junction's existing filtering and seam options leave-one-site-out first, with the Kanagaraj–Treiber 2D model as the evidence-backed fallback, and use SUMO's sublane model as the G15 comparator.

---

## 1. Models from primary sources

Notation: `v` follower speed, `v_l` leader speed, `s` net gap (bumper to bumper), `Δv = v − v_l` (approach rate), `Δt` simulation step, `τ` or `T` time headway or reaction time as named by each source.

### 1.1 Krauß (1997/1998)

- **Source.** Krauß, PhD thesis 1998, https://sumo.dlr.de/pdf/KraussDiss.pdf (verified, eq. 4.21 and 5.1–5.3). Journal version: Krauß, Wagner, Gawron, "Metastable states in a microscopic model of traffic flow", PRE 55, 5597 (1997), doi:10.1103/PhysRevE.55.5597 (DOI verified via Crossref; abstract not retrieved).
- **Equations (thesis eq. 4.21 and 5.1).**
  - `v_safe = v_l + (g − v_l·τ) / (v̄/b + τ)`, with `v̄` the mean of the two speeds.
  - `v_des = min(v_max, v + a·Δt, v_safe)`.
  - `v(t+Δt) = max(0, v_des − η)`, where in the Gipps-family version (eq. 5.2) `η ∈ [0, σ·a]` is uniform.
  - `x(t+Δt) = x + v·Δt`.
- **Update scheme.** Discrete. The thesis sets "the time step Δt … equal to the reaction time τ" (§5.1).
- **Parameters.** Thesis eq. 5.3 gives "crude estimates": τ = 1 s, l = 7.5 m, v_max = 36 m/s, a = 0.8 m/s², b = 4.5 m/s², drawn from a car-following experiment. SUMO defaults: σ = 0.5 and τ = 1 for all models (SUMO vehicle-type docs, verified); passenger accel/decel/emergencyDecel/minGap 2.6 / 4.5 / 9 m/s² / 2.5 m, motorcycle 6 / 10 / 10 m/s² / 2.5 m (SUMO "Vehicle Type Parameter Defaults", verified).
- **Collision-freeness.** "All models of this kind are strictly collision free, since g_des = v_l·τ" (thesis §5.1), provided the true reaction time is one step.
- **Queue discharge and start-up.** Discharge depends on a, τ and σ. In SUMO's implementation the dawdle term scales with speed while `v < accel`, so σ does not stop a vehicle from starting (code comment "if someone is starting, he should definitely start (but what about slow-to-start?)", `MSCFModel_Krauss.cpp` v1_28_0, verified).
  - Salles et al. (2020): "The Krauss model can only match the observed speed curve with low acceleration parameters, which stands in contrast to the measured acceleration curves."
  - Salles et al. (2024), Table I, Stuttgart drone data: calibrated Krauß had average spacing RMSE 0.5952, against 0.4817 for EIDM and 0.5858 for IDM. Its closed-loop vehicles per lane and cycle were 17.43, against 17.50 observed, the closest of all models, but it produced 13,829 collisions in the intersection simulation. Default Krauß gave 20.37 vehicles per cycle.
  - Repo ablation: σ changes the A02 first-vehicle MAE by +0.01 to +0.03 s and the headway difference by −0.05 to +0.03 s.
- **Capacity drop and stop-and-go.** The thesis studies metastability and jam outflow (§5.4.5, §5.5.2–5.5.3). Its introduction quotes typical q_out ≈ 1800 veh/h and q_max ≈ 2700 veh/h. Whether a given (a, b, σ) produces a capacity drop is parameter-dependent; I did not extract a specific threshold.
- **In SUMO.** `carFollowModel="Krauss"` (default; "The Krauß-model with some modifications") and `KraussOrig1` ("the original Krauß-model") (SUMO "Definition of Vehicles…", Car-Following Models table, verified). Differences from the paper, verified in `MSCFModel_Krauss.cpp` v1_28_0:
  - The safe speed uses `maximumSafeFollowSpeed`, a discrete braking-sum form rather than the `v̄/b` approximation.
  - Δt is decoupled from τ, and `actionStepLength` can set the decision period.
  - `sigmaStep` decouples the dawdle update.
  - Euler and ballistic updates have separate branches.
  - `emergencyDecel` applies.
  - `startupDelay` (default 0) is a separate start delay.
  - Junction's `leader-braking-v1` re-derives the SUMO discrete form (§3).

### 1.2 Gipps (1981)

- **Source.** Gipps, "A behavioural car-following model for computer simulation", TR-B 15(2):105–111, doi:10.1016/0191-2615(81)90037-0 (verified via Crossref). **Primary text not retrieved** (paywalled). Equation from Zhu et al. (2018) eq. 3 (secondary, arXiv:1811.06395):
  - free branch `v(t+τ) = v + 2.5·a·τ·(1 − v/V)·(0.025 + v/V)^½`;
  - safe branch `v(t+τ) = −b·τ + sqrt(b²τ² − b·[2(Δx − S_{n−1}) − v·τ − v_l²/b̂])`;
  - the model takes the minimum of the two. Here b < 0 is the follower's most severe planned braking and b̂ the follower's estimate of the leader's braking.
- **Update scheme.** Discrete, with the step tied to the reaction time τ. Krauß: "the update rule proposed by Gipps is slightly different … Gipps assumed the braking distances d(v) to be quadratic in v" (thesis §5.1, verified). Treiber & Kesting (2013, arXiv:1403.4990) list Gipps among models "which have their update time step" fixed to the reaction time (verified).
- **Parameters.** Gipps's own values: **unavailable** (primary not read). A search hit (Liu & Bonsall, via slideshare) says the reaction time is 2/3 s, but I did not verify that against the paper. Calibrated values from Zhu et al. 2018, Table 2 (42 Shanghai drivers × 5 folds, mean / 5–95%):
  - a 1.44 m/s² (0.37–4.97);
  - b 1.21 m/s² (0.19–2.37);
  - S 5.62 m (5.10–6.64);
  - b̂ 1.11 m/s² (0.18–2.28);
  - V 90.6 km/h (62–148);
  - τ 1.22 s (0.5–2.04).
- **Collision-freeness.** My inference, not from the primary: collision-free when b̂ is not less severe than the leader's real braking and the step equals the reaction time. Krauß states that Gipps-family models are strictly collision-free (thesis §5.1). Zhu et al.: 0 collisions in calibration and in validation (Table 3).
- **Strengths and weaknesses.**
  - Kanagaraj et al. (2013, Chennai mixed traffic, macroscopic measures): "Gipps model is able to replicate the field conditions better than other models in non-steady state" (abstract, doi:10.1016/j.sbspro.2013.11.132).
  - Raju et al. (2020, India, trajectories): Gipps, IDM and Wiedemann "resemble Indian traffic behavior reasonably well", while the optimal velocity model "fails" (abstract, doi:10.1080/15472450.2019.1675522).
  - Treiber & Kesting 2013: Gipps shares the IDM's identifiability problem (desired speed and deceleration combinations are unobservable in congested-only data). In their single-trajectory calibration Gipps's b came out at 1.01 m/s², "lower than expected".
- **In SUMO.** **Not available** under that name. The table lists no Gipps model. Krauß is its descendant. SUMO's listed `PWagner2009`, `BKerner`, `SmartSK` and `Daniel1` are other models.

### 1.3 IDM (Treiber, Hennecke & Helbing 2000)

- **Source.** PRE 62, 1805 (2000), doi:10.1103/PhysRevE.62.1805, arXiv:cond-mat/0002177 (verified). Equations as restated by Kesting & Treiber 2008 (arXiv:0803.4063, eqs. 2–3, verified):
  - `dv/dt = a·[1 − (v/v0)^δ − (s*/s)²]`;
  - `s* = s0 + v·T + v·Δv / (2·sqrt(a·b))`.
- **Update scheme.** Continuous ODE. Treiber's recommended ballistic step is `v += a·Δt`, `x += v·Δt + ½·a·Δt²`, and "any update time steps below 0.5 seconds will essentially lead to the same result" (traffic-simulation.de/info/info_IDM.html, verified).
- **Parameters.**
  - Paper Table I: v0 = 120 km/h, T = 1.6 s, a = 0.73 m/s², b = 1.67 m/s², δ = 4, s0 = 2 m, l = 5 m.
  - traffic-simulation.de: T 1.5 s ("realistic values vary between 2 s and 0.8 s and even below"), s0 2 m, a 0.3 m/s² ("Very low values to enhance the formation of stop-and-go traffic. Realistic values are 0.8 to 2.5"), b 3 m/s² ("Realistic values are around 2").
  - Calibrated, Kesting & Treiber 2008 Table 1 (Stuttgart radar, 3 datasets): T 1.03–1.51 s, s0 1.04–3.40 m, a 0.956–1.58 m/s², b 0.614–3.73 m/s²; v0 hit the 70 m/s bound on datasets 1–2.
  - Calibrated, Zhu 2018 (Shanghai): a 0.84 (0.50–1.32), b 0.82 (0.12–2.36), s0 1.56 m, T 0.88 s (0.36–1.43), δ median 1.5 (1–10), v0 mean 105.6 km/h, with the 95th percentile at the 150 bound.
- **Collision-freeness.** "the IDM brakes stronger than b if the gap becomes too small. This braking strategy makes the IDM collision-free" (Kesting & Treiber 2008). In SUMO, by contrast: "IDM does not drive very precise and may violate minGap on occasion" (`MSCFModel_IDM.cpp`). The repo's 10-car benchmark measured SUMO IDM gaps 4.0 / 0.8 mm below the set minimum at 50 / 100 ms (`docs/engine-field-validation-results.md`, 十車隊列).
- **Queue discharge and start-up.**
  - Salles 2020: the IDM's speed curve "levels off due to its characteristic of never reaching the desired velocity: when increased … the first vehicles drive unrealistically fast". IIDM "resolves this issue, but vehicles still start off fast".
  - In equilibrium the IDM keeps net gap `s0 + v·T` (Kesting & Treiber 2008: "following the leading vehicle with a constant desired (safety) time gap T"), so the headway is `T + (l + s0)/v`. That last step is my algebra; the repo notes the same relation for its own model.
  - Capacity drop: in the 2000 paper the jam outflow Q_out is "at the margin of linear stability" for the chosen parameters; "For other IDM parameters, the outflow … is metastable"; its stability "depends strongly on the minimum jam distance s0".
  - String stability is "determined mainly by the maximum acceleration a, desired deceleration b, and by T" (§ on parameters).
- **Identifiability.** Treiber & Kesting 2013 (verified):
  - "the correlation between v0 and T is often greater than 0.5"; "all other cross correlations are generally below 0.5".
  - For data without free flow or approaches, fix `v0 = 2·max(v_i)` and `b = 2·max(−dv_i/dt)`. Calibrating the rest then gave the same T, s0 and a, and "reduces the indicative estimation errors by about 10 %".
  - Kesting & Treiber 2008: "the calibrated parameter values of the Velocity Difference Model strongly depend on the optimization criterion, while the Intelligent Driver Model is more robust".
- **In SUMO.** `carFollowModel="IDM"` (and `IDMM`, `EIDM`). Differences, verified in `MSCFModel_IDM.cpp`:
  - It integrates with internal sub-steps `myIterations = max(1, int(TS/stepping + 0.5))`, where `stepping` defaults to 0.25 s. At TS = 0.1 s that is one iteration.
  - It "assume[s] … constant speed for the leader" inside a step.
  - It uses `max(0, …)` on the dynamic gap term and adds `minGap` back to the gap.
  - It warns if the sub-step exceeds 0.25 s.
  - `delta` defaults to 4.

### 1.4 EIDM (Salles, Kaufmann & Reuss 2020; Salles, Oswald & Reuss 2024)

- **Sources.**
  - "Extending the Intelligent Driver Model in SUMO and Verifying the Drive Off Trajectories with Aerial Measurements", SUMO Conf. Proc. 1 (2020), doi:10.52825/scp.v1i.95 (PDF verified).
  - "Improving the IDM by incorporating vehicle dynamics: microscopic calibration and macroscopic validation", IEEE ITSC 2024, doi:10.1109/itsc58415.2024.10919886, arXiv:2408.03722 (verified).
- **Equations.** EIDM combines earlier IDM extensions (IIDM, ACC/CAH, HDM-style reaction time and Wiener estimation errors) with action points, a drive-off correction (eq. 19), and a jerk limit on the `s*/s` ratio (eq. 20):
  - action-point rule (eq. 18): `a(t) − a(t − t_AP) < −ε`;
  - drive-off correction (eq. 19): `a_corr(t) = (tanh(((t − t_off)·2/t_amax − M_bg)·M_fl) + 1)/2` while `t − t_off ≤ t_amax`, otherwise 1. It multiplies `a_max`.
- **Update scheme.** "time-discrete 2D Human Driver Model" (2020 abstract). It ran at Δt = 0.1 s in SUMO, with Krauß at 0.5 s (2020 §4.5).
- **Parameters.** 2020 Table 3, "taken from literature or … derived from first empirical observations": T_prev 4 s, τ̃_est 10 s, τ̃_err 3 s, V_s 0.1, σ_r 0.02, σ_a 0.1, c_ACC 0.99, t_amax 1.2 s, M_fl 2, M_bg 0.7, j_max 3 m/s³; "M_fl … should optimally take on values between 1.5 and 3". Field facts in the 2020 paper (FKFS data, over 2000 drive-offs): vehicles "reach 1 m/s after an average time of 0.8 s and their maximal acceleration after an average time of 2.3 s"; "mean maximal acceleration drops until it reaches a plateau with the fourth and following vehicles", and the time headways likewise drop until the fourth vehicle.
- **Evidence.**
  - 2020: a qualitative first comparison only ("parameters are selected empirically").
  - 2024: differential evolution calibration on 486 drone trajectories, MoP = bumper-to-bumper distance, GoF = RMSE, followed by closed-loop runs at the same Stuttgart intersection (43 green phases, 2600 s). Average RMSE: Krauss 0.5952, IDM 0.5858, EIDM 0.4817, EIDM variants 0.4136 / 0.3706. Collisions: 13,829 / 36 / 0 / 0 / 0. Vehicles per lane and cycle: real 17.50; Krauss-cal 17.43, IDM-cal 18.97, EIDM-cal 16.27. The abstract claims "17.78 % lower mean error than the IDM".
  - Caveat: the calibration is per trajectory and in-sample; the macroscopic test is at the same site. There is no cross-site holdout.
- **Identifiability.** Many parameters. The 2024 paper ran Sobol and one-at-a-time sensitivity analysis and calibrated only `t_reac`, `t_start`, `M_bg` and `t_amax` beyond the IDM core, noting "omitting parameters is scenario-specific". Overfitting risk is high.
- **In SUMO.** `carFollowModel="EIDM"` ("Extended Intelligent Driver Model for subsecond simulation by Dominik Salles"). Defaults in `MSCFModel_EIDM.cpp` v1_28_0 (lines 57-72, verified):
  - `delta` 4, `stepping` 0.25 s;
  - `tPersistenceDrive` 3 s, `treaction` 0.5 s, `tpreview` 4 s, `tPersistenceEstimate` 10 s;
  - `cCoolness` 0.99, `sigmaleader` 0.02, `sigmagap` 0.1, `sigmaerror` 0.04;
  - `jerkmax` 3 m/s³, `epsilonacc` 1, `taccmax` 1.2 s, `Mflatness` 2, `Mbegin` 0.7;
  - vehicle dynamics off.

  The drive-off term is the eq. 19 tanh correction. Its activation time accounts for SUMO's `startupDelay` (`myStartupDelay`, lines 292-316). The SUMO `sigmaerror` default is 0.04 where the 2020 Table 3 σ_a is 0.1, if the two correspond (the mapping is my inference). A Junction port must state which set it follows. These defaults also give sourced starting points and bounds for §4.4.

### 1.5 Wiedemann 74 and W99

- **Sources.** Wiedemann 1974 (monograph) and the PTV VISSIM W99 specification: **primaries not retrieved**.
  - Secondary, Zhu 2018 §3.5: "four discrete driving regimes: (1) free-flow, (2) approaching slower vehicles, (3) car-following near steady-state equilibrium, and (4) critical situations requiring braking action … boundaries … nonlinear equations … f(s, v, Δv) = 0".
  - Implementation sources: SUMO `MSCFModel_Wiedemann.cpp` (2-parameter, "references: Stebens; Werner; Olstam & Tapani; Higgs et al.") and `MSCFModel_W99.cpp` ("code adapted from https://github.com/glgh/w99-demo") (verified).
- **Update scheme.** Discrete regime switching with random terms. SUMO W99 draws `rand() − 0.5` per step; SUMO Wiedemann uses `bx = (1 + 7·security)·sqrt(v)`.
- **Parameters.**
  - SUMO W99 defaults: cc1 1.30 s, cc2 8.00 m, cc3 −12.00 s, cc4 −0.25 m/s, cc5 0.35 m/s, cc6 6.00 (10⁻⁴ rad/s), cc7 0.25 m/s², cc8 2.00 m/s², cc9 1.50 m/s²; cc0 = `minGap`.
  - SUMO Wiedemann: security 0.5, estimation 0.5.
  - Whether these equal PTV defaults: unavailable (PTV manual not read).
  - Taiwan (Trinh et al. 2022) VISSIM W74 grid: car ax 3.0–6.0, bx_add 2–6, bx_mult 2; PTW ax 0.15–0.75, bx_add 2–6.
- **Possible SUMO deviation (unverified against PTV).** SUMO W99 free acceleration is `cc8 + cc9·min(v, 80/3.6) + rand()` (`MSCFModel_W99.cpp` line 159). That treats cc9 as a slope, whereas the parameter description says "Acceleration at 80km/h".
- **Collision-freeness.** Not guaranteed. SUMO: "W99 does not drive very precise and may violate minGap". Zhu 2018: W99 collisions 1 in calibration and 4 in validation.
- **Held-out evidence.** Zhu 2018: "the IDM had significantly smaller validation errors than the Wiedemann … a smaller standard deviation … (5 vs. 11) [parameters] and thus can be calibrated more easily". Trinh et al. 2022 (Taiwan, 1,549 cars and 1,322 PTWs, W74 in VISSIM): calibrated by sensitivity analysis only, no holdout, deceleration KS maximum −0.44 for input set 1, "there is still room for improvement".
- **In SUMO.** `carFollowModel="Wiedemann"` ("2-Parameters") and `"W99"` ("10-Parameter version").

### 1.6 Newell (2002)

- **Source.** "A simplified car-following theory: a lower order model", TR-B 36(3):195–205, doi:10.1016/S0191-2615(00)00044-8 (Crossref verified). **Primary text not retrieved.** Secondary, Tian et al. 2016, arXiv:1607.01306 (verified): "the trajectory of the following vehicle is the same as the leading vehicle, with a translation in time and space":
  - `d_n(t) = v_n(t)·τ + δ`;
  - `v_n(t+τ) = min(v_max, (d_n(t) − δ)/τ)`;
  - `x_n(t+τ) = x_n + v_n(t+τ)·τ`, with `δ = s0 + L_veh`.
  - It "adopts a single wave speed −δ/τ" and corresponds to the triangular fundamental diagram of LWR theory.
- **Update scheme.** Discrete with step τ. Simulating it at Δt < τ needs a delay buffer.
- **Parameters.** τ and δ per driver. Default values: unavailable from the primary. Tian et al. use τ = 1 s, s0 = 1.5 m, L_veh = 5 m in simulation.
- **Collision-freeness.** "The Newell model is collision-free, but the immediate dependence of the velocity on the density leads to very high accelerations" (Treiber et al. 2000 §II). Unbounded acceleration is a start-up weakness unless bounded (Tian et al. add bounded acceleration as their factor (i)).
- **Stop-and-go.** "Newell model is not able to depict growth characteristics of traffic oscillations because the model is always stable" (Tian et al.). Extensions: Laval & Leclercq 2010, Phil. Trans. R. Soc. A 368:4519, doi:10.1098/rsta.2010.0138; Laval, Toth & Zhou 2014, TR-B 70:228, doi:10.1016/j.trb.2014.09.004; Chen et al. 2012, TR-B 46:744, doi:10.1016/j.trb.2012.01.009 (DOIs verified; abstracts not retrieved).
- **Held-out evidence.**
  - Tian et al. stochastic Newell on NGSIM: mean RMSE 0.19 in calibration, then cross-validation over 227 trajectories.
  - Ahn, Cassidy & Laval 2004, "Verification of a simplified car-following theory", TR-B 38:431, doi:10.1016/S0191-2615(03)00074-2 (abstract not retrieved; findings unavailable).
- **Identifiability.** Two directly measurable parameters (time and space shift). This is its main appeal.
- **In SUMO.** **Not available.**

### 1.7 Bando OV and FVD

- **Sources.** Bando et al., PRE 51, 1035 (1995), doi:10.1103/PhysRevE.51.1035; Jiang, Wu & Zhu, PRE 64, 017101 (2001), doi:10.1103/PhysRevE.64.017101 (DOIs verified; primaries not read).
  - FVD per Zhu 2018 eqs. 6–8: `a = κ·[V*(Δx) − v] + λ·Δv_l`, with `V*(Δx) = (V0/2)·[tanh((Δx − L)/b − β) + tanh β]`, and λ zero beyond s_c.
  - Treiber & Kesting 2013 eqs. 24–25 use a simplified OV: `dv/dt = a·(v_opt(s) − v)/v0 + γ·(v_l − v)`, with `v_opt = max(0, min(v0, (s − s0)/T))`.
- **Update scheme.** Continuous. Treiber & Kesting: OVM "often require[s] time steps below 0.1 s" (verified).
- **Collision-freeness.** Not collision-free. Zhu 2018: FVD 1 collision in calibration and 50 in validation.
- **Identifiability.** "the FVDM is not only incomplete but also not parameter orthogonal"; calibrated OVM a reached 182 m/s² (Treiber & Kesting 2013, Table 5).
- **In SUMO.** **Not available.**

### 1.8 Helly / GHR

- **Sources.** Helly 1959: **unavailable**. GHR, secondary from Zhu 2018 eq. 2: `a_n(t) = α·v_n(t)^β·Δv(t − τ)/Δx(t − τ)^γ`.
- **Properties.** Reaction-delayed and not collision-free. Zhu 2018: worst calibration fit, 40 collisions in validation. FollowNet: GHR spacing MSE lower than IDM on highD (23.76 vs 27.50) and DAS2 (119.92 vs 138.69), higher on DAS1, Waymo, NGSIM and Lyft.
- **In SUMO.** **Not available.**

### 1.9 ACC / CACC (as in the user's list)

- **Treiber/Kesting "ACC model".** Kesting, Treiber & Helbing 2010, Phil. Trans. 368:4585, doi:10.1098/rsta.2010.0084, arXiv:0912.3613 (verified). It blends IDM with the constant-acceleration heuristic (CAH):
  - `a_ACC = a_IDM` if `a_IDM ≥ a_CAH`;
  - otherwise `a_ACC = (1 − c)·a_IDM + c·[a_CAH + b·tanh((a_IDM − a_CAH)/b)]`.
  - Coolness c = 0.99, "Realistic values … c ∈ [0.95, 1.00]". Car defaults: v0 120 km/h, δ 4, T 1.5 s, s0 2 m, a 1.4 m/s², b 2.0 m/s².
  - There is **no communication delay** in this model.
  - Kanagaraj & Treiber 2018 use it as the core of their mixed-traffic model.
- **SUMO `ACC` and `CACC`.** "Car following model by Milanés V. and Shladover S.E." (Milanés & Shladover 2014, TR-C 48:285–300, doi:10.1016/j.trc.2014.09.001, verified). Speed, gap, gap-closing and collision-avoidance modes with PI-type gains (defaults in the SUMO parameter table, e.g. `gapControlGainSpace` 0.23). Collision avoidance overrides to Krauß speed + 2 m/s. SUMO docs: "Milanés & Shladover showed in their experiments that the proposed ACC controller is string instable".
- **Relevance to G15.** None for human-driven traffic. Relevant later for an AV goal.

### 1.10 Other leads checked

- **HDM** (Treiber, Kesting & Helbing 2006, Physica A 360:71, doi:10.1016/j.physa.2005.05.001, abstract verified). Adds "finite reaction times, estimation errors, … spatial anticipation, and temporal anticipation". Kesting & Treiber 2008 found "a negligible influence of the reaction time indicating that drivers compensate for their reaction time by anticipation".
- **Self-driven particle mixed-traffic model** (Kanagaraj & Treiber 2018, Physica A, doi:10.1016/j.physa.2018.05.086, arXiv:1805.05076, verified). A 2D generalisation of an acceleration CF model: "for very slow speeds, it reverts to an anisotropic social-force model".
  - Calibrated with a GA on macroscopic characteristics of one Chennai section (medium traffic) and validated on congested traffic from the same section. "Apart from the number of lateral shifts, the other simulated criteria differ less than 20 % from the observations."
  - Calibrated motorcycle ACC/IDM parameters (Table 1): length 1.8 m, width 0.6 m, v0 25–18 m/s, T 0.3 s, s0 0.5 m, a 2.0 m/s², b 2.0 m/s². Cars: T 0.8 s, s0 2.0 m, a 1.0, b 1.0.
- **Hybrid lane-free motorcycle model on pNEUMA** (Anagnostopoulos & Geroliminis, TRB 2023, EPFL infoscience 301358). Motorcycles form "virtual lanes". The abstract reports no error metric.
- **SUMO's other models** (`PWagner2009`, `BKerner`, `IDMM`, `KraussPS`, `KraussAB`, `SmartSK`, `Daniel1`, `NaSch`, `Rail`): not reviewed further.

---

## 2. Published calibrations on trajectory data

| Study | Data | Models | Protocol | Reported error | Held-out? |
| --- | --- | --- | --- | --- | --- |
| Brockfeld & Wagner 2003, TGF'03, doi:10.1007/3-540-28091-x_6 (elib.dlr.de/6653 abstract) | car-following data sets (data source not extracted) | 10 models: NaSch CA, SK/Krauß, OVM, IDM, IDMM, CATauT, GIPPSLIKE, Aerde, Fritzsche, MitSim | calibrate, then validate on other sets | calibration 9–24%; validation "about 12 to 30 %, sometimes up to 40 or 60%"; "no model appears to be significantly the best one"; more parameters do not necessarily reproduce data better | yes (cross-dataset) |
| Brockfeld, Kühne & Wagner 2005, TRR (volume inferred from DOI, not verified), doi:10.1177/0361198105193400119 | – | – | – | abstract not retrieved | – |
| Kesting & Treiber 2008, TRR 2088:148, doi:10.3141/2088-16, arXiv:0803.4063 | Bosch radar, Stuttgart city, 3 sets | IDM, VDIFF | GA; 3 objectives (rel/abs/mixed gap) | 11–29%; IDM 11.2–28.7% across sets and objectives; VDIFF 14.5–29.1%; cross-application suggests intra-driver variability dominates | partly (cross-trajectory) |
| Treiber & Kesting 2013, ISTTT Procedia, arXiv:1403.4990 | xFCD Stuttgart, NGSIM | IDM, Gipps, OVM, FVDM | local maximum likelihood vs global least squares | about 20% rms floor; FVDM "only marginally worse than the IDM or Gipps" in fit but "significantly inferior" on completeness and orthogonality; 1 Hz sampling suffices; at least 300 s per trajectory | no |
| Kurtc & Treiber 2016, arXiv:1610.03124 | NGSIM I-80 (reconstructed) | IDM, FVDM | local, global, platoon | global 8.3–12.5%, platoon 12.8–32.4%; inter/intra-driver variance ratio 4.7–5.9 (gaps) | platoon only |
| Zhu, Wang, Tarko & Fang 2018, TR-C, doi:10.1016/j.trc.2018.06.009, arXiv:1811.06395 | Shanghai NDS, 2,100 expressway periods, 42 drivers | GHR, Gipps, IDM, FVD, W99 | GA, 5-fold cross-validation within driver | calibration 19–25%, validation 19–34%; IDM 19% / 19%; collisions in validation: GHR 40, Gipps 0, IDM 0, FVD 50, W99 4 | yes (intra-driver CV) |
| Chen et al. 2023 FollowNet, Sci. Data, arXiv:2306.05381 | highD, NGSIM, Waymo, Lyft, SPMD (DAS1/2) | GHR, IDM (GA), NN, LSTM, DDPG | 70/15/15 split | spacing MSE, GHR/IDM: highD 23.76/27.50, DAS1 549.72/368.95, DAS2 119.92/138.69, Waymo 45.52/39.17, NGSIM 62.18/54.97, Lyft 178.01/104.32; LSTM lowest everywhere but with collisions (e.g. DAS1 274); GHR, IDM and DDPG had 0 collisions | yes (test split; not cross-site) |
| Salles et al. 2024, arXiv:2408.03722 | Stuttgart drone, signalized, 486 trajectories, all from standstill | Krauß, IDM, EIDM | DE (population 200, 50 iterations); distance RMSE | see §1.4 | no (same site) |
| Punzo, Ciuffo & Montanino 2012, TRR 2315:11, doi:10.3141/2315-02 | – | – | – | title verified; abstract not retrieved | – |
| Punzo & Montanino 2016, TR-B, doi:10.1016/j.trb.2016.04.012 | – | – | – | secondary (Zhou et al. 2023): proved "that the errors on spacing are cumulative on velocity and are more robust and therefore should be adopted as MoP" | – |
| Punzo, Zheng & Montanino 2021, TR-C 128:103165, doi:10.1016/j.trc.2021.103165 | 4 datasets, human and ACC | 2 CF models + 2 ACC | Pareto-efficiency ranking of GoFs | abstract verified; secondary (Zhou et al. 2023): "GoFs based on non-percentage errors are preferred over percentage-based ones"; codes shared | – |
| Zhou, Zheng, Treiber, Tian & Jiang 2023, arXiv:2302.04648 | experiment | stochastic CF | MRMin vs MRMean vs MLE | for stochastic models "spacing as MoP may not always outperform … velocity" | – |
| Tian et al. 2016, arXiv:1607.01306 | NGSIM, platoon experiment | stochastic Newell | GA, cross-validation | NGSIM mean RMSE 0.19; experiment calibration 0.15 and validation 0.14 (average RMSE, Table 4) | yes (cross-vehicle) |
| Kanagaraj et al. 2013, doi:10.1016/j.sbspro.2013.11.132 | Chennai mid-block, mixed | Gipps, IDM, Krauß, Das & Asundi | macroscopic multi-MoE | Gipps best non-steady | no (macroscopic) |
| Raju, Arkatkar & Joshi 2020, JITS, doi:10.1080/15472450.2019.1675522 | India trajectories, by vehicle class | W74, W99, Gipps, Bando, IDM | per class, plus VISSIM macroscopic | qualitative: Wiedemann, Gipps and IDM OK, OVM fails | macroscopic only |
| Trinh, Wong et al. 2022, J. EASTS 14:1740, doi:10.11175/easts.14.1740 | Taiwan intersection UAV, 1,549 cars + 1,322 PTWs | VISSIM W74 | sensitivity grid, 10 seeds | KS distances remain (deceleration max −0.44) | no |

- **Zen Traffic Data:** no comparative CF calibration found in this session (unavailable).
- **highD:** only via FollowNet.
- **Asian motorcycle-specific held-out trajectory CF calibration:** none found.

Signal-discharge field facts with motorcycles (macroscopic):
- Nakatsuji et al. 2001, doi:10.2208/journalip.18.935 (Hanoi, Bangkok): motorcycles raise start-up lost time and lower saturation flow "at most 40% in accordance with the positional pattern"; start-up time "increased parabolically" with the number of motorcycles.
- Rongviriyapanich & Suppattrakul 2005, doi:10.11175/easts.6.137: car start-up lost time is "linearly correlated with the number of motorcycles in the waiting queue"; motorcycle queue storage (a waiting box) increases start-up lost time.
- Rongviriyapanich et al. 2010, doi:10.11175/easts.8.1714: "Presence of motorcycles does not affect the saturation headway of traffic". This conflicts with Nakatsuji et al.
- Nguyen & Montgomery 2007, doi:10.11175/easts.7.2425: discharge rate varies over green; build-up "depends much on the proportion and manoeuvrability of the predominant type of vehicles at the head of the queue".

---

## 3. The repo's longitudinal model today

### 3.1 What it is

The core is a **discrete-time, safe-speed model of the Gipps/Krauß family**, with constant free acceleration and no stochastic dawdling. Each tick computes a speed, not an acceleration.

- **Free speed.** Computed in JS before the leader lookup: `freeSpeed = min(cruise, v + a·grip·dt, …caps…)` at `research/corridor-world.mjs:1555-1559`, and the same pattern in the other advance path at `research/corridor-world.mjs:1401-1405`.
  - Constant `a`: car 2.4, motorcycle 3 m/s²; braking 4 / 3.5 m/s²; min gap 1.7 / 0.7 m (`library/data/legacy.js:28-29`, loaded via `research/corridor-world.mjs:65-115`; noted there as "calibrated model parameters [that] stay legacy").
  - The optional `openingAccelerationFactor` scales `a` at low speed (`research/corridor-leader-braking.mjs:49-53`).
- **Stationary-obstacle safe speed.** From the Euler stopping sum, `v_stat = sqrt((b·dt)² + 2·b·s) − b·dt` (`research/corridor-longitudinal.mjs:13-14`; native `native/core/longitudinal.cpp:81-84`).
- **Optional moving-leader bound `leader-braking-v1`.** Defined in `research/corridor-leader-braking.mjs:6-23`; native `moving_leader_speed` in `native/core/longitudinal.cpp:60-77`. It finds the largest `u` with `τ·u + B(u, b_f) ≤ g + B(v_l, max(b_l, b_f))`. This is a re-derivation of SUMO's discrete `maximumSafeFollowSpeed` (`docs/ankeng-moving-leader.md:3-5`). In synthetic tests it matches SUMO Krauß (σ = 0) to RMSE 0.00024–0.00033 m/s.
- **Combination.** `bounded = min(freeSpeed, max(0, v − b·dt, safe))`, then `next = min(bounded, paced)`. If `next·dt > room`, a safety brake truncates the step to `room/dt` (`research/corridor-longitudinal.mjs:15-18, 28`; `native/core/longitudinal.cpp:79-100`). Position becomes `x + min(v_next·dt, room)`, an Euler step.
- **Start-up.** The follower law has no reaction state. `queue_start_response` holds the first move after green by a hashed uniform delay (`research/corridor-queue-start.mjs:5-41`), applied at `research/corridor-world.mjs:1626-1628` and in native as `HoldStart` (`native/core/longitudinal.cpp:381-382`).
- **A02 configuration.** `research/amit-cross-site-cli.mjs` → `calibrateAmitAcrossSites` → `scenarioFor` builds `closed_loop: { model: "lane-following-v1", … }` with no `following` field (`research/amit-calibration.mjs:217`). So `leaderHeadway` and `movingLeader` are null (`research/corridor-world.mjs:1506, 1613`), and **A02 ran the stationary-obstacle bound only**: the leader's rear is treated as a wall, with no τ and no leader speed. The ablation doc confirms this ("A02 的 Junction 基準未啟用 `leader-braking-v1`").
- **Calibration today.** A 3×3 grid over desired speeds only (car {7, 10, 13} × motorcycle {8, 11, 14} m/s, `research/amit-calibration.mjs:30`; argmin at `:882-883`), trained on A03-01. No CF parameter is calibrated in either engine. In the comparison runs SUMO used its own vClass defaults (`research/amit-sumo.mjs:141-142` writes only length, width and maxSpeed).

### 3.2 What a pluggable interface needs

Structural constraint: acceleration enters only through `freeSpeed`, which is computed **before** the leader lookup (`corridor-world.mjs:1555` vs `roomAhead` at `:1563`) and shipped to native as `job[FreeSpeed]` (job enum at `native/core/longitudinal.cpp:189-193`; read at `:234`; packed in `research/corridor-native-occupancy.mjs:254, 306`). An acceleration-form model (IDM, EIDM, Gipps free branch, W99, Newell) needs gap, own speed and leader speed together. The evaluation therefore has to move to after `spacing` and the leader metadata are known, in two code paths with three edit sites:

1. **Per-agent path.** `advance()` at `research/corridor-world.mjs:1502-1680` (free speed at `:1555`, call at `:1617`). It runs every agent in pure-JS mode, and the agents not eligible for the native batch when the addon is loaded. `advanceLongitudinalVehicle` resolves to C++ or JS (`research/corridor-longitudinal.mjs:33`).
2. **Native centered-batch path** (addon only). `prepareCenteredBatch` (`research/corridor-world.mjs:1370-1465`) computes each agent's `freeSpeed` in JS inside the `limitsFor` callback (`:1389-1405`), and `advanceNativeCenteredBatch` packs it (`research/corridor-native-occupancy.mjs:254, 306`). `RoadOccupancyIndex::advance_centered_batch` (`native/core/longitudinal.cpp:260-380`) then resolves `spacing`, `leader_speed`, `leader_braking` and `moving_headway` before calling `advance_longitudinal_vehicle`.

The edit sites are the JS free-speed code in `advance()`, the same code in `limitsFor`, and the native batch. In the batch path the model must run in C++, because only C++ knows the leader there.

Proposed shape, the same in JS and C++:

- **Model and safety layer.** `CarFollowingInput { v, cap (min of all non-leader caps), a_max, b_comfort, b_max, s, v_l, b_l, dt, model_id, params[K], state[M] }` → `{ v_desired, state'[M] }`. The model proposes a speed. The existing `solve_longitudinal` clamp (`max(0, v − b·dt, safe)` plus the `room/dt` truncation) stays outside it. Collision-freeness then does not depend on the model, and stop lines, closures and merges keep using `v_stat`. Record how often the clamp binds per model: a model that needs the clamp often is not the model being measured.
- **Manifest.** Extend the whitelist at `research/corridor-world.mjs:120-125` (today only `leader-braking-v1`). Add per-type parameter blocks validated as in `compileLowSpeedHeadway` (`research/corridor-leader-braking.mjs:25-37`).
- **Native layout.** Add `model_id`, K parameter columns and M state columns to the job row. This changes `centered_job_stride` (`native/core/longitudinal.h:81`, currently 28), the JS stride check (`research/corridor-native-occupancy.mjs:171`), and `node_binding.cpp:863-865` (`advanceLongitudinalVehicle` currently takes exactly 15 numbers).
- **State.** Reaction-delay buffers (Newell, GHR, HDM), regime flags (Wiedemann), action-point and drive-off clocks (EIDM) live on the JS agent. They pass through native per job as input and output columns, never as hidden native state. That keeps replay and JS/C++ parity.
- **Randomness.** Krauß σ and W99 draws use the existing hashed scheme keyed by (seed, agent, tick), as `research/corridor-queue-start.mjs:36` does for (seed, agent). Results then do not depend on update order.
- **Benchmark.** `research/traffic-following-benchmark.mjs:141` calls `leaderBrakingSpeed` directly and must switch to the interface.
- **Parity.** The test compares frame SHA-256 digests between pure JS and the addon (`research/corridor-native-core.test.mjs:79-110`). IEEE-754 requires correct rounding only for `+ − × ÷ sqrt`. Today's kernel also uses `floor` and `hypot`; `hypot` is not required to be correctly rounded, yet the digests match today. Models needing `pow` (IDM δ), `exp` or `tanh` (EIDM eq. 19, OV) risk last-bit divergence between V8 and libm. Mitigations:
  - restrict δ to integers and expand by multiplication;
  - ship one portable `tanh` in both languages;
  - or accept a tolerance-based parity test for those models, which is weaker than today's digest equality.

---

## 4. Study design

### 4.1 Separate what a CF model can and cannot fix

The ablation shows the A02 headway gap is dominated by factors outside the follower law. The design therefore fixes these before CF models are compared, and identically in both engines:

| Factor | Not a CF property | How to neutralise it in the CF comparison |
| --- | --- | --- |
| Insertion and boundary | entry state at a line 12 m from the stop line (ablation) | Drive the entry from the field: same entry time, position and speed in both engines. Score only beyond a buffer downstream of the entry (§4.3). |
| Stop-line setback | SUMO `jmStoplineGap` 1 m vs Junction `signal_stop_setback_m` | Set both from the field stop-position distribution (A02 medians 0.35–0.72 m, A03 4.32 m), or equal. |
| Start-up reaction | field green-to-move medians 0.95–1.40 s (A02), 2.00 s (A03-01); both engines 0 s | A separate module, fitted once and frozen across models: a distribution by queue position and class. CF-specific drive-off terms (EIDM) are compared on top of it as a factor. |
| Multi-file and side-by-side discharge | 11–19% of field headways < 0.5 s; single-file engines about 0% | A separate lateral factor (existing motorcycle filtering and seam options, or a 2D model). Score CF models per channel or on car→car pairs first. |

Factorial: {insertion: demand-speed / field-replay} × {start-up: none / fitted} × {multi-file: off / on} × {CF model}. CF ranking is reported within each fixed non-CF cell. This answers "which follower law is closer to reality" without crediting it for boundary fixes.

### 4.2 Models

- Baseline B0: today's stationary-obstacle bound.
- B1: `leader-braking-v1`.
- K: the Krauß port, owned by the other agent; do not duplicate.
- Candidates: IDM, then EIDM drive-off terms, Gipps, and Newell with bounded acceleration. W99 only if SUMO cross-check capacity remains.

### 4.3 Data and splits

Datasets in the repo (`.junction-env/data`):
- **AMIT-SI 4.3** (`amit-si-4.3/A02…A06`, A01 zip only). 0.1 s trajectories with front and rear positions, speed, acceleration and class. Clip notes from repo docs: A02 3 clips; A03 Taoyuan Zhongli 3 clips; A04 Kaohsiung Fengshan 3 clips; A05 Taoyuan (crosswalk); A06 Zhubei.
- **Ankeng.** VD minute data: the 2025-04-28 hold-out day in `.junction-env/data/ankeng-20250428`, and the 2025-04-14 excerpt in `research/fixtures/ankeng-vd-holdout-20250414/` (per `docs/ankeng-lane-distribution-design.md`). 2025-04-21 is also used in `docs/ankeng-protected-headway.md`. Detector data only: flow and speed.
- **Seattle 2011** (I-5 loops). Flow and occupancy only, **no speeds**.
- **Yingcai** (Taichung C01). Hourly turning counts only (`research/fixtures/place-taichung-yingcai/turn-counts.json`).
- **SinD Chongqing sample** (`sind-chongqing-sample`). Pedestrian-crossing use so far; contains vehicle tracks per the repo doc.

Which metric each site can score:

| Metric | AMIT | Ankeng | Seattle | Yingcai | Public trajectories |
| --- | --- | --- | --- | --- | --- |
| Spacing RMSE (open-loop pairs) | yes | – | – | – | yes (NGSIM, FollowNet) |
| Discharge headway, start-up | yes | – | – | – | – |
| Flow, 120 s windows | yes | yes (minute) | yes | hourly only | – |
| Travel time | yes | speed proxy | – | – | – |

Splits:
- **Trajectory layer.** Leave-one-site-out across AMIT A02, A03, A04, A06 (and A05 where through movement exists), blocked by clip. Never split cycles of one clip between train and test. Within a site, keep clip 01 / 02 / 03 as a further block.
- **Closed-loop layer.** Train on A03 as today. Hold out all of A02 and A04 (and A06). Ankeng: 2025-04-14 for calibration, 2025-04-28 as the held-out day (already in the repo). Seattle and Yingcai: frozen parameters only, as an external sanity check, never tuned.
- **Car-only (G15 requirement).**
  - Car→car leader-follower pairs from AMIT.
  - NGSIM I-80 and FollowNet. FollowNet is public via figshare (collection 6777810, per search result); its licence must still be checked.
  - highD and Zen Traffic need applications. Record them as "需申請" for the user to decide.
- **Segment selection.** Leader-follower episodes that start at least one entry-buffer distance downstream of the scenario entry line. The exact distance is a design choice; I suggest at least the 12 m entry plus one stopping distance. Exclude the 2 s around any lane change of either vehicle (Treiber & Kesting 2013 advise eliminating behavioural changes around lane changes). Require at least 300 s of data per calibrated unit, where possible (Treiber & Kesting 2013). Classify regimes (standing, free acceleration, approaching, following, cruising) with their criteria. Fix parameters whose regime is absent, for example v0 when there is no free flow.

### 4.4 Calibration protocol (identical per model)

- **Optimizer.** Differential evolution (Salles 2024 found DE "far more robust to converge" than GA on the same task) with the same population, iteration cap and therefore the same number of simulator evaluations for every model. The budget is a design choice; equalise evaluations, not wall time. Use the same parameter bounding boxes from published ranges (§1). Use the same seeds for optimizer restarts; at least 3 restarts per model, keeping the best. Report restart spread as an identifiability signal.
- **Objective.**
  - Open-loop spacing RMSE, a non-percentage GoF on spacing (Punzo & Montanino 2016; Punzo et al. 2021, via the secondary quoted above). The leader is replayed from the field, as Salles 2024 did.
  - For the closed-loop layer, a fixed weighted sum of the G15 metrics on the training site, with weights fixed before any run.
  - Stochastic models (Krauß σ, W99) use a multi-run objective. Zhou et al. 2023 propose MRMin over MRMean or MLE; pick one beforehand and use it for all stochastic models.
- **Granularity.** Class-level parameter sets (car, motorcycle), not per driver, for the held-out comparison, because per-driver sets cannot transfer to new sites. Per-driver fits are reported only as an in-sample ceiling.
- **Identifiability report per model.**
  - Profile likelihood or objective-landscape slices for each parameter.
  - The correlation matrix at the optimum (Treiber & Kesting 2013 use |ρ| ≤ 0.5 as a quality indicator).
  - The share of fits on a bound.
  - Calibrated-value spread across restarts and across sites.
  - Count the effective parameters (those whose 1-D profile changes the objective by more than seed noise).
- **SUMO.** Run SUMO's `Krauss`, `IDM`, `EIDM`, `W99` and `Wiedemann` through the identical protocol, so both engines get the same budget. That is G15's "same calibration budget".

### 4.5 Metrics (held-out field error is primary)

Primary:
- **Discharge headway.** Per green cycle, the median absolute difference (existing method), plus the 1-Wasserstein distance of the headway distribution, including the share under 0.5 s.
- **Start-up.** First vehicle green-to-move, move-to-cross, stop position (existing `amit-signal-motion.mjs` definitions). Saturation headway from the 5th queued vehicle onward (Salles 2020 found headways plateau from the 4th vehicle).
- **Flow.** Σ|sim − obs| / Σobs over 120 s windows (existing 15% G15 threshold).
- **Travel time.** Entry-to-exit, matched vehicles.
- **Trajectory.** Open-loop spacing RMSE on held-out pairs (m).

Secondary:
- Speed RMSE.
- Safety-clamp activations per vehicle-km: a model needing the clamp is not the model being measured.
- Collisions, which must be 0.
- Start-delay sensitivity to step size: the repo already saw 3.15 / 3.40 / 3.80 s at 50 / 100 / 200 ms.

### 4.6 Statistics

- **Pairing.** Same field cycle, same demand, same seed set, Junction vs SUMO and model vs model.
- **Seeds.** At least 10 for stochastic models; the repo saw ±0.01–0.03 s seed spread for SUMO with σ. Field sampling uncertainty dominates (6–8 cycles per A02 clip).
- **Confidence intervals.** 95% CI by block bootstrap of whole cycles, stratified by clip (repo practice: 10,000 resamples, seed 42; also 2- and 3-cycle blocks). For leave-one-site-out results, a site-level bootstrap or a paired permutation test across sites.
- **Multiple comparisons.** Holm across models per metric.
- **Variance separation.** Report the seed range separately from the field CI, as the repo already does.

### 4.7 SUMO as implementation cross-check

For models SUMO has (`Krauss`, `IDM`, `EIDM`, `W99`, `Wiedemann`):
- Run the existing controlled 2-car and 10-car benchmarks (`research/traffic-following-benchmark.mjs`) with identical parameters, steps 50 / 100 / 200 ms, and σ = 0 where applicable.
- Require trace RMSE at the precedent set by `leader-braking-v1` (3×10⁻⁴ m/s), or explain each difference by a documented SUMO deviation from §1. Examples: SUMO IDM sub-stepping and its constant-leader-speed assumption; the W99 cc9 term.
- **Multi-file discharge.** SUMO's sublane model (`--lateral-resolution`; "two vehicles will never occupy the same stripe while having an overlap in the longitudinal direction", https://sumo.dlr.de/docs/Simulation/SublaneModel.html, verified) lets narrow vehicles share a lane side by side. It is SUMO's comparator for the sub-0.5 s headway share, against Junction's filtering and seam options. Calibrate its lateral attributes (`minGapLat`, `latAlignment`, `maxSpeedLat`, listed on that page) under the same budget.
- Gipps and Newell have no SUMO counterpart. Cross-check them against closed-form cases instead (equilibrium headway, stop distance, start-wave speed −δ/τ for Newell).

### 4.8 Pass criteria (G15)

A Junction configuration passes G15 for a site only if all of these hold:

1. For each primary metric, the paired difference (Junction error − SUMO error), pooled over held-out clips with a clip-stratified cycle bootstrap, has a 95% CI upper bound ≤ a pre-registered non-inferiority margin. Per-clip CIs are reported, but they are not the gate: with 6–8 cycles per clip, an upper bound ≤ 0 on every clip is close to unpassable. For discharge, the gating metric is the headway **distribution** distance (including the share under 0.5 s), not the median. The ablation found SUMO's median match partly coincidental: both single-file engines give about 0% of the field's 11–19% sub-0.5 s headways. The margin must be set before the runs, for example from field-measurement precision; that choice belongs to the user. Both engines are calibrated with the same protocol and budget (§4.4).
2. The same holds in the car-only variant: motorcycles removed, car→car pairs only.
3. The same holds on one public trajectory set (open-loop spacing RMSE).
4. There are zero collisions, and safety-clamp activations are reported.
5. The model's parameters pass the identifiability report (no primary parameter on a bound; restart spread below seed noise). Otherwise the result counts as "fit, not identified" and does not pass.

### 4.9 Risks

- **Overfitting.** EIDM has 11+ extra parameters (2020 Table 3), and per-driver fits inflate in-sample fit (Kurtc & Treiber: platoon error 12.8–32.4% vs global 8.3–12.5%). Mitigate with held-out sites as the primary metric, class-level parameters, and sensitivity-pruned parameter sets (Salles 2024 practice).
- **Model identification.** v0 and b are unobservable in queue-only data (Treiber & Kesting 2013; Zhu v0 hitting the 150 km/h bound). The v0–T correlation is above 0.5. σ is practically unidentifiable at A02 per the ablation. Calibration is also confounded with non-CF factors (§4.1). A further confound: the AMIT A02 headway is a single-channel, car+motorcycle mixed measure that includes zero-second gaps.
- **Time-step artefacts.**
  - Gipps and Newell tie the step to τ; Krauß's thesis sets Δt = τ.
  - SUMO IDM sub-steps at 0.25 s.
  - Start detection is quantised to 0.1 s ticks.
  - Junction's start delay already varies with step (3.15 / 3.40 / 3.80 s at 50 / 100 / 200 ms).
  - Run all candidates at 50 / 100 / 200 ms and report step sensitivity next to the error.
- **Measurement.** Salles 2020 notes aerial detection "cannot detect the initial movement of the vehicles until they reach an average speed of about 1 m/s". Whether AMIT has a similar threshold: unavailable. Check it before trusting green-to-move times.
- **Parity.** Transcendental functions (§3.2).

---

## 5. Ranked recommendation

### 5.1 Car-following models

Ranked by expected gain in held-out closeness to field data for the measured gap (queue discharge, start-up) and for Taiwan motorcycles.

**0. Before any CF model: insertion and boundary, start-up reaction, multi-file discharge.**
- Evidence: the repo ablation. CF parameter swaps barely move SUMO (1.50–1.67 s). Insertion speed moves it from about 1.6 s up to 2.17–2.40 s. Single-file engines produce about 0% of the 11–19% sub-0.5 s headways.
- No follower law fixes these. Fit a start-up reaction distribution (field A02 medians 0.95–1.40 s) as its own module and freeze it across the CF comparison.

**1. IDM, then EIDM drive-off terms.**
- Best held-out evidence for human car-following: Zhu 2018 cross-validation, IDM best at 19% / 19% with no collisions; FollowNet held-out test splits, IDM better than GHR on 4 of 6 datasets.
- The only model family with a published, drive-off-specific calibration: Salles 2024, lowest RMSE and no collisions, though only in-sample at one site.
- Parameters are interpretable and mostly orthogonal (Treiber & Kesting 2013), and SUMO has `IDM` and `EIDM` for cross-checking.
- Treat the EIDM drive-off terms (`t_start`, `t_reac`, `t_amax`, `M_bg`) as the start-up factor of §4.1 and test them against the plain fitted delay.
- Weaknesses: v0 and b unidentifiable in queue data; `pow` and `tanh` parity risk; IDM "first vehicles drive unrealistically fast" at drive-off without the EIDM correction (Salles 2020).
- For motorcycles: the only calibrated motorcycle parameters found are IDM/ACC-based (T 0.3 s, s0 0.5 m, a 2.0, b 2.0; Kanagaraj & Treiber 2018, one Chennai site, macroscopic validation). That is thin evidence, but it is the best available.

**2. Krauß (the in-progress port).**
- Value: exact SUMO parity, which is G15's reference. Ranked for that, not for proven realism.
- Evidence: Brockfeld & Wagner found no model significantly best. Salles 2024: calibrated Krauß was worst of three on RMSE and produced collisions, though it matched vehicles per cycle best (17.43 vs 17.50).

**3. Gipps.**
- Small change from today's kernel, which is already Gipps-family, and collision-free in Zhu's validation.
- Did best in non-steady Indian mixed traffic on macroscopic measures (Kanagaraj 2013).
- Held-out trajectory error is worse than IDM (Zhu 2018). Not in SUMO, so there is no cross-check engine. The original 1981 parameter values were not retrieved.

**4. Newell with bounded acceleration.**
- Two directly measurable parameters per class (τ, δ), so identifiability is the best of all candidates. It produces queue-discharge waves at speed −δ/τ.
- Not in SUMO. It has no stop-and-go growth without stochastic extensions (Tian et al.). Held-out evidence for signal start-up: unavailable.
- Useful as a parsimonious reference for "how much does a richer model buy".

**5. W99 / Wiedemann 74.**
- Taiwan practice (VISSIM) and available in SUMO.
- Worse held-out error and more collisions than IDM (Zhu 2018); 10–11 parameters with weak identifiability; Taiwan VISSIM calibration shows large residual KS gaps without a holdout (Trinh 2022).
- Use only as a SUMO cross-check if budget allows.

**Not recommended for G15.**
- OV/FVD: incomplete and non-orthogonal; calibrated a = 182 m/s²; 50 validation collisions.
- GHR/Helly: worst calibration fit; 40 validation collisions. Helly primary unavailable.
- ACC/CACC (SUMO Milanés & Shladover, or the Kesting IDM+CAH): automated-vehicle controllers, not human-driver models.

### 5.2 Start-up reaction (where realism is missing)

Evidence classes: H-site = held out by site; H-split = held-out split within a dataset; I = in-sample; N = no published validation found.

1. **A field-fitted delay distribution by queue position and class.** Extend `queue_start_response`, which today draws a uniform range per class with no queue position. Class I by construction: field medians are A02 0.95–1.40 s and A03-01 2.00 s. The A03/A02 difference shows site dependence, so it must be tested leave-one-site-out (H-site) before trusting it. Use the Southeast-Asian finding that car start-up lost time grows with the number of motorcycles queued ahead (Nakatsuji 2001; Rongviriyapanich 2005) as a validation target, not a parameter.
2. **EIDM drive-off terms** (`t_start`, `t_reac`, tanh acceleration build-up, jerk limit) on top of item 1, to shape the acceleration after first movement. Class I: one Stuttgart site, lowest RMSE and no collisions (Salles 2024). Field fact from the 2020 paper: maximum acceleration is reached at 2.3 s on average.
3. **Newell's τ shift** as a structural alternative for the follower start wave (each follower moves τ after its leader; wave speed −δ/τ). Class N for signal start-up.
4. **SUMO `startupDelay`.** A constant per type, default 0. Class N. Use it only for SUMO parity.
5. **HDM-style reaction time inside the follower law.** Kesting & Treiber 2008 found "a negligible influence of the reaction time" on car-following fit (class I, cross-trajectory). That is weak support for putting start-up delay inside the CF law.

### 5.3 Multi-file, motorcycle-inclusive discharge

Ranked by evidence:

1. **Kanagaraj & Treiber 2018 two-dimensional IDM/ACC + social-force model.** Calibrated on medium traffic and validated on congested traffic at the same Chennai section, so held out by traffic state but not by site. Macroscopic criteria within 20% except lateral shifts. This is the only published held-out result found for lane-free mixed traffic with motorcycles.
2. **Junction's existing motorcycle filtering and seam options.** Repo checks are in-sample and mixed. On A05-03 the west-inner lane had 11 measured side-by-side pairs against 13 simulated, while the outer channel overestimated side-by-side in all four clips (`docs/engine-field-validation-results.md`, 西向內側機車分流 and 外側機車通道 sections). It is already deterministic and parity-tested, so it is the cheapest to calibrate leave-one-site-out on AMIT.
3. **SUMO sublane model** (`--lateral-resolution`). Class N for motorcycles in this search. It is G15's comparator for the sub-0.5 s headway share, so it must be run regardless (§4.7).
4. **Anagnostopoulos & Geroliminis 2023** (pNEUMA hybrid lane-free model). The abstract claims it reproduces observations but gives no metrics (N).
5. **Taiwan cellular-automaton models** (Lan & Chang 2005; Lan et al. 2010). Abstracts not retrieved (unavailable).

Implementation order: calibrate item 2 leave-one-site-out first, because it exists and is parity-safe. Build item 1 only if item 2 fails the held-out sub-0.5 s share and headway distribution.

### 5.4 Identifiability per model

| Model | Core parameters | Identifiability finding | Evidence class |
| --- | --- | --- | --- |
| Krauß | a, b, τ, σ (+ v_max) | σ barely moves A02 results (±0.03 s, repo ablation), so it is practically unidentifiable there. τ moves headway strongly (1.5 s → about 2.0 s, ablation). Calibrated Krauß produced 13,829 collisions in closed loop (Salles 2024), so the fit leaves the safe region. | I (repo sensitivity; one site) |
| Gipps | a, b, b̂, S, V, τ | Desired-speed and deceleration combinations are unobservable in congested data (Treiber & Kesting 2013). Zhu 2018: V's 95th percentile 147.7 km/h against a 150 bound; b̂ about 1.1 m/s². | I / H-split |
| IDM | v0, T, s0, a, b (+δ) | v0–T correlation often > 0.5, the rest < 0.5. Fix v0 and b when there is no free flow or approach (Treiber & Kesting 2013). Robust to the objective (Kesting & Treiber 2008). δ poorly identified (Zhu median 1.5 over bounds 1–40). | I / H-split |
| EIDM | IDM + about 11 | Sobol and one-at-a-time sensitivity: only a subset matters, and which subset is scenario-specific (Salles 2024). High overfitting risk. | I |
| W99 | cc0–cc9 | "IDM is easier to calibrate"; W99 has a larger validation-error spread (Zhu 2018). No formal study found. | H-split |
| Wiedemann 74 (SUMO) | security, estimation | No study found. | N |
| Newell | τ, δ | Both are directly observable as trajectory time and space shifts. That is my structural inference; Chiabaut et al. 2010 was not read. Cross-validated on NGSIM, mean RMSE 0.19 (Tian et al.). | H-split |
| OV / FVD | v0, T or b, s0, a, γ or λ | Non-orthogonal; calibrated a reached 182 m/s² (Treiber & Kesting 2013). VDIFF parameters "strongly depend on the optimization criterion" (Kesting & Treiber 2008). | I |
| GHR | α, β, γ, τ | Wide spread: α mean 12.2, sd 10.0 within [0, 60] (Zhu Table 2). 40 validation collisions. No formal study found. | H-split |

**Unavailable in this search:**
- Gipps 1981 original parameters; Wiedemann 1974 and the PTV W99 specification; Helly 1959.
- Abstracts of Ahn et al. 2004, Lee, Polak & Bell 2009 (TRR 2140, doi:10.3141/2140-22), Lan & Chang 2005 (doi:10.1002/atr.5670390307), Lan et al. 2010 (doi:10.1016/j.physa.2010.01.028), Minh et al. 2012 (doi:10.1002/atr.144), and Punzo et al. 2012.
- Any Zen Traffic comparative calibration.
- Any held-out trajectory calibration of motorcycle following for Taiwan.

---

## Sources (fetched this session)

- SUMO docs: https://sumo.dlr.de/docs/Definition_of_Vehicles%2C_Vehicle_Types%2C_and_Routes.html · https://sumo.dlr.de/docs/Vehicle_Type_Parameter_Defaults.html · https://sumo.dlr.de/docs/Car-Following-Models/index.html · https://sumo.dlr.de/docs/Car-Following-Models/ACC.html
- SUMO v1_28_0 source: https://github.com/eclipse-sumo/sumo/tree/v1_28_0/src/microsim/cfmodels (`MSCFModel_Krauss.cpp`, `_IDM.cpp`, `_EIDM.cpp`, `_W99.cpp`, `_Wiedemann.cpp`, `_ACC.cpp`, `_CACC.cpp`, `_KraussOrig1.cpp`)
- Krauß thesis: https://sumo.dlr.de/pdf/KraussDiss.pdf
- IDM: https://arxiv.org/abs/cond-mat/0002177 · https://traffic-simulation.de/info/info_IDM.html
- Kesting & Treiber 2008: https://arxiv.org/abs/0803.4063 · Treiber & Kesting 2013: https://arxiv.org/abs/1403.4990 · Kurtc & Treiber 2016: https://arxiv.org/abs/1610.03124
- Kesting, Treiber & Helbing 2010: https://arxiv.org/abs/0912.3613
- Salles et al. 2020: https://doi.org/10.52825/scp.v1i.95 · Salles et al. 2024: https://arxiv.org/abs/2408.03722
- Zhu et al. 2018: https://arxiv.org/abs/1811.06395 · FollowNet: https://arxiv.org/abs/2306.05381
- Tian et al. 2016 (Newell): https://arxiv.org/abs/1607.01306 · Zhou et al. 2023: https://arxiv.org/abs/2302.04648
- Kanagaraj & Treiber 2018: https://arxiv.org/abs/1805.05076
- Brockfeld & Wagner 2003: https://elib.dlr.de/6653/
- Trinh et al. 2022: https://doi.org/10.11175/easts.14.1740 · Nakatsuji et al. 2001: https://doi.org/10.2208/journalip.18.935 · Rongviriyapanich 2005: https://doi.org/10.11175/easts.6.137 · 2010: https://doi.org/10.11175/easts.8.1714 · Nguyen & Montgomery 2007: https://doi.org/10.11175/easts.7.2425
- Semantic Scholar abstracts: Kanagaraj et al. 2013 (doi:10.1016/j.sbspro.2013.11.132), Raju et al. 2020 (doi:10.1080/15472450.2019.1675522), Punzo et al. 2021 (doi:10.1016/j.trc.2021.103165), Treiber, Kesting & Helbing 2006 (doi:10.1016/j.physa.2005.05.001)
- EPFL infoscience 301358 (Anagnostopoulos & Geroliminis)
- Repo: `research/corridor-longitudinal.mjs`, `native/core/longitudinal.{h,cpp}`, `research/corridor-world.mjs`, `research/corridor-leader-braking.mjs`, `research/corridor-queue-start.mjs`, `research/amit-calibration.mjs`, `research/amit-sumo.mjs`, `research/corridor-native-occupancy.mjs`, `research/corridor-native-core.test.mjs`, `docs/engine-field-validation-results.md` (including the `3c87ff8` ablation section), `docs/ankeng-moving-leader.md`, `library/data/legacy.js`.
