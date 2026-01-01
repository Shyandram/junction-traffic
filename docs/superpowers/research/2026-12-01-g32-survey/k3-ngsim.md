# G32 survey K3: NGSIM US-101 as an external check (access, content, data quality, what it can and cannot measure)

Date 2026-12-01. Survey of documentation, metadata and published papers only. No NGSIM trajectory row was downloaded, opened or summarised. No code was changed, nothing was committed.

Tags: [primary] = I read the statement in the document itself (or an official copy of it). [secondary] = quoted in a search snippet, a citing paper or a summary of a page I could not read; not verified at the source. [inference] = my own reading, not a published statement.

## 0. Data discipline record (what I touched)

- Allowed and done: `https://data.transportation.gov/api/views/8ect-6jqj.json` (view metadata, 56,732 bytes); the attachment `US_101_Metadata_Documentation.pdf` of that dataset (13 pages); one aggregate-only SoQL query `$select=count(*)&$where=location='us-101'` (returned a single number, no row); FHWA fact sheet 07030; published papers (Thiemann 2008, Coifman and Li 2017, Coifman and Li 2022, Tian 2016 preprint, Li 2021 preprint, Li 2020 preprint, Keane and Gao preprint).
- Not done: no row-level request of any kind; no `Export`, `rows.csv`, `export.csv` or v3 query; no attachment zip (`Algorithms_and_Reports.zip`, `I-80_*`, `Lankershim_*`, `Peachtree_*`, video zips) was fetched; `research/fixtures/` data not read (the ledger file was read for the entry format only).
- Disclosure: the view-metadata JSON carries pooled column statistics (`cachedContents`: counts, minima and maxima, and top-20 value lists) computed over all four sites together, and a `location` value count for each site. These were visible in my tool output. They are aggregates of the whole table, not trajectories, and nothing from them about I-80 is used in this document. The only figure I use from them is the US-101 row count, which I confirmed with the aggregate query above.
- The I-80 and other-site findings quoted below (for example the 13 percent of overrunning trajectories) are published results from papers, not from data I read. They are quoted as literature and are not transferred to US-101 unless the paper says it applies to US-101.
- One fetch attempt was refused by the auto-mode classifier (`curl -k` against an expired certificate at `www2.ece.ohio-state.edu`). I did not work around it; the claim that depended on it is tagged [secondary].

---

## 1. Access

### 1.1 The dataset and its location column

| Item | Value | Source |
| --- | --- | --- |
| Dataset | "Next Generation Simulation (NGSIM) Vehicle Trajectories and Supporting Data", id `8ect-6jqj`, one table for all four sites | [primary] `https://data.transportation.gov/api/views/8ect-6jqj.json` (fields `name`, `description`) |
| Location column | field name `location`, type text, description "Name of street or freeway" | [primary] same JSON, `columns[]` |
| Values | `us-101`, `i-80`, `lankershim`, `peachtree` (lower case, hyphen) | [primary] same JSON, `location.cachedContents` |
| US-101 row count | 4,802,933 | [primary] aggregate query below returned `[{"count":"4802933"}]` and equals the cached value in the metadata |
| Whole table | 11,850,526 rows, 25 columns | [primary] same JSON (`non_null` of every column) |
| Last data change | `Last-Modified: Fri, 09 Nov 2018 21:54:58 GMT` (HTTP header of the query); `rowsUpdatedAt` 1535394233 = 2018-08-27 | [primary] response header and JSON |

The table is an ordinary Socrata dataset (response headers `X-SODA2-Fields`, `X-SODA2-Types`). The `location` column is the only site key. There is no per-site sub-dataset for the trajectories.

### 1.2 Query that returns US-101 rows only

Verified syntax (aggregate only, the query I ran):

```
GET https://data.transportation.gov/resource/8ect-6jqj.json
    ?$select=count(*)
    &$where=location='us-101'
-> [{"count":"4802933"}]      (HTTP 200, number returned as a string)
```

Row-level form to use after registration (not run):

```
https://data.transportation.gov/resource/8ect-6jqj.csv
    ?$where=location%3D%27us-101%27
    &$order=:id
    &$limit=50000
    &$offset=0            (then 50000, 100000, ... 4800000; 97 pages)
```

- `$where` string literal: single quotes, equality, case sensitive; URL-encode `=` as `%3D` and `'` as `%27`, or let `curl -G --data-urlencode` do it (as I did). [primary for the working form (the count query succeeded); the general quoting rule is [inference] from that, because the SoQL pages on dev.socrata.com I could fetch were SODA3 pages that do not show string-literal examples].
- `$select` can restrict columns, for example `$select=vehicle_id,frame_id,global_time,local_x,local_y,v_length,v_width,v_class,v_vel,v_acc,lane_id,preceding,following,space_headway,time_headway,location`. Keep `location` in the select list so the receiver can assert that every returned row is `us-101`.
- Paging limits: default `$limit` is 1,000 rows; "Version 2.0 endpoints have a maximum `$limit` of 50,000"; "Version 2.1 and 3.0 endpoints have no maximum". [primary] `https://dev.socrata.com/docs/queries/limit` (fetched 2026-12-01). I do not know which of 2.0 or 2.1 serves this dataset, so use 50,000 per page, which is valid for both.
- Stable paging: results are not implicitly ordered; Socrata advises an `$order` clause "or at a minimum `$order=:id`" [secondary: from a search-result summary of `https://dev.socrata.com/docs/paging`; that page returned HTTP 404 to my fetch]. Use `$order=:id`.
- Format: use CSV. In JSON every number is a string (seen in the count result) and every key is repeated on every row; JSON is several times larger. [primary for the string typing; the size ratio is [inference]].
- Size (estimate, not measured): from the column list, a US-101 CSV line is about 100 to 130 bytes, so about 0.5 to 0.6 GB for all 25 columns and about 0.35 GB with the 15 columns above; the JSON form would be roughly 2 to 3 GB. [inference]. No published size exists (the data.gov catalogue record says "Size: not stated"). Measure bytes per row from the first page before committing disk.
- Request pacing: 97 pages. I kept to more than 40 s between requests to this host during the survey; applying the same spacing to the download is about 65 minutes. Socrata recommends an application token for sustained use [recalled, unverified]; none is needed for a one-off pull at this spacing.
- Guard (recommended): after each page, assert `set(location) == {'us-101'}`; if any other value appears, stop and delete the page file and report to the controller. Also assert the final row total equals 4,802,933.

