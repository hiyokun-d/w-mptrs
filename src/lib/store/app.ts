"use client";

import { create } from "zustand";
import type { TransitMode } from "@/lib/core/network";
import type { Itinerary, Point } from "@/lib/core/router";
import type { RainReport, Scenario } from "@/lib/core/scenarios";
import type { Lang } from "@/lib/i18n";
import { setPref } from "@/lib/local/db";
import type { PlanResponse } from "@/lib/local/planner";

export type Field = "from" | "to";
/** "alt2" = the third of the plan's other transit combinations */
export type Choice =
  | "fastest"
  | "weatherAware"
  | "transit"
  | "moto"
  | `alt${number}`;

/**
 * The itinerary behind a choice. "transit" is the public-transport option,
 * offered when both headline routes are motorcycle trips.
 */
export function chosen(r: PlanResponse | null, c: Choice): Itinerary | null {
  if (!r) return null;
  if (c === "transit") return r.options.transitB ?? r.options.transit0;
  if (c === "moto") return r.options.moto;
  if (c.startsWith("alt")) return r.alternatives?.[+c.slice(3)]?.it ?? null;
  return r[c as "fastest" | "weatherAware"];
}

/** Show a separate public-transport card only when no headline route uses it. */
export function transitCard(r: PlanResponse): Itinerary | null {
  const tr = r.options.transitB ?? r.options.transit0;
  if (
    !tr ||
    r.fastest?.type === "transit" ||
    (r.shift && r.weatherAware?.type === "transit")
  )
    return null;
  return tr;
}
export type Sheet = "home" | "search" | "results" | "trip" | "settings" | "how";

/** "real": a live map that follows you; "sim": demo storms and fast-forward */
export type Mode = "real" | "sim";

export interface Prefs {
  lang: Lang;
  mode: Mode;
  beta: number;
  moto: "ojek" | "own" | "car" | "none";
  /** transit modes to use; empty = our recommendation (all of them) */
  modes: TransitMode[];
  scenario: Scenario;
  rainLayer: boolean;
  radarLayer: boolean;
  /** map layers: a globe when zoomed out, 3D buildings, place labels,
   *  BMKG warning areas */
  globe: boolean;
  buildings: boolean;
  poi: boolean;
  warnLayer: boolean;
  clouds: boolean;
  /** forecast rain summarised on Uber's H3 hexagonal grid */
  hexes: boolean;
  /** live traffic tiles (TomTom, only with NEXT_PUBLIC_TOMTOM_KEY) */
  traffic: boolean;
  /** Rp one minute of your time is worth; 0 = ignore price */
  vot: number;
  /** max ojek fare to recommend; 0 = no cap */
  maxOjek: number;
  /** app comfort parameters (not the paper's DP model): street ↔ platform
   *  time (JPO, crossings, station gates), peak crowding, step-free */
  access: boolean;
  crowd: boolean;
  stepFree: boolean;
  /** light mode for old phones: "auto" decides from the device */
  lite: "auto" | "on" | "off";
  /** the first-run "use my precise location" step was answered */
  askedLocation: boolean;
}

interface State extends Prefs {
  from: Point | null;
  to: Point | null;
  /** null = leave now */
  depart: number | null;
  editing: Field | null;
  sheet: Sheet;
  result: PlanResponse | null;
  loading: boolean;
  error: string | null;
  choice: Choice;
  /** minutes ahead of now shown on the rain layer */
  rainOffsetMin: number;
  trip: { startedAt: number; speed: number; choice: Choice } | null;
  pickOnMap: Field | null;
  /** bottom sheet minimised to its summary bar */
  collapsed: boolean;
  /** visible sheet height in px, so the map frames the route above it */
  sheetPx: number;
  /** where the tapped from/to field was, so search can open out of it */
  searchOrigin: { x: number; y: number } | null;
  /** "is it raining here?" answers this session: they feed the forecast */
  reports: RainReport[];

  set: (p: Partial<State>) => void;
  setPrefs: (p: Partial<Prefs>) => void;
  setPoint: (f: Field, p: Point | null) => void;
  swap: () => void;
  /** clear the destination and the plan: back to the main menu */
  resetTrip: () => void;
  /** switch real ↔ simulation; real always plans on the live forecast */
  setMode: (m: Mode) => void;
}

export const useApp = create<State>()((set, get) => ({
  lang: "id",
  mode: "real",
  beta: 1,
  moto: "ojek",
  modes: [],
  scenario: "live",
  rainLayer: true,
  radarLayer: false,
  globe: true,
  buildings: true,
  poi: true,
  warnLayer: true,
  clouds: true,
  hexes: false,
  traffic: false,
  vot: 500,
  maxOjek: 0,
  access: true,
  crowd: true,
  stepFree: false,
  lite: "auto",
  askedLocation: false,
  from: null,
  to: null,
  depart: null,
  editing: null,
  sheet: "home",
  result: null,
  loading: false,
  error: null,
  choice: "weatherAware",
  rainOffsetMin: 0,
  trip: null,
  pickOnMap: null,
  collapsed: false,
  sheetPx: 320,
  searchOrigin: null,
  reports: [],

  set: (p) => set(p),
  setPrefs: (p) => {
    set(p);
    for (const [k, v] of Object.entries(p)) void setPref(k, v);
  },
  setPoint: (f, p) => set({ [f]: p, result: null } as Partial<State>),
  resetTrip: () =>
    set({
      to: null,
      result: null,
      sheet: "home",
      choice: "fastest",
      collapsed: false,
      error: null,
    }),
  setMode: (m) => {
    const st = get();
    if (st.mode === m) return;
    // a running trip carries on: the presenter can fast-forward it in
    // simulation and drop back to GPS without ending it
    const p: Partial<State> = { mode: m };
    if (st.trip) p.trip = { ...st.trip, speed: m === "sim" ? 30 : 1 };
    else if (m === "real" && st.scenario !== "live") {
      p.scenario = "live";
      p.result = null;
      // presets set a test time; the real map starts from now
      p.depart = null;
    }
    set(p);
    void setPref("mode", m);
    if (p.scenario) void setPref("scenario", p.scenario);
  },
  swap: () => {
    const { from, to } = get();
    set({ from: to, to: from, result: null });
  },
}));
