"use client";

// The halte / station walk, animated on the 3D map itself: the camera tilts
// once to frame the walk, then a dot walks the real path, from the door you
// get off at, through footbridges, gates and entrances, to the next line's
// door (or out to the street). The next line is written at the end.
//
// Cheap: four tiny GeoJSON features, one setData per frame (every ~50 ms on
// light devices), no DOM markers, stops after three loops.

import { X } from "lucide-react";
import type { GeoJSONSource, Map as GLMap } from "maplibre-gl";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { LatLng } from "@/lib/core/polyline";
import type { Lang } from "@/lib/i18n";
import { loadIndoor, useIndoor } from "@/lib/local/indoor";
import { useStopsInfo } from "@/lib/local/stops";
import { useLite } from "@/lib/perf";
import { chosen, useApp } from "@/lib/store/app";
import { EMPTY, geo, layer } from "./gl/layers";
import { useGL } from "./gl/store";
import {
  closeGuide,
  guideCtx,
  useGuide,
  verticalWay,
  walkPlan,
} from "./HalteGuide";
import { stationPlan } from "./station-walk";

type PaintKey = Parameters<GLMap["setPaintProperty"]>[1];

const L = (lang: Lang, id: string, en: string) => (lang === "id" ? id : en);
const R = Math.PI / 180;

function metres(a: LatLng, b: LatLng): number {
  const dy = (b[0] - a[0]) * 111_320;
  const dx = (b[1] - a[1]) * 111_320 * Math.cos(a[0] * R);
  return Math.hypot(dx, dy);
}
function bearing(a: LatLng, b: LatLng): number {
  const y = (b[1] - a[1]) * Math.cos(a[0] * R);
  return (Math.atan2(y, b[0] - a[0]) / R + 360) % 360;
}
const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

function setup(map: GLMap, color: string) {
  for (const id of ["w-wa-path", "w-wa-trail", "w-wa-pts", "w-wa-3d"])
    geo(map, id, EMPTY);
  // text in the basemap's own font, so no extra glyph download
  const font = map
    .getStyle()
    .layers.find((l) => l.type === "symbol" && l.layout?.["text-font"]) as
    | { layout: { "text-font": unknown } }
    | undefined;
  layer(map, {
    id: "w-wa-all",
    type: "line",
    source: "w-wa-path",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#ffffff", "line-width": 5, "line-opacity": 0.85 },
  });
  layer(map, {
    id: "w-wa-glow",
    type: "line",
    source: "w-wa-trail",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": color,
      "line-width": 18,
      "line-opacity": 0.28,
      "line-blur": 6,
    },
  });
  layer(map, {
    id: "w-wa-trail",
    type: "line",
    source: "w-wa-trail",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": color, "line-width": 6 },
  });
  layer(map, {
    id: "w-wa-end",
    type: "circle",
    source: "w-wa-pts",
    filter: ["==", ["get", "k"], "end"],
    paint: {
      "circle-radius": ["get", "r"],
      "circle-color": color,
      "circle-opacity": ["get", "o"],
      "circle-stroke-color": color,
      "circle-stroke-width": 3,
    },
  });
  layer(map, {
    id: "w-wa-steps",
    type: "circle",
    source: "w-wa-pts",
    filter: ["==", ["get", "k"], "step"],
    paint: {
      "circle-radius": ["get", "r"],
      "circle-color": ["get", "c"],
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 2.5,
      "circle-pitch-alignment": "map",
    },
  });
  // the walk at its real heights inside the station: a ribbon you can see
  // climb the escalator, and you, a little figure walking on it
  layer(map, {
    id: "w-wa-3d",
    type: "fill-extrusion",
    source: "w-wa-3d",
    paint: {
      "fill-extrusion-color": ["get", "c"],
      "fill-extrusion-base": ["get", "b"],
      "fill-extrusion-height": ["get", "h"],
      "fill-extrusion-opacity": 0.95,
    },
  });
  layer(map, {
    id: "w-wa-dot",
    type: "circle",
    source: "w-wa-pts",
    filter: ["all", ["==", ["get", "k"], "you"], ["!", ["has", "d3"]]],
    paint: {
      "circle-radius": 8,
      "circle-color": "#facc15",
      "circle-stroke-color": "#0f172a",
      "circle-stroke-width": 2.5,
      "circle-pitch-alignment": "map",
    },
  });
  if (font)
    layer(map, {
      id: "w-wa-label",
      type: "symbol",
      source: "w-wa-pts",
      filter: ["has", "t"],
      layout: {
        "text-field": ["get", "t"],
        "text-font": font.layout["text-font"] as string[],
        // what matters reads first: where you get off, where you go, the
        // step you're at; the rest is small print
        "text-size": [
          "case",
          ["==", ["get", "k"], "step"],
          ["case", ["has", "cur"], 13, 10],
          15,
        ],
        // where you get off sits under its point, the goal above: they
        // never collide on a same-halte change
        "text-offset": [
          "case",
          ["==", ["get", "k"], "start"],
          ["literal", [0, 1.4]],
          ["literal", [0, -1.6]],
        ],
        "text-anchor": ["case", ["==", ["get", "k"], "start"], "top", "bottom"],
        "text-allow-overlap": true,
        "text-ignore-placement": true,
      },
      paint: {
        "text-color": "#0f172a",
        "text-halo-color": "#ffffff",
        "text-halo-width": 2.5,
      },
    });
  map.setPaintProperty("w-wa-glow", "line-color", color);
  map.setPaintProperty("w-wa-trail", "line-color", color);
  map.setPaintProperty("w-wa-end", "circle-color", color);
  map.setPaintProperty("w-wa-end", "circle-stroke-color", color);
}

