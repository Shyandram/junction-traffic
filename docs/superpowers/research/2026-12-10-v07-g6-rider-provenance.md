# v0.7 T7: rider fall-outcome provenance (G6)

Register: `2026-12-10-v07-g6-rider-provenance.json`. Test: `research/v07/rider-provenance.test.mjs`.
This is provenance only (decisions D10 and U3). No weight, range or line of code changed. `native/core/rider.cpp` and `studio/sandbox/rider.js` are read only; the register pins the sha256 of their weight and launch line ranges, so any later edit fails the test and forces a register update.

## Result

| Status | Rows | Which |
| --- | --- | --- |
| `weight_source_found` | 0 | none |
| `source_not_comparable` | 14 | the 11 outcome-weight cells (W01 to W11) and the 3 speed thresholds (T01 to T03) |
| `unavailable` | 13 | the 13 launch ranges (L01 to L13) |

No free source gives a rider-outcome frequency for any cell of the sandbox table. The cells are defined by closing speed, impact side and the other party. The sources tabulate rider motion for the whole crash sample only, so none of them can stand in for a cell. The 11 weights are the same in C++ and JS (a test compares them cell by cell against the live JS table, and a one-off compile of `rider.cpp` printed the same 90 values over a 6 speed by 3 side by 5 party grid). They stay `[assumed]`.

## What the sources do give

Both tables are all-configuration marginals, single-vehicle crashes included. They are context for the table as a whole, not a source for any row.

| Source | Table | n | Rider did not separate | Vaulted | Fell, tumbled or slid | Stopped near POI |
| --- | --- | --- | --- | --- | --- | --- |
| MAIDS (Europe, 2009) | 5.27, p. 66 | 921 | 98 (10.6%) | 220 (23.9%): 80 rolled, 110 slid, 30 hit an object | 321 (34.9%): tumbled or rolled 116 (+11 then hit an object), slid 154 (+40 then hit an object) | 18 at POI, 78 within 2 m |
| Hurt Vol. I (Los Angeles, 1981) | 8.3.2, p. 176 | 900 | not a category; Table 8.3.3: 107 (11.9%) with no separation | "Vaulted From MC" 240 (26.7%) | "Fell From MC" 233 (25.9%), tumbled or rolled 115 (12.8%), slid to stop 103 (11.4%) | 82 (9.1%) |

Rough reading: the sandbox weights put 70% of a front impact at 5 m/s or more into `thrown_over` (W11). In both samples vaulting is about a quarter of all crashes, which include side impacts, single-vehicle falls and low speeds, so the two figures are not in conflict, but neither supports the 0.7 either. The categories also differ: `fell_with_bike` has no matching source code (the sources separate fell, tumbled and slid).

Other free numbers found, none usable for a row:

- MCCS Final Report printed p. 73, item 27: rider motion code reported only as over- or under-representation by crash type (vaulting under-represented in single-vehicle crashes). Item 28: average distance from impact to rider rest 35 ft over all crash types. That is the end of launch plus slide, not a launch quantity.
- MAIDS Table 5.14, p. 58: PTW impact speed in 10 km/h bins (n=921). No cross-tabulation with rider motion, so the speed thresholds T01 to T03 have no outcome source.
- MAIDS Table 3.4, p. 23: 19 of 921 collision partners were a bicycle or pedestrian, with no outcome split. The pedestrian cells W01 and W02 have nothing.
- MCCS coding manual printed pp. 824 to 826: the definition of variable 27 (16 codes) and 28. No frequencies.
- ESV 27-0132 (Carroll et al.): two full-scale dummy tests; dummy injury measures, no outcome frequencies or throw distance.

## Sources and access dates

All retrieved 2026-12-08 with `curl` or WebFetch, default user agent, nothing about the project sent. sha256 of each opened file is in the register.

| Id | Source | URL | Retrieved | Access |
| --- | --- | --- | --- | --- |
| maids | ACEM, MAIDS Final Report 2.0 (2009), 179 pp. | https://www.maids-study.eu/pdf/MAIDS2.pdf | 2026-12-08 | opened (plain HTTP 200) |
| mccs_report | FHWA-HRT-18-064, MCCS Final Report | https://www.fhwa.dot.gov/publications/research/safety/18064/18064.pdf | 2026-12-08 | opened |
| mccs_coding | FHWA-HRT-18-039, MCCS Vol. 2 Coding Manual | https://www.fhwa.dot.gov/publications/research/safety/18039/18039.pdf | 2026-12-08 | opened |
| hurt1 | Hurt et al. 1981, Vol. I | https://rosap.ntl.bts.gov/view/dot/6450/dot_6450_DS1.pdf | 2026-12-08 | opened (scanned, OCR text) |
| hurt2 | Hurt et al. 1981, Vol. II appendix | https://rosap.ntl.bts.gov/view/dot/5652/dot_5652_DS1.pdf | 2026-12-08 | opened, keyword search found no outcome table |
| esv27_0132 | ESV 27 paper 23-0132, PTW rider dummy | https://index.mirasmart.com/27esv/PDFfiles/27ESV-000132.pdf | 2026-12-08 | opened |
| esv25_0090 | ESV 25-0090, throw distance against speed | https://www-nrd.nhtsa.dot.gov/pdf/ESV/Proceedings/25/25ESV-000090.pdf | 2026-12-08 | HTTP 403 again |
| florence_preprint | IOP preprint, car front and rider throw (MADYMO simulation) | https://flore.unifi.it/retrieve/1e95140a-adc1-4a69-b12c-d94f150175dc/IOP_AP_preprint.pdf | 2026-12-08 | HTTP 403 |

Not pursued, paid or restricted: ISO 13232 (all parts), SAE 2008-01-0164 and 2012-01-0103, Hurt-derived SAE papers. MAIDS covers European riders and mostly L1 and L3 bikes; Hurt and MCCS are US samples (Los Angeles, July 1975 to September 1980; Orange County, CA, with 351 crashes). None is Taiwan.

Correction to the 2026-12-05 survey: it says the MAIDS full report needs registration. The URL above served the whole PDF unauthenticated today (identical bytes to a copy fetched on 2026-11-24). The cover still forbids copying and redistribution, so this register cites tables and quotes only the totals above.

## Why every launch range is `unavailable`

Launch speed fractions, vertical speeds, start heights and pitch and roll rates (L01 to L13) are not reported by any source opened. The sources that would constrain them through throw distance against speed (ESV 25-0090, the Florence preprint) returned 403, and the MCCS rest-distance average is a different quantity. Not retried with other agents. Nothing was filled from memory.

## When a weight may become sourced

Only after the G27 sign-off of an outcome distribution (design: which sample, which categories map to the four sandbox outcomes, how crash configuration is crossed). Then a source that does cross rider motion with impact configuration is needed. Candidates not available free today: the MCCS case data itself (request from FHWA), MAIDS case data (not public), ESV 25-0090 once reachable. Until then the status of W01 to W11 and T01 to T03 stays `source_not_comparable` and L01 to L13 stay `unavailable`.

Out of scope for this register: `rider_slide_mu` 0.65 (`rider.h`), landing speed keep 0.7 and `step_rider` friction, which are not outcome weights or launch ranges.