### 1.3 Routes that must not be used (they deliver I-80 rows)

- The "Export" button, `https://data.transportation.gov/api/v3/views/8ect-6jqj/export.csv?accessType=DOWNLOAD`, `.../query.json?accessType=DOWNLOAD`, `.../query.xml?accessType=DOWNLOAD`, and `api/views/8ect-6jqj/rows.csv`: all deliver the whole table (all four sites). [primary for the three v3 URLs: listed as the CSV, JSON and XML distributions on `https://catalog.data.gov/dataset/next-generation-simulation-ngsim-vehicle-trajectories-and-supporting-data`; the catalogue states it covers all four study areas].
- Any `/resource/8ect-6jqj.*` request without a `location` filter. A typo in the filter value returns zero rows (safe); a wrong operator such as `location!='lankershim'` would return I-80. Use only the equality form above.
- Attachment zips on the same dataset (`Algorithms_and_Reports.zip`, which holds reports for all sites, and the per-site zips). Not needed; do not fetch.

### 1.4 Licence and attribution

- Licence: Creative Commons Attribution | Share Alike 3.0 Unported, `licenseId` `CC_30_BY_SA`, terms `http://creativecommons.org/licenses/by-sa/3.0/legalcode`. [primary] metadata JSON, fields `licenseId` and `license.termsLink`, read 2026-12-01 (same value the registry recorded for I-80 on 2026-11-25). The data.gov catalogue record repeats it. [primary]
- Attribution text from the metadata field `attribution`: "U.S. Department of Transportation Intelligent Transportation Systems Joint Program Office (JPO) -- Recommended citation: "U.S. Department of Transportation Federal Highway Administration. (2016). Next Generation Simulation (NGSIM) Vehicle Trajectories and Supporting Data. [Dataset]. Provided by ITS DataHub through Data.transportation.gov. Accessed YYYY-MM-DD from http://doi.org/10.21949/1504477"". [primary]
- Inconsistency to flag. The dataset's own attachment `US_101_Metadata_Documentation.pdf` (metadata date 2016-04-08, from Noblis) says users "must register through the USDOT Research Data Exchange (RDE) portal (https://www.its-rde.net/)" and lists user constraints including "To refrain from duplication and dissemination of the data and data processing tools to third parties" and to cite the RDE with the access date. [primary: that PDF, sections "Access Constraints" and "User Constraints"]. The Socrata page, which is the live distribution, states CC BY-SA 3.0 and no registration. I read the live licence field as controlling, and the PDF as a legacy RDE-era text; this is [inference] and not legal advice. Practical consequence for the project: keep the raw rows out of git and out of any published artifact, publish only summary numbers with the attribution above, and if a derived table of rows is ever published it must carry CC BY-SA 3.0 (ShareAlike). Controller to confirm.
- The metadata JSON has no per-site licence. The licence of the table is the licence of the US-101 slice.
- The ledger entry for I-80 cites "doi.org/10.21949/1504477". I did not resolve that DOI (no data fetch); it is the string in the official attribution field.

### 1.5 Other official mirrors and whether they bundle sites

| Place | What it is | Bundles all sites? | Usable for US-101 only? |
| --- | --- | --- | --- |
| `data.transportation.gov/d/8ect-6jqj` (ITS DataHub) | the table above | yes, one table, filterable by `location` | yes, only through the filtered API call |
| `catalog.data.gov/dataset/next-generation-simulation-ngsim-vehicle-trajectories-and-supporting-data` | catalogue record; links to the same three whole-table exports; "Dataset and distribution records updated November 02, 2026"; no DOI; no size | yes | no |
| `data.transportation.gov/d/i5zb-xe34`, "Next Generation Simulation (NGSIM) Open Data" (catalogue: `catalog.data.gov/dataset/next-generation-simulation-ngsim-open-data`) | a Socrata "story" (landing article): `viewType` story, no columns, no attachments, `licenseId` CC_30_BY_SA; describes the datasets and how to cite them | n/a (no data) | n/a |
| `ops.fhwa.dot.gov/trafficanalysistools/ngsim.htm` | FHWA page: says the data are "freely available for download" from the ITS Public Data Hub (`https://its.dot.gov/data/`) and links per-site fact sheets only (US-101 fact sheet 07030) | n/a | no separate data link [secondary: summary of the page from the fetch tool] |
| `fhwa.dot.gov/publications/research/operations/07030/07030.pdf` | the US-101 fact sheet (January 2007); also copied at `rosap.ntl.bts.gov/view/dot/38724/dot_38724_DS1.pdf` | n/a | documentation only |
| `data.transportation.gov/d/4qzi-thur` "NGSIM Program US-101 Videos" | separate dataset, US-101 videos only | no | yes, but video is not needed |
| Legacy RDE `its-rde.net`, per-period files `trajectories-0750am-0805am`, `-0805am-0820am`, `-0820am-0835am` | the older per-period distribution (3 trajectory files per site, TXT original, CSV converted) | per period, US-101 only | availability today unverified; TXT is the original, CSV the converted form per the PDF |
| `doi.org/10.57702/yt89u410` "NGSIM US-101 and I80 data sets" (TIB research-data service) | third-party mirror | yes (US-101 and I-80 together) | no |
| figshare collection 6777810 (FollowNet) | already registered as I-80 holdout | NGSIM I-80 plus highD | no |
| Kaggle, GitHub and other copies | not checked; commonly the whole four-site CSV [recalled, unverified] | likely | no |

