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
import { useEffect, useMemo, useRef } from "react";
import type { LatLng } from "@/lib/core/polyline";
import type { Lang } from "@/lib/i18n";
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
  for (const id of ["w-wa-path", "w-wa-trail", "w-wa-pts"]) geo(map, id, EMPTY);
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
    id: "w-wa-dot",
    type: "circle",
    source: "w-wa-pts",
    filter: ["==", ["get", "k"], "you"],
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
        "text-size": 14,
        "text-offset": [0, -1.6],
        "text-anchor": "bottom",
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
  for (const id of ["w-wa-path", "w-wa-trail", "w-wa-pts"])
    if (map.getSource(id)) geo(map, id, EMPTY);
}

/**
 * During a trip the walk plays on its own: about a minute before you get
 * off (and until you've walked off), and when you reach your first stop.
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
      if (t >= g.t1 - 60_000 && t <= g.t1 + 120_000) want = { ri, dir: "out" };
      const first = !it.legs.slice(0, ri).some((x) => x.kind === "ride");
      const before = it.legs[ri - 1];
      if (first && before && t >= before.t0 - 60_000 && t < g.t0)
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
  const sheetPx = useApp((s) => s.sheetPx);
  const result = useApp((s) => s.result);
  const plan = useMemo(
    () => (open ? walkPlan(open.it, open.ri, open.dir, info) : null),
    [open, info],
  );
  const ctx = useMemo(
    () => (open ? guideCtx(open.it, open.ri, open.dir, info) : null),
    [open, info],
  );

  useEffect(() => {
    if (result === null) closeGuide();
  }, [result]);

  useEffect(() => {
    if (!map || !plan || plan.path.length < 2) return;
    const path = plan.path;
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
    const ll = (p: LatLng) => [p[1], p[0]];
    (map.getSource("w-wa-path") as GeoJSONSource).setData({
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates: path.map(ll) },
    });

    // camera: once, framing the whole walk, walking "up" the screen
    let [w, s, e, n] = [180, 90, -180, -90];
    for (const [la, lo] of path) {
      w = Math.min(w, lo);
      e = Math.max(e, lo);
      s = Math.min(s, la);
      n = Math.max(n, la);
    }
    const h = map.getContainer().clientHeight;
    const cam = map.cameraForBounds(
      [
        [w, s],
        [e, n],
      ],
      {
        padding: {
          top: 130,
          // the sheet folds down as this opens: frame for where it ends up
          bottom: Math.min(h * 0.45, 200),
          left: 50,
          right: 50,
        },
        bearing: bearing(start, end),
        maxZoom: 18.6,
      },
    );
    const pitch = lite ? 40 : 60;
    if (cam) {
      if (lite) map.jumpTo({ ...cam, pitch });
      else
        map.flyTo({
          ...cam,
          pitch,
          duration: 1100,
          curve: 1.2,
          essential: true,
        });
    }

    // the walk
    const cum = [0];
    for (let i = 1; i < path.length; i++)
      cum.push(cum[i - 1] + metres(path[i - 1], path[i]));
    const total = cum[cum.length - 1] || 1;
    const dur = Math.max(2200, Math.min(5500, total * 14));
    const pause = 700;
    const loops = 3;
    const label = plan.next
      ? `${plan.next.line} → ${plan.next.headsign}`
      : plan.endName || L(lang, "Keluar", "Exit");
    const startLabel =
      open?.dir === "out"
        ? L(lang, "Turun di sini", "Get off here")
        : undefined;
    const at = (d: number): { p: LatLng; i: number } => {
      let i = 1;
      while (i < cum.length - 1 && cum[i] < d) i++;
      const k = (d - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
      const a = path[i - 1];
      const b = path[i];
      return { p: [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k], i };
    };
    const draw = (t: number, pulse: number) => {
      const { p, i } = at(ease(Math.min(1, t)) * total);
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
          {
            type: "Feature",
            properties: { k: "you" },
            geometry: { type: "Point", coordinates: ll(p) },
          },
        ],
      });
    };
    draw(0, 0);
    let raf = 0;
    let t0 = 0;
    let lastDraw = 0;
    const step = 1000 / (lite ? 20 : 60);
    const tick = (now: number) => {
      if (!t0) t0 = now;
      const el = now - t0;
      const loop = Math.floor(el / (dur + pause));
      const done = loop >= loops;
      if (now - lastDraw >= step - 1) {
        lastDraw = now;
        const t = done ? 1 : (el % (dur + pause)) / dur;
        draw(t, done ? 0 : (el % 1200) / 1200);
      }
      if (!done) raf = requestAnimationFrame(tick);
    };
    // start walking once the camera has landed
    const go = setTimeout(
      () => {
        raf = requestAnimationFrame(tick);
      },
      lite ? 0 : 1000,
    );
    return () => {
      clearTimeout(go);
      cancelAnimationFrame(raf);
      clear(map);
      document.documentElement.classList.remove("w-walking");
      map.easeTo({ ...back, duration: lite ? 0 : 800 });
    };
  }, [map, plan, ctx, lite, lang, open?.dir]);

  // one line at the bottom, right above the sheet: where you're going next
  const vert = ctx ? verticalWay(ctx, lang) : null;
  const on = !!(open && plan && plan.path.length >= 2);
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
