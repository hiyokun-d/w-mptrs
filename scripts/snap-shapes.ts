/**
 * Gives every transit pattern a shape that follows the real road or track.
 *
 * Many TransJakarta GTFS shapes, and every rail pattern, are drawn stop to
 * stop in straight lines — across houses and rivers. This post-processes
 * public/network/network.json.gz:
 *   - buses: OSRM driving route through every stop (public demo servers)
 *   - rail:  shortest path on OpenStreetMap's railway lines (Overpass)
 * A hop that comes back as a big detour keeps its straight line. Results are
 * cached in scripts/data/snap-cache.json, so a re-run only asks for what's new.
 *
 *   bun scripts/snap-shapes.ts            # snap coarse shapes
 *   bun scripts/snap-shapes.ts --all-bus  # also re-snap buses that look fine
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import type { NetworkFile } from "../src/lib/core/network";
import {
  decodePolyline,
  encodePolyline,
  type LatLng,
  simplify,
} from "../src/lib/core/polyline";

const NET = "public/network/network.json.gz";
const MANIFEST = "public/network/manifest.json";
const CACHE = "scripts/data/snap-cache.json";
const ALL_BUS = process.argv.includes("--all-bus");

const file = JSON.parse(
  gunzipSync(readFileSync(NET)).toString(),
) as NetworkFile;
const S = file.stops;
const cache: Record<string, LatLng[] | null> = existsSync(CACHE)
  ? JSON.parse(readFileSync(CACHE, "utf8"))
  : {};
const saveCache = () => writeFileSync(CACHE, JSON.stringify(cache));

const R = 6_371_000;
function hav(a: LatLng, b: LatLng) {
  const dLat = ((b[0] - a[0]) * Math.PI) / 180;
  const dLng = ((b[1] - a[1]) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a[0] * Math.PI) / 180) *
      Math.cos((b[0] * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const len = (p: LatLng[]) =>
  p.reduce((s, q, i) => (i ? s + hav(p[i - 1], q) : 0), 0);
const stopAt = (s: number): LatLng => [S.lat[s], S.lng[s]];
const segKey = (mode: string, a: number, b: number) =>
  `${mode}:${S.lat[a].toFixed(5)},${S.lng[a].toFixed(5)};${S.lat[b].toFixed(5)},${S.lng[b].toFixed(5)}`;
/** a snapped hop is believable if it isn't a wild detour */
const sane = (p: LatLng[], a: LatLng, b: LatLng) => {
  const d = hav(a, b);
  return len(p) <= Math.max(d * 2.2, d + 900);
};
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

// ── buses: OSRM through all stops, cut back into stop-to-stop hops ──────────

const OSRM = [
  "https://router.project-osrm.org/route/v1/driving",
  "https://routing.openstreetmap.de/routed-car/route/v1/driving",
];

async function osrmChunk(stops: number[]): Promise<(LatLng[] | null)[]> {
  const coords = stops.map((s) => `${S.lng[s]},${S.lat[s]}`).join(";");
  // a stop can sit on the median busway: prefer the nearest carriageway, but
  // a stop further than that from any road (NoSegment) gets a free snap
  const radiuses = stops.map(() => "80").join(";");
  const none = () => stops.slice(1).map(() => null);
  for (const tight of [true, false]) {
    let answered = false;
    for (let attempt = 0; attempt < 4 && !answered; attempt++) {
      for (const base of OSRM) {
        try {
          const res = await fetch(
            `${base}/${coords}?overview=false&steps=true&geometries=geojson&continue_straight=true${tight ? `&radiuses=${radiuses}` : ""}`,
            { signal: AbortSignal.timeout(30_000) },
          );
          if (res.status === 429 || res.status >= 500) {
            await sleep(3000);
            continue;
          }
          const j = await res.json().catch(() => null);
          answered = true;
          if (j?.code !== "Ok") break; // NoRoute / NoSegment: loosen or give up
          return (
            j.routes[0].legs as {
              steps: { geometry: { coordinates: [number, number][] } }[];
            }[]
          ).map((leg) => {
            const p: LatLng[] = [];
            for (const st of leg.steps)
              for (const [lng, lat] of st.geometry.coordinates) {
                const last = p[p.length - 1];
                if (!last || last[0] !== lat || last[1] !== lng)
                  p.push([lat, lng]);
              }
            return p.length >= 2 ? p : null;
          });
        } catch {
          // timeout or network: try the other server
        }
      }
      if (!answered) await sleep(2000 * (attempt + 1));
    }
    if (!answered) throw new Error("OSRM unreachable");
  }
  return none();
}

