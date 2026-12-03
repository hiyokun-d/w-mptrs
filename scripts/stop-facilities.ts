/**
 * What each halte and station is like on the ground, from OpenStreetMap.
 *
 *   bun scripts/stop-facilities.ts            (uses the cached OSM pull)
 *   bun scripts/stop-facilities.ts --refresh  (pulls OSM again via Overpass)
 *
 * For every stop in public/network/network.json.gz:
 *   - how you reach the platform: a footbridge (JPO, with its real geometry,
 *     roofed or not, ramp or stairs), a signalised or zebra crossing, or level
 *   - shelter and bench at roadside stops, wheelchair access
 *   - for rail stations: entrances, lifts, escalators
 *   - nearby: toilets, mushola, ATM, motorcycle / bicycle parking
 *
 * Writes public/network/stops-info.json.gz, keyed by stop id (so it survives
 * network rebuilds that shift stop indices). Overpass is free and keyless;
 * the raw pull is cached in scripts/data/osm-stops.json.gz.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import type { StopFacilities, StopsInfoFile } from "../src/lib/core/facilities";
import { haversine, type NetworkFile } from "../src/lib/core/network";
import {
  encodePolyline,
  type LatLng,
  simplify,
} from "../src/lib/core/polyline";

const NET = "public/network/network.json.gz";
const OUT = "public/network/stops-info.json.gz";
const CACHE = "scripts/data/osm-stops.json.gz";
const OVERPASS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];

const file = JSON.parse(
  gunzipSync(readFileSync(NET)).toString(),
) as NetworkFile;
const S = file.stops;

// ── the OSM pull ─────────────────────────────────────────────────────────────
interface El {
  type: "node" | "way";
  id: number;
  lat?: number;
  lon?: number;
  geometry?: { lat: number; lon: number }[];
  tags?: Record<string, string>;
}

let lat0 = 90;
let lat1 = -90;
let lng0 = 180;
let lng1 = -180;
for (let i = 0; i < S.id.length; i++) {
  lat0 = Math.min(lat0, S.lat[i]);
  lat1 = Math.max(lat1, S.lat[i]);
  lng0 = Math.min(lng0, S.lng[i]);
  lng1 = Math.max(lng1, S.lng[i]);
}
const bb = `${(lat0 - 0.01).toFixed(3)},${(lng0 - 0.01).toFixed(3)},${(lat1 + 0.01).toFixed(3)},${(lng1 + 0.01).toFixed(3)}`;
const QUERY = `[out:json][timeout:300];
(
  node["highway"="bus_stop"](${bb});
  node["public_transport"~"^(platform|station|stop_position)$"](${bb});
  way["public_transport"~"^(platform|station)$"](${bb});
  node["railway"~"^(station|halt|subway_entrance|train_station_entrance)$"](${bb});
  node["entrance"]["railway"](${bb});
  way["highway"~"^(footway|steps|path|pedestrian)$"]["bridge"](${bb});
  way["highway"="steps"]["conveying"](${bb});
  node["highway"="elevator"](${bb});
  node["highway"="crossing"](${bb});
  node["amenity"~"^(toilets|atm|motorcycle_parking|bicycle_parking)$"](${bb});
  nwr["amenity"="place_of_worship"]["religion"="muslim"](${bb});
);
out tags geom;`;

async function pull(): Promise<El[]> {
  for (const url of OVERPASS) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        console.log(`Overpass: ${url} (try ${attempt + 1})`);
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            "user-agent": "w-mptrs-build/1.0 (research prototype)",
            accept: "application/json",
          },
          body: `data=${encodeURIComponent(QUERY)}`,
          signal: AbortSignal.timeout(400_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const j = (await res.json()) as { elements: El[] };
        return j.elements;
      } catch (e) {
        console.log(`  failed: ${(e as Error).message}`);
        await new Promise((ok) => setTimeout(ok, 10_000 * (attempt + 1)));
      }
    }
  }
  throw new Error("every Overpass server failed");
}

let els: El[];
if (existsSync(CACHE) && !process.argv.includes("--refresh")) {
  els = JSON.parse(gunzipSync(readFileSync(CACHE)).toString()).elements;
  console.log(`cached OSM pull: ${els.length} elements`);
} else {
  els = await pull();
  writeFileSync(
    CACHE,
    gzipSync(
      JSON.stringify({ fetchedAt: new Date().toISOString(), elements: els }),
      { level: 9 },
    ),
  );
  console.log(`pulled ${els.length} OSM elements`);
}

// ── spatial index ────────────────────────────────────────────────────────────
type Pt = { lat: number; lng: number; tags: Record<string, string> };
type Line = { pts: LatLng[]; tags: Record<string, string> };
const CELL = 0.004;
const keyOf = (lat: number, lng: number) =>
  `${Math.floor(lat / CELL)}:${Math.floor(lng / CELL)}`;
class Grid<T> {
  m = new Map<string, T[]>();
  add(lat: number, lng: number, v: T) {
    const k = keyOf(lat, lng);
    const a = this.m.get(k);
    if (a) a.push(v);
    else this.m.set(k, [v]);
  }
  around(lat: number, lng: number, r: number): T[] {
    const n = Math.ceil(r / (CELL * 111_000)) + 1;
    const ci = Math.floor(lat / CELL);
    const cj = Math.floor(lng / CELL);
    const out = new Set<T>();
    for (let i = -n; i <= n; i++)
      for (let j = -n; j <= n; j++)
        for (const v of this.m.get(`${ci + i}:${cj + j}`) ?? []) out.add(v);
    return [...out];
  }
}

const centre = (e: El): [number, number] | null => {
  if (e.lat != null && e.lon != null) return [e.lat, e.lon];
  const g = e.geometry;
  if (!g?.length) return null;
  return [
    g.reduce((a, p) => a + p.lat, 0) / g.length,
    g.reduce((a, p) => a + p.lon, 0) / g.length,
  ];
};

const busStops = new Grid<Pt>();
const stations = new Grid<Pt>();
const entrances = new Grid<Pt>();
const crossings = new Grid<Pt>();
const lifts = new Grid<Pt>();
const amen = new Grid<Pt>();
const bridges = new Grid<Line>();
const escalators = new Grid<Line>();
let nBridges = 0;
for (const e of els) {
  const t = e.tags ?? {};
  const c = centre(e);
  if (!c) continue;
  const p: Pt = { lat: c[0], lng: c[1], tags: t };
  if (e.type === "way" && t.bridge && t.bridge !== "no" && e.geometry) {
    const line: Line = {
      pts: e.geometry.map((g) => [g.lat, g.lon] as LatLng),
      tags: t,
    };
    // indexed at every vertex so a long bridge is found from either end
    const seen = new Set<string>();
    for (const [la, lo] of line.pts) {
      const k = keyOf(la, lo);
      if (seen.has(k)) continue;
      seen.add(k);
      bridges.add(la, lo, line);
    }
    nBridges++;
    continue;
  }
  if (e.type === "way" && t.highway === "steps" && t.conveying && e.geometry) {
    escalators.add(c[0], c[1], {
      pts: e.geometry.map((g) => [g.lat, g.lon] as LatLng),
      tags: t,
    });
    continue;
  }
  if (t.highway === "crossing") crossings.add(c[0], c[1], p);
  else if (t.highway === "elevator") lifts.add(c[0], c[1], p);
  else if (
    t.railway === "subway_entrance" ||
    t.railway === "train_station_entrance" ||
    (t.entrance && t.railway)
  )
    entrances.add(c[0], c[1], p);
  else if (t.amenity) amen.add(c[0], c[1], p);
  else if (
    t.public_transport === "station" ||
    t.railway === "station" ||
    t.railway === "halt"
  )
    stations.add(c[0], c[1], p);
  if (
    t.highway === "bus_stop" ||
    t.public_transport === "platform" ||
    t.public_transport === "stop_position"
  )
    busStops.add(c[0], c[1], p);
}
console.log(`${nBridges} footbridge ways indexed`);

// ── geometry helpers ─────────────────────────────────────────────────────────
/** metres from a point to a polyline, and the nearest point on it */
function toLine(lat: number, lng: number, pts: LatLng[]) {
  const kx = 111_320 * Math.cos((lat * Math.PI) / 180);
  const ky = 110_540;
  let best = Number.POSITIVE_INFINITY;
  for (let i = 1; i < pts.length; i++) {
    const ax = (pts[i - 1][1] - lng) * kx;
    const ay = (pts[i - 1][0] - lat) * ky;
    const bx = (pts[i][1] - lng) * kx;
    const by = (pts[i][0] - lat) * ky;
    const dx = bx - ax;
    const dy = by - ay;
    const L = dx * dx + dy * dy || 1;
    const u = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L));
    const x = ax + u * dx;
    const y = ay + u * dy;
    best = Math.min(best, Math.hypot(x, y));
  }
  return best;
}
const lineLen = (pts: LatLng[]) =>
  pts
    .slice(1)
    .reduce((a, p, i) => a + haversine(pts[i][0], pts[i][1], p[0], p[1]), 0);

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(
      /\b(halte|stasiun|station|st\.?|mrt|lrt|krl|tj|transjakarta)\b/g,
      "",
    )
    .replace(/[^a-z0-9]/g, "");
