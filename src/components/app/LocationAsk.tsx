"use client";

import { LocateFixed, MapPinned } from "lucide-react";
import { useEffect, useState } from "react";
import type { Lang } from "@/lib/i18n";
import { enableCompass, useSensors } from "@/lib/sensors/location";
import { useApp } from "@/lib/store/app";

const L = (lang: Lang, id: string, en: string) => (lang === "id" ? id : en);

type Perm = "granted" | "denied" | "prompt" | "unknown";

/** what the browser says about location permission, without prompting */
export async function geoPermission(): Promise<Perm> {
  try {
    const p = await navigator.permissions?.query({
      name: "geolocation" as PermissionName,
    });
    return (p?.state as Perm) ?? "unknown";
  } catch {
    return "unknown"; // older Safari: no Permissions API for geolocation
  }
}

/**
 * First thing on the first visit: ask for a precise location, from a tap so
 * the browser shows its prompt (some browsers hide prompts that come
 * without one), and the iOS compass in the same tap. Afterwards it only
 * reappears as a hint when the fix is coarse.
 */
export function LocationAsk({ lang }: { lang: Lang }) {
  const asked = useApp((s) => s.askedLocation);
  const setPrefs = useApp((s) => s.setPrefs);
  const set = useApp((s) => s.set);
  const fix = useSensors((s) => s.fix);
  const geo = useSensors((s) => s.geo);
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);

  // already allowed earlier: nothing to ask
  useEffect(() => {
    if (asked) return;
    void geoPermission().then((p) => {
      if (p === "granted") setPrefs({ askedLocation: true });
      if (p === "denied") setDenied(true);
    });
  }, [asked, setPrefs]);

  const ask = () => {
    if (!("geolocation" in navigator)) {
      setPrefs({ askedLocation: true });
      return;
    }
    setBusy(true);
    // iOS wants the compass permission from a tap as well
    void enableCompass().catch(() => {});
    navigator.geolocation.getCurrentPosition(
      () => {
        setBusy(false);
        setPrefs({ askedLocation: true });
      },
      (e) => {
        setBusy(false);
        if (e.code === e.PERMISSION_DENIED) setDenied(true);
        // timeout / no signal: the live watch keeps trying
        setPrefs({ askedLocation: true });
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  };

  if (asked && !denied) {
    // allowed, but the fix is coarse (approximate location, no GPS)
    if (fix && fix.acc > 150)
      return (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
          {L(
            lang,
            `Lokasimu kurang akurat (±${Math.round(fix.acc)} m). Nyalakan GPS dan "Lokasi akurat / Precise location" untuk browser ini agar halte terdekat benar.`,
            `Your location is coarse (±${Math.round(fix.acc)} m). Turn on GPS and "Precise location" for this browser so the nearest stop is right.`,
          )}
        </p>
      );
    return null;
  }

  return (
    <div className="rounded-2xl border border-sky-200 bg-sky-50 p-3 dark:border-sky-900 dark:bg-sky-950/50">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-sky-600 text-white">
          <LocateFixed className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">
            {denied
              ? L(lang, "Izin lokasi ditolak", "Location is blocked")
              : L(lang, "Gunakan lokasi akuratmu", "Use your precise location")}
          </p>
          <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
            {denied
              ? L(
                  lang,
                  "Buka pengaturan situs di browser → Lokasi → Izinkan, lalu muat ulang. Atau pilih titik awal di peta.",
                  "Open the site settings in your browser → Location → Allow, then reload. Or pick your start on the map.",
                )
              : L(
                  lang,
                  "Untuk halte terdekat, sisi jalan yang benar saat masuk halte, dan hujan tepat di tempatmu. Lokasi tidak disimpan di server.",
                  "For the nearest stop, the right side of the road into the halte, and the rain right where you are. Your location isn't stored on the server.",
                )}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {!denied && (
              <button
                type="button"
                onClick={ask}
                disabled={busy || geo === "on"}
                className="rounded-full bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
              >
                {busy
                  ? L(lang, "Mencari GPS…", "Finding GPS…")
                  : L(lang, "Izinkan lokasi", "Allow location")}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                set({ pickOnMap: "from" });
                if (denied) setPrefs({ askedLocation: true });
              }}
              className="inline-flex items-center gap-1 rounded-full bg-white px-3 py-1.5 text-xs font-medium text-slate-700 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700"
            >
              <MapPinned className="size-3.5" />
              {L(lang, "Pilih di peta", "Pick on the map")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
