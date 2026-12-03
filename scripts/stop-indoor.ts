/**
 * The inside of every station and BRT halte (what OpenStreetMap has of it).
 *
 *   bun scripts/stop-indoor.ts            (cached OSM pulls)
 *   bun scripts/stop-indoor.ts --refresh  (pulls the indoor extras again)
 *
 * Inputs:
 *   scripts/data/osm-stops.json.gz   the stop-facilities pull (platforms and
 *                                    station areas, entrances, lifts,
 *                                    escalators)
 *   scripts/data/osm-indoor.json.gz  extra pull: station buildings,
 *                                    railway=platform, stairs with levels,
 *                                    indoor=* (optional; retried on --refresh)
 *
 * Writes public/network/indoor.json.gz: per site (one KRL/MRT/LRT station or
 * one BRT halte), the real outline, platforms, entrances, lifts, escalators
 * and stairs. The interior itself is generated on the device
 * (src/lib/core/indoor.ts), because OSM has almost none of it.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import type { IndoorFile, IndoorSite } from "../src/lib/core/indoor";
import type { NetworkFile } from "../src/lib/core/network";
import {
  encodePolyline,
  type LatLng,
  simplify,
} from "../src/lib/core/polyline";

const NET = "public/network/network.json.gz";
const OUT = "public/network/indoor.json.gz";
const STOPS_CACHE = "scripts/data/osm-stops.json.gz";
const CACHE = "scripts/data/osm-indoor.json.gz";
const OVERPASS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

interface El {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  geometry?: { lat: number; lon: number }[];
  members?: { role: string; geometry?: { lat: number; lon: number }[] }[];
  tags?: Record<string, string>;
}

const file = JSON.parse(
  gunzipSync(readFileSync(NET)).toString(),
) as NetworkFile;
const S = file.stops;

// ── OSM ──────────────────────────────────────────────────────────────────────

let lat0 = 90;
let lat1 = -90;
let lng0 = 180;
let lng1 = -180;
for (let i = 0; i < S.id.length; i++) {
  if (S.kind[i] === 1) continue;
  lat0 = Math.min(lat0, S.lat[i]);
  lat1 = Math.max(lat1, S.lat[i]);
  lng0 = Math.min(lng0, S.lng[i]);
  lng1 = Math.max(lng1, S.lng[i]);
}
const bb = `${(lat0 - 0.01).toFixed(3)},${(lng0 - 0.01).toFixed(3)},${(lat1 + 0.01).toFixed(3)},${(lng1 + 0.01).toFixed(3)}`;
const QUERY = `[out:json][timeout:300];
(
  way["railway"="platform"](${bb});
  way["building"~"^(train_station|transportation)$"](${bb});
  way["building:part"]["railway"](${bb});
  way["highway"="steps"]["level"](${bb});
  way["highway"="steps"]["indoor"](${bb});
  nwr["indoor"~"^(room|area|corridor|level)$"](${bb});
  node["barrier"="turnstile"](${bb});
);
out tags geom;`;

async function pull(): Promise<El[] | null> {
  for (let round = 0; round < 3; round++)
    for (const url of OVERPASS) {
      try {
        console.log(`Overpass: ${url} (round ${round + 1})`);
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
        return ((await res.json()) as { elements: El[] }).elements;
      } catch (e) {
        console.log(`  failed: ${(e as Error).message}`);
        await new Promise((ok) => setTimeout(ok, 20_000));
      }
    }
  return null;
}

const load = (p: string): El[] =>
  existsSync(p)
    ? JSON.parse(gunzipSync(readFileSync(p)).toString()).elements
    : [];

let extra = load(CACHE);
if (
  !process.argv.includes("--offline") &&
  (process.argv.includes("--refresh") || !extra.length)
) {
  const got = await pull();
  if (got) {
    extra = got;
    writeFileSync(
      CACHE,
      gzipSync(
        JSON.stringify({ fetchedAt: new Date().toISOString(), elements: got }),
        { level: 9 },
      ),
    );
    console.log(`pulled ${got.length} indoor elements`);
  } else console.log("Overpass busy: building from the facilities pull only");
}
const els = [...load(STOPS_CACHE), ...extra];
console.log(`${els.length} OSM elements`);

// ── helpers ─────────────────────────────────────────────────────────────────

const R = Math.PI / 180;
const m = (a: LatLng, b: LatLng) =>
  Math.hypot(
    (a[0] - b[0]) * 110_540,
    (a[1] - b[1]) * 111_320 * Math.cos(a[0] * R),
  );
const pts = (e: El): LatLng[] =>
  e.geometry?.map((g) => [g.lat, g.lon] as LatLng) ??
  (e.lat != null && e.lon != null ? [[e.lat, e.lon]] : []);
const mid = (p: LatLng[]): LatLng => [
  p.reduce((a, q) => a + q[0], 0) / p.length,
  p.reduce((a, q) => a + q[1], 0) / p.length,
];
const closed = (p: LatLng[]) =>
  p.length >= 4 &&
  p[0][0] === p[p.length - 1][0] &&
  p[0][1] === p[p.length - 1][1];
const enc = (p: LatLng[], tol = 1) => {
  const s = simplify(p, tol);
  // keep rings closed after simplifying
  if (closed(p) && !closed(s)) s.push(s[0]);
  return encodePolyline(s);
};

// a coarse grid for "what is near this site"
const CELL = 0.004;
const grid = new Map<string, { e: El; c: LatLng; p: LatLng[] }[]>();
for (const e of els) {
  const p = pts(e);
  if (!p.length || !e.tags) continue;
  const c = mid(p);
  const k = `${Math.floor(c[0] / CELL)}:${Math.floor(c[1] / CELL)}`;
  const a = grid.get(k);
  const v = { e, c, p };
  if (a) a.push(v);
  else grid.set(k, [v]);
}
function near(c: LatLng, r: number) {
  const out: { e: El; c: LatLng; p: LatLng[]; d: number }[] = [];
  const i0 = Math.floor(c[0] / CELL);
  const j0 = Math.floor(c[1] / CELL);
  const n = Math.ceil(r / 400) + 1;
  for (let i = i0 - n; i <= i0 + n; i++)
    for (let j = j0 - n; j <= j0 + n; j++)
      for (const v of grid.get(`${i}:${j}`) ?? []) {
        // distance to the nearest vertex (big outlines have far centroids)
        const d = Math.min(m(c, v.c), ...v.p.map((q) => m(c, q)));
        if (d <= r) out.push({ ...v, d });
      }
  return out;
}

// the line's bearing at each stop, from the patterns
const brg = new Float32Array(S.lat.length).fill(Number.NaN);
for (const p of file.patterns)
  for (let k = 0; k + 1 < p.stops.length; k++) {
    const i = p.stops[k];
    if (!Number.isNaN(brg[i])) continue;
    const j = p.stops[k + 1];
    const y = (S.lng[j] - S.lng[i]) * Math.cos(S.lat[i] * R);
    brg[i] = (Math.atan2(y, S.lat[j] - S.lat[i]) / R + 360) % 360;
  }

// ── sites ───────────────────────────────────────────────────────────────────

const UNDERGROUND =
  /senayan|istora|bendungan hilir|setiabudi|dukuh atas|bundaran hi|thamrin|monas/i;
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/^(stasiun|halte|st\.?)\s+/, "")
    .replace(/\s+(arah\s+\w+|\d+)$/, "")
    .trim();

const groups = new Map<string, number[]>();
for (let i = 0; i < S.id.length; i++) {
  const k = S.kind[i];
  if (k === 1) continue;
  // BRT platforms belong to their halte; rail by line kind and name
  const parent = (S as unknown as { parent?: number[] }).parent?.[i];
  const key =
    k === 0
      ? `0:${parent != null && parent >= 0 ? parent : i}`
      : `${k}:${norm(S.name[i])}`;
  const g = groups.get(key);
  if (g) g.push(i);
  else groups.set(key, [i]);
}

const sites: IndoorSite[] = [];
const at: Record<string, number> = {};
const stats = { sites: 0, outline: 0, platforms: 0, entrances: 0, links: 0 };
for (const [key, idx] of groups) {
  const k = Number(key.split(":")[0]) as 0 | 2 | 3 | 4;
  const c: LatLng = mid(idx.map((i) => [S.lat[i], S.lng[i]] as LatLng));
  // rail stops of one name far apart are different stations: split by 400 m
  if (idx.some((i) => m(c, [S.lat[i], S.lng[i]]) > 400)) continue;
  const th = idx.map((i) => brg[i]).find((b) => !Number.isNaN(b)) ?? 0;
  const r = k === 0 ? 45 : 220;
  const around = near(c, r);
  const t = (v: { e: El }) => v.e.tags ?? {};

  // the right mode, and right at this site's own stops (Dukuh Atas has
  // KRL, MRT and LRT within 150 m of each other)
  const stopPts = idx.map((i) => [S.lat[i], S.lng[i]] as LatLng);
  const atStops = (v: { p: LatLng[] }, r: number) =>
    v.p.some((q) => stopPts.some((sp) => m(sp, q) < r)) ||
    stopPts.some((sp) => m(sp, mid(v.p)) < r);
  const modeOk = (tg: Record<string, string>) =>
    tg.subway === "yes"
      ? k === 3
      : tg.light_rail === "yes"
        ? k === 4
        : tg.train === "yes"
          ? k === 2
          : true;
  const shellW = around.filter(
    (v) =>
      closed(v.p) &&
      (k === 0
        ? t(v).public_transport === "platform" ||
          t(v).building === "transportation"
        : t(v).public_transport === "station" ||
          t(v).building === "train_station" ||
          (t(v).building === "transportation" && v.d < 80) ||
          !!t(v)["building:part"]) &&
      modeOk(t(v)) &&
      atStops(v, 60),
  );
  const platW = around.filter(
    (v) =>
      v.e.type === "way" &&
      (t(v).railway === "platform" ||
        (t(v).public_transport === "platform" &&
          (k === 0 ? closed(v.p) : t(v).bus !== "yes"))) &&
      modeOk(t(v)) &&
      (k === 0 ? v.d < 30 : atStops(v, 50)),
  );
  const ent = around.filter(
    (v) =>
      v.e.type === "node" &&
      (k === 3
        ? t(v).railway === "subway_entrance"
        : t(v).railway === "train_station_entrance" ||
          (!!t(v).entrance && !!t(v).railway)) &&
      v.d < (k === 3 ? 260 : 160),
  );
  const lifts = around.filter(
    (v) => v.e.type === "node" && t(v).highway === "elevator" && v.d < 120,
  );
  const esc = around.filter(
    (v) => v.e.type === "way" && !!t(v).conveying && v.d < 140,
  );
  const steps = around.filter(
    (v) =>
      v.e.type === "way" &&
      t(v).highway === "steps" &&
      !t(v).conveying &&
      !t(v).bridge &&
      v.d < 120,
  );

  const site: IndoorSite = {
    n: S.name[idx[0]].replace(/\s+(arah\s+\w+|\d+)$/i, ""),
    k,
    s: idx.map((i) => S.id[i]),
    c: [+c[0].toFixed(6), +c[1].toFixed(6)],
    th: Math.round(th),
  };
  if (k === 3 && UNDERGROUND.test(site.n)) site.u = 1;
  // BRT: the halte polygon is both the outline and the platform
  if (k === 0) {
    const poly = [...platW, ...shellW].sort((a, b) => a.d - b.d)[0];
    if (poly) {
      site.sh = [enc(poly.p)];
      site.pl = [enc(poly.p)];
    }
  } else {
    if (shellW.length) site.sh = shellW.slice(0, 3).map((v) => enc(v.p, 1.5));
    if (platW.length) site.pl = platW.slice(0, 12).map((v) => enc(v.p, 1));
  }
  if (ent.length)
    site.e = ent
      .slice(0, 12)
      .map((v) => [
        +v.c[0].toFixed(6),
        +v.c[1].toFixed(6),
        (v.e.tags?.ref ?? v.e.tags?.["ref:entrance"] ?? "").slice(0, 6),
      ]);
  if (lifts.length)
    site.lf = lifts
      .slice(0, 8)
      .map((v) => [+v.c[0].toFixed(6), +v.c[1].toFixed(6)]);
  if (esc.length) site.es = esc.slice(0, 16).map((v) => enc(v.p, 0.5));
  if (steps.length) site.st = steps.slice(0, 12).map((v) => enc(v.p, 0.5));

  // a halte with nothing real is better served by the schematic
  if (k === 0 && !site.sh) continue;
  const n = sites.push(site) - 1;
  for (const id of site.s) at[id] = n;
  stats.sites++;
  if (site.sh) stats.outline++;
  if (site.pl) stats.platforms++;
  if (site.e) stats.entrances++;
  if (site.lf || site.es || site.st) stats.links++;
}

const out: IndoorFile = {
  builtAt: new Date().toISOString(),
  source: `OpenStreetMap contributors (ODbL), via Overpass; interiors generated`,
  sites,
  at,
};
const gz = gzipSync(JSON.stringify(out), { level: 9 });
writeFileSync(OUT, gz);
console.log(`${sites.length} sites · ${gz.length} bytes gz`, stats);
const byKind: Record<number, number> = {};
for (const s of sites) byKind[s.k] = (byKind[s.k] ?? 0) + 1;
console.log("by kind (0 BRT, 2 KRL, 3 MRT, 4 LRT):", byKind);
