"use client";

import {
  Bus,
  CloudRain,
  LocateFixed,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Square,
  Umbrella,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type Alert,
  alertText,
  planAlerts,
  positionAt,
} from "@/lib/core/alerts";
import { arrivalRange } from "@/lib/core/predict";
import { RainField, type RainGrid } from "@/lib/core/rainfield";
import { rescore } from "@/lib/core/router";
import { type RainReport, shiftCells } from "@/lib/core/scenarios";
import { nextArrivalSec } from "@/lib/core/vehicles";
import { t } from "@/lib/i18n";
import { db, deviceId } from "@/lib/local/db";
import { planTrip, repairRoads } from "@/lib/local/planner";
import { metres, useSensors } from "@/lib/sensors/location";
import { trackOnRoute } from "@/lib/sensors/track";
import { chosen, useApp } from "@/lib/store/app";
import { markCloud } from "@/lib/store/cloud";
import { useLive } from "@/lib/store/live";
import { useNotes } from "@/lib/store/notify";
import { clock, dur, legTitle, mm } from "./format";
import { RainStrip } from "./Itinerary";
import { LiveAlerts } from "./LiveBits";
import { spring } from "./motion";
import { useTripNotes } from "./tripNotes";

const SPEEDS = [1, 10, 30, 60, 120];
// Dynamic-Island spring: quick, a little bounce, settles without wobbling
const ISLAND = {
  type: "spring",
  stiffness: 420,
  damping: 30,
  mass: 0.9,
} as const;

function legIcon(g: { kind: string; route?: { mode?: string } } | null) {
  if (!g) return "🏁";
  if (g.kind === "walk") return "🚶";
  if (g.kind === "wait") return "⏱";
  if (g.kind === "moto") return "🛵";
  const m = g.route?.mode ?? "";
  if (m === "car") return "🚗";
  return /krl|mrt|lrt|rail|train/i.test(m) ? "🚆" : "🚌";
}

async function notify(title: string, body: string) {
  if (
    typeof Notification === "undefined" ||
    Notification.permission !== "granted"
  )
    return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg)
      await reg.showNotification(title, {
        body,
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        tag: "rain-alert",
      });
    else new Notification(title, { body });
    navigator.vibrate?.([120, 60, 120]);
  } catch {
    // notifications unavailable
  }
}

/**
 * Follows the planned trip in time. The clock is real time (speed 1) or
 * fast-forward for demos; position is interpolated along the plan.
 */
