// What a halte or station is like on the ground (scripts/stop-facilities.ts,
// from OpenStreetMap), and the comfort parameters derived from it.
//
// Everything here is an APP option layered on top of the evaluated DP model
// (dp.ts): the router only applies it when PlanOptions.comfort is given, so
// the research results (wmptrs-sim, core tests) are unchanged without it.

import { wib } from "./eta";
import type { StopKind, TransitMode } from "./network";
import { decodePolyline, type LatLng } from "./polyline";

/** A footbridge (JPO, jembatan penyeberangan orang) serving a stop. */
export interface Jpo {
  /** encoded polylines: the deck and its ramps / stairs */
  p: string[];
  /** roofed */
  c: 0 | 1;
  /** has a ramp */
  r: 0 | 1;
  /** has stairs */
  st: 0 | 1;
  /** a lift next to it */
  lf: 0 | 1;
  /** metres of bridge, ramps included */
  m: number;
  /** metres from the stop to the nearest part of it */
  d: number;
}

/** Compact per-stop record; missing fields mean "unknown / none". */
export interface StopFacilities {
  /** shelter: 1 none, 2 roofed (BRT halte and stations are always 2) */
  s?: 0 | 1 | 2;
  /** wheelchair: 1 no, 2 limited, 3 yes */
  w?: 0 | 1 | 2 | 3;
  /** how you reach the platform: footbridge, signalised or zebra crossing */
  a?: "jpo" | "sig" | "x";
  j?: Jpo;
  /** bench */
  b?: 1;
  /** station entrances: lat, lng, label */
  e?: [number, number, string][];
  /** lifts, escalators */
  l?: number;
  es?: number;
  /** nearby: toilets, mushola / masjid, ATMs, motorcycle and bicycle parking */
  t?: number;
  mq?: number;
  atm?: number;
  mp?: number;
  bp?: number;
}

export interface StopsInfoFile {
  builtAt: string;
  /** network version the file was built against (ids are stable anyway) */
  network: string;
  source: string;
  info: Record<string, StopFacilities>;
  /** BRT platform id → its halte's id */
  alias: Record<string, string>;
}

export class StopsInfo {
  constructor(readonly file: StopsInfoFile) {}
  get(id: string | undefined): StopFacilities | undefined {
    if (!id) return undefined;
    return this.file.info[id] ?? this.file.info[this.file.alias[id] ?? ""];
  }
  /** a footbridge's polylines, decoded */
  static jpoLines(j: Jpo): LatLng[][] {
    return j.p.map(decodePolyline);
  }
}

// ── access: getting from the street onto the platform ───────────────────────

export type AccessHow = "jpo" | "sig" | "x" | "station" | "level";

export interface Access {
  /** seconds between the street and the platform, each way */
  sec: number;
  how: AccessHow;
  /** that time is under a roof */
  covered: boolean;
  /** only stairs: no ramp, no lift */
  stairsOnly: boolean;
}

/**
 * Seconds from the pavement to the platform (stated assumptions, not
 * measurements):
 *   JPO with ramps — ≈ 6 m rise at TransJakarta's ~1:8 ramps is ~50 m of
 *     ramp each side plus the deck: +90 s; stairs only: +60 s
 *   signalised crossing — half a typical pedestrian cycle: +40 s
 *   zebra crossing — finding a gap in traffic: +20 s
 *   rail — ticket gates and the walk down/up to the platform: KRL +45 s,
 *     LRT (elevated) +60 s, MRT (underground / elevated) +75 s
 */
export const ACCESS_SEC = {
  jpoRamp: 90,
  jpoStairs: 60,
  signal: 40,
  zebra: 20,
  krl: 45,
  lrt: 60,
  mrt: 75,
} as const;

const NONE: Access = {
  sec: 0,
  how: "level",
  covered: false,
  stairsOnly: false,
};

export function accessOf(
  kind: StopKind,
  f: StopFacilities | undefined,
): Access {
  if (kind === 2 || kind === 3 || kind === 4) {
    const sec =
      kind === 2
        ? ACCESS_SEC.krl
        : kind === 3
          ? ACCESS_SEC.mrt
          : ACCESS_SEC.lrt;
    return {
      sec,
      how: "station",
      covered: true,
      stairsOnly: f?.w === 1 && !f.l,
    };
  }
  if (!f?.a) return NONE;
  if (f.a === "jpo" && f.j) {
    const stairsOnly = !!f.j.st && !f.j.r && !f.j.lf;
    return {
      sec: stairsOnly ? ACCESS_SEC.jpoStairs : ACCESS_SEC.jpoRamp,
      how: "jpo",
      covered: !!f.j.c,
      stairsOnly,
    };
  }
  // a roadside stop's crossing only matters from the far side of the road,
  // which the search doesn't know: priced for BRT halte only
  if (kind !== 0) return NONE;
  return {
    sec: f.a === "sig" ? ACCESS_SEC.signal : ACCESS_SEC.zebra,
    how: f.a,
    covered: false,
    stairsOnly: false,
  };
}

// ── crowding ────────────────────────────────────────────────────────────────

/**
 * Perceived in-vehicle time multiplier for crowding by hour (weekday peaks
 * 06:00–09:00 and 16:00–19:30, half as much in the hour either side).
 * Conservative next to the literature (standing in a full vehicle feels
 * 1.5–2× as long; Wardman & Whelan 2011): KRL 1.35, BRT 1.25, MRT 1.15,
 * LRT and Mikrotrans/feeders 1.1, seated premium (Royaltrans) and cars 1.
 */
export function crowdFactor(
  t: number,
  mode: TransitMode | "car",
  cat = "",
): number {
  if (mode === "car" || cat === "Royaltrans" || cat === "Bus Wisata") return 1;
  const peak =
    mode === "krl"
      ? 1.35
      : mode === "mrt"
        ? 1.15
        : mode === "lrt"
          ? 1.1
          : cat === "BRT"
            ? 1.25
            : 1.1;
  const { hour, minute, day } = wib(t);
  if (day >= 5) return mode === "krl" && hour >= 10 && hour < 18 ? 1.1 : 1;
  const h = hour + minute / 60;
  const inPeak = (h >= 6 && h < 9) || (h >= 16 && h < 19.5);
  const shoulder = (h >= 5 && h < 10) || (h >= 15 && h < 20.5);
  return inPeak ? peak : shoulder ? 1 + (peak - 1) / 2 : 1;
}

/** perceived minutes added per stairs-only stop when you need step-free */
export const STEP_FREE_PENALTY_MIN = 15;

/** App comfort options for the router; all off when omitted. */
export interface ComfortOptions {
  /** street-to-platform time at each stop (needs stop facilities) */
  access?: boolean;
  /** peak-hour crowding on rides */
  crowd?: boolean;
  /** avoid stairs-only stops */
  stepFree?: boolean;
}
