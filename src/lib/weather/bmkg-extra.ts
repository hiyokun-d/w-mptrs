import "server-only";
import { JAKARTA_STATIONS } from "@/lib/weather/bmkg";
import {
  getWarnings,
  type Warning,
  warningAt,
} from "@/lib/weather/bmkg-warnings";

// The rest of BMKG's open data (data.bmkg.go.id), all keyless:
//   prakiraan-cuaca   3-hourly kecamatan forecast, 3 days, with icons
//   TEWS              latest quake (autogempa) and felt quakes (gempadirasakan)
// plus Open-Meteo "current" for what is falling right now, since BMKG's
// forecast steps are 3 hours wide.

const JKT = { lat: -6.2, lng: 106.83 };

const km = (aLat: number, aLng: number, bLat: number, bLng: number) =>
  Math.hypot(
    (bLng - aLng) * Math.cos((((aLat + bLat) / 2) * Math.PI) / 180) * 111.32,
    (bLat - aLat) * 110.57,
  );

// ── earthquakes ──────────────────────────────────────────────────────────

export interface Quake {
  at: number;
  lat: number;
  lng: number;
  mag: number;
  depthKm: number;
  region: string;
  /** "Tidak berpotensi tsunami" and the like */
  potential: string;
  /** MMI list of where it was felt */
  felt: string;
  shakemap?: string;
  /** distance from central Jakarta */
  kmFromJakarta: number;
  /** felt in Jabodetabek, or strong and close enough that rail may stop */
  relevant: boolean;
}

interface RawQuake {
  DateTime: string;
  Coordinates: string;
  Magnitude: string;
  Kedalaman: string;
  Wilayah: string;
  Potensi?: string;
  Dirasakan?: string;
  Shakemap?: string;
}

const FELT_HERE =
  /jakarta|bogor|depok|tangerang|bekasi|serang|cilegon|sukabumi|lebak|pandeglang|karawang/i;

function toQuake(q: RawQuake): Quake | null {
  const [lat, lng] = q.Coordinates.split(",").map(Number);
  const at = Date.parse(q.DateTime);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(at))
    return null;
  const mag = Number(q.Magnitude);
  const d = km(JKT.lat, JKT.lng, lat, lng);
  return {
    at,
    lat,
    lng,
    mag,
    depthKm: Number.parseFloat(q.Kedalaman) || 0,
    region: q.Wilayah,
    potential: q.Potensi ?? "",
    felt: q.Dirasakan ?? "",
    shakemap: q.Shakemap
      ? `https://data.bmkg.go.id/DataMKG/TEWS/${q.Shakemap}`
      : undefined,
    kmFromJakarta: Math.round(d),
    relevant: FELT_HERE.test(q.Dirasakan ?? "") || (mag >= 5 && d < 250),
  };
}

let quakeCache: { q: Quake | null; at: number } | null = null;

/** the latest quake that matters for Jabodetabek in the last 6 hours */
export async function getQuake(): Promise<Quake | null> {
  if (quakeCache && Date.now() - quakeCache.at < 2 * 60_000)
    return quakeCache.q;
  const get = async (f: string) => {
    const r = await fetch(`https://data.bmkg.go.id/DataMKG/TEWS/${f}`, {
      signal: AbortSignal.timeout(8_000),
      next: { revalidate: 120 },
    });
    if (!r.ok) return [] as RawQuake[];
    const g = (await r.json())?.Infogempa?.gempa;
    return (Array.isArray(g) ? g : g ? [g] : []) as RawQuake[];
  };
  try {
    const [latest, felt] = await Promise.all([
      get("autogempa.json"),
      get("gempadirasakan.json"),
    ]);
    const q =
      [...latest, ...felt]
        .map(toQuake)
        .filter(
          (x): x is Quake =>
            !!x && x.relevant && Date.now() - x.at < 6 * 3_600_000,
        )
        .sort((a, b) => b.at - a.at)[0] ?? null;
    quakeCache = { q, at: Date.now() };
    return q;
  } catch {
    return quakeCache?.q ?? null;
  }
}

// ── conditions at a point ────────────────────────────────────────────────

export interface Step {
  at: number;
  desc: string;
  descEn: string;
  icon: string;
  tempC: number;
  /** mm over the 3-hour step */
  tp: number;
  /** cloud cover % */
  cloud: number;
  humidity: number;
  windKmh: number;
  /** compass point the wind comes from */
  windFrom: string;
  visibility: string | null;
}