Conclusion: the only route that satisfies the I-80 prohibition is the server-side filtered Socrata call in section 1.2 (or, if the legacy RDE per-period files are still reachable, those US-101 files).

---

## 2. Content of the US-101 study

All from the US-101 metadata PDF and the FHWA fact sheet [primary] unless marked.

- Site and date: southbound US-101 (Hollywood Freeway), Los Angeles, collected 2005-06-15 (single day). The metadata PDF "Range of Dates 20050608 to 20050622" belongs to the loop-detector file, not the trajectories.
- Length: about 640 m (2,100 ft). Eight synchronised cameras on a 36-story building (10 Universal City Plaza). Trajectories transcribed by NG-VIDEO with manual transcription for vehicles that auto-detection missed.
- Lanes: five mainline lanes throughout (lane 1 leftmost, lane 5 rightmost); lane 6 = auxiliary lane between the Ventura Boulevard on-ramp and the Cahuenga Boulevard off-ramp; lane 7 = the Ventura on-ramp; lane 8 = the Cahuenga off-ramp. (Column description of `lane_id`.) The fact sheet adds that the auxiliary lane is present only "through a portion of the corridor". A ramp meter at Ventura (timing sheet in the zip) controls the on-ramp. [primary]
- Periods: 07:50 to 08:05, 08:05 to 08:20, 08:20 to 08:35 (45 min, three 15-min files), "buildup of congestion, or the transition between uncongested and congested conditions, and full congestion during the peak period".
- Sampling: every 0.1 s (10 Hz). [primary] The Thiemann paper says dt = 0.1 s for the I-80 and US-101 sets. [primary]
- Vehicles: 6,101 trajectories on US-101 [primary: Thiemann et al. 2008, introduction; repeated by Li 2021 "at least 6101 trajectories collected for US Highway 101, yet only 397 of them are those of on-ramp vehicles" [primary: arXiv 2108.10397 text]]. Only vehicles that traversed the whole section are recorded; vehicles already inside at the start, or still inside at the end, are absent (so `preceding = 0` and `following = 0` at the section ends and on the ramps). [primary: metadata PDF, `Preceding` and `Following` descriptions]
- Columns of the Socrata table (the 18 trajectory columns are in the 2016 PDF; the table has 7 more, used only by the arterial sites):

| Column | Unit and meaning |
| --- | --- |
| `vehicle_id` | integer, ascending by entry time; "REPEATS ARE NOT ASSOCIATED" (the table description) |
| `frame_id`, `total_frames` | frame number; number of frames of that vehicle in the file |
| `global_time` | epoch time in ms (UTC, must be shifted to US Pacific time) |
| `local_x` | lateral coordinate of the front centre of the vehicle, feet, from the left edge of the section |
| `local_y` | longitudinal coordinate of the front centre, feet, from the entry edge |
| `global_x`, `global_y` | feet, California State Plane (the PDF says "Zone 5"; the table column says "CA State Plane III", NAD83): a naming inconsistency, irrelevant for G32 |
| `v_length`, `v_width` | feet |
| `v_class` | 1 motorcycle, 2 auto, 3 truck |
| `v_vel` | ft/s |
| `v_acc` | ft/s2 |
| `lane_id` | 1 to 5 mainline, 6 auxiliary, 7 on-ramp, 8 off-ramp (US-101) |
| `o_zone`, `d_zone` | origin 101 to 111 and destination 201 to 211 zones |
| `preceding`, `following` | vehicle id of the lead and following vehicle in the same lane; 0 = none |
| `space_headway` | feet, front centre to front centre of the leader (not a bumper gap: subtract the leader length) |
| `time_headway` | seconds = space headway divided by own speed; 9999.99 when the speed is zero |
| `int_id`, `section_id`, `direction`, `movement` | Lankershim-only fields; ignore for US-101 |
| `location` | `us-101` |

Units: all feet; 1 ft = 0.3048 m exactly.

Other US-101 documents inside the dataset (not fetched): CAD diagrams, ortho photos (0.25 ft pixel, 2.5 ft relative accuracy), GIS files, PeMS loop-detector data (5 stations, 11 weekdays, "most of the detector data is imputed"), ramp-meter timing, three PDF data-analysis reports with 100-ft, 5-min, per-lane aggregates and lane-change counts. [primary: metadata PDF]

