// The halte model (core/halte-scene) as map layers: the halte or station as
// fill-extrusions at the real stop, turned to the real road, and the real
// footbridge from OpenStreetMap. Only on capable devices (not light mode),
// only from street zoom, only for the stops of the trip on screen.

import type { Map as GLMap } from "maplibre-gl";
import { StopsInfo } from "@/lib/core/facilities";
import { type Box, halteScene, toLatLng } from "@/lib/core/halte-scene";
import {
  type IndoorFile,
  type IndoorPart,
  indoorModel,
} from "@/lib/core/indoor";
import type { NetworkFile } from "@/lib/core/network";
import type { Itinerary } from "@/lib/core/router";
import { guideCtx } from "../HalteGuide";
import { EMPTY, type FC, geo, layer } from "./layers";

const PART_COLOR: Record<string, string> = {
  platform: "#94a3b8",
  glass: "#7dd3fc",
  roof: "#0369a1",
  deck: "#64748b",
  ramp: "#94a3b8",
  canopy: "#38bdf8",
  station: "#cbd5e1",
  track: "#78716c",
  pole: "#0f172a",
  sign: "#0ea5e9",
};
// the parts worth extruding on a real map (roads and the bus are already
// there or would mislead)
const ON_MAP = new Set([
  "platform",
  "glass",
  "roof",
  "station",
  "canopy",
  "pole",
  "sign",
]);

export function halteFC(
  it: Itinerary | null,
  info: StopsInfo | null,
): {
  boxes: FC;
  jpo: FC;
  ids: Set<string>;
} {
  if (!it) return { boxes: EMPTY, jpo: EMPTY, ids: new Set() };
  const boxes: GeoJSON.Feature[] = [];
  const jpo: GeoJSON.Feature[] = [];
  const done = new Set<string>();
  it.legs.forEach((g, ri) => {
    if (g.kind !== "ride" || !g.trip?.boardId) return;
    for (const dir of ["in", "out"] as const) {
      const c = guideCtx(it, ri, dir, info);
      if (!c || done.has(c.stopId)) continue;
      done.add(c.stopId);
      const o = dir === "in" ? g.from : g.to;
      const sc = halteScene({
        kind: c.kind,
        dir,
        side: c.side,
        access: "level",
        covered: c.access.covered,
        lift: false,
        shelter: c.f?.s === 2,
        ahead: c.ahead,
      });
      // a roadside stop is just its pole (and roof), right at the stop
      const parts = c.kind === 1 ? poleBoxes(c.f?.s === 2) : sc.boxes;
      for (const b of parts) {
        if (!ON_MAP.has(b.part)) continue;
        const f = boxFeature(o, c.theta, b, c.color);
        (f.properties as Record<string, unknown>).sid = c.stopId;
        boxes.push(f);
      }
      if (c.f?.j)
        for (const line of StopsInfo.jpoLines(c.f.j))
          jpo.push({
            type: "Feature",
            properties: { covered: c.f.j.c },
            geometry: {
              type: "LineString",
              coordinates: line.map(([la, lo]) => [lo, la]),
            },
          });
    }
  });
  return {
    boxes: { type: "FeatureCollection", features: boxes },
    jpo: { type: "FeatureCollection", features: jpo },
    ids: done,
  };
}

// ── every halte and station in view ─────────────────────────────────────────

const R = Math.PI / 180;
const bearingCache = new WeakMap<NetworkFile, Float32Array>();

/** the line's direction at each stop (towards the next stop), from patterns */
function stopBearings(file: NetworkFile): Float32Array {
  let b = bearingCache.get(file);
  if (b) return b;
  const S = file.stops;
  b = new Float32Array(S.lat.length).fill(Number.NaN);
  for (const p of file.patterns)
    for (let k = 0; k + 1 < p.stops.length; k++) {
      const i = p.stops[k];
      if (!Number.isNaN(b[i])) continue;
      const j = p.stops[k + 1];
      const y = (S.lng[j] - S.lng[i]) * Math.cos(S.lat[i] * R);
      b[i] = (Math.atan2(y, S.lat[j] - S.lat[i]) / R + 360) % 360;
    }
  bearingCache.set(file, b);
  return b;
}

