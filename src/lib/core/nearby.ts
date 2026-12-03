// What runs near a point: every line within a short walk, grouped the way
// people in Jakarta think about them (BRT corridors, JakLingko feeders,
// rail), with the nearest stop, the walk and how often it comes now.

import type { StopsInfo } from "./facilities";
import {
  haversine,
  type Network,
  type TransitMode,
  walkSeconds,
} from "./network";
import { headwayAt } from "./router";

export type LineGroup = "brt" | "jaklingko" | "bus" | "krl" | "mrt" | "lrt";

export interface NearbyStop {
  id: string;
  name: string;
  kind: number;
  lat: number;
  lng: number;
  /** straight-line metres from the point */
  m: number;
  /** minutes on foot (street detour included) */
  walkMin: number;
  /** 1 none, 2 roofed (BRT halte and stations always), 0 unknown */
  shelter: number;
  /** how you reach the platform: footbridge / crossing */
  access?: "jpo" | "sig" | "x";
}

export interface NearbyLine {
  short: string;
  long: string;
  color: string;
  cat: string;
  mode: TransitMode;
  group: LineGroup;
  fare: number;
  /** index into stops: the nearest stop this line calls at */
  stop: number;
  /** minutes between vehicles now (0 = not running now) */
  every: number;
  /** where it goes from that stop */
  to: string[];
}

export interface Nearby {
  at: number;
  stops: NearbyStop[];
  lines: NearbyLine[];
}

/** Mikrotrans and "Angkutan Umum Integrasi" are the JakLingko feeders */
export function lineGroup(mode: TransitMode, cat: string): LineGroup {
  if (mode !== "transjakarta") return mode;
  if (cat === "BRT") return "brt";
  if (cat === "Mikrotrans" || cat === "Angkutan Umum Integrasi")
    return "jaklingko";
  return "bus";
}

export function nearby(
  net: Network,
  lat: number,
  lng: number,
  t: number,
  radiusM = 600,
  info?: StopsInfo | null,
): Nearby {
  const S = net.file.stops;
  const P = net.file.patterns;
  const R = net.file.routes;
  const day = new Date(t + 7 * 3_600_000).getUTCDay();
  const bit = 1 << ((day + 6) % 7);
  // rail stations are worth a longer walk than a feeder stop
  const found = net
    .near(lat, lng, Math.max(radiusM, 1000))
    .filter(
      ({ stop, meters }) =>
        meters <= (S.kind[stop] >= 2 ? Math.max(radiusM, 1000) : radiusM),
    )
    .slice(0, 80);
  const stops: NearbyStop[] = [];
  const stopIdx = new Map<number, number>();
  const best = new Map<number, NearbyLine & { m: number }>();
  for (const { stop, meters } of found) {
    for (const { pattern, pos } of net.at[stop]) {
      const pat = P[pattern];
      if (!(pat.days & bit)) continue;
      const r = R[pat.route];
      const key = pat.route;
      const cur = best.get(key);
      const headsign = pat.headsign || S.name[pat.stops[pat.stops.length - 1]];
      if (cur && cur.m < meters - 1) continue;
      // how often this pattern runs now (0 = not now)
      const hw = headwayAt(pat, t - pat.offsets[pos] * 1000);
      const wib = new Date(t + 7 * 3_600_000);
      const sod =
        wib.getUTCHours() * 3600 + wib.getUTCMinutes() * 60 - pat.offsets[pos];
      const running = pat.headways
        ? pat.headways.some(([a, b]) => sod >= a && sod < b)
        : !!pat.departures?.some((d) => d >= sod && d - sod < 2 * 3600);
      const every = running ? Math.max(1, Math.round(hw / 60)) : 0;
      if (cur && Math.abs(cur.m - meters) <= 1) {
        // another pattern of the same line at the same stop: more
        // directions, and it may be the one running now
        if (!cur.to.includes(headsign) && cur.to.length < 3)
          cur.to.push(headsign);
        if (every && (!cur.every || every < cur.every)) cur.every = every;
        continue;
      }
      if (!stopIdx.has(stop)) {
        const f = info?.get(S.id[stop]);
        stopIdx.set(stop, stops.length);
        stops.push({
          id: S.id[stop],
          name: S.name[stop],
          kind: S.kind[stop],
          lat: S.lat[stop],
          lng: S.lng[stop],
          m: Math.round(meters),
          walkMin: Math.max(1, Math.round(walkSeconds(meters) / 60)),
          shelter: S.kind[stop] === 1 ? (f?.s ?? 0) : 2,
          access: f?.a,
        });
      }
      best.set(key, {
        short: r.short,
        long: r.long,
        color: r.color,
        cat: r.cat,
        mode: r.mode,
        group: lineGroup(r.mode, r.cat),
        fare: r.fare,
        stop: stopIdx.get(stop) as number,
        every,
        to: [headsign],
        m: meters,
      });
    }
  }
  const order: LineGroup[] = ["mrt", "lrt", "krl", "brt", "jaklingko", "bus"];
  const lines = [...best.values()]
    .map(({ m: _m, ...l }) => l)
    .sort(
      (a, b) =>
        order.indexOf(a.group) - order.indexOf(b.group) ||
        Number(!a.every) - Number(!b.every) ||
        stops[a.stop].m - stops[b.stop].m ||
        a.short.localeCompare(b.short, undefined, { numeric: true }),
    );
  return { at: t, stops, lines };
}

export { haversine };
