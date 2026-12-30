# House types by country and town (2026-12-26)

Every ordinary building of a real place now gets a *type of house*: a form (roof, windows, wall, what stands before and
behind it) that belongs to its country and its town. The type is chosen once, when the map is read
(`studio/js/scenery/house-types.js`), from the outline's area, whether it stands on a street, whether it touches a
neighbour, its storeys, its kind and its shop, and by a number of the building's own. The same building gets the same type
on every load.

**None of this is the real building.** What the map says always wins: its outline, height, storeys, colour, material and roof
shape. A building that is mapped in parts, and kinds without a type here (offices, schools, churches, very large ones),
keep the look they had.

## Types

Counts are buildings in the saved maps. "Assumed" is what no source gives.

| Type | Where it stands, and when | Buildings | Form | Photographs | Assumed |
|---|---|---|---|---|---|
| `us_flats` two- and three-flat | Pilsen: on a street, under 420 m2; Oak Park: attached, or three storeys | Pilsen 177, Oak Park 54 | flat roof, cornice on the street, face brick with stone courses, common brick on the sides, bays, wooden back porches | us1, us2, us3, us4, br1; the back porches bp1, bp2, bp4 | shares of brick colours, share with bays |
| `us_cottage` workers' cottage | Pilsen: one or two storeys, under 170 m2 | Pilsen 72 | gable to the street, lap boards or brick, attic window | pi1 (the white cottage) | its share (30-35 %), board colours |
| `us_corner` corner shop with flats | a mapped shop, under 420 m2 | Oak Park 6, Pilsen 2 | shop front, flats over it, cornice | pi1, br4 | the shop front |
| `us_block` commercial block | a larger shop or a low office | Oak Park 14, Pilsen 5 | wide windows, stone courses | br4 | window width |
| `us_court` apartments | Oak Park and Pilsen: over 420 m2, or mapped as apartments | Oak Park 49, Pilsen 12 | three storeys, stone courses, bays; the court is the map's own outline | op6 (the brick and courses) | three storeys where unmapped |
| `us_frame` timber house | Oak Park: detached, not three storeys or more | Oak Park 101 | porch across the front, gable, hip or eaves to the street, lap boards, attic window, dormers | op2, op5 | the shares of the three roofs, colours |
| `us_garage` alley garage | no street, under 130 m2 | Pilsen 114, Oak Park 58 | one storey, low gable, no windows | bp1 (low hipped garages on the alley, seen from behind) | roof shapes, colours; no door is drawn |
| `gb_georgian` | Bloomsbury | Bloomsbury 93 | brown stock brick, tall first-floor sashes, stucco ground floor, iron balcony, low slate roof | gs1, gs2 | shares |
| `gb_mansion` mansion block | Hammersmith: flats, or four storeys and more | Hammersmith 13 | red brick with pale bands, bays, gables, steep roof | ma1, ma2 | shares |
| `gb_victorian` terrace | Hammersmith, Oxford, St Albans | St Albans 114, Oxford 50, Hammersmith 26 | bays, stone lintels, slate roof with its ridge along the street, stacks | hs1, ox1, ox6 | shares of stock, red and rendered |
| `gb_gabled` terrace with front gables | Oxford, some in Hammersmith | Oxford 45, Hammersmith 5 | a gable over the street for every house, bays | ox2, ox3 | shares |
| `gb_painted` small painted terrace | Oxford | Oxford 80 | two storeys, pastel render | ox4, ox5, sh1 | shares, which colour |
| `gb_college` | Oxford: university buildings over 160 m2 | Oxford 63 | limestone, two-light windows with pale surrounds, steep stone roof | sh1, sh2 | a share with gables |
| `gb_brown` Georgian brick town house | St Albans | St Albans 194 | brown brick, sashes under brick arches, tiled roof | sa1, sa5, sa6, tf1 | shares |
| `gb_old` low old-town house | St Albans | St Albans 176 | low storeys, casements, plaster or brick, steep clay tiles | sa3, sa4, sa7 | shares |
| `gb_timber` timber frame | St Albans, few | St Albans 25 | dark frame on pale plaster over the ground floor | sa7 (glimpsed beside the house shown), tf1 (Hemel Hempstead, 10 km away) | the pattern of the frame; how many there are (kept to 3-5 %) |
| `gb_semi` pair or detached | mapped as such | St Albans 38, Oxford 8, Hammersmith 7, Bloomsbury 1 | hipped tiled roof, wide windows, bays | sa2 (a rendered pair) | the hipped roof |
| `gb_garage` small outbuilding, **not a checked type** | unmapped storeys: under 28 m2, or alone and under 60 m2 | St Albans 46, Oxford 21, Bloomsbury 6, Hammersmith 2 | one storey, no windows | none that fits: the garage blocks found have flat roofs and doors | all of it |
| `tw_townhouse` | under 220 m2, under eight storeys | Hsinchu 245, Songjiang 156, Cishan 38, bridge-tunnel 1 | as before, with its own share of balconies, cages and canopies | tw1, tw2 | the shares |
| `tw_walkup` | mapped as apartments, or over 220 m2 | Songjiang 244, Hsinchu 120, A05 44, Cishan 31 | as before, with more window cages | tp2, tp3 | the shares |
| `tw_tower` | eight storeys and more | Hsinchu 21, A05 8, Songjiang 4 | tiled walls, stacks of balconies on every free side | tp1, tc1, tc2, tc3 | where the stacks stand |
| `tw_sheet` sheet-metal building | industrial, or one storey and unmeasured | Hsinchu 23 | corrugated walls, low pitched metal roof | sm1, sm2 (in Hsinchu) | colours; which single-storey buildings are of sheet metal |
| `tw_oldstreet` old shop row | Cishan, on Zhongshan Road, three storeys or fewer | Cishan 9 | brick or washed plaster, arched crown over every shop | cs1, cs2, cs3 | the crown's shape is a plain one, not any building's own |

