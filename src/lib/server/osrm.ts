import "server-only";
import { type LatLng, simplify } from "@/lib/core/polyline";

// Road geometry from the public OSRM demo servers (rate-limited: results
// are cached in memory, keyed by coordinates rounded to ~100 m).

const ENDPOINTS: Record<"car" | "foot", string[]> = {
  car: [
    "https://router.project-osrm.org/route/v1/driving",
    "https://routing.openstreetmap.de/routed-car/route/v1/driving",
  ],
  foot: ["https://routing.openstreetmap.de/routed-foot/route/v1/foot"],
};

export interface Road {
  path: LatLng[];
  meters: number;
  seconds: number;
}

const cache = new Map<string, Road>();
// a failure (timeout, rate limit) is only remembered briefly, so one bad
// moment doesn't leave a route drawn as a straight line for good
const failed = new Map<string, number>();
const RETRY_MS = 2 * 60_000;

export async function road(
  profile: "car" | "foot",
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): Promise<Road | null> {
  const r = (x: number) => x.toFixed(3);
  const key = `${profile}:${r(a.lat)},${r(a.lng)};${r(b.lat)},${r(b.lng)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  if (Date.now() - (failed.get(key) ?? 0) < RETRY_MS) return null;
  // long rides (Bogor → Jakarta) take the demo servers a while
  const km = Math.hypot((b.lat - a.lat) * 110.6, (b.lng - a.lng) * 111.3);
  const timeout = profile === "car" ? (km > 15 ? 14_000 : 8_000) : 5_000;
  let out: Road | null = null;
  for (const base of ENDPOINTS[profile]) {
    try {
      const res = await fetch(
        // full geometry: "simplified" is thinned for a zoomed-out overview, so
        // at street zoom a long ride cut straight across blocks
        `${base}/${a.lng},${a.lat};${b.lng},${b.lat}?overview=full&geometries=geojson`,
        {
          signal: AbortSignal.timeout(timeout),
          next: { revalidate: 86_400 },
        },
      );
      if (!res.ok) continue;
      const j = await res.json();
      const route = j?.routes?.[0];
      if (j.code !== "Ok" || !route) continue;
      out = {
        // within 3 m of the road: small, and still on the street up close
        path: simplify(
          (route.geometry.coordinates as [number, number][]).map(
            ([lng, lat]) => [lat, lng] as LatLng,
          ),
          3,
        ),
        meters: route.distance,
        seconds: route.duration,
      };
      break;
    } catch {
      // next endpoint
    }
  }
  // both OSRM servers busy or rate-limited: FOSSGIS's Valhalla, also free
  out ??= await valhallaRoute(profile, a, b);
  if (cache.size > 5000) cache.clear();
  if (out) {
    cache.set(key, out);
    failed.delete(key);
  } else failed.set(key, Date.now());
  return out;
}

const tables = new Map<string, (number | null)[]>();

/**
 * Real walking metres between one place and many stops, from OSRM's foot
 * table service: a straight line ignores rivers, rail lines and walls.
 * `toPlace` flips the direction (stops → place, for the last walk).
 * Null entries are stops the footpath network can't reach; null overall
 * means the service didn't answer (callers fall back to straight lines).
 */
export async function walkTable(
  place: { lat: number; lng: number },
  stops: { lat: number; lng: number }[],
  toPlace = false,
): Promise<(number | null)[] | null> {
  if (!stops.length) return [];
  const r = (x: number) => x.toFixed(4);
  const key = `${toPlace ? "in" : "out"}:${r(place.lat)},${r(place.lng)}:${stops.map((s) => `${r(s.lat)},${r(s.lng)}`).join(";")}`;
  if (tables.has(key)) return tables.get(key) ?? null;
  const coords = [place, ...stops].map((p) => `${p.lng},${p.lat}`).join(";");
  const rest = stops.map((_, i) => i + 1).join(";");
  const q = toPlace
    ? `sources=${rest}&destinations=0`
    : `sources=0&destinations=${rest}`;
  let out: (number | null)[] | null = null;
  try {
    const res = await fetch(
      `https://routing.openstreetmap.de/routed-foot/table/v1/foot/${coords}?${q}&annotations=distance`,
      { signal: AbortSignal.timeout(4_000), next: { revalidate: 86_400 } },
    );
    if (res.ok) {
      const j = await res.json();
      if (j.code === "Ok") {
        const d = j.distances as (number | null)[][];
        out = toPlace ? d.map((row) => row[0]) : d[0];
      }
    }
  } catch {
    // no answer: try Valhalla below
  }
  out ??= await valhallaTable(place, stops, toPlace);
  if (tables.size > 2000) tables.clear();
  if (out) tables.set(key, out);
  return out;
}

// ── fallback: Valhalla (valhalla1.openstreetmap.de, FOSSGIS, keyless) ─────

const VALHALLA = "https://valhalla1.openstreetmap.de";

/** Valhalla's shapes are polylines at 1e6 precision */
function decode6(str: string): LatLng[] {
  const out: LatLng[] = [];
  let i = 0;
  let lat = 0;
  let lng = 0;
  const next = () => {
    let shift = 0;
    let result = 0;
    let b: number;
    do {
      b = str.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < str.length) {
    lat += next();
    lng += next();
    out.push([lat / 1e6, lng / 1e6]);
  }
  return out;
}

async function valhallaRoute(
  profile: "car" | "foot",
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): Promise<Road | null> {
  try {
    const res = await fetch(`${VALHALLA}/route`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        locations: [
          { lat: a.lat, lon: a.lng },
          { lat: b.lat, lon: b.lng },
        ],
        costing: profile === "foot" ? "pedestrian" : "auto",
        directions_type: "none",
      }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const j = await res.json();
    const leg = j?.trip?.legs?.[0];
    if (!leg?.shape) return null;
    return {
      path: simplify(decode6(leg.shape), 3),
      meters: (j.trip.summary?.length ?? 0) * 1000,
      seconds: j.trip.summary?.time ?? 0,
    };
  } catch {
    return null;
  }
}

async function valhallaTable(
  place: { lat: number; lng: number },
  stops: { lat: number; lng: number }[],
  toPlace: boolean,
): Promise<(number | null)[] | null> {
  const p = [{ lat: place.lat, lon: place.lng }];
  const s = stops.map((x) => ({ lat: x.lat, lon: x.lng }));
  try {
    const res = await fetch(`${VALHALLA}/sources_to_targets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sources: toPlace ? s : p,
        targets: toPlace ? p : s,
        costing: "pedestrian",
      }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    const j = await res.json();
    const m = j?.sources_to_targets as
      | { distance: number | null }[][]
      | undefined;
    if (!m) return null;
    const km = toPlace
      ? m.map((row) => row[0]?.distance)
      : m[0].map((c) => c.distance);
    return km.map((d) => (d == null ? null : d * 1000));
  } catch {
    return null;
  }
}