/**
 * Schematic halte / station models for every BRT halte and rail station in
 * the box (the trip's own are drawn by halteFC), plus their real
 * footbridges. Platforms of one halte within 25 m are drawn once.
 */
export function stopsFC(
  file: NetworkFile | null,
  info: StopsInfo | null,
  box: [number, number, number, number],
  skip: Set<string>,
  max = 60,
  poles = false,
): { boxes: GeoJSON.Feature[]; jpo: GeoJSON.Feature[] } {
  const boxes: GeoJSON.Feature[] = [];
  const jpo: GeoJSON.Feature[] = [];
  if (!file) return { boxes, jpo };
  const S = file.stops;
  const br = stopBearings(file);
  const [w, s, e, n] = box;
  const placed: [number, number][] = [];
  const doneJpo = new Set<string>();
  for (let i = 0; i < S.lat.length && placed.length < max; i++) {
    const kind = S.kind[i];
    if (kind === 1 && !poles) continue;
    const lat = S.lat[i];
    const lng = S.lng[i];
    if (lat < s || lat > n || lng < w || lng > e) continue;
    if (skip.has(S.id[i]) || Number.isNaN(br[i])) continue;
    if (
      placed.some(
        ([a, b]) => Math.hypot((a - lat) * 110_540, (b - lng) * 110_000) < 25,
      )
    )
      continue;
    placed.push([lat, lng]);
    const o = { lat, lng };
    const f = info?.get(S.id[i]);
    if (kind === 1) {
      for (const b of poleBoxes(f?.s === 2))
        boxes.push(boxFeature(o, br[i], b));
      continue;
    }
    const sc = halteScene({
      kind,
      dir: "in",
      side: 1,
      access: "level",
      covered: true,
      lift: false,
      shelter: true,
      ahead: -1,
    });
    for (const b of sc.boxes) {
      if (!ON_MAP.has(b.part)) continue;
      boxes.push(boxFeature(o, br[i], b));
    }
    if (f?.j) {
      const key = f.j.p[0];
      if (doneJpo.has(key)) continue;
      doneJpo.add(key);
      for (const line of StopsInfo.jpoLines(f.j))
        jpo.push({
          type: "Feature",
          properties: { covered: f.j.c },
          geometry: {
            type: "LineString",
            coordinates: line.map(([la, lo]) => [lo, la]),
          },
        });
    }
  }
  return { boxes, jpo };
}

/**
 * A roadside stop (JakLingko / Mikrotrans / feeder): the pole exactly at the
 * stop, a sign in the line's colour on top, and the roof if OSM says there
 * is a shelter (x along the road, y towards the kerb side).
 */
function poleBoxes(sheltered: boolean): Box[] {
  const out: Box[] = [
    { x0: -0.35, x1: 0.35, y0: -0.35, y1: 0.35, z0: 0, z1: 3.4, part: "pole" },
    {
      x0: -1.1,
      x1: 1.1,
      y0: -0.2,
      y1: 0.2,
      z0: 2.6,
      z1: 3.8,
      part: "sign" as Box["part"],
    },
  ];
  if (sheltered)
    out.push(
      { x0: -2.5, x1: 2.5, y0: -2.6, y1: -0.6, z0: 2.5, z1: 2.7, part: "roof" },
      { x0: -2.5, x1: 2.5, y0: -2.6, y1: -2.45, z0: 0, z1: 2.5, part: "glass" },
    );
  return out;
}

function boxFeature(
  o: { lat: number; lng: number },
  theta: number,
  b: Box,
  color?: string,
): GeoJSON.Feature {
  const ring = [
    toLatLng(o, theta, b.x0, b.y0),
    toLatLng(o, theta, b.x1, b.y0),
    toLatLng(o, theta, b.x1, b.y1),
    toLatLng(o, theta, b.x0, b.y1),
    toLatLng(o, theta, b.x0, b.y0),
  ];
  return {
    type: "Feature",
    properties: {
      c:
        (b.part === ("sign" as Box["part"]) && color) ||
        PART_COLOR[b.part] ||
        "#94a3b8",
      b: b.z0,
      h: b.z1,
    },
    geometry: { type: "Polygon", coordinates: [ring] },
  };
}