## A country without types

Britain, the United States and Taiwan have types. Until now any other country got Taiwan's tiled walls and sliding windows.
It now gets plain plaster, concrete or brick with casement windows and no parts, and the page says that this is no country's
own look. No place in the list lies in such a country today; one appears when a map is imported there.

## Photographs

All from Wikimedia Commons, looked at to check the form. Nothing of them is in the program: no picture, texture or copied
front.

| Key | File | Author | Licence |
|---|---|---|---|
| bp1 | 22 121278 YMCA from el, Bronzeville Chicago.jpg | Downtowngal | CC BY-SA 4.0 |
| bp2 | Back porch Chicago 2015.jpg | Downtowngal | CC BY-SA 4.0 |
| bp4 | HOUSING AND BACK PORCHES IN THE INNER CITY OF UPTOWN CHICAGO, ILLINOIS, A NEIGHBORHOOD OF POOR WHITE SOUTHERNERS. THE... - NARA - 555951.jpg | Danny Lyon | Public domain |
| br1 | 26th Street and Lowe Avenue, Bridgeport, Chicago, IL (54831820267).jpg | Warren LeMay from Chicago, IL, United States | CC BY-SA 4.0 |
| br4 | 26th Street and Wallace Street, Bridgeport, Chicago, IL (54831819672).jpg | Warren LeMay from Chicago, IL, United States | CC BY-SA 4.0 |
| cs1 | Cishan Old Street historic building row.jpg | Craigbossley | CC BY 4.0 |
| cs2 | 旗山老街街屋.JPG | Pbdragonwang | CC BY-SA 3.0 |
| cs3 | 旗山老街 20240612.jpg | J. Tiunn 2002 | CC0 |
| gs1 | Gordon Square (east side), London 3.jpg | Paul the Archivist | CC BY-SA 4.0 |
| gs2 | 46 Gordon Square London.jpg | Myrabella | CC BY-SA 3.0 |
| hs1 | Hammersmith Grove - geograph.org.uk - 8247203.jpg | N Chadwick | CC BY-SA 2.0 |
| ma1 | Victorian mansion block, Hammersmith Road, Olympia - geograph.org.uk - 2492513.jpg | Ruth Sharville | CC BY-SA 2.0 |
| ma2 | Mansion Block Prince of Wales Drive SW11 - geograph.org.uk - 1128574.jpg | PAUL FARMER | CC BY-SA 2.0 |
| op2 | Oak Park Chicago (9990152553).jpg | Wagner Tamanaha from Sao Paulo, Brazil | CC BY-SA 2.0 |
| op5 | 19990102 09 Grove Ave. @ Pleasant St. (6612138097).jpg | David Wilson from Oak Park, Illinois, USA | CC BY 2.0 |
| op6 | 19980309 01 Kenilworth Ave. & Pleasant St. Oak Park Illinois (6336375372).jpg | David Wilson from Oak Park, Illinois, USA | CC BY 2.0 |
| ox1 | Houses on Iffley Road - geograph.org.uk - 3864359.jpg | Roger Templeman | CC BY-SA 2.0 |
| ox2 | ENG Oxford Iffley Road 010.jpg | -wuppertaler | CC BY-SA 4.0 |
| ox3 | ENG Oxford Cowley Road 019.jpg | -wuppertaler | CC BY-SA 4.0 |
| ox4 | Hart Street houses, Jericho, Oxford - geograph.org.uk - 4087608.jpg | Jaggery | CC BY-SA 2.0 |
| ox5 | 9-14, Longwall Street, Oxford - geograph.org.uk - 8384183.jpg | Rod Grealish | CC BY-SA 2.0 |
| ox6 | Hawkins Street - Leopold Street - geograph.org.uk - 3314728.jpg | ad acta | CC BY-SA 2.0 |
| pi1 | Pilsen Historic District Chicago IL.jpg | Andrew Jameson | CC BY-SA 3.0 |
| sa1 | 26 and 28 Spencer Street, St Albans, February 2022.jpg | No Swan So Fine | CC BY-SA 4.0 |
| sa2 | 19 and 21 Welclose Street, St Albans, May 2023.jpg | No Swan So Fine | CC BY-SA 4.0 |
| sa3 | 150 Fishpool Street, St Albans, April 2024.jpg | No Swan So Fine | CC BY-SA 4.0 |
| sa4 | 152-158 Fishpool Street, St Albans, April 2024.jpg | No Swan So Fine | CC BY-SA 4.0 |
| sa5 | 34 St Peter's Street, St Albans, October 2024.jpg | No Swan So Fine | CC BY-SA 4.0 |
| sa6 | 8, 4 and 6 Lower Dagnall Street, St Albans, August 2024.jpg | No Swan So Fine | CC BY-SA 4.0 |
| sa7 | 27 and 27a College Street, St Albans, August 2024.jpg | No Swan So Fine | CC BY-SA 4.0 |
| sh1 | 2-3 Cowley Place Oxford.jpg | Camboxer | CC0 |
| sh2 | St Hilda's College - geograph.org.uk - 4283580.jpg | Stephen McKay | CC BY-SA 2.0 |
| sm1 | 2015-05-01 Corrugated iron building in Tainan.jpg | Sun Taro | CC BY-SA 2.0 |
| sm2 | On Jian-Xin Road near National Tsing Hua University.jpg | Tbatb | CC BY-SA 4.0 |
| tc1 | 2021-07-28 an apartment building in Taichung.jpg | Cheng-en Cheng | CC BY-SA 2.0 |
| tc2 | Newly built Apartment buildings in Beitun, Taichung 01.jpg | Alika113 | CC BY-SA 4.0 |
| tc3 | 2022 Apartment building in West District, Taichung.jpg | SSJF01 | CC BY-SA 4.0 |
| tf1 | The White Hart, High Street, Hemel Hempstead, April 2024.jpg | No Swan So Fine | CC BY-SA 4.0 |
| tp1 | Apartment buildings in Shilin, Taipei 20220705.jpg | 迷惘的人生 | CC BY-SA 2.0 |
| tp2 | 2017-10-17 street with apartment buildings aside in Taipei.jpg | eugene_o | CC BY 2.0 |
| tp3 | 2015-05-02 apartment buildings in Taipei.jpg | Sun Taro | CC BY-SA 2.0 |
| tw1 | 2010-12-27 Townhouses in Taipei.jpg | Bernard McManus | CC BY 2.0 |
| tw2 | 2010-12-27 townhouses near Beitou, Taipei.jpg | Bernard McManus | CC BY 2.0 |
| us1 | Chicago Two-Flat (33343782035).jpg | Brian Crawford from Oak Park, IL, USA | CC BY-SA 2.0 |
| us2 | Emerald Avenue and 32nd Street, Bridgeport, Chicago, IL; Nov. 2023 (54832902009).jpg | Warren LeMay from Chicago, IL, United States | CC BY-SA 4.0 |
| us3 | Portage Park Two Flat.jpg | Orestek | Public domain |
| us4 | Auburn Gresham two flats.jpg | Vortex895 | CC BY-SA 3.0 |

