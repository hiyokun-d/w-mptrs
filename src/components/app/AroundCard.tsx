"use client";

import { Bus, ChevronDown, TrainFront, Umbrella } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import {
  type LineGroup,
  type Nearby,
  nearby as nearbyLocal,
} from "@/lib/core/nearby";
import { haversine } from "@/lib/core/network";
import type { Lang } from "@/lib/i18n";
import { db } from "@/lib/local/db";
import { localNetwork } from "@/lib/local/planner";
import { loadStopsInfo } from "@/lib/local/stops";
import { useSensors } from "@/lib/sensors/location";
import { useApp } from "@/lib/store/app";

const L = (lang: Lang, id: string, en: string) => (lang === "id" ? id : en);

/** what's around, shared with the map (it draws the stops) */
export const useAround = create<{
  data: Nearby | null;
  /** stop the map should fly to */
  focus: { lat: number; lng: number; at: number } | null;
}>(() => ({ data: null, focus: null }));

export const GROUP_COLOR: Record<LineGroup, string> = {
  mrt: "#0b5fa5",
  lrt: "#b3197a",
  krl: "#e30a16",
  brt: "#d71920",
  jaklingko: "#0aa14b",
  bus: "#64748b",
};

const GROUPS: { g: LineGroup[]; id: string; en: string }[] = [
  { g: ["mrt", "lrt", "krl"], id: "Kereta", en: "Rail" },
  { g: ["brt"], id: "TransJakarta BRT", en: "TransJakarta BRT" },
  {
    g: ["jaklingko"],
    id: "JakLingko (Mikrotrans & feeder)",
    en: "JakLingko (Mikrotrans & feeders)",
  },
  { g: ["bus"], id: "Bus lain", en: "Other buses" },
];

async function fetchAround(lat: number, lng: number): Promise<Nearby | null> {
  try {
    const r = await fetch(
      `/api/nearby?lat=${lat.toFixed(5)}&lng=${lng.toFixed(5)}`,
      {
        signal: AbortSignal.timeout(8000),
      },
    );
    if (r.ok) return (await r.json()) as Nearby;
  } catch {
    // offline: below
  }
  // offline, with a cached network: the same answer from this device
  if (!(await db.blobs.get("network").catch(() => null))) return null;
  const [net, info] = await Promise.all([localNetwork(), loadStopsInfo()]);
  return net ? nearbyLocal(net, lat, lng, Date.now(), 600, info) : null;
}

