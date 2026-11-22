import { pathCum } from "@/lib/core/alerts";
import type { Itinerary } from "@/lib/core/router";
import { metres } from "./location";

export interface Track {
  /** plan time at your position (inverse of positionAt) */
  t: number;
  /** metres from the route */
  off: number;
}

/**
 * Where on the plan a GPS fix is. The route doubles back on itself (a wait
 * sits on the end of a walk, an out-and-back line), so among nearby
 * candidates the one closest to where the clock expects you wins, and going
 * backwards costs extra.
 */
export function trackOnRoute(
  it: Itinerary,
  lat: number,
  lng: number,
  expected: number,
  last: number | null,
): Track {
  let best: Track & { score: number } = {
    t: expected,
    off: Infinity,
    score: Infinity,
  };
  const consider = (t: number, d: number) => {
    const back = last != null ? Math.max(0, last - t) / 1000 : 0;
    const drift = Math.abs(t - expected) / 1000;
    // metres + 2 m per second backwards + 0.05 m per second off the clock
    const score = d + back * 2 + drift * 0.05;
    if (score < best.score) best = { t, off: d, score };
  };
  for (const g of it.legs) {
    const span = g.t1 - g.t0;
    const p = g.path;
    if (g.kind === "wait" || p.length < 2 || span <= 0) {
      // standing at the stop: time runs with the clock inside the wait
      const at = Math.min(g.t1, Math.max(g.t0, expected));
      consider(at, metres(g.from.lat, g.from.lng, lat, lng));
      continue;
    }
    const n = p.length - 1;
    const cum = pathCum(p);
    const total = cum[n] || 1;
    for (let i = 0; i < n; i++) {
      const [aLat, aLng] = p[i];
      const [bLat, bLng] = p[i + 1];
      // project on the segment in a local metric frame
      const c = Math.cos((aLat * Math.PI) / 180);
      const bx = (bLng - aLng) * c * 111_320;
      const by = (bLat - aLat) * 110_570;
      const px = (lng - aLng) * c * 111_320;
      const py = (lat - aLat) * 110_570;
      const l2 = bx * bx + by * by;
      const w = l2 > 0 ? Math.min(1, Math.max(0, (px * bx + py * by) / l2)) : 0;
      const d = Math.hypot(px - w * bx, py - w * by);
      // positionAt maps time uniformly onto distance along the path
      const along = cum[i] + w * (cum[i + 1] - cum[i]);
      consider(g.t0 + (along / total) * span, d);
    }
  }
  return { t: best.t, off: best.off };
}