export function showHalte3d(
  map: GLMap,
  data: { boxes: FC; jpo: FC },
  before?: string,
) {
  geo(map, "w-halte3d", data.boxes);
  geo(map, "w-jpo", data.jpo);
  if (!map.getLayer("w-jpo"))
    layer(
      map,
      {
        id: "w-jpo",
        type: "line",
        source: "w-jpo",
        minzoom: 15,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": [
            "case",
            ["==", ["get", "covered"], 1],
            "#0284c7",
            "#f59e0b",
          ],
          "line-width": ["interpolate", ["linear"], ["zoom"], 15, 2, 19, 9],
          "line-opacity": 0.9,
        },
      },
      before,
    );
  if (!map.getLayer("w-halte3d"))
    layer(
      map,
      {
        id: "w-halte3d",
        type: "fill-extrusion",
        source: "w-halte3d",
        minzoom: 15.5,
        paint: {
          "fill-extrusion-color": ["get", "c"],
          "fill-extrusion-base": ["get", "b"],
          "fill-extrusion-height": ["get", "h"],
          "fill-extrusion-opacity": 0.85,
        },
      },
      before,
    );
}

/** stops around you, coloured by kind, for the Nearby card */
export function showAround(
  map: GLMap,
  stops: { lat: number; lng: number; kind: number; name: string }[] | null,
) {
  const COLORS = ["#d71920", "#0aa14b", "#e30a16", "#0b5fa5", "#b3197a"];
  geo(map, "w-around", {
    type: "FeatureCollection",
    features: (stops ?? []).map((s) => ({
      type: "Feature",
      properties: {
        c: COLORS[s.kind] ?? "#64748b",
        n: s.name,
        r: s.kind === 1 ? 4 : 6,
      },
      geometry: { type: "Point", coordinates: [s.lng, s.lat] },
    })),
  });
  if (!map.getLayer("w-around"))
    layer(map, {
      id: "w-around",
      type: "circle",
      source: "w-around",
      minzoom: 13,
      paint: {
        "circle-color": ["get", "c"],
        "circle-radius": ["get", "r"],
        "circle-stroke-color": "#fff",
        "circle-stroke-width": 2,
      },
    });
}

// ── interiors (core/indoor): real shells, generated insides ─────────────────

const INDOOR_COLOR: Record<IndoorPart, string> = {
  shell: "#38bdf8",
  concourse: "#c7d2fe",
  platform: "#e2e8f0",
  gate: "#7c3aed",
  escalator: "#f59e0b",
  stairs: "#fbbf24",
  lift: "#2563eb",
  entrance: "#16a34a",
  track: "#64748b",
  rail: "#cbd5e1",
  edge: "#facc15",
  bench: "#b45309",
  pillar: "#e2e8f0",
  train: "#dc2626",
  psd: "#7dd3fc",
  machine: "#0284c7",
  counter: "#0f766e",
  room: "#ddd6fe",
};
const TRAIN_COLOR: Record<number, string> = {
  2: "#dc2626",
  3: "#1d4ed8",
  4: "#e11d48",
};

/** the station you're looking inside, and which floor */
export interface InsideView {
  site: number;
  floor: "all" | "conc" | "plat";
}