function clear(map: GLMap) {
  for (const id of ["w-wa-path", "w-wa-trail", "w-wa-pts", "w-wa-3d"])
    if (map.getSource(id)) geo(map, id, EMPTY);
}

/**
 * The walk plays on its own only when you're arriving: the last minute
 * before you get off (until you've walked off), and the last 90 s before
 * you reach your first stop. Otherwise only when you tap to inspect it.
 */
function useAutoGuide(tripPos: number | null) {
  const trip = useApp((s) => s.trip);
  const result = useApp((s) => s.result);
  const it = trip ? chosen(result, trip.choice) : null;
  const shown = useRef<Set<string>>(new Set());
  const auto = useRef<string | null>(null);
  useEffect(() => {
    if (!trip) {
      shown.current.clear();
      return;
    }
    if (!it || tripPos == null) return;
    const t = tripPos;
    let want: { ri: number; dir: "in" | "out" } | null = null;
    it.legs.forEach((g, ri) => {
      if (want || g.kind !== "ride") return;
      // about to get off: the last minute of the ride, until you're off
      if (t >= g.t1 - 60_000 && t <= g.t1 + 90_000) want = { ri, dir: "out" };
      // arriving at your first stop: the last 90 s of the walk there
      const first = !it.legs.slice(0, ri).some((x) => x.kind === "ride");
      const walkIn = [...it.legs.slice(0, ri)]
        .reverse()
        .find((x) => x.kind === "walk");
      const at = walkIn?.t1 ?? g.t0;
      if (first && t >= at - 90_000 && t < Math.max(at, g.t0))
        want = { ri, dir: "in" };
    });
    const w = want as { ri: number; dir: "in" | "out" } | null;
    const key = w ? `${w.ri}-${w.dir}` : null;
    if (key && w && !shown.current.has(key)) {
      shown.current.add(key);
      auto.current = key;
      useGuide.setState({ open: { it, ri: w.ri, dir: w.dir }, step: 0 });
    } else if (!key && auto.current) {
      // walked off: back to following you
      const o = useGuide.getState().open;
      if (o && `${o.ri}-${o.dir}` === auto.current) closeGuide();
      auto.current = null;
    }
  }, [trip, it, tripPos]);
}

