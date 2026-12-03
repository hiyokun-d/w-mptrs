// The Dryline mark (public/icon.svg), drawn from the conditions around you.
// One pure function so the same picture is the in-app logo, the browser tab
// icon and the first-paint splash. It's an umbrella, so it behaves like one:
//
//   rain      drops (3 / 5 / 7, longer when heavier), splashes off the
//             canopy, a puddle with ripples when it pours
//   wind      the umbrella leans into it and the rain slants with it (from
//             the side the wind comes from); gusts streak by when it's dry;
//             a storm (≥ 40 km/h) blows it inside out
//   thunder   a bolt and a flash (BMKG "petir" / high CAPE with rain)
//   sky       day, dusk, night with moon and stars; clouds drift over the
//             sun; mist when it's humid and still; heat shimmer when hot;
//             a rainbow right after the rain stops (daytime)
//   you       planning: the umbrella bobs, its ribs turn
//             walking: you step along, footprints behind
//             waiting: a little clock ticks around you
//             riding: the umbrella is furled, you're in a bus window
//             arrived: furled, green, sparkles
//   app       BMKG warning (red ring), a felt earthquake (it trembles),
//             low battery (it droops), offline (grey, dashed)

export type TripPhase = "none" | "walk" | "wait" | "ride" | "arrived";

export interface MarkState {
  /** rain where you are, mm/h */
  rain: number;
  /** wind, km/h */
  wind: number;
  /** +1 the wind blows to the right (from the west), −1 to the left */
  windSide: 1 | -1;
  /** hour in Jakarta, 0–23 */
  hour: number;
  /** feels-like temperature, °C (null: unknown) */
  feels: number | null;
  humidity: number | null;
  /** cloud cover %, 0–100 */
  cloud: number;
  thunder: boolean;
  /** it rained in the last half hour and has just stopped */
  rainbow: boolean;
  loading: boolean;
  offline: boolean;
  alert: boolean;
  quake: boolean;
  lowBattery: boolean;
  trip: TripPhase;
}

export const DEFAULT_MARK: MarkState = {
  rain: 0,
  wind: 0,
  windSide: 1,
  hour: 12,
  feels: null,
  humidity: null,
  cloud: 0,
  thunder: false,
  rainbow: false,
  loading: false,
  offline: false,
  alert: false,
  quake: false,
  lowBattery: false,
  trip: "none",
};

const isNight = (h: number) => h >= 19 || h < 5;
const isDusk = (h: number) => (h >= 17 && h < 19) || (h >= 5 && h < 7);

/** the sky behind the umbrella: [top, bottom] */
export function markSky(s: MarkState): [string, string] {
  if (s.offline) return ["#64748b", "#475569"];
  const night = isNight(s.hour);
  let sky: [string, string] = night
    ? ["#0b1e3f", "#1e3a8a"]
    : isDusk(s.hour)
      ? ["#7c3aed", "#f97316"]
      : ["#0284c7", "#0ea5e9"];
  if (s.thunder) sky = night ? ["#020617", "#1e1b4b"] : ["#1e293b", "#3730a3"];
  else if (s.rain >= 10)
    sky = night ? ["#0f172a", "#1e293b"] : ["#334155", "#475569"];
  else if (s.rain >= 5 && !night) sky = ["#0369a1", "#475569"];
  else if (!night && s.feels != null && s.feels >= 34 && s.rain < 0.5)
    sky = ["#0ea5e9", "#fb923c"];
  return sky;
}

const band = (r: number) => (r < 0.5 ? 0 : r < 5 ? 1 : r < 10 ? 2 : 3);

/** a coarse key: the mark only needs redrawing when this changes */
export function markKey(s: MarkState): string {
  const tod = isNight(s.hour) ? "n" : isDusk(s.hour) ? "d" : "D";
  const hot = s.feels != null && s.feels >= 34 ? 1 : 0;
  const mist = s.humidity != null && s.humidity >= 92 && s.rain < 0.5 ? 1 : 0;
  return [
    band(s.rain),
    Math.min(4, Math.floor(s.wind / 10)),
    s.windSide,
    tod,
    hot,
    mist,
    s.cloud >= 70 ? 1 : 0,
    +s.thunder,
    +s.rainbow,
    +s.loading,
    +s.offline,
    +s.alert,
    +s.quake,
    +s.lowBattery,
    s.trip,
  ].join("");
}

