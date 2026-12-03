"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useLite } from "@/lib/perf";
import { chosen, useApp } from "@/lib/store/app";
import { useLive } from "@/lib/store/live";
import {
  type MarkState,
  markKey,
  markSky,
  markSvg,
  type TripPhase,
  wibHour,
} from "./mark";

/** the conditions the mark reacts to, from the app's live state */
export function useMarkState(): MarkState {
  const here = useLive((s) => s.here);
  const warnings = useLive((s) => s.warnings.length);
  const quakeAt = useLive((s) =>
    s.quake && s.quake.mag >= 5 ? s.quake.at : 0,
  );
  const loading = useApp((s) => s.loading);
  const trip = useApp((s) => s.trip);
  const mode = useApp((s) => s.mode);
  const result = useApp((s) => s.result);
  const choice = useApp((s) => s.choice);
  // grey only when the phone itself is offline; a sleeping research
  // database changes nothing for the traveller
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const upd = () => setOffline(!navigator.onLine);
    upd();
    window.addEventListener("online", upd);
    window.addEventListener("offline", upd);
    return () => {
      window.removeEventListener("online", upd);
      window.removeEventListener("offline", upd);
    };
  }, []);
  // a phone about to die: the umbrella droops (Chromium only; elsewhere no-op)
  const [lowBattery, setLowBattery] = useState(false);
  useEffect(() => {
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<{
        level: number;
        charging: boolean;
        addEventListener: (t: string, f: () => void) => void;
        removeEventListener: (t: string, f: () => void) => void;
      }>;
    };
    if (!nav.getBattery) return;
    let off = () => {};
    void nav
      .getBattery()
      .then((b) => {
        const upd = () => setLowBattery(b.level < 0.15 && !b.charging);
        upd();
        b.addEventListener("levelchange", upd);
        b.addEventListener("chargingchange", upd);
        off = () => {
          b.removeEventListener("levelchange", upd);
          b.removeEventListener("chargingchange", upd);
        };
      })
      .catch(() => {});
    return () => off();
  }, []);
  const [hour, setHour] = useState(() => wibHour());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => {
      setHour(wibHour());
      setNow(Date.now());
    }, 30_000);
    return () => clearInterval(id);
  }, []);
  // a demo storm: the rain on the route being shown, not outside the window
  const shownIt = chosen(result, trip?.choice ?? choice);
  const sim = mode === "sim" ? shownIt : null;
  const rain = sim
    ? Math.max(0, ...sim.legs.map((g) => g.rain))
    : (here?.now?.mmh ?? 0);
  // a rainbow when the rain has just stopped
  const [lastWet, setLastWet] = useState(0);
  const wet = rain >= 0.5;
  useEffect(() => {
    if (wet) setLastWet(Date.now());
  }, [wet]);
  const step = here?.bmkg[0];
  const from = step?.windFrom?.toUpperCase() ?? "";
  // on a trip: walking, waiting, riding or arrived, from the legs' times
  let phase: TripPhase = "none";
  if (trip && shownIt) {
    if (now >= shownIt.arrive) phase = "arrived";
    else {
      const g = shownIt.legs.find((l) => now >= l.t0 && now < l.t1);
      phase =
        !g || g.kind === "walk" ? "walk" : g.kind === "wait" ? "wait" : "ride";
    }
  }
  const cloud = here?.now
    ? Math.max(here.now.cloudLow, here.now.cloudMid)
    : (step?.cloud ?? 0);
  return {
    rain,
    wind: here?.now?.windKmh ?? step?.windKmh ?? 0,
    // the wind blows from where it comes from towards the other side
    windSide: from.includes("E") && !from.includes("W") ? -1 : 1,
    hour,
    feels: here?.now?.feelsC ?? null,
    humidity: here?.now?.humidity ?? null,
    cloud,
    thunder:
      /petir|thunder/i.test(`${step?.desc ?? ""} ${step?.descEn ?? ""}`) ||
      ((here?.now?.cape ?? 0) >= 1500 && rain >= 2),
    rainbow:
      rain < 0.5 &&
      lastWet > 0 &&
      now - lastWet < 30 * 60_000 &&
      hour >= 7 &&
      hour < 17,
    loading,
    offline,
    alert: warnings > 0,
    quake: quakeAt > 0 && now - quakeAt < 60 * 60_000,
    lowBattery,
    trip: phase,
  };
}

/**
 * The live mark: tilts towards your finger or cursor, shakes the rain off
 * when tapped, and redraws itself only when the conditions change band.
 */
