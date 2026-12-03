"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import {
  cellToBoundary,
  cellToLatLng,
  latLngToCell,
  polygonToCells,
} from "h3-js";
import {
  ChevronDown,
  Compass,
  Crosshair,
  Minus,
  Navigation2,
  Plus,
  Route,
  X,
} from "lucide-react";
import {
  type GeoJSONSource,
  type Map as GLMap,
  type ImageSource,
  Map as MapLibre,
  Marker,
  setWorkerUrl,
} from "maplibre-gl";
import { AnimatePresence, motion } from "motion/react";
import {
  type CSSProperties,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { positionAt } from "@/lib/core/alerts";
import { wib } from "@/lib/core/eta";
import { Fleet, type FleetVehicle } from "@/lib/core/fleet";
import type { NetworkFile } from "@/lib/core/network";
import { RainField, type RainGrid } from "@/lib/core/rainfield";
import type { Itinerary, Leg } from "@/lib/core/router";
import { loadIndoor, useIndoor } from "@/lib/local/indoor";
import { localNetworkFile } from "@/lib/local/planner";
import { loadStopsInfo, useStopsInfo } from "@/lib/local/stops";
import { liteNow, useLite } from "@/lib/perf";
import { enableCompass, useSensors } from "@/lib/sensors/location";
import { chosen, useApp } from "@/lib/store/app";
import { useLive } from "@/lib/store/live";
import type { CloudGrid } from "@/lib/weather/clouds";
import { useAround } from "../AroundCard";
import { clock } from "../format";
import { useGuide } from "../HalteGuide";
import { InsideBar } from "../InsideBar";
import { rainRGBA } from "../rain-colors";
import { CloudPainter } from "./clouds";
import {
  halteFC,
  indoorFC,
  showAround,
  showHalte3d,
  showIndoor,
  stopsFC,
} from "./halte3d";
import { updateInside, useInside } from "./inside";
import {
  EMPTY,
  type FC,
  firstSymbol,
  geo,
  layer,
  ll,
  sliceLines,
  smartBearing,
  THEME,
  themeBase,
  travelBearing,
} from "./layers";
import { Card, Leader, Leaders } from "./leaders";
import { LayersButton, MapHud } from "./MapLayers";
import { showSatClouds } from "./sat-clouds";
import { useGL } from "./store";

setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");

const STYLE = "https://tiles.openfreemap.org/styles/liberty";
const JAKARTA: [number, number] = [106.83, -6.2];
// rain overlay extent (matches the forecast grid bbox): TL, TR, BR, BL
const RAIN_COORDS: [
  [number, number],
  [number, number],
  [number, number],
  [number, number],
] = [
  [106.4, -5.95],
  [107.2, -5.95],
  [107.2, -6.7],
  [106.4, -6.7],
];

function el(html: string): HTMLElement {
  const d = document.createElement("div");
  d.innerHTML = html;
  return d.firstElementChild as HTMLElement;
}
// markers in the theme: a diamond for the start, a gold diamond for the goal
const diamond = (fill: string, ring: string, size = 14) =>
  `<div style="width:${size}px;height:${size}px;transform:rotate(45deg);background:${fill};border:3px solid ${ring};box-shadow:3px 3px 0 ${THEME.blue}"></div>`;
const meHtml = `<div style="position:relative;width:20px;height:20px"><div class="w-ping" style="position:absolute;inset:-8px;border-radius:50%;background:rgba(51,214,255,.35)"></div><div style="position:absolute;inset:0;border-radius:50%;background:${THEME.cyan};border:3px solid #fff;box-shadow:2px 2px 0 ${THEME.blue}"></div></div>`;

/** a chevron at the top of a square, so rotating it puts it ahead of the dot */
function arrowImage(): ImageData | null {
  const S = 64;
  const c = document.createElement("canvas");
  c.width = S;
  c.height = S;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.moveTo(S / 2, 1);
  ctx.lineTo(S / 2 + 11, 15);
  ctx.lineTo(S / 2, 11);
  ctx.lineTo(S / 2 - 11, 15);
  ctx.closePath();
  ctx.fill();
  return ctx.getImageData(0, 0, S, S);
}

// space around the globe, and the air over it
const SKY = {
  "sky-color": "#0b1a6b",
  "horizon-color": "#9fc4ff",
  "fog-color": "#dde7ff",
  "sky-horizon-blend": 0.6,
  "horizon-fog-blend": 0.7,
  "fog-ground-blend": 0.9,
  "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 5, 1, 8, 0],
} as const;

// the first visit this session opens on the globe and flies down to Jakarta
const INTRO_KEY = "w-intro";
const introOK = () => {
  try {
    return (
      !sessionStorage.getItem(INTRO_KEY) &&
      !liteNow() &&
      !matchMedia("(prefers-reduced-motion: reduce)").matches &&
      !new URLSearchParams(location.search).has("from")
    );
  } catch {
    return false;
  }
};

// you, live: the dot sits flat on the map and a cone shows where you face
const liveHtml = `<div style="position:relative;width:20px;height:20px"><div data-cone style="position:absolute;left:50%;bottom:50%;width:70px;height:62px;margin-left:-35px;clip-path:polygon(50% 100%,8% 0,92% 0);background:linear-gradient(to top,rgba(51,214,255,.75),rgba(51,214,255,0));opacity:0;transition:opacity .3s"></div>${meHtml}</div>`;

/** a circle of `m` metres as a polygon */
function circleFC(lat: number, lng: number, m: number): FC {
  const n = 48;
  const dLat = m / 110_570;
  const dLng = m / (111_320 * Math.cos((lat * Math.PI) / 180));
  const ring: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * 2 * Math.PI;
    ring.push([lng + dLng * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Polygon", coordinates: [ring] },
      },
    ],
  };
}

function routeFC(it: Itinerary | null, f = 1): FC {
  if (!it) return EMPTY;
  const lines = it.legs.map((g) => g.path.map(ll));
  const cut = sliceLines(lines, f);
  return {
    type: "FeatureCollection",
    features: it.legs.flatMap((g, i) =>
      cut[i].length >= 2
        ? [
            {
              type: "Feature" as const,
              properties: {
                k: g.kind,
                c:
                  g.kind === "walk"
                    ? g.rain >= 5
                      ? "#db2777"
                      : THEME.ink
                    : g.kind === "moto"
                      ? "#f97316"
                      : (g.route?.color ?? THEME.blue),
              },
              geometry: { type: "LineString" as const, coordinates: cut[i] },
            },
          ]
        : [],
    ),
  };
}

function rainCanvas(field: RainField, at: number): string | null {
  const W = 160;
  const H = 150;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  const img = ctx.createImageData(W, H);
  let any = false;
  for (let y = 0; y < H; y++) {
    const lat = -5.95 - ((y + 0.5) / H) * 0.75;
    for (let x = 0; x < W; x++) {
      const lng = 106.4 + ((x + 0.5) / W) * 0.8;
      const [r, g, b, a] = rainRGBA(field.at(lat, lng, at));
      if (a) any = true;
      const i = (y * W + x) * 4;
      img.data[i] = r;
      img.data[i + 1] = g;
      img.data[i + 2] = b;
      img.data[i + 3] = a;
    }
  }
  if (!any) return null;
  ctx.putImageData(img, 0, 0);
  return c.toDataURL();
}

/** ride legs → the stretch of network every line serving it shares */
function focusOf(fleet: Fleet, it: Itinerary | null) {
  const stretch: { pattern: number; from: number; to: number; leg: number }[] =
    [];
  it?.legs.forEach((g, leg) => {
    if (g.kind !== "ride" || !g.trip) return;
    for (const s of fleet.serving(g.trip.board, g.trip.alight))
      stretch.push({ ...s, leg });
  });
  return stretch;
}

function vehicleFC(
  fleet: Fleet,
  vs: FleetVehicle[],
  rank: Map<string, number>,
  follow: string | null,
): FC {
  const R = fleet.net.routes;
  return {
    type: "FeatureCollection",
    features: vs.map((v) => {
      const r = R[v.route];
      const n = rank.get(v.id) ?? 0;
      return {
        type: "Feature" as const,
        properties: {
          id: v.id,
          c: r.color,
          s: r.short,
          m: r.mode === "transjakarta" ? 0 : 1,
          // 1, 2, 3: the order they reach your stop
          n,
          f: v.id === follow ? 1 : 0,
          b: Math.round(v.bearing),
        },
        geometry: { type: "Point" as const, coordinates: [v.lng, v.lat] },
      };
    }),
  };
}

const bearingTo = (a: { lat: number; lng: number }, b: typeof a) =>
  (Math.atan2(
    (b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180),
    b.lat - a.lat,
  ) *
    180) /
  Math.PI;
const angleDiff = (a: number, b: number) =>
  Math.abs(((((a - b + 180) % 360) + 360) % 360) - 180);
const outCubic = (x: number) => 1 - (1 - x) ** 3;
const inOut = (x: number) =>
  x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;

