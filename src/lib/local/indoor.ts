"use client";

import { create } from "zustand";
import type { IndoorFile } from "@/lib/core/indoor";
import { db } from "./db";

// Station / halte interiors, fetched once when the map first reaches street
// zoom, kept in Dexie for offline use, refreshed at most daily.

const DAY = 86_400_000;
let pending: Promise<IndoorFile | null> | null = null;

export const useIndoor = create<{ file: IndoorFile | null }>(() => ({
  file: null,
}));

async function fetchFresh(): Promise<IndoorFile | null> {
  const res = await fetch("/api/indoor");
  if (!res.ok) return null;
  const text = await res.text();
  void db.blobs
    .put({ key: "indoor", version: "latest", data: text, savedAt: Date.now() })
    .catch(() => {});
  return JSON.parse(text) as IndoorFile;
}

export function loadIndoor(): Promise<IndoorFile | null> {
  pending ??= (async () => {
    let file: IndoorFile | null = null;
    let stale = true;
    try {
      const b = await db.blobs.get("indoor");
      if (b) {
        file = JSON.parse(b.data) as IndoorFile;
        stale = Date.now() - b.savedAt > DAY;
      }
    } catch {
      // storage blocked: just fetch
    }
    if (!file || stale) file = (await fetchFresh().catch(() => null)) ?? file;
    useIndoor.setState({ file });
    return file;
  })();
  return pending;
}
