"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useLite } from "@/lib/perf";
import { chosen, useApp } from "@/lib/store/app";
import { useLive } from "@/lib/store/live";
import { type MarkState, markKey, markSky, markSvg, wibHour } from "./mark";

/** the conditions the mark reacts to, from the app's live state */
export function useMarkState(): MarkState {
  const here = useLive((s) => s.here);
  const warnings = useLive((s) => s.warnings.length);
  const loading = useApp((s) => s.loading);
  const trip = useApp((s) => s.trip);
  const mode = useApp((s) => s.mode);
  const result = useApp((s) => s.result);
  const choice = useApp((s) => s.choice);
  // grey only when the phone itself is offline; a sleeping research
  // database (useCloud) changes nothing for the traveller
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
  const [hour, setHour] = useState(() => wibHour());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => {
      setHour(wibHour());
      setNow(Date.now());
    }, 60_000);
    return () => clearInterval(id);
  }, []);
  // a demo storm: the rain on the route being shown, not outside the window
  const it = mode === "sim" ? chosen(result, trip?.choice ?? choice) : null;
  const rain = it
    ? Math.max(0, ...it.legs.map((g) => g.rain))
    : (here?.now?.mmh ?? 0);
  const arrived = !!trip && !!it && now > it.arrive;
  return {
    rain,
    wind: here?.bmkg[0]?.windKmh ?? 0,
    hour,
    loading,
    offline,
    alert: warnings > 0,
    trip: trip ? (arrived ? "arrived" : "on") : "none",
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

  const status =
    st.trip === "arrived"
      ? "arrived"
      : st.loading
        ? "planning"
        : st.rain >= 0.5
          ? `rain ${st.rain.toFixed(0)} mm/h`
          : "dry";
  return (
    <button
      ref={box}
      type="button"
      onClick={() => setShake((n) => n + 1)}
      aria-label={`${label} · ${status}`}
      title={`${label} · ${status}`}
      className={`inline-block shrink-0 rounded-[22%] transition-transform duration-200 ease-out ${shake && !lite ? "w-mark-shake" : ""} ${className}`}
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