/** the interiors of the sites in the box (max `max`, nearest the centre) */
export function indoorFC(
  file: IndoorFile | null,
  box: [number, number, number, number],
  max = 12,
  inside: InsideView | null = null,
): {
  solid: GeoJSON.Feature[];
  shell: GeoJSON.Feature[];
  labels: GeoJSON.Feature[];
  stops: Set<string>;
} {
  const solid: GeoJSON.Feature[] = [];
  const shell: GeoJSON.Feature[] = [];
  const labels: GeoJSON.Feature[] = [];
  const stops = new Set<string>();
  if (!file) return { solid, shell, labels, stops };
  const [w, s, e, n] = box;
  const cx = (w + e) / 2;
  const cy = (s + n) / 2;
  const inView = file.sites
    .map((site, i) => ({ site, i }))
    .filter(
      ({ site }) =>
        site.c[0] >= s && site.c[0] <= n && site.c[1] >= w && site.c[1] <= e,
    )
    .sort(
      (a, b) =>
        (a.site.c[0] - cy) ** 2 +
        (a.site.c[1] - cx) ** 2 -
        ((b.site.c[0] - cy) ** 2 + (b.site.c[1] - cx) ** 2),
    )
    .slice(0, max);
  if (
    inside &&
    !inView.some((v) => v.i === inside.site) &&
    file.sites[inside.site]
  )
    inView.unshift({ site: file.sites[inside.site], i: inside.site });
  for (const { site, i } of inView) {
    const m = indoorModel(file, i);
    const here = inside?.site === i;
    for (const id of site.s) stops.add(id);
    for (const b of m.boxes) {
      // details only inside; inside, the walls open and one floor can be
      // shown on its own
      if (b.detail && !here) continue;
      if (here && b.part === "shell") continue;
      if (here && inside.floor !== "all" && b.lv && b.lv !== inside.floor)
        continue;
      const f: GeoJSON.Feature = {
        type: "Feature",
        properties: {
          c:
            b.part === "train"
              ? (TRAIN_COLOR[site.k] ?? "#0ea5e9")
              : INDOOR_COLOR[b.part],
          b: b.z0,
          h: b.z1,
        },
        geometry: {
          type: "Polygon",
          coordinates: [b.ring.map(([la, lo]) => [lo, la])],
        },
      };
      (b.part === "shell" ? shell : solid).push(f);
    }
    for (const l of m.labels) {
      if (l.kind === "room" && !here) continue;
      // one floor shown: only its labels
      if (here && inside.floor !== "all") {
        const concLabel =
          l.kind === "room" ||
          l.kind === "gate" ||
          (l.kind === "level" && /Concourse|B1/.test(l.text));
        if (concLabel !== (inside.floor === "conc") && l.kind !== "entrance")
          continue;
      }
      labels.push({
        type: "Feature",
        properties: { t: l.text, k: l.kind },
        geometry: { type: "Point", coordinates: [l.at[1], l.at[0]] },
      });
    }
  }
  return { solid, shell, labels, stops };
}

export function showIndoor(map: GLMap, shell: FC, labels: FC, before?: string) {
  geo(map, "w-indoor-shell", shell);
  geo(map, "w-indoor-label", labels);
  if (!map.getLayer("w-indoor-shell"))
    layer(
      map,
      {
        id: "w-indoor-shell",
        type: "fill-extrusion",
        source: "w-indoor-shell",
        minzoom: 15.5,
        paint: {
          "fill-extrusion-color": ["get", "c"],
          "fill-extrusion-base": ["get", "b"],
          "fill-extrusion-height": ["get", "h"],
          // see-through: the inside shows
          "fill-extrusion-opacity": 0.16,
        },
      },
      before,
    );
  if (!map.getLayer("w-indoor-label")) {
    const font = map
      .getStyle()
      .layers.find((l) => l.type === "symbol" && l.layout?.["text-font"]) as
      | { layout: { "text-font": string[] } }
      | undefined;
    if (font)
      layer(map, {
        id: "w-indoor-label",
        type: "symbol",
        source: "w-indoor-label",
        minzoom: 16.5,
        layout: {
          "text-field": ["get", "t"],
          "text-font": font.layout["text-font"],
          // exits read first; floors, gates and rooms are small print
          "text-size": [
            "match",
            ["get", "k"],
            "entrance",
            12,
            "room",
            11.5,
            "level",
            10,
            9.5,
          ],
          "text-allow-overlap": true,
        },
        paint: {
          "text-color": [
            "match",
            ["get", "k"],
            "entrance",
            "#ffffff",
            "room",
            "#ffffff",
            "gate",
            "#5b21b6",
            "#475569",
          ],
          // the things people look for, as coloured badges
          "text-halo-color": [
            "case",
            ["==", ["get", "k"], "entrance"],
            "#16a34a",
            ["==", ["get", "k"], "room"],
            [
              "match",
              ["get", "t"],
              "Toilet",
              "#2563eb",
              "Mushola",
              "#059669",
              "Lift",
              "#1d4ed8",
              "Kiosk",
              "#b45309",
              "#0284c7",
            ],
            "#ffffff",
          ],
          "text-halo-width": 2,
        },
      });
  }
}
