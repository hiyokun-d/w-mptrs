// A small 3D model of a halte or station and the walk through it, in local
// metres: x along the direction the vehicle travels, y to its left, z up.
//
// Indonesia drives on the left, so a vehicle going +x uses the y > 0 half of
// the road. A TransJakarta BRT halte sits in the median and buses dock with
// their RIGHT-side doors, so the platform door for +x is on the halte's
// y > 0 edge; a roadside bus stops at the y > 0 kerb.
//
// The same scene is drawn as an isometric SVG (any phone, no WebGL) and as
// fill-extrusions on the map (capable devices only). It is a schematic: the
// layout is typical, the facts on it (footbridge or crossing, roofed or not,
// lift, which side of the road you come from) are real.

import type { AccessHow } from "./facilities";
import { haversine } from "./network";
import type { LatLng } from "./polyline";

export type Part =
  | "road"
  | "busway"
  | "sidewalk"
  | "zebra"
  | "platform"
  | "glass"
  | "roof"
  | "deck"
  | "ramp"
  | "canopy"
  | "track"
  | "station"
  | "pole"
  | "bus";

export interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
  /** a ramp: top height at x0 and x1 (z1 ignored) */
  slope?: [number, number];
  part: Part;
}

export type MarkKind = "start" | "gate" | "door" | "lift" | "exit" | "wait";

export interface Mark {
  x: number;
  y: number;
  z: number;
  kind: MarkKind;
}

export interface Scene {
  boxes: Box[];
  /** the walk, in order */
  path: [number, number, number][];
  marks: Mark[];
  /** which part of the walk is out in the open (indices into path) */
  exposed: [number, number][];
}

export interface SceneInput {
  /** 0 BRT halte, 1 roadside, 2 KRL, 3 MRT, 4 LRT */
  kind: number;
  /** boarding ("in") or getting off ("out") */
  dir: "in" | "out";
  /** the side of the road your street walk is on: +1 left of travel, −1 right */
  side: 1 | -1;
  access: AccessHow;
  covered: boolean;
  lift: boolean;
  /** roadside stop has a roofed shelter */
  shelter: boolean;
  /** the footbridge / crossing is ahead of the halte (+1) or behind (−1) */
  ahead: 1 | -1;
}

const ROAD_X: [number, number] = [-78, 26];