const similar = (a: string, b: string) => {
  const x = norm(a);
  const y = norm(b);
  return !!x && !!y && (x.includes(y) || y.includes(x));
};

const wheel = (v?: string): 0 | 1 | 2 | 3 =>
  v === "yes" ? 3 : v === "limited" ? 2 : v === "no" ? 1 : 0;
const yes = (v?: string) => !!v && v !== "no" && v !== "0";

/** connected footbridge ways around a halte, joined into one walkable piece */
function jpoAt(lat: number, lng: number, maxM: number) {
  const near = bridges
    .around(lat, lng, maxM + 60)
    .map((l) => ({ l, d: toLine(lat, lng, l.pts) }))
    .filter((x) => x.d <= maxM)
    .sort((a, b) => a.d - b.d);
  if (!near.length) return null;
  // grow from the nearest way through ways sharing an end vertex (ramps,
  // stairs and the deck are separate ways in OSM)
  const group = [near[0].l];
  const ends = (l: Line) => [l.pts[0], l.pts[l.pts.length - 1]];
  const same = (a: LatLng, b: LatLng) =>
    Math.abs(a[0] - b[0]) < 2e-6 && Math.abs(a[1] - b[1]) < 2e-6;
  const pool = bridges.around(lat, lng, 260);
  for (let grew = true; grew && group.length < 8; ) {
    grew = false;
    for (const l of pool) {
      if (group.includes(l)) continue;
      if (
        group.some(
          (g) =>
            ends(g).some((e) => l.pts.some((p) => same(p, e))) ||
            ends(l).some((e) => g.pts.some((p) => same(p, e))),
        )
      ) {
        group.push(l);
        grew = true;
      }
    }
  }
  // the deck and its ramps as separate polylines; the UI draws them all
  const parts = group.map((g) => simplify(g.pts, 2));
  const tags = group.map((g) => g.tags);
  const covered = tags.some(
    (t) =>
      yes(t.covered) || t.roof === "yes" || (t.layer === "1" && yes(t.covered)),
  );
  const stairs = tags.some((t) => t.highway === "steps");
  const ramp =
    tags.some((t) => yes(t.ramp) || yes(t["ramp:wheelchair"])) ||
    (!stairs && lineLen(group.flatMap((g) => g.pts)) > 60);
  const lift = lifts.around(lat, lng, 90).length > 0;
  return {
    p: parts.map((pts) => encodePolyline(pts)),
    c: covered ? 1 : 0,
    r: ramp ? 1 : 0,
    st: stairs ? 1 : 0,
    lf: lift ? 1 : 0,
    m: Math.round(parts.reduce((a, pts) => a + lineLen(pts), 0)),
    d: Math.round(near[0].d),
  } as const;
}