---

## 3. Known data quality problems

### 3.1 Producer statement

- "Attribute Accuracy: No accuracy assessment has been performed for the data set." and "The USDOT does not make any claims regarding data completeness. There may be gaps in the data provided." [primary: metadata PDF, Data Quality Information]
- Yet in the trajectory section: "The X accuracy of this data set is estimated at around 2 feet and the Y accuracy is estimated at around 4 feet." (about 0.61 m lateral and 1.22 m longitudinal; no confidence level, and the same sentence appears for each of the three periods). [primary: same PDF] These are the only official accuracy figures; treat them as an order of magnitude, not as a measured bound.

### 3.2 Speed and acceleration noise

- Thiemann, Treiber and Kesting (2008): velocity and acceleration "seem to have been numerically derived from the tracked vehicle positions without any processing"; in the later I-80 and US-101 sets "approximately 10% [of accelerations] are beyond +-3 m/s2"; the velocity distribution is "very spiky" (velocities snap to values about 0.7 m/s apart, which at dt = 0.1 s would imply 7 m positional accuracy, so the spikes are suspected to come from post-processing). Their Fig. 2 uses a US-101 trajectory and the 07:50 to 08:05 US-101 file. [primary: arXiv 0804.0108, section "Extracting the Velocity and Acceleration Information"]
- Li et al. (2020 preprint) on the US-101 07:50 to 08:05 file: "accelerations exceeding +-3 m/s2 constitute over 11% of all the reported accelerations". [primary: arXiv 2010.05440, "Data Filtering"]
- Coifman and Li (2017), across all four NGSIM sets: "each one has between 8% and 15% of samples with acceleration over 10 ft/s2"; "I-80 and US-101 have the magnitude of acceleration truncated at 11.2 ft/s2" (3.41 m/s2). [primary: Transportation Research Part B 105, section 2.1; copy at `https://ceg.osu.edu/sites/default/files/2022-06/Coifman_and_Li_2017.pdf`] Consequence: raw `v_acc` can never show braking harder than 3.41 m/s2 on US-101, and values near the clip are artefacts.
- Same paper: raw speeds are "piecewise constant speeds punctuated by brief periods of large acceleration"; "very few drivers ever maintain a constant speed below 10 ft/s except when stopped", yet raw tracks sit at constant 5 ft/s or less for 5 s or more; "each one exhibits time series acceleration curves that are consistent with" this pattern (so the finding is stated to hold for US-101 too, but it was demonstrated only on I-80). The cause given: at low speed the tracker "frequently linearly interpolates the trajectories between two points in space observed many seconds apart". [primary]

### 3.3 Collisions and overlaps

- On I-80 camera 6 (first 15 min): "Across the entire I-80 data more than 13% of the trajectories overrun their leader" after subtracting vehicle length from the front-bumper position ("Clearly there were not 747 vehicular collisions"). Re-extraction shows real vehicles stopped while the raw trajectory kept creeping, then overran the real leader. [primary: Coifman and Li 2017, sections 2.1 and 3] The paper quantifies this for I-80 only. I found no published count of overlaps for US-101. Thiemann et al. had already "identified the collision problem" in the NGSIM data (named by Coifman and Li; the Thiemann text speaks of times-to-collision and small gaps, with 1.7 percent of US-101 and I-80 points below 1 m gap or 0.1 s time gap removed). [primary: both]
- Because the US-101 trajectories come from the same pipeline, expect the same failure in the 08:05 to 08:35 congested periods. [inference]. This must be measured on US-101 after acquisition (count leader overruns using length) before any gap statistic is used; that is a data-quality check, not a fit.

### 3.4 Lane and vehicle id problems

- Raw `lane_id` problems on US-101: Zhang et al. (2024, Computer-Aided Civil and Infrastructure Engineering, "Deep spatial-temporal embedding for vehicle trajectory validation and refinement") are summarised as finding that US-101 has more lane-assignment problems than I-80, most pronounced for lane 4 in 07:50 to 08:05. [secondary: search-result summary; the Wiley page returned HTTP 403]
- Coifman and Li 2017 found, on I-80, motorcycles lane-splitting but assigned to one lane, and shoulder-driving vehicles assigned to lane 6 that should have been lane 9. [primary; I-80 only]
- Vehicle-id relabelling after a lane change is documented on I-80 [secondary: arXiv 2201.04755 per search summary]; the table description itself says repeats are not associated. No US-101 count found.
- Thiemann et al.: of 1,231 lane changes found in the I-80 and US-101 sets, 126 had undefined start or end because of "vehicle dimension detection errors or vehicle tracking errors, both leading to a trajectory where the vehicle drives on the lane boundary for some time" (about 10 percent). [primary]
- Coifman and Li 2022 add a camera-boundary error: on I-80 "the successive cameras overlapped by up to 2 m" although the NGSIM team believed there was no gap and no overlap. [primary: IEEE TITS 23(9), 16227; I-80 only]. US-101 has eight cameras, so camera seams are probable; not documented for US-101. [inference]

### 3.5 Reconstruction work: does it cover US-101?