async function snapBus(stops: number[]): Promise<(LatLng[] | null)[]> {
  const out: (LatLng[] | null)[] = new Array(stops.length - 1).fill(null);
  const todo: number[] = [];
  for (let i = 0; i < stops.length - 1; i++) {
    const k = segKey("bus", stops[i], stops[i + 1]);
    if (k in cache) out[i] = cache[k];
    else todo.push(i);
  }
  if (!todo.length) return out;
  // chunks of ≤ 40 stops sharing their end stop
  for (let s = 0; s < stops.length - 1; s += 39) {
    const idx = Array.from(
      { length: Math.min(40, stops.length - s) },
      (_, i) => s + i,
    );
    if (!idx.slice(0, -1).some((i) => todo.includes(i))) continue;
    let legs = await osrmChunk(idx.map((i) => stops[i]));
    // one unreachable stop sinks the whole chunk: then go hop by hop
    if (idx.length > 2 && legs.every((l) => !l)) {
      legs = [];
      for (let k = 0; k < idx.length - 1; k++) {
        if (!todo.includes(idx[k])) {
          legs.push(out[idx[k]]);
          continue;
        }
        legs.push((await osrmChunk([stops[idx[k]], stops[idx[k] + 1]]))[0]);
        await sleep(400);
      }
    }
    legs.forEach((p, j) => {
      const i = s + j;
      const a = stopAt(stops[i]);
      const b = stopAt(stops[i + 1]);
      const ok = p && sane(p, a, b) ? simplify(p, 2) : null;
      cache[segKey("bus", stops[i], stops[i + 1])] = ok;
      out[i] = ok;
    });
    await sleep(1100); // be kind to the demo server
  }
  return out;
}

// ── rail: Dijkstra on OSM railway ways ──────────────────────────────────────

type Graph = {
  lat: Float64Array;
  lng: Float64Array;
  adj: { to: number; w: number }[][];
  /** spatial hash: cell → node ids */
  grid: Map<string, number[]>;
};
const RAIL_TAGS: Record<string, string[]> = {
  krl: ["rail"],
  mrt: ["subway", "rail", "light_rail"],
  lrt: ["light_rail", "rail", "monorail"],
};
const graphs = new Map<string, Graph>();

async function railGraph(mode: string): Promise<Graph> {
  const have = graphs.get(mode);
  if (have) return have;
  const tags = RAIL_TAGS[mode] ?? ["rail"];
  const bbox = "-6.95,106.2,-5.9,107.5";
  const q = `[out:json][timeout:120];way["railway"~"^(${tags.join("|")})$"]["service"!~"yard|siding|spur"](${bbox});(._;>;);out skel qt;`;
  const cacheKey = `overpass:${tags.join(",")}`;
  let raw = cache[cacheKey] as unknown as {
    nodes: [number, number, number][];
    ways: number[][];
  } | null;
  if (!raw) {
    let j: {
      elements: {
        type: string;
        id: number;
        lat?: number;
        lon?: number;
        nodes?: number[];
      }[];
    } | null = null;
    for (const base of [
      "https://overpass-api.de/api/interpreter",
      "https://overpass.kumi.systems/api/interpreter",
    ]) {
      try {
        const res = await fetch(base, {
          method: "POST",
          body: `data=${encodeURIComponent(q)}`,
          headers: { "content-type": "application/x-www-form-urlencoded" },
          signal: AbortSignal.timeout(180_000),
        });
        if (res.ok) {
          j = await res.json();
          break;
        }
      } catch {
        // next mirror
      }
    }
    if (!j) throw new Error("Overpass unreachable");
    raw = {
      nodes: j.elements
        .filter((e) => e.type === "node")
        .map((e) => [e.id, e.lat as number, e.lon as number]),
      ways: j.elements
        .filter((e) => e.type === "way")
        .map((e) => e.nodes ?? []),
    };
    (cache as Record<string, unknown>)[cacheKey] = raw;
    saveCache();
  }
  const index = new Map<number, number>();
  const lat = new Float64Array(raw.nodes.length);
  const lng = new Float64Array(raw.nodes.length);
  raw.nodes.forEach(([id, a, b], i) => {
    index.set(id, i);
    lat[i] = a;
    lng[i] = b;
  });
  const adj: Graph["adj"] = raw.nodes.map(() => []);
  for (const w of raw.ways)
    for (let i = 1; i < w.length; i++) {
      const a = index.get(w[i - 1]);
      const b = index.get(w[i]);
      if (a == null || b == null) continue;
      const d = hav([lat[a], lng[a]], [lat[b], lng[b]]);
      adj[a].push({ to: b, w: d });
      adj[b].push({ to: a, w: d });
    }
  const grid = new Map<string, number[]>();
  for (let i = 0; i < lat.length; i++) {
    if (!adj[i].length) continue;
    const k = `${Math.floor(lat[i] / 0.005)},${Math.floor(lng[i] / 0.005)}`;
    const c = grid.get(k);
    if (c) c.push(i);
    else grid.set(k, [i]);
  }
  const g = { lat, lng, adj, grid };
  graphs.set(mode, g);
  console.log(`  rail graph ${mode}: ${lat.length} nodes`);
  return g;
}

