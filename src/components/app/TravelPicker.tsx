"use client";

import { motion } from "motion/react";
import type { TransitMode } from "@/lib/core/network";
import { useApp } from "@/lib/store/app";
import { spring } from "./motion";

// How you travel, right on the dashboard: your own wheels (or an ojek) next
// to public transport, and which public transport. Every change re-plans.

const VEHICLES = [
  ["ojek", "🛵", "Ojek", "Ojek"],
  ["own", "🏍️", "Motor", "Motorbike"],
  ["car", "🚗", "Mobil", "Car"],
  ["none", "🚌", "Umum saja", "Transit only"],
] as const;

const TRANSIT: [TransitMode, string, string][] = [
  ["transjakarta", "🚌", "TJ"],
  ["krl", "🚆", "KRL"],
  ["mrt", "🚇", "MRT"],
  ["lrt", "🚈", "LRT"],
];

const buzz = () => navigator.vibrate?.(6);

export function TravelPicker({ id = "tp" }: { id?: string }) {
  const { lang, moto, modes, setPrefs } = useApp();
  const all = modes.length === 0;
  const toggle = (m: TransitMode) => {
    buzz();
    const next = modes.includes(m)
      ? modes.filter((x) => x !== m)
      : [...modes, m];
    // all four ticked is the same as "recommended"
    setPrefs({ modes: next.length === TRANSIT.length ? [] : next });
  };
  return (
    <div className="space-y-2">
      {/* the vehicle: a sliding pill, like a segmented control */}
      <fieldset
        aria-label={lang === "id" ? "Kendaraan" : "Vehicle"}
        className="grid grid-cols-4 rounded-2xl bg-slate-100 p-1 dark:bg-slate-800"
      >
        {VEHICLES.map(([v, icon, idn, en]) => {
          const on = moto === v;
          return (
            <button
              key={v}
              type="button"
              aria-pressed={on}
              onClick={() => {
                buzz();
                setPrefs({ moto: v });
              }}
              className={`relative flex flex-col items-center gap-0.5 rounded-xl px-1 py-1.5 text-[11px] font-semibold transition-colors ${on ? "text-slate-900 dark:text-white" : "text-slate-500"}`}
            >
              {on && (
                <motion.span
                  layoutId={`${id}-vehicle`}
                  transition={spring.snappy}
                  className="absolute inset-0 rounded-xl bg-white shadow-sm dark:bg-slate-700"
                />
              )}
              <motion.span
                className="relative text-lg leading-none"
                animate={{ scale: on ? 1.15 : 1, y: on ? -1 : 0 }}
                transition={spring.snappy}
              >
                {icon}
              </motion.span>
              <span className="relative truncate">
                {lang === "id" ? idn : en}
              </span>
            </button>
          );
        })}
      </fieldset>
      {/* which public transport: all (our pick) or just the ones you ride.
          This filters public transport only; the vehicle above stays an
          option whatever is picked here. */}
      <div className="-mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none]">
        <span className="shrink-0 pr-0.5 text-[11px] font-semibold text-slate-500">
          {lang === "id" ? "Umum:" : "Transit:"}
        </span>
        <button
          type="button"
          aria-pressed={all}
          onClick={() => {
            buzz();
            setPrefs({ modes: [] });
          }}
          className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${all ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"}`}
        >
          ✨ {lang === "id" ? "Tercepat & terkering" : "Fastest & driest"}
        </button>
        {TRANSIT.map(([m, icon, label]) => {
          const on = modes.includes(m);
          return (
            <motion.button
              key={m}
              type="button"
              aria-pressed={on}
              whileTap={{ scale: 0.92 }}
              onClick={() => toggle(m)}
              className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${on ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"}`}
            >
              {icon} {label}
              {on && modes.length === 1
                ? lang === "id"
                  ? " saja"
                  : " only"
                : ""}
            </motion.button>
          );
        })}
      </div>
    </div>
  );
}
