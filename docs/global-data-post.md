# A planet of fires, served as parent cells

Aeros is a global product. The globe shows the planet. The map, the calendar, and the alerts do not download a country, and they do not download a whole biome to draw one town. The file, for the datasets we already have and for every dataset we add, is an H3 parent cell.

A parent is an H3 cell at resolution 3, about 100 km across. A town loads that parent and the ring of three (about 300 km). A country loads the pre-summed calendar of its parents, which is kilobytes, and the coarse drawing. The monthly cells arrive only when the zoom enters the parents still on screen. Same JSON shape, different rung of one pyramid. A parent with no fire is not published.

## Why existing datasets are cut into parents

The study we already ship is three regions: Gran Chaco, Corrientes, and Paraguay. Each one is a harmonized record of MODIS and VIIRS, with a calendar that is the sum of its cells. The Gran Chaco map does not use that fact at download time. It fetches one `cells_monthly.json` of about 3.5 MB, then filters to the cells on screen. Zooming to a locality still pays for the biome.

That is the wrong file. The screen never asked for the biome. It asked for a place. Cutting the existing files into parents makes the download match the place, without a second format and without throwing away the model. The cut is on disk beside each published `cells_monthly.json`: `parents/index.json` is the region view, and `parents/<id>.json` is one parent. Gran Chaco, Corrientes, and Paraguay are cut the same way, for both hotspot and cell-day units. Gran Chaco is first only because that model was already fitted. The zoomed-out map draws the parent rollup. Past the zoom where a town name sits on the cell, the map fetches the ring and drops every parent outside it.

The parent and its children have to come from that same fitted model. If they do not, the calendar lies, because the calendar is only the sum of the cells in the open place.

Alerts do not ride in the monthly history. Fifteen kilometres is finer than the map cell, and an alert does not need twenty-five years. Those counts live in a child prefix, recent weeks only, and only the open locality fetches them.

## Why new datasets are born as parents

A new place is the set of parents its outline covers. It is not a new country file. A `cells_monthly.json` the size of Brazil, Russia, or the Congo would be a large download, and a raw count labeled as the harmonized model would be a false global product.

The series is built on the machine that holds the archive, one parent at a time. World tiles use the same key and the same columns, under `web/public/data/world/h3/`. They are raw MODIS vegetation counts, labeled `harmonized: false`. VIIRS is not added on top. Nobody opening the Congo means zero downloads of those keys. The product is still global: a new outline does not grow another 3.5 MB region file.

## What the globe file still is

The archive was already on disk. `data/raw/firms-global/` holds the yearly all-countries zips, about 15 GB. The 2025 MODIS zip is 65 MB compressed. We stream each country CSV inside it, keep rows FIRMS marks as vegetation, and count them into H3 resolution 2. A cell at that resolution is about 160 km across. That is a glance at the planet, not a map of a ranch, and not a parent of the harmonized model.

The script never calls AWS. The reference run took under a minute and wrote `web/public/data/global/modis_2025.json`: 3,502,320 hotspots, 1,831 cells, 116 KB. Terra and Aqua are both counted. VIIRS is left out, so the same fire is not counted twice. The file is labeled raw and not harmonized. Longitude runs from about −179° to 180°.

## What S3 holds

The AWS account is on a 1 USD monthly budget. Storage alone for 15 GB of S3 Standard in us-east-1 is roughly 0.35 USD a month, before old versions. One path that scans or downloads the archive costs more than the whole month on a single pass. S3 Select and Athena bill for bytes scanned, so they sit on the same wrong side of the line.

S3 stores the small JSON: the globe file, and the parent tiles of a place a screen can open. The private data bucket keeps the harmonized Parquet the API already reads, and the derived JSON for early warning. The raw zips stay on the build machine. `harmonized/`, `derived/`, and `state/` are not part of any delete.

The rule: aggregate on the machine that holds the archive, cut the result into parents, check the file, upload the file. The budget alarm is then a signal that something read the archive again, which is a bug, not a traffic spike.

#aws #s3 #cloudfront #firedata #nasa
