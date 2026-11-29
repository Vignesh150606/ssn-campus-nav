[out:json][timeout:25][maxsize:33554432][bbox:12.7455,80.1860,12.7570,80.2070];
(
  way["highway"];
  way["waterway"];
  nwr["building"];
  nwr["landuse"];
  nwr["leisure"];
  nwr["natural"~"^(water|wood|wetland|scrub|grassland|tree_row)$"];
  nwr["water"];
  nwr["amenity"~"^(college|university|school|parking)$"];
);
out geom;
