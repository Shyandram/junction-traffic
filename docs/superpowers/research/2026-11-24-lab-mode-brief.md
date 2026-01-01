# 實驗室模式研究簡報 (Lab-mode research brief)

Compiled 2026-11-24 by a research subagent; SAE abstracts only where noted; [U] = unverified.

**How to read the sources.** Many of the mechanics sources are SAE papers behind a paywall, so I saw only their abstracts. Their figures (for example the -3.3 to +4.1 km/h error, 2,072 tests and the 20,000:1 ratio) are what the abstracts say; I did not check them in the full texts. "[U]" marks an item that is uncertain or that only the vendor claims. References are numbered and listed at the end.

## 1. Reference tools and what makes them "lab-grade"

| Tool | Fidelity | Validation basis | Typical outputs |
|---|---|---|---|
| **PC-Crash** | 3D rigid bodies with an impulse/restitution collision model (no crush stiffness) [3]. Optional multibody pedestrian. Can be coupled with MADYMO [4] | Reconstructions of staged collisions checked against skid marks, rest positions and speeds [1]. With its Optimizer, pre-impact speed errors were -3.3 to +4.1 km/h on 10 vehicles [2]. Pedestrian model validated, with a suggested body-to-ground friction of 0.5–0.65 [5] | Pre- and post-impact speeds, delta-V, trajectories, rest positions. It **cannot produce the crash pulse** [4] |
| **Virtual CRASH** | Impulse-based rigid bodies [6] | **[U]** I found no peer-reviewed validation, only a vendor derivation of its physics [6] and a design-of-experiments sensitivity study (roadway drag was the dominant factor) [7] | Same kind of outputs as PC-Crash |
| **HVE** (EDSMAC4, SIMON) | Simulation models that use crush stiffness, plus a 3D handling model (SIMON) | Validated against staged crashes and handling tests (lane change, combined limit manoeuvres, articulated vehicles) [8][9] | Damage profiles, delta-V, trajectories |
| **MADYMO** | Multibody with ellipsoid surfaces; scalable human models | Pedestrian model validated against PMHS tests on 18 subjects, scaled to each subject [10]. Simplified human body model built for the Euro NCAP certification bulletin [12]. Head injury prediction at ground contact is weak for individual cases [11][U: URL mapping] | Whole-body kinematics, contact forces, approximate HIC and BrIC |
| **THUMS / GHBMC** (LS-DYNA, finite element) | Finite element models down to tissue level | Compared with PMHS tests and with throw-distance models [14]. Certified to Euro NCAP's pedestrian human body model bulletin (TB024, now CP540/CP550) [12][13]. **[U]** which CP540 version is in force | Bony-landmark trajectories, tissue strain, injury metrics |
| **CarSim / CarMaker / VI-CarRealTime** | Parametric real-time vehicle models | CarSim: kinematics and compliance (K&C) and bounce/roll tests, then a field sine-with-dwell test [15]. VI-grade says "validated against Adams/Car" **[U vendor]** [18]. CarMaker supports FMI, OpenSCENARIO and OpenDRIVE, and can use Delft-Tyre or FTire [17]. A general validation framework for vehicle dynamics models "is still lacking" [16] | Handling metrics, states and forces at kHz rates |
| **Tyre models** | Magic Formula: empirical curve fit. Brush/Fiala: physical model with few parameters [22][23]. FTire: flexible ring, covers ride and handling together [19] | MF implementation reproduces TNO's official 6.1.2 solver exactly [21]. MF 6.2 turn slip is weakly validated against measurement **[U]** [20]. One comparison of Fiala, PAC and FTire on a single tyre [22] | Forces and moments for any slip, camber and load |
| **openPASS** | Stochastic traffic simulation for effectiveness studies | Deterministic, seeded variation; re-simulation of real crashes; uses OpenSCENARIO, OpenDRIVE and FMI [24] | Distributions of effectiveness |
| **esmini / Scenic + VerifAI / CARLA** | esmini: lightweight OpenSCENARIO player [25] **[U: the 1.0/1.1 support figure may come from a stale mirror README]**. Scenic: probabilistic scenario language; VerifAI searches for failures [26]. CARLA: camera, lidar and radar sensors with weather parameters [28] | CARLA's lidar intensity is not physically exact [28] | Scenario sweeps, counterexamples, synthetic sensor data |
| **ASAM standards** | OpenDRIVE 1.8 (2023), OpenSCENARIO XML 1.3.x (2024), OSI 3.7 (ground truth and sensor data) [27] | Conformance to the specifications | Exchange formats that other tools can read |

