// Inside the stations and halte.
//
// OpenStreetMap has the shell of Jakarta's stations (outlines, platforms,
// entrances, some lifts / escalators / stairs and levels) but almost no
// interior (no rooms, corridors or ticket gates), and the operators publish
// no open floor plans. So the interior is GENERATED here from what is real:
//
//   real (OSM)        outline · platforms · entrances (A/B/C…) · lifts ·
//                     escalators · stairs · underground or elevated
//   generated         the levels' heights, the concourse where there is no
//                     outline, the gate line, stairs/escalators/lifts where
//                     OSM has none, and the walk: entrance → gates → link →
//                     your platform
//
// Everything is in metres around the site's centre (x east, y north) and
// turned back into lat/lng for the map. Cheap: a few dozen boxes per site,
// built only for the sites on screen.

import { decodePolyline, type LatLng } from "./polyline";

/** one station or halte, as stored in public/network/indoor.json.gz */
export interface IndoorSite {
  /** name */
  n: string;
  /** 0 BRT halte, 2 KRL, 3 MRT, 4 LRT */
  k: 0 | 2 | 3 | 4;
  /** network stop ids at this site */
  s: string[];
  /** centre */
  c: [number, number];
  /** underground (MRT Senayan → Bundaran HI) */
  u?: 1;
  /** the tracks' / busway's bearing, degrees */
  th: number;
  /** outline(s), encoded closed rings */
  sh?: string[];
  /** platforms, encoded (closed ring = area, open = a platform edge line) */
  pl?: string[];
  /** entrances: lat, lng, ref / name */
  e?: [number, number, string][];
  /** lifts */
  lf?: [number, number][];
  /** escalators and stairs, encoded lines */
  es?: string[];
  st?: string[];
}

export interface IndoorFile {
  builtAt: string;
  source: string;
  sites: IndoorSite[];
  /** stop id → index into sites */
  at: Record<string, number>;
}

export type IndoorPart =
  | "shell"
  | "concourse"
  | "platform"
  | "gate"
  | "escalator"
  | "stairs"
  | "lift"
  | "entrance"
  // the inside view's details
  | "track"
  | "rail"
  | "edge"
  | "bench"
  | "pillar"
  | "train"
  | "psd"
  | "machine"
  | "counter"
  | "room";

export interface IndoorBox {
  part: IndoorPart;
  /** lat/lng ring, closed */
  ring: LatLng[];
  z0: number;
  z1: number;
  /** generated (true) or from OSM (false) */
  gen: boolean;
  /** only in the inside view */
  detail?: boolean;
  /** which floor it belongs to, for focusing one */
  lv?: "conc" | "plat";
}

export interface IndoorLabel {
  at: LatLng;
  text: string;
  kind: "entrance" | "level" | "gate" | "room";
}

export interface IndoorModel {
  boxes: IndoorBox[];
  labels: IndoorLabel[];
  /** heights in metres (underground sites are drawn lifted, x-ray) */
  z: { conc: number; plat: number; ground: number };
  entrances: { at: LatLng; ref: string }[];
  /** middle of the gate line */
  gate: LatLng;
  /** where the levels connect: concourse end, platform end */
  links: {
    conc: LatLng;
    plat: LatLng;
    kind: "escalator" | "stairs" | "lift";
  }[];
  platforms: LatLng[][];
  /** how much of this is real OSM data */
  real: {
    outline: boolean;
    platforms: boolean;
    entrances: boolean;
    links: boolean;
  };
}

// ── local metres ↔ lat/lng ──────────────────────────────────────────────────

type XY = [number, number];
const R = Math.PI / 180;

class Frame {
  kx: number;
  constructor(readonly o: [number, number]) {
    this.kx = 111_320 * Math.cos(o[0] * R);
  }
  xy(p: LatLng): XY {
    return [(p[1] - this.o[1]) * this.kx, (p[0] - this.o[0]) * 110_540];
  }
  ll(p: XY): LatLng {
    return [this.o[0] + p[1] / 110_540, this.o[1] + p[0] / this.kx];
  }
}