export interface Here {
  area: string | null;
  kmToArea: number | null;
  /** the BMKG step covering now, then the next 7 (a day ahead) */
  bmkg: Step[];
  now: {
    tempC: number;
    feelsC: number;
    /** mm/h falling now (Open-Meteo, 15-minute) */
    mmh: number;
    humidity: number;
    windKmh: number;
    isDay: boolean;
    /** cloud cover % by layer, CAPE (J/kg), cloud base (m) */
    cloudLow: number;
    cloudMid: number;
    cloudHigh: number;
    cape: number;
    baseM: number;
  } | null;
  warning: Warning | null;
  quake: Quake | null;
  at: number;
}

interface BmkgRaw {
  datetime: string;
  t: number;
  tcc: number;
  tp: number;
  weather_desc: string;
  weather_desc_en: string;
  wd: string;
  ws: number;
  hu: number;
  vs_text: string | null;
  image: string;
}

async function bmkgSteps(adm4: string): Promise<Step[]> {
  const r = await fetch(
    `https://api.bmkg.go.id/publik/prakiraan-cuaca?adm4=${adm4}`,
    { signal: AbortSignal.timeout(8_000), next: { revalidate: 900 } },
  );
  if (!r.ok) return [];
  const raw: BmkgRaw[] = (await r.json())?.data?.[0]?.cuaca?.flat() ?? [];
  const now = Date.now();
  return raw
    .map((e) => ({
      at: Date.parse(e.datetime),
      desc: e.weather_desc,
      descEn: e.weather_desc_en,
      icon: e.image,
      tempC: e.t,
      tp: e.tp,
      cloud: e.tcc,
      humidity: e.hu,
      windKmh: e.ws,
      windFrom: e.wd,
      visibility: e.vs_text,
    }))
    .filter((s) => s.at > now - 3 * 3_600_000)
    .slice(0, 8);
}

async function openMeteoNow(lat: number, lng: number): Promise<Here["now"]> {
  const url =
    "https://api.open-meteo.com/v1/forecast?" +
    new URLSearchParams({
      latitude: lat.toFixed(3),
      longitude: lng.toFixed(3),
      current:
        "temperature_2m,apparent_temperature,precipitation,relative_humidity_2m,wind_speed_10m,is_day,cloud_cover_low,cloud_cover_mid,cloud_cover_high,cape,dew_point_2m",
      timezone: "GMT",
    });
  const r = await fetch(url, {
    signal: AbortSignal.timeout(8_000),
    next: { revalidate: 600 },
  });
  if (!r.ok) return null;
  const c = (await r.json())?.current;
  if (!c) return null;
  return {
    tempC: c.temperature_2m,
    feelsC: c.apparent_temperature,
    // `current` precipitation is the preceding 15 minutes
    mmh: Math.max(0, (c.precipitation ?? 0) * 4),
    humidity: c.relative_humidity_2m,
    windKmh: c.wind_speed_10m,
    isDay: !!c.is_day,
    cloudLow: c.cloud_cover_low ?? 0,
    cloudMid: c.cloud_cover_mid ?? 0,
    cloudHigh: c.cloud_cover_high ?? 0,
    cape: c.cape ?? 0,
    // the lifting condensation level (Espy): where rising air condenses
    baseM: Math.max(
      0,
      Math.round(125 * ((c.temperature_2m ?? 0) - (c.dew_point_2m ?? 0))),
    ),
  };
}

export async function getHere(lat: number, lng: number): Promise<Here> {
  const near = JAKARTA_STATIONS.map((s) => ({
    s,
    d: km(lat, lng, s.lat, s.lon),
  })).sort((a, b) => a.d - b.d)[0];
  // beyond ~15 km the DKI kecamatan forecast says little about you
  const useBmkg = near && near.d <= 15;
  const [bmkg, now, warnings, quake] = await Promise.all([
    useBmkg ? bmkgSteps(near.s.adm4).catch(() => []) : Promise.resolve([]),
    openMeteoNow(lat, lng).catch(() => null),
    getWarnings().catch(() => [] as Warning[]),
    getQuake(),
  ]);
  return {
    area: useBmkg ? near.s.name : null,
    kmToArea: useBmkg ? +near.d.toFixed(1) : null,
    bmkg,
    now,
    warning: warningAt(warnings, lat, lng),
    quake,
    at: Date.now(),
  };
}