export function TripView({
  grid,
  onTime,
  compact = false,
}: {
  grid: RainGrid | null;
  onTime: (t: number | null) => void;
  /** minimised sheet: keep the clock and alerts running, show one line */
  compact?: boolean;
}) {
  const { lang, result, trip, set, scenario, mode, setMode } = useApp();
  // real mode: the trip moves with your GPS position, not a clock
  const real = mode === "real";
  const [now, setNow] = useState(() =>
    real ? Date.now() : (result?.depart ?? Date.now()),
  );
  const [wall, setWall] = useState(() => Date.now());
  const fix = useSensors((s) => s.fix);
  const [offM, setOffM] = useState<number | null>(null);
  const offFor = useRef(0);
  const [offRoute, setOffRoute] = useState(false);
  const [peek, setPeek] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const fired = useRef(new Set<number>());
  const base = trip ? chosen(result, trip.choice) : null;

  // the trip is re-scored when a newer forecast arrives
  const it = useMemo(() => {
    if (!base || !result) return base ?? null;
    return rescore(
      base,
      new RainField(grid, result.cells, result.depart),
      result.params,
    );
  }, [base, grid, result]);
  const alerts: Alert[] = useMemo(() => (it ? planAlerts(it) : []), [it]);

  // the clock carries on from where it is when the speed changes
  const nowRef = useRef(now);
  useEffect(() => {
    nowRef.current = now;
  }, [now]);
  const speed = trip?.speed ?? 1;
  const [paused, setPaused] = useState(false);
  // bumped on every seek, so the clock restarts from the new time
  const [epoch, setEpoch] = useState(0);
  const running = !!trip && !!result && !paused;
  // biome-ignore lint/correctness/useExhaustiveDependencies: epoch restarts the clock after a seek
  useEffect(() => {
    if (!running || real) return;
    const start = Date.now();
    const t0 = nowRef.current;
    const tick = speed > 10 ? 250 : 500;
    const id = setInterval(
      () => setNow(t0 + (Date.now() - start) * speed),
      tick,
    );
    return () => clearInterval(id);
  }, [running, speed, epoch]);
  // real: once a second, place yourself on the plan from the latest fix
  const last = useRef<{ t: number; wall: number } | null>(null);
  useEffect(() => {
    if (!real || !trip || !it) return;
    last.current = null;
    offFor.current = 0;
    const step = () => {
      const w = Date.now();
      setWall(w);
      const l = last.current;
      const expected = l
        ? l.t + (w - l.wall)
        : Math.min(it.arrive, Math.max(it.depart, w));
      const f = useSensors.getState().fix;
      let t = Math.min(expected, it.arrive);
      if (f && w - f.at < 30_000) {
        const tr = trackOnRoute(it, f.lat, f.lng, expected, l?.t ?? null);
        setOffM(tr.off);
        // close enough to be on the plan (GPS is ±tens of metres in the city)
        if (tr.off < 150 + f.acc) t = tr.t;
        offFor.current = tr.off > 80 + f.acc ? offFor.current + 1 : 0;
        setOffRoute(offFor.current >= 20);
        // at the door: done, whatever the clock says
        const end = it.legs.at(-1)?.to;
        if (end && metres(end.lat, end.lng, f.lat, f.lng) < 40 + f.acc / 2)
          t = it.arrive;
      } else setOffM(null);
      last.current = { t, wall: w };
      nowRef.current = t;
      setNow(t);
    };
    step();
    const id = setInterval(step, 1000);
    return () => clearInterval(id);
  }, [real, trip, it]);

  // real: keep the screen on while you travel
  useEffect(() => {
    if (!real || !trip || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let alive = true;
    const grab = () => {
      if (document.visibilityState !== "visible") return;
      navigator.wakeLock
        .request("screen")
        .then((l) => {
          if (alive) lock = l;
          else void l.release();
        })
        .catch(() => {});
    };
    grab();
    document.addEventListener("visibilitychange", grab);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", grab);
      void lock?.release();
    };
  }, [real, trip]);

  const seek = (t: number) => {
    nowRef.current = t;
    setNow(t);
    setEpoch((e) => e + 1);
  };

  useEffect(() => {
    onTime(trip ? now : null);
  }, [now, trip, onTime]);

  useEffect(() => {
    alerts.forEach((a, i) => {
      if (now >= a.issueAt && !fired.current.has(i) && !a.covered) {
        fired.current.add(i);
        const tx = alertText(a, now, lang);
        void notify(`☂ ${tx.headline}`, tx.advice);
      }
    });
  }, [now, alerts, lang]);

  useTripNotes(it, alerts, now, !!trip, lang);

  // ── "is it raining where you are?" ────────────────────────────────────
  // Asked when you meet rain the forecast didn't have (a sudden downpour),
  // halfway if nothing was asked yet, and on arrival. A "yes" becomes a
  // rain report: it joins the forecast, is pinned on the map, is kept for
  // research, and the rest of the trip is planned again with it.
  const [ask, setAsk] = useState<{
    moment: "mid" | "end";
    surprise: boolean;
    at: number;
    lat: number;
    lng: number;
    forecast: number;
  } | null>(null);
  const asked = useRef({ mid: false, end: false });
  const replanAt = useRef<{
    at: number;
    from: { lat: number; lng: number; name?: string };
  } | null>(null);
  // a new plan (or a new trip) starts the questions over, except at the end
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset per trip
  useEffect(() => {
    fired.current.clear();
  }, [result]);
  useEffect(() => {
    if (!trip) asked.current = { mid: false, end: false };
  }, [trip]);
  const truth = useMemo(
    () =>
      result ? new RainField(grid, result.cells, result.depart, true) : null,
    [grid, result],
  );
  const forecastField = useMemo(
    () => (result ? new RainField(grid, result.cells, result.depart) : null),
    [grid, result],
  );
  useEffect(() => {
    if (!it || !trip || !truth || !forecastField || ask) return;
    const at = Math.min(now, it.arrive);
    const f = useSensors.getState().fix;
    const me = real && f ? { lat: f.lat, lng: f.lng } : positionAt(it, at);
    // real mode: what is falling now (Open-Meteo current, BMKG warning)
    // where you are counts as the truth the forecast is checked against
    const here = useLive.getState().here;
    const obs =
      real && here
        ? Math.max(here.now?.mmh ?? 0, here.warning ? here.warning.mmh : 0)
        : 0;
    const wet = Math.max(truth.at(me.lat, me.lng, at), obs);
    const fc = forecastField.at(me.lat, me.lng, at);
    const a = asked.current;
    const open = (moment: "mid" | "end", surprise: boolean) => {
      setAsk({ moment, surprise, at, lat: me.lat, lng: me.lng, forecast: fc });
      // a fast demo waits for the answer
      if ((trip.speed ?? 1) > 1) setPaused(true);
    };
    if (now >= it.arrive) {
      if (!a.end) {
        a.end = true;
        open("end", false);
      }
      return;
    }
    // rain the forecast missed asks early; once mid-trip, once at the end
    if (!a.mid && wet - fc >= 1.5) {
      a.mid = true;
      open("mid", true);
      return;
    }
    const half = (now - it.depart) / (it.arrive - it.depart || 1) >= 0.5;
    if (half && !a.mid) {
      a.mid = true;
      open("mid", false);
    }
  }, [now, it, trip, truth, forecastField, ask, real]);

  const replan = async (
    from: { lat: number; lng: number; name?: string },
    at: number,
  ) => {
    const st = useApp.getState();
    const dest = st.to;
    if (!dest || !st.trip) return;
    try {
      const r = await planTrip({
        from,
        to: dest,
        depart: at,
        beta: st.beta,
        moto: st.moto,
        modes: st.modes,
        scenario: st.scenario,
        vot: st.vot,
        maxOjek: st.maxOjek,
        reports: st.reports,
        // the storms carry on where they were; reports are added fresh
        cells: result
          ? shiftCells(
              result.cells.filter((c) => !c.reported),
              at - result.depart,
            )
          : undefined,
      });
      const choice = r.shift ? "weatherAware" : "fastest";
      const was = base;
      const now2 = chosen(r, choice);
      const same =
        !!was &&
        !!now2 &&
        now2.legs
          .filter((g) => g.kind === "ride")
          .map((g) => g.route?.short)
          .join() ===
          was.legs
            .filter((g) => g.kind === "ride" && g.t0 >= at)
            .map((g) => g.route?.short)
            .join();
      set({ result: r, choice, trip: { ...st.trip, choice } });
      void repairRoads(r).then((ok) => {
        if (ok && useApp.getState().result === r) set({ result: { ...r } });
      });
      useNotes.getState().push({
        key: `replan-${at}`,
        kind: "rain",
        level: "major",
        at,
        title:
          lang === "id"
            ? "Rute dicek ulang dengan laporanmu"
            : "Route re-checked with your report",
        body: same
          ? lang === "id"
            ? "Rute ini tetap yang terbaik."
            : "This route is still the best."
          : lang === "id"
            ? `Sekarang: ${
                now2?.legs
                  .filter((g) => g.kind === "ride" || g.kind === "moto")
                  .map((g) => (g.kind === "moto" ? "Ojek" : g.route?.short))
                  .join(" → ") || "jalan kaki"
              }`
            : `Now: ${
                now2?.legs
                  .filter((g) => g.kind === "ride" || g.kind === "moto")
                  .map((g) => (g.kind === "moto" ? "Ojek" : g.route?.short))
                  .join(" → ") || "walk"
              }`,
      });
    } catch {
      // offline and nothing cached: keep the trip as it is
    }
  };
  // a report made on board waits until you get off to re-plan
  useEffect(() => {
    const r = replanAt.current;
    if (r && now >= r.at) {
      replanAt.current = null;
      void replan(r.from, r.at);
    }
  });

  const answer = (mmh: number) => {
    const q = ask;
    if (!q || !it) return;
    setAsk(null);
    setPaused(false);
    const rep: RainReport = { lat: q.lat, lng: q.lng, t: q.at, mmh };
    const st = useApp.getState();
    set({ reports: [...st.reports, rep].slice(-20) });
    void (async () => {
      try {
        const res = await fetch("/api/reports", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...rep,
            deviceId: await deviceId(),
            forecastMmh: q.forecast,
            moment: q.moment,
            scenario,
            simulated: (trip?.speed ?? 1) > 1 || scenario !== "live",
          }),
        });
        markCloud(res.ok);
      } catch {
        // offline: the report still counts on this device
      }
    })();
    if (mmh > 0)
      useNotes.getState().push({
        key: `report-${q.at}`,
        kind: "rain",
        at: q.at,
        title:
          lang === "id" ? "Ditandai: hujan di sini" : "Marked: raining here",
        body:
          lang === "id"
            ? "Terima kasih! Laporanmu masuk ke prakiraan."
            : "Thanks! Your report is now part of the forecast.",
      });
    if (mmh <= 0 || q.moment === "end") return;
    // on a bus or an ojek: re-plan from where you get off
    const cur = it.legs.find((g) => q.at < g.t1);
    if (
      cur &&
      (cur.kind === "ride" || cur.kind === "moto") &&
      cur.t1 - q.at > 60_000
    )
      replanAt.current = { at: cur.t1, from: { ...cur.to } };
    else
      void replan(
        {
          lat: q.lat,
          lng: q.lng,
          name: lang === "id" ? "Posisimu" : "Your position",
        },
        q.at,
      );
  };

  if (!it || !trip) return null;
  const end = async () => {
    try {
      await db.trips.add({
        startedAt: trip.startedAt,
        endedAt: Date.now(),
        from: it.legs[0]?.from.name ?? "",
        to: it.legs[it.legs.length - 1]?.to.name ?? "",
        type: it.type,
        minutes: it.minutes,
        dose: it.dose,
        shift: !!result?.shift,
      });
    } catch {
      // storage unavailable
    }
    onTime(null);
    set({ trip: null, sheet: "results" });
  };

  const done = now >= it.arrive;
  const cur = it.legs.find((g) => now < g.t1) ?? it.legs[it.legs.length - 1];
  const next = it.legs[it.legs.indexOf(cur) + 1];
  // on board: the next stop and how many are left before you get off
  const onBoard =
    !done && cur.kind === "ride" && cur.via?.length && now >= cur.t0
      ? (() => {
          const via = cur.via ?? [];
          const k = Math.max(
            0,
            via.findIndex((v) => v.t > now),
          );
          const i = via.findIndex((v) => v.t > now) < 0 ? via.length - 1 : k;
          return {
            next: via[i],
            left: via.length - i,
            off: i === via.length - 1,
          };
        })()
      : null;
  const stopLine = onBoard
    ? onBoard.off
      ? lang === "id"
        ? `Turun di ${onBoard.next.name}`
        : `Get off at ${onBoard.next.name}`
      : `${lang === "id" ? "Berikutnya" : "Next"}: ${onBoard.next.name} · ${onBoard.left} ${lang === "id" ? "halte lagi" : "stops to go"}`
    : null;
  const active = alerts.find((a) => now >= a.issueAt && now <= a.until);
  const tx = active ? alertText(active, now, lang) : null;
  const range = arrivalRange(it);
  // the next bus/train you'll board, with its estimated arrival at your stop
  const busLeg = it.legs.find((g) => g.kind === "ride" && g.t0 > now - 30_000);
  const busEta = busLeg ? nextArrivalSec(busLeg, now) : null;
  // real: how far behind the plan you are (the clock vs where you are on it)
  const lateMin = real ? (wall - now) / 60_000 : 0;
  const island: "ask" | "alert" | "compact" = ask
    ? "ask"
    : tx && active
      ? "alert"
      : "compact";
  const islandKey =
    island === "ask"
      ? `ask-${ask?.at}`
      : island === "alert"
        ? `alert-${active?.issueAt}`
        : `leg-${done ? "done" : cur.t0}-${peek}`;
  const progress = Math.min(
    1,
    (now - it.depart) / (it.arrive - it.depart || 1),
  );

  return (
    <>
      {/* the journey island: the top of the screen belongs to the trip. A
          black pill shows what you are doing now; it springs open for a rain
          alert or a question, and a tap peeks at the next step. */}
      {/* portalled to <body>: inside the sheet, its resize animation (a
          transform) would carry the fixed island along with it */}
      {mounted &&
        createPortal(
          <div className="pointer-events-none fixed inset-x-0 top-[max(.5rem,env(safe-area-inset-top))] z-[1001] flex justify-center px-3">
            <motion.div
              layout
              transition={ISLAND}
              role={
                island === "ask"
                  ? "dialog"
                  : island === "alert"
                    ? "alert"
                    : "status"
              }
              aria-label={
                island === "ask"
                  ? lang === "id"
                    ? "Laporan hujan"
                    : "Rain report"
                  : undefined
              }
              onClick={() => island === "compact" && setPeek((p) => !p)}
              style={{ borderRadius: island === "compact" && !peek ? 999 : 26 }}
              className={`pointer-events-auto relative overflow-hidden bg-black text-white shadow-[0_10px_30px_rgba(0,0,0,.35)] ${island === "compact" && !peek ? "max-w-[calc(100%-6.5rem)] cursor-pointer" : "w-full max-w-xl"} ${island === "compact" ? "cursor-pointer" : ""}`}
            >
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.div
                  key={islandKey}
                  layout="position"
                  initial={{ opacity: 0, scale: 0.94, filter: "blur(4px)" }}
                  animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
                  exit={{ opacity: 0, scale: 0.96, filter: "blur(4px)" }}
                  transition={{ duration: 0.2 }}
                >
                  {island === "ask" && ask ? (
                    <div className="flex items-start gap-2 p-3.5">
                      <CloudRain className="mt-0.5 size-5 shrink-0 text-[#64d2ff]" />
                      <div className="flex-1">
                        <div className="font-bold leading-tight">
                          {ask.moment === "end"
                            ? lang === "id"
                              ? "Sudah sampai. Apakah hujan di sini?"
                              : "You've arrived. Is it raining here?"
                            : lang === "id"
                              ? "Apakah sedang hujan di tempatmu?"
                              : "Is it raining where you are?"}
                        </div>
                        <div className="text-sm text-white/60">
                          {ask.surprise
                            ? lang === "id"
                              ? "Prakiraan tidak melihat hujan di sini. Jawabanmu menandai tempat ini dan rute dihitung ulang."
                              : "The forecast didn't see rain here. Your answer marks this spot and re-plans the route."
                            : lang === "id"
                              ? "Jawabanmu membantu memperbaiki prakiraan."
                              : "Your answer helps correct the forecast."}
                        </div>
                        <div className="mt-2.5 grid grid-cols-3 gap-1.5">
                          {(
                            [
                              [0, lang === "id" ? "Tidak" : "No"],
                              [3, lang === "id" ? "Gerimis" : "Light"],
                              [15, lang === "id" ? "Deras" : "Heavy"],
                            ] as const
                          ).map(([v, label]) => (
                            <motion.button
                              key={v}
                              type="button"
                              whileTap={{ scale: 0.94 }}
                              onClick={() => answer(v)}
                              className={`h-10 rounded-full text-sm font-bold ${v === 0 ? "bg-white/15" : v === 3 ? "bg-[#0a84ff]" : "bg-[#5e5ce6]"}`}
                            >
                              {label}
                            </motion.button>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : island === "alert" && tx && active ? (
                    <div className="flex items-start gap-2.5 p-3.5">
                      <motion.span
                        initial={{ scale: 0.4, rotate: -20 }}
                        animate={{ scale: 1, rotate: 0 }}
                        transition={{
                          type: "spring",
                          stiffness: 500,
                          damping: 14,
                        }}
                        className={`flex size-9 shrink-0 items-center justify-center rounded-full ${active.covered ? "bg-[#0a84ff]" : "bg-[#ffd60a] text-black"}`}
                      >
                        {active.covered ? (
                          <Umbrella className="size-5" />
                        ) : (
                          <CloudRain className="size-5" />
                        )}
                      </motion.span>
                      <div className="min-w-0">
                        <div className="font-bold leading-tight">
                          {tx.headline}
                        </div>
                        <div className="text-sm text-white/70">{tx.advice}</div>
                      </div>
                    </div>
                  ) : (
                    <div className={peek ? "p-3.5" : "px-3.5 py-2"}>
                      <div className="flex items-center gap-2 text-sm">
                        <span className="text-base leading-none">
                          {legIcon(done ? null : cur)}
                        </span>
                        <span className="min-w-0 truncate font-semibold">
                          {done
                            ? lang === "id"
                              ? "Sampai!"
                              : "Arrived!"
                            : legTitle(cur, lang)}
                        </span>
                        {!done && cur.rain >= 0.5 && (
                          <span className="shrink-0 text-[#64d2ff]">☂</span>
                        )}
                        <span className="ml-1 shrink-0 font-semibold text-white/60 tabular-nums">
                          {clock(it.arrive)}
                        </span>
                        {real && (
                          <span className="relative flex size-2 shrink-0">
                            <span className="absolute inset-0 animate-ping rounded-full bg-[#30d158]/70" />
                            <span className="relative size-2 rounded-full bg-[#30d158]" />
                          </span>
                        )}
                      </div>
                      {stopLine && (
                        <p
                          className={`mt-0.5 truncate text-xs ${onBoard?.off ? "font-semibold text-[#ffd60a]" : "text-white/70"}`}
                        >
                          {stopLine}
                        </p>
                      )}
                      {peek && !done && next && (
                        <p className="mt-1.5 text-xs text-white/60">
                          {lang === "id" ? "Berikutnya" : "Next"}:{" "}
                          {legTitle(next, lang)} · {clock(next.t0)} ·{" "}
                          {mm(it.dose)} {t(lang, "rainDose")}
                        </p>
                      )}
                    </div>
                  )}
                </motion.div>
              </AnimatePresence>
              {/* trip progress along the bottom edge of the island */}
              <motion.span
                className="absolute bottom-0 left-0 h-[2px] bg-[#30d158]"
                animate={{ width: `${progress * 100}%` }}
                transition={{ duration: 0.5, ease: "linear" }}
              />
            </motion.div>
          </div>,
          document.body,
        )}
      <div className="space-y-3">
        <div className="flex items-baseline justify-between">
          <div>
            <div className="flex items-center gap-1.5 text-xs text-slate-500 tabular-nums">
              {clock(real ? wall : now)}
              {real && !done && (
                <span
                  className={`rounded px-1 font-semibold ${lateMin >= 3 ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-700"}`}
                >
                  {Math.abs(lateMin) < 1.5
                    ? lang === "id"
                      ? "sesuai jadwal"
                      : "on schedule"
                    : lateMin > 0
                      ? `+${Math.round(lateMin)} ${t(lang, "min")}`
                      : `${Math.round(lateMin)} ${t(lang, "min")}`}
                </span>
              )}
              {!real && speed > 1 && (
                <span className="rounded bg-sky-100 px-1 font-semibold text-sky-700">
                  {paused ? "❚❚" : `${speed}×`}
                </span>
              )}
            </div>
            {/* the title rolls over when you reach the next leg */}
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={done ? "done" : cur.t0}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.22 }}
                className={`${compact ? "text-base" : "text-lg"} font-bold leading-tight`}
              >
                {done
                  ? lang === "id"
                    ? "Sampai! 🎉"
                    : "Arrived! 🎉"
                  : legTitle(cur, lang)}
              </motion.div>
            </AnimatePresence>
            {stopLine && (
              <motion.div
                key={stopLine}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                className={`mt-0.5 text-sm ${onBoard?.off ? "font-semibold text-amber-600" : "text-slate-500"}`}
              >
                {stopLine}
              </motion.div>
            )}
          </div>
          <div className="text-right">
            <div className="text-xs text-slate-500">{t(lang, "arrive")}</div>
            <div className="text-lg font-bold tabular-nums">
              {clock(it.arrive)}
            </div>
          </div>
        </div>
        <AnimatePresence initial={false}>
          {!compact && (
            <motion.div
              key="details"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ type: "spring", stiffness: 260, damping: 30 }}
              className="space-y-3 overflow-hidden"
            >
              <div className="relative">
                <RainStrip it={it} />
                <div
                  className="absolute -top-1 h-4 w-0.5 bg-slate-900 transition-[left] duration-500 ease-linear dark:bg-white"
                  style={{ left: `${progress * 100}%` }}
                />
              </div>
              {!done && next && (
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  {lang === "id" ? "Berikutnya" : "Next"}:{" "}
                  {legTitle(next, lang)} · {clock(next.t0)} (
                  {dur((next.t0 - now) / 60_000, lang)})
                </p>
              )}
              {busLeg && busEta !== null && busEta > -30 && busEta < 1800 && (
                <motion.p
                  layout
                  className="flex items-center gap-1.5 text-sm text-sky-700 dark:text-sky-300"
                >
                  <Bus className="size-4" />
                  {busLeg.route?.short} ·{" "}
                  {busEta <= 30
                    ? lang === "id"
                      ? "tiba sekarang"
                      : "arriving now"
                    : `${lang === "id" ? "tiba" : "arrives in"} ~${Math.ceil(busEta / 60)} ${t(lang, "min")}`}
                  <span className="text-xs text-slate-500">
                    ({t(lang, "estimated")})
                  </span>
                </motion.p>
              )}
              <p className="text-xs text-slate-500">
                {mm(it.dose)} {t(lang, "rainDose")} ·{" "}
                {lang === "id"
                  ? "prakiraan diperbarui otomatis"
                  : "forecast refreshes automatically"}
              </p>
              {real && <LiveAlerts lang={lang} compact />}
              {/* presenter: hand the running trip to the simulator and back */}
              <div className="flex rounded-full bg-slate-100 p-0.5 text-xs font-semibold dark:bg-slate-800">
                {(
                  [
                    ["real", lang === "id" ? "📍 GPS nyata" : "📍 Live GPS"],
                    ["sim", lang === "id" ? "⏩ Simulasi" : "⏩ Simulate"],
                  ] as const
                ).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={mode === m}
                    onClick={() => setMode(m)}
                    className="relative flex-1 rounded-full py-1.5"
                  >
                    {mode === m && (
                      <motion.span
                        layoutId="trip-mode"
                        transition={spring.snappy}
                        className={`absolute inset-0 rounded-full ${m === "real" ? "bg-emerald-600" : "bg-violet-600"}`}
                      />
                    )}
                    <span
                      className={`relative ${mode === m ? "text-white" : "text-slate-600 dark:text-slate-300"}`}
                    >
                      {label}
                    </span>
                  </button>
                ))}
              </div>
              {real ? (
                <div className="space-y-2 rounded-2xl bg-slate-50 p-2.5 text-xs dark:bg-slate-900">
                  <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                    <LocateFixed
                      className={`size-4 ${fix ? "text-emerald-600" : "text-slate-400"}`}
                    />
                    {fix
                      ? `GPS ±${Math.round(fix.acc)} m${offM != null ? ` · ${offM < 30 ? (lang === "id" ? "di rute" : "on route") : `${Math.round(offM)} m ${lang === "id" ? "dari rute" : "off route"}`}` : ""}${fix.speed != null && fix.speed > 1 ? ` · ${Math.round(fix.speed * 3.6)} km/h` : ""}`
                      : lang === "id"
                        ? "Menunggu GPS… posisi diperkirakan dari jadwal"
                        : "Waiting for GPS… position estimated from the schedule"}
                    <span className="ml-auto text-slate-400">
                      {lang === "id" ? "perkiraan tiba" : "likely"}{" "}
                      {clock(range.p10 + Math.max(0, lateMin) * 60_000)}–
                      {clock(range.p90 + Math.max(0, lateMin) * 60_000)}
                    </span>
                  </div>
                  <AnimatePresence>
                    {offRoute && fix && !done && (
                      <motion.button
                        key="reroute"
                        type="button"
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        whileTap={{ scale: 0.97 }}
                        onClick={() => {
                          offFor.current = 0;
                          setOffRoute(false);
                          void replan(
                            {
                              lat: fix.lat,
                              lng: fix.lng,
                              name:
                                lang === "id" ? "Posisimu" : "Your position",
                            },
                            Date.now(),
                          );
                        }}
                        className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-400 py-2 font-bold text-slate-950"
                      >
                        <RotateCcw className="size-4" />
                        {lang === "id"
                          ? "Keluar rute: hitung ulang dari sini"
                          : "Off route: re-plan from here"}
                      </motion.button>
                    )}
                  </AnimatePresence>
                </div>
              ) : (
                /* simulation controls: play/pause, speed, scrub, jump to the next event */
                <div className="space-y-2 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900">
                  <div className="flex items-center gap-2">
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.9 }}
                      aria-label={paused ? "Play" : "Pause"}
                      onClick={() => setPaused((p) => !p)}
                      className="flex size-9 shrink-0 items-center justify-center rounded-full bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                    >
                      <AnimatePresence mode="wait" initial={false}>
                        <motion.span
                          key={String(paused)}
                          initial={{ scale: 0.5, opacity: 0 }}
                          animate={{ scale: 1, opacity: 1 }}
                          exit={{ scale: 0.5, opacity: 0 }}
                          transition={{ duration: 0.12 }}
                        >
                          {paused ? (
                            <Play className="size-4" />
                          ) : (
                            <Pause className="size-4" />
                          )}
                        </motion.span>
                      </AnimatePresence>
                    </motion.button>
                    <div className="flex flex-1 rounded-full bg-white p-0.5 shadow-inner dark:bg-slate-800">
                      {SPEEDS.map((v) => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => set({ trip: { ...trip, speed: v } })}
                          className="relative flex-1 rounded-full py-1 text-xs font-semibold tabular-nums"
                        >
                          {speed === v && (
                            <motion.span
                              layoutId="trip-speed"
                              transition={spring.snappy}
                              className="absolute inset-0 rounded-full bg-sky-600"
                            />
                          )}
                          <span
                            className={`relative ${speed === v ? "text-white" : "text-slate-600 dark:text-slate-300"}`}
                          >
                            {v}×
                          </span>
                        </button>
                      ))}
                    </div>
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.9, x: 3 }}
                      aria-label={
                        lang === "id"
                          ? "Lompat ke kejadian berikutnya"
                          : "Jump to next event"
                      }
                      onClick={() => {
                        const events = [
                          ...it.legs.map((g) => g.t0 - 30_000),
                          ...alerts.map((a) => a.issueAt),
                          it.arrive,
                        ]
                          .filter((x) => x > now + 1000)
                          .sort((a, b) => a - b);
                        if (events.length) seek(events[0]);
                      }}
                      className="flex size-9 shrink-0 items-center justify-center rounded-full border border-slate-200 dark:border-slate-700"
                    >
                      <SkipForward className="size-4" />
                    </motion.button>
                  </div>
                  <input
                    type="range"
                    aria-label={
                      lang === "id" ? "Waktu simulasi" : "Simulation time"
                    }
                    min={it.depart}
                    max={it.arrive + 60_000}
                    step={15_000}
                    value={Math.min(now, it.arrive + 60_000)}
                    onChange={(e) => seek(Number(e.target.value))}
                    className="w-full accent-sky-600"
                  />
                  <div className="flex justify-between text-[11px] text-slate-500 tabular-nums">
                    <span>{clock(it.depart)}</span>
                    <span>
                      {lang === "id" ? "perkiraan tiba" : "likely"}{" "}
                      {clock(range.p10)}–{clock(range.p90)}
                    </span>
                    <span>{clock(it.arrive)}</span>
                  </div>
                </div>
              )}
              <button
                type="button"
                onClick={end}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-slate-900 text-sm font-semibold text-white dark:bg-white dark:text-slate-900"
              >
                <Square className="size-4" /> {t(lang, "endTrip")}
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </>
  );
}
