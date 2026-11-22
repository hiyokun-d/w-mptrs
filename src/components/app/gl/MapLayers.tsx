"use client";

import {
  AlertTriangle,
  Building2,
  Cloud,
  CloudRain,
  Gauge,
  Globe2,
  Hexagon,
  Layers,
  MapPin,
  Radar,
  TrainFront,
  X,
} from "lucide-react";
import type { Map as GLMap } from "maplibre-gl";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import type { Lang } from "@/lib/i18n";
import { type Prefs, useApp } from "@/lib/store/app";
import { spring } from "../motion";
import { useGL } from "./store";

const L = (lang: Lang, id: string, en: string) => (lang === "id" ? id : en);
const buzz = () => navigator.vibrate?.(8);

type Toggle = keyof Pick<
  Prefs,
  | "globe"
  | "buildings"
  | "poi"
  | "rainLayer"
  | "radarLayer"
  | "warnLayer"
  | "clouds"
  | "hexes"
  | "traffic"
>;

/** The map's layer menu: what is drawn, and what is hidden. */
export function LayersButton({ lang }: { lang: Lang }) {
  const [open, setOpen] = useState(false);
  const [room, setRoom] = useState<number | string>("70vh");
  const app = useApp();
  const fleetMode = useGL((s) => s.fleetMode);
  const setGL = useGL((s) => s.set);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node))
        setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const groups: {
    title: string;
    items: [Toggle, typeof Globe2, string, string][];
  }[] = [
    {
      title: L(lang, "Peta", "Map"),
      items: [
        [
          "globe",
          Globe2,
          L(lang, "Bola dunia", "Globe"),
          L(lang, "saat diperkecil", "when zoomed out"),
        ],
        [
          "buildings",
          Building2,
          L(lang, "Gedung 3D", "3D buildings"),
          L(lang, "saat dimiringkan", "when tilted"),
        ],
        [
          "poi",
          MapPin,
          L(lang, "Nama tempat", "Place names"),
          L(lang, "toko, kantor, taman", "shops, offices, parks"),
        ],
      ],
    },
    {
      title: L(lang, "Cuaca", "Weather"),
      items: [
        [
          "rainLayer",
          CloudRain,
          L(lang, "Prakiraan hujan", "Rain forecast"),
          "Open-Meteo + BMKG",
        ],
        [
          "radarLayer",
          Radar,
          L(lang, "Radar", "Radar"),
          L(lang, "hujan terpantau", "observed rain"),
        ],
        [
          "warnLayer",
          AlertTriangle,
          L(lang, "Peringatan BMKG", "BMKG warnings"),
          L(lang, "area hujan lebat", "heavy-rain areas"),
        ],
        [
          "clouds",
          Cloud,
          L(lang, "Awan", "Clouds"),
          L(lang, "rendah · menengah · tinggi", "low · mid · high"),
        ],
        [
          "hexes",
          Hexagon,
          L(lang, "Hex hujan", "Rain hexes"),
          L(
            lang,
            "grid H3, makin rinci saat diperbesar",
            "H3 grid, finer as you zoom",
          ),
        ],
        ...(process.env.NEXT_PUBLIC_TOMTOM_KEY
          ? ([
              [
                "traffic",
                Gauge,
                L(lang, "Lalu lintas", "Traffic"),
                L(lang, "TomTom, langsung", "TomTom, live"),
              ],
            ] as [Toggle, typeof Globe2, string, string][])
          : []),
      ],
    },
  ];

  return (
    <div ref={box} className="relative">
      <motion.button
        type="button"
        whileTap={{ scale: 0.85 }}
        aria-expanded={open}
        aria-label={L(lang, "Lapisan peta", "Map layers")}
        onClick={() => {
          buzz();
          // room above the button, below the search bar (~150 px), so no
          // row ends up underneath it on a short phone
          const r = box.current?.getBoundingClientRect();
          if (r) setRoom(Math.max(180, r.bottom - 150));
          setOpen((o) => !o);
        }}
        className={`flex size-11 items-center justify-center hover:bg-slate-100 sm:size-10 ${open ? "text-blue-600" : ""}`}
      >
        <Layers className="size-4.5" />
      </motion.button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, scale: 0.92, x: 12 }}
            animate={{ opacity: 1, scale: 1, x: 0 }}
            exit={{ opacity: 0, scale: 0.95, x: 8 }}
            transition={spring.snappy}
            // the card sits low on the screen: the menu opens upwards
            style={{ transformOrigin: "bottom right", maxHeight: room }}
            className="absolute bottom-0 right-[calc(100%+10px)] overflow-y-auto w-[min(17rem,calc(100vw-5.5rem))] rounded-2xl bg-white/97 p-3 text-slate-900 shadow-2xl ring-1 ring-black/5 backdrop-blur dark:bg-slate-900/97 dark:text-slate-100"
          >
            <div className="mb-1 flex items-center justify-between">
              <span className="text-sm font-bold">
                {L(lang, "Lapisan", "Layers")}
              </span>
              <button
                type="button"
                aria-label={L(lang, "Tutup", "Close")}
                onClick={() => setOpen(false)}
                className="rounded-full p-1 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="size-4" />
              </button>
            </div>
            {groups.map((g) => (
              <div key={g.title} className="mt-2">
                <p className="mb-1 text-[10px] font-semibold tracking-wide text-slate-500 uppercase">
                  {g.title}
                </p>
                <div className="grid grid-cols-3 gap-1.5">
                  {g.items.map(([k, Icon, label, sub]) => {
                    const on = app[k];
                    return (
                      <motion.button
                        key={k}
                        type="button"
                        whileTap={{ scale: 0.94 }}
                        aria-pressed={on}
                        title={sub}
                        onClick={() => {
                          buzz();
                          app.setPrefs({ [k]: !on });
                        }}
                        className={`flex flex-col items-center gap-1 rounded-xl border px-1 py-2 text-center text-[10.5px] leading-tight font-semibold transition-colors ${on ? "border-sky-600 bg-sky-50 text-sky-800 dark:bg-sky-950/50 dark:text-sky-200" : "border-slate-200 text-slate-500 dark:border-slate-700"}`}
                      >
                        <Icon className="size-4.5" />
                        {label}
                      </motion.button>
                    );
                  })}
                </div>
              </div>
            ))}
            <div className="mt-2">
              <p className="mb-1 flex items-center gap-1 text-[10px] font-semibold tracking-wide text-slate-500 uppercase">
                <TrainFront className="size-3" />{" "}
                {L(lang, "Kendaraan", "Vehicles")}
              </p>
              <div className="flex rounded-full bg-slate-100 p-0.5 dark:bg-slate-800">
                {(
                  [
                    ["auto", L(lang, "Otomatis", "Auto")],
                    ["trunk", L(lang, "Rel+BRT", "Rail+BRT")],
                    ["all", L(lang, "Semua", "All")],
                    ["off", L(lang, "Mati", "Off")],
                  ] as const
                ).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      buzz();
                      setGL({ fleetMode: m });
                    }}
                    className="relative flex-1 rounded-full py-1 text-[11px] font-semibold"
                  >
                    {fleetMode === m && (
                      <motion.span
                        layoutId="fleet-mode"
                        transition={spring.snappy}
                        className="absolute inset-0 rounded-full bg-sky-600"
                      />
                    )}
                    <span
                      className={`relative ${fleetMode === m ? "text-white" : ""}`}
                    >
                      {label}
                    </span>
                  </button>
                ))}
              </div>
              <p className="mt-1 text-[10px] leading-snug text-slate-500">
                {L(
                  lang,
                  "Perkecil: kereta & BRT. Perbesar: semua bus, arah, nomor rute.",
                  "Zoomed out: rail & BRT. Zoom in: every bus, its direction and line.",
                )}
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ── HUD: what the zoom / rotation you just made shows ──────────────────────

