# Traffic signs: sources, licences, diagram numbers and sizes

`studio/js/render/sign-faces.js` is built by `scripts/sign-assets/faces.py` from the files below (downloaded 2026-12-23).
Which signs a place shows is decided by `studio/js/scenery/street-signs.js`; where and how big, by `studio/js/render/sign-places.js`.

## Drawings

### Taiwan: 道路交通標誌標線號誌設置規則 (https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=K0040014)

Figures attached to the articles (LawGetFile.ashx?FileId=...&lan=C), traced at 600 dpi. Official government regulation
(Copyright Act art. 9: laws and official documents are not protected).

| face | article | FileId |
|---|---|---|
| 停車再開 | 58 | 0000286282 |
| 讓路 | 59 | 0000286283 |
| 單行道 (ahead, sideways) | 63 | 0000046223 |
| 禁止進入, 禁行機車 | 73 (pages 1, 2) | 0000372591 |
| 禁止右轉, 禁止左轉 | 74 | 0000118991 |
| 禁止迴車 (禁22) | 75 | 0000372592 |
| 最高速限 (ring; the number is set at run time) | 85 | 0000007113 |
| 路名牌 (green with white border, size adjustable: drawn here, not traced) | 99 | 0000113474 |

### United Kingdom: DfT traffic sign images (https://www.gov.uk/guidance/traffic-sign-images)

Open Government Licence v3.0. Contains public sector information licensed under the Open Government Licence v3.0.
Archives: regulatory-signs-eps.zip, speed-limit-signs-eps.zip, bus-and-cycle-signs-eps.zip. TSRGD 2016 diagrams 601.1, 602, 606,
611.1, 612, 613, 616, 625.1, 652, 670 (20, 30 and the bare ring), 951.

### United States: FHWA Standard Highway Signs, 2004 edition

Public domain (work of the US government). mutcd.fhwa.dot.gov was unreachable; the SHSe PDFs were read from web.archive.org copies.
Regulatory.pdf pages: 1 (R1-1), 2 (R1-2), 12 (R2-1, digits replaced at run time), 23 (R3-1), 25 (R3-2), 75 (R5-1), 88 (R6-1R; R6-1L
is its mirrored arrow). ALL WAY plaques and Chicago's green street-name blades are drawn in sign-art.js.

## Lettering

Overpass Bold (Latin) and Noto Sans TC Bold (Chinese), from github.com/google/fonts, SIL Open Font License 1.1. Only the glyph
outlines needed are stored. They stand in for FHWA alphabets, Transport and the Taiwanese sign lettering; British street
name plates follow no single national drawing.

## Sizes and mounting

- Taiwan (rules, general provisions before art. 58): circle 65 cm, octagon 70 cm across, triangle 90 cm side; lower edge 1.2-2.1 m;
  at most three signs on a post per direction, 禁制 above 警告 above 指示.
- United Kingdom (Traffic Signs Manual chapter 3): stop 750 mm (table 2-2, up to 30 mph); give way 600 mm (table 3-1); speed
  600 mm (table 8-1); mounting 2.1 m at least over footways (1.9).
- United States (SHS conventional road): R1-1 30 x 30 in, R1-2 36 in, R2-1 24 x 30 in, R3 24 x 24 in, R5-1 30 x 30 in, R6-1 36 x 12 in.
- All plates are mounted with their lower edge 2.1 m up. Post diameters, plate spacing and name-plate sizes are assumed.
