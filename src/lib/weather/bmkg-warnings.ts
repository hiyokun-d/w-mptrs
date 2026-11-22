import "server-only";

// BMKG "Peringatan Dini Cuaca" (nowcast early warnings), public and keyless.
//   RSS   https://www.bmkg.go.id/alerts/nowcast/id      one item per province
//   CAP   …/<id>_alert.xml                              polygons + valid time
// Only warnings that reach the Jabodetabek box are kept. They are observed,
// short-range calls (radar + forecaster), so in the rainy season they catch
// convective storms the 15-minute model grid smooths away.

const RSS = "https://www.bmkg.go.id/alerts/nowcast/id";
// provinces that touch Jabodetabek
const PROVINCES = ["DKI Jakarta", "Jawa Barat", "Banten"];
// the routing box, a little wider so storms at the edge still show
const BOX = { lat0: -6.8, lat1: -5.85, lng0: 106.3, lng1: 107.3 };
const TTL_MS = 5 * 60_000;

export interface Warning {
  id: string;
  event: string;
  headline: string;
  /** from the English feed, when BMKG publishes it */
  headlineEn?: string;
  descriptionEn?: string;
  /** CAP severity: Minor · Moderate · Severe · Extreme */
  severity: string;
  /** ms since epoch */
  effective: number;
  expires: number;
  /** representative rain rate inside the polygons (mm/h) */
  mmh: number;
  /** kecamatan names named in the warning, when listed */
  areas: string[];
  /** rings of [lat, lng] */
  polygons: [number, number][][];
  link: string;
  infographic?: string;
}

let cache: { list: Warning[]; at: number } | null = null;
let inflight: Promise<Warning[]> | null = null;

export async function getWarnings(): Promise<Warning[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.list;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const list = await load();
      cache = { list, at: Date.now() };
      return list;
    } catch (e) {
      console.warn("[bmkg] warnings unavailable:", e);
      // keep showing the last good list rather than nothing
      return cache?.list.filter((w) => w.expires > Date.now()) ?? [];
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

const tag = (xml: string, name: string) =>
  xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]?.trim() ?? "";

async function load(): Promise<Warning[]> {
  const res = await fetch(RSS, {
    signal: AbortSignal.timeout(10_000),
    next: { revalidate: 300 },
  });
  if (!res.ok) throw new Error(`BMKG RSS ${res.status}`);
  const rss = await res.text();
  const links = [...rss.matchAll(/<item>([\s\S]*?)<\/item>/g)]
    .map((m) => ({ title: tag(m[1], "title"), link: tag(m[1], "link") }))
    .filter((i) => PROVINCES.some((p) => i.title.includes(p)) && i.link)
    .map((i) => i.link);
  const caps = await Promise.all(
    links.map(async (link) => {
      try {
        const get = (u: string) =>
          fetch(u, {
            signal: AbortSignal.timeout(10_000),
            next: { revalidate: 300 },
          }).then((r) => (r.ok ? r.text() : ""));
        // the English CAP shares the code; it only adds the words
        const [id, en] = await Promise.all([
          get(link),
          get(link.replace("/nowcast/id/", "/nowcast/en/")).catch(() => ""),
        ]);
        const w = id ? parseCap(id, link) : null;
        if (w && en) {
          w.headlineEn = tag(en, "headline") || undefined;
          w.descriptionEn =
            tag(en, "description").split("\n")[0]?.trim() || undefined;
        }
        return w;
      } catch {
        return null;
      }
    }),
  );
  const now = Date.now();
  return caps.filter(
    (w): w is Warning => !!w && w.expires > now && w.polygons.length > 0,
  );
}

function parseCap(xml: string, link: string): Warning | null {
  const event = tag(xml, "event");
  const description = tag(xml, "description");
  const effective = Date.parse(tag(xml, "effective"));
  const expires = Date.parse(tag(xml, "expires"));
  if (!Number.isFinite(effective) || !Number.isFinite(expires)) return null;
  const polygons = [...xml.matchAll(/<polygon>([\s\S]*?)<\/polygon>/g)]
    .map((m) =>
      m[1]
        .trim()
        .split(/\s+/)
        .map((pair) => pair.split(",").map(Number) as [number, number])
        .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b)),
    )
    .filter(
      (ring) =>
        ring.length >= 3 &&
        ring.some(
          ([lat, lng]) =>
            lat >= BOX.lat0 &&
            lat <= BOX.lat1 &&
            lng >= BOX.lng0 &&
            lng <= BOX.lng1,
        ),
    );
  const list = description.match(/khususnya di ([^.]+)\./)?.[1] ?? "";
  return {
    id: tag(xml, "identifier") || link,
    event,
    headline: tag(xml, "headline"),
    severity: tag(xml, "severity"),
    effective,
    expires,
    mmh: eventRate(`${event} ${tag(xml, "headline")}`),
    areas: list
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    polygons,
    link,
    infographic: tag(xml, "web") || undefined,
  };
}

/** BMKG wording → a representative rate (BMKG hourly categories, mm/h) */
function eventRate(text: string): number {
  const s = text.toLowerCase();
  if (s.includes("sangat lebat") || s.includes("ekstrem")) return 25;
  if (s.includes("lebat")) return 12;
  if (s.includes("sedang")) return 6;
  if (s.includes("ringan")) return 2;
  // thunderstorm / strong wind wording without a rain word
  return s.includes("petir") ? 8 : 4;
}

/** ray casting on a [lat, lng] ring */
export function inRing(ring: [number, number][], lat: number, lng: number) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [yi, xi] = ring[i];
    const [yj, xj] = ring[j];
    if (
      yi > lat !== yj > lat &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
    )
      inside = !inside;
  }
  return inside;
}

export function warningAt(
  list: Warning[],
  lat: number,
  lng: number,
  t = Date.now(),
): Warning | null {
  let best: Warning | null = null;
  for (const w of list) {
    if (t < w.effective - 30 * 60_000 || t > w.expires) continue;
    if (!w.polygons.some((r) => inRing(r, lat, lng))) continue;
    if (!best || w.mmh > best.mmh) best = w;
  }
  return best;
}