**What these tools have in common:** each is validated against published staged or PMHS tests, the validation is scoped to a stated context of use, inputs are parameterised from measurements (K&C tests, tyre rigs), and a certification procedure exists (Euro NCAP TB024/CP540).

## 2. Validation references for mechanics

- **Crash test data.** The NHTSA Vehicle Crash Test Database offers ASCII exports and signal tools [29]. Euro NCAP requires data in ISO-MME 1.6 format following ISO/TS 13499 [30].
- **Crush stiffness.** The line runs from Campbell (SAE 740565) to the CRASH3 A/B coefficients to Neptune's method for deriving them from NHTSA tests [31]. One trend study used 2,072 frontal barrier tests [31]. CRASH3 errors can be "well in excess of 20 %" [32]. Momentum-based reconstruction with restitution avoids the stiffness coefficients altogether [3].
- **Braking and friction.** Locked-wheel versus ABS stops, wet and dry [33]: 72 stops in 2013 and 540 in 2000, both higher than the classic tables. Warner (SAE 830612) gives recommended values, and SAE J2505 covers measuring drag factor on site [33].
- **Pedestrian throw distance.** Wood's model was checked against 84 dummy and cadaver tests [34]. Searle's model gives a speed corridor that widens with distance [34]. Where the pedestrian contacts the car changes the throw a lot [34]. A real case with speed known from video supports the models [34].
- **Motorcycles.** MAIDS: 921 cases investigated with the OECD method, about 2,000 variables each, and 923 non-crash controls [35]. **[U]** Sources give the number of fatal cases as 100 or 103. ISO 13232-2 defines 7 full-scale configurations and a table of 200 configurations for simulation [36] **[U: annex number]**. ISO 13232 omits ground impact, which is common in both Germany and India [36]. It is written mainly for multibody models and is not regulatory [36]. MADYMO rider models underestimate energy absorption when deformation is large [37].
- **Injury criteria.** The Prasad–Mertz curve maps HIC to AIS4+ risk; HIC=1000 is roughly a 1-in-6 risk [38]. IIHS ties HIC15=700 to about 5 % AIS4+ risk and uses Nij bands of 0.8/1.0/1.2 [38]. These figures come from IIHS protocols; I could not open the FMVSS 208 text (HTTP 403), so the regulatory limits are **[U]**. HIC misses rotational brain injury, and BrIC has been proposed to cover it [38]. Accelerations must be filtered to SAE J211/ISO 6487 classes (CFC60 to CFC1000, each with a minimum sampling rate) [39].
- **What a rigid or multibody engine can claim.** Kinematic proxies are defensible: delta-V, impact speed, head impact speed and location, throw distance and rest positions. Treat HIC and Nij as **indicative only**, and compute them only from time-resolved accelerations filtered to J211. Even MADYMO is weak at predicting individual head impacts [11]. An impulse model does not resolve the crash pulse [4].

## 3. Experiment methodology the lab UI should support

- **Design of experiments and parameter sweeps.** Full factorial, Latin hypercube and Sobol sequences. Morris screening first, then Sobol S1/ST indices with confidence intervals; SALib is a reference implementation [40]. Monte Carlo propagation of input uncertainty (mass, friction, stiffness, posture).
- **Replications and stopping rules.** Seed-controlled replications, confidence intervals on every output, and a stop rule based on the width of the confidence interval. openPASS shows the pattern of determinism plus stochastic variation [24].
- **Credibility tied to context of use.** ASME V&V 40 scales the required verification, validation and uncertainty quantification to the risk of the decision the model supports [42]. The UI should carry that "context of use" label with each result.
- **Comparison metrics.** ISO/TS 18571:2024 (corridor, phase, magnitude, slope) and CORA [41]. Experts agree with ISO on shape and phase, but with CORA on magnitude, so the recommended score combines the two [41].
- **Probes and data.** Channels named with ISO-MME codes [43], sampling and filtering per J211 [39], scalars stored alongside time histories. Export to CSV, Parquet and HDF5 is my design recommendation, not something these sources prescribe.
- **Provenance.** Each result should record the engine commit, model and parameter versions, seed, scenario hash, and tyre and human-model versions.

