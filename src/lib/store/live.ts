"use client";

import { useEffect } from "react";
import { create } from "zustand";
import { useSensors } from "@/lib/sensors/location";
import type { Here, Quake } from "@/lib/weather/bmkg-extra";
import type { Warning } from "@/lib/weather/bmkg-warnings";

// Live BMKG data for real mode. Everything goes through our own API, which
// caches per ~1 km and per 5 minutes, so a room full of phones at a demo
// costs BMKG and Open-Meteo a handful of requests, not hundreds.

interface Live {
  here: Here | null;
  /** where `here` was asked for */
  hereAt: { lat: number; lng: number } | null;
  warnings: Warning[];
  quake: Quake | null;
}

export const useLive = create<Live>()(() => ({
  here: null,
  hereAt: null,
  warnings: [],
  quake: null,
}));

const REFRESH_MS = 5 * 60_000;
// ask again for "here" once you have moved this far
const MOVE_KM = 1.5;

async function getJSON<T>(url: string): Promise<T | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(12_000) });
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  }
}

async function pullCity() {
  const j = await getJSON<{ warnings: Warning[]; quake: Quake | null }>(
    "/api/bmkg",
  );
  if (j) useLive.setState({ warnings: j.warnings, quake: j.quake });
}

async function pullHere(lat: number, lng: number) {
  const h = await getJSON<Here>(
    `/api/here?lat=${lat.toFixed(2)}&lng=${lng.toFixed(2)}`,
  );
  if (h) useLive.setState({ here: h, hereAt: { lat, lng } });
}

/** keeps warnings, quake and "conditions here" fresh while `on` */
export function useLiveData(
  on: boolean,
  fallback: { lat: number; lng: number } | null,
) {
  // subscribe to the ~1 km cell, not every fix: no re-render per GPS update
  const fixKey = useSensors((s) =>
    s.fix ? `${s.fix.lat.toFixed(2)},${s.fix.lng.toFixed(2)}` : "",
  );
  const fix = fixKey ? useSensors.getState().fix : null;
  const pos = fix ?? fallback;
  const key = pos ? `${pos.lat.toFixed(2)},${pos.lng.toFixed(2)}` : "";

  useEffect(() => {
    if (!on) return;
    void pullCity();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void pullCity();
    }, REFRESH_MS);
    return () => clearInterval(id);
  }, [on]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: key is the rounded position
  useEffect(() => {
    if (!on || !pos) return;
    const last = useLive.getState().hereAt;
    const movedKm = last
      ? Math.hypot((pos.lat - last.lat) * 110.6, (pos.lng - last.lng) * 110.3)
      : Infinity;
    const age = Date.now() - (useLive.getState().here?.at ?? 0);
    if (movedKm >= MOVE_KM || age > REFRESH_MS) void pullHere(pos.lat, pos.lng);
    const id = setInterval(() => {
      const p = useSensors.getState().fix ?? pos;
      if (document.visibilityState === "visible") void pullHere(p.lat, p.lng);
    }, REFRESH_MS);
    return () => clearInterval(id);
  }, [on, key]);
}