| Work | Dataset | Covers US-101? |
| --- | --- | --- |
| Montanino and Punzo 2013, TRR 2390 "Making NGSIM Data Usable for Studies on Traffic Flow Theory: Multistep Method for Vehicle Trajectory Reconstruction" | method applied to one I-80 trajectory and then to the I-80 set (SAGE abstract) | no [secondary: summary of the abstract; paper behind a paywall] |
| Montanino and Punzo 2015, Transportation Research Part B 80:82-106 "Trajectory data reconstruction and simulation-based validation against macroscopic traffic patterns" | "applied to one NGSIM I80 dataset" (IDEAS abstract page) | no [primary for the abstract text] |
| The reconstructed set that later papers use | 2,037 vehicles, with 158 on-ramp merges, I-80 (first 15 min) [primary: Keane and Gao, arXiv 1904.08395, section 3.2 and its Fig. 1 captions "NGSIM I-80"]; hosted at www.multitude-project.eu [secondary] | no |
| Punzo, Borzacchiello and Ciuffo 2011, Transportation Research Part C 19(6):1243-1262 "On the assessment of vehicle trajectory data accuracy and application to the NGSIM program data" | "jerk analysis, consistency analysis, and spectral analysis" applied to "the complete set of NGSIM databases" (JRC abstract page) | the abstract says all sets; which sites carry the figures is not stated [secondary; no numbers read] |
| Coifman and Li 2017, Transportation Research Part B 105:362-377 | manual re-extraction of I-80 camera 6, 04:00 to 04:15 | no, I-80 only (their general review sentences in 3.2 cover all four sets) [primary] |
| Coifman and Li 2022, IEEE TITS 23(9) | I-80 video, plus CityFlow and UA-DETRAC | no [primary] |
| Thiemann et al. 2008 | smoothing and lane-change analysis on the Prototype, I-80 and US-101 sets, figures with US-101 files | yes (pooled with I-80 for the statistics) [primary] |

So no published reconstruction of the US-101 trajectories was found. For US-101 the practical recourse is smoothing (Thiemann) with the limits of 3.2 to 3.4. A search for a "reconstructed US-101" set returned nothing [negative finding, one search].

### 3.6 Recommended smoothing, and what 10 Hz does and does not give

- Smoothing used on this very data: symmetric exponential moving average with kernel exp(-|t|/T) and widths "Tx = 0.5 s, Tv = 1 s, and Ta = 4 s" for positions, velocities and accelerations (velocity must be smoothed more than position, acceleration more than velocity); boundary handling by shrinking the window. Chosen because a large position width "will significantly smear out the trajectory leading to larger lane change durations". [primary: Thiemann 2008, eq. 5 and text]
- Alternatives in the literature: Montanino and Punzo multistep filter (I-80); Coifman and Li 2017 Savitzky-Golay filter on moving periods, speed set to zero on stopped periods, cubic spline through the transitions (applied to their re-extracted I-80 positions) [primary]. Coifman and Li also warn that after any cleaning "erroneous but feasible maneuvers remain".
- What I would trust at 10 Hz on US-101 [inference, resting on 3.1 to 3.5]:
  - Lane-change timing and duration at the roughly 1 s level, from `lane_id` or lateral crossings, with the caution on lane id (3.4).
  - Smoothed speed profiles at about 1 s resolution; speed changes over several seconds; wave propagation in the speed field.
  - Headway and spacing statistics averaged over many events, if leader overruns are flagged and removed first; Y accuracy about 1.2 m is large against bumper gaps of 2 to 5 m in jams.
- What I would not trust:
  - Raw `v_acc` (clipped at 3.41 m/s2, stair-stepped), instantaneous acceleration, and jerk.
  - Reaction delays below about 1 s: to illustrate, white position noise sigma passed through a second difference at dt = 0.1 s gives an acceleration noise of sqrt(6) sigma/dt2 = 245 sigma per second squared, so even sigma = 0.1 m gives 24 m/s2 before smoothing; with the smoothing widths above the time resolution of braking onset is about the width Ta = 4 s down to Tv = 1 s. A 0.4 s detection time and 0.75 s brake delay (K2, R157) therefore cannot be measured as such. (Illustration of white-noise propagation only; the real errors are autocorrelated.)
  - Standstill and creep behaviour (below about 5 ft/s), and any minimum-gap statistic.
  - Vehicle length and width of individual vehicles; motorcycle class (lane-splitting, 3.4).
  - Anything lateral at sub-lane scale (section 4.4).

---

## 4. What G32 can measure from US-101, and how

For each: the event, published extraction method, minimum data quality, papers on US-101.

### 4.1 Cut-in events and the new follower's response

- Event definition (typical): a vehicle whose `lane_id` changes into lane L at frame t_lc, becoming the `preceding` of the vehicle that was behind the gap; that vehicle is the new follower. Metrics: net gap and THW at t_lc, minimum THW and TTC after t_lc, peak deceleration of the new follower, time for its headway to return to its pre-cut-in level (relaxation).
- Published extraction on NGSIM:
  - Thiemann et al. 2008: lane-change event = change of the lane index; discard lane changes closer than 5 s to another one and those where the vehicle rides a boundary; take a 20 s window around t_lc in relative time and lateral position; define start as the time the vehicle first intrudes the destination lane and end as the time it completely left the source lane. Result on I-80 and US-101 pooled, 1,231 lane changes (1,105 usable): duration 4.01 +- 2.31 s mean and SD, mode about 3 s; the speed difference between the destination-lane leader and the source-lane leader rises by about 1 m/s before the change (anticipation). Time gap and inverse-TTC distributions conditioned on speed ranges, with points closer than 3 s to a lane change removed and filters s >= 1 m, T >= 0.1 s. [primary]
  - Relaxation after a lane change: Leclercq, Chiabaut, Laval and Buisson, "Relaxation phenomenon after lane changing: experimental validation with NGSIM data set", Transportation Research Record 1999 (2007), 79-85 [secondary: citation seen in Keane and Gao; which NGSIM site is used is not confirmed]; Zheng, Ahn, Chen and Laval 2013, Transportation Research Part C 26:367-379 (anticipation, relaxation, behavioural change of the immediate follower) [secondary: data source not confirmed]; Keane and Gao (arXiv 1904.08395) formulate relaxation on the reconstructed I-80 data. None of the three could be confirmed to use US-101.
