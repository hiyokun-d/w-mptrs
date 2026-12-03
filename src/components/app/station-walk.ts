// The walk through a station or halte, step by step, for the on-map
// animation: from the door you get off at, out through the exit letter, the
// gates, which escalator / stairs / lift, to the platform of the next line
// (or the street). Built from the indoor model (real OSM shell, generated
// inside) and the halte schematic when there's no model.

import type { StopsInfo } from "@/lib/core/facilities";
import { bearingAlong, halteScene, toLatLng } from "@/lib/core/halte-scene";
import {
  type IndoorFile,
  type IndoorModel,
  indoorChange,
  indoorModel,
  indoorWalk3d,
  type WalkKind,
  type WalkPoint,
} from "@/lib/core/indoor";
import type { LatLng } from "@/lib/core/polyline";
import type { Itinerary, Leg } from "@/lib/core/router";
import type { Lang } from "@/lib/i18n";
import { guideCtx, walkPlan } from "./HalteGuide";

const L = (lang: Lang, id: string, en: string) => (lang === "id" ? id : en);
const R = Math.PI / 180;

// ── what to draw ────────────────────────────────────────────────────────────

interface Box3 {
  ring: LatLng[];
  z0: number;
  z1: number;
  part: string;
}

interface Step {
  k: WalkKind | "train";
  text: string;
  detail?: string;
  /** index into the walk where this step happens */
  at: number;
}

interface Plan3D {
  name: string;
  boxes: Box3[];
  labels: { p: LatLng; z: number; t: string; kind: string }[];
  walk: WalkPoint[];
  steps: Step[];
  /** the walk's time window, for "you are probably here" */
  t0: number;
  t1: number;
  minutes: number;
  next?: { line: string; headsign: string; color: string };
  color: string;
  /** how much of the station is real OSM data */
  real: boolean;
}

const platZ = (kind: number) => (kind === 0 ? 0.9 : kind === 2 ? 1 : 0);

const SCENE_PARTS = new Set([
  "platform",
  "glass",
  "roof",
  "station",
  "canopy",
  "pole",
  "deck",
  "ramp",
]);

/** boxes of a stop without an indoor model, from the halte schematic */
function schematic(
  it: Itinerary,
  ri: number,
  dir: "in" | "out",
  info: StopsInfo | null,
): Box3[] {
  const c = guideCtx(it, ri, dir, info);
  if (!c) return [];
  const sc = halteScene({
    kind: c.kind,
    dir,
    side: c.side,
    access: c.transfer ? "level" : c.access.how,
    covered: c.access.covered,
    lift: !!(c.f?.l || c.f?.j?.lf),
    shelter: c.f?.s === 2,
    ahead: c.ahead,
  });
  return sc.boxes
    .filter((b) => SCENE_PARTS.has(b.part))
    .map((b) => ({
      ring: [
        [b.x0, b.y0],
        [b.x1, b.y0],
        [b.x1, b.y1],
        [b.x0, b.y1],
        [b.x0, b.y0],
      ].map(([x, y]) => {
        const [lng, lat] = toLatLng(c.o, c.theta, x, y);
        return [lat, lng] as LatLng;
      }),
      z0: b.z0,
      z1: Math.max(b.z1, ...(b.slope ?? [0])),
      part: b.part,
    }));
}

/** front / middle / back of the train for the link nearest `spot` */
function carHint(
  m: IndoorModel,
  spot: LatLng,
  travel: number,
): "front" | "middle" | "back" | null {
  if (!m.real.links || !m.links.length) return null;
  const kx = 111_320 * Math.cos(spot[0] * R);
  const xy = (p: LatLng): [number, number] => [
    (p[1] - spot[1]) * kx,
    (p[0] - spot[0]) * 110_540,
  ];
  const plat = m.platforms
    .map((p) => {
      const c = p.reduce<[number, number]>(
        (a, q) => [a[0] + q[0] / p.length, a[1] + q[1] / p.length],
        [0, 0],
      );
      return { p, c };
    })
    .sort((a, b) => Math.hypot(...xy(a.c)) - Math.hypot(...xy(b.c)))[0];
  if (!plat) return null;
  const link = m.links.reduce((a, b) =>
    Math.hypot(...xy(b.plat)) < Math.hypot(...xy(a.plat)) ? b : a,
  );
  const d: [number, number] = [Math.sin(travel * R), Math.cos(travel * R)];
  const along = (p: LatLng) => {
    const [x, y] = xy(p);
    return x * d[0] + y * d[1];
  };
  const ends = plat.p.map(along);
  const lo = Math.min(...ends);
  const hi = Math.max(...ends);
  if (hi - lo < 20) return null;
  const f = (along(link.plat) - lo) / (hi - lo);
  return f > 0.62 ? "front" : f < 0.38 ? "back" : "middle";
}

