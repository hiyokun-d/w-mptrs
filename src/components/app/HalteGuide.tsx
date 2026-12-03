"use client";

import { Footprints } from "lucide-react";
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import {
  type Access,
  accessOf,
  type StopFacilities,
  StopsInfo,
} from "@/lib/core/facilities";
import {
  aheadOf,
  approachPoint,
  bearingAlong,
  compassWord,
  halteScene,
  sideBearing,
  sideOf,
  toLatLng,
} from "@/lib/core/halte-scene";
import { type IndoorFile, indoorModel, indoorWalk } from "@/lib/core/indoor";
import type { LatLng } from "@/lib/core/polyline";
import type { Itinerary, Leg } from "@/lib/core/router";
import type { Lang } from "@/lib/i18n";
import { loadStopsInfo, useStopsInfo } from "@/lib/local/stops";
import { useApp } from "@/lib/store/app";

const L = (lang: Lang, id: string, en: string) => (lang === "id" ? id : en);

// ── which guide is open (the map shows it as a popup) ──────────────────────

export const useGuide = create<{
  open: { it: Itinerary; ri: number; dir: "in" | "out" } | null;
  step: number;
}>(() => ({ open: null, step: 0 }));

export function openGuide(it: Itinerary, ri: number, dir: "in" | "out") {
  useGuide.setState({ open: { it, ri, dir }, step: 0 });
  // the map needs the room: fold the sheet down to its summary bar
  useApp.getState().set({ collapsed: true });
}

export function closeGuide() {
  useGuide.setState({ open: null, step: 0 });
}

// ── context: which stop, which way the bus goes, where you come from ───────

export interface GuideCtx {
  dir: "in" | "out";
  stopId: string;
  name: string;
  kind: number;
  /** the stop */
  o: { lat: number; lng: number };
  /** a point on your street walk, ~35 m from the stop */
  near: LatLng | null;
  /** middle of the real footbridge, or the entrance you'll use */
  accessAt: LatLng | null;
  theta: number;
  side: 1 | -1;
  ahead: 1 | -1;
  /** you stay inside the halte / station (a transfer) */
  transfer: boolean;
  f: StopFacilities | undefined;
  access: Access;
  /** the station entrance nearest your walk */
  entrance?: string;
  headsign?: string;
  line?: string;
  color?: string;
  /** rain at the stop when you get there, mm/h */
  rain: number;
  crowd?: number;
  /** the legs around this stop, for times and the map */
  ride: Leg;
  walk?: Leg;
  acc?: Leg;
  wait?: Leg;
}

export function guideCtx(
  it: Itinerary,
  ri: number,
  dir: "in" | "out",
  info: StopsInfo | null,
): GuideCtx | null {
  const ride = it.legs[ri];
  if (ride?.kind !== "ride" || !ride.trip?.boardId) return null;
  const stopId = dir === "in" ? ride.trip.boardId : ride.trip.alightId;
  const kind = dir === "in" ? ride.trip.boardKind : ride.trip.alightKind;
  const o = dir === "in" ? ride.from : ride.to;
  const theta = bearingAlong(ride.path, dir === "out") ?? 0;
  // the street walk next to this stop, if any
  let walk: Leg | undefined;
  let transfer = false;
  const step = dir === "in" ? -1 : 1;
  for (let j = ri + step; j >= 0 && j < it.legs.length; j += step) {
    const g = it.legs[j];
    if (g.kind === "ride") {
      transfer = true;
      break;
    }
    if (g.kind === "walk" && !g.access && g.path.length >= 2) {
      // a sheltered move between platforms of the same halte
      if (g.place === "station") transfer = true;
      else walk = g;
      break;
    }
  }
  const near: LatLng | null = walk
    ? approachPoint(walk.path, dir === "in")
    : null;
  const side = near ? sideOf(o, theta, near) : 1;
  const f = info?.get(stopId);
  const access = accessOf(kind as 0 | 1 | 2 | 3 | 4, f);
  let ahead: 1 | -1 = -1;
  let entrance: string | undefined;
  let accessAt: LatLng | null = null;
  if (f?.j && (access.how === "jpo" || kind >= 2)) {
    const pts = StopsInfo.jpoLines(f.j).flat();
    if (pts.length) {
      accessAt = [
        pts.reduce((a, p) => a + p[0], 0) / pts.length,
        pts.reduce((a, p) => a + p[1], 0) / pts.length,
      ];
      ahead = aheadOf(o, theta, accessAt);
    }
  }
  if (kind >= 2 && f?.e?.length) {
    const ref = near ?? ([o.lat, o.lng] as LatLng);
    const e = [...f.e].sort(
      (a, b) =>
        (a[0] - ref[0]) ** 2 +
        (a[1] - ref[1]) ** 2 -
        ((b[0] - ref[0]) ** 2 + (b[1] - ref[1]) ** 2),
    )[0];
    entrance = e[2] || undefined;
    accessAt = [e[0], e[1]];
    ahead = aheadOf(o, theta, accessAt);
  }
  // rain where you are at the stop: the access leg, else the wait
  const around = it.legs.filter(
    (g, j) =>
      Math.abs(j - ri) <= 2 &&
      (g.kind === "wait" || (g.kind === "walk" && g.access?.stop === stopId)),
  );
  const rain = Math.max(0, ...around.map((g) => g.rain));
  const acc = it.legs.find(
    (g, j) =>
      Math.abs(j - ri) <= 3 &&
      g.access?.stop === stopId &&
      g.access.dir === dir,
  );
  const wait =
    dir === "in" && it.legs[ri - 1]?.kind === "wait"
      ? it.legs[ri - 1]
      : undefined;
  return {
    ride,
    walk,
    acc,
    wait,
    dir,
    stopId,
    name: o.name ?? "",
    kind,
    o: { lat: o.lat, lng: o.lng },
    near,
    accessAt,
    theta,
    side,
    ahead,
    transfer,
    f,
    access,
    entrance,
    headsign: ride.route?.headsign,
    line: ride.route?.short,
    color: ride.route?.color,
    rain,
    crowd: ride.crowd,
  };
}

