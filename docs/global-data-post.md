# A planet of fires, and a 116 KB file

Aeros shows where vegetation burns. The study we ship in detail is the Gran Chaco: a harmonized record of MODIS and VIIRS, a calendar, and an early warning. The archive behind that work is about 15 GB of FIRMS country files on one machine. The opening of the site is a globe. People expect that globe to be the Earth, not one biome in South America.

The AWS account is on a 1 USD monthly budget. Putting the archive in Amazon S3 and letting the site read it fails that budget in two different ways. Storage alone for 15 GB of S3 Standard in us-east-1 is roughly 0.35 USD a month, before old versions. One path that scans or downloads the archive, from a browser or from a function, costs more than the whole month on a single pass. S3 Select and Athena bill for bytes scanned, so they sit on the same wrong side of the line.

The archive was already on disk. `data/raw/firms-global/` holds the yearly all-countries zips. The 2025 MODIS zip is 65 MB compressed. We stream each country CSV inside it, keep rows FIRMS marks as vegetation, and count them into H3 resolution 2. A cell at that resolution is about 160 km across. That is a globe, not a map of a ranch. The script never calls AWS. The reference run took under a minute and wrote `web/public/data/global/modis_2025.json`: 3,502,320 hotspots, 1,831 cells, 116 KB. The busiest cells fall in the southern African fire belt. Longitude runs from about −179° to 180°, so the file is the planet and not a second copy of the Chaco.

Two choices keep the number honest. Terra and Aqua are both included, because they are the MODIS pair for that year. VIIRS is not added on top: those sensors see the same fires, and a sum would look like a worse year. The JSON is labeled raw and not harmonized. The Gran Chaco screen keeps the model, the interval, and the monthly cells at resolution 4. Those files are a few megabytes for that region. A file of the same shape for Brazil, Russia, or the Congo would be a large download, so we do not build one until a screen opens that region. The app loads the dataset for the place it is showing. It does not load a folder of every country in case someone pans there.

S3's job in this design is small. The web bucket, behind CloudFront, stores the 116 KB object with a cache header. The private data bucket keeps the harmonized Parquet the API already reads, and the derived JSON for early warning. The raw zips stay on the build machine. If a copy of those zips is sitting in either bucket, it comes out, current versions and the old versions a versioned bucket keeps, after an inventory that names the prefix. `harmonized/`, `derived/`, and `state/` are not part of that delete.

The rule we will reuse: aggregate on the machine that holds the archive, check the file, upload the file. The budget alarm is then a signal that something read the archive again, which is a bug, not a traffic spike.

#aws #s3 #cloudfront #firedata #nasa