function brt(s: SceneInput): Scene {
  const boxes: Box[] = [];
  const g = (x0: number, x1: number, y0: number, y1: number, part: Part) =>
    boxes.push({ x0, x1, y0, y1, z0: 0, z1: 0, part });
  const [X0, X1] = ROAD_X;
  g(X0, X1, -16, -13, "sidewalk");
  g(X0, X1, 13, 16, "sidewalk");
  g(X0, X1, -13, 13, "road");
  g(X0, X1, 3, 6.5, "busway");
  g(X0, X1, -6.5, -3, "busway");
  // the halte: raised platform, glass sides, roof
  boxes.push({
    x0: -14,
    x1: 14,
    y0: -3,
    y1: 3,
    z0: 0,
    z1: 1,
    part: "platform",
  });
  boxes.push({
    x0: -14,
    x1: 14,
    y0: 2.85,
    y1: 3,
    z0: 1,
    z1: 3.2,
    part: "glass",
  });
  boxes.push({
    x0: -14,
    x1: 14,
    y0: -3,
    y1: -2.85,
    z0: 1,
    z1: 3.2,
    part: "glass",
  });
  boxes.push({
    x0: -15,
    x1: 15,
    y0: -3.5,
    y1: 3.5,
    z0: 3.3,
    z1: 3.6,
    part: "roof",
  });
  // a bus at the door, on the +x busway
  boxes.push({
    x0: -2,
    x1: 10,
    y0: 3.4,
    y1: 6.1,
    z0: 0.3,
    z1: 3.3,
    part: "bus",
  });

  const sy = s.side * 14.5;
  const path: Scene["path"] = [];
  const exposed: Scene["exposed"] = [];
  const marks: Mark[] = [];
  // everything below is drawn with the access behind the halte (−x) and
  // mirrored in x when it is ahead
  if (s.access === "jpo") {
    const dx = -44;
    // deck across from the pavement to the median, ramps at both ends
    const y0 = Math.min(0, s.side * 15.5);
    const y1 = Math.max(0, s.side * 15.5);
    boxes.push({
      x0: dx - 2.2,
      x1: dx + 2.2,
      y0,
      y1,
      z0: 5.6,
      z1: 6,
      part: "deck",
    });
    boxes.push({
      x0: -66,
      x1: dx - 2.2,
      y0: Math.min(s.side * 13.4, s.side * 15.6),
      y1: Math.max(s.side * 13.4, s.side * 15.6),
      z0: 0,
      z1: 0,
      slope: [0, 6],
      part: "ramp",
    });
    boxes.push({
      x0: dx + 2.2,
      x1: -14,
      y0: -1.3,
      y1: 1.3,
      z0: 0,
      z1: 0,
      slope: [6, 1],
      part: "ramp",
    });
    if (s.covered)
      boxes.push({
        x0: dx - 2,
        x1: dx + 2,
        y0,
        y1,
        z0: 8,
        z1: 8.2,
        part: "canopy",
      });
    path.push([-74, sy, 0], [-66, sy, 0], [dx, sy, 6], [dx, 0, 6], [-14, 0, 1]);
    if (!s.covered) exposed.push([0, 4]);
    else exposed.push([0, 1]);
    if (s.lift) marks.push({ x: -62, y: s.side * 12.6, z: 0, kind: "lift" });
  } else {
    // at-grade: zebra (or signalised) crossing to the halte's end
    const cx = -20;
    const y0 = Math.min(0, s.side * 13);
    const y1 = Math.max(0, s.side * 13);
    if (s.access === "sig" || s.access === "x") {
      for (let k = 0; k < 6; k++)
        boxes.push({
          x0: cx - 2.4,
          x1: cx + 2.4,
          y0: y0 + (k * (y1 - y0)) / 6 + 0.4,
          y1: y0 + ((k + 0.5) * (y1 - y0)) / 6 + 0.4,
          z0: 0,
          z1: 0,
          part: "zebra",
        });
    }
    if (s.access === "sig")
      boxes.push({
        x0: cx - 3.4,
        x1: cx - 3.1,
        y0: s.side * 13.2,
        y1: s.side * 13.2 + 0.3 * s.side,
        z0: 0,
        z1: 4,
        part: "pole",
      });
    path.push([-74, sy, 0], [cx, sy, 0], [cx, 0, 0], [-14, 0, 1]);
    exposed.push([0, 3]);
  }
  const gate: [number, number, number] = [-11, 0, 1];
  const door: [number, number, number] = [4, 2.3, 1];
  path.push(gate, door);
  marks.push(
    { x: -74, y: sy, z: 0, kind: s.dir === "in" ? "start" : "exit" },
    { x: gate[0], y: gate[1], z: gate[2], kind: "gate" },
    { x: door[0], y: door[1], z: door[2], kind: "door" },
  );
  return finish({ boxes, path, marks, exposed }, s);
}