// ── stairs, ramps, escalators, lifts ────────────────────────────────────────

/** how you go up or down here, from OpenStreetMap (null: level / unknown) */
export function verticalWay(c: GuideCtx, lang: Lang): string | null {
  const f = c.f;
  const ways: string[] = [];
  if (c.kind === 0 && c.access.how === "jpo" && f?.j) {
    if (f.j.r) ways.push(L(lang, "ramp", "ramp"));
    if (f.j.st) ways.push(L(lang, "tangga", "stairs"));
    if (f.j.lf) ways.push(L(lang, "lift", "lift"));
    if (!ways.length) ways.push(L(lang, "ramp/tangga", "ramp/stairs"));
  } else if (c.kind >= 2) {
    if (f?.es) ways.push(L(lang, "eskalator", "escalator"));
    if (f?.l) ways.push(L(lang, "lift", "lift"));
    ways.push(L(lang, "tangga", "stairs"));
  } else return null;
  return ways.join(" · ");
}

// ── steps: words, where on the drawing, where on the map ───────────────────

export type StepAt = "street" | "access" | "gate" | "door";

export interface GuideStep {
  text: string;
  at: StepAt;
  /** stairs / escalator / lift detail for this step */
  detail?: string;
}

export function guideSteps(c: GuideCtx, lang: Lang): GuideStep[] {
  const sideWord = compassWord(sideBearing(c.theta, c.side), lang);
  const pave = lang === "en" ? " pavement" : "";
  const wet = c.rain >= 1;
  const out: GuideStep[] = [];
  const roof = c.access.covered
    ? L(lang, "beratap", "roofed")
    : wet
      ? L(lang, "tidak beratap — payung siap", "open-air — umbrella ready")
      : L(lang, "tidak beratap", "open-air");
  const vert = verticalWay(c, lang) ?? undefined;
  const line = `${c.line ?? ""}${c.headsign ? ` → ${c.headsign}` : ""}`;
  if (c.transfer)
    out.push({
      at: "gate",
      text:
        c.dir === "in"
          ? L(
              lang,
              "Tetap di dalam — transit tanpa keluar",
              "Stay inside — change without leaving",
            )
          : L(
              lang,
              "Turun, tetap di dalam untuk transit",
              "Get off and stay inside to change",
            ),
    });
  if (c.kind === 0) {
    if (c.dir === "in") {
      if (!c.transfer) {
        out.push({
          at: "street",
          text: `${L(lang, "Jalan di trotoar sisi", "Walk along the")} ${sideWord}${pave}`,
        });
        if (c.access.how === "jpo")
          out.push({
            at: "access",
            text: `${L(lang, "Naik JPO ke halte", "Up the footbridge to the halte")} (${roof})`,
            detail: vert,
          });
        else if (c.access.how === "sig" || c.access.how === "x")
          out.push({
            at: "access",
            text:
              c.access.how === "sig"
                ? L(
                    lang,
                    "Seberang di lampu penyeberangan",
                    "Cross at the pedestrian lights",
                  )
                : L(
                    lang,
                    "Seberang di zebra cross",
                    "Cross at the zebra crossing",
                  ),
          });
      }
      out.push({
        at: "gate",
        text: L(
          lang,
          "Tap kartu JakLingko / e-money di gate",
          "Tap your JakLingko / e-money card at the gate",
        ),
      });
      out.push({
        at: "door",
        text: `${L(lang, "Tunggu di pintu", "Wait at the door for")} ${line}`,
      });
    } else {
      out.push({
        at: "door",
        text: L(lang, "Turun dari bus", "Get off the bus"),
      });
      out.push({
        at: "gate",
        text: L(lang, "Tap keluar di gate", "Tap out at the gate"),
      });
      if (!c.transfer) {
        if (c.access.how === "jpo")
          out.push({
            at: "access",
            text: `${L(lang, "Turun lewat JPO", "Down the footbridge")} (${roof})`,
            detail: vert,
          });
        else if (c.access.how === "sig" || c.access.how === "x")
          out.push({
            at: "access",
            text: L(lang, "Seberang jalan", "Cross the road"),
          });
        out.push({
          at: "street",
          text: `${L(lang, "Lanjut di trotoar sisi", "Carry on along the")} ${sideWord}${pave}`,
        });
      }
    }
  } else if (c.kind === 1) {
    const far = c.side === -1;
    const busSide = compassWord(sideBearing(c.theta, 1), lang);
    const where =
      c.f?.s === 2
        ? L(lang, "shelter halte", "the shelter")
        : L(lang, "tiang halte (tanpa atap)", "the stop pole (no roof)");
    if (c.dir === "in") {
      if (far)
        out.push({
          at: "access",
          text: `${L(lang, "Seberang dulu — bus berhenti di sisi", "Cross first — the bus stops on the")} ${busSide}${lang === "en" ? " side" : ""}`,
        });
      else
        out.push({
          at: "street",
          text: `${L(lang, "Jalan di trotoar sisi", "Walk along the")} ${sideWord}${pave}`,
        });
      out.push({
        at: "door",
        text: `${L(lang, "Tunggu di", "Wait at")} ${where} · ${line}`,
      });
    } else {
      out.push({
        at: "door",
        text: L(lang, "Turun di trotoar", "Get off at the kerb"),
      });
      if (far)
        out.push({
          at: "access",
          text: L(
            lang,
            "Seberang jalan ke tujuan",
            "Cross towards your destination",
          ),
        });
    }
  } else {
    const ent = c.entrance
      ? `${L(lang, "pintu", "entrance")} ${c.entrance}`
      : L(lang, "pintu masuk terdekat", "the nearest entrance");
    if (c.dir === "in") {
      if (!c.transfer)
        out.push({
          at: "access",
          text: `${L(lang, "Masuk lewat", "Go in by")} ${ent} (${L(lang, "sisi", "the")} ${sideWord}${lang === "en" ? " side" : ""})`,
        });
      out.push({
        at: "gate",
        text: L(lang, "Tap kartu di gate", "Tap your card at the gate"),
      });
      out.push({
        at: "door",
        text: `${L(lang, "Ke peron", "To the platform for")} ${line}`,
        detail: vert,
      });
    } else {
      out.push({
        at: "door",
        text: L(lang, "Turun di peron", "Get off at the platform"),
        detail: vert,
      });
      out.push({
        at: "gate",
        text: L(lang, "Tap keluar di gate", "Tap out at the gate"),
      });
      if (!c.transfer)
        out.push({
          at: "access",
          text: `${L(lang, "Keluar lewat", "Leave by")} ${ent}`,
        });
    }
  }
  return out;
}