export function stationPlan(
  it: Itinerary,
  ri: number,
  dir: "in" | "out",
  info: StopsInfo | null,
  indoor: IndoorFile | null,
  lang: Lang,
): Plan3D | null {
  const ride = it.legs[ri];
  if (ride?.kind !== "ride" || !ride.trip) return null;
  const wp = walkPlan(it, ri, dir, info, indoor);
  const boxes: Box3[] = [];
  const labels: Plan3D["labels"] = [];
  const steps: Step[] = [];
  let walk: WalkPoint[] = [];
  let real = false;
  const site = (id?: string) => (id && indoor ? indoor.at[id] : undefined);
  const model = (s?: number) =>
    s != null && indoor ? indoorModel(indoor, s) : null;
  const addSite = (s: number) => {
    const m = indoorModel(indoor as IndoorFile, s);
    real ||= m.real.outline || m.real.platforms || m.real.entrances;
    for (const b of m.boxes)
      boxes.push({ ring: b.ring, z0: b.z0, z1: b.z1, part: b.part });
    for (const l of m.labels)
      if (l.kind !== "gate")
        labels.push({
          p: l.at,
          z:
            l.kind === "entrance"
              ? m.z.ground
              : l.text === "B2"
                ? m.z.plat
                : m.z.conc,
          t: l.text,
          kind: l.kind,
        });
  };
  const next = it.legs.slice(ri + 1).find((g) => g.kind === "ride");
  const nri = next ? it.legs.indexOf(next) : -1;
  const line = (g: Leg) =>
    `${g.route?.short ?? ""}${g.route?.headsign ? ` → ${g.route.headsign}` : ""}`;

  let t0: number;
  let t1: number;
  let name: string;
  if (dir === "out") {
    const A: LatLng = [ride.to.lat, ride.to.lng];
    const sA = site(ride.trip.alightId);
    const B: LatLng | null = next ? [next.from.lat, next.from.lng] : null;
    const sB = next ? site(next.trip?.boardId) : undefined;
    const away: LatLng = B ?? wp.path[wp.path.length - 1] ?? A;
    name = ride.to.name ?? "";
    t0 = ride.t1;
    t1 = next ? next.t0 : (it.legs[ri + 1]?.t1 ?? ride.t1 + 300_000);
    // getting off: the train / bus first
    const mA = model(sA);
    if (sA != null && mA && next && B && sB === sA) {
      // a change inside the same station: over the concourse, not out
      addSite(sA);
      walk = indoorChange(mA, A, B);
    } else if (sA != null && mA) {
      addSite(sA);
      walk = indoorWalk3d(mA, away, A).reverse();
    } else {
      boxes.push(...schematic(it, ri, "out", info));
      walk = [{ p: A, z: platZ(ride.trip.alightKind), k: "platform" }];
    }
    const hint = mA ? carHint(mA, A, bearingAlong(ride.path, true) ?? 0) : null;
    steps.push({
      k: "train",
      at: 0,
      text: L(lang, `Turun di ${name}`, `Get off at ${name}`),
      detail: hint
        ? L(
            lang,
            `gerbong ${hint === "front" ? "depan" : hint === "back" ? "belakang" : "tengah"} paling dekat ke ${mA?.links.length ? "eskalator" : "pintu keluar"}`,
            `the ${hint} car is nearest the way out`,
          )
        : undefined,
    });
    if (next && sB != null && sB !== sA) {
      // changing to another station: in through its entrance
      addSite(sB);
      const mB = model(sB) as IndoorModel;
      const inB = indoorWalk3d(mB, walk[walk.length - 1].p, B as LatLng);
      walk = [...walk, ...inB.slice(1)];
    } else if (
      next &&
      sB == null &&
      site(next.trip?.boardId) == null &&
      (sA == null || next.trip?.boardId)
    ) {
      if (sB == null && B) {
        if (sA == null || site(next.trip?.boardId) !== sA)
          boxes.push(...schematic(it, nri, "in", info));
        // the street / platform walk from the plan, ending at the next door
        const mid = wp.path
          .slice(1, -1)
          .map((p) => ({ p, z: 0, k: "street" as WalkKind }));
        walk = [
          ...walk,
          ...mid,
          { p: B, z: platZ(next.trip?.boardKind ?? 0), k: "platform" },
        ];
      }
    } else if (!next) {
      const tail = wp.path
        .slice(1)
        .map((p) => ({ p, z: 0, k: "street" as WalkKind }));
      if (walk[walk.length - 1].k !== "street") walk = [...walk, ...tail];
    }
  } else {
    const B: LatLng = [ride.from.lat, ride.from.lng];
    const sB = site(ride.trip.boardId);
    const S: LatLng = wp.path[0] ?? B;
    name = ride.from.name ?? "";
    const before = it.legs.slice(0, ri).filter((g) => g.kind !== "ride");
    t0 = before.length
      ? before[Math.max(0, before.length - 2)].t0
      : ride.t0 - 300_000;
    t1 = ride.t0;
    const mB = model(sB);
    if (sB != null && mB) {
      addSite(sB);
      walk = indoorWalk3d(mB, S, B);
    } else {
      boxes.push(...schematic(it, ri, "in", info));
      walk = [
        ...wp.path
          .slice(0, -1)
          .map((p) => ({ p, z: 0, k: "street" as WalkKind })),
        { p: B, z: platZ(ride.trip.boardKind), k: "platform" as WalkKind },
      ];
    }
  }

  // the steps from the walk itself
  let lastK: WalkKind | "train" = "train";
  walk.forEach((w, i) => {
    if (w.k === lastK && w.k !== "link") return;
    const prev = walk[i - 1];
    const goingIn =
      walk.slice(i).some((x) => x.k === "platform") &&
      (i > 0 && walk.slice(0, i).every((x) => x.k !== "gate")
        ? true
        : dir === "in" || walk.slice(0, i).some((x) => x.k === "street"));
    if (w.k === "entrance" && lastK !== "entrance")
      steps.push({
        k: "entrance",
        at: i,
        text: goingIn
          ? L(
              lang,
              `Masuk lewat ${w.note ? `Pintu ${w.note}` : "pintu masuk"}`,
              `In by ${w.note ? `Entrance ${w.note}` : "the entrance"}`,
            )
          : L(
              lang,
              `Keluar lewat ${w.note ? `Pintu ${w.note}` : "pintu keluar"}`,
              `Out by ${w.note ? `Exit ${w.note}` : "the exit"}`,
            ),
      });
    else if (w.k === "gate")
      steps.push({
        k: "gate",
        at: i,
        text: goingIn
          ? L(lang, "Tap masuk di gate", "Tap in at the gates")
          : L(lang, "Tap keluar di gate", "Tap out at the gates"),
      });
    else if (
      w.k === "link" &&
      prev &&
      prev.k === "link" &&
      // across the concourse between two links is not a step
      Math.abs(w.z - prev.z) > 0.3
    ) {
      const up = w.z > prev.z;
      const kind = w.note ?? "escalator";
      steps.push({
        k: "link",
        at: i,
        // where it takes you: the platform if that's what comes next
        text: `${kind === "lift" ? "Lift" : kind === "stairs" ? L(lang, "Tangga", "Stairs") : L(lang, "Eskalator", "Escalator")} ${up ? L(lang, "naik", "up") : L(lang, "turun", "down")} ${L(lang, "ke", "to")} ${walk[i + 1]?.k === "platform" ? L(lang, "peron", "the platform") : walk[i + 1]?.k === "link" || walk[i + 1]?.k === "gate" ? L(lang, "concourse", "the concourse") : L(lang, "jalan", "the street")}`,
        detail:
          kind === "lift"
            ? L(lang, "ramah kursi roda", "step-free")
            : undefined,
      });
    } else if (w.k === "platform" && i > 0)
      steps.push({
        k: "platform",
        at: i,
        text:
          next || dir === "in"
            ? L(
                lang,
                `Peron ${line(dir === "in" ? ride : (next as Leg))}`,
                `Platform for ${line(dir === "in" ? ride : (next as Leg))}`,
              )
            : L(lang, "Peron", "Platform"),
      });
    else if (
      w.k === "street" &&
      i === walk.length - 1 &&
      dir === "out" &&
      !next
    )
      steps.push({
        k: "street",
        at: i,
        text: L(
          lang,
          `Jalan ke ${it.legs[it.legs.length - 1]?.to.name ?? "tujuan"}`,
          `Walk on to ${it.legs[it.legs.length - 1]?.to.name ?? "your destination"}`,
        ),
      });
    lastK = w.k;
  });

  const nextRide = dir === "in" ? ride : next;
  return {
    name,
    boxes,
    labels,
    walk,
    steps,
    t0,
    t1,
    minutes: wp.minutes,
    next: nextRide?.route
      ? {
          line: nextRide.route.short,
          headsign: nextRide.route.headsign,
          color: nextRide.route.color || "#0ea5e9",
        }
      : undefined,
    color: ride.route?.color || "#0ea5e9",
    real,
  };
}