function roadside(s: SceneInput): Scene {
  const boxes: Box[] = [];
  const [X0, X1] = ROAD_X;
  const g = (y0: number, y1: number, part: Part) =>
    boxes.push({ x0: X0, x1: X1, y0, y1, z0: 0, z1: 0, part });
  g(-10, -7, "sidewalk");
  g(7, 10, "sidewalk");
  g(-7, 7, "road");
  if (s.shelter) {
    boxes.push({
      x0: -3,
      x1: 3,
      y0: 9.1,
      y1: 9.4,
      z0: 0,
      z1: 2.5,
      part: "glass",
    });
    boxes.push({
      x0: -3.4,
      x1: 3.4,
      y0: 7.6,
      y1: 9.6,
      z0: 2.5,
      z1: 2.7,
      part: "roof",
    });
  }
  boxes.push({
    x0: 4,
    x1: 4.25,
    y0: 7.4,
    y1: 7.65,
    z0: 0,
    z1: 3,
    part: "pole",
  });
  boxes.push({
    x0: -6,
    x1: 6,
    y0: 1.2,
    y1: 4.2,
    z0: 0.3,
    z1: 3.3,
    part: "bus",
  });
  const path: Scene["path"] = [];
  const exposed: Scene["exposed"] = [];
  const stop: [number, number, number] = [0, 8.3, 0];
  if (s.side === 1) {
    path.push([-60, 8.5, 0], stop);
    exposed.push([0, 1]);
  } else {
    const cx = -18;
    for (let k = 0; k < 7; k++)
      boxes.push({
        x0: cx - 2.4,
        x1: cx + 2.4,
        y0: -6.6 + k * 2,
        y1: -5.6 + k * 2,
        z0: 0,
        z1: 0,
        part: "zebra",
      });
    path.push([-60, -8.5, 0], [cx, -8.5, 0], [cx, 8.5, 0], stop);
    exposed.push([0, 3]);
  }
  const marks: Mark[] = [
    {
      x: path[0][0],
      y: path[0][1],
      z: 0,
      kind: s.dir === "in" ? "start" : "exit",
    },
    { x: stop[0], y: stop[1], z: 0, kind: "wait" },
  ];
  return finish({ boxes, path, marks, exposed }, s);
}

function rail(s: SceneInput): Scene {
  const elevated = s.kind === 4 || s.kind === 3;
  const pz = elevated ? 9 : 1;
  const boxes: Box[] = [];
  const [X0, X1] = ROAD_X;
  boxes.push({
    x0: X0,
    x1: X1,
    y0: -16,
    y1: 16,
    z0: 0,
    z1: 0,
    part: "sidewalk",
  });
  if (elevated)
    boxes.push({
      x0: X0,
      x1: X1,
      y0: -4,
      y1: 4,
      z0: pz - 1.2,
      z1: pz - 0.6,
      part: "track",
    });
  else
    boxes.push({
      x0: X0,
      x1: X1,
      y0: -4,
      y1: 4,
      z0: 0,
      z1: 0.2,
      part: "track",
    });
  // the station: a box around the platforms, the platform, the roof
  boxes.push({
    x0: -28,
    x1: 28,
    y0: -9,
    y1: 9,
    z0: 0,
    z1: pz + 4,
    part: "station",
  });
  boxes.push({
    x0: -26,
    x1: 26,
    y0: 1.2,
    y1: 4.5,
    z0: pz - 0.6,
    z1: pz,
    part: "platform",
  });
  boxes.push({
    x0: -28,
    x1: 28,
    y0: -9.5,
    y1: 9.5,
    z0: pz + 4,
    z1: pz + 4.4,
    part: "roof",
  });
  const ey = s.side * 9;
  const path: Scene["path"] = [
    [-64, s.side * 13, 0],
    [-24, ey + s.side * 1.5, 0],
    [-14, ey * 0.6, 0],
    [-6, s.side * 3, pz],
    [6, 2.8, pz],
  ];
  const marks: Mark[] = [
    { x: -64, y: s.side * 13, z: 0, kind: s.dir === "in" ? "start" : "exit" },
    { x: -14, y: ey * 0.6, z: 0, kind: "gate" },
    { x: 6, y: 2.8, z: pz, kind: "door" },
  ];
  if (s.lift) marks.push({ x: -10, y: -ey * 0.4, z: 0, kind: "lift" });
  return finish({ boxes, path, marks, exposed: [[0, 1]] }, s);
}

/** mirror x when the access is ahead; reverse the walk when getting off */
function finish(sc: Scene, s: SceneInput): Scene {
  if (s.ahead === 1) {
    for (const b of sc.boxes) {
      [b.x0, b.x1] = [-b.x1, -b.x0];
      if (b.slope) b.slope = [b.slope[1], b.slope[0]];
    }
    for (const p of sc.path) p[0] = -p[0];
    for (const m of sc.marks) m.x = -m.x;
  }
  if (s.dir === "out") {
    const n = sc.path.length - 1;
    sc.path.reverse();
    sc.exposed = sc.exposed.map(([a, b]) => [n - b, n - a]);
  }
  return sc;
}