export function LiveMark({
  size = 40,
  className = "",
  label = "Dryline",
}: {
  size?: number;
  className?: string;
  label?: string;
}) {
  const st = useMarkState();
  const lite = useLite();
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const key = markKey(st);
  // biome-ignore lint/correctness/useExhaustiveDependencies: redraw on the key only
  const svg = useMemo(() => markSvg(st, uid, !lite), [key, uid, lite]);
  const box = useRef<HTMLButtonElement>(null);
  const [shake, setShake] = useState(0);

  // lean towards the pointer (not on old phones, not with reduced motion)
  useEffect(() => {
    const el = box.current;
    if (!el || lite || matchMedia("(prefers-reduced-motion: reduce)").matches)
      return;
    let raf = 0;
    const move = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        const dx =
          (e.clientX - (r.left + r.width / 2)) / Math.max(200, r.width * 4);
        const dy =
          (e.clientY - (r.top + r.height / 2)) / Math.max(200, r.height * 4);
        const cx = Math.max(-1, Math.min(1, dx));
        const cy = Math.max(-1, Math.min(1, dy));
        el.style.transform = `perspective(200px) rotateY(${(cx * 14).toFixed(1)}deg) rotateX(${(-cy * 14).toFixed(1)}deg)`;
      });
    };
    const leave = () => {
      el.style.transform = "";
    };
    window.addEventListener("pointermove", move, { passive: true });
    document.addEventListener("pointerleave", leave);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", move);
      document.removeEventListener("pointerleave", leave);
    };
  }, [lite]);

  useEffect(() => {
    if (!shake) return;
    const id = setTimeout(() => setShake(0), 650);
    return () => clearTimeout(id);
  }, [shake]);
  // tap: shake the rain off · double tap: twirl · hold: fold it shut and
  // pop it open again
  const [trick, setTrick] = useState<"" | "fold" | "twirl">("");
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const lastTap = useRef(0);
  useEffect(() => {
    if (!trick) return;
    const id = setTimeout(() => setTrick(""), 950);
    return () => clearTimeout(id);
  }, [trick]);
  const down = () => {
    held.current = false;
    hold.current = setTimeout(() => {
      held.current = true;
      setTrick("fold");
      navigator.vibrate?.(12);
    }, 450);
  };
  const up = () => {
    if (hold.current) clearTimeout(hold.current);
    if (held.current) return;
    const t = Date.now();
    if (t - lastTap.current < 320) {
      setTrick("twirl");
      lastTap.current = 0;
    } else {
      lastTap.current = t;
      setShake((n) => n + 1);
    }
  };

  const status =
    st.trip === "arrived"
      ? "arrived"
      : st.loading
        ? "planning"
        : st.thunder
          ? "thunder"
          : st.wind >= 40
            ? "storm"
            : st.rain >= 0.5
              ? `rain ${st.rain.toFixed(0)} mm/h`
              : st.rainbow
                ? "rain just stopped"
                : "dry";
  return (
    <button
      ref={box}
      type="button"
      onPointerDown={down}
      onPointerUp={up}
      onPointerLeave={() => hold.current && clearTimeout(hold.current)}
      onContextMenu={(e) => e.preventDefault()}
      aria-label={`${label} · ${status}`}
      title={`${label} · ${status}`}
      className={`inline-block shrink-0 rounded-[22%] transition-transform duration-200 ease-out ${shake && !lite ? "w-mark-shake" : ""} ${trick === "twirl" && !lite ? "w-mark-twirl" : ""} ${trick === "fold" && !lite ? "w-mark-fold" : ""} ${className}`}
      style={{ width: size, height: size }}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: our own generated SVG
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

/**
 * The browser tab icon and theme colour follow the same conditions. Only
 * written when the look changes band (a few times an hour at most).
 */
export function LiveFavicon() {
  const st = useMarkState();
  const key = markKey(st);
  // biome-ignore lint/correctness/useExhaustiveDependencies: redraw on the key only
  useEffect(() => {
    const href = `data:image/svg+xml,${encodeURIComponent(markSvg(st, "f", false))}`;
    let link = document.querySelector<HTMLLinkElement>(
      'link[rel~="icon"][data-live]',
    );
    if (!link) {
      for (const old of document.querySelectorAll('link[rel~="icon"]'))
        old.remove();
      link = document.createElement("link");
      link.rel = "icon";
      link.type = "image/svg+xml";
      link.dataset.live = "1";
      document.head.appendChild(link);
    }
    link.href = href;
    const meta = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]',
    );
    if (meta) meta.content = markSky(st)[0];
  }, [key]);
  return null;
}
