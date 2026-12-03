// The halte model (core/halte-scene) as map layers: the halte or station as
// fill-extrusions at the real stop, turned to the real road, and the real
// footbridge from OpenStreetMap. Only on capable devices (not light mode),
// only from street zoom, only for the stops of the trip on screen.

import type { Map as GLMap } from "maplibre-gl";
import { StopsInfo } from "@/lib/core/facilities";
import { type Box, halteScene, toLatLng } from "@/lib/core/halte-scene";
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
};
// the parts worth extruding on a real map (roads and the bus are already
// there or would mislead)
const ON_MAP = new Set(["platform", "glass", "roof", "station", "canopy"]);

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
      for (const b of sc.boxes) {
        if (!ON_MAP.has(b.part)) continue;
        const ring = [
          toLatLng(o, c.theta, b.x0, b.y0),
          toLatLng(o, c.theta, b.x1, b.y0),
          toLatLng(o, c.theta, b.x1, b.y1),
          toLatLng(o, c.theta, b.x0, b.y1),
          toLatLng(o, c.theta, b.x0, b.y0),
        ];
        boxes.push({
          type: "Feature",
          properties: {
            c: PART_COLOR[b.part] ?? "#94a3b8",
            b: b.z0,
            h: b.z1,
            o: b.part === "glass" || b.part === "station" ? 0.45 : 0.9,
          },
          geometry: { type: "Polygon", coordinates: [ring] },
        });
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
    if (kind === 1) continue;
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

function boxFeature(
  o: { lat: number; lng: number },
  theta: number,
  b: Box,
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
      c: PART_COLOR[b.part] ?? "#94a3b8",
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