// ── pieces ──────────────────────────────────────────────────────────────────

const CANOPY =
  "M136 250A120 120 0 0 1 376 250a30 20 0 0 0-60 0a30 20 0 0 0-60 0a30 20 0 0 0-60 0a30 20 0 0 0-60 0z";
const INSIDE_OUT = "M128 150Q256 330 384 150Q320 196 256 192Q192 196 128 150z";
const FURLED = "M256 112L284 300Q256 312 228 300z";
const HANDLE = "M256 250v120a34 34 0 0 1-68 0";

export function markSvg(s: MarkState, uid = "m", animated = true): string {
  const [top, bottom] = markSky(s);
  const night = isNight(s.hour);
  const dry = s.rain < 0.5;
  const b = band(s.rain);
  const drops = [0, 3, 5, 7][b];
  const len = [0, 30, 40, 54][b];
  const storm = s.wind >= 40 && !s.offline;
  const furled = s.trip === "ride" || s.trip === "arrived";
  const hot = !night && dry && s.feels != null && s.feels >= 34;
  const mist = dry && s.humidity != null && s.humidity >= 92 && s.wind < 12;
  // the wind pushes the rain sideways and leans the umbrella into it
  const slant = Math.min(28, s.wind * 0.9) * s.windSide;
  const tilt =
    (Math.min(16, s.wind * 0.45) + (s.lowBattery ? 10 : 0)) * s.windSide;
  const a = (c: string) => (animated && c ? ` class="${c}"` : "");
  const P: string[] = [];

  P.push(
    `<defs><linearGradient id="${uid}g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient>`,
    `<clipPath id="${uid}c"><rect width="512" height="512" rx="112"/></clipPath></defs>`,
    `<g clip-path="url(#${uid}c)"${a(s.quake ? "w-mark-quake" : "")}>`,
    `<rect width="512" height="512" fill="url(#${uid}g)"/>`,
  );

  // sky: stars, moon / sun, clouds, rainbow
  if (night && !s.offline && b < 2 && !s.thunder)
    for (const [x, y, r, k] of [
      [92, 70, 5, 0],
      [438, 210, 4, 1],
      [70, 300, 3, 2],
      [120, 170, 3, 3],
      [450, 70, 4, 4],
      [300, 52, 3, 5],
    ])
      P.push(
        `<circle cx="${x}" cy="${y}" r="${r}" fill="#e0f2fe"${a("w-mark-twinkle")} style="--i:${k}"/>`,
      );
  if (dry && !s.offline) {
    if (night)
      P.push(
        `<circle cx="384" cy="110" r="40" fill="#fef9c3"/><circle cx="402" cy="96" r="36" fill="${top}"/>`,
      );
    else {
      const r = hot ? 44 : 36;
      P.push(`<g${a("w-mark-sun")} style="transform-origin:384px 110px">`);
      for (let k = 0; k < 8; k++) {
        const t = (k * Math.PI) / 4;
        P.push(
          `<line x1="${(384 + (r + 14) * Math.cos(t)).toFixed(1)}" y1="${(110 + (r + 14) * Math.sin(t)).toFixed(1)}" x2="${(384 + (r + 32) * Math.cos(t)).toFixed(1)}" y2="${(110 + (r + 32) * Math.sin(t)).toFixed(1)}" stroke="#fde047" stroke-width="12" stroke-linecap="round"/>`,
        );
      }
      P.push(`<circle cx="384" cy="110" r="${r}" fill="#fde047"/></g>`);
    }
    // clouds drift across the sun / moon
    if (s.cloud >= 70)
      P.push(
        `<g${a("w-mark-cloud")} fill="#f1f5f9" opacity=".92"><circle cx="350" cy="130" r="30"/><circle cx="392" cy="118" r="38"/><circle cx="432" cy="134" r="26"/><rect x="330" y="130" width="120" height="30" rx="15"/></g>`,
      );
    if (s.rainbow && !night)
      P.push(
        `<g fill="none" stroke-width="14" opacity=".75">${[
          "#ef4444",
          "#f97316",
          "#facc15",
          "#22c55e",
          "#3b82f6",
          "#8b5cf6",
        ]
          .map(
            (c, i) =>
              `<path d="M${40 + i * 14} 470A${216 - i * 14} ${216 - i * 14} 0 0 1 ${472 - i * 14} 470" stroke="${c}"/>`,
          )
          .join("")}</g>`,
      );
  } else if (!dry && s.cloud >= 40 && !s.offline)
    P.push(
      `<g fill="#cbd5e1" opacity=".5"><circle cx="110" cy="70" r="40"/><circle cx="170" cy="56" r="48"/><circle cx="380" cy="62" r="44"/><circle cx="440" cy="76" r="36"/></g>`,
    );

  // thunder: a bolt and the sky flashing
  if (s.thunder && !s.offline)
    P.push(
      `<rect width="512" height="512" fill="#fff" opacity="0"${a("w-mark-flash")}/>`,
      `<path d="M150 40L112 132h34l-24 82 78-110h-38l26-64z" fill="#fde047"${a("w-mark-bolt")}/>`,
    );

  // heat shimmer, mist, gusts
  if (hot)
    for (let k = 0; k < 3; k++)
      P.push(
        `<path d="M${120 + k * 100} 470q15-14 0-28t0-28" fill="none" stroke="#fed7aa" stroke-width="8" stroke-linecap="round" opacity=".7"${a("w-mark-heat")} style="--i:${k}"/>`,
      );
  if (mist)
    for (let k = 0; k < 3; k++)
      P.push(
        `<rect x="${60 + k * 40}" y="${300 + k * 44}" width="${300 - k * 30}" height="14" rx="7" fill="#e2e8f0" opacity=".35"${a("w-mark-mist")} style="--i:${k}"/>`,
      );
  if (dry && s.wind >= 20 && !s.offline)
    for (let k = 0; k < 3; k++)
      P.push(
        `<path d="M${s.windSide > 0 ? 40 : 472} ${170 + k * 70}h${s.windSide * (90 + k * 20)}" stroke="#e0f2fe" stroke-width="8" stroke-linecap="round" opacity=".6"${a("w-mark-gust")} style="--i:${k}"/>`,
      );

  // rain
  if (drops) {
    P.push(`<g stroke="#bae6fd" stroke-width="18" stroke-linecap="round">`);
    for (let k = 0; k < drops; k++) {
      const x = 130 + (k * 252) / Math.max(1, drops - 1);
      const y = 56 + ((k * 37) % 3) * 16;
      P.push(
        `<line x1="${x.toFixed(0)}" y1="${y}" x2="${(x - 14 - slant).toFixed(0)}" y2="${y + len}"${a("w-mark-drop")} style="--i:${k}"/>`,
      );
    }
    P.push(`</g>`);
    // a puddle under you when it pours
    if (b >= 2)
      P.push(
        `<ellipse cx="270" cy="452" rx="170" ry="20" fill="#bae6fd" opacity=".3"/>`,
        `<ellipse cx="200" cy="452" rx="40" ry="8" fill="none" stroke="#e0f2fe" stroke-width="5"${a("w-mark-ripple")} style="--i:0"/>`,
        `<ellipse cx="340" cy="452" rx="40" ry="8" fill="none" stroke="#e0f2fe" stroke-width="5"${a("w-mark-ripple")} style="--i:1"/>`,
      );
  }

  // the umbrella: open, inside out, or furled; ribs turn while planning
  const umbClass = s.quake
    ? ""
    : s.loading
      ? "w-mark-bob"
      : s.trip === "walk"
        ? "w-mark-walk"
        : storm
          ? "w-mark-storm"
          : "w-mark-umb";
  const fill = s.offline ? "#e2e8f0" : "#fff";
  P.push(
    `<g${a(umbClass)} style="transform-origin:256px 330px;transform:rotate(${(-tilt).toFixed(1)}deg)"${s.lowBattery ? ' opacity=".8"' : ""}>`,
  );
  if (furled)
    P.push(
      `<path d="${FURLED}" fill="${fill}"/><rect x="236" y="196" width="40" height="12" rx="6" fill="${top}" opacity=".6"/>`,
    );
  else if (storm)
    P.push(
      `<path d="${INSIDE_OUT}" fill="${fill}"/><path d="M256 192V250M190 186l66 64M322 186l-66 64" stroke="${fill}" stroke-width="8" stroke-linecap="round"/>`,
    );
  else {
    P.push(
      `<path class="w-mark-canopy" d="${CANOPY}" fill="${fill}"${s.offline ? ' stroke="#94a3b8" stroke-width="6" stroke-dasharray="14 12"' : ""}/>`,
      `<line x1="256" y1="130" x2="256" y2="112" stroke="${fill}" stroke-width="12" stroke-linecap="round"/>`,
      `<g${a(s.loading ? "w-mark-ribs" : "")} style="transform-origin:256px 250px" stroke="${top}" stroke-width="5" opacity=".28" stroke-linecap="round"><path d="M256 132L196 250M256 132V250M256 132L316 250"/></g>`,
    );
    // drops bouncing off the canopy
    if (b >= 1 && !s.offline)
      for (const [x, y, k] of [
        [176, 186, 0],
        [336, 182, 1],
        [256, 126, 2],
      ])
        P.push(
          `<circle cx="${x}" cy="${y}" r="7" fill="#e0f2fe"${a("w-mark-splash")} style="--i:${k}"/>`,
        );
  }
  P.push(
    `<path d="${HANDLE}" fill="none" stroke="${fill}" stroke-width="26" stroke-linecap="round"/>`,
    `</g>`,
  );

  // you
  const you =
    s.trip === "arrived" ? "#22c55e" : s.offline ? "#cbd5e1" : "#fde047";
  if (s.trip === "ride")
    P.push(
      `<rect x="300" y="330" width="108" height="84" rx="18" fill="#0ea5e9" stroke="#fff" stroke-width="8"/>`,
      `<rect x="318" y="346" width="72" height="36" rx="8" fill="#e0f2fe"/>`,
      `<circle cx="354" cy="372" r="14" fill="${you}"/>`,
      `<circle cx="326" cy="418" r="10" fill="#0f172a"${a("w-mark-wheel")}/><circle cx="382" cy="418" r="10" fill="#0f172a"${a("w-mark-wheel")}/>`,
    );
  else {
    if (s.trip === "walk")
      P.push(
        `<g fill="#fff" opacity=".55">${[0, 1, 2]
          .map(
            (k) =>
              `<ellipse cx="${300 - k * 36}" cy="${414 + (k % 2) * 12}" rx="9" ry="5"${a("w-mark-step")} style="--i:${k}"/>`,
          )
          .join("")}</g>`,
      );
    if (s.trip === "wait")
      P.push(
        `<circle cx="352" cy="372" r="36" fill="none" stroke="#fff" stroke-width="6" opacity=".6"/>`,
        `<line x1="352" y1="372" x2="352" y2="344" stroke="#fff" stroke-width="6" stroke-linecap="round"${a("w-mark-tick")} style="transform-origin:352px 372px"/>`,
      );
    P.push(
      `<circle cx="352" cy="372" r="22" fill="${you}"${a(s.trip === "walk" ? "w-mark-you-walk" : s.trip === "wait" ? "" : s.trip !== "none" && s.trip !== "arrived" ? "w-mark-you" : "")} style="transform-origin:352px 372px"/>`,
    );
  }
  if (s.trip === "arrived")
    for (const [x, y, k] of [
      [410, 300, 0],
      [300, 290, 1],
      [430, 400, 2],
    ])
      P.push(
        `<path d="M${x} ${y - 14}l4 10 10 4-10 4-4 10-4-10-10-4 10-4z" fill="#fef08a"${a("w-mark-twinkle")} style="--i:${k}"/>`,
      );

  P.push(`</g>`);
  if (s.alert)
    P.push(
      `<rect x="14" y="14" width="484" height="484" rx="100" fill="none" stroke="#ef4444" stroke-width="22"${a("w-mark-alert")}/>`,
    );
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${P.join("")}</svg>`;
}

/** Jakarta hour now (UTC+7) */
export function wibHour(t = Date.now()): number {
  return new Date(t + 7 * 3_600_000).getUTCHours();
}