function crossingAt(lat: number, lng: number, maxM: number) {
  let best: { d: number; t: Record<string, string> } | null = null;
  for (const c of crossings.around(lat, lng, maxM)) {
    const d = haversine(lat, lng, c.lat, c.lng);
    if (d <= maxM && (!best || d < best.d)) best = { d, t: c.tags };
  }
  if (!best) return null;
  const k = best.t.crossing ?? "";
  return {
    signal: k === "traffic_signals" || best.t.crossing_ref === "pelican",
    d: Math.round(best.d),
  };
}

const count = (lat: number, lng: number, r: number, ok: (p: Pt) => boolean) =>
  amen
    .around(lat, lng, r)
    .filter((p) => ok(p) && haversine(lat, lng, p.lat, p.lng) <= r).length;

// ── per stop ─────────────────────────────────────────────────────────────────
const info: Record<string, StopFacilities> = {};
const stats = {
  jpo: 0,
  jpoCovered: 0,
  crossing: 0,
  shelter: 0,
  noShelter: 0,
  wheel: 0,
  entrances: 0,
};
const done = new Set<number>();
for (let i = 0; i < S.id.length; i++) {
  const kind = S.kind[i];
  // a BRT platform shares its halte's record (looked up via `alias`)
  if (kind === 0 && S.parent[i] >= 0 && S.parent[i] !== i) continue;
  if (done.has(i)) continue;
  done.add(i);
  const lat = S.lat[i];
  const lng = S.lng[i];
  const f: StopFacilities = {};

  if (kind === 0) {
    // BRT halte: roofed, in the road's median almost everywhere
    f.s = 2;
    const j = jpoAt(lat, lng, 70);
    if (j) {
      f.a = "jpo";
      f.j = j;
      stats.jpo++;
      if (j.c) stats.jpoCovered++;
    } else {
      const x = crossingAt(lat, lng, 70);
      if (x) {
        f.a = x.signal ? "sig" : "x";
        stats.crossing++;
      }
    }
    const osm = busStops
      .around(lat, lng, 90)
      .find(
        (p) =>
          haversine(lat, lng, p.lat, p.lng) < 90 &&
          (!p.tags.name || similar(p.tags.name, S.name[i])),
      );
    f.w = wheel(osm?.tags.wheelchair);
  } else if (kind === 1) {
    const near = busStops
      .around(lat, lng, 30)
      .map((p) => ({ p, d: haversine(lat, lng, p.lat, p.lng) }))
      .filter((x) => x.d <= 30)
      .sort((a, b) => a.d - b.d)[0]?.p;
    if (near) {
      const sh = near.tags.shelter;
      f.s = sh === "yes" ? 2 : sh === "no" ? 1 : 0;
      if (near.tags.bench === "yes") f.b = 1;
      f.w = wheel(near.tags.wheelchair);
      if (f.s === 2) stats.shelter++;
      if (f.s === 1) stats.noShelter++;
    }
    const x = crossingAt(lat, lng, 60);
    if (x) f.a = x.signal ? "sig" : "x";
  } else {
    // rail: station, entrances, lifts and escalators
    f.s = 2;
    const st = stations
      .around(lat, lng, 350)
      .map((p) => ({ p, d: haversine(lat, lng, p.lat, p.lng) }))
      .filter((x) => x.d < 350)
      .sort(
        (a, b) =>
          Number(!similar(a.p.tags.name ?? "", S.name[i])) -
            Number(!similar(b.p.tags.name ?? "", S.name[i])) || a.d - b.d,
      )[0]?.p;
    f.w = wheel(st?.tags.wheelchair);
    // MRT: subway entrances; KRL / LRT: their own entrances, close by (an
    // MRT entrance next door is not the KRL station's)
    const entR = kind === 3 ? 260 : 140;
    const ent = entrances
      .around(lat, lng, entR)
      .filter(
        (p) =>
          haversine(lat, lng, p.lat, p.lng) <= entR &&
          (kind === 3) === (p.tags.railway === "subway_entrance"),
      )
      .slice(0, 8)
      .map(
        (p) =>
          [
            Math.round(p.lat * 1e6) / 1e6,
            Math.round(p.lng * 1e6) / 1e6,
            p.tags.ref ?? p.tags.name ?? p.tags["ref:entrance"] ?? "",
          ] as [number, number, string],
      );
    if (ent.length) {
      f.e = ent;
      stats.entrances++;
    }
    f.l = lifts
      .around(lat, lng, 220)
      .filter((p) => haversine(lat, lng, p.lat, p.lng) <= 220).length;
    f.es = escalators
      .around(lat, lng, 220)
      .filter((l) => toLine(lat, lng, l.pts) <= 220).length;
    const j = jpoAt(lat, lng, 120);
    if (j) f.j = j;
    f.mp = count(lat, lng, 400, (p) => p.tags.amenity === "motorcycle_parking");
    f.bp = count(lat, lng, 300, (p) => p.tags.amenity === "bicycle_parking");
  }
  if (f.w) stats.wheel++;
  if (kind !== 1) {
    f.t = count(
      lat,
      lng,
      kind === 0 ? 120 : 220,
      (p) => p.tags.amenity === "toilets",
    );
    f.mq = count(lat, lng, 300, (p) => p.tags.amenity === "place_of_worship");
    f.atm = count(lat, lng, 200, (p) => p.tags.amenity === "atm");
  }
  // drop zeros: most stops have little, and the file is downloaded
  for (const k of Object.keys(f) as (keyof StopFacilities)[])
    if (f[k] === 0) delete f[k];
  if (Object.keys(f).length) info[S.id[i]] = f;
}

// BRT platforms → their halte
const alias: Record<string, string> = {};
for (let i = 0; i < S.id.length; i++)
  if (S.kind[i] === 0 && S.parent[i] >= 0 && S.parent[i] !== i)
    alias[S.id[i]] = S.id[S.parent[i]];

const out: StopsInfoFile = {
  builtAt: new Date().toISOString(),
  network: file.version,
  source:
    "OpenStreetMap contributors (ODbL), via Overpass: footbridges, crossings, shelters, entrances, lifts, amenities",
  info,
  alias,
};
const gz = gzipSync(JSON.stringify(out), { level: 9 });
writeFileSync(OUT, gz);
console.log(
  `${Object.keys(info).length} stops described · ${gz.length} bytes gz`,
  stats,
);
