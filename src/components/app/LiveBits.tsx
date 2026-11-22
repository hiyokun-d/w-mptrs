"use client";

import {
  Activity,
  AlertTriangle,
  CloudOff,
  Compass,
  Droplets,
  FlaskConical,
  MapPin,
  Navigation,
  Waves,
  Wind,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type { Lang } from "@/lib/i18n";
import { enableCompass, useSensors } from "@/lib/sensors/location";
import { useApp } from "@/lib/store/app";
import { useCloud } from "@/lib/store/cloud";
import { useLive } from "@/lib/store/live";
import type { Warning } from "@/lib/weather/bmkg-warnings";
import { clock } from "./format";
import { spring } from "./motion";

const L = (lang: Lang, id: string, en: string) => (lang === "id" ? id : en);

/** Real ↔ Simulation, in the top bar. */
export function ModeSwitch() {
  const lang = useApp((s) => s.lang);
  const mode = useApp((s) => s.mode);
  const setMode = useApp((s) => s.setMode);
  return (
    <fieldset
      aria-label={L(lang, "Mode", "Mode")}
      className="flex h-8 rounded-full bg-white/95 p-0.5 text-xs shadow dark:bg-slate-900/95"
    >
      {(
        [
          ["real", Navigation, L(lang, "Nyata", "Live")],
          ["sim", FlaskConical, L(lang, "Simulasi", "Simulate")],
        ] as const
      ).map(([m, Icon, label]) => (
        <button
          key={m}
          type="button"
          aria-pressed={mode === m}
          onClick={() => setMode(m)}
          className="relative flex items-center gap-1 rounded-full px-2.5 font-semibold"
        >
          {mode === m && (
            <motion.span
              layoutId="mode-pill"
              transition={spring.snappy}
              className={`absolute inset-0 rounded-full ${m === "real" ? "bg-emerald-600" : "bg-violet-600"}`}
            />
          )}
          <span
            className={`relative flex items-center gap-1 ${mode === m ? "text-white" : "text-slate-600 dark:text-slate-300"}`}
          >
            <Icon className="size-3.5" />
            <span className={mode === m ? "" : "hidden sm:inline"}>
              {label}
            </span>
          </span>
        </button>
      ))}
    </fieldset>
  );
}

export function warningText(w: Warning, lang: Lang) {
  return lang === "en" && w.headlineEn ? w.headlineEn : w.headline;
}

/** BMKG warning and felt-quake strips; shown on the home sheet and in trips. */
export function LiveAlerts({
  lang,
  compact = false,
}: {
  lang: Lang;
  compact?: boolean;
}) {
  const here = useLive((s) => s.here);
  const warnings = useLive((s) => s.warnings);
  const quake = useLive((s) => s.quake);
  const now = Date.now();
  // the warning over you first, else any active one in Jabodetabek
  const w =
    here?.warning ??
    warnings.find((x) => x.effective <= now + 30 * 60_000 && x.expires > now) ??
    null;
  const mine = !!here?.warning;
  return (
    <AnimatePresence initial={false}>
      {w && (
        <motion.a
          key={w.id}
          href={w.link}
          target="_blank"
          rel="noreferrer"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={spring.soft}
          className={`flex gap-2 overflow-hidden rounded-2xl p-2.5 text-xs ${mine ? "bg-amber-400 text-slate-950" : "bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"}`}
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>
            <span className="block font-bold leading-tight">
              {mine
                ? L(
                    lang,
                    "Peringatan BMKG di lokasimu",
                    "BMKG warning where you are",
                  )
                : warningText(w, lang)}
            </span>
            {!compact && (
              <span className="mt-0.5 block leading-snug">
                {mine && `${warningText(w, lang)} · `}
                {clock(w.effective)}–{clock(w.expires)}
                {w.areas.length > 0 &&
                  ` · ${w.areas.slice(0, 4).map(cap).join(", ")}${w.areas.length > 4 ? ` +${w.areas.length - 4}` : ""}`}
              </span>
            )}
          </span>
        </motion.a>
      )}
      {quake && (
        <motion.div
          key={`q-${quake.at}`}
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={spring.soft}
          className="flex gap-2 overflow-hidden rounded-2xl bg-rose-50 p-2.5 text-xs text-rose-900 dark:bg-rose-950/40 dark:text-rose-200"
        >
          <Waves className="mt-0.5 size-4 shrink-0" />
          <span>
            <span className="block font-bold leading-tight">
              {L(lang, "Gempa", "Earthquake")} M{quake.mag.toFixed(1)} ·{" "}
              {clock(quake.at)}
            </span>
            {!compact && (
              <span className="mt-0.5 block leading-snug">
                {quake.region} · {quake.kmFromJakarta} km{" "}
                {L(lang, "dari Jakarta", "from Jakarta")}
                {quake.felt &&
                  ` · ${L(lang, "dirasakan", "felt")} ${quake.felt}`}
                {quake.mag >= 5 &&
                  ` · ${L(lang, "KRL/MRT bisa berhenti sementara untuk pemeriksaan", "KRL/MRT may pause for inspection")}`}
              </span>
            )}
          </span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

const cap = (s: string) =>
  s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

/** Conditions where you are: BMKG now and next 24 h, rain falling now. */
export function HereCard({ lang }: { lang: Lang }) {
  const here = useLive((s) => s.here);
  const geo = useSensors((s) => s.geo);
  const fix = useSensors((s) => s.fix);
  const compass = useSensors((s) => s.compass);
  const activity = useSensors((s) => s.activity);
  const lowPower = useSensors((s) => s.lowPower);
  const cloud = useCloud();
  const step = here?.bmkg[0];
  const n = here?.now;
  const raining = (n?.mmh ?? 0) >= 0.5;

  return (
    <div className="space-y-2">
      <LiveAlerts lang={lang} />
      <div className="rounded-2xl border border-slate-200 p-3 dark:border-slate-700">
        {here && (step || n) ? (
          <>
            <div className="flex items-center gap-3">
              {step?.icon && (
                // BMKG's own icon set, external SVG
                // biome-ignore lint/performance/noImgElement: tiny remote SVG icon
                <img src={step.icon} alt="" className="size-11 shrink-0" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="text-2xl font-bold tabular-nums">
                    {Math.round(n?.tempC ?? step?.tempC ?? 0)}°
                  </span>
                  {n && (
                    <span className="text-xs text-slate-500">
                      {L(lang, "terasa", "feels")} {Math.round(n.feelsC)}°
                    </span>
                  )}
                </div>
                <div className="truncate text-sm">
                  {step ? (lang === "id" ? step.desc : step.descEn) : ""}
                  {here.area && (
                    <span className="text-slate-500"> · {here.area}</span>
                  )}
                </div>
              </div>
              <div
                className={`rounded-xl px-2 py-1 text-right text-xs ${raining ? "bg-sky-600 text-white" : "bg-slate-100 dark:bg-slate-800"}`}
              >
                <div className="font-bold tabular-nums">
                  {(n?.mmh ?? 0).toFixed(1)} mm/h
                </div>
                <div className="opacity-80">
                  {raining
                    ? L(lang, "hujan sekarang", "raining now")
                    : L(lang, "kering", "dry now")}
                </div>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-500">
              {step && (
                <span className="flex items-center gap-1">
                  <Wind className="size-3" />
                  {Math.round(step.windKmh)} km/h {L(lang, "dari", "from")}{" "}
                  {step.windFrom}
                </span>
              )}
              <span className="flex items-center gap-1">
                <Droplets className="size-3" />
                {n?.humidity ?? step?.humidity}%
              </span>
              {step && <span>☁ {step.cloud}%</span>}
              {step?.visibility && <span>👁 {step.visibility}</span>}
            </div>
            {here.bmkg.length > 1 && (
              <div className="-mx-1 mt-2 flex gap-1 overflow-x-auto px-1 pb-0.5">
                {here.bmkg.slice(1).map((s) => (
                  <div
                    key={s.at}
                    className={`flex w-14 shrink-0 flex-col items-center rounded-xl py-1 text-[10px] tabular-nums ${s.tp >= 1 ? "bg-sky-50 dark:bg-sky-950/40" : "bg-slate-50 dark:bg-slate-900"}`}
                  >
                    <span className="text-slate-500">{clock(s.at)}</span>
                    {/* biome-ignore lint/performance/noImgElement: tiny remote SVG icon */}
                    <img
                      src={s.icon}
                      alt={lang === "id" ? s.desc : s.descEn}
                      className="size-6"
                    />
                    <span>{Math.round(s.tempC)}°</span>
                    <span
                      className={
                        s.tp >= 1
                          ? "font-bold text-sky-700 dark:text-sky-300"
                          : "text-slate-400"
                      }
                    >
                      {s.tp.toFixed(1)}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <p className="mt-1.5 text-[10px] text-slate-400">
              BMKG {L(lang, "prakiraan kecamatan", "kecamatan forecast")} (mm/3{" "}
              {L(lang, "jam", "h")}) · Open-Meteo{" "}
              {L(lang, "hujan saat ini", "rain now")}
            </p>
          </>
        ) : (
          <p className="text-sm text-slate-500">
            {geo === "denied"
              ? L(
                  lang,
                  "Izin lokasi ditolak. Cuaca ditampilkan untuk titik awal.",
                  "Location blocked. Weather shows for your start point.",
                )
              : L(
                  lang,
                  "Mengambil cuaca di lokasimu…",
                  "Getting the weather where you are…",
                )}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
        <span className="flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 dark:bg-slate-800">
          <MapPin className="size-3" />
          {fix
            ? `GPS ±${Math.round(fix.acc)} m`
            : geo === "denied"
              ? L(lang, "GPS ditolak", "GPS blocked")
              : geo === "unavailable"
                ? L(lang, "tanpa GPS", "no GPS")
                : L(lang, "mencari GPS…", "finding GPS…")}
        </span>
        {compass === "needs-permission" ? (
          <button
            type="button"
            onClick={() => void enableCompass()}
            className="flex items-center gap-1 rounded-full bg-sky-600 px-2 py-0.5 font-semibold text-white"
          >
            <Compass className="size-3" />{" "}
            {L(lang, "Aktifkan kompas", "Enable compass")}
          </button>
        ) : (
          compass === "on" && (
            <span className="flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 dark:bg-slate-800">
              <Compass className="size-3" /> {L(lang, "kompas", "compass")}
            </span>
          )
        )}
        {activity && (
          <span className="flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 dark:bg-slate-800">
            <Activity className="size-3" />
            {activity === "still"
              ? L(lang, "diam", "still")
              : activity === "walk"
                ? L(lang, "berjalan", "walking")
                : L(lang, "di kendaraan", "in a vehicle")}
          </span>
        )}
        {cloud.state === "offline" && (
          <span
            title={L(
              lang,
              "Rute & cuaca tetap jalan. Data riset disimpan di perangkat dan dikirim saat server kembali.",
              "Routes & weather keep working. Research data is kept on this device and sent when the server is back.",
            )}
            className="flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 dark:bg-slate-800"
          >
            <CloudOff className="size-3" />
            {L(lang, "server data offline", "data server offline")}
            {cloud.queued > 0 &&
              ` · ${cloud.queued} ${L(lang, "antre", "queued")}`}
          </span>
        )}
        {lowPower && (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-800">
            🔋 {L(lang, "hemat daya", "power saving")}
          </span>
        )}
      </div>
    </div>
  );
}
