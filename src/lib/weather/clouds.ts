import "server-only";
import { BBOX } from "@/lib/weather/rain-grid";

// Clouds over Jabodetabek from Open-Meteo (keyless), for the cloud layer.
//
// How the layer reads the numbers:
//   low  (< 2 km)   cumulus and stratus: warm, moist air rises, cools ~9.8 °C
//                   per km until it reaches its dew point and condenses on
//                   aerosols. Base ≈ 125 m × (T − Td).
//   mid  (2–6 km)   altocumulus / altostratus
//   high (> 6 km)   cirrus: ice crystals, thin and streaky
//   CAPE            energy a rising parcel gains. In the rainy season the
//                   morning sun heats the ground, cumulus bubble up by noon
//                   and, with CAPE above ~1500 J/kg, tower into cumulonimbus:
//                   Jakarta's afternoon thunderstorms.

export interface CloudGrid {
  issuedAt: number;
  lat0: number;
  lng0: number;
  d: number;
  nLat: number;
  nLng: number;
  /** % per point, row-major from lat0/lng0 */
  low: number[];
  mid: number[];
  high: number[];
  /** J/kg */
  cape: number[];
  /** cloud base, metres */
  base: number[];
  /** mean wind the clouds drift with, km/h towards east / north */
  windE: number;
  windN: number;
}

const D = 0.1;
const TTL = 30 * 60_000;
let cache: { g: CloudGrid; at: number } | null = null;

interface Cur {
  cloud_cover_low: number;
  cloud_cover_mid: number;
  cloud_cover_high: number;
  cape: number;
  temperature_2m: number;
  dew_point_2m: number;
  wind_speed_10m: number;
  wind_direction_10m: number;
}

export async function getClouds(): Promise<CloudGrid> {
  if (cache && Date.now() - cache.at < TTL) return cache.g;
  const nLat = Math.round((BBOX.lat1 - BBOX.lat0) / D) + 1;
  const nLng = Math.round((BBOX.lng1 - BBOX.lng0) / D) + 1;
  const pts: [number, number][] = [];
  for (let i = 0; i < nLat; i++)
    for (let j = 0; j < nLng; j++)
      pts.push([
        +(BBOX.lat0 + i * D).toFixed(3),
        +(BBOX.lng0 + j * D).toFixed(3),
      ]);
  const chunks: [number, number][][] = [];
  for (let i = 0; i < pts.length; i += 60) chunks.push(pts.slice(i, i + 60));
  const res = await Promise.all(
    chunks.map(async (c) => {
      const url =
        "https://api.open-meteo.com/v1/forecast?" +
        new URLSearchParams({
          latitude: c.map((p) => p[0]).join(","),
          longitude: c.map((p) => p[1]).join(","),
          current:
            "cloud_cover_low,cloud_cover_mid,cloud_cover_high,cape,temperature_2m,dew_point_2m,wind_speed_10m,wind_direction_10m",
          timezone: "GMT",
        });
      const r = await fetch(url, {
        signal: AbortSignal.timeout(15_000),
        next: { revalidate: 1800 },
      });
      if (!r.ok) throw new Error(`Open-Meteo ${r.status}`);
      const j = await r.json();
      return (Array.isArray(j) ? j : [j]).map((x) => x.current as Cur);
    }),
  );
  const cur = res.flat();
  let we = 0;
  let wn = 0;
  for (const c of cur) {
    // meteorological direction is where the wind comes FROM
    const rad = ((c.wind_direction_10m + 180) * Math.PI) / 180;
    we += (c.wind_speed_10m * Math.sin(rad)) / cur.length;
    wn += (c.wind_speed_10m * Math.cos(rad)) / cur.length;
  }
  const g: CloudGrid = {
    issuedAt: Date.now(),
    lat0: BBOX.lat0,
    lng0: BBOX.lng0,
    d: D,
    nLat,
    nLng,
    low: cur.map((c) => c.cloud_cover_low ?? 0),
    mid: cur.map((c) => c.cloud_cover_mid ?? 0),
    high: cur.map((c) => c.cloud_cover_high ?? 0),
    cape: cur.map((c) => c.cape ?? 0),
    base: cur.map((c) =>
      Math.max(
        0,
        Math.round(125 * ((c.temperature_2m ?? 0) - (c.dew_point_2m ?? 0))),
      ),
    ),
    // clouds ride the steering wind aloft, ~1.5–2× the surface wind
    windE: we * 1.8,
    windN: wn * 1.8,
  };
  cache = { g, at: Date.now() };
  return g;
}
