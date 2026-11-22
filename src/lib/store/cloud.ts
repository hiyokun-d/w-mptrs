"use client";

import { create } from "zustand";

// Whether our server could save research data (Supabase). Only the research
// log, rain reports and sign-in need it; routing, weather and the map don't,
// so "offline" is shown quietly and the device keeps the rows until it's back.

export const useCloud = create<{
  state: "unknown" | "ok" | "offline";
  /** research rows waiting on this device */
  queued: number;
}>()(() => ({ state: "unknown", queued: 0 }));

export function markCloud(ok: boolean, queued?: number) {
  useCloud.setState({
    state: ok ? "ok" : "offline",
    ...(queued != null ? { queued } : {}),
  });
}
