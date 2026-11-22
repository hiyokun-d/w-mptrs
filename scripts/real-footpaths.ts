/**
 * Measures every stop-to-stop footpath on the street network.
 *
 * The network builds transfers from straight lines (≤ FOOTPATH_MAX_M): two
 * stops on either side of a river or a toll road look 200 m apart and get a
 * 3-minute "walk" that doesn't exist. Journey planners avoid this by
 * computing transfers on the street graph (OpenTripPlanner's street
 * transfers; RAPTOR's transitively closed footpaths). This asks OSRM's foot
 * table, one block of nearby stops at a time, and writes the real metres
 * into network.json.gz as `walks` (−1 = no walk). Cached in
 * scripts/data/walk-cache.json.
 *
 *   bun scripts/real-footpaths.ts
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  FOOTPATH_MAX_M,
  Network,
  type NetworkFile,
} from "../src/lib/core/network";

const NET = "public/network/network.json.gz";
const MANIFEST = "public/network/manifest.json";
const CACHE = "scripts/data/walk-cache.json";
const FOOT = "https://routing.openstreetmap.de/routed-foot/table/v1/foot";

const file = JSON.parse(
  gunzipSync(readFileSync(NET)).toString(),
) as NetworkFile;
delete file.walks;
const net = new Network(file);
const S = file.stops;
const cache: Record<string, number> = existsSync(CACHE)
  ? JSON.parse(readFileSync(CACHE, "utf8"))
  : {};
const key = (a: number, b: number) =>
  `${S.lat[a].toFixed(5)},${S.lng[a].toFixed(5)}>${S.lat[b].toFixed(5)},${S.lng[b].toFixed(5)}`;
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

// the pairs to measure: stops within FOOTPATH_MAX_M, not platforms of one halte
const pairs = new Map<number, Set<number>>();
let total = 0;
for (let i = 0; i < net.n; i++)
  for (const j of net.near(S.lat[i], S.lng[i], FOOTPATH_MAX_M)) {
    if (j.stop <= i) continue;
    if (S.parent[i] >= 0 && S.parent[i] === S.parent[j.stop]) continue;
    const set = pairs.get(i) ?? new Set();
    set.add(j.stop);
    pairs.set(i, set);
    total++;
  }
console.log(`${total} footpaths between ${pairs.size} stops`);

async function table(src: number[], dst: number[]) {
  const pts = [...src, ...dst];
  const coords = pts.map((s) => `${S.lng[s]},${S.lat[s]}`).join(";");
  const q = `sources=${src.map((_, i) => i).join(";")}&destinations=${dst.map((_, i) => i + src.length).join(";")}&annotations=distance`;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const res = await fetch(`${FOOT}/${coords}?${q}`, {
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status === 429 || res.status >= 500) {
        // rate limited: a public server, so wait it out properly
        await sleep(15_000 * (attempt + 1));
        continue;
      }
      const j = await res.json();
      if (j.code !== "Ok") return null;
      return j.distances as (number | null)[][];
    } catch {
      await sleep(2000 * (attempt + 1));
    }
  }
  // the server is struggling: leave this block for the next run
  console.log("  (skipped a block: server busy)");
  return undefined;
}

// blocks: a stop and up to 11 of its neighbours' worth of sources, all their
// unmeasured partners as destinations (≤ 100 coordinates a request)
const todo = [...pairs.entries()]
  .map(([a, bs]) => [a, [...bs].filter((b) => !(key(a, b) in cache))] as const)
  .filter(([, bs]) => bs.length);
console.log(`${todo.length} stops still to measure`);
// blocks first, then three requests at a time
const blocks: { src: number[]; dst: number[] }[] = [];
for (let i = 0; i < todo.length; ) {
  const src: number[] = [];
  const dst = new Set<number>();
  while (i < todo.length && src.length < 12) {
    const [a, bs] = todo[i];
    if (src.length && dst.size + bs.length + src.length + 1 > 100) break;
    src.push(a);
    for (const b of bs) dst.add(b);
    i++;
  }
  blocks.push({ src, dst: [...dst] });
}
let done = 0;
let next = 0;
const worker = async () => {
  for (let k = next++; k < blocks.length; k = next++) {
    const { src, dst: D } = blocks[k];
    const d = await table(src, D);
    if (d === undefined) continue;
    src.forEach((a, si) => {
      for (const b of pairs.get(a) ?? []) {
        const di = D.indexOf(b);
        if (di < 0) continue;
        const m = d?.[si]?.[di];
        cache[key(a, b)] = m == null ? -1 : Math.round(m);
      }
    });
    done += src.length;
    if (k % 20 === 0) {
      writeFileSync(CACHE, JSON.stringify(cache));
      console.log(`  ${done}/${todo.length}`);
    }
    await sleep(1500);
  }
};
await worker();
writeFileSync(CACHE, JSON.stringify(cache));

// write them in
const walks: [number, number, number][] = [];
let none = 0;
let longer = 0;
for (const [a, bs] of pairs)
  for (const b of bs) {
    const m = cache[key(a, b)];
    if (m === undefined) continue;
    walks.push([a, b, m]);
    if (m < 0) none++;
    else if (m > FOOTPATH_MAX_M * 2) longer++;
  }
file.walks = walks;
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
  `${walks.length} footpaths measured · ${none} have no walk · ${longer} are over ${FOOTPATH_MAX_M * 2} m on foot (dropped) · network ${file.version}`,
);