- Minimum quality: lane-change onset good to about 0.5 s (kernel width Tx), gap measurable only to about 1.2 m (Y accuracy), follower deceleration only as a smoothed value over 1 to 4 s. So G32 can compare the distribution of post-cut-in follower peak deceleration (smoothed), minimum THW at t_lc and relaxation time constants of the order of 5 to 20 s, but not reaction delay.
- US-101-specific papers that analyse cut-in or lane-change interaction: Thiemann et al. 2008 (above, pooled). I found no peer-reviewed paper that isolates "new follower response to a cut-in" on US-101 alone; one student repository extracts cut-ins from US-101 with a "less than 30 m ahead" rule [secondary, not peer reviewed]. A Chalmers thesis on scenario extraction from NGSIM mentions partitioning "manually by only extracting the time frame around the lane-change behavior" [secondary]. This is a literature gap: G32 would define its own detector and report its thresholds, as a derived statistic, not as a reproduction of a published figure.

### 4.2 Lane changes and the target-lane follower's reaction

Same extraction as 4.1, taken for all lane changes, split by discretionary (mainline to mainline, lanes 1 to 5) and mandatory (lane 7 or 6 to the mainline, or lane 5 to 8). The 07:50 to 08:05 file is the least congested of the three. [inference from the period description] Minimum quality: as above; on US-101 add a check that `lane_id` agrees with `local_x` against lane edges, because of the lane assignment problems in 3.4.

### 4.3 Hard-braking waves

- Method: speed time series after smoothing (Tv about 1 s), wave speed from the time-space plot, amplitude as speed drop; oscillation selection criteria in Tian, Jiang, Jia, Gao and Ma (arXiv 1505.05941, "Empirical analysis and simulation of the concave growth pattern of traffic oscillations", published in Transportation Research Part B [venue recalled]): US-101 leftmost lane only "to minimize the impact of bottlenecks", the formation process of the oscillation must be included, the leader's speed as steady as possible, jams propagating from downstream excluded, lane-changing vehicles excluded. [primary: section 2.1]
- Other: Zheng, Ahn, Chen and Laval 2011, Transportation Research Part B 45(9):1378-1388 (53 oscillation cases, wavelet transform; origin lane-change or car-following). Keane and Gao cite it as examining I-80, with 16 of 18 oscillations triggered by lane changes, and another site with 12 of 35. [secondary]. A later paper by the same group is said to analyse five oscillations on US-101 [secondary; this is probably the Tian paper above].
- Minimum quality: speed to about 1 m/s after smoothing; excludes stand-still creep (3.2). Amplitudes beyond the 3.41 m/s2 clip must come from smoothed positions, not from `v_acc`.

### 4.4 Lateral position within the lane, drift and neighbour response

- The data hold `local_x` (front-centre lateral position, feet). Estimated X accuracy is about 2 ft (0.61 m) [primary: PDF], with no accuracy assessment performed. The reference threshold in UN R157 for treating a lateral shift as a cut-in is 0.375 m (K2). A 0.375 m drift is smaller than the stated X accuracy, and Thiemann found the lateral smoothing width "very critical" even for full lane changes (3 to 4 s long). Coifman and Li 2022 show that lateral position can be re-extracted from the video with a spatiotemporal slice, which needs the video and is out of scope.
- Verdict: US-101 cannot measure within-lane drift of a neighbour or the response to a 0.3 to 1.0 m partial intrusion. It can measure complete lane changes and, coarsely, aborted or slow lane changes (vehicle straddling the lane boundary for a few seconds). [inference]
- Papers: none found that measure within-lane lateral drift on US-101.

### 4.5 Merging at the on-ramp and the auxiliary lane

- US-101 is the NGSIM merge site: the FHWA fact sheet states "NGSIM researchers used the US 101 dataset to develop and validate a new driver behavior model, the Cooperative/Forced Freeway Merge model" with explicit driver cooperation. [primary: fact sheet 07030, "Benefits"] The corresponding academic papers are Choudhury, Ramanujam and Ben-Akiva, "Modeling Acceleration Decisions for Freeway Merges", Transportation Research Record 2124 (2009) [secondary: seen in a search result; the record is said to use US-101] and the MIT thesis work on merge gap acceptance (normal, forced and cooperative lane changing) [secondary]. A ResearchGate record "NGSIM Cooperative Lane Changing and Forced Merging Model" reports 414 merging vehicles from the Ventura on-ramp [secondary, not opened: HTTP 403]; Li 2021 reports 397 on-ramp trajectories of 6,101 [primary: arXiv 2108.10397]. The two counts differ by filters. [inference]
- Methods: lane 7 (or 6) to lane 5 transitions as events; lead and lag gap at the change from `preceding` and `following` and lengths; lag-vehicle reaction (yielding) from its smoothed speed; gap acceptance by lead and lag gap with rejected gaps. A secondary report: for mandatory 6-to-5 changes drivers "typically accepted lead gaps below about 0.6 seconds when the target gap was 1-2 seconds" [secondary: a paper citing NGSIM, title not identified].
- Minimum quality: lane 6/7 labels and ramp geometry are in the dataset description; the sample is about 400 events in 45 min on one day; gaps need the Y accuracy caveat.

