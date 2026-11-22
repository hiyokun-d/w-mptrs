// Real clouds over the whole globe, from NASA GIBS (free, no key).
//
// Two satellite feeds, both turned into white, see-through cloud tiles in the
// browser as each tile loads (an ImageBitmap; nothing runs per frame):
//   - base: yesterday's VIIRS true-colour mosaic, the whole Earth once a day.
//     Clouds are the bright, colourless pixels (sea is dark, land is coloured).
//   - live: 10-minute geostationary infrared (band 13). Himawari sees Asia and
//     Indonesia, GOES-East and GOES-West the Americas. Cold cloud tops are
//     bright in the infrared; the coloured pixels are the coldest, tallest
//     storm tops (cumulonimbus).
// Far out you see the planet's weather; zooming in, these fade into the
// procedural clouds drawn from Jakarta's forecast (clouds.ts).

import { addProtocol, type Map as GLMap } from "maplibre-gl";

const GIBS = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best";
let registered = false;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function register() {
  if (registered) return;
  registered = true;
  // wsat://ir/<https url without scheme> or wsat://tc/<…>
  addProtocol("wsat", async (params, abort) => {
    const [, kind, ...rest] = params.url.split("/").filter(Boolean);
    const res = await fetch(`https://${rest.join("/")}`, {
      signal: abort.signal,
    });
    if (!res.ok) throw new Error(`GIBS ${res.status}`);
    const bmp = await createImageBitmap(await res.blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return { data: bmp };
    ctx.drawImage(bmp, 0, 0);
    const img = ctx.getImageData(0, 0, c.width, c.height);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      const hi = Math.max(r, g, b);
      const lo = Math.min(r, g, b);
      let a: number;
      if (d[i + 3] === 0) a = 0;
      else if (kind === "ir")
        // coloured = the coldest tops; grey = brighter is colder, higher cloud
        a = hi - lo > 40 ? 0.95 : smooth(140, 225, r) * 0.9;
      // true colour: white and colourless is cloud; snow and salt flats
      // pass too, which from orbit is fair enough
      else a = smooth(150, 225, lo) * (1 - smooth(18, 50, hi - lo)) * 0.85;
      // a hint of shade on thin cloud keeps the edges soft on the pale map
      const shade = 236 + Math.round(19 * a);
      d[i] = shade;
      d[i + 1] = shade;
      d[i + 2] = Math.min(255, shade + 4);
      d[i + 3] = Math.round(a * 255);
    }
    ctx.putImageData(img, 0, 0);
    return { data: await createImageBitmap(c) };
  });
}

const yesterday = () =>
  new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

const SOURCES: {
  id: string;
  kind: "ir" | "tc";
  layer: string;
  matrix: string;
  ext: string;
  time: () => string;
  bounds?: [number, number, number, number];
}[] = [
  {
    id: "w-sat-tc",
    kind: "tc",
    layer: "VIIRS_NOAA20_CorrectedReflectance_TrueColor",
    matrix: "GoogleMapsCompatible_Level9",
    ext: "jpg",
    time: yesterday,
  },
  {
    id: "w-sat-him",
    kind: "ir",
    layer: "Himawari_AHI_Band13_Clean_Infrared",
    matrix: "GoogleMapsCompatible_Level6",
    ext: "png",
    time: () => "default",
    bounds: [70, -81, 180, 81],
  },
  {
    id: "w-sat-ge",
    kind: "ir",
    layer: "GOES-East_ABI_Band13_Clean_Infrared",
    matrix: "GoogleMapsCompatible_Level6",
    ext: "png",
    time: () => "default",
    bounds: [-150, -81, 5, 81],
  },
  {
    id: "w-sat-gw",
    kind: "ir",
    layer: "GOES-West_ABI_Band13_Clean_Infrared",
    matrix: "GoogleMapsCompatible_Level6",
    ext: "png",
    time: () => "default",
    bounds: [-180, -81, -100, 81],
  },
];

/** the planet's clouds: strong from orbit, gone by city zoom */
const OPACITY = [
  "interpolate",
  ["linear"],
  ["zoom"],
  2,
  0.95,
  5,
  0.8,
  7,
  0.35,
  8.5,
  0,
] as const;

export function showSatClouds(map: GLMap, on: boolean, before?: string) {
  if (!on) {
    for (const s of SOURCES)
      if (map.getLayer(s.id)) map.setLayoutProperty(s.id, "visibility", "none");
    return;
  }
  register();
  for (const s of SOURCES) {
    if (!map.getSource(s.id))
      map.addSource(s.id, {
        type: "raster",
        tiles: [
          `wsat://${s.kind}/${GIBS.replace("https://", "")}/${s.layer}/default/${s.time()}/${s.matrix}/{z}/{y}/{x}.${s.ext}`,
        ],
        tileSize: 256,
        // the clouds are gone by z 8.5; tiles past z 6 would be wasted
        maxzoom: 6,
        ...(s.bounds ? { bounds: s.bounds } : {}),
        attribution: "Clouds: NASA GIBS (VIIRS, Himawari, GOES)",
      });
    if (!map.getLayer(s.id))
      map.addLayer(
        {
          id: s.id,
          type: "raster",
          source: s.id,
          maxzoom: 8.5,
          paint: {
            "raster-opacity": OPACITY as unknown as number,
            "raster-fade-duration": 300,
            "raster-resampling": "linear",
          },
        },
        before && map.getLayer(before) ? before : undefined,
      );
    map.setLayoutProperty(s.id, "visibility", "visible");
  }
}
