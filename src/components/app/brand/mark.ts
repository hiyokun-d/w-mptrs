// The Dryline mark (public/icon.svg), drawn from the conditions around you.
// One pure function so the same picture is the in-app logo, the browser tab
// icon and the first-paint splash.
//
//   rain   → drops: none (sun / moon), light 3, moderate 5, heavy 7, longer
//   wind   → the umbrella leans into it, the rain slants
//   hour   → day sky, dusk, night with stars (Jakarta time)
//   state  → planning (the umbrella bobs), on a trip (you pulse), arrived
//            (green), BMKG warning (red ring), offline (grey)

export interface MarkState {
  /** rain where you are, mm/h */
  rain: number;
  /** wind, km/h */
  wind: number;
  /** hour in Jakarta, 0–23 */
  hour: number;
  loading: boolean;
  offline: boolean;
  alert: boolean;
  trip: "none" | "on" | "arrived";
}

export const DEFAULT_MARK: MarkState = {
  rain: 0,
  wind: 0,
  hour: 12,
  loading: false,
  offline: false,
  alert: false,
  trip: "none",
};

/** the sky behind the umbrella: [top, bottom] */
export function markSky(s: MarkState): [string, string] {
  if (s.offline) return ["#64748b", "#475569"];
  const h = s.hour;
  const night = h >= 19 || h < 5;
  const dusk = (h >= 17 && h < 19) || (h >= 5 && h < 7);
  let sky: [string, string] = night
    ? ["#0b1e3f", "#1e3a8a"]
    : dusk
      ? ["#7c3aed", "#f97316"]
      : ["#0284c7", "#0ea5e9"];
  // heavy rain greys the sky
  if (s.rain >= 10)
    sky = night ? ["#0f172a", "#1e293b"] : ["#334155", "#475569"];
  else if (s.rain >= 5 && !night) sky = ["#0369a1", "#475569"];
  return sky;
}

/** a coarse key: the mark only needs redrawing when this changes */
export function markKey(s: MarkState): string {
  const band = s.rain < 0.5 ? 0 : s.rain < 5 ? 1 : s.rain < 10 ? 2 : 3;
  const wind = Math.min(4, Math.floor(s.wind / 10));
  const tod =
    s.hour >= 19 || s.hour < 5
      ? "n"
      : (s.hour >= 17 && s.hour < 19) || (s.hour >= 5 && s.hour < 7)
        ? "d"
        : "D";
  return `${band}${wind}${tod}${+s.loading}${+s.offline}${+s.alert}${s.trip}`;
}

export function markSvg(s: MarkState, uid = "m", animated = true): string {
  const [top, bottom] = markSky(s);
  const night = s.hour >= 19 || s.hour < 5;
  const dry = s.rain < 0.5;
  const drops = dry ? 0 : s.rain < 5 ? 3 : s.rain < 10 ? 5 : 7;
  const len = dry ? 0 : s.rain < 5 ? 30 : s.rain < 10 ? 40 : 54;
  // the wind pushes the rain sideways and leans the umbrella into it
  const slant = Math.min(28, s.wind * 0.9);
  const tilt = Math.min(16, s.wind * 0.45);
  const a = (c: string) => (animated ? ` class="${c}"` : "");
  const parts: string[] = [];
  parts.push(
    `<defs><linearGradient id="${uid}g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs>`,
    `<rect width="512" height="512" rx="112" fill="url(#${uid}g)"/>`,
  );
  if (night && !s.offline)
    for (const [x, y, r] of [
      [92, 70, 5],
      [438, 210, 4],
      [70, 300, 3],
      [120, 170, 3],
      [450, 70, 4],
    ])
      parts.push(
        `<circle cx="${x}" cy="${y}" r="${r}" fill="#e0f2fe"${a("w-mark-twinkle")}/>`,
      );
  if (dry && !s.offline) {
    if (night)
      parts.push(
        `<circle cx="384" cy="110" r="40" fill="#fef9c3"/><circle cx="402" cy="96" r="36" fill="${top}"/>`,
      );
    else {
      parts.push(`<g${a("w-mark-sun")} style="transform-origin:384px 110px">`);
      for (let k = 0; k < 8; k++) {
        const t = (k * Math.PI) / 4;
        parts.push(
          `<line x1="${(384 + 50 * Math.cos(t)).toFixed(1)}" y1="${(110 + 50 * Math.sin(t)).toFixed(1)}" x2="${(384 + 66 * Math.cos(t)).toFixed(1)}" y2="${(110 + 66 * Math.sin(t)).toFixed(1)}" stroke="#fde047" stroke-width="12" stroke-linecap="round"/>`,
        );
      }
      parts.push(`<circle cx="384" cy="110" r="36" fill="#fde047"/></g>`);
    }
  }
  if (drops) {
    parts.push(`<g stroke="#bae6fd" stroke-width="18" stroke-linecap="round">`);
    for (let k = 0; k < drops; k++) {
      const x = 130 + (k * 252) / Math.max(1, drops - 1);
      const y = 56 + ((k * 37) % 3) * 16;
      parts.push(
        `<line x1="${x.toFixed(0)}" y1="${y}" x2="${(x - 14 - slant).toFixed(0)}" y2="${y + len}"${a("w-mark-drop")} style="--i:${k}"/>`,
      );
    }
    parts.push(`</g>`);
  }
  // the umbrella and its handle, leaning into the wind
  parts.push(
    `<g${a(s.loading ? "w-mark-bob" : "w-mark-umb")} style="transform-origin:256px 250px;transform:rotate(${(-tilt).toFixed(1)}deg)">`,
    `<path d="M136 250a120 120 0 0 1 240 0z" fill="#fff"/>`,
    `<path d="M256 250v120a34 34 0 0 1-68 0" fill="none" stroke="#fff" stroke-width="26" stroke-linecap="round"/>`,
    `</g>`,
  );
  // you
  const you =
    s.trip === "arrived" ? "#22c55e" : s.offline ? "#cbd5e1" : "#fde047";
  parts.push(
    `<circle cx="352" cy="372" r="22" fill="${you}"${a(s.trip === "on" ? "w-mark-you" : "")} style="transform-origin:352px 372px"/>`,
  );
  if (s.alert)
    parts.push(
      `<rect x="14" y="14" width="484" height="484" rx="100" fill="none" stroke="#ef4444" stroke-width="22"${a("w-mark-alert")}/>`,
    );
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${parts.join("")}</svg>`;
}

/** Jakarta hour now (UTC+7) */
export function wibHour(t = Date.now()): number {
  return new Date(t + 7 * 3_600_000).getUTCHours();
}