export function chips(c: GuideCtx, lang: Lang): string[] {
  const f = c.f;
  const out: string[] = [];
  if (c.access.sec > 0 && !c.transfer)
    out.push(`+${Math.round(c.access.sec)} ${L(lang, "dtk", "s")}`);
  if (f?.l || f?.j?.lf) out.push("♿ lift");
  else if (c.access.stairsOnly) out.push(L(lang, "tangga saja", "stairs only"));
  if (f?.es) out.push(L(lang, "eskalator", "escalator"));
  if (f?.t) out.push("toilet");
  if (f?.mq) out.push("mushola");
  if (f?.atm) out.push("ATM");
  if (f?.mp) out.push(L(lang, "parkir motor", "motorbike parking"));
  if (c.kind === 1 && f?.b) out.push(L(lang, "bangku", "bench"));
  if (c.crowd && c.crowd > 1.15 && c.dir === "in")
    out.push(L(lang, "jam sibuk: mungkin berdiri", "peak: may stand"));
  return out;
}

// ── the walk to animate: from the door you get off at to the next door ─────

export interface WalkPlan {
  /** lat/lng, in walking order */
  path: LatLng[];
  /** the next ride's line at the end (a transfer or boarding) */
  next?: { line: string; headsign: string; color: string };
  /** where the walk ends: the next stop, or the street towards your goal */
  endName: string;
  minutes: number;
}

