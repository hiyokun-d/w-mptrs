"use client";

import { create } from "zustand";
import { useApp } from "@/lib/store/app";

// Light mode for old and low-end phones. Decided once from what the device
// tells us (memory, cores, data saver, connection), then confirmed by a
// short frame-rate probe: a phone that can't hold ~30 fps while idle gets
// the light map too. The setting (auto / on / off) always wins.
//
// Light mode: no drifting clouds or satellite cloud layer, no 3D buildings
// or globe, a 1× canvas without antialiasing, fewer live vehicles, no
// decorative animation, no 3D halte on the map (the SVG guide stays).

type Nav = Navigator & {
  deviceMemory?: number;
  connection?: { saveData?: boolean; effectiveType?: string };
};

export function weakDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const n = navigator as Nav;
  const mem = n.deviceMemory ?? 8;
  const cores = n.hardwareConcurrency ?? 8;
  const conn = n.connection;
  if (conn?.saveData) return true;
  if (conn?.effectiveType && /(^|-)2g$/.test(conn.effectiveType)) return true;
  if (mem <= 2 || cores <= 2) return true;
  if (mem <= 3 && cores <= 4) return true;
  return false;
}

const usePerf = create<{ auto: boolean | null }>(() => ({ auto: null }));

/** the static guess, available on the first render (no flash of heavy UI) */
function initial(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const saved = sessionStorage.getItem("w-lite-probe");
    if (saved) return saved === "1";
  } catch {
    // storage blocked
  }
  return weakDevice();
}

/** measure ~1.5 s of frames once the page settles; slow → light */
export function probeFrames(): void {
  if (typeof window === "undefined" || usePerf.getState().auto !== null) return;
  usePerf.setState({ auto: initial() });
  try {
    if (sessionStorage.getItem("w-lite-probe")) return;
  } catch {
    // ignore
  }
  if (usePerf.getState().auto) return;
  setTimeout(() => {
    const gaps: number[] = [];
    let last = performance.now();
    const end = last + 1500;
    const tick = (t: number) => {
      gaps.push(t - last);
      last = t;
      if (t < end) requestAnimationFrame(tick);
      else {
        gaps.sort((a, b) => a - b);
        const median = gaps[gaps.length >> 1] ?? 16;
        const slow = median > 34; // under ~30 fps while nothing heavy runs
        try {
          sessionStorage.setItem("w-lite-probe", slow ? "1" : "0");
        } catch {
          // ignore
        }
        if (slow) usePerf.setState({ auto: true });
      }
    };
    requestAnimationFrame(tick);
  }, 4000);
}

/** true when the app should run light */
export function useLite(): boolean {
  const pref = useApp((s) => s.lite);
  const auto = usePerf((s) => s.auto);
  if (pref === "on") return true;
  if (pref === "off") return false;
  return auto ?? initial();
}

/** same, outside React */
export function liteNow(): boolean {
  const pref = useApp.getState().lite;
  if (pref !== "auto") return pref === "on";
  return usePerf.getState().auto ?? initial();
}