/** Lines within a short walk of you: rail, BRT, JakLingko feeders. */
export function AroundCard({ lang }: { lang: Lang }) {
  const fix = useSensors((s) => s.fix);
  const from = useApp((s) => s.from);
  const data = useAround((s) => s.data);
  const [open, setOpen] = useState<LineGroup | null>(null);
  const [loading, setLoading] = useState(false);
  const last = useRef<{ lat: number; lng: number; t: number } | null>(null);
  const here = fix ?? from;

  // refetch after moving ~150 m or every 2 minutes, never faster
  useEffect(() => {
    if (!here) return;
    const prev = last.current;
    const moved = prev
      ? haversine(prev.lat, prev.lng, here.lat, here.lng)
      : 1e9;
    if (prev && moved < 150 && Date.now() - prev.t < 120_000) return;
    last.current = { lat: here.lat, lng: here.lng, t: Date.now() };
    setLoading(true);
    void fetchAround(here.lat, here.lng).then((d) => {
      setLoading(false);
      if (d) useAround.setState({ data: d });
    });
  }, [here]);
  // the map draws these only while this card is on screen
  useEffect(() => () => useAround.setState({ data: null }), []);

  const groups = useMemo(() => {
    if (!data) return [];
    return GROUPS.map((G) => ({
      ...G,
      lines: data.lines.filter((l) => G.g.includes(l.group)),
    })).filter((G) => G.lines.length);
  }, [data]);

  if (!here) return null;
  return (
    <div className="rounded-2xl border border-slate-200 p-3 dark:border-slate-700">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-sm font-semibold">
          {L(lang, "Transportasi di sekitarmu", "Transport around you")}
        </p>
        <span className="text-[11px] text-slate-500">
          {loading
            ? L(lang, "memuat…", "loading…")
            : data
              ? `${data.lines.length} ${L(lang, "rute", "lines")} · ${data.stops.length} ${L(lang, "halte", "stops")}`
              : ""}
        </span>
      </div>
      {data && !groups.length && (
        <p className="mt-1 text-xs text-slate-500">
          {L(
            lang,
            "Tidak ada halte dalam jarak jalan kaki.",
            "No stops within walking distance.",
          )}
        </p>
      )}
      <div className="mt-2 space-y-1.5">
        {groups.map((G) => {
          const key = G.g[0];
          const isOpen = open === key;
          const shown = isOpen ? G.lines : G.lines.slice(0, 3);
          return (
            <div key={key}>
              <button
                type="button"
                onClick={() => setOpen(isOpen ? null : key)}
                aria-expanded={isOpen}
                className="flex w-full items-center gap-1.5 text-left text-xs font-semibold text-slate-600 dark:text-slate-300"
              >
                {key === "mrt" ? (
                  <TrainFront className="size-3.5" />
                ) : (
                  <Bus className="size-3.5" />
                )}
                <span className="flex-1">
                  {L(lang, G.id, G.en)} · {G.lines.length}
                </span>
                {G.lines.length > 3 && (
                  <ChevronDown
                    className={`size-3.5 transition-transform ${isOpen ? "rotate-180" : ""}`}
                  />
                )}
              </button>
              <ul className="mt-1 space-y-1">
                {shown.map((l) => {
                  const st = data?.stops[l.stop];
                  return (
                    <li key={`${l.short}-${l.cat}-${l.mode}`}>
                      <button
                        type="button"
                        onClick={() =>
                          st &&
                          useAround.setState({
                            focus: { lat: st.lat, lng: st.lng, at: Date.now() },
                          })
                        }
                        className="flex w-full items-center gap-2 rounded-lg px-1 py-0.5 text-left text-xs hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <span
                          className="min-w-9 shrink-0 rounded-md px-1.5 py-0.5 text-center text-[11px] font-bold text-white"
                          style={{ background: l.color }}
                        >
                          {l.short}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">
                            → {l.to.join(" / ")}
                          </span>
                          <span className="block truncate text-[11px] text-slate-500">
                            {st?.name} · {st?.walkMin}{" "}
                            {L(lang, "mnt jalan", "min walk")}
                            {st && st.kind !== 1 ? (
                              <Umbrella
                                className="ml-1 inline size-3 text-sky-600"
                                aria-label={L(lang, "beratap", "roofed")}
                              />
                            ) : st?.shelter === 2 ? (
                              <Umbrella className="ml-1 inline size-3 text-sky-600" />
                            ) : null}
                            {st?.access === "jpo" ? " · JPO" : ""}
                          </span>
                        </span>
                        <span
                          className={`shrink-0 text-[11px] tabular-nums ${l.every ? "text-slate-600 dark:text-slate-300" : "text-slate-400"}`}
                        >
                          {l.every
                            ? `${L(lang, "tiap", "every")} ${l.every}′`
                            : L(lang, "tidak jalan", "not now")}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
      {data && (
        <p className="mt-2 text-[10px] text-slate-400">
          {L(
            lang,
            "Jadwal GTFS TransJakarta & KAI; frekuensi perkiraan. JakLingko = Mikrotrans dan Angkutan Umum Integrasi.",
            "TransJakarta GTFS & KAI timetables; frequencies are estimates. JakLingko = Mikrotrans and integrated feeder lines.",
          )}
        </p>
      )}
    </div>
  );
}