const STREET_MAX_M = 250;

function lenM(p: LatLng[]): number {
  let m = 0;
  for (let i = 1; i < p.length; i++) {
    const dy = (p[i][0] - p[i - 1][0]) * 111_320;
    const dx =
      (p[i][1] - p[i - 1][1]) * 111_320 * Math.cos((p[i][0] * Math.PI) / 180);
    m += Math.hypot(dx, dy);
  }
  return m;
}

/** the first `max` metres of a path */
function headOf(p: LatLng[], max: number): LatLng[] {
  const out: LatLng[] = p.length ? [p[0]] : [];
  let m = 0;
  for (let i = 1; i < p.length && m < max; i++) {
    m += lenM([p[i - 1], p[i]]);
    out.push(p[i]);
  }
  return out;
}

export function walkPlan(
  it: Itinerary,
  ri: number,
  dir: "in" | "out",
  info?: StopsInfo | null,
  indoor?: IndoorFile | null,
): WalkPlan {
  // an access leg is a single point in the plan: draw the real footbridge
  const accessPath = (g: Leg): LatLng[] => {
    // a station with an interior: entrance → gates → escalator → platform
    const si = g.access ? indoor?.at[g.access.stop] : undefined;
    if (indoor && si != null && indoor.sites[si].k !== 0) {
      const m = indoorModel(indoor, si);
      const into = g.access?.dir === "in";
      const street: LatLng = into
        ? [g.from.lat, g.from.lng]
        : [g.to.lat, g.to.lng];
      const plat: LatLng = into
        ? [g.to.lat, g.to.lng]
        : [g.from.lat, g.from.lng];
      const w = indoorWalk(m, street, plat);
      return into ? w : w.reverse();
    }
    const j = g.access?.how === "jpo" ? info?.get(g.access.stop)?.j : undefined;
    if (!j) return g.path;
    const line = StopsInfo.jpoLines(j).sort((a, b) => lenM(b) - lenM(a))[0];
    if (!line?.length) return g.path;
    const stop = g.access?.dir === "in" ? g.to : g.from;
    const d = (p: LatLng) => (p[0] - stop.lat) ** 2 + (p[1] - stop.lng) ** 2;
    // the end nearest the platform is where you step on / off it
    const fromStop =
      d(line[0]) <= d(line[line.length - 1]) ? line : [...line].reverse();
    return g.access?.dir === "out" ? fromStop : [...fromStop].reverse();
  };
  const ride = it.legs[ri];
  const path: LatLng[] = [];
  let minutes = 0;
  let next: Leg | undefined;
  let last: Leg | undefined;
  if (dir === "out") {
    // from the door you get off at, through the halte / station, to the
    // next line's door or a short way down the street
    path.push([ride.to.lat, ride.to.lng]);
    for (let j = ri + 1; j < it.legs.length; j++) {
      const g = it.legs[j];
      if (g.kind === "ride") {
        next = g;
        path.push([g.from.lat, g.from.lng]);
        break;
      }
      last = g;
      if (g.kind === "wait") continue;
      minutes += g.minutes;
      const street = !g.access && g.place !== "station";
      path.push(...(street ? headOf(g.path, STREET_MAX_M) : accessPath(g)));
      if (street && lenM(g.path) > STREET_MAX_M) break;
    }
  } else {
    // from the street, through the access, to the door you board at
    const before: LatLng[][] = [];
    for (let j = ri - 1; j >= 0; j--) {
      const g = it.legs[j];
      if (g.kind === "ride") break;
      if (g.kind === "wait") continue;
      minutes += g.minutes;
      const street = !g.access && g.place !== "station";
      before.unshift(
        street
          ? headOf([...g.path].reverse(), STREET_MAX_M).reverse()
          : accessPath(g),
      );
      if (street) break;
    }
    for (const p of before) path.push(...p);
    path.push([ride.from.lat, ride.from.lng]);
    next = ride;
  }
  let walk = path.filter(
    (p, i) => i === 0 || p[0] !== path[i - 1][0] || p[1] !== path[i - 1][1],
  );
  // changing at one halte / station with no walk in the data: walk from the
  // door you get off at to the next line's door, inside the building
  if (lenM(walk) < 12) {
    const a = dir === "out" ? ride : undefined;
    const b = dir === "out" ? next : ride;
    const kind =
      (dir === "out" ? ride.trip?.alightKind : ride.trip?.boardKind) ?? 0;
    const door = (
      g: Leg | undefined,
      d: "in" | "out",
      dx = 0,
    ): LatLng | null => {
      if (!g) return null;
      const o = d === "out" ? g.to : g.from;
      const th = bearingAlong(g.path, d === "out") ?? 0;
      const sc = halteScene({
        kind,
        dir: d,
        side: 1,
        access: "level",
        covered: true,
        lift: false,
        shelter: true,
        ahead: 1,
      });
      const m = sc.marks.find((k) => k.kind === "door" || k.kind === "wait");
      if (!m) return [o.lat, o.lng];
      const [lng, lat] = toLatLng(o, th, m.x + dx, m.y);
      return [lat, lng];
    };
    const from = door(a, "out") ?? walk[0];
    let to = door(b, "in");
    // same direction, same door: lines stop at different bays along the
    // platform; show the walk to the next one
    if (from && to && lenM([from, to]) < 6) to = door(b, "in", 12);
    if (from && to && lenM([from, to]) >= 3) {
      const mid: LatLng = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
      walk = [from, mid, to];
    }
  }
  return {
    path: walk,
    next: next?.route
      ? {
          line: next.route.short,
          headsign: next.route.headsign,
          color: next.route.color || "#0ea5e9",
        }
      : undefined,
    endName: next ? (next.from.name ?? "") : (last?.to.name ?? ""),
    minutes: Math.max(1, Math.round(minutes)),
  };
}