const add = (a: XY, b: XY): XY => [a[0] + b[0], a[1] + b[1]];
const sub = (a: XY, b: XY): XY => [a[0] - b[0], a[1] - b[1]];
const mul = (a: XY, k: number): XY => [a[0] * k, a[1] * k];
const len = (a: XY) => Math.hypot(a[0], a[1]);
const unit = (a: XY): XY => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l];
};
const perp = (a: XY): XY => [-a[1], a[0]];

function centroid(ps: XY[]): XY {
  let x = 0;
  let y = 0;
  for (const p of ps) {
    x += p[0];
    y += p[1];
  }
  return [x / (ps.length || 1), y / (ps.length || 1)];
}

function area(ring: XY[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  return Math.abs(a / 2);
}

/** a rectangle along direction `d` around `c` */
function rect(c: XY, d: XY, along: number, across: number): XY[] {
  const u = unit(d);
  const v = perp(u);
  const a = mul(u, along / 2);
  const b = mul(v, across / 2);
  return [
    sub(sub(c, a), b),
    sub(add(c, a), b),
    add(add(c, a), b),
    add(sub(c, a), b),
    sub(sub(c, a), b),
  ];
}

/** a line as rectangles, `w` wide, split into `n` stepped pieces */
function stepped(
  a: XY,
  b: XY,
  w: number,
  zLo: number,
  zHi: number,
  n: number,
): { ring: XY[]; z0: number; z1: number }[] {
  const out: { ring: XY[]; z0: number; z1: number }[] = [];
  const d = sub(b, a);
  const L = len(d);
  if (L < 0.5) return out;
  for (let i = 0; i < n; i++) {
    const c = add(a, mul(d, (i + 0.5) / n));
    const z1 = zLo + ((zHi - zLo) * (i + 1)) / n;
    out.push({
      ring: rect(c, d, L / n, w),
      z0: Math.max(0, Math.min(z1 - 0.5, zHi - 0.5)),
      z1: Math.max(z1, 0.3),
    });
  }
  return out;
}

const isClosed = (p: LatLng[]) =>
  p.length >= 4 &&
  Math.abs(p[0][0] - p[p.length - 1][0]) < 1e-7 &&
  Math.abs(p[0][1] - p[p.length - 1][1]) < 1e-7;

// ── the levels ──────────────────────────────────────────────────────────────

/** concourse, platform and ground heights (metres) for the 3D drawing */
export function levels(site: IndoorSite): {
  conc: number;
  plat: number;
  ground: number;
  top: number;
} {
  if (site.k === 0) return { conc: 0.9, plat: 0.9, ground: 0, top: 3.6 };
  // KRL: platforms at grade, the concourse a deck over the tracks (Manggarai,
  // Sudirman, Tanah Abang, Juanda … the rebuilt stations)
  if (site.k === 2) return { conc: 7.5, plat: 1.0, ground: 0, top: 11 };
  if (site.k === 4) return { conc: 6, plat: 12, ground: 0, top: 17 };
  // MRT: underground stations are lifted out of the ground (x-ray), the
  // street on top: ground 12, concourse B1 6, platform B2 0.3
  if (site.u) return { conc: 6, plat: 0.3, ground: 12, top: 12 };
  return { conc: 7, plat: 14, ground: 0, top: 19 };
}

const PLATFORM_LEN = { 0: 40, 2: 220, 3: 140, 4: 70 } as const;

// ── the model ───────────────────────────────────────────────────────────────

export function buildIndoor(site: IndoorSite): IndoorModel {
  const F = new Frame(site.c);
  const Z = levels(site);
  const dir: XY = [Math.sin(site.th * R), Math.cos(site.th * R)];
  const boxes: IndoorBox[] = [];
  const labels: IndoorLabel[] = [];
  const push = (
    part: IndoorPart,
    ring: XY[],
    z0: number,
    z1: number,
    gen: boolean,
  ) => boxes.push({ part, ring: ring.map((p) => F.ll(p)), z0, z1, gen });

  // outline: the largest real ring, else generated around the platforms
  const shells = (site.sh ?? []).map((s) =>
    decodePolyline(s).map((p) => F.xy(p)),
  );
  shells.sort((a, b) => area(b) - area(a));
  const realShell = shells[0]?.length >= 4 ? shells[0] : null;

  // platforms: real areas, real edges (buffered), else one generated
  const plats: XY[][] = [];
  for (const s of site.pl ?? []) {
    const p = decodePolyline(s);
    if (isClosed(p)) plats.push(p.map((q) => F.xy(q)));
    else {
      const q = p.map((r) => F.xy(r));
      // a platform edge drawn as a line: 7 m wide along it
      for (let i = 1; i < q.length; i++)
        plats.push(
          rect(
            mul(add(q[i - 1], q[i]), 0.5),
            sub(q[i], q[i - 1]),
            len(sub(q[i], q[i - 1])) + 0.5,
            7,
          ),
        );
    }
  }
  const realPlats = plats.length > 0;
  if (!realPlats) {
    if (site.k === 2)
      // two island platforms between the tracks
      for (const off of [-7, 7])
        plats.push(rect(mul(perp(dir), off), dir, PLATFORM_LEN[2], 6));
    else
      plats.push(rect([0, 0], dir, PLATFORM_LEN[site.k], site.k === 0 ? 4 : 8));
  }
  const platC = centroid(plats.flat());

  // concourse: the outline at concourse height, else under / over the
  // platforms (elevated / underground), else beside them (KRL at grade)
  // KRL: a deck across every platform, so they stay in sight beside it
  let conc: XY[];
  const across = (() => {
    const side = perp(dir);
    const o = plats
      .flat()
      .map((q) => (q[0] - platC[0]) * side[0] + (q[1] - platC[1]) * side[1]);
    return Math.max(...o) - Math.min(...o);
  })();
  if (site.k === 2) conc = rect(platC, perp(dir), across + 26, 18);
  else if (realShell) conc = realShell;
  else if (site.k === 0) conc = plats[0];
  else conc = rect(platC, dir, PLATFORM_LEN[site.k] * 0.8, 22);
  const concC = centroid(conc.slice(0, -1));

  // shell: see-through walls up to the roof (drawn on its own layer)
  push("shell", realShell ?? conc, 0, Z.top, !realShell);
  if (site.k !== 0 && Math.abs(Z.conc - Z.plat) > 1)
    push("concourse", conc, Math.max(0, Z.conc - 0.4), Z.conc, !realShell);
  for (const p of plats)
    push("platform", p, Math.max(0, Z.plat - 0.5), Z.plat, !realPlats);

  // entrances: real (MRT A/B/C…), else on the outline towards the centre
  const ents = (site.e ?? []).map(([la, lo, ref]) => ({
    xy: F.xy([la, lo]),
    ref,
  }));
  const realEnts = ents.length > 0;
  if (!realEnts && site.k === 2) {
    const side = perp(dir);
    for (const sgn of [-1, 1])
      ents.push({
        xy: add(platC, mul(side, sgn * (across / 2 + 13 + 4))),
        ref: "",
      });
  } else if (!realEnts) {
    // the corner of the concourse furthest from the tracks' side
    const side = perp(dir);
    const pts = conc.slice(0, -1);
    const far = pts.reduce((a, b) =>
      b[0] * side[0] + b[1] * side[1] > a[0] * side[0] + a[1] * side[1] ? b : a,
    );
    ents.push({ xy: add(concC, mul(sub(far, concC), 0.9)), ref: "" });
  }
  for (const e of ents) {
    // the way down / up from the street: a stair tower at the entrance
    if (site.k !== 0)
      push(
        "entrance",
        rect(e.xy, sub(concC, e.xy), 6, 3.5),
        site.u ? Z.conc : 0,
        site.u ? Z.ground + 2.6 : Z.conc,
        !realEnts,
      );
    if (e.ref) labels.push({ at: F.ll(e.xy), text: e.ref, kind: "entrance" });
  }

  // gate line: across the concourse, a third of the way from the entrances
  const entC = centroid(ents.map((e) => e.xy));
  let toIn = sub(concC, entC);
  if (len(toIn) < 3) toIn = mul(perp(dir), -1);
  const gateC = add(
    entC,
    mul(toIn, Math.min(0.45, 14 / Math.max(1, len(toIn)))),
  );
  const gateAx = unit(perp(toIn));
  const nGates = site.k === 0 ? 3 : 6;
  for (let i = 0; i < nGates; i++) {
    const c = add(gateC, mul(gateAx, (i - (nGates - 1) / 2) * 1.3));
    push("gate", rect(c, toIn, 0.9, 0.3), Z.conc, Z.conc + 1.1, true);
  }
  labels.push({ at: F.ll(gateC), text: "Gate", kind: "gate" });

  // links between concourse and platform: real ones, else generated
  const links: IndoorModel["links"] = [];
  const rise = Math.abs(Z.conc - Z.plat) > 1;
  const zLo = Math.min(Z.conc, Z.plat);
  const zHi = Math.max(Z.conc, Z.plat);
  const concEnd = (a: XY, b: XY): [XY, XY] =>
    // the end nearer the concourse centre is the concourse end
    len(sub(a, concC)) <= len(sub(b, concC)) ? [a, b] : [b, a];
  const lineLinks = [
    ...(site.es ?? []).map((s) => ({ s, kind: "escalator" as const })),
    ...(site.st ?? []).map((s) => ({ s, kind: "stairs" as const })),
  ];
  for (const { s, kind } of lineLinks) {
    const p = decodePolyline(s).map((q) => F.xy(q));
    if (p.length < 2) continue;
    const [c, q] = concEnd(p[0], p[p.length - 1]);
    if (rise)
      for (const st of stepped(
        Z.conc < Z.plat ? c : q,
        Z.conc < Z.plat ? q : c,
        kind === "escalator" ? 1.6 : 2.4,
        zLo,
        zHi,
        6,
      ))
        push(kind, st.ring, st.z0, st.z1, false);
    links.push({ conc: F.ll(c), plat: F.ll(q), kind });
  }
  for (const [la, lo] of site.lf ?? []) {
    const p = F.xy([la, lo]);
    push("lift", rect(p, dir, 2.2, 2.2), 0, Math.max(zHi, Z.ground) + 1, false);
    links.push({ conc: [la, lo], plat: [la, lo], kind: "lift" });
  }
  const realLinks = links.length > 0;
  if (!realLinks && rise)
    for (const p of plats.slice(0, 4)) {
      // an escalator pair at each platform's quarter points, a lift mid
      const pc = centroid(p.slice(0, -1));
      const ks = site.k === 2 ? [-1, 1] : [-0.22, 0.22];
      for (const k of ks) {
        // KRL: off both edges of the deck, down onto the platform
        const top =
          site.k === 2
            ? add(pc, mul(dir, k * 9))
            : add(pc, mul(dir, k * PLATFORM_LEN[site.k]));
        const bot =
          site.k === 2
            ? add(top, mul(dir, 12 * Math.sign(k)))
            : add(top, mul(dir, -12 * Math.sign(k)));
        const [a, b] = Z.conc < Z.plat ? [bot, top] : [top, bot];
        for (const st of stepped(a, b, 1.6, zLo, zHi, 6))
          push("escalator", st.ring, st.z0, st.z1, true);
        links.push({
          conc: F.ll(Z.conc < Z.plat ? bot : top),
          plat: F.ll(Z.conc < Z.plat ? top : bot),
          kind: "escalator",
        });
      }
      const lp = site.k === 2 ? add(pc, mul(dir, 10.5)) : pc;
      push("lift", rect(lp, dir, 2.2, 2.2), 0, zHi + 1, true);
      links.push({ conc: F.ll(lp), plat: F.ll(lp), kind: "lift" });
    }

  // floors above the street: the level names you see on the signs
  if (!site.u && site.k !== 0 && Math.abs(Z.conc - Z.plat) > 1) {
    const hi = Z.conc > Z.plat;
    labels.push({
      at: F.ll(add(concC, mul(perp(dir), 4))),
      text: hi ? "L2 · Concourse" : "L2",
      kind: "level",
    });
    labels.push({
      at: F.ll(add(platC, mul(dir, PLATFORM_LEN[site.k] * 0.3))),
      text: hi ? "L1 · Platform" : "L3 · Platform",
      kind: "level",
    });
  }
  // ── the inside view: what you'd see standing there ──────────────────────
  const det = (
    part: IndoorPart,
    ring: XY[],
    z0: number,
    z1: number,
    lv: "conc" | "plat",
  ) =>
    boxes.push({
      part,
      ring: ring.map((q) => F.ll(q)),
      z0,
      z1,
      gen: true,
      detail: true,
      lv,
    });
  const side = perp(dir);
  const proj = (q: XY, ax: XY) => q[0] * ax[0] + q[1] * ax[1];
  const bed = Math.max(0, Z.plat - 1.0);
  let trainDone = false;
  for (const p of plats.slice(0, 6)) {
    const pts = p.slice(0, -1);
    const c = centroid(pts);
    const al = pts.map((q) => proj(sub(q, c), dir));
    const ac = pts.map((q) => proj(sub(q, c), side));
    const L = Math.max(8, Math.max(...al) - Math.min(...al));
    const W = Math.max(2.5, Math.max(...ac) - Math.min(...ac));
    // tracks either side (BRT: the busway lane), rails on them
    if (site.k !== 0)
      for (const sg of [-1, 1]) {
        const tc = add(c, mul(side, sg * (W / 2 + 2.3)));
        det("track", rect(tc, dir, L + 24, 3.4), bed, bed + 0.12, "plat");
        for (const r of [-0.72, 0.72])
          det(
            "rail",
            rect(add(tc, mul(side, r)), dir, L + 24, 0.16),
            bed + 0.12,
            bed + 0.32,
            "plat",
          );
        // a train waiting at the first platform
        if (!trainDone) {
          trainDone = true;
          const tl = Math.min(L * 0.8, site.k === 2 ? 160 : 120);
          for (let k = 0; k < Math.max(1, Math.round(tl / 20)); k++) {
            const cc = add(tc, mul(dir, -tl / 2 + 10 + k * 20));
            det(
              "train",
              rect(cc, dir, 19.2, 2.9),
              bed + 0.9,
              bed + 4.1,
              "plat",
            );
          }
        }
      }
    // yellow tactile strips along the edges, doors / screen doors
    for (const sg of [-1, 1]) {
      const ec = add(c, mul(side, sg * (W / 2 - 0.45)));
      det("edge", rect(ec, dir, L - 1, 0.6), Z.plat, Z.plat + 0.04, "plat");
      if (site.k === 0 || site.k === 3) {
        // BRT sliding doors / MRT platform screen doors
        const n = Math.floor(L / 6);
        for (let k = 0; k < n; k++) {
          const dc = add(c, mul(dir, -L / 2 + 3 + k * 6));
          det(
            "psd",
            rect(add(dc, mul(side, sg * (W / 2 - 0.1))), dir, 4.6, 0.12),
            Z.plat,
            Z.plat + 2.2,
            "plat",
          );
          if (site.k === 0) break; // a halte: doors on the bus side only
        }
      }
    }
    // benches and pillars down the middle
    for (let x = -L / 2 + 10; x < L / 2 - 6; x += 12) {
      const q = add(c, mul(dir, x));
      det("pillar", rect(q, dir, 0.5, 0.5), Z.plat, Z.plat + 3.6, "plat");
      det(
        "bench",
        rect(add(q, mul(dir, 5)), dir, 2.2, 0.5),
        Z.plat,
        Z.plat + 0.5,
        "plat",
      );
    }
  }
  // the concourse: ticket machines and counter on the street side of the
  // gates, toilet, mushola and a kiosk along the side
  {
    const zc = Z.conc;
    const lv = Math.abs(Z.conc - Z.plat) > 1 ? "conc" : "plat";
    const out = unit(mul(toIn, -1));
    const tvmC = add(gateC, mul(out, 5));
    for (let i = -1; i <= 1; i++)
      det(
        "machine",
        rect(add(tvmC, mul(gateAx, i * 1.4 - 5)), out, 0.7, 0.9),
        zc,
        zc + 1.8,
        lv,
      );
    det(
      "counter",
      rect(add(tvmC, mul(gateAx, 5)), gateAx, 4.5, 1.2),
      zc,
      zc + 1.1,
      lv,
    );
    labels.push({
      at: F.ll(add(tvmC, mul(gateAx, 5))),
      text: site.k === 0 ? "Tap / top up" : "Tickets",
      kind: "room",
    });
    if (site.k !== 0) {
      const inward = unit(toIn);
      const roomBase = add(gateC, mul(inward, 8));
      const rooms: [string, number][] = [
        ["Toilet", -1],
        ["Mushola", 1],
      ];
      for (const [name, sg] of rooms) {
        const rc = add(roomBase, mul(gateAx, sg * 9));
        det("room", rect(rc, gateAx, 6, 5), zc, zc + 2.6, lv);
        labels.push({ at: F.ll(rc), text: name, kind: "room" });
      }
      const kc = add(gateC, mul(out, 9));
      det(
        "room",
        rect(add(kc, mul(gateAx, 9)), gateAx, 4, 3),
        zc,
        zc + 2.4,
        lv,
      );
      labels.push({
        at: F.ll(add(kc, mul(gateAx, 9))),
        text: "Kiosk",
        kind: "room",
      });
    }
  }
  // lifts: step-free, worth a label inside
  for (const b of boxes)
    if (b.part === "lift" && site.k !== 0)
      labels.push({
        at: F.ll(centroid(b.ring.slice(0, -1).map((q) => F.xy(q)))),
        text: "Lift",
        kind: "room",
      });
  // the floors the slabs and links belong to
  for (const b of boxes)
    if (!b.lv)
      b.lv =
        b.part === "concourse" || b.part === "gate" || b.part === "entrance"
          ? "conc"
          : "plat";

  if (site.k === 3 && site.u) {
    labels.push({
      at: F.ll(add(concC, mul(perp(dir), 6))),
      text: "B1",
      kind: "level",
    });
    labels.push({
      at: F.ll(add(platC, mul(perp(dir), -6))),
      text: "B2",
      kind: "level",
    });
  }

  return {
    boxes,
    labels,
    z: { conc: Z.conc, plat: Z.plat, ground: Z.ground },
    entrances: ents.map((e) => ({ at: F.ll(e.xy), ref: e.ref })),
    gate: F.ll(gateC),
    links,
    platforms: plats.map((p) => p.map((q) => F.ll(q))),
    real: {
      outline: !!realShell,
      platforms: realPlats,
      entrances: realEnts,
      links: realLinks,
    },
  };
}

/**
 * The walk inside: from the street (`from`) in by the nearest entrance,
 * through the gates, to the link nearest your platform spot (`to`), and
 * along the platform to it. Reversed for getting out.
 */
export function indoorWalk(m: IndoorModel, from: LatLng, to: LatLng): LatLng[] {
  const d = (a: LatLng, b: LatLng) =>
    (a[0] - b[0]) ** 2 + ((a[1] - b[1]) * Math.cos(a[0] * R)) ** 2;
  const ent = m.entrances.reduce(
    (a, b) => (d(b.at, from) < d(a.at, from) ? b : a),
    m.entrances[0],
  );
  const link = m.links.length
    ? m.links.reduce((a, b) => (d(b.plat, to) < d(a.plat, to) ? b : a))
    : null;
  const path: LatLng[] = [from];
  if (ent) path.push(ent.at);
  path.push(m.gate);
  if (link) {
    path.push(link.conc);
    if (link.plat !== link.conc) path.push(link.plat);
  }
  path.push(to);
  return path;
}

const cache = new WeakMap<IndoorFile, Map<number, IndoorModel>>();

/** the model of site `i`, built once per file */
export function indoorModel(file: IndoorFile, i: number): IndoorModel {
  let m = cache.get(file);
  if (!m) {
    m = new Map();
    cache.set(file, m);
  }
  let v = m.get(i);
  if (!v) {
    v = buildIndoor(file.sites[i]);
    m.set(i, v);
  }
  return v;
}

export type WalkKind = "street" | "entrance" | "gate" | "link" | "platform";

export interface WalkPoint {
  p: LatLng;
  /** height in the drawing (metres) */
  z: number;
  k: WalkKind;
  /** entrance ref, or link kind ("escalator" | "stairs" | "lift") */
  note?: string;
}

/**
 * The walk inside with heights: street → entrance → gates → link (bottom,
 * top) → your platform spot. Same order as indoorWalk; reverse it for
 * getting out.
 */
export function indoorWalk3d(
  m: IndoorModel,
  from: LatLng,
  to: LatLng,
): WalkPoint[] {
  const d = (a: LatLng, b: LatLng) =>
    (a[0] - b[0]) ** 2 + ((a[1] - b[1]) * Math.cos(a[0] * R)) ** 2;
  const ent = m.entrances.length
    ? m.entrances.reduce((a, b) => (d(b.at, from) < d(a.at, from) ? b : a))
    : null;
  const link = m.links.length
    ? m.links.reduce((a, b) => (d(b.plat, to) < d(a.plat, to) ? b : a))
    : null;
  const out: WalkPoint[] = [{ p: from, z: m.z.ground, k: "street" }];
  if (ent) {
    out.push({ p: ent.at, z: m.z.ground, k: "entrance", note: ent.ref });
    if (Math.abs(m.z.ground - m.z.conc) > 1)
      out.push({ p: ent.at, z: m.z.conc, k: "entrance", note: ent.ref });
  }
  out.push({ p: m.gate, z: m.z.conc, k: "gate" });
  if (link) {
    out.push({ p: link.conc, z: m.z.conc, k: "link", note: link.kind });
    out.push({ p: link.plat, z: m.z.plat, k: "link", note: link.kind });
  }
  out.push({ p: to, z: m.z.plat, k: "platform" });
  return out;
}

/**
 * Changing platforms inside one station: off the train, up (or down) the
 * link nearest you to the concourse, across, and the link nearest the next
 * line's platform back down. No gates, no exit.
 */
export function indoorChange(
  m: IndoorModel,
  from: LatLng,
  to: LatLng,
): WalkPoint[] {
  const d = (a: LatLng, b: LatLng) =>
    (a[0] - b[0]) ** 2 + ((a[1] - b[1]) * Math.cos(a[0] * R)) ** 2;
  // both lines filed under one stop point: the next line leaves from the
  // neighbouring platform
  if (d(from, to) < 3e-9 && m.platforms.length >= 2) {
    const mid = (p: LatLng[]): LatLng => [
      p.reduce((a, q) => a + q[0], 0) / p.length,
      p.reduce((a, q) => a + q[1], 0) / p.length,
    ];
    const byDist = m.platforms.map(mid).sort((a, b) => d(a, from) - d(b, from));
    from = byDist[0];
    to = byDist[1];
  }
  const out: WalkPoint[] = [{ p: from, z: m.z.plat, k: "platform" }];
  if (m.links.length && Math.abs(m.z.plat - m.z.conc) > 0.3) {
    const near = (p: LatLng) =>
      m.links.reduce((a, b) => (d(b.plat, p) < d(a.plat, p) ? b : a));
    const a = near(from);
    const b = near(to);
    out.push(
      { p: a.plat, z: m.z.plat, k: "link", note: a.kind },
      { p: a.conc, z: m.z.conc, k: "link", note: a.kind },
      { p: b.conc, z: m.z.conc, k: "link", note: b.kind },
      { p: b.plat, z: m.z.plat, k: "link", note: b.kind },
    );
  }
  out.push({ p: to, z: m.z.plat, k: "platform" });
  return out;
}