const CARD = ["U", "TL", "T", "Tg", "S", "BD", "B", "BL"];
const CARD_EN = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

function level(z: number, lang: Lang) {
  if (z < 5) return L(lang, "Bola dunia", "Globe");
  if (z < 8.5) return L(lang, "Pulau Jawa", "Java");
  if (z < 11) return "Jabodetabek";
  if (z < 13.5) return L(lang, "Kota · kereta & BRT", "City · rail & BRT");
  if (z < 15) return L(lang, "Kawasan · semua bus", "District · every bus");
  return L(lang, "Jalan · halte & gedung", "Street · stops & buildings");
}

/** metres a 80-px bar covers, rounded to a nice number */
function scale(map: GLMap) {
  const lat = map.getCenter().lat;
  const mpp =
    (40_075_016 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
  const raw = mpp * 80;
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = [1, 2, 5, 10].find((x) => x * p >= raw) ?? 10;
  const m = n * p;
  return { px: (m / raw) * 80, text: m >= 1000 ? `${m / 1000} km` : `${m} m` };
}

export function MapHud({
  map,
  lang,
  top,
}: {
  map: GLMap | null;
  lang: Lang;
  /** below whatever owns the top of the screen right now */
  top: number;
}) {
  const [hud, setHud] = useState<{
    kind: "zoom" | "rotate";
    z: number;
    b: number;
    px: number;
    scale: string;
  } | null>(null);
  useEffect(() => {
    if (!map) return;
    let hide: ReturnType<typeof setTimeout> | undefined;
    let raf = 0;
    const show =
      (kind: "zoom" | "rotate") => (e: { originalEvent?: unknown }) => {
        // only for moves you make, not the follow camera
        if (!e.originalEvent) return;
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
          const s = scale(map);
          setHud({
            kind,
            z: map.getZoom(),
            b: map.getBearing(),
            px: s.px,
            scale: s.text,
          });
        });
        clearTimeout(hide);
        hide = setTimeout(() => setHud(null), 1400);
      };
    const z = show("zoom");
    const r = show("rotate");
    map.on("zoom", z);
    map.on("rotate", r);
    return () => {
      map.off("zoom", z);
      map.off("rotate", r);
      clearTimeout(hide);
      cancelAnimationFrame(raf);
    };
  }, [map]);

  // the way the top of the screen faces
  const deg = hud ? ((Math.round(hud.b) % 360) + 360) % 360 : 0;
  const idx = Math.round(deg / 45) % 8;
  const snapHint = deg !== 0 && (deg < 8 || deg > 352);
  // a black island in the right corner: it grows out of a dot, morphs between
  // zoom and rotation, and sinks back. The top centre stays free for the trip.
  return (
    <div
      className="pointer-events-none absolute right-3 z-[6] flex justify-end"
      style={{ top }}
    >
      <AnimatePresence>
        {hud && (
          <motion.div
            key="island"
            layout
            initial={{
              opacity: 0,
              scale: 0.4,
              filter: "blur(6px)",
              borderRadius: 999,
            }}
            animate={{
              opacity: 1,
              scale: 1,
              filter: "blur(0px)",
              borderRadius: 999,
            }}
            exit={{ opacity: 0, scale: 0.5, filter: "blur(6px)" }}
            transition={{
              type: "spring",
              stiffness: 520,
              damping: 30,
              mass: 0.8,
            }}
            style={{ transformOrigin: "right center" }}
            className="flex items-center overflow-hidden bg-black px-3 py-1.5 text-[11px] font-semibold text-white shadow-[0_8px_24px_rgba(0,0,0,.35)] tabular-nums"
          >
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                key={hud.kind}
                layout="position"
                initial={{ opacity: 0, y: 6, filter: "blur(3px)" }}
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                exit={{ opacity: 0, y: -6, filter: "blur(3px)" }}
                transition={{ duration: 0.18 }}
                className="flex items-center gap-2 whitespace-nowrap"
              >
                {hud.kind === "rotate" ? (
                  <>
                    <span
                      className="inline-flex size-4 items-center justify-center rounded-full bg-white/10 text-[9px] text-[#ff453a]"
                      style={{ transform: `rotate(${-hud.b}deg)` }}
                    >
                      ▲
                    </span>
                    <span>
                      {deg}° {(lang === "id" ? CARD : CARD_EN)[idx]}
                    </span>
                    {snapHint && (
                      <span className="text-white/50">
                        {L(lang, "lepas: ke utara", "release: north")}
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    <span className="size-1.5 rounded-full bg-[#30d158]" />
                    <span>{level(hud.z, lang)}</span>
                    <span className="flex items-center gap-1 text-white/60">
                      <motion.span
                        layout
                        className="h-1.5 border-x-2 border-b-2 border-white/70"
                        style={{ width: hud.px }}
                      />
                      {hud.scale}
                    </span>
                  </>
                )}
              </motion.span>
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