## How far to trust it

The map names the form of some houses (`terrace`, `detached`, `semidetached_house`, `house`, `apartments`, `residential`).
With those words hidden, the type came out the same as with them on:

| Place | Same type |
|---|---|
| A05 | 51 of 53 |
| Pilsen | 1 of 2 |
| Bloomsbury | 54 of 55 |
| Hammersmith | 11 of 19 |
| Oxford | 66 of 82 |
| Songjiang | 297 of 383 |
| Hsinchu | 88 of 91 |
| Cishan | 2 of 2 |
| Oak Park | 108 of 132 |
| St Albans | 173 of 213 |

It is weak where form cannot be seen in an outline: St Albans' named pairs and detached houses all become town houses when
the map does not say so. So an unnamed pair of houses in Britain is probably drawn as the wrong type. This compares the rule
with itself and with the map's words; no building was compared with its photograph.

## Heights

Footprints and every mapped height or storey count are as before: compared over all 3176 buildings of the eleven places, none changed.
The map gives neither for 1291 buildings that now have a type. They take the storeys usual for that type (two for a two-flat, three for a
St Albans brick town house, four for a Bloomsbury terrace house), so their height differs from before; one corner in Pilsen went from three
storeys to two. Every such house of one type gets the same number. That number is assumed; the page says that unmapped heights are.

