"use client";

// Inside a station: its name, the floors to look at one by one, and the
// way back out (or just zoom out).

import { LogOut } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type { Lang } from "@/lib/i18n";
import { useInside } from "./gl/inside";
import { useGL } from "./gl/store";

const L = (lang: Lang, id: string, en: string) => (lang === "id" ? id : en);

export function InsideBar({ lang, top }: { lang: Lang; top: number }) {
  const view = useInside((s) => s.view);
  const name = useInside((s) => s.name);
  const k = useInside((s) => s.k);
  const under = useInside((s) => s.under);
  const map = useGL((s) => s.map);
  // the names on the station's own signs
  const floors: { id: "conc" | "plat"; t: string; sub: string }[] =
    k === 0
      ? []
      : under
        ? [
            { id: "conc", t: "B1", sub: L(lang, "Concourse", "Concourse") },
            { id: "plat", t: "B2", sub: L(lang, "Peron", "Platform") },
          ]
        : k === 2
          ? [
              { id: "conc", t: "L2", sub: L(lang, "Concourse", "Concourse") },
              { id: "plat", t: "L1", sub: L(lang, "Peron", "Platform") },
            ]
          : [
              { id: "plat", t: "L3", sub: L(lang, "Peron", "Platform") },
              { id: "conc", t: "L2", sub: L(lang, "Concourse", "Concourse") },
            ];
  const set = (floor: "all" | "conc" | "plat") => {
    const v = useInside.getState().view;
    if (v) useInside.setState({ view: { ...v, floor } });
  };
  return (
    <AnimatePresence>
      {view && (
        <motion.div
          key="inside"
          initial={{ opacity: 0, x: -14 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -14 }}
          transition={{ duration: 0.2 }}
          className="absolute left-3 z-[5] flex w-[132px] flex-col gap-1.5 rounded-2xl bg-white/95 p-2 shadow-lg backdrop-blur dark:bg-slate-900/95"
          style={{ top }}
        >
          <p className="px-1 text-[10px] font-bold uppercase tracking-wider text-sky-600">
            {L(lang, "Di dalam", "Inside")}
          </p>
          <p className="truncate px-1 text-sm font-bold leading-tight">
            {name}
          </p>
          {floors.length > 0 && (
            <div className="flex flex-col gap-1">
              {floors.map((f) => {
                const on = view.floor === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => set(on ? "all" : f.id)}
                    className={`flex items-center gap-2 rounded-xl px-2 py-1.5 text-left text-xs ${on ? "bg-sky-600 text-white" : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200"}`}
                  >
                    <span className="w-6 font-black">{f.t}</span>
                    <span className="truncate">{f.sub}</span>
                  </button>
                );
              })}
            </div>
          )}
          <button
            type="button"
            onClick={() =>
              map?.easeTo({ zoom: 16.4, pitch: 45, duration: 700 })
            }
            className="mt-0.5 flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 px-2 py-1.5 text-xs font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-300"
          >
            <LogOut className="size-3.5" />
            {L(lang, "Keluar", "Out")}
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