export function halteScene(s: SceneInput): Scene {
  if (s.kind === 0) return brt(s);
  if (s.kind === 1) return roadside(s);
  return rail(s);
}

// ── from the trip's geometry ────────────────────────────────────────────────

/** local metres east/north of `o` */
export function enu(
  o: { lat: number; lng: number },
  p: LatLng,
): [number, number] {
  const kx = 111_320 * Math.cos((o.lat * Math.PI) / 180);
  return [(p[1] - o.lng) * kx, (p[0] - o.lat) * 110_540];
}

/** compass bearing (deg) of travel along `path` near its start (or end) */
export function bearingAlong(
  path: LatLng[],
  fromEnd: boolean,
  minM = 25,
): number | null {
  if (path.length < 2) return null;
  const pts = fromEnd ? [...path].reverse() : path;
  const a = pts[0];
  let b = pts[1];
  for (const p of pts.slice(1)) {
    b = p;
    if (haversine(a[0], a[1], p[0], p[1]) >= minM) break;
  }
  const [e, n] = enu({ lat: a[0], lng: a[1] }, b);
  if (!e && !n) return null;
  const deg = (Math.atan2(e, n) * 180) / Math.PI;
  // walking backwards from the end: flip to the direction of travel
  return (fromEnd ? deg + 180 : deg + 360) % 360;
}

/** +1 when `p` lies left of travel (bearing θ) seen from `o`, else −1 */
export function sideOf(
  o: { lat: number; lng: number },
  theta: number,
  p: LatLng,
): 1 | -1 {
  const [e, n] = enu(o, p);
  const t = (theta * Math.PI) / 180;
  // left of the direction (sin θ, cos θ) is (−cos θ, sin θ)
  return e * -Math.cos(t) + n * Math.sin(t) >= 0 ? 1 : -1;
}

/** +1 when `p` is ahead along travel (bearing θ) from `o`, else −1 */
export function aheadOf(
  o: { lat: number; lng: number },
  theta: number,
  p: LatLng,
): 1 | -1 {
  const [e, n] = enu(o, p);
  const t = (theta * Math.PI) / 180;
  return e * Math.sin(t) + n * Math.cos(t) > 0 ? 1 : -1;
}

/** a point some metres back along a walk towards the stop (its far end) */
export function approachPoint(
  path: LatLng[],
  atEnd: boolean,
  m = 35,
): LatLng | null {
  if (path.length < 2) return null;
  const pts = atEnd ? [...path].reverse() : path;
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    acc += haversine(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    if (acc >= m) return pts[i];
  }
  return pts[pts.length - 1];
}

const WORDS = {
  id: [
    "utara",
    "timur laut",
    "timur",
    "tenggara",
    "selatan",
    "barat daya",
    "barat",
    "barat laut",
  ],
  en: [
    "north",
    "north-east",
    "east",
    "south-east",
    "south",
    "south-west",
    "west",
    "north-west",
  ],
};
export function compassWord(deg: number, lang: "id" | "en"): string {
  return WORDS[lang][Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

/** compass bearing of the road side `side` for travel bearing θ */
export function sideBearing(theta: number, side: 1 | -1): number {
  return (theta + (side === 1 ? 270 : 90)) % 360;
}

/** local (x along, y left) → lat/lng, for drawing the scene on the map */
export function toLatLng(
  o: { lat: number; lng: number },
  theta: number,
  x: number,
  y: number,
): [number, number] {
  const t = (theta * Math.PI) / 180;
  const e = x * Math.sin(t) - y * Math.cos(t);
  const n = x * Math.cos(t) + y * Math.sin(t);
  const kx = 111_320 * Math.cos((o.lat * Math.PI) / 180);
  return [o.lng + e / kx, o.lat + n / 110_540];
}