export default function MapGL({
  grid,
  now,
  tripPos,
}: {
  grid: RainGrid | null;
  now: number;
  tripPos: number | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [boxH, setBoxH] = useState(800);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxH(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const mapRef = useRef<GLMap | null>(null);
  const [ready, setReady] = useState(false);
  const {
    from,
    to,
    result,
    choice,
    rainLayer,
    radarLayer,
    rainOffsetMin,
    trip,
    lang,
    collapsed,
    sheetPx,
    reports,
    mode,
    globe: globePref,
    buildings: buildingsPref,
    poi,
    warnLayer,
    clouds: cloudsPref,
    hexes,
    traffic,
  } = useApp();
  // old phones: no globe, 3D buildings or animated clouds (see lib/perf)
  const lite = useLite();
  const globe = globePref && !lite;
  const buildings = buildingsPref && !lite;
  const clouds = cloudsPref && !lite;
  const real = mode === "real";
  const fix = useSensors((s) => s.fix);
  // the compass changes ~10× a second: it is read through a ref and applied
  // imperatively, so the map component doesn't re-render on every turn
  const headingRef = useRef<number | null>(useSensors.getState().heading);
  const compassState = useSensors((s) => s.compass);
  const warnings = useLive((s) => s.warnings);
  // "my location": off · follow (north up) · compass (the map turns with you)
  const [locate, setLocate] = useState<"off" | "follow" | "compass">("off");
  const locateRef = useRef(locate);
  useEffect(() => {
    locateRef.current = locate;
  }, [locate]);
  const { fleet, fleetMode, follow, stage, set: setGL } = useGL();
  const liteRef = useRef(lite);
  useEffect(() => {
    liteRef.current = lite;
    mapRef.current?.setPixelRatio(
      lite ? 1 : Math.min(2, window.devicePixelRatio || 1),
    );
  }, [lite]);

  const field = useMemo(
    () => new RainField(grid, result?.cells ?? [], result?.depart ?? 0),
    [grid, result],
  );
  const shown = trip ? chosen(result, trip.choice) : chosen(result, choice);
  const at = tripPos ?? now + rainOffsetMin * 60_000;
  // the overlay only changes meaningfully every couple of minutes; redrawing
  // it on every trip tick was the heaviest thing on the main thread
  const rainAt = Math.round(at / 120_000) * 120_000;

  // the callouts: info boxes tied to the route by leader lines
  const leaders = useMemo(() => new Leaders(), []);
  const boardEl = useRef<HTMLDivElement>(null);
  // the departure board starts folded to one line
  const [boardOpen, setBoardOpen] = useState(false);
  useEffect(() => {
    leaders.avoid = [() => boardEl.current];
  }, [leaders]);
  useEffect(() => {
    leaders.safe = {
      top: 150,
      bottom: Math.max(24, sheetPx + 16),
      left: 12,
      right: 64,
    };
    leaders.place();
  }, [leaders, sheetPx]);

  // ── map ────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!box.current) return;
    const intro = introOK();
    const map = new MapLibre({
      container: box.current,
      style: STYLE,
      center: intro ? [114, -3] : JAKARTA,
      zoom: intro ? 1.7 : 12,
      minZoom: 1,
      maxPitch: 75,
      attributionControl: { compact: true },
      // light mode: a 1× canvas without antialiasing is ~4× fewer pixels
      // to shade on a 2× screen, and tiles fade in without blending
      canvasContextAttributes: { antialias: !liteNow() },
      pixelRatio: liteNow()
        ? 1
        : Math.min(
            2,
            typeof devicePixelRatio === "number" ? devicePixelRatio : 1,
          ),
      fadeDuration: liteNow() ? 0 : 300,
      // fewer tiles kept around: less memory on phones
      maxTileCacheZoomLevels: 3,
    });
    mapRef.current = map;
    if (process.env.NODE_ENV === "development")
      (window as unknown as { __map: GLMap }).__map = map;
    map.on("error", (e) => console.warn("[map]", e.error?.message ?? e));
    // wheel and trackpad: a little quicker and smoother than the default
    map.scrollZoom.setWheelZoomRate(1 / 320);
    map.scrollZoom.setZoomRate(1 / 80);
    map.on("load", () => {
      const st0 = useApp.getState();
      if (st0.globe && !liteNow()) map.setProjection({ type: "globe" });
      // biome-ignore lint/suspicious/noExplicitAny: style-spec expression typing
      map.setSky(SKY as any);
      themeBase(map);
      const arrow = arrowImage();
      if (arrow && !map.hasImage("w-arrow"))
        map.addImage("w-arrow", arrow, { sdf: true, pixelRatio: 2 });
      const before = firstSymbol(map);
      map.addSource("w-rain", {
        type: "image",
        url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
        coordinates: RAIN_COORDS,
      });
      layer(
        map,
        {
          id: "w-rain",
          type: "raster",
          source: "w-rain",
          paint: {
            "raster-opacity": 0,
            "raster-fade-duration": 0,
            "raster-opacity-transition": { duration: 500 },
          },
        },
        before,
      );
      for (const id of ["w-other", "w-route", "w-stops"]) geo(map, id, EMPTY);
      // vehicles change every tick: a lean source (no buffer, no
      // simplification, tiled only to z14) keeps the worker's re-tiling cheap
      map.addSource("w-fleet", {
        type: "geojson",
        data: EMPTY,
        buffer: 0,
        tolerance: 0,
        maxzoom: 14,
      });
      layer(map, {
        id: "w-other",
        type: "line",
        source: "w-other",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": ["get", "c"],
          "line-width": 3,
          "line-opacity": 0.35,
        },
      });
      layer(map, {
        id: "w-route-case",
        type: "line",
        source: "w-route",
        filter: ["!=", ["get", "k"], "walk"],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": THEME.ink,
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 7, 16, 13],
          "line-opacity": 0.9,
        },
      });
      layer(map, {
        id: "w-route",
        type: "line",
        source: "w-route",
        filter: ["!=", ["get", "k"], "walk"],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": ["get", "c"],
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 4, 16, 8],
        },
      });
      layer(map, {
        id: "w-route-walk",
        type: "line",
        source: "w-route",
        filter: ["==", ["get", "k"], "walk"],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": ["get", "c"],
          "line-width": 5,
          "line-dasharray": [0.1, 1.8],
        },
      });
      layer(map, {
        id: "w-stops",
        type: "circle",
        source: "w-stops",
        paint: {
          "circle-radius": 5,
          "circle-color": "#ffffff",
          "circle-stroke-color": THEME.ink,
          "circle-stroke-width": 2.5,
        },
      });
      layer(map, {
        id: "w-fleet-dir",
        type: "symbol",
        source: "w-fleet",
        minzoom: 12.5,
        layout: {
          "icon-image": "w-arrow",
          "icon-rotate": ["get", "b"],
          "icon-rotation-alignment": "map",
          "icon-pitch-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "icon-size": ["interpolate", ["linear"], ["zoom"], 12.5, 0.55, 16, 1],
        },
        paint: {
          "icon-color": ["get", "c"],
          "icon-halo-color": "#ffffff",
          "icon-halo-width": 1.5,
          "icon-opacity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            12.5,
            0,
            13.2,
            1,
          ],
        },
      });
      layer(map, {
        id: "w-fleet",
        type: "circle",
        source: "w-fleet",
        paint: {
          "circle-color": ["get", "c"],
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            10,
            [
              "case",
              [">", ["get", "n"], 0],
              6.5,
              ["==", ["get", "m"], 1],
              4.5,
              3,
            ],
            15,
            [
              "case",
              [">", ["get", "n"], 0],
              13,
              ["==", ["get", "m"], 1],
              11,
              9,
            ],
          ],
          "circle-stroke-color": [
            "case",
            ["==", ["get", "f"], 1],
            THEME.gold,
            [">", ["get", "n"], 0],
            THEME.ink,
            "#ffffff",
          ],
          "circle-stroke-width": [
            "case",
            ["==", ["get", "f"], 1],
            3.5,
            [">", ["get", "n"], 0],
            2.5,
            1,
          ],
        },
      });
      layer(map, {
        id: "w-fleet-label",
        type: "symbol",
        source: "w-fleet",
        filter: ["any", [">", ["get", "n"], 0], [">=", ["zoom"], 14.5]],
        layout: {
          "text-field": [
            "case",
            [">", ["get", "n"], 0],
            ["concat", ["get", "s"], " · ", ["to-string", ["get", "n"]]],
            ["get", "s"],
          ],
          "text-font": ["Noto Sans Bold"],
          "text-size": 11,
          "text-offset": [0, -1.5],
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": THEME.ink,
          "text-halo-color": "#fff",
          "text-halo-width": 1.8,
        },
      });
      map.on("click", "w-fleet", (e) => {
        const id = e.features?.[0]?.properties?.id as string | undefined;
        if (id) useGL.getState().set({ follow: id });
      });
      map.on("mouseenter", "w-fleet", () => {
        map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", "w-fleet", () => {
        map.getCanvas().style.cursor = "";
      });
      leaders.attach(map);
      setReady(true);
      useGL.getState().set({ map });
      if (intro) {
        try {
          sessionStorage.setItem(INTRO_KEY, "1");
        } catch {}
        // a beat on the globe, then down through the clouds to the city
        setTimeout(() => {
          if (useApp.getState().from || useGL.getState().stage) return;
          map.flyTo({
            center: JAKARTA,
            zoom: 12,
            pitch: 0,
            duration: 4200,
            curve: 1.7,
            essential: true,
          });
        }, 700);
      }
    });
    map.on("dragstart", () => {
      moved.current = true;
      if (useGL.getState().follow) useGL.getState().set({ follow: null });
      if (!useApp.getState().collapsed && !useGL.getState().stage)
        useApp.getState().set({ collapsed: true });
    });
    map.on("click", (e) => {
      const pick = useApp.getState().pickOnMap;
      if (!pick) return;
      useApp.getState().setPoint(pick, {
        lat: e.lngLat.lat,
        lng: e.lngLat.lng,
        name: `${e.lngLat.lat.toFixed(4)}, ${e.lngLat.lng.toFixed(4)}`,
      });
      useApp.getState().set({ pickOnMap: null, sheet: "home" });
    });
    // the compass needle follows the map, without re-rendering React; the
    // button itself only appears or goes when the map turns away from north
    map.on("rotate", () => {
      const b = map.getBearing();
      if (needle.current) needle.current.style.transform = `rotate(${-b}deg)`;
      setRotated(Math.abs(b) > 1);
    });
    return () => {
      leaders.detach();
      useGL.getState().set({ map: null });
      map.remove();
      mapRef.current = null;
    };
  }, [leaders]);

  // ── fleet: load the network once ──────────────────────────────────────────
  useEffect(() => {
    if (fleet) return;
    let live = true;
    // the data only: vehicles don't need the routing graph
    void localNetworkFile().then((file) => {
      if (live && file) setGL({ fleet: new Fleet(file) });
    });
    return () => {
      live = false;
    };
  }, [fleet, setGL]);

  // ── rain + radar ─────────────────────────────────────────────────────────
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const url = rainLayer ? rainCanvas(field, rainAt) : null;
    const apply = () => {
      const src = map.getSource("w-rain") as ImageSource | undefined;
      if (!src || !map.getLayer("w-rain")) return;
      if (url) src.updateImage({ url, coordinates: RAIN_COORDS });
      map.setPaintProperty("w-rain", "raster-opacity", url ? 0.75 : 0);
    };
    // the style can still be (re)loading, e.g. right after a hot reload
    if (map.isStyleLoaded()) apply();
    else {
      map.once("idle", apply);
      return () => {
        map.off("idle", apply);
      };
    }
  }, [ready, field, rainAt, rainLayer]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    if (!radarLayer) {
      if (map.getLayer("w-radar")) map.removeLayer("w-radar");
      if (map.getSource("w-radar")) map.removeSource("w-radar");
      return;
    }
    let live = true;
    fetch("https://api.rainviewer.com/public/weather-maps.json")
      .then((r) => r.json())
      .then((j) => {
        const last = j?.radar?.past?.at(-1);
        if (!live || !last || map.getSource("w-radar")) return;
        map.addSource("w-radar", {
          type: "raster",
          tiles: [`${j.host}${last.path}/256/{z}/{x}/{y}/2/1_1.png`],
          tileSize: 256,
          maxzoom: 7,
          attribution: '<a href="https://www.rainviewer.com">RainViewer</a>',
        });
        layer(
          map,
          {
            id: "w-radar",
            type: "raster",
            source: "w-radar",
            paint: { "raster-opacity": 0.55 },
          },
          "w-rain",
        );
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [ready, radarLayer]);

  // ── clouds: real cover per deck, drawn as drifting procedural cloud ───────
  const [cloudGrid, setCloudGrid] = useState<CloudGrid | null>(null);
  useEffect(() => {
    if (!clouds) return;
    let alive = true;
    const pull = () =>
      fetch("/api/clouds")
        .then((r) => (r.ok ? r.json() : null))
        .then((g) => alive && g && !g.error && setCloudGrid(g))
        .catch(() => {});
    void pull();
    const id = setInterval(pull, 30 * 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [clouds]);
  // the whole planet's clouds from satellites, for the globe view
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    showSatClouds(map, clouds, firstSymbol(map));
  }, [ready, clouds]);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    if (!clouds || !cloudGrid) {
      if (map.getLayer("w-cloud"))
        map.setLayoutProperty("w-cloud", "visibility", "none");
      return;
    }
    // clouds are soft: a small canvas, stretched by the GPU, is plenty
    const painter = new CloudPainter(100, 94, {
      lat0: -6.7,
      lat1: -5.95,
      lng0: 106.4,
      lng1: 107.2,
    });
    if (!map.getSource("w-cloud"))
      map.addSource("w-cloud", {
        type: "image",
        url: painter.paint(cloudGrid, 0).toDataURL(),
        coordinates: RAIN_COORDS,
      });
    layer(
      map,
      {
        id: "w-cloud",
        type: "raster",
        source: "w-cloud",
        paint: {
          "raster-fade-duration": 0,
          // takes over from the satellite clouds as you come down from the
          // globe; thin enough to read streets once you zoom in
          "raster-opacity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            6,
            0,
            7.5,
            0.95,
            11,
            0.75,
            14,
            0.25,
            16,
            0,
          ],
        },
      },
      firstSymbol(map),
    );
    map.setLayoutProperty("w-cloud", "visibility", "visible");
    // low battery or reduced motion: one still frame, no animation
    const still =
      useSensors.getState().lowPower ||
      matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (still) return;
    const t0 = performance.now();
    let last = 0;
    let raf = 0;
    const tick = (ts: number) => {
      raf = requestAnimationFrame(tick);
      // 4 frames a second is enough for something drifting this slowly; and
      // none while you drag, zoom or look at streets (clouds fade out there)
      if (
        ts - last < 250 ||
        document.hidden ||
        map.isMoving() ||
        map.getZoom() > 14.5
      )
        return;
      last = ts;
      const src = map.getSource("w-cloud") as ImageSource | undefined;
      src?.updateImage({
        image: painter.paint(cloudGrid, (ts - t0) / 1000),
        coordinates: RAIN_COORDS,
      } as unknown as Parameters<ImageSource["updateImage"]>[0]);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [ready, clouds, cloudGrid]);

  // ── live traffic (TomTom flow tiles; free tier, key in the env) ─────────
  useEffect(() => {
    const map = mapRef.current;
    const key = process.env.NEXT_PUBLIC_TOMTOM_KEY;
    if (!ready || !map || !key) return;
    if (!traffic) {
      if (map.getLayer("w-traffic")) map.removeLayer("w-traffic");
      if (map.getSource("w-traffic")) map.removeSource("w-traffic");
      return;
    }
    if (!map.getSource("w-traffic"))
      map.addSource("w-traffic", {
        type: "raster",
        tiles: [
          `https://api.tomtom.com/traffic/map/4/tile/flow/relative0/{z}/{x}/{y}.png?key=${key}&tileSize=256`,
        ],
        tileSize: 256,
        // the tiles are the costly part of the free tier: no tiles far out
        minzoom: 10,
        attribution: "Traffic © TomTom",
      });
    layer(
      map,
      {
        id: "w-traffic",
        type: "raster",
        source: "w-traffic",
        paint: { "raster-opacity": 0.85 },
      },
      "w-route-case",
    );
  }, [ready, traffic]);

  // ── H3 rain hexes: the forecast per hexagon, finer as you zoom in ────────
  // H3 resolutions nest (each hex ≈ 7 children), so zooming in swaps a
  // city-wide res-6 picture (~36 km²) for street-level res-9 (~0.1 km²)
  // without changing how a value is read: rain at the hex centre, now.
  // biome-ignore lint/correctness/useExhaustiveDependencies: new reports redraw the hexes they fall in
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    if (!hexes) {
      for (const id of ["w-hex", "w-hex-line", "w-hex-label"])
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "none");
      return;
    }
    const draw = () => {
      const z = map.getZoom();
      const res = z < 9.5 ? 6 : z < 11.5 ? 7 : z < 13.5 ? 8 : 9;
      const b = map.getBounds();
      // the routing box: hexes outside it have no forecast
      const s0 = Math.max(b.getSouth(), -6.7);
      const n0 = Math.min(b.getNorth(), -5.95);
      const w0 = Math.max(b.getWest(), 106.4);
      const e0 = Math.min(b.getEast(), 107.2);
      if (s0 >= n0 || w0 >= e0) {
        geo(map, "w-hex", EMPTY);
        return;
      }
      let cells = polygonToCells(
        [
          [s0, w0],
          [s0, e0],
          [n0, e0],
          [n0, w0],
        ],
        res,
      );
      // never more than a couple of thousand polygons on a phone
      if (cells.length > 2500) cells = cells.slice(0, 2500);
      const reportsIn = new Map<string, number>();
      for (const r of useApp.getState().reports)
        if (r.mmh > 0) {
          const c = latLngToCell(r.lat, r.lng, res);
          reportsIn.set(c, (reportsIn.get(c) ?? 0) + 1);
        }
      const features: GeoJSON.Feature[] = [];
      for (const c of cells) {
        const [lat, lng] = cellToLatLng(c);
        const mmh = field.at(lat, lng, rainAt);
        const rep = reportsIn.get(c) ?? 0;
        if (mmh < 0.3 && !rep) continue;
        const [r, g, bl, a] = rainRGBA(Math.max(mmh, rep ? 3 : 0));
        features.push({
          type: "Feature",
          properties: {
            c: `rgb(${r},${g},${bl})`,
            o: Math.min(0.75, (a / 255) * 1.6),
            t: `${mmh.toFixed(1)}${rep ? ` · 🌧${rep}` : ""}`,
          },
          geometry: {
            type: "Polygon",
            coordinates: [cellToBoundary(c, true)],
          },
        });
      }
      geo(map, "w-hex", { type: "FeatureCollection", features });
      const before = firstSymbol(map);
      layer(
        map,
        {
          id: "w-hex",
          type: "fill",
          source: "w-hex",
          paint: { "fill-color": ["get", "c"], "fill-opacity": ["get", "o"] },
        },
        before,
      );
      layer(
        map,
        {
          id: "w-hex-line",
          type: "line",
          source: "w-hex",
          paint: {
            "line-color": "#ffffff",
            "line-width": 0.8,
            "line-opacity": 0.6,
          },
        },
        before,
      );
      layer(map, {
        id: "w-hex-label",
        type: "symbol",
        source: "w-hex",
        minzoom: 12.5,
        layout: {
          "text-field": ["get", "t"],
          "text-font": ["Noto Sans Bold"],
          "text-size": 10,
        },
        paint: {
          "text-color": THEME.ink,
          "text-halo-color": "#fff",
          "text-halo-width": 1.4,
        },
      });
      for (const id of ["w-hex", "w-hex-line", "w-hex-label"])
        map.setLayoutProperty(id, "visibility", "visible");
    };
    draw();
    map.on("moveend", draw);
    return () => {
      map.off("moveend", draw);
    };
  }, [ready, hexes, field, rainAt, reports]);

  // ── routes: a new plan draws itself leg by leg ───────────────────────────
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || stage) return;
    // only the chosen route is drawn; the alternative lives in the cards
    geo(map, "w-other", EMPTY);
    geo(map, "w-stops", {
      type: "FeatureCollection",
      features: (shown?.legs ?? [])
        .filter((g) => g.kind === "wait" && g.place !== "none")
        .map((g) => ({
          type: "Feature",
          properties: {},
          geometry: { type: "Point", coordinates: [g.from.lng, g.from.lat] },
        })),
    });
    if (!shown) {
      geo(map, "w-route", EMPTY);
      return;
    }
    const t0 = performance.now();
    const D = 1100;
    let raf = 0;
    const step = () => {
      const f = Math.min(1, (performance.now() - t0) / D);
      // ease out: fast start, gentle landing
      geo(map, "w-route", routeFC(shown, outCubic(f)));
      if (f < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [ready, shown, stage]);

  // ── markers ─────────────────────────────────────────────────────────────
  const planned = shown && tripPos ? positionAt(shown, tripPos) : null;
  // real mode: the GPS dot; a simulated trip: where the plan puts you
  const me =
    real && fix ? { lat: fix.lat, lng: fix.lng } : trip ? planned : null;
  const liveDot = real && !!fix;
  const markerKey = JSON.stringify([
    from && [from.lat, from.lng],
    to && [to.lat, to.lng],
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: markerKey captures the positions
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const ms: Marker[] = [];
    if (from)
      ms.push(
        new Marker({ element: el(diamond(THEME.cyan, "#fff")) }).setLngLat([
          from.lng,
          from.lat,
        ]),
      );
    if (to)
      ms.push(
        new Marker({
          element: el(diamond(THEME.gold, THEME.ink, 16)),
        }).setLngLat([to.lng, to.lat]),
      );
    for (const m of ms) m.addTo(map);
    return () => {
      for (const m of ms) m.remove();
    };
  }, [ready, markerKey]);

  // "raining here" reports from this session: a pin where each was made
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const ms = reports
      .filter((r) => r.mmh > 0)
      .map((r) =>
        new Marker({
          anchor: "bottom",
          element: el(
            `<div style="display:flex;flex-direction:column;align-items:center;pointer-events:none">
              <div style="background:${THEME.ink};color:#fff;font:800 11px system-ui;padding:3px 8px;transform:skewX(-10deg);box-shadow:3px 3px 0 ${THEME.blue};white-space:nowrap">
                <span style="display:inline-block;transform:skewX(10deg)">🌧 ${r.mmh >= 10 ? (lang === "id" ? "Deras" : "Heavy rain") : lang === "id" ? "Gerimis" : "Light rain"} · ${clock(r.t)}</span>
              </div>
              <div style="width:2px;height:10px;background:${THEME.ink}"></div>
              <div style="width:10px;height:10px;transform:rotate(45deg);background:${THEME.cyan};border:2px solid ${THEME.ink}"></div>
            </div>`,
          ),
        })
          .setLngLat([r.lng, r.lat])
          .addTo(map),
      );
    return () => {
      for (const m of ms) m.remove();
    };
  }, [ready, reports, lang]);

  const meMarker = useRef<Marker | null>(null);
  const meGoal = useRef<[number, number]>([0, 0]);
  const meAt = useRef<[number, number]>([0, 0]);
  const meRaf = useRef(0);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    if (!me) {
      meMarker.current?.remove();
      meMarker.current = null;
      return;
    }
    const kind = liveDot ? "live" : "plan";
    if (
      meMarker.current &&
      meMarker.current.getElement().dataset.kind !== kind
    ) {
      meMarker.current.remove();
      meMarker.current = null;
    }
    if (!meMarker.current) {
      const e = el(liveDot ? liveHtml : meHtml);
      e.dataset.kind = kind;
      meMarker.current = new Marker({
        element: e,
        // flat on the ground, turning with the map like a real compass
        rotationAlignment: liveDot ? "map" : "auto",
        pitchAlignment: liveDot ? "map" : "auto",
      })
        .setLngLat([me.lng, me.lat])
        .addTo(map);
      meAt.current = [me.lng, me.lat];
    }
    meGoal.current = [me.lng, me.lat];
    // GPS arrives about once a second: glide to each fix instead of jumping
    if (!meRaf.current) {
      let last = performance.now();
      const glide = (ts: number) => {
        const m = meMarker.current;
        const [gx, gy] = meGoal.current;
        const [x, y] = meAt.current;
        const dt = Math.min(0.1, (ts - last) / 1000);
        last = ts;
        const k = 1 - Math.exp(-dt / 0.28);
        const nx = x + (gx - x) * k;
        const ny = y + (gy - y) * k;
        meAt.current = [nx, ny];
        m?.setLngLat(meAt.current);
        meRaf.current =
          m && Math.hypot(gx - nx, gy - ny) > 1e-7
            ? requestAnimationFrame(glide)
            : 0;
      };
      meRaf.current = requestAnimationFrame(glide);
    }
  }, [ready, me, liveDot]);
  useEffect(() => () => cancelAnimationFrame(meRaf.current), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `me` recreates the marker the cone lives on
  useEffect(() => {
    const apply = (h: number | null) => {
      headingRef.current = h;
      const m = meMarker.current;
      if (m && liveDot) {
        const cone = m.getElement().querySelector<HTMLElement>("[data-cone]");
        if (cone) cone.style.opacity = h == null ? "0" : "1";
        if (h != null) m.setRotation(h);
      }
      // the follow camera turns with you without a React render
      const g = camGoal.current;
      if (g && h != null && real && (trip || locateRef.current === "compass"))
        g.bearing = h;
    };
    apply(useSensors.getState().heading);
    return useSensors.subscribe((s, p) => {
      if (s.heading !== p.heading) apply(s.heading);
    });
  }, [liveDot, me, real, trip]);

  // GPS accuracy as a soft circle under the dot
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const data =
      real && fix && fix.acc > 6 ? circleFC(fix.lat, fix.lng, fix.acc) : EMPTY;
    geo(map, "w-acc", data);
    layer(
      map,
      {
        id: "w-acc",
        type: "fill",
        source: "w-acc",
        paint: {
          "fill-color": THEME.cyan,
          "fill-opacity": 0.14,
          "fill-outline-color": THEME.blue,
        },
      },
      firstSymbol(map),
    );
  }, [ready, real, fix]);

  // BMKG early warnings: amber where heavy rain is called, brighter once valid
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const t = Date.now();
    const data: FC = {
      type: "FeatureCollection",
      features: warnings
        .filter((w) => w.expires > t)
        .flatMap((w) =>
          w.polygons.map((ring) => ({
            type: "Feature" as const,
            properties: { on: w.effective <= t ? 1 : 0, mmh: w.mmh },
            geometry: {
              type: "Polygon" as const,
              coordinates: [ring.map(([la, ln]) => [ln, la])],
            },
          })),
        ),
    };
    geo(map, "w-warn", data);
    const before = firstSymbol(map);
    layer(
      map,
      {
        id: "w-warn",
        type: "fill",
        source: "w-warn",
        paint: {
          "fill-color": [
            "case",
            [">=", ["get", "mmh"], 12],
            "#f59e0b",
            "#fbbf24",
          ],
          "fill-opacity": ["case", ["==", ["get", "on"], 1], 0.22, 0.1],
        },
      },
      before,
    );
    layer(
      map,
      {
        id: "w-warn-line",
        type: "line",
        source: "w-warn",
        paint: {
          "line-color": "#b45309",
          "line-width": 1.5,
          "line-dasharray": [2, 1.5],
          "line-opacity": 0.7,
        },
      },
      before,
    );
  }, [ready, warnings]);

  // ── the camera: when to rotate, tilt and zoom ────────────────────────────
  //
  // · nothing planned: north-up and flat, a normal map
  // · a plan: the whole route, turned so you travel up the screen (only if
  //   it runs well off north), flat for long trips, tilted for short ones
  //   where the 3D buildings say something
  // · a trip: heading-up and tilted, close in when something is about to
  //   happen (boarding, getting off), further out on a long ride
  // · following a vehicle: behind it, facing where it goes
  //
  // The compass resets to north-up; tap it again to let the map turn.
  const moved = useRef(false);
  const needle = useRef<HTMLSpanElement>(null);
  const [northUp, setNorthUp] = useState(false);
  const northRef = useRef(northUp);
  useEffect(() => {
    northRef.current = northUp;
  }, [northUp]);
  const [rotated, setRotated] = useState(false);
  // you dragged the map away from the camera that follows you (a trip, or
  // "my location"): the Re-center pill shows until you tap it
  const [away, setAway] = useState(false);
  // auto-focus: after you pan, the camera comes back to your route on its own
  const [auto, setAuto] = useState(true);
  const autoRef = useRef(auto);
  useEffect(() => {
    autoRef.current = auto;
  }, [auto]);
  const frameRef = useRef<(ms?: number) => void>(() => {});
  useEffect(() => {
    frameRef.current = (ms = 1100) => {
      const map = mapRef.current;
      // the halte tour owns the camera while it plays
      if (!map || useGL.getState().stage || useGuide.getState().open) return;
      const st = useApp.getState();
      const it = st.trip
        ? chosen(st.result, st.trip.choice)
        : chosen(st.result, st.choice);
      const route: [number, number][] = [];
      for (const g of it?.legs ?? []) for (const p of g.path) route.push(ll(p));
      const pts = route.slice();
      if (st.from) pts.push([st.from.lng, st.from.lat]);
      if (st.to) pts.push([st.to.lng, st.to.lat]);
      const h = map.getContainer().clientHeight;
      const bottom = Math.max(24, Math.min(st.sheetPx + 24, h - 150 - 220));
      moved.current = false;
      if (pts.length >= 2) {
        let [w, s, e, n] = [180, 90, -180, -90];
        for (const [x, y] of pts) {
          w = Math.min(w, x);
          e = Math.max(e, x);
          s = Math.min(s, y);
          n = Math.max(n, y);
        }
        const km = Math.hypot((e - w) * 110.6, (n - s) * 111.3);
        const bearing =
          northRef.current || route.length < 2
            ? 0
            : smartBearing(travelBearing(route));
        // short trips get a tilt: up close the 3D city is information
        const pitch = !it ? 0 : km > 9 ? 0 : km > 4 ? 30 : 45;
        const cam = map.cameraForBounds(
          [
            [w, s],
            [e, n],
          ],
          {
            padding: { top: 160, bottom, left: 40, right: 72 },
            bearing,
            maxZoom: 15.5,
          },
        );
        if (cam)
          map.flyTo({
            ...cam,
            pitch,
            duration: ms,
            easing: inOut,
            curve: 1.3,
          });
      } else if (pts.length === 1) {
        // from the globe it is a long way down; take the time for it
        const far = map.getZoom() < 8;
        map.flyTo({
          center: pts[0],
          zoom: 14,
          pitch: 0,
          bearing: 0,
          duration: far ? 3600 : ms,
          curve: far ? 1.6 : 1.42,
          ...(far ? {} : { easing: inOut }),
        });
      }
    };
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: reframe on a new plan or when the sheet toggles
  useEffect(() => {
    if (!ready || stage || trip) return;
    if (result) moved.current = false;
    // coming back from the presentation onto a followed vehicle: stay there
    if (moved.current || useGL.getState().follow) return;
    const id = setTimeout(() => frameRef.current(), 520);
    return () => clearTimeout(id);
  }, [ready, result, from, to, collapsed, stage, shown, northUp]);

  // a new plan always takes the camera, even from a followed vehicle
  const lastResult = useRef(result);
  useEffect(() => {
    if (!result || result === lastResult.current) return;
    lastResult.current = result;
    if (useGL.getState().follow && !useGL.getState().stage) {
      setGL({ follow: null });
      const id = setTimeout(() => frameRef.current(), 520);
      return () => clearTimeout(id);
    }
  }, [result, setGL]);

  // after a manual pan or zoom, wait until you have looked, then come back
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent) return; // camera moves we made ourselves
      moved.current = true;
      clearTimeout(timer);
    };
    const end = (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent || !autoRef.current) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        const st = useGL.getState();
        if (st.stage || st.follow) return;
        // a trip resumes following; a plan stays where you put it (the
        // focus button frames it again)
        if (useApp.getState().trip || locateRef.current !== "off")
          moved.current = false;
      }, 6000);
    };
    map.on("movestart", start);
    map.on("moveend", end);
    return () => {
      clearTimeout(timer);
      map.off("movestart", start);
      map.off("moveend", end);
    };
  }, [ready]);

  // during a trip: a navigation camera
  const heading = useRef(0);
  const nextEvent: { leg: Leg; inMin: number } | null = useMemo(() => {
    if (!shown || tripPos == null) return null;
    const g = shown.legs.find(
      (x) => x.t0 > tripPos && x.kind !== "walk" && x.t0 - tripPos < 5 * 60_000,
    );
    const off = shown.legs.find(
      (x, i) =>
        i > 0 &&
        shown.legs[i - 1].kind === "ride" &&
        x.t0 > tripPos &&
        x.t0 - tripPos < 5 * 60_000,
    );
    const e = [g, off]
      .filter((x): x is Leg => !!x)
      .sort((a, b) => a.t0 - b.t0)[0];
    return e ? { leg: e, inMin: (e.t0 - tripPos) / 60_000 } : null;
  }, [shown, tripPos]);
  // The camera eases toward a target every frame instead of starting a new
  // easeTo on every clock tick: a tick used to cut the last zoom animation
  // short, which made the zoom stutter. The zoom target only changes when the
  // situation does (walk / wait / long ride / about to board), and your own
  // zoom is kept as an offset on top of it.
  const camGoal = useRef<{
    lng: number;
    lat: number;
    zoom: number;
    pitch: number;
    bearing: number;
  } | null>(null);
  const zoomBias = useRef(0);
  useEffect(() => {
    // not on a trip: "my location" follows the GPS dot
    if (!trip && real && fix && locate !== "off") {
      camGoal.current = {
        lng: fix.lng,
        lat: fix.lat,
        zoom: locate === "compass" ? 17 : 16,
        pitch: locate === "compass" ? 50 : 0,
        bearing: locate === "compass" ? (headingRef.current ?? 0) : 0,
      };
      return;
    }
    if (!me || !shown || tripPos == null) {
      camGoal.current = null;
      return;
    }
    const ahead = positionAt(shown, tripPos + 30_000);
    const d = Math.hypot(ahead.lat - me.lat, ahead.lng - me.lng);
    if (d > 2e-5) {
      const h = bearingTo(me, ahead);
      // turn only for a real change of direction, not every wiggle of the path
      if (angleDiff(h, heading.current) > 14) heading.current = h;
    }
    const leg =
      shown.legs.find((g) => tripPos >= g.t0 && tripPos < g.t1) ??
      shown.legs.at(-1);
    const soon = nextEvent && nextEvent.inMin < 2;
    let zoom = 16.4;
    let pitch = 55;
    if (soon) {
      zoom = 17.2;
      pitch = 62;
    } else if (leg?.kind === "ride" && leg.t1 - tripPos > 4 * 60_000) {
      zoom = 14.6;
      pitch = 45;
    } else if (leg?.kind === "wait") {
      zoom = 17;
      pitch = 50;
    }
    camGoal.current = {
      lng: me.lng,
      lat: me.lat,
      zoom,
      pitch,
      // live: the way you face (or travel, once moving) beats the plan's line
      bearing:
        real && headingRef.current != null
          ? headingRef.current
          : heading.current,
    };
  }, [me, shown, tripPos, nextEvent, trip, real, fix, locate]);
  const tripOn = !!trip;
  const camOn = tripOn || (real && locate !== "off");
  const recenter = () => {
    navigator.vibrate?.(8);
    moved.current = false;
    zoomBias.current = 0;
    setAway(false);
    setAuto(true);
    setGL({ follow: null });
    if (!useApp.getState().trip && real) setLocate("follow");
  };
  // a trip starts with you in the frame, the camera following
  useEffect(() => {
    void tripOn; // runs when a trip starts or ends
    moved.current = false;
    zoomBias.current = 0;
    setAway(false);
    if (tripOn) setAuto(true);
  }, [tripOn]);
  // navigation framing (like Google Maps): your dot sits in the lower part of
  // the free map, so most of the screen shows the road ahead
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || useGuide.getState().open) return;
    const h = map.getContainer().clientHeight;
    const free = Math.max(0, h - sheetPx);
    map.easeTo({
      padding: camOn
        ? {
            top: Math.round(free * (tripOn ? 0.38 : 0.1)),
            bottom: Math.min(sheetPx, h - 120),
            left: 0,
            right: 0,
          }
        : { top: 0, bottom: 0, left: 0, right: 0 },
      duration: 600,
      easing: inOut,
    });
  }, [ready, camOn, tripOn, sheetPx]);
  // during a trip the follower owns the zoom: the buttons shift its offset
  const zoomBy = (d: number) => {
    const map = mapRef.current;
    if (!map) return;
    const following =
      camOn &&
      autoRef.current &&
      !moved.current &&
      !useGL.getState().follow &&
      camGoal.current;
    navigator.vibrate?.(6);
    if (following) {
      zoomBias.current = Math.max(-6, Math.min(3, zoomBias.current + d));
      return;
    }
    // quick taps stack up: each one adds to where the zoom is heading
    // instead of restarting from wherever the last animation had got to
    const from =
      zoomTo.current != null && map.isZooming()
        ? zoomTo.current
        : map.getZoom();
    const z = Math.max(1, Math.min(19, Math.round((from + d) * 2) / 2));
    zoomTo.current = z;
    map.easeTo({
      zoom: z,
      duration: 380,
      easing: outCubic,
      // keep your dot in place while following it
      ...(camOn && camGoal.current
        ? {
            around: [camGoal.current.lng, camGoal.current.lat] as [
              number,
              number,
            ],
          }
        : {}),
    });
  };
  const zoomTo = useRef<number | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const done = () => {
      zoomTo.current = null;
    };
    // rotate close to north and let go: it clicks into north-up
    const snap = (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent) return;
      const b = map.getBearing();
      if (b !== 0 && Math.abs(b) < 8) {
        map.easeTo({ bearing: 0, duration: 260, easing: outCubic });
        navigator.vibrate?.(10);
      }
    };
    map.on("zoomend", done);
    map.on("rotateend", snap);
    return () => {
      map.off("zoomend", done);
      map.off("rotateend", snap);
    };
  }, [ready]);
  // pinch and wheel zoom around your position while the camera follows you
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const around = camOn ? { around: "center" as const } : undefined;
    map.touchZoomRotate.disable();
    map.touchZoomRotate.enable(around);
    map.scrollZoom.disable();
    map.scrollZoom.enable(around);
  }, [ready, camOn]);

  // ── the trip's halte and stations in 3D, with their real footbridges ─────
  const stopsInfo = useStopsInfo((st) => st.info);
  useEffect(() => {
    if (shown && !stopsInfo) void loadStopsInfo();
  }, [shown, stopsInfo]);
  const indoor = useIndoor((st) => st.file);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    // old phones: the walk animation and the trip list are enough
    if (lite) {
      showHalte3d(map, { boxes: EMPTY, jpo: EMPTY }, firstSymbol(map));
      return;
    }
    const trip = halteFC(shown, stopsInfo);
    let file: NetworkFile | null = null;
    let live = true;
    // every halte and station in view, from street zoom; rebuilt only when
    // the map stops moving
    const draw = () => {
      const z = map.getZoom();
      // facilities (footbridges) come with the first street-level look
      if (z >= 15.5 && !stopsInfo) void loadStopsInfo();
      const b = map.getBounds();
      const box: [number, number, number, number] = [
        b.getWest(),
        b.getSouth(),
        b.getEast(),
        b.getNorth(),
      ];
      // inside the stations and halte: real shells, generated interiors
      if (z >= 15.5 && !indoor) void loadIndoor();
      // close in over a station: step inside it
      const c = map.getCenter();
      const view = updateInside(indoor, z, c.lat, c.lng);
      const inside =
        z >= 15.5
          ? indoorFC(indoor, box, 12, view)
          : { solid: [], shell: [], labels: [], stops: new Set<string>() };
      const skip = new Set([...trip.ids, ...inside.stops]);
      // x-ray: the city's buildings go see-through around a station so its
      // inside shows
      const xray = view
        ? 0.07
        : inside.solid.length > 0 && z >= 16.3
          ? 0.28
          : 0.8;
      // (the walk animation sets its own)
      // (the walk animation sets its own, except inside)
      if (
        map.getLayer("building-3d") &&
        xray !==
          map.getPaintProperty("building-3d", "fill-extrusion-opacity") &&
        (view || !useGuide.getState().open)
      ) {
        map.setPaintProperty("building-3d", "fill-extrusion-opacity", xray);
      }
      const extra =
        z >= 15.5 && file
          ? stopsFC(
              file,
              stopsInfo,
              box,
              skip,
              60,
              // roadside poles (JakLingko, feeders) from closer in
              z >= 16.8,
            )
          : { boxes: [], jpo: [] };
      // a trip stop with an interior shows the interior, not the schematic
      const tripBoxes = trip.boxes.features.filter(
        (f) => !inside.stops.has(String(f.properties?.sid ?? "")),
      );
      showHalte3d(
        map,
        {
          boxes: {
            type: "FeatureCollection",
            features: [...tripBoxes, ...inside.solid, ...extra.boxes],
          },
          jpo: {
            type: "FeatureCollection",
            features: [...trip.jpo.features, ...extra.jpo],
          },
        },
        firstSymbol(map),
      );
      showIndoor(
        map,
        { type: "FeatureCollection", features: inside.shell },
        { type: "FeatureCollection", features: inside.labels },
        firstSymbol(map),
      );
    };
    draw();
    void localNetworkFile().then((f) => {
      if (!live || !f) return;
      file = f;
      draw();
    });
    // the walk's camera moves every frame: rebuild at most every 450 ms,
    // and once more when it settles
    let wait: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    const later = () => {
      clearTimeout(wait);
      const now = performance.now();
      if (now - last > 450) {
        last = now;
        draw();
      } else wait = setTimeout(draw, 180);
    };
    map.on("moveend", later);
    // a floor picked: redraw now
    const unsub = useInside.subscribe((st, prev) => {
      if (st.view && st.view.floor !== prev.view?.floor) draw();
    });
    return () => {
      live = false;
      clearTimeout(wait);
      unsub();
      map.off("moveend", later);
      useInside.setState({ view: null });
    };
  }, [ready, shown, stopsInfo, indoor, lite]);

  // ── stops around you (the "around you" card) ────────────────────────────
  const around = useAround((st) => st.data);
  const aroundFocus = useAround((st) => st.focus);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    showAround(map, shown ? null : (around?.stops ?? null));
  }, [ready, around, shown]);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !aroundFocus) return;
    map.flyTo({
      center: [aroundFocus.lng, aroundFocus.lat],
      zoom: Math.max(map.getZoom(), 16.5),
      duration: liteRef.current ? 0 : 900,
    });
  }, [ready, aroundFocus]);

  // ── layers the menu turns on and off ────────────────────────────────────
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    map.setProjection({ type: globe ? "globe" : "mercator" });
  }, [ready, globe]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the warning layers appear with the first warnings
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const vis = (id: string, on: boolean) => {
      if (map.getLayer(id))
        map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    };
    vis("building-3d", buildings);
    for (const l of map.getStyle().layers ?? [])
      if (/^poi/.test(l.id)) vis(l.id, poi);
    vis("w-warn", warnLayer);
    vis("w-warn-line", warnLayer);
  }, [ready, buildings, poi, warnLayer, warnings]);
  useEffect(() => {
    if (!camOn) zoomBias.current = 0;
  }, [camOn]);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !camOn) return;
    // your zoom (wheel, pinch, buttons) becomes the offset from the target
    let zooming = false;
    const zs = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent) zooming = true;
    };
    const ze = () => {
      if (!zooming) return;
      zooming = false;
      const g = camGoal.current;
      if (g)
        zoomBias.current = Math.max(-6, Math.min(3, map.getZoom() - g.zoom));
    };
    map.on("zoomstart", zs);
    map.on("zoomend", ze);
    // dragging lets go of the follow camera: look ahead at the next turns,
    // then Re-center brings it back
    const drag = (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent) return;
      moved.current = true;
      setAway(true);
      if (!useApp.getState().trip) setLocate("off");
    };
    map.on("dragstart", drag);
    let raf = 0;
    let last = performance.now();
    const tick = (ts: number) => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (ts - last) / 1000);
      last = ts;
      const g = camGoal.current;
      const st = useGL.getState();
      if (!g || !autoRef.current || st.stage || st.follow || moved.current)
        return;
      if (zooming || map.isMoving()) return;
      // time constants: position follows closely, zoom and tilt settle slowly
      const k = (tau: number) => 1 - Math.exp(-dt / tau);
      const c = map.getCenter();
      const z = map.getZoom();
      const p = map.getPitch();
      const b = map.getBearing();
      const tz = Math.max(3, Math.min(19, g.zoom + zoomBias.current));
      const tb = northRef.current ? 0 : g.bearing;
      const db = ((((tb - b + 180) % 360) + 360) % 360) - 180;
      const next = {
        center: [
          c.lng + (g.lng - c.lng) * k(0.35),
          c.lat + (g.lat - c.lat) * k(0.35),
        ] as [number, number],
        zoom: z + (tz - z) * k(0.9),
        pitch: p + ((northRef.current ? 0 : g.pitch) - p) * k(0.9),
        bearing: b + db * k(0.8),
      };
      // settled: don't redraw the map for nothing
      if (
        Math.abs(next.zoom - z) < 1e-3 &&
        Math.abs(db) < 0.05 &&
        Math.abs(next.pitch - p) < 0.05 &&
        Math.hypot(g.lng - c.lng, g.lat - c.lat) < 1e-7
      )
        return;
      // the halte film has the camera
      if (useGuide.getState().open) return;
      map.jumpTo(next);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      map.off("zoomstart", zs);
      map.off("zoomend", ze);
      map.off("dragstart", drag);
    };
  }, [ready, camOn]);

  // ── vehicles: trunk lines in the city view, your route's lines in focus ──
  const tRef = useRef(0);
  useEffect(() => {
    tRef.current = tripPos ?? 0;
  }, [tripPos]);
  const stretch = useMemo(
    () => (fleet ? focusOf(fleet, shown) : []),
    [fleet, shown],
  );
  const shownRef = useRef(shown);
  useEffect(() => {
    shownRef.current = shown;
  }, [shown]);
  const hasPlan = !!shown;
  const [board, setBoard] = useState<
    { id: string; route: number; etaSec: number; pattern: number }[]
  >([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: hasPlan switches between city view and route focus
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !fleet) return;
    const src = () => map.getSource("w-fleet") as GeoJSONSource | undefined;
    if (fleetMode === "off") {
      src()?.setData(EMPTY);
      return;
    }
    // with a plan on screen only that route's lines matter: its own buses
    // and trains, or none at all for an ojek or walking route
    const planned = fleetMode === "auto" && !!shownRef.current;
    const R = fleet.net.routes;
    const trunkList = [...fleet.net.patterns.keys()].filter((pi) => {
      const r = R[fleet.net.patterns[pi].route];
      return r.mode !== "transjakarta" || r.cat === "BRT";
    });
    const focus = planned
      ? [...new Set(stretch.map((s) => s.pattern))]
      : undefined;
    const firstLeg = stretch.length ? stretch[0].leg : -1;
    const atStop = stretch.filter((s) => s.leg === firstLeg);
    let rank = new Map<string, number>();
    let lastRank = 0;
    // the vehicle we already zoomed in on, and until when that move runs
    let folZoomed: string | null = null;
    let folBusy = 0;
    // a timer, not a frame loop: between updates the phone can sleep
    let timer = 0;
    let stopped = false;
    const schedule = (ms: number) => {
      clearTimeout(timer);
      if (!stopped)
        timer = window.setTimeout(() => tick(performance.now()), ms);
    };
    // how often to move the dots: far out a vehicle moves less than a pixel
    // a second, so every 2–3 s is plenty; up close about once a second.
    // Old phones (light mode) at half that rate.
    const period = () => {
      const fol = useGL.getState().follow;
      if ((useApp.getState().trip?.speed ?? 1) > 1) return 100;
      if (fol) return 250;
      const z = map.getZoom();
      const base = z < 11.5 ? 2500 : z < 13.5 ? 1500 : z < 15 ? 1000 : 700;
      return liteRef.current ? base * 2 : base;
    };
    // a pan or zoom asks for a fresh picture as soon as it ends
    const kick = () => schedule(30);
    map.on("moveend", kick);
    const onVis = () => {
      if (!document.hidden) schedule(30);
    };
    document.addEventListener("visibilitychange", onVis);
    const tick = (ts: number) => {
      // hidden tab: stop until it's visible again (onVis restarts)
      if (document.hidden) return;
      schedule(period());
      const fol = useGL.getState().follow;
      const fast = (useApp.getState().trip?.speed ?? 1) > 1;
      const z = map.getZoom();
      if (ts < folBusy) return;
      // while you drag, leave the worker alone (unless following)
      if (!fol && map.isMoving() && !useGL.getState().stage) return;
      const t = tRef.current || Date.now();
      if (atStop.length && ts - lastRank > 2000) {
        lastRank = ts;
        const arr = fleet.arrivals(t, atStop, 3600, 6);
        rank = new Map(arr.slice(0, 3).map((a, i) => [a.id, i + 1]));
        setBoard(arr);
      }
      if (planned && !focus?.length) {
        src()?.setData(EMPTY);
        return;
      }
      // the city view: trunk lines (rail + BRT) until you zoom into a street,
      // then every bus in view
      const only =
        focus ??
        (fleetMode === "trunk" || liteRef.current || z < 13.5
          ? trunkList
          : undefined);
      const b = map.getBounds();
      const all = fleet.at(t, {
        only,
        bbox: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
      });
      // every re-sent vehicle is re-tiled by the map's worker: merge the
      // branches of one line that run the same trip (same line within
      // ~40 m), then keep the ones nearest the middle of the screen
      const c = map.getCenter();
      const seen = new Set<string>();
      const vs = all
        .filter((v) => {
          if (v.id === fol || rank.has(v.id)) return true;
          const k = `${v.route}:${Math.round(v.lat * 2500)}:${Math.round(v.lng * 2500)}`;
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        })
        .map((v) => ({
          v,
          d:
            v.id === fol || rank.has(v.id)
              ? -1
              : (v.lat - c.lat) ** 2 + (v.lng - c.lng) ** 2,
        }))
        .sort((a, b2) => a.d - b2.d)
        .slice(0, focus ? 600 : liteRef.current ? 120 : 400)
        .map((x) => x.v);
      src()?.setData(vehicleFC(fleet, vs, rank, fol));
      if (fol && !useGL.getState().stage) {
        const v = vs.find((x) => x.id === fol);
        // the vehicle finished its run or is not on this route: let go
        if (!v) useGL.getState().set({ follow: null });
        else {
          const bb = map.getBearing();
          const first = folZoomed !== fol;
          folZoomed = fol;
          if (first) folBusy = ts + 720;
          map.easeTo({
            center: [v.lng, v.lat],
            zoom:
              folZoomed === fol ? map.getZoom() : Math.max(map.getZoom(), 15.5),
            pitch: 50,
            bearing:
              northRef.current || angleDiff(v.bearing, bb) < 20
                ? bb
                : v.bearing,
            duration: first ? 700 : fast ? 80 : 250,
            easing: (x) => x,
          });
        }
      }
    };
    schedule(0);
    return () => {
      stopped = true;
      clearTimeout(timer);
      map.off("moveend", kick);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [ready, fleet, fleetMode, stretch, hasPlan]);
  useEffect(() => {
    if (!stretch.length) setBoard([]);
  }, [stretch]);

  // the vehicle being followed: line, direction, next stop
  const [fv, setFv] = useState<FleetVehicle | null>(null);
  useEffect(() => {
    if (!follow || !fleet) {
      setFv(null);
      return;
    }
    const upd = () => {
      const [pi, dep] = follow.split(":").map(Number);
      const t = tRef.current || Date.now();
      setFv(fleet.place(pi, dep, wib(t).secOfDay));
    };
    upd();
    const id = setInterval(upd, 1000);
    return () => clearInterval(id);
  }, [follow, fleet]);

  const id = (en: string, idn: string) => (lang === "id" ? idn : en);
  // space between the top bar and the sheet for the control stack
  const room = boxH - Math.max(24, sheetPx + 14) - (trip ? 96 : 168);
  const coarse =
    typeof matchMedia !== "undefined" &&
    matchMedia("(pointer: coarse)").matches;
  const net = fleet?.net;
  const firstRide = shown?.legs.find((g) => g.kind === "ride");
  const rides = shown?.legs.filter((g) => g.kind === "ride") ?? [];
  const preps =
    result && (trip?.choice ?? choice) === "weatherAware"
      ? result.alerts.filter((a) => !a.covered).slice(0, 1)
      : [];
  const arriveRain = shown && to ? field.at(to.lat, to.lng, shown.arrive) : 0;
  // street-zoom details for the callouts
  const lastWalk = shown?.legs.findLast((g) => g.kind === "walk");
  const rideMore = (g: Leg | undefined) =>
    g?.kind === "ride" && g.via?.length
      ? `${g.stops ?? g.via.length} ${id("stops", "halte")} · ${id("next", "berikut")} ${g.via[0].name}${g.route?.headsign ? ` · → ${g.route.headsign}` : ""}`
      : undefined;
  const between = (a: Leg | undefined, b: Leg | undefined) => {
    if (!shown || !a || !b) return undefined;
    const mid = shown.legs.slice(
      shown.legs.indexOf(a) + 1,
      shown.legs.indexOf(b),
    );
    const walk = mid
      .filter((g) => g.kind === "walk")
      .reduce((n, g) => n + g.minutes, 0);
    const wait = mid
      .filter((g) => g.kind === "wait")
      .reduce((n, g) => n + g.minutes, 0);
    return `🚶 ${Math.max(1, Math.round(walk))} ${id("min", "mnt")} · ⏱ ${id("wait", "tunggu")} ~${Math.round(wait)} ${id("min", "mnt")}`;
  };
  const callouts = ready && !stage && !!shown && !follow;
  const nextRide = board[0];

  return (
    <div className="w-space relative h-full w-full overflow-hidden">
      <div ref={box} className="h-full w-full" />
      {!stage && (
        <MapHud
          map={ready ? mapRef.current : null}
          lang={lang}
          top={trip ? 64 : 150}
        />
      )}
      {!stage && <InsideBar lang={lang} top={trip ? 118 : 204} />}

      {/* callouts: the route explains itself on the map */}
      <div
        data-guide-hide
        className="pointer-events-none absolute inset-0 z-[4]"
      >
        {shown && to && (
          <Leader
            scope={leaders}
            at={[to.lng, to.lat]}
            show={callouts && (!trip || (nextEvent?.leg ?? null) === null)}
            dx={58}
            dy={-44}
          >
            <Card
              label={id("destination", "tujuan")}
              sub={`${id("arrive", "tiba")} ~${clock(shown.arrive)}${arriveRain >= 0.5 ? ` · ☂ ${arriveRain.toFixed(1)} mm/h` : ` · ${id("dry", "kering")}`}`}
              more={
                lastWalk && lastWalk.minutes >= 1
                  ? `🚶 ${Math.round(lastWalk.minutes)} ${id("min walk from", "mnt jalan dari")} ${lastWalk.from.name ?? id("the stop", "halte")}`
                  : undefined
              }
            >
              {to.name}
            </Card>
          </Leader>
        )}
        {firstRide && !trip && (
          <Leader
            scope={leaders}
            at={[firstRide.from.lng, firstRide.from.lat]}
            show={callouts}
            delay={0.15}
            dx={-58}
            dy={40}
          >
            <Card
              label={`${id("board", "naik")} ${firstRide.route?.short ?? ""}`}
              sub={
                nextRide && net
                  ? `${id("next", "berikut")} ${net.routes[nextRide.route].short} · ${nextRide.etaSec < 45 ? id("now", "sekarang") : `${Math.round(nextRide.etaSec / 60)} ${id("min", "mnt")}`}`
                  : firstRide.route?.headsign
                    ? `→ ${firstRide.route.headsign}`
                    : undefined
              }
              more={rideMore(firstRide)}
            >
              {firstRide.from.name}
            </Card>
          </Leader>
        )}
        {rides[1] && !trip && (
          <Leader
            scope={leaders}
            at={[rides[1].from.lng, rides[1].from.lat]}
            show={callouts}
            delay={0.3}
            dx={58}
            dy={44}
          >
            <Card
              tone="dark"
              label={`${id("transfer", "transit")} → ${rides[1].route?.short ?? ""}`}
              sub={between(rides[0], rides[1])}
              more={rideMore(rides[1])}
            >
              {rides[1].from.name}
            </Card>
          </Leader>
        )}
        {preps.map((a) => (
          <Leader
            key={`prep-${a.meetAt}`}
            scope={leaders}
            at={[a.prep.lng, a.prep.lat]}
            show={callouts}
            delay={0.45}
            dx={-58}
            dy={-48}
          >
            <Card
              tone="gold"
              label={`☂ ${id("raincoat here", "jas hujan di sini")}`}
              sub={`${id("rain from", "hujan mulai")} ${clock(a.meetAt)} · ${id("up to", "hingga")} ${a.peak.toFixed(0)} mm/h`}
            >
              {a.prep.name ?? id("before you go out", "sebelum keluar")}
            </Card>
          </Leader>
        ))}
        {trip && nextEvent && (
          <Leader
            key={`ev-${nextEvent.leg.t0}`}
            scope={leaders}
            at={[nextEvent.leg.from.lng, nextEvent.leg.from.lat]}
            show={!stage}
            dx={60}
            dy={-56}
          >
            <Card
              tone={nextEvent.inMin < 2 ? "gold" : "light"}
              label={
                nextEvent.leg.kind === "ride"
                  ? `${id("board", "naik")} ${nextEvent.leg.route?.short ?? ""}`
                  : nextEvent.leg.kind === "wait"
                    ? id("wait here", "tunggu di sini")
                    : id("get off here", "turun di sini")
              }
              sub={
                nextEvent.inMin < 0.5
                  ? id("now", "sekarang")
                  : `${id("in", "dalam")} ${Math.ceil(nextEvent.inMin)} ${id("min", "mnt")}`
              }
            >
              {nextEvent.leg.from.name ?? ""}
            </Card>
          </Leader>
        )}
      </div>

      {/* map controls: one quiet card with only what the moment needs.
          Zoom buttons are for mouse users (phones pinch); the compass shows
          up only once the map is turned, and taps back to north. */}
      {!stage && room >= 56 && (
        <div
          className="absolute right-3 z-[5] flex flex-col items-end gap-2 transition-[bottom] duration-300 ease-out"
          style={{ bottom: Math.max(24, sheetPx + 14) }}
        >
          <AnimatePresence>
            {(rotated || (trip && !northUp)) && room >= 150 && (
              <motion.button
                key="compass"
                type="button"
                initial={{ opacity: 0, scale: 0.6 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.6 }}
                transition={{ type: "spring", stiffness: 500, damping: 28 }}
                whileTap={{ scale: 0.85 }}
                aria-pressed={northUp}
                aria-label={id(
                  "North up / let the map turn",
                  "Utara di atas / biarkan peta berputar",
                )}
                onClick={() => {
                  const map = mapRef.current;
                  navigator.vibrate?.(8);
                  // on a trip the camera turns with you: this pins north
                  if (trip) setNorthUp((n) => !n);
                  map?.easeTo({
                    bearing: 0,
                    pitch: trip ? map.getPitch() : 0,
                    duration: 500,
                    easing: inOut,
                  });
                }}
                className="flex size-11 items-center justify-center rounded-full bg-white/90 text-slate-800 shadow-[0_6px_20px_rgba(15,23,42,.18)] ring-1 ring-black/5 backdrop-blur-md sm:size-10"
              >
                <span ref={needle} className="relative block transition-none">
                  <Navigation2 className="size-4.5 fill-rose-500 text-rose-500" />
                  <span className="-translate-x-1/2 absolute -top-2.5 left-1/2 text-[8px] font-black text-slate-500">
                    N
                  </span>
                </span>
              </motion.button>
            )}
          </AnimatePresence>
          <div className="flex flex-col divide-y divide-slate-200/80 overflow-visible rounded-2xl bg-white/90 text-slate-800 shadow-[0_6px_20px_rgba(15,23,42,.18)] ring-1 ring-black/5 backdrop-blur-md [&>*:first-child>button]:rounded-t-2xl [&>*:last-child]:rounded-b-2xl">
            <LayersButton lang={lang} />
            {real && (
              <motion.button
                type="button"
                whileTap={{ scale: 0.85 }}
                aria-pressed={locate !== "off"}
                aria-label={id(
                  "My location · tap again to turn with the compass",
                  "Lokasiku · ketuk lagi agar peta ikut kompas",
                )}
                title={
                  locate === "compass"
                    ? id("Following your heading", "Mengikuti arahmu")
                    : locate === "follow"
                      ? id(
                          "Following you · tap for compass",
                          "Mengikutimu · ketuk untuk kompas",
                        )
                      : id("Show my location", "Tampilkan lokasiku")
                }
                disabled={!fix}
                onClick={async () => {
                  const next =
                    locate === "off"
                      ? "follow"
                      : locate === "follow"
                        ? "compass"
                        : "off";
                  // iOS asks for the compass inside the tap
                  if (next === "compass" && compassState === "needs-permission")
                    await enableCompass();
                  moved.current = false;
                  setGL({ follow: null });
                  setLocate(next);
                  const map = mapRef.current;
                  if (next === "off" && map)
                    map.easeTo({
                      bearing: 0,
                      pitch: 0,
                      duration: 500,
                      easing: inOut,
                    });
                  else if (next === "follow" && map && fix)
                    map.flyTo({
                      center: [fix.lng, fix.lat],
                      zoom: Math.max(map.getZoom(), 15.5),
                      bearing: 0,
                      pitch: 0,
                      duration: 800,
                      easing: inOut,
                    });
                }}
                className={`flex size-11 items-center justify-center sm:size-10 hover:bg-slate-100 disabled:opacity-40 ${locate !== "off" ? "text-blue-600" : ""}`}
              >
                {locate === "compass" ? (
                  <Compass className="size-4.5" />
                ) : (
                  <Crosshair
                    className={`size-4.5 ${locate === "follow" ? "fill-blue-600/25" : ""}`}
                  />
                )}
              </motion.button>
            )}
            {shown && !trip && (
              <motion.button
                type="button"
                whileTap={{ scale: 0.85 }}
                aria-label={id("Show the whole route", "Lihat seluruh rute")}
                onClick={() => {
                  setGL({ follow: null });
                  setAuto(true);
                  moved.current = false;
                  frameRef.current();
                }}
                className="flex size-11 items-center justify-center hover:bg-slate-100 sm:size-10"
              >
                <Route className="size-4.5" />
              </motion.button>
            )}
          </div>
          {!coarse && room >= 150 && (
            <div className="flex flex-col divide-y divide-slate-200/80 overflow-hidden rounded-2xl bg-white/90 text-slate-800 shadow-[0_6px_20px_rgba(15,23,42,.18)] ring-1 ring-black/5 backdrop-blur-md">
              {(
                [
                  ["in", Plus, () => zoomBy(1)],
                  ["out", Minus, () => zoomBy(-1)],
                ] as const
              ).map(([k, Icon, fn]) => (
                <motion.button
                  key={k}
                  type="button"
                  whileTap={{ scale: 0.85 }}
                  aria-label={
                    k === "in"
                      ? id("Zoom in", "Perbesar")
                      : id("Zoom out", "Perkecil")
                  }
                  onClick={fn}
                  className="flex size-11 items-center justify-center hover:bg-slate-100 sm:size-10"
                >
                  <Icon className="size-4.5" />
                </motion.button>
              ))}
            </div>
          )}
        </div>
      )}
      {/* you dragged away to look ahead: one tap puts you back in the middle */}
      <AnimatePresence>
        {!stage && away && (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 12, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.9 }}
            transition={{ type: "spring", stiffness: 480, damping: 30 }}
            whileTap={{ scale: 0.92 }}
            onClick={recenter}
            className="absolute left-3 z-[5] flex items-center gap-2 rounded-full bg-white/95 px-4 py-2.5 text-sm font-semibold text-blue-600 shadow-[0_6px_20px_rgba(15,23,42,.2)] ring-1 ring-black/5 backdrop-blur-md"
            style={{ bottom: Math.max(24, sheetPx + 14) }}
          >
            <Navigation2 className="size-4 fill-blue-600" />
            {id("Re-center", "Pusatkan")}
          </motion.button>
        )}
      </AnimatePresence>
      {/* who reaches your stop first, and who comes after */}
      <AnimatePresence>
        {!stage && net && board.length > 0 && firstRide && (
          <motion.div
            key="board"
            ref={boardEl}
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ type: "spring", stiffness: 380, damping: 30 }}
            data-guide-hide
            className="pointer-events-auto absolute left-3 z-[5] max-w-[min(15rem,calc(100%-5.5rem))] rounded-xl bg-[#050b2e]/90 text-xs text-white shadow-lg backdrop-blur"
            style={{ top: trip ? 64 : 150 }}
          >
            {/* folded: one line, out of the way of the map */}
            <button
              type="button"
              onClick={() => setBoardOpen((o) => !o)}
              aria-expanded={boardOpen}
              className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left"
            >
              {(() => {
                const a = board[0];
                const r = net.routes[a.route];
                const eta = (x: { etaSec: number }) =>
                  x.etaSec < 45
                    ? id("now", "tiba")
                    : `${Math.round(x.etaSec / 60)}`;
                return (
                  <>
                    <span
                      className="shrink-0 rounded px-1 font-bold text-white"
                      style={{ background: r.color }}
                    >
                      {r.short}
                    </span>
                    <span className="font-bold tabular-nums">
                      {eta(a)}
                      {a.etaSec < 45 ? "" : ` ${id("min", "mnt")}`}
                    </span>
                    {board.length > 1 && (
                      <span className="truncate text-white/60 tabular-nums">
                        · {board.slice(1, 3).map(eta).join(" · ")}
                      </span>
                    )}
                    <ChevronDown
                      className={`ml-auto size-3.5 shrink-0 text-white/60 transition-transform ${boardOpen ? "rotate-180" : ""}`}
                    />
                  </>
                );
              })()}
            </button>
            {boardOpen && (
              <div className="border-t border-white/10 px-2 pt-1.5 pb-2">
                <p className="mb-1 truncate text-[10px] font-black tracking-[0.16em] text-[#33d6ff] uppercase">
                  {id("Coming to", "Menuju")} {firstRide.from.name}
                </p>
                <ul className="space-y-0.5">
                  <AnimatePresence initial={false}>
                    {board.slice(0, 4).map((a, i) => {
                      const r = net.routes[a.route];
                      return (
                        <motion.li
                          layout
                          key={a.id}
                          initial={{ opacity: 0, x: 12 }}
                          animate={{ opacity: 1, x: 0 }}
                          exit={{ opacity: 0, x: -12 }}
                          transition={{
                            type: "spring",
                            stiffness: 420,
                            damping: 32,
                          }}
                          className="flex items-center gap-1.5"
                        >
                          <span className="w-3 font-black text-[#33d6ff] italic tabular-nums">
                            {i + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => setGL({ follow: a.id })}
                            className="slant px-1 font-bold text-white"
                            style={{ "--sl-bg": r.color } as CSSProperties}
                          >
                            {r.short}
                          </button>
                          <span className="ml-auto font-bold tabular-nums">
                            {a.etaSec < 45
                              ? id("now", "tiba")
                              : `${Math.round(a.etaSec / 60)} ${id("min", "mnt")}`}
                          </span>
                        </motion.li>
                      );
                    })}
                  </AnimatePresence>
                </ul>
                <p className="mt-1 text-[10px] text-slate-400">
                  {id(
                    "schedule estimate · tap to follow",
                    "perkiraan jadwal · ketuk untuk ikuti",
                  )}
                </p>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {fv && net && (
          <motion.div
            key="follow"
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ type: "spring", stiffness: 400, damping: 30 }}
            className="pointer-events-auto absolute top-[150px] left-1/2 z-[5] flex -translate-x-1/2 slant items-center gap-2 py-1.5 pr-1.5 pl-3 text-xs text-[#050b2e] [--sl-sh:5px_5px_0_#1546ff]"
          >
            <span className="flex items-center gap-2">
              <span
                className="slant px-1 font-bold text-white"
                style={
                  { "--sl-bg": net.routes[fv.route].color } as CSSProperties
                }
              >
                {net.routes[fv.route].short}
              </span>
              <span className="max-w-52 truncate font-semibold">
                → {net.patterns[fv.pattern].headsign} · {id("next", "berikut")}{" "}
                {net.stops.name[net.patterns[fv.pattern].stops[fv.next]]}
              </span>
              <button
                type="button"
                aria-label={id("Stop following", "Berhenti mengikuti")}
                onClick={() => setGL({ follow: null })}
                className="p-1 hover:bg-[#050b2e]/10"
              >
                <X className="size-3.5" />
              </button>
            </span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
