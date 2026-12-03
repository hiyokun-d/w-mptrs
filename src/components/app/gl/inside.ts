import { create } from "zustand";
import type { IndoorFile } from "@/lib/core/indoor";
import type { InsideView } from "./halte3d";

/**
 * The inside view: zoomed in close over a station or halte, the city fades
 * and the building opens up, floors and all. Zoom out and you're back
 * outside.
 */
export const useInside = create<{
  view: InsideView | null;
  name: string;
  /** stop kind of the site (0 BRT, 2 KRL, 3 MRT, 4 LRT) */
  k: number;
  under: boolean;
}>(() => ({ view: null, name: "", k: 0, under: false }));

export const INSIDE_IN = 17.6;
export const INSIDE_OUT = 17.1;

/** the site under the middle of the map, within `r` metres */
export function siteAt(
  file: IndoorFile,
  lat: number,
  lng: number,
  r = 140,
): number | null {
  let best: number | null = null;
  let bd = r * r;
  const kx = 111_320 * Math.cos((lat * Math.PI) / 180);
  file.sites.forEach((s, i) => {
    const d = ((s.c[0] - lat) * 110_540) ** 2 + ((s.c[1] - lng) * kx) ** 2;
    if (d < bd) {
      bd = d;
      best = i;
    }
  });
  return best;
}

/** decide in / out from the camera; keeps the chosen floor on the same site */
export function updateInside(
  file: IndoorFile | null,
  zoom: number,
  lat: number,
  lng: number,
): InsideView | null {
  const st = useInside.getState();
  const cur = st.view;
  if (!file) return null;
  const want = cur ? zoom >= INSIDE_OUT : zoom >= INSIDE_IN;
  const at = want ? siteAt(file, lat, lng, cur ? 180 : 140) : null;
  if (at == null) {
    if (cur) useInside.setState({ view: null });
    return null;
  }
  if (cur?.site === at) return cur;
  const s = file.sites[at];
  const view: InsideView = { site: at, floor: "all" };
  useInside.setState({ view, name: s.n, k: s.k, under: !!s.u });
  return view;
}