function nearNodes(g: Graph, p: LatLng, maxM: number) {
  const out: { n: number; d: number }[] = [];
  const ci = Math.floor(p[0] / 0.005);
  const cj = Math.floor(p[1] / 0.005);
  for (let di = -1; di <= 1; di++)
    for (let dj = -1; dj <= 1; dj++)
      for (const n of g.grid.get(`${ci + di},${cj + dj}`) ?? []) {
        const d = hav(p, [g.lat[n], g.lng[n]]);
        if (d <= maxM) out.push({ n, d });
      }
  return out.sort((a, b) => a.d - b.d).slice(0, 8);
}

/** multi-source Dijkstra from the nodes near a to the nodes near b */
function railPath(g: Graph, a: LatLng, b: LatLng): LatLng[] | null {
  const src = nearNodes(g, a, 350);
  const dst = new Map(nearNodes(g, b, 350).map((x) => [x.n, x.d]));
  if (!src.length || !dst.size) return null;
  const limit = Math.max(hav(a, b) * 2.2, hav(a, b) + 900);
  const dist = new Map<number, number>();
  const prev = new Map<number, number>();
  // small binary heap
  const heap: [number, number][] = [];
  const push = (d: number, n: number) => {
    heap.push([d, n]);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop() as [number, number];
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  for (const s of src) {
    dist.set(s.n, s.d);
    push(s.d, s.n);
  }
  let best = -1;
  let bestD = Number.POSITIVE_INFINITY;
  while (heap.length) {
    const [d, n] = pop();
    if (d > (dist.get(n) ?? Number.POSITIVE_INFINITY)) continue;
    if (d > limit || d >= bestD) break;
    const end = dst.get(n);
    if (end != null && d + end < bestD) {
      bestD = d + end;
      best = n;
    }
    for (const e of g.adj[n]) {
      const nd = d + e.w;
      if (nd < (dist.get(e.to) ?? Number.POSITIVE_INFINITY)) {
        dist.set(e.to, nd);
        prev.set(e.to, n);
        push(nd, e.to);
      }
    }
  }
  if (best < 0) return null;
  const p: LatLng[] = [];
  for (let n: number | undefined = best; n != null; n = prev.get(n))
    p.push([g.lat[n], g.lng[n]]);
  p.reverse();
  return [a, ...p, b];
}

async function snapRail(mode: string, stops: number[]) {
  const g = await railGraph(mode);
  return stops.slice(1).map((s, i) => {
    const k = segKey(mode, stops[i], s);
    if (k in cache) return cache[k];
    const a = stopAt(stops[i]);
    const b = stopAt(s);
    const p = railPath(g, a, b);
    const ok = p && sane(p, a, b) ? simplify(p, 3) : null;
    cache[k] = ok;
    return ok;
  });
}

// ── main ────────────────────────────────────────────────────────────────────

async function main() {
  let snapped = 0;
  let hops = 0;
  let kept = 0;
  const done = new Map<string, { shape: string; cut: number[] }>();
  for (const [pi, p] of file.patterns.entries()) {
    const route = file.routes[p.route];
    const full = decodePolyline(p.shape);
    const coarse = (full.length - 1) / Math.max(1, p.stops.length - 1) < 2.5;
    const bus = route.mode === "transjakarta";
    if (!coarse && !(bus && ALL_BUS)) continue;
    const seqKey = `${route.mode}:${p.stops.join(",")}`;
    const same = done.get(seqKey);
    if (same) {
      p.shape = same.shape;
      p.cut = same.cut;
      continue;
    }
    const segs = bus
      ? await snapBus(p.stops)
      : await snapRail(route.mode, p.stops);
    // stitch: snapped hop where we have one; the old shape's hop otherwise
    const path: LatLng[] = [];
    const cut: number[] = [];
    for (let i = 0; i < p.stops.length; i++) {
      if (i === p.stops.length - 1) {
        cut.push(path.length - 1);
        break;
      }
      const old = full.slice(p.cut[i], p.cut[i + 1] + 1);
      const seg =
        segs[i] ??
        (old.length >= 2 ? old : [stopAt(p.stops[i]), stopAt(p.stops[i + 1])]);
      hops++;
      if (segs[i]) kept++;
      // each hop starts at the previous hop's end vertex
      cut.push(path.length ? path.length - 1 : 0);
      path.push(...(path.length ? seg.slice(1) : seg));
    }
    p.shape = encodePolyline(path);
    p.cut = cut;
    done.set(seqKey, { shape: p.shape, cut });
    snapped++;
    if (snapped % 20 === 0) {
      saveCache();
      console.log(
        `  ${pi + 1}/${file.patterns.length} patterns · ${kept}/${hops} hops snapped`,
      );
    }
  }
  saveCache();

  const { version: _v, builtAt: _b, ...body } = file;
  file.version = createHash("sha1")
    .update(JSON.stringify(body))
    .digest("hex")
    .slice(0, 10);
  const gz = gzipSync(JSON.stringify(file), { level: 9 });
  writeFileSync(NET, gz);
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
  manifest.version = file.version;
  manifest.bytes = gz.length;
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 1));
  console.log(
    `snapped ${snapped} patterns, ${kept}/${hops} hops on road/track · network ${file.version} · ${(gz.length / 1e6).toFixed(2)} MB gzip`,
  );
}

await main();