/** a few words for the compact chip in the trip list */
function chipHint(c: GuideCtx, lang: Lang): string {
  if (c.transfer) return L(lang, "transit di dalam", "change inside");
  const how =
    c.access.how === "jpo"
      ? "JPO"
      : c.access.how === "sig"
        ? L(lang, "lampu seberang", "crossing lights")
        : c.access.how === "x"
          ? "zebra"
          : c.kind >= 2
            ? c.entrance
              ? `${L(lang, "pintu", "exit")} ${c.entrance}`
              : ""
            : c.kind === 1
              ? c.f?.s === 2
                ? "shelter"
                : L(lang, "tanpa atap", "no roof")
              : "";
  const v = c.access.stairsOnly
    ? L(lang, "tangga", "stairs")
    : c.f?.es
      ? L(lang, "eskalator", "escalator")
      : c.f?.l || c.f?.j?.lf
        ? "lift"
        : "";
  return [how, v].filter(Boolean).join(" · ");
}

// ── the compact chip in the trip list ───────────────────────────────────────

export function HalteGuide({
  it,
  ri,
  dir,
  lang,
}: {
  it: Itinerary;
  ri: number;
  dir: "in" | "out";
  lang: Lang;
}) {
  const info = useStopsInfo((s) => s.info);
  useEffect(() => {
    if (!info) void loadStopsInfo();
  }, [info]);
  const ctx = useMemo(() => guideCtx(it, ri, dir, info), [it, ri, dir, info]);
  const isOpen = useGuide(
    (s) => s.open?.it === it && s.open.ri === ri && s.open.dir === dir,
  );
  const plan = useMemo(() => walkPlan(it, ri, dir, info), [it, ri, dir, info]);
  // a transfer is one walk: the "out" chip of the ride before covers it
  if (!ctx || (dir === "in" && ctx.transfer)) return null;
  const hint = chipHint(ctx, lang);
  const label =
    dir === "in"
      ? `${L(lang, "Ke", "To")} ${ctx.name}`
      : plan.next
        ? `${L(lang, "Transit", "Change")} → ${plan.next.line}`
        : `${L(lang, "Keluar", "Out")} ${ctx.name}`;
  return (
    <button
      type="button"
      onClick={() => (isOpen ? closeGuide() : openGuide(it, ri, dir))}
      aria-pressed={isOpen}
      className={`mt-1.5 inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium ${isOpen ? "border-sky-600 bg-sky-600 text-white" : "border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"}`}
    >
      <Footprints
        className={`size-3 shrink-0 ${isOpen ? "" : "text-sky-600"}`}
      />
      <span className="truncate">{label}</span>
      {hint && (
        <span
          className={`shrink-0 ${isOpen ? "text-sky-100" : "text-slate-400"}`}
        >
          · {hint}
        </span>
      )}
    </button>
  );
}