## 4. Multi-fidelity coupling

- **Pipeline.** Traffic simulation produces trajectories. Surrogate safety measures pick out conflicts: SUMO's SSM device [45] or FHWA's SSAM, which found significant correlation with real crashes but about 20,000 conflicts per crash [45]. Explicitly simulated driver errors turn some conflicts into crashes [46]. Each crash then goes to a detailed solver. GIDAS PCM is the standard handoff format: up to 5 s before impact, two participants, aimed at CarMaker, ASM and CarSim; its libraries are built for German roads [47].
- **Co-simulation.** FMI 3.0 for exchanging model units (FMUs) and SSP 2.0 for system structure and parameters [44]. The reference pattern for crash-plus-occupant work is PC-Crash coupled to MADYMO [4].
- **Keeping the tiers consistent:**
  1. Hand off a window of state before contact, not the contact instant [47].
  2. Use the same mass, inertia, geometry and friction in every tier.
  3. Check momentum and energy balance at each handoff.
  4. Tag every output with the tier that produced it.
  5. Validate the *distribution* of generated crashes against in-depth data. Crashes synthesised from near-crashes were less severe than real reconstructed crashes [48]. Real crashes alone give limited statistical power [48]. P.E.A.R.S. accepts both bases, real and synthetic [48] **[U: which document]**.
- **Taiwan gap.** I found no in-depth Taiwan programme comparable to MAIDS. The national police-reported dataset has known problems with its injury-severity field and has to be linked to health-insurance records [51] **[U]**.

## 5. Recommended "lab mode" capabilities, in priority order

1. **Provenance manifest** (seed, commit, parameter hash, model versions) attached to every run. *Can another lab reproduce this result exactly?*
2. **Experiment designer** (factorial, Latin hypercube, Sobol, Morris) with replications and confidence intervals [40]. *Which inputs (friction, speed, posture) drive throw distance or delta-V, and how confident are we?*
3. **Validation harness and library of reference cases**: staged car-to-car collisions [1][2], Wood/Searle throw corridors [34], friction stop tests [33], NHTSA signals [29]. Scored with CORA magnitude plus ISO 18571 shape and phase [41]. *Does the engine still reproduce the benchmarks after each change?*
4. **Applicability label on every output** (validated / indicative / out of scope), following V&V 40 [42]. *Can a given HIC value be trusted at this fidelity?*
5. **J211-filtered probes with ISO-MME channel names** [39][43]. *Do simulated pulses compare like-for-like with test data?*
6. **Uncertainty propagation** (Monte Carlo over masses, restitution, friction). *What is the speed interval consistent with the evidence at the scene?*
7. **Reconstruction mode**: an inverse optimiser that fits rest positions and marks, in the style of the PC-Crash Optimizer [2]. *What pre-impact speeds best explain the physical evidence?*
8. **Conflict-to-crash export** (SSM to PCM-like state windows to the detailed solver) [45][47]. *How do traffic conflicts convert into crash severities?*
9. **ISO 13232 configurations (7 full-scale + 200 for simulation) plus ground-impact cases** [36]. *How does scooter-rider injury exposure differ from the European configurations?*
10. **Explicit injury-model tier**: kinematic proxies by default, HIC and Nij only as indicative, and an export hook to MADYMO or finite element models [4][11]. *Which cases justify running a human body model?*
11. **OpenSCENARIO, OpenDRIVE and OSI import/export** [27]. *Can scenarios be cross-validated in esmini, CARLA or CarMaker?*
12. **FMI 3.0 / SSP slot** for a tyre or vehicle-dynamics unit [44][17]. *Does switching Fiala to MF or FTire change the outcome?*
13. **Sensor and weather validation against chamber data**: CEREMA fog visibility 10–100 m and rain 15/33/55 mm/h, plus other fog-chamber benchmarks [49]. *Does simulated lidar degradation match measured degradation?*
14. **Euro NCAP AEB motorcyclist scenarios** (7 types) as presets [50]. *How do driver-assistance functions perform against Taiwan-style scooter conflicts?*