---

## 5. What NGSIM US-101 cannot give G32 (matrix cells it does not cover)

The G32 matrix is who causes the event x which event x who reacts (realism-goals G32 row). Coverage from US-101:

| Cell | Covered? | Why |
| --- | --- | --- |
| Side vehicle changes lane into the gap, rear vehicle reacts (cut-in), human drivers | yes, partial | 4.1; congested and transition regimes only; response resolved to about 1 s |
| Lead vehicle brakes, follower reacts, at jam speeds | yes, partial | 4.3; braking mild (below about 3.4 m/s2 clip in raw data; smoothed even lower) |
| Merge at the on-ramp, lag vehicle yields | yes, partial | 4.5; about 400 events |
| Lead vehicle stopped in the lane because of the jam | weak | stop-and-go only, and stops are poorly tracked (3.2, 3.3) |
| Lateral drift of a neighbour (0.3 to 1.0 m) and the response | no | accuracy about 0.6 m (4.4) |
| Emergency braking (comfortable-to-emergency range, 5.8 m/s2 and above, K2) | no | congested stop-and-go only; no event of that type is expected on a day with a 45-min peak; raw acceleration clipped |
| Tyre blow-out, loss of control, spinning | no | none in the data, and a 45-min sample cannot contain them |
| Breakdown stopped in a lane, debris, accident scene, secondary crash | no | no incident is documented in the dataset descriptions (no mention in the PDF or the fact sheet) |
| Collisions (own or others') | no | real collisions are not recorded; the trajectory "collisions" are tracking errors (3.3) |
| Oncoming traffic, pedestrians, motorcycles beside cars, two-wheeler filtering | no | one-way freeway, no pedestrians; motorcycles are class 1 and their lane-splitting is mis-assigned (3.4) |
| Free-flow high-speed regime, long free-flow headway distribution | weak | the 07:50 to 08:05 file is the transition from uncongested to congested; the dataset is a congested peak |
| Signalised or arterial interaction | no | other NGSIM sites (Lankershim, Peachtree) are out of scope |
| Automated or L1+ vehicles, ADAS | no | 2005 human drivers; no ego with controlled manoeuvres, so "own vehicle steers 0.3 m left" cannot be reproduced |
| Taiwan traffic (scooters, mixed lane use, dense short headways) | no | US freeway, 2005, one day, one 640 m site; driving culture differs; traffic keeps right (as in Taiwan) |

Also: single day (2005-06-15), clear weather assumed (not documented in what I read), weekday morning, and a selection effect: only vehicles that traverse the full section are in the file, so the first and last seconds of the section are missing (3.2 of section 2).

---

## 6. Proposed registry entry (do not edit the registry from this survey)

Format follows the existing `ngsim-i80` entry in `research/fixtures/g15/data-ledger.json` (keys `id`, `role`, `contaminated`, `conditional`, `prior_uses`, `files`, `license`, `status`). Role value `external_check` is the one used by `seattle-2011` and `yingcai-c01`. Register before the first download; the user's D67 decision (a) is "NGSIM US-101 ... registered after obtaining and before reading, role written into the ledger at the D20 second-version lock", and the 2026-12-01 G32 decision assigns it as external check.

```json
{
  "id": "ngsim-us101",
  "role": "external_check",
  "contaminated": false,
  "conditional": "G32 interaction-realism external check only (user 2026-12-01; D67 (a)). Compare only: parameters frozen, no fitting, no tuning, no calibration use. US-101 rows only: fetch with the server-side filter `$where=location='us-101'` (exact value, lower case) on https://data.transportation.gov/resource/8ect-6jqj.csv, $order=:id, $limit=50000; expected 4,802,933 rows. Never use the Export button, export.csv, v3 query or any call without the location filter, never fetch the dataset's attachment zips or mirrors that bundle sites (I-80 in the same table is a G15 holdout and must not be downloaded, opened or summarised). After each page assert every `location` value is `us-101`; abort and delete otherwise. Raw rows stay out of git and out of published artifacts; only summary statistics with the attribution leave the data directory. Lankershim and Peachtree are not used.",
  "prior_uses": [
    "not used yet: surveyed from metadata, the 2016 US-101 metadata PDF and published papers only (docs/superpowers/research/2026-12-01-g32-survey/k3-ngsim.md); one aggregate count query returned 4,802,933 for location='us-101', no rows read"
  ],
  "files": [],
  "license": "Creative Commons Attribution | Share Alike 3.0 Unported (licenseId CC_30_BY_SA; terms http://creativecommons.org/licenses/by-sa/3.0/legalcode). Attribution text: U.S. Department of Transportation Intelligent Transportation Systems Joint Program Office (JPO). Recommended citation: \"U.S. Department of Transportation Federal Highway Administration. (2016). Next Generation Simulation (NGSIM) Vehicle Trajectories and Supporting Data. [Dataset]. Provided by ITS DataHub through Data.transportation.gov. Accessed YYYY-MM-DD from http://doi.org/10.21949/1504477\". Source: https://data.transportation.gov/api/views/8ect-6jqj.json (page https://data.transportation.gov/Automobiles/Next-Generation-Simulation-NGSIM-Vehicle-Trajector/8ect-6jqj), accessed 2026-12-01. Note: the dataset's 2016 US_101_Metadata_Documentation.pdf still states RDE registration and no redistribution to third parties; the live licence field is CC BY-SA 3.0 (controller to confirm which governs).",
  "status": "not_acquired"
}
```

Notes for the controller:
- The licence string reuses the I-80 entry text, with the access date 2026-12-01 (the metadata JSON was read again that day and showed the same `licenseId`).
- When the data are fetched, add `files` entries with path, sha256 and bytes in the usual way (`.junction-env/data/ngsim-us101/`), and set the `status` to `local`. Record the accessed date in the attribution text.
- If the controller wants a role split (for example, a part kept untouched as holdout), the three periods are natural units (07:50, 08:05, 08:20), but any split must be fixed before the first read.

---

## Sources

Official and primary
- Metadata view, NGSIM table: https://data.transportation.gov/api/views/8ect-6jqj.json (fields `description`, `licenseId`, `license`, `attribution`, `columns[].description`, `location.cachedContents`, `metadata.attachments`); page: https://data.transportation.gov/Automobiles/Next-Generation-Simulation-NGSIM-Vehicle-Trajector/8ect-6jqj
- US-101 metadata PDF (attachment of the above): https://data.transportation.gov/api/views/8ect-6jqj/files/50459f5f-c40b-4eec-b9a0-72dfef577f15?download=true&filename=US_101_Metadata_Documentation.pdf (sections Description, Access Constraints, User Constraints, Data Quality Information, Vehicle Trajectory Data)
- Aggregate-only query: https://data.transportation.gov/resource/8ect-6jqj.json with `$select=count(*)` and `$where=location='us-101'`, run 2026-12-01
- FHWA, "US Highway 101 Dataset" fact sheet, January 2007: https://www.fhwa.dot.gov/publications/research/operations/07030/07030.pdf and https://www.fhwa.dot.gov/publications/research/operations/07030
- Data.gov catalogue record: https://catalog.data.gov/dataset/next-generation-simulation-ngsim-vehicle-trajectories-and-supporting-data ; story record https://data.transportation.gov/api/views/i5zb-xe34.json
- Socrata, SoQL `$limit`: https://dev.socrata.com/docs/queries/limit
- Thiemann, Treiber, Kesting, "Estimating Acceleration and Lane-Changing Dynamics Based on NGSIM Trajectory Data", Transportation Research Record 2088 (2008), arXiv 0804.0108: https://arxiv.org/abs/0804.0108 (sections "Extracting the Velocity and Acceleration Information", "Lane Changes")
- Coifman and Li, "A critical evaluation of the Next Generation Simulation (NGSIM) vehicle trajectory dataset", Transportation Research Part B 105 (2017) 362-377: https://ceg.osu.edu/sites/default/files/2022-06/Coifman_and_Li_2017.pdf (sections 2.1, 3, 4)
- Coifman and Li, "A New Method for Validating and Generating Vehicle Trajectories From Stationary Video Cameras", IEEE TITS 23(9) 2022, 16227 (PDF from par.nsf.gov, purl 10431469)
- Montanino and Punzo 2015, Transportation Research Part B 80:82-106, abstract: https://ideas.repec.org/a/eee/transb/v80y2015icp82-106.html
- Punzo, Borzacchiello, Ciuffo 2011, abstract: https://publications.jrc.ec.europa.eu/repository/handle/JRC53301
- Tian, Jiang, Jia, Gao, Ma, arXiv 1505.05941: https://arxiv.org/abs/1505.05941 (section 2.1)
- Li, Nachuan, arXiv 2108.10397 (introduction: 6,101 and 397)
- Li, Chen et al., arXiv 2010.05440, "Using Empirical Trajectory Data to Design Connected Autonomous Vehicle Controllers for Traffic Stabilization", section "Data Filtering"
- Keane and Gao, arXiv 1904.08395 (sections 1, 3.2 and reference [23])

Secondary (not verified at the source)
- ops.fhwa.dot.gov/trafficanalysistools/ngsim.htm (as summarised by the fetch tool)
- Montanino and Punzo 2013, https://journals.sagepub.com/doi/10.3141/2390-11 (abstract as summarised)
- Zhang et al. 2024, https://onlinelibrary.wiley.com/doi/10.1111/mice.13160 (HTTP 403; snippet only)
- Choudhury, Ramanujam, Ben-Akiva 2009 (TRR 2124); ResearchGate record 291292981 (HTTP 403); Leclercq et al. 2007 (TRR 1999); Zheng et al. 2011 and 2013 (snippets and citations only)
- TIB mirror doi 10.57702/yt89u410 (record not opened: the TIB page returned 404)
- Pages that refused or failed: researchgate.net (403), core.ac.uk (403), wiley (403), web.engr.oregonstate.edu Punzo slides (403), `dev.socrata.com/docs/paging` (404), `www2.ece.ohio-state.edu` (expired certificate; the workaround was refused).
