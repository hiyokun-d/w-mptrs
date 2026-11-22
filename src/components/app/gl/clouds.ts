// The cloud layer: three decks of procedural cloud drawn from real cover.
//
// Each deck is a tileable fractal-noise texture, thresholded by that deck's
// cover (more cover → more of the noise counts as cloud), drifting with the
// wind at its own speed: low cumulus slowest and lumpy, cirrus fastest and
// stretched into streaks. Where CAPE is high the low deck turns into dark
// cumulonimbus cores. A small canvas is redrawn ~8 times a second and handed
// to MapLibre as an image, so it costs about as much as the rain overlay.

import type { CloudGrid } from "@/lib/weather/clouds";

const N = 128; // noise texture size (tiles seamlessly)

function hash(x: number, y: number, seed: number) {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** tileable value-noise fBm in [0, 1] */
function fbm(seed: number, octaves: number, stretch = 1): Float32Array {
  const out = new Float32Array(N * N);
  let amp = 0.5;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    const cells = 4 << o;
    const step = N / cells;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const gx = x / step;
        const gy = y / step / stretch;
        const x0 = Math.floor(gx);
        const y0 = Math.floor(gy);
        const fx = gx - x0;
        const fy = gy - y0;
        const cy = Math.max(1, Math.round(cells / stretch));
        const v = (ix: number, iy: number) =>
          hash(((ix % cells) + cells) % cells, ((iy % cy) + cy) % cy, seed + o);
        const sx = fx * fx * (3 - 2 * fx);
        const sy = fy * fy * (3 - 2 * fy);
        const a = v(x0, y0) + (v(x0 + 1, y0) - v(x0, y0)) * sx;
        const b = v(x0, y0 + 1) + (v(x0 + 1, y0 + 1) - v(x0, y0 + 1)) * sx;
        out[y * N + x] += amp * (a + (b - a) * sy);
      }
    }
    total += amp;
    amp *= 0.5;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

interface Deck {
  tex: Float32Array;
  key: "low" | "mid" | "high";
  /** drift relative to the steering wind */
  speed: number;
  /** pixels of map per texture pixel */
  scale: number;
  color: [number, number, number];
  alpha: number;
}

export class CloudPainter {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private img: ImageData;
  private decks: Deck[];
  constructor(
    readonly W: number,
    readonly H: number,
    /** the bbox the canvas covers */
    readonly box: { lat0: number; lat1: number; lng0: number; lng1: number },
  ) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = W;
    this.canvas.height = H;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d context");
    this.ctx = ctx;
    this.img = ctx.createImageData(W, H);
    this.decks = [
      {
        tex: fbm(7, 4, 2.6),
        key: "high",
        speed: 2.2,
        scale: 1.6,
        color: [255, 255, 255],
        alpha: 0.38,
      },
      {
        tex: fbm(3, 4),
        key: "mid",
        speed: 1.4,
        scale: 1.2,
        color: [236, 241, 250],
        alpha: 0.5,
      },
      {
        tex: fbm(11, 5),
        key: "low",
        speed: 1,
        scale: 0.9,
        color: [250, 252, 255],
        alpha: 0.72,
      },
    ];
  }

  /** bilinear sample of a grid field at a canvas pixel */
  private field(g: CloudGrid, f: number[], lat: number, lng: number) {
    const fi = Math.min(g.nLat - 1.001, Math.max(0, (lat - g.lat0) / g.d));
    const fj = Math.min(g.nLng - 1.001, Math.max(0, (lng - g.lng0) / g.d));
    const i = Math.floor(fi);
    const j = Math.floor(fj);
    const a = fi - i;
    const b = fj - j;
    const at = (ii: number, jj: number) => f[ii * g.nLng + jj];
    return (
      at(i, j) * (1 - a) * (1 - b) +
      at(i + 1, j) * a * (1 - b) +
      at(i, j + 1) * (1 - a) * b +
      at(i + 1, j + 1) * a * b
    );
  }

  /** cover fields at canvas resolution, computed once per grid */
  private cache: {
    g: CloudGrid;
    cov: Record<string, Float32Array>;
    cape: Float32Array;
  } | null = null;
  private prepare(g: CloudGrid) {
    if (this.cache?.g === g) return this.cache;
    const { W, H, box } = this;
    const cov: Record<string, Float32Array> = {
      low: new Float32Array(W * H),
      mid: new Float32Array(W * H),
      high: new Float32Array(W * H),
    };
    const cape = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      const lat = box.lat1 - ((y + 0.5) / H) * (box.lat1 - box.lat0);
      for (let x = 0; x < W; x++) {
        const lng = box.lng0 + ((x + 0.5) / W) * (box.lng1 - box.lng0);
        const k = y * W + x;
        cov.low[k] = this.field(g, g.low, lat, lng) / 100;
        cov.mid[k] = this.field(g, g.mid, lat, lng) / 100;
        cov.high[k] = this.field(g, g.high, lat, lng) / 100;
        cape[k] = this.field(g, g.cape, lat, lng);
      }
    }
    this.cache = { g, cov, cape };
    return this.cache;
  }

  /** draw the decks at time `sec`; returns the canvas */
  paint(g: CloudGrid, sec: number): HTMLCanvasElement {
    const { W, H } = this;
    const { cov, cape } = this.prepare(g);
    const d = this.img.data;
    d.fill(0);
    // km across the canvas → texture pixels per second of drift
    const kmW = (this.box.lng1 - this.box.lng0) * 110;
    const pxPerKm = W / kmW;
    for (const deck of this.decks) {
      const c = cov[deck.key];
      // a visible, unhurried drift: real speed × 40, so a demo shows motion
      const ox = (g.windE * deck.speed * pxPerKm * sec * 40) / 3600;
      const oy = (-g.windN * deck.speed * pxPerKm * sec * 40) / 3600;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const k = y * W + x;
          const cover = c[k];
          if (cover < 0.03) continue;
          const tx = (((((x - ox) / deck.scale) % N) + N) % N) | 0;
          const ty = (((((y - oy) / deck.scale) % N) + N) % N) | 0;
          const n = deck.tex[ty * N + tx];
          // more cover → lower threshold → more of the noise becomes cloud
          const edge = 1 - cover;
          const t = Math.min(1, Math.max(0, (n - edge * 0.85) / 0.22));
          if (t <= 0) continue;
          let a = t * deck.alpha;
          let [r, gg, b] = deck.color;
          if (deck.key === "low" && cape[k] > 1200) {
            // towering cumulonimbus: thick, dark-bellied cores
            const storm = Math.min(1, (cape[k] - 1200) / 1800) * t;
            r -= 120 * storm;
            gg -= 110 * storm;
            b -= 80 * storm;
            a = Math.min(0.9, a + 0.25 * storm);
          }
          const i = k * 4;
          // "over" composite on premultiplied-ish values
          const ia = d[i + 3] / 255;
          const oa = a + ia * (1 - a);
          if (oa <= 0) continue;
          d[i] = (r * a + d[i] * ia * (1 - a)) / oa;
          d[i + 1] = (gg * a + d[i + 1] * ia * (1 - a)) / oa;
          d[i + 2] = (b * a + d[i + 2] * ia * (1 - a)) / oa;
          d[i + 3] = oa * 255;
        }
      }
    }
    this.ctx.putImageData(this.img, 0, 0);
    return this.canvas;
  }
}