## References
1. https://saemobilus.sae.org/content/960885
2. https://saemobilus.sae.org/content/2000-01-0849
3. https://saemobilus.sae.org/content/960886
4. https://saemobilus.sae.org/content/2000-01-0471
5. https://saemobilus.sae.org/papers/validation-pedestrian-collision-reconstruction-using-pc-crash-multibody-pedestrian-model-2025-01-8681
6. https://www.scribd.com/document/509080499/apendix-1 (vendor)
7. https://saemobilus.sae.org/papers/sensitivity-analysis-virtual-crash-simulation-software-using-design-experiments-doe-2025-01-8693
8. https://saemobilus.sae.org/papers/validation-several-reconstruction-simulation-models-hve-scientific-visualization-environment-960891
9. https://www.sae.org/publications/technical-papers/content/2004-01-1207/
10. https://bast.opus.hbz-nrw.de/files/447/Validation_of_Human_Pedestrian.pdf
11. https://informahealthcare.com/doi/ref/10.1080/15389588.2015.1067803 [U: which Shang paper this URL is]
12. https://cdn.euroncap.com/media/64072/tb-024-pedestrian-human-model-certification-v30.pdf ; https://cdn.euroncap.com/cars/assets/CP_540_Pedestrain_Human_Model_Certification_v4_2_260325cbf8.pdf ; https://iit.comillas.edu/publicacion/mostrar_publicacion_congreso.php.en?id=12191
13. https://cdn.euroncap.com/media/53192/development-of-a-procedure-to-compare-kinematics-of-human-body-models-for-pedestrian-klug.pdf
14. https://dynalook.com/conferences/11th-european-ls-dyna-conference/pedestrian-safety-head-impact/validation-of-thums-human-model-throw-distance-in-pedestrian-accident-scenarios
15. https://saemobilus.sae.org/content/2009-01-0452
16. https://ieeexplore.ieee.org/document/9730866
17. https://ipg-automotive.com/en/products-solutions/software/interfaces-and-standards
18. https://www.vi-grade.com/en/products/vi-carrealtime/
19. https://www.cosin.eu/wp-content/uploads/ftire_model.pdf
20. https://go.fisita.com/store/papers/FISITA2014/F2014-IVC-069
21. https://mathworks.com/matlabcentral/fileexchange/63618-mfeval
22. https://saemobilus.sae.org/content/2021-01-0935/
23. https://saemobilus.sae.org/content/2004-01-1064
24. https://openpass.eclipse.org/about/ ; https://wiki.eclipse.org/images/d/d8/Openpass_at_a_glance.pdf
25. https://www.github.com/esmini
26. https://arxiv.org/pdf/2010.06580 ; https://arxiv.org/pdf/2107.04164
27. https://www.asam.net/standards/detail/osi/ ; https://asam.net/standards/detail/openscenario-xml/ ; https://www.asam.net/project-detail/asam-opendrive-v180/
28. https://arxiv.org/pdf/2502.01894 ; https://arxiv.org/html/2312.12772v1 [U: which paper makes the lidar-intensity point]
29. https://catalog.data.gov/dataset/vehicle-crash-test-database ; https://static.nhtsa.gov/esv/pdf/ESV/Proceedings/28/ESV26-239_CTD-WEBSAT.pdf
30. https://www.euroncap.com/media/79880/tb-021-data-acquisition-and-injury-calculation-v41.pdf
31. https://saemobilus.sae.org/papers/a-method-quantifying-vehicle-crush-stiffness-coefficients-920607 ; https://jsheld.com/uploads/Vehicle-Frontal-Crush-Stiffness-Coefficients-Trends.pdf
32. https://sae.org/publications/technical-papers/content/850255/
33. https://saemobilus.sae.org/papers/tire-friction-comparison-three-tire-types-2013-01-0783 ; https://saemobilus.sae.org/content/2000-01-1314 ; https://saemobilus.sae.org/content/830612 ; https://saemobilus.sae.org/content/J2505_201008
34. https://saemobilus.sae.org/papers/application-a-pedestrian-impact-model-determination-impact-speed-910814 ; https://hrcak.srce.hr/file/349227 ; https://saemobilus.sae.org/content/2015-01-1418/ ; https://saemobilus.sae.org/papers/examination-pedestrian-throw-models-real-world-wrap-vehicular-impact-a-case-study-2021-01-5086
35. https://maids-study.eu/ ; https://www.maids-study.eu/pdf/MAIDS_MethodologyandProcess.pdf
36. https://cdn.standards.iteh.ai/samples/37422/a9e3c5fe4b44401cab6f40e8a9431ff8/ISO-13232-2-2005.pdf ; https://research.chalmers.se/publication/522226/file/522226_Fulltext.pdf ; https://flore.unifi.it/bitstream/2158/1356852/1/AP_Autoliv_IJC%20preprint.pdf ; https://knowledge.bsigroup.com/products/motorcycles-test-and-analysis-procedures-for-research-evaluation-of-rider-crash-protective-devices-fitted-to-motorcycles-definition-of-impact-conditions-in-relation-to-accident-data
37. https://saemobilus.sae.org/papers/motorcycle-crash-test-modelling-933133 ; https://saemobilus.sae.org/content/1999-01-0719
38. https://www.IIHS.org/media/0256acaf-ba77-4691-94fc-8553c75d650a/dr5MlQ/Ratings/Protocols/archive/measures_frontal_0609.pdf ; https://www.aafs.org/sites/default/files/media/documents/AAFS-2020-D39.pdf ; https://www-nrd.nhtsa.dot.gov/departments/esv/24th/files/24ESV-000272.PDF
39. https://dadisp.com/cfc.htm ; https://support.dtsweb.com/hc/en-us/article_attachments/360054364253
40. https://pypi.org/project/SALib/
41. https://www.iso.org/standard/85791.html ; https://www-nrd.nhtsa.dot.gov/pdf/ESV/Proceedings/25/25ESV-000141.pdf ; https://help.altair.com/compose/help/en_us/topics/compose/cae_cora_iso1857_c.htm
42. https://www.asme.org/codes-standards/publications-information/verification-validation-uncertainty ; https://link.springer.com/chapter/10.1007/978-3-031-48284-7_4
43. https://www.iso-mme.org/forum/download/file.php?id=1630
44. https://fmi-standard.org/docs/3.0 ; https://ssp-standard.org/news/2024-12-20-ssp-2-0-release/
45. https://sumo.dlr.de/wiki/Simulation/Output/SSM_Device ; https://www.fhwa.dot.gov/publications/research/safety/08051/
46. https://arxiv.org/pdf/1808.01878
47. https://vufo.de/en/?p=1678 ; https://bast.opus.hbz-nrw.de/opus45-bast/files/630/31_Schubert_Erbsmehl.pdf
48. https://research.chalmers.se/publication/543009/file/543009_Fulltext.pdf ; https://arxiv.org/pdf/2310.18492v2 ; https://www-nrd.nhtsa.dot.gov/pdf/ESV/Proceedings/25/25ESV-000346.pdf [U]
49. https://arxiv.org/pdf/1912.03874 ; https://arxiv.org/pdf/1912.03251 ; https://mdpi.com/2073-4433/12/6/738
50. https://cdn.euroncap.com/en/car-safety/the-ratings-explained/vulnerable-road-user-vru-protection/aeb-lane-support-motorcyclist
51. https://pmc.ncbi.nlm.nih.gov/articles/PMC5771601 ; https://mdpi.com/1660-4601/20/2/1412 [U: which of these makes the injury-severity point]