export function WalkAnim({
  lang,
  tripPos,
}: {
  lang: Lang;
  tripPos: number | null;
}) {
  useAutoGuide(tripPos);
  const open = useGuide((s) => s.open);
  const map = useGL((s) => s.map);
  const lite = useLite();
  const info = useStopsInfo((s) => s.info);
  const indoor = useIndoor((s) => s.file);
  useEffect(() => {
    if (open && !indoor) void loadIndoor();
  }, [open, indoor]);
  const sheetPx = useApp((s) => s.sheetPx);
  const result = useApp((s) => s.result);
  const plan = useMemo(
    () => (open ? walkPlan(open.it, open.ri, open.dir, info, indoor) : null),
    [open, info, indoor],
  );
  const ctx = useMemo(
    () => (open ? guideCtx(open.it, open.ri, open.dir, info) : null),
    [open, info],
  );

  useEffect(() => {
    if (result === null) closeGuide();
  }, [result]);

  // the station walk with its steps (exit letter, gates, escalator …)
  const sp = useMemo(
    () =>
      open ? stationPlan(open.it, open.ri, open.dir, info, indoor, lang) : null,
    [open, info, indoor, lang],
  );
  const [stepNow, setStepNow] = useState(-1);

  useEffect(() => {
    if (!map || !plan || plan.path.length < 2) return;
    // the indoor walk when there is one, else the plain walk
    const useSp = !!sp && sp.walk.length >= 2;
    const pts = useSp && sp ? sp.walk.map((w) => w.p) : plan.path;
    const ptz = useSp && sp ? sp.walk.map((w) => w.z) : plan.path.map(() => 0);
    // drop repeats, but keep a climb in place (lift, stair tower) as its
    // own step; remember where the steps fall
    let path: LatLng[] = [];
    let zs: number[] = [];
    const vOf: number[] = [];
    pts.forEach((p, k) => {
      const prev = path[path.length - 1];
      if (
        !prev ||
        metres(prev, p) > 0.5 ||
        Math.abs(zs[zs.length - 1] - ptz[k]) > 0.5
      ) {
        path.push(p);
        zs.push(ptz[k]);
      }
      vOf[k] = path.length - 1;
    });
    if (path.length < 2) {
      path = plan.path;
      zs = plan.path.map(() => 0);
    }
    if (path.length < 2) return;
    // 3D when the walk changes floors
    const d3 = !lite && Math.max(...zs) - Math.min(...zs) > 1.5;
    const steps = (sp && sp.walk.length >= 2 ? sp.steps : []).map((st, n) => ({
      ...st,
      n,
      v: vOf[st.at] ?? 0,
    }));
    const color = plan.next?.color ?? ctx?.color ?? "#0ea5e9";
    const start = path[0];
    const end = path[path.length - 1];
    const back = {
      center: map.getCenter(),
      zoom: map.getZoom(),
      pitch: map.getPitch(),
      bearing: map.getBearing(),
    };
    setup(map, color);
    document.documentElement.classList.add("w-walking");
    // the stage is the street: the trip's lines step back so the 3D halte,
    // station, footbridge and poles show, the city's blocks go glassy
    const FADE: [string, PaintKey, number][] = [
      ["w-route-case", "line-opacity", 0.12],
      ["w-route", "line-opacity", 0.22],
      ["w-route-walk", "line-opacity", 0.15],
      ["w-other", "line-opacity", 0.08],
      ["w-stops", "circle-opacity", 0.3],
      ["building-3d", "fill-extrusion-opacity", 0.42],
      // other lines' buses and stops: still there, quiet
      ["w-fleet", "circle-opacity", 0.25],
      ["w-fleet-label", "text-opacity", 0.3],
      ["w-fleet-dir", "icon-opacity", 0.25],
      ["w-around", "circle-opacity", 0.3],
    ];
    // the station's signs: toilet, mushola, tickets, lifts stay bright,
    // floors and gates go quiet
    if (map.getLayer("w-indoor-label"))
      map.setPaintProperty("w-indoor-label", "text-opacity", [
        "match",
        ["get", "k"],
        "room",
        1,
        "entrance",
        1,
        0.5,
      ]);
    // the city's names and icons step back too
    for (const l of map.getStyle().layers)
      if (l.type === "symbol" && !l.id.startsWith("w-")) {
        FADE.push([l.id, "text-opacity", 0.3]);
        FADE.push([l.id, "icon-opacity", 0.3]);
      }
    const was = FADE.map(([id, prop]) =>
      map.getLayer(id) ? map.getPaintProperty(id, prop) : undefined,
    );
    for (const [id, prop, v] of FADE)
      if (map.getLayer(id)) map.setPaintProperty(id, prop, v);
    // the halte and stations rise out of the street as the camera lands,
    // the footbridges glow so you see where to cross
    const RISE = ["w-halte3d", "w-indoor-shell"];
    const rise = (k: number) => {
      for (const id of RISE)
        if (map.getLayer(id)) {
          map.setPaintProperty(id, "fill-extrusion-height", [
            "*",
            ["get", "h"],
            k,
          ]);
          map.setPaintProperty(id, "fill-extrusion-base", [
            "*",
            ["get", "b"],
            k,
          ]);
        }
    };
    const jpoWas = map.getLayer("w-jpo")
      ? map.getPaintProperty("w-jpo", "line-width")
      : undefined;
    if (map.getLayer("w-jpo"))
      map.setPaintProperty("w-jpo", "line-width", [
        "interpolate",
        ["linear"],
        ["zoom"],
        15,
        4,
        19,
        15,
      ]);
    const outBack = (t: number) => {
      const c1 = 1.9;
      return 1 + (c1 + 1) * (t - 1) ** 3 + c1 * (t - 1) ** 2;
    };
    if (!lite) rise(0.02);
    const ll = (p: LatLng) => [p[1], p[0]];
    (map.getSource("w-wa-path") as GeoJSONSource).setData({
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates: path.map(ll) },
    });

    // the whole walk framed: where the camera starts and ends
    let [w, so, e, n] = [180, 90, -180, -90];
    for (const [la, lo] of path) {
      w = Math.min(w, lo);
      e = Math.max(e, lo);
      so = Math.min(so, la);
      n = Math.max(n, la);
    }
    // and the halte / footbridge around it
    const padDeg = 0.00045;
    w -= padDeg;
    e += padDeg;
    so -= padDeg;
    n += padDeg;
    const h = map.getContainer().clientHeight;
    const pad = {
      top: 130,
      bottom: Math.min(h * 0.45, 200),
      left: 50,
      right: 50,
    };
    const walkBearing = bearing(start, end);
    const fit = map.cameraForBounds(
      [
        [w, so],
        [e, n],
      ],
      { padding: pad, bearing: walkBearing, maxZoom: 18.4 },
    );

    // timeline: every metre takes the same time, and the dot stops a beat
    // at each step (the exit, the gates, the escalator …)
    const cum = [0];
    for (let i = 1; i < path.length; i++)
      cum.push(cum[i - 1] + metres(path[i - 1], path[i]));
    const total = cum[cum.length - 1] || 1;
    const msPerM = Math.max(22, Math.min(90, 6500 / total));
    const DWELL = 750;
    const dwellAt = new Set(steps.filter((st) => st.n > 0).map((st) => st.v));
    // a climb takes its time even where the ground distance is short
    const segMs = (i: number) =>
      Math.max(
        (cum[i] - cum[i - 1]) * msPerM,
        Math.abs(zs[i] - zs[i - 1]) * 150,
      );
    const tv = [0];
    for (let i = 1; i < path.length; i++)
      tv.push(tv[i - 1] + segMs(i) + (dwellAt.has(i) ? DWELL : 0));
    const walkDur = tv[tv.length - 1] + (dwellAt.has(0) ? DWELL : 0);
    const posAt = (
      ms: number,
    ): { p: LatLng; z: number; i: number; b: number } => {
      let i = 1;
      while (i < tv.length - 1 && tv[i] < ms) i++;
      const a = path[i - 1];
      const bb = path[i];
      const move = segMs(i);
      const k = Math.max(0, Math.min(1, (ms - tv[i - 1]) / (move || 1)));
      const kk = ease(k);
      return {
        p: [a[0] + (bb[0] - a[0]) * kk, a[1] + (bb[1] - a[1]) * kk],
        z: zs[i - 1] + (zs[i] - zs[i - 1]) * kk,
        i,
        b: metres(a, bb) > 0.5 ? bearing(a, bb) : bCurRef.v,
      };
    };

    // ── the 3D ribbon: a 1.6 m walkway at its height, slopes in 6 steps
    const square = (c: LatLng, half: number): number[][] => {
      const dLa = half / 110_540;
      const dLo = half / (111_320 * Math.cos(c[0] * R));
      return [
        [c[1] - dLo, c[0] - dLa],
        [c[1] + dLo, c[0] - dLa],
        [c[1] + dLo, c[0] + dLa],
        [c[1] - dLo, c[0] + dLa],
        [c[1] - dLo, c[0] - dLa],
      ];
    };
    const strip = (a: LatLng, b: LatLng, half: number): number[][] => {
      const kx = 111_320 * Math.cos(a[0] * R);
      const dx = (b[1] - a[1]) * kx;
      const dy = (b[0] - a[0]) * 110_540;
      const l = Math.hypot(dx, dy) || 1;
      const ox = (-dy / l) * half;
      const oy = (dx / l) * half;
      const q = (p: LatLng, sx: number, sy: number) => [
        p[1] + sx / kx,
        p[0] + sy / 110_540,
      ];
      return [
        q(a, ox, oy),
        q(b, ox, oy),
        q(b, -ox, -oy),
        q(a, -ox, -oy),
        q(a, ox, oy),
      ];
    };
    // pieces with the time they're walked by
    const pieces: { ring: number[][]; z: number; t: number }[] = [];
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1];
      const b = path[i];
      const flat = metres(a, b) > 0.5;
      const n = Math.abs(zs[i] - zs[i - 1]) > 0.3 ? 6 : 1;
      for (let j = 0; j < n; j++) {
        const f0 = j / n;
        const f1 = (j + 1) / n;
        const pa: LatLng = [
          a[0] + (b[0] - a[0]) * f0,
          a[1] + (b[1] - a[1]) * f0,
        ];
        const pb: LatLng = [
          a[0] + (b[0] - a[0]) * f1,
          a[1] + (b[1] - a[1]) * f1,
        ];
        const z = zs[i - 1] + (zs[i] - zs[i - 1]) * f1;
        pieces.push({
          ring: flat ? strip(pa, pb, 0.8) : square(pa, 0.9),
          z,
          t: tv[i - 1] + segMs(i) * f1,
        });
      }
    }
    // JakLingko / feeder poles at either end of the walk, big enough to
    // spot: the pole, its sign in the line's colour, the waiting spot
    const rideLeg = open ? open.it.legs[open.ri] : null;
    const nextRide = open
      ? open.it.legs.slice(open.ri + 1).find((g) => g.kind === "ride")
      : undefined;
    const poles: { p: LatLng; color: string; line: string }[] = [];
    if (rideLeg?.trip && open?.dir === "out" && rideLeg.trip.alightKind === 1)
      poles.push({
        p: start,
        color: rideLeg.route?.color || "#0ea5e9",
        line: rideLeg.route?.short ?? "",
      });
    const boardLeg = open?.dir === "in" ? rideLeg : nextRide;
    if (boardLeg?.trip && boardLeg.trip.boardKind === 1)
      poles.push({
        p: end,
        color: boardLeg.route?.color || "#0ea5e9",
        line: boardLeg.route?.short ?? "",
      });
    const poleFeatures = poles.flatMap((pl) => {
      const f = (ring: number[][], c: string, b: number, h: number) => ({
        type: "Feature" as const,
        properties: { c, b, h },
        geometry: { type: "Polygon" as const, coordinates: [ring] },
      });
      const off: LatLng = [
        pl.p[0],
        pl.p[1] + 1.2 / (111_320 * Math.cos(pl.p[0] * R)),
      ];
      return [
        f(square(pl.p, 1.8), pl.color, 0, 0.12),
        f(square(off, 0.28), "#334155", 0, 5),
        f(square(off, 0.9), pl.color, 3.9, 5.3),
      ];
    });
    const ribbon = (ms: number, p: LatLng, z: number) => ({
      type: "FeatureCollection" as const,
      features: [
        ...poleFeatures,
        ...pieces.map((pc) => ({
          type: "Feature" as const,
          properties: {
            c: pc.t <= ms ? color : "#ffffff",
            b: Math.max(0, pc.z - 0.25),
            h: pc.z + 0.15,
          },
          geometry: { type: "Polygon" as const, coordinates: [pc.ring] },
        })),
        // you: body, then head
        {
          type: "Feature" as const,
          properties: { c: "#facc15", b: z + 0.15, h: z + 1.6 },
          geometry: {
            type: "Polygon" as const,
            coordinates: [square(p, 0.45)],
          },
        },
        {
          type: "Feature" as const,
          properties: { c: "#0f172a", b: z + 1.6, h: z + 2.05 },
          geometry: { type: "Polygon" as const, coordinates: [square(p, 0.3)] },
        },
      ],
    });
    const bCurRef = { v: walkBearing };

    const endPole = poles.find((pl) => pl.p === end);
    const label = endPole
      ? `${L(lang, "Tiang", "Pole")} ${endPole.line}${plan.next ? ` → ${plan.next.headsign}` : ""}`
      : plan.next
        ? `${plan.next.line} → ${plan.next.headsign}`
        : plan.endName || L(lang, "Keluar", "Exit");
    // in 3D the flat line is only its shadow on the street
    for (const [id, o] of [
      ["w-wa-all", d3 ? 0.3 : 0.85],
      ["w-wa-trail", d3 ? 0.35 : 1],
      ["w-wa-glow", d3 ? 0.12 : 0.28],
    ] as const)
      if (map.getLayer(id)) map.setPaintProperty(id, "line-opacity", o);
    const startPole = poles.find((pl) => pl.p === start);
    const startLabel =
      open?.dir === "out"
        ? startPole
          ? L(
              lang,
              `Turun di tiang ${startPole.line}`,
              `Get off at the ${startPole.line} pole`,
            )
          : L(lang, "Turun di sini", "Get off here")
        : undefined;
    const STEP_COLOR: Record<string, string> = {
      entrance: "#16a34a",
      gate: "#7c3aed",
      link: "#f59e0b",
      platform: color,
      street: "#0f172a",
    };
    let shownStep = -1;
    const draw = (ms: number, pulse: number) => {
      const { p, i, z } = posAt(Math.min(ms, walkDur));
      if (d3)
        (map.getSource("w-wa-3d") as GeoJSONSource | undefined)?.setData(
          ribbon(ms, p, z),
        );
      else if (poleFeatures.length && ms === 0)
        (map.getSource("w-wa-3d") as GeoJSONSource | undefined)?.setData({
          type: "FeatureCollection",
          features: poleFeatures,
        });
      const cur = [...steps].reverse().find((st) => tv[st.v] <= ms + 1);
      const curN = cur?.n ?? -1;
      if (curN !== shownStep) {
        shownStep = curN;
        setStepNow(curN);
      }
      (map.getSource("w-wa-trail") as GeoJSONSource | undefined)?.setData({
        type: "Feature",
        properties: {},
        geometry: {
          type: "LineString",
          coordinates: [...path.slice(0, i), p].map(ll),
        },
      });
      (map.getSource("w-wa-pts") as GeoJSONSource | undefined)?.setData({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: {
              k: "end",
              t: label,
              r: 9 + pulse * 10,
              o: 0.45 * (1 - pulse) + 0.2,
            },
            geometry: { type: "Point", coordinates: ll(end) },
          },
          ...(startLabel
            ? [
                {
                  type: "Feature" as const,
                  properties: { k: "start", t: startLabel },
                  geometry: { type: "Point" as const, coordinates: ll(start) },
                },
              ]
            : []),
          // the steps: a pin each, the one you're at bigger and labelled
          ...steps
            .filter((st) => st.n > 0 && st.k !== "platform")
            .map((st) => ({
              type: "Feature" as const,
              properties: {
                k: "step",
                c: STEP_COLOR[st.k] ?? color,
                r: st.n === curN ? 9 + pulse * 3 : 5,
                ...(st.n === curN ? { cur: 1 } : {}),
                ...(st.n === curN || ms >= walkDur ? { t: st.text } : {}),
              },
              geometry: {
                type: "Point" as const,
                coordinates: ll(path[st.v]),
              },
            })),
          {
            type: "Feature",
            properties: d3 ? { k: "you", d3: 1 } : { k: "you" },
            geometry: { type: "Point", coordinates: ll(p) },
          },
        ],
      });
    };
    draw(0, 0);

    // ── the camera ─────────────────────────────────────────────────────────
    // 1 pull back to see the whole thing · 2 swoop down to the door ·
    // 3 ride along with the dot, turning with the walk and breathing out a
    // little on the long bits · 4 rise back out to the whole walk, pins and
    // all · then the dot keeps walking it on its own
    let userCam = false;
    const onUser = (ev: { originalEvent?: unknown }) => {
      if (ev.originalEvent) userCam = true;
    };
    map.on("dragstart", onUser);
    map.on("zoomstart", onUser);
    map.on("rotatestart", onUser);
    map.on("pitchstart", onUser);
    const CLOSE = Math.min(19.1, (fit?.zoom ?? 18) + 1.1);
    const T_OVER = lite ? 0 : 1100;
    const T_DIVE = lite ? 0 : 1300;
    const T_WALK = T_OVER + T_DIVE;
    const T_OUT = 1500;
    if (fit) {
      if (lite) map.jumpTo({ ...fit, pitch: 40 });
      else {
        map.flyTo({
          ...fit,
          zoom: (fit.zoom ?? 17) - 1.1,
          pitch: 38,
          duration: T_OVER,
          curve: 1.3,
          essential: true,
        });
      }
    }
    let bCur = walkBearing;
    let risen = false;
    let lastPulse = 0;
    let orbitFrom = 0;
    let orbitAt = 0;
    let raf = 0;
    let t0 = 0;
    let lastDraw = 0;
    let phase = lite ? 4 : 1;
    const frameMs = 1000 / (lite ? 20 : 60);
    const loopDur = walkDur + 900;
    const tick = (now: number) => {
      if (!t0) t0 = now;
      const el = now - t0;
      if (!lite) {
        const r = Math.min(1, Math.max(0, (el - T_OVER * 0.6) / 1000));
        if (r > 0 && r < 1) rise(Math.max(0.02, outBack(r)));
        else if (r >= 1 && !risen) {
          risen = true;
          rise(1);
        }
        if (map.getLayer("w-jpo") && now - lastPulse > 50) {
          lastPulse = now;
          map.setPaintProperty(
            "w-jpo",
            "line-opacity",
            0.65 + 0.35 * Math.sin(el / 260),
          );
        }
      }
      if (!userCam && !lite) {
        if (phase === 1 && el >= T_OVER) {
          phase = 2;
          map.flyTo({
            center: ll(start) as [number, number],
            zoom: CLOSE,
            pitch: 66,
            bearing: posAt(0).b,
            duration: T_DIVE,
            curve: 1.6,
            essential: true,
          });
          bCur = posAt(0).b;
        } else if (phase === 2 && el >= T_WALK) phase = 3;
        if (phase === 4 && orbitAt && el > orbitAt)
          map.jumpTo({ bearing: orbitFrom + ((el - orbitAt) / 1000) * 5 });
        if (phase === 3) {
          const ms = el - T_WALK;
          if (ms >= walkDur + 350) {
            phase = 4;
            // stay low and close: a slow turn around the halte so its
            // platforms, doors and footbridge read in 3D
            const mid = posAt(walkDur / 2).p;
            orbitFrom = bCur + 30;
            map.easeTo({
              center: ll(mid) as [number, number],
              zoom: Math.min(18.7, CLOSE - 0.35),
              pitch: 62,
              bearing: orbitFrom,
              duration: T_OUT,
              easing: ease,
              essential: true,
            });
            orbitAt = el + T_OUT;
          } else {
            const { p, b } = posAt(Math.min(ms, walkDur));
            let d = ((b - bCur + 540) % 360) - 180;
            if (Math.abs(d) > 120) d = 0; // a U-turn: don't spin
            bCur += d * 0.06;
            bCurRef.v = bCur;
            const f = Math.min(1, ms / walkDur);
            map.jumpTo({
              center: ll(p) as [number, number],
              bearing: bCur,
              pitch: 66 - Math.sin(f * Math.PI) * 8,
              zoom: CLOSE - Math.sin(f * Math.PI) * Math.min(1.2, total / 250),
            });
          }
        }
      }
      if (now - lastDraw >= frameMs - 1) {
        lastDraw = now;
        // the dot: during the ride-along it walks with the camera; before
        // it waits at the door; afterwards it loops
        let ms: number;
        if (phase <= 2 && !userCam) ms = 0;
        else if (phase === 3 && !userCam) ms = el - T_WALK;
        else {
          const after = Math.max(
            0,
            el - T_WALK - walkDur - 350 - (lite ? 0 : T_OUT),
          );
          ms = lite || userCam ? el % loopDur : after % loopDur;
        }
        draw(Math.min(ms, walkDur), (el % 1200) / 1200);
      }
      // stop after a few loops: the map stays as it is
      if (el < T_WALK + walkDur + T_OUT + loopDur * 2.5)
        raf = requestAnimationFrame(tick);
      else draw(walkDur, 0);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      map.off("dragstart", onUser);
      map.off("zoomstart", onUser);
      map.off("rotatestart", onUser);
      map.off("pitchstart", onUser);
      clear(map);
      rise(1);
      if (map.getLayer("w-jpo")) {
        map.setPaintProperty("w-jpo", "line-width", jpoWas);
        map.setPaintProperty("w-jpo", "line-opacity", 0.9);
      }
      if (map.getLayer("w-indoor-label"))
        map.setPaintProperty("w-indoor-label", "text-opacity", 1);
      FADE.forEach(([id, prop], k) => {
        if (map.getLayer(id)) map.setPaintProperty(id, prop, was[k] ?? 1);
      });
      setStepNow(-1);
      document.documentElement.classList.remove("w-walking");
      map.easeTo({ ...back, duration: lite ? 0 : 900 });
    };
  }, [map, plan, sp, ctx, lite, lang, open]);

  // one line at the bottom, right above the sheet: where you're going next
  const vert = ctx ? verticalWay(ctx, lang) : null;
  const on = !!(open && plan && plan.path.length >= 2);
  const cur = sp && stepNow >= 0 ? sp.steps[stepNow] : null;
  return (
    <AnimatePresence>
      {on && plan && (
        <motion.div
          key={`${open?.ri}-${open?.dir}`}
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 12 }}
          transition={{ duration: 0.2 }}
          className="absolute inset-x-3 z-[660] mx-auto flex max-w-[440px] items-center gap-2.5 rounded-2xl bg-slate-900/90 px-3 py-2.5 text-white shadow-lg backdrop-blur"
          style={{ bottom: Math.max(24, sheetPx + 12) }}
        >
          {plan.next ? (
            <span
              className="shrink-0 rounded-md px-1.5 py-0.5 text-sm font-bold"
              style={{ background: plan.next.color }}
            >
              {plan.next.line}
            </span>
          ) : null}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">
              {plan.next
                ? `→ ${plan.next.headsign}`
                : `${L(lang, "Keluar ke", "Out to")} ${plan.endName}`}
            </p>
            <AnimatePresence mode="popLayout" initial={false}>
              {cur && (
                <motion.p
                  key={stepNow}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.18 }}
                  className="truncate text-xs font-semibold text-yellow-300"
                >
                  {cur.text}
                  {cur.detail ? ` · ${cur.detail}` : ""}
                </motion.p>
              )}
            </AnimatePresence>
            <p className="truncate text-xs text-white/70">
              {plan.minutes} {L(lang, "mnt jalan", "min walk")}
              {plan.next?.line && plan.endName ? ` · ${plan.endName}` : ""}
              {vert ? ` · ${vert}` : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={closeGuide}
            aria-label={L(lang, "Tutup", "Close")}
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-white/15"
          >
            <X className="size-4" />
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