## Roofs

`studio/js/render/roof-shape.js` lays a pitched roof over any outline (hips, valleys, gables on chosen walls). Before, only
four-sided outlines had one; the others had a coloured band round a flat grey top. Of 1324 houses that should have one, 1290 get it as meant, 17 fall back to hips on every side, and 17 keep the old band round a flat top
(outlines with a courtyard slit or more than 40 corners).

## Clear of roads, footways and signals

Checked at Pilsen, Oak Park, Bloomsbury, Hammersmith, Oxford, St Albans and Hsinchu (not Songjiang, Cishan, A05 or the bridge-tunnel), in
the running page with the road, footways and signal posts the app itself uses: every new point more than 0.3 m out from a wall.
None is over a carriageway or within 1 m of a signal post. The parts this work adds (bays, long flights of steps, porches, rails, back
porches) keep off a footway's whole drawn width; most of those widths are assumed. Pilsen therefore has 71 bays, not 107. The short flights
of three steps keep the older rule, 0.6 m from a footway's middle, and in Pilsen and Oak Park some still stand on its edge.

## Cost

St Albans, the place with most typed houses, before and after in turn, three rounds on one machine that others were using too:

| | Before | After |
|---|---|---|
| First picture, s | 5.8, 4.5, 4.8 | 5.5, 6.1, 5.1 |
| Everything loaded, s | 10.1, 8.6, 8.8 | 10.4, 10.9, 9.4 |
| Frame seen from above, ms | 8.3, 9.2, 9.5 | 9.0, 9.4, 8.7 |
| Frame at the junction, ms | 6.9, 7.3, 7.2 | 7.4, 7.9, 7.3 |
| Triangles seen from above | 926 thousand | 994 thousand |

Loading was slower in every round, by 0.3 to 2.3 s; the rounds spread too much to say how much of that is this work. Oak Park, one round:
loaded in 7.5 s before and 8.1 s after, frames 9.7 and 10.2 ms from above. Songjiang, two rounds (the second pair 16 minutes apart): loaded in
11.8 and 10.2 s before, 11.6 and 10.2 s after; frames 14.6 and 14.8 ms before, 15.1 and 15.1 ms after, from above.

## What still looks false

- **`gb_college`** is a plain stone range: no quadrangle, tower, battlements or tracery. It is the weakest of the British types.
- **`us_garage`** has blank walls: no garage door.
- **`gb_garage`** is a small outbuilding of assumed form. The British garage blocks found on Commons have flat roofs and doors, which this has not,
  so the page does not call it a garage.
- Houses of one type whose storeys nobody mapped are all equally tall (see Heights).
- **`gb_timber`** has an even, invented frame.
- **`tw_oldstreet`**: the same plain crown over every shop, where the real ones all differ; ground floors have today's shutters.
- **`us_corner`** in Pilsen covers two buildings, one of them a lone single-storey shop, and has no corner turret.
- Rows in Bloomsbury for which no street front is found have no doors or stucco ground floor.
- Shop rooms behind the glass are unchanged and look alike in every country.
- Large buildings without a type are still flat-roofed blocks: the supermarkets of St Albans, the blocks of Hammersmith.
- American houses stand on bare paving; yards are not part of this work.
