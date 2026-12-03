// Regions covered (blueprint §4) and placeholder flight sites (assumption 4).
// Boxes are rough bounding boxes used to read the OVATION aurora grid and
// to match Keenable reports by place name.

export interface RegionDef {
  id: string;
  name: string;
  center: { lat: number; lon: number };
  box: { minLat: number; maxLat: number; minLon: number; maxLon: number };
  keywords: string[]; // lower-case place names used to match reports
  coverage: "OK" | "LOW";
  zoom: number;
}

export const REGIONS: RegionDef[] = [
  {
    id: "gulf-of-finland",
    name: "Gulf of Finland / Helsinki FIR",
    center: { lat: 59.95, lon: 25.4 },
    box: { minLat: 59.2, maxLat: 60.8, minLon: 22.5, maxLon: 30.5 },
    keywords: ["helsinki", "gulf of finland", "tallinn", "finland", "vantaa", "porvoo", "kotka", "estonia"],
    coverage: "OK",
    zoom: 7,
  },
  {
    id: "aland",
    name: "Åland",
    center: { lat: 60.2, lon: 19.95 },
    box: { minLat: 59.6, maxLat: 60.7, minLon: 19.0, maxLon: 21.5 },
    keywords: ["åland", "aland", "mariehamn"],
    coverage: "OK",
    zoom: 8,
  },
  {
    id: "stockholm-gotland",
    name: "Stockholm approaches & Gotland",
    center: { lat: 58.9, lon: 18.4 },
    box: { minLat: 56.8, maxLat: 59.9, minLon: 16.5, maxLon: 19.5 },
    keywords: ["stockholm", "arlanda", "gotland", "sweden", "swedish"],
    coverage: "OK",
    zoom: 7,
  },
  {
    id: "eastern-baltic",
    name: "Eastern Baltic",
    center: { lat: 57.5, lon: 21.5 },
    box: { minLat: 54.5, maxLat: 59.0, minLon: 19.5, maxLon: 24.5 },
    keywords: ["baltic", "latvia", "riga", "lithuania", "kaliningrad", "klaipeda"],
    coverage: "OK",
    zoom: 6.5,
  },
  {
    id: "lapland",
    name: "Lapland (Rovaniemi)",
    center: { lat: 66.5, lon: 25.73 },
    box: { minLat: 65.5, maxLat: 70.0, minLon: 20.5, maxLon: 30.0 },
    keywords: ["lapland", "rovaniemi", "ivalo", "kittilä", "kittila", "inari", "finnmark", "kirkenes"],
    coverage: "LOW", // sparse aircraft data (blueprint §4)
    zoom: 6.5,
  },
];

// PLACEHOLDER flight sites. Swap for real customer sites.
export const FLIGHT_SITES = [
  { id: "placeholder-helsinki", name: "PLACEHOLDER site near Helsinki", lat: 60.25, lon: 24.75, region_id: "gulf-of-finland" },
  { id: "placeholder-turku", name: "PLACEHOLDER site near Turku", lat: 60.45, lon: 22.3, region_id: "gulf-of-finland" },
  { id: "placeholder-aland", name: "PLACEHOLDER site on Åland", lat: 60.1, lon: 19.94, region_id: "aland" },
] as const;

// View box for the aurora layer (L1 Theatre).
export const THEATRE_BOX = { minLat: 53, maxLat: 72, minLon: 4, maxLon: 34 };
