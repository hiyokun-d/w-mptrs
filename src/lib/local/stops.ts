"use client";

import { create } from "zustand";
import { StopsInfo, type StopsInfoFile } from "@/lib/core/facilities";
import { db } from "./db";

// Halte and station facilities (OSM), ~20 KB. Fetched once, kept in Dexie
// for offline use, refreshed at most daily.

const DAY = 86_400_000;
let pending: Promise<StopsInfo | null> | null = null;

export const useStopsInfo = create<{ info: StopsInfo | null }>(() => ({
  info: null,
}));

async function fetchFresh(): Promise<StopsInfo | null> {
  const res = await fetch("/api/stops");
  if (!res.ok) return null;
  const text = await res.text();
  void db.blobs
    .put({ key: "stops", version: "latest", data: text, savedAt: Date.now() })
    .catch(() => {});
  return new StopsInfo(JSON.parse(text) as StopsInfoFile);
}

export function loadStopsInfo(): Promise<StopsInfo | null> {
  pending ??= (async () => {
    let info: StopsInfo | null = null;
    let stale = true;
    try {
      const b = await db.blobs.get("stops");
      if (b) {
        info = new StopsInfo(JSON.parse(b.data) as StopsInfoFile);
        stale = Date.now() - b.savedAt > DAY;
      }
    } catch {
      // private mode / storage blocked: just fetch
    }
    if (!info || stale) info = (await fetchFresh().catch(() => null)) ?? info;
    useStopsInfo.setState({ info });
    return info;
  })();
  return pending;
}
